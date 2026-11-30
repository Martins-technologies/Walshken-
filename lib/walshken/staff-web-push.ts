import { createECDH, ECDH } from "node:crypto";
import webPush from "web-push";
import {
  all, audit, cookieValue, currentActor, decryptSettings, digest, encryptSettings, fail, id,
  needsStaffMfa, now, one, run, staffActorWithAccess, throttle, type Actor, type Db,
} from "./server";
import { requireStaffFeature } from "./workspace-authorization";
import { staffChatBrowserAlertsQuiet } from "./staff-chat-productivity-events";

const providers = new Set([
  "fcm.googleapis.com", "updates.push.services.mozilla.com", "web.push.apple.com",
]);
const codec = /^[a-zA-Z0-9_-]+$/;
const keyScope = (key: string) => `staff-web-push/${key}`;

function validPoint(key: string) {
  if (!codec.test(key) || key.length !== 87) return false;
  try { return ECDH.convertKey(Buffer.from(key,"base64url"),"prime256v1").length === 65; }
  catch { return false; }
}

export function parseWebPushSubscription(input: unknown) {
  if (!input || typeof input !== "object") return fail(400,"A browser push subscription is required.");
  const {endpoint,keys} = input as {endpoint?:string; keys?:{auth?:string;p256dh?:string}};
  if (typeof endpoint !== "string" || endpoint.length > 2048 || endpoint.includes("\\")) return fail(400,"Invalid browser push endpoint.");
  let url: URL;
  try { url = new URL(endpoint); } catch { return fail(400,"Invalid browser push endpoint."); }
  const host = url.hostname;
  if (url.protocol !== "https:" || url.port || url.username || url.password || url.hash ||
      !(providers.has(host) || /^[a-z0-9-]+\.notify\.windows\.com$/.test(host))) {
    return fail(400,"This browser push provider is not supported.");
  }
  const {auth,p256dh} = keys ?? {};
  if (typeof auth !== "string" || auth.length !== 22 || !codec.test(auth) ||
      typeof p256dh !== "string" || !validPoint(p256dh)) return fail(400,"Invalid browser push encryption keys.");
  return {endpoint:url.href,auth,p256dh};
}

function configuration() {
  const publicKey = process.env.WALSHKEN_STAFF_PUSH_PUBLIC_KEY;
  const privateKey = process.env.WALSHKEN_STAFF_PUSH_PRIVATE_KEY;
  const subject = process.env.WALSHKEN_STAFF_PUSH_SUBJECT;
  if (!publicKey || !privateKey || !subject || !/^mailto:[^@\s]+@[^@\s]+$/.test(subject)) return null;
  if (!validPoint(publicKey) || !codec.test(privateKey) || privateKey.length !== 43) return null;
  try {
    const key = createECDH("prime256v1");
    key.setPrivateKey(Buffer.from(privateKey,"base64url"));
    return key.getPublicKey().toString("base64url") === publicKey ? {publicKey,privateKey,subject} : null;
  } catch { return null; }
}

