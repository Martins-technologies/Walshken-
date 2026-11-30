"use client";

import { useEffect, useState } from "react";
import { Icon } from "./brand";
import { api, Panel } from "./ui";

type Pulse = { unread: number; latest: { id: string; createdAt: string } | null; browserQuiet?: boolean };
const notificationPath = "/staff/notifications";
const preferencesChanged = "walshken:staff-notification-preferences";
const inboxChanged = "walshken:staff-notification-inbox";
const preferenceKey = (employeeId: string) => `walshken.staff.notifications.${employeeId}`;
const desktopSupported = () => typeof window !== "undefined" && window.isSecureContext && typeof window.Notification === "function";

function browserPreference(employeeId: string) {
  try { return localStorage.getItem(preferenceKey(employeeId)) === "enabled"; }
  catch { return false; }
}

export function staffNotificationRead() {
  window.dispatchEvent(new Event(inboxChanged));
}

export function StaffNotificationBell({ employeeId }: { employeeId: string }) {
  const [unread, setUnread] = useState(0);
  useEffect(() => {
    let previous: Pulse | undefined;
    let active = true;
    let pending: AbortController | undefined;
    async function update() {
      if (pending || (document.hidden && !(desktopSupported() && Notification.permission === "granted" && browserPreference(employeeId)))) return;
      const controller = new AbortController();
      pending = controller;
      try {
        const next = await api("notifications/pulse", undefined, controller.signal) as Pulse;
        if (!active) return;
        setUnread(next.unread);
        const prior = previous;
        previous = next;
        if (!prior || !next.latest || next.latest.id === prior.latest?.id ||
            (next.unread <= prior.unread && next.latest.createdAt <= (prior.latest?.createdAt ?? ""))) return;
        if (next.browserQuiet || !desktopSupported() || Notification.permission !== "granted" || !browserPreference(employeeId)) return;
        const alert = new Notification("Walshken", {
          body: "You have a new update in your staff workspace.",
          tag: `walshken-staff-${next.latest.id}`,
        });
        alert.onclick = () => {
          window.focus();
          window.location.assign(notificationPath);
          alert.close();
        };
      } catch { /* A browser denial or temporary network error leaves the staff inbox available. */ }
      finally { if (pending === controller) pending = undefined; }
    }
    void update();
    const interval = window.setInterval(update, 30_000);
    document.addEventListener("visibilitychange", update);
    window.addEventListener("focus", update);
    window.addEventListener(inboxChanged, update);
    return () => {
      active = false;
      pending?.abort();
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener("focus", update);
      window.removeEventListener(inboxChanged, update);
    };
  }, [employeeId]);
  const label = unread ? `Notifications, ${unread} unread` : "Notifications";
  return <a href={notificationPath} className="icon-button staff-notification-bell" aria-label={label} title={label}>
    <Icon name="bell" size={18}/>
    {unread > 0 && <span className="staff-notification-count" aria-hidden="true">{unread > 99 ? "99+" : unread}</span>}
  </a>;
}

export function StaffDesktopNotificationSettings({ employeeId }: { employeeId: string }) {
  const [state, setState] = useState<"checking"|"unavailable"|"off"|"denied"|"on">("checking");
  const [feedback, setFeedback] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const update = () => setState(!desktopSupported() ? "unavailable" : Notification.permission === "denied" ? "denied" :
      Notification.permission === "granted" && browserPreference(employeeId) ? "on" : "off");
    update();
    window.addEventListener("focus", update);
    window.addEventListener("storage", update);
    window.addEventListener(preferencesChanged, update);
    return () => {
      window.removeEventListener("focus", update);
      window.removeEventListener("storage", update);
      window.removeEventListener(preferencesChanged, update);
    };
  }, [employeeId]);
  async function toggle() {
    setBusy(true);
    setFeedback("");
    try {
      if (state === "on") localStorage.removeItem(preferenceKey(employeeId));
      else if (await Notification.requestPermission() === "granted") {
        localStorage.setItem(preferenceKey(employeeId), "enabled");
      } else {
        setFeedback("Browser permission was not granted.");
      }
      window.dispatchEvent(new Event(preferencesChanged));
    } catch { setFeedback("This browser could not save your desktop notification preference."); }
    finally { setBusy(false); }
  }
  return <Panel title="Desktop notifications" note="Receive a private alert for new updates while the staff workspace is open. This setting applies to this browser.">
    {state === "unavailable" && <p className="form-note">Desktop alerts are unavailable in this browser. Your inbox is available here.</p>}
    {state === "denied" && <p className="form-note">Notifications are blocked in your browser settings. Allow notifications for this site to enable alerts.</p>}
    {(state === "on" || state === "off") && <button className="btn btn-outline btn-small" type="button" disabled={busy} onClick={toggle}>
      {busy ? "Updating…" : state === "on" ? "Turn off desktop alerts" : "Enable desktop alerts"}
    </button>}
    {feedback && <p className="form-note" role="status">{feedback}</p>}
  </Panel>;
}

export function staffNotificationLink(value: string) {
  try {
    const base = new URL("https://staff.invalid");
    const url = new URL(value, base);
    if (value.startsWith("/staff") && url.origin === base.origin &&
        (url.pathname === "/staff" || url.pathname.startsWith("/staff/"))) {
      return url.pathname + url.search + url.hash;
    }
  } catch { /* Notifications may have been created by an older workflow. */ }
  return notificationPath;
}
