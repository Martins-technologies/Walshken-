"use client";

import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Icon } from "./brand";
import { ActionForm, api, dateText, options, Quick, value, type RecordRow } from "./ui";
import styles from "./staff-chat-tools.module.css";

export function ChatDialog({title,onClose,children,className,dismissible=true}:{title:string;onClose:()=>void;children:ReactNode;className?:string;dismissible?:boolean}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const heading=useId();
  useEffect(()=>{
    const previous=document.activeElement instanceof HTMLElement?document.activeElement:null;
    const node=dialog.current;
    node?.showModal();
    node?.querySelector<HTMLElement>("[data-dialog-initial-focus]")?.focus();
    return()=>{
      node?.close();
      if(previous?.isConnected)previous.focus({preventScroll:true});
    };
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

export const chatAvatarNames=[
  ["initials","Initials"],["group","People"],["work","Work"],["notice","Announcement"],["project","Project"],["shield","Private"],
] as const;
const avatarIcons:Record<string,string>={group:"users",work:"briefcase",notice:"bell",project:"project",shield:"shield"};
const reportCategories=["Harassment","Confidential information","Spam","Other"];
const inlinePattern=/(\[[^\]\n]{1,120}\]\(https?:\/\/[^\s()]+\)|https?:\/\/[^\s<>{}\[\]]+|\*\*[^*\n]+\*\*|~~[^~\n]+~~|\+\+[^+\n]+\+\+|`[^`\n]+`|\*[^*\n]+\*|@\{(?:Team|Department|Group): [^{}\r\n]{1,100}\}|@[\p{L}\p{N}][\p{L}\p{N}_.-]{0,30})/giu;
const plainPattern=/(https?:\/\/[^\s<>{}\[\]]+|@\{(?:Team|Department|Group): [^{}\r\n]{1,100}\}|@[\p{L}\p{N}][\p{L}\p{N}_.-]{0,30})/giu;

export function ChatAvatar({appearance,title,fallback}:{appearance:string;title:string;fallback:string}){
  if(appearance==="initials")return <>{title.split(/\s+/).slice(0,2).map(token=>token.slice(0,1)).join("").toUpperCase().slice(0,2)||"#"}</>;
  return <Icon name={avatarIcons[appearance]??fallback} size={20}/>;
}

export function ChatProfilePhoto({conversation,employee,onlyInitials=false,children}:{conversation:string;employee:string;onlyInitials?:boolean;children:ReactNode}){
  const [failed,setFailed]=useState(false);
  useEffect(()=>setFailed(false),[conversation,employee]);
  if(!conversation||!employee||failed||onlyInitials)return <>{children}</>;
  const query=new URLSearchParams({conversation,employee});
  return <img alt="" loading="lazy" className={styles.photo} src={"/api/staff-chat-avatar?"+query.toString()} onError={()=>setFailed(true)}/>;
}

function safeLink(href:string) {
  if(href.length>1500||/[\u0000-\u0020]/.test(href))return null;
  try{
    const url=new URL(href);
    return ["http:","https:"].includes(url.protocol)&&url.hostname&&!url.username&&!url.password?url:null;
  }catch{return null;}
}

function renderedLink(href:string,label:string) {
  const url=safeLink(href);
  return url?<a className={styles.link} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer"
    href={url.href} title={url.hostname}>{label}<span className="sr-only"> · External link to {url.hostname}</span></a>:label;
}

function inline(text:string,formatted:boolean){
  const regex=formatted?inlinePattern:plainPattern;
  return text.split(regex).map((value,index)=>{
    let rendered:ReactNode=value;
    if(index%2){
      const link=formatted?value.match(/^\[([^\]]+)\]\((https?:\/\/[^\s()]+)\)$/i):null;
      if(link)rendered=renderedLink(link[2],link[1]);
      else if(/^https?:\/\//i.test(value)){
        const address=value.replace(/[)!?.,;:]+$/,"");
        rendered=<>{renderedLink(address,address)}{value.slice(address.length)}</>;
      }else if(value.startsWith("@{")){
        const [kind,...name]=value.slice(2,-1).split(": ");
        rendered=<mark className={styles.mention} title={kind}>{"@"+name.join(": ")}</mark>;
      }else if(value.startsWith("@"))rendered=<mark className={styles.mention}>{value}</mark>;
      else if(value.startsWith("**"))rendered=<strong>{value.slice(2,-2)}</strong>;
      else if(value.startsWith("~~"))rendered=<s>{value.slice(2,-2)}</s>;
      else if(value.startsWith("++"))rendered=<u>{value.slice(2,-2)}</u>;
      else if(value.startsWith("*"))rendered=<em>{value.slice(1,-1)}</em>;
      else if(value.startsWith("`"))rendered=<code>{value.slice(1,-1)}</code>;
    }
    return <Fragment key={index}>{rendered}</Fragment>;
  });
}

