import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { POST } from "../app/api/staff-search/route.ts";
import { GET as workspaceGet, POST as workspacePost } from "../app/api/workspace/[...parts]/route.ts";
import { workspaceDatabase } from "../lib/walshken/database.ts";
import { staffDirectoryPeople } from "../lib/walshken/staff-search-directory.ts";
import { staffSearch } from "../lib/walshken/staff-search.ts";
import { actorFor } from "../lib/walshken/server.ts";

assert.equal(process.env.NODE_ENV, "test");
assert.equal(process.env.DATABASE_URL, undefined);
const repo = process.cwd();
const sandbox = mkdtempSync(join(tmpdir(), "walshken-staff-search-"));
process.on("exit", () => rmSync(sandbox, { recursive: true, force: true }));
mkdirSync(join(sandbox, "drizzle"));
for (const file of readdirSync(join(repo, "drizzle")).filter(file => file.endsWith(".sql"))) {
  copyFileSync(join(repo, "drizzle", file), join(sandbox, "drizzle", file));
}
writeFileSync(join(sandbox, "drizzle", "00000_roles.sql"), "CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE walshken_production_app;");
const migrations = [
  "20261122145905_staff_document_security.sql",
  "20261123220736_messaging_document_references.sql",
  "20261122192455_employee_task_workflow.sql",
  "20261122203136_employee_attendance_shifts_timesheets.sql",
  "20261124192707_staff_readiness.sql",
  "20261125093948_project_lifecycle_and_workforce_reporting.sql",
  "20261125231710_staff_unit_memberships.sql",
  "20261125232141_communication_directory_governance.sql",
  "20261126041500_project_assignments_and_deliverables.sql",
  "20261201110000_custom_staff_roles.sql",
  "20261130200000_staff_chat_realtime.sql",
  "20261201111500_chat_document_uploads.sql",
  "20261201112000_staff_chat_extras.sql",
  "20261201020000_staff_chat_productivity.sql",
  "20261201020500_staff_team_lifecycle.sql",
  "20261201113500_staff_chat_multiple_attachments.sql",
];
for (const [index, file] of migrations.entries()) {
  copyFileSync(join(repo, "supabase", "migrations", file), join(sandbox, "drizzle", `${1000 + index}_${file}`));
}
process.chdir(sandbox);
Object.assign(process.env, {
  WALSHKEN_STAFF_READINESS_ENABLED: "1", WALSHKEN_STAFF_CHAT_EXTRAS_ENABLED: "1", WALSHKEN_MANAGEMENT_COMMS_ENABLED: "1",
  WALSHKEN_TASKS_ENABLED: "1", WALSHKEN_TASK_DATASET: "preview", WALSHKEN_PROJECT_LIFECYCLE_ENABLED: "1", WALSHKEN_DOCUMENTS_ENABLED: "1",
  WALSHKEN_MESSAGE_DOCUMENTS_ENABLED: "1", WALSHKEN_STAFF_CHAT_PRODUCTIVITY_ENABLED: "1",
  WALSHKEN_MANAGEMENT_TEAMS_ENABLED: "1", WALSHKEN_STAFF_TEAM_LIFECYCLE_ENABLED: "1",
});
const site = "https://staff.walshken.test";
const db = workspaceDatabase();
const write = (sql, ...args) => db.prepare(sql, args).run();
const now = new Date().toISOString();
const future = new Date(Date.now() + 86_400_000).toISOString();
const org = "walshken";

for (const id of [org, "other"]) {
  await write("INSERT INTO organizations(id,name,time_zone,message_retention_days) VALUES(?,?,'UTC',7)", id, id);
}
for (const [id, kind, name, tenant] of [["operations", "Department", "Operations", org], ["elsewhere", "Department", "Finance", org],
  ["other-dept", "Department", "Finance", "other"], ["visible-team", "Team", "Orchid Team", org], ["hidden-team", "Team", "Orchid Confidential Team", org]]) {
  await write("INSERT INTO units(id,org_id,kind,name) VALUES(?,?,?,?)", id, tenant, kind, name);
}

