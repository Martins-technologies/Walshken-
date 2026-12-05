import { randomBytes } from "node:crypto";
import { caseFileEnabled, clientPortalEnabled } from "./client-feature";
import { notifyClient } from "./client-notifications";
import { all, audit, canSuper, country, date, digest, email, fail, id, integer, json, now, one, orgId, pick, requireStaff, requireSuper, run, scope, str, throttle, type Actor, type Db } from "./server";
import { taskDataset } from "./tasks";
import { clientDocumentCategories } from "./client-document-types";
import { passwordHash } from "./passwords";
import { clientCaseContact, saveClientIntakePhone } from "./client-profile";

export const internalCaseStatuses = ["New", "Assessing", "In progress", "Waiting for client", "Ready to submit", "Submitted to authority", "Complete", "Closed"] as const;
export const visibleCaseStatuses = ["Received", "Under review", "Action required", "In progress", "Submitted", "Decision available", "Complete", "Closed"] as const;
export const caseFilePriorities = ["Low","Normal","High","Urgent"] as const;
export type CaseCustomer = { id:string; name:string; email:string; case_intake_pending_at?:string|null; email_verified_at?:string|null; suspended_at?:string|null };
export type ClientCase = {
  id:string; org_id:string; customer_id:string; reference:string; title:string; service:string; country:string;
  assigned_employee_id:string|null; department_id:string|null; division_id:string|null; representative_name:string;
  representative_designation:string; communication_enabled:boolean; internal_status:typeof internalCaseStatuses[number];
  client_status:typeof visibleCaseStatuses[number]; revision:number; created_at:string; submitted_at:string|null;
  application_submitted_on?:string|null; client_updated_at?:string|null; updated_at:string;
  service_id?:string|null; application_type?:string; priority?:typeof caseFilePriorities[number];
};
type CasePermissions = { sql:string; args:unknown[] };
type WebsiteInquiry = {
  id: string; name: string | null; email: string; country: string; service: string | null;
  message: string | null; created_at: string; status: string; customer_id: string | null;
};

export function requireClientCases() {
  if (!clientPortalEnabled()) return fail(404, "Client casework is unavailable.");
}

function adminCaseScope(actor: Actor, alias="c"): CasePermissions {
  if (canSuper(actor)) return { sql:"1=1", args:[] };
  if (actor.role !== "admin" || (!actor.department_id && !actor.division_id)) return { sql:"1=0", args:[] };
  const conditions:string[] = [];
  const args:unknown[] = [];
  for (const key of ["department_id", "division_id"] as const) {
    if (actor[key]) {
      conditions.push(`${alias}.${key}=?`);
      args.push(actor[key]);
    }
  }
  const liveEmployeeScope = scope(actor,"e",false);
  return {
    sql:`(${conditions.join(" AND ")}) AND (${alias}.assigned_employee_id IS NULL OR EXISTS(
      SELECT 1 FROM employees e WHERE e.id=${alias}.assigned_employee_id AND e.org_id=${alias}.org_id AND (${liveEmployeeScope.sql})))`,
    args:[...args,...liveEmployeeScope.args],
  };
}

export function staffCaseScope(actor: Actor,alias="c",access:"case"|"finance"|"representative"="case"): CasePermissions {
  const admin=adminCaseScope(actor,alias);
  const primary=`${alias}.assigned_employee_id=? OR (${admin.sql})`;
  const args=[actor.id,...admin.args];
  if(!caseFileEnabled()||access==="representative"||canSuper(actor))return {sql:`(${primary})`,args};
  return {sql:`(${primary} OR EXISTS (
    SELECT 1 FROM client_case_team_members team JOIN employees member ON member.id=team.employee_id AND member.org_id=team.org_id
    WHERE team.org_id=${alias}.org_id AND team.case_id=${alias}.id AND team.ended_at IS NULL
      AND member.id=? AND member.status='Active' AND member.employment_status<>'Ended' AND member.role<>'guest'
      ${access==="finance"?"AND team.can_view_finance":""}))`,args:[...args,actor.id]};
}

export async function eligibleCaseTeam(db:Db,row:Pick<ClientCase,"id"|"org_id"|"assigned_employee_id">) {
  return all<{id:string;name:string;employee_no:string}>(db,`SELECT e.id,e.name,e.employee_no FROM employees e
    WHERE e.org_id=? AND e.role<>'guest' AND e.status='Active' AND e.employment_status<>'Ended'
      AND (e.id = ? ${caseFileEnabled()?`OR EXISTS(SELECT 1 FROM client_case_team_members team
        WHERE team.org_id=e.org_id AND team.employee_id=e.id AND team.case_id=? AND team.ended_at IS NULL)`:""})
    ORDER BY e.name,e.id`,row.org_id,row.assigned_employee_id,...(caseFileEnabled()?[row.id]:[]));
}

type CaseServiceOption = {id:string;name:string;countries:string[]};
async function caseFileCatalog(db:Db) {
  return all<CaseServiceOption>(db,`SELECT s.id,s.name,COALESCE(ARRAY_AGG(a.country ORDER BY a.country)
    FILTER (WHERE a.country IS NOT NULL),ARRAY[]::text[]) AS countries
    FROM services s LEFT JOIN availability a ON a.service_id=s.id AND a.enabled=1
    WHERE s.archived=0 GROUP BY s.id,s.name,s.sort ORDER BY s.sort,s.name,s.id`);
}

function caseIsClosed(row:Pick<ClientCase,"internal_status"|"client_status">) {
  return row.internal_status==="Closed"||row.client_status==="Closed";
}

export function assertCaseFileOpen(row:Pick<ClientCase,"internal_status"|"client_status">) {
  if(caseFileEnabled()&&caseIsClosed(row))return fail(409,"Reopen the case before changing its work records.");
}

