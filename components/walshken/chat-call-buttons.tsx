"use client";

import { useEffect, useRef, useState } from "react";
import { Icon } from "./brand";
import { api } from "./ui";

type CallMode = "Audio" | "Video";

export function ChatCallButtons({conversation, audio, video}: {conversation: string; audio: boolean; video: boolean}) {
  const [mode, setMode] = useState<CallMode | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!mode) return;
    const node = dialog.current;
    node?.showModal();
    return () => { node?.close(); };
  }, [mode]);

  function openCall(next: CallMode) {
    setError("");
    setMode(next);
  }

  async function call() {
    if (!mode || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await api("calls/start-from-chat", {conversation, mode});
      if (typeof result.id !== "string") throw new Error("The call could not be opened.");
      window.location.assign("/staff/calls?meeting=" + encodeURIComponent(result.id));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The call could not be started.");
      setBusy(false);
    }
  }

  return <>
    {audio && <button type="button" className="icon-button" aria-label="Start audio call" title="Start audio call" onClick={() => openCall("Audio")}><Icon name="phone"/></button>}
    {video && <button type="button" className="icon-button" aria-label="Start video call" title="Start video call" onClick={() => openCall("Video")}><Icon name="video"/></button>}
    {mode && <dialog ref={dialog} className="chat-dialog" aria-labelledby="chat-call-title" onCancel={event => {
      if (busy) event.preventDefault();
      else setMode(null);
    }}>
      <div className="chat-dialog-heading"><h2 id="chat-call-title">Start {mode.toLowerCase()} call?</h2></div>
      <p>Eligible participants will receive a call invitation. You can check your devices before joining.</p>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="row-actions">
        <button type="button" className="btn btn-outline" disabled={busy} onClick={() => setMode(null)}>Cancel</button>
        <button type="button" className="btn btn-blue" disabled={busy} onClick={() => void call()}>{busy ? "Starting…" : "Start call"}</button>
      </div>
    </dialog>}
  </>;
}
