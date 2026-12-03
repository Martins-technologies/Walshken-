import { assertCaseFileOpen, canAdministerCase, eligibleCaseTeam, notifyCaseStaff, staffCaseFor, staffCaseScope, type ClientCase } from "./client-cases";
import { caseFileEnabled } from "./client-feature";
import { caseFollowupStatuses, type CaseFollowup, type CaseFollowupBucket, type CaseFollowupData, type CaseFollowupHistory, type CaseFollowupOptions, type CaseFollowupStatus } from "./client-case-followup-types";
import { meetingLocalCandidates } from "./meeting-time";
import { all, audit, fail, id, integer, now, one, pick, requireStaff, requireSuper, run, str, timeZone, type Actor, type Db } from "./server";
import { taskPriorities } from "./task-types";

type Stamp = string | Date;
type FollowupRow = {
  id: string;
  org_id: string;
  case_id: string;
  employee_id: string;
  title: string;
  kind: string;
  description: string;
  instructions: string;
  priority: string;
  status: CaseFollowupStatus;
  due_at: Stamp;
  reminder_at: Stamp | null;
  time_zone: string;
  revision: number;
  schedule_version: number;
  completed_at: Stamp | null;
};
type NamedFollowup = FollowupRow & {staff_name:string; case_reference:string};
type FollowupEvent = Omit<CaseFollowupHistory, "createdAt" | "dueAt"> & {createdAt: Stamp; dueAt: Stamp};
type Change = "Assigned" | "Edited" | "Reassigned" | "Rescheduled" | "Status updated" | "Completed" | "Cancelled" | "Reopened";
const pageSize = 20;
const isOpen = (status: CaseFollowupStatus) => status !== "Completed" && status !== "Cancelled";
const activeStatus = "f.status NOT IN ('Completed','Cancelled')";
const activeEmployee = `staff.status='Active' AND staff.employment_status<>'Ended' AND staff.role<>'guest'`;
const namedFields = "f.*,staff.name AS staff_name,c.reference AS case_reference";
const iso = (stamp: Stamp) => new Date(stamp).toISOString();
const closedCase = (row: ClientCase) => row.internal_status === "Closed" || row.client_status === "Closed";

function present(row: NamedFollowup, at: string): CaseFollowup {
  return {
    id:row.id, caseId:row.case_id, caseReference:row.case_reference, employeeId:row.employee_id, staffName:row.staff_name,
    title:row.title, kind:row.kind, description:row.description, instructions:row.instructions, priority:row.priority, status:row.status,
    dueAt:iso(row.due_at), reminderAt:row.reminder_at ? iso(row.reminder_at) : null, timeZone:row.time_zone,
    completedAt:row.completed_at ? iso(row.completed_at) : null, revision:row.revision,
    overdue:isOpen(row.status) && iso(row.due_at) < at,
  };
}

const followsCase = `JOIN client_cases c ON c.org_id=f.org_id AND c.id=f.case_id
  JOIN employees staff ON staff.org_id=f.org_id AND staff.id=f.employee_id`;

export function requireCaseFollowups() {
  if (!caseFileEnabled()) return fail(404,"Case follow-ups are unavailable.");
}

async function followupOptions(db: Db, org: string): Promise<CaseFollowupOptions> {
  const row = await one<{task_types:string[];priorities:string[];revision:number;updated_at:Stamp}>(db,
    "SELECT task_types,priorities,revision,updated_at FROM client_case_followup_config WHERE org_id=?",org);
  return row ? {taskTypes:row.task_types,priorities:row.priorities,revision:row.revision,updatedAt:iso(row.updated_at)}
    : {taskTypes:["General"],priorities:[...taskPriorities],revision:0,updatedAt:null};
}

export async function caseFollowupSettings(db: Db, actor: Actor) {
  requireCaseFollowups();
  requireSuper(actor);
  return followupOptions(db,actor.org_id);
}

function optionLines(value: unknown, label: string) {
  const items = str(value,label,1300).split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
  if (items.length<1 || items.length>20 || items.some(item=>item.length>50 || /[\u0000-\u001f\u007f]/.test(item))
    || new Set(items.map(item=>item.toLowerCase())).size !== items.length) {
    return fail(400,`Enter 1 to 20 unique ${label}, one per line, up to 50 characters each.`);
  }
  return items;
}

