import { assertCaseFileOpen, recordCaseEvent, staffCaseFor } from "./client-cases";
import { notifyClient } from "./client-notifications";
import { clientDocumentCategories, type ClientDocumentTemplate } from "./client-document-types";
import { all, audit, fail, id, integer, json, now, one, pick, run, str, type Actor, type Db } from "./server";

const expiredDocument = `d.verified_expiry_on IS NOT NULL
  AND d.verified_expiry_on < CURRENT_DATE
  AND d.verified_expiry_version=(SELECT MAX(v.version) FROM client_document_versions v WHERE v.document_id=d.id)`;

const requirementDocuments = `LEFT JOIN LATERAL (
  SELECT COUNT(*)::int AS active_count,
    COALESCE(BOOL_OR(d.review_status='Accepted' AND NOT (${expiredDocument})),false) AS verified,
    COALESCE(BOOL_OR(d.review_status='Accepted' AND (${expiredDocument})),false) AS expired,
    COALESCE(BOOL_OR(d.review_stage='Under review'),false) AS under_review,
    COALESCE(BOOL_OR(d.review_stage='Rejected'),false) AS rejected
  FROM client_documents d
  WHERE d.org_id=q.org_id AND d.case_id=q.case_id AND d.request_id=q.id AND d.applicant_visible
    AND d.deleted_at IS NULL AND (q.expected_category IS NULL OR d.category=q.expected_category)
    AND NOT EXISTS (SELECT 1 FROM client_document_disposals disposal
      WHERE disposal.document_id=d.id AND disposal.status IN ('Approved','Disposed'))
) evidence ON true`;

export function caseDocumentChecklistSummary(db:Db,orgId:string,caseId:string) {
  return one<{required:number;verified:number}>(db,`SELECT COUNT(*)::int AS required,
    COUNT(*) FILTER (WHERE q.status='Accepted' AND evidence.verified)::int AS verified
    FROM client_case_document_requests q ${requirementDocuments}
    WHERE q.org_id=? AND q.case_id=? AND q.status<>'Cancelled'`,orgId,caseId)
    .then(counts=>counts??{required:0,verified:0});
}

export function upgradedDocumentChecklist(db:Db,orgId:string,caseId:string) {
  return all(db,`SELECT q.id,q.title,q.instructions,q.due_on::text AS due_on,q.status,q.expected_category,
    CASE WHEN q.status='Replacement requested' AND evidence.rejected THEN 'Rejected'
      WHEN q.status='Replacement requested' THEN 'Replacement requested'
      WHEN q.status='Open' OR evidence.active_count=0 THEN 'Awaiting upload'
      WHEN q.status='Accepted' AND evidence.verified THEN 'Verified'
      WHEN q.status='Accepted' AND evidence.expired THEN 'Expired'
      WHEN evidence.under_review THEN 'Under review' ELSE 'Uploaded' END AS checklist_status,
    q.status IN ('Open','Replacement requested') OR evidence.active_count=0
      OR (q.status='Accepted' AND evidence.expired AND NOT evidence.verified) AS needs_submission
    FROM client_case_document_requests q ${requirementDocuments}
    WHERE q.org_id=? AND q.case_id=? AND q.status<>'Cancelled'
    ORDER BY q.due_on NULLS LAST,q.created_at DESC,q.id LIMIT 200`,orgId,caseId);
}

export type DocumentTemplateScope = {org_id:string;service:string;application_type?:string};
export function caseDocumentTemplates(db:Db,row:DocumentTemplateScope,includeInactive:boolean) {
  return all<ClientDocumentTemplate>(db,`SELECT id,title,instructions,expected_category,due_days,enabled,revision
    FROM client_case_document_templates WHERE org_id=? AND service=? AND application_type=? AND (enabled OR ?)
    ORDER BY title, id`,row.org_id,row.service,row.application_type??"",includeInactive);
}

