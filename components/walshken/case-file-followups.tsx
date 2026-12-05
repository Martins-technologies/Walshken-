"use client";

import { useEffect, useState, type FormEvent } from "react";
import { ArrowRight, CalendarClock, History } from "lucide-react";
import { caseFollowupStatuses, type CaseFollowup, type CaseFollowupBucket, type CaseFollowupData, type CaseFollowupOptions } from "@/lib/walshken/client-case-followup-types";
import { meetingLocalStamp } from "@/lib/walshken/meeting-time";
import { dateText, FieldInput, Status, type Field } from "./ui";
import styles from "./client-casework.module.css";

const filters: readonly (readonly [CaseFollowupBucket,string])[] = [
  ["all","All follow-ups"],["upcoming","Upcoming"],["overdue","Overdue"],["completed","Completed"],["cancelled","Cancelled"],
];
const closedStatus = (status:string) => status === "Completed" || status === "Cancelled";
const url = (row:CaseFollowup) => "/staff/client-casework?" + new URLSearchParams({case:row.caseId,tab:"followups",followup:row.id});

async function followupRequest<T>(params: URLSearchParams, signal: AbortSignal): Promise<T> {
  const response = await fetch("/api/client-case-followups?"+params,{cache:"no-store",signal});
  const result = await response.json();
  if (!response.ok) throw Error(result.error || "Follow-ups could not be loaded.");
  return result;
}

type Submit = (action:string, body:Record<string,unknown>)=>Promise<void>;

function useFollowups<T>(query: string, revision: number) {
  const [loaded,setLoaded] = useState<{query:string; data?:T; error?:string}>();
  useEffect(()=>{
    const controller = new AbortController();
    followupRequest<T>(new URLSearchParams(query),controller.signal)
      .then(data=>{if (!controller.signal.aborted) setLoaded({query,data});})
      .catch(error=>{if (!controller.signal.aborted) setLoaded({query,error:(error as Error).message});});
    return ()=>controller.abort();
  },[query,revision]);
  return loaded?.query === query ? loaded : undefined;
}

