"use client";

import { useEffect, useState, type FormEvent } from "react";
import { ClipboardCheck, FileText, Settings2, UsersRound } from "lucide-react";
import { dateText, FieldInput, Status, type Field } from "./ui";
import styles from "./client-casework.module.css";

const lifecycle="/api/client-case-lifecycle";
const closureReasons=["Work complete","Applicant withdrew","Transferred","Service ended","Other"];
const flagFields=[
  ["requiresFiling","Require a recorded filing"],["requiresOutcome","Require a recorded decision"],
  ["requiresVerifiedDocuments","Require verification of all required documents"],
  ["allowOutstandingBalance","Allow closure after recording a balance review"],
  ["allowOpenFollowUps","Allow explicitly retained follow-ups"],
] as const;
const eventStates={
  Filing:["submitted"],Update:["preparing","ready","processing"],
  Request:["information"],Decision:["approved","refused","withdrawn"],
};
type EventKind=keyof typeof eventStates;
type WorkflowPolicy=Record<(typeof flagFields)[number][0],boolean>&{states:{key:string;label:string;enabled:boolean}[]};
type Person={id:string;name:string;employee_no:string};
type Membership={id:string;employee_id:string;name:string;can_view_finance:boolean;assigned_at:string;ended_at:string|null;eligible:boolean};
type TeamData={team:Membership[];teamEmployees:Person[];canManageTeam:boolean;coordinatorId:string|null};
type RecordRow={
  id:string;kind:EventKind;status_label:string;title:string;occurred_at:string;recorded_at:string;next_follow_up_at:string|null;
  filing_reference:string|null;submission_method:string|null;confirmation_reference:string|null;internal_notes:string;author:string;
  documents:{id:string;filename:string;version:number;available:boolean}[];
};
type ClosureRow={id:string;action:string;reason:string;notes:string|null;recorded_at:string;author:string};
type FileData={
  records:RecordRow[];closures:ClosureRow[];documents:{id:string;filename:string;category:string}[];
  forms:{canRecord:boolean;canClose:boolean;canReopen:boolean};policy:WorkflowPolicy;
  checks:{filed:boolean;outcome:boolean;documents:{required:number;verified:number};outstanding:boolean;openFollowUps:number}|null;
};
type Settings={services:{id:string;name:string}[];policies:{service_id:string;application_type:string;revision:number;configuration:WorkflowPolicy}[];
  defaultPolicy:WorkflowPolicy};
type CaseProps={caseId:string;revision:number;onChanged:()=>void};
type Mutation=(url:string,body:Record<string,unknown>)=>Promise<boolean>;

function useCaseResources<T>(url:string,revision:number) {
  const [refresh,setRefresh]=useState(0);
  const [response,setResponse]=useState<{url:string;data?:T;error?:string}>();
  useEffect(()=>{
    const controller=new AbortController();
    fetch(url,{signal:controller.signal,cache:"no-store"})
      .then(async result=>{
        const body=await result.json();
        if(!result.ok)throw Error(body.error||"This part of the case file could not be loaded.");
        if(!controller.signal.aborted)setResponse({url,data:body});
      })
      .catch(error=>{
        if(!controller.signal.aborted)setResponse({url,error:error instanceof Error?error.message:"The case file could not be loaded."});
      });
    return ()=>controller.abort();
  },[url,revision,refresh]);
  return {result:response?.url===url?response:undefined,reload:()=>setRefresh(value=>value+1)};
}

function useCaseMutation(onChanged:()=>void) {
  const [busy,setBusy]=useState(false),[notice,setNotice]=useState<{error?:string;message?:string}>({});
  const mutate:Mutation=async(url,body)=>{
    if(busy)return false;
    setBusy(true);
    setNotice({});
    try{
      const response=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
      const result=await response.json();
      if(!response.ok)throw Error(result.error||"The change could not be saved.");
      setNotice({message:result.message});
      onChanged();
      return true;
    }catch(error){
      setNotice({error:error instanceof Error?error.message:"The change could not be saved."});
      return false;
    }finally{setBusy(false);}
  };
  return {busy,notice,mutate};
}

