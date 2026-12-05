import assert from "node:assert/strict";
import {requireCaseFilePreviewTarget} from "../lib/walshken/case-file-preview-target.ts";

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
