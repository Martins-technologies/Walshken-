import { caseFollowupData, caseFollowupSettings, changeCaseFollowup, requireCaseFollowups, saveCaseFollowupSettings } from "@/lib/walshken/client-case-followups";
import { caseFollowupBuckets } from "@/lib/walshken/client-case-followup-types";
import { checkOrigin, currentActor, database, fail, handleError, integer, json, needsStaffMfa, payload, pick, requireStaff, str, throttle } from "@/lib/walshken/server";

export const runtime = "nodejs";

async function authenticate(request: Request) {
  requireCaseFollowups();
  const db = database(), actor = await currentActor(db,request);
  if (!actor) return fail(401,"Sign in to view case follow-ups.");
  if (needsStaffMfa(actor)) return fail(403,"Complete two-factor authentication to view case follow-ups.");
  requireStaff(actor);
  return {db,actor};
}

export async function GET(request: Request) {
  try {
    const {db,actor} = await authenticate(request);
    await throttle(db,`client-case-followups:read:${actor.id}`,120,60_000);
    const query = new URL(request.url).searchParams;
    if (query.get("view") === "settings") return json(await caseFollowupSettings(db,actor));
    const caseId = str(query.get("case"),"case",80,false);
    const page = integer(query.get("page") ?? "1","page",1,1000);
    const bucket = pick(query.get("bucket") ?? "all",caseFollowupBuckets,"follow-up filter");
    const followup = str(query.get("followup"),"follow-up",80,false);
    return json(await caseFollowupData(db,actor,caseId,page,bucket,followup));
  } catch (error) { return handleError(error); }
}

export async function POST(request: Request) {
  try {
    checkOrigin(request);
    const {db,actor} = await authenticate(request);
    await throttle(db,`client-case-followups:write:${actor.id}`,60,60_000);
    const input = await payload(request), action = str(input.action,"follow-up action",20);
    if (action === "settings") return json(await saveCaseFollowupSettings(db,actor,input));
    const result = await changeCaseFollowup(db,actor,str(input.case,"case",80),action,input);
    return json(result,action === "create" ? 201 : 200);
  } catch (error) { return handleError(error); }
}
