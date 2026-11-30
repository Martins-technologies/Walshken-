import { fail, type Actor } from "./server";
import { staffFeatureAllowed, staffSectionAllowed, workspaceAction, type WorkspaceFeature, type WorkspaceAction } from "./workspace-features";

export function requireStaffFeature(actor:Actor, feature:WorkspaceFeature, action:WorkspaceAction = "view") {
  if (!staffFeatureAllowed(actor,feature,action)) fail(403,"Workspace policy does not allow this action.");
}

export function requireChatFeature(actor:Actor, kind:string, action:WorkspaceAction = "view") {
  const feature = kind === "Direct" ? "direct" : ["Group","External"].includes(kind) ? "group" : "channels";
  requireStaffFeature(actor,feature,action);
}

const apiFeatures:Record<string,WorkspaceFeature> = {
  "meeting-attendance":"reports", "task-comments":"tasks", "files":"files", "documents":"documents",
  "privacy-download":"hr", "privacy":"hr", "governance":"settings", "employees":"hr",
  "organization":"teams", "website":"settings", "integrations":"settings", "holidays":"calendar",
  "communication-policy":"settings", "attendance":"attendance", "timesheets":"attendance",
  "shifts":"shifts", "leave":"leave", "corrections":"attendance", "projects":"projects", "tasks":"tasks",
  "notifications":"notifications", "payroll":"payroll",
};

export function requireWorkspaceApi(actor:Actor, area:string, action:string, read=false) {
  if (area==="view") return;
  if (["messages","conversation","meeting","calls"].includes(area)) {
    if (!staffSectionAllowed(actor, area === "messages" || area === "conversation" ? "messages" : "calls"))
      fail(403,"Workspace policy does not allow access to this section.");
    return;
  }
  const feature=apiFeatures[area];
  if(!feature)return;
  if(area==="meeting-attendance")requireStaffFeature(actor,feature,"export");
  else if(area==="privacy-download")requireStaffFeature(actor,feature,"download");
  else if(area==="files")requireStaffFeature(actor,feature,read?"download":workspaceAction(action));
  else requireStaffFeature(actor,feature,read?"view":area==="notifications"&&["read","read-all"].includes(action)?"edit":workspaceAction(action));
}
