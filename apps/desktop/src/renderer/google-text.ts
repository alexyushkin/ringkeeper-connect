// What a connection card says about Google's own tools: today's requests against Google's daily
// allowance for the Google app they sign in through.
import type { ConnectionStatus } from "../shared/api";

type Usage = NonNullable<ConnectionStatus["googleUsage"]>;

function inWords(ms: number): string {
  const minutes = Math.max(1, Math.ceil(ms / 60_000));
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  const part = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;
  if (!h) return part(m, "minute");
  return m ? `${part(h, "hour")} ${part(m, "minute")}` : part(h, "hour");
}

/** "Today: 1,234 of 5,000 Gmail requests…", or nothing before the first request of the day. */
export function usageLine(u: Usage): string | null {
  if (!u.used) return null;
  const n = (x: number) => x.toLocaleString("en-US");
  const base = `Today: ${n(u.used)} of ${n(u.limit)} ${u.product} requests through ${u.appName}, Google's free daily allowance for that app.`;
  if (u.used >= u.limit) return `${base} It's used up: Google refuses more until midnight Pacific time, in ${inWords(u.resetsInMs)}.`;
  if (u.warn) return `${base} Nearly used up: it resets at midnight Pacific time, in ${inWords(u.resetsInMs)}. If this app needs more each day, turn on Google's paid tier for it in Google Cloud (Help: Your Google app, or your client's).`;
  return `${base} It resets at midnight Pacific time.`;
}

/** Midnight Pacific at the start of February 1, 2027: Google's cutoff for AI tools on its REST APIs. */
export const WORKSPACE_REST_ENDS = Date.UTC(2027, 1, 1, 8, 0, 0);
const WORKSPACE = ["mail_read", "mail_send", "mail_drafts", "mail_trash", "drive_files", "drive_read_all", "calendar_read", "calendar_write", "sheets_read", "sheets_write", "docs_read", "docs_write"];

/** A Google account with Ringkeeper Connect's own tools that has Gmail, Drive, Calendar, Docs or Sheets ticked. */
export function hasWorkspaceTicks(access: string | undefined): boolean {
  return (access ?? "").split(",").some((a) => WORKSPACE.includes(a));
}

/** What its card says: why to switch, and whether those tools still work here. */
export function switchNote(restOn: boolean, now: number): { text: string; tone: "warn" | "bad" } {
  if (restOn && now < WORKSPACE_REST_ENDS) {
    return {
      tone: "warn",
      text: "Google requires AI tools to use its own tools for Gmail, Drive, Calendar, Docs and Sheets from February 1, 2027. Switch before then: it keeps this client and what the AI may do, and signs in once more.",
    };
  }
  return {
    tone: "bad",
    text: "Gmail, Drive, Calendar, Docs and Sheets aren't offered here: Google requires AI tools to use its own tools for them (from February 1, 2027). Switch to Google's official connection to use them again.",
  };
}
