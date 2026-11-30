"use client";

import { useEffect, useState } from "react";
import { ActionForm, Disclosure, Status, api } from "./ui";
import styles from "./staff-chat-tools.module.css";

type Team = {id:string;name:string;description:string;visibility:"Private"|"Discoverable";member:boolean};
type TeamSettings = {team_id:string;description:string;visibility:"Private"|"Discoverable";archived_at:string|null;revision:number};
export type StaffTeamLifecycleData = {staffTeamLifecycleEnabled?:boolean;teamLifecycle?:TeamSettings[]};

export function StaffTeamDiscovery({refresh,onTeam,canJoin=true,superAdmin=false,initialTeamId=""}:{refresh:()=>void;onTeam:(id:string)=>void;canJoin?:boolean;superAdmin?:boolean;initialTeamId?:string}) {
  const [teams,setTeams]=useState<Team[]|null>(null),[name,setName]=useState(""),[query,setQuery]=useState(""),[revision,setRevision]=useState(0);
  const [onlyTeam,setOnlyTeam]=useState(initialTeamId);
  const [busy,setBusy]=useState(""),[error,setError]=useState("");
  useEffect(()=>{
    let active=true;
    setTeams(null);
    api("messages/chat-team-discover",{query,team:onlyTeam}).then(data=>{
      if(active){setTeams(data.teams);setError("");}
    },reason=>{if(active){setError((reason as Error).message);setTeams(null);}});
    return()=>{active=false;};
  },[query,revision,onlyTeam]);
  async function change(team:Team,action:"join"|"leave") {
    if(busy)return;
    setBusy(team.id);setError("");
    try {
      await api(`messages/chat-team-${action}`,{team:team.id});
      refresh();
      onTeam(action==="join"?team.id:"");
    } catch(reason){setError((reason as Error).message);}
    finally{setBusy("");}
  }
  return <>
    {onlyTeam&&<button className="btn btn-outline btn-small" type="button" onClick={()=>setOnlyTeam("")}>Show all teams</button>}
    <form className={styles.search} method="post" onSubmit={event=>{event.preventDefault();setOnlyTeam("");setQuery(name.trim());setRevision(value=>value+1);}}>
      <label>Find a team<input type="search" value={name} maxLength={100} onChange={event=>setName(event.target.value)}/></label>
      <button className="btn btn-outline btn-small" type="submit">Search</button>
    </form>
    {error&&<p className="form-error" role="alert">{error}</p>}
    {!teams&&!error?<p role="status">Finding teams…</p>:teams?.length?<ul className={styles.resultList} aria-label="Teams">
      {teams.map(team=><li key={team.id}>
        <div><strong>{team.name}</strong><small>{team.member?"Member":team.visibility}</small>{team.description&&<p>{team.description}</p>}</div>
        <div className="row-actions">
          {(team.member||superAdmin)&&<button type="button" className="btn btn-outline btn-small" disabled={!!busy} onClick={()=>onTeam(team.id)}>Open</button>}
          {canJoin&&team.member&&<button type="button" className="btn btn-outline btn-small" disabled={!!busy} onClick={()=>void change(team,"leave")}>{busy===team.id?"Leaving…":"Leave"}</button>}
          {canJoin&&!team.member&&team.visibility==="Discoverable"&&<button type="button" className="btn btn-outline btn-small" disabled={!!busy} onClick={()=>void change(team,"join")}>{busy===team.id?"Joining…":"Join"}</button>}
        </div>
      </li>)}
    </ul>:!error&&<p>No teams match your search.</p>}
  </>;
}

export function StaffTeamSettings({team,settings,refresh}:{team:string;settings?:TeamSettings;refresh:()=>void}) {
  const revision=settings?.revision??0;
  const archived=Boolean(settings?.archived_at);
  return <Disclosure title="Team settings and history">
    <Status>{archived?"Archived":"Active"}</Status>
    <ActionForm key={revision} path="organization/team-settings" fields={[
      {name:"description",label:"Description",value:settings?.description,type:"textarea",max:500},
      {name:"visibility",label:"Visibility",value:settings?.visibility??"Private",required:true,
        options:[["Private","Private · invited members"],["Discoverable","Discoverable · eligible staff can join"]]},
    ]} extra={{team,revision}} submit="Save team settings" refresh={refresh} reset={false}/>
    <Disclosure title={archived?"Restore team":"Archive team"}>
      <p>{archived?"Restoring makes team channels available to authorized members again.":"Archiving closes team channels and preserves their messages and memberships for restoration."}</p>
      <ActionForm path={archived?"organization/team-restore":"organization/team-archive"} fields={[]} extra={{team,revision}}
        submit={archived?"Confirm restore":"Confirm archive"} refresh={refresh}/>
    </Disclosure>
  </Disclosure>;
}
