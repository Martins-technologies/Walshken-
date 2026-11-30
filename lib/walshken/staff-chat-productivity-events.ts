import { all, id, now, one, run, type Actor, type Db } from "./server";
import { staffChatAnnouncementVisibility, staffChatRealtimeEnabled } from "./staff-chat-events";

export const staffChatProductivityEnabled = () =>
  staffChatRealtimeEnabled() && process.env.WALSHKEN_STAFF_CHAT_PRODUCTIVITY_ENABLED === "1";

export const staffChatMessageHref = (conversation: string, message: string) =>
  "/staff/messages?" + new URLSearchParams({ conversation, message }).toString();

export async function staffChatBrowserAlertsQuiet(db: Db, actor: Actor, href: string | null, at = new Date()) {
  if (!staffChatProductivityEnabled() || !href?.startsWith("/staff/messages?")) return false;
  const quiet = await one<{ quiet_start: number | null; quiet_end: number | null }>(db,
    "SELECT quiet_start,quiet_end FROM staff_chat_notification_preferences WHERE org_id=? AND employee_id=?", actor.org_id, actor.id);
  if (quiet?.quiet_start == null || quiet.quiet_end == null) return false;
  const clock = new Intl.DateTimeFormat("en-GB", { timeZone: actor.time_zone || "UTC", hourCycle: "h23",
    hour: "2-digit", minute: "2-digit" }).formatToParts(at);
  const minute = Number(clock.find(part => part.type === "hour")?.value) * 60 +
    Number(clock.find(part => part.type === "minute")?.value);
  return quiet.quiet_start < quiet.quiet_end ? minute >= quiet.quiet_start && minute < quiet.quiet_end :
    minute >= quiet.quiet_start || minute < quiet.quiet_end;
}

export function staffChatUnreadCount(actor: Actor, counted: string) {
  if (!staffChatProductivityEnabled() || actor.role === "guest") return counted;
  return `GREATEST(${counted}, CASE WHEN EXISTS (
    SELECT 1 FROM staff_chat_unread_markers mark
    JOIN messages anchor ON anchor.conversation_id=mark.conversation_id AND anchor.id=mark.message_id
    WHERE mark.org_id=c.org_id AND mark.employee_id=m.employee_id AND mark.conversation_id=c.id
      AND anchor.deleted_at IS NULL AND (${staffChatAnnouncementVisibility(actor, "anchor")})
      AND (o.message_retention_days=0 OR anchor.created_at >=
        to_char((CURRENT_TIMESTAMP - o.message_retention_days * interval '1 day') AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
  ) THEN 1 ELSE 0 END)`;
}

type Delivery = {
  conversation: string;
  message: string;
  selected?: string[];
  all?: boolean;
  announcement?: boolean;
  priority?: boolean;
  reply?: string;
  thread?: string;
  canNotify?: (actor: Actor) => Promise<boolean>;
};

