"use client";

import { Icon } from "./brand";
import { useEffect, useRef, useState } from "react";
import { chatVoiceMaxSeconds, chatVoiceMime, chatVoiceRate, type ChatDocument } from "@/lib/walshken/chat-file-settings";
import styles from "./chat-files.module.css";

type Capture = {
  abort: AbortController;
  stream?: MediaStream;
  context?: AudioContext;
  recorder?: MediaRecorder;
  timeout?: number;
};

function stopInput(capture:Capture) {
  window.clearTimeout(capture.timeout);
  capture.stream?.getTracks().forEach(track=>track.stop());
}

function closeInput(capture:Capture) {
  stopInput(capture);
  void capture.context?.close().catch(()=>undefined);
}

function encodeSamples(samples:Float32Array) {
  const length=samples.length*2;
  const bytes=new ArrayBuffer(44+length);
  const output=new DataView(bytes);
  const writeText=(offset:number,text:string)=>Array.from(text).forEach((char,index)=>output.setUint8(offset+index,char.charCodeAt(0)));
  writeText(0,"RIFF");output.setUint32(4,36+length,true);
  writeText(8,"WAVEfmt ");output.setUint32(16,16,true);
  output.setUint16(20,1,true);output.setUint16(22,1,true);
  output.setUint32(24,chatVoiceRate,true);output.setUint32(28,2*chatVoiceRate,true);
  output.setUint16(32,2,true);output.setUint16(34,16,true);
  writeText(36,"data");output.setUint32(40,length,true);
  for(const [index,input] of samples.entries()){
    const value=Math.max(-1,Math.min(1,input));
    output.setInt16(44+index*2,value<0?value*32768:value*32767,true);
  }
  return new File([bytes],"voice-note.wav",{type:chatVoiceMime});
}

async function captureFile(chunks:Blob[],context:AudioContext) {
  const audio=await context.decodeAudioData(await new Blob(chunks).arrayBuffer());
  const samples=Math.min(Math.floor(audio.duration*chatVoiceRate),chatVoiceRate*chatVoiceMaxSeconds);
  if(samples<chatVoiceRate/5)throw new Error("Record a little longer before attaching a voice note.");
  const mixer=new OfflineAudioContext(1,samples,chatVoiceRate);
  const source=mixer.createBufferSource();
  source.buffer=audio;
  source.connect(mixer.destination);
  source.start();
  return encodeSamples((await mixer.startRendering()).getChannelData(0));
}

export function ChatVoiceRecorder({disabled,onRecord}:{disabled?:boolean;onRecord:(file:File)=>void}) {
  const active=useRef<Capture|null>(null);
  const [status,setStatus]=useState<"idle"|"opening"|"recording"|"encoding">("idle");
  const [error,setError]=useState("");

  useEffect(()=>()=>{const capture=active.current;active.current=null;if(capture){capture.abort.abort();closeInput(capture);}},[]);

  function cancel() {
    const capture=active.current;
    if(!capture)return;
    active.current=null;
    capture.abort.abort();
    closeInput(capture);
    setStatus("idle");
  }

  async function start() {
    if(disabled||active.current)return;
    setError("");
    if(!navigator.mediaDevices?.getUserMedia||typeof MediaRecorder==="undefined"||typeof AudioContext==="undefined"){
      setError("Microphone recording is unavailable in this browser.");
      return;
    }
    const capture:Capture={abort:new AbortController()};
    active.current=capture;
    setStatus("opening");
    try{
      capture.context=new AudioContext();
      capture.stream=await navigator.mediaDevices.getUserMedia({audio:true});
      if(capture.abort.signal.aborted){stopInput(capture);return;}
      const recorder=new MediaRecorder(capture.stream);
      capture.recorder=recorder;
      const chunks:Blob[]=[];
      recorder.addEventListener("dataavailable",event=>{if(event.data.size)chunks.push(event.data);});
      recorder.addEventListener("error",()=>{
        if(active.current===capture){cancel();setError("The microphone stopped recording. Try again.");}
      });
      recorder.addEventListener("stop",async ()=>{
        if(capture.abort.signal.aborted||active.current!==capture)return;
        stopInput(capture);
        setStatus("encoding");
        try{
          const file=await captureFile(chunks,capture.context!);
          if(!capture.abort.signal.aborted&&active.current===capture)onRecord(file);
        }catch(reason){
          if(!capture.abort.signal.aborted) setError(reason instanceof Error?reason.message:"The voice note could not be processed.");
        }finally{
          if(active.current===capture){active.current=null;closeInput(capture);setStatus("idle");}
        }
      },{once:true});
      recorder.start();
      capture.timeout=window.setTimeout(()=>{if(recorder.state==="recording")recorder.stop();},chatVoiceMaxSeconds*1000);
      setStatus("recording");
    }catch{
      if(!capture.abort.signal.aborted){cancel();setError("Microphone access failed. Check your browser permissions and try again.");}
    }
  }

  return <div className={styles.voiceCapture}>
    {status==="idle"?<button type="button" className="chat-attach" aria-label="Record voice note" title="Record voice note" disabled={disabled} onClick={()=>void start()}><Icon name="microphone" size={16}/><span className="chat-adaptive-tool-label">Voice note</span></button>:<>
      {status==="recording"?<button type="button" className="chat-attach"
        onClick={()=>{if(active.current?.recorder?.state==="recording")active.current.recorder.stop();}}>Finish recording</button>:
        <span role="status">{status==="opening"?"Opening microphone…":"Preparing voice note…"}</span>}
      <button type="button" className="chat-attach" onClick={cancel}>Cancel recording</button>
    </>}
    {error&&<p role="alert" className="form-error">{error}</p>}
  </div>;
}

