"use client";

import {useState} from "react";
import type {StripeIntegrationSetup} from "@/lib/walshken/client-finance-payments";
import {dateText,Disclosure} from "./ui";

export function StripeIntegrationGuide({setup,refresh}:{setup:StripeIntegrationSetup;refresh:()=>void}) {
  const [notice,setNotice]=useState("");
  async function copyEndpoint() {
    const url=new URL(setup.webhookUrl,window.location.origin).href;
    try {
      await navigator.clipboard.writeText(url);
      setNotice("Webhook URL copied.");
    } catch {
      setNotice("Copy the webhook URL shown below.");
    }
  }
  return <>
    <p className="form-note">{setup.mode==="sandbox"?"Stripe sandbox checkout is enabled."
      :setup.mode==="live"?"Live Stripe checkout is enabled.":"Enable a Stripe connection to offer online checkout."}</p>
    {setup.mode!=="unconfigured"&&<p className="form-note">{setup.lastVerifiedAt
      ?<>Last verified invoice webhook {dateText(setup.lastVerifiedAt,true)}</>
      :"Awaiting a signed webhook for a Walshken invoice. Test a checkout after registering the destination."}</p>}
    <Disclosure title="Set up checkout and its webhook">
      <ol>
        <li>Open <a href="https://dashboard.stripe.com/webhooks" target="_blank" rel="noreferrer">Stripe Workbench</a> in {setup.preview?"Sandbox":"the deployment's payment mode"}.</li>
        <li>Create an event destination with the snapshot payload format and register this endpoint.</li>
      </ol>
      <p className="form-note"><code style={{overflowWrap:"anywhere"}}>{setup.webhookUrl}</code></p>
      <div className="row-actions">
        <button className="btn btn-outline btn-small" type="button" onClick={()=>void copyEndpoint()}>Copy webhook URL</button>
        {setup.mode!=="unconfigured"&&<button className="btn btn-outline btn-small" type="button" onClick={refresh}>Refresh webhook status</button>}
      </div>
      {notice&&<p className="form-note" role="status">{notice}</p>}
      {setup.preview&&<p className="form-note">A protected Vercel Preview needs an authorized automation bypass on the Stripe destination URL.</p>}
      <p className="form-note">Subscribe to these events.</p>
      <ul>{setup.events.map(event=><li key={event}><code style={{overflowWrap:"anywhere"}}>{event}</code></li>)}</ul>
      <p className="form-note">Copy the destination signing secret and API key into the credential form. Save with Enable selected. Complete a checkout to verify that signed invoice events arrive.</p>
    </Disclosure>
  </>;
}