export async function changeCaseDocumentTemplate(db:Db,actor:Actor,action:string,data:Record<string,unknown>) {
  const caseId=str(data.case,"case",80);
  if(action==="template-save"&&actor.role!=="super_admin")return fail(403,"Super Admin access is required.");
  return db.transaction(async tx=>{
    if(action==="template-save")await one(tx,"SELECT id FROM organizations WHERE id=? FOR UPDATE",actor.org_id);
    const row=await staffCaseFor(tx,actor,caseId,true),applicationType=row.application_type??"";
    if(action==="template-apply"){
      assertCaseFileOpen(row);
      const time=now();
      const added=await all<{id:string}>(tx,`INSERT INTO client_case_document_requests
        (id,org_id,case_id,title,instructions,due_on,expected_category,created_by,created_at,updated_at,template_id)
        SELECT gen_random_uuid()::text,template.org_id,?,template.title,template.instructions,
          (CURRENT_TIMESTAMP AT TIME ZONE org.time_zone)::date + template.due_days,
          template.expected_category,?,?,?,template.id
        FROM client_case_document_templates template JOIN organizations org ON org.id=template.org_id
        WHERE template.org_id=? AND template.service=? AND template.application_type=? AND template.enabled
          AND NOT EXISTS (SELECT 1 FROM client_case_document_requests existing
            WHERE existing.org_id=template.org_id AND existing.case_id=?
              AND existing.status<>'Cancelled' AND lower(existing.title)=lower(template.title))
        ON CONFLICT (org_id,case_id,template_id) WHERE template_id IS NOT NULL DO NOTHING RETURNING id`,
        row.id,actor.id,time,time,row.org_id,row.service,applicationType,row.id);
      if(added.length){
        await recordCaseEvent(tx,row,"Document checklist applied",{employeeId:actor.id});
        await audit(tx,actor,"Client document checklist applied","client case",row.id).run();
        await notifyClient(tx,row.customer_id,{type:"document",title:"New documents requested",body:"Open your case checklist for the documents and due dates.",
          href:"/customer/documents?case="+encodeURIComponent(row.id),dedupeKey:"template-requests:"+added[0].id});
      }
      return json({ok:true,added:added.length,message:added.length?`${added.length} document requirements added.`:"No additional requirements from this template."});
    }

    const target=str(data.template,"document template",80,false),title=str(data.title,"requirement title",150);
    const instructions=str(data.instructions,"client instructions",2000),dueDays=integer(data.dueDays,"days until due",0,366);
    const category=data.expectedCategory?pick(data.expectedCategory,clientDocumentCategories,"document category"):null;
    const enabled=data.enabled===true,stamp=now();
    if(await one(tx,`SELECT id FROM client_case_document_templates WHERE org_id=? AND service=? AND application_type=?
      AND lower(title)=lower(?) AND id<>?`,row.org_id,row.service,applicationType,title,target))return fail(409,"This template already includes that document.");
    if(target){
      const revision=integer(data.revision,"template revision",0,1_000_000);
      const saved=await one(tx,`UPDATE client_case_document_templates
        SET title=?,instructions=?,expected_category=?,due_days=?,enabled=?,updated_by=?,updated_at=?,revision=revision+1
        WHERE id=? AND org_id=? AND service=? AND application_type=? AND revision=? RETURNING id`,
        title,instructions,category,dueDays,enabled,actor.id,stamp,target,row.org_id,row.service,applicationType,revision);
      if(!saved)return fail(409,"Reload the template before editing it.");
    }else{
      await run(tx,`INSERT INTO client_case_document_templates(id,org_id,service,application_type,title,instructions,expected_category,due_days,enabled,updated_by,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)`,id(),row.org_id,row.service,applicationType,title,instructions,category,dueDays,enabled,actor.id,stamp);
    }
    await audit(tx,actor,target?"Client document template updated":"Client document template created","client case",row.id).run();
    return json({ok:true,message:"Document requirement saved to the template."});
  });
}
