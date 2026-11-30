"use client";

import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./brand";
import { value, type RecordRow } from "./ui";
import styles from "./staff-chat-productivity.module.css";

const endpoint = "/api/staff-chat-productivity";
const readViews = [
  ["unread", "Unread"], ["mentions", "Mentions"], ["followed", "Followed threads"],
  ["saved", "Saved"], ["later", "Scheduled and reminders"], ["preferences", "Notification settings"],
] as const;
type View = typeof readViews[number][0];
type Item = {
  id: string; conversation: string; title: string; message: string | null; preview: string | null;
  at: string; state?: string; follow?: boolean; action?: "schedule" | "reminder"; draft_body?: string | null;
};
type AlertCategory = "messages" | "mentions" | "replies" | "announcements";
type Preferences = Record<AlertCategory, boolean> & { quietStart: string; quietEnd: string; timeZone: string };
const preferenceLabels: Array<[AlertCategory, string]> = [
  ["messages", "New messages"], ["mentions", "Mentions"], ["replies", "Replies to me or followed threads"], ["announcements", "Announcements"],
];

async function productRequest<T = { ok: boolean }>(data?: Record<string, unknown>, query = "", signal?: AbortSignal): Promise<T> {
  const response = await fetch(endpoint + query, {
    method: data ? "POST" : "GET", signal, credentials: "same-origin",
    headers: data ? { "Content-Type": "application/json" } : undefined,
    body: data ? JSON.stringify(data) : undefined,
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) throw new Error(result?.error ?? "Unable to complete this chat action.");
  return result as T;
}

export function clearStaffChatUnread(conversation: string) {
  return productRequest({ action: "clear-unread", conversation });
}

export function scheduleStaffMessage(conversation: string, dueAt: string, fields: Record<string, unknown>) {
  return productRequest({ ...fields, action: "schedule", conversation, dueAt });
}

function ProductDialog({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const node = dialog.current;
    const previous = document.activeElement;
    node?.showModal();
    return () => {
      node?.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);
  return createPortal(<dialog className={`chat-dialog ${styles.dialog}`} ref={dialog} aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); close(); }}>
    <div className="chat-dialog-heading"><h2 id={titleId}>{title}</h2>
      <button type="button" className="icon-button" onClick={close} aria-label="Close dialog"><Icon name="close"/></button>
    </div>
    {children}
  </dialog>, document.body);
}

function localDateTime(time: Date) {
  const offset = time.getTimezoneOffset() * 60_000;
  return new Date(time.getTime() - offset).toISOString().slice(0, 16);
}

function timeLabel(time: string) {
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(time));
}

