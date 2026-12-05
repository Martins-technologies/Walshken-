import {clientPortalEnabled} from "./client-feature";
import {verifyResendEvent} from "./resend-events";
import {resendWebhookSecret} from "./resend-settings";
import {fail,json,run,type Db} from "./server";

export async function recordClientEmailEvent(db:Db,request:Request){
  if(!clientPortalEnabled())return fail(404,"Client Portal is unavailable.");
  const event=await verifyResendEvent(request,await resendWebhookSecret(db)??"");
  if(event)await run(db,`UPDATE client_notifications SET provider_delivery=?,provider_delivered_at=?
    WHERE provider_receipt=? AND (provider_delivered_at IS NULL OR provider_delivered_at<?)`,
    event.state,event.time,event.receipt,event.time);
  return json({ok:true});
}
