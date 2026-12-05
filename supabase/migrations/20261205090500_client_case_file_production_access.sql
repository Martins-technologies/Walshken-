-- Production-only grants for the case file. Use a schema-owner migration
-- session and install this in the same transaction as the case file tables.
DO $case_file_production_access$
DECLARE
  runtime_name constant text := 'walshken_production_app';
  runtime_id oid;
  target record;
  relation_id oid;
  outside_role record;
  signature text;
  private_roles constant text[] := ARRAY['anon','authenticated','service_role',
    'walshken_preview_app','walshken_review_app','walshken_role_qa_runtime','walshken_client_qa_runtime'];
BEGIN
  SELECT oid INTO runtime_id FROM pg_catalog.pg_roles WHERE rolname=runtime_name;
  -- Local and hosted Preview migrations do not provision the live login.
  IF runtime_id IS NULL OR current_schema() <> 'public' THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles r WHERE
      (r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolreplication OR r.rolcreatedb)
      AND pg_has_role(runtime_id,r.oid,'MEMBER'))
    OR EXISTS (SELECT 1 FROM pg_catalog.pg_namespace n
      WHERE n.nspname='public' AND pg_has_role(runtime_id,n.nspowner,'MEMBER'))
    OR NOT has_schema_privilege(runtime_id,'public','USAGE')
    OR has_schema_privilege(runtime_id,'public','CREATE')
  THEN RAISE EXCEPTION 'Unsafe production Casework runtime role'; END IF;

  FOR target IN SELECT * FROM (VALUES
    ('client_case_team_members','SELECT, INSERT, UPDATE (ended_at,ended_by)'),
    ('client_case_filings','SELECT, INSERT'),
    ('client_case_filing_documents','SELECT, INSERT'),
    ('client_case_closures','SELECT, INSERT'),
    ('client_case_workflow_settings','SELECT, INSERT, UPDATE (configuration,updated_by,updated_at,revision)'),
    ('client_case_document_templates','SELECT, INSERT, UPDATE (title,instructions,expected_category,due_days,enabled,revision,updated_by,updated_at)'),
    ('client_document_review_notes','SELECT, INSERT'),
    ('client_manual_payments','SELECT, INSERT'),
    ('client_manual_payment_reversals','SELECT, INSERT'),
    ('client_case_followups','SELECT, INSERT, UPDATE (employee_id,title,description,instructions,kind,priority,status,due_at,reminder_at,time_zone,revision,schedule_version,updated_at,completed_at)'),
    ('client_case_followup_events','SELECT, INSERT'),
    ('client_case_followup_notices','SELECT, INSERT'),
    ('client_case_followup_config','SELECT, INSERT, UPDATE (task_types,priorities,updated_by,updated_at,revision)'),
    ('client_case_inquiries','SELECT, INSERT')
  ) AS planned(relation_name,access) LOOP
    SELECT c.oid INTO relation_id FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relname=target.relation_name AND c.relkind='r'
      AND c.relrowsecurity AND NOT pg_has_role(runtime_id,c.relowner,'MEMBER');
    IF relation_id IS NULL OR NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_policy p WHERE p.polrelid=relation_id AND NOT p.polpermissive
    ) THEN
      RAISE EXCEPTION 'Missing or unsafe production Casework table: %',target.relation_name;
    END IF;
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC,%I',target.relation_name,runtime_name);
    FOR outside_role IN SELECT oid,rolname FROM pg_catalog.pg_roles WHERE rolname=ANY(private_roles) LOOP
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM %I',target.relation_name,outside_role.rolname);
      IF has_table_privilege(outside_role.oid,relation_id,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
        OR has_any_column_privilege(outside_role.oid,relation_id,'SELECT,INSERT,UPDATE,REFERENCES') THEN
        RAISE EXCEPTION 'Unexpected role % can access new production Casework table %',outside_role.rolname,target.relation_name;
      END IF;
    END LOOP;
    EXECUTE format('CREATE POLICY case_file_production_runtime ON public.%I FOR ALL TO %I
      USING (org_id=%L) WITH CHECK (org_id=%L)',target.relation_name,runtime_name,'walshken','walshken');
    EXECUTE format('GRANT %s ON TABLE public.%I TO %I',target.access,target.relation_name,runtime_name);
    IF NOT (has_table_privilege(runtime_id,relation_id,'SELECT') AND has_table_privilege(runtime_id,relation_id,'INSERT'))
      OR has_table_privilege(runtime_id,relation_id,'UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
    THEN RAISE EXCEPTION 'Unexpected production Casework grants on %',target.relation_name; END IF;
  END LOOP;

  FOREACH signature IN ARRAY ARRAY[
    'preserve_client_case_team_membership()','preserve_client_case_lifecycle_record()',
    'enforce_client_manual_payment()','guard_client_case_inquiry()','client_manual_paid_total(text,text)'
  ] LOOP
    IF to_regprocedure('public.'||signature) IS NULL THEN
      RAISE EXCEPTION 'Missing production Casework routine: %',signature;
    END IF;
    EXECUTE format('ALTER FUNCTION public.%s SET search_path TO pg_catalog, public, pg_temp',signature);
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC,%I',signature,runtime_name);
    FOR outside_role IN SELECT oid,rolname FROM pg_catalog.pg_roles WHERE rolname=ANY(private_roles) LOOP
      EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM %I',signature,outside_role.rolname);
      IF has_function_privilege(outside_role.oid,to_regprocedure('public.'||signature),'EXECUTE') THEN
        RAISE EXCEPTION 'Unexpected role % can execute public.%',outside_role.rolname,signature;
      END IF;
    END LOOP;
  END LOOP;

  GRANT UPDATE (case_intake_pending_at) ON public.customers TO walshken_production_app;
  GRANT UPDATE (service_id,application_type,priority) ON public.client_cases TO walshken_production_app;
  GRANT UPDATE (review_stage,applicant_review_comment) ON public.client_documents TO walshken_production_app;
  -- Also required by the legacy Stripe balance trigger before Casework is enabled.
  GRANT EXECUTE ON FUNCTION public.client_manual_paid_total(text,text) TO walshken_production_app;
  ALTER FUNCTION public.enforce_client_payment_balance() SET search_path TO pg_catalog, public, pg_temp;
  ALTER FUNCTION public.protect_client_finance_snapshot() SET search_path TO pg_catalog, public, pg_temp;

  -- Support later Super Admin setup. Keep existing provider values and policies.
  CREATE POLICY case_file_provider_save ON public.integrations FOR INSERT TO walshken_production_app
    WITH CHECK (NULLIF(current_setting('walshken.client_customer_id',true),'') IS NULL
      AND id IN ('stripe','client-document-storage'));
  CREATE POLICY case_file_provider_update ON public.integrations FOR UPDATE TO walshken_production_app
    USING (NULLIF(current_setting('walshken.client_customer_id',true),'') IS NULL
      AND id IN ('stripe','client-document-storage'))
    WITH CHECK (NULLIF(current_setting('walshken.client_customer_id',true),'') IS NULL
      AND id IN ('stripe','client-document-storage'));
  GRANT INSERT (id,configuration,enabled,updated_at),UPDATE (configuration,enabled,updated_at)
    ON public.integrations TO walshken_production_app;
END;
$case_file_production_access$;
