import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repository = fileURLToPath(new URL("../../", import.meta.url));
const migrations = [
  "20261205090001_client_case_file.sql",
  "20261205090002_client_case_lifecycle.sql",
  "20261205090100_client_case_document_workflows.sql",
  "20261205090200_client_manual_payments.sql",
  "20261205090300_client_case_followups.sql",
  "20261205090400_client_case_file_timeline.sql",
  "20261205090401_client_case_inquiries.sql",
  "20261205090500_client_case_file_production_access.sql",
];
const tables = [
  "client_case_team_members", "client_case_filings", "client_case_filing_documents", "client_case_closures",
  "client_case_workflow_settings", "client_case_document_templates", "client_document_review_notes",
  "client_manual_payments", "client_manual_payment_reversals", "client_case_followups", "client_case_followup_events",
  "client_case_followup_notices", "client_case_followup_config", "client_case_inquiries",
];
const runtime = "walshken_production_app";
const outsideRoles = ["anon", "authenticated", "service_role", "walshken_preview_app", "walshken_review_app",
  "walshken_role_qa_runtime", "walshken_client_qa_runtime"];
const sqlNames = names => names.map(name => "'" + name + "'").join(",");

const preflight = `
SET LOCAL search_path TO public,pg_catalog;
SET LOCAL lock_timeout TO '3s';
SET LOCAL statement_timeout TO '50s';
DO $production_case_file_preflight$
DECLARE production_role oid;
BEGIN
  IF NOT pg_try_advisory_xact_lock(2007297805,20261205) THEN
    RAISE EXCEPTION 'Another production Casework migration is running';
  END IF;
  SELECT oid INTO production_role FROM pg_catalog.pg_roles WHERE rolname='${runtime}' AND rolcanlogin
    AND NOT (rolsuper OR rolbypassrls OR rolcreaterole OR rolreplication OR rolcreatedb);
  IF current_schema()<>'public' OR production_role IS NULL
    OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policy WHERE polrelid=to_regclass('public.client_cases')
      AND polname='client_production_runtime' AND production_role=ANY(polroles))
    OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_policy WHERE polrelid=to_regclass('public.client_case_milestones')
      AND polname='client_production_runtime' AND production_role=ANY(polroles)) THEN
    RAISE EXCEPTION 'Production Client Portal phase one and two are required';
  END IF;
  IF EXISTS (SELECT relation_name FROM unnest(ARRAY[${sqlNames(tables)}]) AS target(relation_name)
      WHERE to_regclass('public.'||target.relation_name) IS NOT NULL)
    OR EXISTS (SELECT 1 FROM pg_catalog.pg_attribute
      WHERE attrelid=to_regclass('public.customers') AND attname='case_intake_pending_at' AND NOT attisdropped)
    OR to_regprocedure('public.client_manual_paid_total(text,text)') IS NOT NULL THEN
    RAISE EXCEPTION 'Casework tables, columns or functions already exist; inspect the live schema and migration ledger';
  END IF;
END;
$production_case_file_preflight$;
`;

const postflight = `
DO $production_case_file_postflight$
DECLARE relation_name text;
BEGIN
  FOREACH relation_name IN ARRAY ARRAY[${sqlNames(tables)}] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class c
        JOIN pg_catalog.pg_policy p ON p.polrelid=c.oid
        WHERE c.oid=to_regclass('public.'||relation_name) AND c.relrowsecurity
          AND p.polname='case_file_production_runtime'
          AND (SELECT oid FROM pg_catalog.pg_roles WHERE rolname='${runtime}')=ANY(p.polroles)) THEN
      RAISE EXCEPTION 'Production Casework relation is missing runtime protection: %',relation_name;
    END IF;
  END LOOP;
  IF NOT has_function_privilege('${runtime}','public.client_manual_paid_total(text,text)','EXECUTE')
    OR NOT has_column_privilege('${runtime}','public.client_cases','priority','UPDATE')
    OR NOT has_column_privilege('${runtime}','public.client_documents','review_stage','UPDATE')
    OR NOT has_column_privilege('${runtime}','public.customers','case_intake_pending_at','UPDATE') THEN
    RAISE EXCEPTION 'Production Casework runtime grants are incomplete';
  END IF;
END;
$production_case_file_postflight$;
`;

// Apply the entire result in one transaction. Supabase apply_migration
// manages that transaction and records a single release in its ledger.
export async function buildCaseFileRelease(root = repository) {
  const migrationsPath = join(root, "supabase", "migrations");
  const contents = await Promise.all(migrations.map(name => readFile(join(migrationsPath, name), "utf8")));
  const newTables = contents.flatMap(sql => Array.from(sql.matchAll(/^CREATE TABLE ([a-z0-9_]+)/gm), match => match[1]));
  assert.deepEqual(newTables.sort(), [...tables].sort(), "The production database permissions must cover exactly the new Casework tables.");
  const bodies = contents.map((sql, index) => `-- ${migrations[index]}\n${sql}`);
  return ["-- Original Walshken production database only.", preflight, ...bodies, postflight].join("\n\n");
}

