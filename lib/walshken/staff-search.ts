import { communicationPolicy, retentionCutoff, staffConversationPredicate } from "./collaboration";
import { communicationGovernanceEnabled, unitMember } from "./communication-access";
import { documentContext, documentEvaluation, documentMask, documentsEnabled } from "./document-access";
import { permissionBit } from "./document-types";
import { projectLifecycleEnabled, projectScope } from "./project-authority";
import { all, AppError, canSuper, one, scope, type Actor, type Db } from "./server";
import { staffDirectoryPeople } from "./staff-search-directory";
import { type StaffSearchCategory, type StaffSearchResult } from "./staff-search-types";
import { taskDataset, tasksEnabled } from "./tasks";
import { canOpen } from "./views";
import { staffChannelFeature, staffFeatureAllowed } from "./workspace-features";

const resultLimit = 8;
const chatCategories = ["direct", "groups", "channels", "announcements"] as const;
type ChatCategory = typeof chatCategories[number];
type Named = { id: string; title: string; description: string | null };

function result(category: StaffSearchCategory, row: Named, path: string, params: Record<string, string>): StaffSearchResult {
  return { category, id: row.id, title: row.title, description: row.description ?? "", href: `/staff/${path}?${new URLSearchParams(params)}` };
}

async function findChats(db: Db, actor: Actor, query: string, categories: ChatCategory[]) {
  const policy = await communicationPolicy(db, actor);
  const scoped = staffConversationPredicate(actor, policy);
  const extras = process.env.WALSHKEN_STAFF_CHAT_EXTRAS_ENABLED === "1";
  const permitted = ["Direct", "Group", "Country", "Temporary", "Private", "External", "Department", "Project", "Company"]
    .filter(kind => staffFeatureAllowed(actor, staffChannelFeature(kind), "view"));
  const rows = await all<Named & { category: ChatCategory; conversation: string; message: string | null }>(db, `
    WITH accessible AS (
      SELECT c.id,c.kind,c.created_at,${extras ? "cm.description" : "NULL::text"} AS description,
        CASE WHEN c.kind='Direct' THEN COALESCE((SELECT e.name FROM conversation_members peer
          JOIN employees e ON e.id=peer.employee_id AND e.org_id=c.org_id
          WHERE peer.conversation_id=c.id AND peer.employee_id<>? ORDER BY e.id LIMIT 1),c.title) ELSE c.title END AS title,
        CASE WHEN c.kind='Direct' THEN 'direct' WHEN c.kind IN ('Group','External') THEN 'groups' ELSE 'channels' END AS category
      FROM conversations c JOIN conversation_members mine ON mine.conversation_id=c.id AND mine.employee_id=?
      ${extras ? "LEFT JOIN staff_chat_conversation_metadata cm ON cm.org_id=c.org_id AND cm.conversation_id=c.id" : ""}
      WHERE c.org_id=? AND c.kind=ANY(?::text[]) AND (${scoped.sql})
    ), candidates AS (
      SELECT id,title,COALESCE(NULLIF(description,''),kind) AS description,category,id AS conversation,NULL::text AS message,created_at,1 AS priority
      FROM accessible WHERE category=ANY(?::text[]) AND strpos(lower(concat_ws(' ',title,description)),lower(?))>0
      UNION ALL
      SELECT m.id,c.title,substring(m.body FROM greatest(1,location.position-48) FOR 180),CASE WHEN ${extras ? "COALESCE(meta.announcement,false)" : "false"} THEN 'announcements'
        ELSE c.category END,c.id,m.id,m.created_at,0
      FROM accessible c JOIN messages m ON m.conversation_id=c.id
      CROSS JOIN LATERAL (SELECT strpos(lower(m.body),lower(?)) AS position) location
      ${extras ? "LEFT JOIN staff_chat_message_metadata meta ON meta.org_id=? AND meta.conversation_id=c.id AND meta.message_id=m.id" : ""}
      WHERE m.deleted_at IS NULL AND m.created_at>=? AND location.position>0
    ), ranked AS (
      SELECT *,ROW_NUMBER() OVER (PARTITION BY category ORDER BY priority DESC,created_at DESC,id) AS rank
      FROM candidates WHERE category=ANY(?::text[])
    )
    SELECT id,title,description,category,conversation,message FROM ranked WHERE rank<=? ORDER BY category,rank`,
  actor.id, actor.id, actor.org_id, permitted, ...scoped.args, categories, query, query, ...(extras ? [actor.org_id] : []),
  retentionCutoff(policy.message_retention_days), categories, resultLimit);
  return rows.map(row => result(row.category, row, "messages", row.message ? { conversation: row.conversation, message: row.message } : { conversation: row.conversation }));
}

async function findTeams(db: Db, actor: Actor, query: string) {
  if (actor.role === "guest" || process.env.WALSHKEN_STAFF_CHAT_EXTRAS_ENABLED !== "1") return [];
  const hidden = communicationGovernanceEnabled()
    ? "AND NOT EXISTS (SELECT 1 FROM staff_communication_hidden_units h WHERE h.org_id=u.org_id AND h.unit_id=u.id)" : "";
  const rows = await all<Named>(db, `SELECT u.id,u.name AS title,'Team' AS description FROM units u
    JOIN employees e ON e.org_id=u.org_id AND e.id=?
    WHERE u.org_id=? AND u.kind='Team' AND (?::boolean OR ${unitMember("e", "u")})
      ${hidden} AND strpos(lower(u.name),lower(?))>0 ORDER BY lower(u.name),u.id LIMIT ?`, actor.id, actor.org_id, canSuper(actor), query, resultLimit);
  return rows.map(row => result("teams", row, "messages", { team: row.id }));
}