export async function saveCaseFollowupSettings(db: Db, actor: Actor, data: Record<string,unknown>) {
  requireCaseFollowups();
  requireSuper(actor);
  const types = optionLines(data.taskTypes,"follow-up types"), priorities = optionLines(data.priorities,"priorities");
  const revision = integer(data.revision,"settings revision",0,2147483646);
  return db.transaction(async tx=>{
    const saved = revision===0
      ? await one(tx,`INSERT INTO client_case_followup_config(org_id,task_types,priorities,updated_by)
        VALUES(?,?::text[],?::text[],?) ON CONFLICT(org_id) DO NOTHING RETURNING revision`,actor.org_id,types,priorities,actor.id)
      : await one(tx,`UPDATE client_case_followup_config SET task_types=?::text[],priorities=?::text[],updated_by=?,updated_at=now(),revision=revision+1
        WHERE org_id=? AND revision=? RETURNING revision`,types,priorities,actor.id,actor.org_id,revision);
    if (!saved) return fail(409,"Follow-up settings changed. Reload them before saving.");
    await audit(tx,actor,"Case follow-up settings updated","client case follow-up settings",actor.org_id).run();
    return {message:"Follow-up settings saved."};
  });
}

export async function caseFollowupOverview(db: Db, row: Pick<ClientCase,"id"|"org_id">) {
  const [next, counts] = await Promise.all([
    one<{id:string; title:string; due_at:Stamp; staff_name:string}>(db,`SELECT f.id,f.title,f.due_at,staff.name AS staff_name
      FROM client_case_followups f JOIN employees staff ON staff.org_id=f.org_id AND staff.id=f.employee_id
      WHERE f.org_id=? AND f.case_id=? AND ${activeStatus} ORDER BY f.due_at,f.id LIMIT 1`,row.org_id,row.id),
    one<{open:number; overdue:number}>(db,`SELECT COUNT(*)::int AS open,COUNT(*) FILTER (WHERE f.due_at<?)::int AS overdue
      FROM client_case_followups f WHERE f.org_id=? AND f.case_id=? AND ${activeStatus}`,now(),row.org_id,row.id),
  ]);
  return {next:next ? {id:next.id,title:next.title,dueAt:iso(next.due_at),staffName:next.staff_name} : null,
    open:counts?.open ?? 0,overdue:counts?.overdue ?? 0};
}

async function manageCaseFollowups(db: Db, actor: Actor, row: ClientCase) {
  return row.assigned_employee_id === actor.id || await canAdministerCase(db,actor,row);
}

export async function caseFollowupData(db: Db, actor: Actor, caseId: string, page: number, bucket: CaseFollowupBucket, followupId: string): Promise<CaseFollowupData> {
  requireCaseFollowups();
  requireStaff(actor);
  const caseRow = caseId ? await staffCaseFor(db,actor,caseId) : null;
  const allowed = staffCaseScope(actor,"c");
  const at = now();
  const filters = {
    all:"true",open:activeStatus,upcoming:`${activeStatus} AND f.due_at>=?`,overdue:`${activeStatus} AND f.due_at<?`,
    completed:"f.status='Completed'",cancelled:"f.status='Cancelled'",
  };
  const filtered = followupId ? "f.id=?" : filters[bucket];
  const filterArgs = followupId ? [followupId] : ["upcoming","overdue"].includes(bucket) ? [at] : [];
  const rows = await all<NamedFollowup>(db,`SELECT ${namedFields} FROM client_case_followups f ${followsCase}
    WHERE f.org_id=? AND ${caseRow ? "f.case_id=?" : "f.employee_id=? AND c.internal_status<>'Closed' AND c.client_status<>'Closed'"} AND (${allowed.sql}) AND (${filtered})
    ORDER BY CASE WHEN ${activeStatus} THEN 0 ELSE 1 END,f.due_at,f.id LIMIT ? OFFSET ?`,
    actor.org_id,caseRow?.id ?? actor.id,...allowed.args,...filterArgs,pageSize+1,(page-1)*pageSize);
  const visible = rows.slice(0,pageSize);
  const closed = Boolean(caseRow && closedCase(caseRow));
  const canManage = Boolean(caseRow && !closed && await manageCaseFollowups(db,actor,caseRow));
  const [staff, events, options] = await Promise.all([
    canManage && caseRow ? eligibleCaseTeam(db,caseRow) : [],
    caseRow && visible.length ? all<FollowupEvent>(db,`SELECT history.id,history.followup_id AS "followupId",history.action,
      performer.name AS "actorName",assignee.name AS "staffName",history.status,history.details,
      history.due_at AS "dueAt",history.created_at AS "createdAt"
      FROM client_case_followups f JOIN LATERAL (
        SELECT e.* FROM client_case_followup_events e WHERE e.org_id=f.org_id AND e.case_id=f.case_id AND e.followup_id=f.id
        ORDER BY e.created_at DESC,e.id DESC LIMIT 50
      ) history ON true
      JOIN employees performer ON performer.org_id=history.org_id AND performer.id=history.employee_id
      JOIN employees assignee ON assignee.org_id=history.org_id AND assignee.id=history.assignee_id
      WHERE f.org_id=? AND f.case_id=? AND f.id=ANY(?::text[]) ORDER BY history.created_at DESC,history.id DESC`,
      actor.org_id,caseRow.id,visible.map(row=>row.id)) : [],
    canManage ? followupOptions(db,actor.org_id) : null,
  ]);
  return {rows:visible.map(row=>present(row,at)),staff,events:events.map(event=>({...event,createdAt:iso(event.createdAt),dueAt:iso(event.dueAt)})),
    taskTypes:options?.taskTypes ?? [],priorities:options?.priorities ?? [],canManage,closed,viewerId:actor.id,timeZone:actor.time_zone,page,hasNext:rows.length>pageSize};
}

