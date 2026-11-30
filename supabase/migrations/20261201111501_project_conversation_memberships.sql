ALTER TABLE public.conversation_members ADD COLUMN project_managed boolean NOT NULL DEFAULT false;
INSERT INTO public.conversation_members(id,conversation_id,employee_id,project_managed)
SELECT gen_random_uuid()::text,c.id,a.employee_id,true
FROM public.conversations c
JOIN public.project_assignments a ON a.org_id=c.org_id AND a.project_id=c.project_id AND a.unassigned_at IS NULL
JOIN public.employees e ON e.org_id=c.org_id AND e.id=a.employee_id AND e.role<>'guest'
  AND e.status='Active' AND e.employment_status<>'Ended'
WHERE c.kind='Project' AND c.status IN ('Active','Pending') AND c.department_id IS NULL AND c.country IS NULL
  AND (c.closes_at IS NULL OR c.closes_at>to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
ON CONFLICT (conversation_id,employee_id) DO NOTHING;
