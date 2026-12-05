import { caseFileEnabled } from "./client-feature";
import { assertCaseFileOpen, canAdministerCase, recordCaseEvent, staffCaseFor, type ClientCase } from "./client-cases";
import { caseDocumentChecklistSummary } from "./client-documents";
import { caseFinancialTotals } from "./client-finance";
import { caseFollowupOverview } from "./client-case-followups";
import { notifyClient } from "./client-notifications";
import { all, audit, date, fail, id, integer, json, now, one, pick, requireStaff, requireSuper, run, scope, str, type Actor, type Db } from "./server";

const stateLabels = {
  preparing:"Preparing", ready:"Ready for review", submitted:"Submitted", processing:"In progress",
  information:"Additional information requested", approved:"Approved", refused:"Refused", withdrawn:"Withdrawn",
};
const states = Object.keys(stateLabels) as (keyof typeof stateLabels)[];
const kinds = ["Filing","Update","Request","Decision"] as const;
const statesByKind: Record<(typeof kinds)[number],readonly string[]> = {
  Filing:["submitted"], Update:["preparing","ready","processing"], Request:["information"], Decision:["approved","refused","withdrawn"],
};
const applicantStage:Record<keyof typeof stateLabels,ClientCase["client_status"]> = {
  preparing:"In progress",ready:"Under review",submitted:"Submitted",processing:"In progress",
  information:"Action required",approved:"Decision available",refused:"Decision available",withdrawn:"Decision available",
};
const closureReasons = ["Work complete","Applicant withdrew","Transferred","Service ended","Other"] as const;
type WorkflowPolicy = {
  requiresFiling:boolean; requiresOutcome:boolean; requiresVerifiedDocuments:boolean;
  allowOutstandingBalance:boolean; allowOpenFollowUps:boolean;
  states:{key:keyof typeof stateLabels;label:string;enabled:boolean}[];
};
const defaultPolicy:WorkflowPolicy = {
  requiresFiling:true,requiresOutcome:true,requiresVerifiedDocuments:true,allowOutstandingBalance:false,allowOpenFollowUps:false,
  states:states.map(key=>({key,label:stateLabels[key],enabled:true})),
};
type PolicyRow = {service_id:string;application_type:string;revision:number;configuration:WorkflowPolicy};
type Document = {id:string;filename:string;category:string;version:number};
type Closure = {
  id:string;action:"Closed"|"Reopened";reason:string;notes:string;author:string;recorded_at:string;
  previous_internal_status:ClientCase["internal_status"];previous_client_status:ClientCase["client_status"];
  previous_communication_enabled:boolean;
};

export function requireCaseFile() {
  if(!caseFileEnabled())return fail(404,"Case lifecycle is unavailable.");
}

function validatedPolicy(input:unknown):WorkflowPolicy {
  if(!input||typeof input!=="object"||Array.isArray(input))return fail(400,"Choose a case workflow configuration.");
  const values=input as Record<string,unknown>;
  const flags = ["requiresFiling","requiresOutcome","requiresVerifiedDocuments","allowOutstandingBalance","allowOpenFollowUps"] as const;
  if(!flags.every(key=>typeof values[key]==="boolean")||!Array.isArray(values.states)||values.states.length!==states.length) {
    return fail(400,"Choose the closure rules and availability for every filing status.");
  }
  const options=values.states.map(state=>{
    if(!state||typeof state!=="object"||typeof state.enabled!=="boolean")return fail(400,"Choose an availability for every status.");
    return {key:pick(state.key,states,"filing status code"),label:str(state.label,"status label",80),enabled:state.enabled as boolean};
  });
  if(new Set(options.map(option=>option.key)).size!==states.length||
    new Set(options.filter(option=>option.enabled).map(option=>option.label.toLowerCase())).size!==options.filter(option=>option.enabled).length){
    return fail(400,"Each filing status needs a distinct code and label.");
  }
  if(values.requiresFiling&&!options.some(option=>option.key==="submitted"&&option.enabled)||
      values.requiresOutcome&&!options.some(option=>statesByKind.Decision.includes(option.key)&&option.enabled)){
    return fail(400,"Enable the statuses needed by the closure requirements.");
  }
  return {
    requiresFiling:values.requiresFiling as boolean,requiresOutcome:values.requiresOutcome as boolean,
    requiresVerifiedDocuments:values.requiresVerifiedDocuments as boolean,
    allowOutstandingBalance:values.allowOutstandingBalance as boolean,allowOpenFollowUps:values.allowOpenFollowUps as boolean,
    states:states.map(key=>options.find(option=>option.key===key)!),
  };
}

