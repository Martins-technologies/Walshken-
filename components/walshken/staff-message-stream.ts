"use client";

import {useCallback,useEffect,useRef,useState} from "react";
import type { StaffPresenceStatus } from "@/lib/walshken/staff-presence";

export type StaffChatPresence={online:boolean|null;lastSeen:string|null;status?:StaffPresenceStatus|null;statusText?:string|null};
export type StaffChatPresencePreferences={showOnline:boolean;showLastSeen:boolean;statusEnabled?:boolean;status?:StaffPresenceStatus;statusText?:string};
type Activity={presence:Record<string,StaffChatPresence>;typing:string[];preferences:StaffChatPresencePreferences};
type Batch={conversation:string;delivered:Set<string>;read:Set<string>;knownDelivered:Set<string>;knownRead:Set<string>;timer?:number;busy:boolean;failures:number};
const initialActivity={presence:{},typing:[],preferences:null};
const endpoint="/api/staff-chat/";

class ChatTransportError extends Error {
  constructor(message:string,readonly status:number){super(message);}
}

async function chatRequest<T>(path:string,data?:Record<string,unknown>,signal?:AbortSignal):Promise<T>{
  const response=await fetch(endpoint+path,{signal,cache:"no-store",credentials:"same-origin",
    ...(data?{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data)}:{})});
  const result=await response.json().catch(()=>null);
  if(!response.ok)throw new ChatTransportError(result?.error||"Messaging is temporarily unavailable.",response.status);
  return result as T;
}

export function useStaffMessagePresence(enabled:boolean){
  useEffect(()=>{
    if(!enabled)return;
    const controller=new AbortController();
    const pulse=()=>{if(document.visibilityState==="visible")void chatRequest("heartbeat",{},controller.signal).catch(()=>{});};
    pulse();const timer=window.setInterval(pulse,17_000);
    document.addEventListener("visibilitychange",pulse);
    return ()=>{controller.abort();window.clearInterval(timer);document.removeEventListener("visibilitychange",pulse);};
  },[enabled]);
}

