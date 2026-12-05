import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GET, POST } from "../app/api/client-case-followups/route.ts";
import { caseFollowupOverview, maintainCaseFollowups } from "../lib/walshken/client-case-followups.ts";
import { staffCalendar } from "../lib/walshken/staff-calendar.ts";
import { actorFor, all, database, digest, now, one, run } from "../lib/walshken/server.ts";

const source=process.cwd(), scratch=mkdtempSync(join(tmpdir(),"walshken-case-followup-")), migrations=join(scratch,"supabase","migrations");
mkdirSync(migrations,{recursive:true});
symlinkSync(join(source,"drizzle"),join(scratch,"drizzle"),"dir");
for (const file of [
  "20261122145905_staff_document_security.sql", "20261122192455_employee_task_workflow.sql", "20261125231710_staff_unit_memberships.sql",
  "20261127090000_client_identity.sql", "20261127090200_client_cases.sql",
  "20261205090001_client_case_file.sql", "20261205090300_client_case_followups.sql",
]) copyFileSync(join(source,"supabase","migrations",file),join(migrations,file));
process.chdir(scratch);
process.on("exit",()=>rmSync(scratch,{recursive:true,force:true}));
delete process.env.DATABASE_URL;
delete process.env.WALSHKEN_SERVER_INTEGRATIONS;
process.env.NODE_ENV="test";
process.env.WALSHKEN_CLIENT_PORTAL_ENABLED="1";
process.env.WALSHKEN_CASE_FILE_ENABLED="1";
process.env.WALSHKEN_REQUIRE_STAFF_MFA="1";
process.env.WALSHKEN_TASK_DATASET="preview";

const db=database(), origin="https://case-followups.walshken.test";
const at=minutes=>new Date(Date.now()+minutes*60_000).toISOString();
const wall=minutes=>at(minutes).slice(0,16);
const plan={timeZone:"UTC",dueLocal:wall(120),reminderLocal:wall(60),title:"Review applicant admission letter",description:"Review the issued letter",
  instructions:"Verify admission source privately",priority:"High"};
await run(db,"INSERT INTO organizations(id,name,time_zone) VALUES('walshken','Walshken','UTC')");

async function employee(name,role,confirmed=true) {
  const id=randomUUID(), token=randomUUID()+randomUUID();
  await run(db,`INSERT INTO employees(id,org_id,employee_no,name,email,role,phone,time_zone)
    VALUES(?,'walshken',?,?,?,?,?,'UTC')`,id,id,name,`${id}@staff.test`,role,"123-555-0110");
  await run(db,"INSERT INTO sessions(id,employee_id,expires_at,agent) VALUES(?,?,?,'fixture')",await digest(token),id,at(500));
  if (confirmed) await run(db,"INSERT INTO staff_mfa(employee_id,secret,setup_expires_at,confirmed_at) VALUES(?,'fixture',?,?)",id,at(2),now());
  return {id,token,cookie:`walshken_session=${token}`};
}

async function caseFor(title,owner) {
  const customerId=randomUUID(), caseId=randomUUID();
  await run(db,"INSERT INTO customers(id,name,email,password_hash,email_verified_at) VALUES(?,?,?,'fixture',?)",customerId,title,`${customerId}@applicant.test`,now());
  await run(db,`INSERT INTO client_cases(id,org_id,customer_id,reference,title,service,country,assigned_employee_id,representative_name,created_at,updated_at)
    VALUES(?,'walshken',?,?,?,'Study permit','CA',?,'Walshken Case Desk',?,?)`,caseId,customerId,caseId,title,owner.id,now(),now());
  return {customerId,caseId};
}

const [admin,coordinator,assignee,manager,otherMember,guest,unconfirmed]=await Promise.all([
  employee("Test administrator","super_admin"),employee("Case coordinator","employee"),employee("Case reviewer","employee"),
  employee("Department manager","manager"),employee("Case teammate","employee"),employee("Guest member","guest"),employee("Unconfirmed staff","employee",false),
]);
await run(db,"UPDATE employees SET manager_id=? WHERE id=?",manager.id,assignee.id);
const {customerId,caseId}=await caseFor("QA applicant one",coordinator), {caseId:unrelated}=await caseFor("QA applicant two",admin);
const memberId=randomUUID();
for (const [employeeId,membership] of [[assignee.id,memberId],[otherMember.id,randomUUID()]]) {
  await run(db,`INSERT INTO client_case_team_members(id,org_id,case_id,employee_id,assigned_by,assigned_at)
    VALUES(?,'walshken',?,?,?,?)`,membership,caseId,employeeId,admin.id,now());
}

