// "Never run these": per connection, tools that never run, in any guard mode, whatever anyone
// approves. Only the user changes the list, in the app's own window. It holds a tool's own name
// (as the app shows it, without the connection's prefix) or a pattern with one "*" ("delete_*",
// "*_drop"). Matching ignores capitals: blocking too much is the safe side.
import { TOOL_PREFIX_SEPARATOR } from "./config.js";

export const NEVER_MAX = 1000;
const ENTRY_MAX = 200;

/** Whether a tool's own name is on a never list. */
export function onNeverList(list: readonly string[] | undefined, toolName: string): boolean {
  if (!list?.length || !toolName) return false;
  const name = toolName.toLowerCase();
  return list.some((entry) => matches(entry.toLowerCase(), name));
}

function matches(entry: string, name: string): boolean {
  const star = entry.indexOf("*");
  if (star < 0) return entry === name;
  const before = entry.slice(0, star);
  const after = entry.slice(star + 1);
  return name.length >= before.length + after.length && name.startsWith(before) && name.endsWith(after);
}

/** What's wrong with one entry, in plain words, or null. */
export function neverEntryProblem(entry: string): string | null {
  if (!entry) return "An entry is empty. Remove it.";
  if (entry.length > ENTRY_MAX) return `"${entry.slice(0, 40)}…" is too long for a tool name.`;
  if (/\s/.test(entry)) return `"${entry}" has a space in it. Tool names don't, so check how it's written.`;
  const stars = entry.split("*").length - 1;
  if (stars > 1) return `"${entry}" has more than one *. Use one, for example delete_* or *_drop.`;
  if (entry === "*") return 'A "*" on its own would block every action. To stop all of them, turn this tool off instead.';
  return null;
}

/**
 * The list as saved: trimmed, the connection's prefix taken off ("orders__delete_*" becomes
 * "delete_*"), each entry once (ignoring capitals), in the order given. Throws a plain message.
 */
export function cleanNeverList(entries: readonly unknown[], connId?: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const prefix = connId ? `${connId}${TOOL_PREFIX_SEPARATOR}`.toLowerCase() : "";
  for (const raw of entries) {
    if (typeof raw !== "string") throw new NeverListError("That list doesn't look right. Close this window and try again.");
    let entry = raw.trim();
    if (!entry) continue;
    if (prefix && entry.toLowerCase().startsWith(prefix) && entry.length > prefix.length) entry = entry.slice(prefix.length);
    const problem = neverEntryProblem(entry);
    if (problem) throw new NeverListError(problem);
    const key = entry.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
  }
  if (out.length > NEVER_MAX) throw new NeverListError(`That's more than ${NEVER_MAX} entries. Use a pattern with * for a group of names.`);
  return out;
}

/** Whether a value read from a file is a never list (strings, each a valid entry). */
export function isNeverList(v: unknown): v is string[] {
  return Array.isArray(v) && v.length <= NEVER_MAX && v.every((x) => typeof x === "string" && neverEntryProblem(x) === null);
}

/** Said to the user as it is. */
export class NeverListError extends Error {}

/** What the chat is told: an answer, not an error to retry. */
export function neverMessage(toolName: string, connectionLabel: string): string {
  return `Blocked: ${toolName} is on the never list for ${connectionLabel}. Nothing ran. Only you can change that list, in Ringkeeper Connect on your computer.`;
}
