"use client";

import { useCallback, useEffect, useState } from "react";
import { ActionForm, api, dateText, Disclosure, Panel, Quick, Status } from "./ui";

type SchedulerStatus = {
  enabled: boolean;
  cadence: number;
  target: string;
  remoteStopPending: boolean;
  lastSuccess: string | null;
  lastFailure: string | null;
};

export function ReminderSchedulerSettings({ secureStorage }: { secureStorage: boolean }) {
  const [status, setStatus] = useState<SchedulerStatus | null>(null);
  const [error, setError] = useState("");
  const refresh = useCallback((signal?: AbortSignal) => {
    api("reminder-scheduler", undefined, signal).then(result => {
      setStatus(result as SchedulerStatus);
      setError("");
    }).catch(reason => {
      if (!signal?.aborted) setError(reason instanceof Error ? reason.message : "The scheduler status could not be loaded.");
    });
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    refresh(controller.signal);
    return () => controller.abort();
  }, [refresh]);
  const failedLast = Boolean(status?.lastFailure && (!status.lastSuccess || status.lastFailure > status.lastSuccess));
  const delayed = Boolean(status?.lastSuccess && Date.now() - Date.parse(status.lastSuccess) > 3 * status.cadence * 60_000);
  const label = !status ? "Checking" : !status.enabled ? "Setup pending"
    : failedLast || delayed ? "Check scheduler" : status.lastSuccess ? "Running" : "Awaiting first run";
  return <Panel title="Automatic reminders" note="Connect cron-job.org to run Preview case follow-ups, time-based reminders and queued notifications."
    action={<Status>{label}</Status>}>
    {error && <p className="form-error" role="alert">{error}</p>}
    {status && <>
      <p className="form-note">Runs every {status.cadence} minutes. Target <code>{status.target}</code></p>
      {status.lastSuccess && <p className="form-note">Last successful run {dateText(status.lastSuccess, true)}</p>}
      {status.enabled && failedLast && <p className="form-note">The last run failed. Check the provider job before refreshing its status.</p>}
      {status.remoteStopPending && <p className="form-note" role="status">Walshken has stopped accepting requests. Retry disconnection or disable the job in the provider console.</p>}
      <div className="row-actions">
        <button className="btn btn-outline btn-small" type="button" onClick={() => refresh()}>Refresh status</button>
        {(status.enabled || status.remoteStopPending) && <Quick path="reminder-scheduler" data={{ action: "disable" }} refresh={() => refresh()}>{status.enabled ? "Disable reminders" : "Retry disconnection"}</Quick>}
      </div>
    </>}
    {status && secureStorage && <Disclosure title={status.enabled ? "Update scheduler credentials" : "Connect a scheduler"}>
      <p className="form-note">For a protected Preview, the optional Vercel Automation Bypass secret is shared with cron-job.org as a job header. Use a dedicated automation secret for this connection.</p>
      <ActionForm path="reminder-scheduler" fields={[
        { name: "apiKey", label: "cron-job.org API key", type: "password", required: true, min: 12, max: 400 },
        { name: "bypass", label: "Vercel Automation Bypass secret (optional)", type: "password", min: 12, max: 400 },
      ]} extra={{ action: "enable" }} submit="Connect and start reminders" refresh={() => refresh()}/>
    </Disclosure>}
  </Panel>;
}