export function useStaffMessageStream({enabled,conversation,onThread,onList}:{enabled:boolean;conversation:string;onThread:()=>void;onList:()=>void}){
  const [connected,setConnected]=useState(false);
  const [activity,setActivity]=useState<Omit<Activity,"preferences"> & {preferences:StaffChatPresencePreferences|null}>(initialActivity);
  const callbacks=useRef({onThread,onList});
  callbacks.current={onThread,onList};
  const batch=useRef<Batch|null>(null);
  const typing=useRef({at:0,timer:0,active:false});

  useEffect(()=>{
    setConnected(false);setActivity(initialActivity);
    if(!enabled)return;
    const controller=new AbortController();
    let source:EventSource|null=null,delay=900,reopenTimer=0,queuedTimer=0;
    let pendingThread=false,pendingList=false,pendingActivity=false,lastRequest=0;
    let stopped=false;
    const qs=conversation?"?conversation="+encodeURIComponent(conversation):"";
    async function readActivity(){
      const request=++lastRequest;
      try{
        const result=await chatRequest<Activity>("activity"+qs,undefined,controller.signal);
        if(!controller.signal.aborted&&request===lastRequest)setActivity(result);
      }catch{
        if(!controller.signal.aborted&&request===lastRequest)setActivity(old=>({...old,presence:{},typing:[]}));
      }
    }
    function invalidate(thread=false,list=false,status=false){
      pendingThread||=thread;pendingList||=list;pendingActivity||=status;
      if(queuedTimer)return;
      queuedTimer=window.setTimeout(()=>{
        queuedTimer=0;
        if(controller.signal.aborted||document.hidden)return;
        if(pendingThread&&conversation)callbacks.current.onThread();
        if(pendingList)callbacks.current.onList();
        if(pendingActivity)void readActivity();
        pendingThread=pendingList=pendingActivity=false;
      },55);
    }
    function close(){source?.close();source=null;window.clearTimeout(reopenTimer);reopenTimer=0;}
    function connect(){
      if(source||stopped||controller.signal.aborted||document.hidden)return;
      if(typeof EventSource==="undefined"){invalidate(true,true,true);return;}
      const next=new EventSource(endpoint+"stream"+qs);
      source=next;
      function retry(wait:number){
        if(source!==next)return;
        close();setConnected(false);
        if(!document.hidden&&!controller.signal.aborted)reopenTimer=window.setTimeout(connect,wait);
      }
      next.addEventListener("ready",()=>{
        if(source!==next)return;
        delay=900;setConnected(true);invalidate(true,true,true);
      });
      next.addEventListener("changes",event=>{
        if(source!==next)return;
        try{const payload=JSON.parse((event as MessageEvent<string>).data);invalidate(payload.thread===true,payload.list===true,payload.activity===true);}
        catch{invalidate(true,true,true);}
      });
      next.addEventListener("activity",()=>{if(source===next)invalidate(false,false,true);});
      next.addEventListener("rotate",()=>retry(180+Math.random()*300));
      next.addEventListener("transport-error",()=>retry(delay));
      next.addEventListener("expired",()=>{if(source===next){stopped=true;close();setConnected(false);setActivity(initialActivity);invalidate(true,true,false);}});
      next.onerror=()=>{retry(delay);delay=Math.min(delay*2,8_000);};
    }
    function visibility(){
      if(document.hidden){close();setConnected(false);setActivity(old=>({...old,typing:[]}));return;}
      connect();invalidate(true,true,true);
    }
    connect();void readActivity();
    const fallback=window.setInterval(()=>{if(!document.hidden&&!source)invalidate(false,false,true);},5_000);
    document.addEventListener("visibilitychange",visibility);
    return ()=>{controller.abort();close();window.clearTimeout(queuedTimer);window.clearInterval(fallback);document.removeEventListener("visibilitychange",visibility);};
  },[enabled,conversation]);

  useEffect(()=>{
    if(!enabled||!conversation)return;
    const selected:Batch={conversation,delivered:new Set(),read:new Set(),knownDelivered:new Set(),knownRead:new Set(),busy:false,failures:0};
    batch.current=selected;
    return ()=>{if(batch.current===selected)batch.current=null;window.clearTimeout(selected.timer);};
  },[enabled,conversation]);

  const acknowledge=useCallback((delivered:string[],read:string[]=[])=>{
    const selected=batch.current;
    if(!selected||selected.conversation!==conversation)return;
    for(const id of delivered)if(!selected.knownDelivered.has(id))selected.delivered.add(id);
    for(const id of read)if(!selected.knownRead.has(id))selected.read.add(id);
    if(selected.busy||selected.timer)return;
    async function flush(){
      if(!selected||batch.current!==selected)return;
      selected.timer=undefined;
      const delivered=[...selected.delivered].slice(0,100),read=[...selected.read].slice(0,100);
      if(!delivered.length&&!read.length)return;
      selected.busy=true;
      let next=65;
      try{
        await chatRequest("ack",{conversation:selected.conversation,delivered,read});
        selected.failures=0;
        for(const id of [...delivered,...read]){selected.knownDelivered.add(id);selected.delivered.delete(id);}
        for(const id of read){selected.knownRead.add(id);selected.read.delete(id);}
      }catch(error){
        if(error instanceof ChatTransportError&&[400,401,403,404].includes(error.status)){
          for(const id of delivered)selected.delivered.delete(id);
          for(const id of read)selected.read.delete(id);
        }else next=Math.min(8_000,500*2**Math.min(++selected.failures,4));
      }finally{
        selected.busy=false;
        if(batch.current===selected&&(selected.delivered.size||selected.read.size))selected.timer=window.setTimeout(()=>void flush(),next);
      }
    }
    selected.timer=window.setTimeout(()=>void flush(),65);
  },[conversation]);

  const reportTyping=useCallback((active=true)=>{
    if(!enabled||!conversation||document.hidden)return;
    const state=typing.current;
    window.clearTimeout(state.timer);
    const send=(status:boolean)=>void chatRequest("typing",{conversation,typing:status}).catch(()=>{});
    if(!active){
      if(state.active)send(false);
      state.active=false;state.at=0;return;
    }
    if(Date.now()-state.at>=2_800){state.at=Date.now();state.active=true;send(true);}
    state.timer=window.setTimeout(()=>{state.active=false;state.at=0;send(false);},3_300);
  },[enabled,conversation]);

  useEffect(()=>{
    const state=typing.current;
    return ()=>{window.clearTimeout(state.timer);state.at=0;state.active=false;};
  },[conversation]);

  const setPresencePreferences=useCallback(async(preferences:StaffChatPresencePreferences)=>{
    const result=await chatRequest<{preferences:StaffChatPresencePreferences}>("preferences",preferences);
    setActivity(old=>({...old,preferences:result.preferences}));
  },[]);

  return {connected,presence:activity.presence,typing:activity.typing,preferences:activity.preferences,reportTyping,acknowledge,setPresencePreferences};
}
