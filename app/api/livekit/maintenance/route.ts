import {processInternalMeetingReminders} from "@/lib/walshken/meeting-invitations";
import { maintainClientCalls } from "@/lib/walshken/client-calls";
import { clientPortalEnabled } from "@/lib/walshken/client-feature";
import { maintainClientDocuments } from "@/lib/walshken/client-documents";
import { processClientNotificationEmails } from "@/lib/walshken/client-notifications";
import { maintainClientAppointmentReminders } from "@/lib/walshken/client-appointments";
import { maintainCaseFollowups } from "@/lib/walshken/client-case-followups";
import { remindClientPayments } from "@/lib/walshken/client-payment-plans";
import { purgeExpiredClientChallenges } from "@/lib/walshken/client-auth";
import {processMeetingInvitationEmails} from "@/lib/walshken/meeting-invitation-email";
import {maintainProjects} from "@/lib/walshken/projects";
import {processNotificationEmails} from "@/lib/walshken/notification-email";
import {purgeOldResendEvents} from "@/lib/walshken/resend-events";
import { maintenanceAuthorized } from "@/lib/walshken/maintenance-auth";
import { maintainMeetings } from "@/lib/walshken/meetings";
import { purgeExpiredStaffChatDrafts } from "@/lib/walshken/staff-chat-drafts";
import { maintainStaffChatProductivity } from "@/lib/walshken/staff-chat-productivity";
import { maintainStaffWebPush } from "@/lib/walshken/staff-web-push";
import { database, fail, handleError, json, now, orgId } from "@/lib/walshken/server";
export const runtime="nodejs";
export const maxDuration=60;
export async function GET(request:Request){
  try{
    const secret=process.env.CRON_SECRET,provided=request.headers.get("authorization")??"";
    if(!secret)return fail(503,"Calling maintenance is awaiting server configuration.");
    if(!maintenanceAuthorized(provided,secret,process.env.VERCEL_ENV==="preview"))return fail(401,"Unauthorized.");
    const started=Date.now(),db=database();
    const result=await maintainMeetings(db);
    const staffChat = await maintainStaffChatProductivity(db,orgId,Math.max(0,Math.min(2500,40000-(Date.now()-started))))
      .then(metrics=>({...metrics,retry:false}),()=>({reminders:0,scheduled:0,retry:true}));
    const expiredChatDrafts = Date.now()-started<36_000 ? await purgeExpiredStaffChatDrafts(db).catch(()=>null) : 0;
    const projects=await maintainProjects(db);
    const meetingReminders=await processInternalMeetingReminders(db,orgId);
    const clientPortal = clientPortalEnabled() ? {
      calls: await maintainClientCalls(db,orgId),
      documents: await maintainClientDocuments(db,orgId),
      appointments: await maintainClientAppointmentReminders(db,orgId),
      caseFollowups: await maintainCaseFollowups(db,orgId,now(),Math.max(0,Math.min(3_000,40_000-(Date.now()-started)))),
      payments: await remindClientPayments(db),
      expiredChallenges: await purgeExpiredClientChallenges(db),
      notifications: await processClientNotificationEmails(db,Math.max(0,Math.min(8500,41000-(Date.now()-started)))),
    } : undefined;
    const [notificationEmails,meetingInvitationEmails,expiredEmailReceipts]=await Promise.all([
      processNotificationEmails(db,Math.max(0,Math.min(12000,45000-(Date.now()-started)))),
      processMeetingInvitationEmails(db,Math.max(0,Math.min(11000,45000-(Date.now()-started)))),
      purgeOldResendEvents(db).catch(()=>null),
    ]);
    const staffWebPush = await maintainStaffWebPush(db,orgId,Math.max(0,Math.min(3500,48500-(Date.now()-started))));
    return json({...result,projects,meetingReminders,notificationEmails,meetingInvitationEmails,expiredEmailReceipts,clientPortal,
      staffChat,expiredChatDrafts,staffWebPush},result.errors.length||staffChat.retry||expiredChatDrafts===null?503:200);
  }catch(error){return handleError(error);}
}
