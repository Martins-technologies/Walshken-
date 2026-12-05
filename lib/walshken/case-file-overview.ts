import { staffCaseScope, type ClientCase } from "./client-cases";
import { caseDocumentChecklistSummary } from "./client-documents";
import { caseFinancialTotals } from "./client-finance";
import { caseFollowupOverview } from "./client-case-followups";
import { all, fail, one, type Actor, type Db } from "./server";

export type CaseTimelineEvent = {
  id: string;
  category: "Case" | "Documents" | "Payments" | "Follow-ups" | "Application";
  title: string;
  description: string | null;
  occurred_at: string;
  actor: string | null;
  visibility: "Client" | "Staff";
};

type TimelineCursor = Pick<CaseTimelineEvent, "id" | "occurred_at">;
const pageSize = 25;

export function readCaseTimelineCursor(value: string | null): TimelineCursor | null {
  if (!value) return null;
  try {
    if (value.length > 720) throw new Error();
    const [occurred_at, id, extra] = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    if (extra !== undefined || typeof occurred_at !== "string" || typeof id !== "string"
      || !/^\d{4}-\d\d-\d\d(?:T[\d:.]+Z)?$/.test(occurred_at) || !Number.isFinite(Date.parse(occurred_at))
      || id.length > 200) throw new Error();
    return { occurred_at, id };
  } catch {
    return fail(400, "Refresh the case before loading more activity.");
  }
}

// Client history is projected exclusively from shared records. Raw audit rows carry
// private notes, employee identities and internal events and never enter this query.
const sharedTimeline = `
  SELECT 'case:'||c.id AS id,'Case' AS category,'Enquiry logged' AS title,NULL::text AS description,
    COALESCE(c.submitted_at,c.created_at) AS occurred_at,NULL::text AS actor,'Client' AS visibility
    FROM target c
  UNION ALL
  SELECT 'update:'||u.id,'Application',u.title,u.body,u.decided_at,NULL,'Client'
    FROM client_case_updates u JOIN target c ON (u.org_id,u.case_id)=(c.org_id,c.id)
    WHERE u.decision='Published'
  UNION ALL
  SELECT 'milestone:'||m.id,'Application',m.stage_title,m.details,m.decided_at,NULL,'Client'
    FROM client_case_milestones m JOIN target c ON (m.org_id,m.case_id)=(c.org_id,c.id)
    WHERE m.decision='Published'
  UNION ALL
  SELECT 'requirement:'||q.id,'Documents','Document requested',q.title,q.created_at,NULL,'Client'
    FROM client_case_document_requests q JOIN target c ON (q.org_id,q.case_id)=(c.org_id,c.id)
    WHERE q.status<>'Cancelled'
`;

const applicantTimeline = `
  UNION ALL
  SELECT 'file:'||v.id,'Documents',CASE WHEN v.version=1 THEN 'Document uploaded' ELSE 'Document replaced' END,
    d.category,v.submitted_at,NULL,'Client'
    FROM client_document_versions v JOIN target c ON (v.org_id,v.case_id)=(c.org_id,c.id)
    JOIN client_documents d ON (d.id,d.org_id,d.case_id,d.customer_id)=(v.document_id,v.org_id,v.case_id,v.customer_id)
    WHERE d.applicant_visible AND d.deleted_at IS NULL
  UNION ALL
  SELECT 'verified:'||n.id,'Documents','Document verified',d.category,n.created_at,NULL,'Client'
    FROM client_document_versions v JOIN target c ON (v.org_id,v.case_id)=(c.org_id,c.id)
    JOIN client_documents d ON (d.id,d.org_id,d.case_id,d.customer_id)=(v.document_id,v.org_id,v.case_id,v.customer_id)
    JOIN client_notifications n ON n.customer_id=d.customer_id AND n.type='document'
      AND n.dedupe_key IN ('review:'||v.id||':Verified','review:'||v.id||':Accepted')
    WHERE d.applicant_visible AND d.deleted_at IS NULL
  UNION ALL
  SELECT 'case-notice:'||n.id,'Case',n.title,NULL,n.created_at,NULL,'Client'
    FROM target c JOIN client_notifications n ON n.customer_id=c.customer_id
      AND n.href='/customer/cases'||chr(63)||'case='||c.id
    WHERE n.type='case' AND n.dedupe_key LIKE 'case-lifecycle:%' AND n.title IN ('Case closed','Case reopened')
`;

