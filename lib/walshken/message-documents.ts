import { chatDocumentUpload, chatDocumentUploadsEnabled, documentContext, documentEvaluation, documentEvent, documentLock, documentMask, documentsEnabled, requireDocumentPermission } from "./document-access";
import { documentLimits, permissionBit } from "./document-types";
import { inspectDocument } from "./document-render";
import { deleteDocumentObject, putDocumentObject } from "./document-storage";
import { scanStaffUpload } from "./staff-delivery";
import { staffConversationAccess } from "./collaboration";
import { chatAttachmentLimit, chatVoiceMime, messageLinks, type ChatDocument, type ChatSharedContentPage } from "./chat-file-settings";
import { inspectChatVoice } from "./chat-voice";
import { staffChatAnnouncementVisibility } from "./staff-chat-events";
import { all, AppError, fail, id, json, now, run, staffActorWithAccess, str, throttle, type Actor, type Db } from "./server";

export const messageDocumentsEnabled = () => documentsEnabled() && process.env.WALSHKEN_MESSAGE_DOCUMENTS_ENABLED === "1";

type MessageDocumentRow = { id: string; document_id: string | null };

export function requestedMessageDocuments(data: Record<string,unknown>) {
  const legacy = str(data.document,"document",80,false);
  if (data.documents === undefined) return legacy ? [legacy] : [];
  if (!Array.isArray(data.documents) || data.documents.length > chatAttachmentLimit) {
    return fail(400,`Attach up to ${chatAttachmentLimit} documents per message.`);
  }
  const ids = data.documents.map(document => str(document,"document",80));
  if (legacy && ids[0] !== legacy) return fail(400,"The attached documents do not match the message.");
  if (new Set(ids).size !== ids.length) return fail(400,"Attach each document only once.");
  return ids;
}

export async function messageDocumentIds(db:Db, actor:Actor, conversation:string, rows:readonly MessageDocumentRow[]) {
  const ids = new Map(rows.map(row => [row.id,row.document_id ? [row.document_id] : []]));
  if (!rows.length) return ids;
  const extra = await all<{message_id:string;document_id:string}>(db, `SELECT message_id,document_id FROM staff_chat_message_attachments
    WHERE org_id=? AND conversation_id=? AND message_id=ANY(?::text[]) ORDER BY message_id,position`,actor.org_id,conversation,rows.map(row=>row.id));
  for (const entry of extra) ids.get(entry.message_id)?.push(entry.document_id);
  return ids;
}

export async function bindAdditionalMessageDocuments(db:Db, actor:Actor, conversation:string, message:string, documents:readonly string[]) {
  for (const [index, document] of documents.slice(1).entries()) {
    await run(db,"INSERT INTO staff_chat_message_attachments(org_id,conversation_id,message_id,document_id,position) VALUES(?,?,?,?,?)",
      actor.org_id,conversation,message,document,index+2);
  }
}

export async function visibleMessageDocuments(db:Db,actor:Actor,ids:ReadonlyMap<string,string[]>) {
  const output:Record<string,ChatDocument[]> = Object.create(null);
  const documents = new Set([...ids.values()].flat());
  if (!documents.size) return output;
  const evaluation = await documentEvaluation(db,actor);
  const names = new Map<string,string>();
  for (const document of documents) {
    const name = await messageDocumentName(db,actor,document,evaluation);
    if (name) names.set(document,name);
  }
  if (!names.size) return output;
  const voices=await all<{id:string}>(db,`SELECT d.id FROM doc_entries d JOIN doc_versions v ON v.id=d.current_version
    AND v.document_id=d.id AND v.org_id=d.org_id WHERE d.org_id=? AND d.chat_only=1 AND d.id=ANY(?::text[]) AND v.mime=?`,
    actor.org_id,[...names.keys()],chatVoiceMime);
  const voiceIds=new Set(voices.map(record=>record.id));
  for (const [message,attached] of ids) {
    const permitted = attached.flatMap(document=>{
      const name=names.get(document);
      return name ? [{id:document,name,...(voiceIds.has(document)?{mime:chatVoiceMime}:{})}] : [];
    });
    if (permitted.length) output[message]=permitted;
  }
  return output;
}

