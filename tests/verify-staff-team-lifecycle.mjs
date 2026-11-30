import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const repo = process.cwd();
const fixture = mkdtempSync(join(tmpdir(),"walshken-staff-team-lifecycle-"));
mkdirSync(join(fixture,"supabase","migrations"),{recursive:true});
symlinkSync(join(repo,"drizzle"),join(fixture,"drizzle"),"dir");
for (const name of ["20261124192707_staff_readiness.sql","20261125231710_staff_unit_memberships.sql",
  "20261125232141_communication_directory_governance.sql","20261201112000_staff_chat_extras.sql",
  "20261130200000_staff_chat_realtime.sql","20261201020000_staff_chat_productivity.sql","20261201020500_staff_team_lifecycle.sql"]) {
  copyFileSync(join(repo,"supabase","migrations",name),join(fixture,"supabase","migrations",name));
}
process.chdir(fixture);
process.on("exit",()=>rmSync(fixture,{recursive:true,force:true}));
delete process.env.DATABASE_URL;
Object.assign(process.env,{NODE_ENV:"test",WALSHKEN_STAFF_CHAT_EXTRAS_ENABLED:"1",WALSHKEN_MANAGEMENT_COMMS_ENABLED:"1",
  WALSHKEN_MANAGEMENT_TEAMS_ENABLED:"1",WALSHKEN_STAFF_TEAM_LIFECYCLE_ENABLED:"1",WALSHKEN_REQUIRE_STAFF_MFA:"0",
  WALSHKEN_STAFF_CHAT_REALTIME_ENABLED:"1",WALSHKEN_STAFF_CHAT_PRODUCTIVITY_ENABLED:"1"});

const {database,digest,now}=await import("../lib/walshken/server.ts");
const {GET,POST}=await import("../app/api/workspace/[...parts]/route.ts");
const db=database();
const site="https://isolated.walshken.test";
const query=(statement,...args)=>db.prepare(statement,args).run();
await query("INSERT INTO organizations(id,name,group_creation) VALUES ('walshken','Walshken','All staff'),('unrelated','Unrelated','All staff') ON CONFLICT(id) DO NOTHING");
await query(`INSERT INTO units(id,org_id,kind,name) VALUES ('dept','walshken','Department','Operations'),
  ('team','walshken','Team','Product'),('private','walshken','Team','Private strategy'),('foreign','unrelated','Team','Foreign team')`);
async function staff(name,role="employee"){
  const employee={id:randomUUID(),token:randomUUID()+randomUUID()};
  await query(`INSERT INTO employees(id,org_id,employee_no,name,email,role,department_id) VALUES(?,'walshken',?,?,?,?,'dept')`,
    employee.id,employee.id,name,name+"@staff.invalid",role);
  await query(`INSERT INTO sessions(id,employee_id,expires_at,agent) VALUES(?,?,?,'Isolated QA')`,
    await digest(employee.token),employee.id,new Date(Date.now()+3_600_000).toISOString());
  return employee;
}
const [owner,member,admin,guest,unrelated]=await Promise.all([staff("Owner"),staff("Member"),staff("Admin","super_admin"),staff("Guest","guest"),staff("Unrelated")]);

async function request(person,expected,path,data){
  const context={params:Promise.resolve({parts:path.split("/")})};
  const headers={Origin:site,cookie:"walshken_session="+person.token,...(data===undefined?{}:{"content-type":"application/json"})};
  const response=await (data===undefined?GET:POST)(new Request(site+"/api/workspace/"+path,{
    method:data===undefined?"GET":"POST",headers,body:data===undefined?undefined:JSON.stringify(data),
  }),context);
  const result=await response.json();
  assert.equal(response.status,expected,path+" "+JSON.stringify(result));
  return result;
}
await request(owner,403,"organization/team-settings",{team:"team",revision:0,visibility:"Discoverable"});
await request(admin,404,"organization/team-settings",{team:"foreign",revision:0,visibility:"Discoverable"});
assert.deepEqual((await request(member,200,"messages/chat-team-discover",{query:""})).teams,[]);
await request(guest,403,"messages/chat-team-discover",{});
await request(member,404,"messages/chat-team-join",{team:"private"});
await request(member,404,"messages/chat-team-leave",{team:"private"});
await request(admin,200,"organization/team-settings",{team:"team",revision:0,visibility:"Discoverable",description:"Build a better portal"});
await request(admin,409,"organization/team-settings",{team:"team",revision:0,visibility:"Private"});
assert.equal((await request(member,200,"messages/chat-team-discover",{query:"portal"})).teams[0].description,"Build a better portal");

