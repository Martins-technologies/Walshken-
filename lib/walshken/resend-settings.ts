import {decryptSettings,fail,one,type Db} from "./server";

export type ResendSettings = {apiKey:string;from:string;webhookSecret?:string;staffNotifications?:string};

export const validResendWebhookSecret = (secret: string) => /^whsec_[A-Za-z0-9+/]{16,192}={0,2}$/.test(secret);

export function validateEmailSettings(settings: ResendSettings) {
  if (typeof settings.apiKey!=="string" || !/^re_[A-Za-z0-9_-]{10,200}$/.test(settings.apiKey)
    || typeof settings.from!=="string" || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(settings.from)) {
    return fail(400,"Provide a Resend API key and a verified sender email address.");
  }
  if (settings.webhookSecret && (typeof settings.webhookSecret!=="string" || !validResendWebhookSecret(settings.webhookSecret))) {
    return fail(400,"Use the signing secret from the Resend webhook endpoint.");
  }
}

async function savedResend(db: Db) {
  return one<{configuration:string;enabled:number}>(db,"SELECT configuration,enabled FROM integrations WHERE id='resend'");
}

export async function resendSettings(db: Db, legacyPreviewEnv = false): Promise<ResendSettings|null> {
  const saved = await savedResend(db);
  if (saved && !saved.enabled) return null;
  const settings = saved ? await decryptSettings("resend",saved.configuration) as ResendSettings
    : legacyPreviewEnv && (process.env.VERCEL_ENV==="preview" || process.env.NODE_ENV==="test")
      && (process.env.WALSHKEN_CLIENT_RESEND_API_KEY || process.env.WALSHKEN_CLIENT_RESEND_FROM)
      ? {apiKey:process.env.WALSHKEN_CLIENT_RESEND_API_KEY??"",from:process.env.WALSHKEN_CLIENT_RESEND_FROM??""} : null;
  if (settings) validateEmailSettings(settings);
  return settings;
}

export async function resendWebhookSecret(db: Db) {
  const saved = await savedResend(db);
  if (saved && !saved.enabled) return null;
  const settings = saved ? await decryptSettings("resend",saved.configuration) as ResendSettings : null;
  const secret = settings?.webhookSecret || process.env.WALSHKEN_CLIENT_RESEND_WEBHOOK_SECRET || "";
  return validResendWebhookSecret(secret)?secret:null;
}

export function resendPortalOrigin(audience: "staff"|"client") {
  const preview = process.env.VERCEL_ENV==="preview";
  const branch = process.env.VERCEL_BRANCH_URL || process.env.VERCEL_URL;
  const configured = preview ? branch && `https://${branch}` : (audience==="client" ? process.env.WALSHKEN_CLIENT_EMAIL_ORIGIN : null)
    || process.env.WALSHKEN_STAFF_EMAIL_ORIGIN || process.env.WALSHKEN_SITE_URL || "https://www.walshken.com";
  if (!configured) return null;
  try {
    const url = new URL(configured);
    if (url.protocol==="https:" && url.pathname==="/" && !url.search && !url.hash && !url.username && !url.password
      && (!preview || url.hostname.endsWith(".vercel.app"))) return url.origin;
  } catch { /* A misconfigured link stays unavailable. */ }
  return null;
}
