CREATE TABLE client_case_inquiries (
  inquiry_id text PRIMARY KEY REFERENCES inquiries(id),
  org_id text NOT NULL,
  case_id text NOT NULL,
  customer_id text NOT NULL,
  linked_by text NOT NULL,
  linked_at text NOT NULL,
  FOREIGN KEY (org_id,case_id) REFERENCES client_cases(org_id,id),
  FOREIGN KEY (case_id,customer_id) REFERENCES client_cases(id,customer_id),
  FOREIGN KEY (org_id,linked_by) REFERENCES employees(org_id,id)
);
CREATE INDEX client_case_inquiries_case_lookup ON client_case_inquiries(org_id,case_id,linked_at DESC);

CREATE FUNCTION guard_client_case_inquiry() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'Case inquiry link history is immutable';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM inquiries i JOIN customers c ON c.id=NEW.customer_id
    WHERE i.id=NEW.inquiry_id AND i.kind='inquiry'
      AND (i.customer_id=c.id OR (i.customer_id IS NULL AND lower(i.email)=lower(c.email)))
  ) THEN
    RAISE EXCEPTION 'Case inquiry does not belong to this applicant';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER client_case_inquiry_history BEFORE INSERT OR UPDATE OR DELETE ON client_case_inquiries
  FOR EACH ROW EXECUTE FUNCTION guard_client_case_inquiry();

ALTER TABLE client_case_inquiries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON client_case_inquiries FROM PUBLIC;
CREATE POLICY client_case_inquiries_staff_only ON client_case_inquiries AS RESTRICTIVE FOR ALL TO PUBLIC
  USING (NULLIF(current_setting('walshken.client_customer_id',true),'') IS NULL)
  WITH CHECK (NULLIF(current_setting('walshken.client_customer_id',true),'') IS NULL);
