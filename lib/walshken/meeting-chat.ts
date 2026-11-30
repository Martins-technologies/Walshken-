import { emitStaffChatEvent, staffChatRealtimeEnabled } from "./staff-chat-events";
import { all, audit, fail, id, one, run, type Actor, type Db } from "./server";
import { staffFeatureAllowed } from "./workspace-features";

export const staffMeetingChatEnabled = () => process.env.WALSHKEN_MEETING_CHAT_ENABLED === "1";

const eligibleParticipant = (alias: string) =>
  `${alias}.removed_at IS NULL AND (NOT ${alias}.instant_invited OR ${alias}.instant_response='Accepted')`;

export function meetingConversationFilter(actor: Actor) {
  // A disabled flag also excludes the Meeting kind from the general conversation list.
  if (!staffMeetingChatEnabled()) return { sql: "1=1", args: [] };
  return {
    sql: `(c.kind<>'Meeting' OR (?::boolean AND EXISTS (
      SELECT 1 FROM meetings mt
      JOIN meeting_members participant ON participant.meeting_id=mt.id
      WHERE mt.id=c.meeting_id AND mt.org_id=c.org_id AND mt.provider='livekit'
        AND mt.cancelled_at IS NULL AND participant.employee_id=? AND ${eligibleParticipant("participant")}
        AND CASE WHEN mt.mode='Audio' THEN ?::boolean ELSE ?::boolean END
    )))`,
    args: [actor.role !== "guest" && staffFeatureAllowed(actor, "meetings"), actor.id,
      staffFeatureAllowed(actor, "audio"), staffFeatureAllowed(actor, "video")],
  };
}

type MeetingChat = {
  id: string;
  org_id: string;
  organizer_id: string;
  title: string;
  cancelled_at: string | null;
};

export function canUseMeetingChat(actor: Actor, meeting: MeetingChat) {
  return staffMeetingChatEnabled() && actor.role !== "guest" && !meeting.cancelled_at &&
    staffFeatureAllowed(actor, "channels") && staffFeatureAllowed(actor, "meetings");
}

async function meetingConversation(db: Db, meeting: MeetingChat) {
  return one<{ id: string }>(db, "SELECT id FROM conversations WHERE org_id=? AND kind='Meeting' AND meeting_id=?",
    meeting.org_id, meeting.id);
}

async function refreshRoster(db: Db, meeting: MeetingChat, conversation: string) {
  const eligible = await all<{ employee_id: string }>(db, `SELECT participant.employee_id
    FROM meeting_members participant JOIN employees e ON e.id=participant.employee_id AND e.org_id=?
    WHERE participant.meeting_id=? AND ${eligibleParticipant("participant")}
      AND e.status='Active' AND e.employment_status<>'Ended' AND e.role<>'guest'
    ORDER BY participant.employee_id`, meeting.org_id, meeting.id);
  const eligibleIds = eligible.map(participant => participant.employee_id);
  const removed = await run(db, `DELETE FROM conversation_members
    WHERE conversation_id=? AND NOT (employee_id=ANY(?::text[]))`, conversation, eligibleIds);
  const added = await run(db, `INSERT INTO conversation_members (id,conversation_id,employee_id)
    SELECT gen_random_uuid()::text,?,person FROM unnest(?::text[]) AS person
    ON CONFLICT (conversation_id,employee_id) DO NOTHING`, conversation, eligibleIds);
  if (staffChatRealtimeEnabled() && (added.count || removed.count)) {
    await emitStaffChatEvent(db, meeting.org_id, conversation, "membership");
  }
}

// The caller holds the meeting row lock before changing the participant roster.
export async function syncMeetingChatRoster(db: Db, meeting: MeetingChat) {
  if (!staffMeetingChatEnabled()) return;
  const conversation = await meetingConversation(db, meeting);
  if (conversation) await refreshRoster(db, meeting, conversation.id);
}

export async function openMeetingChat(db: Db, actor: Actor, meeting: MeetingChat) {
  if (!canUseMeetingChat(actor, meeting)) return fail(404, "Meeting chat is unavailable.");
  if (!await one(db, `SELECT employee_id FROM meeting_members participant
    WHERE participant.meeting_id=? AND participant.employee_id=? AND ${eligibleParticipant("participant")}`, meeting.id, actor.id)) {
    return fail(404, "Meeting chat is unavailable.");
  }
  let conversation = await meetingConversation(db, meeting);
  if (!conversation) {
    if (!staffFeatureAllowed(actor, "channels", "create")) return fail(403, "Your channel policy does not allow you to open a new meeting chat.");
    conversation = { id: id() };
    await run(db, `INSERT INTO conversations (id,org_id,title,kind,created_by,status,meeting_id)
      VALUES (?,?,?,'Meeting',?,'Active',?)`, conversation.id, meeting.org_id, meeting.title, meeting.organizer_id, meeting.id);
    await audit(db, actor, "Internal meeting chat opened", "conversation", conversation.id).run();
  }
  await refreshRoster(db, meeting, conversation.id);
  return conversation.id;
}
