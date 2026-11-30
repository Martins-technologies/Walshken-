"use client";

import { useState, type FormEvent } from "react";
import { roles, roleNames } from "@/lib/walshken/catalog";
import { workspaceActions, workspaceFeatures } from "@/lib/walshken/workspace-features";
import { ActionForm, Disclosure, Panel, Status, Table, api, dateText, options, type Field, type RecordRow } from "./ui";

export type WorkspaceRoleData = {custom:(Omit<RecordRow,"active">&{active:boolean})[];roster:RecordRow[];features:RecordRow[];history:RecordRow[];subjects?:RecordRow[]};
const nameField = {name:"name",label:"Role name",required:true,max:80};
const descriptionField = {name:"description",label:"Description",type:"textarea",max:450};

type Explanation = {name:string;role:string;customRole:string|null;feature:keyof typeof workspaceFeatures;
  actions:{action:string;status:string;sources:{type:string;source:string;action:string;effect:string}[]}[]};

function FeatureExplanation({employees}:{employees:RecordRow[]}) {
  const [result,setResult]=useState<Explanation|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState("");
  async function show(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(busy)return;
    const values=Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true);setResult(null);setError("");
    try{setResult(await api("governance/role-explain",values));}
    catch(reason){setError((reason as Error).message);}
    finally{setBusy(false);}
  }
  return <Disclosure title="Explain an employee’s access">
    <p>Check which workspace rules apply to an employee. Record access still follows role, membership, and each module’s rules.</p>
    <form className="staff-form" method="post" onSubmit={show}>
      <div className="staff-fields"><label>Employee<select name="employee" required defaultValue=""><option value="">Choose an employee</option>
        {employees.map(person=><option key={String(person.id)} value={String(person.id)}>{person.name} · {roleNames[String(person.role) as keyof typeof roleNames]}</option>)}</select></label>
      <label>Feature<select name="feature" required defaultValue=""><option value="">Choose a feature</option>
        {Object.entries(workspaceFeatures).map(([value,label])=><option value={value} key={value}>{label}</option>)}</select></label></div>
      <button className="btn btn-outline btn-small" disabled={busy} type="submit">{busy?"Checking access…":"Explain access"}</button>
    </form>
    {error&&<p className="form-error" role="alert">{error}</p>}
    {result&&<div aria-live="polite">
      <p><strong>{result.name}</strong> · {result.role}{result.customRole?` · ${result.customRole}`:""} · {workspaceFeatures[result.feature]}</p>
      <Table rows={result.actions.map(item=>({id:item.action,action:item.action,status:item.status,rules:item.sources.map(source=>
        `${source.source} (${source.type}) · ${source.effect} ${source.action}`).join(" · ")||"Base role and record rules"}))}
        columns={[{key:"action",title:"Action"},{key:"status",title:"Effective workspace policy"},{key:"rules",title:"Rule sources"}]}/>
    </div>}
  </Disclosure>;
}

