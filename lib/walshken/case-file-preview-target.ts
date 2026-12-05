const walshkenProjectRef = "ssggjxyexwkshtcypsaq";

export function requireCaseFilePreviewTarget(databaseUrl: string, schema: string | undefined, branchRef: string | undefined) {
  const mismatch = () => Object.assign(new Error("Case file Preview database target does not match its approved Supabase branch."), {
    code: "CASE_FILE_PREVIEW_TARGET_MISMATCH",
  });
  if (!schema || !/^[a-z_][a-z_0-9]{0,47}$/.test(schema)
    || !branchRef || !/^[a-z0-9]{20}$/.test(branchRef) || branchRef === walshkenProjectRef) throw mismatch();

  let target: URL;
  try {
    target = new URL(databaseUrl);
  } catch {
    throw mismatch();
  }
  if (!["postgres:", "postgresql:"].includes(target.protocol) || target.pathname !== "/postgres") throw mismatch();
  if (["host", "user", "database", "dbname", "options"].some(key => target.searchParams.has(key))) throw mismatch();

  const runtime = `${schema}_runtime`;
  const direct = target.hostname === `db.${branchRef}.supabase.co` && target.username === runtime;
  const pooler = /^[a-z0-9-]+\.pooler\.supabase\.com$/.test(target.hostname)
    && target.username === `${runtime}.${branchRef}`;
  if (!direct && !pooler) throw mismatch();
}