export async function clientCaseFor(db: Db, customerId: string, caseId: string, lock=false) {
  requireClientCases();
  const row = await one<ClientCase>(db,`SELECT c.* FROM client_cases c WHERE c.id=? AND c.org_id=? AND c.customer_id=?${lock?" FOR UPDATE OF c":""}`,caseId,orgId,customerId);
  if (!row) return fail(404,"This case is unavailable.");
  return row;
}

export async function staffCaseFor(db: Db, actor: Actor, caseId: string, lock=false,access:"case"|"finance"|"representative"="case") {
  requireClientCases();
  requireStaff(actor);
  const allowed = staffCaseScope(actor,"c",access);
  const row = await one<ClientCase>(db,`SELECT c.*,c.application_submitted_on::text AS application_submitted_on
    FROM client_cases c WHERE c.id=? AND c.org_id=? AND ${allowed.sql}${lock?" FOR UPDATE OF c":""}`,
    caseId,actor.org_id,...allowed.args);
  if (!row) return fail(404,"This case is unavailable or outside your current assignment.");
  return row;
}

export async function assertClientCaseUnheld(db:Db,caseId:string,customerId:string) {
  const row=await one(db,`SELECT h.id FROM client_case_legal_holds h LEFT JOIN client_case_hold_releases release ON release.hold_id=h.id
     WHERE h.org_id=? AND h.customer_id=? AND (h.case_id IS NULL OR h.case_id=?) AND release.hold_id IS NULL LIMIT 1`,orgId,customerId,caseId);
  if(row)return fail(409,"A legal hold protects the client account or case records.");
}

export async function canAdministerCase(db:Db, actor:Actor, row:ClientCase) {
  const allowed = adminCaseScope(actor);
  return Boolean(await one(db,`SELECT c.id FROM client_cases c WHERE c.org_id=? AND c.id=? AND (${allowed.sql})`,row.org_id,row.id,...allowed.args));
}

export async function canViewCaseFinance(db:Db,actor:Actor,row:Pick<ClientCase,"id"|"org_id">) {
  const allowed=staffCaseScope(actor,"c","finance");
  return Boolean(await one(db,`SELECT c.id FROM client_cases c WHERE c.org_id=? AND c.id=? AND ${allowed.sql}`,
    row.org_id,row.id,...allowed.args));
}

export async function notifyCaseStaff(db:Db, row:Pick<ClientCase,"id"|"org_id"|"assigned_employee_id"|"reference">, title:string, body:string, dedupeKey?:string,tab?:"followups") {
  if (!row.assigned_employee_id) return;
  const key = dedupeKey ? await digest(`case-notice:${row.org_id}:${row.id}:${row.assigned_employee_id}:${dedupeKey}`) : id();
  await run(db,`INSERT INTO notifications(id,employee_id,title,body,href,release_stage)
    SELECT ?,e.id,?,?,?,? FROM employees e WHERE e.id=? AND e.org_id=? AND e.status='Active' AND COALESCE(e.employment_status,'')<>'Ended' AND e.role<>'guest'
    ON CONFLICT(id) DO NOTHING`,key,title.slice(0,150),body.slice(0,500),
    "/staff/client-casework?"+new URLSearchParams({case:row.id,...(tab?{tab}:{})}),taskDataset(),row.assigned_employee_id,row.org_id);
}

export async function recordCaseEvent(db:Db, row:Pick<ClientCase,"id"|"org_id">, event:string, subject:{employeeId:string}|{customerId:string}) {
  await run(db,"INSERT INTO client_case_events(id,org_id,case_id,event,employee_id,customer_id,created_at) VALUES(?,?,?,?,?,?,?)",
    id(),row.org_id,row.id,event,"employeeId" in subject?subject.employeeId:null,"customerId" in subject?subject.customerId:null,now());
}

async function caseNotice(db:Db,row:ClientCase,type:"case"|"document",title:string,body:string,dedupeKey:string) {
  await notifyClient(db,row.customer_id,{type,title,body,href:"/customer/cases?case="+encodeURIComponent(row.id),dedupeKey});
}

const visibleCaseFields = `
  c.id,c.reference,c.title,c.service,c.country,c.client_status,
  CASE WHEN rep.id IS NOT NULL THEN c.representative_name ELSE '' END AS representative_name,
  CASE WHEN rep.id IS NOT NULL THEN c.representative_designation ELSE '' END AS representative_designation,
  (c.communication_enabled AND rep.id IS NOT NULL AND c.client_status<>'Closed') AS communication_enabled,
  c.created_at,c.submitted_at,c.application_submitted_on::text AS application_submitted_on,COALESCE(c.client_updated_at,c.created_at) AS updated_at`;
const activeRepresentative = `LEFT JOIN employees rep ON rep.id=c.assigned_employee_id AND rep.org_id=c.org_id AND rep.status='Active'
  AND COALESCE(rep.employment_status,'')<>'Ended' AND rep.role<>'guest'`;

export async function clientCaseView(db:Db,customerId:string, target:string,limit=100) {
  requireClientCases();
  if (!target) return { cases:await all(db,`SELECT ${visibleCaseFields} FROM client_cases c ${activeRepresentative}
      WHERE c.org_id=? AND c.customer_id=? ORDER BY COALESCE(c.client_updated_at,c.created_at) DESC,c.id DESC LIMIT 100`,orgId,customerId) };
  const row = await one(db,`SELECT ${visibleCaseFields} FROM client_cases c ${activeRepresentative}
    WHERE c.org_id=? AND c.customer_id=? AND c.id=?`,orgId,customerId,target);
  if (!row) return fail(404,"This case is unavailable.");
  const [updates,requests,messages] = await Promise.all([
    all(db,`SELECT id,title,body,proposed_status,submission_date::text AS submission_date,decided_at AS published_at
      FROM client_case_updates WHERE org_id=? AND case_id=? AND decision='Published' ORDER BY decided_at DESC,id DESC LIMIT ?`,orgId,target,limit),
    all(db,`SELECT id,title,instructions,due_on::text AS due_on,status,expected_category,created_at,updated_at FROM client_case_document_requests
      WHERE org_id=? AND case_id=? ORDER BY due_on,id LIMIT ?`,orgId,target,limit),
    all(db,`SELECT id,direction,display_name,body,created_at FROM
      (SELECT id,direction,display_name,body,created_at FROM client_case_messages WHERE org_id=? AND case_id=? ORDER BY created_at DESC,id DESC LIMIT ?)
      m ORDER BY created_at,id`,orgId,target,limit),
  ]);
  return {case:row,updates,requests,messages};
}

