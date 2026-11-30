"use client";

import { useCallback, useEffect, useReducer, useRef } from "react";
import type { ChatDocument } from "./chat-files";
import type { ChatDraftMention } from "@/lib/walshken/staff-chat-drafts";
import type { RecordRow } from "./ui";

type DraftValues = { body: string; mentions: ChatDraftMention[]; formatted: boolean; announcement: boolean; priority: boolean };
type Draft = DraftValues & { attachments: ChatDocument[]; reply: RecordRow | null };
type Status = "idle" | "loading" | "saving" | "saved" | "error" | "conflict";
type Entry = {
  draft: Draft; revision: number; change: number; saved: number; loaded: boolean;
  loading: boolean; saving: boolean; timer?: number; saveRequest?: Promise<void>; status: Status;
};
const emptyDraft: Draft = { body: "", mentions: [], formatted: false, announcement: false, priority: false, attachments: [], reply: null };
const persisted = ({ body, mentions, formatted, announcement, priority }: Draft): DraftValues => ({ body, mentions, formatted, announcement, priority });
const endpoint = "/api/staff-chat-drafts";

export function shiftChatMentions(draft: DraftValues, nextBody: string): ChatDraftMention[] {
  if (draft.body === nextBody || draft.mentions.length === 0) return draft.mentions;
  let start = 0, end = draft.body.length, nextEnd = nextBody.length;
  while (start < end && start < nextEnd && draft.body[start] === nextBody[start]) start++;
  while (end > start && nextEnd > start && draft.body[end - 1] === nextBody[nextEnd - 1]) { end--; nextEnd--; }
  return draft.mentions.flatMap(mention => {
    if (mention.start + mention.text.length <= start) return [mention];
    if (mention.start >= end) return [{ ...mention, start: mention.start + nextEnd - end }];
    return [];
  });
}

function draftEntry(entries: Map<string, Entry>, key: string) {
  let entry = entries.get(key);
  if (!entry) {
    entry = { draft: emptyDraft, revision: 0, change: 0, saved: 0, loaded: false, loading: false, saving: false, status: "idle" };
    entries.set(key, entry);
  }
  return entry;
}

export function useStaffChatDraft(conversation: string, thread: string, enabled: boolean) {
  const entries = useRef(new Map<string, Entry>());
  const [, render] = useReducer((revision: number) => revision + 1, 0);
  const key = JSON.stringify([conversation, thread]);

  const save = useCallback(async (scope: string, keepalive = false): Promise<void> => {
    const entry = entries.current.get(scope);
    if (!enabled || !entry?.loaded || entry.saved === entry.change) return;
    if (entry.saving) return entry.saveRequest;
    const [conversation, thread] = JSON.parse(scope) as [string, string];
    if (!conversation || entry.status === "conflict") return;
    const change = entry.change;
    entry.saving = true;
    entry.status = "saving";
    render();
    entry.saveRequest = (async () => {
      const controller = new AbortController();
      const timeout = window.setTimeout(() => controller.abort(), 5_000);
      try {
        const response = await fetch(endpoint, {
          method: "PUT", credentials: "same-origin", keepalive, signal: controller.signal,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ conversation, thread, revision: entry.revision, ...persisted(entry.draft) }),
        });
        if (response.status === 409) {
          entry.status = "conflict";
          return;
        }
        if (!response.ok) throw new Error("Draft rejected");
        const { revision } = await response.json() as { revision: number };
        entry.revision = revision;
        entry.saved = change;
        entry.status = "saved";
      } catch {
        entry.status = "error";
      } finally {
        window.clearTimeout(timeout);
        entry.saving = false;
        entry.saveRequest = undefined;
        render();
      }
      if (entry.status === "saved" && entry.saved !== entry.change) await save(scope, keepalive);
    })();
    return entry.saveRequest;
  }, [enabled]);

  const fetchDraft = useCallback(async (scope: string, keepLocal = false) => {
    if (!enabled) return;
    const [conversation, thread] = JSON.parse(scope) as [string, string];
    if (!conversation) return;
    const entry = draftEntry(entries.current, scope);
    if (entry.loading || entry.saving || entry.loaded && !keepLocal) return;
    entry.loading = true;
    const previousStatus = entry.status;
    entry.status = "loading";
    render();
    try {
      const params = new URLSearchParams({ conversation, thread });
      const response = await fetch(endpoint + "?" + params, { credentials: "same-origin", cache: "no-store" });
      if (!response.ok) throw new Error("Draft unavailable");
      const { revision, ...values } = await response.json() as DraftValues & { revision: number };
      if (!keepLocal && entry.change === 0) entry.draft = { ...entry.draft, ...values };
      entry.revision = revision;
      entry.loaded = true;
      entry.status = revision > 0 ? "saved" : "idle";
      if (entry.change !== entry.saved) void save(scope);
    } catch {
      entry.status = previousStatus === "conflict" ? previousStatus : "error";
    } finally {
      entry.loading = false;
      render();
    }
  }, [enabled, save]);

  useEffect(() => {
    if (!conversation || !enabled) return;
    void fetchDraft(key);
    const leave = () => { void save(key, true); };
    window.addEventListener("pagehide", leave);
    return () => {
      window.removeEventListener("pagehide", leave);
      const entry = entries.current.get(key);
      if (entry) {
        clearTimeout(entry.timer);
        leave();
      }
    };
  }, [conversation, enabled, fetchDraft, key, save]);

  const update = useCallback((patch: Partial<Draft> | ((draft: Draft) => Partial<Draft>)) => {
    if (!conversation) return;
    const entry = draftEntry(entries.current, key);
    const before = entry.draft;
    entry.draft = { ...before, ...(typeof patch === "function" ? patch(before) : patch) };
    if (enabled && Object.entries(persisted(entry.draft)).some(([field, value]) => before[field as keyof DraftValues] !== value)) {
      entry.change++;
      clearTimeout(entry.timer);
      entry.timer = window.setTimeout(() => void save(key), 650);
    }
    render();
  }, [conversation, enabled, key, save]);

  const discardRevoked = useCallback(() => {
    const entry = entries.current.get(key);
    clearTimeout(entry?.timer);
    entries.current.delete(key);
    render();
  }, [key]);

  const entry = entries.current.get(key);
  return {
    draft: entry?.draft ?? emptyDraft,
    status: entry?.status ?? "idle",
    update,
    flush: () => save(key, true),
    discardRevoked,
    retry: () => { if (!entry?.loaded) void fetchDraft(key); else if (entry.status === "conflict") void fetchDraft(key, true); else void save(key); },
  };
}
