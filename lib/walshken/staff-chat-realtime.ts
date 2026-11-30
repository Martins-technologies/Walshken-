import { setTimeout as delay } from "node:timers/promises";
import { communicationPolicy, requireDirectPeer, retentionCutoff, staffConversationAccess, staffConversationIds } from "./collaboration";
import { chatRestrictionsBlock } from "./staff-chat-extras";
import { emitStaffChatEvent, staffChatCursor, staffChatEventsAfter, staffChatRealtimeEnabled, writeStaffChatReceipts } from "./staff-chat-events";
import { staffChannelFeature, staffFeatureAllowed } from "./workspace-features";
import { all, cookieValue, currentActor, digest, fail, json, needsStaffMfa, now, one, pick, requireStaff, run, str, type Actor, type Db } from "./server";
import { staffPresenceLabels, type StaffPresenceStatus } from "./staff-presence";

const milliseconds=(seconds:number)=>new Date(Date.now()+seconds*1000).toISOString();
const encoder=new TextEncoder();
const interval=900;
const presenceStatuses=Object.keys(staffPresenceLabels) as StaffPresenceStatus[];
const presenceStatusEnabled=()=>process.env.WALSHKEN_STAFF_PRESENCE_STATUS_ENABLED==="1";

export async function staffChatActor(db:Db,request:Request) {
  if(!staffChatRealtimeEnabled())return fail(404,"Real-time staff messaging is unavailable.");
  const actor=await currentActor(db,request);
  if(!actor)return fail(401,"Sign in to Messages.");
  requireStaff(actor);
  if(needsStaffMfa(actor))return fail(403,"Finish authenticator enrollment to open Messages.");
  if(!(["direct","group","channels"] as const).some(key=>staffFeatureAllowed(actor,key)))return fail(403,"Messaging is disabled for your account.");
  return actor;
}

async function authorizedChat(db:Db,actor:Actor,target:string) {
  const conversation=await staffConversationAccess(db,actor,target);
  if(!staffFeatureAllowed(actor,staffChannelFeature(conversation.kind)))return fail(404,"Conversation unavailable.");
  return conversation;
}

async function eligibleConversations(db:Db,actor:Actor) {
  const ids=await staffConversationIds(db,actor);
  if(!ids.length)return new Set<string>();
  const rows=await all<{id:string;kind:string}>(db,"SELECT id,kind FROM conversations WHERE org_id=? AND id=ANY(?::text[])",actor.org_id,ids);
  return new Set(rows.filter(row=>staffFeatureAllowed(actor,staffChannelFeature(row.kind))).map(row=>row.id));
}

export async function staffChatHeartbeat(db:Db,actor:Actor,session:string) {
  await run(db,`INSERT INTO staff_chat_presence(org_id,employee_id,session_id,last_seen_at)
    SELECT ?,e.id,s.id,? FROM sessions s JOIN employees e ON e.id=s.employee_id
    WHERE e.org_id=? AND e.id=? AND s.id=? AND s.ended_at IS NULL AND s.expires_at>?
    ON CONFLICT(org_id,employee_id,session_id) DO UPDATE SET last_seen_at=excluded.last_seen_at
      WHERE staff_chat_presence.last_seen_at<?`,actor.org_id,now(),actor.org_id,actor.id,session,now(),milliseconds(-12));
}

export async function staffChatPresencePreferences(db:Db,actor:Actor,data?:Record<string,unknown>) {
  const statuses=presenceStatusEnabled();
  if(data){
    if(typeof data.showOnline!=="boolean"||typeof data.showLastSeen!=="boolean")return fail(400,"Choose a valid visibility setting.");
    const hasStatus=data.status!==undefined;
    const hasText=data.statusText!==undefined;
    if(hasStatus||hasText){
      if(!statuses)return fail(404,"Availability status is unavailable.");
      const status=hasStatus?pick(data.status,presenceStatuses,"availability status"):"auto";
      const statusText=hasText?str(data.statusText,"status message",120,false):"";
      await run(db,`INSERT INTO staff_chat_presence_preferences(org_id,employee_id,show_online,show_last_seen,manual_status,status_text,updated_at)
        VALUES(?,?,?,?,?,?,?) ON CONFLICT(org_id,employee_id) DO UPDATE SET
        show_online=excluded.show_online,show_last_seen=excluded.show_last_seen,updated_at=excluded.updated_at,
        manual_status=CASE WHEN ?::boolean THEN excluded.manual_status ELSE staff_chat_presence_preferences.manual_status END,
        status_text=CASE WHEN ?::boolean THEN excluded.status_text ELSE staff_chat_presence_preferences.status_text END`,
      actor.org_id,actor.id,data.showOnline,data.showLastSeen,status,statusText,now(),hasStatus,hasText);
    }else await run(db,`INSERT INTO staff_chat_presence_preferences(org_id,employee_id,show_online,show_last_seen,updated_at)
      VALUES(?,?,?,?,?) ON CONFLICT(org_id,employee_id) DO UPDATE SET show_online=excluded.show_online,
        show_last_seen=excluded.show_last_seen,updated_at=excluded.updated_at`,actor.org_id,actor.id,data.showOnline,data.showLastSeen,now());
  }
  const row=await one<{show_online:boolean;show_last_seen:boolean;manual_status?:StaffPresenceStatus;status_text?:string}>(db,
    `SELECT show_online,show_last_seen${statuses?",manual_status,status_text":""} FROM staff_chat_presence_preferences
    WHERE org_id=? AND employee_id=?`,actor.org_id,actor.id);
  return {showOnline:row?.show_online??true,showLastSeen:row?.show_last_seen??false,
    ...(statuses?{statusEnabled:true,status:row?.manual_status??"auto",statusText:row?.status_text??""}:{})};
}