export async function webPushSettings(db:Db, request:Request, update?:Record<string,unknown>) {
  const actor = await currentActor(db,request);
  if (!actor) return fail(401,"Sign in to manage browser notifications.");
  if (needsStaffMfa(actor)) return fail(403,"Complete your authenticator setup first.");
  requireStaffFeature(actor,"notifications",update ? "configure" : "view");
  if (update) await throttle(db,`staff-web-push-preference:${actor.id}`,12,60_000);
  const config = configuration();
  if (!config) return {available:false,enabled:false};
  const session = await digest(cookieValue(request.headers.get("cookie")));
  const keyId = await digest(config.publicKey);

  if (update?.operation === "disable") {
    await db.transaction(async tx=>{
      const result = await run(tx,"DELETE FROM staff_web_push_subscriptions WHERE org_id=? AND employee_id=? AND session_id=?",
        actor.org_id,actor.id,session);
      if (result.count) await audit(tx,actor,"Browser background alerts disabled","notification preference",actor.id).run();
    });
  } else if (update?.operation === "enable") {
    const subscription = parseWebPushSubscription(update.subscription);
    const endpointHash = await digest(subscription.endpoint);
    const encrypted = await encryptSettings(keyScope(endpointHash),subscription);
    await db.transaction(async tx=>{
      await one(tx,"SELECT id FROM sessions WHERE id=? AND employee_id=? AND ended_at IS NULL AND expires_at>? FOR UPDATE",session,actor.id,now())
        ?? fail(401,"Sign in to enable browser notifications.");
      await run(tx,`DELETE FROM staff_web_push_subscriptions WHERE org_id=? AND employee_id=? AND
        ((session_id=? AND endpoint_hash<>?) OR (endpoint_hash=? AND session_id<>?))`,actor.org_id,actor.id,session,endpointHash,endpointHash,session);
      const result = await run(tx,`INSERT INTO staff_web_push_subscriptions(id,org_id,employee_id,session_id,endpoint_hash,key_id,encrypted_subscription)
        VALUES(?,?,?,?,?,?,?) ON CONFLICT(org_id,endpoint_hash) DO UPDATE SET session_id=excluded.session_id,
          key_id=excluded.key_id,encrypted_subscription=excluded.encrypted_subscription
        WHERE staff_web_push_subscriptions.employee_id=excluded.employee_id`,id(),actor.org_id,actor.id,session,endpointHash,keyId,encrypted);
      if (!result.count) return fail(409,"This browser subscription belongs to another staff session. Sign out of the previous account and try again.");
      await audit(tx,actor,"Browser background alerts enabled","notification preference",actor.id).run();
    });
  } else if (update) return fail(400,"Choose a browser notification setting.");
  const active = await one(db,`SELECT id FROM staff_web_push_subscriptions
    WHERE org_id=? AND employee_id=? AND session_id=? AND key_id=?`,actor.org_id,actor.id,session,keyId);
  return {available:true,enabled:Boolean(active),publicKey:config.publicKey};
}

type Delivery={subscription_id:string;notification_id:string;lease:string;attempts:number};
type Target={endpoint_hash:string;encrypted_subscription:string;employee_id:string;session_id:string;href:string};
const removeDelivery=(db:Db,org:string,job:Delivery)=>run(db,`DELETE FROM staff_web_push_queue WHERE
  org_id=? AND subscription_id=? AND notification_id=? AND lease=?`,org,job.subscription_id,job.notification_id,job.lease);

