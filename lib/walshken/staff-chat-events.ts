import { createHash } from "node:crypto";
import { all, fail, now, one, run, type Actor, type Db } from "./server";
import { staffFeatureAllowed } from "./workspace-features";

export const staffChatRealtimeEnabled=()=>process.env.WALSHKEN_STAFF_CHAT_REALTIME_ENABLED==="1";
export type StaffChatEventKind="conversation"|"activity"|"membership";
export type StaffChatEvent={version:string;conversation_id:string;kind:StaffChatEventKind;candidate:boolean};
export type StaffChatReceipt={delivered:number;read:number;deliveredBy:string[];readBy:string[]};
const fallbackClock="1970-01-01T00:00:00.000Z";
const daysAgo=(days:number)=>new Date(Date.now()-days*86400_000).toISOString();
const requestPattern=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export function staffChatAnnouncementVisibility(actor:Actor,alias:string) {
  return process.env.WALSHKEN_STAFF_CHAT_EXTRAS_ENABLED==="1"&&!staffFeatureAllowed(actor,"announcements")
    ? `NOT EXISTS (SELECT 1 FROM staff_chat_message_metadata restricted WHERE restricted.message_id=${alias}.id
      AND restricted.conversation_id=${alias}.conversation_id AND restricted.announcement)` : "1=1";
}

export async function emitStaffChatEvent(db:Db,org:string,conversation:string,kind:StaffChatEventKind="conversation") {
  if(!staffChatRealtimeEnabled()||!conversation)return;
  const at=now();
  // The organization clock is locked through commit so a later writer cannot overtake an uncommitted event.
  const clock=await one<{version:string;cleaned_at:string}>(db,`INSERT INTO staff_chat_stream_clock(org_id,version,cleaned_at)
    VALUES (?,1,?) ON CONFLICT(org_id) DO UPDATE SET version=staff_chat_stream_clock.version+1 RETURNING version::text,cleaned_at`,org,fallbackClock);
  await run(db,`INSERT INTO staff_chat_events(org_id,version,conversation_id,kind,occurred_at) VALUES(?,?::bigint,?,?,?)`,org,clock!.version,conversation,kind,at);
  if(Date.parse(at)-Date.parse(clock!.cleaned_at)>3_600_000){
    await run(db,"DELETE FROM staff_chat_events WHERE org_id=? AND occurred_at<?",org,daysAgo(2));
    await run(db,`DELETE FROM staff_chat_typing WHERE (org_id,conversation_id,employee_id,session_id) IN (
      SELECT org_id,conversation_id,employee_id,session_id FROM staff_chat_typing WHERE org_id=? AND expires_at<?
      LIMIT 1000 FOR UPDATE SKIP LOCKED)`,org,at);
    await run(db,`DELETE FROM staff_chat_presence WHERE (org_id,employee_id,session_id) IN (
      SELECT org_id,employee_id,session_id FROM staff_chat_presence WHERE org_id=? AND last_seen_at<? LIMIT 1000 FOR UPDATE SKIP LOCKED)`,org,daysAgo(30));
    await run(db,"UPDATE staff_chat_stream_clock SET cleaned_at=? WHERE org_id=?",at,org);
  }
}

export async function staffChatCursor(db:Db,org:string) {
  return (await one<{version:string}>(db,"SELECT version::text FROM staff_chat_stream_clock WHERE org_id=?",org))?.version??"0";
}

export async function staffChatEventsAfter(db:Db,org:string,cursor:string,employee:string) {
  return all<StaffChatEvent>(db,`SELECT event.version::text,event.conversation_id,event.kind,
    EXISTS (SELECT 1 FROM conversation_members member WHERE member.conversation_id=event.conversation_id AND member.employee_id=?) AS candidate
    FROM staff_chat_events event WHERE event.org_id=? AND event.version>?::bigint ORDER BY event.version LIMIT 128`,employee,org,cursor);
}