async function findProjects(db: Db, actor: Actor, query: string) {
  const authorized = projectLifecycleEnabled() ? projectScope(actor, "read", taskDataset()) : {
    sql: `(?::boolean OR p.owner_id=? OR (p.department_id IS NOT NULL AND p.department_id=?) OR
      EXISTS(SELECT 1 FROM tasks t WHERE t.project_id=p.id AND t.org_id=p.org_id AND t.employee_id=?))`,
    args: [canSuper(actor), actor.id, actor.department_id, actor.id],
  };
  const rows = await all<Named>(db, `SELECT p.id,p.name AS title,p.status AS description
    FROM projects p JOIN employees owner ON owner.id=p.owner_id AND owner.org_id=p.org_id
    WHERE p.org_id=? AND (${authorized.sql}) AND strpos(lower(concat_ws(' ',p.name,p.description)),lower(?))>0
    ORDER BY p.created_at DESC,p.id LIMIT ?`, actor.org_id, ...authorized.args, query, resultLimit);
  return rows.map(row => result("projects", row, "projects", { project: row.id }));
}

async function findTasks(db: Db, actor: Actor, query: string) {
  const authorized = scope(actor, "e");
  const modern = tasksEnabled();
  const rows = await all<Named>(db, `SELECT t.id,t.title,t.status AS description FROM tasks t
    JOIN employees e ON e.id=t.employee_id AND e.org_id=t.org_id
    WHERE t.org_id=? ${modern ? "AND t.workflow_version=1 AND t.release_stage=?" : ""} AND (${authorized.sql})
      AND strpos(lower(concat_ws(' ',t.title,t.description)),lower(?))>0
    ORDER BY ${modern ? "t.updated_at" : "t.created_at"} DESC,t.id LIMIT ?`, actor.org_id, ...(modern ? [taskDataset()] : []), ...authorized.args, query, resultLimit);
  return rows.map(row => result("tasks", row, "tasks", { task: row.id }));
}

async function findFiles(db: Db, actor: Actor, query: string) {
  if (!documentsEnabled()) {
    const rows = await all<Named>(db, `SELECT d.id,d.name AS title,d.mime AS description FROM documents d
      WHERE d.org_id=? AND d.revoked_at IS NULL AND (d.owner_id=? OR EXISTS(
        SELECT 1 FROM document_grants g WHERE g.document_id=d.id AND g.employee_id=?))
      AND strpos(lower(d.name),lower(?))>0 ORDER BY d.created_at DESC,d.id LIMIT ?`, actor.org_id, actor.id, actor.id, query, resultLimit);
    return rows.map(row => result("files", row, "documents", { document: row.id }));
  }
  const evaluator = await documentEvaluation(db, actor);
  const results = [];
  let after = "";
  const batchSize = 24;
  while (results.length < resultLimit) {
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
        if (results.length >= resultLimit) break;
      } catch (error) {
        if (!(error instanceof AppError) || ![403, 404, 409].includes(error.status)) throw error;
      }
    }
    if (candidates.length < batchSize) break;
    after = candidates[candidates.length - 1].id;
  }
  return results;
}

async function findMeetings(db: Db, actor: Actor, query: string) {
  if (actor.role === "guest" && !(await one<{ external_meetings: number }>(db,
    "SELECT external_meetings FROM organizations WHERE id=?", actor.org_id))?.external_meetings) return [];
  const rows = await all<Named>(db, `SELECT m.id,m.title,CASE WHEN m.cancelled_at IS NOT NULL THEN 'Cancelled meeting'
      WHEN m.ended_at IS NOT NULL THEN 'Past meeting' ELSE 'Scheduled meeting' END AS description
    FROM meetings m JOIN meeting_members mine ON mine.meeting_id=m.id
    WHERE m.org_id=? AND mine.employee_id=? AND mine.removed_at IS NULL AND m.provider='livekit'
      AND CASE WHEN m.mode='Audio' THEN ?::boolean ELSE ?::boolean END
      AND strpos(lower(m.title),lower(?))>0 ORDER BY m.starts_at DESC,m.id LIMIT ?`, actor.org_id, actor.id,
  staffFeatureAllowed(actor,"audio"),staffFeatureAllowed(actor,"video"),query,resultLimit);
  return rows.map(row => result("meetings", row, "calls", { meeting: row.id }));
}

export async function staffSearch(db: Db, actor: Actor, query: string, filter: StaffSearchCategory | "all") {
  const requested = (category: StaffSearchCategory) => filter === "all" || filter === category;
  const feature = (feature: Parameters<typeof staffFeatureAllowed>[1]) => staffFeatureAllowed(actor, feature, "view");
  const chats = chatCategories.filter(category => requested(category) && feature(category === "groups" ? "group" : category));
  const messages = canOpen(actor, "messages");
  const people = async () => (await staffDirectoryPeople(db, actor, query, resultLimit)).map(person => result("employees", {
    id: person.id, title: person.name, description: [person.title, person.department].filter(Boolean).join(" · "),
  }, "directory", { employee: person.id }));
  const results = await Promise.all([
    requested("employees") && canOpen(actor, "directory") && feature("directory") ? people() : [],
    messages && chats.length ? findChats(db, actor, query, chats) : [],
    requested("teams") && messages && feature("teams") ? findTeams(db, actor, query) : [],
    requested("projects") && canOpen(actor, "projects") && feature("projects") ? findProjects(db, actor, query) : [],
    requested("tasks") && canOpen(actor, "tasks") && feature("tasks") ? findTasks(db, actor, query) : [],
    requested("files") && canOpen(actor, "documents") && feature("files") && feature("documents") ? findFiles(db, actor, query) : [],
    requested("meetings") && canOpen(actor, "calls") && feature("meetings") ? findMeetings(db, actor, query) : [],
  ]);
  return results.flat();
}