function Message({notice}:{notice:{error?:string;message?:string}}) {
  return notice.error?<p role="alert" className="form-error">{notice.error}</p>:notice.message?<p role="status">{notice.message}</p>:null;
}

function LoadState({error,reload}:{error?:string;reload:()=>void}) {
  return <section className={styles.card}>{error?<><p role="alert">{error}</p>
    <button type="button" className="btn btn-outline btn-small" onClick={reload}>Try again</button></>:<p role="status">Loading case records…</p>}</section>;
}

function Fields({fields}:{fields:Field[]}) {
  return <div className={styles.fields}>{fields.map(field=><FieldInput key={field.name} field={field}/>)}</div>;
}

function stamp(value:FormDataEntryValue|null) {
  if(typeof value!=="string"||!value)return "";
  const date=new Date(value);
  return Number.isFinite(date.getTime())?date.toISOString():"";
}

function RecordFilingForm({data,caseId,revision,busy,mutate}:{data:FileData;caseId:string;revision:number;busy:boolean;mutate:Mutation}) {
  const [kind,setKind]=useState<EventKind>("Filing");
  const activeStates=data.policy.states.filter(state=>state.enabled&&eventStates[kind].includes(state.key));
  async function save(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form=event.currentTarget,fields=new FormData(form);
    const body={
      ...Object.fromEntries(fields),action:"record",case:caseId,revision,kind,
      occurredAt:stamp(fields.get("occurredAt")),nextFollowUpAt:stamp(fields.get("nextFollowUpAt")),documents:fields.getAll("documents"),
    };
    if(await mutate(lifecycle,body))form.reset();
  }
  return <form method="post" className={styles.form} onSubmit={save} aria-busy={busy}>
    <div className={styles.fields}>
      <label>Activity<select value={kind} onChange={event=>setKind(event.target.value as EventKind)}>
        <option value="Filing">Application filed</option><option value="Update">Progress update</option>
        <option value="Request">Information request</option><option value="Decision">Decision or outcome</option>
      </select></label>
      <FieldInput key={kind} field={{name:"status",label:"Application status",required:true,options:activeStates.map(state=>[state.key,state.label] as const)}}/>
    </div>
    <Fields fields={[
      {name:"title",label:"Activity title",required:true,max:150},
      {name:"occurredAt",label:"Event date and time",type:"datetime-local",required:true},
      {name:"nextFollowUpAt",label:"Next follow-up date and time",type:"datetime-local"},
      {name:"filingReference",label:"Filing reference",required:kind==="Filing",max:120},
      {name:"submissionMethod",label:"Submission method",required:kind==="Filing",max:80},
      {name:"confirmationReference",label:"Submission confirmation reference",max:120},
      {name:"notes",label:"Internal notes",type:"textarea",max:4000},
    ]}/>
    {data.documents.length>0&&<div className={styles.fields}><label>Related case files<select name="documents" multiple size={Math.min(5,data.documents.length)}>
      {data.documents.map(file=><option key={file.id} value={file.id}>{file.filename} · {file.category}</option>)}
    </select><small>Select up to ten files. The recorded versions stay linked.</small></label></div>}
    <details className={styles.disclosure}><summary>Propose an applicant update</summary><div>
      <p>Enter wording you want the applicant to see. A different administrator reviews it in Activity.</p>
      <Fields fields={[{name:"proposalTitle",label:"Applicant update title",max:150},
        {name:"proposalBody",label:"Applicant update text",type:"textarea",max:5000}]}/>
    </div></details>
    {!activeStates.length&&<p>There are no enabled statuses for this activity. Ask your case administrator to review the workflow settings.</p>}
    <button className="btn btn-blue btn-small" disabled={busy||!activeStates.length} type="submit">{busy?"Saving…":"Record activity"}</button>
  </form>;
}