export async function staffCaseView(db:Db,actor:Actor,target:string,search="",page={cases:0,registrations:0}) {
  requireClientCases();
  requireStaff(actor);
  if (!target) {
    const allowed = staffCaseScope(actor), query=str(search,"case search",100,false).toLowerCase();
    const caseFile=caseFileEnabled(),pageSize=50;
    const [cases,registrations,caseServices,caseEmployees] = await Promise.all([
      all(db,`SELECT c.id,c.reference,c.title,c.service,c.country,c.assigned_employee_id,c.representative_name,
        c.internal_status,c.client_status,c.revision,c.created_at,c.updated_at,client.name AS customer_name
        ${caseFileEnabled()?",c.service_id,c.application_type,c.priority":""}
        FROM client_cases c JOIN customers client ON client.id=c.customer_id WHERE c.org_id=? AND ${allowed.sql}
          AND (?='' OR strpos(lower(concat_ws(' ',c.reference,c.title,c.service,client.name${caseFileEnabled()?",client.email,client.id":""})),?)>0)
        ORDER BY CASE WHEN c.assigned_employee_id IS NULL THEN 0 ELSE 1 END,c.updated_at DESC,c.id LIMIT ? OFFSET ?`,
        actor.org_id,...allowed.args,query,query,caseFile?pageSize+1:100,caseFile?page.cases*pageSize:0),
      canSuper(actor) ? all(db,`SELECT customer.id,customer.name,customer.email,customer.created_at FROM customers customer
        WHERE (?='' OR strpos(lower(concat_ws(' ',customer.name,customer.email)),?)>0)
        ORDER BY customer.created_at DESC,customer.id LIMIT ? OFFSET ?`,
        query,query,caseFile?pageSize+1:50,caseFile?page.registrations*pageSize:0) : [],
      caseFile&&canSuper(actor)?caseFileCatalog(db):[],
      caseFile&&canSuper(actor)?all<{id:string;name:string;employee_no:string}>(db,`SELECT id,name,employee_no FROM employees
        WHERE org_id=? AND status='Active' AND employment_status<>'Ended' AND role<>'guest' ORDER BY name,id LIMIT 500`,actor.org_id):[],
    ]);
    return {cases:caseFile?cases.slice(0,pageSize):cases,registrations:caseFile?registrations.slice(0,pageSize):registrations,
      canCreate:canSuper(actor),...(caseFile?{caseServices,caseEmployees,moreCases:cases.length>pageSize,moreRegistrations:registrations.length>pageSize}:{})};
  }
  const row = await staffCaseFor(db,actor,target);
  const admin = await canAdministerCase(db,actor,row), allowed=scope(actor,"e");
  const [customer, employees, assignments, notes, requests, updates, messages, events,caseServices] = await Promise.all([
    one<CaseCustomer>(db,`SELECT id,name,email${caseFileEnabled()?",case_intake_pending_at,email_verified_at,suspended_at":""}
      FROM customers WHERE id=?`,row.customer_id),
    admin ? all(db,`SELECT e.id,e.name,e.employee_no FROM employees e WHERE e.org_id=? AND e.role<>'guest' AND e.status='Active'
      AND COALESCE(e.employment_status,'')<>'Ended' AND (${allowed.sql}) ORDER BY e.name,e.id LIMIT 500`,row.org_id,...allowed.args) : [],
    admin ? all(db,`SELECT a.id,a.assigned_at,a.ended_at,e.name FROM client_case_assignments a
      JOIN employees e ON e.id=a.employee_id AND e.org_id=a.org_id WHERE a.org_id=? AND a.case_id=? ORDER BY a.assigned_at DESC,a.id LIMIT 100`,row.org_id,target) : [],
    all(db,`SELECT n.id,n.body,n.created_at,e.name AS author FROM client_case_notes n JOIN employees e ON e.id=n.employee_id AND e.org_id=n.org_id
      WHERE n.org_id=? AND n.case_id=? ORDER BY n.created_at DESC,n.id DESC LIMIT 100`,row.org_id,target),
    all(db,`SELECT id,title,instructions,due_on::text AS due_on,status,expected_category,created_at,updated_at FROM client_case_document_requests
      WHERE org_id=? AND case_id=? ORDER BY due_on,id LIMIT 100`,row.org_id,target),
    all(db,`SELECT u.id,u.title,u.body,u.proposed_status,u.submission_date::text AS submission_date,u.created_at,u.created_by,u.decision,u.review_note,u.decided_at,e.name AS author
      FROM client_case_updates u JOIN employees e ON e.id=u.created_by AND e.org_id=u.org_id
      WHERE u.org_id=? AND u.case_id=? ORDER BY u.created_at DESC,u.id DESC LIMIT 100`,row.org_id,target),
    all(db,`SELECT id,direction,display_name,body,created_at FROM
      (SELECT id,direction,display_name,body,created_at FROM client_case_messages WHERE org_id=? AND case_id=? AND endpoint_id IS NULL ORDER BY created_at DESC,id DESC LIMIT 100)
      m ORDER BY created_at,id`,row.org_id,target),
    all(db,`SELECT history.id,history.event,history.created_at,COALESCE(e.name,customer.name) AS actor
      FROM client_case_events history LEFT JOIN employees e ON e.id=history.employee_id AND e.org_id=history.org_id
      LEFT JOIN customers customer ON customer.id=history.customer_id WHERE history.org_id=? AND history.case_id=?
      ORDER BY history.created_at DESC,history.id DESC LIMIT 100`,row.org_id,target),
    caseFileEnabled()&&admin?caseFileCatalog(db):[],
  ]);
  const applicant=caseFileEnabled()&&customer?{
    id:customer.id,name:customer.name,email:customer.email,phone:await clientCaseContact(db,customer),
    account_state:customer.suspended_at?"Suspended":customer.email_verified_at?"Active":"Awaiting verification",
  }:customer;
  return {case:row,customer:applicant,employees,assignments,notes,requests,updates,messages,events,canManage:admin,canPrivacy:canSuper(actor),viewer:actor.id,
    ...(caseFileEnabled()?{
      caseServices,
      canViewFinance:await canViewCaseFinance(db,actor,row),
      ...(admin?{websiteInquiries:await all(db,`SELECT i.id,i.name,i.email,i.message,i.created_at,i.status,l.linked_at
        FROM client_case_inquiries l JOIN inquiries i ON i.id=l.inquiry_id
        WHERE l.org_id=? AND l.case_id=? ORDER BY i.created_at DESC,i.id DESC LIMIT 100`,row.org_id,row.id)}:{}),
    }:{})};
}