async function employee(id, name, role, department = "operations", tenant = org) {
  await write(`INSERT INTO employees(id,org_id,employee_no,name,email,role,title,department_id,country,jurisdiction,time_zone,hire_date)
    VALUES(?,?,?,?,?,?,'Analyst',?,'CA','CA-AB','America/Edmonton','2025-01-01')`, id, tenant, id, name, `${id}@example.test`, role, department);
  const token = randomUUID() + randomUUID();
  await write("INSERT INTO sessions(id,employee_id,expires_at,agent) VALUES(?,?,?,'Search test')",
    createHash("sha256").update(token).digest("hex"), id, future);
  return { id, token };
}
const admin = await employee("super", "Portal Administrator", "super_admin");
const departmentAdmin = await employee("admin", "Admin Role", "admin");
const hr = await employee("hr", "HR Role", "hr");
const manager = await employee("manager", "Manager Role", "manager");
const staff = await employee("staff", "Search User", "employee");
const peer = await employee("peer", "Orchid Teammate", "employee");
const hidden = await employee("hidden", "Orchid Hidden Person", "employee");
const guest = await employee("guest", "External Guest", "guest");
const outsider = await employee("outsider", "Orchid Outsider", "employee", "elsewhere");
const other = await employee("other", "Orchid Other Tenant", "employee", "other-dept", "other");
await write("UPDATE employees SET manager_id=? WHERE id=?", manager.id, staff.id);
await write("INSERT INTO staff_communication_hidden_employees VALUES(?,?,?,?)", org, hidden.id, admin.id, now);
await write("INSERT INTO staff_communication_hidden_units VALUES(?,?,?,?)", org, "hidden-team", admin.id, now);
for (const team of ["visible-team", "hidden-team"]) {
  await write("INSERT INTO staff_unit_memberships(org_id,employee_id,unit_id,created_by,created_at) VALUES(?,?,?,?,?)", org, staff.id, team, admin.id, now);
}

async function project(id, title, owner, tenant = org) {
  await write("INSERT INTO projects(id,org_id,owner_id,name,description,manager_id) VALUES(?,?,?,?,?,?)", id, tenant, owner, title, "Project description", owner);
}
await project("p-visible", "Orchid Assigned Project", outsider.id);
await project("p-private", "Orchid Private Project", outsider.id);
await project("p-tenant", "Orchid Other Tenant Project", other.id, "other");
await write("INSERT INTO project_assignments(id,org_id,project_id,employee_id,assigned_by,assigned_at) VALUES('p-assigned',?,?,?,?,?)", org, "p-visible", staff.id, admin.id, now);
await write(`INSERT INTO tasks(id,org_id,employee_id,assigned_by,title,description,priority,release_stage,workflow_version)
  VALUES ('t-visible',?,?,?,'Orchid Staff Task','','Normal','preview',1),
  ('t-private',?,?,?,'Orchid Private Task','','Normal','preview',1),
  ('t-stage',?,?,?,'Orchid Wrong Stage','','Normal','production',1)`, org, staff.id, admin.id, org, outsider.id, admin.id, org, staff.id, admin.id);

async function conversation(id, title, kind, employees, tenant = org, owner = admin.id, projectId = null) {
  await write("INSERT INTO conversations(id,org_id,title,kind,created_by,project_id) VALUES(?,?,?,?,?,?)", id, tenant, title, kind, owner, projectId);
  for (const employee of employees) {
    await write("INSERT INTO conversation_members(id,conversation_id,employee_id) VALUES(?,?,?)", id + "-" + employee, id, employee);
  }
}
await conversation("c-direct", "Direct", "Direct", [staff.id, peer.id]);
await conversation("c-group", "Orchid Group", "Group", [staff.id]);
await conversation("c-channel", "Orchid Project Channel", "Project", [staff.id], org, admin.id, "p-visible");
await conversation("c-private", "Orchid Private Conversation", "Group", [outsider.id]);
await conversation("c-hidden-project", "Orchid Unassigned Project Channel", "Project", [staff.id], org, admin.id, "p-private");
await conversation("c-tenant", "Orchid Other Tenant Conversation", "Group", [other.id], "other", other.id);
await conversation("c-external", "Orchid External Conversation", "External", [guest.id, staff.id]);
await write("INSERT INTO staff_chat_conversation_metadata(org_id,conversation_id,team_id,updated_at) VALUES(?,?,?,?)", org, "c-channel", "visible-team", now);

async function message(id, conversation, text, sender = staff.id, sent = now, deleted = null) {
  await write("INSERT INTO messages(id,conversation_id,sender_id,body,created_at,deleted_at) VALUES(?,?,?,?,?,?)", id, conversation, sender, text, sent, deleted);
}
await message("m-direct", "c-direct", "Confidential notes ".repeat(12) + "Orchid Accessible Conversation Message");
await message("m-group", "c-group", "Orchid Accessible Group Message");
await message("m-announcement", "c-channel", "Orchid Authorized Announcement");
await message("m-deleted", "c-group", "Orchid Deleted Message", staff.id, now, now);
await message("m-expired", "c-direct", "Orchid Expired Message", staff.id, new Date(Date.now() - 8 * 86_400_000).toISOString());
await message("m-hidden", "c-private", "Orchid Private Message", outsider.id);
await message("m-tenant", "c-tenant", "Orchid Other Tenant Message", other.id);
await write("INSERT INTO staff_chat_message_metadata(org_id,conversation_id,message_id,announcement) VALUES(?,?,?,true)", org, "c-channel", "m-announcement");