export function ChatRichBody({text,format}:{text:string;format:unknown}){
  if(format!=="formatted")return <p className={styles.body}>{inline(text,false)}</p>;
  const sections:{kind:"text"|"ul"|"ol";lines:string[]}[]=[];
  for(const source of text.replace(/\r\n/g,"\n").split("\n")){
    const item=source.match(/^\s*([-*]|\d+\.) ([^\n]*)$/);
    const kind=item?(/^\d/.test(item[1])?"ol":"ul"):"text";
    const before=sections.at(-1);
    if(before?.kind===kind)before.lines.push(item?.[2]??source);
    else sections.push({kind,lines:[item?.[2]??source]});
  }
  return <div className={styles.body}>{sections.map((group,index)=>{
    if(group.kind==="text")return <p key={index}>{group.lines.map((line,i)=><Fragment key={i}>{i>0&&<br/>}{inline(line,true)}</Fragment>)}</p>;
    const Tag=group.kind;
    return <Tag key={index}>{group.lines.map((line,i)=><li key={i}>{inline(line,true)}</li>)}</Tag>;
  })}</div>;
}

export function ChatAttachmentPreview({target,title}:{target:string;title:string}){
  const [page,setPage]=useState(1),[pages,setPages]=useState(1),[image,setImage]=useState(""),[error,setError]=useState("");
  const [visible,setVisible]=useState(true),[retry,setRetry]=useState(0);
  useEffect(()=>{
    const view=()=>setVisible(document.visibilityState==="visible");
    document.addEventListener("visibilitychange",view);
    view();
    return()=>document.removeEventListener("visibilitychange",view);
  },[]);
  useEffect(()=>{
    const controller=new AbortController();let temporary="";
    setImage("");setError("");
    if(!visible)return;
    async function load(){
      try{
        const request=await fetch("/api/documents/access",{method:"POST",headers:{"Content-Type":"application/json"},
          body:JSON.stringify({id:target,purpose:"view"}),signal:controller.signal,cache:"no-store"});
        const permission=await request.json();
        if(!request.ok)throw new Error(permission.error??"Unable to verify document access.");
        const url=new URL(permission.url,window.location.origin);
        if(url.origin!==window.location.origin||url.pathname!=="/api/documents/content")throw new Error("Preview link unavailable.");
        url.searchParams.set("page",String(page));
        const result=await fetch(url,{cache:"no-store",signal:controller.signal});
        if(!result.ok||!result.headers.get("content-type")?.startsWith("image/"))throw new Error("Unable to open this protected preview.");
        const content=await result.blob();
        if(!controller.signal.aborted){temporary=URL.createObjectURL(content);setImage(temporary);setPages(Number(permission.pages)||1);}
      }catch(reason){if(!controller.signal.aborted)setError((reason as Error).message);}
    }
    void load();
    return()=>{controller.abort();if(temporary)URL.revokeObjectURL(temporary);};
  },[target,page,visible,retry]);
  if(!visible)return <p role="status">The preview is hidden while this tab is inactive.</p>;
  return <><div className={styles.pagination}>
    <button type="button" className="btn btn-outline btn-small" disabled={page<=1} onClick={()=>setPage(page-1)}>Previous</button>
    <span>Page {page} of {pages}</span>
    <button type="button" className="btn btn-outline btn-small" disabled={page>=pages} onClick={()=>setPage(page+1)}>Next</button>
  </div>{error?<><p role="alert" className="form-error">{error}</p><button type="button" className="btn btn-outline btn-small" onClick={()=>setRetry(n=>n+1)}>Recheck access</button></>:image?
    <img className={styles.documentPreview} src={image} alt={`Page ${page} of ${title}`} draggable={false}/>:<p role="status">Preparing protected preview…</p>}
    <a className={styles.link} href={"/staff/documents?document="+encodeURIComponent(target)}>Open in Documents</a>
  </>;
}

