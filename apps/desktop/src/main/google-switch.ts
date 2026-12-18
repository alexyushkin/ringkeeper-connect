// "Switch to Google's official connection": a Google account added with Ringkeeper Connect's own
// tools (which call Google's REST APIs) becomes Google's own tools for Gmail, Drive, Calendar,
// Docs and Sheets, with the same abilities ticked, in the same client. Google's Workspace AI Tools
// Addendum requires that of AI tools from February 1, 2027 (docs/google.md).
//
// What isn't Workspace (Search Console, Analytics, YouTube, Google Ads) stays with the original
// tool, under its name; when nothing is left on it, it's removed. Google's own tools only take a
// Google app made for AI tools, so the switch signs in once more, through such an app.

/** Each of the built-in tool's Workspace abilities, as Google's own tool and tick box that replaces it. */
const MOVES: Record<string, { service: string; tick: string }[]> = {
  mail_read: [{ service: "google_gmail", tick: "mail_read" }],
  mail_drafts: [{ service: "google_gmail", tick: "mail_drafts" }],
  mail_send: [{ service: "google_gmail", tick: "mail_send" }],
  mail_trash: [{ service: "google_gmail", tick: "mail_organize" }],
  drive_files: [{ service: "google_drive", tick: "drive_files" }],
  drive_read_all: [{ service: "google_drive", tick: "drive_read_all" }],
  calendar_read: [{ service: "google_calendar", tick: "calendar_read" }],
  calendar_write: [{ service: "google_calendar", tick: "calendar_write" }],
  sheets_read: [{ service: "google_sheets", tick: "sheets_read" }],
  sheets_write: [{ service: "google_sheets", tick: "sheets_write" }],
  docs_read: [{ service: "google_docs", tick: "docs_read" }],
  // Making a new document is Drive's create_file in Google's tools.
  docs_write: [
    { service: "google_docs", tick: "docs_write" },
    { service: "google_drive", tick: "drive_files" },
  ],
};

/** In the order Add a tool lists them. */
const ORDER = ["google_gmail", "google_drive", "google_calendar", "google_docs", "google_sheets"];

export interface SwitchPlan {
  /** Google's own tools to add, each with its tick boxes. */
  add: Array<{ service: string; name: string; access: string[] }>;
  /** What stays ticked on the original tool (not Workspace); empty means it's removed. */
  keep: string[];
}

/** True when the tool has something the switch would move. */
export function hasWorkspace(access: string[]): boolean {
  return access.some((a) => a in MOVES);
}

/**
 * What the switch does with a built-in Google account's ticks. `names` gives each Google tool's
 * name as Add a tool shows it; the original's own name goes in front unless it's the default one.
 */
export function switchPlan(name: string, access: string[], names: Record<string, string>): SwitchPlan {
  const ticks = new Map<string, Set<string>>();
  for (const a of access) for (const m of MOVES[a] ?? []) (ticks.get(m.service) ?? ticks.set(m.service, new Set()).get(m.service)!).add(m.tick);
  const prefix = /^google( account)?$/i.test(name.trim()) ? "" : `${name.trim()}: `;
  return {
    add: ORDER.filter((s) => ticks.has(s)).map((s) => ({ service: s, name: `${prefix}${names[s] ?? s}`, access: [...ticks.get(s)!] })),
    keep: access.filter((a) => !(a in MOVES)),
  };
}
