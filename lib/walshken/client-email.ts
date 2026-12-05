import {fail,id,type Db} from "./server";
import {resendPortalOrigin,resendSettings,type ResendSettings} from "./resend-settings";
import {workspaceDatabase} from "./database";

export type ClientEmailSender = {apiKey: string; from: string};

export function clientEmailSender(db: Db) {
  return resendSettings(db,true);
}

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

export async function sendClientEmail(sender: ClientEmailSender, recipient: string, message: {subject: string; text: string}, key: string) {
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {Authorization: `Bearer ${sender.apiKey}`, "Content-Type": "application/json", "Idempotency-Key": key},
    body: JSON.stringify({from: `Walshken <${sender.from}>`, to: [recipient], subject: message.subject, text: message.text}),
    redirect: "error",
    signal: AbortSignal.timeout(7_500),
    cache: "no-store",
  }).catch(() => null);
  const result = response?.ok ? await response.json().catch(() => null) : null;
  const receipt = typeof result?.id === "string" && /^[A-Za-z0-9_-]{1,200}$/.test(result.id) ? result.id as string : null;
  return {receipt, retryable: !response || response.ok || response.status === 408 || response.status === 409 || response.status === 429 || response.status >= 500};
}

export async function verifyResendConnection(sender: ResendSettings) {
  const result = await sendClientEmail(sender,"delivered@resend.dev",{
    subject:"Walshken email connection test",text:"Walshken is verifying its saved sender using Resend's test address.",
  },"walshken-resend-test/"+id());
  if (!result.receipt) return fail(502,"Resend did not accept the test. Check the API key, verified sender and provider limits.");
}