async function workflowFor(db:Db,row:ClientCase) {
  const saved=await one<PolicyRow>(db,`SELECT config.service_id,config.application_type,config.revision,config.configuration
    FROM client_case_workflow_settings config JOIN services service ON service.id=config.service_id
    WHERE config.org_id=? AND ((?::text IS NOT NULL AND config.service_id=?) OR (?::text IS NULL AND service.name=?))
      AND config.application_type IN ('',?)
    ORDER BY config.application_type<>'' DESC,config.service_id LIMIT 1`,
  row.org_id,row.service_id??null,row.service_id??null,row.service_id??null,row.service,row.application_type??"");
  return saved?validatedPolicy(saved.configuration):defaultPolicy;
}

export async function caseWorkflowSettings(db:Db,actor:Actor) {
  requireCaseFile();
  requireSuper(actor);
  const [services,policies]=await Promise.all([
    all<{id:string;name:string}>(db,"SELECT id,name FROM services WHERE archived=0 ORDER BY name,id"),
    all<PolicyRow>(db,`SELECT service_id,application_type,revision,configuration FROM client_case_workflow_settings
      WHERE org_id=? ORDER BY service_id,application_type LIMIT 500`,actor.org_id),
  ]);
  return {services,policies,defaultPolicy};
}

async function saveWorkflow(db:Db,actor:Actor,data:Record<string,unknown>) {
  requireSuper(actor);
  const service=str(data.serviceId,"Walshken service",100),category=str(data.applicationType,"application type",120,false);
  const revision=integer(data.revision,"workflow revision",0,2147483646),configuration=JSON.stringify(validatedPolicy(data.configuration));
  return db.transaction(async tx=>{
    if(!await one(tx,"SELECT id FROM services WHERE id=? AND archived=0 FOR SHARE",service))return fail(404,"Choose an active Walshken service.");
    const changed=revision===0
      ? await run(tx,`INSERT INTO client_case_workflow_settings(org_id,service_id,application_type,configuration,updated_by)
        VALUES(?,?,?,?::jsonb,?) ON CONFLICT DO NOTHING`,actor.org_id,service,category,configuration,actor.id)
      : await run(tx,`UPDATE client_case_workflow_settings SET configuration=?::jsonb,updated_by=?,updated_at=now(),revision=revision+1
        WHERE org_id=? AND service_id=? AND application_type=? AND revision=?`,configuration,actor.id,actor.org_id,service,category,revision);
    if(!changed.count)return fail(409,"This workflow setting changed. Reload before saving.");
    await audit(tx,actor,"Client case workflow updated","client case workflow",service).run();
    return json({ok:true,message:"Case workflow settings saved."});
  });
}

function closed(row:ClientCase) {
  return row.internal_status==="Closed"||row.client_status==="Closed";
}

async function filingChecks(db:Db,row:ClientCase) {
  const result=await one<{filing:string|null;decision:string|null}>(db,`SELECT
    MAX(occurred_at) FILTER (WHERE kind='Filing')::text AS filing,
    MAX(occurred_at) FILTER (WHERE kind='Decision')::text AS decision
    FROM client_case_filings WHERE org_id=? AND case_id=?`,row.org_id,row.id);
  const filing=result?.filing,decision=result?.decision;
  return {filed:!!filing,outcome:!!decision&&(!filing||Date.parse(decision)>=Date.parse(filing))};
}

async function closureChecks(db:Db,row:ClientCase) {
  const [filing,documents,balances,followUps]=await Promise.all([
    filingChecks(db,row),caseDocumentChecklistSummary(db,row.org_id,row.id),caseFinancialTotals(db,row),caseFollowupOverview(db,row),
  ]);
  return {...filing,documents,outstanding:balances.some(balance=>BigInt(balance.outstanding_minor)>0n),openFollowUps:followUps.open};
}

