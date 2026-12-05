import { caseFileOverview, readCaseTimelineCursor } from "@/lib/walshken/case-file-overview";
import { clientCaseFor, staffCaseFor } from "@/lib/walshken/client-cases";
import { caseFileEnabled, withClientDb } from "@/lib/walshken/client-feature";
import { clientActor } from "@/lib/walshken/customer";
import { currentActor, database, fail, handleError, json, needsStaffMfa, str, throttle } from "@/lib/walshken/server";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    if (!caseFileEnabled()) return fail(404, "Case file overview is unavailable.");
    const params = new URL(request.url).searchParams;
    const caseId = str(params.get("case"), "case", 80);
    const cursor = readCaseTimelineCursor(params.get("cursor"));
    const db = database();
    if (params.get("audience") === "staff") {
      const actor = await currentActor(db, request);
      if (!actor) return fail(401, "Sign in to your staff workspace.");
      if (needsStaffMfa(actor)) return fail(403, "Complete two-factor authentication to access client cases.");
      await throttle(db, "staff-case-file:" + actor.id, 90, 60_000);
      return await db.transaction(async transaction => {
        const row = await staffCaseFor(transaction, actor, caseId);
        return json(await caseFileOverview(transaction, row, cursor, actor));
      });
    }
    const actor = await clientActor(db, request, { touch: false });
    await throttle(db, "client-case-file:" + actor.id, 90, 60_000);
    return await withClientDb(db, actor.id, async transaction => {
      const row = await clientCaseFor(transaction, actor.id, caseId);
      return json(await caseFileOverview(transaction, row, cursor));
    });
  } catch (error) {
    return handleError(error);
  }
}
