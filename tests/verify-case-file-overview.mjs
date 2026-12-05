import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { GET as caseFile } from "../app/api/client-case-file/route.ts";
import { GET as caseworkRead, POST as casework } from "../app/api/client-casework/route.ts";
import { GET as lifecycleRead, POST as lifecycleWrite } from "../app/api/client-case-lifecycle/route.ts";
import { POST as submitCase } from "../app/api/client-cases/route.ts";
import { GET as documentRead, POST as documentWrite } from "../app/api/client-documents/[action]/route.ts";
import { GET as clientFinance, POST as signAgreement } from "../app/api/client-finance/route.ts";
import { POST as financeWrite } from "../app/api/client-finance/staff/route.ts";
import { POST as followupWrite } from "../app/api/client-case-followups/route.ts";
import { workspaceDatabase } from "../lib/walshken/database.ts";
import { withClientDb } from "../lib/walshken/client-feature.ts";
import { buildCaseFileUpgrade } from "../ops/preview/build-case-file-upgrade.mjs";
import { buildPreviewSql } from "../ops/preview/build-client-preview.mjs";

assert.equal(process.env.NODE_ENV, "test");
assert.equal(process.env.DATABASE_URL, undefined, "This suite only uses an in-memory QA database");
Object.assign(process.env, {
  WALSHKEN_CLIENT_PORTAL_ENABLED: "1",
  WALSHKEN_CASE_FILE_ENABLED: "1",
  WALSHKEN_REQUIRE_STAFF_MFA: "0",
  VERCEL_ENV: "preview",
  WALSHKEN_CLIENT_PREVIEW_DB_OBJECTS: "1",
  WALSHKEN_CLIENT_MALWARE_SCANNING_REQUIRED: "0",
  WALSHKEN_INTEGRATION_KEY_V2: randomBytes(32).toString("base64"),
});

const pglite = new PGlite();
const schema = "walshken_client_qa";
const runtime = "walshken_client_qa_runtime";
const site = "https://case-file.walshken.test";
const now = new Date().toISOString();
const sessionEnd = new Date(Date.now() + 3_600_000).toISOString();
const due = new Date(Date.now() + 7 * 86_400_000).toISOString();
const digest = value => createHash("sha256").update(value).digest("hex");

// Every HTTP handler queries as the real scoped QA application role. The
// database remains ephemeral, including fixtures and the private file objects.
function adapter(connection) {
  return {
    async query(statement, values) {
      const result = await connection.query(statement, values);
      return { rows: result.rows, count: result.affectedRows ?? 0 };
    },
    transaction(work) {
      return connection.transaction
        ? connection.transaction(transaction => work(adapter(transaction)))
        : work(adapter(connection));
    },
  };
}

async function staff(name, role = "employee") {
  const id = randomUUID(), session = randomUUID() + randomUUID();
  await pglite.query(`INSERT INTO ${schema}.employees(id,org_id,employee_no,name,email,role)
    VALUES($1,'walshken',$1,$2,$3,$4)`, [id,name,id+"@staff.example.test",role]);
  await pglite.query(`INSERT INTO ${schema}.sessions(id,employee_id,expires_at,agent)
    VALUES($1,$2,$3,'Isolated case QA')`, [digest(session),id,sessionEnd]);
  return { id, name, cookie:"walshken_session="+session };
}

async function client(name) {
  const id = randomUUID(), session = randomBytes(32).toString("hex");
  await pglite.query(`INSERT INTO ${schema}.customers(id,name,email,password_hash,email_verified_at)
    VALUES($1,$2,$3,'unused-fixture-password',$4)`, [id,name,id+"@client.example.test",now]);
  await pglite.query(`INSERT INTO ${schema}.customer_sessions(id,customer_id,expires_at,session_ref,created_at,last_seen_at,
    idle_expires_at,reauthenticated_at,device_label,device_digest)
    VALUES($1,$2,$3,$4,$5,$5,$3,$5,'Isolated case QA','fixture')`, [digest(session),id,sessionEnd,randomUUID(),now]);
  return { id, name, cookie:"walshken_customer="+session };
}