const documentChoices = `SELECT d.id,v.filename,d.category,v.version FROM client_documents d
  JOIN LATERAL(SELECT filename,version FROM client_document_versions WHERE document_id=d.id
    AND org_id=d.org_id AND case_id=d.case_id AND customer_id=d.customer_id ORDER BY version DESC LIMIT 1) v ON true
  WHERE d.org_id=? AND d.case_id=? AND d.customer_id=? AND d.deleted_at IS NULL`;

export async function caseLifecycleView(db:Db,actor:Actor,caseId:string,teamOnly=false) {
  requireCaseFile();
  const row=await staffCaseFor(db,actor,caseId),administrator=await canAdministerCase(db,actor,row);
  const employeeScope=scope(actor,"e");
  const [team,teamEmployees]=await Promise.all([
    all(db,`SELECT member.id,member.employee_id,e.name,member.can_view_finance,member.assigned_at,member.ended_at,
      e.status='Active' AND e.employment_status<>'Ended' AND e.role<>'guest' AS eligible
      FROM client_case_team_members member JOIN employees e ON e.id=member.employee_id AND e.org_id=member.org_id
      WHERE member.org_id=? AND member.case_id=? AND (?::boolean OR member.ended_at IS NULL)
      ORDER BY member.assigned_at DESC,member.id LIMIT 200`,row.org_id,row.id,administrator),
    administrator?all(db,`SELECT e.id,e.name,e.employee_no FROM employees e WHERE e.org_id=? AND e.status='Active'
      AND e.employment_status<>'Ended' AND e.role<>'guest' AND (${employeeScope.sql}) AND e.id IS DISTINCT FROM ?
      ORDER BY e.name,e.id LIMIT 500`,row.org_id,...employeeScope.args,row.assigned_employee_id):[],
  ]);
  const teamView={team,teamEmployees,canManageTeam:administrator,coordinatorId:row.assigned_employee_id};
  if(teamOnly)return teamView;
  const [policy,records,closures,files,documents,checks]=await Promise.all([
    workflowFor(db,row),
    all<{id:string}>(db,`SELECT f.id,f.kind,f.status,f.status_label,f.title,f.occurred_at,f.recorded_at,f.next_follow_up_at,
      f.filing_reference,f.submission_method,f.confirmation_reference,f.internal_notes,e.name AS author
      FROM client_case_filings f JOIN employees e ON e.id=f.recorded_by AND e.org_id=f.org_id
      WHERE f.org_id=? AND f.case_id=? ORDER BY f.occurred_at DESC,f.recorded_at DESC,f.id LIMIT 200`,row.org_id,row.id),
    all(db,`SELECT h.id,h.action,h.reason,CASE WHEN ?::boolean THEN h.notes ELSE NULL END AS notes,h.recorded_at,e.name AS author
      FROM client_case_closures h JOIN employees e ON e.id=h.recorded_by AND e.org_id=h.org_id
      WHERE h.org_id=? AND h.case_id=? ORDER BY h.recorded_at DESC,h.id LIMIT 100`,administrator,row.org_id,row.id),
    all<{filing_id:string;id:string;filename:string;version:number;available:boolean}>(db,`SELECT file.filing_id,d.id,v.filename,v.version,d.deleted_at IS NULL AS available
      FROM client_case_filing_documents file JOIN client_documents d ON d.id=file.document_id
      JOIN client_document_versions v ON v.document_id=file.document_id AND v.version=file.version
      WHERE file.org_id=? AND file.case_id=? AND file.customer_id=? LIMIT 2000`,row.org_id,row.id,row.customer_id),
    closed(row)?[]:all<Document>(db,documentChoices+" ORDER BY d.updated_at DESC,d.id LIMIT 200",row.org_id,row.id,row.customer_id),
    administrator?closureChecks(db,row):null,
  ]);
  return {...teamView,policy,checks,records:records.map(record=>({...record,documents:files.filter(file=>file.filing_id===record.id)})),
    closures,documents,forms:{canRecord:!closed(row),canClose:administrator&&!closed(row),canReopen:administrator&&closed(row)}};
}

function timestamp(input:unknown,label:string,required=true) {
  const value=str(input,label,48,required);
  if(!value)return null;
  if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)||!Number.isFinite(Date.parse(value))){
    return fail(400,`Enter a valid ${label} with a timezone.`);
  }
  date(value.slice(0,10),label);
  return new Date(value).toISOString();
}

