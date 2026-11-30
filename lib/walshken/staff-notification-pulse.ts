import { one, type Actor, type Db } from "./server";
import { staffChatBrowserAlertsQuiet } from "./staff-chat-productivity-events";

export async function staffNotificationPulse(db: Db, actor: Actor) {
  const [count, latest] = await Promise.all([
    one<{count:number}>(db,"SELECT count(*)::int AS count FROM notifications WHERE employee_id=? AND read_at IS NULL",actor.id),
    one<{id:string;created_at:string;href:string}>(db,"SELECT id,created_at,href FROM notifications WHERE employee_id=? AND read_at IS NULL ORDER BY created_at DESC,id DESC LIMIT 1",actor.id),
  ]);
  const browserQuiet = latest ? await staffChatBrowserAlertsQuiet(db,actor,latest.href) : false;
  return {unread:count?.count ?? 0, latest:latest ? {id:latest.id,createdAt:latest.created_at} : null,
    ...(browserQuiet ? { browserQuiet:true } : {})};
}
