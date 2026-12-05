import {decryptSettings,one,type Db} from "./server";
import {validResendWebhookSecret,type ResendSettings} from "./resend";

export {validateEmailSettings,type ResendSettings} from "./resend";

async function savedResend(db: Db) {
  return one<{configuration:string;enabled:number}>(db,"SELECT configuration,enabled FROM integrations WHERE id='resend'");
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
