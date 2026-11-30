"use client";

import { useEffect, useRef, useState } from "react";
import { Icon } from "./brand";
import { api } from "./ui";
import "./calls-workspace.css";

type Incoming = {id:string;title:string;mode:string;organizer:string;expires_at:string;accept:boolean;decline:boolean};

export function StaffIncomingCalls({enabled = true}:{enabled?:boolean}) {
  const [calls,setCalls]=useState<Incoming[]>([]);
  const [pending,setPending]=useState(false);
  const [error,setError]=useState("");
  const dismissed=useRef(new Set<string>());

  useEffect(()=>{
    if(!enabled)return;
    const controller=new AbortController();
    let loading=false;
    async function load(){
      if(loading||document.visibilityState!=="visible")return;
      loading=true;
      try{
        const response=await fetch("/api/staff-incoming-calls",{cache:"no-store",signal:controller.signal});
        if(response.ok){
          const result=await response.json() as {calls:Incoming[]};
          setCalls(result.calls.filter(call=>!dismissed.current.has(call.id)));
        }else if(response.status===401||response.status===403)setCalls([]);
      }catch{/* The next pulse retries while the workspace stays open. */}
      finally{loading=false;}
    }
    void load();
    const poll=window.setInterval(()=>{
      setCalls(current=>current.filter(call=>Date.parse(call.expires_at)>Date.now()));
      void load();
    },4000);
    document.addEventListener("visibilitychange",load);
    return()=>{controller.abort();window.clearInterval(poll);document.removeEventListener("visibilitychange",load);};
  },[enabled]);

  const call=calls[0];
  if(!enabled||!call)return null;

  async function respond(call:Incoming,action:"accept"|"decline"){
    if(action==="accept"&&document.querySelector("[data-live-staff-call]")){setError("Leave your current call before accepting another.");return;}
    setPending(true);setError("");
    try{
      await api(`calls/${action}`,{id:call.id});
      dismissed.current.add(call.id);
      setCalls(current=>current.filter(item=>item.id!==call.id));
      if(action==="accept")window.location.assign(`/staff/calls?meeting=${encodeURIComponent(call.id)}&answer=1`);
    }catch(reason){setError(reason instanceof Error?reason.message:"The call invitation could not be updated.");}
    finally{setPending(false);}
  }

  return <section className="staff-incoming-call" aria-label="Incoming call">
    <div className="staff-incoming-call-content" role="status"><span className="icon-tile"><Icon name={call.mode==="Audio"?"phone":"video"} size={20}/></span><div><small>Incoming {call.mode.toLowerCase()} call</small><strong>{call.title}</strong><span>{call.organizer}{calls.length>1?` · ${calls.length-1} more incoming`:""}</span></div></div>
    <div className="row-actions">
      {call.decline&&<button className="btn btn-outline btn-small" type="button" disabled={pending} onClick={()=>void respond(call,"decline")}>Decline</button>}
      {call.accept&&<button className="btn btn-blue btn-small" type="button" disabled={pending} onClick={()=>void respond(call,"accept")}>Accept</button>}
    </div>
    {error&&<p className="form-error" role="alert">{error}</p>}
  </section>;
}
