import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const project=process.cwd(),fixture=mkdtempSync(join(tmpdir(),"walshken-staff-chat-extras-"));
mkdirSync(join(fixture,"supabase","migrations"),{recursive:true});
symlinkSync(join(project,"drizzle"),join(fixture,"drizzle"),"dir");
for(const name of [
  "20261124192707_staff_readiness.sql","20261125231710_staff_unit_memberships.sql","20261125232141_communication_directory_governance.sql",
  "20261201112000_staff_chat_extras.sql",
])copyFileSync(join(project,"supabase","migrations",name),join(fixture,"supabase","migrations",name));
process.chdir(fixture);
process.on("exit",()=>rmSync(fixture,{recursive:true,force:true}));
delete process.env.DATABASE_URL;
Object.assign(process.env,{NODE_ENV:"test",WALSHKEN_STAFF_CHAT_EXTRAS_ENABLED:"1",WALSHKEN_MANAGEMENT_COMMS_ENABLED:"1",
  WALSHKEN_REQUIRE_STAFF_MFA:"0"});
const {database,digest,now}=await import("../lib/walshken/server.ts");
const {GET,POST}=await import("../app/api/workspace/[...parts]/route.ts");
const {GET:avatar}=await import("../app/api/staff-chat-avatar/route.ts");
const db=database(),site="https://isolated.walshken.test";
const run=(sql,...args)=>db.prepare(sql,args).run();
const one=(sql,...args)=>db.prepare(sql,args).first();
await run("INSERT INTO organizations (id,name,group_creation) VALUES('walshken','Walshken','All staff') ON CONFLICT(id) DO NOTHING");
await run("INSERT INTO units(id,org_id,kind,name) VALUES('department','walshken','Department','Isolated operations'),('team','walshken','Team','Restricted team')");
async function staff(name,role="employee"){
  const employee={id:randomUUID(),token:randomUUID()+randomUUID(),name};
  await run(`INSERT INTO employees(id,org_id,employee_no,name,email,role,department_id) VALUES(?,'walshken',?,?,?,?,'department')`,
    employee.id,employee.id,name,name+"@staff.invalid",role);
  await run(`INSERT INTO sessions (id,employee_id,expires_at,agent) VALUES(?,?,?,'Isolated QA')`,
    await digest(employee.token),employee.id,new Date(Date.now()+3_600_000).toISOString());
  return employee;
}
const owner=await staff("Owner"),member=await staff("Member"),outside=await staff("Outsider"),admin=await staff("Admin","super_admin");
async function request(person,expected,path,data){
  const context={params:Promise.resolve({parts:path.split("?")[0].split("/")})};
  const headers={Origin:site,cookie:"walshken_session="+person.token,...(data===undefined?{}:{"content-type":"application/json"})};
  const response=await (data===undefined?GET:POST)(new Request(site+"/api/workspace/"+path,{
    method:data===undefined?"GET":"POST",headers,body:data===undefined?undefined:JSON.stringify(data),
  }),context);
  const body=await response.json();
  assert.equal(response.status,expected,path+" "+JSON.stringify(body));
  return body;
}
const action=(person,status,path,data)=>request(person,status,"messages/"+path,data);
const {id:group}=await action(owner,201,"create",{kind:"Group",title:"Group",members:[member.id]});
await action(owner,200,"chat-metadata",{conversation:group,title:"Planning",description:"Isolated QA",avatar:"work",visibility:"Discoverable",team:""});
let found=await action(outside,200,"chat-discover",{query:"Planning"});
assert.equal(found.channels[0].id,group);
await request(outside,404,"conversation/"+group);
await action(outside,201,"chat-join",{conversation:group});
assert.equal((await request(outside,200,"view/messages")).chatMetadata[0].description,"Isolated QA");
await action(outside,200,"chat-leave",{conversation:group});
await request(outside,404,"conversation/"+group);
await action(owner,409,"chat-leave",{conversation:group});

