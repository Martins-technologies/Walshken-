export function previewDatabasePaused() {
  return process.env.VERCEL_ENV === "preview" && process.env.WALSHKEN_PREVIEW_DATABASE_PAUSED === "1";
}
