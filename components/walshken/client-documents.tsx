"use client";

import "./client-documents.css";
import { useCallback,useEffect,useRef,useState,type FormEvent } from "react";
import { clientDocumentAccept,clientDocumentCaptureNotice,clientDocumentCategories,clientDocumentMaxSize,clientDocumentQuality,type ClientWatermarkPolicy,type ClientDocumentEvent,type ClientDocumentRequest,type ClientDocumentReviewNote,type ClientDocumentRow,type ClientDocumentTemplate,type ClientDocumentVersionRow } from "@/lib/walshken/client-document-types";
import { ClientDocumentCamera } from "./client-document-camera";
import { ClientDocumentWatermarkSettings } from "./client-document-watermark-settings";
import { Icon } from "./brand";

type Policy={revision:number;retain_days:number;client_download:boolean;policy_basis:string};
type Data={
  documents:ClientDocumentRow[];requests:ClientDocumentRequest[];history:ClientDocumentVersionRow[];events:ClientDocumentEvent[];
  canManage:boolean;canConfigure:boolean;canDownload:boolean;uploadsAvailable:boolean;policy:Policy|null;watermark:ClientWatermarkPolicy|null;
  upgraded?:boolean;caseOpen?:boolean;checklist?:{required:number;verified:number};templates?:ClientDocumentTemplate[];reviewNotes?:ClientDocumentReviewNote[];
};
type FileState={key:string;file:File;percent:number;status:"Ready"|"Uploading"|"Submitted"|"Failed";note?:string};
const pretty=(stamp:string)=>new Date(stamp).toLocaleString(undefined,{dateStyle:"medium",timeStyle:"short"});
const prettyDay=(day:string)=>new Date(day+"T12:00:00").toLocaleDateString(undefined,{dateStyle:"medium"});
const kb=(bytes:number)=>new Intl.NumberFormat(undefined,{maximumFractionDigits:1}).format(bytes/1024)+" KB";
const clientDocumentStatus: Record<string,{label:string;tone:string}> = {
  Open:{label:"Required",tone:"required"},
  Submitted:{label:"Under review",tone:"pending"},
  Accepted:{label:"Approved",tone:"approved"},
  "Awaiting upload":{label:"Awaiting upload",tone:"required"},
  Uploaded:{label:"Uploaded",tone:"pending"},
  "Under review":{label:"Under review",tone:"pending"},
  Verified:{label:"Verified",tone:"approved"},
  Rejected:{label:"Rejected",tone:"error"},
  Expired:{label:"Expired",tone:"replacement"},
  "Replacement requested":{label:"Replacement requested",tone:"replacement"},
  "Disposal approved":{label:"Disposal approved",tone:"neutral"},
  Disposed:{label:"Disposed",tone:"neutral"},
};

function DocumentStatus({status,staff,missing=false,upgraded=false}:{status:string;staff:boolean;missing?:boolean;upgraded?:boolean}) {
  if(staff&&!upgraded)return <span className={`client-doc-tag ${missing?"client-doc-attention":""}`}>{missing&&status!=="Replacement requested"?"Missing document":status}</span>;
  const current=clientDocumentStatus[!upgraded&&missing&&status!=="Replacement requested"?"Open":status]??{label:status,tone:"neutral"};
  return <span className="client-doc-tag" data-tone={current.tone}>{current.label}</span>;
}

function scrollToUpload() {
  const behavior=window.matchMedia("(prefers-reduced-motion: reduce)").matches?"instant":"smooth";
  document.querySelector(".client-doc-upload")?.scrollIntoView({behavior,block:"start"});
}
function endpoint(action:string,caseId:string,staff:boolean,document?:string,version?:string,page?:number){
  const params=new URLSearchParams({case:caseId});
  if(staff)params.set("scope","staff");
  if(document)params.set("document",document);
  if(version)params.set("version",version);
  if(page)params.set("page",String(page));
  return `/api/client-documents/${action}?${params}`;
}
async function read<T>(url:string,options?:RequestInit):Promise<T>{
  const response=await fetch(url,{cache:"no-store",...options});
  const result=await response.json().catch(()=>null);
  if(!response.ok)throw new Error(result?.error||"The document operation could not be completed.");
  return result;
}

function upload(url:string,body:FormData,progress:(percentage:number)=>void){
  return new Promise<string>((resolve,reject)=>{
    const transport=new XMLHttpRequest();
    transport.open("POST",url);transport.responseType="json";transport.timeout=60_000;
    transport.upload.onprogress=event=>{if(event.lengthComputable)progress(Math.min(98,Math.round(event.loaded/event.total*100)));};
    transport.onerror=()=>reject(new Error("Connection interrupted. Try this file again."));
    transport.ontimeout=()=>reject(new Error("Upload timed out. Try this file again."));
    transport.onload=()=>{
      if(transport.status<200||transport.status>=300){reject(new Error(transport.response?.error||"The file could not be uploaded."));return;}
      resolve(transport.response?.message||"Document submitted.");
    };
    transport.send(body);
  });
}

