import { all, fail, id, now, one, run, staffActorWithAccess, type Actor, type Db } from "./server";
import { communicationPolicy, retentionCutoff, staffConversationPredicate } from "./collaboration";
import { communicationGovernanceEnabled } from "./communication-access";
import { staffFeatureAllowed } from "./workspace-features";
import { staffChatAnnouncementVisibility } from "./staff-chat-events";
import { allDocumentPermissions, documentPermissions, permissionBit, type DocumentEntry, type DocumentPermission, type DocumentRule, type FolderEntry } from "./document-types";

export const documentsEnabled=()=>process.env.WALSHKEN_DOCUMENTS_ENABLED==="1";
export const chatDocumentUploadsEnabled=()=>documentsEnabled() && process.env.WALSHKEN_MESSAGE_DOCUMENTS_ENABLED==="1" &&
  process.env.WALSHKEN_CHAT_DOCUMENT_UPLOADS_ENABLED==="1";
export const documentAdministrator=(actor:Actor)=>actor.role==="super_admin";
export function requireDocuments(){if(!documentsEnabled())return fail(404,"Document management is not enabled on this deployment.");}
export async function documentGroups(db:Db,actor:Actor){
 if(actor.role==="guest")return [] as {id:string;title:string}[];
 const scope=staffConversationPredicate(actor,await communicationPolicy(db,actor));
 return all<{id:string;title:string}>(db,`SELECT c.id,c.title FROM conversations c JOIN conversation_members m ON m.conversation_id=c.id
 WHERE c.org_id=? AND m.employee_id=? AND c.kind<>'Direct' AND (${scope.sql}) ORDER BY c.title`,
 actor.org_id,actor.id,...scope.args);
}
export type ChatDocumentUpload={document_id:string;conversation_id:string;message_id:string|null;recipient_ids:string[]};
export async function chatDocumentUpload(db:Db,actor:Actor,documentId:string) {
 return one<ChatDocumentUpload>(db,"SELECT document_id,conversation_id,message_id,recipient_ids FROM doc_chat_uploads WHERE org_id=? AND document_id=?",actor.org_id,documentId);
}
async function documentDepartments(db:Db,actor:Actor) {
 const departments=new Set(actor.department_id?[actor.department_id]:[]);
 if(communicationGovernanceEnabled()&&actor.role!=="guest"){
  const memberships=await all<{unit_id:string}>(db,`SELECT m.unit_id FROM staff_unit_memberships m
    JOIN units u ON u.org_id=m.org_id AND u.id=m.unit_id AND u.kind='Department'
    WHERE m.org_id=? AND m.employee_id=?`,actor.org_id,actor.id);
  for(const member of memberships)departments.add(member.unit_id);
 }
 return departments;
}
async function chatDocumentView(db:Db,actor:Actor,upload:ChatDocumentUpload) {
 if(actor.role==="guest"||!upload.message_id||!upload.recipient_ids.includes(actor.id))return false;
 const policy=await communicationPolicy(db,actor),scope=staffConversationPredicate(actor,policy);
 return Boolean(await one(db,`SELECT c.id FROM conversations c
  JOIN messages msg ON msg.conversation_id=c.id AND msg.id=?
  JOIN conversation_members m ON m.conversation_id=c.id AND m.employee_id=?
  WHERE c.id=? AND c.org_id=? AND c.kind<>'External' AND msg.deleted_at IS NULL AND msg.created_at>=?
  AND (${scope.sql}) AND (${staffChatAnnouncementVisibility(actor,"msg")})
  AND (msg.document_id=? OR EXISTS (SELECT 1 FROM staff_chat_message_attachments attachment
    WHERE attachment.org_id=c.org_id AND attachment.conversation_id=c.id AND attachment.message_id=msg.id AND attachment.document_id=?))`,
  upload.message_id,actor.id,upload.conversation_id,actor.org_id,retentionCutoff(policy.message_retention_days),...scope.args,
  upload.document_id,upload.document_id));
}
export type AccessContext={document?:DocumentEntry;folders:FolderEntry[];department:string|null;group:string|null};
export async function documentContext(db:Db,actor:Actor,documentId?:string,folderId?:string):Promise<AccessContext>{
 let document:DocumentEntry|undefined;
 if(documentId){
  document=await one<DocumentEntry>(db,"SELECT * FROM doc_entries WHERE id=? AND org_id=?",documentId,actor.org_id)??undefined;
  if(!document||document.revoked_at||document.deleted_at)return fail(404,"This document is unavailable or access was revoked.");
  folderId=document.folder_id??undefined;
 }
 const folders:FolderEntry[]=[];const seen=new Set<string>();
 while(folderId){
  if(seen.has(folderId)||seen.size>=30)return fail(409,"The folder hierarchy needs administrator review.");seen.add(folderId);
  const folder=await one<FolderEntry>(db,"SELECT * FROM doc_folders WHERE id=? AND org_id=?",folderId,actor.org_id);
  if(!folder||folder.revoked_at)return fail(404,"This folder is unavailable or access was revoked.");folders.push(folder);folderId=folder.parent_id??undefined;
 }
 return {document,folders,department:document?.department_id??folders.find(f=>f.department_id)?.department_id??null,group:document?.group_id??folders.find(f=>f.group_id)?.group_id??null};
}
export type DocumentEvaluation={
 rules:DocumentRule[];
 groups:Map<string,Set<string>>;
 departments:Map<string,Set<string>>;
 chatUploads:Map<string,ChatDocumentUpload|null>;
};
export async function documentEvaluation(db:Db,actor:Actor):Promise<DocumentEvaluation>{
 const [rules,groups,departments]=await Promise.all([
  all<DocumentRule>(db,"SELECT * FROM doc_acl WHERE org_id=? AND (expires_at IS NULL OR expires_at>?)",actor.org_id,now()),
  documentGroups(db,actor),documentDepartments(db,actor),
 ]);
 return {rules,groups:new Map([[actor.id,new Set(groups.map(group=>group.id))]]),
  departments:new Map([[actor.id,departments]]),chatUploads:new Map()};
}
export async function documentMask(db:Db,actor:Actor,context:AccessContext,depth=0,evaluation?:DocumentEvaluation):Promise<number>{
 if(actor.status!=="Active"||actor.employment_status==="Ended")return 0;
 if(documentAdministrator(actor)&&!context.document?.chat_only)return allDocumentPermissions;
 if(depth>6)return 0;
 let chatUpload:ChatDocumentUpload|null|undefined;
 if(context.document?.chat_only){
  if(!staffFeatureAllowed(actor,"files")||!staffFeatureAllowed(actor,"documents"))return 0;
  chatUpload=evaluation?.chatUploads.get(context.document.id);
  if(chatUpload===undefined){
   chatUpload=await chatDocumentUpload(db,actor,context.document.id);
   evaluation?.chatUploads.set(context.document.id,chatUpload);
  }
  if(!chatUpload)return 0;
 }
 const chatOwner=!!chatUpload&&context.document?.owner_id===actor.id;
 if(chatUpload&&!chatOwner&&!await chatDocumentView(db,actor,chatUpload))return 0;
 if(documentAdministrator(actor))return chatOwner?allDocumentPermissions:permissionBit("view");
 let groups=evaluation?.groups.get(actor.id);if(!groups){groups=new Set((await documentGroups(db,actor)).map(g=>g.id));evaluation?.groups.set(actor.id,groups);}
 let departments=evaluation?.departments.get(actor.id);if(!departments){departments=await documentDepartments(db,actor);evaluation?.departments.set(actor.id,departments);}
 const scopes:[string,string][]=[["organization",actor.org_id],...context.folders.map(f=>["folder",f.id] as [string,string])];
 if(context.department)scopes.push(["department",context.department]);if(context.group)scopes.push(["group",context.group]);if(context.document)scopes.push(["document",context.document.id]);
 const rules=evaluation?evaluation.rules.filter(rule=>scopes.some(([type,target])=>rule.scope_type===type&&rule.scope_id===target)):
  await all<DocumentRule>(db,`SELECT * FROM doc_acl WHERE org_id=? AND (expires_at IS NULL OR expires_at>?) AND (${scopes.map(()=>"(scope_type=? AND scope_id=?)").join(" OR ")})`,actor.org_id,now(),...scopes.flat());
 let allowed=chatUpload?permissionBit("view"):0,denied=0;
 for(const rule of rules){
  if(rule.effect==="allow"&&actor.role==="guest"&&(rule.scope_type!=="document"||rule.principal_type!=="employee"||rule.principal_id!==actor.id))continue;
  const matches=rule.principal_type==="all"?(actor.role!=="guest"||rule.effect==="deny")&&(rule.scope_type!=="department"||departments.has(rule.scope_id))&&(rule.scope_type!=="group"||groups.has(rule.scope_id))
   :rule.principal_type==="employee"?rule.principal_id===actor.id
   :rule.principal_type==="role"?rule.principal_id===actor.role
   :rule.principal_type==="department"?departments.has(rule.principal_id)
   :rule.principal_type==="group"?groups.has(rule.principal_id):false;
  if(!matches)continue;
  if(rule.effect==="deny"){denied|=rule.mask;continue;}
  if(rule.source_actor&&rule.source_document){
   const source=await one<Actor>(db,"SELECT * FROM employees WHERE id=? AND org_id=? AND status='Active' AND employment_status<>'Ended'",rule.source_actor,actor.org_id);
   if(!source)continue;
   let sourceMask=0;try{const effective=await staffActorWithAccess(db,source);sourceMask=await documentMask(db,effective,await documentContext(db,effective,rule.source_document),depth+1,evaluation);}catch{continue;}
   const required=permissionBit("view")|permissionBit(actor.role==="guest"?"external":"forward");
   if((sourceMask&required)!==required)continue;
  }
  allowed|=rule.mask;
 }
 const result=(chatUpload?allowed&(permissionBit("view")|(chatOwner?permissionBit("delete"):0)):allowed)&~denied;
 // View is mandatory for every operation on an existing file, even if an isolated action was granted.
 return context.document&&!(result&permissionBit("view"))?0:result;
}
export async function requireDocumentPermission(db:Db,actor:Actor,context:AccessContext,permission:DocumentPermission){
 const mask=await documentMask(db,actor,context);if(!(mask&permissionBit(permission)))return fail(403,`You do not have ${permission} permission for this item.`);return mask;
}
export const allowedDocumentActions=(mask:number)=>documentPermissions.filter(p=>mask&permissionBit(p));
export async function documentEvent(db:Db,actor:Actor,action:string,documentId:string|null=null,detail="",recipient:string|null=null,versionId:string|null=null,folderId:string|null=null){
 await run(db,"INSERT INTO doc_events(id,org_id,actor_id,document_id,folder_id,action,detail,recipient_id,version_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)",id(),actor.org_id,actor.id,documentId,folderId,action,detail.slice(0,1000),recipient,versionId,now());
}
export async function documentLock(db:Db,actor:Actor,documentId?:string){
 // Serialize policy changes, revocation and file mutations for this organization.
 await one(db,"SELECT id FROM organizations WHERE id=? FOR UPDATE",actor.org_id);
 if(documentId)await one(db,"SELECT id FROM doc_entries WHERE id=? AND org_id=? FOR UPDATE",documentId,actor.org_id);
}
