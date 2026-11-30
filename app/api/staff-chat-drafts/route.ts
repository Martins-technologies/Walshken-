import { staffChatDraft } from "@/lib/walshken/staff-chat-drafts";
import { staffChatActor } from "@/lib/walshken/staff-chat-realtime";
import { checkOrigin, database, handleError, json, payload, throttle } from "@/lib/walshken/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const db = database();
    const actor = await staffChatActor(db, request);
    await throttle(db, `staff-chat-drafts-read:${actor.id}`, 100, 60_000);
    const search = new URL(request.url).searchParams;
    return json(await staffChatDraft(db, actor, search.get("conversation"), search.get("thread")));
  } catch (error) { return handleError(error); }
}

export async function PUT(request: Request) {
  try {
    checkOrigin(request);
    const db = database();
    const actor = await staffChatActor(db, request);
    await throttle(db, `staff-chat-drafts-save:${actor.id}`, 100, 60_000);
    const draft = await payload(request);
    return json(await staffChatDraft(db, actor, draft.conversation, draft.thread, draft));
  } catch (error) { return handleError(error); }
}
