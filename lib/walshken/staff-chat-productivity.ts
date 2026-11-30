import { AppError, all, datetime, fail, id, json, needsStaffMfa, notify, now, one, pick, run, staffActorWithAccess, str, type Actor, type Db } from "./server";
import { communicationPolicy, messageAction, requireDirectPeer, retentionCutoff, staffConversationAccess, staffConversationPredicate } from "./collaboration";
import { chatRestrictionsBlock, staffChatCanModerate } from "./staff-chat-extras";
import { staffChatAnnouncementVisibility } from "./staff-chat-events";
import { staffChatMessageHref, staffChatProductivityEnabled } from "./staff-chat-productivity-events";
import { requireChatFeature } from "./workspace-authorization";
import { requestedMessageDocuments } from "./message-documents";

const views = ["unread", "mentions", "followed", "saved", "later", "preferences"] as const;
const categories = ["messages", "mentions", "replies", "announcements"] as const;
const shortcut = ["save", "follow", "remind", "mark-unread", "clear-unread", "schedule", "reschedule", "cancel", "preferences"] as const;
const pageSize = 30;
type Preference = Record<typeof categories[number], boolean>;
type StoredPreference = Preference & { quiet_start: number | null; quiet_end: number | null };
type QueueItem = {
  id: string; employee_id: string; conversation_id: string; details: Record<string, unknown>; due_at: string;
};
type Control = {
  conversation: string; message: string; actor: Actor;
};

function plannedTime(input: unknown) {
  const value = datetime(input, "date and time");
  const delta = Date.parse(value) - Date.now();
  if (delta < 5_000 || delta > 90 * 86_400_000) return fail(400, "Choose a future time within 90 days.");
  return value;
}

function visibleMessage(actor: Actor, alias: string) {
  return `${alias}.deleted_at IS NULL AND ${alias}.created_at>=? AND (${staffChatAnnouncementVisibility(actor, alias)})`;
}

async function selectMessage(db: Db, { actor, conversation, message }: Control, cutoff: string) {
  const row = await one<{ id: string }>(db, `SELECT m.id FROM messages m
    WHERE m.conversation_id=? AND m.id=? AND ${visibleMessage(actor, "m")} FOR SHARE OF m`, conversation, message, cutoff);
  if (!row) return fail(404, "Message unavailable.");
  return row.id;
}

