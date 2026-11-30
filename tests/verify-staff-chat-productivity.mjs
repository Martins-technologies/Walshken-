import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const project = process.cwd(), fixture = mkdtempSync(join(tmpdir(), "walshken-chat-productivity-"));
mkdirSync(join(fixture, "supabase", "migrations"), { recursive: true });
symlinkSync(join(project, "drizzle"), join(fixture, "drizzle"), "dir");
for (const file of [
  "20261124192707_staff_readiness.sql",
  "20261125231710_staff_unit_memberships.sql",
  "20261125232141_communication_directory_governance.sql",
  "20261130200000_staff_chat_realtime.sql",
  "20261201020000_staff_chat_productivity.sql",
  "20261201112000_staff_chat_extras.sql",
  "20261201121000_staff_chat_message_importance.sql",
  "20261201124000_staff_chat_quiet_hours.sql",
]) copyFileSync(join(project, "supabase", "migrations", file), join(fixture, "supabase", "migrations", file));
process.chdir(fixture);
process.on("exit", () => rmSync(fixture, { recursive: true, force: true }));
delete process.env.DATABASE_URL;
Object.assign(process.env, { NODE_ENV: "test", WALSHKEN_STAFF_CHAT_EXTRAS_ENABLED: "1", WALSHKEN_STAFF_CHAT_REALTIME_ENABLED: "1",
  WALSHKEN_STAFF_CHAT_PRODUCTIVITY_ENABLED: "1", WALSHKEN_REQUIRE_STAFF_MFA: "0" });
const [{ database, digest, now }, workspace, shortcuts, { maintainStaffChatProductivity }] = await Promise.all([
  import("../lib/walshken/server.ts"),
  import("../app/api/workspace/[...parts]/route.ts"),
  import("../app/api/staff-chat-productivity/route.ts"),
  import("../lib/walshken/staff-chat-productivity.ts"),
]);
const db = database(), site = "https://isolated.walshken.test";
const run = (sql, ...args) => db.prepare(sql, args).run();
const one = (sql, ...args) => db.prepare(sql, args).first();
await run("INSERT INTO organizations(id,name,group_creation) VALUES('walshken','Test organization','All staff') ON CONFLICT DO NOTHING");
await run("INSERT INTO units(id,org_id,kind,name) VALUES('test-ops','walshken','Department','Test operation')");
async function staff(name) {
  const actor = { id: randomUUID(), token: randomUUID() + randomUUID(), name };
  await run("INSERT INTO employees(id,org_id,employee_no,name,email,role,department_id) VALUES(?,'walshken',?,?,?,'employee','test-ops')",
    actor.id, actor.id, name, actor.id + "@staff.invalid");
  await run("INSERT INTO sessions(id,employee_id,expires_at,agent) VALUES(?,?,?,'Isolated chat productivity acceptance')",
    await digest(actor.token), actor.id, new Date(Date.now() + 3_600_000).toISOString());
  return actor;
}
const sender = await staff("Sender"), follower = await staff("Follower"), duplicate = await staff("Follower"), outside = await staff("Outsider");
async function request(person, expected, path, data, origin = site) {
  const init = {
    method: data === undefined ? "GET" : "POST",
    headers: { Origin: origin, Cookie: `walshken_session=${person.token}`, "Content-Type": "application/json" },
    body: data === undefined ? undefined : JSON.stringify(data),
  };
  const context = { params: Promise.resolve({ parts: path.split("?")[0].split("/") }) };
  const api = path.startsWith("productivity") ? shortcuts : workspace;
  const url = path.startsWith("productivity") ? site + "/api/staff-chat-" + path : site + "/api/workspace/" + path;
  const response = await api[init.method](new Request(url, init), context);
  const result = await response.json();
  assert.equal(response.status, expected, `${path}: ${JSON.stringify(result)}`);
  return result;
}
const actions = (person, status, action, data) => request(person, status, "productivity", { action, ...data });
const views = (person, name) => request(person, 200, "productivity?view=" + name);
const unread = person => views(person, "unread").then(result => result.items);
const send = (person, params) => request(person, 201, "messages/send", { requestId: randomUUID(), ...params });

