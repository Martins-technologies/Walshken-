"use client";

import { useEffect, useRef, useState } from "react";
import { ChatDialog } from "./staff-chat-tools";

type DeviceTranslator = {translate:(text:string,options:{signal:AbortSignal})=>Promise<string>;destroy:()=>void};
type BrowserTranslator = {
  create:(options:{sourceLanguage:string;targetLanguage:string;signal:AbortSignal})=>Promise<DeviceTranslator>;
};
const translator = () => (window as Window&{Translator?:BrowserTranslator}).Translator;
const languages = [
  ["en","English"],["fr","French"],["es","Spanish"],["de","German"],["ar","Arabic"],["hi","Hindi"],
  ["ur","Urdu"],["pa","Punjabi"],["bn","Bengali"],["pt","Portuguese"],["zh","Chinese"],["ja","Japanese"],
] as const;

export function messageLanguageToolsAvailable() {
  return typeof window!=="undefined"&&window.isSecureContext&&Boolean(translator()||"speechSynthesis" in window);
}

export function MessageLanguageTools({body,onClose}:{body:string;onClose:()=>void}) {
  const [source,setSource] = useState("en");
  const [target,setTarget] = useState("fr");
  const [output,setOutput] = useState("");
  const [feedback,setFeedback] = useState("");
  const [working,setWorking] = useState(false);
  const [speaking,setSpeaking] = useState(false);
  const request=useRef<AbortController|null>(null);
  const speech=useRef<SpeechSynthesisUtterance|null>(null);
  useEffect(()=>()=>{ request.current?.abort(); if (speech.current) speechSynthesis.cancel(); },[]);
  const canTranslate = Boolean(translator());
  const canSpeak = "speechSynthesis" in window;

  async function translate() {
    const api=translator();
    if (!api || working || source===target) return;
    const operation=new AbortController();
    request.current=operation;
    setWorking(true);setOutput("");setFeedback("");
    let engine:DeviceTranslator|undefined;
    try {
      engine=await api.create({sourceLanguage:source,targetLanguage:target,signal:operation.signal});
      const result=await engine.translate(body,{signal:operation.signal});
      if (!operation.signal.aborted) { setOutput(result);setFeedback("Translation complete."); }
    } catch {
      if (!operation.signal.aborted) setFeedback("This language pair is unavailable on this device. Choose another language or try again after the browser finishes its download.");
    } finally {
      engine?.destroy();
      if (!operation.signal.aborted) setWorking(false);
    }
  }

  function speak() {
    if (speech.current) { speechSynthesis.cancel();speech.current=null;setSpeaking(false);return; }
    const language=output?target:source;
    const localVoice=speechSynthesis.getVoices().find(voice=>voice.localService&&voice.lang.split("-")[0].toLowerCase()===language);
    if (!localVoice) { setFeedback("A local voice for this language is unavailable on this device.");return; }
    const utterance=new SpeechSynthesisUtterance(output||body);
    utterance.voice=localVoice;
    utterance.lang=localVoice.lang;
    const ended=()=>{if(speech.current===utterance){speech.current=null;setSpeaking(false);}};
    utterance.onend=ended;
    utterance.onerror=ended;
    speech.current=utterance;
    setSpeaking(true);setFeedback("");
    speechSynthesis.speak(utterance);
  }

  return <ChatDialog title="Message language tools" onClose={onClose}>
    <p className="form-note">Language tools run on this device. The browser may need to download a language model first.</p>
    <div className="form-grid">
      <label>Message language<select value={source} disabled={working||speaking} onChange={event=>{setSource(event.target.value);setOutput("");}}>
        {languages.map(([code,name])=><option key={code} value={code}>{name}</option>)}
      </select></label>
      {canTranslate&&<label>Translate to<select value={target} disabled={working||speaking} onChange={event=>{setTarget(event.target.value);setOutput("");}}>
        {languages.map(([code,name])=><option key={code} value={code}>{name}</option>)}
      </select></label>}
    </div>
    <div className="row-actions">
      {canTranslate&&<button className="btn btn-blue btn-small" type="button" disabled={working||speaking||source===target} onClick={()=>void translate()}>
        {working?"Translating…":"Translate"}
      </button>}
      {canSpeak&&<button className="btn btn-outline btn-small" type="button" disabled={working} onClick={speak}>
        {speaking?"Stop reading":output?"Read translation aloud":"Read message aloud"}
      </button>}
    </div>
    {output&&<div className="chat-forward-preview" lang={target} dir="auto" aria-live="polite">{output}</div>}
    {feedback&&<p className="form-note" role="status">{feedback}</p>}
  </ChatDialog>;
}
