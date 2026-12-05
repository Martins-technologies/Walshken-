import { maintainClientAppointmentReminders } from "@/lib/walshken/client-appointments";
import { maintainCaseFollowups } from "@/lib/walshken/client-case-followups";
import { sendDocumentExpiryReminders } from "@/lib/walshken/client-documents";
import { processClientNotificationEmails } from "@/lib/walshken/client-notifications";
import { remindClientPayments } from "@/lib/walshken/client-payment-plans";
import { processMeetingInvitationEmails } from "@/lib/walshken/meeting-invitation-email";
import { processInternalMeetingReminders } from "@/lib/walshken/meeting-invitations";
import { processNotificationEmails } from "@/lib/walshken/notification-email";
import { runAuthorizedReminders } from "@/lib/walshken/reminder-scheduler";
import { database, handleError, json, orgId } from "@/lib/walshken/server";

export const runtime = "nodejs";
export const maxDuration = 30;

export async function POST(request: Request) {
  try {
    await runAuthorizedReminders(request, database, async db => {
      const started = Date.now();
      await maintainCaseFollowups(db, orgId);
      await maintainClientAppointmentReminders(db, orgId);
      await sendDocumentExpiryReminders(db, orgId);
      await remindClientPayments(db);
      await processInternalMeetingReminders(db, orgId);
      const budget = () => Math.max(0, Math.min(7000, 23_000 - (Date.now() - started)));
      await Promise.all([
        processClientNotificationEmails(db, budget()),
        processNotificationEmails(db, budget()),
        processMeetingInvitationEmails(db, budget()),
      ]);
    });
    return json({ ok: true });
  } catch (error) {
    return handleError(error);
  }
}
