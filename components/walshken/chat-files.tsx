"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { chatFileInputAccept, chatVoiceMime, messageLinks, type ChatDocument, type ChatSharedContentPage } from "@/lib/walshken/chat-file-settings";
import { documentLimits } from "@/lib/walshken/document-types";
import { Icon } from "./brand";
import { api } from "./ui";
import { ChatVoicePlayback } from "./chat-voice";
import styles from "./chat-files.module.css";

export type { ChatDocument };
export { ChatVoicePlayback, ChatVoiceRecorder } from "./chat-voice";

export function ChatLinkPreview({body}:{body:string}) {
  const link=messageLinks(body)[0];
  if(!link)return null;
  return <a className={styles.linkPreview} href={link.url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">
    <span>{link.host}</span><span aria-hidden="true">↗</span>
  </a>;
}

function fileError(reason:unknown) {
  return reason instanceof Error ? reason.message : "The file could not be attached. Try again.";
}

export function useChatFiles(conversation:string,remaining:number,onAdd:(documents:ChatDocument[])=>void,scope=conversation) {
  const action=useRef<AbortController|null>(null);
  const currentScope=useRef(scope);
  const [uploading,setUploading]=useState(false);
  const [error,setError]=useState("");

  useEffect(()=>{
    currentScope.current=scope;
    setUploading(false);
    setError("");
    return ()=>{action.current?.abort();action.current=null;};
  },[scope]);

  async function uploadFiles(files:readonly File[]) {
    if (!files.length || !conversation || action.current) return;
    if (files.length>remaining) {
      setError(remaining ? `There is room for ${remaining} more ${remaining===1?"file":"files"} on this message.` : "Remove an attachment before adding a file.");
      return;
    }
    if (files.some(file=>file.size<1 || file.size>documentLimits.bytes)) {
      setError("Choose non-empty files up to 3 MB each.");
      return;
    }
    const owner=new AbortController();
    action.current=owner;
    setUploading(true);
    setError("");
    const failures:string[]=[];
    try {
      for (const file of files) {
        if (owner.signal.aborted) break;
        const fields=new FormData();
        fields.set("file",file);
        fields.set("conversation",conversation);
        try {
          const saved=await api("messages/document-upload",fields,owner.signal) as ChatDocument;
          if (!owner.signal.aborted && currentScope.current===scope) onAdd([saved]);
        } catch (reason) {
          if (!owner.signal.aborted) failures.push(`${file.name}: ${fileError(reason)}`);
        }
      }
      if (!owner.signal.aborted) setError(failures.join(" "));
    } finally {
      if (action.current===owner) {
        action.current=null;
        setUploading(false);
      }
    }
  }

  return {uploadFiles,uploading,error};
}

export function ChatDocumentPicker({conversation,remaining,onAdd,onClose}:{
  conversation:string;remaining:number;onAdd:(documents:ChatDocument[])=>void;onClose:()=>void;
}) {
  const [query,setQuery]=useState("");
  const [documents,setDocuments]=useState<ChatDocument[]>([]);
  const [selected,setSelected]=useState<ChatDocument[]>([]);
  const [mayUpload,setMayUpload]=useState(false);
  const [busy,setBusy]=useState(true);
  const [error,setError]=useState("");
  const request=useRef<AbortController|null>(null);
  const {uploadFiles,uploading,error:uploadError}=useChatFiles(conversation,remaining,onAdd);

  const load=useCallback(async (filter:string)=>{
    request.current?.abort();
    const active=new AbortController();
    request.current=active;
    setBusy(true);
    setError("");
    try {
      const params=new URLSearchParams({conversation,q:filter});
      const result=await api("messages/attachments?"+params.toString(),undefined,active.signal) as {documents:ChatDocument[];mayUpload?:boolean};
      if (!active.signal.aborted) {
        setDocuments(result.documents);
        setMayUpload(Boolean(result.mayUpload));
      }
    } catch (reason) {
      if (!active.signal.aborted) setError(fileError(reason));
    } finally {
      if (!active.signal.aborted) setBusy(false);
    }
  },[conversation]);

  useEffect(()=>{
    void load("");
    return ()=>request.current?.abort();
  },[load]);

  function addSelected() {
    if (!selected.length || selected.length>remaining) return;
    onAdd(selected);
    onClose();
  }

  function upload(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const files=new FormData(event.currentTarget).getAll("files").filter((file):file is File=>file instanceof File&&file.size>0);
    void uploadFiles(files);
  }

  return <div className={styles.picker}>
    <p>Attach up to five files. Existing documents keep their access permissions.</p>
    <form className={styles.form} onSubmit={event=>{event.preventDefault();void load(query);}}>
      <label className="chat-dialog-field">Document name<input value={query} maxLength={100} onChange={event=>setQuery(event.target.value)}/></label>
      <button className="btn btn-outline btn-small" type="submit" disabled={busy}>Search</button>
    </form>
    {mayUpload&&<form className={styles.form} onSubmit={upload}>
      <label className="chat-dialog-field">Upload files<input name="files" type="file" multiple required accept={chatFileInputAccept} disabled={uploading||!remaining}/></label>
      <button className="btn btn-outline btn-small" type="submit" disabled={uploading||!remaining}>{uploading?"Validating…":"Attach uploads"}</button>
    </form>}
    {error&&<p role="alert" className="form-error">{error}</p>}
    {uploadError&&<p role="alert" className="form-error">{uploadError}</p>}
    {busy?<p role="status">Loading documents…</p>:documents.length?
      <div className={styles.fileChoices}>{documents.map(document=>{
        const chosen=selected.some(item=>item.id===document.id);
        return <label key={document.id} className={styles.fileChoice}>
          <input type="checkbox" checked={chosen} disabled={uploading||(!chosen&&selected.length>=remaining)}
            onChange={()=>setSelected(items=>chosen?items.filter(item=>item.id!==document.id):[...items,document])}/>
          <span>{document.name}</span>
        </label>;
      })}</div>:!error&&<p>No shareable documents match. <a href="/staff/documents">Open Documents</a></p>}
    <div className={styles.actions}>
      <button className="btn btn-outline btn-small" type="button" disabled={uploading} onClick={onClose}>Done</button>
      {selected.length>0&&<button className="btn btn-blue btn-small" type="button" onClick={addSelected}
        disabled={uploading||selected.length>remaining}>Attach {selected.length} selected</button>}
    </div>
  </div>;
}

const emptyPage:ChatSharedContentPage={documents:[],links:[],next:null};

export function ChatSharedContent({conversation,onMessage,onAttachment}:{
  conversation:string;onMessage:(id:string)=>void;onAttachment:(document:ChatDocument)=>void;
}) {
  const [page,setPage]=useState(emptyPage);
  const [tab,setTab]=useState<"documents"|"links">("documents");
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState("");
  const request=useRef<AbortController|null>(null);

  const load=useCallback(async (before:string)=>{
    request.current?.abort();
    const active=new AbortController();
    request.current=active;
    setLoading(true);
    setError("");
    try {
      const params=new URLSearchParams({conversation,before});
      const result=await api("messages/shared-content?"+params.toString(),undefined,active.signal) as ChatSharedContentPage;
      if (!active.signal.aborted) {
        setPage(previous=>({
          documents:before?[...previous.documents,...result.documents]:result.documents,
          links:before?[...previous.links,...result.links]:result.links,
          next:result.next,
        }));
      }
    } catch (reason) {
      if (!active.signal.aborted) setError(fileError(reason));
    } finally {
      if (!active.signal.aborted) setLoading(false);
    }
  },[conversation]);

  useEffect(()=>{
    setPage(emptyPage);
    void load("");
    return ()=>request.current?.abort();
  },[load]);

  return <div className={styles.picker}>
    <div className={styles.actions} aria-label="Shared content">
      <button type="button" className="btn btn-outline btn-small" aria-pressed={tab==="documents"} onClick={()=>setTab("documents")}>Files</button>
      <button type="button" className="btn btn-outline btn-small" aria-pressed={tab==="links"} onClick={()=>setTab("links")}>Links</button>
    </div>
    {tab==="documents"&&<ul className={styles.sharedList}>
      {page.documents.map(file=><li key={file.id+file.message}>
        {file.mime===chatVoiceMime?<ChatVoicePlayback document={file}/>:
          <button type="button" className={styles.sharedName} onClick={()=>onAttachment(file)}><Icon name="file" size={17}/><span>{file.name}</span></button>}
        <button type="button" className="text-link" onClick={()=>onMessage(file.message)}>Show message</button>
      </li>)}
    </ul>}
    {tab==="links"&&<ul className={styles.sharedList}>
      {page.links.map(link=><li key={link.url+link.message}>
        <a className={styles.sharedName} href={link.url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">
          <span>{link.host}<small>{link.url}</small></span>
        </a>
        <button type="button" className="text-link" onClick={()=>onMessage(link.message)}>Show message</button>
      </li>)}
    </ul>}
    {!loading&&!error&&!page[tab].length&&<p>{tab==="documents"?"No accessible files on this page.":"No shared links on this page."}</p>}
    {loading&&<p role="status">Loading shared content…</p>}
    {error&&<p role="alert" className="form-error">{error}</p>}
    {(page.next||error)&&<button type="button" className="btn btn-outline btn-small" disabled={loading}
      onClick={()=>void load(page.next??"")}>{error?"Retry":"Load earlier results"}</button>}
  </div>;
}