function requireCaseInquiryIntake(actor: Actor) {
  if (!caseFileEnabled()) return fail(404,"Website enquiry intake is unavailable.");
  requireSuper(actor);
  if (actor.org_id!==orgId) return fail(403,"This website enquiry queue is outside your organization.");
}

export async function staffCaseInquiryView(db: Db, actor: Actor, search: string, page: number, selected: string) {
  requireCaseInquiryIntake(actor);
  const pageSize=25, query=search.toLowerCase();
  const rows=await all<WebsiteInquiry & {case_id:string|null;case_reference:string|null;account_exists:boolean}>(db,`
    SELECT i.id,i.name,i.email,i.country,i.service,i.message,i.created_at,i.status,i.customer_id,
      c.id AS case_id,c.reference AS case_reference,(i.customer_id IS NOT NULL OR matched.id IS NOT NULL) AS account_exists
    FROM inquiries i LEFT JOIN customers matched ON i.customer_id IS NULL AND matched.email=lower(i.email)
    LEFT JOIN client_case_inquiries link ON link.inquiry_id=i.id AND link.org_id=?
    LEFT JOIN client_cases c ON c.id=link.case_id AND c.org_id=link.org_id
    WHERE i.kind='inquiry' AND (?='' OR i.id=?)
      AND (?='' OR strpos(lower(concat_ws(' ',i.id,i.name,i.email,c.reference)),?)>0)
    ORDER BY i.created_at DESC,i.id DESC LIMIT ? OFFSET ?`,actor.org_id,selected,selected,query,query,pageSize+1,page*pageSize);
  return {rows:rows.slice(0,pageSize),more:rows.length>pageSize,services:await caseFileCatalog(db)};
}

async function caseFileDetails(db:Db,data:Record<string,unknown>,existing?:ClientCase) {
  const serviceId=str(data.serviceId,"immigration service",100,false)||null;
  const catalog=serviceId?await one<{id:string;name:string}>(db,"SELECT id,name FROM services WHERE id=? AND archived=0",serviceId):null;
  if(serviceId&&!catalog)return fail(400,"Choose an active Walshken service.");
  const service=catalog?.name??(existing&&data.service===undefined?existing.service:str(data.service,"immigration service",150));
  return {
    service,
    serviceId:catalog?.id??(existing?.service===service?existing.service_id??null:null),
    applicationType:data.applicationType===undefined?existing?.application_type??"":str(data.applicationType,"application type",120,false),
    priority:data.priority===undefined?existing?.priority??"Normal":pick(data.priority,caseFilePriorities,"case priority"),
  };
}

async function caseRepresentative(db:Db,actor:Actor,data:Record<string,unknown>) {
  const selected=str(data.employee,"representative",80,false),allowed=scope(actor,"e");
  const employee=selected?await one<Actor>(db,`SELECT e.* FROM employees e WHERE e.org_id=? AND e.id=? AND e.role<>'guest'
    AND e.status='Active' AND COALESCE(e.employment_status,'')<>'Ended' AND (${allowed.sql})`,actor.org_id,selected,...allowed.args):null;
  if(selected&&!employee)return fail(404,"Choose an active representative in your scope.");
  const alias=employee?str(data.representativeName,"company display name",100):"";
  const designation=employee?str(data.designation,"professional designation",100,false):"";
  if(/@|\+?\d[\d\s().-]{6,}\d/.test(alias+" "+designation))return fail(400,"Use a company-approved name and designation without personal contact details.");
  return {employee,alias,designation};
}