export function ChatVoicePlayback({document}:{document:ChatDocument}) {
  const request=useRef<AbortController|null>(null);
  const object=useRef("");
  const audio=useRef<HTMLAudioElement|null>(null);
  const [src,setSrc]=useState("");
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState("");

  function clear() {
    audio.current?.pause();
    if(object.current)URL.revokeObjectURL(object.current);
    object.current="";
    setSrc("");
  }

  useEffect(()=>{
    setSrc("");
    setLoading(false);
    setError("");
    function hide() {
      if(window.document.visibilityState!=="hidden")return;
      request.current?.abort();
      request.current=null;
      setLoading(false);
      clear();
    }
    window.document.addEventListener("visibilitychange",hide);
    return ()=>{
      window.document.removeEventListener("visibilitychange",hide);
      request.current?.abort();
      request.current=null;
      if(object.current)URL.revokeObjectURL(object.current);
      object.current="";
    };
  },[document.id]);

  useEffect(()=>{
    if(src)void audio.current?.play().catch(()=>undefined);
  },[src]);

  async function openVoice(){
    if(request.current)return;
    const pending=new AbortController();
    request.current=pending;
    setError("");
    setLoading(true);
    try{
      const access=await fetch("/api/documents/access",{
        method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({id:document.id,purpose:"view"}),
        cache:"no-store",signal:pending.signal,
      });
      const result=await access.json();
      if(!access.ok||result.mime!==chatVoiceMime)throw new Error(result.error??"This voice note is unavailable.");
      const url=new URL(result.url,location.origin);
      if(url.origin!==location.origin||url.pathname!=="/api/documents/content")throw new Error("This playback link is unavailable.");
      const response=await fetch(url,{cache:"no-store",signal:pending.signal});
      if(!response.ok||response.headers.get("content-type")!==chatVoiceMime)throw new Error("Access to this voice note has ended.");
      const data=await response.blob();
      if(!pending.signal.aborted){object.current=URL.createObjectURL(data);setSrc(object.current);}
    }catch(reason){
      if(!pending.signal.aborted)setError(reason instanceof Error?reason.message:"Unable to play this voice note.");
    }finally{
      if(request.current===pending){request.current=null;setLoading(false);}
    }
  }

  return <div className={styles.voicePlayback}>
    {!src?<button type="button" className={styles.sharedName} disabled={loading} onClick={()=>void openVoice()}>{loading?"Checking access…":"Play voice note"}</button>:
      <audio ref={audio} src={src} controls controlsList="nodownload noremoteplayback" aria-label={document.name}
        onEnded={clear} onError={()=>{clear();setError("Unable to play this voice note.");}}/>}
    {error&&<p role="alert" className="form-error">{error}</p>}
  </div>;
}
