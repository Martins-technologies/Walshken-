import {receiveResendEvent} from "@/lib/walshken/resend-events";
import {database,handleError} from "@/lib/walshken/server";

export const runtime="nodejs";

export async function POST(request:Request) {
  try{return await receiveResendEvent(database(),request);}
  catch(error){return handleError(error);}
}
