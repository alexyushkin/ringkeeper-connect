// Words and checks for "Never run these", kept apart from the dialog so they can be tested
// without a window. Matching is the gateway's own, so what the dialog shows is what's blocked.
import { onNeverList } from "@ringkeeper/gateway/never";
import type { ConnectionView } from "../shared/api";

export { cleanNeverList, neverEntryProblem, onNeverList } from "@ringkeeper/gateway/never";

/** Words in an action's name that are suggested for a production tool's never list. */
const DESTRUCTIVE = new Set(["delete", "drop", "destroy", "purge", "truncate", "remove"]);

/** "TwilioApiV2010--DeleteCall", "notion-delete-pages", "drop_table" all have a destructive word. */
export function looksDestructive(name: string): boolean {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .some((w) => DESTRUCTIVE.has(w));
}

/** Suggested only for production (left out means production), and never ticked for the user. */
export function suggestsDestructive(conn: Pick<ConnectionView, "environment">): boolean {
  return (conn.environment ?? "production") === "production";
}

/** The entries kept as patterns (with a *), and the exact names, as the dialog shows them. */
export function splitNeverList(list: readonly string[] | undefined): { names: string[]; patterns: string[] } {
  const all = list ?? [];
  return { names: all.filter((e) => !e.includes("*")), patterns: all.filter((e) => e.includes("*")) };
}

/** Which of these actions a list blocks. */
export function blockedBy(list: readonly string[], actions: readonly string[]): string[] {
  return actions.filter((a) => onNeverList(list, a));
}

/** One line under a tool's name when it has a never list. */
export function neverNote(conn: Pick<ConnectionView, "never">): string | null {
  const list = conn.never ?? [];
  if (!list.length) return null;
  const shown = list.slice(0, 3).join(", ");
  return `Never runs: ${shown}${list.length > 3 ? ` and ${list.length - 3} more` : ""}.`;
}

function joined(items: string[]): string {
  return items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** What a tool changed outside the app says, until the user has checked it. */
export function outsideNote(conn: Pick<ConnectionView, "changedOutside">): string | null {
  const c = conn.changedOutside;
  if (!c) return null;
  if (c.held) return `Turned off because ${joined(c.what)}. Check its settings and its never list, then click Turn on.`;
  const many = c.what.length > 1;
  return `Changed outside Ringkeeper Connect, so ${joined(c.what)} ${many ? "were" : "was"} put back the way you set ${many ? "them" : "it"} here. Check that's right, then click Looks right.`;
}
