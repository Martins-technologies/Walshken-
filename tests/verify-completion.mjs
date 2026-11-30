import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
export async function verifyCompletion({db,request,admin,staff,hr,person,adminId,staffId,runId}){
 const {disposalAction}=await import('../lib/walshken/source-disposal.ts'),{currentActor,handleError}=await import('../lib/walshken/server.ts');
 const call=async(action,data,status=200,user=admin)=>{const actor=await currentActor(db,new Request('https://test.walshken.test',{headers:{cookie:user.cookie}}));let response;try{response=await disposalAction(db,actor,action,data);}catch(e){if(!e.status)console.error(e);response=handleError(e);}const value=await response.json();assert.equal(response.status,status,action+' '+JSON.stringify(value));return value;};
 await db.prepare('DELETE FROM rate_limits',[]).run();
 const record=await person('employee','Disposable employee fixture','DISPOSE-'+runId);
 await request('governance/permission-save',200,admin,{principalType:'employee',principal:hr.id,scopeType:'employee',scopeId:record.id,capability:'privacy.dispose',effect:'allow'});
 await request('governance/permission-save',200,admin,{principalType:'employee',principal:hr.id,scopeType:'employee',scopeId:staffId,capability:'privacy.dispose',effect:'allow'});
 const stamp='2000-01-02T00:00:00.000Z';
 for(const category of ['Messages','Audit history','Payroll','Payslips','Attendance','Timesheets','Documents','Employee records','Meeting metadata','Leave records']){const policy=randomUUID();await db.prepare('INSERT INTO staff_retention_versions(id,org_id,country,category,classification,retain_days,minimum_days,effective_on,source_url,reason,created_by,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',[policy,'walshken','CA',category,'Synthetic mature-record disposal fixture',0,0,'2000-01-01','https://www.canada.ca/','Synthetic test retention; live financial floors still apply',adminId,stamp]).run();await db.prepare('INSERT INTO staff_retention_reviews(id,version_id,decision,actor_id,reason,created_at) VALUES(?,?,?,?,?,?)',[randomUUID(),policy,'Approved',hr.id,'Independent synthetic retention review',stamp]).run();}
 const conversation=randomUUID(),message=randomUUID();await db.prepare('INSERT INTO conversations(id,org_id,title,kind,created_by,created_at) VALUES(?,?,?,?,?,?)',[conversation,'walshken','Disposal fixture','Group',adminId,stamp]).run();await db.prepare('INSERT INTO messages(id,conversation_id,sender_id,body,created_at) VALUES(?,?,?,?,?)',[message,conversation,record.id,'Private original text that must be irrecoverable',stamp]).run();
 const insert=(sql,...values)=>db.prepare(sql,values).run();
 await insert("INSERT INTO staff_chat_message_metadata(org_id,conversation_id,message_id,format) VALUES('walshken',?,?,'formatted')",conversation,message);
 await insert("INSERT INTO staff_chat_message_receipts(org_id,conversation_id,message_id,employee_id,delivered_at) VALUES('walshken',?,?,?,?)",conversation,message,staffId,stamp);
 await insert("INSERT INTO staff_chat_send_requests(org_id,employee_id,conversation_id,request_id,request_hash,message_id,created_at) VALUES('walshken',?,?,?,?,?,?)",
  record.id,conversation,randomUUID(),'0'.repeat(64),message,stamp);
 const spec={employee:record.id,category:'Messages',from:'2000-01-01',through:'2000-12-31',reason:'Synthetic original-content disposal'};
 await call('preview',spec,403,staff);
 const preview=await call('preview',spec);const created=await call('create',{...spec,manifestHash:preview.manifestHash,manifestTime:preview.manifestTime},201);
 await call('review',{id:created.id,revision:1,decision:'Approved',reason:'Self review blocked'},403);
 await call('review',{id:created.id,revision:1,decision:'Approved',reason:'Independent exact-manifest review'},200,hr);
 await call('execute',{id:created.id,revision:2,confirmation:'wrong'},409);
 await call('execute',{id:created.id,revision:2,confirmation:'DISPOSE ORIGINALS'});
 const erased=await db.prepare('SELECT body,deleted_at FROM messages WHERE id=?',[message]).first();assert.equal(erased.body,'');assert(erased.deleted_at);
 for(const table of ['staff_chat_message_metadata','staff_chat_message_receipts','staff_chat_send_requests']){
  assert.equal(await db.prepare(`SELECT 1 FROM ${table} WHERE message_id=?`,[message]).first(),null);
 }
 const immutable=await db.prepare('SELECT id FROM staff_source_disposal_items WHERE request_id=?',[created.id]).first();await assert.rejects(()=>db.prepare('DELETE FROM staff_source_disposal_items WHERE id=?',[immutable.id]).run(),/immutable/i);
 const oldAudit=randomUUID();await db.prepare('INSERT INTO audit(id,org_id,actor_id,action,entity,target_id,created_at) VALUES(?,?,?,?,?,?,?)',[oldAudit,'walshken',record.id,'Private original evidence','test',record.id,stamp]).run();
 const auditSpec={...spec,category:'Audit history'};const av=await call('preview',auditSpec);const ar=await call('create',{...auditSpec,manifestHash:av.manifestHash,manifestTime:av.manifestTime},201);await call('review',{id:ar.id,revision:1,decision:'Approved',reason:'Independent mature audit disposal'},200,hr);
 const hold=randomUUID();await db.prepare('INSERT INTO staff_legal_holds(id,org_id,scope_type,target_id,reason,created_by,created_at) VALUES(?,?,?,?,?,?,?)',[hold,'walshken','employee',record.id,'New hold after approval',adminId,new Date().toISOString()]).run();await call('execute',{id:ar.id,revision:2,confirmation:'DISPOSE ORIGINALS'},409);await db.prepare('INSERT INTO staff_legal_hold_releases(hold_id,actor_id,reason,created_at) VALUES(?,?,?,?)',[hold,hr.id,'Independent hold release',new Date().toISOString()]).run();await call('execute',{id:ar.id,revision:2,confirmation:'DISPOSE ORIGINALS'});assert.equal(await db.prepare('SELECT id FROM audit WHERE id=?',[oldAudit]).first(),null);
 console.log('PASS exact source manifests, independent approval, message-content erasure, legal-hold recheck, authorized immutable-audit disposal and preserved destruction receipts');

 await db.prepare('DELETE FROM rate_limits',[]).run();const staleMessage=randomUUID();await db.prepare('INSERT INTO messages(id,conversation_id,sender_id,body,created_at) VALUES(?,?,?,?,?)',[staleMessage,conversation,record.id,'Original preapproval content',stamp]).run();const st=await call('preview',spec),sr=await call('create',{...spec,manifestHash:st.manifestHash,manifestTime:st.manifestTime},201);await call('review',{id:sr.id,revision:1,decision:'Approved',reason:'Independent source approval before update'},200,hr);await db.prepare('UPDATE messages SET body=? WHERE id=?',['Changed after approval',staleMessage]).run();await call('execute',{id:sr.id,revision:2,confirmation:'DISPOSE ORIGINALS'},409);await call('cancel',{id:sr.id,revision:2,reason:'Source changed after approval'});
 const {financialRetentionFloor}=await import('../lib/walshken/source-disposal.ts');assert.equal(financialRetentionFloor('CA','2020-01-02'),'2027-01-01');assert.equal(financialRetentionFloor('IN','2018-04-01'),'2027-04-01');assert.equal(financialRetentionFloor('PK','2020-07-01'),'2027-07-01');
 // Full original-row adapters: cyclic private document versions, financial history,
 // related attendance/time records and ended account credentials.
 const dispose=async category=>{await db.prepare('DELETE FROM rate_limits',[]).run();const spec={employee:record.id,category,from:'1999-01-01',through:'2002-12-31',reason:'Synthetic mature source destruction'};const v=await call('preview',spec),r=await call('create',{...spec,manifestHash:v.manifestHash,manifestTime:v.manifestTime},201);await call('review',{id:r.id,revision:1,decision:'Approved',reason:'Independent exact source review'},200,hr);await call('execute',{id:r.id,revision:2,confirmation:'DISPOSE ORIGINALS'});return r.id;};
 {
  const meeting=randomUUID(),guest=randomUUID(),unrelatedMeeting=randomUUID(),unrelatedGuest=randomUUID();
  const insert=(statement,...values)=>db.prepare(statement,values).run();
  const ended='2000-01-02T01:00:00.000Z',sent='2000-02-05T00:00:00.000Z';
  for(const [event,owner] of [[meeting,record.id],[unrelatedMeeting,adminId]])await insert(
   "INSERT INTO meetings(id,org_id,organizer_id,title,starts_at,ends_at,ended_at,mode,provider,created_at) VALUES(?,'walshken',?,'Mature meeting disposal fixture',?,?,?,'Video','livekit',?)",event,owner,stamp,ended,ended,stamp);
  for(const [id,event] of [[guest,meeting],[unrelatedGuest,unrelatedMeeting]])await insert(
   "INSERT INTO staff_meeting_guests(id,org_id,meeting_id,email,name,token_nonce,invited_by,created_at,expires_at) VALUES(?,'walshken',?,'disposable-guest@example.invalid','Synthetic guest','nonce',?,?,?)",id,event,record.id,stamp,ended);
  await insert("INSERT INTO staff_meeting_guest_presence(participant_sid,guest_id,org_id,meeting_id,joined_at,left_at) VALUES(?,?,'walshken',?,?,?)",randomUUID(),guest,meeting,stamp,ended);
  await insert("INSERT INTO staff_meeting_guest_emails(id,guest_id,org_id,meeting_id,event_key,event_type,meeting_revision,status,available_at,created_at,sent_at) VALUES(?,?,'walshken',?,'invite:1','Invitation',1,'Sent',?,?,?)",randomUUID(),guest,meeting,stamp,stamp,sent);
  await insert("INSERT INTO staff_meeting_internal_reminders(org_id,meeting_id,employee_id,meeting_revision,sent_at) VALUES('walshken',?,?,1,?)",meeting,record.id,stamp);
  await insert("INSERT INTO meeting_recording_requests(id,org_id,meeting_id,policy_revision,status,requested_by,requested_at) VALUES(?,'walshken',?,1,'Pending',?,?)",randomUUID(),meeting,record.id,stamp);
  const requestId=await dispose('Meeting metadata');
  const children=['staff_meeting_guests','staff_meeting_guest_presence','staff_meeting_guest_emails','staff_meeting_internal_reminders','meeting_recording_requests'];
  for(const table of children)assert.equal(await db.prepare(`SELECT 1 FROM ${table} WHERE meeting_id=?`,[meeting]).first(),null);
  const manifest=await db.prepare('SELECT table_name,anchor_date FROM staff_source_disposal_items WHERE request_id=? ORDER BY table_name',[requestId]).all();
  assert.deepEqual(manifest.results.map(row=>row.table_name),['meetings',...children].sort());
  assert.equal(manifest.results.find(row=>row.table_name==='staff_meeting_guest_emails').anchor_date,sent.slice(0,10));
  assert.equal(await db.prepare('SELECT id FROM meetings WHERE id=?',[meeting]).first(),null);
  assert.equal((await db.prepare('SELECT id FROM staff_meeting_guests WHERE meeting_id=?',[unrelatedMeeting]).first()).id,unrelatedGuest);
  console.log('PASS exact-manifest disposal of guest invitations, presence, email history, staff reminders and recording requests while retaining unrelated meetings');
 }
 const attendance=randomUUID(),sheet=randomUUID();await db.prepare('INSERT INTO attendance(id,org_id,employee_id,starts_at,ends_at,time_zone,release_stage) VALUES(?,?,?,?,?,?,?)',[attendance,'walshken',record.id,stamp,'2000-01-02T08:00:00.000Z','UTC','preview']).run();await db.prepare('INSERT INTO timesheets(id,attendance_id,org_id,employee_id,work_date,gross_seconds,unpaid_seconds,paid_seconds,created_at,release_stage) VALUES(?,?,?,?,?,?,?,?,?,?)',[sheet,attendance,'walshken',record.id,'2000-01-02',28800,1800,27000,stamp,'preview']).run();await db.prepare('INSERT INTO breaks(id,attendance_id,starts_at,ends_at,paid,release_stage) VALUES(?,?,?,?,?,?)',[randomUUID(),attendance,stamp,'2000-01-02T00:30:00.000Z',0,'preview']).run();await dispose('Attendance');assert.equal(await db.prepare('SELECT id FROM timesheets WHERE id=?',[sheet]).first(),null);
 const pay=randomUUID(),period=randomUUID();await db.prepare('INSERT INTO payroll_periods(id,org_id,release_stage,label,frequency,starts_on,ends_on,pay_date,periods_per_year,status,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',[period,'walshken','preview','Old retained financial fixture','Monthly','2000-01-01','2000-01-31','2000-01-31',12,'Finalized',adminId,stamp,stamp]).run();await db.prepare('INSERT INTO payroll(id,org_id,employee_id,starts_on,ends_on,currency,payable_seconds,gross_cents,status,calculation,created_by,created_at,release_stage,period_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',[pay,'walshken',record.id,'2000-01-01','2000-01-31','CAD',28800,10000,'Finalized','{"private":"Original salary details"}',adminId,stamp,'preview',period]).run();await assert.rejects(()=>db.prepare('DELETE FROM payroll WHERE id=?',[pay]).run(),/immutable/i);await dispose('Payroll');assert.equal(await db.prepare('SELECT id FROM payroll WHERE id=?',[pay]).first(),null);
 const leave=randomUUID();await db.prepare('INSERT INTO leave_requests(id,org_id,employee_id,category,starts_on,ends_on,status,created_at,release_stage) VALUES(?,?,?,?,?,?,?,?,?)',[leave,'walshken',record.id,'Vacation','2000-01-01','2000-01-02','Approved',stamp,'preview']).run();await dispose('Leave records');assert.equal(await db.prepare('SELECT id FROM leave_requests WHERE id=?',[leave]).first(),null);
 const document=randomUUID(),version=randomUUID(),key='source-disposal-test/'+randomUUID();await db.prepare('INSERT INTO doc_entries(id,org_id,owner_id,name,created_at,updated_at) VALUES(?,?,?,?,?,?)',[document,'walshken',record.id,'Synthetic private original.pdf',stamp,stamp]).run();await db.prepare('INSERT INTO doc_versions(id,org_id,document_id,version,filename,mime,bytes,sha256,storage_key,page_count,created_by,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',[version,'walshken',document,1,'test.pdf','application/pdf',100,'0'.repeat(64),key,1,record.id,stamp]).run();await db.prepare('UPDATE doc_entries SET current_version=? WHERE id=?',[version,document]).run();
 const attachedMessage=randomUUID();
 await insert("UPDATE doc_entries SET chat_only=1 WHERE id=?",document);
 await insert("INSERT INTO messages(id,conversation_id,sender_id,body,document_id,created_at) VALUES(?,?,?,?,?,?)",
  attachedMessage,conversation,record.id,'Retain the surrounding chat text',document,stamp);
 await insert("INSERT INTO doc_chat_uploads(document_id,org_id,conversation_id,message_id,recipient_ids) VALUES(?,'walshken',?,?,?::text[])",
  document,conversation,attachedMessage,[staffId]);
 await insert("INSERT INTO staff_chat_message_metadata(org_id,conversation_id,message_id,format) VALUES('walshken',?,?,'formatted')",conversation,attachedMessage);
 const additionalMessage=randomUUID();
 await insert("INSERT INTO messages(id,conversation_id,sender_id,body,created_at) VALUES(?,?,?,?,?)",
  additionalMessage,conversation,adminId,'Retain this message after an additional reference is disposed',stamp);
 await insert("INSERT INTO staff_chat_message_attachments(org_id,conversation_id,message_id,document_id,position) VALUES('walshken',?,?,?,2)",
  conversation,additionalMessage,document);
 const job=await dispose('Documents');assert.equal(await db.prepare('SELECT id FROM doc_entries WHERE id=?',[document]).first(),null);assert.equal(await db.prepare('SELECT id FROM doc_versions WHERE id=?',[version]).first(),null);assert.equal((await db.prepare('SELECT state FROM staff_source_disposals WHERE id=?',[job]).first()).state,'Cleanup pending');
 assert.equal(await db.prepare('SELECT document_id FROM doc_chat_uploads WHERE document_id=?',[document]).first(),null);
 assert.equal(await db.prepare('SELECT message_id FROM staff_chat_message_attachments WHERE document_id=?',[document]).first(),null);
 assert.equal((await db.prepare('SELECT body FROM messages WHERE id=?',[additionalMessage]).first()).body,'Retain this message after an additional reference is disposed');
 assert.deepEqual(await db.prepare('SELECT body,document_id FROM messages WHERE id=?',[attachedMessage]).first(),{body:'Retain the surrounding chat text',document_id:null});
 assert.ok(await db.prepare('SELECT message_id FROM staff_chat_message_metadata WHERE message_id=?',[attachedMessage]).first());
 const transport=globalThis.fetch;let reject=true,deletions=0;globalThis.fetch=async(input,options)=>{const req=input instanceof Request?input:new Request(input,options);assert.equal(req.method,'DELETE');assert(req.url.includes(key));if(reject)return new Response('<Error><Code>AccessDenied</Code></Error>',{status:403});deletions++;return new Response(null,{status:204});};try{await call('cleanup',{id:job});assert.equal((await db.prepare('SELECT state FROM staff_source_disposals WHERE id=?',[job]).first()).state,'Cleanup pending');reject=false;await call('cleanup',{id:job});assert.equal(deletions,1);assert.equal((await db.prepare('SELECT state FROM staff_source_disposals WHERE id=?',[job]).first()).state,'Completed');}finally{globalThis.fetch=transport;}
 const roleId=randomUUID();
 await insert("INSERT INTO staff_custom_roles(id,org_id,name,created_by) VALUES(?,'walshken','Disposal role fixture',?)",roleId,adminId);
 await insert("INSERT INTO staff_custom_role_members(employee_id,org_id,role_id,assigned_by) VALUES(?,'walshken',?,?)",record.id,roleId,adminId);
 await insert("INSERT INTO staff_chat_member_preferences(org_id,conversation_id,employee_id,updated_at) VALUES('walshken',?,?,?)",conversation,record.id,stamp);
 const session=await db.prepare("SELECT id FROM sessions WHERE employee_id=? LIMIT 1",[record.id]).first();
 await insert("INSERT INTO staff_chat_presence(org_id,employee_id,session_id,last_seen_at) VALUES('walshken',?,?,?)",record.id,session.id,stamp);
 await insert("UPDATE employees SET status='Suspended',employment_status='Ended',employment_end='2001-01-01',login_username='retired-private-name' WHERE id=?",record.id);
 await dispose('Employee records');
 const retired=await db.prepare('SELECT email,login_username FROM employees WHERE id=?',[record.id]).first();
 assert.equal(retired.email,'erased-'+record.id+'@invalid.example');
 assert.equal(retired.login_username,null);
 for(const table of ['credentials','staff_custom_role_members','staff_chat_member_preferences','staff_chat_presence']){
  assert.equal(await db.prepare(`SELECT 1 FROM ${table} WHERE employee_id=?`,[record.id]).first(),null);
 }
 console.log('PASS original attendance/timesheet and legally matured finalized-payroll deletion, private document/version cycles, durable S3 failure/retry/completion, leave removal and ended-account identity/credential destruction');
 await verifyEmployerWorkflows({db,request,admin,hr,person,runId,staff});
 await verifyEmployerWorkflows({db,request,admin,hr,person,runId,staff,companyRates:true});
}

