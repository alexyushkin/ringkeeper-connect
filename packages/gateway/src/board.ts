// "Only what I approve on my Ringkeeper Board" (the board_grant guard): before every call that isn't
// known to only read, Ringkeeper Connect asks the user's own Ringkeeper Board whether the user approved
// it there, and runs the call only on a clear yes. Anything else (no board set up, the board can't be
// reached, a slow or odd answer, a refused key) blocks the call: it fails closed.
//
// What is sent: the client's and connection's ids (random, made once by Connect, never reused) with
// their names for display, the connection's environment as the user set it in Connect (never the
// model's words), the action, a SHA-256 of the exact arguments (a one-time approval matches only
// those), and a short summary of the arguments with anything that looks like a secret masked. The
// chat's own words (what it says the call is for, a board session id, the scope it asks for) are sent
// only to label and link the request; the board never matches on them.
//
// After an allowed call, Connect tells the board whether it ran. That report is fire and forget:
// it never delays or changes the call.
import { createHash } from "node:crypto";

export type ConnectionEnv = "production" | "staging" | "dev";
export const CONNECTION_ENVS: readonly ConnectionEnv[] = ["production", "staging", "dev"];

export function isConnectionEnv(v: unknown): v is ConnectionEnv {
  return typeof v === "string" && (CONNECTION_ENVS as readonly string[]).includes(v);
}

/** The board's address and the check key made on its Approvals page. In memory only (the key is a secret). */
export interface BoardLink {
  url: string;
  key: string;
}

/** How long a check may take before the call is blocked. Never retried: a second try could run it twice. */
export const BOARD_CHECK_MS = 10_000;
const BOARD_REPORT_MS = 10_000;
const SUMMARY_MAX = 1_000;