export async function staffChatActivity(db:Db,actor:Actor,target:string) {
  const preferences=await staffChatPresencePreferences(db,actor);
  if(!target)return json({presence:{},typing:[],preferences});
  return db.transaction(async tx=>{
    await authorizedChat(tx,actor,target);
    const statuses=presenceStatusEnabled();
    const participants=await all<{id:string;online:boolean|null;last_seen_at:string|null;typing:boolean;manual_status?:StaffPresenceStatus|null;status_text?:string|null}>(tx,`SELECT e.id,
      CASE WHEN COALESCE(pref.show_online,true) THEN online.is_online END AS online,
      CASE WHEN pref.show_last_seen AND NOT online.is_online THEN online.last_seen_at END AS last_seen_at,
      ${statuses?`CASE WHEN pref.show_online AND online.is_online THEN NULLIF(pref.manual_status,'auto') END AS manual_status,
      CASE WHEN pref.show_online AND online.is_online THEN NULLIF(pref.status_text,'') END AS status_text,`:""}
      EXISTS (SELECT 1 FROM staff_chat_typing t JOIN sessions s ON s.id=t.session_id AND s.employee_id=t.employee_id
        WHERE t.org_id=e.org_id AND t.employee_id=e.id AND t.conversation_id=? AND t.expires_at>?
          AND s.ended_at IS NULL AND s.expires_at>?) AS typing
      FROM conversation_members member JOIN employees e ON e.id=member.employee_id AND e.org_id=?
      LEFT JOIN staff_chat_presence_preferences pref ON pref.org_id=e.org_id AND pref.employee_id=e.id
      LEFT JOIN LATERAL (SELECT MAX(p.last_seen_at) AS last_seen_at,
        COALESCE(BOOL_OR(p.last_seen_at>? AND s.ended_at IS NULL AND s.expires_at>?),false) AS is_online
        FROM staff_chat_presence p JOIN sessions s ON s.id=p.session_id AND s.employee_id=p.employee_id
        WHERE p.org_id=e.org_id AND p.employee_id=e.id) online ON true
      WHERE member.conversation_id=? AND e.id<>? AND e.status='Active' AND e.employment_status<>'Ended' AND e.role<>'guest'`,
    target,now(),now(),actor.org_id,milliseconds(-38),now(),target,actor.id);
    const presence=Object.fromEntries(participants.map(row=>[row.id,{online:row.online,lastSeen:row.last_seen_at,
      ...(statuses?{status:row.manual_status??null,statusText:row.status_text??null}:{})}]));
    return json({presence,typing:participants.filter(row=>row.typing).map(row=>row.id),preferences});
  });
}

export async function staffChatTyping(db:Db,actor:Actor,session:string,data:Record<string,unknown>) {
  const target=str(data.conversation,"conversation",80);
  if(typeof data.typing!=="boolean")return fail(400,"Choose a typing state.");
  return db.transaction(async tx=>{
    const conversation=await authorizedChat(tx,actor,target);
    if(data.typing){
      await chatRestrictionsBlock(tx,actor,conversation);
      if(!staffFeatureAllowed(actor,staffChannelFeature(conversation.kind),"create"))return fail(403,"You cannot send messages in this conversation.");
      if(conversation.kind==="Direct")await requireDirectPeer(tx,actor,target);
      const changed=await run(tx,`INSERT INTO staff_chat_typing(org_id,conversation_id,employee_id,session_id,expires_at)
        VALUES(?,?,?,?,?) ON CONFLICT(org_id,conversation_id,employee_id,session_id) DO UPDATE SET expires_at=excluded.expires_at
        WHERE staff_chat_typing.expires_at<?`,actor.org_id,target,actor.id,session,milliseconds(6),milliseconds(3));
      if(changed.count)await emitStaffChatEvent(tx,actor.org_id,target,"activity");
    }else{
      const changed=await run(tx,`DELETE FROM staff_chat_typing WHERE org_id=? AND conversation_id=? AND employee_id=? AND session_id=?`,actor.org_id,target,actor.id,session);
      if(changed.count)await emitStaffChatEvent(tx,actor.org_id,target,"activity");
    }
    return json({ok:true});
  });
}

