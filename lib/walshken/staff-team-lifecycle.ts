import { communicationGovernanceEnabled, unitMember } from "./communication-access";
import { emitStaffChatEvent, staffChatRealtimeEnabled } from "./staff-chat-events";
import { staffFeatureAllowed } from "./workspace-features";
import { all, audit, canSuper, fail, integer, json, now, one, pick, requireStaff, requireSuper, run, str, type Actor, type Db } from "./server";

const teamVisibility = ["Private", "Discoverable"] as const;
type TeamLifecycle = {
  team_id: string;
  description: string;
  visibility: (typeof teamVisibility)[number];
  archived_at: string | null;
  revision: number;
};

export function staffTeamLifecycleEnabled() {
  return process.env.WALSHKEN_STAFF_TEAM_LIFECYCLE_ENABLED === "1"
    && process.env.WALSHKEN_STAFF_CHAT_EXTRAS_ENABLED === "1"
    && process.env.WALSHKEN_MANAGEMENT_TEAMS_ENABLED === "1";
}

export function activeStaffTeam(alias = "u") {
  if (!staffTeamLifecycleEnabled()) return "1=1";
  return `NOT EXISTS (SELECT 1 FROM staff_team_lifecycle lifecycle
    WHERE lifecycle.org_id=${alias}.org_id AND lifecycle.team_id=${alias}.id AND lifecycle.archived_at IS NOT NULL)`;
}

function discoverableStaffTeam(alias: string) {
  const directoryRestriction = communicationGovernanceEnabled() ? `AND NOT EXISTS (SELECT 1 FROM staff_communication_hidden_units hidden_team
    WHERE hidden_team.org_id=${alias}.org_id AND hidden_team.unit_id=${alias}.id)` : "";
  return `EXISTS (SELECT 1 FROM staff_team_lifecycle lifecycle WHERE lifecycle.org_id=${alias}.org_id
    AND lifecycle.team_id=${alias}.id AND lifecycle.visibility='Discoverable' AND lifecycle.archived_at IS NULL) ${directoryRestriction}`;
}

export function visibleStaffTeam(actor: Actor, alias = "u") {
  if (actor.role === "guest" || !staffFeatureAllowed(actor, "teams")) return { sql: "1=0", args: [] };
  const active = activeStaffTeam(alias);
  if (canSuper(actor)) return { sql: active, args: [] };
  const member = `EXISTS (SELECT 1 FROM employees viewer WHERE viewer.org_id=${alias}.org_id AND viewer.id=? AND ${unitMember("viewer",alias)})`;
  const discovery = staffTeamLifecycleEnabled() ? `OR (${discoverableStaffTeam(alias)})` : "";
  return { sql: `(${active} AND (${member} ${discovery}))`, args: [actor.id] };
}

export async function lockActiveChatTeam(db: Db, actor: Actor, team?: string|null) {
  if (!staffTeamLifecycleEnabled() || !team) return;
  if (!staffFeatureAllowed(actor,"teams")) return fail(404,"This team is unavailable.");
  const locked = await one(db, `SELECT id FROM units WHERE org_id=? AND id=? AND kind='Team' FOR KEY SHARE`,actor.org_id,team);
  if (!locked || !await one(db, `SELECT u.id FROM units u WHERE u.org_id=? AND u.id=? AND ${activeStaffTeam()}
    AND (?::boolean OR EXISTS(SELECT 1 FROM employees e WHERE e.org_id=u.org_id AND e.id=? AND ${unitMember("e","u")}))`,
    actor.org_id,team,canSuper(actor),actor.id)) return fail(404,"This team is unavailable.");
}

export async function staffTeamLifecycleData(db: Db, actor: Actor) {
  if (!staffTeamLifecycleEnabled()) return {staffTeamLifecycleEnabled:false};
  requireSuper(actor);
  return {staffTeamLifecycleEnabled:true, teamLifecycle:await all<TeamLifecycle>(db, `SELECT team_id,description,visibility,archived_at,revision
    FROM staff_team_lifecycle WHERE org_id=? ORDER BY team_id`,actor.org_id)};
}

async function lockTeam(db: Db, actor: Actor, team: string) {
  const unit = await one(db, `SELECT id FROM units WHERE org_id=? AND id=? AND kind='Team' FOR UPDATE`,actor.org_id,team);
  if (!unit) return fail(404,"This team is unavailable.");
}

async function refreshTeamChannels(db: Db, actor: Actor, team: string) {
  if (!staffChatRealtimeEnabled()) return;
  const linked = await all<{id:string}>(db, `SELECT c.id FROM conversations c JOIN staff_chat_conversation_metadata meta
    ON meta.org_id=c.org_id AND meta.conversation_id=c.id WHERE c.org_id=? AND meta.team_id=? ORDER BY c.id`,actor.org_id,team);
  for (const conversation of linked) await emitStaffChatEvent(db,actor.org_id,conversation.id,"membership");
}

