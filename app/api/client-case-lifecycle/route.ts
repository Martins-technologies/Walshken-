import { caseLifecycleView, caseWorkflowSettings, mutateCaseLifecycle, requireCaseFile } from "@/lib/walshken/client-case-lifecycle";
import { checkOrigin, currentActor, database, fail, handleError, json, needsStaffMfa, payload, requireStaff, str, throttle } from "@/lib/walshken/server";

export const runtime="nodejs";

async function staff(request:Request) {
  requireCaseFile();
  const db=database(),actor=await currentActor(db,request);
  if(!actor)return fail(401,"Sign in to your staff account.");
  if(needsStaffMfa(actor))return fail(403,"Complete two-factor authentication to access client cases.");
  requireStaff(actor);
  return {db,actor};
}

export async function GET(request:Request) {
  try{
    const {db,actor}=await staff(request),params=new URL(request.url).searchParams;
    await throttle(db,"case-lifecycle-view:"+actor.id,120,60000);
    if(params.get("settings")==="1")return json(await caseWorkflowSettings(db,actor));
    return json(await caseLifecycleView(db,actor,str(params.get("case"),"case",80),params.get("view")==="team"));
  }catch(error){return handleError(error);}
}

export async function POST(request:Request) {
  try{
    checkOrigin(request);
    const {db,actor}=await staff(request);
    await throttle(db,"case-lifecycle-write:"+actor.id,60,60000);
    return await mutateCaseLifecycle(db,actor,await payload(request));
  }catch(error){return handleError(error);}
}
