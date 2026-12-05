import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { POST as callback } from "../app/api/client-reminders/run/route.ts";
import { GET, POST } from "../app/api/workspace/reminder-scheduler/route.ts";
import { reminderSchedulerContext, runAuthorizedReminders } from "../lib/walshken/reminder-scheduler.ts";
import { database, digest, now, one, run } from "../lib/walshken/server.ts";
import { buildCaseFileUpgrade } from "../ops/preview/build-case-file-upgrade.mjs";
import { buildPreviewSql } from "../ops/preview/build-client-preview.mjs";

assert.equal(process.env.NODE_ENV, "test");
assert.equal(process.env.DATABASE_URL, undefined);
const host = "walshken-qa-branch-fixture.vercel.app";
Object.assign(process.env, {
  VERCEL_ENV: "preview",
  VERCEL_BRANCH_URL: host,
  WALSHKEN_CASE_FILE_ENABLED: "1",
  WALSHKEN_CLIENT_PORTAL_ENABLED: "1",
  WALSHKEN_REQUIRE_STAFF_MFA: "1",
  WALSHKEN_INTEGRATION_KEY_V2: randomBytes(32).toString("base64"),
});
const pg = new PGlite();
await pg.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE ROLE walshken_production_app;");
await pg.exec(await buildPreviewSql("baseline"));
await pg.exec(await buildPreviewSql("feature"));
const upgrade = await buildCaseFileUpgrade();
await pg.transaction(tx => tx.exec(upgrade));
await pg.exec("SET ROLE walshken_client_qa_runtime; SET search_path TO walshken_client_qa,pg_catalog;");

function adapter(connection) {
  return {
    async query(statement, values) {
      const result = await connection.query(statement, values);
      return { rows: result.rows, count: result.affectedRows ?? 0 };
    },
    transaction(work) {
      return connection.transaction ? connection.transaction(tx => work(adapter(tx))) : work(adapter(connection));
    },
  };
}
globalThis.walshkenLocal = Promise.resolve(adapter(pg));
const { origin, target, id, title } = reminderSchedulerContext();
const db = database();
const apiKey = randomBytes(16).toString("hex"), bypass = randomBytes(16).toString("hex");
const wrongAccountKey = randomBytes(16).toString("hex");

async function employee(role, mfa = true) {
  const employee = randomUUID(), token = randomUUID() + randomUUID();
  const expires = new Date(Date.now() + 60 * 60_000).toISOString();
  await run(db, `INSERT INTO employees(id,org_id,employee_no,name,email,role,phone,time_zone)
    VALUES(?,'walshken',?,?,?,?,'123-555-0110','UTC')`, employee, employee, role, `${employee}@staff.test`, role);
  await run(db, "INSERT INTO sessions(id,employee_id,expires_at,agent) VALUES(?,?,?,'fixture')", await digest(token), employee, expires);
  if (mfa) await run(db, "INSERT INTO staff_mfa(employee_id,secret,setup_expires_at,confirmed_at) VALUES(?,'fixture',?,?)", employee, expires, now());
  return { employee, cookie: `walshken_session=${token}` };
}
const superAdmin = await employee("super_admin"), admin = await employee("admin"), unconfirmed = await employee("super_admin", false);

