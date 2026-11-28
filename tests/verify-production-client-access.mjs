import {readFile,readdir} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
const dir=process.cwd();

assert.equal(process.env.NODE_ENV,'test');
assert.equal(process.env.DATABASE_URL,undefined);
const db=new PGlite();
const stamp='2026-11-28T14:00:00.000Z';
await db.exec("CREATE SCHEMA storage; CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE ROLE walshken_client_qa_runtime NOLOGIN NOSUPERUSER NOBYPASSRLS");
for(const f of (await readdir(dir+'/drizzle')).filter(f=>/^000[0-9].*sql$/.test(f)).sort()){
  await db.exec((await readFile(dir+'/drizzle/'+f,'utf8')).replaceAll('--> statement-breakpoint',''));
}
await db.exec("INSERT INTO organizations(id,name,time_zone) VALUES('walshken','Walshken','UTC'),('other-org','Other','UTC') ON CONFLICT DO NOTHING")
for(const f of (await readdir(dir+'/supabase/migrations')).filter(f=>f.endsWith('.sql')&&f!=='20261123181740_staff_e_to_i_production.sql'&&f!=='20261129080000_client_portal_production_access.sql').sort()){
  await db.exec(await readFile(dir+'/supabase/migrations/'+f,'utf8'));
}
await db.exec(`
CREATE ROLE walshken_preview_app NOLOGIN;
CREATE ROLE walshken_production_app LOGIN NOSUPERUSER NOBYPASSRLS;
GRANT walshken_preview_app TO walshken_production_app;
GRANT USAGE ON SCHEMA public TO walshken_production_app;
GRANT SELECT,INSERT,UPDATE ON public.customers TO walshken_production_app;
GRANT SELECT,INSERT,DELETE ON public.customer_sessions TO walshken_production_app;
GRANT SELECT,INSERT,UPDATE ON public.inquiries TO walshken_production_app;
GRANT SELECT ON public.integrations,public.employees TO walshken_production_app;
CREATE POLICY fixture_runtime ON public.customers TO walshken_production_app USING(true) WITH CHECK(true);
CREATE POLICY fixture_runtime ON public.customer_sessions TO walshken_production_app USING(true) WITH CHECK(true);
CREATE POLICY fixture_runtime ON public.inquiries TO walshken_production_app USING(true) WITH CHECK(true);
GRANT SELECT,INSERT,UPDATE ON public.notification_email_preferences,public.notification_email_outbox TO walshken_production_app;
CREATE POLICY fixture_runtime ON public.notification_email_preferences TO walshken_production_app USING(true) WITH CHECK(true);
CREATE POLICY fixture_runtime ON public.notification_email_outbox TO walshken_production_app USING(true) WITH CHECK(true);
CREATE POLICY fixture_runtime ON public.employees TO walshken_production_app USING(org_id='walshken');
`);
await db.exec(await readFile(dir+'/supabase/migrations/20261129080000_client_portal_production_access.sql','utf8'));
await db.exec(`
  INSERT INTO employees(id,org_id,employee_no,name,email,role) VALUES
    ('case-author','walshken','QA-A','Case Writer','staff@example.invalid','employee'),
    ('case-reviewer','walshken','QA-B','Case Reviewer','reviewer@example.invalid','super_admin'),
    ('other-org-employee','other-org','QA-C','Other Organization','other@example.invalid','employee');
  INSERT INTO customers(id,name,email,password_hash) VALUES
    ('client-a','Client A','a@example.invalid','fixture'),
    ('client-b','Client B','b@example.invalid','fixture');
  INSERT INTO customer_sessions(id,customer_id,expires_at) VALUES
    ('customer-session-a','client-a','2199-01-01'),('customer-session-b','client-b','2199-01-01');
  INSERT INTO integrations(id,configuration,enabled) VALUES
    ('stripe','fixture-only',0),('document-storage-review','fixture-only',0),('livekit','fixture-only',0),('unrelated-provider','fixture-only',0);
  INSERT INTO client_cases(id,org_id,customer_id,reference,title,service,country,created_at,updated_at) VALUES
    ('case-a','walshken','client-a','CASE-A','Case A','QA','CA','${stamp}','${stamp}'),
    ('case-b','walshken','client-b','CASE-B','Case B','QA','CA','${stamp}','${stamp}'),
    ('case-other-org','other-org','client-a','CASE-C','Other case','QA','CA','${stamp}','${stamp}');
  INSERT INTO client_case_updates(id,org_id,case_id,title,body,created_by,created_at) VALUES
    ('published-a','walshken','case-a','Case A published','Approved','case-author','${stamp}'),
    ('draft-a','walshken','case-a','Case A draft','Internal','case-author','${stamp}'),
    ('published-b','walshken','case-b','Case B published','Approved','case-author','${stamp}');
  UPDATE client_case_updates SET decision='Published',decided_at='${stamp}',decided_by='case-reviewer' WHERE id IN ('published-a','published-b');
  INSERT INTO client_case_notes(id,org_id,case_id,employee_id,body,created_at)
    VALUES('note-a','walshken','case-a','case-author','Staff only','${stamp}');
  INSERT INTO client_case_messages(id,org_id,case_id,direction,employee_id,display_name,body,created_at)
    VALUES('reply-a','walshken','case-a','Company','case-author','Support','Your case','${stamp}');
  INSERT INTO client_invoices(id,org_id,case_id,customer_id,issuer_name,issuer_address,recipient_name,recipient_email,currency,due_on,subtotal_minor,tax_minor,total_minor,status,created_by,created_at,updated_at)
    VALUES('draft-invoice-a','walshken','case-a','client-a','QA','QA','QA','a@example.invalid','CAD','2199-01-01',1000,0,1000,'Draft','case-author','${stamp}','${stamp}');
`);
await db.exec("SET ROLE walshken_production_app;");
assert.deepEqual((await db.query("SELECT id FROM client_cases ORDER BY id")).rows,[{id:'case-a'},{id:'case-b'}]);
assert.deepEqual((await db.query("SELECT id FROM integrations ORDER BY id")).rows,[{id:'document-storage-review'},{id:'livekit'},{id:'stripe'}]);
assert.equal((await db.query("SELECT count(*)::int AS count FROM client_case_notes")).rows[0].count,1);
await db.exec(`INSERT INTO client_case_milestones(id,org_id,case_id,customer_id,workflow_stage_id,stage_title,stage_position,state,details,submitted_by,submitted_at) VALUES
  ('draft-milestone','walshken','case-a','client-a','walshken:consultation','Consultation',10,'Upcoming','Review draft','case-author','${stamp}'),
  ('published-milestone','walshken','case-a','client-a','walshken:profile','Profile',20,'Upcoming','Public milestone','case-author','${stamp}');
  UPDATE client_case_milestones SET decision='Published',decided_at='${stamp}',decided_by='case-reviewer' WHERE id='published-milestone';`);
