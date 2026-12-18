import fs from "node:fs";
import { dirname } from "node:path";

export type LogEvent = { ev: string } & Record<string, unknown>;
export type Logger = (e: LogEvent) => void;

/** JSON-lines log. Never pass secrets or tool arguments to it. */
export function fileLogger(path: string, alsoStderr = false): Logger {
  fs.mkdirSync(dirname(path), { recursive: true });
  return (e) => {
    const line = JSON.stringify({ t: new Date().toISOString(), ...e });
    try {
      fs.appendFileSync(path, line + "\n");
    } catch {
      // Logging must never break the gateway.
    }
    if (alsoStderr) process.stderr.write(line + "\n");
  };
}

export const nullLogger: Logger = () => {};

/** How long the log keeps a line: Google's AI tools terms allow 30 days for anything kept from a task. */
export const LOG_KEEP_MS = 30 * 24 * 3600_000;

/**
 * Drop log lines older than `keepMs` (by their time), rewriting the file in place. A tool's error
 * can quote what it was working on (a file's name, a message's subject), so nothing stays longer.
 * Lines without a readable time are dropped too. Returns how many were dropped.
 */
export function pruneLog(path: string, keepMs: number = LOG_KEEP_MS, now: number = Date.now()): number {
  let text: string;
  try {
    text = fs.readFileSync(path, "utf8");
  } catch {
    return 0;
  }
  const lines = text.split("\n").filter(Boolean);
  const cutoff = now - keepMs;
  const kept = lines.filter((l) => {
    const m = /^\{"t":"([^"]+)"/.exec(l);
    const at = m ? Date.parse(m[1]!) : NaN;
    return Number.isFinite(at) && at >= cutoff;
  });
  if (kept.length === lines.length) return 0;
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, kept.length ? kept.join("\n") + "\n" : "", { mode: 0o600 });
    fs.renameSync(tmp, path);
  } catch {
    fs.rmSync(tmp, { force: true });
    return 0;
  }
  return lines.length - kept.length;
}
