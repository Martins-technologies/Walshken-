-- Run in the production migration transaction after the staff identity,
-- private chat documents, project membership, and instant call migrations.
SET LOCAL search_path TO public, pg_catalog;

DO $staff_collaboration_runtime$
DECLARE
  app name := 'walshken_production_app';
  required record;
BEGIN
  IF current_database() <> 'postgres'
     OR NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname=app AND NOT rolsuper AND NOT rolbypassrls)
     OR NOT EXISTS (SELECT 1 FROM public.organizations WHERE id='walshken')
     OR NOT has_table_privilege(app,'public.employees','SELECT')
     OR (to_regnamespace('walshken_role_qa') IS NOT NULL AND has_schema_privilege(app,'walshken_role_qa','USAGE'))
  THEN
    RAISE EXCEPTION 'Expected an isolated Walshken production runtime';
  END IF;

  FOR required IN SELECT * FROM (VALUES
    ('employees','login_username'), ('credentials','temporary_password_expires_at'),
    ('meetings','instant_invitation_expires_at'), ('meeting_members','instant_invited'),
    ('meeting_members','instant_response'), ('meeting_members','instant_responded_at')
  ) AS columns(relation,column_name)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_class WHERE oid=to_regclass('public.'||required.relation) AND relrowsecurity) THEN
      RAISE EXCEPTION 'RLS is missing on public.%',required.relation;
    END IF;
    EXECUTE format('GRANT UPDATE (%I) ON public.%I TO %I',required.column_name,required.relation,app);
  END LOOP;

  FOR required IN SELECT * FROM (VALUES
    ('employees','login_username'), ('credentials','temporary_password_expires_at'),
    ('sessions','mfa_verified_at'), ('doc_entries','chat_only'), ('conversation_members','project_managed'),
    ('meetings','instant_invitation_expires_at'), ('meeting_members','instant_invited')
  ) AS columns(relation,column_name)
  LOOP
    IF NOT has_column_privilege(app,'public.'||required.relation,required.column_name,'INSERT') THEN
      IF NOT EXISTS (SELECT 1 FROM pg_class WHERE oid=to_regclass('public.'||required.relation) AND relrowsecurity) THEN
        RAISE EXCEPTION 'RLS is missing on public.%',required.relation;
      END IF;
      EXECUTE format('GRANT INSERT (%I) ON public.%I TO %I',required.column_name,required.relation,app);
    END IF;
    IF NOT has_column_privilege(app,'public.'||required.relation,required.column_name,'SELECT') THEN
      RAISE EXCEPTION 'Runtime cannot read public.%.%',required.relation,required.column_name;
    END IF;
  END LOOP;

  IF NOT has_table_privilege(app,'public.walshken_email_receipts','SELECT')
     OR NOT has_table_privilege(app,'public.doc_chat_uploads','SELECT')
     OR NOT has_column_privilege(app,'public.doc_chat_uploads','message_id','UPDATE')
  THEN
    RAISE EXCEPTION 'Communication uploads or receipts app grants are incomplete';
  END IF;
END;
$staff_collaboration_runtime$;