function localDeadline(value: unknown, zone: string, label: string, required = true) {
  const local = str(value,label,16,required);
  if (!local) return null;
  const candidates = meetingLocalCandidates(local,zone);
  if (candidates.length !== 1) return fail(400,`Choose an unambiguous ${label} in the selected time zone.`);
  return candidates[0];
}

async function plannedFollowup(db: Db, row: ClientCase, data: Record<string,unknown>, previous?: FollowupRow) {
  const zone = timeZone(data.timeZone);
  const dueAt = localDeadline(data.dueLocal,zone,"due date and time")!;
  const reminderAt = localDeadline(data.reminderLocal,zone,"reminder date and time",false);
  const stamp = now();
  if ((!previous || dueAt !== iso(previous.due_at)) && dueAt <= stamp) return fail(400,"Choose a future due time.");
  if (reminderAt && reminderAt >= dueAt) return fail(400,"The reminder must be before the due time.");
  if (reminderAt && (!previous?.reminder_at || reminderAt !== iso(previous.reminder_at)) && reminderAt <= stamp) {
    return fail(400,"Choose a future reminder time.");
  }
  const employee = str(data.employee,"assignee",80);
  if (!(await eligibleCaseTeam(db,row)).some(person=>person.id === employee)) return fail(409,"Choose a current member of the case team.");
  const options = await followupOptions(db,row.org_id);
  const kind = pick(data.kind ?? previous?.kind ?? options.taskTypes[0],[...options.taskTypes,...(previous?[previous.kind]:[])],"follow-up type");
  const priority = pick(data.priority,[...options.priorities,...(previous?[previous.priority]:[])],"priority");
  return {employee,dueAt,reminderAt,zone,title:str(data.title,"title",150),description:str(data.description,"description",3000,false),
    instructions:str(data.instructions,"internal instructions",3000,false),priority,kind};
}

async function recordFollowup(db: Db, actor: Actor, row: FollowupRow, action: Change, details: string) {
  await run(db,`INSERT INTO client_case_followup_events(id,org_id,case_id,followup_id,employee_id,assignee_id,action,status,due_at,details)
    VALUES(?,?,?,?,?,?,?,?,?,?)`,id(),row.org_id,row.case_id,row.id,actor.id,row.employee_id,action,row.status,row.due_at,details);
  await audit(db,actor,`Case follow-up ${action.toLowerCase()}`,"client case follow-up",row.id).run();
}

const notificationTitles: Partial<Record<Change,string>> = {
  Assigned:"Case follow-up assigned",Reassigned:"Case follow-up assigned",Rescheduled:"Case follow-up rescheduled",
  Reopened:"Case follow-up reopened",Cancelled:"Case follow-up cancelled",Completed:"Case follow-up completed",
};

