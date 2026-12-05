import {
  disableReminderScheduler, enableReminderScheduler, reminderSchedulerContext, reminderSchedulerStatus,
} from "@/lib/walshken/reminder-scheduler";
import { checkOrigin, currentActor, database, fail, handleError, json, needsStaffMfa, payload, requireSuper, throttle } from "@/lib/walshken/server";

async function administration(request: Request) {
  if (!reminderSchedulerContext()) return fail(404, "Preview reminder scheduling is unavailable.");
  const db = database();
  const actor = await currentActor(db, request);
  if (!actor) return fail(401, "Sign in to your staff workspace.");
  requireSuper(actor);
  if (needsStaffMfa(actor)) return fail(403, "Complete staff authentication before changing integrations.");
  return { db, actor };
}

export async function GET(request: Request) {
  try {
    const { db, actor } = await administration(request);
    return json(await reminderSchedulerStatus(db, actor));
  } catch (error) {
    return handleError(error);
  }
}

export async function POST(request: Request) {
  try {
    checkOrigin(request);
    const { db, actor } = await administration(request);
    await throttle(db, `preview-reminder-scheduler:${actor.id}`, 6, 60_000);
    const data = await payload(request);
    if (data.action === "enable") return json(await enableReminderScheduler(db, actor, data));
    if (data.action === "disable") return json(await disableReminderScheduler(db, actor));
    return fail(400, "Choose a reminder scheduler action.");
  } catch (error) {
    return handleError(error);
  }
}
