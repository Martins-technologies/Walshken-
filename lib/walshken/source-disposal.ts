import {createHash} from 'node:crypto';
import {all,audit,fail,id,json,now,one,pick,requireStaff,run,str,throttle,type Actor,type Db} from './server';
import {actionScope,hasAction,requireEmployeeAction,requireOrganizationAction} from './staff-authority';
import {assertNoLegalHold,retentionCategories} from './retention';
import {payrollDataset} from './payroll-access';
import {enterpriseEnabled} from './payroll-statutory';
import {deleteDocumentObject,documentStorage} from './document-storage';
import {integrationSettings} from './integration-settings';
import {storageClient,validateStorage} from './livekit';
import {DeleteObjectCommand} from '@aws-sdk/client-s3';
import {validDay} from './holiday-access';
import {fiscalYear} from './payroll-fiscal';

type Data=Record<string,unknown>;
type Root={table:string;where:string;args:unknown[]};
type Meta={table_name:string;keys:string[]};
type FK={child:string;column_name:string;parent:string;parent_column:string};
type Item={table:string;key:Data;before:string;after:string|null;patch:Data|null;operation:'Delete'|'Redact';category:string;owners:string[];countries:string[];anchor:string;eligible:string;holds:{type:string;id:string}[];summary:string;row:Data};
type Disposal={id:string;org_id:string;employee_id:string;category:string;from_date:string;through_date:string;manifest_time:string;manifest_hash:string;manifest_count:number;state:string;revision:number;created_by:string;release_stage:string};
const personalizedChatRecords=['staff_chat_user_messages','staff_chat_unread_markers','staff_chat_mentions'];
const accountDependencies=['staff_custom_role_members','staff_chat_member_preferences','staff_chat_presence_preferences','staff_chat_peer_restrictions','staff_chat_moderators',
 'staff_chat_notification_preferences','staff_chat_scheduled',...personalizedChatRecords];
const messageDependencies=['message_changes','message_mentions','message_reactions','staff_chat_message_metadata','staff_chat_message_receipts','staff_chat_send_requests','staff_chat_message_attachments',
 ...personalizedChatRecords];
