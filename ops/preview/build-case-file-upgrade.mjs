import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildPreviewSql } from "./build-client-preview.mjs";

const schema = "walshken_client_qa";
const runtime = "walshken_client_qa_runtime";
const ledger = `${schema}.client_preview_migration_ledger`;
const migrationDirectory = new URL("../../supabase/migrations/", import.meta.url);
const restrictedRoles = ["anon", "authenticated", "service_role", "walshken_preview_app",
  "walshken_production_app", "walshken_review_app", "walshken_role_qa_runtime"];
const productionSchemas = ["public", "auth", "storage", "net", "cron", "vault", "walshken_private", "walshken_role_qa"];
const privateTables = {
  client_case_team_members: ["ended_at", "ended_by"],
  client_case_filings: [],
  client_case_filing_documents: [],
  client_case_closures: [],
  client_case_workflow_settings: ["configuration", "updated_by", "updated_at", "revision"],
  client_case_document_templates: ["title", "instructions", "expected_category", "due_days", "enabled", "revision", "updated_by", "updated_at"],
  client_document_review_notes: [],
  client_manual_payments: [],
  client_manual_payment_reversals: [],
  client_case_followups: ["employee_id", "title", "description", "instructions", "kind", "priority", "status", "due_at", "reminder_at", "time_zone",
    "revision", "schedule_version", "updated_at", "completed_at"],
  client_case_followup_events: [],
  client_case_followup_notices: [],
  client_case_followup_config: ["task_types", "priorities", "updated_by", "updated_at", "revision"],
  client_case_inquiries: [],
};
const updateColumns = {
  client_cases: ["service_id", "application_type", "priority"],
  customers: ["case_intake_pending_at"],
  client_documents: ["review_stage", "applicant_review_comment"],
};
const functions = ["client_manual_paid_total(text,text)"];
const literals = values => values.map(value => "'" + value.replaceAll("'", "''") + "'").join(",");

async function collectMigrations() {
  const names = (await readdir(migrationDirectory)).filter(name => /^20261205090[0-4]\d{2}_[a-z0-9_]+\.sql$/.test(name)).sort();
  const forbiddenQualifiers = new RegExp(`\\b(?:${productionSchemas.join("|")})\\b"?\\s*\\.`, "i");
  const migrations = await Promise.all(names.map(async name => {
    const sql = await readFile(new URL(name, migrationDirectory), "utf8");
    const code = sql.replace(/^\s*--.*$/gm, "");
    if (forbiddenQualifiers.test(code) || /^\s*\\/m.test(code)
      || /\b(?:CREATE|ALTER|DROP)\s+(?:SCHEMA|EXTENSION|ROLE|USER|DATABASE)\b/i.test(code)
      || /\b(?:DROP\s+(?:TABLE|COLUMN)|TRUNCATE)\b/i.test(code)
      || /^\s*(?:BEGIN|COMMIT|ROLLBACK)\s*;\s*$/mi.test(code)) {
      throw new Error("SQL leaves the approved case upgrade scope in " + name);
    }
    return { name, sql, tables: Array.from(code.matchAll(/\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-z0-9_]+)\s*\(/gi), match => match[1]) };
  }));
  for (let group = 0; group <= 4; group++) {
    if (!names.some(name => name.startsWith(`20261205090${group}`))) throw new Error("Missing case upgrade migration group " + group);
  }
  assert.deepEqual(migrations.flatMap(migration => migration.tables).sort(), Object.keys(privateTables).sort(),
    "Every new case table must have reviewed runtime grants.");
  return migrations;
}

const assertIsolation = `
  IF current_schema() <> '${schema}' OR to_regclass('${ledger}') IS NULL
    OR to_regclass('${schema}.client_cases') IS NULL
    OR to_regclass('${schema}.client_case_milestones') IS NULL
    OR NOT EXISTS (SELECT 1 FROM ${schema}.organizations WHERE id = 'walshken') THEN
    RAISE EXCEPTION 'The existing Walshken Client QA schema is required';
  END IF;
  SELECT oid INTO runtime_id FROM pg_catalog.pg_roles WHERE rolname='${runtime}' AND
    NOT (rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication);
  IF runtime_id IS NULL OR EXISTS (SELECT FROM pg_catalog.pg_auth_members WHERE member=runtime_id)
    OR NOT has_schema_privilege(runtime_id,'${schema}','USAGE')
    OR has_schema_privilege(runtime_id,'${schema}','CREATE')
    OR NOT has_table_privilege(runtime_id,'${schema}.client_cases','SELECT')
    OR EXISTS (SELECT FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname IN (${literals(productionSchemas)}) AND c.relkind IN ('r','p','v','m','f')
        AND (has_table_privilege(runtime_id,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
          OR has_any_column_privilege(runtime_id,c.oid,'SELECT,INSERT,UPDATE,REFERENCES'))) THEN
    RAISE EXCEPTION 'The existing Client QA login is missing or has unsafe privileges';
  END IF;
`;

