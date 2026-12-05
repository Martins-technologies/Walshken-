import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {requireCaseFilePreviewTarget} from "../lib/walshken/case-file-preview-target.ts";
import { workspaceDatabase } from "../lib/walshken/database.ts";

const schema = "walshken_client_qa";
const branch = "aaaaaaaaaaaaaaaaaaaa";
const login = `${schema}_runtime`;
const pool = `postgresql://${login}.${branch}:fixture@aws-0-us-west-2.pooler.supabase.com:5432/postgres?sslmode=verify-full`;
const direct = `postgresql://${login}:fixture@db.${branch}.supabase.co:5432/postgres?sslmode=verify-full`;
assert.doesNotThrow(() => requireCaseFilePreviewTarget(pool,schema,branch));
assert.doesNotThrow(() => requireCaseFilePreviewTarget(direct,schema,branch));
for (const [url, expectedSchema, expectedBranch] of [
  [pool,schema,undefined],
  [pool,schema,"bbbbbbbbbbbbbbbbbbbb"],
  [pool,"public",branch],
  [pool.replaceAll(branch,"ssggjxyexwkshtcypsaq"),schema,"ssggjxyexwkshtcypsaq"],
  [pool.replace(".supabase.com",".fixture.test"),schema,branch],
  [pool+"&host=fixture.test",schema,branch],
  [pool.replace("/postgres","/other"),schema,branch],
  ["invalid",schema,branch],
]) assert.throws(() => requireCaseFilePreviewTarget(url,expectedSchema,expectedBranch),{code:"CASE_FILE_PREVIEW_TARGET_MISMATCH"});
console.log("PASS verified Preview database target rejects production, unpinned, mis-scoped and mismatched database URLs");

const pausedEnv = {
  VERCEL_ENV: "preview",
  WALSHKEN_CASE_FILE_ENABLED: "1",
  WALSHKEN_CLIENT_PREVIEW_SCHEMA: schema,
  WALSHKEN_PREVIEW_DATABASE_PAUSED: "1",
  WALSHKEN_VERIFY_SERVER_INTEGRATIONS: "read-only",
  DATABASE_URL: "postgresql://fixture:fixture@preview-paused.invalid:5432/postgres",
};
Object.assign(process.env, pausedEnv);
assert.equal(workspaceDatabase(), null, "Paused Preview must skip even a configured PostgreSQL target");
delete process.env.DATABASE_URL;
assert.equal(workspaceDatabase(), null, "Paused Preview must skip the local test database as well");
process.env.DATABASE_URL = pausedEnv.DATABASE_URL;
process.env.VERCEL_ENV = "production";
assert.ok(workspaceDatabase(), "The Preview setting must not disable a production connection");

const verifyDeployment = (env) => spawnSync(process.execPath, ["--import", "tsx", "scripts/verify-deployment-providers.mjs"], {
  encoding: "utf8", env: { ...process.env, ...env }, timeout: 15_000,
});
const pausedBuild = verifyDeployment(pausedEnv);
assert.equal(pausedBuild.status, 0, pausedBuild.stderr);
assert.match(pausedBuild.stdout, /database and provider access paused/);
const connectedBuild = verifyDeployment({ ...pausedEnv, WALSHKEN_PREVIEW_DATABASE_PAUSED: "0" });
assert.equal(connectedBuild.status, 1, connectedBuild.stderr);
assert.match(connectedBuild.stderr, /CASE_FILE_PREVIEW_TARGET_MISMATCH/);
console.log("PASS paused Preview builds without database or provider access and a connected Preview still requires the verified Supabase branch");