const sharedFinanceTimeline = `
  UNION ALL
  SELECT 'invoice:'||i.id,'Payments','Invoice issued',i.invoice_number,i.issue_on,NULL,'Client'
    FROM client_invoices i JOIN target c ON (i.org_id,i.case_id)=(c.org_id,c.id)
    WHERE i.status<>'Draft'
  UNION ALL
  SELECT 'provider-payment:'||p.id,'Payments','Online payment confirmed',i.invoice_number,p.confirmed_at,NULL,'Client'
    FROM client_payments p JOIN client_invoices i ON (p.org_id,p.invoice_id)=(i.org_id,i.id)
    JOIN target c ON (i.org_id,i.case_id)=(c.org_id,c.id)
    WHERE i.status<>'Draft' AND p.status='Paid'
  UNION ALL
  SELECT 'manual-payment:'||p.id,'Payments','Payment recorded by Walshken',i.invoice_number,p.created_at,NULL,'Client'
    FROM client_manual_payments p JOIN client_invoices i ON (p.org_id,p.invoice_id)=(i.org_id,i.id)
    JOIN target c ON (i.org_id,i.case_id)=(c.org_id,c.id)
    WHERE i.status<>'Draft'
  UNION ALL
  SELECT 'reversal:'||r.id,'Payments','Previously recorded payment reversed',i.invoice_number,r.created_at,NULL,'Client'
    FROM client_manual_payment_reversals r JOIN client_invoices i ON (r.org_id,r.invoice_id)=(i.org_id,i.id)
    JOIN target c ON (i.org_id,i.case_id)=(c.org_id,c.id)
    WHERE i.status<>'Draft'
  UNION ALL
  SELECT 'signature:'||r.version_id,'Application','Agreement signed',NULL,r.responded_at,NULL,'Client'
    FROM client_agreement_responses r JOIN client_agreement_versions v ON (r.org_id,r.version_id)=(v.org_id,v.id)
    JOIN client_agreements g ON (v.org_id,v.agreement_id)=(g.org_id,g.id)
    JOIN target c ON (g.org_id,g.case_id)=(c.org_id,c.id)
    WHERE r.decision='Signed' AND v.published_at IS NOT NULL
`;

const staffTimeline = `
  UNION ALL
  SELECT 'audit:'||a.id,'Case',a.event,NULL,a.created_at,COALESCE(e.name,p.name),'Staff'
    FROM client_case_events a JOIN target c ON (a.org_id,a.case_id)=(c.org_id,c.id)
    LEFT JOIN employees e ON (e.org_id,e.id)=(a.org_id,a.employee_id)
    LEFT JOIN customers p ON p.id=a.customer_id
    WHERE a.event NOT IN ('Staff opened a case','Client submitted a case','Case closed','Case reopened',
      'Application filing recorded','Application update recorded','Application information request recorded','Application decision recorded')
  UNION ALL
  SELECT 'inquiry:'||i.id,'Case','Website enquiry received','Enquiry '||upper(left(i.id,8)),i.created_at,NULL,'Staff'
    FROM client_case_inquiries link JOIN target c ON (link.org_id,link.case_id)=(c.org_id,c.id)
    JOIN inquiries i ON i.id=link.inquiry_id
  UNION ALL
  SELECT 'doc-audit:'||a.id,'Documents','Document '||lower(a.action),d.category,a.occurred_at,
    CASE WHEN a.staff_id IS NULL THEN p.name ELSE e.name END,
    CASE WHEN d.applicant_visible AND a.action IN ('Uploaded','Replaced') THEN 'Client' ELSE 'Staff' END
    FROM client_document_events a JOIN target c ON (a.org_id,a.case_id)=(c.org_id,c.id)
    JOIN client_documents d ON (d.org_id,d.case_id,d.id)=(a.org_id,a.case_id,a.document_id)
    JOIN customers p ON p.id=a.customer_id
    LEFT JOIN employees e ON (e.org_id,e.id)=(a.org_id,a.staff_id)
  UNION ALL
  SELECT 'followup:'||a.id,'Follow-ups','Follow-up '||lower(a.action),f.title,
    to_char(a.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),e.name,'Staff'
    FROM client_case_followup_events a JOIN target c ON (a.org_id,a.case_id)=(c.org_id,c.id)
    JOIN client_case_followups f ON (f.org_id,f.case_id,f.id)=(a.org_id,a.case_id,a.followup_id)
    LEFT JOIN employees e ON (e.org_id,e.id)=(a.org_id,a.employee_id)
`;