/** JSON with every object's keys sorted and no spaces, so the same arguments always give the same hash. */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== "object") {
    const s = JSON.stringify(v);
    return s === undefined ? "null" : s;
  }
  if (Array.isArray(v)) return `[${v.map((x) => (x === undefined || typeof x === "function" ? "null" : canonicalJson(x))).join(",")}]`;
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o)
    .filter((k) => o[k] !== undefined && typeof o[k] !== "function")
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(",")}}`;
}

/** The SHA-256 of the canonical JSON of a call's arguments, in hex. */
export function argsHash(args: unknown): string {
  return createHash("sha256").update(canonicalJson(args ?? {}), "utf8").digest("hex");
}

/** Field names whose values are secrets, whatever they hold ("api_key", "accessToken", "Authorization"…). */
const SECRET_NAME = /key|token|secret|passw|pwd|passphrase|authori[sz]ation|^auth$|_auth|auth_|bearer|cookie|credential|signature|session/i;

/** Values that look like a secret wherever they appear: bearer and basic headers, well-known key shapes, JWTs, long random strings. */
const SECRET_VALUE: RegExp[] = [
  /\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, // a JWT
  /\b(sk|pk|rk)_(live|test)_[A-Za-z0-9]{8,}/g, // Stripe-style
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\b(ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{16,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g, // Slack
  /\bAKIA[0-9A-Z]{16}\b/g, // AWS access key id
  /\bAIza[0-9A-Za-z_-]{30,}/g, // Google API key
  /\b(pat|key|rkb|ntn|secret)_[A-Za-z0-9]{16,}/g, // Airtable, Notion, board keys and the like
  /\b[A-Fa-f0-9]{32,}\b/g, // long hex
  /[A-Za-z0-9+/_-]{40,}={0,2}/g, // long base64-ish
];

const HIDDEN = "[hidden]";

function maskText(s: string): string {
  // A password inside an address (https://name:password@host) first, keeping the rest of the address.
  let out = s.replace(/\b([a-z][a-z0-9+.-]*:\/\/[^\s/:@]+):[^\s/@]+@/gi, `$1:${HIDDEN}@`);
  for (const re of SECRET_VALUE) out = out.replace(re, HIDDEN);
  return out;
}

/** The arguments with anything that looks like a secret or token masked: by field name, and by what a value looks like. */
export function maskSecrets(v: unknown, depth = 0): unknown {
  if (depth > 20) return HIDDEN;
  if (typeof v === "string") return maskText(v);
  if (Array.isArray(v)) return v.map((x) => maskSecrets(x, depth + 1));
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      out[k] = SECRET_NAME.test(k) && x !== null && x !== "" && typeof x !== "boolean" ? HIDDEN : maskSecrets(x, depth + 1);
    }
    return out;
  }
  return v;
}

/** A short, masked summary of the arguments for the board page. */
export function argumentsSummary(args: unknown): string {
  const s = canonicalJson(maskSecrets(args ?? {}));
  return s.length > SUMMARY_MAX ? `${s.slice(0, SUMMARY_MAX - 1)}…` : s;
}

/** A short, masked reason a call failed, for the outcome report. */
export function shortError(raw: string): string {
  // "MCP error -32603: …" is how the tool's error arrives; the user only needs what the service said.
  const one = maskText(raw.replace(/\s+/g, " ").trim().replace(/^(MCP error -?\d+:\s*)+/i, ""));
  return one.length > 200 ? `${one.slice(0, 199)}…` : one;
}

export interface BoardCheck {
  client: { id: string; name: string };
  connection: { id: string; name: string; env?: ConnectionEnv };
  action: string;
  args: unknown;
  /** The chat's own words: shown on the board, never matched. */
  purpose?: string;
  debateId?: string;
  scope?: "once" | "until_revoked";
}

export type BoardAnswer =
  | { allowed: true; checkId: string; grantId: number | null; environment: string; message: string }
  | { allowed: false; reachable: true; checkId: string; message: string }
  | { allowed: false; reachable: false; message: string };

/** The request body, exactly as sent. */
export function checkBody(c: BoardCheck): Record<string, unknown> {
  return {
    client: { id: c.client.id, name: c.client.name },
    connection: { id: c.connection.id, name: c.connection.name, ...(c.connection.env ? { env: c.connection.env } : {}) },
    action: c.action,
    args_hash: argsHash(c.args),
    arguments_summary: argumentsSummary(c.args),
    ...(c.purpose ? { purpose: c.purpose.slice(0, 1_000) } : {}),
    ...(c.debateId ? { debate_id: c.debateId.slice(0, 100) } : {}),
    ...(c.scope ? { scope: c.scope } : {}),
  };
}

function endpoint(base: string, path: string): string {
  return `${base.replace(/\/+$/, "")}${path}`;
}

/** The address as people would recognise it, without anything secret that could be in it. */
function where(base: string): string {
  try {
    return new URL(base).host;
  } catch {
    return "your board";
  }
}

/**
 * Asks the board. Only a 200 answer whose `allowed` is exactly true allows the call; everything else
 * blocks it, with a plain message for the chat to give the user.
 */
export async function askBoard(link: BoardLink, c: BoardCheck, opts: { timeoutMs?: number; fetch?: typeof fetch } = {}): Promise<BoardAnswer> {
  const doFetch = opts.fetch ?? fetch;
  const unreachable = (why: string): BoardAnswer => ({
    allowed: false,
    reachable: false,
    message:
      `Ringkeeper Connect couldn't check this with your Ringkeeper Board (${where(link.url)}): ${why} So ${c.action} wasn't run and nothing was changed. ` +
      "Tell the user exactly this. Don't retry, and don't try another way to make the change.",
  });
  let res: Response;
  try {
    res = await doFetch(endpoint(link.url, "/grants/check"), {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${link.key}` },
      body: JSON.stringify(checkBody(c)),
      signal: AbortSignal.timeout(opts.timeoutMs ?? BOARD_CHECK_MS),
      redirect: "error",
    });
  } catch (err) {
    const timedOut = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
    return unreachable(timedOut ? "it didn't answer within 10 seconds." : "the board couldn't be reached. Check that it's running and that its address is right in Ringkeeper Connect's settings.");
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    body = undefined;
  }
  const b = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  if (res.status === 401) return unreachable("the board refused Ringkeeper Connect's check key. Make a new key on the board's Approvals page and put it in Ringkeeper Connect's settings.");
  if (res.status !== 200) {
    const said = typeof b.error === "string" && b.error ? ` It said: ${shorten(b.error, 300)}` : "";
    return unreachable(`the board answered with an error (${res.status}).${said}`);
  }
  if (typeof b.allowed !== "boolean" || typeof b.message !== "string" || typeof b.check_id !== "string") {
    return unreachable("its answer wasn't one Ringkeeper Connect understands.");
  }
  const message = shorten(b.message, 4_000);
  if (b.allowed === true) {
    return { allowed: true, checkId: b.check_id, grantId: typeof b.grant_id === "number" ? b.grant_id : null, environment: String(b.environment ?? ""), message };
  }
  return { allowed: false, reachable: true, checkId: b.check_id, message };
}

/** Tells the board whether an allowed call ran. Never throws, never waits for the call that made it. */
export function reportToBoard(link: BoardLink, checkId: string, ran: "ok" | "failed", error = "", opts: { fetch?: typeof fetch; onDone?: (ok: boolean) => void } = {}): void {
  const doFetch = opts.fetch ?? fetch;
  const body = ran === "failed" ? { ran, error: shortError(error) } : { ran };
  try {
    void doFetch(endpoint(link.url, `/grants/checks/${encodeURIComponent(checkId)}/result`), {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${link.key}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(BOARD_REPORT_MS),
      redirect: "error",
    }).then(
      (r) => opts.onDone?.(r.ok),
      () => opts.onDone?.(false),
    );
  } catch {
    opts.onDone?.(false);
  }
}

/** Whether a board address is one Connect will send a check key to: https, or this computer while testing. */
export function boardUrlProblem(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return "That isn't a web address. Copy your board's address from your browser, for example https://my-board.example.workers.dev.";
  }
  const local = u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "[::1]";
  if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) return "Use your board's https address (it starts with https://).";
  if (u.username || u.password) return "Leave any name or password out of the board's address.";
  if (u.search || u.hash) return "Use just the board's address, without anything after ? or #.";
  return null;
}

function shorten(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}