async function verifyEmployerWorkflows(context){
 const {db,request,admin,hr,staff,companyRates=false}=context,{employerSchemeCodes,nativeEmployerCodes}=await import('../lib/walshken/employer-catalog.ts'),{cumulativeLevy,quebecHsfRate}=await import('../lib/walshken/employer-levies.ts'),{verifyCountryWorkflows}=await import('./verify-enterprise.mjs');
 const grant=capability=>request('governance/permission-save',200,admin,{principalType:'employee',principal:hr.id,scopeType:'organization',scopeId:'',capability,effect:'allow'});await grant('payroll.employer.review');await grant('payroll.employer');
 if(companyRates)await grant('payroll.rules');
 process.env.WALSHKEN_EMPLOYER_VALIDATION_ENABLED='1';await request('payroll/employer-save',403,staff,{configuration:{}});await request('payroll/employer-save',400,admin,{configuration:{}});
 const profiles=new Map();
 await verifyCountryWorkflows({...context,runId:context.runId+(companyRates?'-emp0':'-employer'),beforeCalculate:async({pa,employee,period,country,jurisdiction})=>{
  await pa('calculate',{period:period.id,employee:employee.id},409);
  const source=country==='CA'?'https://www.canada.ca/':country==='IN'?'https://labour.gov.in/':'https://ophrd.gov.pk/';
  const config={country,legalName:'SYNTHETIC QA '+country+' employer',registration:'SYNTHETIC-'+country,address:'Synthetic isolated test address',entityType:'Company',sector:'Synthetic standard employee fixture',jurisdictions:[jurisdiction],headcount:100,maximumHeadcount:100,coverageThreshold:country==='PK'?10:20,establishmentPreviouslyCovered:true,payrollAccount:'SYNTHETIC-PAYROLL',reference:'Synthetic employer verification fixture only',schemes:employerSchemeCodes(country,[jurisdiction]).map(code=>({code,label:code,status:['WCB','LABOUR_WELFARE','PROVINCIAL_SOCIAL_SECURITY'].includes(code)?'Covered':nativeEmployerCodes[country].includes(code)&&code!=='PROFESSIONAL_TAX'?'Covered':'Not applicable',method:nativeEmployerCodes[country].includes(code)?'Native payroll':'Additional levy',registration:'SYNTHETIC-'+code,source,reference:'Synthetic coverage evidence only',...(['WCB','LABOUR_WELFARE','PROVINCIAL_SOCIAL_SECURITY'].includes(code)?{levy:{basis:'Gross',employeeRate:'0',employerRate:'.01',annualEmployeeCeiling:'0',annualEmployerExemption:'0',exemptionScope:'Employee',annualEmployerCeiling:'0',openingBasis:'0',openingEmployee:'0',openingEmployer:'0',openingAsOf:country==='CA'?'2025-12-31':country==='IN'?'2026-03-31':'2026-06-30',annualReconciliation:false,employeeAnnualExemption:'0',employeeAnnualThreshold:'0',source}}:{})})),...(country==='CA'?{canada:{eiEmployerMultiplier:'1.4',reducedEiAuthority:'',quebecAccount:'',worldwideAnnualPayroll:'1000000',hsfSector:'General',hsfExemptionAuthority:''}}:country==='IN'?{india:{pan:'AAAAA0000A',tan:'AAAA00000A',epfContributionRate:'0.12',reducedEpfAuthority:'',esiNotifiedEstablishment:true,esiHeadcountThreshold:10}}:{pakistan:{ntn:'SYNTHETIC-NTN',eobiWageBase:'37000',eobiWageSource:source}})};
  if(companyRates){
   config.registration+='-COMPANY';
   for(const scheme of config.schemes)if(scheme.levy){scheme.levy.employeeRate='0';scheme.levy.employerRate='0';}
   if(config.canada)config.canada.eiEmployerMultiplier='0';
   if(config.india)config.india.epfContributionRate='0';
   if(config.pakistan)config.pakistan.eobiWageBase='0';
   const {validateEmployerConfiguration}=await import('../lib/walshken/employer-validation.ts');
   assert.throws(()=>validateEmployerConfiguration(config),/nonzero contribution rate/,'Untouched legacy covered-levy validation stays intact');
   await saveCompanyZeroPackage({db,request,admin,hr,employee,country,jurisdiction,runId:context.runId});
  }
  const duplicate=structuredClone(config);duplicate.schemes.find(s=>s.status==='Covered'&&s.method==='Native payroll').method='Additional levy';await pa('employer-save',{configuration:duplicate,from:'2026-01-01',through:'2027-12-31',version:'Synthetic invalid duplicate deduction'},400);const omitted=structuredClone(config);omitted.schemes.pop();await pa('employer-save',{configuration:omitted,from:'2026-01-01',through:'2027-12-31',version:'Synthetic invalid omission'},400);
  await pa('employer-save',{configuration:config,from:'2026-01-01',through:'2027-12-31',version:'Unauthorized '+country},403,staff);
  const employer=await pa('employer-save',{configuration:config,from:'2026-01-01',through:'2027-12-31',version:(companyRates?'Synthetic company zero ':'Synthetic verified ')+country},201);
  if(companyRates){const stored=await db.prepare('SELECT configuration FROM staff_employer_versions WHERE id=?',[employer.id]).first();assert.equal(JSON.parse(stored.configuration).companyConfigured,true);assert(JSON.parse(stored.configuration).schemes.filter(s=>s.levy).every(s=>s.levy.employerRate==='0'));}
  await pa('employer-review',{id:employer.id,decision:'Approved',reason:'Self review forbidden'},403);
  await pa('employer-review',{id:employer.id,decision:'Approved',reason:'Independent synthetic employer coverage verification'},200,hr);
  const facts={employerVersion:employer.id,country,jurisdiction,workerCategory:'Employee',identityVerified:true,coverageExemption:'',reference:'Synthetic employee-specific verification',levyOpenings:config.schemes.filter(s=>s.levy).map(s=>({code:s.code,asOf:s.levy.openingAsOf,basis:'0',employee:'0',employer:'0',reference:'Verified synthetic zero opening'})),...(country==='CA'?{canada:{td1Verified:true,sinVerified:true,cppExempt:false,eiExempt:false,contributoryMonths:12,exemptionReference:''}}:country==='IN'?{india:{panStatus:'Valid',pfMember:true,epsMember:true,internationalWorker:false,esiInsured:true,esiPeriodFrom:'2026-10-01',esiPeriodThrough:'2027-03-31',minimumBasicPercent:'50',wageDefinitionReference:'Synthetic wage assessment'}}:{pakistan:{eobiInsured:true,socialSecurityAssessed:true}})};
  if(companyRates){
   if(facts.india){facts.india.minimumBasicPercent='0';facts.india.panStatus='Missing';}
   await pa('employee-facts-save',{employee:employee.id,configuration:{...facts,identityVerified:false},from:'2026-01-01',through:'2027-12-31'},400);
   if(country!=='CA'){
    const prior=await db.prepare('SELECT configuration FROM staff_statutory_inputs WHERE employee_id=? AND period_id=? ORDER BY created_at DESC,id DESC LIMIT 1',[employee.id,period.id]).first();
    const selected={...JSON.parse(prior.configuration),basicPay:'0',basicPercent:'0',averageDailyWage:'0',statutoryMinimum:'0'};
    const zeroInputs=await pa('statutory-input-add',{employee:employee.id,period:period.id,configuration:selected,reference:'Explicit company zero wage bases in isolated test'},201);
    await pa('statutory-input-review',{id:zeroInputs.id,decision:'Approved',reason:'Independent review of selected company contribution bases'},200,hr);
    const saved=await db.prepare('SELECT configuration FROM staff_statutory_inputs WHERE id=?',[zeroInputs.id]).first();assert.equal(JSON.parse(saved.configuration).companyConfigured,true);
   }
  }
  const record=await pa('employee-facts-save',{employee:employee.id,configuration:facts,from:'2026-01-01',through:'2027-12-31'},201);await pa('employee-facts-review',{employee:employee.id,id:record.id,decision:'Approved',reason:'Self review blocked'},403);await pa('employee-facts-review',{employee:employee.id,id:record.id,decision:'Approved',reason:'Independent employee declaration assessment'},200,hr);profiles.set(country,employer.id);
 },afterCalculate:async({pa,employee,period,country})=>{
  let d=await request('view/payroll?period='+period.id,200,admin);await pa('period-submit',{id:period.id,revision:d.selected.revision},409);
  const assessment=await pa('employer-levy-assess',{period:period.id,country,employerVersion:profiles.get(country)},201);await pa('employer-levy-review',{period:period.id,id:assessment.id,decision:'Approved',reason:'Self assessment forbidden'},403);await pa('employer-levy-review',{period:period.id,id:assessment.id,decision:'Approved',reason:'Independent source, opening and contribution reconciliation'},200,hr);
  d=await request('view/payroll?period='+period.id,200,admin);
  const calculation=d.rows[0].calculation;
  if(companyRates){
   assert(calculation.employerValidation,'The production employer-validation path must be active');
   assert(calculation.tax.lines.some(line=>line.code.startsWith('LEVY_')),'The covered zero levy still participates in the reviewed assessment');
   assert(calculation.tax.lines.every(line=>line.employee===0&&line.employer===0),country+' selected zero rates must reach actual employee and employer calculations');
   assert.equal(calculation.net,calculation.gross);assert.equal(calculation.employerCost,0);
  }else assert(calculation.tax.lines.some(l=>l.code.startsWith('LEVY_')&&l.employer>0));
  const personal=await request('view/salary?period='+period.id,200,employee);assert.equal(personal.employerVersions,undefined);assert.equal(personal.employerAssessments,undefined);assert.equal(personal.rows[0]?.calculation?.employerValidation,undefined);
 },afterFinalize:async({employee,period})=>{const personal=await request('view/salary?period='+period.id,200,employee);assert(personal.rows.length);assert.equal(personal.rows[0].calculation.employerValidation,undefined);assert.equal(personal.employerVersions,undefined);assert(!JSON.stringify(personal).includes('worldwideAnnualPayroll'));}});
 const rule={employeeRate:'.01',employerRate:'.02',employeeAnnualThreshold:'0',employeeAnnualExemption:'0',annualEmployeeCeiling:'100',annualEmployerExemption:'50',annualEmployerCeiling:'100',exemptionScope:'Employer',annualReconciliation:false};
 assert.deepEqual(cumulativeLevy(10000,{basis:5000,employee:50,employer:0},rule,4000,0),{basis:10000,employee:50,employer:180});assert.equal(quebecHsfRate('1000000','General'),'.0165');assert.equal(quebecHsfRate('7800000','General'),'.0426');
 console.log(companyRates?'PASS company zero tax, employer contribution, additional levy and wage-base settings through production employer validation, independent review and finalized CA/IN/PK payroll':'PASS CA/IN/PK actual employer/facts review lifecycle, missing-scheme and unauthorized-role denials, native coverage reconciliation, employee privacy masking, levy opening balances/caps/exemptions and independently approved payroll finalization');
}