export function SecureDocumentViewer({caseId,staff,item,version,canDownload,close}:{
  caseId:string;staff:boolean;item:Pick<ClientDocumentRow,"id">;version:Pick<ClientDocumentVersionRow,"id"|"filename"|"version"|"page_count">;canDownload:boolean;close:()=>void;
}){
  const dialog=useRef<HTMLDialogElement>(null),generation=useRef(0);
  const [page,setPage]=useState(1),[source,setSource]=useState(""),[mask,setMask]=useState(true),[privacy,setPrivacy]=useState(true);
  const [error,setError]=useState(""),[downloading,setDownloading]=useState(false),[reload,setReload]=useState(0);
  useEffect(()=>{const node=dialog.current;node?.showModal();return()=>node?.close();},[]);
  useEffect(()=>{
    let localUrl="",controller:AbortController|null=null;
    const conceal=()=>{
      generation.current++;controller?.abort();
      if(localUrl){URL.revokeObjectURL(localUrl);localUrl="";}
      setSource("");setMask(true);
    };
    async function show(){
      conceal();
      if(document.visibilityState!=="visible")return;
      const active=++generation.current;
      controller=new AbortController();
      setError("");
      try{
        const response=await fetch(endpoint("preview",caseId,staff,item.id,version.id,page),{cache:"no-store",signal:controller.signal});
        if(!response.ok){const result=await response.json().catch(()=>null);throw new Error(result?.error||"Preview is unavailable.");}
        const image=await response.blob();
        if(generation.current!==active||document.visibilityState!=="visible")return;
        localUrl=URL.createObjectURL(image);
        setSource(localUrl);setMask(false);
      }catch(reason){if(generation.current===active)setError(reason instanceof Error?reason.message:"Preview is unavailable.");}
    }
    const onVisibility=()=>{if(document.visibilityState==="visible")void show();else conceal();};
    const onBlur=()=>{if(privacy)conceal();};
    const onFocus=()=>{if(privacy)void show();};
    const onLogout=()=>conceal();
    async function verify(){
      if(document.visibilityState!=="visible"||privacy&&!document.hasFocus())return;
      try{const response=await fetch(endpoint("access",caseId,staff,item.id,version.id),{cache:"no-store"});if(!response.ok){conceal();setError("Your access to this document changed. Sign in again or contact Walshken.");}}
      catch{conceal();setError("Walshken could not recheck access. Retry the preview.");}
    }
    document.addEventListener("visibilitychange",onVisibility);window.addEventListener("blur",onBlur);window.addEventListener("focus",onFocus);
    window.addEventListener("walshken:client-sign-out",onLogout);
    const timer=window.setInterval(()=>void verify(),15_000);
    void show();
    return()=>{
      clearInterval(timer);generation.current++;controller?.abort();
      if(localUrl)URL.revokeObjectURL(localUrl);
      document.removeEventListener("visibilitychange",onVisibility);window.removeEventListener("blur",onBlur);window.removeEventListener("focus",onFocus);
      window.removeEventListener("walshken:client-sign-out",onLogout);
    };
  },[caseId,staff,item.id,version.id,page,privacy,reload]);

  async function download(){
    setDownloading(true);setError("");
    try{
      const response=await fetch(endpoint("download",caseId,staff,item.id,version.id),{cache:"no-store"});
      if(!response.ok){const result=await response.json().catch(()=>null);throw new Error(result?.error||"Original download is unavailable.");}
      const url=URL.createObjectURL(await response.blob()),anchor=document.createElement("a");
      anchor.href=url;anchor.download=version.filename;anchor.click();window.setTimeout(()=>URL.revokeObjectURL(url),1000);
    }catch(reason){setError(reason instanceof Error?reason.message:"Original download is unavailable.");}
    finally{setDownloading(false);}
  }
  return <dialog ref={dialog} className={`client-doc-dialog client-secure-doc${staff?"":" client-doc-reader"}`} aria-label="Secure document preview" onCancel={close}>
    <header>{!staff&&<span className="client-doc-reader-icon"><Icon name="lock" size={19}/></span>}<div><h2>{version.filename}</h2><p>Secure preview · Version {version.version}</p></div><button type="button" className="icon-button" aria-label="Close document preview" onClick={close}><Icon name="close"/></button></header>
    <div className="client-doc-mask" onContextMenu={event=>event.preventDefault()} onDragStart={event=>event.preventDefault()}>
      {mask?<div role="status"><Icon name="lock" size={28}/><strong>{error?"Preview unavailable":"Private preview protected"}</strong><p>{error||"The page is hidden while Walshken verifies your access."}</p>{error&&<button className="btn btn-outline btn-small" type="button" onClick={()=>setReload(n=>n+1)}>Retry preview</button>}</div>:<img src={source} alt={`Secure image of ${version.filename}, page ${page}`} draggable={false}/>}
    </div>
    <footer><div className="client-doc-pages">
      <button type="button" className="icon-button" disabled={page<=1} aria-label="Previous page" onClick={()=>setPage(p=>p-1)}><Icon name="previous"/></button>
      <span>{staff?`${page} / ${version.page_count}`:`Page ${page} of ${version.page_count}`}</span>
      <button type="button" className="icon-button" disabled={page>=version.page_count} aria-label="Next page" onClick={()=>setPage(p=>p+1)}><Icon name="next"/></button>
    </div><label><input type="checkbox" checked={privacy} onChange={event=>setPrivacy(event.target.checked)}/> Mask when window loses focus</label>
      {canDownload&&<button type="button" className="btn btn-outline btn-small" disabled={downloading} onClick={()=>void download()}><Icon name="download" size={16}/>{downloading?"Checking access…":"Download original"}</button>}
    </footer>
    {!mask&&error&&<p className="form-error" role="alert">{error}</p>}
    <p className="client-doc-safety">{!staff&&<Icon name="shield" size={14}/>} {clientDocumentCaptureNotice}</p>
  </dialog>;
}

