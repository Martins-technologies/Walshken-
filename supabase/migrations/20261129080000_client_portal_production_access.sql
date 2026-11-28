-- Production server access for Client Portal Phases 01 and 02. This migration
-- must follow the client feature migrations and only targets public.
DO $client_portal_access$
DECLARE
  runtime_name constant text := 'walshken_production_app';
  production_role oid;
  target record;
  browser_role text;
  tenant_scope text;
  customer_scope text;
  customer_identity constant text := 'NULLIF(current_setting(''walshken.client_customer_id'', true), '''')';
  owner_case text;
  owner_invoice text;
  must_remain_private text[] := ARRAY['anon','authenticated','service_role','walshken_preview_app',
    'walshken_review_app','walshken_role_qa_runtime','walshken_client_qa_runtime'];
BEGIN
  SELECT oid INTO production_role FROM pg_catalog.pg_roles WHERE rolname=runtime_name;
  -- The in-memory migration/test runner has no deployed login.
  IF production_role IS NULL THEN RETURN; END IF;
  IF current_schema() <> 'public' THEN
    RAISE EXCEPTION 'Client Portal production access requires the public schema';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE oid=production_role AND
      (rolsuper OR rolbypassrls OR rolcreaterole OR rolreplication OR rolcreatedb))
    OR EXISTS (SELECT 1 FROM pg_catalog.pg_roles r WHERE r.oid<>production_role AND
      (r.rolsuper OR r.rolbypassrls OR r.rolcreaterole) AND pg_has_role(production_role,r.oid,'MEMBER'))
    OR EXISTS (SELECT 1 FROM pg_catalog.pg_namespace n WHERE n.nspname='public'
      AND pg_has_role(production_role,n.nspowner,'MEMBER'))
    OR NOT has_schema_privilege(runtime_name,'public','USAGE') THEN
    RAISE EXCEPTION 'Unsafe or missing Client Portal production server access';
  END IF;

  FOR target IN SELECT * FROM (VALUES
    ('client_auth_challenges','SELECT, INSERT, UPDATE (delivery,provider_receipt,generation,code_digest,expires_at,resend_after,attempts,consumed_at,pending_name,pending_password_hash), DELETE'),
    ('client_profiles','SELECT, INSERT, UPDATE (encrypted_details,verified_fields,updated_at,revision)'),
    ('client_profile_history','SELECT, INSERT'),
    ('client_security_events','SELECT, INSERT'),
    ('client_notification_preferences','SELECT, INSERT, UPDATE (email,updated_at)'),
    ('client_notifications','SELECT, INSERT, UPDATE (read_at,delivery,available_at,attempts,lease_until,lease_token,provider_receipt,mail_to,transport_digest,provider_delivery,provider_delivered_at)'),
    ('client_cases','SELECT, INSERT, UPDATE (title,service,country,assigned_employee_id,department_id,division_id,representative_name,representative_designation,communication_enabled,internal_status,client_status,revision,application_submitted_on,client_updated_at,updated_at)'),
    ('client_case_assignments','SELECT, INSERT, UPDATE (ended_at,ended_by)'),
    ('client_case_updates','SELECT, INSERT, UPDATE (decision,decided_by,decided_at,review_note)'),
    ('client_case_notes','SELECT, INSERT'),
    ('client_case_document_requests','SELECT, INSERT, UPDATE (title,instructions,due_on,status,updated_at,expected_category)'),
    ('client_case_messages','SELECT, INSERT'),
    ('client_case_events','SELECT, INSERT'),
    ('client_privacy_policies','SELECT, INSERT'),
    ('client_case_legal_holds','SELECT, INSERT'),
    ('client_case_hold_releases','SELECT, INSERT'),
    ('client_consent_records','SELECT, INSERT'),
    ('client_privacy_requests','SELECT, INSERT, UPDATE (status,public_response,revision)'),
    ('client_privacy_decisions','SELECT, INSERT'),
    ('client_documents','SELECT, INSERT, UPDATE (review_status,updated_at,deleted_at,verified_expiry_on,verified_expiry_version)'),
    ('client_document_versions','SELECT, INSERT'),
    ('client_document_events','SELECT, INSERT'),
    ('client_document_holds','SELECT, INSERT, UPDATE (released_by,release_reason,released_at)'),
    ('client_document_disposals','SELECT, INSERT, UPDATE (status,reviewed_by,reviewed_at,review_reason,disposed_at)'),
    ('client_document_policies','SELECT, INSERT'),
    ('client_preview_document_objects',''),
    ('client_upload_pending_objects','SELECT, INSERT, DELETE'),
    ('client_invoice_sequences','SELECT, INSERT, UPDATE (last_number)'),
    ('client_invoices','SELECT, INSERT, UPDATE (issuer_name,issuer_address,issuer_tax_number,recipient_name,recipient_email,currency,due_on,subtotal_minor,tax_minor,total_minor,invoice_number,issue_on,status,updated_at,void_reason)'),
    ('client_invoice_items','SELECT, INSERT, DELETE'),
    ('client_payments','SELECT, INSERT, UPDATE (status,provider_session,provider_reference,checkout_url,expiry_at,confirmed_at,receipt_number,updated_at)'),
    ('client_payment_events','SELECT, INSERT'),
    ('client_agreements','SELECT, INSERT'),
    ('client_agreement_versions','SELECT, INSERT, UPDATE (published_at,published_by,withdrawn_at,withdrawn_by,withdrawal_reason)'),
    ('client_agreement_responses','SELECT, INSERT'),
    ('client_finance_activity','SELECT, INSERT'),
    ('client_call_endpoints','SELECT, INSERT, UPDATE (name,kind,employee_id,enabled,updated_at,revision)'),
    ('client_calls','SELECT, INSERT, UPDATE (status,accepted_at,connected_at,ended_at,connect_expires_at,hard_expires_at,checked_at,room_created_at,room_closed_at,room_sid,client_sid,staff_sid,client_session_ref,staff_session_id,client_signal_at,staff_signal_at,reconnect_expires_at)'),
    ('client_call_provider_events','SELECT, INSERT'),
    ('client_workflow_stages','SELECT, INSERT, UPDATE (title,description,position,enabled,revision)'),
    ('client_case_milestones','SELECT, INSERT, UPDATE (decision,decided_by,decided_at,review_note)'),
    ('client_action_tasks','SELECT, INSERT, UPDATE (title,details,due_on,action_kind,status,completed_at,updated_at,revision)'),
    ('client_dependants','SELECT, INSERT, UPDATE (encrypted_details,updated_at,archived_at,revision)'),
    ('client_dependant_documents','SELECT, INSERT, UPDATE (linked_at,unlinked_at)'),
    ('client_document_watermark_settings','SELECT, INSERT'),
    ('client_appointment_slots','SELECT, INSERT, UPDATE (published,occupied)'),
    ('client_appointments','SELECT, INSERT, UPDATE (slot_id,employee_id,representative_name,starts_at,ends_at,time_zone,mode,status,revision,updated_at)'),
    ('client_appointment_events','SELECT, INSERT'),
    ('client_case_message_receipts','SELECT, INSERT'),
    ('client_feedback_submissions','SELECT, INSERT, UPDATE (status,updated_at,revision)'),
    ('client_feedback_responses','SELECT, INSERT'),
    ('client_payment_plans','SELECT, INSERT, UPDATE (retired_at)'),
    ('client_payment_installments','SELECT, INSERT'),
    ('client_portal_language_policy','SELECT, INSERT, UPDATE (enabled,updated_at)'),
    ('client_portal_preferences','SELECT, INSERT, UPDATE (locale,updated_at)'),
    ('client_mfa','SELECT, INSERT, UPDATE (secret,pending_secret,pending_expires_at,confirmed_at,last_step), DELETE'),
    ('client_mfa_recovery','SELECT, INSERT, DELETE'),
    ('client_account_access_history','SELECT, INSERT')
  ) AS planned(relation_name,privileges) LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relname=target.relation_name AND c.relkind IN('r','p')
        AND c.relrowsecurity AND NOT pg_has_role(production_role,c.relowner,'MEMBER')
    ) THEN
      RAISE EXCEPTION 'Missing or unsafe Client Portal table: %',target.relation_name;
    END IF;
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC',target.relation_name);
    FOREACH browser_role IN ARRAY must_remain_private LOOP
      IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=browser_role) THEN
        EXECUTE format('REVOKE ALL ON TABLE public.%I FROM %I',target.relation_name,browser_role);
        IF has_table_privilege(browser_role,format('public.%I',target.relation_name),'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
          OR has_any_column_privilege(browser_role,format('public.%I',target.relation_name),'SELECT,INSERT,UPDATE,REFERENCES') THEN
          RAISE EXCEPTION 'Client Portal table % is visible to %',target.relation_name,browser_role;
        END IF;
      END IF;
    END LOOP;
    IF target.privileges='' THEN
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM %I',target.relation_name,runtime_name);
      IF has_table_privilege(runtime_name,format('public.%I',target.relation_name),'SELECT,INSERT,UPDATE,DELETE')
        OR has_any_column_privilege(runtime_name,format('public.%I',target.relation_name),'SELECT,INSERT,UPDATE') THEN
        RAISE EXCEPTION 'Preview document bytes must be unavailable to the production login';
      END IF;
      CONTINUE;
    END IF;
    EXECUTE format('GRANT %s ON TABLE public.%I TO %I',target.privileges,target.relation_name,runtime_name);

    tenant_scope := 'true';
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public'
       AND table_name=target.relation_name AND column_name='org_id') THEN
      tenant_scope := 'org_id=''walshken''';
    END IF;
    IF target.relation_name IN ('client_document_versions','client_upload_pending_objects') THEN
      tenant_scope := tenant_scope || ' AND storage_backend=''s3''';
    END IF;
    EXECUTE format('CREATE POLICY client_production_runtime ON public.%I FOR ALL TO %I USING (%s) WITH CHECK (%s)',
      target.relation_name,runtime_name,tenant_scope,tenant_scope);

    owner_case := format('EXISTS (SELECT 1 FROM public.client_cases owned
      WHERE owned.id=%I.case_id AND owned.org_id=%I.org_id AND owned.customer_id=%s)',
      target.relation_name,target.relation_name,customer_identity);
    owner_invoice := format('EXISTS (SELECT 1 FROM public.client_invoices bill
      WHERE bill.id=%I.invoice_id AND bill.org_id=%I.org_id AND bill.customer_id=%s)',
      target.relation_name,target.relation_name,customer_identity);
    customer_scope := CASE
      WHEN target.relation_name IN ('client_case_assignments','client_case_notes','client_call_provider_events','client_privacy_decisions',
        'client_invoice_sequences','client_payment_events','client_account_access_history','client_auth_challenges')
        THEN 'false'
      -- These Phase 02 tables already enforce customer scope, including
      -- publication and staff-only templates, with their original policies.
      WHEN target.relation_name IN ('client_workflow_stages','client_case_milestones','client_action_tasks',
        'client_dependants','client_dependant_documents','client_appointment_slots','client_appointments',
        'client_appointment_events','client_case_message_receipts','client_feedback_submissions','client_feedback_responses') THEN NULL
      WHEN target.relation_name='client_case_updates' THEN owner_case || ' AND decision=''Published'''
      WHEN target.relation_name IN ('client_case_messages','client_case_events')
        THEN '(customer_id=' || customer_identity || ' OR (customer_id IS NULL AND ' || owner_case || '))'
      WHEN target.relation_name='client_case_hold_releases'
        THEN 'EXISTS (SELECT 1 FROM public.client_case_legal_holds holds WHERE holds.id=client_case_hold_releases.hold_id)'
      WHEN target.relation_name='client_invoices' THEN 'customer_id=' || customer_identity || ' AND status<>''Draft'''
      WHEN target.relation_name IN ('client_invoice_items','client_payments','client_payment_plans','client_payment_installments') THEN owner_invoice
      WHEN target.relation_name='client_agreement_versions'
        THEN format('published_at IS NOT NULL AND EXISTS (SELECT 1 FROM public.client_agreements agreement
          WHERE agreement.id=client_agreement_versions.agreement_id AND agreement.org_id=client_agreement_versions.org_id
            AND agreement.customer_id=%s)',customer_identity)
      WHEN target.relation_name='client_case_document_requests' THEN owner_case
      WHEN EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public'
        AND table_name=target.relation_name AND column_name='customer_id') THEN 'customer_id=' || customer_identity
      ELSE NULL
    END;
    IF customer_scope IS NOT NULL THEN
      customer_scope := format('(%s IS NULL OR (%s))',customer_identity,customer_scope);
      EXECUTE format('CREATE POLICY client_production_customer ON public.%I AS RESTRICTIVE FOR ALL TO %I USING (%s) WITH CHECK (%s)',
        target.relation_name,runtime_name,customer_scope,customer_scope);
    END IF;
  END LOOP;

  -- Keep legacy policies for staff, public inquiries and unscoped sign-in.
  -- Signed-in client transactions receive additional ownership constraints.
  GRANT UPDATE (expires_at,last_seen_at,idle_expires_at,ended_at,reauthenticated_at)
    ON TABLE public.customer_sessions TO walshken_production_app;
  CREATE POLICY client_production_customer ON public.customers AS RESTRICTIVE FOR ALL TO walshken_production_app
    USING (NULLIF(current_setting('walshken.client_customer_id',true),'') IS NULL OR id=current_setting('walshken.client_customer_id',true))
    WITH CHECK (NULLIF(current_setting('walshken.client_customer_id',true),'') IS NULL OR id=current_setting('walshken.client_customer_id',true));
  CREATE POLICY client_production_customer ON public.customer_sessions AS RESTRICTIVE FOR ALL TO walshken_production_app
    USING (NULLIF(current_setting('walshken.client_customer_id',true),'') IS NULL OR customer_id=current_setting('walshken.client_customer_id',true))
    WITH CHECK (NULLIF(current_setting('walshken.client_customer_id',true),'') IS NULL OR customer_id=current_setting('walshken.client_customer_id',true));
  CREATE POLICY client_production_customer ON public.inquiries AS RESTRICTIVE FOR ALL TO walshken_production_app
    USING (NULLIF(current_setting('walshken.client_customer_id',true),'') IS NULL OR customer_id=current_setting('walshken.client_customer_id',true))
    WITH CHECK (NULLIF(current_setting('walshken.client_customer_id',true),'') IS NULL OR customer_id=current_setting('walshken.client_customer_id',true));

  GRANT INSERT (id,employee_id,title,body,href,release_stage)
    ON TABLE public.notifications TO walshken_production_app;
  CREATE POLICY client_production_staff_notice ON public.notifications FOR INSERT TO walshken_production_app
    WITH CHECK (release_stage='production' AND
      (href='/staff/client-casework' OR href LIKE '/staff/client-casework?%') AND
      EXISTS (SELECT 1 FROM public.employees staff WHERE staff.id=notifications.employee_id AND staff.org_id='walshken'));

  -- Read existing provider settings or allow ordinary env fallback; no settings
  -- are inserted, enabled, changed or widened to unrelated provider rows.
  CREATE POLICY client_production_provider_lookup ON public.integrations FOR SELECT TO walshken_production_app
    USING (id IN ('livekit','recording-storage','document-storage-review','client-document-storage','stripe'));
END;
$client_portal_access$;
