import assert from "node:assert/strict";
import {randomBytes,randomUUID} from "node:crypto";
import {copyFileSync,mkdirSync,mkdtempSync,rmSync,symlinkSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setTimeout as wait} from "node:timers/promises";
import {GET as DraftGet,PUT as DraftPut} from "../app/api/staff-chat-drafts/route.ts";
import {purgeExpiredStaffChatDrafts} from "../lib/walshken/staff-chat-drafts.ts";
import {shiftChatMentions} from "../components/walshken/use-staff-chat-drafts.ts";
import {GET,POST} from "../app/api/staff-chat/[action]/route.ts";
import {GET as WorkspaceGet,POST as WorkspacePost} from "../app/api/workspace/[...parts]/route.ts";
import {database,digest,now,one,run} from "../lib/walshken/server.ts";

const root=process.cwd(),sandbox=mkdtempSync(join(tmpdir(),"walshken-staff-chat-realtime-"));
symlinkSync(join(root,"drizzle"),join(sandbox,"drizzle"),"dir");
const migrations=join(sandbox,"supabase","migrations");
mkdirSync(migrations,{recursive:true});
for(const name of ["20261124192707_staff_readiness.sql","20261125231710_staff_unit_memberships.sql","20261125232141_communication_directory_governance.sql","20261130200000_staff_chat_realtime.sql",
  "20261201020100_staff_chat_drafts.sql","20261201110000_custom_staff_roles.sql","20261201112000_staff_chat_extras.sql","20261201123500_staff_presence_status.sql"])
  copyFileSync(join(root,"supabase","migrations",name),join(migrations,name));
process.chdir(sandbox);process.on("exit",()=>rmSync(sandbox,{recursive:true,force:true}));
process.env.WALSHKEN_STAFF_CHAT_REALTIME_ENABLED="1";
process.env.WALSHKEN_REQUIRE_STAFF_MFA="1";
const origin="https://staff-chat-qa.walshken.test",db=database();
const expires=(seconds)=>new Date(Date.now()+seconds*1000).toISOString();
await run(db,"INSERT INTO organizations(id,name,time_zone) VALUES('walshken','Walshken','UTC')");
await run(db,"INSERT INTO units(id,org_id,kind,name) VALUES('chat-team','walshken','Department','Team')");
async function employee(name,department,mfa=true,role="employee"){
  const id=randomUUID(),token=randomUUID()+randomUUID(),session=await digest(token);
  await run(db,`INSERT INTO employees(id,org_id,employee_no,name,email,role,department_id)
    VALUES(?,'walshken',?,?,?,?,?)`,id,id,name,`${id}@walshken.test`,role,department);
  await run(db,"INSERT INTO sessions(id,employee_id,expires_at,agent) VALUES(?,?,?,'QA')",session,id,expires(1800));
  if(mfa)await run(db,"INSERT INTO staff_mfa(employee_id,secret,setup_expires_at,confirmed_at) VALUES(?,?,?,?)",id,randomBytes(40).toString("hex"),expires(60),now());
  return {id,name,session,cookie:`walshken_session=${token}`};
}
const [anna,bashir,outsider,incomplete]=await Promise.all([
  employee("Anna QA","chat-team"),employee("Bashir QA","chat-team"),employee("Outsider QA",null),employee("Incomplete MFA QA","chat-team",false),
]);

async function api(path,status,actor,body,source=origin){
  const request=new Request(`${origin}/api/workspace/${path}`,{method:body?"POST":"GET",headers:{origin:source,
    ...(actor?{cookie:actor.cookie}:{}),...(body?{"content-type":"application/json"}:{})},body:body?JSON.stringify(body):undefined});
  const result=await (body?WorkspacePost:WorkspaceGet)(request,{params:Promise.resolve({parts:path.split("?")[0].split("/")})});
  const json=await result.json();assert.equal(result.status,status,`${path}: ${JSON.stringify(json)}`);
  return json;
}

async function realtime(action,status,actor,body,source=origin){
  const request=new Request(`${origin}/api/staff-chat/${action}`,{method:body?"POST":"GET",headers:{origin:source,
    ...(actor?{cookie:actor.cookie}:{}),...(body?{"content-type":"application/json"}:{})},body:body?JSON.stringify(body):undefined});
  const result=await (body?POST:GET)(request,{params:Promise.resolve({action:action.split("?")[0]})});
  const json=await result.json();assert.equal(result.status,status,`${action}: ${JSON.stringify(json)}`);
  return json;
}

