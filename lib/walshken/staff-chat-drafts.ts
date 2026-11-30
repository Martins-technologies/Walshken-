import { communicationPolicy, requireDirectPeer, retentionCutoff, staffConversationAccess } from "./collaboration";
import { chatRestrictionsBlock } from "./staff-chat-extras";
import { staffChatAnnouncementVisibility } from "./staff-chat-events";
import { fail, integer, now, one, run, str, type Actor, type Db } from "./server";
import { requireChatFeature, requireStaffFeature } from "./workspace-authorization";

export const staffChatDraftsEnabled = () => process.env.WALSHKEN_STAFF_CHAT_DRAFTS_ENABLED === "1";
const draftAge = 30 * 24 * 60 * 60 * 1000;
const cutoff = () => new Date(Date.now() - draftAge).toISOString();
const draftFields = "body,mentions,formatted,announcement,priority,revision";
export type ChatDraftMention = { employee: string; text: string; start: number };
export type ChatDraftData = { body: string; mentions: ChatDraftMention[]; formatted: boolean; announcement: boolean; priority: boolean; revision: number };
const emptyDraft: ChatDraftData = { body: "", mentions: [], formatted: false, announcement: false, priority: false, revision: 0 };

export async function staffChatDraft(db: Db, actor: Actor, conversationId: unknown, threadId: unknown, patch?: Record<string, unknown>) {
  if (!staffChatDraftsEnabled()) return fail(404, "Chat draft storage is unavailable.");
  const conversation = str(conversationId, "conversation", 80);
  const thread = str(threadId, "thread", 80, false);
  return db.transaction(async tx => {
    const scope = await staffConversationAccess(tx, actor, conversation);
    requireChatFeature(actor, scope.kind, patch ? "create" : "view");
    if (patch && scope.kind === "Direct") {
      await requireDirectPeer(tx, actor, conversation);
      await chatRestrictionsBlock(tx, actor, scope);
    }
    if (thread) {
      const policy = await communicationPolicy(tx, actor);
      const root = await one(tx, `SELECT root.id FROM messages root WHERE root.id=? AND root.conversation_id=?
        AND root.deleted_at IS NULL AND root.created_at>=? AND (${staffChatAnnouncementVisibility(actor, "root")}) FOR KEY SHARE`,
      thread, conversation, retentionCutoff(policy.message_retention_days));
      if (!root) return fail(404, "This thread is unavailable.");
    }
    const key = [actor.org_id, conversation, actor.id, thread];
    if (!patch) {
      const saved = await one<ChatDraftData & { updated_at: string }>(tx, `SELECT ${draftFields},updated_at FROM staff_chat_drafts
        WHERE org_id=? AND conversation_id=? AND employee_id=? AND thread_id=?`, ...key);
      if (!saved || saved.updated_at < cutoff()) return { ...emptyDraft, revision: saved?.revision ?? 0 };
      const { body, mentions, formatted, announcement, priority, revision } = saved;
      return { body, mentions, formatted, announcement, priority, revision };
    }
    if (typeof patch.body !== "string" || patch.body.length > 4000 || patch.body.includes("\0")
        || typeof patch.formatted !== "boolean" || typeof patch.announcement !== "boolean" || typeof patch.priority !== "boolean"
        || (thread && patch.announcement)) {
      return fail(400, "This chat draft is invalid.");
    }
    if (patch.announcement) requireStaffFeature(actor, "announcements", "create");
    const expected = integer(patch.revision, "draft revision", 0, 2_147_483_646);
    const source = patch.body;
    if (!Array.isArray(patch.mentions) || patch.mentions.length > 20) return fail(400, "Invalid draft mentions.");
    const mentions = patch.mentions.map(raw => {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return fail(400, "Invalid draft mention.");
      const employee = str(raw.employee, "participant", 80);
      const text = typeof raw.text === "string" ? raw.text : "";
      const start = integer(raw.start, "mention position", 0, source.length);
      if (!text.startsWith("@") || text.length < 2 || text.length > 161 || source.slice(start, start + text.length) !== text)
        return fail(400, "Invalid draft mention.");
      return { employee, text, start };
    });
    const fields = [source, JSON.stringify(mentions), patch.formatted, patch.announcement, patch.priority, now()];
    const changed = expected === 0
      ? await one<{revision:number}>(tx, `INSERT INTO staff_chat_drafts(org_id,conversation_id,employee_id,thread_id,body,mentions,formatted,announcement,priority,updated_at)
          VALUES(?,?,?,?,?,?::jsonb,?,?,?,?) ON CONFLICT DO NOTHING RETURNING revision`, ...key, ...fields)
      : await one<{revision:number}>(tx, `UPDATE staff_chat_drafts SET body=?,mentions=?::jsonb,formatted=?,announcement=?,priority=?,updated_at=?,revision=revision+1
          WHERE org_id=? AND conversation_id=? AND employee_id=? AND thread_id=? AND revision=? RETURNING revision`, ...fields, ...key, expected);
    return changed ?? fail(409, "This draft changed in another session.");
  });
}

export async function purgeExpiredStaffChatDrafts(db: Db) {
  if (!staffChatDraftsEnabled()) return;
  await run(db, `DELETE FROM staff_chat_drafts WHERE (org_id, conversation_id, employee_id, thread_id) IN
    (SELECT org_id, conversation_id, employee_id, thread_id FROM staff_chat_drafts WHERE updated_at<?
      ORDER BY updated_at LIMIT 500 FOR UPDATE SKIP LOCKED)`, cutoff());
}
