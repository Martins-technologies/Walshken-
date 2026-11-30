CREATE TABLE staff_web_push_subscriptions (
  id text PRIMARY KEY,
  org_id text NOT NULL,
  employee_id text NOT NULL,
  session_id text NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  endpoint_hash text NOT NULL,
  key_id text NOT NULL,
  encrypted_subscription text NOT NULL,
  FOREIGN KEY (org_id,employee_id) REFERENCES employees(org_id,id),
  UNIQUE(org_id,endpoint_hash),
  UNIQUE(employee_id,session_id)
);
CREATE INDEX staff_web_push_employee ON staff_web_push_subscriptions(org_id,employee_id);

CREATE TABLE staff_web_push_queue (
  subscription_id text NOT NULL REFERENCES staff_web_push_subscriptions(id) ON DELETE CASCADE,
  notification_id text NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
  org_id text NOT NULL REFERENCES organizations(id),
  queued_at text NOT NULL,
  due_at text NOT NULL,
  lease text,
  attempts integer NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 3),
  PRIMARY KEY(subscription_id,notification_id)
);
CREATE INDEX staff_web_push_due ON staff_web_push_queue(org_id,due_at,queued_at);

ALTER TABLE staff_web_push_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_web_push_queue ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON staff_web_push_subscriptions, staff_web_push_queue FROM PUBLIC;

CREATE FUNCTION walshken_enqueue_staff_web_push() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $push$
BEGIN
  IF TG_TABLE_SCHEMA='public' AND (to_jsonb(NEW)->>'release_stage' IS DISTINCT FROM 'production' OR
    current_user NOT IN ('postgres','walshken_production_app')) THEN
    RETURN NEW;
  END IF;
  -- Installing the schema does not interrupt in-app alerts before runtime grants are applied.
  IF NOT has_table_privilege(current_user,format('%I.staff_web_push_subscriptions',TG_TABLE_SCHEMA),'SELECT')
    OR NOT has_table_privilege(current_user,format('%I.staff_web_push_queue',TG_TABLE_SCHEMA),'INSERT')
    OR NOT has_table_privilege(current_user,format('%I.sessions',TG_TABLE_SCHEMA),'SELECT') THEN
    RETURN NEW;
  END IF;
  EXECUTE format(
    'INSERT INTO %1$I.staff_web_push_queue(subscription_id,notification_id,org_id,queued_at,due_at)
     SELECT s.id,$1,e.org_id,$3,$3 FROM %1$I.staff_web_push_subscriptions s
     JOIN %1$I.employees e ON e.org_id=s.org_id AND e.id=s.employee_id
     JOIN %1$I.sessions a ON a.id=s.session_id AND a.employee_id=e.id
     WHERE s.employee_id=$2 AND e.status=''Active'' AND e.employment_status<>''Ended''
       AND a.ended_at IS NULL AND a.expires_at>$3 ON CONFLICT DO NOTHING',TG_TABLE_SCHEMA)
  USING NEW.id,NEW.employee_id,NEW.created_at;
  RETURN NEW;
END;
$push$;
REVOKE ALL ON FUNCTION walshken_enqueue_staff_web_push() FROM PUBLIC;
CREATE TRIGGER staff_web_push_enqueue AFTER INSERT ON notifications FOR EACH ROW WHEN(NEW.read_at IS NULL)
  EXECUTE FUNCTION walshken_enqueue_staff_web_push();