export async function messageSharedContent(db:Db, actor:Actor, target:string,before:string,cutoff:string,includeDocuments:boolean):Promise<ChatSharedContentPage> {
  const rows=await all<MessageDocumentRow & {body:string;created_at:string}>(db,`SELECT m.id,m.body,m.created_at,
    ${includeDocuments ? "m.document_id" : "NULL::text"} AS document_id
    FROM messages m WHERE m.conversation_id=? AND m.created_at>=? AND m.deleted_at IS NULL
    AND (${staffChatAnnouncementVisibility(actor,"m")}) AND (?='' OR m.created_at || '/' || m.id < ?)
    AND (strpos(lower(m.body),'https://')>0 ${includeDocuments ? `OR m.document_id IS NOT NULL OR EXISTS (
      SELECT 1 FROM staff_chat_message_attachments a WHERE a.org_id=? AND a.conversation_id=m.conversation_id AND a.message_id=m.id)` : ""})
    ORDER BY m.created_at DESC,m.id DESC LIMIT 31`,target,cutoff,before,before,...(includeDocuments?[actor.org_id]:[]));
  const page=rows.slice(0,30);
  const visible=includeDocuments?await visibleMessageDocuments(db,actor,await messageDocumentIds(db,actor,target,page)):{};
  const last=page.at(-1);
  return {
    documents:page.flatMap(row=>(visible[row.id]??[]).map(file=>({...file,message:row.id,createdAt:row.created_at}))),
    links:page.flatMap(row=>messageLinks(row.body).map(link=>({...link,message:row.id,createdAt:row.created_at}))),
    next:rows.length>30&&last?`${last.created_at}/${last.id}`:null,
  };
}

export async function shareMessageDocument(db: Db, actor: Actor, conversation: string, kind: string, document: string, message?: string) {
  if (!messageDocumentsEnabled()) return fail(404, "Document attachments are unavailable.");
  if (actor.role === "guest" || kind === "External") return fail(403, "Document attachments are for internal conversations.");
  await documentLock(db, actor, document);
  const context = await documentContext(db, actor, document);
  if (!context.document?.current_version) return fail(409, "The document has no available version.");
  const upload = context.document.chat_only ? await chatDocumentUpload(db, actor, document) : null;
  if (context.document.chat_only && (!upload || !message || upload.message_id || upload.conversation_id !== conversation ||
    context.document.owner_id !== actor.id)) return fail(403, "This upload can only be sent once in its original conversation.");
  const evaluation = await documentEvaluation(db, actor);
  if (upload) {
    await requireDocumentPermission(db, actor, await documentContext(db, actor), "upload");
    await requireDocumentPermission(db, actor, context, "view");
  } else if (!((await documentMask(db, actor, context, 0, evaluation)) & permissionBit("forward"))) {
    return fail(403, "You do not have permission to share this document.");
  }
  const members = await all<Actor>(db, `SELECT e.* FROM conversation_members m JOIN employees e ON e.id=m.employee_id
    WHERE m.conversation_id=? AND e.org_id=? AND e.id<>? AND e.status='Active' AND e.employment_status<>'Ended'
    ORDER BY e.id FOR KEY SHARE OF m`, conversation, actor.org_id, actor.id);
  const recipients: Actor[] = [];
  for (const member of members) {
    const recipient = await staffActorWithAccess(db, member);
    try {
      await staffConversationAccess(db, recipient, conversation);
      recipients.push(recipient);
    } catch (error) {
      if (!(error instanceof AppError) || error.status !== 404) throw error;
    }
  }
  if (!recipients.length) return fail(409, "This conversation has no active recipients.");
  if (upload) {
    if (recipients.some(recipient=>recipient.role==="guest")) return fail(403, "Document attachments are for internal conversations.");
    const saved = await run(db, `UPDATE doc_chat_uploads SET message_id=?,recipient_ids=?::text[]
      WHERE org_id=? AND document_id=? AND message_id IS NULL`, message!, recipients.map(recipient=>recipient.id), actor.org_id, document);
    if (!saved.count) return fail(409, "This upload was already sent.");
  } else {
    for (const recipient of recipients) {
      if (recipient.role === "guest" || !((await documentMask(db, recipient, context, 0, evaluation)) & permissionBit("view"))) {
        return fail(403, "Everyone in the conversation must already have permission to view the document. Review its access rules in Documents.");
      }
    }
  }
  await documentEvent(db, actor, "Shared in conversation", document, "Private document reference in conversation " + conversation,
    recipients.length === 1 ? recipients[0].id : null, context.document.current_version);
}