async function recordFiling(db:Db,actor:Actor,row:ClientCase,data:Record<string,unknown>) {
  assertCaseFileOpen(row);
  const policy=await workflowFor(db,row),kind=pick(data.kind,kinds,"filing event");
  const code=pick(data.status,states,"filing status");
  const status=policy.states.find(option=>option.key===code&&option.enabled&&statesByKind[kind].includes(option.key));
  if(!status)return fail(400,"Choose an enabled status for this filing event.");
  const happened=timestamp(data.occurredAt,"event date")!,followUp=timestamp(data.nextFollowUpAt,"next follow-up",false);
  if(happened>now())return fail(400,"Already recorded case activity cannot be dated in the future.");
  if(followUp&&followUp<happened)return fail(400,"Choose a follow-up at or after the recorded event.");
  const title=str(data.title,"activity title",150),notes=str(data.notes,"internal notes",4000,false);
  const filingReference=str(data.filingReference,"filing reference",120,kind==="Filing")||null;
  const submissionMethod=str(data.submissionMethod,"submission method",80,kind==="Filing")||null;
  const confirmation=str(data.confirmationReference,"submission confirmation",120,false)||null;
  const proposalTitle=str(data.proposalTitle,"applicant update title",150,false),proposalBody=str(data.proposalBody,"applicant update",5000,false);
  if(Boolean(proposalTitle)!==Boolean(proposalBody))return fail(400,"Enter both the title and text for an applicant update.");
  const documents=data.documents??[];
  if(!Array.isArray(documents)||documents.length>10||new Set(documents).size!==documents.length)return fail(400,"Choose up to ten different case files.");
  const links=documents.length?await all<Document>(db,documentChoices+" AND d.id=ANY(?::text[])",
    row.org_id,row.id,row.customer_id,documents.map(value=>str(value,"related document",80))):[];
  if(links.length!==documents.length)return fail(404,"A related file is unavailable in this case.");
  const target=id();
  await run(db,`INSERT INTO client_case_filings(id,org_id,case_id,customer_id,kind,status,status_label,title,occurred_at,next_follow_up_at,
    filing_reference,submission_method,confirmation_reference,internal_notes,recorded_by) VALUES(?,?,?,?,?,?,?,?,?::timestamptz,?::timestamptz,?,?,?,?,?)`,
    target,row.org_id,row.id,row.customer_id,kind,code,status.label,title,happened,followUp,filingReference,submissionMethod,confirmation,notes,actor.id);
  for(const document of links){
    await run(db,`INSERT INTO client_case_filing_documents(filing_id,org_id,case_id,customer_id,document_id,version)
      VALUES(?,?,?,?,?,?)`,target,row.org_id,row.id,row.customer_id,document.id,document.version);
  }
  if(proposalTitle){
    const submittedOn=kind==="Filing"?str(data.occurredAt,"event date",48).slice(0,10):null;
    await run(db,`INSERT INTO client_case_updates(id,org_id,case_id,title,body,proposed_status,submission_date,created_by,created_at)
      VALUES(?,?,?,?,?,?,?,?,?)`,id(),row.org_id,row.id,proposalTitle,proposalBody,applicantStage[code],submittedOn,actor.id,now());
    await recordCaseEvent(db,row,"Applicant filing update sent for review",{employeeId:actor.id});
  }
  const event={Filing:"Application filing recorded",Update:"Application update recorded",Request:"Application information request recorded",Decision:"Application decision recorded"}[kind];
  await recordCaseEvent(db,row,event,{employeeId:actor.id});
  return {id:target,message:proposalTitle?event+". The applicant update awaits an independent reviewer.":event+"."};
}