async function newCase(db:Db, customer:CaseCustomer, data:Record<string,unknown>, employee?:Actor, notifyApplicant=true) {
  const customerId=customer.id,organization=employee?.org_id??orgId;
  const details=caseFileEnabled()?await caseFileDetails(db,employee?data:{service:data.service,serviceId:data.serviceId}):null;
  const title=str(data.title,"case title",160),service=details?.service??str(data.service,"immigration service",150),market=country(data.country);
  const reason=str(data.message,"case background",5000,false), requestedId=str(data.requestId,"request reference",36,false);
  if (requestedId&&!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(requestedId)) return fail(400,"Refresh before submitting the case.");
  const caseId=requestedId.toLowerCase()||id(), reference="WAL-"+id().replaceAll("-","").slice(0,12).toUpperCase(), at=now();
  const saved=await run(db,`INSERT INTO client_cases(id,org_id,customer_id,reference,title,service,country,created_at,submitted_at,client_updated_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`,caseId,organization,customerId,reference,title,service,market,at,employee?null:at,at,at);
  if (!saved.count) {
    const row=await one<ClientCase>(db,"SELECT * FROM client_cases WHERE id=? AND org_id=? AND customer_id=? AND title=? AND service=? AND country=?",caseId,organization,customerId,title,service,market);
    if(!row)return fail(409,"The submission already exists. Open a new case to continue.");
    return json({ok:true,id:row.id,reference:row.reference,message:"Case received."});
  }
  if(details){
    await run(db,"UPDATE client_cases SET service_id=?,application_type=?,priority=? WHERE org_id=? AND id=?",
      details.serviceId,details.applicationType,details.priority,organization,caseId);
    if(employee&&data.employee){
      const representative=await caseRepresentative(db,employee,data),appointed=representative.employee;
      if(appointed){
        await run(db,`UPDATE client_cases SET assigned_employee_id=?,department_id=?,division_id=?,representative_name=?,
          representative_designation=? WHERE id=? AND org_id=?`,appointed.id,appointed.department_id,appointed.division_id,
          representative.alias,representative.designation,caseId,organization);
        await run(db,`INSERT INTO client_case_assignments(id,org_id,case_id,employee_id,assigned_by,assigned_at)
          VALUES(?,?,?,?,?,?)`,id(),organization,caseId,appointed.id,employee.id,at);
      }
    }
  }
  const row=await one<ClientCase>(db,"SELECT * FROM client_cases WHERE org_id=? AND id=?",organization,caseId);
  if(!row)return fail(500,"The case could not be loaded.");
  if(reason) {
    if(employee) await run(db,"INSERT INTO client_case_notes(id,org_id,case_id,employee_id,body,created_at) VALUES(?,?,?,?,?,?)",id(),organization,caseId,employee.id,reason,at);
    else await run(db,`INSERT INTO client_case_messages(id,org_id,case_id,direction,customer_id,display_name,body,created_at)
      VALUES(?,?,?,'Client',?,?,?,?)`,id(),organization,caseId,customerId,customer.name,reason,at);
  }
  await recordCaseEvent(db,row,employee?"Staff opened a case":"Client submitted a case",employee?{employeeId:employee.id}:{customerId});
  if(notifyApplicant&&!customer.case_intake_pending_at)await caseNotice(db,row,"case","Case received","Your immigration case has been received.",caseId+":received");
  if(employee&&row.assigned_employee_id){
    await recordCaseEvent(db,row,"Case representative assigned",{employeeId:employee.id});
    await notifyCaseStaff(db,row,"Client case assigned","Open your casework queue to review the assignment.",caseId+":assigned");
  }
  if (!employee) {
    await run(db,`INSERT INTO notifications(id,employee_id,title,body,href,release_stage)
      SELECT ?||':'||e.id,e.id,'New client case','Review the new case in the client casework queue.',?,?
      FROM employees e WHERE e.org_id=? AND e.role='super_admin' AND e.status='Active' AND COALESCE(e.employment_status,'')<>'Ended'
      ON CONFLICT(id) DO NOTHING`,await digest("case-inbox:"+caseId),"/staff/client-casework?case="+encodeURIComponent(caseId),taskDataset(),organization);
  }
  return json({ok:true,id:row.id,reference,message:"Case received."},201);
}

async function assertCommunication(db:Db,row:ClientCase) {
  assertCaseFileOpen(row);
  const active=row.assigned_employee_id&&await one(db,`SELECT id FROM employees WHERE id=? AND org_id=? AND status='Active'
    AND COALESCE(employment_status,'')<>'Ended' AND role<>'guest'`,row.assigned_employee_id,row.org_id);
  if (!row.communication_enabled || row.client_status==="Closed" || !active) return fail(409,"Messaging requires an active representative and an open communication channel.");
}

async function registerCaseApplicantAccount(db:Db,data:Record<string,unknown>) {
  str(data.serviceId,"Walshken service",100);
  const mailbox=email(data.email),name=str(data.name,"legal applicant name",100),pending=now();
  const lockedPassword=await passwordHash(randomBytes(48).toString("base64url"));
  const account=await one<CaseCustomer>(db,`INSERT INTO customers(id,name,email,password_hash,case_intake_pending_at)
    VALUES(?,?,?,?,?) ON CONFLICT(email) DO NOTHING RETURNING id,name,email,case_intake_pending_at`,id(),name,mailbox,lockedPassword,pending);
  if(!account)return fail(409,"An applicant with this email already exists. Add the case from their existing registration.");
  await saveClientIntakePhone(db,account.id,data.phone);
  return account;
}

