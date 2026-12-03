CREATE TABLE client_manual_payments (
  id text PRIMARY KEY,
  org_id text NOT NULL,
  invoice_id text NOT NULL,
  customer_id text NOT NULL,
  amount_minor integer NOT NULL CHECK (amount_minor BETWEEN 1 AND 99999999),
  currency text NOT NULL,
  method text NOT NULL CHECK (method IN ('Bank transfer','E-transfer','Cash','Cheque','External card','Other')),
  reference text NOT NULL CHECK (length(reference) BETWEEN 1 AND 100),
  received_on date NOT NULL,
  created_at text NOT NULL,
  UNIQUE (org_id,invoice_id,customer_id,id),
  FOREIGN KEY (org_id,invoice_id,currency) REFERENCES client_invoices(org_id,id,currency),
  FOREIGN KEY (org_id,invoice_id,customer_id) REFERENCES client_invoices(org_id,id,customer_id)
);

CREATE TABLE client_manual_payment_reversals (
  id text PRIMARY KEY,
  org_id text NOT NULL,
  invoice_id text NOT NULL,
  customer_id text NOT NULL,
  payment_id text NOT NULL UNIQUE,
  created_at text NOT NULL,
  FOREIGN KEY (org_id,invoice_id,customer_id,payment_id)
    REFERENCES client_manual_payments(org_id,invoice_id,customer_id,id)
);

ALTER TABLE client_manual_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE client_manual_payment_reversals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON client_manual_payments,client_manual_payment_reversals FROM PUBLIC;

CREATE POLICY client_manual_payment_owner ON client_manual_payments AS RESTRICTIVE FOR SELECT
  USING (NULLIF(current_setting('walshken.client_customer_id',true),'') IS NULL
    OR customer_id=current_setting('walshken.client_customer_id',true));
CREATE POLICY client_manual_reversal_owner ON client_manual_payment_reversals AS RESTRICTIVE FOR SELECT
  USING (NULLIF(current_setting('walshken.client_customer_id',true),'') IS NULL
    OR customer_id=current_setting('walshken.client_customer_id',true));
CREATE POLICY client_manual_payment_staff_write ON client_manual_payments AS RESTRICTIVE FOR INSERT
  WITH CHECK (NULLIF(current_setting('walshken.client_customer_id',true),'') IS NULL);
CREATE POLICY client_manual_reversal_staff_write ON client_manual_payment_reversals AS RESTRICTIVE FOR INSERT
  WITH CHECK (NULLIF(current_setting('walshken.client_customer_id',true),'') IS NULL);
CREATE POLICY client_finance_private_activity ON client_finance_activity AS RESTRICTIVE FOR SELECT
  USING (NULLIF(current_setting('walshken.client_customer_id',true),'') IS NULL);

DO $manual_finance_roles$
DECLARE browser_role text;
BEGIN
  FOR browser_role IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role')
  LOOP
    EXECUTE format('REVOKE ALL ON client_manual_payments,client_manual_payment_reversals FROM %I',browser_role);
  END LOOP;
END;
$manual_finance_roles$;

CREATE FUNCTION client_manual_paid_total(target_org text,target_invoice text)
RETURNS bigint LANGUAGE sql STABLE AS $$
  SELECT COALESCE(SUM(p.amount_minor),0) FROM client_manual_payments p
  WHERE p.org_id=target_org AND p.invoice_id=target_invoice
    AND NOT EXISTS (SELECT 1 FROM client_manual_payment_reversals r WHERE r.payment_id=p.id);
$$;
REVOKE ALL ON FUNCTION client_manual_paid_total(text,text) FROM PUBLIC;

CREATE FUNCTION enforce_client_manual_payment() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE bill client_invoices%ROWTYPE; stripe_total bigint;
BEGIN
  IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'Manual payment evidence is immutable'; END IF;
  SELECT * INTO bill FROM client_invoices
    WHERE id=NEW.invoice_id AND org_id=NEW.org_id AND customer_id=NEW.customer_id FOR UPDATE;
  IF bill.id IS NULL
     OR EXISTS (SELECT 1 FROM client_payments WHERE org_id=bill.org_id AND invoice_id=bill.id
       AND status IN ('Creating','Pending','Processing','Review')) THEN
    RAISE EXCEPTION 'Manual payment requires an available invoice with no unresolved checkout';
  END IF;
  IF TG_TABLE_NAME='client_manual_payments' THEN
    SELECT COALESCE(SUM(amount_minor),0) INTO stripe_total FROM client_payments
      WHERE org_id=bill.org_id AND invoice_id=bill.id AND status='Paid';
    IF bill.status<>'Open' OR NEW.currency<>bill.currency OR NEW.received_on>CURRENT_DATE
       OR NEW.amount_minor+stripe_total+client_manual_paid_total(bill.org_id,bill.id)>bill.total_minor THEN
      RAISE EXCEPTION 'Manual payment exceeds the open invoice balance or has invalid receipt details';
    END IF;
    IF EXISTS (SELECT 1 FROM client_manual_payments p WHERE p.org_id=bill.org_id AND p.invoice_id=bill.id
      AND p.method=NEW.method AND p.reference=NEW.reference AND NOT EXISTS (
        SELECT 1 FROM client_manual_payment_reversals r WHERE r.payment_id=p.id)) THEN
      RAISE EXCEPTION 'This payment reference already has an active record';
    END IF;
  ELSIF bill.status NOT IN ('Open','Paid') THEN
    RAISE EXCEPTION 'Manual payment correction requires an issued invoice';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION enforce_client_manual_payment() FROM PUBLIC;