function receiptIds(value:unknown) {
  if(value===undefined)return [];
  if(!Array.isArray(value)||value.length>100)return fail(400,"Choose up to 100 messages to acknowledge.");
  return [...new Set(value.map(item=>str(item,"message",80)))];
}

export async function acknowledgeStaffChat(db:Db,actor:Actor,data:Record<string,unknown>) {
  const target=str(data.conversation,"conversation",80);
  const read=receiptIds(data.read), messages=[...new Set([...receiptIds(data.delivered),...read])];
  if(!messages.length)return json({ok:true,changed:0});
  return db.transaction(async tx=>{
    await authorizedChat(tx,actor,target);
    const policy=await communicationPolicy(tx,actor);
    const result=await writeStaffChatReceipts(tx,actor,target,messages,read,retentionCutoff(policy.message_retention_days));
    if(result.count)await emitStaffChatEvent(tx,actor.org_id,target);
    return json({ok:true,changed:result.count});
  });
}

const protocolHeaders={"Content-Type":"text/event-stream; charset=utf-8","Cache-Control":"no-store, no-transform",
  "X-Accel-Buffering":"no","X-Content-Type-Options":"nosniff"};

export async function staffChatStream(db:Db,request:Request,actor:Actor,target:string) {
  let version=await staffChatCursor(db,actor.org_id);
  let lastAuth=0,lastHeartbeat=0,lastMetadata=0, allowed=new Set<string>(),wasAllowed=false;
  const stop=new AbortController();
  const abort=()=>stop.abort();
  request.signal.addEventListener("abort",abort,{once:true});
  if(request.signal.aborted)abort();
  const signal=stop.signal;
  let cancelled=false;
  const session=await digest(cookieValue(request.headers.get("cookie")));

  const stream=new ReadableStream<Uint8Array>({
    async start(controller){
      const push=(value:string)=>{if(!signal.aborted)controller.enqueue(encoder.encode(value));};
      const emit=(event:string,payload:Record<string,unknown>)=>push(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
      const stopAt=Date.now()+46_000;
      try{
        // Browser performs an immediate authorized reload on a fresh start and each reconnect.
        push("retry: 900\n");emit("ready",{});
        while(!signal.aborted&&Date.now()<stopAt){
          const at=Date.now();
          const events=await staffChatEventsAfter(db,actor.org_id,version,actor.id);
          if(events.some(event=>event.candidate||allowed.has(event.conversation_id))||at-lastAuth>5_000){
            const current=await currentActor(db,request);
            if(!current||current.id!==actor.id||current.org_id!==actor.org_id||current.role==="guest"||needsStaffMfa(current)){
              emit("expired",{});break;
            }
            const currentAccess=await eligibleConversations(db,current);
            const membershipChanged=lastAuth!==0&&(currentAccess.size!==allowed.size||[...currentAccess].some(id=>!allowed.has(id)));
            allowed=currentAccess;
            const selected=!!target&&allowed.has(target);
            if(membershipChanged||wasAllowed!==selected&&lastAuth!==0)emit("changes",{thread:wasAllowed!==selected,list:true,activity:wasAllowed!==selected});
            wasAllowed=selected;lastAuth=at;
          }
          if(events.length){
            const gap=BigInt(events[0].version)>BigInt(version)+1n;
            const visible=events.filter(event=>allowed.has(event.conversation_id));
            const latest=events.at(-1)!.version;
            const list=gap||visible.some(event=>event.kind!=="activity");
            const activity=visible.some(event=>event.conversation_id===target);
            const thread=gap&&wasAllowed||visible.some(event=>event.conversation_id===target&&event.kind!=="activity");
            version=latest;
            // Reconnect reloads authorized state. The organization cursor stays server-side so traffic outside the current membership is not observable.
            if(list||thread||activity)emit("changes",{thread,list,activity});
          }
          if(at-lastHeartbeat>15_000){await staffChatHeartbeat(db,actor,session);push(": keepalive\n\n");lastHeartbeat=at;}
          if(wasAllowed&&at-lastMetadata>4_000){emit("activity",{});lastMetadata=at;}
          await delay(interval,undefined,{signal});
        }
        if(!signal.aborted)emit("rotate",{});
      }catch(failure){if(!signal.aborted)emit("transport-error",{});}
      finally{request.signal.removeEventListener("abort",abort);if(!cancelled)controller.close();}
    },
    cancel(){cancelled=true;abort();},
  });
  return new Response(stream,{headers:protocolHeaders});
}