async function stream(actor,conversation){
  const request=new Request(`${origin}/api/staff-chat/stream?conversation=${conversation}`,{headers:{cookie:actor.cookie}});
  const response=await GET(request,{params:Promise.resolve({action:"stream"})});
  assert.equal(response.status,200);
  assert.match(response.headers.get("content-type"),/text\/event-stream/);
  assert.match(response.headers.get("cache-control"),/no-store/);
  const reader=response.body.getReader(),decoder=new TextDecoder();
  const state={output:"",reader};
  state.until=async(expression)=>{
    while(!expression.test(state.output)){
      let timer;
      const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(`SSE did not emit ${expression}: ${state.output}`)),6_000);});
      let result;
      try{result=await Promise.race([reader.read(),timeout]);}finally{clearTimeout(timer);}
      if(result.done)break;
      state.output+=decoder.decode(result.value);
    }
    assert.match(state.output,expression);
  };
  return state;
}

await realtime("activity",401,null);
await realtime("activity",403,incomplete);
const conversation=(await api("messages/create",201,anna,{kind:"Direct",members:[bashir.id]})).id;
await realtime("activity?conversation="+conversation,404,outsider);
await realtime("preferences",403,anna,{showOnline:false,showLastSeen:true},"https://wrong.example.test");
let recipient=await stream(bashir,conversation);
const hidden=await stream(outsider,conversation);
try{
  await recipient.until(/event: ready/);
  await hidden.until(/event: ready/);
  assert.doesNotMatch(recipient.output,/^id:/m,"global event version must stay server-side");
  const requestId=randomUUID();
  const original=await api("messages/send",201,anna,{conversation,body:"A private workflow update",requestId});
  const repeat=await api("messages/send",200,anna,{conversation,body:"A private workflow update",requestId});
  assert.equal(repeat.id,original.id);assert.equal(repeat.reused,true);
  assert.equal((await one(db,"SELECT COUNT(*)::int AS n FROM messages WHERE conversation_id=?",conversation)).n,1);
  await api("messages/send",409,anna,{conversation,body:"Changed workflow update",requestId});
  await recipient.until(/event: changes\ndata: \{"thread":true,"list":true/);
  assert.doesNotMatch(recipient.output,/private workflow|Anna QA/);
  await hidden.until(/keepalive/);
  const absent=await Promise.race([hidden.reader.read(),wait(1_350).then(()=>null)]);
  if(absent?.value)hidden.output+=new TextDecoder().decode(absent.value);
  assert.doesNotMatch(hidden.output,/event: changes|private workflow|Anna QA/);
  const latest=`conversation/${conversation}`;
  const sent=(await api(latest,200,anna)).receipts;
  assert.equal(sent[original.id],undefined,"database commit is not recipient delivery");
  await realtime("ack",404,outsider,{conversation,delivered:[original.id],read:[]});
  assert.equal((await realtime("ack",200,bashir,{conversation,delivered:[original.id],read:[]})).changed,1);
  assert.deepEqual((await api(latest,200,anna)).receipts[original.id],{delivered:1,read:0,deliveredBy:[bashir.name],readBy:[]});
  assert.equal((await realtime("ack",200,bashir,{conversation,delivered:[original.id],read:[]})).changed,0);
  const newer=(await api("messages/send",201,anna,{conversation,body:"Still unread",requestId:randomUUID()})).id;
  await realtime("ack",200,bashir,{conversation,delivered:[newer],read:[original.id]});
  const receipts=(await api(latest,200,anna)).receipts;
  assert.equal(receipts[original.id].read,1);assert.equal(receipts[newer].read,0);
  assert.equal((await api("view/messages",200,bashir)).rows[0].unread,1);
  await realtime("typing",404,outsider,{conversation,typing:true});
  await realtime("typing",200,anna,{conversation,typing:true});
  assert.deepEqual((await realtime("activity?conversation="+conversation,200,bashir)).typing,[anna.id]);
  await realtime("typing",200,anna,{conversation,typing:false});
  assert.deepEqual((await realtime("activity?conversation="+conversation,200,bashir)).typing,[]);
  await realtime("heartbeat",200,anna,{});
  assert.deepEqual((await realtime("activity?conversation="+conversation,200,bashir)).presence[anna.id],{online:true,lastSeen:null});
  await realtime("preferences",200,anna,{showOnline:false,showLastSeen:true});
  assert.deepEqual((await realtime("activity?conversation="+conversation,200,bashir)).presence[anna.id],{online:null,lastSeen:null});
  await run(db,"UPDATE staff_chat_presence SET last_seen_at=? WHERE employee_id=?",expires(-90),anna.id);
  const privatePresence=(await realtime("activity?conversation="+conversation,200,bashir)).presence[anna.id];
  assert.equal(privatePresence.online,null);assert.ok(privatePresence.lastSeen);
  await realtime("preferences",404,anna,{showOnline:true,showLastSeen:false,status:"busy"});
  process.env.WALSHKEN_STAFF_PRESENCE_STATUS_ENABLED="1";
  await realtime("heartbeat",200,anna,{});
  await realtime("preferences",400,anna,{showOnline:true,showLastSeen:false,status:"invalid",statusText:"Working"});
  await realtime("preferences",400,anna,{showOnline:true,showLastSeen:false,status:"dnd",statusText:"a".repeat(121)});
  for(const status of ["available","busy","away","dnd"]){
    const preferences=(await realtime("preferences",200,anna,{showOnline:true,showLastSeen:false,status,statusText:"Reviewing documents"})).preferences;
    assert.equal(preferences.status,status);
    assert.equal(preferences.statusEnabled,true);
    assert.deepEqual((await realtime("activity?conversation="+conversation,200,bashir)).presence[anna.id],
      {online:true,lastSeen:null,status,statusText:"Reviewing documents"});
  }
  await realtime("activity?conversation="+conversation,404,outsider);
  await realtime("preferences",200,anna,{showOnline:false,showLastSeen:true});
  assert.deepEqual((await realtime("activity?conversation="+conversation,200,bashir)).presence[anna.id],
    {online:null,lastSeen:null,status:null,statusText:null});
  const restored=(await realtime("preferences",200,anna,{showOnline:true,showLastSeen:true})).preferences;
  assert.equal(restored.status,"dnd");
  assert.equal(restored.statusText,"Reviewing documents");
  await run(db,"UPDATE staff_chat_presence SET last_seen_at=? WHERE employee_id=?",expires(-90),anna.id);
  const offlineStatus=(await realtime("activity?conversation="+conversation,200,bashir)).presence[anna.id];
  assert.equal(offlineStatus.online,false);
  assert.ok(offlineStatus.lastSeen);
  assert.equal(offlineStatus.status,null);
  assert.equal(offlineStatus.statusText,null);
  await realtime("heartbeat",200,anna,{});
  await realtime("preferences",200,anna,{showOnline:true,showLastSeen:true,status:"auto",statusText:""});
  assert.deepEqual((await realtime("activity?conversation="+conversation,200,bashir)).presence[anna.id],
    {online:true,lastSeen:null,status:null,statusText:null});
  delete process.env.WALSHKEN_STAFF_PRESENCE_STATUS_ENABLED;

  await recipient.reader.cancel();
  const missed=(await api("messages/send",201,anna,{conversation,body:"Persisted while disconnected",requestId:randomUUID()})).id;
  recipient=await stream(bashir,conversation);
  await recipient.until(/event: ready/);
  assert.ok((await api(latest,200,bashir)).rows.some(message=>message.id===missed),"ready resync can reload messages committed while offline");
  await api("messages/send",201,anna,{conversation,body:"Sent after resubscription",requestId:randomUUID()});
  await recipient.until(/event: changes\ndata: \{"thread":true/);

  await run(db,"UPDATE sessions SET ended_at=? WHERE id=?",now(),bashir.session);
  await api("messages/send",201,anna,{conversation,body:"Connection after revoked browser",requestId:randomUUID()});
  await recipient.until(/event: expired/);
  await realtime("activity",401,bashir);
  console.log("PASS durable scoped SSE and reconnect resync, real delivery and exact read ACKs, one-write send retries, presence privacy, typing, origin and MFA checks, and session revocation.");
}finally{await Promise.allSettled([recipient.reader.cancel(),hidden.reader.cancel()]);}

process.env.WALSHKEN_STAFF_CHAT_EXTRAS_ENABLED="1";
process.env.WALSHKEN_WORKSPACE_ROLES_ENABLED="1";
await run(db,"UPDATE organizations SET group_creation='All staff',message_forwarding='All staff' WHERE id='walshken'");
await run(db,"UPDATE sessions SET ended_at=NULL WHERE id=?",bashir.session);
const source=(await api("messages/create",201,anna,{kind:"Group",title:"Announcements",members:[bashir.id]})).id;
const destination=(await api("messages/create",201,anna,{kind:"Group",title:"Updates",members:[bashir.id]})).id;
const announcement=await api("messages/send",201,anna,{conversation:source,body:"Classified announcement",announcement:true,priority:true,format:"formatted",requestId:randomUUID()});
const readership={conversation:source,message:announcement.id};
assert.deepEqual(await api("messages/chat-announcement-stats",200,anna,readership),{delivered:0,read:0});
await api("messages/chat-announcement-stats",403,bashir,readership);
await api("messages/chat-announcement-stats",404,outsider,readership);
await realtime("ack",200,bashir,{conversation:source,delivered:[announcement.id],read:[]});
assert.deepEqual(await api("messages/chat-announcement-stats",200,anna,readership),{delivered:1,read:0});
await realtime("ack",200,bashir,{conversation:source,delivered:[announcement.id],read:[announcement.id]});
assert.deepEqual(await api("messages/chat-announcement-stats",200,anna,readership),{delivered:1,read:1});
await api("messages/forward",403,anna,{conversation:source,id:announcement.id,destination:conversation});
await api("messages/forward",201,anna,{conversation:source,id:announcement.id,destination});
const preserved=(await api(`conversation/${destination}`,200,anna)).rows[0];
assert.equal(preserved.announcement,true);
assert.equal(preserved.priority,true);
assert.equal(preserved.format,"formatted");
await run(db,`INSERT INTO staff_feature_permissions(id,org_id,principal_type,principal_id,feature,action,effect,created_by)
  VALUES(?,'walshken','employee',?,'announcements','view','deny',?)`,randomUUID(),bashir.id,anna.id);
assert.equal((await api(`conversation/${source}`,200,bashir)).rows.length,0);
assert.equal((await api(`conversation/${destination}`,200,bashir)).rows.length,0);
await api(`conversation/${destination}?focus=${preserved.id}`,404,bashir);
assert.equal((await api("view/messages",200,bashir)).rows.find(row=>row.id===destination).preview,null);
assert.equal((await realtime("ack",200,bashir,{conversation:destination,delivered:[preserved.id],read:[preserved.id]})).changed,0);
console.log("PASS receipt-based announcement readership, author/moderator protection, and forwarding classification across preview, thread, deep link, and delivery acknowledgment.");


process.env.WALSHKEN_STAFF_CHAT_DRAFTS_ENABLED="1";
async function draft(user, status, conversation, thread="", values, requestOrigin=origin){
  const url=new URL("/api/staff-chat-drafts",origin);
  url.search=new URLSearchParams({conversation,thread});
  const request=new Request(url,{
    headers:{origin:requestOrigin,...(user?{cookie:user.cookie}:{}),...(values?{"content-type":"application/json"}:{})},
    method:values?"PUT":"GET",body:values?JSON.stringify({conversation,thread,...values}):undefined,
  });
  const response=await (values?DraftPut:DraftGet)(request);
  const result=await response.json();
  assert.equal(response.status,status,JSON.stringify(result));
  assert.equal(response.headers.get("cache-control"),"no-store");
  return result;
}
const pendingDraft={body:"  Remember @Bashir QA  ",mentions:[{employee:bashir.id,text:"@Bashir QA",start:11}],formatted:true,announcement:false,priority:false,revision:0};
assert.deepEqual(shiftChatMentions(pendingDraft,"• "+pendingDraft.body),[{employee:bashir.id,text:"@Bashir QA",start:13}]);
assert.deepEqual(shiftChatMentions(pendingDraft,"  Remember @Bashir Z  "),[],"editing selected mention text drops the explicit recipient");
await draft(null,401,conversation);
await draft(outsider,404,conversation);
await draft(incomplete,403,conversation);
await draft(anna,403,conversation,"",pendingDraft,"https://not-walshken.test");
assert.equal((await draft(anna,200,conversation,"",pendingDraft)).revision,1);
assert.equal((await draft(anna,200,conversation)).body,pendingDraft.body);
assert.deepEqual((await draft(anna,200,conversation)).mentions,pendingDraft.mentions);
assert.equal((await draft(bashir,200,conversation)).body,"","a fellow member cannot read another member’s unsent text");
await draft(anna,409,conversation,"",pendingDraft);
const threadRoot=(await api("messages/send",201,anna,{conversation,body:"A distinct thread",requestId:randomUUID()})).id;
assert.equal((await draft(anna,200,conversation,threadRoot)).body,"");
await draft(anna,200,conversation,threadRoot,{...pendingDraft,body:"Thread draft",mentions:[]});
await draft(anna,404,source,threadRoot,{...pendingDraft,body:"Wrong thread",mentions:[]});
await draft(bashir,404,source,announcement.id);
await draft(anna,400,conversation,"",{...pendingDraft,revision:1,mentions:[{...pendingDraft.mentions[0],start:0}]});
assert.equal((await draft(anna,200,conversation)).body,pendingDraft.body);
assert.equal((await draft(anna,200,conversation,threadRoot)).body,"Thread draft");
await run(db,"UPDATE staff_chat_drafts SET updated_at='2000-01-01T00:00:00.000Z' WHERE thread_id=?",threadRoot);
assert.equal((await draft(anna,200,conversation,threadRoot)).body,"");
await purgeExpiredStaffChatDrafts(db);
assert.equal((await draft(anna,200,conversation,threadRoot)).revision,0);
await draft(bashir,200,destination,"",{...pendingDraft,mentions:[],body:"Leave this group"});
await api("messages/chat-leave",200,bashir,{conversation:destination});
assert.equal(await one(db,"SELECT body FROM staff_chat_drafts WHERE employee_id=? AND conversation_id=?",bashir.id,destination),null);
await draft(bashir,404,destination);
console.log("PASS private persistent chat/thread drafts, whitespace and explicit mention positions, access revocation, expiry, and revision conflicts.");
