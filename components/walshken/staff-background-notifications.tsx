"use client";

import { useEffect, useState } from "react";
import { Panel } from "./ui";

type Settings = { available:boolean; enabled:boolean; publicKey?:string };
const route = "/api/staff-web-push";
const worker = "/staff/web-push.js";
const supported = () => window.isSecureContext && "serviceWorker" in navigator &&
  "PushManager" in window && typeof Notification === "function";

async function settings(update?:unknown):Promise<Settings> {
  const result = await fetch(route, update ? {
    method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(update),
  } : {cache:"no-store"});
  if (!result.ok) {
    const body = await result.json().catch(()=>null);
    throw new Error(body?.error || "Browser notification settings could not be updated.");
  }
  return result.json();
}

function pushKey(value:string) {
  const encoded = value.replace(/-/g,"+").replace(/_/g,"/").padEnd(Math.ceil(value.length/4)*4,"=");
  return Uint8Array.from(atob(encoded), char=>char.charCodeAt(0));
}

export function StaffBackgroundNotifications() {
  const [configuration,setConfiguration] = useState<Settings|null>(null);
  const [capable,setCapable] = useState(false);
  const [busy,setBusy] = useState(false);
  const [feedback,setFeedback] = useState("");
  useEffect(()=>{
    setCapable(supported());
    let live=true;
    const refresh = () => void settings().then(data=>{if(live)setConfiguration(data);}).catch(()=>{if(live)setConfiguration(null);});
    refresh();
    window.addEventListener("focus",refresh);
    return()=>{live=false;window.removeEventListener("focus",refresh);};
  },[]);

  async function toggle() {
    if (!configuration?.publicKey) return;
    setBusy(true);
    setFeedback("");
    let newlyCreated:PushSubscription|null=null;
    try {
      if (configuration.enabled) {
        setConfiguration(await settings({operation:"disable"}));
        const service = await navigator.serviceWorker.getRegistration("/staff/");
        const subscription = await service?.pushManager.getSubscription();
        await subscription?.unsubscribe();
        setFeedback("Background alerts are off for this session.");
      } else {
        if (await Notification.requestPermission() !== "granted") throw new Error("Allow notifications in this browser to enable background alerts.");
        const service = await navigator.serviceWorker.register(worker,{scope:"/staff/"});
        const ready = service.active ? service : await navigator.serviceWorker.ready;
        let subscription = await ready.pushManager.getSubscription();
        const expectedKey=pushKey(configuration.publicKey);
        if (subscription?.options.applicationServerKey &&
            new Uint8Array(subscription.options.applicationServerKey).some((byte,index)=>byte!==expectedKey[index])) {
          await subscription.unsubscribe();
          subscription=null;
        }
        if (!subscription) {
          subscription = await ready.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:expectedKey});
          newlyCreated=subscription;
        }
        setConfiguration(await settings({operation:"enable",subscription:subscription.toJSON()}));
        setFeedback("Background alerts are enabled for this session.");
      }
    } catch (error) {
      if (newlyCreated) await newlyCreated.unsubscribe().catch(()=>false);
      setFeedback(error instanceof Error ? error.message : "The browser could not update your alerts.");
    } finally {
      setBusy(false);
    }
  }

  if (!configuration?.available) return null;
  return <Panel title="Background browser alerts" note="Receive private alerts while the portal is closed. Alerts are tied to the current staff session.">
    {capable ? <button type="button" className="btn btn-outline btn-small" disabled={busy} onClick={()=>void toggle()}>
      {busy ? "Updating…" : configuration.enabled ? "Turn off background alerts" : "Enable background alerts"}
    </button> : <p className="form-note">This browser cannot receive background alerts. On iPhone or iPad, open the workspace as a Home Screen app.</p>}
    {feedback&&<p className="form-note" role="status">{feedback}</p>}
  </Panel>;
}