async function request(account,status,body,query=caseId,host=origin,view="") {
  const params=new URLSearchParams(query ? {case:query} : {});
  if (view) params.set("view",view);
  const response=await (body ? POST : GET)(new Request(origin+"/api/client-case-followups?"+params,{
    method:body?"POST":"GET",headers:{origin:host,"content-type":"application/json",...(account?{cookie:account.cookie}:{})},
    body:body?JSON.stringify({case:query,...body}):undefined,
  }));
  const result=await response.json();
  assert.equal(response.status,status,JSON.stringify(result));
  assert.equal(response.headers.get("cache-control"),"no-store");
  return result;
}

await request(null,401);
await request({cookie:"walshken_customer="+randomUUID()},401);
await request(unconfirmed,403);
await request(guest,403);
await request(manager,404);
await request(assignee,403,{action:"create",...plan,employee:assignee.id});
await request(coordinator,403,{action:"create",...plan,employee:assignee.id},caseId,"https://outside.test");
await request(coordinator,409,{action:"create",...plan,employee:manager.id});
await request(coordinator,400,{action:"create",...plan,reminderLocal:wall(130),employee:assignee.id});
assert.equal((await request(coordinator,200)).staff.length,3);

const {id:task}=await request(coordinator,201,{action:"create",...plan,employee:assignee.id});
const caseData=await request(assignee,200);
assert.equal(caseData.rows[0].id,task);
assert.equal(caseData.rows[0].instructions,plan.instructions);
assert.equal(caseData.rows[0].dueAt,plan.dueLocal+":00.000Z");
assert.equal(caseData.events[0].action,"Assigned");
assert.equal(caseData.events[0].actorName,"Case coordinator");
assert.equal((await request(assignee,200,null,"")).rows.length,1);
assert.equal((await request(otherMember,200,null,"")).rows.length,0);
await request(otherMember,403,{action:"status",id:task,revision:1,status:"Completed"});
await request(admin,404,{action:"status",id:task,revision:1,status:"Completed"},unrelated);

const summary=await caseFollowupOverview(db,{id:caseId,org_id:"walshken"});
assert.equal(summary.next.id,task);
assert.equal(summary.open,1);
assert.equal(summary.overdue,0);
const initialNotice=await one(db,"SELECT title,body,href,release_stage FROM notifications WHERE employee_id=? AND title='Case follow-up assigned'",assignee.id);
assert.equal(initialNotice.release_stage,"preview");
assert.match(initialNotice.href,/tab=followups/);
assert.doesNotMatch(initialNotice.body,/admission|QA applicant/i);

const bounds=new URLSearchParams({anchor:plan.dueLocal.slice(0,10),view:"day",types:"task"});
const assignedCalendar=await (await staffCalendar(db,await actorFor(db,assignee.token),bounds)).json();
const calendarEntry=assignedCalendar.calendar.entries.find(item=>item.id==="case-followup:"+task);
assert.equal(calendarEntry.title,plan.title);
assert.equal(calendarEntry.startsAt,plan.dueLocal+":00.000Z");
assert.ok(calendarEntry.href.includes("followup="+task));
const managerCalendar=await (await staffCalendar(db,await actorFor(db,manager.token),bounds)).json();
assert.ok(managerCalendar.calendar.roster.some(person=>person.id===assignee.id));
assert.ok(!managerCalendar.calendar.entries.some(item=>item.title===plan.title));

assert.equal(await maintainCaseFollowups(db,"walshken",at(70)),1);
assert.equal(await maintainCaseFollowups(db,"walshken",at(70)),0);
assert.equal(await maintainCaseFollowups(db,"walshken",at(125)),1);
assert.equal(await maintainCaseFollowups(db,"walshken",at(125)),0);
assert.deepEqual((await all(db,"SELECT kind FROM client_case_followup_notices WHERE followup_id=? ORDER BY kind",task)).map(row=>row.kind),["Overdue","Reminder"]);

