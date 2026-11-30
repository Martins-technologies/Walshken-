ALTER TABLE public.doc_entries ADD COLUMN chat_only integer NOT NULL DEFAULT 0 CHECK (chat_only IN (0,1));

CREATE TABLE public.doc_chat_uploads (
  document_id text PRIMARY KEY REFERENCES public.doc_entries(id) ON DELETE CASCADE,
  org_id text NOT NULL REFERENCES public.organizations(id),
  conversation_id text NOT NULL REFERENCES public.conversations(id),
  message_id text UNIQUE REFERENCES public.messages(id) DEFERRABLE INITIALLY DEFERRED,
  recipient_ids text[] NOT NULL DEFAULT '{}',
  CHECK ((message_id IS NULL AND cardinality(recipient_ids) = 0)
    OR (message_id IS NOT NULL AND cardinality(recipient_ids) > 0))
);

ALTER TABLE public.doc_chat_uploads ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.doc_chat_uploads FROM PUBLIC;
DO $acl$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN
    REVOKE ALL ON public.doc_chat_uploads FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN
    REVOKE ALL ON public.doc_chat_uploads FROM authenticated;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN
    REVOKE ALL ON public.doc_chat_uploads FROM service_role;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='walshken_production_app') THEN
    GRANT SELECT,INSERT ON public.doc_chat_uploads TO walshken_production_app;
    GRANT UPDATE(message_id,recipient_ids) ON public.doc_chat_uploads TO walshken_production_app;
    CREATE POLICY walshken_chat_document_runtime ON public.doc_chat_uploads
      TO walshken_production_app USING (org_id='walshken') WITH CHECK (org_id='walshken' AND
        EXISTS (SELECT 1 FROM public.doc_entries d WHERE d.id=doc_chat_uploads.document_id AND d.org_id=doc_chat_uploads.org_id AND d.chat_only=1) AND
        EXISTS (SELECT 1 FROM public.conversations c WHERE c.id=doc_chat_uploads.conversation_id AND c.org_id=doc_chat_uploads.org_id
          AND c.kind<>'External'));
  END IF;
END;
$acl$;
