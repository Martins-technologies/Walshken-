import { communicationPolicy, retentionCutoff, staffConversationPredicate } from "./collaboration";
import { communicationGovernanceEnabled, unitMember } from "./communication-access";
import { documentContext, documentEvaluation, documentMask, documentsEnabled } from "./document-access";
import { permissionBit } from "./document-types";
import { projectLifecycleEnabled, projectScope } from "./project-authority";
import { all, AppError, canSuper, one, scope, type Actor, type Db } from "./server";
import { messageDocumentName, messageDocumentsEnabled } from "./message-documents";
import { staffDirectoryPeople } from "./staff-search-directory";
import { hasStaffSearchMessageFilters, type StaffSearchCategory, type StaffSearchFilters, type StaffSearchResult } from "./staff-search-types";
import { visibleStaffTeam } from "./staff-team-lifecycle";
import { taskDataset, tasksEnabled } from "./tasks";
import { canOpen } from "./views";
import { staffChannelFeature, staffFeatureAllowed } from "./workspace-features";

const overviewPageSize = 8;
const categoryPageSize = 20;
const chatCategories = ["direct", "groups", "channels", "announcements"] as const;
type ChatCategory = typeof chatCategories[number];
type Named = { id: string; title: string; description: string | null };
type ResultWindow = { offset: number; limit: number };
type ChatResult = Named & { category: ChatCategory; conversation: string; message: string | null; documents: string[]; };

function result(category: StaffSearchCategory, row: Named, path: string, params: Record<string, string>): StaffSearchResult {
  return { category, id: row.id, title: row.title, description: row.description ?? "", href: `/staff/${path}?${new URLSearchParams(params)}` };
}

