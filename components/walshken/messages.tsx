"use client";

import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { countries, messageReactions } from "@/lib/walshken/catalog";
import { Icon } from "./brand";
import { ActionForm, api, dateText, Empty, initials, options, Quick, Status, Table, value, type Field, type RecordRow } from "./ui";
import type { ViewData } from "./workspace-views";
import type { Viewer } from "./workspace";
import { CommunicationManagement, communicationManagementDialogClass } from "./communication-management";
import { ChatAttachmentPreview, ChatAvatar, ChatMetadataForm, ChatProfilePhoto, ChatReportQueue, ChatRichBody, ChatTools, DiscoverChannels, ReportMessageForm, type ChatDecoration } from "./staff-chat-tools";
import { useStaffMessageStream } from "./staff-message-stream";
import { staffFeatureAllowed } from "@/lib/walshken/workspace-features";
import styles from "./messages-governance.module.css";
import tools from "./staff-chat-tools.module.css";

type ChatDocument = { id: string; name: string; mime?:string };
type ChatData = ViewData & {communicationGovernanceEnabled?:boolean;communicationOversight?:boolean;chatExtrasEnabled?:boolean;
  chatPreferences?:RecordRow[];chatMetadata?:RecordRow[];chatTeams?:RecordRow[];chatAvatars?:RecordRow[];chatPendingReports?:number;
  realtimeEnabled?:boolean;projectChannelSync?:boolean;directEnabled?:boolean};
type Thread = {rows:RecordRow[];members:RecordRow[];next:string|null;chatModerator?:boolean;chatModerators?:string[];chatPeerRestricted?:boolean;
  chatAvatars?:string[];receipts?:Record<string,{delivered:number;read:number;deliveredBy:string[];readBy:string[]}>};
const emptyThread:Thread={rows:[],members:[],next:null};
const administrator=(actor:Viewer)=>actor.role==="super_admin"||actor.role==="admin";
const groupName=(kind:unknown)=>kind==="Direct"?"Direct message":kind==="Private"?"Management":kind==="External"?"Guest conversation":String(kind??"Group");
const field=(name:string,label:string,type="text"):Field=>({name,label,type,required:true});

function ChatDialog({title,onClose,children,className,dismissible=true}:{title:string;onClose:()=>void;children:ReactNode;className?:string;dismissible?:boolean}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const heading=useId();
  useEffect(()=>{
    const node=dialog.current;
    node?.showModal();
    node?.querySelector<HTMLElement>("[data-dialog-initial-focus]")?.focus();
    return()=>node?.close();
  },[]);
  return <dialog ref={dialog} className={className ? `chat-dialog ${className}` : "chat-dialog"} aria-labelledby={heading} onCancel={event=>{
    event.preventDefault();
    if(dismissible)onClose();
  }} onClick={event=>{
    if(!dismissible||event.target!==event.currentTarget)return;
    const {left,top,right,bottom}=event.currentTarget.getBoundingClientRect();
    if(event.clientX<left||event.clientX>right||event.clientY<top||event.clientY>bottom)onClose();
  }}>
    <div className="chat-dialog-heading"><h2 id={heading}>{title}</h2><button type="button" className="icon-button" aria-label="Close dialog" disabled={!dismissible} onClick={onClose}><Icon name="close"/></button></div>
    {children}
  </dialog>;
}

function DocumentPicker({conversation, onSelect, onClose}:{conversation:string;onSelect:(document:ChatDocument)=>void;onClose:()=>void}) {
  const [query,setQuery]=useState(""),[documents,setDocuments]=useState<ChatDocument[]>([]);
  const [busy,setBusy]=useState(true),[error,setError]=useState(""),[mayUpload,setMayUpload]=useState(false),[uploading,setUploading]=useState(false);
  const search=useRef(0);

  const load=useCallback(async (filter:string)=>{
    const request=++search.current;
    setBusy(true);setError("");
    try{
      const params=new URLSearchParams({conversation,q:filter});
      const result=await api("messages/attachments?"+params.toString()) as {documents:ChatDocument[];mayUpload?:boolean};
      if(search.current===request){setDocuments(result.documents);setMayUpload(Boolean(result.mayUpload));}
    }catch(reason){
      if(search.current===request)setError(reason instanceof Error?reason.message:"Unable to load documents.");
    }finally{
      if(search.current===request)setBusy(false);
    }
  },[conversation]);

  useEffect(()=>{
    void load("");
    return ()=>{search.current++;};
  },[load]);

  async function upload(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(uploading||!mayUpload)return;
    const fields=new FormData(event.currentTarget),file=fields.get("file");
    if(!(file instanceof File)||file.size<1||file.size>3*1024*1024){setError("Choose a file up to 3 MB.");return;}
    setUploading(true);setError("");fields.set("conversation",conversation);
    try{onSelect(await api("messages/document-upload",fields) as ChatDocument);}
    catch(reason){setError((reason as Error).message);}
    finally{setUploading(false);}
  }

  return <ChatDialog title="Attach a document" onClose={onClose}>
    <p className="chat-file-help">Choose a file from Documents. Everyone in this conversation must already have access.</p>
    <form method="post" className="chat-file-search" onSubmit={event=>{event.preventDefault();void load(query);}}>
      <label className="chat-dialog-field">Document name<input value={query} maxLength={100} onChange={event=>setQuery(event.target.value)} /></label>
      <button className="btn btn-outline btn-small" type="submit" disabled={busy}>Search</button>
    </form>
    {mayUpload&&<form className="chat-file-search" method="post" encType="multipart/form-data" onSubmit={upload}>
      <label className="chat-dialog-field">Or upload a private file<input name="file" type="file" required accept=".pdf,.png,.jpeg,.jpg,.webp,.docx,.xlsx" disabled={uploading}/></label>
      <button className="btn btn-outline btn-small" type="submit" disabled={uploading}>{uploading?"Validating…":"Use uploaded file"}</button>
    </form>}
    {error&&<p role="alert" className="form-error">{error}</p>}
    {busy?<p role="status">Loading documents…</p>:documents.length>0&&!error?
      <div className="chat-file-options">{documents.map(document=><button type="button" key={document.id} onClick={()=>onSelect(document)}>
        <Icon name="file" size={20}/><span>{document.name}</span>
      </button>)}</div>:!error&&<p>No shareable documents match. <a href="/staff/documents">Open Documents</a></p>}
  </ChatDialog>;
}

type Contact = {id:string;name:string;title:string;department:string|null;support:boolean};