export async function maintainStaffWebPush(db:Db,org:string,budget:number,send=webPush.sendNotification) {
  const config = configuration();
  if (!config || budget < 250) return {delivered:0,deferred:0,skipped:0};
  const stamp=now(), threshold=new Date(Date.now()-900_000).toISOString();
  const keyId=await digest(config.publicKey), deadline=Date.now()+budget;
  await run(db,`DELETE FROM staff_web_push_subscriptions s WHERE s.org_id=? AND s.id IN (
    SELECT old.id FROM staff_web_push_subscriptions old
    WHERE old.org_id=? AND (old.key_id<>? OR NOT EXISTS(SELECT 1 FROM sessions a JOIN employees e ON e.id=a.employee_id
      WHERE a.id=old.session_id AND e.id=old.employee_id AND e.org_id=old.org_id AND a.ended_at IS NULL
      AND a.expires_at>? AND e.status='Active' AND e.employment_status<>'Ended')) LIMIT 100
  )`,org,org,keyId,stamp);
  await run(db,`DELETE FROM staff_web_push_queue q WHERE q.org_id=? AND (q.subscription_id,q.notification_id) IN (
    SELECT subscription_id,notification_id FROM staff_web_push_queue WHERE org_id=? AND queued_at<? LIMIT 500
  )`,org,org,threshold);
  const jobs=await db.transaction(tx=>all<Delivery>(tx,`WITH due AS (
    SELECT subscription_id,notification_id FROM staff_web_push_queue WHERE org_id=? AND due_at<=?
      AND attempts<3 AND queued_at>=? ORDER BY due_at,queued_at FOR UPDATE SKIP LOCKED LIMIT 6
    ) UPDATE staff_web_push_queue q SET lease=?,attempts=q.attempts+1,due_at=? FROM due
    WHERE q.org_id=? AND q.subscription_id=due.subscription_id AND q.notification_id=due.notification_id
    RETURNING q.subscription_id,q.notification_id,q.lease,q.attempts`,
    org,stamp,threshold,id(),new Date(Date.now()+60_000).toISOString(),org));
  const outcomes=await Promise.all(jobs.map(async job=>{
    const target=await one<Target>(db,`SELECT s.endpoint_hash,s.encrypted_subscription,s.employee_id,s.session_id,n.href
      FROM staff_web_push_subscriptions s JOIN sessions a ON a.id=s.session_id AND a.employee_id=s.employee_id
      JOIN notifications n ON n.employee_id=s.employee_id AND n.id=? AND n.read_at IS NULL
      WHERE s.id=? AND s.org_id=? AND s.key_id=? AND a.ended_at IS NULL AND a.expires_at>?`,
    job.notification_id,job.subscription_id,org,keyId,now());
    const employee=target ? await one<Actor>(db,`SELECT e.*,CASE WHEN EXISTS(SELECT 1 FROM staff_mfa m
      WHERE m.employee_id=e.id AND m.confirmed_at IS NOT NULL AND a.mfa_verified_at IS NOT NULL) THEN 1 ELSE 0 END AS mfa_enabled
      FROM employees e JOIN sessions a ON a.employee_id=e.id AND a.id=? AND a.ended_at IS NULL AND a.expires_at>?
      WHERE e.id=? AND e.org_id=? AND e.status='Active' AND e.employment_status<>'Ended'`,target.session_id,now(),target.employee_id,org) : null;
    const actor=employee&&!needsStaffMfa(employee) ? await staffActorWithAccess(db,employee) : null;
    if (!target || !actor) {
      await removeDelivery(db,org,job);
      return "skipped";
    }
    try { requireStaffFeature(actor,"notifications","view"); }
    catch { await removeDelivery(db,org,job); return "skipped"; }
    if (await staffChatBrowserAlertsQuiet(db,actor,target.href)) {
      await removeDelivery(db,org,job);
      return "skipped";
    }
    let subscription;
    try {
      const clear=await decryptSettings(keyScope(target.endpoint_hash),target.encrypted_subscription);
      subscription=parseWebPushSubscription({endpoint:clear.endpoint,keys:{auth:clear.auth,p256dh:clear.p256dh}});
    } catch {
      await run(db,"DELETE FROM staff_web_push_subscriptions WHERE org_id=? AND id=?",org,job.subscription_id);
      return "skipped";
    }
    try {
      if(deadline-Date.now()<100) throw new Error("No time remains in this maintenance pass");
      await send({endpoint:subscription.endpoint,keys:{auth:subscription.auth,p256dh:subscription.p256dh}},
        JSON.stringify({id:job.notification_id}),{vapidDetails:config,TTL:90,urgency:"normal",timeout:Math.max(100,Math.min(2_500,deadline-Date.now()))});
    } catch (error) {
      const status=(error as {statusCode?:number}).statusCode;
      if (status === 404 || status === 410) {
        await run(db,"DELETE FROM staff_web_push_subscriptions WHERE org_id=? AND id=?",org,job.subscription_id);
        return "skipped";
      }
      if (job.attempts >= 3 || status && status < 500 && status !== 429 && status !== 408) {
        await removeDelivery(db,org,job);
        return "skipped";
      }
      return "deferred";
    }
    await removeDelivery(db,org,job);
    return "delivered";
  }));
  return {delivered:outcomes.filter(x=>x==="delivered").length,deferred:outcomes.filter(x=>x==="deferred").length,
    skipped:outcomes.filter(x=>x==="skipped").length};
}