async function staffCaseInquiryAction(db: Db, actor: Actor, action: string, data: Record<string,unknown>) {
  requireCaseInquiryIntake(actor);
  const source=str(data.inquiry,"website enquiry",80);
  const reference=action==="enquiry-attach"?str(data.reference,"case reference",80).toUpperCase():null;
  const inquiry=await one<WebsiteInquiry>(db,"SELECT * FROM inquiries WHERE id=? AND kind='inquiry' FOR UPDATE",source);
  if(!inquiry)return fail(404,"This website enquiry is unavailable.");
  const saved=await one<{id:string;reference:string}>(db,`SELECT c.id,c.reference
    FROM client_case_inquiries link JOIN client_cases c ON c.id=link.case_id AND c.org_id=link.org_id
    WHERE link.org_id=? AND link.inquiry_id=?`,actor.org_id,source);
  if(saved){
    if(reference&&reference!==saved.reference)return fail(409,"This enquiry is already linked to another case.");
    return json({ok:true,...saved,message:"This enquiry is already linked to the case."});
  }
  if(!inquiry.customer_id&&data.confirmOwnership!==true){
    return fail(400,"Confirm you have checked the contact's identity before linking a public enquiry.");
  }

  const mailbox=inquiry.customer_id?null:email(inquiry.email);
  const account=await one<CaseCustomer>(db,`SELECT id,name,email,case_intake_pending_at,email_verified_at,suspended_at
    FROM customers WHERE ${inquiry.customer_id?"id":"email"}=? FOR UPDATE`,inquiry.customer_id??mailbox);
  if(inquiry.customer_id&&!account)return fail(404,"The original applicant account is unavailable.");
  if(account?.suspended_at||(!inquiry.customer_id&&account&&!account.email_verified_at&&!account.case_intake_pending_at)){
    return fail(409,"This applicant account must be active or awaiting case-intake verification.");
  }

  let target: {id:string;reference:string;customer_id:string};
  if(reference){
    if(!account)return fail(409,"Open a case for the enquiry before linking it.");
    const row=await one<ClientCase>(db,`SELECT * FROM client_cases
      WHERE org_id=? AND reference=? AND customer_id=? FOR UPDATE`,actor.org_id,reference,account.id);
    if(!row)return fail(404,"This case is unavailable for the applicant on this enquiry.");
    assertCaseFileOpen(row);
    target=row;
  }else{
    const caseData={
      title:data.title,serviceId:str(data.serviceId,"Walshken service",100),
      country:data.country,applicationType:data.applicationType,priority:data.priority,
    };
    const applicant=account??await registerCaseApplicantAccount(db,{...caseData,name:data.name,email:mailbox});
    const created=await newCase(db,applicant,caseData,actor,false);
    const {id:caseId,reference:caseReference}=await created.json();
    target={id:caseId,reference:caseReference,customer_id:applicant.id};
  }
  const linkedAt=now();
  await run(db,`INSERT INTO client_case_inquiries(inquiry_id,org_id,case_id,customer_id,linked_by,linked_at)
    VALUES(?,?,?,?,?,?)`,source,actor.org_id,target.id,target.customer_id,actor.id,linkedAt);
  if(reference)await run(db,"UPDATE client_cases SET updated_at=?,revision=revision+1 WHERE org_id=? AND id=?",linkedAt,actor.org_id,target.id);
  await recordCaseEvent(db,{id:target.id,org_id:actor.org_id},"Website enquiry linked",{employeeId:actor.id});
  await audit(db,actor,"Website enquiry linked to case","client_case",target.id).run();
  return json({ok:true,id:target.id,reference:target.reference,message:"Website enquiry linked to the case."},reference?200:201);
}

async function updateCaseTeam(db:Db,actor:Actor,row:ClientCase,action:string,data:Record<string,unknown>,at:string) {
  if(!caseFileEnabled())return fail(404,"Case team management is unavailable.");
  const target=str(data.employee,"case team member",80);
  const membership=await one<{id:string;can_view_finance:boolean}>(db,`SELECT id,can_view_finance FROM client_case_team_members
    WHERE org_id=? AND case_id=? AND employee_id=? AND ended_at IS NULL`,row.org_id,row.id,target);
  if(action==="team-remove"){
    if(!membership)return fail(409,"This case member is no longer assigned.");
    await run(db,"UPDATE client_case_team_members SET ended_by=?,ended_at=? WHERE id=? AND org_id=?",actor.id,at,membership.id,row.org_id);
    return "Case team member removed";
  }
  if(target===row.assigned_employee_id)return fail(409,"The case coordinator already has case access.");
  if(typeof data.canViewFinance!=="boolean")return fail(400,"Choose whether the employee may view case finances.");
  const allowed=scope(actor,"e");
  if(!await one(db,`SELECT e.id FROM employees e WHERE e.org_id=? AND e.id=? AND e.status='Active'
      AND e.employment_status<>'Ended' AND e.role<>'guest' AND (${allowed.sql})`,row.org_id,target,...allowed.args)){
    return fail(404,"Choose an active employee in your staff scope.");
  }
  if(membership?.can_view_finance===data.canViewFinance)return fail(409,"This employee already has that case access.");
  if(membership)await run(db,"UPDATE client_case_team_members SET ended_by=?,ended_at=? WHERE id=? AND org_id=?",actor.id,at,membership.id,row.org_id);
  const key=id();
  await run(db,`INSERT INTO client_case_team_members(id,org_id,case_id,employee_id,can_view_finance,assigned_by,assigned_at)
    VALUES(?,?,?,?,?,?,?)`,key,row.org_id,row.id,target,data.canViewFinance,actor.id,at);
  await notifyCaseStaff(db,{...row,assigned_employee_id:target},membership?"Case access updated":"Case team assignment",
    "Open your casework queue to see your case assignment.",key);
  return membership?"Case team permissions updated":"Case team member assigned";
}

export async function customerCaseAction(db:Db,customer:CaseCustomer,action:string,data:Record<string,unknown>) {
  requireClientCases();
  await throttle(db,"client-case:"+customer.id,60,60_000);
  if (action==="submit") return db.transaction(tx=>newCase(tx,customer,data));
  if (action!=="message") return fail(404,"This case action is unavailable.");
  return db.transaction(async tx=>{
    const row=await clientCaseFor(tx,customer.id,str(data.case,"case",80),true);
    await assertCommunication(tx,row);
    const key=id(),body=str(data.body,"message",4000);
    await run(tx,`INSERT INTO client_case_messages(id,org_id,case_id,direction,customer_id,display_name,body,created_at)
      VALUES(?,?,?,'Client',?,?,?,?)`,key,row.org_id,row.id,customer.id,customer.name,body,now());
    await notifyCaseStaff(tx,row,"Client case message","Open the assigned case to read a new client message.",key);
    await run(tx,"UPDATE client_cases SET updated_at=?,client_updated_at=? WHERE org_id=? AND id=?",now(),now(),row.org_id,row.id);
    await recordCaseEvent(tx,row,"Client message sent",{customerId:customer.id});
    return json({ok:true,message:"Message sent."},201);
  });
}