async function findChats(db: Db, actor: Actor, query: string, categories: ChatCategory[], window: ResultWindow, filters: StaffSearchFilters) {
  const attachmentOnly = filters.attachment === true;
  if (attachmentOnly && (!messageDocumentsEnabled() || !staffFeatureAllowed(actor, "files") || actor.role === "guest")) return [];
  if (filters.mentionsMe && process.env.WALSHKEN_STAFF_CHAT_PRODUCTIVITY_ENABLED !== "1") return [];

  const policy = await communicationPolicy(db, actor);
  const scoped = staffConversationPredicate(actor, policy);
  const extras = process.env.WALSHKEN_STAFF_CHAT_EXTRAS_ENABLED === "1";
  const permitted = ["Direct", "Group", "Country", "Temporary", "Private", "External", "Department", "Project", "Company", "Meeting"]
    .filter(kind => staffFeatureAllowed(actor, staffChannelFeature(kind), "view"));
  const dateFilter = `(m.created_at::timestamptz AT TIME ZONE ?)::date`;
  const zone = actor.time_zone || "UTC";
  const requirements = [
    ...(filters.sender ? [{ sql: "strpos(lower(sender.name),lower(?))>0", args: [filters.sender] }] : []),
    ...(filters.from ? [{ sql: `${dateFilter}>=?::date`, args: [zone, filters.from] }] : []),
    ...(filters.to ? [{ sql: `${dateFilter}<=?::date`, args: [zone, filters.to] }] : []),
    ...(filters.mentionsMe ? [{ sql: `EXISTS (SELECT 1 FROM staff_chat_mentions mention WHERE
      mention.org_id=? AND mention.employee_id=? AND mention.conversation_id=m.conversation_id AND mention.message_id=m.id)`, args: [actor.org_id, actor.id] }] : []),
    ...(attachmentOnly ? [{ sql: `(m.document_id IS NOT NULL OR EXISTS (
      SELECT 1 FROM staff_chat_message_attachments attachment WHERE attachment.org_id=? AND attachment.conversation_id=m.conversation_id
        AND attachment.message_id=m.id))`, args: [actor.org_id] }] : []),
  ];
  const conversationNames = !hasStaffSearchMessageFilters(filters);
  const documents = attachmentOnly ? `array_remove(ARRAY[m.document_id] || ARRAY(
    SELECT attachment.document_id FROM staff_chat_message_attachments attachment WHERE attachment.org_id=?
      AND attachment.conversation_id=m.conversation_id AND attachment.message_id=m.id ORDER BY attachment.position),NULL)` : "'{}'::text[]";

  const read = (requested: ChatCategory[], offset: number, limit: number) => all<ChatResult>(db, `
    WITH accessible AS (
      SELECT c.id,c.org_id,c.kind,c.created_at,${extras ? "cm.description" : "NULL::text"} AS description,
        CASE WHEN c.kind='Direct' THEN COALESCE((SELECT e.name FROM conversation_members peer
          JOIN employees e ON e.id=peer.employee_id AND e.org_id=c.org_id
          WHERE peer.conversation_id=c.id AND peer.employee_id<>? ORDER BY e.id LIMIT 1),c.title) ELSE c.title END AS title,
        CASE WHEN c.kind='Direct' THEN 'direct' WHEN c.kind IN ('Group','External') THEN 'groups' ELSE 'channels' END AS category
      FROM conversations c JOIN conversation_members mine ON mine.conversation_id=c.id AND mine.employee_id=?
      ${extras ? "LEFT JOIN staff_chat_conversation_metadata cm ON cm.org_id=c.org_id AND cm.conversation_id=c.id" : ""}
      WHERE c.org_id=? AND c.kind=ANY(?::text[]) AND (${scoped.sql})
    ), candidates AS (
      ${conversationNames ? `SELECT id,title,COALESCE(NULLIF(description,''),kind) AS description,category,id AS conversation,
        NULL::text AS message,created_at,1 AS priority,'{}'::text[] AS documents
        FROM accessible WHERE category=ANY(?::text[]) AND strpos(lower(concat_ws(' ',title,description)),lower(?))>0 UNION ALL` : ""}
      SELECT m.id,c.title,COALESCE(NULLIF(substring(m.body FROM greatest(1,location.position-48) FOR 180),''),'Shared attachment') AS description,
        CASE WHEN ${extras ? "COALESCE(meta.announcement,false)" : "false"} THEN 'announcements' ELSE c.category END AS category,
        c.id AS conversation,m.id AS message,m.created_at,0 AS priority,${documents} AS documents
      FROM accessible c JOIN messages m ON m.conversation_id=c.id
      ${filters.sender ? "JOIN employees sender ON sender.id=m.sender_id AND sender.org_id=c.org_id" : ""}
      CROSS JOIN LATERAL (SELECT strpos(lower(m.body),lower(?)) AS position) location
      ${extras ? "LEFT JOIN staff_chat_message_metadata meta ON meta.org_id=c.org_id AND meta.conversation_id=c.id AND meta.message_id=m.id" : ""}
      WHERE m.deleted_at IS NULL AND m.created_at>=? AND location.position>0
      ${requirements.map(criterion => `AND ${criterion.sql}`).join("\n")}
    ), ranked AS (
      SELECT *,ROW_NUMBER() OVER (PARTITION BY category ORDER BY priority DESC,created_at DESC,id) AS rank
      FROM candidates WHERE category=ANY(?::text[])
    )
    SELECT id,title,description,category,conversation,message,documents FROM ranked WHERE rank>? AND rank<=? ORDER BY category,rank`,
    actor.id, actor.id, actor.org_id, permitted, ...scoped.args, ...(conversationNames ? [requested, query] : []),
    ...(attachmentOnly ? [actor.org_id] : []), query, retentionCutoff(policy.message_retention_days),
    ...requirements.flatMap(criterion => criterion.args), requested, offset, offset + limit,
  );
  const asResult = (row: ChatResult) => result(row.category, row, "messages", row.message
    ? { conversation: row.conversation, message: row.message }
    : { conversation: row.conversation });

  if (!attachmentOnly) return (await read(categories, window.offset, window.limit)).map(asResult);

  // A removed or private attachment must not surface via the attachment filter.
  // Apply the same current document permission checks as the conversation itself.
  const evaluator = await documentEvaluation(db, actor);
  const documentVisibility = new Map<string, Promise<string | null>>();
  async function visibleAttachment(row: ChatResult) {
    for (const document of row.documents) {
      const visibility = documentVisibility.get(document) ?? messageDocumentName(db, actor, document, evaluator);
      documentVisibility.set(document, visibility);
      if (await visibility) return true;
    }
    return false;
  }
  const pages = await Promise.all(categories.map(async category => {
    const visible: ChatResult[] = [];
    const pageEnd = window.offset + window.limit;
    const batchSize = 32;
    for (let offset = 0; visible.length < pageEnd; offset += batchSize) {
      const batch = await read([category], offset, batchSize);
      for (const row of batch) {
        if (await visibleAttachment(row)) visible.push(row);
        if (visible.length >= pageEnd) break;
      }
      if (batch.length < batchSize) break;
    }
    return visible.slice(window.offset, pageEnd).map(asResult);
  }));
  return pages.flat();
}