function UploadBox({caseId,requests,replacement,selectedRequest,close,updated,masked,staff}:{
  caseId:string;requests:ClientDocumentRequest[];replacement:ClientDocumentRow|null;selectedRequest:string;close:()=>void;updated:()=>void;masked:boolean;staff:boolean;
}){
  const chooser=useRef<HTMLInputElement>(null),cameraInput=useRef<HTMLInputElement>(null);
  const [items,setItems]=useState<FileState[]>([]),[category,setCategory]=useState<string>(clientDocumentCategories[0]),[description,setDescription]=useState(""),[expiry,setExpiry]=useState("");
  const [requirement,setRequirement]=useState(selectedRequest),[camera,setCamera]=useState<File|null>(null),[drag,setDrag]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState("");
  const [applicantVisible,setApplicantVisible]=useState(!!selectedRequest);
  const requiredCategory=requests.find(item=>item.id===requirement)?.expected_category;
  function add(files:File[]){
    if(busy)return;
    const valid=files.filter(file=>/\.(pdf|jpe?g|png)$/i.test(file.name)&&file.size>0&&file.size<=clientDocumentMaxSize);
    const available=replacement?1:15-items.filter(item=>item.status!=="Submitted").length;
    setError(valid.length!==files.length?"Only PDF, JPEG and PNG files up to 3 MB were added.":valid.length>available?`You can add up to ${available} more file${available===1?"":"s"} to this batch.`:"");
    setItems(current=>{
      const newItems=valid.map(file=>({key:crypto.randomUUID(),file,percent:0,status:"Ready" as const}));
      return replacement?newItems.slice(0,1):[...current.filter(item=>item.status!=="Submitted"),...newItems].slice(0,15);
    });
  }
  const update=(key:string,change:Partial<FileState>)=>setItems(current=>current.map(item=>item.key===key?{...item,...change}:item));
  async function send(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(busy)return;
    setBusy(true);setError("");
    let succeeded=0;
    for(const item of items.filter(file=>file.status!=="Submitted")){
      const body=new FormData();
      body.append("case",caseId);body.append("file",item.file);body.append("uploadId",item.key);
      if(replacement)body.append("document",replacement.id);
      else{
        body.append("category",requiredCategory??category);body.append("description",description);body.append("requirement",requirement);
        if(staff)body.append("applicantVisible",String(applicantVisible));
      }
      if(expiry)body.append("expiry",expiry);
      update(item.key,{percent:0,status:"Uploading",note:""});
      try{
        const note=await upload(endpoint("upload",caseId,staff),body,percent=>update(item.key,{percent}));
        update(item.key,{percent:100,status:"Submitted",note});succeeded++;
      }catch(reason){update(item.key,{status:"Failed",note:reason instanceof Error?reason.message:"File could not be uploaded."});}
    }
    if(succeeded)updated();
    setBusy(false);
  }
  const queued=items.filter(item=>item.status!=="Submitted").length;
  return <section className="client-doc-card client-doc-upload" aria-labelledby="client-upload-title">
    <header><span className="icon-tile"><Icon name="attachment"/></span><div><h3 id="client-upload-title">{replacement?"Submit a replacement":staff?"Upload case documents":"Submit documents"}</h3><p>{replacement?`The previous version of ${replacement.filename} stays in the case history.`:staff?"Add documents to this case. Set applicant access before uploading.":"Upload files securely for your case team to review."}</p></div>{replacement&&<button className="btn btn-outline btn-small" type="button" disabled={busy} onClick={close}>Cancel replacement</button>}</header>
    <form method="post" onSubmit={send} aria-busy={busy}>
      <div className={`client-doc-drop ${drag?"drag-over":""}`} onDragOver={event=>{event.preventDefault();if(!busy)setDrag(true);}} onDragLeave={()=>setDrag(false)} onDrop={event=>{event.preventDefault();setDrag(false);add(Array.from(event.dataTransfer.files));}}>
        <span className="icon-tile"><Icon name="file"/></span>
        <div className="client-doc-drop-caption"><strong>Drop your files here</strong><p>PDF, JPEG or PNG · Up to 3 MB per file</p></div>
        <div className="client-doc-drop-actions"><button type="button" className="btn btn-outline btn-small" disabled={busy} onClick={()=>chooser.current?.click()}>Choose files</button><button type="button" className="btn btn-outline btn-small" disabled={busy} onClick={()=>cameraInput.current?.click()}><Icon name="technology" size={16}/>Scan with camera</button></div>
        <input ref={chooser} type="file" accept={clientDocumentAccept} multiple={!replacement} hidden onChange={event=>{add(Array.from(event.target.files??[]));event.target.value="";}}/>
        <input ref={cameraInput} type="file" accept="image/*" capture="environment" hidden onChange={event=>{setCamera(event.target.files?.[0]??null);event.target.value="";}}/>
      </div>
      {!replacement&&<div className="client-doc-upload-fields">
        <label>Document category<select value={requiredCategory??category} onChange={event=>setCategory(event.target.value)} disabled={busy||!!requiredCategory}>{clientDocumentCategories.map(item=><option key={item}>{item}</option>)}</select>{requiredCategory&&<small>Set by the selected request</small>}</label>
        <label><span>Document request <small>Optional</small></span><select value={requirement} onChange={event=>{setRequirement(event.target.value);if(staff&&event.target.value)setApplicantVisible(true);}} disabled={busy}><option value="">No specific request</option>{requests.filter(item=>item.needs_submission||item.status==="Submitted").map(item=><option key={item.id} value={item.id}>{item.title}</option>)}</select></label>
        <label><span>Description <small>Optional</small></span><textarea maxLength={1000} value={description} onChange={event=>setDescription(event.target.value)} disabled={busy} rows={2} placeholder="Add details that will help staff review the file"/></label>
      </div>}
      {staff&&!replacement&&<label className="client-doc-visibility"><input type="checkbox" checked={applicantVisible} disabled={busy||!!requirement} onChange={event=>setApplicantVisible(event.target.checked)}/> Make this file and its description visible to the applicant</label>}
      <label className="client-doc-expiry-input"><span>Expiry date for these files <small>Optional</small></span><input type="date" value={expiry} onChange={event=>setExpiry(event.target.value)} disabled={busy}/></label>
      {!!items.length&&<ul className="client-doc-queue" aria-label="Files selected for upload">{items.map(item=><li key={item.key}>
        <div><strong>{item.file.name}</strong><small>{kb(item.file.size)}</small>{item.note&&<small className={item.status==="Failed"?"client-doc-file-error":""}>{item.note}</small>}
          {item.status==="Uploading"&&<div className="client-doc-progress"><progress value={item.percent} max={100} aria-label={`Upload progress for ${item.file.name}`}/><small>{item.percent}%</small></div>}</div>
        <span className="client-doc-tag" data-tone={item.status==="Failed"?"error":item.status==="Submitted"?"approved":item.status==="Uploading"?"pending":"neutral"}>{item.status}</span>
        {(item.status==="Ready"||item.status==="Failed")&&<button className="icon-button" type="button" aria-label={`Remove ${item.file.name}`} disabled={busy} onClick={()=>setItems(current=>current.filter(row=>row.key!==item.key))}><Icon name="close" size={16}/></button>}</li>)}</ul>}
      {error&&<p className="form-error" role="alert">{error}</p>}
      <div className="client-doc-intake-actions"><button className="btn btn-blue" type="submit" disabled={busy||!queued}><Icon name="attachment" size={17}/>{busy?"Uploading…":replacement?"Submit replacement":"Submit selected files"}</button>
        {queued>0&&<small>{queued} {queued===1?"file":"files"} ready for submission</small>}</div>
    </form>
    {camera&&!masked&&<ClientDocumentCamera file={camera} done={file=>{add([file]);setCamera(null);}} close={()=>setCamera(null)}/>}
  </section>;
}