function PickTime({ save, label, initial, close, body }: {
  save: (date: string, body?: string) => Promise<void>; label: string; initial?: string;
  close: () => void; body?: string;
}) {
  const [date, setDate] = useState(() => localDateTime(initial ? new Date(initial) : new Date(Date.now() + 3_600_000)));
  const [draft, setDraft] = useState(body ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await save(new Date(date).toISOString(), body === undefined ? undefined : draft);
      close();
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return <form className={styles.timeForm} onSubmit={submit}>
    {body !== undefined && <label>Message<textarea rows={3} value={draft} required maxLength={4000} disabled={busy}
      onChange={event => setDraft(event.target.value)}/></label>}
    <label>Local date and time<input type="datetime-local" value={date} min={localDateTime(new Date())}
      required disabled={busy} onChange={event => setDate(event.target.value)}/></label>
    <small>Time zone: {Intl.DateTimeFormat().resolvedOptions().timeZone}</small>
    {error && <p role="alert" className="form-error">{error}</p>}
    <div className={styles.formActions}>
      <button type="button" className="btn btn-outline btn-small" disabled={busy} onClick={close}>Cancel</button>
      <button type="submit" className="btn btn-blue btn-small" disabled={busy}>{busy ? "Saving…" : label}</button>
    </div>
  </form>;
}

export function StaffChatScheduleButton({ disabled, onSchedule }: { disabled: boolean; onSchedule: (dateIso: string) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className={styles.shortcut} disabled={disabled} onClick={() => setOpen(true)}>Schedule</button>
    {open && <ProductDialog title="Schedule a message" close={() => setOpen(false)}>
      <p>Your message will be sent at the selected time if you still have access to this conversation.</p>
      <PickTime save={onSchedule} label="Schedule send" close={() => setOpen(false)}/>
    </ProductDialog>}
  </>;
}

export function StaffChatMessageActions({ conversation, row, thread, onChanged, onNotice }: {
  conversation: string; row: RecordRow; thread?: string; onChanged: () => void; onNotice: (text: string) => void;
}) {
  const [reminder, setReminder] = useState(false);
  const [busy, setBusy] = useState(false);
  const message = value(row, "id");
  async function update(data: Record<string, unknown>, notice: string) {
    setBusy(true);
    try {
      await productRequest({ conversation, message, ...data });
      onChanged();
      onNotice(notice);
    } finally {
      setBusy(false);
    }
  }
  async function action(data: Record<string, unknown>, notice: string) {
    try { await update(data, notice); }
    catch (reason) { onNotice((reason as Error).message); }
  }
  async function copyLink() {
    const address = new URL("/staff/messages", window.location.origin);
    address.searchParams.set("conversation", conversation);
    address.searchParams.set("message", message);
    if (thread) address.searchParams.set("thread", thread);
    try {
      await navigator.clipboard.writeText(address.href);
      onNotice("Message link copied. Only people with access can open it.");
    } catch {
      onNotice("Your browser blocked clipboard access.");
    }
  }
  const saved = Boolean(row.chat_saved);
  const following = Boolean(row.chat_following);
  const remindAt = value(row, "chat_remind_at");
  return <>
    <button type="button" disabled={busy} onClick={() => void action({ action: "mark-unread" }, "Marked unread.")}>Mark unread</button>
    <button type="button" disabled={busy} onClick={() => void action({ action: "save", enabled: !saved }, saved ? "Removed from saved messages." : "Message saved.")}>{saved ? "Remove from saved" : "Save message"}</button>
    <button type="button" disabled={busy} onClick={() => void action({ action: "follow", enabled: !following }, following ? "Thread unfollowed." : "Following thread.")}>{following ? "Unfollow thread" : "Follow thread"}</button>
    <button type="button" disabled={busy} onClick={() => setReminder(true)}>{remindAt ? "Change reminder" : "Remind me"}</button>
    {remindAt && <button type="button" disabled={busy} onClick={() => void action({ action: "remind", dueAt: null }, "Reminder cancelled.")}>Cancel reminder</button>}
    <button type="button" onClick={() => void copyLink()}>Copy message link</button>
    {reminder && <ProductDialog title="Set a message reminder" close={() => setReminder(false)}>
      <p>Walshken will notify only you when the reminder is due.</p>
      <PickTime save={date => update({ action: "remind", dueAt: date }, "Reminder saved.")} initial={remindAt || undefined}
        label="Save reminder" close={() => setReminder(false)}/>
    </ProductDialog>}
  </>;
}

export function StaffChatNotificationSettings() {
  const [settings, setSettings] = useState<Preferences | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    productRequest<{ preferences: Preferences }>(undefined, "?view=preferences", controller.signal)
      .then(reply => setSettings(reply.preferences))
      .catch(reason => { if (!controller.signal.aborted) setError((reason as Error).message); });
    return () => controller.abort();
  }, []);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!settings) return;
    setBusy(true);setSaved(false);setError("");
    try { await productRequest({ action: "preferences", ...settings });setSaved(true); }
    catch (reason) { setError((reason as Error).message); }
    finally { setBusy(false); }
  }
  return <form className={styles.preferences} onSubmit={submit}>
    {settings ? <>
      <p>Choose which chat updates appear in your activity inbox.</p>
      {preferenceLabels.map(([key, title]) => <label key={key}>
        <input type="checkbox" checked={settings[key]} disabled={busy} onChange={event => {
          setSaved(false);setSettings({ ...settings, [key]: event.target.checked });
        }}/>{title}
      </label>)}
      <label>
        <input type="checkbox" checked={Boolean(settings.quietStart || settings.quietEnd)} disabled={busy} onChange={event => {
          setSaved(false);setSettings({ ...settings, quietStart: event.target.checked ? "22:00" : "", quietEnd: event.target.checked ? "07:00" : "" });
        }}/>Quiet hours for browser chat alerts
      </label>
      {(settings.quietStart || settings.quietEnd) && <fieldset className={styles.quietHours}>
        <legend>Daily quiet hours · {settings.timeZone}</legend>
        <label>From <input type="time" required value={settings.quietStart} disabled={busy} onChange={event => {
          setSaved(false);setSettings({ ...settings, quietStart: event.target.value });
        }}/></label>
        <label>Until <input type="time" required value={settings.quietEnd} disabled={busy} onChange={event => {
          setSaved(false);setSettings({ ...settings, quietEnd: event.target.value });
        }}/></label>
        <small>Chat updates stay in your activity inbox during quiet hours.</small>
      </fieldset>}
      <button className="btn btn-blue btn-small" type="submit" disabled={busy}>{busy ? "Saving…" : "Save preferences"}</button>
    </> : !error && <p role="status">Loading notification settings…</p>}
    {saved && <p role="status">Chat notification preferences saved.</p>}
    {error && <p role="alert" className="form-error">{error}</p>}
  </form>;
}