function DirectPicker({onOpen,onOpening}:{onOpen:(id:string)=>void;onOpening:(opening:boolean)=>void}) {
  const [query,setQuery]=useState(""),[contacts,setContacts]=useState<Contact[]>([]);
  const [loading,setLoading]=useState(true),[stage,setStage]=useState<"checking"|"opening"|null>(null);
  const [searchError,setSearchError]=useState(""),[openError,setOpenError]=useState("");
  const [confirm,setConfirm]=useState<Contact|null>(null);
  const sequence=useRef(0), openAttempt=useRef(0);
  const searchInput=useRef<HTMLInputElement>(null),cancelButton=useRef<HTMLButtonElement>(null);
  const contactButtons=useRef(new Map<string, HTMLButtonElement>());
  const restoreContact=useRef<string|null>(null);
  const confirmationHeading=useId(), confirmationBody=useId();
  const search=useCallback(async (value:string)=>{
    const active=++sequence.current;
    setLoading(true);setSearchError("");setOpenError("");
    try {
      const result=await api("messages/people",{query:value.trim()}) as {rows:Contact[]};
      if(sequence.current===active)setContacts(result.rows);
    } catch (failure) {
      if(sequence.current===active){
        setContacts([]);
        setSearchError(failure instanceof Error ? failure.message : "Unable to search for employees.");
      }
    } finally {
      if(sequence.current===active)setLoading(false);
    }
  },[]);
  useEffect(()=>{
    void search("");
    return()=>{sequence.current++;openAttempt.current++;};
  },[search]);
  useEffect(()=>{
    if(confirm){cancelButton.current?.focus();return;}
    if(restoreContact.current){
      (contactButtons.current.get(restoreContact.current)??searchInput.current)?.focus();
      restoreContact.current=null;
    }
  },[confirm]);

  async function open(contact:Contact,confirmed=false) {
    const attempt=++openAttempt.current;
    setStage(confirmed?"opening":"checking");setOpenError("");
    let writing=false;
    try {
      if(!confirmed){
        const check=await api("messages/check-direct",{employee:contact.id});
        if(attempt!==openAttempt.current)return;
        if(check.confirmationRequired){setConfirm(contact);return;}
      }
      writing=true;
      setStage("opening");onOpening(true);
      const result=await api("messages/create",{kind:"Direct",members:contact.id,crossDepartmentConfirmed:confirmed});
      if(attempt===openAttempt.current)onOpen(result.id);
    } catch (failure) {
      if(attempt===openAttempt.current)setOpenError(failure instanceof Error ? failure.message : "Unable to start this conversation.");
    } finally {
      if(attempt===openAttempt.current){
        setStage(null);
        if(writing)onOpening(false);
      }
    }
  }

  return <div className={styles.picker}>
    {confirm ? <div className={styles.confirmation} role="group" aria-labelledby={confirmationHeading} aria-describedby={confirmationBody}>
      <div className={styles.confirmationCopy}>
        <span className={styles.warningIcon} aria-hidden="true"><Icon name="alert" size={21}/></span>
        <div><h3 id={confirmationHeading}>Starting a cross-department conversation</h3>
          <p id={confirmationBody}>You and <strong>{confirm.name}</strong> do not share a department. Do you want to continue?</p>
        </div>
      </div>
      {openError&&<p role="alert" className="form-error">{openError}</p>}
      <div className={styles.actions}>
        <button ref={cancelButton} type="button" className="btn btn-outline btn-small" disabled={stage!==null} onClick={()=>{
          restoreContact.current=confirm.id;setConfirm(null);setOpenError("");
        }}>Cancel</button>
        <button type="button" className="btn btn-blue btn-small" disabled={stage!==null} onClick={()=>void open(confirm,true)}>{stage?"Opening…":"Continue conversation"}</button>
      </div>
    </div> : <>
      <form className={styles.search} onSubmit={event=>{event.preventDefault();if(!stage)void search(query);}}>
        <label className="chat-dialog-field">Find an employee<input ref={searchInput} data-dialog-initial-focus type="search" value={query} maxLength={100} onChange={event=>setQuery(event.target.value)} /></label>
        <button type="submit" className="btn btn-outline btn-small" disabled={stage!==null||loading}><Icon name="search" size={16}/> Search</button>
      </form>
      {searchError&&<div className={styles.searchError}><p role="alert" className="form-error">{searchError}</p>
        <button type="button" className="btn btn-outline btn-small" onClick={()=>void search(query)}>Retry search</button></div>}
      {openError&&<p role="alert" className="form-error">{openError}</p>}
      <p className={loading||stage||!contacts.length&&!searchError?styles.contactStatus:"sr-only"} role="status">{
        loading?"Loading employees…":stage==="checking"?"Checking messaging access…":stage==="opening"?"Opening conversation…":searchError?"":
          contacts.length?`${contacts.length} ${contacts.length===1?"contact":"contacts"} shown`:"No available employees match this search."
      }</p>
      {!loading&&!searchError&&contacts.length>0&&<ul className={styles.results} aria-label="Available contacts">
        {contacts.map(contact=><li key={contact.id}><button type="button" aria-disabled={stage!==null} ref={node=>{
          if(node)contactButtons.current.set(contact.id,node);else contactButtons.current.delete(contact.id);
        }} onClick={()=>{if(!stage)void open(contact);}}>
          <span className={`chat-avatar person ${styles.avatar}`} aria-hidden="true">{initials(contact.name)}</span>
          <span className={styles.contact}><strong>{contact.name}</strong>{contact.title&&<small>{contact.title}</small>}<small>{contact.department ?? "No department"}</small></span>
          {contact.support&&<span className={styles.supportBadge}>Support</span>}
          <Icon name="right" size={16}/>
        </button></li>)}
      </ul>}
    </>}
  </div>;
}

