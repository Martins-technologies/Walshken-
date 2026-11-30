-- Signed delivery receipts retain no addresses, subjects, text, URLs, or provider request bodies.
CREATE TABLE walshken_email_receipts (
  receipt_id text PRIMARY KEY CHECK (receipt_id ~ '^[A-Za-z0-9_-]{1,200}$'),
  state text NOT NULL CHECK (state IN ('Delivered','Delayed','Bounced','Complained','Failed')),
  event_at text NOT NULL,
  recorded_at text NOT NULL
);
CREATE INDEX walshken_email_receipts_age ON walshken_email_receipts (recorded_at,receipt_id);
ALTER TABLE walshken_email_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON walshken_email_receipts FROM PUBLIC;

CREATE POLICY walshken_email_receipt_scope ON walshken_email_receipts AS RESTRICTIVE
  FOR SELECT TO PUBLIC USING (
    NULLIF(current_setting('walshken.client_customer_id',true),'') IS NULL OR
    EXISTS (SELECT 1 FROM client_notifications n WHERE n.provider_receipt=receipt_id
      AND n.customer_id=current_setting('walshken.client_customer_id',true))
  );

DO $email_runtime$
DECLARE browser_role text;
BEGIN
  FOREACH browser_role IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=browser_role) THEN
      EXECUTE format('REVOKE ALL ON walshken_email_receipts FROM %I',browser_role);
    END IF;
  END LOOP;
  IF current_schema()='public' AND EXISTS(SELECT 1 FROM pg_roles WHERE rolname='walshken_production_app') THEN
    GRANT SELECT, INSERT, UPDATE (state,event_at,recorded_at), DELETE ON walshken_email_receipts TO walshken_production_app;
    CREATE POLICY walshken_email_runtime ON walshken_email_receipts TO walshken_production_app USING (true) WITH CHECK (true);
  END IF;
END
$email_runtime$;

CREATE INDEX staff_notifications_unread_pulse ON notifications (employee_id,created_at DESC,id DESC) WHERE read_at IS NULL;