const tables:Record<string,string>={employees:'Employee records',credentials:'Employee records',sessions:'Employee records',invitations:'Employee records',staff_mfa:'Employee records',staff_recovery_codes:'Employee records',staff_avatars:'Employee records',compensation:'Employee records',staff_employment_terms:'Employee records',staff_work_policy_versions:'Employee records',work_policies:'Employee records',payroll_profiles:'Employee records',holiday_private_records:'Employee records',holiday_assignments:'Employee records',staff_employee_statutory_facts:'Employee records',staff_employee_statutory_reviews:'Employee records',attendance:'Attendance',breaks:'Attendance',corrections:'Attendance',staff_reporting_reviews:'Attendance',work_reminders:'Attendance',timesheets:'Timesheets',payroll:'Payroll',payroll_sources:'Payroll',payroll_payments:'Payroll',payroll_reconciliations:'Payroll',payroll_earnings:'Payroll',payroll_members:'Payroll',payroll_openings:'Payroll',payroll_events:'Payroll',holiday_allocations:'Payroll',holiday_reconciliations:'Payroll',holiday_assessments:'Payroll',holiday_histories:'Payroll',holiday_consents:'Payroll',holiday_exceptions:'Payroll',staff_contribution_ledger:'Payroll',staff_country_holiday_allocations:'Payroll',staff_statutory_inputs:'Payroll',staff_statutory_input_reviews:'Payroll',doc_entries:'Documents',doc_versions:'Documents',doc_acl:'Documents',doc_events:'Audit history',task_document_links:'Documents',audit:'Audit history',staff_security_events:'Audit history',work_events:'Audit history',holiday_audit:'Audit history',messages:'Messages',message_reactions:'Messages',message_changes:'Messages',message_mentions:'Messages',meetings:'Meeting metadata',meeting_members:'Meeting metadata',meeting_attendance:'Meeting metadata',meeting_events:'Meeting metadata',meeting_recordings:'Meeting metadata',staff_meeting_guests:'Meeting metadata',staff_meeting_guest_presence:'Meeting metadata',staff_meeting_guest_emails:'Meeting metadata',staff_meeting_internal_reminders:'Meeting metadata',meeting_recording_requests:'Meeting metadata',leave_requests:'Leave records',staff_leave_adjustments:'Leave records',staff_leave_adjustment_reviews:'Leave records',
 doc_chat_uploads:'Documents',staff_feature_permissions:'Employee records',staff_chat_presence:'Employee records',staff_chat_typing:'Employee records',
 ...Object.fromEntries(accountDependencies.map(table=>[table,'Employee records'])),
 ...Object.fromEntries(messageDependencies.map(table=>[table,'Messages'])),
};
const financial=new Set(['Payroll','Payslips','Attendance','Timesheets']);
const meetingDependentTables=new Set(['staff_meeting_guests','staff_meeting_guest_presence','staff_meeting_guest_emails','staff_meeting_internal_reminders','meeting_recording_requests']);
const quote=(s:string)=>{if(!/^[a-z_][a-z0-9_]*$/.test(s))return fail(500,'Invalid record adapter.');return '"'+s+'"';};
const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const check=(actor:Actor)=>{requireStaff(actor);if(!enterpriseEnabled())return fail(404,'Source disposal is unavailable.');};
const yearAfter=(day:string,years:number)=>{const d=new Date(day+'T12:00Z');d.setUTCFullYear(d.getUTCFullYear()+years);return d.toISOString().slice(0,10);};
async function receipt(db:Db,actor:Actor,target:string,action:string,detail:unknown){await run(db,'INSERT INTO staff_source_disposal_events(id,request_id,actor_id,action,detail,created_at) VALUES(?,?,?,?,?,?)',id(),target,actor.id,action,JSON.stringify(detail),now());await audit(db,actor,action,'source disposal',target).run();}
async function metadata(db:Db){
 const rows=await all<Meta>(db,`SELECT c.relname AS table_name,array_agg(a.attname::text ORDER BY u.ordinality) AS keys FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_constraint k ON k.conrelid=c.oid AND k.contype='p' JOIN unnest(k.conkey) WITH ORDINALITY u(attnum,ordinality) ON true JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum=u.attnum WHERE n.nspname=current_schema() GROUP BY c.relname`);
 const fks=await all<FK>(db,`SELECT c.relname AS child,a.attname AS column_name,p.relname AS parent,b.attname AS parent_column FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_class p ON p.oid=k.confrelid JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum=k.conkey[1] JOIN pg_attribute b ON b.attrelid=p.oid AND b.attnum=k.confkey[1] WHERE k.contype='f' AND n.nspname=current_schema() AND array_length(k.conkey,1)=1`);
 return {keys:new Map(rows.map(r=>[r.table_name,r.keys])),fks};
}
async function fetchRows(db:Db,table:string,where:string,args:unknown[],lock=false){
 if(!tables[table])return fail(409,'A related record has no approved disposal adapter: '+table+'.');
 return all<{value:Data;fingerprint:string}>(db,`SELECT to_jsonb(t) AS value,encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') AS fingerprint FROM ${quote(table)} t WHERE ${where} LIMIT 1001${lock?' FOR UPDATE OF t':''}`,...args);
}
async function retentionDate(db:Db,actor:Actor,owner:string,country:string,category:string,anchor:string,financialRecord:boolean,cache?:Map<string,{retain_days:number;minimum_days:number}>,holdsChecked=false){
 const cacheKey=country+':'+category;const policy=cache?.get(cacheKey)??await one<{retain_days:number;minimum_days:number}>(db,`SELECT v.retain_days,v.minimum_days FROM staff_retention_versions v JOIN staff_retention_reviews r ON r.version_id=v.id AND r.decision='Approved' WHERE v.org_id=? AND v.country=? AND v.category=? AND v.effective_on<=? ORDER BY v.effective_on DESC,v.created_at DESC,v.id DESC LIMIT 1`,actor.org_id,country,category,now().slice(0,10));
 if(!policy)return fail(409,'Independently review '+country+' '+category+' retention before original-record disposal.');
 cache?.set(cacheKey,policy);let eligible=new Date(Date.parse(anchor+'T12:00Z')+Math.max(policy.retain_days,policy.minimum_days)*86400000).toISOString().slice(0,10);
 if(financialRecord){const floor=financialRetentionFloor(country,anchor);if(floor>eligible)eligible=floor;}
 if(eligible>now().slice(0,10))return fail(409,category+' must be retained until '+eligible+' for '+country+'.');
 if(!holdsChecked)await assertNoLegalHold(db,actor.org_id,'employee',owner,owner);return eligible;
}
async function plan(db:Db,actor:Actor,employee:string,category:string,from:string,through:string,lock=false,stamp=now()){
 await requireEmployeeAction(db,actor,'privacy.dispose',employee,false);
 const person=await one<Data>(db,'SELECT * FROM employees WHERE org_id=? AND id=?',actor.org_id,employee);if(!person)return fail(404,'Employee unavailable.');
 const {keys,fks}=await metadata(db),stage=payrollDataset(),roots:Root[]=[],chosen=category==='All'?retentionCategories:[category],max=through+'T23:59:59.999Z';
 const add=(table:string,where:string,...args:unknown[])=>{if(keys.has(table))roots.push({table,where,args});};
 for(const c of chosen){
  if(c==='Employee records'){
   if(person.employment_end&&(String(person.employment_end)<from||String(person.employment_end)>through))continue;
   if(person.status!=='Suspended'||person.employment_status!=='Ended'||!person.employment_end)return fail(409,'Original personnel disposal requires an ended, suspended account with an actual employment end date.');
   if(person.role==='super_admin'||employee===actor.id)return fail(403,'A protected/current administrator cannot be disposed.');
   add('employees','t.id=? AND t.org_id=?',employee,actor.org_id);
   for(const t of ['credentials','sessions','invitations','staff_mfa','staff_recovery_codes','staff_avatars','compensation','staff_employment_terms','staff_work_policy_versions','work_policies','payroll_profiles','holiday_private_records','holiday_assignments','staff_employee_statutory_facts'])add(t,'t.employee_id=?',employee);
   for(const child of accountDependencies)add(child,'t.org_id=? AND t.employee_id=?',actor.org_id,employee);
   add('staff_feature_permissions',"t.org_id=? AND t.principal_type='employee' AND t.principal_id=?",actor.org_id,employee);
  }
  if(c==='Attendance')add('attendance','t.org_id=? AND t.employee_id=? AND t.release_stage=? AND t.starts_at>=? AND t.starts_at<=?',actor.org_id,employee,stage,from,max);
  if(c==='Timesheets')add('timesheets','t.org_id=? AND t.employee_id=? AND t.release_stage=? AND t.work_date BETWEEN ? AND ?',actor.org_id,employee,stage,from,through);
  if(c==='Payroll'||c==='Payslips')add('payroll','t.org_id=? AND t.employee_id=? AND t.release_stage=? AND t.starts_on>=? AND t.ends_on<=?',actor.org_id,employee,stage,from,through);
  if(c==='Documents')add('doc_entries','t.org_id=? AND t.owner_id=? AND t.created_at>=? AND t.created_at<=?',actor.org_id,employee,from,max);
  if(c==='Audit history')for(const t of ['audit','staff_security_events','work_events','holiday_audit','payroll_events'])add(t,'t.org_id=? AND '+(t==='audit'?'t.actor_id=?':'t.employee_id=?')+' AND t.created_at>=? AND t.created_at<=?',actor.org_id,employee,from,max);
  if(c==='Messages')add('messages','t.sender_id=? AND t.created_at>=? AND t.created_at<=? AND EXISTS(SELECT 1 FROM conversations c WHERE c.id=t.conversation_id AND c.org_id=?)',employee,from,max,actor.org_id);
  if(c==='Meeting metadata')add('meetings','t.org_id=? AND t.organizer_id=? AND t.starts_at>=? AND t.starts_at<=?',actor.org_id,employee,from,max);
  if(c==='Leave records')add('leave_requests','t.org_id=? AND t.employee_id=? AND t.release_stage=? AND t.starts_on>=? AND t.ends_on<=?',actor.org_id,employee,stage,from,through);
 }
 const ownerCountries=new Map<string,string[]>(),checkedOwners=new Set<string>(),retentionCache=new Map<string,{retain_days:number;minimum_days:number}>(),holdChecks=new Set<string>();
 const items=new Map<string,Item>(),queue:{table:string;row:Data;fingerprint:string;inherited?:Item;patch?:Data}[]=[];
 for(const root of roots){const rows=await fetchRows(db,root.table,root.where,root.args,lock);if(rows.length>1000)return fail(413,'Narrow the original-record date range to at most 1,000 root records per adapter.');for(const r of rows)queue.push({table:root.table,row:r.value,fingerprint:r.fingerprint});}
 while(queue.length){const next=queue.shift()!,table=next.table,row=next.row,primary=keys.get(table);if(!primary?.length)return fail(409,'A source record is missing a supported primary key.');const key=Object.fromEntries(primary.map(k=>[k,row[k]])),identity=table+':'+JSON.stringify(key);if(items.has(identity))continue;if(items.size>=10000)return fail(413,'Narrow this request; dependency manifest exceeds 10,000 records.');
  if(row.org_id!==undefined&&row.org_id!==actor.org_id||row.release_stage!==undefined&&row.release_stage!==stage)return fail(409,'A dependency is outside this organization or review dataset.');
  if(table==='attendance'&&!row.ends_at)return fail(409,'Resolve an open attendance clock before disposal.');
  if(table==='payroll'&&!['Finalized','Cancelled'].includes(String(row.status)))return fail(409,'Close or cancel unfinished payroll before disposal.');
  if(table==='leave_requests'&&row.status==='Pending'||table==='corrections'&&row.status==='Pending')return fail(409,'Resolve pending leave or attendance decisions before disposal.');
  if(table==='meetings'&&!row.ended_at&&!row.cancelled_at)return fail(409,'End or cancel the meeting before disposing its metadata.');
  const owners=[...new Set([employee,...next.inherited?.owners??[],...['employee_id','owner_id','sender_id'].flatMap(k=>typeof row[k]==='string'?[String(row[k])]:[])])];for(const owner of owners)if(!checkedOwners.has(owner)){await requireSourceOwner(db,actor,owner);await assertNoLegalHold(db,actor.org_id,'employee',owner,owner);checkedOwners.add(owner);}
  const countries=[...new Set([String(person.country),...(next.inherited?.countries??[])])];
  for(const owner of owners){let assigned=ownerCountries.get(owner);if(!assigned){const p=await one<{country:string}>(db,'SELECT country FROM employees WHERE id=? AND org_id=?',owner,actor.org_id),terms=await all<{country:string}>(db,'SELECT DISTINCT country FROM staff_employment_terms WHERE employee_id=? AND org_id=?',owner,actor.org_id);assigned=[...(p?[p.country]:[]),...terms.map(t=>t.country)];ownerCountries.set(owner,assigned);}countries.push(...assigned);}
  const cat=tables[table],anchor=[
   String(row.created_at??row.work_date??row.ends_on??row.starts_at??(personalizedChatRecords.includes(table)?row.changed_at??row.updated_at:undefined)??next.inherited?.anchor??person.created_at).slice(0,10),
   String(row.ends_on??row.paid_on??row.effective_on??row.ends_at??'').slice(0,10),
   ...(meetingDependentTables.has(table)?[next.inherited?.anchor,row.joined_at,row.left_at,row.sent_at,row.rsvp_at,row.revoked_at,row.consent_at,row.requested_at,row.decided_at].flatMap(value=>typeof value==='string'?[value.slice(0,10)]:[]):[]),
   ...(table==='employees'?[String(person.employment_end)]:[])
  ].filter(Boolean).sort().at(-1)!;
  let eligible='0000-01-01';for(const country of new Set(countries))for(const policyCategory of table==='payroll'?['Payroll','Payslips']:[cat]){const date=await retentionDate(db,actor,employee,country,policyCategory,anchor,financial.has(cat)||['compensation','payroll_profiles','holiday_private_records','staff_employment_terms'].includes(table),retentionCache,true);if(date>eligible)eligible=date;}
  let patch:Data|null=next.patch??null;
  if(table==='employees')patch={name:'Former employee',employee_no:'erased-'+String(row.id),email:'erased-'+String(row.id)+'@invalid.example',auth_id:null,phone:null,title:'',hire_date:null,contract_start:null,leave_days:null,holiday_days:null,work_schedule:null,holiday_calendar:null,...('login_username' in row?{login_username:null}:{})};
  if(table==='messages'&&!next.patch)patch={body:'',document_id:null,deleted_at:stamp,edited_at:stamp,pinned:0};
  const holds=[...next.inherited?.holds??[],...(table==='doc_entries'?[{type:'document',id:String(row.id)}]:[]),...(table==='staff_chat_message_attachments'?[{type:'document',id:String(row.document_id)}]:[]),...(['messages','doc_chat_uploads','staff_chat_message_attachments'].includes(table)?[{type:'conversation',id:String(row.conversation_id)}]:[]),...(table==='payroll'?[{type:'payroll period',id:String(row.period_id)}]:[])];for(const h of holds)if(!holdChecks.has(h.type+':'+h.id)){await assertNoLegalHold(db,actor.org_id,h.type,h.id,employee);holdChecks.add(h.type+':'+h.id);}
  let after:string|null=null;if(patch){const value=await one<{hash:string}>(db,"SELECT encode(sha256(convert_to((?::jsonb||?::jsonb)::text,'UTF8')),'hex') AS hash",JSON.stringify(row),JSON.stringify(patch));after=value!.hash;}
  const item:Item={table,key,before:next.fingerprint,after,patch,operation:patch?'Redact':'Delete',category:cat,owners,countries:[...new Set(countries)].sort(),anchor,eligible,holds,summary:table==='employees'?'Remove direct identity and access; retain pseudonymous reference for mandatory audit links':table==='messages'?'Erase authored content; retain minimal shared-thread references':table+': '+String(row.id??Object.values(key).join('/')),row};items.set(identity,item);
  if(table==='employees')continue;
  if(table==='messages'){
   // Removing an attachment pointer leaves the surrounding conversation records intact.
   if(!next.patch)for(const child of messageDependencies)if(keys.has(child)){
    for(const entry of await fetchRows(db,child,'t.message_id=?',[row.id],lock))queue.push({table:child,row:entry.value,fingerprint:entry.fingerprint,inherited:item});
   }
   continue;
  }
  if(table==='payroll'){for(const child of ['payroll_members','payroll_earnings','staff_statutory_inputs'])if(keys.has(child))for(const v of await fetchRows(db,child,'t.employee_id=? AND t.period_id=? AND t.release_stage=?',[row.employee_id,row.period_id,stage],lock))queue.push({table:child,row:v.value,fingerprint:v.fingerprint,inherited:item});}
  if(table==='doc_entries'){
   for(const v of await fetchRows(db,'doc_acl',"t.org_id=? AND t.scope_type='document' AND t.scope_id=?",[actor.org_id,row.id],lock))queue.push({table:'doc_acl',row:v.value,fingerprint:v.fingerprint,inherited:item});
   if(keys.has('staff_chat_message_attachments'))for(const v of await fetchRows(db,'staff_chat_message_attachments','t.org_id=? AND t.document_id=?',[actor.org_id,row.id],lock)){
    queue.push({table:'staff_chat_message_attachments',row:v.value,fingerprint:v.fingerprint,inherited:item});
   }
  }
  // These tenant-bound foreign keys contain multiple columns and therefore
  // do not appear in the single-column dependency catalog.
  const meetingDependencies=table==='meetings'?
   {children:['staff_meeting_guests','staff_meeting_internal_reminders'],where:'t.meeting_id=? AND t.org_id=?',args:[row.id,row.org_id]}:
   table==='staff_meeting_guests'?
   {children:['staff_meeting_guest_presence','staff_meeting_guest_emails'],where:'t.guest_id=? AND t.org_id=? AND t.meeting_id=?',args:[row.id,row.org_id,row.meeting_id]}:null;
  if(meetingDependencies)for(const child of meetingDependencies.children)if(keys.has(child)){
   const linked=await fetchRows(db,child,meetingDependencies.where,meetingDependencies.args,lock);
   for(const value of linked)queue.push({table:child,row:value.value,fingerprint:value.fingerprint,inherited:item});
  }
  for(const fk of fks.filter(f=>f.parent===table)){
   if(fk.child==='employees'||fk.child.startsWith('staff_source_disposal'))continue;
   const childRows=tables[fk.child]?await fetchRows(db,fk.child,`t.${quote(fk.column_name)}=?`,[row[fk.parent_column]],lock):await all(db,`SELECT 1 AS present FROM ${quote(fk.child)} WHERE ${quote(fk.column_name)}=? LIMIT 1`,row[fk.parent_column]);
   if(childRows.length&&!tables[fk.child])return fail(409,'Retained dependency '+fk.child+' prevents source disposal.');
   for(const v of childRows as {value:Data;fingerprint:string}[]){const patch=fk.child==='messages'&&table==='doc_entries'?{document_id:null}:undefined;queue.push({table:fk.child,row:v.value,fingerprint:v.fingerprint,inherited:item,patch});}
  }
 }
 // Generic payroll source IDs are deliberately not foreign keys. Protect them too.
 for(const item of items.values())if(['timesheets','compensation','leave_requests','holiday_assessments'].includes(item.table)){
  const linked=await all<{payroll_id:string}>(db,'SELECT DISTINCT payroll_id FROM payroll_sources WHERE employee_id=? AND release_stage=? AND source_id=? AND finalized=1',employee,stage,String(item.row.id));for(const l of linked)if(![...items.values()].some(i=>i.table==='payroll'&&i.row.id===l.payroll_id))return fail(409,'A retained finalized payroll still requires this source record. Dispose its eligible statement first, or include it in an All-categories request.');
 }
 const manifest=[...items.values()].sort((a,b)=>a.table.localeCompare(b.table)||JSON.stringify(a.key).localeCompare(JSON.stringify(b.key)));
 if(!manifest.length)return fail(400,'No original records match this employee, category and date range.');
 const publicManifest=manifest.map(({row,...i})=>i);return {items:manifest,manifest:publicManifest,hash:hash(publicManifest)};
}
export async function disposalData(db:Db,actor:Actor){check(actor);const s=actionScope(actor,'privacy.dispose','e',false);const rows=await all(db,`SELECT r.*,e.name,a.name AS requested_by,v.actor_id AS reviewer,v.decision FROM staff_source_disposals r JOIN employees e ON e.id=r.employee_id JOIN employees a ON a.id=r.created_by LEFT JOIN staff_source_disposal_reviews v ON v.request_id=r.id WHERE r.org_id=? AND r.release_stage=? AND (${s.sql}) ORDER BY r.created_at DESC LIMIT 200`,actor.org_id,payrollDataset(),...s.args);const ids=rows.map(r=>r.id);return {sourceDisposals:rows,sourceItems:ids.length?await all(db,`SELECT id,request_id,table_name,record_key,operation,category,eligible_after,summary FROM staff_source_disposal_items WHERE request_id IN(${ids.map(()=>'?').join(',')}) ORDER BY table_name,id`,...ids):[],sourceEvents:ids.length?await all(db,`SELECT v.*,e.name FROM staff_source_disposal_events v JOIN employees e ON e.id=v.actor_id WHERE request_id IN(${ids.map(()=>'?').join(',')}) ORDER BY created_at,id`,...ids):[]};}
export async function disposalAction(db:Db,actor:Actor,action:string,data:Data){
 check(actor);await throttle(db,'source-disposal:'+actor.id,20,60000);
 if(action==='preview'||action==='create')return db.transaction(async tx=>{
  await one(tx,'SELECT id FROM organizations WHERE id=? FOR UPDATE',actor.org_id);const employee=str(data.employee,'employee',80),category=pick(data.category,['All',...retentionCategories],'category'),from=validDay(data.from,'from date'),through=validDay(data.through,'through date');if(from>through)return fail(400,'Choose ordered disposal dates.');
  const stamp=action==='preview'?now():str(data.manifestTime,'manifest preview time',30);if(!Number.isFinite(Date.parse(stamp))||Math.abs(Date.now()-Date.parse(stamp))>600000)return fail(409,'Generate a fresh manifest preview.');const result=await plan(tx,actor,employee,category,from,through,false,stamp);if(action==='preview')return json({ok:true,message:JSON.stringify({records:result.items.length,hash:result.hash,operations:result.manifest.map(i=>({table:i.table,operation:i.operation,summary:i.summary}))}),manifestHash:result.hash,manifestTime:stamp});
  if(data.manifestHash!==result.hash)return fail(409,'Preview the exact manifest again; records or applicable retention changed.');const target=id();await run(tx,'INSERT INTO staff_source_disposals(id,org_id,employee_id,release_stage,category,from_date,through_date,reason,manifest_time,manifest_hash,manifest_count,created_by,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',target,actor.org_id,employee,payrollDataset(),category,from,through,str(data.reason,'disposal authority and purpose',2000),stamp,result.hash,result.items.length,actor.id,now());
  for(const i of result.items)await run(tx,'INSERT INTO staff_source_disposal_items(id,request_id,table_name,record_key,before_hash,after_hash,patch,operation,category,owner_ids,countries,anchor_date,eligible_after,hold_targets,summary) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',id(),target,i.table,JSON.stringify(i.key),i.before,i.after,i.patch?JSON.stringify(i.patch):null,i.operation,i.category,JSON.stringify(i.owners),JSON.stringify(i.countries),i.anchor,i.eligible,JSON.stringify(i.holds),i.summary);
  await receipt(tx,actor,target,'Original-record disposal proposed',{hash:result.hash,count:result.items.length});return json({ok:true,id:target,message:'Exact source manifest frozen for independent approval.'},201);
 });
 const target=str(data.id,'source-disposal request',80);
 if(action==='cleanup')return cleanup(db,actor,target);
 return db.transaction(async tx=>{
  await one(tx,'SELECT id FROM organizations WHERE id=? FOR UPDATE',actor.org_id);const row=await one<Disposal>(tx,'SELECT * FROM staff_source_disposals WHERE id=? AND org_id=? AND release_stage=? FOR UPDATE',target,actor.org_id,payrollDataset());if(!row)return fail(404,'Source disposal unavailable.');await requireEmployeeAction(tx,actor,'privacy.dispose',row.employee_id,false);if(Number(data.revision)!==row.revision)return fail(409,'The disposal request changed. Refresh.');
  if(action==='review'){if(row.state!=='Pending')return fail(409,'A decision already exists.');if(row.created_by===actor.id||row.employee_id===actor.id)return fail(403,'An independent authorized administrator must review original-record destruction.');const manifest=await all<{owner_ids:string[]}>(tx,'SELECT owner_ids FROM staff_source_disposal_items WHERE request_id=?',target);for(const owner of new Set(manifest.flatMap(i=>i.owner_ids)))await requireSourceOwner(tx,actor,owner);const decision=pick(data.decision,['Approved','Rejected'],'decision');await run(tx,'INSERT INTO staff_source_disposal_reviews(id,request_id,decision,actor_id,reason,created_at) VALUES(?,?,?,?,?,?)',id(),target,decision,actor.id,str(data.reason,'independent disposal authorization evidence',2000),now());await run(tx,'UPDATE staff_source_disposals SET state=?,revision=revision+1 WHERE id=?',decision,target);await receipt(tx,actor,target,'Original-record disposal '+decision.toLowerCase(),{reason:data.reason});return json({ok:true,message:'Independent disposal decision recorded.'});}
  if(action==='cancel'){if(!['Pending','Approved'].includes(row.state))return fail(409,'Executed disposal cannot be reversed.');await run(tx,"UPDATE staff_source_disposals SET state='Cancelled',revision=revision+1 WHERE id=?",target);await receipt(tx,actor,target,'Source disposal cancelled',{reason:str(data.reason,'reason',1000)});return json({ok:true,message:'Disposal cancelled.'});}
  if(action!=='execute')return fail(404,'Source disposal action unavailable.');if(row.state!=='Approved'||data.confirmation!=='DISPOSE ORIGINALS')return fail(409,'Independent approval and the exact destruction confirmation are required.');
  const result=await plan(tx,actor,row.employee_id,row.category,row.from_date,row.through_date,true,row.manifest_time);if(result.hash!==row.manifest_hash)return fail(409,'Source records, permissions or retention changed after authorization. Create a fresh request.');
  await run(tx,"UPDATE staff_source_disposals SET state='Executing',executed_by=?,executed_at=? WHERE id=?",actor.id,now(),target);await one(tx,"SELECT set_config('walshken.source_disposal',?,true),set_config('walshken.source_disposal_actor',?,true)",target,actor.id);
  for(const item of result.items){if(item.table==='doc_versions'||item.table==='meeting_recordings'&&!item.row.deleted_at)await run(tx,'INSERT INTO staff_source_disposal_objects(id,request_id,storage_kind,storage_id,storage_key,storage_location) VALUES(?,?,?,?,?,?)',id(),target,item.table==='doc_versions'?'Documents':'Recordings',String(item.row.storage_id??''),String(item.row.storage_key??item.row.object_key),JSON.stringify(item.table==='doc_versions'?await documentStorageLocation(tx):await recordingLocation(tx,String(item.row.storage_id))));}
  // Redact shared references before physical deletion. Each patch is hash-bound.
  for(const item of result.items.filter(i=>i.patch)){const entries=Object.entries(item.patch!);await run(tx,`UPDATE ${quote(item.table)} t SET ${entries.map(([k])=>quote(k)+'=?').join(',')} WHERE to_jsonb(t) @> ?::jsonb`,...entries.map(([,v])=>v),JSON.stringify(item.key));}
  const removed=result.items.filter(i=>i.operation==='Delete');if(removed.length){const grouped=new Map<string,Item[]>();for(const i of removed)grouped.set(i.table,[...grouped.get(i.table)??[],i]);const args:unknown[]=[];const ctes=[...grouped].map(([table,items],n)=>{args.push(...items.map(i=>JSON.stringify(i.key)));return `d${n} AS(DELETE FROM ${quote(table)} t WHERE ${items.map(()=>'(to_jsonb(t) @> ?::jsonb)').join(' OR ')} RETURNING 1)`;});await one(tx,`WITH ${ctes.join(',')} SELECT ${ctes.map((_,i)=>`(SELECT count(*) FROM d${i})`).join('+')} AS removed`,...args);}
  await one(tx,"SELECT set_config('walshken.source_disposal','',true),set_config('walshken.source_disposal_actor','',true)");
  const pending=await one<{n:number}>(tx,"SELECT count(*)::int AS n FROM staff_source_disposal_objects WHERE request_id=? AND status='Pending'",target),state=pending?.n?'Cleanup pending':'Completed';await run(tx,'UPDATE staff_source_disposals SET state=?,completed_at=?,revision=revision+1 WHERE id=?',state,state==='Completed'?now():null,target);await receipt(tx,actor,target,'Original source records disposed',{hash:row.manifest_hash,records:result.items.length,storagePending:pending?.n??0,identityHandling:'Personnel and shared-thread identities retain minimal pseudonymous references where required; original private content is removed.'});return json({ok:true,message:state==='Completed'?'Original records disposed. Only the minimal destruction receipt and necessary pseudonymous references remain.':'Original records are inaccessible. Private object destruction is queued; process cleanup to finish.'});
 });
}
async function cleanup(db:Db,actor:Actor,target:string){return db.transaction(async tx=>{await one(tx,'SELECT id FROM organizations WHERE id=? FOR UPDATE',actor.org_id);return cleanupLocked(tx,actor,target);});}
async function cleanupLocked(db:Db,actor:Actor,target:string){
 const request=await one<Disposal>(db,'SELECT * FROM staff_source_disposals WHERE id=? AND org_id=? AND release_stage=?',target,actor.org_id,payrollDataset());if(!request)return fail(404,'Disposal unavailable.');await requireEmployeeAction(db,actor,'privacy.dispose',request.employee_id,false);if(request.state!=='Cleanup pending')return fail(409,'No storage cleanup is pending.');
 const items=await all<{owner_ids:string[];countries:string[];anchor_date:string;category:string;table_name:string;hold_targets:{type:string;id:string}[]}>(db,'SELECT owner_ids,countries,anchor_date,category,table_name,hold_targets FROM staff_source_disposal_items WHERE request_id=?',target);
 for(const item of items){for(const country of item.countries)await retentionDate(db,actor,request.employee_id,country,item.category,item.anchor_date,financial.has(item.category)||['compensation','payroll_profiles','holiday_private_records','staff_employment_terms'].includes(item.table_name));for(const owner of item.owner_ids){await requireSourceOwner(db,actor,owner);await assertNoLegalHold(db,actor.org_id,'employee',owner,owner);}for(const hold of item.hold_targets)await assertNoLegalHold(db,actor.org_id,hold.type,hold.id,request.employee_id);}
 const objects=await all<{id:string;storage_kind:string;storage_id:string;storage_key:string;storage_location:{endpoint:string;region:string;bucket:string}}>(db,"SELECT * FROM staff_source_disposal_objects WHERE request_id=? AND status='Pending' ORDER BY id LIMIT 20",target);let failed=0;
 for(const o of objects)try{if(o.storage_kind==='Documents'){const location=await documentStorageLocation(db);if(!sameStorage(location,o.storage_location))return fail(409,'Restore the original private document storage location before cleanup.');await deleteDocumentObject(db,o.storage_key);}else{const settings=await integrationSettings(db,o.storage_id);if(!settings)return fail(503,'Restore the private recording storage connection to finish disposal.');const s=validateStorage(settings as Parameters<typeof validateStorage>[0]);if(!sameStorage(s,o.storage_location))return fail(409,'Restore the original private recording storage location before cleanup.');const client=storageClient(s);try{await client.send(new DeleteObjectCommand({Bucket:s.bucket,Key:o.storage_key}));}finally{client.destroy();}}await run(db,"UPDATE staff_source_disposal_objects SET status='Deleted',deleted_at=?,attempts=attempts+1,last_error=NULL WHERE id=?",now(),o.id);}catch{failed++;await run(db,"UPDATE staff_source_disposal_objects SET attempts=attempts+1,last_error='Private storage deletion failed; retry with the authorized connection' WHERE id=?",o.id);}
 const left=await one<{n:number}>(db,"SELECT count(*)::int AS n FROM staff_source_disposal_objects WHERE request_id=? AND status='Pending'",target);if(!left?.n){await run(db,"UPDATE staff_source_disposals SET state='Completed',completed_at=?,revision=revision+1 WHERE id=? AND state='Cleanup pending'",now(),target);await receipt(db,actor,target,'Original storage destruction completed',{manifest:request.manifest_hash});}return json({ok:true,message:`Private object cleanup: ${left?.n??0} remaining, ${failed} require retry.`});
}