export async function recordStaffChatDelivery(db: Db, actor: Actor, event: Delivery) {
  const { conversation, message, selected = [], all: everyone = false, announcement = false, priority = false, reply = "", thread = "", canNotify } = event;
  const recipients = `WITH recipients AS (
    SELECT e.id,e.org_id,member.conversation_id,
      CASE WHEN ?::boolean OR e.id=ANY(?::text[]) THEN 'mention'
        WHEN EXISTS (SELECT 1 FROM messages source WHERE source.conversation_id=? AND source.id=ANY(?::text[]) AND source.sender_id=e.id)
          OR EXISTS (SELECT 1 FROM staff_chat_user_messages mine WHERE mine.org_id=e.org_id AND mine.employee_id=e.id
            AND mine.conversation_id=member.conversation_id AND mine.message_id=? AND mine.following) THEN 'reply'
        WHEN ?::boolean THEN 'announcement' ELSE 'message' END AS category
    FROM conversation_members member JOIN employees e ON e.id=member.employee_id
    WHERE e.org_id=? AND member.conversation_id=? AND e.id<>? AND e.status='Active' AND e.employment_status<>'Ended'
  )`;
  const binds = [everyone, selected, conversation, [...new Set([reply, thread].filter(Boolean))], thread, announcement,
    actor.org_id, conversation, actor.id];
  let denied: string[] = [];
  if (canNotify && (everyone || selected.length || announcement || reply || thread)) {
    const candidates = await all<Actor>(db,`${recipients} SELECT e.* FROM recipients r
      JOIN employees e ON e.id=r.id AND e.org_id=r.org_id WHERE r.category<>'message'`, ...binds);
    denied = (await Promise.all(candidates.map(async candidate => await canNotify(candidate) ? null : candidate.id)))
      .filter((candidate): candidate is string => candidate !== null);
  }
  if (everyone || selected.length) {
    await run(db,`${recipients}
      INSERT INTO staff_chat_mentions(org_id,employee_id,conversation_id,message_id,created_at)
      SELECT org_id,id,conversation_id,?,? FROM recipients WHERE category='mention' AND id<>ALL(?::text[])
      ON CONFLICT DO NOTHING`, ...binds, message, now(), denied);
  }
  const mute = process.env.WALSHKEN_STAFF_CHAT_EXTRAS_ENABLED === "1" && !(priority && announcement) && !everyone
    ? `AND (recipient.category='mention' OR NOT EXISTS (
      SELECT 1 FROM staff_chat_member_preferences chat WHERE chat.org_id=recipient.org_id
        AND chat.employee_id=recipient.id AND chat.conversation_id=recipient.conversation_id AND chat.muted
    ))` : "";
  await run(db,`${recipients}
    INSERT INTO notifications(id,employee_id,title,body,href)
    SELECT ? || recipient.id,recipient.id,
      CASE recipient.category WHEN 'mention' THEN 'Mentioned in a conversation'
        WHEN 'reply' THEN 'New reply' WHEN 'announcement' THEN 'New channel announcement' ELSE 'New message' END,
      'Open Messages to view the conversation.',?
    FROM recipients recipient LEFT JOIN staff_chat_notification_preferences prefs
      ON prefs.org_id=recipient.org_id AND prefs.employee_id=recipient.id
    WHERE COALESCE(CASE recipient.category WHEN 'mention' THEN prefs.mentions WHEN 'reply' THEN prefs.replies
      WHEN 'announcement' THEN prefs.announcements ELSE prefs.messages END,true) AND recipient.id<>ALL(?::text[]) ${mute}`,
  ...binds, id(), staffChatMessageHref(conversation, message), denied);
}

export async function staffChatPersonalMessageStates(db: Db, actor: Actor, conversation: string, ids: string[]) {
  if (!staffChatProductivityEnabled() || actor.role === "guest" || !ids.length) return {};
  const extras = process.env.WALSHKEN_STAFF_CHAT_EXTRAS_ENABLED === "1";
  const root = extras ? "COALESCE(meta.thread_root_id,m.id)" : "m.id";
  const rows = await all<{ id: string; saved: boolean; following: boolean; remind_at: string | null }>(db, `SELECT m.id,
    COALESCE(pers.saved,false) AS saved,COALESCE(follow.following,false) AS following,pers.remind_at
    FROM messages m JOIN conversations c ON c.id=m.conversation_id
    ${extras ? "LEFT JOIN staff_chat_message_metadata meta ON meta.org_id=c.org_id AND meta.conversation_id=c.id AND meta.message_id=m.id" : ""}
    LEFT JOIN staff_chat_user_messages pers ON pers.org_id=c.org_id AND pers.conversation_id=c.id AND pers.message_id=m.id AND pers.employee_id=?
    LEFT JOIN staff_chat_user_messages follow ON follow.org_id=c.org_id AND follow.conversation_id=c.id
      AND follow.message_id=${root} AND follow.employee_id=?
    WHERE c.org_id=? AND c.id=? AND m.id=ANY(?::text[])`, actor.id, actor.id, actor.org_id, conversation, ids);
  return Object.fromEntries(rows.map(row => [row.id, { chat_saved: row.saved, chat_following: row.following, chat_remind_at: row.remind_at }]));
}