export async function changeCaseFollowup(db: Db, actor: Actor, caseId: string, action: string, data: Record<string,unknown>) {
  requireCaseFollowups();
  requireStaff(actor);
  return db.transaction(async tx=>{
    const caseRow = await staffCaseFor(tx,actor,caseId,true);
    assertCaseFileOpen(caseRow);
    const canManage = await manageCaseFollowups(tx,actor,caseRow);
    if (action === "create") {
      if (!canManage) return fail(403,"Only the case coordinator or an authorized administrator can assign follow-ups.");
      const input = await plannedFollowup(tx,caseRow,data);
      const row = await one<FollowupRow>(tx,`INSERT INTO client_case_followups(id,org_id,case_id,employee_id,created_by,title,kind,description,instructions,priority,due_at,reminder_at,time_zone)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING *`,id(),caseRow.org_id,caseRow.id,input.employee,actor.id,input.title,input.kind,input.description,
        input.instructions,input.priority,input.dueAt,input.reminderAt,input.zone);
      if (!row) return fail(409,"This follow-up could not be created.");
      await recordFollowup(tx,actor,row,"Assigned","");
      await notifyCaseStaff(tx,{...caseRow,assigned_employee_id:row.employee_id},"Case follow-up assigned","Open the case file to review your assigned follow-up.",`followup:${row.id}:assigned`,"followups");
      return {id:row.id,message:"Follow-up assigned."};
    }

    const target = str(data.id,"follow-up",80);
    const previous = await one<FollowupRow>(tx,`SELECT * FROM client_case_followups WHERE org_id=? AND case_id=? AND id=? FOR UPDATE`,caseRow.org_id,caseRow.id,target);
    if (!previous) return fail(404,"This case follow-up is unavailable.");
    if (previous.revision !== integer(data.revision,"follow-up revision",1,2147483646)) return fail(409,"This follow-up changed. Reload it before saving.");
    if (!canManage && previous.employee_id !== actor.id) return fail(403,"Only the assignee or an authorized case manager can change this follow-up.");
    const stamp = now();
    let changed: FollowupRow | null;
    let change: Change;
    let details = "";
    if (action === "edit") {
      if (!canManage) return fail(403,"Only the case coordinator or an authorized administrator can edit, reassign or reschedule follow-ups.");
      if (!isOpen(previous.status)) return fail(409,"Reopen the follow-up before editing it.");
      const input = await plannedFollowup(tx,caseRow,data,previous);
      const reassigned = previous.employee_id !== input.employee;
      const rescheduled = iso(previous.due_at) !== input.dueAt || previous.time_zone !== input.zone
        || (previous.reminder_at ? iso(previous.reminder_at) : null) !== input.reminderAt;
      change = reassigned ? "Reassigned" : rescheduled ? "Rescheduled" : "Edited";
      if (reassigned && rescheduled) details = "The due time or reminder also changed.";
      changed = await one<FollowupRow>(tx,`UPDATE client_case_followups SET employee_id=?,title=?,kind=?,description=?,instructions=?,priority=?,
        due_at=?,reminder_at=?,time_zone=?,updated_at=?,revision=revision+1,schedule_version=schedule_version+?
        WHERE org_id=? AND case_id=? AND id=? RETURNING *`,input.employee,input.title,input.kind,input.description,input.instructions,input.priority,
        input.dueAt,input.reminderAt,input.zone,stamp,reassigned || rescheduled ? 1 : 0,caseRow.org_id,caseRow.id,target);
    } else if (action === "status") {
      const status = pick(data.status,caseFollowupStatuses,"status");
      if (status === previous.status) return fail(409,"This follow-up already has that status.");
      const reopening = !isOpen(previous.status);
      if ((status === "Cancelled" || reopening) && !canManage) return fail(403,"Only an authorized case manager can cancel or reopen follow-ups.");
      if (reopening && status !== "Pending") return fail(409,"Reopen this follow-up before changing its status.");
      if (!canManage && !(await eligibleCaseTeam(tx,caseRow)).some(person=>person.id===previous.employee_id)) {
        return fail(404,"You are no longer assigned to this case.");
      }
      details = str(data.note,"change reason",1000,status === "Cancelled" || reopening);
      change = reopening ? "Reopened" : status === "Completed" ? "Completed" : status === "Cancelled" ? "Cancelled" : "Status updated";
      changed = await one<FollowupRow>(tx,`UPDATE client_case_followups SET status=?,completed_at=?,updated_at=?,revision=revision+1,
        schedule_version=schedule_version+? WHERE org_id=? AND case_id=? AND id=? RETURNING *`,status,status === "Completed" ? stamp : null,
        stamp,reopening ? 1 : 0,caseRow.org_id,caseRow.id,target);
    } else {
      return fail(404,"This follow-up action is unavailable.");
    }
    if (!changed) return fail(409,"This follow-up changed. Reload it before saving.");
    await recordFollowup(tx,actor,changed,change,details);
    const recipient = change === "Completed" ? caseRow.assigned_employee_id : changed.employee_id;
    const notice = notificationTitles[change];
    if (notice && recipient && recipient !== actor.id && (await eligibleCaseTeam(tx,caseRow)).some(person=>person.id===recipient)) {
      await notifyCaseStaff(tx,{...caseRow,assigned_employee_id:recipient},notice,"Open the case file to review the follow-up.",`followup:${changed.id}:${changed.revision}`,"followups");
    }
    return {id:changed.id,message:"Follow-up updated."};
  });
}

