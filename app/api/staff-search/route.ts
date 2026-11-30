import { staffSearch } from "@/lib/walshken/staff-search";
import { checkOrigin, currentActor, database, fail, handleError, json, needsStaffMfa, payload, pick, str, throttle } from "@/lib/walshken/server";
import { staffSearchCategories } from "@/lib/walshken/staff-search-types";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    checkOrigin(request);
    const db = database();
    const actor = await currentActor(db, request);
    if (!actor) return fail(401, "Sign in to search your workspace.");
    if (needsStaffMfa(actor)) return fail(403, "Set up your authenticator before searching the staff workspace.");
    const input = await payload(request);
    const query = str(input.query, "search query", 100, false);
    const scope = pick(input.scope ?? "all", ["all", ...staffSearchCategories.map(([key]) => key)], "search category");
    if (query.length < 2) return json({ results: [] });
    await throttle(db, `staff-search:${actor.id}`, 100, 60_000);
    return json({ results: await staffSearch(db, actor, query, scope) });
  } catch (error) {
    return handleError(error);
  }
}