export async function staffCaseAction(db:Db,actor:Actor,action:string,data:Record<string,unknown>) {
  requireClientCases();
  requireStaff(actor);
  await throttle(db,"staff-client-case:"+actor.id,90,60_000);
  const response=await db.transaction(async tx=>{
    if(action==="enquiry-create"||action==="enquiry-attach")return staffCaseInquiryAction(tx,actor,action,data);
    if (action==="create"||action==="create-applicant") {
      if (!canSuper(actor)) return fail(403,"Organization case administration is required to open a case from the registration queue.");
      if(action==="create-applicant"){
        if(!caseFileEnabled())return fail(404,"Staff applicant intake is unavailable.");
        return newCase(tx,await registerCaseApplicantAccount(tx,data),data,actor);
      }
      const account=await one<CaseCustomer>(tx,`SELECT id,name,email${caseFileEnabled()?",case_intake_pending_at":""}
        FROM customers WHERE id=?`,str(data.customer,"client account",80));
      if(!account)return fail(404,"This client registration is unavailable.");
      return newCase(tx,account,data,actor);
    }
    const row=await staffCaseFor(tx,actor,str(data.case,"case",80),true);
    const change=action!=="message"&&action!=="note";
    if(change&&integer(data.revision,"case revision",1,2147483646)!==row.revision)return fail(409,"This case has changed. Refresh before continuing.");
    const admin=await canAdministerCase(tx,actor,row),at=now(),key=id();
    const staff={employeeId:actor.id};
    let event:string, visibleChange=false;
    if (action==="team-assign"||action==="team-remove") {
      if(!admin)return fail(403,"Scoped case administration is required to manage the team.");
      event=await updateCaseTeam(tx,actor,row,action,data,at);
    } else if (action==="assign"||action==="client-access") {
      if(!admin)return fail(403,"Scoped case administration is required.");
      visibleChange=true;
      if(action==="client-access"){
        if(typeof data.enabled!=="boolean")return fail(400,"Choose whether client communication is permitted.");
        await run(tx,"UPDATE client_cases SET communication_enabled=? WHERE id=? AND org_id=?",data.enabled,row.id,row.org_id);
        event=data.enabled?"Client communication enabled":"Client communication disabled";
      }else{
        const {employee,alias,designation}=await caseRepresentative(tx,actor,data);
        if (row.assigned_employee_id!==(employee?.id??null)) {
          await run(tx,"UPDATE client_case_assignments SET ended_at=?,ended_by=? WHERE org_id=? AND case_id=? AND ended_at IS NULL",at,actor.id,row.org_id,row.id);
          if(employee&&caseFileEnabled())await run(tx,`UPDATE client_case_team_members SET ended_by=?,ended_at=?
            WHERE org_id=? AND case_id=? AND employee_id=? AND ended_at IS NULL`,actor.id,at,row.org_id,row.id,employee.id);
          if(employee)await run(tx,`INSERT INTO client_case_assignments(id,org_id,case_id,employee_id,assigned_by,assigned_at)
            VALUES(?,?,?,?,?,?)`,key,row.org_id,row.id,employee.id,actor.id,at);
        }
        await run(tx,`UPDATE client_cases SET assigned_employee_id=?,department_id=?,division_id=?,representative_name=?,representative_designation=?
          WHERE org_id=? AND id=?`,employee?.id??null,employee?.department_id??row.department_id,employee?.division_id??row.division_id,alias,designation,row.org_id,row.id);
        if(employee){
          await caseNotice(tx,row,"case","Your case representative was updated","Open your case to see your company representative.",row.id+":assignment:"+row.revision);
          await notifyCaseStaff(tx,{...row,assigned_employee_id:employee.id},"Client case assigned","Open your casework queue to review the assignment.",key);
        }
        event=employee?"Case representative assigned":"Case representative removed";
      }
    } else if (action==="internal-status"){
      const stage=pick(data.status,internalCaseStatuses,"internal stage");
      if(caseFileEnabled()&&(stage==="Closed"||caseIsClosed(row)))return fail(409,"Use Filing and closure to close or reopen a case.");
      await run(tx,"UPDATE client_cases SET internal_status=? WHERE org_id=? AND id=?",stage,row.org_id,row.id);
      event="Internal case stage updated";
    } else if (action==="note"){
      await run(tx,"INSERT INTO client_case_notes(id,org_id,case_id,employee_id,body,created_at) VALUES(?,?,?,?,?,?)",key,row.org_id,row.id,actor.id,str(data.body,"internal note",5000),at);
      event="An internal case note was added";
    } else if (action==="message"){
      if(caseFileEnabled()&&row.assigned_employee_id!==actor.id&&!admin)return fail(403,"Only the case coordinator or a case administrator can send an applicant message.");
      await assertCommunication(tx,row);
      visibleChange=true;
      const identity=row.assigned_employee_id===actor.id?row.representative_name:"Walshken Client Services";
      await run(tx,`INSERT INTO client_case_messages(id,org_id,case_id,direction,employee_id,display_name,body,created_at)
        VALUES(?,?,?,'Company',?,?,?,?)`,key,row.org_id,row.id,actor.id,identity,str(data.body,"message",4000),at);
      await caseNotice(tx,row,"case","New case message","Open your portal to read the message from Walshken.",key);
      event="Client-visible message sent";
    } else if (action==="propose"){
      if (row.client_status==="Closed") return fail(409,"Closed cases do not accept new progress proposals.");
      const proposed=data.status?pick(data.status,visibleCaseStatuses,"client-visible stage"):null;
      if(caseFileEnabled()&&proposed==="Closed")return fail(409,"Use Filing and closure to close the case.");
      await run(tx,`INSERT INTO client_case_updates(id,org_id,case_id,title,body,proposed_status,submission_date,created_by,created_at)
        VALUES(?,?,?,?,?,?,?,?,?)`,key,row.org_id,row.id,str(data.title,"update title",150),str(data.body,"client-visible wording",5000),proposed,date(data.submissionDate,"submission date",false),actor.id,at);
      event="Client update sent for review";
    } else if (action==="review"){
      if (!admin) return fail(403,"Scoped case administration is required to publish an update.");
      const update=await one<{id:string;created_by:string;decision:string;proposed_status:string|null;submission_date:string|null}>(tx,`SELECT id,created_by,decision,proposed_status,submission_date::text AS submission_date
        FROM client_case_updates WHERE org_id=? AND case_id=? AND id=? FOR UPDATE`,row.org_id,row.id,str(data.update,"proposed update",80));
      if (!update||update.decision!=="Pending") return fail(409,"This update is no longer awaiting review.");
      if (update.created_by===actor.id) return fail(403,"A different authorized administrator must review the proposal.");
      const decision=pick(data.decision,["Published","Returned"] as const,"publication decision");
      if(caseFileEnabled()&&decision==="Published"&&(update.proposed_status==="Closed"||caseIsClosed(row))){
        return fail(409,"Return this update or use the controlled closure process.");
      }
      await run(tx,`UPDATE client_case_updates SET decision=?,decided_by=?,decided_at=?,review_note=? WHERE org_id=? AND id=?`,
        decision,actor.id,at,str(data.reviewNote,"review note",1500),row.org_id,update.id);
      if (decision==="Published"){
        visibleChange=true;
        if(update.proposed_status)await run(tx,"UPDATE client_cases SET client_status=? WHERE org_id=? AND id=?",update.proposed_status,row.org_id,row.id);
        if(update.submission_date)await run(tx,"UPDATE client_cases SET application_submitted_on=? WHERE org_id=? AND id=?",update.submission_date,row.org_id,row.id);
        await caseNotice(tx,row,"case","Case progress updated","A reviewed case update is available in your portal.",update.id+":published");
      }
      event=decision==="Published"?"Client case update published":"Client case update returned to staff";
    } else if (action==="request-document"||action==="edit-document"){
      if(row.client_status==="Closed")return fail(409,"Closed cases do not accept document requests.");
      visibleChange=true;
      const title=str(data.title,"requirement",150),instructions=str(data.instructions,"document instructions",2000),due=date(data.due,"deadline");
      const expected=data.expectedCategory===""||data.expectedCategory==null?null:pick(data.expectedCategory,clientDocumentCategories,"document category");
      if(action==="request-document"){
        await run(tx,`INSERT INTO client_case_document_requests(id,org_id,case_id,title,instructions,due_on,expected_category,created_by,created_at,updated_at)
          VALUES(?,?,?,?,?,?,?,?,?,?)`,key,row.org_id,row.id,title,instructions,due,expected,actor.id,at,at);
        event="Client document request opened";
      }else{
        const result=await run(tx,`UPDATE client_case_document_requests SET title=?,instructions=?,due_on=?,updated_at=?,
          expected_category=CASE WHEN ?::boolean THEN ?::text ELSE expected_category END
          WHERE org_id=? AND case_id=? AND id=? AND status IN('Open','Replacement requested')`,
        title,instructions,due,at,data.expectedCategory!==undefined,expected,row.org_id,row.id,str(data.request,"document request",80));
        if(!result.count)return fail(409,"Only requirements awaiting the client can be edited.");
        event="Client document request updated";
      }
      await caseNotice(tx,row,"document",action==="request-document"?"New document requirement":"Document requirement updated",
        "Open your portal to review the requested document and deadline.",key+":requested");
    } else if (action==="cancel-document"){
      const result=await run(tx,`UPDATE client_case_document_requests SET status='Cancelled',updated_at=? WHERE org_id=? AND case_id=? AND id=?
        AND status IN('Open','Replacement requested')`,at,row.org_id,row.id,str(data.request,"document request",80));
      if(!result.count)return fail(409,"Only open requests awaiting the client can be cancelled.");
      visibleChange=true;
      event="Client document request cancelled";
    } else if (action==="case-details"){
      if(!admin)return fail(403,"Scoped case administration is required.");
      if(row.client_status==="Closed")return fail(409,"Reopen the case before editing its details.");
      const details=caseFileEnabled()?await caseFileDetails(tx,data,row):null;
      const title=str(data.title,"case title",160),service=details?.service??str(data.service,"immigration service",150),market=country(data.country);
      await run(tx,"UPDATE client_cases SET title=?,service=?,country=? WHERE org_id=? AND id=?",title,service,market,row.org_id,row.id);
      if(details)await run(tx,"UPDATE client_cases SET service_id=?,application_type=?,priority=? WHERE org_id=? AND id=?",
        details.serviceId,details.applicationType,details.priority,row.org_id,row.id);
      visibleChange=true;
      event="Client case details updated";
    } else return fail(404,"This case action is unavailable.");
    await run(tx,`UPDATE client_cases SET revision=revision+?,updated_at=?,client_updated_at=CASE WHEN ? THEN ? ELSE client_updated_at END
      WHERE org_id=? AND id=?`,change?1:0,at,visibleChange,at,row.org_id,row.id);
    await recordCaseEvent(tx,row,event,staff);
    return json({ok:true,message:event+"."});
  });
  if(["assign","client-access","review"].includes(action)){
    try {
      const {refreshClientCallCaseAccess}=await import("./client-calls");
      await refreshClientCallCaseAccess(db,actor.org_id,str(data.case,"case",80));
    } catch { console.error("Client call refresh deferred after an authorized case change"); }
  }
  return response;
}
