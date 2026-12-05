import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { caseFileEnabled } from "./client-feature";
import {
  audit, decryptSettings, encryptSettings, fail, now, one, orgId, requireSuper, run, str,
  type Actor, type Db,
} from "./server";

export const reminderCallbackPath = "/api/client-reminders/run";
const providerOrigin = "https://api.cron-job.org";
const providerTimeout = 6000;
const runLeaseMs = 60_000;
const cadence = 5;

function fingerprint(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

export function reminderSchedulerContext() {
  const host = process.env.VERCEL_BRANCH_URL;
  if (!caseFileEnabled() || process.env.VERCEL_ENV !== "preview"
    || !host || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.vercel\.app$/i.test(host)) return null;
  const origin = `https://${host.toLowerCase()}`;
  const scope = fingerprint(`${orgId}:${origin}`).slice(0, 20);
  return {
    origin,
    target: origin + reminderCallbackPath,
    id: "preview-reminder-scheduler:" + scope,
    title: "Walshken Preview reminders " + scope,
  };
}

type SchedulerContext = NonNullable<ReturnType<typeof reminderSchedulerContext>>;
type SchedulerSettings = {
  apiKey: string;
  jobId: string;
  callbackHash: string;
  lastSuccess?: string;
  lastFailure?: string;
  lease?: string;
  remoteStopPending?: string;
};
type SchedulerRow = { configuration: string; enabled: number };
type ProviderJob = { jobId: number; enabled: boolean; title: string; url: string };

function schedulerAdmin(actor: Actor) {
  requireSuper(actor);
  const context = reminderSchedulerContext();
  if (actor.org_id !== orgId || !context) return fail(404, "Preview reminder scheduling is unavailable.");
  return context;
}

async function savedSettings(db: Db, context: SchedulerContext, lock = false) {
  const row = await one<SchedulerRow>(
    db, "SELECT configuration,enabled FROM integrations WHERE id=?" + (lock ? " FOR UPDATE" : ""), context.id,
  );
  if (!row) return null;
  const configuration = await decryptSettings(context.id, row.configuration) as SchedulerSettings;
  return { ...row, settings: configuration };
}

async function writeSettings(db: Db, context: SchedulerContext, settings: SchedulerSettings, enabled: boolean) {
  await run(db, `INSERT INTO integrations(id,configuration,enabled,updated_at) VALUES(?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET configuration=excluded.configuration,enabled=excluded.enabled,updated_at=excluded.updated_at`,
    context.id, await encryptSettings(context.id, settings), enabled ? 1 : 0, now());
}

async function providerRequest(apiKey: string, path: string, method = "GET", job?: Record<string, unknown>) {
  const response = await fetch(providerOrigin + path, {
    method,
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    ...(job ? { body: JSON.stringify({ job }) } : {}),
    redirect: "error",
    signal: AbortSignal.timeout(providerTimeout),
  }).catch(() => fail(502, "The reminder scheduler provider could not be reached. Try again."));
  if (response.status === 401 || response.status === 403) return fail(409, "The scheduler provider rejected the API key.");
  if (!response.ok) return fail(502, "The reminder scheduler provider could not complete the request. Try again.");
  if (method === "PATCH") return null;
  return response.json().catch(() => fail(502, "The scheduler provider returned an invalid response."));
}

function providerJobId(value: unknown): boolean {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

async function findManagedJob(context: SchedulerContext, apiKey: string): Promise<ProviderJob | undefined> {
  const result = await providerRequest(apiKey, "/jobs");
  if (result?.someFailed !== false || !Array.isArray(result.jobs)) {
    return fail(502, "The scheduler provider could not confirm the existing jobs. Try again.");
  }
  const matches = result.jobs.filter((job: Partial<ProviderJob> | null) => job?.title === context.title
    && job?.url === context.target && providerJobId(job.jobId)) as ProviderJob[];
  if (matches.length > 1) return fail(409, "Multiple matching jobs exist. Disable the duplicates in the provider console before continuing.");
  return matches[0];
}

function credential(value: unknown, label: string, required = true) {
  const secret = str(value, label, 400, required);
  if (secret && !/^[A-Za-z0-9._~-]{12,400}$/.test(secret)) return fail(400, `Enter a valid ${label}.`);
  return secret;
}

export async function reminderSchedulerStatus(db: Db, actor: Actor) {
  const context = schedulerAdmin(actor);
  const row = await savedSettings(db, context);
  return {
    enabled: Boolean(row?.enabled),
    cadence,
    target: context.target,
    remoteStopPending: row?.settings.remoteStopPending === "1",
    lastSuccess: row?.settings.lastSuccess ?? null,
    lastFailure: row?.settings.lastFailure ?? null,
  };
}

export async function enableReminderScheduler(db: Db, actor: Actor, data: Record<string, unknown>) {
  const context = schedulerAdmin(actor);
  const apiKey = credential(data.apiKey, "scheduler API key");
  const bypass = credential(data.bypass, "Preview automation bypass secret", false);
  const callback = randomBytes(32).toString("base64url");
  const settings: SchedulerSettings = { apiKey, jobId: "", callbackHash: fingerprint(callback) };
  // Verify private storage is configured before creating a job at the provider.
  await encryptSettings(context.id, settings);
  await db.transaction(async tx => {
    await one(tx, "SELECT id FROM organizations WHERE id=? FOR UPDATE", orgId);
    const saved = await savedSettings(tx, context, true);
    const job = await findManagedJob(context, apiKey);
    if (saved && (saved.enabled || saved.settings.remoteStopPending === "1") && String(job?.jobId) !== saved.settings.jobId) {
      return fail(409, "The API key must manage the current scheduler job. Disconnect the existing job before switching accounts.");
    }
    const headers = { Authorization: `WalshkenReminder ${callback}`, ...(bypass ? { "x-vercel-protection-bypass": bypass } : {}) };
    const details = {
      title: context.title,
      url: context.target,
      enabled: true,
      saveResponses: false,
      redirectSuccess: false,
      requestMethod: 1,
      requestTimeout: 30,
      extendedData: { headers, body: "" },
      schedule: {
        timezone: "UTC", expiresAt: 0, hours: [-1], mdays: [-1], months: [-1], wdays: [-1],
        minutes: Array.from({ length: 60 / cadence }, (_, index) => index * cadence),
      },
    };
    if (job) {
      await providerRequest(apiKey, `/jobs/${job.jobId}`, "PATCH", details);
      settings.jobId = String(job.jobId);
    } else {
      const created = await providerRequest(apiKey, "/jobs", "PUT", details);
      if (!providerJobId(created?.jobId)) return fail(502, "The provider could not confirm the scheduler registration. Retry to check for the existing job.");
      settings.jobId = String(created.jobId);
    }
    await writeSettings(tx, context, settings, true);
    await audit(tx, actor, "Preview reminder schedule enabled", "integration", context.id).run();
  });
  return { message: "Reminder job connected. The status will update after the first accepted run." };
}

export async function disableReminderScheduler(db: Db, actor: Actor) {
  const context = schedulerAdmin(actor);
  return db.transaction(async tx => {
    await one(tx, "SELECT id FROM organizations WHERE id=? FOR UPDATE", orgId);
    const row = await savedSettings(tx, context, true);
    if (!row || (!row.enabled && row.settings.remoteStopPending !== "1")) return { message: "Preview reminders are already disconnected." };
    const { settings } = row;
    let providerDisabled = false;
    try {
      const job = await findManagedJob(context, settings.apiKey);
      if (job && String(job.jobId) === settings.jobId) {
        if (job.enabled) await providerRequest(settings.apiKey, `/jobs/${job.jobId}`, "PATCH", { enabled: false });
        providerDisabled = true;
      }
      if (!job) providerDisabled = true;
    } catch {
      // Always revoke the local callback even if the provider cannot be reached.
    }
    await writeSettings(tx, context, { ...settings, callbackHash: "", remoteStopPending: providerDisabled ? "0" : "1" }, false);
    await audit(tx, actor, "Preview reminder schedule disabled", "integration", context.id).run();
    return { message: providerDisabled
      ? "Preview reminder schedule disabled."
      : "Walshken stopped accepting scheduled reminders. Check the provider console to disable the remaining job." };
  });
}

export function previewReminderCallback(request: Request) {
  const context = reminderSchedulerContext();
  if (!context || new URL(request.url).origin !== context.origin) return fail(404, "Preview reminders are unavailable.");
  const token = /^WalshkenReminder ([A-Za-z0-9_-]{43})$/.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!token) return fail(401, "Scheduler authorization is required.");
  return { context, tokenHash: fingerprint(token) };
}

export async function runAuthorizedReminders(request: Request, connect: () => Db, work: (db: Db) => Promise<void>) {
  const { context, tokenHash } = previewReminderCallback(request);
  const db = connect();
  const lease = now();
  const accepted = await db.transaction(async tx => {
    const row = await savedSettings(tx, context, true);
    if (!row?.enabled || !/^[a-f0-9]{64}$/.test(row.settings.callbackHash)
      || !timingSafeEqual(Buffer.from(tokenHash, "hex"), Buffer.from(row.settings.callbackHash, "hex"))) {
      return fail(401, "Scheduler authorization is required.");
    }
    if (row.settings.lease && Date.now() - Date.parse(row.settings.lease) < runLeaseMs) return false;
    await writeSettings(tx, context, { ...row.settings, lease }, true);
    return true;
  });
  if (!accepted) return;
  let success = false;
  try {
    await work(db);
    success = true;
  } finally {
    await db.transaction(async tx => {
      const row = await savedSettings(tx, context, true);
      if (!row?.enabled || row.settings.callbackHash !== tokenHash || row.settings.lease !== lease) return;
      const settings = { ...row.settings, lease: "", [success ? "lastSuccess" : "lastFailure"]: now() };
      await writeSettings(tx, context, settings, true);
    });
  }
}