async function document(id, title, revoked = null) {
  await write(`INSERT INTO doc_entries(id,org_id,owner_id,name,group_id,created_at,updated_at,revoked_at)
    VALUES(?, ?, ?, ?, 'c-group', ?, ?, ?)`, id, org, admin.id, title, now, now, revoked);
  await write(`INSERT INTO doc_versions(id,org_id,document_id,version,filename,mime,bytes,sha256,storage_key,page_count,created_by,created_at)
    VALUES(?,?,?,1,'file.pdf','application/pdf',4,'hash',?,1,?,?)`, `v-${id}`, org, id, `obj-${id}`, admin.id, now);
  await write("UPDATE doc_entries SET current_version=? WHERE id=?", `v-${id}`, id);
}
await document("d-visible", "Orchid Internal Document");
await document("d-private", "Orchid Private Document");
await document("d-revoked", "Orchid Revoked Document", now);
for (const id of ["d-visible", "d-revoked"]) {
  await write(`INSERT INTO doc_acl(id,org_id,scope_type,scope_id,principal_type,principal_id,effect,mask,created_by,created_at)
    VALUES(?,?,'document',?,'group','c-group','allow',1,?,?)`, "acl-" + id, org, id, admin.id, now);
}

for (const [id, title, employee, remove] of [["meeting-visible", "Orchid Meeting", staff.id, null], ["meeting-removed", "Orchid Removed Meeting", staff.id, now], ["meeting-private", "Orchid Private Meeting", outsider.id, null]]) {
  await write("INSERT INTO meetings(id,org_id,organizer_id,title,starts_at,ends_at) VALUES(?,?,?,?,?,?)", id, org, admin.id, title, now, future);
  await write("INSERT INTO meeting_members(id,meeting_id,employee_id,removed_at) VALUES(?,?,?,?)", id + "-member", id, employee, remove);
}

async function search(actor, { query = "Orchid", scope = "all", status = 200, origin = site, full = false, ...filters } = {}) {
  const response = await POST(new Request(site + "/api/staff-search", {
    method: "POST", headers: { "Content-Type": "application/json", origin, ...(actor ? { cookie: "walshken_session=" + actor.token } : {}) },
    body: JSON.stringify({ query, scope, ...filters }),
  }));
  const body = await response.json();
  assert.equal(response.status, status, JSON.stringify(body));
  assert.equal(response.headers.get("cache-control"), "no-store");
  return full ? body : body.results;
}
await search(null, { status: 401 });
await search(staff, { origin: "https://other.example.test", status: 403 });
await search(staff, { scope: "secret", status: 400 });
await search(staff, { query: "a".repeat(101), status: 400 });
assert.deepEqual(await search(staff, { query: "O" }), []);
assert.deepEqual(await search(staff, { query: "%' OR 1=1 --" }), []);

const results = await search(staff);
const expected = ["peer", "c-direct", "m-direct", "c-group", "m-group", "visible-team", "c-channel", "m-announcement", "p-visible", "t-visible", "d-visible", "meeting-visible"];
assert.deepEqual(results.map(row => row.id).sort(), expected.sort());
assert.equal(results.find(row => row.id === "m-direct").href, "/staff/messages?conversation=c-direct&message=m-direct");
assert.ok(results.find(row => row.id === "m-direct").description.includes("Orchid"));
assert.deepEqual((await search(staff, { scope: "announcements" })).map(row => row.id), ["m-announcement"]);
assert.deepEqual((await search(staff, { scope: "teams" })).map(row => row.href), ["/staff/messages?team=visible-team"]);
assert.equal(results.find(row => row.id === "peer").href, "/staff/directory?employee=peer");
assert.deepEqual((await staffDirectoryPeople(db, await actorFor(db, staff.token), "", 1, hidden.id)), []);
assert.deepEqual((await staffDirectoryPeople(db, await actorFor(db, staff.token), "", 1, peer.id)).map(row => row.id), [peer.id]);
assert.deepEqual(await search(guest), []);
for (const actor of [admin, departmentAdmin, hr, manager, outsider, other]) {
  const matches = await search(actor);
  assert.ok(matches.every(row => row.id !== "m-direct" && row.id !== "m-announcement"));
  assert.ok(matches.every(row => !row.href.includes("c-direct")));
  if (actor !== other) assert.ok(matches.every(row => !row.title.includes("Other Tenant")));
  if (actor === other) assert.deepEqual(matches.map(row => row.id).sort(), ["c-tenant", "m-tenant", "other", "p-tenant"]);
}

