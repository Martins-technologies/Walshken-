import { decryptSettings, fail, one, type Db } from "./server";

export type ResendSettings = { apiKey: string; from: string; webhookSecret?: string; staffNotifications?: string };
type EmailAction = { label: string; url: string };
export type EmailContent = { subject: string; text: string; html?: string };
type ResendPayload = EmailContent & { from: string; to: string[] };

export function validateEmailSettings(settings: ResendSettings) {
  if (typeof settings.apiKey !== "string" || !/^re_[A-Za-z0-9_-]{10,200}$/.test(settings.apiKey)
    || typeof settings.from !== "string" || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(settings.from)) {
    return fail(400, "Provide a Resend API key and a verified sender email address.");
  }
  if (settings.webhookSecret && !validResendWebhookSecret(settings.webhookSecret)) {
    return fail(400, "Use the signing secret from the Resend webhook endpoint.");
  }
}

export function validResendWebhookSecret(secret: string) {
  return typeof secret === "string" && /^whsec_[A-Za-z0-9+/]{22,192}={0,2}$/.test(secret)
    && Buffer.from(secret.slice(6), "base64").length >= 16;
}

export function sharedResendEnvironment() {
  const apiKey=process.env.WALSHKEN_RESEND_API_KEY?.trim()??"";
  const from=process.env.WALSHKEN_RESEND_FROM?.trim()??"";
  return apiKey||from?{apiKey,from}:null;
}

export function staffEmailOrigin() {
  const preview=process.env.VERCEL_ENV==="preview";
  const branch=process.env.VERCEL_BRANCH_URL||process.env.VERCEL_URL;
  const raw=preview?(branch?`https://${branch}`:null):process.env.WALSHKEN_STAFF_EMAIL_ORIGIN||process.env.WALSHKEN_SITE_URL||"https://www.walshken.com";
  if (!raw) return null;
  try {
    const url=new URL(raw);
    return url.protocol==="https:"&&url.pathname==="/"&&!url.username&&!url.password&&!url.search&&!url.hash&&(!preview||url.hostname.endsWith(".vercel.app"))?url.origin:null;
  } catch { return null; }
}

export async function resendSettings(db: Db, scope: "staff" | "client" = "staff") {
  const saved = await one<{configuration:string; enabled:number}>(db, "SELECT configuration,enabled FROM integrations WHERE id='resend'");
  if (saved && !saved.enabled) return null;
  const qaClient = scope === "client" && (process.env.VERCEL_ENV === "preview" || process.env.NODE_ENV === "test");
  const clientKey = qaClient ? process.env.WALSHKEN_CLIENT_RESEND_API_KEY?.trim() : undefined;
  const clientFrom = qaClient ? process.env.WALSHKEN_CLIENT_RESEND_FROM?.trim() : undefined;
  const configured = saved ? await decryptSettings("resend",saved.configuration) as ResendSettings
    : clientKey || clientFrom ? {apiKey:clientKey??"",from:clientFrom??""} : sharedResendEnvironment();
  if (configured) validateEmailSettings(configured);
  return configured;
}

export const resendAvailable = (db:Db, scope?:"staff"|"client") => resendSettings(db,scope).then(Boolean,()=>false);

const escape = (input:string) => input.replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]!);

export function renderWalshkenEmail(subject:string, paragraphs:string[], action?:EmailAction, note?:string):EmailContent {
  const title = subject.replace(/[\r\n]+/g," ").trim();
  const lines = paragraphs.filter(Boolean);
  const url = action ? new URL(action.url) : null;
  if (url && (url.protocol!=="https:" || url.username || url.password)) return fail(400,"A secure URL is required for an email action.");
  const link = action && url ? `<p><a style="display:inline-block;padding:12px 16px;background:#174878;color:#fff;border-radius:6px;text-decoration:none" href="${escape(url.href)}">${escape(action.label)}</a></p>` : "";
  const html = `<div lang="en" style="max-width:550px;margin:auto;padding:24px;color:#19263b;font:16px/1.55 Arial,sans-serif"><p style="font-size:20px;color:#174878;font-weight:bold">Walshken</p><h1 style="font-size:24px;line-height:1.25">${escape(title)}</h1>${lines.map(line=>`<p>${escape(line).replace(/\n/g,"<br>")}</p>`).join("")}${link}${note?`<small style="color:#435068">${escape(note)}</small>`:""}</div>`;
  return {subject:title,text:[...lines,...(action&&url?[`${action.label}: ${url.href}`]:[]),...(note?[note]:[])].join("\n\n"),html};
}

export function resendPayload(from:string,to:string,content:EmailContent):ResendPayload {
  return {from,to:[to],subject:content.subject,text:content.text,...(content.html?{html:content.html}:{})};
}

export async function deliverResend(settings:ResendSettings, payload:ResendPayload|string, key:string, timeout=7_500) {
  const response = await fetch("https://api.resend.com/emails", {
    method:"POST",
    headers:{Authorization:`Bearer ${settings.apiKey}`,"Content-Type":"application/json","Idempotency-Key":key},
    body:typeof payload==="string"?payload:JSON.stringify(payload), redirect:"error", cache:"no-store",
    signal:AbortSignal.timeout(Math.max(1,timeout)),
  }).catch(()=>null);
  const result = response?.ok ? await response.json().catch(()=>null) : null;
  const receipt = typeof result?.id==="string" && /^[A-Za-z0-9_-]{1,200}$/.test(result.id) ? result.id as string : null;
  const retryable = !response || response.ok || [408,409,429].includes(response.status) || response.status>=500;
  const retryAfter = response?.headers.get("retry-after");
  const seconds = retryAfter ? Number(retryAfter) : NaN;
  const retryAfterMs = Number.isFinite(seconds) ? Math.max(0,seconds*1_000) : retryAfter ? Math.max(0,Date.parse(retryAfter)-Date.now()) : 0;
  return {receipt,retryable,retryAfterMs:Number.isFinite(retryAfterMs)?retryAfterMs:0,
    error:receipt?null:!response?"transport_unavailable":response.ok?"missing_provider_receipt":`provider_${response.status}`};
}

export function resendBackoff(attempt:number,retryAfterMs:number) {
  return Math.min(3_600_000,Math.max(60_000*2**attempt,retryAfterMs));
}
