// Google's own Workspace servers (docs/google.md). From Feb 1, 2027, Google requires AI tools
// to reach Gmail, Drive, Calendar, Docs, Sheets, Slides, Chat and Tasks through these servers,
// not the REST APIs (the Workspace AI Tools Addendum). Connect passes them through unchanged:
// Google's tool names and descriptions, Google's approval forms.
//
// Google counts requests per Cloud project (one Google app of the user's), per product, per day,
// and its day ends at midnight Pacific time. On the Standard tier each product allows 5,000 a
// day; a few Gmail tools count as 10. This keeps the same count, so the user can see how close a
// Google app is to its limit, and so a throttled call says plainly what happened.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface GoogleProduct {
  id: string;
  /** As people know it. */
  name: string;
  host: string;
}

export const GOOGLE_PRODUCTS: readonly GoogleProduct[] = [
  { id: "gmail", name: "Gmail", host: "gmailmcp.googleapis.com" },
  { id: "drive", name: "Google Drive", host: "drivemcp.googleapis.com" },
  { id: "calendar", name: "Google Calendar", host: "calendarmcp.googleapis.com" },
  { id: "docs", name: "Google Docs", host: "docsmcp.googleapis.com" },
  { id: "sheets", name: "Google Sheets", host: "sheetsmcp.googleapis.com" },
  { id: "slides", name: "Google Slides", host: "slidesmcp.googleapis.com" },
  { id: "chat", name: "Google Chat", host: "chatmcp.googleapis.com" },
  { id: "tasks", name: "Google Tasks", host: "tasksmcp.googleapis.com" },
];

/** Google's Standard tier: requests a day, per Cloud project, per product. */
export const STANDARD_DAILY_LIMIT = 5_000;
/** Warn from here (80% of the Standard limit). */
export const WARN_AT = 0.8;

/** Calls that Google counts as more than one request (Gmail's quota page). */
const WEIGHTS: Record<string, Record<string, number>> = {
  gmail: { search_threads: 10, list_drafts: 10 },
};

/** Tests only: a stand-in server on this computer, by its origin, treated as one of Google's products. */
const standIns = new Map<string, string>();
export function treatAsGoogleForTests(origin: string, productId: string | undefined): void {
  if (productId) standIns.set(origin, productId);
  else standIns.delete(origin);
}

/** Which of Google's servers an address is, if any. Addresses on another host never count. */
export function googleProduct(url: string): GoogleProduct | undefined {
  let host: string;
  try {
    const u = new URL(url);
    const standIn = standIns.get(u.origin);
    if (standIn) return GOOGLE_PRODUCTS.find((p) => p.id === standIn);
    if (u.protocol !== "https:" || !u.pathname.startsWith("/mcp/")) return undefined;
    host = u.hostname.toLowerCase();
  } catch {
    return undefined;
  }
  return GOOGLE_PRODUCTS.find((p) => p.host === host);
}

/** How many requests Google counts for one call of this tool. */
export function requestWeight(productId: string, tool: string): number {
  return WEIGHTS[productId]?.[tool] ?? 1;
}

const PACIFIC = "America/Los_Angeles";

/** Google's quota day: the date in Pacific time (2027-01-31). */
export function pacificDay(now: number): string {
  // en-CA writes dates as YYYY-MM-DD.
  return new Intl.DateTimeFormat("en-CA", { timeZone: PACIFIC, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(now));
}

/** Milliseconds until the next midnight Pacific time, when Google's daily quotas reset. */
export function untilPacificMidnight(now: number): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: PACIFIC, hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(now));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0) % 24;
  const intoDay = ((get("hour") * 60 + get("minute")) * 60 + get("second")) * 1000 + (now % 1000);
  // A day with a clock change is 23 or 25 hours long: step by hours to the exact turn of the day.
  const day = pacificDay(now);
  let at = now + 24 * 3600_000 - intoDay;
  while (pacificDay(at) === day) at += 3600_000;
  while (pacificDay(at - 3600_000) !== day) at -= 3600_000;
  return at - now;
}

/** "3 hours 20 minutes", "40 minutes", "less than a minute". */
export function inWords(ms: number): string {
  const minutes = Math.ceil(ms / 60_000);
  if (minutes < 1) return "less than a minute";
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  const part = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;
  if (!h) return part(m, "minute");
  return m ? `${part(h, "hour")} ${part(m, "minute")}` : part(h, "hour");
}

export interface UsageToday {
  used: number;
  limit: number;
  /** At or past 80% of the Standard limit. */
  warn: boolean;
  resetsInMs: number;
}