export async function staffTeamLifecycleAction(db: Db, actor: Actor, action: string, data: Record<string,unknown>) {
  if (!staffTeamLifecycleEnabled()) return fail(404,"Team management is unavailable.");
  requireSuper(actor);
  const team = str(data.team,"team",80);
  const revision = integer(data.revision,"team revision",0,1_000_000);
  return db.transaction(async tx => {
    await lockTeam(tx,actor,team);
    const previous = await one<TeamLifecycle>(tx, `SELECT team_id,description,visibility,archived_at,revision
      FROM staff_team_lifecycle WHERE org_id=? AND team_id=?`,actor.org_id,team);
    if ((previous?.revision ?? 0)!==revision) return fail(409,"Refresh this team before updating it.");
    const beforeArchived = previous?.archived_at ?? null;
    let archived = beforeArchived;
    let description = previous?.description ?? "";
    let visibility = previous?.visibility ?? "Private";
    if (action === "team-settings") {
      description = str(data.description,"team description",500,false);
      visibility = pick(data.visibility,teamVisibility,"team visibility");
    } else if (action === "team-archive") {
      if (beforeArchived) return fail(409,"This team is already archived.");
      archived = now();
    } else if (action === "team-restore") {
      if (!beforeArchived) return fail(409,"This team is already active.");
      archived = null;
    } else return fail(404,"Team management action unavailable.");
    await run(tx, `INSERT INTO staff_team_lifecycle(org_id,team_id,description,visibility,archived_at,updated_by,updated_at)
      VALUES(?,?,?,?,?,?,?) ON CONFLICT(org_id,team_id) DO UPDATE SET description=excluded.description,
      visibility=excluded.visibility,archived_at=excluded.archived_at,revision=staff_team_lifecycle.revision+1,
      updated_by=excluded.updated_by,updated_at=excluded.updated_at`,actor.org_id,team,description,visibility,archived,actor.id,now());
    const event = action === "team-archive" ? "Team archived" : action === "team-restore" ? "Team restored" : "Team settings updated";
    await audit(tx,actor,event,"team",team).run();
    if (beforeArchived !== archived) await refreshTeamChannels(tx,actor,team);
    return json({ok:true,message:event+"."});
  });
}

export async function staffTeamChatAction(db: Db, actor: Actor, action: string, data: Record<string,unknown>) {
  if (!staffTeamLifecycleEnabled()) return fail(404,"This team feature is unavailable.");
  requireStaff(actor);
  if (!staffFeatureAllowed(actor,"teams",action === "chat-team-discover" ? "view" : "assign"))
    return fail(403,"Workspace policy does not allow this team action.");
  if (action === "chat-team-discover") {
    const query = str(data.query,"team search",100,false);
    const target = str(data.team,"team",80,false);
    const visible = visibleStaffTeam(actor);
    const teams = await all(db, `SELECT u.id,u.name,COALESCE(t.description,'') AS description,
      COALESCE(t.visibility,'Private') AS visibility,EXISTS (SELECT 1 FROM staff_unit_memberships membership
      WHERE membership.org_id=u.org_id AND membership.unit_id=u.id AND membership.employee_id=?) AS member
      FROM units u LEFT JOIN staff_team_lifecycle t ON t.org_id=u.org_id AND t.team_id=u.id
      WHERE u.org_id=? AND u.kind='Team' AND (${visible.sql})
      AND (?='' OR u.id=?) AND strpos(lower(concat_ws(' ',u.name,t.description)),lower(?))>0 ORDER BY lower(u.name),u.id LIMIT 50`,
      actor.id,actor.org_id,...visible.args,target,target,query);
    return json({teams});
  }
  const team = str(data.team,"team",80);
  return db.transaction(async tx => {
    await lockTeam(tx,actor,team);
    if (action === "chat-team-join") {
      const allowed = await one(tx, `SELECT u.id FROM units u WHERE u.org_id=? AND u.id=? AND (${discoverableStaffTeam("u")})`,actor.org_id,team);
      if (!allowed) return fail(404,"This team is unavailable to join.");
      const joined = await run(tx, `INSERT INTO staff_unit_memberships(org_id,employee_id,unit_id,created_by,created_at)
        VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING`,actor.org_id,actor.id,team,actor.id,now());
      if (joined.count) {
        await audit(tx,actor,"Joined discoverable team","team membership",team).run();
        await refreshTeamChannels(tx,actor,team);
      }
      return json({ok:true,id:team,message:"Team joined."});
    }
    if (action !== "chat-team-leave") return fail(404,"This team action is unavailable.");
    const left = await run(tx, `DELETE FROM staff_unit_memberships WHERE org_id=? AND employee_id=? AND unit_id=?`,actor.org_id,actor.id,team);
    if (!left.count) return fail(404,"This team membership is unavailable.");
    await audit(tx,actor,"Left team","team membership",team).run();
    await refreshTeamChannels(tx,actor,team);
    return json({ok:true,id:team,message:"Team left."});
  });
}