export const chatDecorations=[
  {id:"bold",label:"Bold",glyph:"B",before:"**",after:"**",sample:"bold text"},
  {id:"italic",label:"Italic",glyph:"I",before:"*",after:"*",sample:"italic text"},
  {id:"underline",label:"Underline",glyph:"U",before:"++",after:"++",sample:"underlined text"},
  {id:"strike",label:"Strikethrough",glyph:"S",before:"~~",after:"~~",sample:"struck text"},
  {id:"bullet",label:"Bulleted list",glyph:"•",before:"- ",after:"",sample:"List item"},
  {id:"number",label:"Numbered list",glyph:"1.",before:"1. ",after:"",sample:"List item"},
  {id:"link",label:"Link",glyph:"↗",before:"[",after:"](https://)",sample:"Link name"},
  {id:"code",label:"Code",glyph:"<>",before:"`",after:"`",sample:"code"},
] as const;
export type ChatDecoration=(typeof chatDecorations)[number];
const commonEmoji=["🙂","👍","🎉","✅","🙌","❤️","👏","👋","🙏","🤝","👀","💡","📌","📆","⭐","🚀"];
export function ChatTools({advanced,emoji,changeAdvanced,changeEmoji,format,insert,canAnnounce,canPrioritize,announcement,setAnnouncement,priority,setPriority,disabled}:{
  advanced:boolean;emoji:boolean;changeAdvanced:()=>void;changeEmoji:()=>void;format:(item:ChatDecoration)=>void;insert:(text:string)=>void;
  canAnnounce:boolean;canPrioritize?:boolean;announcement:boolean;setAnnouncement:(enabled:boolean)=>void;priority:boolean;setPriority:(enabled:boolean)=>void;disabled:boolean;
}){
  return <div className={styles.tools}>
    <button type="button" className={styles.smallButton} aria-pressed={advanced} onClick={changeAdvanced} disabled={disabled}>Format</button>
    <button type="button" className={styles.smallButton} aria-pressed={emoji} onClick={changeEmoji} disabled={disabled}>Emoji</button>
    {canAnnounce&&<button type="button" className={styles.smallButton} aria-pressed={announcement} onClick={()=>setAnnouncement(!announcement)} disabled={disabled}>Announcement</button>}
    {(announcement||canPrioritize)&&<label className={styles.priority}><input type="checkbox" checked={priority} onChange={event=>setPriority(event.target.checked)} disabled={disabled}/> Important</label>}
    {advanced&&<div className={styles.formatBar} aria-label="Message formatting">{chatDecorations.map(item=><button className={styles.smallButton} type="button" key={item.id}
      aria-label={item.label} title={item.label} data-format={item.id} disabled={disabled} onMouseDown={e=>e.preventDefault()} onClick={()=>format(item)}>{item.glyph}</button>)}</div>}
    {emoji&&<div className={styles.formatBar} aria-label="Choose an emoji">{commonEmoji.map(item=><button className={styles.smallButton} type="button"
      key={item} aria-label={item} disabled={disabled} onMouseDown={e=>e.preventDefault()} onClick={()=>insert(item)}>{item}</button>)}</div>}
  </div>;
}

export function ChatMetadataForm({channel,members,metadata,moderators,teams,canAssign,canChangeTeam,refresh}:{channel:RecordRow;members:RecordRow[];metadata?:RecordRow;
  moderators:string[];teams:RecordRow[];canAssign:boolean;canChangeTeam:boolean;refresh:()=>void}){
  const canDiscover=["Company","Department","Project","Group"].includes(String(channel.kind));
  const visibilityChoices: [string,string][]=[["Private","Members only"],["Restricted","Invitation only"],...(canDiscover?[["Discoverable","Discoverable in the permitted scope"] as [string,string]]:[])];
  const selectedTeam=teams.some(team=>team.id===metadata?.team_id)?String(metadata?.team_id):"";
  return <>
    <ActionForm path="messages/chat-metadata" fields={[
      {name:"title",label:"Name",value:channel.title,required:true},
      {name:"description",label:"Description",type:"textarea",value:metadata?.description},
      {name:"avatar",label:"Avatar",options:chatAvatarNames.map(([key,label])=>[key,label]),value:metadata?.avatar||"initials",required:true},
      ...(canAssign?[
        {name:"visibility",label:"Visibility",options:visibilityChoices,value:metadata?.visibility||(channel.kind==="Project"?"Discoverable":"Private"),required:true},
      ]:[]),
      ...(canAssign&&canChangeTeam?[{name:"team",label:"Organizational team",options:options(teams),value:selectedTeam}]:[]),
    ]} extra={{conversation:channel.id,...(!canAssign?{visibility:metadata?.visibility??"Private"}:{}),...(!canAssign||!canChangeTeam?{team:metadata?.team_id??""}:{})}}
      submit="Save conversation settings" refresh={refresh} reset={false}/>
    {canAssign&&<section className={styles.settingsPart}>
      <h3>Moderators</h3>
      {moderators.length?<ul className={styles.resultList}>{moderators.map(member=><li key={member}><span>{members.find(row=>row.id===member)?.name??"Conversation member"}</span>
        <Quick path="messages/chat-moderator" data={{conversation:channel.id,employee:member,operation:"remove"}} refresh={refresh}>Remove</Quick></li>)}</ul>:<p>The owner moderates this conversation.</p>}
      {members.some(row=>row.id!==channel.created_by&&!moderators.includes(String(row.id)))&&<ActionForm
        path="messages/chat-moderator" fields={[{name:"employee",label:"Member",required:true,options:options(members.filter(row=>row.id!==channel.created_by&&!moderators.includes(String(row.id))))}]}
        extra={{conversation:channel.id,operation:"add"}} submit="Appoint moderator" refresh={refresh}/>}
    </section>}
  </>;
}
export function ReportMessageForm({conversation,message,close,refresh}:{conversation:string;message:RecordRow;close:()=>void;refresh:()=>void}){
  return <>
    <p className={styles.helper}>The moderation team will review this message. Your report is confidential.</p>
    <ActionForm path="messages/chat-report" fields={[
      {name:"category",label:"Category",options:reportCategories.map(text=>[text,text]),required:true},
      {name:"detail",label:"Additional details",type:"textarea"},
    ]} extra={{conversation,message:message.id}} submit="Submit report" refresh={refresh} onDone={close}/>
  </>;
}