async function saveCompanyZeroPackage({db,request,admin,hr,employee,country,jurisdiction,runId}){
 const {canadaTaxPackages2026}=await import('../lib/walshken/payroll-canada-packages.ts'),{nationalTaxPackages}=await import('../lib/walshken/payroll-national-packages.ts');
 const category=country==='CA'?'Canada payroll':country==='IN'?'India payroll':'Pakistan payroll';
 const settings=structuredClone(country==='CA'?canadaTaxPackages2026().find(p=>p.region.code===jurisdiction.slice(3)):nationalTaxPackages().find(p=>p.country===country&&p.regime!=='Old'&&p.validFrom<='2026-10-01'&&p.validThrough>='2026-10-31'));
 if(country==='CA'){
  Object.assign(settings,{cppRate:'0',cppBaseRate:'0',cpp2Rate:'0',eiRate:'0',eiEmployerMultiplier:'0',bonusFlatRate:'0'});
  settings.federalBrackets=settings.federalBrackets.map(([from])=>[from,'0',0]);settings.provincialBrackets=settings.provincialBrackets.map(([from])=>[from,'0',0]);
  settings.region={...settings.region,qpRate:'0',qpEmployerRate:'0',workersRate:'0',workersMaximum:0,health:settings.region.health?.map(row=>({...row,base:0,rate:'0',cap:0})),surtax:settings.region.surtax?.map(row=>({...row,rate:'0'}))};
 }else{
  Object.assign(settings,{missingPanRate:'0',standardDeduction:'0',cess:'0',rebate:{threshold:'0',maximum:'0',marginalRelief:false}});
  settings.slabs=settings.slabs.map(row=>({...row,rate:'0',fixed:'0'}));settings.surcharge=settings.surcharge.map(row=>({...row,rate:'0'}));
  settings.contributions=settings.contributions.map(row=>({...row,employeeRate:'0',employerRate:'0',...(row.employerTotalRate!==undefined?{employerTotalRate:'0'}:{})}));
 }
 const terms=await db.prepare('SELECT classification FROM staff_employment_terms WHERE employee_id=? ORDER BY effective_on DESC LIMIT 1',[employee.id]).first();
 const version='Synthetic company tax zero '+country+' '+runId;
 await request('governance/employment-policy-save',201,hr,{jurisdiction,classification:terms.classification,category,version,effectiveFrom:'2026-10-01',effectiveThrough:settings.validThrough,source:settings.source,evidence:'Selected company rates, including zero, in isolated production-path regression',mandatory:true,predecessor:'',settings});
 const row=await db.prepare('SELECT id,settings FROM staff_jurisdiction_versions WHERE version=?',[version]).first();assert.equal(JSON.parse(row.settings).companyConfigured,true);
 await request('governance/jurisdiction-verify',200,admin,{id:row.id,reason:'Independent review of configured company tax and contribution amounts'});
}