type UsageFile = { day: string; counts: Record<string, number> };

/**
 * Requests to Google's servers today, per Google app (the user's own, by its id in Connect) and
 * product. Only counts are kept: never what was asked or answered. Yesterday's counts are
 * dropped when the Pacific day turns.
 */
export class GoogleUsage {
  private state: UsageFile = { day: "", counts: {} };

  constructor(
    private readonly file?: string,
    private readonly now: () => number = Date.now,
  ) {
    if (file && existsSync(file)) {
      try {
        const parsed = JSON.parse(readFileSync(file, "utf8")) as UsageFile;
        if (typeof parsed.day === "string" && parsed.counts && typeof parsed.counts === "object") this.state = parsed;
      } catch {
        // A damaged file starts the count again; it only ever held numbers.
      }
    }
  }

  private key(appId: string, productId: string): string {
    return `${appId}|${productId}`;
  }

  private today(): UsageFile {
    const day = pacificDay(this.now());
    if (this.state.day !== day) this.state = { day, counts: {} };
    return this.state;
  }

  add(appId: string, productId: string, tool: string): UsageToday {
    const s = this.today();
    const k = this.key(appId, productId);
    s.counts[k] = (s.counts[k] ?? 0) + requestWeight(productId, tool);
    this.save();
    return this.get(appId, productId);
  }

  get(appId: string, productId: string): UsageToday {
    const used = this.today().counts[this.key(appId, productId)] ?? 0;
    return { used, limit: STANDARD_DAILY_LIMIT, warn: used >= STANDARD_DAILY_LIMIT * WARN_AT, resetsInMs: untilPacificMidnight(this.now()) };
  }

  private save(): void {
    if (!this.file) return;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, JSON.stringify(this.state));
      renameSync(tmp, this.file);
    } catch {
      // Counting must never break a call.
    }
  }
}

/** A refusal for going over Google's limits, from an error or a failed result's text. */
const THROTTLED = /\b429\b|too many requests|rate.?limit|quota|resource.?exhausted|user-?rate/i;
const DAILY = /per.?day|daily|\bday\b/i;

export function isThrottled(text: string): boolean {
  return THROTTLED.test(text);
}

/**
 * What a throttled call returns, as plain words for the AI (a result, not an error, so it waits
 * instead of retrying): which limit, and when it resets.
 */
export function throttleNotice(input: { product: GoogleProduct; connectionLabel: string; appName: string; text: string; usage: UsageToday }): string {
  const daily = DAILY.test(input.text) || input.usage.used >= input.usage.limit;
  if (daily) {
    return (
      `Google refused this call: ${input.product.name} has reached its daily limit for ${input.connectionLabel}'s Google app (${input.appName}). ` +
      `About ${input.usage.used.toLocaleString("en-US")} requests were made today; the free daily allowance is ${input.usage.limit.toLocaleString("en-US")}. ` +
      `It resets at midnight Pacific time, in ${inWords(input.usage.resetsInMs)}. Nothing was done. Don't try again before then: tell the user.`
    );
  }
  return (
    `Google refused this call: too many ${input.product.name} requests in the last minute for ${input.connectionLabel}'s Google app (${input.appName}). ` +
    "Nothing was done. Wait about a minute before trying again, and make fewer calls at once."
  );
}

/** The label the AI sees on each of these tools: Google's own tool, passed through unchanged. */
export function googleToolLabel(clientName: string, product: GoogleProduct): string {
  return `${clientName}'s ${product.name}: Google's own tool, passed through unchanged by Ringkeeper Connect`;
}

/**
 * Ringkeeper Connect's own Gmail, Drive, Calendar, Sheets and Docs tools call Google's REST APIs.
 * Google's Addendum ends that for AI tools on February 1, 2027: after January 31 (midnight
 * Pacific) they're off for everyone. Until then they're on only for computers that used them
 * before (Settings.googleWorkspaceRest), and the program gets the end in this setting.
 */
export const WORKSPACE_REST_ENDS = Date.UTC(2027, 1, 1, 8, 0, 0);
export const WORKSPACE_REST_SETTING = "RINGKEEPER_GOOGLE_WORKSPACE_UNTIL";

/** Whether the built-in Workspace tools may still be offered: switched on for this computer, and before the cutoff. */
export function workspaceRestOpen(until: string | undefined, now: number): boolean {
  const end = until ? Date.parse(until) : NaN;
  return Number.isFinite(end) && now < end && now < WORKSPACE_REST_ENDS;
}
