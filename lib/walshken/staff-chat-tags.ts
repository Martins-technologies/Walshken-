import { communicationGovernanceEnabled, unitMember } from "./communication-access";
import { staffConversationAccess, staffConversationPredicate } from "./collaboration";
import { staffChatCanModerate, type ChatSendContext } from "./staff-chat-extras";
import { staffChatProductivityEnabled } from "./staff-chat-productivity-events";
import { activeStaffTeam, staffTeamLifecycleEnabled } from "./staff-team-lifecycle";
import { staffFeatureAllowed } from "./workspace-features";
import { requireChatFeature } from "./workspace-authorization";
import { all, AppError, fail, staffActorWithAccess, type Actor, type Db } from "./server";

type Policy = Parameters<typeof staffConversationPredicate>[1];
type Target = {id:string;name:string;kind:"Team"|"Department"|"Group"};
const marker = /@\{(Team|Department|Group): ([^{}\r\n]{1,100})\}/gu;

async function requireTaggedMentions(db:Db,actor:Actor,scope:ChatSendContext) {
  if(!staffTeamLifecycleEnabled()||!staffChatProductivityEnabled())return fail(404,"Named mentions are unavailable.");
  if(!await staffChatCanModerate(db,actor,scope))return fail(403,"Only a conversation moderator can send named mentions.");
  requireChatFeature(actor,scope.kind,"manage");
}

// A named mention can only describe a group known to the sender. Its eventual
// recipients must also have access to the conversation carrying the message.
async function teamTargets(db:Db,actor:Actor,scope:ChatSendContext,query:string,exact=false) {
  const hidden=communicationGovernanceEnabled()?`AND NOT EXISTS (SELECT 1 FROM staff_communication_hidden_units h
    WHERE h.org_id=u.org_id AND h.unit_id=u.id)`:"";
  return all<Target>(db,`SELECT u.id,u.name,u.kind FROM units u JOIN employees sender ON sender.org_id=u.org_id AND sender.id=?
    WHERE u.org_id=? AND u.kind IN ('Department','Team') AND (u.kind<>'Team' OR ?::boolean)
      AND ${unitMember("sender","u")} AND ${activeStaffTeam()} ${hidden}
      AND ${exact?"lower(u.name)=lower(?)":"strpos(lower(u.name),lower(?))>0"}
      AND EXISTS(SELECT 1 FROM conversation_members m JOIN employees recipient ON recipient.id=m.employee_id AND recipient.org_id=u.org_id
        WHERE m.conversation_id=? AND recipient.id<>sender.id AND recipient.role<>'guest' AND recipient.status='Active'
          AND recipient.employment_status<>'Ended' AND ${unitMember("recipient","u")})
    ORDER BY lower(u.name),u.id LIMIT 61`,actor.id,actor.org_id,staffFeatureAllowed(actor,"teams"),query,scope.id);
}

async function groupTargets(db:Db,actor:Actor,scope:ChatSendContext,policy:Policy,query:string,exact=false) {
  const allowed=staffConversationPredicate(actor,policy);
  return all<Target>(db,`SELECT c.id,c.title AS name,'Group' AS kind FROM conversations c
    JOIN conversation_members sender ON sender.conversation_id=c.id AND sender.employee_id=?
    WHERE c.org_id=? AND c.kind NOT IN ('Direct','External') AND (${allowed.sql})
      AND ${exact?"lower(c.title)=lower(?)":"strpos(lower(c.title),lower(?))>0"}
      AND EXISTS(SELECT 1 FROM conversation_members tagged JOIN conversation_members here ON here.employee_id=tagged.employee_id
        JOIN employees recipient ON recipient.id=tagged.employee_id AND recipient.org_id=c.org_id
        WHERE tagged.conversation_id=c.id AND here.conversation_id=? AND recipient.id<>sender.employee_id
          AND recipient.role<>'guest' AND recipient.status='Active' AND recipient.employment_status<>'Ended')
    ORDER BY lower(c.title),c.id LIMIT 61`,actor.id,actor.org_id,...allowed.args,query,scope.id);
}

export async function staffNamedMentionChoices(db:Db,actor:Actor,scope:ChatSendContext,policy:Policy,query:string) {
  await requireTaggedMentions(db,actor,scope);
  const choices=(await Promise.all([teamTargets(db,actor,scope,query),groupTargets(db,actor,scope,policy,query)])).flat()
    .filter(item=>item.name.length<=100&&!/[{}\r\n]/u.test(item.name));
  const labels=new Map<string,number>();
  for(const item of choices){const label=item.kind+item.name.toLowerCase();labels.set(label,(labels.get(label)??0)+1);}
  return choices.filter(item=>labels.get(item.kind+item.name.toLowerCase())===1).slice(0,30)
    .map(item=>({name:item.name,kind:item.kind,token:`@{${item.kind}: ${item.name}}`}));
}

export async function resolveStaffNamedMentions(db:Db,actor:Actor,scope:ChatSendContext,policy:Policy,body:string,announcement:boolean) {
  // Outside deployments that advertise the picker, treat the notation as text.
  if(!staffTeamLifecycleEnabled()||!staffChatProductivityEnabled())return [];
  const labels=[...new Map([...body.matchAll(marker)].map(result=>[result[0],{kind:result[1],name:result[2]}])).values()];
  if(!labels.length)return [];
  if(labels.length>5)return fail(400,"Choose no more than five named mentions per message.");
  await requireTaggedMentions(db,actor,scope);

  const selected=new Map<string,Actor>();
  for(const label of labels){
    const matches=(await (label.kind==="Group"?groupTargets(db,actor,scope,policy,label.name,true):teamTargets(db,actor,scope,label.name,true)))
      .filter(item=>item.kind===label.kind);
    if(matches.length!==1)return fail(400,"A named mention no longer identifies one permitted target.");
    const target=matches[0];
    const recipients=await all<Actor>(db,`SELECT e.* FROM conversation_members m JOIN employees e ON e.id=m.employee_id AND e.org_id=?
      WHERE m.conversation_id=? AND e.id<>? AND e.status='Active' AND e.employment_status<>'Ended' AND e.role<>'guest'
      AND ${target.kind==="Group"?`EXISTS(SELECT 1 FROM conversation_members tagged WHERE tagged.conversation_id=? AND tagged.employee_id=e.id)`:
        `EXISTS(SELECT 1 FROM units u WHERE u.org_id=e.org_id AND u.id=? AND ${unitMember("e","u")})`}
      ORDER BY e.id LIMIT 101`,actor.org_id,scope.id,actor.id,target.id);
    for(const recipient of recipients)selected.set(recipient.id,recipient);
  }
  if(selected.size>100)return fail(400,"Choose named mentions with 100 or fewer recipients.");
  const allowed:string[]=[];
  for(const candidate of selected.values()){
    const recipient=await staffActorWithAccess(db,candidate);
    if(announcement&&!staffFeatureAllowed(recipient,"announcements"))continue;
    try{await staffConversationAccess(db,recipient,scope.id);allowed.push(candidate.id);}
    catch(reason){if(!(reason instanceof AppError)||reason.status!==404)throw reason;}
  }
  return allowed;
}
