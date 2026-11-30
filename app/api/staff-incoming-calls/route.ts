import { currentActor, database, fail, handleError, json, needsStaffMfa } from "@/lib/walshken/server";
import { incomingStaffCalls } from "@/lib/walshken/staff-instant-calls";
import { staffSectionAllowed } from "@/lib/walshken/workspace-features";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    const db = database();
    const actor = await currentActor(db,request);
    if (!actor) return fail(401,"Sign in to your staff workspace.");
    if (needsStaffMfa(actor) || !staffSectionAllowed(actor,"calls")) return fail(403,"Calls are unavailable for this account.");
    return json({calls:await incomingStaffCalls(db,actor)},200,{"Cache-Control":"private, no-store"});
  } catch (error) {
    return handleError(error);
  }
}
