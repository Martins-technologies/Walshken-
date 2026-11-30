import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { GET, POST } from "../app/api/workspace/[...parts]/route.ts";
import { mkdtempSync, rmSync, symlinkSync, mkdirSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { workspaceDatabase } from "../lib/walshken/database.ts";

const fixture=mkdtempSync(join(tmpdir(),"walshken-roles-"));
const source=process.cwd();
symlinkSync(join(source,"drizzle"),join(fixture,"drizzle"),"dir");
mkdirSync(join(fixture,"supabase","migrations"),{recursive:true});
for(const name of ["20261124192707_staff_readiness.sql","20261125231710_staff_unit_memberships.sql","20261201110000_custom_staff_roles.sql"]){
  copyFileSync(join(source,"supabase","migrations",name),join(fixture,"supabase","migrations",name));
}
process.chdir(fixture);
process.on("exit",()=>rmSync(fixture,{recursive:true,force:true}));

process.env.WALSHKEN_WORKSPACE_ROLES_ENABLED="1";
process.env.WALSHKEN_STAFF_READINESS_ENABLED="1";
process.env.WALSHKEN_ADMIN_EMAIL="roles@walshken.test";
process.env.WALSHKEN_SETUP_CODE=randomBytes(24).toString("base64url");
const secret=()=>randomBytes(24).toString("base64url");
const site="https://walshken.test";
const administrator={email:process.env.WALSHKEN_ADMIN_EMAIL,password:secret()};
const member={email:"member@walshken.test",password:secret()};
const peer={email:"peer@walshken.test",password:secret()};

async function request(path,status,account,body) {
  const req=new Request(site+"/api/workspace/"+path,{method:body?"POST":"GET",headers:{
    Origin:site, ...(account.cookie?{Cookie:account.cookie}:{}),...(body?{"content-type":"application/json"}:{}),
  },body:body?JSON.stringify(body):undefined});
  const res=await (body?POST:GET)(req,{params:Promise.resolve({parts:path.split("/")})});
  const payload=await res.json();
  assert.equal(res.status,status,`${path} returned ${res.status}: ${payload.error??""}`);
  if(res.headers.has("set-cookie"))account.cookie=res.headers.get("set-cookie").split(";")[0];
  return payload;
}

await request("session/bootstrap",200,administrator,{email:administrator.email,password:administrator.password,name:"Review Lead",code:process.env.WALSHKEN_SETUP_CODE});
await request("organization/add",201,administrator,{name:"Operations",kind:"Department"});
const department=(await request("view/departments",200,administrator)).rows.find(row=>row.name==="Operations").id;

for (const [index,account] of [member,peer].entries()) {
  const {code}=await request("employees/add",201,administrator,{email:account.email,name:index===0?"Review Member":"Review Peer",employeeNo:"RBAC-"+index,role:"employee",
    country:"CA",jurisdiction:"CA-AB",timeZone:"America/Edmonton",employmentType:"Full-time",hireDate:"2025-02-04",
    contractStart:"2025-02-04",expectedHours:40,department,breakPolicy:"unpaid"});
  await request("session/activate",200,account,{email:account.email,password:account.password,code});
  await request("session/login",200,account,account);
}
const employees=(await request("view/employees",200,administrator)).rows;
const staff=employees.find(row=>row.email===member.email);
const teammate=employees.find(row=>row.email===peer.email);
const superAdmin=employees.find(row=>row.email===administrator.email);
const {id:conversation}=await request("messages/create",201,member,{kind:"Direct",members:teammate.id});
await request("messages/send",201,member,{conversation,body:"First message"});
await request("governance/role-create",403,member,{name:"Unauthorized role"});
const {id:role}=await request("governance/role-create",200,administrator,{name:"Dispatch reviewer",description:"Approves scoped work"});
await request("governance/role-assign",403,administrator,{employee:superAdmin.id,role});
await request("governance/permission-save",200,administrator,{principalType:"role",principal:role,scopeType:"department",scopeId:department,capability:"projects.manage",effect:"allow"});
await request("governance/feature-policy",200,administrator,{principalType:"role",principal:role,feature:"direct",operation:"create",effect:"deny"});
const {id:duplicate}=await request("governance/role-duplicate",200,administrator,{id:role,name:"Second reviewer"});
const db=workspaceDatabase();
assert.equal((await db.prepare("SELECT count(*)::int AS n FROM staff_feature_permissions WHERE principal_id=?",[duplicate]).first()).n,1);
assert.equal((await db.prepare("SELECT count(*)::int AS n FROM staff_action_permissions WHERE principal_id=?",[duplicate]).first()).n,1);
await request("governance/role-edit",200,administrator,{id:role,revision:1,name:"Dispatch reviewer updated",description:"Updated scope"});
await request("governance/role-edit",409,administrator,{id:role,revision:1,name:"Stale update",description:""});
await request("governance/role-assign",200,administrator,{employee:staff.id,role});
await request("view/profile",401,member);
await request("session/login",200,member,member);
await request("conversation/"+conversation,200,member);
await request("messages/send",403,member,{conversation,body:"Role denies sends"});
await request("governance/feature-policy",200,administrator,{principalType:"employee",principal:staff.id,feature:"direct",operation:"create",effect:"allow"});
await request("messages/send",403,member,{conversation,body:"Allow does not override a deny"});
await request("governance/feature-policy",200,administrator,{principalType:"department",principal:department,feature:"direct",operation:"view",effect:"deny"});
await request("governance/role-explain",403,member,{employee:staff.id,feature:"direct"});
const explained=await request("governance/role-explain",200,administrator,{employee:staff.id,feature:"direct"});
assert.equal(explained.customRole,"Dispatch reviewer updated");
assert.deepEqual(explained.actions.find(row=>row.action==="create").sources.map(row=>[row.type,row.source,row.effect]),[
  ["department","Operations","deny"],["employee","Review Member","allow"],["role","Dispatch reviewer updated","deny"],
]);
assert.equal(explained.actions.find(row=>row.action==="create").status,"Denied by policy");
await request("conversation/"+conversation,404,member);
await request("conversation/"+conversation,404,peer);
await request("governance/feature-policy",200,administrator,{principalType:"department",principal:department,feature:"direct",operation:"view",effect:"inherit"});
await request("conversation/"+conversation,200,member);
await request("governance/role-state",200,administrator,{id:role,state:"paused"});
await request("view/profile",401,member);
await request("session/login",200,member,member);
await request("view/tasks",403,member);
assert.equal((await request("governance/role-explain",200,administrator,{employee:staff.id,feature:"tasks"})).actions[0].status,"Role paused");
await request("governance/role-state",200,administrator,{id:role,state:"active"});
await request("session/login",200,member,member);
await request("conversation/"+conversation,200,member);
const governance=await request("view/governance",200,administrator);
assert.equal(governance.roleWorkspace.roster.find(row=>row.id===staff.id).role_id,role);
assert.ok(governance.roleWorkspace.history.some(row=>row.action==="Custom role paused"));
console.log("PASS custom role duplication, scoped grants, assignment revocation, precedence, visibility, suspension and administrator audit");
