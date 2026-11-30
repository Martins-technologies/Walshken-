import { checkOrigin, database, handleError, json, payload } from "@/lib/walshken/server";
import { webPushSettings } from "@/lib/walshken/staff-web-push";

export const runtime="nodejs";
export const dynamic="force-dynamic";

export async function GET(request:Request) {
  try { return json(await webPushSettings(database(),request)); }
  catch (error) { return handleError(error); }
}

export async function POST(request:Request) {
  try {
    checkOrigin(request);
    return json(await webPushSettings(database(),request,await payload(request)));
  } catch(error) { return handleError(error); }
}