async function preferences(db: Db, actor: Actor) {
  const saved = await one<StoredPreference>(db, `SELECT messages,mentions,replies,announcements,quiet_start,quiet_end
    FROM staff_chat_notification_preferences WHERE org_id=? AND employee_id=?`, actor.org_id, actor.id);
  const time = (minute: number | null | undefined) => minute == null ? "" :
    `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
  return { messages: saved?.messages ?? true, mentions: saved?.mentions ?? true,
    replies: saved?.replies ?? true, announcements: saved?.announcements ?? true,
    quietStart: time(saved?.quiet_start), quietEnd: time(saved?.quiet_end), timeZone: actor.time_zone || "UTC" };
}

async function savePreferences(db: Db, actor: Actor, data: Record<string, unknown>) {
  const switches = categories.map(category => data[category]);
  if (switches.some(value => typeof value !== "boolean")) return fail(400, "Choose a setting for each notification type.");
  const changeQuiet = data.quietStart !== undefined || data.quietEnd !== undefined;
  const minute = (input: unknown) => {
    const value = str(input,"quiet-hours time",5,false);
    if (!value) return null;
    if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) return fail(400,"Choose valid quiet-hours times.");
    return Number(value.slice(0,2))*60+Number(value.slice(3));
  };
  const start = minute(data.quietStart), end = minute(data.quietEnd);
  if ((start == null) !== (end == null) || (start !== null && start === end)) return fail(400,"Choose different start and end times.");
  await run(db, `INSERT INTO staff_chat_notification_preferences(org_id,employee_id,messages,mentions,replies,announcements,quiet_start,quiet_end)
    VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(org_id,employee_id) DO UPDATE SET messages=excluded.messages,
    mentions=excluded.mentions,replies=excluded.replies,announcements=excluded.announcements
    ${changeQuiet ? ",quiet_start=excluded.quiet_start,quiet_end=excluded.quiet_end" : ""}`,
    actor.org_id, actor.id, ...switches, start, end);
  return json({ preferences: await preferences(db, actor) });
}

type QuickRow = {
  id: string; conversation: string; title: string; message: string | null; preview: string | null;
  at: string; state?: string; follow?: boolean; action?: "schedule" | "reminder";
};

export async function staffChatQuickView(db: Db, actor: Actor, request: URLSearchParams) {
  const view = pick(request.get("view") ?? "unread", views, "chat view");
  if (view === "preferences") return json({ preferences: await preferences(db, actor) });
  const cursor = str(request.get("after"), "page cursor", 180, false);
  const policy = await communicationPolicy(db, actor);
  const cutoff = retentionCutoff(policy.message_retention_days);
  const filter = staffConversationPredicate(actor, policy);
  const scope = `WITH accessible AS (
    SELECT c.id,c.org_id,c.kind,member.employee_id,member.last_read_at,
      CASE WHEN c.kind='Direct' THEN COALESCE((SELECT e.name FROM conversation_members peer
        JOIN employees e ON e.id=peer.employee_id AND e.org_id=c.org_id
        WHERE peer.conversation_id=c.id AND peer.employee_id<>member.employee_id ORDER BY e.id LIMIT 1),c.title)
        ELSE c.title END AS title
    FROM conversations c JOIN conversation_members member ON member.conversation_id=c.id AND member.employee_id=?
    WHERE c.org_id=? AND (${filter.sql})
  )`;
  const args: unknown[] = [actor.id, actor.org_id, ...filter.args];
  let items: string;
  if (view === "unread") {
    items = `SELECT c.id,c.id AS conversation,c.title,
      COALESCE(anchor.id,newest.id) AS message,COALESCE(anchor.preview,newest.preview) AS preview,
      CASE WHEN anchor.id IS NOT NULL THEN mark.changed_at ELSE newest.created_at END AS at
      FROM accessible c LEFT JOIN staff_chat_unread_markers mark ON mark.org_id=c.org_id
        AND mark.employee_id=c.employee_id AND mark.conversation_id=c.id
      LEFT JOIN LATERAL (
        SELECT m.id,left(m.body,160) AS preview FROM messages m WHERE m.id=mark.message_id
          AND m.conversation_id=c.id AND ${visibleMessage(actor, "m")}
      ) anchor ON true
      LEFT JOIN LATERAL (
        SELECT m.id,m.created_at,left(m.body,160) AS preview FROM messages m
        WHERE m.conversation_id=c.id AND m.sender_id<>c.employee_id AND ${visibleMessage(actor, "m")}
          AND (c.last_read_at IS NULL OR m.created_at>c.last_read_at)
          AND NOT EXISTS (SELECT 1 FROM staff_chat_message_receipts r
            WHERE r.org_id=c.org_id AND r.employee_id=c.employee_id AND r.message_id=m.id AND r.read_at IS NOT NULL)
        ORDER BY m.created_at DESC,m.id DESC LIMIT 1
      ) newest ON true
      WHERE anchor.id IS NOT NULL OR newest.id IS NOT NULL`;
    args.push(cutoff, cutoff);
  } else if (view === "later") {
    items = `SELECT 'reminder:' || m.id AS id,c.id AS conversation,c.title,m.id AS message,left(m.body,160) AS preview,
        mine.remind_at AS at,'Pending' AS state,'reminder' AS action,NULL::text AS draft_body
      FROM accessible c JOIN staff_chat_user_messages mine ON mine.org_id=c.org_id
        AND mine.employee_id=c.employee_id AND mine.conversation_id=c.id
      JOIN messages m ON m.conversation_id=c.id AND m.id=mine.message_id
      WHERE mine.remind_at IS NOT NULL AND ${visibleMessage(actor, "m")}
      UNION ALL
      SELECT 'schedule:' || scheduled.id, c.id,c.title,NULL::text,CASE WHEN scheduled.state='Pending' THEN left(scheduled.details->>'body',160) END,
        scheduled.due_at,scheduled.state,'schedule',CASE WHEN scheduled.state='Pending' THEN scheduled.details->>'body' END
      FROM accessible c JOIN staff_chat_scheduled scheduled ON scheduled.org_id=c.org_id
        AND scheduled.employee_id=c.employee_id AND scheduled.conversation_id=c.id
      WHERE scheduled.state='Pending' OR scheduled.finished_at>?`;
    args.push(cutoff, new Date(Date.now() - 7 * 86_400_000).toISOString());
  } else {
    const mentions = view === "mentions";
    const table = mentions ? "staff_chat_mentions" : "staff_chat_user_messages";
    const selected = mentions ? "TRUE" : view === "saved" ? "mine.saved" : "mine.following";
    items = `SELECT m.id,c.id AS conversation,c.title,m.id AS message,left(m.body,160) AS preview,
        mine.${mentions ? "created_at" : "updated_at"} AS at,${view === "followed" ? "true" : "false"} AS follow
      FROM accessible c JOIN ${table} mine ON mine.org_id=c.org_id AND mine.employee_id=c.employee_id AND mine.conversation_id=c.id
      JOIN messages m ON m.conversation_id=c.id AND m.id=mine.message_id
      WHERE ${selected} AND ${visibleMessage(actor, "m")}`;
    args.push(cutoff);
  }
  const rows = await all<QuickRow>(db, `${scope} SELECT * FROM (${items}) found
    WHERE (?='' OR found.at || '/' || found.id < ?) ORDER BY found.at DESC,found.id DESC LIMIT ?`, ...args, cursor, cursor, pageSize + 1);
  const page = rows.slice(0, pageSize);
  const last = page.at(-1);
  return json({ items: page, next: rows.length > pageSize && last ? `${last.at}/${last.id}` : null });
}

async function updatePersonalMessage(db: Db, actor: Actor, data: Record<string, unknown>, action: "save" | "follow" | "remind" | "mark-unread" | "clear-unread") {
  const conversation = str(data.conversation, "conversation", 80);
  return db.transaction(async tx => {
    await staffConversationAccess(tx, actor, conversation);
    if (action === "clear-unread") {
      await run(tx, `DELETE FROM staff_chat_unread_markers WHERE org_id=? AND employee_id=? AND conversation_id=?`, actor.org_id, actor.id, conversation);
      return json({ ok: true });
    }
    const cutoff = retentionCutoff((await communicationPolicy(tx, actor)).message_retention_days);
    let message = await selectMessage(tx, { actor, conversation, message: str(data.message, "message", 80) }, cutoff);
    if (action === "mark-unread") {
      await run(tx, `INSERT INTO staff_chat_unread_markers(org_id,employee_id,conversation_id,message_id,changed_at)
        VALUES(?,?,?,?,?) ON CONFLICT(org_id,employee_id,conversation_id) DO UPDATE SET message_id=excluded.message_id,changed_at=excluded.changed_at`,
        actor.org_id, actor.id, conversation, message, now());
      return json({ ok: true });
    }
    if (action === "follow" && process.env.WALSHKEN_STAFF_CHAT_EXTRAS_ENABLED === "1") {
      const meta = await one<{ thread_root_id: string | null }>(tx,
        "SELECT thread_root_id FROM staff_chat_message_metadata WHERE org_id=? AND conversation_id=? AND message_id=?",
        actor.org_id, conversation, message);
      if (meta?.thread_root_id) message = await selectMessage(tx, { actor, conversation, message: meta.thread_root_id }, cutoff);
    }
    const column = action === "save" ? "saved" : action === "follow" ? "following" : "remind_at";
    if (action !== "remind" && typeof data.enabled !== "boolean") return fail(400, "Choose a valid setting.");
    const subject = action === "remind" ? (data.dueAt === null ? null : plannedTime(data.dueAt)) : data.enabled;
    await run(tx, `INSERT INTO staff_chat_user_messages(org_id,employee_id,conversation_id,message_id,${column},updated_at)
      VALUES(?,?,?,?,?,?) ON CONFLICT(org_id,employee_id,conversation_id,message_id)
      DO UPDATE SET ${column}=excluded.${column},updated_at=excluded.updated_at`, actor.org_id, actor.id, conversation, message, subject, now());
    await run(tx, `DELETE FROM staff_chat_user_messages WHERE org_id=? AND employee_id=? AND conversation_id=? AND message_id=?
      AND NOT saved AND NOT following AND remind_at IS NULL`, actor.org_id, actor.id, conversation, message);
    return json({ ok: true });
  });
}

function scheduledDetails(data: Record<string, unknown>) {
  if (requestedMessageDocuments(data).length || data.attachments) return fail(400, "Schedule a text message without attachments.");
  const details: Record<string, unknown> = {
    body: str(data.body, "message", 4000),
    reply: str(data.reply, "reply", 80, false),
    thread: str(data.thread, "thread", 80, false),
    format: pick(data.format ?? "plain", ["plain", "formatted"] as const, "format"),
    announcement: data.announcement === true,
    priority: data.priority === true,
    groupMention: data.groupMention === true,
    mention: str(data.mention, "mention", 80, false),
  };
  if (data.mentions !== undefined) {
    if (!Array.isArray(data.mentions) || data.mentions.length > 20) return fail(400, "Choose up to 20 mentions.");
    details.mentions = [...new Set(data.mentions.map(value => str(value, "participant", 80)))];
  }
  return details;
}

async function scheduleMessage(db: Db, actor: Actor, data: Record<string, unknown>) {
  const conversation = str(data.conversation, "conversation", 80);
  const dueAt = plannedTime(data.dueAt);
  const details = scheduledDetails(data);
  return db.transaction(async tx => {
    const existing = await staffConversationAccess(tx, actor, conversation);
    requireChatFeature(actor, existing.kind, "create");
    if (existing.kind === "Direct") {
      await requireDirectPeer(tx, actor, existing.id);
      await chatRestrictionsBlock(tx, actor, existing);
    }
    if (existing.closes_at && dueAt >= existing.closes_at) return fail(400, "Schedule the message before this conversation closes.");
    if (details.announcement && !await staffChatCanModerate(tx, actor, existing)) return fail(403, "You cannot publish this announcement.");
    const queued = id();
    await run(tx, `INSERT INTO staff_chat_scheduled(id,org_id,employee_id,conversation_id,details,due_at,created_at)
      VALUES(?,?,?,?,?::jsonb,?,?)`, queued, actor.org_id, actor.id, conversation, JSON.stringify(details), dueAt, now());
    return json({ ok: true, id: queued, dueAt }, 201);
  });
}

async function changeScheduled(db: Db, actor: Actor, data: Record<string, unknown>, action: "reschedule" | "cancel") {
  const queueId = str(data.id, "scheduled message", 80);
  return db.transaction(async tx => {
    const row = await one<QueueItem>(tx, `SELECT id,conversation_id,details FROM staff_chat_scheduled
      WHERE org_id=? AND employee_id=? AND id=? AND state='Pending' FOR UPDATE`, actor.org_id, actor.id, queueId);
    if (!row) return fail(404, "Pending message unavailable.");
    const conversation = await staffConversationAccess(tx, actor, row.conversation_id);
    if (action === "cancel") {
      await run(tx, "UPDATE staff_chat_scheduled SET state='Cancelled',details='{}',finished_at=? WHERE id=?", now(), queueId);
    } else {
      const dueAt = plannedTime(data.dueAt);
      if (conversation.closes_at && dueAt >= conversation.closes_at) return fail(400, "Schedule the message before this conversation closes.");
      const details = data.body == null ? null : scheduledDetails({ ...row.details, body: data.body });
      if (details) await run(tx, "UPDATE staff_chat_scheduled SET due_at=?,details=?::jsonb WHERE id=?", dueAt, JSON.stringify(details), queueId);
      else await run(tx, "UPDATE staff_chat_scheduled SET due_at=? WHERE id=?", dueAt, queueId);
    }
    return json({ ok: true });
  });
}

export async function staffChatProductivityAction(db: Db, actor: Actor, data: Record<string, unknown>) {
  const action = pick(data.action, shortcut, "chat action");
  if (action === "preferences") return savePreferences(db, actor, data);
  if (action === "schedule") return scheduleMessage(db, actor, data);
  if (action === "cancel" || action === "reschedule") return changeScheduled(db, actor, data, action);
  return updatePersonalMessage(db, actor, data, action);
}

async function activeWorkerActor(db: Db, org: string, employee: string) {
  const actor = await one<Actor>(db, `SELECT e.*,
    CASE WHEN EXISTS (SELECT 1 FROM staff_mfa m WHERE m.employee_id=e.id AND m.confirmed_at IS NOT NULL) THEN 1 ELSE 0 END AS mfa_enabled
    FROM employees e WHERE e.org_id=? AND e.id=? AND e.role<>'guest' AND e.status='Active' AND e.employment_status<>'Ended' FOR SHARE OF e`, org, employee);
  return actor && !needsStaffMfa(actor) ? staffActorWithAccess(db, actor) : null;
}

async function dispatchReminder(db: Db, org: string) {
  return db.transaction(async tx => {
    const item = await one<{ employee_id: string; conversation_id: string; message_id: string }>(tx, `SELECT employee_id,conversation_id,message_id
      FROM staff_chat_user_messages WHERE org_id=? AND remind_at<=? ORDER BY remind_at
      LIMIT 1 FOR UPDATE SKIP LOCKED`, org, now());
    if (!item) return false;
    const actor = await activeWorkerActor(tx, org, item.employee_id);
    if (actor) {
      try {
        await staffConversationAccess(tx, actor, item.conversation_id);
        const cutoff = retentionCutoff((await communicationPolicy(tx, actor)).message_retention_days);
        await selectMessage(tx, { actor, conversation: item.conversation_id, message: item.message_id }, cutoff);
        await notify(tx, actor.id, "Message reminder", "Open the message you wanted to revisit.",
          staffChatMessageHref(item.conversation_id, item.message_id)).run();
      } catch (error) {
        if (!(error instanceof AppError) || error.status >= 500) throw error;
      }
    }
    await run(tx, `UPDATE staff_chat_user_messages SET remind_at=NULL
      WHERE org_id=? AND employee_id=? AND conversation_id=? AND message_id=?`, org, item.employee_id, item.conversation_id, item.message_id);
    return true;
  });
}

async function dispatchSchedule(db: Db, org: string) {
  let selected = "";
  try {
    return await db.transaction(async tx => {
      const item = await one<QueueItem>(tx, `SELECT id,employee_id,conversation_id,details,due_at FROM staff_chat_scheduled
        WHERE org_id=? AND state='Pending' AND due_at<=? ORDER BY due_at,id LIMIT 1 FOR UPDATE SKIP LOCKED`, org, now());
      if (!item) return false;
      selected = item.id;
      const actor = await activeWorkerActor(tx, org, item.employee_id);
      if (!actor || Date.now() - Date.parse(item.due_at) > 86_400_000) return fail(409, "The sender or scheduled time is no longer eligible.");
      const posting = await messageAction(tx, actor, "send", { ...item.details, conversation: item.conversation_id, requestId: item.id });
      if (!posting.ok) return fail(posting.status, "The scheduled message did not send.");
      await run(tx, "UPDATE staff_chat_scheduled SET state='Sent',details='{}',finished_at=? WHERE id=?", now(), item.id);
      return true;
    });
  } catch (error) {
    if (!selected || !(error instanceof AppError) || ![400, 401, 403, 404, 409].includes(error.status)) throw error;
    await run(db, "UPDATE staff_chat_scheduled SET state='Failed',details='{}',finished_at=? WHERE org_id=? AND id=? AND state='Pending'",
      now(), org, selected);
    return true;
  }
}

export async function maintainStaffChatProductivity(db: Db, org: string, budget = 2500) {
  const result = { reminders: 0, scheduled: 0 };
  if (!staffChatProductivityEnabled() || budget < 1) return result;
  const expires = Date.now() + budget;
  let reminders = true;
  let scheduled = true;
  for (let step = 0; step < 8 && Date.now() < expires && (reminders || scheduled); step++) {
    if (reminders) {
      reminders = await dispatchReminder(db, org);
      if (reminders) result.reminders++;
    }
    if (scheduled && Date.now() < expires) {
      scheduled = await dispatchSchedule(db, org);
      if (scheduled) result.scheduled++;
    }
  }
  return result;
}