function setup(migrations) {
  return `
SET LOCAL search_path TO ${schema},pg_catalog;
SET LOCAL lock_timeout TO '3s';
SET LOCAL statement_timeout TO '50s';
DO $case_upgrade_preflight$
DECLARE runtime_id oid;
BEGIN
${assertIsolation}
  LOCK TABLE ${ledger} IN EXCLUSIVE MODE;
  IF NOT EXISTS (SELECT FROM ${ledger} WHERE name='20261128105000_client_preferences_and_mfa.sql') THEN
    RAISE EXCEPTION 'The Client Portal Phase 02 migrations are required';
  END IF;
  IF EXISTS (SELECT FROM ${ledger} WHERE name IN (${literals(migrations.map(item => item.name))})) THEN
    RAISE EXCEPTION 'A Case File migration is already recorded; inspect the ledger before applying this bundle';
  END IF;
END;
$case_upgrade_preflight$;
`;
}

function grantUpdates(columns) {
  return columns.length ? `UPDATE (${columns.join(", ")})` : "";
}

function runtimeGrants() {
  const tables = Object.entries(privateTables).map(([name, columns]) =>
    `('${name}', 'SELECT, INSERT${columns.length ? ", " + grantUpdates(columns) : ""}')`).join(",\n    ");
  return `
DO $case_upgrade_runtime$
DECLARE
  runtime_id oid;
  target record;
  relation_id oid;
  outside_role record;
BEGIN
${assertIsolation}
  FOR target IN SELECT * FROM (VALUES
    ${tables}
  ) AS privileges(relation_name,access) LOOP
    SELECT c.oid INTO relation_id FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='${schema}' AND c.relname=target.relation_name AND c.relkind='r' AND c.relrowsecurity
      AND NOT pg_has_role(runtime_id,c.relowner,'MEMBER');
    IF relation_id IS NULL OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policy p WHERE p.polrelid=relation_id AND NOT p.polpermissive) THEN
      RAISE EXCEPTION 'Missing or unsafe Client QA case table: %',target.relation_name;
    END IF;
    EXECUTE format('REVOKE ALL ON TABLE ${schema}.%I FROM PUBLIC,%I',target.relation_name,'${runtime}');
    FOR outside_role IN SELECT oid,rolname FROM pg_catalog.pg_roles WHERE rolname IN (${literals(restrictedRoles)}) LOOP
      EXECUTE format('REVOKE ALL ON TABLE ${schema}.%I FROM %I',target.relation_name,outside_role.rolname);
      IF has_schema_privilege(outside_role.oid,'${schema}','USAGE')
        OR has_table_privilege(outside_role.oid,relation_id,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
        OR has_any_column_privilege(outside_role.oid,relation_id,'SELECT,INSERT,UPDATE,REFERENCES') THEN
        RAISE EXCEPTION 'Unexpected role % can access new Client QA table %',outside_role.rolname,target.relation_name;
      END IF;
    END LOOP;
    EXECUTE format('CREATE POLICY client_qa_case_file_runtime ON ${schema}.%I FOR ALL TO %I USING (org_id=%L) WITH CHECK (org_id=%L)',
      target.relation_name,'${runtime}','walshken','walshken');
    EXECUTE format('GRANT %s ON TABLE ${schema}.%I TO %I',target.access,target.relation_name,'${runtime}');
  END LOOP;
END;
$case_upgrade_runtime$;

${Object.entries(updateColumns).map(([name, columns]) =>
    `GRANT ${grantUpdates(columns)} ON TABLE ${schema}.${name} TO ${runtime};`).join("\n")}
${functions.map(signature => `GRANT EXECUTE ON FUNCTION ${schema}.${signature} TO ${runtime};`).join("\n")}
`;
}

// The caller is responsible for executing the entire result in one transaction.
// Supabase apply_migration wraps the supplied SQL itself.
export async function buildCaseFileUpgrade() {
  const migrations = await collectMigrations();
  return ["-- Existing Walshken Client QA schema only.", setup(migrations),
    ...migrations.map(({ name, sql }) => `-- ${name}\n${sql}\nINSERT INTO ${ledger} (name) VALUES ('${name}');`),
    runtimeGrants()].join("\n\n") + "\n";
}