await request(assignee,200,{action:"status",id:task,revision:1,status:"Waiting for applicant",note:"Applicant to send missing item"});
await request(coordinator,409,{action:"edit",id:task,revision:1,...plan,employee:otherMember.id});
await request(coordinator,200,{action:"edit",id:task,revision:2,...plan,dueLocal:wall(190),reminderLocal:wall(150),employee:otherMember.id});
assert.equal((await request(assignee,200,null,"")).rows.length,0);
assert.equal((await request(otherMember,200,null,"")).rows[0].revision,3);
await request(assignee,403,{action:"status",id:task,revision:3,status:"Completed"});
await request(otherMember,200,{action:"status",id:task,revision:3,status:"Completed",note:"Checks complete"});
const completed=await request(coordinator,200);
assert.equal(completed.rows[0].status,"Completed");
assert.ok(completed.rows[0].completedAt);
assert.equal((await caseFollowupOverview(db,{id:caseId,org_id:"walshken"})).open,0);
assert.ok(completed.events.some(event=>event.action==="Reassigned" && event.staffName==="Case teammate"));
assert.ok(completed.events.some(event=>event.action==="Completed"));
assert.equal(await maintainCaseFollowups(db,"walshken",at(220)),0);

const revocationTask=(await request(coordinator,201,{action:"create",...plan,employee:assignee.id})).id;
await run(db,"UPDATE client_case_team_members SET ended_at=?,ended_by=? WHERE id=?",now(),admin.id,memberId);
await request(assignee,404);
assert.equal((await request(assignee,200,null,"")).rows.length,0);
assert.equal(await maintainCaseFollowups(db,"walshken",at(90)),0);
await request(coordinator,200,{action:"status",id:revocationTask,revision:1,status:"Cancelled",note:"Assign elsewhere"});
await run(db,"UPDATE client_cases SET internal_status='Closed' WHERE id=?",caseId);
assert.equal((await request(coordinator,200)).closed,true);
await request(coordinator,409,{action:"create",...plan,employee:coordinator.id});

const options={action:"settings",taskTypes:"Application review\nDocument chase",priorities:"Routine\nTime sensitive",revision:0};
await request(coordinator,403,null,"",origin,"settings");
await request(coordinator,403,options,"");
await request(admin,400,{...options,taskTypes:"Review\nreview"},"");
assert.equal((await request(admin,200,null,"",origin,"settings")).revision,0);
await request(admin,200,options,"");
await request(admin,409,options,"");
assert.deepEqual((await request(admin,200,null,"",origin,"settings")).taskTypes,["Application review","Document chase"]);
await request(admin,400,{action:"create",...plan,kind:"General",employee:admin.id},unrelated);
const configuredTask=(await request(admin,201,{action:"create",...plan,kind:"Document chase",priority:"Time sensitive",employee:admin.id},unrelated)).id;
await request(admin,200,{...options,taskTypes:"Application review",priorities:"Routine",revision:1},"");
const configured=(await request(admin,200,null,unrelated)).rows[0];
assert.equal(configured.id,configuredTask);
assert.equal(configured.kind,"Document chase");
assert.equal(configured.priority,"Time sensitive");
await request(admin,200,{action:"edit",id:configuredTask,revision:1,...plan,kind:configured.kind,priority:configured.priority,employee:admin.id},unrelated);
assert.ok(await one(db,"SELECT id FROM audit WHERE actor_id=? AND action='Case follow-up settings updated'",admin.id));

await run(db,"CREATE ROLE fixture_followup_runtime NOLOGIN NOSUPERUSER NOBYPASSRLS");
for (const table of ["client_case_followups","client_case_followup_events","client_case_followup_notices","client_case_followup_config"]) {
  await run(db,`GRANT SELECT ON ${table} TO fixture_followup_runtime`);
  await run(db,`CREATE POLICY fixture_org_scope ON ${table} TO fixture_followup_runtime USING (org_id='walshken')`);
}
await db.transaction(async tx=>{
  await run(tx,"SET LOCAL ROLE fixture_followup_runtime");
  assert.ok(await one(tx,"SELECT id FROM client_case_followups WHERE id=?",task));
  await run(tx,"SELECT set_config('walshken.client_customer_id',?,true)",customerId);
  assert.equal(await one(tx,"SELECT id FROM client_case_followups WHERE id=?",task),null);
  assert.equal(await one(tx,"SELECT id FROM client_case_followup_events WHERE followup_id=?",task),null);
  assert.equal(await one(tx,"SELECT followup_id FROM client_case_followup_notices WHERE followup_id=?",task),null);
  assert.equal(await one(tx,"SELECT org_id FROM client_case_followup_config"),null);
});

console.log("PASS case follow-up routes, case-team permissions, due-time calendar, staff Tasks list, reminders and overdue dedupe, reschedule and reassign, completion history, Super Admin task options, revocation, closed-case guard, and applicant RLS.");