async function recordClosure(db:Db,actor:Actor,row:ClientCase,action:"close"|"reopen",data:Record<string,unknown>) {
  if(!await canAdministerCase(db,actor,row))return fail(403,"Only an authorized case administrator can close or reopen a case.");
  if(action==="close"&&closed(row)||action==="reopen"&&!closed(row))return fail(409,"The case is already in that state.");
  const reason=action==="close"?pick(data.reason,closureReasons,"closure reason"):str(data.reason,"reopening reason",120);
  const notes=str(data.notes,action==="close"?"final notes":"reopening notes",4000);
  let checklist:object={};
  let internalStatus:ClientCase["internal_status"]="Closed",clientStatus:ClientCase["client_status"]="Closed",communication=false;
  if(action==="close"){
    const policy=await workflowFor(db,row),checks=await closureChecks(db,row);
    if(policy.requiresFiling&&!checks.filed)return fail(409,"Record the application filing before closing this case.");
    if(policy.requiresOutcome&&!checks.outcome)return fail(409,"Record the outcome for the latest filing before closing this case.");
    if(policy.requiresVerifiedDocuments&&checks.documents.required!==checks.documents.verified)return fail(409,"Verify all required documents before closing this case.");
    if(checks.outstanding&&!policy.allowOutstandingBalance)return fail(409,"Resolve the outstanding balance before closing this case.");
    if(checks.openFollowUps>0&&(!policy.allowOpenFollowUps||data.retainFollowUps!==true)){
      return fail(409,"Resolve the open follow-ups or confirm retention under the configured case workflow.");
    }
    if(data.workComplete!==true||data.financeReviewed!==true||data.communicationRecorded!==true){
      return fail(400,"Confirm completed work, the financial review and applicant communication.");
    }
    checklist={policy,checks,workComplete:true,financeReviewed:true,
      communicationReference:str(data.communicationReference,"applicant communication reference",500),
      retainFollowUps:checks.openFollowUps>0};
  }else{
    const previous=await one<Closure>(db,`SELECT previous_internal_status,previous_client_status,previous_communication_enabled
      FROM client_case_closures WHERE org_id=? AND case_id=? AND action='Closed' ORDER BY recorded_at DESC,id LIMIT 1`,row.org_id,row.id);
    internalStatus=previous?.previous_internal_status??"In progress";
    clientStatus=previous?.previous_client_status??"Under review";
    communication=previous?.previous_communication_enabled??row.communication_enabled;
  }
  const event=action==="close"?"Closed":"Reopened",key=id(),stamp=now();
  await run(db,`INSERT INTO client_case_closures(id,org_id,case_id,action,reason,notes,previous_internal_status,
    previous_client_status,previous_communication_enabled,checklist,recorded_by) VALUES(?,?,?,?,?,?,?,?,?,?::jsonb,?)`,
    key,row.org_id,row.id,event,reason,notes,row.internal_status,row.client_status,row.communication_enabled,JSON.stringify(checklist),actor.id);
  await run(db,`UPDATE client_cases SET internal_status=?,client_status=?,communication_enabled=?,client_updated_at=? WHERE org_id=? AND id=?`,
    internalStatus,clientStatus,communication,stamp,row.org_id,row.id);
  await recordCaseEvent(db,row,"Case "+event.toLowerCase(),{employeeId:actor.id});
  await audit(db,actor,"Client case "+event.toLowerCase(),"client case",row.id).run();
  await notifyClient(db,row.customer_id,{type:"case",title:"Case "+event.toLowerCase(),body:"Open your case to see its current status.",
    href:"/customer/cases?case="+encodeURIComponent(row.id),dedupeKey:"case-lifecycle:"+key,email:false});
  return {id:key,message:"Case "+event.toLowerCase()+"."};
}

export async function mutateCaseLifecycle(db:Db,actor:Actor,data:Record<string,unknown>) {
  requireCaseFile();
  requireStaff(actor);
  const action=pick(data.action,["record","close","reopen","settings-save"] as const,"case lifecycle action");
  if(action==="settings-save")return saveWorkflow(db,actor,data);
  const caseId=str(data.case,"case",80),revision=integer(data.revision,"case revision",1,2147483646);
  const result=await db.transaction(async tx=>{
    const row=await staffCaseFor(tx,actor,caseId,true);
    if(revision!==row.revision)return fail(409,"This case changed. Refresh before recording an update.");
    const result=action==="record"?await recordFiling(tx,actor,row,data):await recordClosure(tx,actor,row,action,data);
    await run(tx,"UPDATE client_cases SET revision=revision+1,updated_at=? WHERE org_id=? AND id=?",now(),row.org_id,row.id);
    return result;
  });
  if(action==="close"||action==="reopen"){
    try{
      const {refreshClientCallCaseAccess}=await import("./client-calls");
      await refreshClientCallCaseAccess(db,actor.org_id,caseId);
    }catch{console.error("Client call refresh deferred after case lifecycle change");}
  }
  return json({ok:true,...result},201);
}