type CalendarFollowup = {id:string; case_id:string; title:string; employee_id:string; status:CaseFollowupStatus; due_at:Stamp};

export async function caseFollowupCalendarRows(db: Db, actor: Actor, employees: string[], from: string, until: string) {
  if (!caseFileEnabled() || !employees.length) return [];
  const permission = staffCaseScope(actor,"c");
  return all<CalendarFollowup>(db,`SELECT f.id,f.case_id,f.title,f.employee_id,f.status,f.due_at
    FROM client_case_followups f ${followsCase} WHERE f.org_id=? AND ${activeEmployee}
      AND f.status<>'Cancelled' AND f.employee_id=ANY(?::text[]) AND f.due_at>=? AND f.due_at<? AND (${permission.sql})
      AND (f.status='Completed' OR (c.internal_status<>'Closed' AND c.client_status<>'Closed'))
    ORDER BY f.due_at,f.id LIMIT 2001`,actor.org_id,employees,from,until,...permission.args);
}

export async function maintainCaseFollowups(db: Db, org: string, at=now(), budgetMs=3_000) {
  if (!caseFileEnabled() || budgetMs < 1) return 0;
  const deadline = Date.now()+budgetMs;
  type Pending = {id:string; case_id:string; schedule_version:number; kind:"Reminder"|"Overdue"};
  const due = await all<Pending>(db,`SELECT f.id,f.case_id,f.schedule_version,
      CASE WHEN f.due_at<=? THEN 'Overdue' ELSE 'Reminder' END AS kind
    FROM client_case_followups f ${followsCase} WHERE f.org_id=? AND c.internal_status<>'Closed' AND c.client_status<>'Closed'
      AND ${activeStatus} AND ${activeEmployee}
      AND (f.due_at<=? OR f.reminder_at<=?)
      AND (c.assigned_employee_id=f.employee_id OR EXISTS (SELECT 1 FROM client_case_team_members assignment
        WHERE assignment.org_id=f.org_id AND assignment.case_id=f.case_id AND assignment.employee_id=f.employee_id AND assignment.ended_at IS NULL))
      AND NOT EXISTS (SELECT 1 FROM client_case_followup_notices notice WHERE notice.followup_id=f.id AND notice.schedule_version=f.schedule_version
       AND notice.kind=CASE WHEN f.due_at<=? THEN 'Overdue' ELSE 'Reminder' END)
    ORDER BY COALESCE(f.reminder_at,f.due_at),f.id LIMIT 25`,at,org,at,at,at);
  let inserted = 0;
  for (const item of due) {
    if (Date.now()>=deadline) break;
    inserted += await db.transaction(async tx=>{
      const caseRow = await one<ClientCase>(tx,`SELECT * FROM client_cases WHERE org_id=? AND id=? AND internal_status<>'Closed' AND client_status<>'Closed' FOR UPDATE`,org,item.case_id);
      if (!caseRow) return 0;
      const row = await one<FollowupRow>(tx,`SELECT * FROM client_case_followups WHERE org_id=? AND case_id=? AND id=? AND schedule_version=? FOR UPDATE`,
        org,item.case_id,item.id,item.schedule_version);
      if (!row || !isOpen(row.status) || !(await eligibleCaseTeam(tx,caseRow)).some(person=>person.id===row.employee_id)) return 0;
      const stored = await one(tx,`INSERT INTO client_case_followup_notices(org_id,case_id,followup_id,schedule_version,kind) VALUES(?,?,?,?,?)
        ON CONFLICT(followup_id,schedule_version,kind) DO NOTHING RETURNING followup_id`,org,item.case_id,item.id,item.schedule_version,item.kind);
      if (!stored) return 0;
      await notifyCaseStaff(tx,{...caseRow,assigned_employee_id:row.employee_id},item.kind === "Reminder" ? "Case follow-up reminder" : "Case follow-up overdue",
        "Open the case file to review your follow-up.",`followup:${item.id}:${item.schedule_version}:${item.kind}`,"followups");
      return 1;
    });
  }
  return inserted;
}
