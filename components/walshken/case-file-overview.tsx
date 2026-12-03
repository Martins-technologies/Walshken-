"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ArrowDown, ArrowUpRight, CalendarClock, CircleDollarSign, ClipboardCheck, FileCheck, History } from "lucide-react";
import type { CaseTimelineEvent } from "@/lib/walshken/case-file-overview";
import { clientRequest } from "./client-access";
import { caseLink, dateLabel } from "./client-ui";
import styles from "./case-file-overview.module.css";

type Timeline = { events: CaseTimelineEvent[]; nextCursor: string | null };
type Money = { currency: string; invoiced_minor: string; received_minor: string; outstanding_minor: string };
type Followups = {
  next: { id: string; title: string; dueAt: string; staffName: string } | null;
  overdue: number;
  open: number;
};
type Overview = {
  timeline: Timeline;
  documents: { required: number; verified: number };
  finances: Money[] | null;
  followups: Followups | null;
  filing: { title: string; status_label: string; occurred_at: string } | null;
  lastActivity: string;
};

function moneyLabel(value: string, currency: string) {
  const minor = BigInt(value);
  const absolute = minor < 0n ? -minor : minor;
  const amount = new Intl.NumberFormat("en-CA", { style: "currency", currency, currencyDisplay: "code" })
    .formatToParts(absolute / 100n)
    .map(part => part.type === "fraction" ? (absolute % 100n).toString().padStart(2, "0") : part.value)
    .join("");
  return (minor < 0n ? "−" : "") + amount;
}

function CaseTimeline({ events, staff }: { events: CaseTimelineEvent[]; staff: boolean }) {
  return events.length ? <ol className={styles.timeline}>
    {events.map(event => <li key={event.id}>
      <header><span>{event.category}</span>{staff && <span>{event.visibility === "Client" ? "Client visible" : "Internal"}</span>}</header>
      <strong>{event.title}</strong>
      {event.description && <p>{event.description}</p>}
      <small>{event.actor && `${event.actor} · `}{dateLabel(event.occurred_at)}</small>
    </li>)}
  </ol> : <p className={styles.empty}>Case activity will appear here.</p>;
}