const { id: target } = await request(sender, 201, "messages/create", { kind: "Group", title: "Productivity acceptance", members: [follower.id, duplicate.id] });
const initial = await send(sender, { conversation: target, body: "Hello @Follower", mentions: [follower.id] });
assert.equal((await views(follower, "mentions")).items[0].message, initial.id);
assert.equal((await views(duplicate, "mentions")).items.length, 0, "matching display name does not generate a mention");
assert.equal((await views(outside, "mentions")).items.length, 0);
assert.equal((await unread(follower))[0].message, initial.id);
await request(follower, 200, "messages/read", { conversation: target, through: initial.id });
assert.equal((await unread(follower)).length, 0);
await actions(follower, 200, "mark-unread", { conversation: target, message: initial.id });
assert.equal((await unread(follower)).length, 1);
const conversationList = await request(follower, 200, "view/messages");
assert.equal(conversationList.productivityEnabled, true);
assert.equal(conversationList.rows[0].unread, 1);
assert((await one("SELECT read_at FROM staff_chat_message_receipts WHERE message_id=? AND employee_id=?", initial.id, follower.id)).read_at);
await actions(follower, 200, "clear-unread", { conversation: target });
assert.equal((await unread(follower)).length, 0);

await actions(outside, 404, "save", { conversation: target, message: initial.id, enabled: true });
await actions(follower, 200, "save", { conversation: target, message: initial.id, enabled: true });
await actions(follower, 200, "follow", { conversation: target, message: initial.id, enabled: true });
assert.equal((await views(follower, "saved")).items[0].message, initial.id);
assert.equal((await views(follower, "followed")).items[0].follow, true);
assert.equal((await views(sender, "saved")).items.length, 0);
const view = await request(follower, 200, "conversation/" + target);
assert.equal(view.rows[0].chat_saved, true);
assert.equal(view.rows[0].chat_following, true);
await actions(follower, 200, "preferences", { messages: false, mentions: true, replies: true, announcements: false });
await send(sender, { conversation: target, body: "Ordinary muted by category" });
assert.equal(await one("SELECT id FROM notifications WHERE employee_id=? AND title='New message'", follower.id), null);
const important = await send(sender, { conversation: target, body: "Important ordinary message", priority: true });
assert.equal((await one("SELECT priority FROM staff_chat_message_metadata WHERE message_id=?", important.id)).priority, true);
assert.equal(await one("SELECT id FROM notifications WHERE employee_id=? AND href LIKE ?", follower.id, "%" + important.id), null);
await send(duplicate, { conversation: target, body: "A thread reply", thread: initial.id });
assert.match((await one("SELECT href FROM notifications WHERE employee_id=? AND title='New reply'", follower.id)).href, /message=/);
await actions(follower, 200, "follow", { conversation: target, message: initial.id, enabled: false });
assert.equal((await views(follower, "followed")).items.length, 0);
const quietPreference = { messages: false, mentions: true, replies: true, announcements: false, quietStart: "21:30", quietEnd: "07:15" };
assert.equal((await actions(follower, 200, "preferences", quietPreference)).preferences.quietStart, "21:30");
await actions(follower, 400, "preferences", { ...quietPreference, quietStart: "25:00" });
await actions(follower, 400, "preferences", { ...quietPreference, quietEnd: "21:30" });
const { staffChatBrowserAlertsQuiet } = await import("../lib/walshken/staff-chat-productivity-events.ts");
const quietActor = { id: follower.id, org_id: "walshken", time_zone: "America/Edmonton" };
const messageLink = "/staff/messages?conversation=" + target;
assert.equal(await staffChatBrowserAlertsQuiet(db, quietActor, messageLink, new Date("2026-12-01T05:00:00Z")), true);
assert.equal(await staffChatBrowserAlertsQuiet(db, quietActor, messageLink, new Date("2026-12-01T13:00:00Z")), true);
assert.equal(await staffChatBrowserAlertsQuiet(db, quietActor, messageLink, new Date("2026-12-01T14:15:00Z")), false);
assert.equal(await staffChatBrowserAlertsQuiet(db, quietActor, "/staff/tasks", new Date("2026-12-01T13:00:00Z")), false);