const denied = { ...(await actorFor(db, staff.token)), workspaceRules: ["announcements", "direct", "channels", "files", "directory", "projects", "tasks", "teams", "meetings"].map(feature => ({ feature, action: "view", effect: "deny" })) };
assert.deepEqual((await staffSearch(db, denied, "Orchid", "all")).map(row => row.id).sort(), ["c-group", "m-group"]);
assert.deepEqual(await staffSearch(db, { ...(await actorFor(db, staff.token)), workspaceRules: [{ feature: "video", action: "view", effect: "deny" }] }, "Orchid", "meetings"), []);
const staffActor = await actorFor(db, staff.token);
await write("INSERT INTO staff_unit_memberships(org_id,employee_id,unit_id,created_by,created_at) VALUES(?,?,?,?,?)", org, peer.id, "visible-team", admin.id, now);
await write("INSERT INTO project_assignments(id,org_id,project_id,employee_id,assigned_by,assigned_at) VALUES('p-peer-assigned',?,?,?,?,?)", org, "p-visible", peer.id, admin.id, now);
assert.deepEqual((await staffDirectoryPeople(db, staffActor, "Orchid Team", 10)).map(row => row.id), [peer.id]);
assert.deepEqual((await staffDirectoryPeople(db, staffActor, "Orchid Assigned Project", 10)).map(row => row.id), [peer.id]);
assert.deepEqual(await staffDirectoryPeople(db, staffActor, "Orchid Private Project", 10), []);

const context = (...parts) => ({ params: Promise.resolve({ parts }) });
function workspaceRequest(path, actor, input) {
  const headers = { cookie: "walshken_session=" + actor.token };
  if (!input) return new Request(site + "/api/workspace/" + path, { headers });
  return new Request(site + "/api/workspace/" + path, {
    method: "POST", headers: { ...headers, origin: site, "content-type": "application/json" }, body: JSON.stringify(input),
  });
}
const profile = await workspaceGet(workspaceRequest("view/directory?employee=peer", staff), context("view", "directory"));
assert.equal(profile.status, 200);
const profileData = await profile.json();
assert.equal(profileData.rows[0].name, "Orchid Teammate");
assert.equal(profileData.rows[0].employee_no, null, "Coworker ID is restricted to delegated directory information");
assert.equal(profileData.directory.canMessage, true);
const picked = async (employee) => {
  const response = await workspacePost(workspaceRequest("messages/people", staff, { employee }), context("messages", "people"));
  assert.equal(response.status, 200);
  return (await response.json()).rows;
};
assert.deepEqual((await picked(peer.id)).map(row => row.id), [peer.id]);
assert.deepEqual(await picked(hidden.id), []);
assert.deepEqual(await picked(other.id), []);
await write(`INSERT INTO staff_action_permissions(id,org_id,principal_type,principal_id,scope_type,scope_id,action,effect,created_by,created_at)
  VALUES('deny-direct-in',?,'employee',?,'employee',?,'communication.direct','deny',?,?)`,org,peer.id,staff.id,admin.id,now);
assert.deepEqual(await picked(peer.id), [], "A target’s direct-message denial applies to exact recipient lookup");
const restricted = await workspaceGet(workspaceRequest("view/directory?employee=peer", staff), context("view", "directory"));
assert.equal((await restricted.json()).directory.canMessage, false);
await write("DELETE FROM staff_action_permissions WHERE id='deny-direct-in'");
for (const person of [peer, hidden]) {
  await write("INSERT INTO staff_avatars(employee_id,mime,content,updated_at) VALUES(?,'image/png',decode(?,'hex'),?)",
    person.id,"89504e470d0a1a0a",now);
}
const avatar = await workspaceGet(workspaceRequest("view/directory?photo=peer", staff), context("view", "directory"));
assert.equal(avatar.status, 200);
assert.equal(avatar.headers.get("cache-control"), "private, no-store");
assert.equal(Buffer.from(await avatar.arrayBuffer()).toString("hex"), "89504e470d0a1a0a");
assert.equal((await workspaceGet(workspaceRequest("view/directory?photo=hidden", staff), context("view", "directory"))).status, 404);
await write("INSERT INTO units(id,org_id,kind,name) VALUES('discovery-team',?,'Team','Browseable Team')",org);
await write(`INSERT INTO staff_team_lifecycle(org_id,team_id,visibility,updated_by,updated_at)
  VALUES(?,'discovery-team','Discoverable',?,?)`,org,admin.id,now);