async function settings(status, account, body, requestOrigin = origin) {
  const response = await (body ? POST : GET)(new Request(origin + "/api/workspace/reminder-scheduler", {
    method: body ? "POST" : "GET",
    headers: { origin: requestOrigin, "content-type": "application/json", ...(account ? { cookie: account.cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  }));
  assert.equal(response.headers.get("cache-control"), "no-store");
  const result = await response.json();
  assert.equal(response.status, status, JSON.stringify(result));
  assert.doesNotMatch(JSON.stringify(result), new RegExp(`${apiKey}|${bypass}`));
  return result;
}

function callbackRequest(token, url = target) {
  return new Request(url, { method: "POST", headers: token ? { authorization: token } : {} });
}
async function call(status, token, url) {
  const response = await callback(callbackRequest(token, url));
  assert.equal(response.status, status, await response.text());
  assert.equal(response.headers.get("cache-control"), "no-store");
}

const productionJob = { jobId: 1, enabled: true, title: "Walshken production", url: "https://walshken.vercel.app/api/livekit/maintenance" };
const jobs = new Map([[productionJob.jobId, productionJob]]);
const calls = [];
const originalFetch = globalThis.fetch;
let unavailable = false;
globalThis.fetch = async (url, request) => {
  const parsed = new URL(url);
  assert.equal(parsed.origin, "https://api.cron-job.org");
  assert.equal(request.redirect, "error");
  assert.ok(request.signal instanceof AbortSignal);
  const authorization = request.headers.Authorization;
  const key = authorization === `Bearer ${apiKey}` ? apiKey : wrongAccountKey;
  assert.equal(authorization, `Bearer ${key}`);
  const { method, body } = request;
  const next = body ? JSON.parse(body).job : null;
  calls.push({ method, path: parsed.pathname });
  if (unavailable) return Response.json({}, { status: 503 });
  if (method === "GET") return Response.json({ jobs: key === apiKey ? [...jobs.values()] : [], someFailed: false });
  if (method === "PUT") {
    assert.equal(parsed.pathname, "/jobs");
    assert.equal(next.title, title);
    assert.equal(next.url, target);
    assert.equal(next.requestMethod, 1);
    assert.equal(next.saveResponses, false);
    assert.equal(next.extendedData.headers["x-vercel-protection-bypass"], bypass);
    assert.deepEqual(next.schedule.minutes, [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55]);
    jobs.set(2, { ...next, jobId: 2 });
    return Response.json({ jobId: 2 });
  }
  assert.equal(method, "PATCH");
  assert.equal(parsed.pathname, "/jobs/2");
  jobs.set(2, { ...jobs.get(2), ...next });
  return new Response(null, { status: 204 });
};

try {
  process.env.VERCEL_ENV = "production";
  await settings(404, superAdmin);
  await call(404);
  process.env.VERCEL_ENV = "preview";
  await settings(401, null);
  await settings(403, admin);
  await settings(403, unconfirmed);
  await settings(403, superAdmin, { action: "enable", apiKey }, "https://elsewhere.test");
  assert.equal((await settings(200, superAdmin)).enabled, false);
  await call(404, null, productionJob.url);
  await call(401);
  assert.equal(calls.length, 0);

  await settings(200, superAdmin, { action: "enable", apiKey, bypass });
  assert.equal((await settings(200, superAdmin)).enabled, true);
  const first = jobs.get(2).extendedData.headers.Authorization;
  const stored = await one(db, "SELECT configuration FROM integrations WHERE id=?", id);
  assert.doesNotMatch(stored.configuration, new RegExp(`${apiKey}|${bypass}|${first}`));
  assert.equal(jobs.size, 2);
  assert.deepEqual(jobs.get(1), productionJob);

  await settings(200, superAdmin, { action: "enable", apiKey, bypass });
  assert.equal(calls.filter(call => call.method === "PUT").length, 1);
  const token = jobs.get(2).extendedData.headers.Authorization;
  assert.notEqual(token, first);
  await call(401, first);
  await call(404, token, `https://another-branch.vercel.app${new URL(target).pathname}`);
  await settings(409, superAdmin, { action: "enable", apiKey: wrongAccountKey });

  const applicant = randomUUID(), caseId = randomUUID(), followup = randomUUID();
  await run(db, "INSERT INTO customers(id,name,email,password_hash,email_verified_at) VALUES(?,'Fixture applicant',?,'fixture',?)", applicant, `${applicant}@applicant.test`, now());
  await run(db, `INSERT INTO client_cases(id,org_id,customer_id,reference,title,service,country,assigned_employee_id,representative_name,created_at,updated_at)
    VALUES(?,'walshken',?,?,'Fixture case','Study permit','CA',?,'Case Desk',?,?)`, caseId, applicant, caseId, superAdmin.employee, now(), now());
  await run(db, `INSERT INTO client_case_followups(id,org_id,case_id,employee_id,created_by,title,due_at,reminder_at,time_zone)
    VALUES(?,'walshken',?,?,?,'Review file',?,?,'UTC')`, followup, caseId, superAdmin.employee, superAdmin.employee,
    new Date(Date.now() + 3_600_000).toISOString(), new Date(Date.now() - 60_000).toISOString());

  await assert.rejects(runAuthorizedReminders(callbackRequest(token), database, async () => {
    throw new Error("fixture worker failed");
  }), /fixture worker failed/);
  assert.ok((await settings(200, superAdmin)).lastFailure);
  await Promise.all([call(200, token), call(200, token)]);
  await call(200, token);
  assert.equal((await one(db, "SELECT count(*)::int AS count FROM client_case_followup_notices WHERE followup_id=? AND kind='Reminder'", followup)).count, 1);
  assert.equal((await one(db, "SELECT count(*)::int AS count FROM notifications WHERE employee_id=? AND title='Case follow-up reminder'", superAdmin.employee)).count, 1);
  assert.ok((await settings(200, superAdmin)).lastSuccess);

  unavailable = true;
  await settings(200, superAdmin, { action: "disable" });
  const disconnected = await settings(200, superAdmin);
  assert.equal(disconnected.enabled, false);
  assert.equal(disconnected.remoteStopPending, true);
  await call(401, token);
  unavailable = false;
  await settings(409, superAdmin, { action: "enable", apiKey: wrongAccountKey });
  await settings(200, superAdmin, { action: "disable" });
  assert.equal((await settings(200, superAdmin)).remoteStopPending, false);
  assert.equal(jobs.get(2).enabled, false);
  assert.deepEqual(jobs.get(1), productionJob);
} finally {
  globalThis.fetch = originalFetch;
  delete globalThis.walshkenLocal;
  await pg.close();
}

console.log("PASS Preview scheduler route isolation, administrator and MFA checks, provider registration and rotation, callback scope, reminder deduplication, heartbeat and revocation");
