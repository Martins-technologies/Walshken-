"use client";

import { useEffect, useState, type FormEvent } from "react";
import { Search } from "lucide-react";
import { countries, countryName } from "@/lib/walshken/catalog";
import { dateText, Empty, Status } from "./ui";
import styles from "./client-casework.module.css";

export type CaseInquirySource = {
  id: string; name: string | null; email: string; message: string | null;
  created_at: string; status: string; linked_at: string;
};
type WebsiteInquiry = Omit<CaseInquirySource,"linked_at"> & {
  country: string; service: string | null; customer_id: string | null;
  case_id: string | null; case_reference: string | null; account_exists: boolean;
};
type CaseService = { id: string; name: string };
type EnquiryPage = { rows: WebsiteInquiry[]; services: CaseService[]; more: boolean };

export function CaseInquirySources({ sources }: {sources: CaseInquirySource[]}) {
  if (sources.length===0) return null;
  return <section className={styles.card}>
    <h3>Source website enquiries</h3>
    <p>Only staff case administrators can read the original messages here.</p>
    {sources.map(source=><article className={styles.entry} key={source.id}>
      <header><strong>{source.name||source.email}</strong><Status>{source.status}</Status></header>
      <small>{source.email} · {source.id.slice(0,8).toUpperCase()}</small>
      <p>Received {dateText(source.created_at,true)} · Linked {dateText(source.linked_at,true)}</p>
      {source.message&&<p className={styles.copy}>{source.message}</p>}
    </article>)}
  </section>;
}

function EnquiryIntake({ row, services, openCase }: {
  row: WebsiteInquiry; services: CaseService[]; openCase: (id:string)=>void;
}) {
  const [mode,setMode]=useState("create");
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const attach=mode==="attach";

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values=new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      const response=await fetch("/api/client-casework",{
        method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({...Object.fromEntries(values),inquiry:row.id,
          action:attach?"enquiry-attach":"enquiry-create",confirmOwnership:values.has("confirmOwnership")}),
      });
      const data=await response.json();
      if(!response.ok||!data.id)throw Error(data.error||"Could not link this enquiry.");
      openCase(data.id);
    }catch(reason){setError(reason instanceof Error?reason.message:"Could not link this enquiry.");}
    finally{setBusy(false);}
  }

  return <form method="post" onSubmit={submit} className={styles.form}>
    {row.account_exists&&<div className={styles.fields}><label>Case action
      <select value={mode} disabled={busy} onChange={event=>{setMode(event.target.value);setError("");}}>
        <option value="create">Create a case</option>
        <option value="attach">Link to an existing case</option>
      </select>
    </label></div>}
    {attach?<div className={styles.fields}><label>Case reference
      <input name="reference" placeholder="WAL-…" maxLength={80} required/>
    </label></div>:<div className={styles.fields}>
      {!row.account_exists&&<label>Applicant full name<input name="name" defaultValue={row.name||""} maxLength={100} required/></label>}
      <label>Case title<input name="title" maxLength={160} required/></label>
      <label>Service<select name="serviceId" defaultValue={services.some(service=>service.id===row.service)?row.service??"":""} required>
        <option value="">Select a service</option>
        {services.map(service=><option value={service.id} key={service.id}>{service.name}</option>)}
      </select></label>
      <label>Destination country<select name="country" defaultValue={row.country} required>
        <option value="">Select a country</option>
        {countries.map(country=><option value={country.code} key={country.code}>{country.name}</option>)}
      </select></label>
      <label>Application type<input name="applicationType" maxLength={120}/></label>
    </div>}
    {!row.customer_id&&<label><input type="checkbox" name="confirmOwnership" required/>
      {" "}I verified the contact’s identity and confirmed this enquiry belongs to the applicant.
    </label>}
    {!attach&&!services.length&&<p>Add an active service in the website catalogue to create a case.</p>}
    {error&&<p className="form-error" role="alert">{error}</p>}
    <button className="btn btn-blue btn-small" type="submit" disabled={busy||(!attach&&!services.length)}>
      {busy?"Linking…":attach?"Link to case":"Create and link case"}
    </button>
  </form>;
}

export function WebsiteCaseInquiries({ initialInquiry, openCase }: {initialInquiry: string; openCase: (id:string)=>void}) {
  const [query,setQuery]=useState("");
  const [page,setPage]=useState(0);
  const [selected,setSelected]=useState(initialInquiry);
  const [data,setData]=useState<EnquiryPage|null>(null);
  const [error,setError]=useState("");
  const [retry,setRetry]=useState(0);
  useEffect(()=>{
    const abort=new AbortController();
    const parameters=new URLSearchParams({view:"enquiries",q:query,page:String(page),inquiry:selected});
    fetch("/api/client-casework?"+parameters,{cache:"no-store",signal:abort.signal})
      .then(async response=>{
        const result=await response.json();
        if(!response.ok)throw Error(result.error||"Could not load website enquiries.");
        if(!abort.signal.aborted)setData(result);
      })
      .catch(reason=>{if(!abort.signal.aborted)setError(reason.message);});
    return ()=>abort.abort();
  },[query,page,selected,retry]);

  function navigate(query: string, page=0) {
    setSelected("");
    setQuery(query);
    setPage(page);
    setData(null);
    setError("");
    setRetry(current=>current+1);
  }

  return <section className={styles.card}>
    <h3>Website enquiries</h3>
    <p>Review an earlier enquiry and link it to an applicant’s case. The original message and status stay in the website record.</p>
    {selected?<button className="btn btn-outline btn-small" type="button" onClick={()=>navigate("")}>All website enquiries</button>:
      <form className={styles.search} onSubmit={event=>{
        event.preventDefault();
        navigate(String(new FormData(event.currentTarget).get("q")??"").trim());
      }}>
        <label><Search size={17}/><input name="q" type="search" maxLength={100} aria-label="Search website enquiries" placeholder="Name, email, or case reference"/></label>
        <button className="btn btn-outline btn-small">Search</button>
      </form>}
    {error?<p className="form-error" role="alert">{error}</p>:!data?<p role="status">Loading website enquiries…</p>:
      data.rows.length===0?<Empty title="No enquiries to show" body="Search by name, email, or case reference." icon="search"/>:
      data.rows.map(row=><details key={row.id} className={styles.disclosure} open={row.id===selected||undefined}>
        <summary>{row.name||row.email} · {dateText(row.created_at)} · {row.case_reference||row.status}</summary>
        <div className={styles.entry}>
          <p>{row.email} · {countryName(row.country)} · {row.id.slice(0,8).toUpperCase()}</p>
          {row.message&&<p className={styles.copy}>{row.message}</p>}
          {row.case_id?<button type="button" className="btn btn-outline btn-small" onClick={()=>openCase(row.case_id!)}>
            Open case {row.case_reference}
          </button>:<EnquiryIntake row={row} services={data.services} openCase={openCase}/>}
        </div>
      </details>)}
    {data&&(page>0||data.more)&&<nav className={styles.pagination} aria-label="Website enquiry pages">
      <button className="btn btn-outline btn-small" type="button" disabled={page===0} onClick={()=>navigate(query,page-1)}>Previous</button>
      <span>Page {page+1}</span>
      <button className="btn btn-outline btn-small" type="button" disabled={!data.more} onClick={()=>navigate(query,page+1)}>Next</button>
    </nav>}
  </section>;
}