async function documentStorageLocation(db:Db){const s=await documentStorage(db);return {endpoint:s.endpoint,region:s.region,bucket:s.bucket};}
async function recordingLocation(db:Db,key:string){const settings=await integrationSettings(db,key);if(!settings)return fail(503,'Connect the original recording store before disposal.');const s=validateStorage(settings as Parameters<typeof validateStorage>[0]);return {endpoint:s.endpoint,region:s.region,bucket:s.bucket};}

function sameStorage(a:{endpoint:string;region:string;bucket:string},b:{endpoint:string;region:string;bucket:string}){return a.endpoint===b.endpoint&&a.region===b.region&&a.bucket===b.bucket;}

export function financialRetentionFloor(country:string,anchor:string){if(!['CA','IN','PK'].includes(country))return fail(409,'Review the applicable financial retention law for this country first.');const fiscal=fiscalYear(country,anchor);return new Date(Date.parse(yearAfter(fiscal.end,country==='IN'?8:6)+'T12:00Z')+86400000).toISOString().slice(0,10);}

async function requireSourceOwner(db:Db,actor:Actor,owner:string){const p=await one<{role:string}>(db,'SELECT role FROM employees WHERE id=? AND org_id=?',owner,actor.org_id);if(p?.role==='guest')return requireOrganizationAction(db,actor,'privacy.dispose');return requireEmployeeAction(db,actor,'privacy.dispose',owner,false);}
