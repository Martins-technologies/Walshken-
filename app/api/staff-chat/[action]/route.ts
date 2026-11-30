import { acknowledgeStaffChat, staffChatActivity, staffChatActor, staffChatHeartbeat, staffChatPresencePreferences, staffChatStream, staffChatTyping } from "@/lib/walshken/staff-chat-realtime";
import { checkOrigin, cookieValue, database, digest, fail, handleError, json, payload, str, throttle } from "@/lib/walshken/server";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=60;
type Context={params:Promise<{action:string}>};

export async function GET(request:Request,{params}:Context){
  try{
    const {action}=await params,db=database(),actor=await staffChatActor(db,request);
    const target=str(new URL(request.url).searchParams.get("conversation")??"","conversation",80,false);
    if(action==="stream"){
      await throttle(db,`staff-chat-stream:${actor.id}`,36,60_000);
      return await staffChatStream(db,request,actor,target);
    }
    if(action==="activity"){
      await throttle(db,`staff-chat-activity:${actor.id}`,100,60_000);
      return await staffChatActivity(db,actor,target);
    }
    return fail(404,"Messaging endpoint unavailable.");
  }catch(error){return handleError(error);}
}

export async function POST(request:Request,{params}:Context){
  try{
    checkOrigin(request);
    const {action}=await params,db=database(),actor=await staffChatActor(db,request);
    if(!["heartbeat","preferences","typing","ack"].includes(action))return fail(404,"Messaging endpoint unavailable.");
    await throttle(db,`staff-chat-${action}:${actor.id}`,action==="preferences"?15:100,60_000);
    const data=await payload(request);
    if(action==="preferences")return json({preferences:await staffChatPresencePreferences(db,actor,data)});
    if(action==="ack")return await acknowledgeStaffChat(db,actor,data);
    const session=await digest(cookieValue(request.headers.get("cookie")));
    if(action==="typing")return await staffChatTyping(db,actor,session,data);
    await staffChatHeartbeat(db,actor,session);
    return json({ok:true});
  }catch(error){return handleError(error);}
}
