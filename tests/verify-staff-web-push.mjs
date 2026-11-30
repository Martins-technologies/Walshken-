import assert from "node:assert/strict";
import { createECDH, randomBytes, randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import webPush from "web-push";

const project = process.cwd();
const fixture = mkdtempSync(join(tmpdir(),"walshken-web-push-"));
mkdirSync(join(fixture,"supabase","migrations"),{recursive:true});
symlinkSync(join(project,"drizzle"),join(fixture,"drizzle"),"dir");
for (const name of [
  "20261125231710_staff_unit_memberships.sql",
  "20261201110500_staff_username_identity.sql",
  "20261201020600_staff_web_push.sql",
]) copyFileSync(join(project,"supabase","migrations",name),join(fixture,"supabase","migrations",name));
process.chdir(fixture);
process.on("exit",()=>rmSync(fixture,{recursive:true,force:true}));
delete process.env.DATABASE_URL;
const vapid=webPush.generateVAPIDKeys();
Object.assign(process.env,{
  NODE_ENV:"test",WALSHKEN_STAFF_PUSH_PUBLIC_KEY:vapid.publicKey,WALSHKEN_STAFF_PUSH_PRIVATE_KEY:vapid.privateKey,
  WALSHKEN_STAFF_PUSH_SUBJECT:"mailto:staff@test.invalid",WALSHKEN_INTEGRATION_KEY:randomBytes(32).toString("base64"),
});
const { database, digest, now } = await import("../lib/walshken/server.ts");
const { maintainStaffWebPush } = await import("../lib/walshken/staff-web-push.ts");
const { GET, POST } = await import("../app/api/staff-web-push/route.ts");

const db=database(),origin="https://isolated.walshken.test";
const run=(statement,...values)=>db.prepare(statement,values).run();
const one=(statement,...values)=>db.prepare(statement,values).first();
await run("ALTER TABLE notifications ADD COLUMN release_stage text NOT NULL DEFAULT 'production'");
await run("INSERT INTO organizations(id,name) VALUES('walshken','Walshken') ON CONFLICT DO NOTHING");
async function staff(name) {
  const person={id:randomUUID(),token:randomUUID()+randomUUID()};
  await run("INSERT INTO employees(id,org_id,employee_no,name,email,role) VALUES(?,'walshken',?,?,?,'employee')",
    person.id,person.id,name,name+"@test.invalid");
  await run("INSERT INTO sessions(id,employee_id,expires_at,agent) VALUES(?,?,?,'Local Web Push verification')",
    await digest(person.token),person.id,new Date(Date.now()+3_600_000).toISOString());
  return person;
}
const staffA=await staff("A"), staffB=await staff("B");
async function call(person,expect,operation,subscription,caller=origin) {
  const headers={Origin:caller,"Content-Type":"application/json",...(person ? {cookie:"walshken_session="+person.token}:{})};
  const response=await (operation?POST:GET)(new Request(origin+"/api/staff-web-push",{
    headers,method:operation?"POST":"GET",body:operation?JSON.stringify({operation,subscription}):undefined,
  }));
  const body=await response.json();
  assert.equal(response.status,expect,JSON.stringify(body));
  return body;
}
const keyPair=createECDH("prime256v1");
keyPair.generateKeys();
const endpoint="https://fcm.googleapis.com/fcm/send/walshken-isolated";
const payload={endpoint,keys:{auth:randomBytes(16).toString("base64url"),p256dh:keyPair.getPublicKey().toString("base64url")}};
async function notify(person,title) {
  const id=randomUUID();
  await run("INSERT INTO notifications(id,employee_id,title,body,href) VALUES(?,?,?,?,?)",id,person.id,title,"Private workspace text","/staff/messages");
  return id;
}
await call(null,401);
await call(staffA,403,"enable",payload,"https://untrusted.invalid");
await call(staffA,400,"enable",{...payload,endpoint:"https://fcm.googleapis.com.other.invalid/"});
await call(staffA,400,"enable",{...payload,endpoint:"https://user@fcm.googleapis.com/fcm/send/forbidden"});
await notify(staffA,"Preexisting notification");
assert.equal((await call(staffA,200)).enabled,false);
assert.equal((await call(staffA,200,"enable",payload)).enabled,true);
await call(staffB,409,"enable",payload);
const stored = await one("SELECT encrypted_subscription FROM staff_web_push_subscriptions WHERE employee_id=?",staffA.id);
assert(!stored.encrypted_subscription.includes(endpoint));
const intended = await notify(staffA,"Send once");
await notify(staffB,"Other recipient");
const cleared=await notify(staffA,"Already seen");
await run("UPDATE notifications SET read_at=? WHERE id=?",now(),cleared);
const dispatched=[];
const service=async (target,message)=>{
  assert.equal(target.endpoint,endpoint);
  dispatched.push(JSON.parse(message));
};
let result=await maintainStaffWebPush(db,"walshken",3500,service);
assert.equal(result.delivered,1);
assert.equal(result.skipped,1);
assert.deepEqual(dispatched,[{id:intended}]);
await notify(staffA,"Retry then gone");
result=await maintainStaffWebPush(db,"walshken",3500,async()=>{throw Object.assign(new Error("limited"),{statusCode:429});});
assert.equal(result.deferred,1);
await run("UPDATE staff_web_push_queue SET due_at=?",now());
result=await maintainStaffWebPush(db,"walshken",3500,async()=>{throw Object.assign(new Error("gone"),{statusCode:410});});
assert.equal(result.skipped,1);
assert.equal((await call(staffA,200)).enabled,false);
assert.equal((await call(staffA,200,"enable",payload)).enabled,true);
await notify(staffA,"Revoked session");
await run("UPDATE sessions SET ended_at=? WHERE employee_id=?",now(),staffA.id);
await call(staffA,401);
assert.equal((await maintainStaffWebPush(db,"walshken",3500,service)).delivered,0);
assert.deepEqual(dispatched,[{id:intended}]);
assert.equal((await one("SELECT count(*)::int AS count FROM staff_web_push_subscriptions")).count,0);
console.log("PASS private browser subscriptions, authenticated control, encrypted device data, bounded retries, generic payloads, read suppression and session revocation.");