export function StaffChatQuickViews({ openConversation, revision }: {
  openConversation: (conversation: string, message?: string, thread?: string) => void; revision?: number;
}) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<View>("unread");
  const [rows, setRows] = useState<Item[]>([]);
  const [next, setNext] = useState("");
  const [editing, setEditing] = useState<Item | null>(null);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const controller = useRef<AbortController | null>(null);
  async function load(after = "") {
    controller.current?.abort();
    const active = new AbortController();
    controller.current = active;
    setBusy(true);setError("");
    try {
      const query = "?" + new URLSearchParams({ view, after });
      const data = await productRequest<{ items: Item[]; next: string | null }>(undefined, query, active.signal);
      if (!active.signal.aborted) {
        setRows(previous => after ? [...previous, ...data.items] : data.items);
        setNext(data.next ?? "");
      }
    } catch (reason) {
      if (!active.signal.aborted) setError((reason as Error).message);
    } finally {
      if (!active.signal.aborted) setBusy(false);
    }
  }
  useEffect(() => {
    if (open && view !== "preferences") void load();
    return () => controller.current?.abort();
    // Reload only for a view change, explicit refresh, or changed chat inventory.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, open, reload, revision]);
  async function cancel(row: Item) {
    setSaving(true);setError("");
    try {
      await productRequest(row.action === "reminder" ? { action: "remind", conversation: row.conversation, message: row.message, dueAt: null } :
        { action: "cancel", id: row.id.slice("schedule:".length) });
      setEditing(null);setReload(value => value + 1);
    } catch (reason) {setError((reason as Error).message);}
    finally {setSaving(false);}
  }
  return <>
    <button type="button" className={styles.shortcut} onClick={() => setOpen(true)}><Icon name="layers" size={16}/>Quick views</button>
    {open && <ProductDialog title="Chat quick views" close={() => {setOpen(false);setEditing(null);}}>
      <nav className={styles.tabs} aria-label="Chat quick views">
        {readViews.map(([key, label]) => <button type="button" key={key} aria-pressed={view === key} onClick={() => {
          if (key === view) return;
          setRows([]);setNext("");setError("");setEditing(null);setView(key);
        }}>{label}</button>)}
      </nav>
      {view === "preferences" ? <StaffChatNotificationSettings/> : <>
        {error && <p role="alert" className="form-error">{error} <button type="button" className={styles.link} onClick={() => void load()}>Retry</button></p>}
        <ul className={styles.results}>
          {rows.map(row => <li key={row.id}>
            <button type="button" className={styles.result} onClick={() => {
              setOpen(false);setEditing(null);openConversation(row.conversation, row.follow ? undefined : row.message ?? undefined,
                row.follow ? row.message ?? undefined : undefined);
            }}>
              <strong>{row.title}</strong>
              <span>{row.preview || (row.state ? `${row.action === "reminder" ? "Reminder" : "Scheduled message"} · ${row.state}` : "Open message")}</span>
              <small>{timeLabel(row.at)}{row.state && row.preview ? ` · ${row.state}` : ""}</small>
            </button>
            {row.state === "Pending" && <div className={styles.rowActions}>
              {row.action === "schedule" && <button type="button" className={styles.link} disabled={saving} onClick={() => setEditing(row)}>Edit schedule</button>}
              <button type="button" className={styles.link} disabled={saving} onClick={() => void cancel(row)}>Cancel {row.action === "reminder" ? "reminder" : "send"}</button>
            </div>}
            {editing?.id === row.id && <PickTime initial={row.at} label="Save schedule" body={row.draft_body ?? undefined}
              save={async (date, body) => {
                await productRequest({ action: "reschedule", dueAt: date, body, id: row.id.slice("schedule:".length) });
                setReload(value => value + 1);
              }} close={() => setEditing(null)}/>}
          </li>)}
        </ul>
        {busy && <p role="status">Loading chat activity…</p>}
        {!busy && !rows.length && !error && <p className={styles.empty}>{view === "unread" ? "You’re caught up." : "Nothing to show here yet."}</p>}
        {next && <button type="button" className="btn btn-outline btn-small" disabled={busy} onClick={() => void load(next)}>Load more</button>}
      </>}
    </ProductDialog>}
  </>;
}
