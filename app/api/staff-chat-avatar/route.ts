import { staffConversationAccess } from "@/lib/walshken/collaboration";
import { staffChatAvatar } from "@/lib/walshken/staff-chat-extras";
import { currentActor, database, fail, handleError, needsStaffMfa, requireStaff, str } from "@/lib/walshken/server";
import { staffChannelFeature, staffFeatureAllowed } from "@/lib/walshken/workspace-features";

export const runtime="nodejs";

export async function GET(request: Request) {
  try{
    const db=database(),actor=await currentActor(db,request);
    if(!actor)return fail(401,"Sign in to Messages.");
    requireStaff(actor);
    if(needsStaffMfa(actor))return fail(403,"Set up your authenticator.");
    const query=new URL(request.url).searchParams;
    const target=str(query.get("conversation"),"conversation",80),employee=str(query.get("employee"),"employee",80);
    return await db.transaction(async tx=>{
      const conversation=await staffConversationAccess(tx,actor,target);
      if(!staffFeatureAllowed(actor,staffChannelFeature(conversation.kind)))return fail(404,"This profile photo is unavailable.");
      return staffChatAvatar(tx,actor,conversation.id,employee);
    });
  }catch(error){return handleError(error);}
}
