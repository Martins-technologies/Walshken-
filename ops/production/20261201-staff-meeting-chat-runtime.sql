-- Review separately before production rollout. For Preview only the isolated
-- runtime should have existing scoped SELECT/INSERT on its conversation table.
DO $$
BEGIN
  IF current_schema() <> 'public' OR to_regrole('walshken_production_app') IS NULL
    OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.conversations'::regclass) THEN
    RAISE EXCEPTION 'The scoped production conversation runtime is unavailable';
  END IF;
  GRANT SELECT (meeting_id), INSERT (meeting_id) ON public.conversations TO walshken_production_app;
END $$;