async function verify(root = repository) {
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite();
  const migrationPath = join(root, "supabase", "migrations");
  const baselineGrant = "20261129080000_client_portal_production_access.sql";
  try {
    await db.exec("CREATE SCHEMA storage; " + outsideRoles.filter(role => role !== "walshken_preview_app")
      .map(role => `CREATE ROLE ${role};`).join("\n"));
    for (const name of (await readdir(join(root, "drizzle"))).filter(name => /^000[0-9].*\.sql$/.test(name)).sort()) {
      await db.exec((await readFile(join(root, "drizzle", name), "utf8")).replaceAll("--> statement-breakpoint",""));
    }
    await db.exec("INSERT INTO organizations(id,name,time_zone) VALUES('walshken','Walshken','UTC'),('other-org','Other','UTC') ON CONFLICT DO NOTHING");
    for (const name of (await readdir(migrationPath)).filter(name => name.endsWith(".sql")
      && name < migrations[0] && name !== "20261123181740_staff_e_to_i_production.sql" && name !== baselineGrant).sort()) {
      await db.exec(await readFile(join(migrationPath, name), "utf8"));
    }
    await db.exec(`
CREATE ROLE walshken_preview_app NOLOGIN;
CREATE ROLE ${runtime} LOGIN NOSUPERUSER NOBYPASSRLS;
GRANT walshken_preview_app TO ${runtime};
GRANT USAGE ON SCHEMA public TO ${runtime};
GRANT SELECT,INSERT,UPDATE ON public.customers TO ${runtime};
GRANT SELECT,INSERT,DELETE ON public.customer_sessions TO ${runtime};
GRANT SELECT,INSERT,UPDATE ON public.inquiries TO ${runtime};
GRANT SELECT ON public.integrations,public.employees,public.organizations TO ${runtime};
CREATE POLICY fixture_runtime ON public.customers TO ${runtime} USING(true) WITH CHECK(true);
CREATE POLICY fixture_runtime ON public.customer_sessions TO ${runtime} USING(true) WITH CHECK(true);
CREATE POLICY fixture_runtime ON public.inquiries TO ${runtime} USING(true) WITH CHECK(true);
CREATE POLICY fixture_runtime ON public.employees TO ${runtime} USING(org_id='walshken');
CREATE POLICY fixture_runtime ON public.organizations TO ${runtime} USING(id='walshken');
`);
    await db.exec(await readFile(join(migrationPath, baselineGrant), "utf8"));
    await db.exec(`
INSERT INTO employees(id,org_id,employee_no,name,email,role) VALUES('staff-a','walshken','CASE-A','Caseworker','staff@case.example.invalid','employee');
INSERT INTO customers(id,name,email,password_hash) VALUES
  ('client-a','Client A','a@case.example.invalid','fixture-only'),('client-b','Client B','b@case.example.invalid','fixture-only');
INSERT INTO inquiries(id,kind,name,email,country,message,created_at) VALUES
  ('inquiry-a','inquiry','Client A','a@case.example.invalid','CA','Original website enquiry','2026-11-29');
INSERT INTO client_cases(id,org_id,customer_id,reference,title,service,country,created_at,updated_at) VALUES
  ('case-a','walshken','client-a','CASE-A','Existing case','Immigration','CA','2026-11-29','2026-11-29'),
  ('case-b','walshken','client-b','CASE-B','Existing second case','Immigration','CA','2026-11-29','2026-11-29');
INSERT INTO client_case_events(id,org_id,case_id,event,employee_id,created_at) VALUES
  ('event-a','walshken','case-a','Private event','staff-a','2026-11-29');
INSERT INTO client_invoices(id,org_id,case_id,customer_id,invoice_number,issuer_name,issuer_address,recipient_name,recipient_email,currency,issue_on,due_on,subtotal_minor,tax_minor,total_minor,status,created_by,created_at,updated_at)
 VALUES('invoice-a','walshken','case-a','client-a','WAL-CASE-A','QA','QA','QA','a@case.example.invalid','CAD','2026-11-29','2199-01-01',1000,0,1000,'Open','staff-a','2026-11-29','2026-11-29');
INSERT INTO integrations(id,configuration,enabled) VALUES
  ('livekit','existing-provider-marker',1),('unrelated-provider','fixture-only',0);
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon,authenticated,service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon,authenticated,service_role;
`);
    const bundle = await buildCaseFileRelease(root);
    await assert.rejects(db.transaction(tx => tx.exec(bundle.replace("CREATE TABLE client_case_inquiries", "CREATE TABLE client_cases"))), /already exists/);
    assert.equal((await db.query("SELECT to_regclass('public.client_case_followups') AS present")).rows[0].present, null);
    await db.transaction(tx => tx.exec(bundle));
    await assert.rejects(db.transaction(tx => tx.exec(bundle)), /already exist/);
    const protection = await db.query(`
SELECT count(*)::int AS count, bool_and(c.relrowsecurity
  AND has_table_privilege('${runtime}',c.oid,'SELECT')
  AND has_table_privilege('${runtime}',c.oid,'INSERT')
  AND NOT has_table_privilege('${runtime}',c.oid,'DELETE,TRUNCATE')
  AND NOT has_table_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,DELETE')
  AND NOT has_table_privilege('authenticated',c.oid,'SELECT,INSERT,UPDATE,DELETE')
  AND NOT has_table_privilege('service_role',c.oid,'SELECT,INSERT,UPDATE,DELETE')) AS protected
FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname='public' AND c.relname IN (${sqlNames(tables)});
`);
    assert.deepEqual(protection.rows,[{count:tables.length,protected:true}]);
    await db.exec(`SET ROLE ${runtime}; SET search_path TO public,pg_catalog;`);
    assert.deepEqual((await db.query("SELECT id,title FROM client_cases WHERE id='case-a'")).rows,
      [{id:"case-a",title:"Existing case"}]);
    assert.deepEqual((await db.query("SELECT configuration FROM integrations WHERE id='livekit'")).rows,
      [{configuration:"existing-provider-marker"}]);
    await db.exec(`
      UPDATE client_cases SET priority='High' WHERE id='case-a';
      INSERT INTO client_case_inquiries(inquiry_id,org_id,case_id,customer_id,linked_by,linked_at)
        VALUES('inquiry-a','walshken','case-a','client-a','staff-a','2026-11-29');
      INSERT INTO client_case_followups(id,org_id,case_id,employee_id,created_by,title,due_at,time_zone)
        VALUES('task-a','walshken','case-a','staff-a','staff-a','Private follow-up','2026-12-15T18:00Z','UTC');
      INSERT INTO client_manual_payments(id,org_id,invoice_id,customer_id,amount_minor,currency,method,reference,received_on,created_at)
        VALUES('payment-a','walshken','invoice-a','client-a',250,'CAD','E-transfer','CASE-A-PART',CURRENT_DATE,'2026-11-29');
      INSERT INTO integrations(id,configuration,enabled) VALUES('stripe','fixture-placeholder',0)
        ON CONFLICT (id) DO UPDATE SET configuration=excluded.configuration,enabled=excluded.enabled;
    `);
    await assert.rejects(db.query("UPDATE client_case_followups SET created_by='staff-a' WHERE id='task-a'"), /permission denied/);
    await assert.rejects(db.query("DELETE FROM client_case_inquiries WHERE inquiry_id='inquiry-a'"), /permission denied/);
    await assert.rejects(db.query("SELECT * FROM client_preview_document_objects"), /permission denied/);
    assert.deepEqual((await db.query("SELECT kind,message FROM inquiries WHERE id='inquiry-a'")).rows,
      [{kind:"inquiry",message:"Original website enquiry"}]);
    await db.transaction(async tx => {
      await tx.exec("SELECT set_config('walshken.client_customer_id','client-a',true);");
      assert.deepEqual((await tx.query("SELECT id FROM client_cases")).rows,[{id:"case-a"}]);
      assert.deepEqual((await tx.query("SELECT id FROM client_case_followups")).rows,[]);
      assert.deepEqual((await tx.query("SELECT inquiry_id FROM client_case_inquiries")).rows,[]);
      assert.deepEqual((await tx.query("SELECT id FROM client_case_events")).rows,[]);
      assert.equal(Number((await tx.query("SELECT client_manual_paid_total('walshken','invoice-a') AS total")).rows[0].total),250);
    });
    await db.transaction(async tx => {
      await tx.exec("SELECT set_config('walshken.client_customer_id','client-b',true);");
      assert.equal(Number((await tx.query("SELECT client_manual_paid_total('walshken','invoice-a') AS total")).rows[0].total),0);
    });
    for (const role of outsideRoles) {
      await db.exec("RESET ROLE; SET ROLE " + role);
      await assert.rejects(db.query("SELECT * FROM client_case_inquiries"),/permission denied/);
      await assert.rejects(db.query("SELECT client_manual_paid_total('walshken','invoice-a')"),/permission denied/);
    }
    console.log(`PASS atomic rollback, migration repeat guard, restricted production runtime, ${tables.length} Casework tables, applicant privacy, and preservation of existing enquiries, cases and provider settings.`);
  } finally {
    await db.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode, root = repository] = process.argv.slice(2);
  if (mode === "sql") process.stdout.write(await buildCaseFileRelease(root));
  else if (mode === "verify") await verify(root);
  else {
    console.error("Usage: node ops/production/build-case-file-release.mjs sql|verify [repository]");
    process.exitCode = 1;
  }
}
