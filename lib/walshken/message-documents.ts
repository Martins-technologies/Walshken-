import { chatDocumentUpload, chatDocumentUploadsEnabled, documentContext, documentEvaluation, documentEvent, documentLock, documentMask, documentsEnabled, requireDocumentPermission } from "./document-access";
import { documentLimits, permissionBit } from "./document-types";
import { inspectDocument } from "./document-render";
import { deleteDocumentObject, putDocumentObject } from "./document-storage";
import { scanStaffUpload } from "./staff-delivery";
import { staffConversationAccess } from "./collaboration";
import { all, AppError, fail, id, json, now, run, staffActorWithAccess, str, throttle, type Actor, type Db } from "./server";

export const messageDocumentsEnabled = () => documentsEnabled() && process.env.WALSHKEN_MESSAGE_DOCUMENTS_ENABLED === "1";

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
  const inspected = await inspectDocument(file.name, bytes);
  const target = id(), version = id(), cleanup = id(), key = `walshken/${actor.org_id}/documents/${target}/${version}`;
  const name = inspected.filename.slice(0,150);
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