async function findTeams(db: Db, actor: Actor, query: string, window: ResultWindow) {
  if (actor.role === "guest" || process.env.WALSHKEN_STAFF_CHAT_EXTRAS_ENABLED !== "1") return [];
  const visibility = visibleStaffTeam(actor);
  const hidden = communicationGovernanceEnabled()
    ? "AND NOT EXISTS (SELECT 1 FROM staff_communication_hidden_units hidden WHERE hidden.org_id=u.org_id AND hidden.unit_id=u.id)"
    : "";
  const member = `EXISTS (SELECT 1 FROM employees viewer WHERE viewer.org_id=u.org_id AND viewer.id=? AND ${unitMember("viewer","u")})`;
  const rows = await all<Named & { member: boolean }>(db, `SELECT u.id,u.name AS title,'Team' AS description,
    (?::boolean OR ${member}) AS member FROM units u
    WHERE u.org_id=? AND u.kind='Team' AND (${visibility.sql}) ${hidden}
      AND strpos(lower(u.name),lower(?))>0 ORDER BY lower(u.name),u.id LIMIT ? OFFSET ?`,
    canSuper(actor), actor.id, actor.org_id, ...visibility.args, query, window.limit, window.offset);
  return rows.map(row => result("teams", row, "messages", row.member ? { team: row.id } : { discoverTeam: row.id }));
}

async function findProjects(db: Db, actor: Actor, query: string, window: ResultWindow) {
  const authorized = projectLifecycleEnabled() ? projectScope(actor, "read", taskDataset()) : {
    sql: `(?::boolean OR p.owner_id=? OR (p.department_id IS NOT NULL AND p.department_id=?) OR
      EXISTS(SELECT 1 FROM tasks t WHERE t.project_id=p.id AND t.org_id=p.org_id AND t.employee_id=?))`,
    args: [canSuper(actor), actor.id, actor.department_id, actor.id],
  };
  const rows = await all<Named>(db, `SELECT p.id,p.name AS title,p.status AS description
    FROM projects p JOIN employees owner ON owner.id=p.owner_id AND owner.org_id=p.org_id
    WHERE p.org_id=? AND (${authorized.sql}) AND strpos(lower(concat_ws(' ',p.name,p.description)),lower(?))>0
    ORDER BY p.created_at DESC,p.id LIMIT ? OFFSET ?`, actor.org_id, ...authorized.args, query, window.limit, window.offset);
  return rows.map(row => result("projects", row, "projects", { project: row.id }));
}

async function findTasks(db: Db, actor: Actor, query: string, window: ResultWindow) {
  const authorized = scope(actor, "e");
  const modern = tasksEnabled();
  const rows = await all<Named>(db, `SELECT t.id,t.title,t.status AS description FROM tasks t
    JOIN employees e ON e.id=t.employee_id AND e.org_id=t.org_id
    WHERE t.org_id=? ${modern ? "AND t.workflow_version=1 AND t.release_stage=?" : ""} AND (${authorized.sql})
      AND strpos(lower(concat_ws(' ',t.title,t.description)),lower(?))>0
    ORDER BY ${modern ? "t.updated_at" : "t.created_at"} DESC,t.id LIMIT ? OFFSET ?`, actor.org_id, ...(modern ? [taskDataset()] : []), ...authorized.args, query, window.limit, window.offset);
  return rows.map(row => result("tasks", row, "tasks", { task: row.id }));
}

async function findFiles(db: Db, actor: Actor, query: string, window: ResultWindow) {
  if (!documentsEnabled()) {
    const rows = await all<Named>(db, `SELECT d.id,d.name AS title,d.mime AS description FROM documents d
      WHERE d.org_id=? AND d.revoked_at IS NULL AND (d.owner_id=? OR EXISTS(
        SELECT 1 FROM document_grants g WHERE g.document_id=d.id AND g.employee_id=?))
      AND strpos(lower(d.name),lower(?))>0 ORDER BY d.created_at DESC,d.id LIMIT ? OFFSET ?`, actor.org_id, actor.id, actor.id, query, window.limit, window.offset);
    return rows.map(row => result("files", row, "documents", { document: row.id }));
  }
  const evaluator = await documentEvaluation(db, actor);
  const results = [];
  const needed = window.offset + window.limit;
  let after = "";
  const batchSize = 24;
  while (results.length < needed) {
    const candidates = await all<Named>(db, `SELECT d.id,d.name AS title,d.category AS description FROM doc_entries d
      WHERE d.org_id=? AND d.revoked_at IS NULL AND d.deleted_at IS NULL AND d.current_version IS NOT NULL
        AND d.id>? AND strpos(lower(concat_ws(' ',d.name,d.category)),lower(?))>0 ORDER BY d.id LIMIT ?`,
    actor.org_id, after, query, batchSize);
    for (const row of candidates) {
      try {
        const context = await documentContext(db, actor, row.id);
        if ((await documentMask(db, actor, context, 0, evaluator)) & permissionBit("view")) {
          results.push(result("files", row, "documents", { document: row.id }));
        }
        if (results.length >= needed) break;
      } catch (error) {
        if (!(error instanceof AppError) || ![403, 404, 409].includes(error.status)) throw error;
      }
    }
    if (candidates.length < batchSize) break;
    after = candidates[candidates.length - 1].id;
  }
  return results.slice(window.offset);
}