function FollowupForm({fields,initial,action,label,submit}: {
  fields: Field[]; initial?: Record<string,unknown>; action:string; label:string; submit:Submit;
}) {
  const [busy,setBusy] = useState(false), [error,setError] = useState("");
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    setBusy(true);
    setError("");
    try {
      await submit(action,{...Object.fromEntries(new FormData(form)),...initial});
      if (action === "create") form.reset();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return <form className={styles.form} method="post" aria-busy={busy} onSubmit={save}>
    {fields.length>0 && <div className={styles.fields}>{fields.map(field=><FieldInput field={field} key={field.name}/>)}</div>}
    <button className="btn btn-blue btn-small" disabled={busy} type="submit">{busy?"Saving…":label}</button>
    {error && <p role="alert" className="form-error">{error}</p>}
  </form>;
}

function editFields(data: CaseFollowupData, row?:CaseFollowup): Field[] {
  const choices = (values:string[], selected?:string) => selected && !values.includes(selected)
    ? [...values,[selected,`${selected} (retired)`] as const] : values;
  return [
    {name:"title",label:"Follow-up title",required:true,max:150,value:row?.title},
    {name:"kind",label:"Follow-up type",required:true,options:choices(data.taskTypes,row?.kind),value:row?.kind ?? data.taskTypes[0]},
    {name:"employee",label:"Assigned case team member",required:true,options:data.staff.map(item=>[item.id,item.name] as const),value:row?.employeeId},
    {name:"priority",label:"Priority",required:true,options:choices(data.priorities,row?.priority),
      value:row?.priority ?? (data.priorities.includes("Normal") ? "Normal" : data.priorities[0])},
    {name:"timeZone",label:"Time zone",required:true,max:70,value:row?.timeZone ?? data.timeZone,placeholder:"America/Edmonton"},
    {name:"dueLocal",label:"Due date and time",type:"datetime-local",required:true,value:row ? meetingLocalStamp(row.dueAt,row.timeZone) : undefined},
    {name:"reminderLocal",label:"In-app reminder date and time",type:"datetime-local",value:row?.reminderAt ? meetingLocalStamp(row.reminderAt,row.timeZone) : undefined},
    {name:"description",label:"Description",type:"textarea",max:3000,value:row?.description},
    {name:"instructions",label:"Internal instructions",type:"textarea",max:3000,value:row?.instructions},
  ];
}

function FollowupCard({row,data,submit,focused}: {row:CaseFollowup; data:CaseFollowupData; submit:Submit; focused:boolean}) {
  const history = data.events.filter(event=>event.followupId===row.id);
  const open = !closedStatus(row.status);
  const canChange = !data.closed && (data.canManage || row.employeeId===data.viewerId);
  const identity = {id:row.id,revision:row.revision};
  const editableStatus = caseFollowupStatuses.filter(status=>status!==row.status && (data.canManage || status!=="Cancelled"));
  return <article id={"followup-"+row.id} className={styles.entry} aria-label={row.title}>
    <header><strong>{row.title}</strong><span><Status>{row.status}</Status>{row.overdue && <> <Status>Overdue</Status></>}</span></header>
    <p>{row.kind} · {row.staffName} · {row.priority} priority · Due {dateText(row.dueAt,true,row.timeZone)}</p>
    {row.reminderAt && <small>In-app reminder {dateText(row.reminderAt,true,row.timeZone)}</small>}
    {row.description && <p className={styles.copy}>{row.description}</p>}
    {row.instructions && <p className={styles.copy}><strong>Internal instructions</strong><br/>{row.instructions}</p>}
    {row.completedAt && <small>Completed {dateText(row.completedAt,true,row.timeZone)}</small>}
    {canChange && open && <details className={styles.disclosure} open={focused || undefined}>
      <summary>Update progress</summary><div>
        <FollowupForm key={row.revision} action="status" label="Save status" submit={submit} initial={identity} fields={[
          {name:"status",label:"Status",required:true,options:editableStatus.filter(status=>status!=="Cancelled")},
          {name:"note",label:"Progress note",type:"textarea",max:1000},
        ]}/>
      </div>
    </details>}
    {data.canManage && open && <>
      <details className={styles.disclosure}><summary>Edit assignment, due time or reminder</summary><div>
        <FollowupForm key={row.revision} action="edit" label="Save follow-up" submit={submit} initial={identity} fields={editFields(data,row)}/>
      </div></details>
      <details className={styles.disclosure}><summary>Cancel follow-up</summary><div>
        <FollowupForm key={row.revision} action="status" label="Confirm cancellation" submit={submit} initial={{...identity,status:"Cancelled"}}
          fields={[{name:"note",label:"Cancellation reason",required:true,type:"textarea",max:1000}]}/>
      </div></details>
    </>}
    {data.canManage && !open && <details className={styles.disclosure}><summary>Reopen follow-up</summary><div>
      <FollowupForm key={row.revision} action="status" label="Reopen follow-up" submit={submit} initial={{...identity,status:"Pending"}}
        fields={[{name:"note",label:"Reopening reason",required:true,type:"textarea",max:1000}]}/>
    </div></details>}
    {history.length>0 && <details className={styles.disclosure}><summary><History size={15} aria-hidden/> Recent changes</summary><div>
      <ol>{history.map(event=><li key={event.id}>
        <strong>{event.action}</strong> · {event.actorName} · {dateText(event.createdAt,true,row.timeZone)}
        <p>{event.status} · {event.staffName} · Due {dateText(event.dueAt,true,row.timeZone)}</p>
        {event.details && <p className={styles.copy}>{event.details}</p>}
      </li>)}</ol>
    </div></details>}
  </article>;
}

export function StaffCaseFollowups({caseId,onChange}: {caseId:string; onChange?:()=>void}) {
  const [focused,setFocused] = useState(()=>typeof window === "undefined" ? "" : new URLSearchParams(window.location.search).get("followup") ?? "");
  const [page,setPage] = useState(1), [bucket,setBucket] = useState<CaseFollowupBucket>("all");
  const [revision,setRevision] = useState(0), [notice,setNotice] = useState("");
  const query = new URLSearchParams({case:caseId,bucket,page:String(page),...(focused?{followup:focused}:{})});
  const loaded = useFollowups<CaseFollowupData>(query.toString(),revision);
  const data = loaded?.data;

  async function submit(action: string, fields: Record<string,unknown>) {
    const response = await fetch("/api/client-case-followups",{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({...fields,action,case:caseId})});
    const result = await response.json();
    if (!response.ok) throw Error(result.error || "The follow-up could not be saved.");
    setNotice(result.message);
    if (action === "create") { setFocused(""); setBucket("all"); setPage(1); }
    setRevision(value=>value+1);
    onChange?.();
  }

  return <section className={styles.card} aria-label="Case follow-ups">
    <h3><CalendarClock size={18} aria-hidden/> Case follow-ups</h3>
    <p>Work assigned to the case team. Applicants cannot view these follow-ups or internal instructions.</p>
    {notice && <p role="status" className="form-success">{notice}</p>}
    {!loaded && <p role="status">Loading follow-ups…</p>}
    {loaded?.error && <><p role="alert" className="form-error">{loaded.error}</p><button className="btn btn-outline btn-small" onClick={()=>setRevision(value=>value+1)}>Retry</button></>}
    {data && <>
      {data.closed && <p>This case is closed. Its follow-up history remains available.</p>}
      {data.canManage && (data.staff.length ? <details className={styles.disclosure}><summary>Assign a follow-up</summary><div>
        <FollowupForm action="create" label="Assign follow-up" submit={submit} fields={editFields(data)}/>
      </div></details> : <p>Assign an active case team member before creating a follow-up.</p>)}
      <div className={styles.fields}>
        <label>Show <select value={bucket} onChange={event=>{setFocused("");setPage(1);setBucket(event.target.value as CaseFollowupBucket);}}>
          {filters.map(([value,label])=><option key={value} value={value}>{label}</option>)}
        </select></label>
        {focused && <button type="button" className="btn btn-outline btn-small" onClick={()=>{setFocused("");setBucket("all");setPage(1);}}>Show the full case list</button>}
      </div>
      {data.rows.length ? data.rows.map(row=><FollowupCard key={row.id} row={row} data={data} submit={submit} focused={focused===row.id}/>)
        : <p>{focused?"This follow-up is unavailable in this case.":"No follow-ups match this view."}</p>}
      {(page>1 || data.hasNext) && <div className={styles.caseTabs} aria-label="Follow-up pages">
        <button type="button" disabled={page===1} onClick={()=>setPage(value=>value-1)}>Previous</button><span>Page {page}</span>
        <button type="button" disabled={!data.hasNext} onClick={()=>setPage(value=>value+1)}>Next</button>
      </div>}
    </>}
  </section>;
}

export function StaffAssignedCaseFollowups() {
  const [page,setPage] = useState(1), [revision,setRevision] = useState(0);
  const loaded = useFollowups<CaseFollowupData>(new URLSearchParams({page:String(page),bucket:"open"}).toString(),revision);
  return <section className={styles.card} aria-label="My case follow-ups">
    <h3><CalendarClock size={18} aria-hidden/> My case follow-ups</h3>
    <p>Due actions in cases you are authorized to work on.</p>
    {!loaded && <p role="status">Loading case follow-ups…</p>}
    {loaded?.error && <><p role="alert" className="form-error">{loaded.error}</p>
      <button type="button" className="btn btn-outline btn-small" onClick={()=>setRevision(value=>value+1)}>Retry</button></>}
    {loaded?.data?.rows.map(row=><div key={row.id} className={styles.entry}>
      <header><strong>{row.title}</strong><Status>{row.overdue?"Overdue":row.status}</Status></header>
      <p>{row.caseReference} · Due {dateText(row.dueAt,true,row.timeZone)}</p>
      <a className="text-link" href={url(row)}>Open case follow-up <ArrowRight size={14} aria-hidden/></a>
    </div>)}
    {loaded?.data && !loaded.data.rows.length && <p>No open case follow-ups assigned to you.</p>}
    {(page>1 || loaded?.data?.hasNext) && <div className={styles.caseTabs} aria-label="Follow-up pages">
      <button type="button" disabled={page===1} onClick={()=>setPage(value=>value-1)}>Previous</button>
      <button type="button" disabled={!loaded?.data?.hasNext} onClick={()=>setPage(value=>value+1)}>Next</button>
    </div>}
  </section>;
}

export function StaffCaseFollowupSettings() {
  const [revision,setRevision] = useState(0), [notice,setNotice] = useState("");
  const loaded = useFollowups<CaseFollowupOptions>("view=settings",revision);
  const data = loaded?.data;
  async function submit(action: string, fields: Record<string,unknown>) {
    const response = await fetch("/api/client-case-followups",{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({...fields,action})});
    const result = await response.json();
    if (!response.ok) throw Error(result.error || "Follow-up settings could not be saved.");
    setNotice(result.message);
    setRevision(value=>value+1);
  }
  return <section className={styles.card} aria-label="Follow-up task settings">
    <h3><CalendarClock size={18} aria-hidden/> Follow-up task settings</h3>
    <p>Set the types and priorities available for new case follow-ups. Enter one label per line.</p>
    {notice && <p role="status" className="form-success">{notice}</p>}
    {!loaded && <p role="status">Loading follow-up settings…</p>}
    {loaded?.error && <><p role="alert" className="form-error">{loaded.error}</p>
      <button type="button" className="btn btn-outline btn-small" onClick={()=>setRevision(value=>value+1)}>Retry</button></>}
    {data && <FollowupForm key={data.revision} action="settings" label="Save follow-up options" submit={submit} initial={{revision:data.revision}} fields={[
      {name:"taskTypes",label:"Follow-up types",required:true,type:"textarea",max:1300,value:data.taskTypes.join("\n")},
      {name:"priorities",label:"Priorities",required:true,type:"textarea",max:1300,value:data.priorities.join("\n")},
    ]}/>}
  </section>;
}