await db.exec("UPDATE customer_sessions SET last_seen_at='2026-11-28' WHERE id='customer-session-a';");
await db.exec(`INSERT INTO client_call_endpoints(id,org_id,name,kind,employee_id,enabled,created_at,updated_at)
  VALUES('qa-support','walshken','QA Support','Support','case-author',true,'${stamp}','${stamp}')
  ON CONFLICT (id) DO UPDATE SET revision=client_call_endpoints.revision+1;`);
await db.exec("UPDATE client_call_endpoints SET revision=revision+1 WHERE id='qa-support'");
await db.exec(`INSERT INTO client_action_tasks (id,org_id,case_id,customer_id,title,action_kind,assigned_by,created_at,updated_at)
  VALUES('task-a','walshken','case-a','client-a','Client task','confirmation','case-author','${stamp}','${stamp}')`);
await db.exec(`UPDATE client_action_tasks SET status='Completed',completed_at='${stamp}',updated_at='${stamp}',revision=revision+1 WHERE id='task-a'`);
await db.exec("INSERT INTO notifications(id,employee_id,title,body,href,release_stage) VALUES('notice-a','case-author','Client case','Review','/staff/client-casework?case=case-a','production')");
await assert.rejects(db.query("INSERT INTO notifications(id,employee_id,title,body,href,release_stage) VALUES('notice-b','case-author','Client case','Review','/staff/client-casework?case=case-a','preview')"),/row-level security/);
await assert.rejects(db.query("INSERT INTO notifications(id,employee_id,title,body,href,release_stage) VALUES('notice-c','other-org-employee','Client case','Review','/staff/client-casework?case=case-a','production')"),/row-level security/);
await assert.rejects(db.query("UPDATE integrations SET enabled=1 WHERE id='stripe'"),/permission denied/);
await assert.rejects(db.query("SELECT * FROM client_preview_document_objects"),/permission denied/);
await db.transaction(async tx=>{
  await tx.query("SELECT set_config('walshken.client_customer_id','client-a',true)");
  for(const [table,ids] of Object.entries({
    customers:['client-a'],customer_sessions:['customer-session-a'],client_cases:['case-a'],
    client_case_updates:['published-a'],client_case_notes:[],client_case_messages:['reply-a'],client_invoices:[],
    client_case_milestones:['published-milestone'],client_workflow_stages:[],client_action_tasks:['task-a'],
  })) assert.deepEqual((await tx.query("SELECT id FROM "+table+" ORDER BY id")).rows,ids.map(id=>({id})),table);
});
assert.deepEqual((await db.query("SELECT id FROM client_cases ORDER BY id")).rows,[{id:'case-a'},{id:'case-b'}]);
for(const role of ['anon','authenticated','service_role','walshken_preview_app','walshken_client_qa_runtime']){
  await db.exec("RESET ROLE; SET ROLE "+role);
  await assert.rejects(db.query("SELECT * FROM client_cases"),/permission denied/);
}
await db.close();
console.log('PASS production grant matrix, customer-context RLS, draft and internal isolation, scoped notifications, read-only approved provider rows and independence from QA objects');