export function CaseFileOverviewPanel({ caseId, audience, tab, version = 0, navigate }: {
  caseId: string;
  audience: "staff" | "client";
  tab?: "overview" | "timeline";
  version?: number;
  navigate?: (tab: string) => void;
}) {
  const [current, setCurrent] = useState<Overview>();
  const [older, setOlder] = useState<Timeline>();
  const [error, setError] = useState("");
  const [pageError, setPageError] = useState("");
  const [loadingPage, setLoadingPage] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const staff = audience === "staff";
  const query = "/api/client-case-file?" + new URLSearchParams({ case: caseId, audience });
  useEffect(() => {
    const controller = new AbortController();
    const request = async () => {
      if (document.hidden) return;
      try {
        const data = await clientRequest<Overview>(query, undefined, controller.signal);
        if (!controller.signal.aborted) { setCurrent(data); setError(""); }
      } catch (reason) {
        if (!controller.signal.aborted) {
          setError((reason as Error).message);
          setCurrent(undefined);
        }
      }
    };
    void request();
    const timer = staff ? undefined : window.setInterval(() => void request(), 15_000);
    document.addEventListener("visibilitychange", request);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", request);
    };
  }, [query, staff, version, attempt]);

  const nextCursor = older ? older.nextCursor : current?.timeline.nextCursor;
  async function more() {
    if (!nextCursor || loadingPage) return;
    setPageError(""); setLoadingPage(true);
    try {
      const data = await clientRequest<{ timeline: Timeline }>(query + "&cursor=" + encodeURIComponent(nextCursor));
      setOlder(previous => ({ events: [...(previous?.events ?? []), ...data.timeline.events], nextCursor: data.timeline.nextCursor }));
    } catch (reason) { setPageError((reason as Error).message); }
    finally { setLoadingPage(false); }
  }

  if (error) return <section className={styles.panel}><p role="alert">{error}</p>
    <button className="btn btn-outline btn-small" onClick={() => setAttempt(value => value + 1)}>Retry</button></section>;
  if (!current) return <p className={styles.panel} role="status">Loading case summary…</p>;

  const events = [...new Map([...current.timeline.events, ...(older?.events ?? [])].map(event => [event.id, event])).values()];
  const summary = tab !== "timeline";
  const followups = current.followups;
  const toTab = (value: string, label: string) => navigate &&
    <button className={styles.jump} type="button" onClick={() => navigate(value)}>{label}<ArrowUpRight size={14}/></button>;
  const toPage = (section: "documents" | "payments", label: string) =>
    <Link className={styles.jump} href={caseLink(section, caseId)}>{label}<ArrowUpRight size={14}/></Link>;
  return <div className={styles.workspace}>
    {summary && <div className={styles.summary}>
      <section className={styles.panel}>
        <h3><ClipboardCheck size={18}/> Document checklist</h3>
        <p className={styles.readout}>{current.documents.verified} of {current.documents.required} verified</p>
        <p>{current.documents.required
          ? `${current.documents.required - current.documents.verified} still need upload or review.`
          : "No required documents have been added."}</p>
        {staff ? toTab("documents", "Open checklist") : toPage("documents", "Open checklist")}
      </section>
      {current.finances && <section className={styles.panel}>
        <h3><CircleDollarSign size={18}/> Case balance</h3>
        {current.finances.length ? current.finances.map(total => <dl className={styles.money} key={total.currency}>
          <div><dt>Invoiced</dt><dd>{moneyLabel(total.invoiced_minor, total.currency)}</dd></div>
          <div><dt>Received</dt><dd>{moneyLabel(total.received_minor, total.currency)}</dd></div>
          <div><dt>Outstanding</dt><dd>{moneyLabel(total.outstanding_minor, total.currency)}</dd></div>
        </dl>) : <p className={styles.empty}>No invoices have been issued for this case.</p>}
        {staff ? toTab("finance", "Open case billing") : toPage("payments", "View invoices and payments")}
      </section>}
      {followups && <section className={styles.panel}>
        <h3><CalendarClock size={18}/> Next follow-up</h3>
        {followups.next ? <>
          <p className={styles.readout}>{followups.next.title}</p>
          <p>{dateLabel(followups.next.dueAt)} · {followups.next.staffName}</p>
        </> : <p className={styles.empty}>No open follow-ups are scheduled.</p>}
        {followups.open > 0 && <p>{followups.open} open{followups.overdue > 0 && ` · ${followups.overdue} overdue`}</p>}
        {toTab("followups", "Open follow-ups")}
      </section>}
      {staff && <section className={styles.panel}>
        <h3><FileCheck size={18}/> Application progress</h3>
        {current.filing ? <>
          <p className={styles.readout}>{current.filing.status_label}</p>
          <p>{current.filing.title} · {dateLabel(current.filing.occurred_at)}</p>
        </> : <p className={styles.empty}>No filing activity has been recorded.</p>}
        {toTab("filing", "Open filing and closure")}
      </section>}
    </div>}
    <section className={styles.panel} aria-label="Case timeline">
      <div className={styles.timelineHeader}>
        <h3><History size={18}/> {staff && summary ? "Recent activity" : "Case timeline"}</h3>
        {staff && summary && toTab("timeline", "Full timeline")}
      </div>
      {staff && summary && <p>Latest activity {dateLabel(current.lastActivity)}</p>}
      <CaseTimeline events={staff && summary ? events.slice(0, 5) : events} staff={staff}/>
      {pageError && <p role="alert">{pageError}</p>}
      {nextCursor && !(staff && summary) && <button className="btn btn-outline btn-small" type="button" disabled={loadingPage} onClick={() => void more()}>
        <ArrowDown size={15}/>{loadingPage ? "Loading…" : "Load earlier activity"}
      </button>}
    </section>
  </div>;
}
