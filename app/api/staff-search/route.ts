import { staffSearchPage } from "@/lib/walshken/staff-search";
import { checkOrigin, currentActor, database, date, fail, handleError, integer, json, needsStaffMfa, payload, pick, str, throttle } from "@/lib/walshken/server";
import { hasStaffSearchMessageFilters, staffSearchCategories } from "@/lib/walshken/staff-search-types";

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
    const page = integer(input.page ?? 1, "search page", 1, 50);
    if ((input.attachment != null && typeof input.attachment !== "boolean") ||
        (input.mentionsMe != null && typeof input.mentionsMe !== "boolean")) {
      return fail(400, "Choose valid message filters.");
    }
    const filters = {
      sender: str(input.sender, "sender name", 100, false),
      from: date(input.from, "first message date", false),
      to: date(input.to, "last message date", false),
      attachment: input.attachment === true,
      mentionsMe: input.mentionsMe === true,
    };
    if (filters.from && filters.to && filters.from > filters.to) return fail(400, "The first date must be on or before the last date.");
    if (query.length < 2 && (query || !hasStaffSearchMessageFilters(filters))) return json({ results: [], page, hasMore: false });
    await throttle(db, `staff-search:${actor.id}`, 100, 60_000);
    return json(await staffSearchPage(db, actor, query, scope, page, filters));
  } catch (error) {
    return handleError(error);
  }
}
