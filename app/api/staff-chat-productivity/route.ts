import { staffChatActor } from "@/lib/walshken/staff-chat-realtime";
import { staffChatProductivityAction, staffChatQuickView } from "@/lib/walshken/staff-chat-productivity";
import { staffChatProductivityEnabled } from "@/lib/walshken/staff-chat-productivity-events";
import { checkOrigin, database, fail, handleError, payload, throttle } from "@/lib/walshken/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    if (!staffChatProductivityEnabled()) return fail(404, "Chat organization is unavailable.");
    const db = database();
    const actor = await staffChatActor(db, request);
    await throttle(db, `staff-chat-productivity:read:${actor.id}`, 120, 60_000);
    return await staffChatQuickView(db, actor, new URL(request.url).searchParams);
  } catch (error) {
    return handleError(error);
  }
}

export async function POST(request: Request) {
  try {
    if (!staffChatProductivityEnabled()) return fail(404, "Chat organization is unavailable.");
    checkOrigin(request);
    const db = database();
    const actor = await staffChatActor(db, request);
    await throttle(db, `staff-chat-productivity:write:${actor.id}`, 70, 60_000);
    return await staffChatProductivityAction(db, actor, await payload(request));
  } catch (error) {
    return handleError(error);
  }
}