export function WorkspaceRoleManager({data, staff, units, refresh}:{data:WorkspaceRoleData;staff:RecordRow[];units:RecordRow[];refresh:()=>void}) {
  const [principal,setPrincipal]=useState("role");
  const [feature,setFeature]=useState("");
  const [query,setQuery]=useState("");
  const [ruleQuery,setRuleQuery]=useState("");
  const builtins=roles.filter(role=>role!=="super_admin").map(role=>[role,roleNames[role]] as const);
  const customRoles=data.custom.map(role=>[String(role.id),String(role.name)] as const);
  const selectable=principal==="role"?[...builtins,...customRoles]:options(principal==="employee"?staff.filter(row=>row.role!=="super_admin"):units.filter(row=>String(row.kind).toLowerCase()===principal));
  const filteredRoles=data.custom.filter(role=>String(role.name).toLowerCase().includes(query.trim().toLowerCase()));
  const filteredRules=data.features.filter(rule=>(!feature||rule.feature===feature)&&String(rule.principal).toLowerCase().includes(ruleQuery.trim().toLowerCase()));
  const featureLabel=(key:unknown)=>workspaceFeatures[String(key) as keyof typeof workspaceFeatures]??String(key);

  return <>
    <Panel title="Roles and employee assignments" note="Custom roles build on the Employee role. They never inherit Admin or Super Admin authority.">
      <Disclosure title="Create a custom role">
        <ActionForm path="governance/role-create" fields={[nameField,descriptionField]} submit="Create role" refresh={refresh}/>
      </Disclosure>
      <div className="table-filter"><label>Find a custom role<input type="search" value={query} onChange={e=>setQuery(e.target.value)} /></label></div>
      {filteredRoles.length===0&&<p className="form-note">No matching custom roles.</p>}
      {filteredRoles.map(role=>{
        const members=data.roster.filter(person=>person.role_id===role.id);
        return <Disclosure key={role.id} title={`${role.name} · ${members.length} ${members.length===1?"member":"members"}`}>
          <Status>{role.active?"Active":"Paused"}</Status>
          {role.description&&<p>{role.description}</p>}
          <ActionForm path="governance/role-edit" key={role.revision} extra={{id:role.id,revision:role.revision}} fields={[
            {...nameField,value:role.name},{...descriptionField,value:role.description},
          ]} submit="Save role" refresh={refresh}/>
          <Disclosure title="Duplicate role and its permissions">
            <ActionForm path="governance/role-duplicate" extra={{id:role.id}} fields={[nameField,descriptionField]} submit="Duplicate role" refresh={refresh}/>
          </Disclosure>
          <Disclosure title={role.active?"Pause role and revoke member sessions":"Reactivate role"}>
            <p>Memberships remain recorded. Paused roles cannot use workspace modules.</p>
            <ActionForm path="governance/role-state" extra={{id:role.id,state:role.active?"paused":"active"}} fields={[]} submit={role.active?"Confirm pause":"Confirm activation"} refresh={refresh}/>
          </Disclosure>
          <Table rows={members} columns={[{key:"name",title:"Employee"}]} empty="No members assigned"/>
        </Disclosure>;
      })}
      <Disclosure title="Assign or remove a custom role">
        <ActionForm path="governance/role-assign" fields={[
          {name:"employee",label:"Active Employee account",required:true,options:options(staff.filter(row=>row.role==="employee"))},
          {name:"role",label:"Custom role (leave blank to remove)",options:data.custom.filter(role=>role.active).map(role=>[String(role.id),String(role.name)] as const)},
        ]} submit="Save assignment and end previous sessions" refresh={refresh}/>
      </Disclosure>
    </Panel>
    <Panel title="Feature permission matrix" note="A deny takes precedence and can block a feature or action. Allow leaves underlying role, membership, and record permissions in effect. Unlisted rules inherit the existing policy.">
      <FeatureExplanation employees={data.subjects??staff}/>
      <Disclosure title="Configure feature access">
        <div className="table-filter"><label>Apply to<select value={principal} onChange={event=>setPrincipal(event.target.value)}>
          <option value="role">Role</option><option value="employee">Employee</option><option value="department">Department</option><option value="division">Division</option>
        </select></label></div>
        <ActionForm key={principal} path="governance/feature-policy" extra={{principalType:principal}} fields={[
          {name:"principal",label:"Recipient",options:selectable,required:true},
          {name:"feature",label:"Feature",options:Object.entries(workspaceFeatures),required:true},
          {name:"operation",label:"Action",options:workspaceActions,required:true},
          {name:"effect",label:"Decision",options:[["deny","Deny"],["allow","Allow within existing scope"],["inherit","Remove override and inherit"]],required:true},
        ] satisfies Field[]} submit="Save permission" refresh={refresh}/>
      </Disclosure>
      <div className="table-filter">
        <label>Filter by feature<select value={feature} onChange={event=>setFeature(event.target.value)}><option value="">All features</option>
          {Object.entries(workspaceFeatures).map(([key,label])=><option value={key} key={key}>{label}</option>)}
        </select></label>
        <label>Find a recipient<input type="search" value={ruleQuery} onChange={event=>setRuleQuery(event.target.value)} /></label>
      </div>
      <Table rows={filteredRules} columns={[
        {key:"principal",title:"Recipient",render:row=>row.principal_type==="role"?roleNames[String(row.principal) as keyof typeof roleNames]??row.principal:row.principal},
        {key:"feature",title:"Feature",render:row=>featureLabel(row.feature)},
        {key:"action",title:"Action"},{key:"effect",title:"Override"},
      ]} empty="No matching overrides"/>
    </Panel>
    <Panel title="Permission change history">
      <Table rows={data.history} columns={[
        {key:"action",title:"Change"},{key:"name",title:"Administrator"},{key:"created_at",title:"When",render:row=>dateText(row.created_at,true)},
      ]} empty="No role or permission changes"/>
    </Panel>
  </>;
}