export async function claimStaffChatRequest(db:Db,actor:Actor,conversation:string,reservedMessage:string,data:Record<string,unknown>) {
  if(!staffChatRealtimeEnabled()||data.requestId===undefined)return {id:reservedMessage,reused:false};
  if(typeof data.requestId!=="string"||!requestPattern.test(data.requestId))return fail(400,"Use a valid message request ID.");
  const key=data.requestId.toLowerCase();
  const fields=["body","reply","mentions","mention","groupMention","document","thread","format","announcement","priority"];
  if(data.documents!==undefined)fields.push("documents");
  const hash=createHash("sha256").update(JSON.stringify(fields.map(field=>data[field]??null))).digest("hex");
  const inserted=await run(db,`INSERT INTO staff_chat_send_requests(org_id,employee_id,conversation_id,request_id,request_hash,message_id,created_at)
    VALUES(?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`,actor.org_id,actor.id,conversation,key,hash,reservedMessage,now());
  if(inserted.count)return {id:reservedMessage,reused:false};
  const previous=await one<{message_id:string;request_hash:string}>(db,`SELECT message_id,request_hash FROM staff_chat_send_requests
    WHERE org_id=? AND employee_id=? AND conversation_id=? AND request_id=?`,actor.org_id,actor.id,conversation,key);
  if(!previous||previous.request_hash!==hash)return fail(409,"This message request was already used with different content.");
  return {id:previous.message_id,reused:true};
}

export async function readStaffChatReceipts(db:Db,actor:Actor,conversation:string,ids:string[]) {
  const map:Record<string,StaffChatReceipt>={};
  if(!staffChatRealtimeEnabled()||!ids.length)return map;
  const rows=await all<{message_id:string;name:string;did_read:boolean}>(db,`SELECT m.id AS message_id,e.name,
    (receipt.read_at IS NOT NULL OR (member.last_read_at IS NOT NULL AND member.last_read_at>=m.created_at)) AS did_read
    FROM messages m JOIN conversation_members member ON member.conversation_id=m.conversation_id AND member.employee_id<>m.sender_id
    JOIN employees e ON e.id=member.employee_id AND e.org_id=? AND e.status='Active' AND e.employment_status<>'Ended'
    LEFT JOIN staff_chat_message_receipts receipt ON receipt.org_id=e.org_id AND receipt.employee_id=e.id AND receipt.message_id=m.id
    WHERE m.sender_id=? AND m.conversation_id=? AND m.id=ANY(?::text[]) AND m.deleted_at IS NULL
      AND (receipt.delivered_at IS NOT NULL OR (member.last_read_at IS NOT NULL AND member.last_read_at>=m.created_at))
    ORDER BY e.name,e.id`,actor.org_id,actor.id,conversation,ids);
  for(const row of rows){
    const receipt=map[row.message_id]??={delivered:0,read:0,deliveredBy:[],readBy:[]};
    receipt.delivered++;receipt.deliveredBy.push(row.name);
    if(row.did_read){receipt.read++;receipt.readBy.push(row.name);}
  }
  return map;
}

export async function writeStaffChatReceipts(db:Db,actor:Actor,conversation:string,messages:string[],read:string[],cutoff:string) {
  const at=now();
  return run(db,`INSERT INTO staff_chat_message_receipts(org_id,conversation_id,message_id,employee_id,delivered_at,read_at)
    SELECT ?,m.conversation_id,m.id,?,?,CASE WHEN m.id=ANY(?::text[]) THEN ? END
    FROM messages m WHERE m.conversation_id=? AND m.sender_id<>? AND m.id=ANY(?::text[]) AND (${staffChatAnnouncementVisibility(actor,"m")})
      AND m.deleted_at IS NULL AND m.created_at>=?
    ON CONFLICT(message_id,employee_id) DO UPDATE SET read_at=GREATEST(staff_chat_message_receipts.delivered_at,excluded.read_at)
    WHERE staff_chat_message_receipts.read_at IS NULL AND excluded.read_at IS NOT NULL`,actor.org_id,actor.id,at,read,at,conversation,actor.id,messages,cutoff);
}
