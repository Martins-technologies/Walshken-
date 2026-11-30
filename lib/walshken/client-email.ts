import {fail,type Db} from "./server";
import {deliverResend,resendPayload,resendSettings,type EmailContent,type ResendSettings} from "./resend";
import {workspaceDatabase} from "./database";

export type ClientEmailSender = ResendSettings;
export const clientEmailSender = (db:Db) => resendSettings(db,"client");

export async function clientEmailAvailable() {
  const db=workspaceDatabase();
  if(!db)return false;
  return clientEmailSender(db).then(Boolean).catch(()=>false);
}

export function clientEmailOrigin() {
  const preview = process.env.VERCEL_ENV === "preview";
  const branch = process.env.VERCEL_BRANCH_URL || process.env.VERCEL_URL;
  const configured = preview ? branch && `https://${branch}` : process.env.WALSHKEN_CLIENT_EMAIL_ORIGIN || process.env.WALSHKEN_STAFF_EMAIL_ORIGIN;
  if (!configured) return null;
  try {
    const url = new URL(configured);
    if (url.protocol === "https:" && !url.username && !url.password && (!preview || url.hostname.endsWith(".vercel.app"))) return url.origin;
  } catch { /* Use the configured portal from the existing browser tab. */ }
  return null;
}

export async function requireClientEmailSender(db: Db) {
  const settings = await clientEmailSender(db).catch(() => null);
  if (!settings) return fail(503, "Email verification is unavailable because a verified sender is not connected. Contact Walshken support.");
  return settings;
}

export async function sendClientEmail(sender: ClientEmailSender, recipient: string, message:EmailContent, key:string) {
  return deliverResend(sender,resendPayload(`Walshken <${sender.from}>`,recipient,message),key);
}
