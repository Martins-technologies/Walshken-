-- Run after the status migration only in the authorized production rollout.
DO $$
BEGIN
  IF current_schema() <> 'public' OR to_regrole('walshken_production_app') IS NULL
    OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.staff_chat_presence_preferences'::regclass) THEN
    RAISE EXCEPTION 'The scoped staff presence runtime is unavailable';
  END IF;
  GRANT SELECT (manual_status,status_text), INSERT (manual_status,status_text),
    UPDATE (manual_status,status_text) ON public.staff_chat_presence_preferences TO walshken_production_app;
END $$;