function ClosureForm({caseId,revision,data,busy,mutate}:{caseId:string;revision:number;data:FileData;busy:boolean;mutate:Mutation}) {
  const checks=data.checks;
  if(!checks)return null;
  const closing=data.forms.canClose,policy=data.policy;
  const problems=[
    policy.requiresFiling&&!checks.filed?"Application filing is required":null,
    policy.requiresOutcome&&!checks.outcome?"A decision for the latest filing is required":null,
    policy.requiresVerifiedDocuments&&checks.documents.verified<checks.documents.required
      ?`${checks.documents.verified} of ${checks.documents.required} required documents verified`:null,
    !policy.allowOutstandingBalance&&checks.outstanding?"An outstanding balance must be resolved":null,
    !policy.allowOpenFollowUps&&checks.openFollowUps>0?`${checks.openFollowUps} open follow-ups must be resolved`:null,
  ].filter(Boolean);
  async function save(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields=new FormData(event.currentTarget);
    await mutate(lifecycle,{
      ...Object.fromEntries(fields),case:caseId,revision,action:closing?"close":"reopen",
      workComplete:fields.has("workComplete"),financeReviewed:fields.has("financeReviewed"),
      communicationRecorded:fields.has("communicationRecorded"),retainFollowUps:fields.has("retainFollowUps"),
    });
  }
  return <form className={styles.form} method="post" onSubmit={save} aria-busy={busy}>
    {closing&&problems.length>0&&<ul>{problems.map(problem=><li key={problem}>{problem}</li>)}</ul>}
    <Fields fields={[
      {name:"reason",label:closing?"Closure reason":"Reason for reopening",required:true,max:120,options:closing?closureReasons:undefined},
      {name:"notes",label:closing?"Final internal notes":"Reopening notes",required:true,max:4000,type:"textarea"},
      ...(closing?[{name:"communicationReference",label:"Applicant communication reference or date",required:true,max:500}]:[]),
    ]}/>
    {closing&&<>
      <label><input type="checkbox" name="workComplete" required/> Required case work is complete</label>
      <label><input type="checkbox" name="financeReviewed" required/> I reviewed the outstanding balance and payment record</label>
      <label><input type="checkbox" name="communicationRecorded" required/> I recorded the applicant communication</label>
      {checks.openFollowUps>0&&policy.allowOpenFollowUps&&<label><input type="checkbox" name="retainFollowUps" required/> Keep the open follow-ups with the case history</label>}
    </>}
    <button className="btn btn-blue btn-small" type="submit" disabled={busy||(closing&&problems.length>0)}>{busy?"Saving…":closing?"Confirm case closure":"Reopen case"}</button>
  </form>;
}