export function Messages({data,actor,refresh}:{data:ChatData;actor:Viewer;refresh:()=>void}) {
  const [target,setTarget]=useState(""),[thread,setThread]=useState<Thread>(emptyThread);
  const [history,setHistory]=useState<string[]>([]),[query,setQuery]=useState(""),[search,setSearch]=useState("");
  const [archived,setArchived]=useState(false),[pinned,setPinned]=useState(false),[body,setBody]=useState("");
  const [attachment,setAttachment]=useState<ChatDocument|null>(null);
  const [reply,setReply]=useState<RecordRow|null>(null),[editing,setEditing]=useState<RecordRow|null>(null);
  const [forward,setForward]=useState<RecordRow|null>(null),[dialog,setDialog]=useState(""),[kind,setKind]=useState("Direct");
  const [directOpening,setDirectOpening]=useState(false);
  const [error,setError]=useState(""),[sending,setSending]=useState(false),[loading,setLoading]=useState(false);
  const [mobileThread,setMobileThread]=useState(false),[caret,setCaret]=useState(0),[mentionIndex,setMentionIndex]=useState(0);
  const [dismissMention,setDismissMention]=useState(false),[unseen,setUnseen]=useState(false);
  const [channelTab,setChannelTab]=useState("all"),[teamFilter,setTeamFilter]=useState(""),[advanced,setAdvanced]=useState(false),[emoji,setEmoji]=useState(false);
  const [format,setFormat]=useState(false),[announcement,setAnnouncement]=useState(false),[priority,setPriority]=useState(false);
  const [threadRoot,setThreadRoot]=useState(""),[focusedMessage,setFocusedMessage]=useState(""),[feedback,setFeedback]=useState("");
  const [report,setReport]=useState<RecordRow|null>(null),[attachmentPreview,setAttachmentPreview]=useState<RecordRow|null>(null);
  const editor=useRef<HTMLTextAreaElement>(null),scroller=useRef<HTMLDivElement>(null);
  const sequence=useRef(0),busy=useRef(false),latest=useRef(""),lastRead=useRef(""),draft=useRef<{signature:string;id:string}|null>(null);
  const before=history.at(-1)??"";
  const key=JSON.stringify([target,search,before,pinned,threadRoot,focusedMessage]);
  const activeKey=useRef(key);
  const activeTarget=useRef(target);
  activeKey.current=key;
  activeTarget.current=target;
  const current=data.rows?.find(row=>row.id===target);
  const isAdmin=administrator(actor);
  const policy=data.communicationPolicy;
  const members=thread.members;
  const extras=Boolean(data.chatExtrasEnabled),preferences=new Map((data.chatPreferences??[]).map(row=>[row.conversation_id,row])),metadata=new Map((data.chatMetadata??[]).map(row=>[row.conversation_id,row]));
  const photos=new Map((data.chatAvatars??[]).map(row=>[row.conversation_id,String(row.employee_id)])),memberPhotos=new Set(thread.chatAvatars??[]);
  const currentPref=preferences.get(target),currentMeta=metadata.get(target);
  const canManageMetadata=extras&&!!thread.chatModerator&&current?.kind!=="Direct"&&current?.kind!=="External";
  const canAssignModerator=canManageMetadata&&(actor.role==="super_admin"||current?.created_by===actor.id);
  const canAnnounce=canManageMetadata&&staffFeatureAllowed(actor,"announcements","create")&&!threadRoot&&!focusedMessage;
  const canMembers=isAdmin||Boolean(thread.chatModerator)||(actor.role!=="guest"&&current?.kind!=="External"&&
    (data.memberManagement==="Members"||(current?.created_by===actor.id&&data.memberManagement!=="Super Admin")));
  const canPin=isAdmin||current?.created_by===actor.id||Boolean(thread.chatModerator);
  const canRemoveGroup=current&&current.kind!=="Direct"&&actor.role!=="guest"
    &&(actor.role==="super_admin"||current.created_by===actor.id&&(current.kind!=="External"||isAdmin));
  const escapedQuery=body.slice(0,caret).match(/(?:^|\s)@([^@\n]{0,60})$/);
  const suggestions=!editing&&!dismissMention&&escapedQuery
    ?members.filter(member=>member.id!==actor.id&&value(member,"name").toLowerCase().includes(escapedQuery[1].toLowerCase())).slice(0,6):[];
  const inHistory=!!before||!!search||pinned||!!focusedMessage;
  const people=(data.staff??[]).filter(row=>row.id!==actor.id&&(kind==="External"||row.role!=="Guest"));
  const teams=data.chatTeams??[];
  const channels=(data.rows??[]).filter(row=>Boolean(row.archived)===archived&&value(row,"title").toLowerCase().includes(query.toLowerCase())
    &&(channelTab!=="favorites"||Boolean(preferences.get(row.id)?.favorite))
    &&(channelTab!=="chats"||row.kind==="Direct"||row.kind==="Group"||row.kind==="External")
    &&(channelTab!=="channels"||!["Direct","Group","External"].includes(String(row.kind))||Boolean(metadata.get(row.id)?.team_id))
    &&(!teamFilter||metadata.get(row.id)?.team_id===teamFilter))
    .sort((first,second)=>Number(Boolean(preferences.get(second.id)?.favorite))-Number(Boolean(preferences.get(first.id)?.favorite)));
  const destinations=(data.rows??[]).filter(row=>row.id!==target&&row.kind!=="External");
  const pending=data.pendingGroups??[];
  const removedGroups=data.removedGroups??[];
  const creationKinds=[...(data.directEnabled===false?[]:["Direct"]),...(data.groups??[])];
  const canStart=actor.role!=="guest"&&creationKinds.length>0;

  useEffect(()=>{
    const params=new URLSearchParams(window.location.search),requested=params.get("conversation");
    if(requested){setTarget(requested);setMobileThread(true);}
    if(params.get("message"))setFocusedMessage(params.get("message")??"");
    if(params.get("reports")==="1"&&actor.role==="super_admin")setDialog("reports");
    const requestedTeam=params.get("team");
    if(requestedTeam){setChannelTab("channels");setTeamFilter(requestedTeam);}
  },[]);

  const load=useCallback(async(showLoading=false)=>{
    if(!target||busy.current&&!showLoading)return;
    const request=++sequence.current;
    const requestKey=key;
    busy.current=true;
    if(showLoading)setLoading(true);
    try {
      const params=new URLSearchParams({q:search,before,pinned:pinned?"1":"0"});
      if(threadRoot)params.set("thread",threadRoot);
      if(focusedMessage)params.set("focus",focusedMessage);
      const result=await api(`conversation/${encodeURIComponent(target)}?${params}`) as Thread;
      if(activeKey.current!==requestKey||sequence.current!==request)return;
      const panel=scroller.current;
      const nearBottom=!panel||panel.scrollHeight-panel.scrollTop-panel.clientHeight<100;
      const last=value(result.rows.at(-1),"id");
      const newMessage=latest.current!==last;
      latest.current=last;
      setThread(result);setError("");setLoading(false);
      if(!before&&!search&&!pinned&&!focusedMessage&&newMessage) {
        if(nearBottom||showLoading)requestAnimationFrame(()=>{const node=scroller.current;if(node&&activeKey.current===requestKey)node.scrollTop=node.scrollHeight;});
        else setUnseen(true);
      }
      const readAt=value(result.members.find(member=>member.id===actor.id),"last_read_at");
      const through=result.rows.at(-1);
      if(!data.realtimeEnabled&&!threadRoot&&!focusedMessage&&!search&&!pinned&&through&&value(through,"created_at")>readAt&&lastRead.current!==last&&document.visibilityState==="visible"){
        lastRead.current=last;
        api("messages/read",{conversation:target,through:last}).then(refresh,()=>{if(lastRead.current===last)lastRead.current="";});
      }
    }catch(reason){
      if(activeKey.current!==requestKey||sequence.current!==request)return;
      setThread(emptyThread);setError(reason instanceof Error?reason.message:"Unable to load this conversation.");setLoading(false);
    }finally{if(sequence.current===request)busy.current=false;}
  },[actor.id,before,data.realtimeEnabled,focusedMessage,key,pinned,refresh,search,target,threadRoot]);

  const {connected,presence,typing,reportTyping,acknowledge,preferences:presencePrefs,setPresencePreferences}=useStaffMessageStream({
    enabled:Boolean(data.realtimeEnabled),conversation:target,onThread:load,onList:refresh,
  });
  const directPeer=current?.kind==="Direct"?members.find(member=>member.id!==actor.id):undefined;
  const peerActivity=directPeer?presence[String(directPeer.id)]:undefined;
  useEffect(()=>{
    const timer=setInterval(()=>{if(!connected&&document.visibilityState==="visible")refresh();},10000);
    const focus=()=>refresh();
    window.addEventListener("focus",focus);
    return()=>{clearInterval(timer);window.removeEventListener("focus",focus);};
  },[connected,refresh]);

  const acknowledgementKey=thread.rows.filter(row=>row.sender_id!==actor.id&&!row.deleted_at).map(row=>String(row.id)).join(",");
  useEffect(()=>{
    const viewport=scroller.current;
    if(!viewport||!data.realtimeEnabled||!acknowledgementKey)return;
    const eligible=new Set(acknowledgementKey.split(","));
    acknowledge([...eligible]);
    const seen=new Set<string>();
    let timer:ReturnType<typeof setTimeout>|undefined;
    const observer=new IntersectionObserver(entries=>{
      if(document.hidden||!document.hasFocus())return;
      for(const entry of entries){
        const message=(entry.target as HTMLElement).dataset.chatMessage;
        if(entry.isIntersecting&&message&&eligible.has(message))seen.add(message);
      }
      if(seen.size){clearTimeout(timer);timer=setTimeout(()=>{acknowledge([],Array.from(seen));seen.clear();},350);}
    },{root:viewport,threshold:0.24});
    const observe=()=>{for(const node of viewport.querySelectorAll("[data-chat-message]")){observer.unobserve(node);observer.observe(node);}};
    observe();
    window.addEventListener("focus",observe);document.addEventListener("visibilitychange",observe);
    return()=>{observer.disconnect();clearTimeout(timer);window.removeEventListener("focus",observe);document.removeEventListener("visibilitychange",observe);};
  },[acknowledgementKey,acknowledge,data.realtimeEnabled]);

  useEffect(()=>{
    setThread(emptyThread);setError("");setUnseen(false);latest.current="";
    void load(true);
    const timer=setInterval(()=>{if(!connected&&document.visibilityState==="visible")void load();},5000);
    const focus=()=>void load();
    window.addEventListener("focus",focus);
    return()=>{clearInterval(timer);window.removeEventListener("focus",focus);};
  },[load,connected]);
  useEffect(()=>{
    if(target&&!current){setThread(emptyThread);setReply(null);setEditing(null);setForward(null);setBody("");setAttachment(null);}
  },[target,current]);

  function select(id:string){
    setTarget(id);setHistory([]);setSearch("");setPinned(false);setReply(null);setEditing(null);setForward(null);setBody("");setAttachment(null);
    setDismissMention(false);setMobileThread(Boolean(id));setDialog("");setError("");
    setAdvanced(false);setEmoji(false);setFormat(false);setAnnouncement(false);setPriority(false);setThreadRoot("");setFocusedMessage("");setFeedback("");setAttachmentPreview(null);setReport(null);draft.current=null;
    const url=new URL(window.location.href);
    if(id)url.searchParams.set("conversation",id);else url.searchParams.delete("conversation");
    url.searchParams.delete("message");
    window.history.replaceState(null,"",url);
  }
  function startConversation(){
    if(!creationKinds.length)return;
    setKind(creationKinds[0]);setDirectOpening(false);setDialog("new");
  }
  function insertMention(member:RecordRow){
    if(!escapedQuery)return;
    const start=caret-escapedQuery[1].length-1;
    const name=`@${member.name} `;
    const content=body.slice(0,start)+name+body.slice(caret);
    if(content.length>4000)return;
    const position=start+name.length;
    setBody(content);setCaret(position);setDismissMention(true);
    requestAnimationFrame(()=>{editor.current?.focus();editor.current?.setSelectionRange(position,position);});
  }
  function insertAtCaret(prefix:string,suffix="",example="",formatted=false){
    const node=editor.current;
    if(!node)return;
    const from=node.selectionStart,to=node.selectionEnd,selection=body.slice(from,to)||example;
    const separator=(prefix==="1. "||prefix==="- ")&&from>0&&body[from-1]!=="\n"?"\n":"";
    const next=body.slice(0,from)+separator+prefix+selection+suffix+body.slice(to);
    if(next.length>4000)return;
    const cursor=from+separator.length+prefix.length;
    setBody(next);setCaret(cursor+selection.length);setDismissMention(true);
    if(formatted)setFormat(true);
    reportTyping(Boolean(next.trim()));
    requestAnimationFrame(()=>{node.focus();node.setSelectionRange(example&&suffix?cursor:cursor+selection.length, cursor+selection.length);});
  }
  function decorate(item:ChatDecoration){insertAtCaret(item.before,item.after,item.sample,true);}
  function showThread(id:string){
    setThreadRoot(id);setFocusedMessage("");setHistory([]);setPinned(false);setSearch("");setReply(null);setEditing(null);setAnnouncement(false);setPriority(false);
  }
  function latestMessages(){
    showThread("");
    const url=new URL(window.location.href);url.searchParams.delete("message");window.history.replaceState(null,"",url);
  }
  async function copyMessage(row:RecordRow){
    if(!navigator.clipboard){setFeedback("Copy is unavailable in this browser.");return;}
    try{await navigator.clipboard.writeText(value(row,"body"));setFeedback("Message copied.");}
    catch{setFeedback("The browser blocked clipboard access. Select and copy the message text.");}
  }
  function composerKey(event:KeyboardEvent<HTMLTextAreaElement>){
    if(event.nativeEvent.isComposing)return;
    if(suggestions.length){
      if(event.key==="ArrowDown"||event.key==="ArrowUp"){
        event.preventDefault();
        setMentionIndex(index=>(index+(event.key==="ArrowDown"?1:suggestions.length-1))%suggestions.length);return;
      }
      if(event.key==="Enter"||event.key==="Tab"){event.preventDefault();insertMention(suggestions[mentionIndex%suggestions.length]);return;}
      if(event.key==="Escape"){event.preventDefault();setDismissMention(true);return;}
    }
    if(event.key==="Enter"&&!event.shiftKey){event.preventDefault();editor.current?.form?.requestSubmit();}
  }
  async function send(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(sending||(!body.trim()&&(editing||!attachment))||!current||thread.chatPeerRestricted)return;
    const requestTarget=target,content=body;
    setSending(true);setError("");
    try{
      const mentions=members.filter(member=>member.id!==actor.id&&content.includes(`@${member.name}`)).map(member=>member.id);
      const patch={conversation:requestTarget,body:content,reply:reply?.id??(threadRoot||undefined),id:editing?.id,mentions:editing?[]:mentions,
        document:editing?undefined:attachment?.id,format:format?"formatted":"plain",thread:threadRoot||undefined,announcement,priority,
        groupMention:canManageMetadata&&!editing&&/(?:^|\s)@channel(?:$|[^\p{L}\p{N}_])/u.test(content)};
      const signature=JSON.stringify(patch);
      if(draft.current?.signature!==signature)draft.current={signature,id:crypto.randomUUID()};
      await api(editing?"messages/edit":"messages/send",{...patch,requestId:draft.current.id});
      if(activeTarget.current!==requestTarget)return;
      setBody("");setCaret(0);setReply(null);setEditing(null);setAttachment(null);setDismissMention(false);setAnnouncement(false);setPriority(false);setFormat(false);setAdvanced(false);setEmoji(false);draft.current=null;reportTyping(false);
      if(inHistory){setHistory([]);setSearch("");setPinned(false);}else await load();
      refresh();
      requestAnimationFrame(()=>editor.current?.focus());
    }catch(reason){setError(reason instanceof Error?reason.message:"Unable to send your message.");}
    finally{setSending(false);}
  }
  const scope:Field[]=kind==="Department"?[{name:"department",label:"Department",options:options(data.departments??[]),required:true}]
    :kind==="Project"?[{name:"project",label:"Project",options:options(data.projects??[]),required:true}]
    :kind==="Country"?[{name:"country",label:"Country",options:countries.map(country=>[country.code,country.name]),required:true}]
    :kind==="Temporary"?[field("closesAt","Close conversation at","datetime-local")]:[];

  return <section className={`chat-workspace ${mobileThread?"show-thread":""}`} aria-label="Messaging">
    <aside className="chat-sidebar">
      <div className="chat-sidebar-title"><div><h2>Messages</h2><span>{(data.rows??[]).filter(row=>!row.archived).length} conversations</span></div>
        {canStart&&<button className="chat-new btn btn-small" type="button" onClick={startConversation}><Icon name="plus" size={17}/> New message</button>}
      </div>
      <label className="chat-find"><Icon name="search" size={17}/><span className="sr-only">Find a conversation</span>
        <input value={query} onChange={event=>setQuery(event.target.value)} placeholder="Find a conversation" maxLength={100}/></label>
      <div className="chat-tabs" aria-label="Conversation filter">
        <button type="button" aria-pressed={!archived} onClick={()=>setArchived(false)}>Inbox</button>
        <button type="button" aria-pressed={archived} onClick={()=>setArchived(true)}>Archived</button>
      </div>
      {extras&&<><div className={tools.toolbar} aria-label="Conversation categories">
        {[['all','All'],['chats','Chats'],['channels','Channels'],['favorites','Favorites']].map(([value,label])=><button type="button" key={value} className={tools.smallButton}
          aria-pressed={channelTab===value} onClick={()=>{setChannelTab(value);setTeamFilter("");}}>{label}</button>)}
        {staffFeatureAllowed(actor,"channels")&&<button className={tools.smallButton} type="button" onClick={()=>setDialog("discover")}>Discover</button>}
      </div>{teams.length>0&&channelTab==="channels"&&staffFeatureAllowed(actor,"teams")&&<label className="chat-dialog-field">Team<select value={teamFilter}
        onChange={event=>setTeamFilter(event.target.value)}><option value="">All teams</option>{teams.map(team=><option key={String(team.id)} value={String(team.id)}>{team.name}</option>)}</select></label>}</>}
      {removedGroups.length>0&&<button type="button" className="text-link" onClick={()=>setDialog("removed-groups")}>Removed groups</button>}
      <nav className="chat-conversations" aria-label="Conversations">
        {channels.map(row=><button type="button" className={`chat-channel ${target===row.id?"selected":""}`} key={value(row,"id")} aria-current={target===row.id?"true":undefined} onClick={()=>select(value(row,"id"))}>
          <span className={`chat-avatar ${row.kind==="Direct"?"person":"group"}`}>{row.kind==="Direct"?<ChatProfilePhoto conversation={String(row.id)} employee={photos.get(row.id)??""}>{initials(value(row,"title"))}</ChatProfilePhoto>:<ChatAvatar
            title={value(row,"title")} appearance={String(metadata.get(row.id)?.avatar??"")} fallback={row.kind==="Private"?"lock":row.kind==="External"?"globe":"hash"}/>}</span>
          <span className="chat-channel-copy"><strong>{row.title}</strong><small>{row.preview||metadata.get(row.id)?.team||groupName(row.kind)}</small>
            {(preferences.get(row.id)?.favorite||preferences.get(row.id)?.muted)&&<span className={tools.channelMarker}>{preferences.get(row.id)?.favorite?"Favorite":""}
              {preferences.get(row.id)?.favorite&&preferences.get(row.id)?.muted?" · ":""}{preferences.get(row.id)?.muted?"Muted":""}</span>}</span>
          <span className="chat-channel-meta">{row.last_message_at&&<time>{new Intl.DateTimeFormat("en",{hour:"numeric",minute:"2-digit",timeZone:actor.timeZone}).format(new Date(String(row.last_message_at)))}</time>}
            {Number(row.unread)>0&&<b aria-label={`${row.unread} unread messages`}>{Number(row.unread)>99?"99+":row.unread}</b>}</span>
        </button>)}
        {!channels.length&&<div className="chat-list-empty"><Icon name={archived?"history":"message"} size={28}/><strong>{query?"No conversations found":archived?"No archived conversations":channelTab==="favorites"?"No favorites yet":channelTab==="channels"?"No channels match":"Your conversations start here"}</strong>
          <p>{query?"Try another name.":archived?"Archived chats will appear here.":channelTab==="favorites"?"Open a conversation to add it to favorites.":channelTab==="channels"?"Choose a different team or discover a channel.":"Choose a teammate to start a conversation."}</p>
          {!query&&!archived&&canStart&&channelTab==="all"&&<button type="button" className="btn btn-outline btn-small" onClick={startConversation}>New message</button>}
        </div>}
      </nav>
      {(isAdmin||data.communicationOversight)&&<div className="chat-admin-bar">
        {data.communicationOversight&&<button type="button" onClick={()=>setDialog("oversight")}><Icon name="users" size={17}/>Communication management</button>}
        {policy&&<button type="button" onClick={()=>setDialog("policy")}><Icon name="settings" size={17}/>Messaging policy</button>}
        {isAdmin&&<button type="button" onClick={()=>setDialog("requests")}><Icon name="users" size={17}/>Group requests{pending.length>0&&<b>{pending.length}</b>}</button>}
        {extras&&actor.role==="super_admin"&&<button type="button" onClick={()=>setDialog("reports")}><Icon name="shield" size={17}/>Message reports{Boolean(data.chatPendingReports)&&<b>{data.chatPendingReports}</b>}</button>}
      </div>}
      {data.realtimeEnabled&&presencePrefs&&<button type="button" className={tools.smallButton} onClick={()=>setDialog("presence")}>Presence privacy</button>}
    </aside>
    <div className="chat-main">
      {!current?<div className="chat-welcome"><span className="chat-welcome-icon"><Icon name="message" size={40}/></span>
        <h2>A space to keep work moving.</h2><p>Open a conversation with your team. Messages and shared discussions stay within your permitted workspace.</p>
        {canStart&&<button className="btn btn-blue" type="button" onClick={startConversation}><Icon name="plus" size={18}/>Start a conversation</button>}
        <button className="chat-mobile-back" type="button" onClick={()=>setMobileThread(false)}>View conversations</button>
      </div>:<>
        <header className="chat-header">
          <button className="icon-button chat-mobile-back" type="button" aria-label="Back to conversations" onClick={()=>setMobileThread(false)}><Icon name="left"/></button>
          <span className="chat-avatar group">{current.kind==="Direct"?<ChatProfilePhoto conversation={target} employee={photos.get(current.id)??""}>
            <Icon name="user" size={22}/></ChatProfilePhoto>:<Icon name={current.kind==="Private"?"lock":"hash"} size={22}/>}</span>
          <div className="chat-heading-copy"><h2>{current.title}</h2><button type="button" onClick={()=>setDialog("members")}>{groupName(current.kind)} · {members.length} participants</button>
          {peerActivity&&<span className={tools.channelMarker}>{peerActivity.online===true?"Online":peerActivity.lastSeen?"Last seen "+dateText(peerActivity.lastSeen,true,actor.timeZone):peerActivity.online===false?"Offline":""}</span>}</div>
          <button className="icon-button" type="button" aria-label="Conversation participants" onClick={()=>setDialog("members")}><Icon name="users"/></button>
          {extras&&<button type="button" className="icon-button" onClick={()=>setDialog("chat-settings")} aria-label="Conversation settings"><Icon name="settings"/></button>}
          <Quick path="messages/archive" data={{conversation:target,archived:current.archived?"0":"1"}} refresh={refresh}>{current.archived?"Restore":"Archive"}</Quick>
        </header>
        {currentMeta?.description&&<p className={tools.helper}>{currentMeta.description}</p>}
        {(threadRoot||focusedMessage)&&<div className={tools.toolbar}><button type="button" className={tools.smallButton} onClick={latestMessages}>Back to conversation</button>
          <span className={tools.helper}>{threadRoot?"Thread replies":"Selected message"}</span></div>}
        <div className="chat-toolbar"><label className="chat-find"><Icon name="search" size={17}/><span className="sr-only">Search messages</span>
          <input value={search} onChange={event=>{setSearch(event.target.value);setHistory([]);}} maxLength={100} placeholder="Search in this conversation"/></label>
          <button type="button" aria-pressed={pinned} className={`chat-pin-filter ${pinned?"active":""}`} onClick={()=>{setPinned(!pinned);setHistory([]);}}><Icon name="pin" size={17}/>Pinned</button>
        </div>
        <div className="chat-page-nav">
          <button className="text-link" type="button" disabled={!thread.next||loading} onClick={()=>{if(thread.next)setHistory(previous=>[...previous,thread.next!]);}}><Icon name="previous" size={15}/>Earlier</button>
          <span>{loading?"Loading messages…":search?"Search results":pinned?"Pinned messages":before?"Earlier messages":"Latest messages"}</span>
          <button className="text-link" type="button" disabled={!before||loading} onClick={()=>setHistory(previous=>previous.slice(0,-1))}>Newer<Icon name="next" size={15}/></button>
          {before&&<button className="text-link" type="button" onClick={()=>setHistory([])}>Latest</button>}
        </div>
        <div className="chat-timeline" ref={scroller} aria-label="Messages" aria-live="polite" aria-busy={loading} onScroll={()=>{const node=scroller.current;if(node&&node.scrollHeight-node.scrollTop-node.clientHeight<80)setUnseen(false);}}>
          {!loading&&!thread.rows.length&&<Empty icon="message" title={error?"Conversation unavailable":search?"No messages match your search":pinned?"No pinned messages":"Say hello to your team"} body={error?"Refresh the conversation to check your access.":search?"Try a different word.":pinned?"Pin a message to keep it easy to find.":"Send the first message below."}/>}
          {thread.rows.map((row,index)=>{
            const own=row.sender_id===actor.id,removed=!!row.deleted_at;
            const readers=members.filter(member=>member.id!==actor.id&&value(member,"last_read_at")>=value(row,"created_at"));
            const day=value(row,"created_at").slice(0,10);
            const separator=index===0||day!==value(thread.rows[index-1],"created_at").slice(0,10);
            return <div key={value(row,"id")}>
              {separator&&<div className="chat-day"><span>{dateText(row.created_at,false,actor.timeZone)}</span></div>}
              <article className={`chat-post ${own?"own":""} ${focusedMessage===row.id?tools.selectedPost:""}`} data-chat-message={row.id} aria-label={`Message from ${row.name}`}>
                {!own&&<span className="chat-avatar person"><ChatProfilePhoto conversation={target} employee={String(row.sender_id??"")} onlyInitials={!memberPhotos.has(String(row.sender_id))}>
                  {initials(value(row,"name"))}</ChatProfilePhoto></span>}
                <div className="chat-post-content"><div className="chat-post-heading"><strong>{own?"You":row.name}</strong><time title={dateText(row.created_at,true,actor.timeZone)}>{new Intl.DateTimeFormat("en",{hour:"numeric",minute:"2-digit",timeZone:actor.timeZone}).format(new Date(String(row.created_at)))}</time>
                  {!!row.edited_at&&<small>edited</small>}{!!row.forwarded&&<small>forwarded</small>}{!!row.pinned&&<span className="chat-pinned-tag"><Icon name="pin" size={12}/>Pinned</span>}
                  {!!row.announcement&&<span className={`${tools.announcement} ${row.priority?tools.important:""}`}>{row.priority?"Important announcement":"Announcement"}</span>}
                </div>
                <div className={`chat-bubble ${removed?"removed":""}`}>
                  {row.reply_name&&!removed&&<blockquote><strong>{row.reply_name}</strong><p>{String(row.reply_body).slice(0,160)}</p></blockquote>}
                  {removed?<p>This message was removed.</p>:row.body&&<ChatRichBody text={String(row.body)} format={row.format}/>}
                  {!removed&&row.attachment_id&&<button type="button" className="chat-file-card" onClick={()=>setAttachmentPreview(row)}>
                    <Icon name="file" size={20}/><span><strong>{row.attachment_name}</strong><small>Secure preview</small></span>
                  </button>}
                  {!removed&&!!row.attachment_unavailable&&<span className="chat-file-unavailable">Document unavailable</span>}
                </div>
                {!removed&&<div className="chat-post-footer">
                  {String(row.reactions??"").trim()&&<div className="chat-reaction-counts">{messageReactions.filter(emoji=>String(row.reactions).includes(emoji)).map(emoji=><Quick key={emoji} path="messages/reaction" data={{conversation:target,id:row.id,emoji}} refresh={()=>void load()}>{emoji} {String(row.reactions).split(" ").filter(item=>item===emoji).length}</Quick>)}</div>}
                  <details className="chat-message-actions"><summary aria-label="Message actions"><Icon name="more" size={18}/></summary><div>
                    <button type="button" onClick={()=>{setReply(row);setEditing(null);editor.current?.focus();}}>Reply</button>
                    {extras&&<button type="button" onClick={()=>showThread(String(row.thread_root_id||row.id))}>Open thread</button>}
                    {!!row.body&&<button type="button" onClick={()=>void copyMessage(row)}>Copy message</button>}
                    {extras&&!own&&<button type="button" onClick={()=>setReport(row)}>Report message</button>}
                    {data.canForwardMessages&&current.kind!=="External"&&destinations.length>0&&<button type="button" onClick={()=>setForward(row)}>Forward</button>}
                    {canPin&&<Quick path="messages/pin" data={{conversation:target,id:row.id,pinned:row.pinned?"0":"1"}} refresh={()=>void load()}>{row.pinned?"Unpin":"Pin"}</Quick>}
                    {own&&data.messageChanges!=="Locked"&&<button type="button" onClick={()=>{setEditing(row);setReply(null);setAttachment(null);setBody(value(row,"body"));setFormat(row.format==="formatted");setAnnouncement(false);setPriority(false);setDismissMention(true);editor.current?.focus();}}>Edit</button>}
                    {(own||actor.role==="super_admin"&&data.messageChanges==="Sender or Super Admin")&&data.messageChanges!=="Locked"&&<button className="chat-remove" type="button" onClick={()=>setDialog(`remove:${row.id}`)}>Remove</button>}
                    <div className="chat-reaction-picker" aria-label="React to message">{messageReactions.map(emoji=><Quick key={emoji} path="messages/reaction" data={{conversation:target,id:row.id,emoji}} refresh={()=>void load()}>{emoji}</Quick>)}</div>
                  </div></details>
                  {extras&&!threadRoot&&Number(row.thread_count)>0&&<button className={tools.threadFlag} type="button" onClick={()=>showThread(String(row.id))}>{row.thread_count} {Number(row.thread_count)===1?"reply":"replies"}</button>}
                  {own&&<span className="chat-read-status" title={data.realtimeEnabled?(thread.receipts?.[String(row.id)]?.readBy??[]).map(id=>members.find(member=>member.id===id)?.name??"").filter(Boolean).join(", "):readers.map(member=>member.name).join(", ")}>
                    <Icon name="tick" size={13}/>{data.realtimeEnabled?(thread.receipts?.[String(row.id)]?.read?`Read by ${thread.receipts[String(row.id)].read}`:
                      thread.receipts?.[String(row.id)]?.delivered?"Delivered":"Sent"):readers.length?`Read by ${readers.length}`:"Sent"}</span>}
                </div>}
                </div>
              </article>
            </div>;
          })}
        </div>
        {unseen&&!inHistory&&<button type="button" className="chat-new-messages" onClick={()=>{const node=scroller.current;if(node)node.scrollTop=node.scrollHeight;setUnseen(false);}}>New messages<Icon name="down" size={15}/></button>}
        {error&&<div className="chat-error" role="alert"><Icon name="alert" size={17}/>{error}<button type="button" onClick={()=>void load(true)}>Retry</button></div>}
        {!!feedback&&<p className={tools.feedback} role="status">{feedback}</p>}
        {typing.some(id=>id!==actor.id)&&<p className={tools.typing} role="status">{typing.filter(id=>id!==actor.id).map(id=>members.find(member=>member.id===id)?.name??"A member").join(", ")} {typing.filter(id=>id!==actor.id).length===1?"is":"are"} typing…</p>}
        {thread.chatPeerRestricted&&<p className={tools.feedback}>You have restricted this direct conversation. Change the restriction in Conversation settings to send messages.</p>}
        <form className="chat-compose" method="post" onSubmit={send}>
          {(reply||editing)&&<div className="chat-compose-context"><Icon name={editing?"file":"message"} size={17}/><div><strong>{editing?"Edit your message":`Replying to ${reply?.name}`}</strong>{reply&&<span>{String(reply.body).slice(0,110)}</span>}</div>
            <button type="button" className="icon-button" aria-label="Cancel reply or editing" onClick={()=>{setReply(null);setEditing(null);setBody("");}}><Icon name="close" size={17}/></button></div>}
          {attachment&&!editing&&<div className="chat-compose-context">
            <Icon name="file" size={18}/><div><strong>{attachment.name}</strong><span>Private document</span></div>
            <button type="button" className="icon-button" aria-label="Remove attached document" onClick={()=>setAttachment(null)}><Icon name="close" size={17}/></button>
          </div>}
          <div className="chat-compose-box">
            {extras&&<ChatTools advanced={advanced} emoji={emoji} changeAdvanced={()=>setAdvanced(!advanced)} changeEmoji={()=>setEmoji(!emoji)}
              format={decorate} insert={text=>insertAtCaret("","",text)} canAnnounce={canAnnounce&&!editing&&!reply} announcement={announcement} setAnnouncement={value=>{setAnnouncement(value);if(!value)setPriority(false);}}
              priority={priority} setPriority={setPriority} disabled={sending||thread.chatPeerRestricted===true}/>}
            {canManageMetadata&&!editing&&<button type="button" className={tools.smallButton} disabled={sending} onClick={()=>insertAtCaret("","","@channel ")}>@channel</button>}
            {suggestions.length>0&&<div className="chat-mention-menu" role="listbox" id="mention-options" aria-label="Mention a participant">{suggestions.map((member,index)=><button type="button" role="option" id={`mention-option-${index}`} key={value(member,"id")} aria-selected={index===mentionIndex%suggestions.length} onMouseDown={event=>event.preventDefault()} onClick={()=>insertMention(member)}><span className="chat-avatar person">{initials(value(member,"name"))}</span><span>{member.name}</span></button>)}</div>}
            <label className="sr-only" htmlFor="message-composer">Message</label>
            <textarea id="message-composer" ref={editor} rows={2} value={body} maxLength={4000} placeholder={`Message ${current.title}…`}
              aria-controls={suggestions.length?"mention-options":undefined} aria-activedescendant={suggestions.length?`mention-option-${mentionIndex%suggestions.length}`:undefined}
              onChange={event=>{setBody(event.target.value);setCaret(event.target.selectionStart);setDismissMention(false);setMentionIndex(0);reportTyping(Boolean(event.target.value.trim()));}}
              onSelect={event=>setCaret(event.currentTarget.selectionStart)} onKeyDown={composerKey} onBlur={()=>reportTyping(false)} disabled={sending||thread.chatPeerRestricted===true}/>
            <div className="chat-compose-bottom"><div className="chat-compose-tools">
              {data.messageDocumentsEnabled&&current.kind!=="External"&&!editing&&<button type="button" className="chat-attach" onClick={()=>setDialog("attach")} disabled={sending}>
                <Icon name="file" size={17}/> Attach document
              </button>}<span><kbd>@</kbd> Mention · <kbd>Shift ↵</kbd> New line</span></div><button className="btn btn-blue" type="submit" disabled={sending||(!body.trim()&&(!!editing||!attachment))||loading||thread.chatPeerRestricted===true}><span>{sending?"Sending…":editing?"Save":announcement?"Publish":"Send"}</span><Icon name="send" size={17}/></button></div>
          </div>
        </form>
      </>}
    </div>

    {dialog==="attach"&&current&&<DocumentPicker conversation={target} onClose={()=>setDialog("")} onSelect={document=>{setAttachment(document);setDialog("");editor.current?.focus();}}/>}
    {attachmentPreview&&current&&<ChatDialog title={String(attachmentPreview.attachment_name??"Document preview")} onClose={()=>setAttachmentPreview(null)}>
      <ChatAttachmentPreview target={String(attachmentPreview.attachment_id)} title={String(attachmentPreview.attachment_name??"Document")}/>
    </ChatDialog>}
    {dialog==="chat-settings"&&current&&extras&&<ChatDialog title="Conversation settings" onClose={()=>setDialog("")}>
      <div className={tools.toolbar}>
        <Quick path="messages/chat-preference" data={{conversation:target,setting:"favorite",enabled:!currentPref?.favorite}} refresh={refresh}>{currentPref?.favorite?"Remove from favorites":"Add to favorites"}</Quick>
        <Quick path="messages/chat-preference" data={{conversation:target,setting:"muted",enabled:!currentPref?.muted}} refresh={refresh}>{currentPref?.muted?"Unmute alerts":"Mute alerts"}</Quick>
      </div>
      {current.kind==="Direct"&&<div className={tools.settingsPart}><h3>Messaging access</h3><p>Restricting keeps your conversation history and prevents new direct messages in both directions.</p>
        <Quick path="messages/chat-restrict" data={{conversation:target,enabled:!thread.chatPeerRestricted}} refresh={()=>{void load();refresh();}}>{thread.chatPeerRestricted?"Remove restriction":"Restrict direct messaging"}</Quick>
      </div>}
      {canManageMetadata&&<ChatMetadataForm channel={current} members={members} metadata={currentMeta} moderators={thread.chatModerators??[]} teams={teams}
        canAssign={canAssignModerator} canChangeTeam={staffFeatureAllowed(actor,"teams","manage")} refresh={()=>{void load();refresh();}}/>}
      {current.kind!=="Direct"&&current.kind!=="External"&&current.created_by!==actor.id&&<div className={tools.settingsPart}>
        <h3>Membership</h3><p>Leaving ends your access to this conversation.</p>
        <Quick path="messages/chat-leave" data={{conversation:target}} refresh={refresh} onDone={()=>select("")}>Leave conversation</Quick>
      </div>}
    </ChatDialog>}
    {dialog==="presence"&&presencePrefs&&<ChatDialog title="Presence privacy" onClose={()=>setDialog("")}>
      <form method="post" className={tools.settingsPart} onSubmit={event=>{
        event.preventDefault();const initial=new FormData(event.currentTarget);
        setPresencePreferences({showOnline:initial.has("online"),showLastSeen:initial.has("seen")}).then(()=>{setDialog("");setFeedback("Presence settings saved.");},reason=>setError((reason as Error).message));
      }}><p>Choose what permitted conversation participants can see.</p>
        <label><input type="checkbox" name="online" defaultChecked={presencePrefs.showOnline}/> Show when I’m online</label><br/>
        <label><input type="checkbox" name="seen" defaultChecked={presencePrefs.showLastSeen}/> Show my last-seen time</label><br/>
        {error&&<p className="form-error" role="alert">{error}</p>}
        <button type="submit" className="btn btn-blue btn-small">Save privacy settings</button>
      </form>
    </ChatDialog>}
    {extras&&dialog==="discover"&&<ChatDialog title="Discover channels" onClose={()=>setDialog("")}><DiscoverChannels open={select} refresh={refresh}/></ChatDialog>}
    {extras&&dialog==="reports"&&actor.role==="super_admin"&&<ChatDialog title="Confidential message reports" onClose={()=>setDialog("")}>
      <ChatReportQueue timeZone={actor.timeZone} onChanged={refresh}/>
    </ChatDialog>}
    {extras&&report&&current&&<ChatDialog title="Report this message" onClose={()=>setReport(null)}><ReportMessageForm conversation={target} message={report}
      close={()=>{setReport(null);setFeedback("Your report was sent to the moderation team.");}} refresh={refresh}/></ChatDialog>}
    {dialog==="oversight"&&data.communicationOversight&&<ChatDialog title="Communication management" onClose={()=>setDialog("")} className={communicationManagementDialogClass}>
      <CommunicationManagement timeZone={actor.timeZone} onVisibilityChange={refresh}/>
    </ChatDialog>}
    {dialog==="new"&&<ChatDialog title="New conversation" onClose={()=>setDialog("")} className={styles.newDialog} dismissible={!directOpening}>
      <label className="chat-dialog-field">Conversation type<select value={kind} disabled={directOpening} onChange={event=>setKind(event.target.value)}>{creationKinds.map(type=><option key={type}>{type}</option>)}</select></label>
      {kind==="Direct"&&data.communicationGovernanceEnabled?<DirectPicker onOpening={setDirectOpening} onOpen={conversation=>{setArchived(false);select(conversation);refresh();}}/>
      :people.length===0&&!(kind==="Project"&&data.projectChannelSync)?<p>No eligible recipients. Ask your administrator to check department and reporting-manager assignments.</p>:<ActionForm key={kind} path="messages/create" fields={[...(kind==="Direct"?[]:[field("title","Name"),...scope]),
        {name:"members",label:kind==="Direct"?"Teammate":kind==="Project"&&data.projectChannelSync?"Additional participants (project assignees are included automatically)":"Participants",options:options(people),multiple:kind!=="Direct",required:kind!=="Project"||!data.projectChannelSync},
      ]} extra={{kind}} submit={kind==="Direct"?"Open conversation":"Create group"} refresh={refresh} onDone={result=>{if(result.id){setArchived(false);select(result.id);}else setDialog("requests");}}/>}
    </ChatDialog>}
    {dialog==="members"&&current&&<ChatDialog title="Conversation participants" onClose={()=>setDialog("")}>
      <div className="chat-member-list">{members.map(member=><div key={value(member,"id")}><span className="chat-avatar person"><ChatProfilePhoto conversation={target}
        employee={String(member.id)} onlyInitials={!memberPhotos.has(String(member.id))}>{initials(value(member,"name"))}</ChatProfilePhoto></span><span><strong>{member.name}</strong><small>{member.id===current.created_by?"Conversation owner":thread.chatModerators?.includes(String(member.id))?"Moderator":member.role==="guest"?"Guest":"Participant"}{member.department?` · ${member.department}`:""}</small></span>
        {canMembers&&current.kind!=="Direct"&&member.id!==current.created_by&&<Quick path="messages/member" data={{conversation:target,operation:"remove",employee:member.id}} refresh={()=>{void load();refresh();}}>Remove</Quick>}</div>)}</div>
      {canMembers&&current.kind!=="Direct"&&<ActionForm path="messages/member" fields={[{name:"employee",label:"Invite participant",options:options((data.staff??[]).filter(row=>!members.some(member=>member.id===row.id)&&(current.kind==="External"||row.role!=="Guest"))),required:true}]}
        extra={{conversation:target,operation:"add"}} submit="Add participant" refresh={()=>{void load();refresh();}}/>}
      {canRemoveGroup&&<button type="button" className="btn btn-outline btn-small" onClick={()=>setDialog("remove-group")}>Remove group</button>}
    </ChatDialog>}
    {dialog==="remove-group"&&canRemoveGroup&&<ChatDialog title="Remove group?" onClose={()=>setDialog("")}>
      <p>This takes the group out of everyone’s Messages and ends access granted through group membership. The owner or a Super Admin can restore it.</p>
      <Quick path="messages/remove-group" data={{conversation:target}} refresh={refresh} onDone={()=>select("")}>Remove group for everyone</Quick>
    </ChatDialog>}
    {dialog==="removed-groups"&&<ChatDialog title="Removed groups" onClose={()=>setDialog("")}>
      <Table rows={removedGroups} columns={[{key:"title",title:"Group"},{key:"kind",title:"Type"}]} empty="No removed groups"
        actions={row=><Quick path="messages/restore-group" data={{conversation:row.id}} refresh={refresh} onDone={()=>setDialog("")}>Restore group</Quick>}/>
    </ChatDialog>}
    {dialog==="requests"&&<ChatDialog title="Group requests" onClose={()=>setDialog("")}><Table rows={pending} columns={[{key:"title",title:"Group"},{key:"kind",title:"Type"},{key:"name",title:"Requested by"}]} empty="No group requests awaiting review" actions={row=><><Quick path="messages/review" data={{conversation:row.id,status:"Active"}} refresh={refresh}>Approve</Quick><Quick path="messages/review" data={{conversation:row.id,status:"Rejected"}} refresh={refresh}>Decline</Quick></>}/></ChatDialog>}
    {dialog==="policy"&&policy&&<ChatDialog title="Messaging policy" onClose={()=>setDialog("")}>
      <ActionForm path="communication-policy/save" fields={[
        {name:"creation",label:"Who may create groups",options:[["Super Admin","Administrators only"],["Managers","Administrators and coordinators"],["All staff","All employees"]],value:policy.group_creation,required:true},
        {name:"approval",label:"Group requests",options:[["0","Create immediately"],["1","Administrator approval required"]],value:policy.group_approval,required:true},
        {name:"members",label:"Who may manage participants",options:[["Super Admin","Administrators only"],["Owners","Administrators and group owners"],["Members","All group members"]],value:policy.member_management,required:true},
        {name:"forwarding",label:"Internal forwarding",options:[["Disabled","Disabled"],["Managers","Administrators and coordinators"],["All staff","All employees"]],value:policy.message_forwarding,required:true},
        {name:"external",label:"Guest conversations",options:[["0","Disabled"],["1","Administrator invitations only"]],value:policy.external_messaging,required:true},
        {name:"messageChanges",label:"Editing and removal",options:[["Sender","Sender only"],["Sender or Super Admin","Sender, with Super Admin moderation"],["Locked","Disabled"]],value:policy.message_changes,required:true},
        {name:"retentionDays",label:"Message history in days (0 keeps all)",type:"number",min:0,max:3650,value:policy.message_retention_days,required:true},
      ]} submit="Save messaging policy" refresh={refresh} reset={false}/>
      {Number(policy.message_retention_days)>0&&<details className="chat-retention"><summary>Remove expired content</summary><p>Expired content is hidden automatically. This permanently clears its text and reactions from storage.</p><ActionForm path="communication-policy/apply-retention" fields={[field("confirmation","Type ERASE to confirm")]} submit="Clear expired content" refresh={refresh}/></details>}
    </ChatDialog>}
    {forward&&<ChatDialog title="Forward message" onClose={()=>setForward(null)}><div className="chat-forward-preview">{forward.body||forward.attachment_name||"Shared document"}</div><ActionForm path="messages/forward" fields={[{name:"destination",label:"Conversation",options:options(destinations,"title"),required:true}]} extra={{conversation:target,id:forward.id}} submit="Forward" refresh={refresh} onDone={()=>setForward(null)}/></ChatDialog>}
    {dialog.startsWith("remove:")&&<ChatDialog title="Remove this message?" onClose={()=>setDialog("")}><p>The message text will be removed for everyone in this conversation.</p><Quick path="messages/delete" data={{conversation:target,id:dialog.slice(7)}} refresh={()=>{void load();setDialog("");}}>Remove message</Quick></ChatDialog>}
  </section>;
}