export function AnnouncementReadership({conversation,message}:{conversation:string;message:string}) {
  const [entry,setEntry]=useState<{delivered:number;read:number}|null>(null),[error,setError]=useState("");
  const [check,setCheck]=useState(0);
  useEffect(()=>{
    let open=true;
    api("messages/chat-announcement-stats",{conversation,message}).then(data=>{
      if(open){setEntry(data);setError("");}
    },reason=>{if(open)setError((reason as Error).message);});
    return()=>{open=false;};
  },[conversation,message,check]);
  return <>
    {error?<p className="form-error" role="alert">{error}</p>:entry?<dl className={styles.readership} aria-live="polite">
      <div><dt>Delivered</dt><dd>{entry.delivered}</dd></div>
      <div><dt>Read</dt><dd>{entry.read}</dd></div>
    </dl>:<p role="status">Loading readership…</p>}
    <p className={styles.helper}>Counts include confirmed receipts from current active members.</p>
    <button className="btn btn-outline btn-small" type="button" onClick={()=>setCheck(value=>value+1)}>Refresh counts</button>
  </>;
}

export function NamedMentionPicker({conversation,insert}:{conversation:string;insert:(token:string)=>void}) {
  const [open,setOpen]=useState(false),[term,setTerm]=useState(""),[query,setQuery]=useState("");
  const [targets,setTargets]=useState<{kind:string;name:string;token:string}[]|null>(null),[error,setError]=useState("");
  useEffect(()=>{
    if(!open)return;
    let active=true;
    setTargets(null);setError("");
    api("messages/chat-mention-targets",{conversation,query}).then(data=>{
      if(active){setTargets(data.targets);setError("");}
    },reason=>{if(active)setError((reason as Error).message);});
    return()=>{active=false;};
  },[conversation,open,query]);
  return <div>
    <button type="button" className={styles.smallButton} aria-expanded={open} onClick={()=>setOpen(value=>!value)}>Mention a team or group</button>
    {open&&<div className={`${styles.settingsPart} ${styles.mentionPicker}`}>
      <label>Search teams, departments, or groups<input type="search" value={term} maxLength={100} onChange={event=>setTerm(event.target.value)}
        onKeyDown={event=>{if(event.key==="Enter"){event.preventDefault();setQuery(term.trim());}else if(event.key==="Escape")setOpen(false);}}/></label>
      <button type="button" className="btn btn-outline btn-small" onClick={()=>setQuery(term.trim())}>Search</button>
      {error&&<p className="form-error" role="alert">{error}</p>}
      {!targets&&!error?<p role="status">Finding eligible groups…</p>:targets?.length?<ul className={styles.resultList}>
        {targets.map(target=><li key={target.token}><div><strong>{target.name}</strong><small>{target.kind}</small></div>
          <button type="button" className="btn btn-outline btn-small" onClick={()=>{insert(target.token);setOpen(false);}}>Mention</button></li>)}
      </ul>:!error&&<p>No matching groups in your scope.</p>}
    </div>}
  </div>;
}