export function CaseLifecycle({caseId,revision,onChanged}:CaseProps) {
  const query=new URLSearchParams({case:caseId});
  const {result,reload}=useCaseResources<FileData>(lifecycle+"?"+query,revision);
  const {busy,notice,mutate}=useCaseMutation(()=>{reload();onChanged();});
  const data=result?.data;
  if(!data)return <LoadState error={result?.error} reload={reload}/>;
  return <div className={styles.details}>
    <Message notice={notice}/>
    <section className={styles.card}><h3><FileText size={18}/> Filing and application updates</h3>
      <p>The case team records submissions and decisions here. Approved applicant wording appears in the client portal.</p>
      {data.forms.canRecord&&<details className={styles.disclosure}><summary>Record filing or application activity</summary><div>
        <RecordFilingForm data={data} caseId={caseId} revision={revision} busy={busy} mutate={mutate}/>
      </div></details>}
      {data.records.length?data.records.map(record=><article className={styles.entry} key={record.id}>
        <header><strong>{record.title}</strong><Status>{record.status_label}</Status></header>
        <small>{dateText(record.occurred_at,true)} · Recorded by {record.author} on {dateText(record.recorded_at,true)}</small>
        {(record.filing_reference||record.submission_method||record.confirmation_reference)&&<p>
          {[record.filing_reference&&`Reference ${record.filing_reference}`,record.submission_method,
            record.confirmation_reference&&`Confirmation ${record.confirmation_reference}`].filter(Boolean).join(" · ")}
        </p>}
        {record.next_follow_up_at&&<p>Follow-up recorded for {dateText(record.next_follow_up_at,true)}</p>}
        {record.internal_notes&&<p className={styles.copy}>{record.internal_notes}</p>}
        {!!record.documents.length&&<ul>{record.documents.map(file=><li key={file.id}>{file.filename} · Version {file.version}{file.available?"":" · Archived"}</li>)}</ul>}
      </article>):<p>No filings or application activity have been recorded.</p>}
    </section>
    <section className={styles.card}><h3><ClipboardCheck size={18}/> Closure and reopening</h3>
      {data.checks&&(data.forms.canClose||data.forms.canReopen)&&<ClosureForm caseId={caseId} revision={revision} data={data} busy={busy} mutate={mutate}/>}
      {data.closures.map(entry=><article key={entry.id} className={styles.entry}>
        <header><strong>{entry.action}</strong><small>{entry.author} · {dateText(entry.recorded_at,true)}</small></header>
        <p>{entry.reason}</p>{entry.notes&&<p className={styles.copy}>{entry.notes}</p>}
      </article>)}
      {!data.closures.length&&!data.forms.canClose&&<p>No closure history has been recorded.</p>}
    </section>
  </div>;
}

export function CaseTeam({caseId,revision,onChanged}:CaseProps) {
  const query=new URLSearchParams({case:caseId,view:"team"});
  const {result,reload}=useCaseResources<TeamData>(lifecycle+"?"+query,revision);
  const {busy,notice,mutate}=useCaseMutation(()=>{reload();onChanged();});
  const data=result?.data;
  if(!data)return <LoadState error={result?.error} reload={reload}/>;
  const active=new Set(data.team.filter(member=>!member.ended_at).map(member=>member.employee_id));
  const eligible=data.teamEmployees.filter(person=>!active.has(person.id));
  async function add(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    const form=event.currentTarget,fields=new FormData(form);
    if(await mutate("/api/client-casework",{case:caseId,revision,action:"team-assign",employee:fields.get("employee"),canViewFinance:fields.has("finance")})){
      form.reset();
    }
  }
  return <section className={styles.card}><h3><UsersRound size={18}/> Assigned case team</h3>
    <p>Case team access covers this file. Financial access is granted separately.</p><Message notice={notice}/>
    {data.canManageTeam&&eligible.length>0&&<form className={styles.form} method="post" onSubmit={add}>
      <Fields fields={[{name:"employee",label:"Employee",required:true,options:eligible.map(person=>[person.id,`${person.name} · ${person.employee_no}`] as const)}]}/>
      <label><input type="checkbox" name="finance"/> Allow view-only finance access</label>
      <button className="btn btn-blue btn-small" disabled={busy} type="submit">Assign to case team</button>
    </form>}
    {!data.team.length&&<p>No additional staff assigned to this case.</p>}
    {data.team.map(member=><article className={styles.entry} key={member.id}>
      <header><strong>{member.name}</strong><Status>{member.ended_at?"Removed":member.eligible?"Assigned":"Inactive"}</Status></header>
      <small>{dateText(member.assigned_at,true)}{member.ended_at?" · Removed "+dateText(member.ended_at,true):""}</small>
      {data.canManageTeam&&<p>{member.can_view_finance?"Finance viewing allowed":"Standard case access"}</p>}
      {data.canManageTeam&&!member.ended_at&&<details className={styles.disclosure}><summary>Manage case access</summary><div>
        <p>Removing this assignment revokes case access from this team grant immediately.</p>
        <div className={styles.indicators}>
          {member.eligible&&<button type="button" className="btn btn-outline btn-small" disabled={busy} onClick={()=>void mutate("/api/client-casework",
            {case:caseId,revision,action:"team-assign",employee:member.employee_id,canViewFinance:!member.can_view_finance})}>
            {member.can_view_finance?"Remove finance viewing":"Allow finance viewing"}</button>}
          <button type="button" className="btn btn-outline btn-small" disabled={busy} onClick={()=>void mutate("/api/client-casework",
            {case:caseId,revision,action:"team-remove",employee:member.employee_id})}>Remove from case team</button>
        </div>
      </div></details>}
    </article>)}
  </section>;
}

