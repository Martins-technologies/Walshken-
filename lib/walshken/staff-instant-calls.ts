import { all, audit, fail, now, one, run, type Actor, type Db } from "./server";
import { staffFeatureAllowed } from "./workspace-features";

export const staffInstantCallsEnabled = () => process.env.WALSHKEN_STAFF_INSTANT_CALLS === "1";
export const instantCallInvitationLifetime = 60_000;

export async function incomingStaffCalls(db: Db, actor: Actor) {
  if (!staffInstantCallsEnabled() || actor.role === "guest") return [];
  const rows = await all<{id:string;title:string;mode:string;organizer:string;expires_at:string}>(db, `SELECT m.id,m.title,m.mode,e.name AS organizer,m.instant_invitation_expires_at AS expires_at
    FROM meetings m JOIN meeting_members p ON p.meeting_id=m.id JOIN employees e ON e.id=m.organizer_id AND e.org_id=m.org_id
    WHERE m.org_id=? AND p.employee_id=? AND m.organizer_id<>p.employee_id AND m.provider='livekit'
      AND p.removed_at IS NULL AND p.instant_invited AND p.instant_response IS NULL AND m.instant_invitation_expires_at>?
      AND m.ended_at IS NULL AND m.cancelled_at IS NULL AND e.status='Active' AND e.employment_status<>'Ended'
    ORDER BY m.instant_invitation_expires_at LIMIT 10`, actor.org_id, actor.id, now());
  return rows.flatMap(row => {
    const feature = row.mode === "Audio" ? "audio" : "video";
    const accept = staffFeatureAllowed(actor,feature,"approve");
    const decline = staffFeatureAllowed(actor,feature,"reject");
    return accept || decline ? [{...row,accept,decline}] : [];
  });
}

export async function decideStaffCall(db: Db, actor: Actor, meeting: string, response: "Accepted" | "Declined") {
  const member = await one<{instant_response:string|null}>(db, `SELECT p.instant_response FROM meeting_members p
    JOIN meetings m ON m.id=p.meeting_id WHERE m.id=? AND m.org_id=? AND p.employee_id=? AND p.removed_at IS NULL
      AND p.instant_invited AND m.organizer_id<>p.employee_id AND m.instant_invitation_expires_at IS NOT NULL`, meeting, actor.org_id, actor.id);
  if (!member || actor.role === "guest") return fail(404,"Call invitation is unavailable.");
  if (member.instant_response === response) return;
  if (member.instant_response) return fail(409,"This call invitation already has a response.");
  const at = now();
  const result = await run(db, `UPDATE meeting_members p SET instant_response=?,instant_responded_at=?
    FROM meetings m WHERE p.meeting_id=m.id AND m.id=? AND m.org_id=? AND p.employee_id=? AND p.removed_at IS NULL
      AND p.instant_invited AND m.instant_invitation_expires_at>? AND m.cancelled_at IS NULL AND m.ended_at IS NULL AND p.instant_response IS NULL`, response, at, meeting, actor.org_id, actor.id, at);
  if (!result.count) return fail(409,"This call invitation has expired.");
  await audit(db,actor,`Instant call ${response.toLowerCase()}`,"meeting",meeting).run();
}

export async function closeUnansweredStaffCalls(db: Db, includeExternalGuests: boolean) {
  if(!staffInstantCallsEnabled())return 0;
  const unanswered=`NOT EXISTS (SELECT 1 FROM meeting_members p WHERE p.meeting_id=m.id AND p.removed_at IS NULL
    AND p.employee_id<>m.organizer_id AND (NOT p.instant_invited OR p.instant_response='Accepted'))
    ${includeExternalGuests?"AND NOT EXISTS (SELECT 1 FROM staff_meeting_guests g WHERE g.meeting_id=m.id AND g.org_id=m.org_id AND g.revoked_at IS NULL AND g.rsvp<>'Declined')":""}`;
  return db.transaction(async tx=>{
    const candidates=await all<{id:string}>(tx,`SELECT m.id FROM meetings m WHERE m.provider='livekit' AND m.instant_invitation_expires_at<=?
      AND m.ended_at IS NULL AND m.cancelled_at IS NULL AND m.provider_room IS NULL AND ${unanswered}
      ORDER BY m.instant_invitation_expires_at LIMIT 100 FOR UPDATE OF m SKIP LOCKED`,now());
    let closed=0;
    for(const {id} of candidates){
      const result=await run(tx,`UPDATE meetings m SET ended_at=m.instant_invitation_expires_at,end_reason='No answer'
        WHERE m.id=? AND ${unanswered}`,id);
      closed+=result.count;
    }
    return closed;
  });
}