await query("INSERT INTO staff_communication_hidden_units(org_id,unit_id,created_by,created_at) VALUES('walshken','team',?,?)",admin.id,now());
assert.deepEqual((await request(member,200,"messages/chat-team-discover",{query:""})).teams,[]);
await request(member,404,"messages/chat-team-join",{team:"team"});
await query("DELETE FROM staff_communication_hidden_units WHERE org_id='walshken' AND unit_id='team'");

await request(owner,200,"messages/chat-team-join",{team:"team"});
const {id:channel}=await request(owner,201,"messages/create",{kind:"Group",title:"Project channel",members:[member.id]});
await request(owner,200,"messages/chat-metadata",{conversation:channel,title:"Project channel",description:"Team only",avatar:"work",visibility:"Discoverable",team:"team"});
await request(member,404,"conversation/"+channel);
await request(member,200,"messages/chat-team-join",{team:"team"});
assert.equal((await request(member,200,"messages/chat-team-discover",{query:""})).teams[0].member,true);
await request(member,200,"conversation/"+channel);
const {id:broad}=await request(owner,201,"messages/create",{kind:"Group",title:"Company contacts",members:[member.id,unrelated.id]});
const picks=await request(owner,200,"messages/chat-mention-targets",{conversation:broad,query:""});
assert.ok(picks.targets.some(target=>target.token==="@{Team: Product}"));
assert.ok(picks.targets.some(target=>target.token==="@{Department: Operations}"));
assert.ok(picks.targets.some(target=>target.token==="@{Group: Project channel}"));
assert.ok(!picks.targets.some(target=>target.name==="Private strategy"));
await request(member,403,"messages/chat-mention-targets",{conversation:broad});
await request(member,403,"messages/send",{conversation:broad,body:"@{Team: Product}"});
await request(owner,400,"messages/send",{conversation:broad,body:"@{Team: Private strategy}"});
const tag=await request(owner,201,"messages/send",{conversation:broad,body:"@{Team: Product} and @{Group: Project channel}"});
const mentions=await db.prepare("SELECT employee_id FROM staff_chat_mentions WHERE message_id=?",[tag.id]).all();
assert.deepEqual(mentions.results.map(row=>row.employee_id),[member.id]);
const departmentTag=await request(owner,201,"messages/send",{conversation:broad,body:"@{Department: Operations}"});
const departmentMentions=await db.prepare("SELECT employee_id FROM staff_chat_mentions WHERE message_id=? ORDER BY employee_id",[departmentTag.id]).all();
assert.deepEqual(departmentMentions.results.map(row=>row.employee_id),[member.id,unrelated.id].sort());
await request(member,201,"messages/send",{conversation:channel,body:"This message survives archiving."});
await request(admin,200,"organization/team-archive",{team:"team",revision:1});
assert.deepEqual((await request(member,200,"messages/chat-team-discover",{query:""})).teams,[]);
await request(member,404,"conversation/"+channel);
await request(owner,404,"messages/send",{conversation:channel,body:"Blocked by team archive."});
await request(owner,400,"messages/send",{conversation:broad,body:"@{Team: Product}"});
await request(admin,409,"organization/membership-add",{unit:"team",employee:member.id});
await request(admin,409,"organization/team-restore",{team:"team",revision:1});
await request(admin,200,"organization/team-restore",{team:"team",revision:2});
assert.equal((await request(member,200,"conversation/"+channel)).rows[0].body,"This message survives archiving.");
await request(owner,200,"messages/chat-team-leave",{team:"team"});
await request(owner,404,"conversation/"+channel);
const audit = await db.prepare(`SELECT action FROM audit WHERE target_id='team' ORDER BY action`).all();
assert.deepEqual(audit.results.map(entry=>entry.action),["Joined discoverable team","Joined discoverable team","Left team","Team archived","Team restored","Team settings updated"]);
console.log("PASS audited team lifecycle, private/hidden team discovery, archived channel ACL, restored history, revoked membership, and scoped named team, department, and group mentions.");