async function call(handler, path, actor, expected, body, context) {
  const headers = new Headers({ origin:site });
  if (actor) headers.set("cookie",actor.cookie);
  const form = body instanceof FormData;
  if (body && !form) headers.set("content-type","application/json");
  const response = await handler(new Request(site+path,{
    headers, method:body ? "POST" : "GET",
    body:body ? (form ? body : JSON.stringify(body)) : undefined,
  }), context);
  assert.equal(response.status,expected,`${path}: ${await response.clone().text().then(text=>text.slice(0,400))}`);
  assert.match(response.headers.get("cache-control"),/no-store/);
  return response;
}
const json = async (...args) => (await call(...args)).json();
const overview = (caseId, actor, audience, expected=200, cursor) => json(caseFile,
  "/api/client-case-file?" + new URLSearchParams({case:caseId,audience,...(cursor?{cursor}:{})}),actor,expected);
const finance = (caseId, actor, data, expected=200) => json(financeWrite,"/api/client-finance/staff",actor,expected,{caseId,...data});
const docs = (caseId, action, actor, body, expected=200, scope="client", extra={}) => call(
  body?documentWrite:documentRead,"/api/client-documents/"+action+"?"+new URLSearchParams({case:caseId,scope,...extra}),actor,
  expected,body,{params:Promise.resolve({action})});

