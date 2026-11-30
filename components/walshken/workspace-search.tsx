"use client";

import { useEffect, useId, useRef, useState } from "react";
import { staffSearchCategories, type StaffSearchCategory, type StaffSearchResult } from "@/lib/walshken/staff-search-types";
import { Icon } from "./brand";

type Entry = readonly [key: string, label: string, icon: string];
type SearchFilter = StaffSearchCategory | "all" | "pages";
type SearchGroup = { key: string; heading: string; icon?: string; matches: StaffSearchResult[] };
type SearchResponse = { key: string; results: StaffSearchResult[]; error?: string };
const keywords: Record<string, string> = {
  attendance: "clock in clock out break", shifts: "schedule roster", salary: "pay wages payslip",
  employees: "staff people invite onboarding", departments: "teams divisions offices", reports: "ranking staff performance",
  messages: "chat direct conversations", calls: "video audio meeting", documents: "files library", integrations: "providers connection",
};

export function WorkspaceSearch({ entries, section, href, onClose }: {
  entries: readonly Entry[]; section: string; href: (key: string) => string; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<SearchFilter>("all");
  const [response, setResponse] = useState<SearchResponse>();
  const [attempt, setAttempt] = useState(0);
  const [active, setActive] = useState(0);
  const term = query.trim();
  const key = JSON.stringify([term, filter, attempt]);
  const pending = term.length >= 2 && filter !== "pages" && response?.key !== key;
  const fetched = response?.key === key ? response.results : [];
  const error = response?.key === key ? response.error : undefined;
  const words = term.toLowerCase().split(/\s+/).filter(Boolean);
  const pages = filter === "all" || filter === "pages" ? entries.filter(([page, label]) =>
    words.every(word => `${label} ${page} ${keywords[page] ?? ""}`.toLowerCase().includes(word)),
  ) : [];
  const groups: SearchGroup[] = staffSearchCategories.flatMap(([category, heading, icon]) => {
    const matches = fetched.filter(row => row.category === category);
    return matches.length ? [{ key: category, heading, icon, matches }] : [];
  });
  const matches = [
    ...groups.flatMap(group => group.matches.map(row => ({ href: row.href, title: row.title }))),
    ...pages.map(([page, label]) => ({ href: href(page), title: label })),
  ];
  const selection = Math.min(active, Math.max(0, matches.length - 1));

  useEffect(() => {
    const modal = dialog.current;
    const previous = document.activeElement;
    modal?.showModal();
    input.current?.focus();
    return () => {
      modal?.close();
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, []);

  useEffect(() => {
    if (term.length < 2 || filter === "pages") return;
    const controller = new AbortController();
    const timeout = window.setTimeout(async () => {
      try {
        const res = await fetch("/api/staff-search", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ query: term, scope: filter }), signal: controller.signal,
        });
        const body: { results?: StaffSearchResult[]; error?: string } | null = await res.json().catch(() => null);
        if (!res.ok || !body) throw new Error(body?.error || "Search is unavailable. Please try again.");
        if (!controller.signal.aborted) {
          setResponse({ key, results: body.results ?? [] });
          setActive(0);
        }
      } catch (reason) {
        if (!controller.signal.aborted) setResponse({ key, results: [], error: reason instanceof Error ? reason.message : "Search is unavailable." });
      }
    }, 250);
    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [filter, term, key]);

  useEffect(() => {
    document.getElementById(`${id}-match-${selection}`)?.scrollIntoView({ block: "nearest", behavior: "instant" });
  }, [id, selection]);

  function linkProps(index: number) {
    return {
      id: `${id}-match-${index}`, className: index === selection ? "selected" : undefined,
      onMouseEnter: () => setActive(index), onFocus: () => setActive(index),
    };
  }

  let resultIndex = 0;
  return <dialog ref={dialog} className="workspace-search-dialog" aria-labelledby={`${id}-title`}
    onCancel={event => { event.preventDefault(); onClose(); }} onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="workspace-search-inner">
      <header>
        <h2 id={`${id}-title`}>Search workspace</h2>
        <button type="button" onClick={onClose} className="icon-button" aria-label="Close search"><Icon name="close" size={19}/></button>
      </header>
      <div className="workspace-search-controls">
        <label className="workspace-search-input">
          <Icon name="search" size={19}/>
          <span className="sr-only">Search terms</span>
          <input ref={input} type="search" value={query} maxLength={100} autoComplete="off" placeholder="Search people, chats, files and more" aria-controls={`${id}-results`}
            onChange={event => { setQuery(event.target.value); setActive(0); }} onKeyDown={event => {
              if (event.key === "Escape") { event.preventDefault(); onClose(); return; }
              if (!matches.length) return;
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                setActive((selection + (event.key === "ArrowDown" ? 1 : matches.length - 1)) % matches.length);
              }
              if (event.key === "Enter") {
                event.preventDefault();
                window.location.assign(matches[selection].href);
              }
            }}/>
        </label>
        <select aria-label="Result category" value={filter} onChange={event => { setFilter(event.target.value as SearchFilter); setActive(0); }}>
          <option value="all">All results</option>
          {staffSearchCategories.map(([category, label]) => <option key={category} value={category}>{label}</option>)}
          <option value="pages">Pages</option>
        </select>
      </div>
      <p className="sr-only" role="status">{pending ? "Searching workspace" : `${matches.length} ${matches.length === 1 ? "result" : "results"}${matches[selection] ? `. Selected ${matches[selection].title}` : ""}`}</p>
      {error && <div className="workspace-search-feedback" role="alert"><span>{error}</span><button className="btn btn-outline btn-small" type="button" onClick={() => setAttempt(value => value + 1)}>Retry</button></div>}
      {pending && <p className="workspace-search-feedback"><Icon name="search" size={16}/> Searching workspace…</p>}
      {!pending && !error && !matches.length && <p className="workspace-search-empty">{term.length < 2 && filter !== "pages"
        ? "Enter at least two characters to search records." : `No results match “${term}”.`}</p>}
      <div className="workspace-search-results" aria-label="Search results" id={`${id}-results`} tabIndex={matches.length ? 0 : undefined}>
        {groups.map(({ key: category, heading, icon, matches: rows }) => <section key={category} aria-label={heading}>
          <h3>{heading}</h3>
          <ul>{rows.map(row => <li key={row.id}><a href={row.href} {...linkProps(resultIndex++)}>
            <Icon name={icon ?? "search"} size={17}/><span><strong>{row.title}</strong>{row.description && <small>{row.description}</small>}</span><Icon name="right" size={15}/>
          </a></li>)}</ul>
        </section>)}
        {pages.length > 0 && <section aria-label="Workspace pages"><h3>Pages</h3><ul>{pages.map(([page, label, icon]) => <li key={page}>
          <a href={href(page)} aria-current={page === section ? "page" : undefined} {...linkProps(resultIndex++)}><Icon name={icon} size={17}/><span>{label}</span><Icon name="right" size={15}/></a>
        </li>)}</ul></section>}
      </div>
    </div>
  </dialog>;
}
