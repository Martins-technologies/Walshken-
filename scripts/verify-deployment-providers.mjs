import { previewDatabasePaused } from "../lib/walshken/preview-database.ts";

const databasePaused = previewDatabasePaused();
if (databasePaused) console.log("Building Preview with database and provider access paused.");

if (!databasePaused && process.env.VERCEL_ENV === "preview" && process.env.WALSHKEN_CASE_FILE_ENABLED === "1") {
  const schema = process.env.WALSHKEN_CLIENT_PREVIEW_SCHEMA;
  if (!process.env.DATABASE_URL || !schema) throw new Error("Case file Preview is missing its database configuration.");
  try {
    const { database } = await import("../lib/walshken/server.ts");
    const scope = await database().prepare(`SELECT current_schema() AS schema_name, current_user AS login_name,
      to_regclass('client_case_filings') IS NOT NULL AS case_file_installed,
      NOT has_schema_privilege(current_user,current_schema(),'CREATE') AS restricted_login,
      NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_class relation
        JOIN pg_catalog.pg_namespace namespace ON namespace.oid=relation.relnamespace
        WHERE namespace.nspname IN ('public','auth','storage','net','cron','vault','walshken_private','walshken_role_qa')
          AND relation.relkind IN ('r','p','v','m','f')
          AND (has_table_privilege(current_user,relation.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
            OR has_any_column_privilege(current_user,relation.oid,'SELECT,INSERT,UPDATE,REFERENCES'))
      ) AS isolated_grants`, []).first();
    if (scope?.schema_name !== schema || scope.login_name !== schema + "_runtime"
      || !scope.case_file_installed || !scope.restricted_login
      || !scope.isolated_grants) throw Object.assign(new Error(), { code: "CASE_FILE_SCOPE_MISMATCH" });
    console.log("PASS case file Preview database isolation and schema");
  } catch (error) {
    const code = typeof error?.code === "string" && /^[A-Z0-9_]{3,40}$/.test(error.code) ? error.code : "DATABASE_CONNECTION";
    const reason = /^Tenant or user not found/i.test(error?.message ?? "") ? "POOLER_TENANT_UNAVAILABLE"
      : /^Client Portal Preview is missing an isolated database connection/.test(error?.message ?? "") ? "CASE_FILE_LOGIN_MISMATCH" : code;
    throw new Error(`Case file Preview could not verify its isolated database and migrations (${reason}).`);
  }
}

// Opt-in deployment preflight. Resolve the same saved settings and document
// bucket as the running application. Never print credentials or provider errors.
const verification = databasePaused ? undefined : process.env.WALSHKEN_VERIFY_SERVER_INTEGRATIONS;
if (verification === '1' || verification === 'read-only') {
  const { liveKitSettings, recordingStorage, verifyLiveKitConnection, verifyPrivateStorageAccess, verifyRecordingStorage } = await import('../lib/walshken/livekit.ts');
  let providers;
  try {
    if (process.env.DATABASE_URL) {
      const { database } = await import('../lib/walshken/server.ts');
      const { documentStorage } = await import('../lib/walshken/document-storage.ts');
      const db = database();
      const [calling, recordings, documents] = await Promise.all([
        liveKitSettings(db), recordingStorage(db), documentStorage(db),
      ]);
      providers = { livekit: calling, 'recording-storage': recordings, 'document-storage': documents };
    } else {
      const settings = JSON.parse(process.env.WALSHKEN_SERVER_INTEGRATIONS ?? '{}');
      providers = { ...settings, 'document-storage': settings['document-storage-review'] };
    }
  } catch { throw new Error('Deployment provider settings could not be loaded securely.'); }
  for (const key of ['livekit', 'recording-storage', 'document-storage']) {
    if (!providers[key]) throw new Error(`Required deployment provider is missing: ${key}`);
    try {
      if (key === 'livekit') await verifyLiveKitConnection(providers[key]);
      else if (verification === 'read-only') await verifyPrivateStorageAccess(providers[key]);
      else await verifyRecordingStorage(providers[key]);
    } catch {
      throw new Error(`Deployment provider authentication or private-storage verification failed: ${key}`);
    }
    console.log(`PASS deployment provider: ${key}`);
  }
}