CREATE TRIGGER client_manual_payments_guard BEFORE INSERT OR UPDATE OR DELETE ON client_manual_payments
  FOR EACH ROW EXECUTE FUNCTION enforce_client_manual_payment();
CREATE TRIGGER client_manual_payment_reversals_guard BEFORE INSERT OR UPDATE OR DELETE ON client_manual_payment_reversals
  FOR EACH ROW EXECUTE FUNCTION enforce_client_manual_payment();

-- Keep earlier Stripe settlement protections with the complete invoice balance.
CREATE OR REPLACE FUNCTION enforce_client_payment_balance() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE invoice_total integer; previous_amount bigint;
BEGIN
  SELECT total_minor INTO invoice_total FROM client_invoices
    WHERE id=NEW.invoice_id AND org_id=NEW.org_id FOR UPDATE;
  IF invoice_total IS NULL OR NEW.amount_minor>invoice_total THEN
    RAISE EXCEPTION 'Payment cannot exceed the invoice total';
  END IF;
  IF NEW.status='Paid' THEN
    SELECT COALESCE(SUM(amount_minor),0) INTO previous_amount FROM client_payments
      WHERE invoice_id=NEW.invoice_id AND org_id=NEW.org_id AND id<>NEW.id AND status='Paid';
    IF previous_amount+client_manual_paid_total(NEW.org_id,NEW.invoice_id)+NEW.amount_minor>invoice_total THEN
      RAISE EXCEPTION 'Verified payments cannot exceed the invoice balance';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

-- An issued invoice stays immutable. A recorded reversal can reopen its
-- balance, leaving the invoices, receipts and the reason in the audit history.
CREATE OR REPLACE FUNCTION protect_client_finance_snapshot() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    IF EXISTS (SELECT 1 FROM client_invoices WHERE id=NEW.invoice_id AND status='Draft') THEN RETURN NEW; END IF;
    RAISE EXCEPTION 'Issued invoice items are immutable';
  END IF;
  IF TG_OP='DELETE' THEN
    IF TG_TABLE_NAME='client_invoice_items' AND EXISTS (SELECT 1 FROM client_invoices WHERE id=OLD.invoice_id AND status='Draft') THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'Client finance evidence is immutable';
  END IF;
  IF TG_TABLE_NAME='client_invoices' THEN
    IF OLD.status='Draft' OR (to_jsonb(NEW)-ARRAY['status','updated_at','void_reason']) =
       (to_jsonb(OLD)-ARRAY['status','updated_at','void_reason']) AND OLD.status NOT IN ('Paid','Void') THEN RETURN NEW; END IF;
    IF OLD.status='Paid' AND NEW.status='Open'
       AND (to_jsonb(NEW)-ARRAY['status','updated_at'])=(to_jsonb(OLD)-ARRAY['status','updated_at'])
       AND EXISTS (SELECT 1 FROM client_manual_payment_reversals r
         WHERE r.org_id=OLD.org_id AND r.invoice_id=OLD.id AND r.created_at=NEW.updated_at)
       AND client_manual_paid_total(OLD.org_id,OLD.id)+COALESCE((SELECT SUM(amount_minor) FROM client_payments
         WHERE org_id=OLD.org_id AND invoice_id=OLD.id AND status='Paid'),0)<OLD.total_minor THEN RETURN NEW; END IF;
  ELSIF TG_TABLE_NAME='client_invoice_items' THEN
    IF EXISTS (SELECT 1 FROM client_invoices WHERE id=NEW.invoice_id AND status='Draft') THEN RETURN NEW; END IF;
  ELSIF TG_TABLE_NAME='client_agreement_versions' THEN
    IF (to_jsonb(NEW)-ARRAY['published_at','published_by','withdrawn_at','withdrawn_by','withdrawal_reason']) =
       (to_jsonb(OLD)-ARRAY['published_at','published_by','withdrawn_at','withdrawn_by','withdrawal_reason'])
       AND (OLD.published_at IS NULL OR (NEW.published_at,NEW.published_by) IS NOT DISTINCT FROM (OLD.published_at,OLD.published_by))
       AND OLD.withdrawn_at IS NULL THEN RETURN NEW; END IF;
  ELSIF TG_TABLE_NAME='client_payments' THEN
    IF OLD.status<>'Paid' AND (to_jsonb(NEW)-ARRAY['status','provider_session','provider_reference','checkout_url','expiry_at','confirmed_at','receipt_number','updated_at']) =
       (to_jsonb(OLD)-ARRAY['status','provider_session','provider_reference','checkout_url','expiry_at','confirmed_at','receipt_number','updated_at'])
       AND (OLD.provider_session IS NULL OR NEW.provider_session IS NOT DISTINCT FROM OLD.provider_session)
       AND (OLD.provider_reference IS NULL OR NEW.provider_reference IS NOT DISTINCT FROM OLD.provider_reference) THEN RETURN NEW; END IF;
  END IF;
  RAISE EXCEPTION 'Client finance evidence is immutable';
END;
$$;