export function ChatReportQueue({timeZone,onChanged}:{timeZone:string;onChanged:()=>void}){
  const [page,setPage]=useState(1),[rows,setRows]=useState<RecordRow[]|null>(null),[more,setMore]=useState(false);
  const [review,setReview]=useState<RecordRow|null>(null),[item,setItem]=useState<RecordRow|null>(null),[version,refresh]=useState(0);
  const [error,setError]=useState("");
  useEffect(()=>{
    let current=true;
    api("messages/chat-report-review",{operation:"list",page}).then(result=>{
      if(!current)return;
      setRows(result.rows);setMore(result.more);setError("");
    },reason=>{if(current)setError((reason as Error).message);});
    return()=>{current=false;};
  },[page,version]);
  return <>
    {error&&<p role="alert" className="form-error">{error}</p>}
    {!rows&&!error?<p role="status">Loading reports…</p>:rows?.length?<ul className={styles.resultList}>
      {rows.map(row=><li key={value(row,"id")}><div><strong>{row.category}</strong><small>{row.conversation??"Conversation unavailable"} · {dateText(row.created_at,true,timeZone)} · {row.status}</small></div>
        <button type="button" className="btn btn-outline btn-small" onClick={()=>{setReview(row);setItem(null);}}>Review</button></li>)}</ul>:!error&&<p>No message reports.</p>}
    {(page>1||more)&&<div className={styles.pagination}>
      <button type="button" className="btn btn-outline btn-small" disabled={page===1} onClick={()=>setPage(page-1)}>Previous</button>
      <span>Page {page}</span>
      <button type="button" className="btn btn-outline btn-small" disabled={!more} onClick={()=>setPage(page+1)}>Next</button>
    </div>}
    {review&&!item&&<ActionForm key={value(review,"id")} path="messages/chat-report-review"
      fields={[{name:"reason",label:"Reason for opening confidential details",type:"textarea",required:true}]}
      extra={{operation:"open",id:review.id}} submit="Open report" refresh={()=>{}} onDone={result=>setItem((result as typeof result & {item:RecordRow}).item)}/>}
    {item&&<section className={styles.settingsPart}>
      <h3>{item.category}</h3><p>Reported by {item.reporter} · {dateText(item.created_at,true,timeZone)}</p>
      {item.detail&&<p>{item.detail}</p>}
      {item.message?<blockquote className={styles.quote}>{item.message}</blockquote>:<p>The original message is unavailable.</p>}
      {item.status==="Pending"?<ActionForm path="messages/chat-report-review" fields={[
        {name:"status",label:"Decision",options:[["Reviewed","Reviewed"],["Dismissed","Dismissed"]],required:true},
        {name:"decision",label:"Resolution details",type:"textarea",required:true},
      ]} extra={{operation:"decide",id:item.id}} submit="Save decision" refresh={()=>{refresh(n=>n+1);onChanged();}} onDone={()=>{setReview(null);setItem(null);}}/>:<p>{item.decision??item.status}</p>}
    </section>}
  </>;
}

export function DiscoverChannels({open,refresh}:{open:(channel:string)=>void;refresh:()=>void}){
  const [rows,setRows]=useState<RecordRow[]|null>(null),[query,setQuery]=useState(""),[filter,setFilter]=useState("");
  const [error,setError]=useState(""),[working,setWorking]=useState("");
  useEffect(()=>{
    let current=true;
    api("messages/chat-discover",{query:filter}).then(result=>{
      if(current){setRows(result.channels);setError("");}
    },reason=>{if(current)setError((reason as Error).message);});
    return()=>{current=false;};
  },[filter]);
  async function join(channel:string){
    setWorking(channel);setError("");
    try{const result=await api("messages/chat-join",{conversation:channel});open(result.id);refresh();}
    catch(reason){setError((reason as Error).message);}
    finally{setWorking("");}
  }
  return <>
    <form method="post" className={styles.search} onSubmit={event=>{event.preventDefault();setFilter(query.trim());}}>
      <label>Find an available channel<input type="search" maxLength={100} value={query} onChange={event=>setQuery(event.target.value)}/></label>
      <button type="submit" className="btn btn-outline btn-small">Search</button>
    </form>
    {error&&<p className="form-error" role="alert">{error}</p>}
    {!rows&&!error?<p role="status">Finding channels…</p>:rows?.length?<ul className={styles.resultList}>{rows.map(row=><li key={value(row,"id")}>
      <div><strong>{row.title}</strong><small>{row.team?row.team+" · ":""}{row.kind}</small>{row.description&&<p>{row.description}</p>}</div>
      <button type="button" className="btn btn-outline btn-small" disabled={!!working} onClick={()=>void join(String(row.id))}>{working===row.id?"Joining…":"Join"}</button>
    </li>)}</ul>:!error&&<p>No channels to join.</p>}
  </>;
}