try {
  await pglite.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE ROLE walshken_production_app;");
  await pglite.exec(await buildPreviewSql("baseline"));
  await pglite.exec(await buildPreviewSql("feature"));
  const upgrade = await buildCaseFileUpgrade();
  await pglite.transaction(transaction => transaction.exec(upgrade));
  const coordinator = await staff("QA Case Coordinator");
  const admin = await staff("QA Case Administrator","super_admin");
  const colleague = await staff("QA Case Team Member");
  const outsider = await staff("QA Unassigned Staff");
  const applicant = await client("QA Study Applicant");
  const otherApplicant = await client("QA Other Applicant");
  await pglite.exec(`INSERT INTO ${schema}.services(id,name,description,icon)
    VALUES('qa-assigned-immigration','Immigration','Fictional case workflow test','file')`);
  await pglite.exec(`SET ROLE ${runtime}; SET search_path TO ${schema},pg_catalog;`);
  globalThis.walshkenLocal = Promise.resolve(adapter(pglite));
  const db = workspaceDatabase();
  const query = (sql,...parameters) => db.prepare(sql,parameters);

  const first = await json(submitCase,"/api/client-cases",applicant,201,{
    action:"submit",title:"Study permit application",serviceId:"qa-assigned-immigration",country:"CA",requestId:randomUUID(),
  });
  const caseId = first.id;
  const other = await json(submitCase,"/api/client-cases",otherApplicant,201,{
    action:"submit",title:"Unrelated applicant's case",service:"Immigration",country:"CA",requestId:randomUUID(),
  });
  const websiteTime="2026-10-21T14:30:00.000Z";
  const websiteMessage="Private background from the original website enquiry.";
  const registeredEmail=applicant.id+"@client.example.test";
  const publicEnquiry=randomUUID(),registeredEnquiry=randomUUID(),newEnquiry=randomUUID(),interest=randomUUID();
  const newEmail=newEnquiry+"@client.example.test";
  await query(`INSERT INTO inquiries(id,kind,name,email,country,service,message,customer_id,created_at,status)
    VALUES(?,'inquiry','Earlier website contact',?,'CA','qa-assigned-immigration',?,NULL,?,'In review'),
          (?,'inquiry','Registered client request','older-mailbox@example.test','CA','qa-assigned-immigration',?,?,?,'Received'),
          (?,'inquiry','New website contact',?,'CA','qa-assigned-immigration',?,NULL,?,'Received'),
          (?,'interest',NULL,?,'CA','qa-assigned-immigration',NULL,NULL,?,'Received')`,
    publicEnquiry,registeredEmail,websiteMessage,websiteTime,
    registeredEnquiry,websiteMessage,applicant.id,websiteTime,
    newEnquiry,newEmail,websiteMessage,websiteTime,interest,newEmail,websiteTime).run();

  const enquiryView="/api/client-casework?view=enquiries";
  await json(caseworkRead,enquiryView,applicant,401);
  await json(caseworkRead,enquiryView,outsider,403);
  const queue=await json(caseworkRead,enquiryView+"&q=Earlier%20website",admin,200);
  assert.deepEqual(queue.rows.map(row=>row.id),[publicEnquiry]);
  assert.equal(queue.rows[0].message,websiteMessage);
  assert.equal(queue.rows[0].account_exists,true);
  const enqueue=(actor,body,status=200)=>json(casework,"/api/client-casework",actor,status,body);
  await enqueue(outsider,{action:"enquiry-attach",inquiry:registeredEnquiry,reference:first.reference},403);
  await enqueue(admin,{action:"enquiry-attach",inquiry:registeredEnquiry,reference:other.reference},404);
  await enqueue(admin,{action:"enquiry-attach",inquiry:publicEnquiry,reference:first.reference},400);
  await enqueue(admin,{action:"enquiry-attach",inquiry:publicEnquiry,reference:other.reference,confirmOwnership:true},404);
  await enqueue(admin,{action:"enquiry-attach",inquiry:interest,reference:first.reference,confirmOwnership:true},404);
  assert.equal((await enqueue(admin,{action:"enquiry-attach",inquiry:registeredEnquiry,reference:first.reference})).id,caseId);
  assert.equal((await enqueue(admin,{action:"enquiry-attach",inquiry:publicEnquiry,reference:first.reference,confirmOwnership:true})).id,caseId);
  assert.equal((await enqueue(admin,{action:"enquiry-attach",inquiry:publicEnquiry,reference:first.reference,confirmOwnership:true})).id,caseId);
  await enqueue(admin,{action:"enquiry-attach",inquiry:publicEnquiry,reference:other.reference,confirmOwnership:true},409);
  assert.equal((await query(`SELECT count(*)::int AS total FROM client_case_inquiries WHERE case_id=?`,caseId).first()).total,2);
  assert.equal((await query(`SELECT count(*)::int AS total FROM client_case_events WHERE case_id=? AND event='Website enquiry linked'`,caseId).first()).total,2);
  assert.deepEqual(await query("SELECT message,created_at,status,customer_id FROM inquiries WHERE id=?",publicEnquiry).first(),
    {message:websiteMessage,created_at:websiteTime,status:"In review",customer_id:null});
  const enquiryDetail=await json(caseworkRead,enquiryView+"&inquiry="+publicEnquiry,admin,200);
  assert.equal(enquiryDetail.rows[0].case_reference,first.reference);
  const staffCase=await json(caseworkRead,"/api/client-casework?case="+caseId,admin,200);
  assert.equal(staffCase.websiteInquiries.length,2);
  assert.equal(staffCase.websiteInquiries[0].message,websiteMessage);
  const staffTimeline=(await overview(caseId,admin,"staff")).timeline.events;
  assert(staffTimeline.some(row=>row.title==="Website enquiry received"&&row.occurred_at===websiteTime));
  const applicantTimeline=(await overview(caseId,applicant,"client")).timeline.events;
  assert(!JSON.stringify(applicantTimeline).includes(websiteMessage));
  assert(!applicantTimeline.some(row=>row.title==="Website enquiry received"||row.title==="Website enquiry linked"));

  const intake={action:"enquiry-create",inquiry:newEnquiry,title:"Website consultation case",
    name:"New applicant",email:"requested-override@example.test",serviceId:"qa-assigned-immigration",country:"CA",confirmOwnership:true};
  const opened=await enqueue(admin,intake,201);
  assert.equal((await enqueue(admin,intake)).id,opened.id);
  const pending=await query(`SELECT a.email,a.case_intake_pending_at,a.email_verified_at
    FROM client_cases c JOIN customers a ON a.id=c.customer_id WHERE c.id=?`,opened.id).first();
  assert.equal(pending.email,newEmail);
  assert(pending.case_intake_pending_at);
  assert.equal(pending.email_verified_at,null);
  await withClientDb(db,applicant.id,async tx=>{
    assert.deepEqual((await tx.prepare("SELECT inquiry_id FROM client_case_inquiries WHERE case_id=?",[caseId]).all()).results,[]);
  });
  await assert.rejects(query(`INSERT INTO client_case_inquiries(inquiry_id,org_id,case_id,customer_id,linked_by,linked_at)
    VALUES (?,'walshken',?,?,?,?)`,interest,other.id,otherApplicant.id,admin.id,now).run(),/does not belong/);
  await assert.rejects(query("UPDATE client_case_inquiries SET case_id=? WHERE inquiry_id=?",other.id,publicEnquiry).run(),/permission denied|immutable/);
  console.log("PASS website enquiries retain original messages, times and status with one case link, independent applicant intake, staff authority, and private RLS.");

  const caseChange = async (actor,action,data,expected=200) => {
    const { revision } = await query("SELECT revision FROM client_cases WHERE id=?",caseId).first();
    return json(casework,"/api/client-casework",actor,expected,{case:caseId,action,revision,...data});
  };
  const lifecycle = async (actor,action,data,expected=201) => {
    const { revision } = await query("SELECT revision FROM client_cases WHERE id=?",caseId).first();
    return json(lifecycleWrite,"/api/client-case-lifecycle",actor,expected,{case:caseId,action,revision,...data});
  };
  await caseChange(admin,"assign",{employee:coordinator.id,representativeName:"Walshken Case Desk",designation:"Case coordinator"});
  const settingsPath="/api/client-case-lifecycle?settings=1";
  const settings=await json(lifecycleRead,settingsPath,admin,200);
  await json(lifecycleRead,settingsPath,coordinator,403);
  await json(lifecycleRead,settingsPath,applicant,401);
  await json(lifecycleRead,"/api/client-case-lifecycle?case="+caseId,outsider,404);
  const policy={...settings.defaultPolicy,states:settings.defaultPolicy.states.map(state=>
    state.key==="submitted"?{...state,label:"Filed with authority"}:state)};
  const setting={action:"settings-save",serviceId:"qa-assigned-immigration",applicationType:"",revision:0,configuration:policy};
  const saveSetting=(actor,input,status)=>json(lifecycleWrite,"/api/client-case-lifecycle",actor,status,input);
  await saveSetting(coordinator,setting,403);
  await saveSetting(admin,{...setting,configuration:{...policy,states:policy.states.map(state=>
    state.key==="submitted"?{...state,enabled:false}:state)}},400);
  await saveSetting(admin,setting,200);
  await saveSetting(admin,setting,409);
  assert.equal((await json(lifecycleRead,settingsPath,admin,200)).policies[0].revision,1);
  assert.equal((await json(lifecycleRead,"/api/client-case-lifecycle?case="+caseId,coordinator,200)).policy.states
    .find(state=>state.key==="submitted").label,"Filed with authority");
  assert.deepEqual(await withClientDb(db,applicant.id,tx=>tx.prepare("SELECT service_id FROM client_case_workflow_settings").all()).then(data=>data.results),[]);
  await overview(caseId,undefined,"client",401);
  await overview(caseId,otherApplicant,"client",404);
  await overview(other.id,applicant,"client",404);
  await overview(caseId,outsider,"staff",404);
  await overview(caseId,applicant,"staff",401);
  const initial = await overview(caseId,applicant,"client");
  assert.equal(initial.timeline.events[0].title,"Enquiry logged");
  assert.deepEqual(initial.documents,{required:0,verified:0});

  const requirements = [
    ["Passport copy","Passport"],
    ["Proof of funds","Supporting evidence"],
    ["Study plan","Immigration document"],
    ["Admission letter","Other requested document"],
  ];
  for (const [title,category] of requirements) {
    await caseChange(coordinator,"request-document",{title,expectedCategory:category,due:due.slice(0,10),
      instructions:"Upload a current PDF to this case."});
  }
  const { results:requested } = await query("SELECT id,title,expected_category FROM client_case_document_requests WHERE case_id=?",caseId).all();
  const pdf = await PDFDocument.create(), page = pdf.addPage();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  page.drawText("Fictional document for this isolated case workflow test.",{x:40,y:730,font,size:12});
  const bytes = await pdf.save();
  async function upload(actor, requirement, scope="client") {
    const form = new FormData();
    form.set("case",caseId);
    form.set("uploadId",randomUUID());
    form.set("category",requirement?.expected_category??"Immigration document");
    form.set("file",new Blob([bytes],{type:"application/pdf"}),"fictional-case-file.pdf");
    if (requirement) form.set("requirement",requirement.id);
    return (await docs(caseId,"upload",actor,form,201,scope)).json();
  }
  let firstDocument;
  for (const requirement of requested.filter(row=>row.title!=="Admission letter")) {
    const uploaded = await upload(applicant,requirement);
    firstDocument ??= uploaded.id;
    const version = await query("SELECT id FROM client_document_versions WHERE document_id=?",uploaded.id).first();
    await docs(caseId,"review",coordinator,{case:caseId,document:uploaded.id,version:version.id,decision:"Verified",
      internalNote:"Private document review evidence"},200,"staff");
  }
  await docs(caseId,"preview",otherApplicant,undefined,404,"client",{document:firstDocument});
  const internal = await upload(coordinator,undefined,"staff");
  await docs(caseId,"preview",applicant,undefined,404,"client",{document:internal.id});
  const checklist = await (await docs(caseId,"list",applicant)).json();
  assert.equal(checklist.requests.find(row=>row.title==="Admission letter")?.needs_submission,true);

  const invoice = await finance(caseId,admin,{action:"invoice-save",issuerName:"Walshken QA",issuerAddress:"QA test address",
    currency:"CAD",dueOn:due.slice(0,10),items:[{description:"Study permit consultation",quantity:1,unitMinor:20000,taxBps:0}]});
  await finance(caseId,admin,{action:"invoice-issue",id:invoice.id});
  const payment = {action:"manual-payment-record",id:invoice.id,entry:randomUUID(),amountMinor:15000,receivedOn:now.slice(0,10),
    method:"Bank transfer",reference:"TEST-CONFIRMED-RECEIPT",notes:"Private bookkeeper evidence",confirmed:true};
  await finance(caseId,coordinator,payment,403);
  await finance(caseId,admin,payment);
  const expectedTotals = [{currency:"CAD",invoiced_minor:"20000",received_minor:"15000",outstanding_minor:"5000"}];
  const agreement = await finance(caseId,admin,{action:"agreement-save",title:"Study application services agreement",
    issuerName:"Walshken QA",terms:"The company will prepare and review fictional applicant documents for this isolated test.",
    undertakings:"The applicant agrees to provide accurate documents."});
  await finance(caseId,admin,{action:"agreement-publish",id:agreement.id});
  const { content_hash } = await query("SELECT content_hash FROM client_agreement_versions WHERE id=?",agreement.id).first();
  await json(signAgreement,"/api/client-finance",applicant,200,
    {action:"agreement-sign",id:agreement.id,contentHash:content_hash,name:applicant.name,consent:true});

  const followup = await json(followupWrite,"/api/client-case-followups",coordinator,201,{case:caseId,action:"create",
    employee:coordinator.id,title:"Request admission letter",instructions:"Private escalation instructions",
    priority:"Normal",timeZone:"UTC",dueLocal:due.slice(0,16)});
  assert.ok(await query("SELECT id FROM notifications WHERE employee_id=? AND title='Case follow-up assigned'",coordinator.id).first());
  await caseChange(coordinator,"note",{body:"Private case assessment"});
  await caseChange(coordinator,"propose",{title:"Shared study permit update",body:"We received your supporting documents.",status:"In progress"});
  const update = await query("SELECT id FROM client_case_updates WHERE case_id=? AND decision='Pending'",caseId).first();
  await caseChange(admin,"review",{update:update.id,decision:"Published",reviewNote:"Private approval reason"});
  await caseChange(coordinator,"propose",{title:"Staff-only pending update",body:"Private draft text"});

  const clientView = await overview(caseId,applicant,"client");
  const staffView = await overview(caseId,coordinator,"staff");
  assert.deepEqual(clientView.finances,expectedTotals);
  assert.deepEqual(staffView.finances,expectedTotals);
  assert.deepEqual(clientView.documents,{required:4,verified:3});
  assert.deepEqual(staffView.documents,clientView.documents);
  assert.equal(clientView.followups,null);
  assert.equal(staffView.followups.next?.id,followup.id);
  assert.equal(staffView.followups.next?.staffName,coordinator.name);
  const clientEvents = clientView.timeline.events;
  assert.ok(clientEvents.every(event=>event.visibility==="Client" && event.actor===null));
  for (const title of ["Enquiry logged","Invoice issued","Payment recorded by Walshken","Agreement signed","Shared study permit update"]) {
    assert.ok(clientEvents.some(event=>event.title===title),`The applicant timeline is missing ${title}`);
  }
  assert.equal(clientEvents.filter(event=>event.title==="Document verified").length,3);
  assert.ok(staffView.timeline.events.some(event=>event.category==="Follow-ups" && event.actor===coordinator.name));
  for (const term of [coordinator.name,"Private bookkeeper evidence","Private case assessment","Private approval reason",
    "Private escalation instructions","Staff-only pending update",internal.id,"Unrelated applicant's case"]) {
    assert.ok(!JSON.stringify(clientView).includes(term),`Private material appeared in the applicant case file: ${term}`);
  }

  await caseChange(admin,"team-assign",{employee:colleague.id,canViewFinance:false});
  const restricted = await overview(caseId,colleague,"staff");
  assert.equal(restricted.finances,null);
  assert.equal(restricted.timeline.events.some(event=>event.category==="Payments"),false);
  await caseChange(admin,"team-assign",{employee:colleague.id,canViewFinance:true});
  assert.deepEqual((await overview(caseId,colleague,"staff")).finances,expectedTotals);
  await caseChange(admin,"team-remove",{employee:colleague.id});
  await overview(caseId,colleague,"staff",404);

  await withClientDb(db,applicant.id,async tx=>{
    for (const table of ["client_case_notes","client_document_events","client_finance_activity","client_document_review_notes",
      "client_case_followups","client_case_followup_events","client_case_team_members"]) {
      const { count } = await tx.prepare(`SELECT COUNT(*)::int AS count FROM ${table}`,[]).first();
      assert.equal(count,0,`Direct customer role must not see internal ${table}`);
    }
    const {case_count} = await tx.prepare("SELECT count(*)::int AS case_count FROM client_cases",[]).first();
    assert.equal(case_count,1);
  });
  assert.deepEqual((await json(clientFinance,"/api/client-finance?summary=1",applicant,200)).balances,
    [{currency:"CAD",amount_minor:"5000",invoices:1}]);
  await json(signAgreement,"/api/client-finance",applicant,400,{action:"manual-payment-record"});

  await json(followupWrite,"/api/client-case-followups",coordinator,200,{case:caseId,action:"status",id:followup.id,
    status:"Completed",revision:1});
  for (let i=0;i<30;i++) await caseChange(coordinator,"note",{body:`Internal case activity ${i+1}`});
  const count = await query("SELECT count(*)::int AS count FROM client_case_events WHERE case_id=?",caseId).first();
  assert.ok(count.count>30,"Timeline history must come from recorded actions");
  const recent = await overview(caseId,coordinator,"staff");
  assert.equal(recent.timeline.events.length,25);
  assert.ok(recent.timeline.nextCursor);
  const older = await overview(caseId,coordinator,"staff",200,recent.timeline.nextCursor);
  const eventIds = [...recent.timeline.events,...older.timeline.events].map(event=>event.id);
  assert.equal(new Set(eventIds).size,eventIds.length);
  assert.ok(older.timeline.events.length>0);
  await overview(caseId,coordinator,"staff",400,"not-a-cursor");
  const clientAfter = await overview(caseId,applicant,"client");
  assert.equal(clientAfter.timeline.events.some(event=>event.category==="Follow-ups"),false);
  assert.deepEqual(clientAfter.finances,expectedTotals);

  const closure = {reason:"Work complete",notes:"Private closure evidence",workComplete:true,financeReviewed:true,
    communicationRecorded:true,communicationReference:"Applicant call recorded by case coordinator"};
  await lifecycle(coordinator,"close",closure,403);
  await lifecycle(admin,"close",closure,409);
  const application = await lifecycle(coordinator,"record",{kind:"Filing",status:"submitted",title:"Study permit application filed",
    occurredAt:now,filingReference:"FICTIONAL-APP-001",submissionMethod:"Portal",confirmationReference:"FICTIONAL-CONFIRMATION",
    documents:[firstDocument],notes:"Private submission notes"});
  await lifecycle(coordinator,"record",{kind:"Decision",status:"approved",title:"Study permit approved",occurredAt:now,
    notes:"Private decision evidence"});
  assert.match((await lifecycle(admin,"close",closure,409)).error,/Verify all required documents/);
  const missing = requested.find(row=>row.title==="Admission letter");
  const submitted = await upload(applicant,missing);
  const { id:version } = await query("SELECT id FROM client_document_versions WHERE document_id=?",submitted.id).first();
  await docs(caseId,"review",coordinator,{case:caseId,document:submitted.id,version,decision:"Verified"},200,"staff");
  assert.deepEqual((await overview(caseId,applicant,"client")).documents,{required:4,verified:4});
  assert.match((await lifecycle(admin,"close",closure,409)).error,/outstanding balance/);
  await finance(caseId,admin,{...payment,entry:randomUUID(),amountMinor:5000,reference:"TEST-FINAL-RECEIPT"});
  await lifecycle(admin,"close",closure);
  assert.equal((await query("SELECT internal_status FROM client_cases WHERE id=?",caseId).first()).internal_status,"Closed");
  await lifecycle(admin,"reopen",{reason:"New applicant instruction",notes:"Private reopening notes"});
  const filings = await json(lifecycleRead,"/api/client-case-lifecycle?case="+caseId,coordinator,200);
  assert.equal(filings.records.find(record=>record.id===application.id)?.documents?.[0].id,firstDocument);
  assert.equal(filings.records.find(record=>record.id===application.id)?.status_label,"Filed with authority");
  assert.deepEqual(filings.closures.map(record=>record.action).sort(),["Closed","Reopened"]);
  assert.equal((await query("SELECT internal_status FROM client_cases WHERE id=?",caseId).first()).internal_status,"New");
  const lastView = await overview(caseId,coordinator,"staff");
  assert.ok(lastView.timeline.events.some(event=>event.title==="Case reopened"));
  assert.ok(lastView.timeline.events.some(event=>event.title==="Case closed"));
  const finalClient = await overview(caseId,applicant,"client");
  assert.ok(!JSON.stringify(finalClient).includes("FICTIONAL-APP-001"));
  assert.ok(!JSON.stringify(finalClient).includes("Private closure evidence"));
  console.log("PASS integrated scoped QA case file: enquiry, agreement, 3/4 then 4/4 verified checklist, CAD 200/150/50, follow-up, filing evidence, Super Admin workflow configuration, gated closure/reopening, paged staff history and application plus database privacy");
} finally {
  delete globalThis.walshkenLocal;
  await pglite.close();
}