async function verify() {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();

  try {
    await db.exec(`${restrictedRoles.map(role => `CREATE ROLE ${role};`).join("\n")}
CREATE TABLE public.client_cases (id text PRIMARY KEY);
INSERT INTO public.client_cases VALUES ('production-sentinel');
GRANT SELECT ON public.client_cases TO walshken_production_app;
CREATE SCHEMA storage;
CREATE TABLE storage.objects (id text PRIMARY KEY);
INSERT INTO storage.objects VALUES ('private-sentinel');`);
    await db.exec(await buildPreviewSql("baseline"));
    await db.exec(await buildPreviewSql("feature"));
    const migration = await buildCaseFileUpgrade();
    await db.transaction(tx => tx.exec(migration));
    const { rows: [{ count, protected: isProtected }] } = await db.query(`
SELECT count(*)::int AS count, bool_and(c.relrowsecurity
  AND has_table_privilege('${runtime}',c.oid,'SELECT')
  AND has_table_privilege('${runtime}',c.oid,'INSERT')
  AND NOT has_table_privilege('${runtime}',c.oid,'DELETE, TRUNCATE')
  AND NOT has_table_privilege('anon',c.oid,'SELECT, INSERT, UPDATE, DELETE')
  AND NOT has_table_privilege('authenticated',c.oid,'SELECT, INSERT, UPDATE, DELETE')
  AND NOT has_table_privilege('walshken_production_app',c.oid,'SELECT, INSERT, UPDATE, DELETE')) AS protected
FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname='${schema}' AND c.relname IN (${literals(Object.keys(privateTables))});`);
    assert.equal(count, Object.keys(privateTables).length);
    assert(isProtected, "New records must only be accessible to the scoped runtime role.");
    await assert.rejects(db.transaction(tx => tx.exec(migration)), /already recorded/);
    await db.exec(`SET ROLE ${runtime}; SET search_path TO ${schema},pg_catalog;`);
    await assert.rejects(db.query("SELECT id FROM public.client_cases"), /permission denied/);
    await assert.rejects(db.query("SELECT id FROM storage.objects"), /permission denied/);
    await db.exec(`
INSERT INTO employees (id,org_id,employee_no,name,email,role)
  VALUES ('staff-a','walshken','QA-A','Fixture Caseworker','worker@example.test','employee');
INSERT INTO customers (id,name,email,password_hash) VALUES
  ('client-a','Fixture Client A','a@example.test','not-a-login'),
  ('client-b','Fixture Client B','b@example.test','not-a-login');
INSERT INTO client_cases (id,org_id,customer_id,reference,title,service,country,created_at,updated_at) VALUES
  ('case-a','walshken','client-a','QA-A','Fixture Case A','Consultation','CA','2026-11-27','2026-11-27'),
  ('case-b','walshken','client-b','QA-B','Fixture Case B','Consultation','CA','2026-11-27','2026-11-27');
INSERT INTO client_case_followups (id,org_id,case_id,employee_id,created_by,title,due_at,time_zone)
  VALUES ('task-a','walshken','case-a','staff-a','staff-a','Private follow-up','2026-12-15T18:00Z','UTC');
INSERT INTO client_case_events (id,org_id,case_id,employee_id,event,created_at)
  VALUES ('event-a','walshken','case-a','staff-a','Private audit','2026-12-03');`);
    assert.deepEqual((await db.query("SELECT id FROM client_case_followups ORDER BY id")).rows, [{ id: "task-a" }]);
    await db.transaction(async tx => {
      await tx.exec("SELECT set_config('walshken.client_customer_id','client-a',true);");
      assert.deepEqual((await tx.query("SELECT id FROM client_cases ORDER BY id")).rows, [{ id: "case-a" }]);
      assert.deepEqual((await tx.query("SELECT id FROM client_case_followups")).rows, []);
      assert.deepEqual((await tx.query("SELECT id FROM client_case_events WHERE id='event-a'")).rows, []);
    });
    await db.exec("RESET ROLE;");
    assert.deepEqual((await db.query("SELECT id FROM public.client_cases UNION ALL SELECT id FROM storage.objects")).rows,
      [{ id: "production-sentinel" }, { id: "private-sentinel" }]);
    console.log(`PASS Client QA upgrade protects ${count} new tables, denies cross-client and private audit reads, retains live records, and rejects duplicate bundles.`);
  } finally {
    await db.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const mode = process.argv[2];
  if (mode === "verify") await verify();
  else if (mode === "sql") process.stdout.write(await buildCaseFileUpgrade());
  else {
    console.error("Usage: node ops/preview/build-case-file-upgrade.mjs sql|verify");
    process.exitCode = 2;
  }
}