await action(member,200,"chat-preference",{conversation:group,setting:"favorite",enabled:true});
await action(member,200,"chat-preference",{conversation:group,setting:"muted",enabled:true});
const preference=(await request(member,200,"view/messages")).chatPreferences[0];
assert.equal(preference.favorite,true);
assert.equal(preference.muted,true);
const notify=person=>one("SELECT count(*)::int AS n FROM notifications WHERE employee_id=?",person.id).then(row=>row.n);
const beforeMute=await notify(member);
await action(owner,201,"send",{conversation:group,body:"Regular message"});
assert.equal(await notify(member),beforeMute);
await action(member,403,"send",{conversation:group,body:"Unauthorized important",announcement:true,priority:true});
await action(owner,200,"chat-moderator",{conversation:group,employee:member.id,operation:"add"});
await action(member,403,"chat-metadata",{conversation:group,title:"Planning",description:"Wrong visibility",avatar:"work",visibility:"Private",team:""});
const {id:main}=await action(owner,201,"send",{conversation:group,body:"**Test** @channel",format:"formatted",announcement:true,priority:true,groupMention:true});
assert.equal(await notify(member),beforeMute+1);
const {id:reply}=await action(member,201,"send",{conversation:group,body:"`response`",reply:main,thread:main,format:"formatted"});
const thread=await request(owner,200,"conversation/"+group+"?thread="+main);
assert.deepEqual(thread.rows.map(row=>row.id),[main,reply]);
assert.equal(thread.rows[0].announcement,true);
assert.equal(thread.rows[0].priority,true);
assert.equal(thread.rows[0].thread_count,1);
assert.equal(thread.rows[1].format,"formatted");
const focused=await request(owner,200,"conversation/"+group+"?focus="+main);
assert.equal(focused.rows[0].id,main);
await action(member,200,"pin",{conversation:group,id:main,pinned:"1"});
await action(owner,200,"chat-moderator",{conversation:group,employee:member.id,operation:"remove"});
await action(member,403,"pin",{conversation:group,id:main,pinned:"0"});

await action(member,201,"chat-report",{conversation:group,message:main,category:"Other",detail:"Review context"});
await action(member,200,"chat-report",{conversation:group,message:main,category:"Other"});
await action(member,403,"chat-report-review",{operation:"list"});
const moderation=(await action(admin,200,"chat-report-review",{operation:"list"})).rows[0];
assert(!Object.hasOwn(moderation,"detail"));
const auditBefore=await one("SELECT count(*)::int AS n FROM audit");
await action(admin,400,"chat-report-review",{id:moderation.id,operation:"open",reason:"Too few"});
const confidential=(await action(admin,200,"chat-report-review",{id:moderation.id,operation:"open",reason:"Investigate submitted report"})).item;
assert.equal(confidential.detail,"Review context");
assert.equal(confidential.message,"**Test** @channel");
assert.equal((await one("SELECT count(*)::int AS n FROM audit")).n,auditBefore.n+1);
await action(admin,200,"chat-report-review",{id:moderation.id,operation:"decide",status:"Reviewed",decision:"Resolved after a confidential review."});
await action(admin,409,"chat-report-review",{id:moderation.id,operation:"decide",status:"Dismissed",decision:"Another reviewer already decided."});

await run("INSERT INTO staff_unit_memberships(org_id,unit_id,employee_id,created_by,created_at) VALUES('walshken','team',?,?,?)",owner.id,admin.id,now());
await action(owner,200,"chat-metadata",{conversation:group,title:"Planning",description:"Scoped",avatar:"work",visibility:"Discoverable",team:"team"});
await request(member,404,"conversation/"+group);
found=await action(outside,200,"chat-discover",{query:"Planning"});
assert.equal(found.channels.length,0);
await request(owner,200,"conversation/"+group);

const {id:target}=await action(owner,201,"create",{kind:"Direct",members:member.id});
await action(owner,200,"chat-restrict",{conversation:target,enabled:true});
await action(owner,403,"send",{conversation:target,body:"Restricted."});
await action(member,403,"send",{conversation:target,body:"Restricted."});
assert.equal((await request(owner,200,"conversation/"+target)).chatPeerRestricted,true);
await action(owner,200,"chat-restrict",{conversation:target,enabled:false});
await action(member,201,"send",{conversation:target,body:"Access restored."});
const png=Buffer.from([1,2,3,4]);
await run("INSERT INTO staff_avatars(employee_id,mime,content,updated_at) VALUES (?,'image/png',?,?)",member.id,png,now());
const getAvatar=(person,employee)=>avatar(new Request(site+"/api/staff-chat-avatar?"+new URLSearchParams({conversation:target,employee}),{headers:{cookie:"walshken_session="+person.token}}));
const allowed=await getAvatar(owner,member.id);
assert.equal(allowed.status,200);
assert.equal(allowed.headers.get("cache-control"),"private, no-store");
assert.equal((await getAvatar(outside,member.id)).status,404);
await run("INSERT INTO staff_communication_hidden_employees(org_id,employee_id,created_by,created_at) VALUES('walshken',?,?,?)",member.id,admin.id,now());
assert.equal((await getAvatar(owner,member.id)).status,404);
console.log("PASS scoped discoverability and team ACL, favorites and mute, moderator privilege revocation, formatted announcement and thread, confidential reports, direct restrictions, and photo privacy.");