const staffFilingTimeline = `
  UNION ALL
  SELECT 'filing:'||f.id,'Application',f.title,f.status_label,
    to_char(f.occurred_at::timestamptz AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),e.name,'Staff'
    FROM client_case_filings f JOIN target c ON (f.org_id,f.case_id)=(c.org_id,c.id)
    LEFT JOIN employees e ON (e.org_id,e.id)=(f.org_id,f.recorded_by)
  UNION ALL
  SELECT 'closure:'||cl.id,'Case','Case '||lower(cl.action),NULL,
    to_char(cl.recorded_at::timestamptz AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),e.name,'Staff'
    FROM client_case_closures cl JOIN target c ON (cl.org_id,cl.case_id)=(c.org_id,c.id)
    LEFT JOIN employees e ON (e.org_id,e.id)=(cl.org_id,cl.recorded_by)
`;

const staffFinanceTimeline = `
  UNION ALL
  SELECT 'finance-audit:'||a.id,'Payments',a.action,NULL,a.created_at,COALESCE(e.name,signer.name),
    CASE WHEN a.action IN ('Invoice issued','Manual payment recorded','Manual payment reversed','Payment verified','Agreement signed')
      THEN 'Client' ELSE 'Staff' END
    FROM client_finance_activity a JOIN target c ON (a.org_id,a.case_id)=(c.org_id,c.id)
    LEFT JOIN employees e ON (e.org_id,e.id)=(a.org_id,a.employee_id)
    LEFT JOIN customers signer ON signer.id=c.customer_id AND a.action IN ('Agreement signed','Agreement declined')
`;

async function caseTimeline(db: Db, row: ClientCase, cursor: TimelineCursor | null, staff: boolean, finance: boolean) {
  const events = await all<CaseTimelineEvent>(db, `WITH target AS (
      SELECT id,org_id,customer_id,created_at,submitted_at FROM client_cases WHERE org_id=? AND id=? AND customer_id=?
    ), activity AS (${sharedTimeline}
      ${finance && !staff ? sharedFinanceTimeline : ""}
      ${staff ? staffTimeline + staffFilingTimeline : applicantTimeline}
      ${staff && finance ? staffFinanceTimeline : ""}
    ) SELECT * FROM activity WHERE occurred_at IS NOT NULL
      AND (?::text IS NULL OR (occurred_at,id) < (?::text,?::text))
    ORDER BY occurred_at DESC,id DESC LIMIT ?`,
    row.org_id, row.id, row.customer_id, cursor?.occurred_at ?? null, cursor?.occurred_at ?? null, cursor?.id ?? null, pageSize + 1);
  const last = events[pageSize - 1];
  return {
    events: events.slice(0, pageSize),
    nextCursor: events.length > pageSize
      ? Buffer.from(JSON.stringify([last.occurred_at, last.id])).toString("base64url") : null,
  };
}

export async function caseFileOverview(db: Db, row: ClientCase, cursor: TimelineCursor | null, actor?: Actor) {
  // Extra case team access does not grant access to invoices or receipts.
  const scope = actor ? staffCaseScope(actor, "c", "finance") : null;
  const finance = !scope || Boolean(await one(db, `SELECT c.id FROM client_cases c
    WHERE c.org_id=? AND c.id=? AND ${scope.sql}`, row.org_id, row.id, ...scope.args));
  const timeline = await caseTimeline(db, row, cursor, Boolean(actor), finance);
  if (cursor) return { timeline };
  const [documents, finances, followups, filing] = await Promise.all([
    caseDocumentChecklistSummary(db, row.org_id, row.id),
    finance ? caseFinancialTotals(db, row) : null,
    actor ? caseFollowupOverview(db, row) : null,
    actor ? one<{ title: string; status_label: string; occurred_at: string }>(db, `SELECT title,status_label,
      to_char(occurred_at::timestamptz AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS occurred_at
      FROM client_case_filings WHERE org_id=? AND case_id=? ORDER BY occurred_at DESC,id DESC LIMIT 1`,row.org_id,row.id) : null,
  ]);
  return { timeline, documents, finances, followups, filing, lastActivity: timeline.events[0]?.occurred_at ?? row.created_at };
}