export async function uploadMessageDocumentFile(db: Db, actor: Actor, request: Request, verifyConversation: (tx:Db, target:string)=>Promise<void>) {
  if (!chatDocumentUploadsEnabled()) return fail(404, "Chat uploads are unavailable.");
  if (actor.role === "guest") return fail(403, "Document uploads are for internal conversations.");
  await throttle(db, `document-upload:${actor.id}`, 12, 60_000);
  if (Number(request.headers.get("content-length")??0)>documentLimits.bytes+20_000) return fail(413, "Choose a file up to 3 MB.");
  const data = await request.formData();
  const file = data.get("file"), conversation = str(data.get("conversation"),"conversation",80);
  if (!(file instanceof File) || file.size>documentLimits.bytes) return fail(400,"Choose a supported file up to 3 MB.");
  await verifyConversation(db, conversation);
  await requireDocumentPermission(db, actor, await documentContext(db, actor), "upload");

  const bytes = Buffer.from(await file.arrayBuffer());
  await scanStaffUpload(db, bytes, actor, file.name);
  const inspected = file.name.toLowerCase().endsWith(".wav") ? inspectChatVoice(bytes) : await inspectDocument(file.name, bytes);
  const target = id(), version = id(), cleanup = id(), key = `walshken/${actor.org_id}/documents/${target}/${version}`;
  const name = inspected.mime===chatVoiceMime?"Voice note":inspected.filename.slice(0,150);
  await run(db, "INSERT INTO doc_object_cleanup(id,org_id,storage_key,created_at) VALUES(?,?,?,?)", cleanup, actor.org_id, key, now());
  await putDocumentObject(db, key, bytes, inspected.mime);
  try {
    await db.transaction(async tx=>{
      await verifyConversation(tx, conversation);
      await documentLock(tx, actor);
      await requireDocumentPermission(tx, actor, await documentContext(tx, actor), "upload");
      const created = now();
      await run(tx, `INSERT INTO doc_entries(id,org_id,owner_id,name,chat_only,created_at,updated_at)
        VALUES(?,?,?,?,1,?,?)`, target, actor.org_id, actor.id, name, created, created);
      await run(tx, `INSERT INTO doc_versions(id,org_id,document_id,version,filename,mime,bytes,sha256,storage_key,page_count,created_by,created_at)
        VALUES(?,?,?,1,?,?,?,?,?,?,?,?)`, version, actor.org_id, target, inspected.filename, inspected.mime, bytes.length,
        inspected.sha256, key, inspected.pages, actor.id, created);
      await run(tx, "UPDATE doc_entries SET current_version=? WHERE id=? AND org_id=?", version, target, actor.org_id);
      await run(tx, "INSERT INTO doc_chat_uploads(document_id,org_id,conversation_id) VALUES(?,?,?)", target, actor.org_id, conversation);
      await requireDocumentPermission(tx, actor, await documentContext(tx, actor, target), "view");
      await run(tx, "DELETE FROM doc_object_cleanup WHERE id=?", cleanup);
      await documentEvent(tx, actor, "Uploaded for conversation", target, `Version 1; ${inspected.filename}; ${bytes.length} bytes`, null, version);
    });
  } catch (error) {
    try {
      await deleteDocumentObject(db, key);
      await run(db, "DELETE FROM doc_object_cleanup WHERE id=?", cleanup);
    } catch { /* The cleanup queue retains the private key for retry. */ }
    throw error;
  }
  return json({ok:true,id:target,name,mime:inspected.mime},201);
}

export async function messageDocumentName(db: Db, actor: Actor, document: string, evaluation: Awaited<ReturnType<typeof documentEvaluation>>) {
  try {
    const context = await documentContext(db, actor, document);
    const view = (await documentMask(db, actor, context, 0, evaluation)) & permissionBit("view");
    return view && context.document?.current_version ? context.document.name : null;
  } catch (error) {
    if (error instanceof AppError && [403, 404, 409].includes(error.status)) return null;
    throw error;
  }
}

export async function attachableDocuments(db: Db, actor: Actor, query: string) {
  if (!messageDocumentsEnabled()) return fail(404, "Document attachments are unavailable.");
  if (actor.role === "guest") return fail(403, "Document attachments are for internal conversations.");
  const entries = await all<{ id: string }>(db, `SELECT id FROM doc_entries WHERE org_id=? AND deleted_at IS NULL
    AND revoked_at IS NULL AND current_version IS NOT NULL AND strpos(lower(name),lower(?))>0 ORDER BY updated_at DESC,id`, actor.org_id, query);
  const evaluation = await documentEvaluation(db, actor);
  const result: { id: string; name: string }[] = [];
  for (const entry of entries) {
    try {
      const context = await documentContext(db, actor, entry.id);
      if (context.document?.chat_only) continue;
      const mask = await documentMask(db, actor, context, 0, evaluation);
      if (mask & permissionBit("forward")) result.push({ id: entry.id, name: context.document!.name });
      if (result.length === 50) break;
    } catch (error) {
      if (!(error instanceof AppError) || ![403, 404, 409].includes(error.status)) throw error;
    }
  }
  return result;
}