assert.deepEqual((await search(staff, { query: "Browseable", scope: "teams" })).map(row => row.href),
  ["/staff/messages?discoverTeam=discovery-team"]);
assert.deepEqual(await staffDirectoryPeople(db, staffActor, "Browseable Team", 10), []);
await write("UPDATE staff_team_lifecycle SET archived_at=? WHERE team_id='discovery-team'",now);
assert.deepEqual(await search(staff, { query: "Browseable", scope: "teams" }), []);

await write("UPDATE messages SET document_id=? WHERE id='m-group'", "d-visible");
await message("m-filtered", "c-group", "Precise Filter Keyword", peer.id);
await message("m-filtered-other", "c-group", "Precise Filter Keyword", staff.id);
await message("m-filtered-denied", "c-private", "Precise Filter Keyword", outsider.id);
await write("INSERT INTO staff_chat_mentions(org_id,employee_id,conversation_id,message_id,created_at) VALUES(?,?,?,?,?)", org, staff.id, "c-group", "m-filtered", now);
const day = new Intl.DateTimeFormat("en-CA", { timeZone: staffActor.time_zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(now));
const before = new Intl.DateTimeFormat("en-CA", { timeZone: staffActor.time_zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() - 86_400_000));
assert.deepEqual((await search(staff, { query: "", sender: "Orchid Teammate", from: day, to: day, mentionsMe: true })).map(row => row.id), ["m-filtered"]);
assert.deepEqual(await search(staff, { query: "Precise Filter", to: before }), []);
assert.deepEqual((await search(staff, { query: "", scope: "groups", attachment: true })).map(row => row.id), ["m-group"]);
await message("m-second-attachment", "c-group", "Attachment visibility test", peer.id);
await write("INSERT INTO staff_chat_message_attachments(org_id,conversation_id,message_id,document_id,position) VALUES(?,?,?,?,2)", org, "c-group", "m-second-attachment", "d-visible");
assert.deepEqual((await search(staff, { query: "Attachment visibility", attachment: true })).map(row => row.id), ["m-second-attachment"]);
await write("UPDATE doc_entries SET revoked_at=? WHERE id='d-visible'", now);
assert.deepEqual(await search(staff, { query: "", scope: "groups", attachment: true }), []);
await write("UPDATE doc_entries SET revoked_at=NULL WHERE id='d-visible'");
await search(staff, { from: day, to: before, status: 400 });
await search(staff, { attachment: "true", status: 400 });
await search(staff, { page: 0, status: 400 });
for (let index = 0; index < 23; index++) {
  await message(`pagination-${String(index).padStart(2,"0")}`, "c-group", "Paging Fixture", peer.id);
}
const firstPage = await search(staff, { query: "Paging Fixture", scope: "groups", full: true });
const secondPage = await search(staff, { query: "Paging Fixture", scope: "groups", page: 2, full: true });
assert.equal(firstPage.results.length, 20);
assert.equal(firstPage.hasMore, true);
assert.equal(secondPage.results.length, 3);
assert.equal(secondPage.hasMore, false);
assert.ok(secondPage.results.every(row => !firstPage.results.some(seen => seen.id === row.id)));
assert.equal((await search(staff, { query: "Paging Fixture", full: true })).hasMore, true);
assert.equal((await search(staff, { query: "Paging Fixture", page: 2, full: true })).results.length, 8);

await write("DELETE FROM conversation_members WHERE conversation_id='c-group' AND employee_id=?", staff.id);
assert.deepEqual(await search(staff, { scope: "groups" }), []);
assert.deepEqual(await search(staff, { scope: "files" }), []);
await write("UPDATE project_assignments SET unassigned_at=?,unassigned_by=? WHERE id='p-assigned'", now, admin.id);
assert.deepEqual(await search(staff, { scope: "projects" }), []);
assert.deepEqual(await search(staff, { scope: "channels" }), []);
assert.deepEqual(await search(staff, { scope: "announcements" }), []);
process.env.WALSHKEN_REQUIRE_STAFF_MFA = "1";
await search(staff, { status: 403 });
console.log("PASS paginated staff search, sender/date/attachment/mentions filters, directory team/project discovery, private profile and chat links, and role/tenant/access boundaries");
