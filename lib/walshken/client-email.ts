import {fail,id,type Db} from "./server";
import {deliverResend,resendPayload,resendSettings,type EmailContent,type ResendSettings} from "./resend";
import {resendPortalOrigin} from "./resend-settings";
import {workspaceDatabase} from "./database";

export type ClientEmailSender = ResendSettings;
export const clientEmailSender = (db:Db) => resendSettings(db,"client");

export async function clientEmailAvailable() {
  const db=workspaceDatabase();
  if(!db)return false;
  return clientEmailSender(db).then(Boolean).catch(()=>false);
}

export function clientEmailOrigin() {
  return resendPortalOrigin("client");
}

export async function requireClientEmailSender(db: Db) {
  const settings = await clientEmailSender(db).catch(() => null);
  if (!settings) return fail(503, "Email verification is unavailable because a verified sender is not connected. Contact Walshken support.");
  return settings;
}

export async function sendClientEmail(sender: ClientEmailSender, recipient: string, message:EmailContent, key:string) {
  return deliverResend(sender,resendPayload(`Walshken <${sender.from}>`,recipient,message),key);
}

export async function verifyResendConnection(sender: ResendSettings) {
  const result = await sendClientEmail(sender,"delivered@resend.dev",{
    subject:"Walshken email connection test",text:"Walshken is verifying its saved sender using Resend's test address.",
  },"walshken-resend-test/"+id());
  if (!result.receipt) return fail(502,"Resend did not accept the test. Check the API key, verified sender and provider limits.");
}