function WorkflowEditor({service,applicationType,current,policy,busy,mutate}:{
  service:string;applicationType:string;current:number;policy:WorkflowPolicy;busy:boolean;mutate:Mutation;
}) {
  async function save(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields=new FormData(event.currentTarget);
    await mutate(lifecycle,{
      action:"settings-save",serviceId:service,applicationType,revision:current,
      configuration:{
        ...Object.fromEntries(flagFields.map(([field])=>[field,fields.has(field)])),
        states:policy.states.map(state=>({key:state.key,label:fields.get(state.key+"-label"),enabled:fields.has(state.key+"-enabled")})),
      },
    });
  }
  return <form className={styles.form} method="post" onSubmit={save} aria-busy={busy}>
    <h4>Closure requirements</h4>
    {flagFields.map(([name,label])=><label key={name}><input name={name} type="checkbox" defaultChecked={policy[name]}/> {label}</label>)}
    <h4>Filing status labels</h4>
    {policy.states.map(state=><div className={styles.fields} key={state.key}>
      <FieldInput field={{name:state.key+"-label",label:"Label for "+state.key,required:true,max:80,value:state.label}}/>
      <label><input type="checkbox" name={state.key+"-enabled"} defaultChecked={state.enabled}/> Enable status</label>
    </div>)}
    <button className="btn btn-blue btn-small" type="submit" disabled={busy}>{busy?"Saving…":"Save case workflow"}</button>
  </form>;
}

export function CaseWorkflowSettings() {
  const [service,setService]=useState(""),[category,setCategory]=useState("");
  const {result,reload}=useCaseResources<Settings>(lifecycle+"?settings=1",0);
  const {busy,notice,mutate}=useCaseMutation(reload);
  const data=result?.data;
  if(!data)return <LoadState error={result?.error} reload={reload}/>;
  const selected=data.services.some(row=>row.id===service)?service:data.services[0]?.id??"";
  const applicationType=category.trim();
  const saved=data.policies.find(row=>row.service_id===selected&&row.application_type===applicationType);
  const base=data.policies.find(row=>row.service_id===selected&&row.application_type==="");
  return <section className={styles.card}><h3><Settings2 size={18}/> Case workflow settings</h3>
    <p>Configure the filing and closure rules for a Walshken service. Leave application type blank to set the service default.</p>
    <Message notice={notice}/>
    {selected?<><div className={styles.fields}><label>Walshken service<select value={selected} onChange={event=>setService(event.target.value)}>
      {data.services.map(row=><option value={row.id} key={row.id}>{row.name}</option>)}
    </select></label>
      <label>Application type<input value={category} onChange={event=>setCategory(event.target.value)} maxLength={120} list="case-application-types"/></label>
      <datalist id="case-application-types">{data.policies.filter(row=>row.service_id===selected&&row.application_type).map(row=><option key={row.application_type} value={row.application_type}/>)}</datalist>
    </div>
      <WorkflowEditor key={JSON.stringify([selected,applicationType,saved?.revision,base?.revision])} service={selected} applicationType={applicationType}
        current={saved?.revision??0} policy={saved?.configuration??base?.configuration??data.defaultPolicy} busy={busy} mutate={mutate}/>
    </>:<p>Add an active service in the Walshken catalogue before configuring its workflow.</p>}
  </section>;
}