const later = new Date(Date.now() + 3_600_000).toISOString();
const shortly = new Date(Date.now() - 60_000).toISOString();
await actions(follower, 200, "remind", { conversation: target, message: initial.id, dueAt: later });
await run("UPDATE staff_chat_user_messages SET remind_at=? WHERE message_id=? AND employee_id=?", shortly, initial.id, follower.id);
const stored = await actions(sender, 201, "schedule", { conversation: target, body: "Send later once.", dueAt: later, documents: [] });
const item = (await views(sender, "later")).items.find(row => row.id === "schedule:" + stored.id);
assert.equal(item.draft_body, "Send later once.");
assert.equal((await views(duplicate, "later")).items.length, 0);
await actions(duplicate, 404, "cancel", { id: stored.id });
await actions(sender, 200, "reschedule", { id: stored.id, dueAt: later, body: "Updated scheduled send." });
await actions(sender, 400, "schedule", { conversation: target, body: "Can’t send a queued attachment.", dueAt: later, documents: ["fake"] });
await run("UPDATE staff_chat_scheduled SET due_at=? WHERE id=?", shortly, stored.id);
assert.deepEqual(await maintainStaffChatProductivity(db, "walshken"), { reminders: 1, scheduled: 1 });
assert.deepEqual(await maintainStaffChatProductivity(db, "walshken"), { reminders: 0, scheduled: 0 });
assert.equal((await one("SELECT count(*)::int AS n FROM messages WHERE conversation_id=? AND body='Updated scheduled send.'", target)).n, 1);
assert.equal((await one("SELECT state FROM staff_chat_scheduled WHERE id=?", stored.id)).state, "Sent");
assert.equal((await one("SELECT count(*)::int AS n FROM notifications WHERE employee_id=? AND title='Message reminder'", follower.id)).n, 1);
const cancelled = await actions(sender, 201, "schedule", { conversation: target, body: "Cancelled scheduled send.", dueAt: later });
await actions(sender, 200, "cancel", { id: cancelled.id });
assert.equal((await one("SELECT state FROM staff_chat_scheduled WHERE id=?", cancelled.id)).state, "Cancelled");
const blocked = await actions(sender, 201, "schedule", { conversation: target, body: "Suspended sender must not send.", dueAt: later });
await run("UPDATE staff_chat_scheduled SET due_at=? WHERE id=?", shortly, blocked.id);
await run("UPDATE employees SET status='Suspended' WHERE id=?", sender.id);
assert.deepEqual(await maintainStaffChatProductivity(db, "walshken"), { reminders: 0, scheduled: 1 });
assert.equal((await one("SELECT state FROM staff_chat_scheduled WHERE id=?", blocked.id)).state, "Failed");
assert.equal(await one("SELECT id FROM messages WHERE conversation_id=? AND body='Suspended sender must not send.'",target), null);
await request(follower, 403, "productivity", { action: "clear-unread", conversation: target }, "https://foreign.invalid");
await run("DELETE FROM conversation_members WHERE conversation_id=? AND employee_id=?", target, follower.id);
assert.equal((await views(follower, "saved")).items.length, 0);
assert.equal((await views(follower, "mentions")).items.length, 0);
console.log("PASS personal unread isolation, saved messages, exact mentions, followed reply delivery, preferences, reminders, scheduled send/edit/cancel, receiver and sender revocation.");