async function findMeetings(db: Db, actor: Actor, query: string, window: ResultWindow) {
  if (actor.role === "guest" && !(await one<{ external_meetings: number }>(db,
    "SELECT external_meetings FROM organizations WHERE id=?", actor.org_id))?.external_meetings) return [];
  const rows = await all<Named>(db, `SELECT m.id,m.title,CASE WHEN m.cancelled_at IS NOT NULL THEN 'Cancelled meeting'
      WHEN m.ended_at IS NOT NULL THEN 'Past meeting' ELSE 'Scheduled meeting' END AS description
    FROM meetings m JOIN meeting_members mine ON mine.meeting_id=m.id
    WHERE m.org_id=? AND mine.employee_id=? AND mine.removed_at IS NULL AND m.provider='livekit'
      AND CASE WHEN m.mode='Audio' THEN ?::boolean ELSE ?::boolean END
      AND strpos(lower(m.title),lower(?))>0 ORDER BY m.starts_at DESC,m.id LIMIT ? OFFSET ?`, actor.org_id, actor.id,
  staffFeatureAllowed(actor,"audio"),staffFeatureAllowed(actor,"video"),query,window.limit,window.offset);
  return rows.map(row => result("meetings", row, "calls", { meeting: row.id }));
}

export async function staffSearchPage(db: Db, actor: Actor, query: string, filter: StaffSearchCategory | "all", page = 1, filters: StaffSearchFilters = {}) {
  const messageOnly = hasStaffSearchMessageFilters(filters);
  const requested = (category: StaffSearchCategory) => (filter === "all" || filter === category) &&
    (!messageOnly || chatCategories.some(chat => chat === category));
  const feature = (feature: Parameters<typeof staffFeatureAllowed>[1]) => staffFeatureAllowed(actor, feature, "view");
  const chats = chatCategories.filter(category => requested(category) && feature(category === "groups" ? "group" : category));
  const messages = canOpen(actor, "messages");
  const pageSize = filter === "all" ? overviewPageSize : categoryPageSize;
  const window = { offset: (page - 1) * pageSize, limit: pageSize + 1 };
  const people = async () => (await staffDirectoryPeople(db, actor, query, window.limit, "", window.offset)).map(person => result("employees", {
    id: person.id, title: person.name, description: [person.title, person.department].filter(Boolean).join(" · "),
  }, "directory", { employee: person.id }));
  const sections = await Promise.all([
    requested("employees") && canOpen(actor, "directory") && feature("directory") ? people() : [],
    messages && chats.length ? findChats(db, actor, query, chats, window, filters) : [],
    requested("teams") && messages && feature("teams") ? findTeams(db, actor, query, window) : [],
    requested("projects") && canOpen(actor, "projects") && feature("projects") ? findProjects(db, actor, query, window) : [],
    requested("tasks") && canOpen(actor, "tasks") && feature("tasks") ? findTasks(db, actor, query, window) : [],
    requested("files") && canOpen(actor, "documents") && feature("files") && feature("documents") ? findFiles(db, actor, query, window) : [],
    requested("meetings") && canOpen(actor, "calls") && feature("meetings") ? findMeetings(db, actor, query, window) : [],
  ]);
  const counts = new Map<StaffSearchCategory, number>();
  const results = sections.flat().filter(row => {
    const count = (counts.get(row.category) ?? 0) + 1;
    counts.set(row.category, count);
    return count <= pageSize;
  });
  return { results, page, hasMore: page < 50 && [...counts.values()].some(count => count > pageSize) };
}

export async function staffSearch(db: Db, actor: Actor, query: string, filter: StaffSearchCategory | "all") {
  return (await staffSearchPage(db, actor, query, filter)).results;
}