function ClientCaseDocuments({caseId,staff,onChanged,masked=false}:{caseId:string;staff:boolean;onChanged?:()=>void;masked?:boolean}){
  const [data,setData]=useState<Data|null>(null),[error,setError]=useState(""),[notice,setNotice]=useState("");
  const [selected,setSelected]=useState(""),[replacement,setReplacement]=useState<ClientDocumentRow|null>(null),[requirement,setRequirement]=useState("");
  const [viewer,setViewer]=useState<{item:ClientDocumentRow;version:ClientDocumentVersionRow}|null>(null);
  const [action,setAction]=useState<{item?:ClientDocumentRow;type:string;template?:ClientDocumentTemplate}|null>(null);
  const [configureWatermark,setConfigureWatermark]=useState(false);
  const dialog=useRef<HTMLDialogElement>(null),sequence=useRef(0);
  const reload=useCallback(async()=>{
    const seq=++sequence.current;
    try{const value=await read<Data>(endpoint("list",caseId,staff,selected));if(seq===sequence.current){setData(value);setError("");}}
    catch(reason){if(seq===sequence.current)setError(reason instanceof Error?reason.message:"Document information is unavailable.");}
  },[caseId,staff,selected]);
  useEffect(()=>{setData(null);setSelected("");setReplacement(null);setRequirement("");setViewer(null);setConfigureWatermark(false);},[caseId,staff]);
  useEffect(()=>{if(caseId)void reload();},[caseId,reload]);
  useEffect(()=>{
    if(!caseId||!data?.upgraded||staff||masked)return;
    const refresh=()=>{if(document.visibilityState==="visible")void reload();};
    const timer=window.setInterval(refresh,12_000);
    window.addEventListener("focus",refresh);
    return()=>{window.clearInterval(timer);window.removeEventListener("focus",refresh);};
  },[caseId,data?.upgraded,staff,masked,reload]);
  useEffect(()=>{if(action&&!masked){const node=dialog.current;node?.showModal();return()=>node?.close();}},[action,masked]);
  function current(item:ClientDocumentRow):ClientDocumentVersionRow{
    return {id:item.current_version_id,version:item.version,filename:item.filename,page_count:item.page_count,byte_size:item.byte_size,scan_status:item.scan_status,submitted_at:item.submitted_at,retain_until:item.retain_until,quality_flags:item.quality_flags,submitted_expiry_on:item.submitted_expiry_on};
  }
  const [busy,setBusy]=useState(false),[actionError,setActionError]=useState("");
  function begin(type:string,item?:ClientDocumentRow){setActionError("");setAction({type,item});}
  function editTemplate(template?:ClientDocumentTemplate){setActionError("");setAction({type:"template-save",template});}
  function uploadFor(request:ClientDocumentRequest){
    const previous=data?.upgraded?data.documents.find(item=>item.request_id===request.id&&
      ["Expired","Rejected","Replacement requested"].includes(item.review_stage??"")&&!item.deleted_at&&item.disposal_status!=="Approved"):null;
    setReplacement(previous??null);setRequirement(request.id);scrollToUpload();
  }
  async function apply(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(!action||busy)return;
    const form=new FormData(event.currentTarget),item=action.item;
    const body={...Object.fromEntries(form),case:caseId,document:item?.id,version:item?.current_version_id,disposal:item?.disposal_id,
      download:form.has("download"),revision:action.type==="template-save"?action.template?.revision??0:data?.policy?.revision??0,
      template:action.template?.id,enabled:form.has("enabled")};
    setBusy(true);setActionError("");
    try{
      const result=await read<{message:string}>(endpoint(action.type,caseId,staff),{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
      setAction(null);setNotice(result.message);await reload();onChanged?.();
    }catch(reason){setActionError(reason instanceof Error?reason.message:"The action could not be completed.");}
    finally{setBusy(false);}
  }
  const closeAction=()=>{setAction(null);setActionError("");};
  const labels:Record<string,string>={review:"Review submission","staff-note":"Add a staff-only note",hold:"Place legal hold","release-hold":"Release legal hold",
    "request-deletion":"Request deletion","decide-deletion":"Review deletion request",policy:"Retention and download policy",
    "template-save":"Template requirement","template-apply":"Apply the checklist template"};
  if(!caseId)return <p className="client-doc-empty">Select a case to manage its documents.</p>;
  return <div className={`client-doc-shell ${staff?"client-doc-staff":""}`}>
    {error&&<div className="form-error client-doc-load-error" role="alert">{!staff&&<Icon name="alert" size={17}/>} {error} <button className="text-link" type="button" onClick={()=>void reload()}>Retry</button></div>}
    {notice&&<p className="client-doc-status" role="status">{!staff&&<Icon name="success" size={17}/>} {notice}</p>}
    {!data&&!error&&(staff?<p role="status">Loading documents…</p>:<section className="client-doc-card client-doc-loading" role="status"><span>Loading documents…</span><div aria-hidden="true"><i/><i/><i/></div></section>)}
    {data&&<>
      {(!staff||data.upgraded)&&(data.uploadsAvailable
        ?<UploadBox staff={staff} masked={masked} key={`${caseId}/${replacement?.id??""}/${requirement}`} caseId={caseId} requests={data.requests} replacement={replacement} selectedRequest={requirement} close={()=>{setReplacement(null);setRequirement("");}} updated={()=>{void reload();onChanged?.();}}/>
        :<section className="client-doc-card client-doc-paused" role="status"><header><span className="icon-tile"><Icon name="shield"/></span><div>
          <h3>{data.caseOpen===false?"Case closed":"Document uploads are paused"}</h3>
          {data.caseOpen===false?<p>Existing documents stay available according to your permissions.</p>
            :<p>Security screening is unavailable.{!staff&&<> If a document is due soon, <a href={`/customer/contact?case=${encodeURIComponent(caseId)}`}>contact your case team</a>.</>}</p>}
        </div>{data.caseOpen!==false&&<button type="button" className="btn btn-outline btn-small" onClick={()=>void reload()}>Check again</button>}</header></section>)}
      <div className="client-doc-records">
      {!!data.requests.length&&<section className="client-doc-card client-doc-checklist">
        <header><span className="icon-tile"><Icon name="list"/></span><div><h3>Document checklist</h3><p>{data.checklist
          ?`${data.checklist.verified} of ${data.checklist.required} required documents verified`
          :`${data.requests.filter(item=>item.needs_submission).length} of ${data.requests.length} requests need a submission.`}</p></div></header>
        <ul className="client-doc-list">{data.requests.map(item=><li key={item.id}><div><strong>{item.title}</strong>{item.instructions&&<small>{item.instructions}</small>}{item.expected_category&&<small>Required category · {item.expected_category}</small>}{item.due_on&&<small>Due {prettyDay(item.due_on)}</small>}</div>
          <DocumentStatus status={item.checklist_status??item.status} staff={staff} missing={item.needs_submission} upgraded={data.upgraded}/>
          {(!staff||data.upgraded)&&item.needs_submission&&<button className="btn btn-outline btn-small" type="button" disabled={!data.uploadsAvailable} onClick={()=>uploadFor(item)}>Add file</button>}</li>)}</ul>
      </section>}
      {staff&&data.templates&&(data.templates.length>0||data.canConfigure)&&<section className="client-doc-card client-doc-checklist">
        <header><span className="icon-tile"><Icon name="list"/></span><div><h3>Checklist template</h3><p>Requirements for this case’s service and application type.</p></div>
          <div className="client-doc-row-actions">
            {data.canConfigure&&<button className="btn btn-outline btn-small" type="button" onClick={()=>editTemplate()}>Add requirement</button>}
            {data.caseOpen&&data.templates.some(template=>template.enabled)&&<button className="btn btn-blue btn-small" type="button" onClick={()=>begin("template-apply")}>Apply to case</button>}
          </div></header>
        {data.templates.length?<ul className="client-doc-list">{data.templates.map(template=><li key={template.id}>
          <div><strong>{template.title}</strong><small>{template.instructions}</small><small>{template.enabled?`Due ${template.due_days===0?"on assignment":`${template.due_days} days after assignment`}`:"Inactive"}</small></div>
          {data.canConfigure&&<button className="btn btn-outline btn-small" type="button" onClick={()=>editTemplate(template)}>Edit</button>}
        </li>)}</ul>:<p className="client-doc-empty">This service and application type have no template requirements yet.</p>}
      </section>}
      <section className="client-doc-card client-doc-register">
        <header><span className="icon-tile"><Icon name="file"/></span><div><h3>Submitted documents</h3><p>{staff?"Review submitted versions and manage protected records.":"Check review progress and open a secure preview."}</p></div>{data.canConfigure&&<div className="client-doc-row-actions"><button className="btn btn-outline btn-small" type="button" onClick={()=>begin("policy")}><Icon name="shield" size={16}/>Document policy</button>{data.watermark&&<button className="btn btn-outline btn-small" type="button" onClick={()=>setConfigureWatermark(true)}>Watermark · {data.watermark.enabled?"On":"Off"}</button>}</div>}</header>
        {!data.documents.length&&(staff?<p className="client-doc-empty">No documents have been submitted for this case.</p>:<div className="client-doc-empty client-doc-empty-state"><span className="icon-tile"><Icon name="project" size={20}/></span><div><strong>No submitted documents</strong><p>Your files and review updates will appear here after you submit them.</p></div></div>)}
        <ul className="client-doc-list">{data.documents.map(item=>{
          const unavailable=!!item.deleted_at||item.disposal_status==="Approved",isOpen=selected===item.id;
          return <li key={item.id} className="client-doc-record">
            <div className="client-doc-record-head">{!staff&&<span className="client-doc-file-icon"><Icon name="file" size={17}/></span>}<div><strong>{item.filename}</strong>
              <small>{item.category} · {kb(item.byte_size)} · Version {item.version}</small><small>{pretty(item.submitted_at)}</small>
              {staff&&data.upgraded&&<small>{item.applicant_visible?"Visible to applicant":"Staff only"} · Uploaded by {item.uploaded_by_name??"Applicant"}</small>}
              {staff&&item.reviewed_by_name&&item.reviewed_at&&<small>Reviewed by {item.reviewed_by_name} · {pretty(item.reviewed_at)}</small>}
              {item.description&&<small>{item.description}</small>}
              {item.applicant_review_comment&&<small>Applicant-visible review · {item.applicant_review_comment}</small>}
            </div><DocumentStatus status={item.deleted_at?"Disposed":item.disposal_status==="Approved"?"Disposal approved":item.review_stage??item.review_status} staff={staff} upgraded={data.upgraded}/></div>
            <div className="client-doc-row-actions">
              {!unavailable&&<button className="btn btn-outline btn-small" type="button" onClick={()=>setViewer({item,version:current(item)})}>{!staff&&<Icon name="lock" size={14}/>}Secure preview</button>}
              {!unavailable&&(!staff||data.upgraded)&&data.caseOpen!==false&&<button className="btn btn-outline btn-small" type="button" disabled={!data.uploadsAvailable} onClick={()=>{setReplacement(item);scrollToUpload();}}>Submit replacement</button>}
              <button className="text-link" type="button" aria-expanded={isOpen} onClick={()=>setSelected(isOpen?"":item.id)}>{isOpen?"Hide history":"Version history"}</button>
              {staff&&!unavailable&&data.caseOpen!==false&&<button className="btn btn-blue btn-small" type="button" onClick={()=>begin("review",item)}>Review</button>}
              {staff&&data.upgraded&&!unavailable&&data.caseOpen&&<button className="text-link" type="button" onClick={()=>begin("staff-note",item)}>Add internal note</button>}
              {!unavailable&&(!staff||data.canManage)&&!["Requested","Approved"].includes(item.disposal_status??"")&&<button className="text-link" type="button" onClick={()=>begin("request-deletion",item)}>Request deletion</button>}
              {staff&&data.canManage&&!item.deleted_at&&<button className="text-link" type="button" onClick={()=>begin(item.hold_id?"release-hold":"hold",item)}>{item.hold_id?"Release legal hold":"Place legal hold"}</button>}
              {staff&&data.canManage&&item.disposal_status==="Requested"&&<button className="btn btn-outline btn-small" type="button" onClick={()=>begin("decide-deletion",item)}>Review deletion request</button>}
            </div>
            {!unavailable&&item.verified_expiry_on&&<small className={`client-doc-expiry ${item.verified_expiry_on<=new Date(Date.now()+30*86400000).toISOString().slice(0,10)?"client-doc-attention":""}`}>Verified expiry · {prettyDay(item.verified_expiry_on)}</small>}
            {!unavailable&&!item.verified_expiry_on&&item.submitted_expiry_on&&<small>Reported expiry · {prettyDay(item.submitted_expiry_on)} · Awaiting review</small>}
            {!unavailable&&!!item.quality_flags?.length&&<ul className="client-doc-quality" aria-label="Automated document checks">{item.quality_flags.map(flag=><li key={flag}>{clientDocumentQuality[flag]}</li>)}</ul>}
            {item.disposal_status==="Requested"&&<small>Deletion request under review.</small>}
            {staff&&item.hold_id&&<small>Legal hold active.</small>}
            {isOpen&&<div className="client-doc-history">
              {!data.history.length&&<p>Loading version history…</p>}
              {data.history.map(version=><div key={version.id}><span><strong>Version {version.version}</strong><small>{version.filename} · {pretty(version.submitted_at)}{staff?` · ${version.scan_status}`:""}</small>{version.submitted_expiry_on&&<small>Reported expiry · {prettyDay(version.submitted_expiry_on)}</small>}{!!version.quality_flags?.length&&<small>{version.quality_flags.map(flag=>clientDocumentQuality[flag]).join(" ")}</small>}</span>{!unavailable&&<button type="button" className="btn btn-outline btn-small" onClick={()=>setViewer({item,version})}>Secure preview</button>}</div>)}
              {staff&&!!data.events.length&&<details><summary>Audit history</summary><ul>{data.events.map(event=><li key={event.id}><strong>{event.action}</strong> · {event.actor_name??event.actor_kind} · {pretty(event.occurred_at)}{event.detail&&<small>{event.detail}</small>}</li>)}</ul></details>}
              {staff&&!!data.reviewNotes?.length&&<details><summary>Staff-only notes</summary><ul>{data.reviewNotes.map(note=><li key={note.id}>
                <strong>{note.employee_name}</strong> · {pretty(note.created_at)} · Version {note.document_version}<small>{note.note}</small>
              </li>)}</ul></details>}
            </div>}
          </li>;
        })}</ul>
      </section>
      </div>
    </>}
    {configureWatermark&&data?.watermark&&<ClientDocumentWatermarkSettings caseId={caseId} value={data.watermark} onClose={()=>setConfigureWatermark(false)} onSaved={message=>{setConfigureWatermark(false);setNotice(message);void reload();onChanged?.();}}/>}
    {viewer&&!masked&&<SecureDocumentViewer key={viewer.version.id} item={viewer.item} version={viewer.version} caseId={caseId} staff={staff} canDownload={!!data?.canDownload} close={()=>setViewer(null)}/>}
    {action&&<dialog ref={dialog} className="client-doc-dialog" aria-label={labels[action.type]} onCancel={closeAction}>
      <header><div><h2>{labels[action.type]}</h2>{action.item&&<p>{action.item.filename}</p>}</div><button type="button" className="icon-button" aria-label="Close" onClick={closeAction}><Icon name="close"/></button></header>
      <form method="post" className="client-doc-decision" onSubmit={apply}>
        {action.type==="policy"?<>
          <label>Retention for new documents (days)<input name="retention" type="number" min={1} max={36500} defaultValue={data?.policy?.retain_days??365} required/></label>
          <label>Reviewed policy basis<textarea name="basis" maxLength={1500} defaultValue={data?.policy?.policy_basis??""} required/></label>
          <label className="client-doc-check"><input name="download" type="checkbox" defaultChecked={data?.policy?.client_download}/> Allow clients to download their own originals after password confirmation</label>
        </>:action.type==="template-save"?<>
          <label>Document title<input name="title" maxLength={150} defaultValue={action.template?.title} required/></label>
          <label>Applicant instructions<textarea name="instructions" maxLength={2000} defaultValue={action.template?.instructions} required/></label>
          <label>Required upload category<select name="expectedCategory" defaultValue={action.template?.expected_category??""}><option value="">Any supported category</option>{clientDocumentCategories.map(category=><option key={category}>{category}</option>)}</select></label>
          <label>Days to submit after assignment<input name="dueDays" type="number" min={0} max={366} defaultValue={action.template?.due_days??7} required/></label>
          <label className="client-doc-check"><input name="enabled" type="checkbox" defaultChecked={action.template?.enabled??true}/> Active for future checklists</label>
        </>:action.type==="template-apply"?<p>This adds active requirements that are missing from the case and tells the applicant to check their document list.</p>
        :action.type==="staff-note"?<label>Internal note<textarea name="internalNote" maxLength={2000} required/></label>
        :action.type==="review"?<>
          <label>Review decision<select name="decision" defaultValue={data?.upgraded?"Verified":"Accepted"}>
            {(data?.upgraded?["Verified","Under review","Rejected","Replacement requested"]:["Accepted","Replacement requested"]).map(decision=><option key={decision}>{decision}</option>)}
          </select></label>
          <label>Verified expiry date (optional)<input type="date" name="expiry" defaultValue={action.item?.verified_expiry_on??action.item?.submitted_expiry_on??""}/></label>
          <label>{action.item?.applicant_visible===false?"Review reason":"Applicant-visible review note"}
            <textarea name="reason" maxLength={1000} required={!data?.upgraded}/>
            {data?.upgraded&&<small>A reason is required for rejection or replacement.</small>}
          </label>
          {data?.upgraded&&<label>Staff-only note (optional)<textarea name="internalNote" maxLength={2000}/></label>}
        </>:<>
          {action.type==="decide-deletion"&&<label>Deletion decision<select name="decision"><option>Declined</option><option>Approved</option></select></label>}
          {action.type==="decide-deletion"&&<p>Approval requires eligible retention dates and applies to all versions of this document. A legal hold blocks disposal.</p>}
          <label>Reason<textarea name="reason" minLength={1} maxLength={1200} required/></label>
        </>}
        {actionError&&<p className="form-error" role="alert">{actionError}</p>}
        <button className="btn btn-blue" type="submit" disabled={busy}>{busy?"Saving…":action.type==="template-apply"?"Apply template":"Save"}</button>
      </form>
    </dialog>}
  </div>;
}

export function ClientDocuments({caseId,masked}:{caseId:string;masked?:boolean}){return <ClientCaseDocuments staff={false} caseId={caseId} masked={masked}/>;}
export function StaffClientDocuments({caseId,onChanged}:{caseId:string;onChanged?:()=>void}){return <ClientCaseDocuments staff caseId={caseId} onChanged={onChanged}/>;}
