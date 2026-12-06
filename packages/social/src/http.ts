// Calling a service: a time limit, network failures in plain words, the answer as JSON, and
// every token taken out of anything that could reach the AI.
import { SocialError, type SocialAccounts, type SocialContext } from "./types.js";

export type Json = Record<string, any>;
const TIMEOUT_MS = 30_000;

/** Every secret in the accounts, longest first (so a token inside another is still hidden). */
export function secretsOf(accounts: SocialAccounts): string[] {
  const all = [
    ...(accounts.facebook?.pages ?? []).map((p) => p.token),
    accounts.threads?.token,
    accounts.bluesky?.appPassword,
  ].filter((s): s is string => typeof s === "string" && s.length >= 6);
  return [...new Set(all)].sort((a, b) => b.length - a.length);
}

/** Text with every known secret (and anything that looks like a token in an address) hidden, cut to a readable length. */
export function scrub(text: string, secrets: string[]): string {
  let out = text;
  for (const s of secrets) out = out.split(s).join("[hidden]");
  out = out.replace(/(access_token|fb_exchange_token|client_secret|refreshJwt|accessJwt)=[^&\s"']+/gi, "$1=[hidden]");
  return out.length > 600 ? `${out.slice(0, 600)}…` : out;
}

export interface Answer {
  status: number;
  body: Json;
  text: string;
}

/** One request; throws a SocialError only for network trouble (the caller explains refusals). */
export async function request(ctx: SocialContext, service: string, url: string, init: RequestInit): Promise<Answer> {
  let response: Response;
  try {
    response = await ctx.fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (err) {
    const name = err instanceof Error ? err.name : "";
    if (name === "TimeoutError" || name === "AbortError") throw new SocialError(`${service} took too long to answer. Try again in a moment.`);
    throw new SocialError(`Couldn't reach ${service}. Check this computer's internet connection and try again.`);
  }
  const text = await response.text();
  let body: Json = {};
  try {
    const parsed = text ? JSON.parse(text) : {};
    body = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : { data: parsed };
  } catch {
    // not JSON: only the status says what happened
  }
  return { status: response.status, body, text };
}

/** The query string for a GET (empty values left out; objects as JSON). */
export function query(params: Record<string, unknown> | undefined): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params ?? {})) {
    if (v === undefined || v === null || v === "") continue;
    q.append(k, typeof v === "object" ? JSON.stringify(v) : String(v));
  }
  const text = q.toString();
  return text ? `?${text}` : "";
}

/** A form body for a POST (empty values left out; objects as JSON). */
export function form(params: Record<string, unknown> | undefined): URLSearchParams {
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(params ?? {})) {
    if (v === undefined || v === null || v === "") continue;
    body.append(k, typeof v === "object" ? JSON.stringify(v) : String(v));
  }
  return body;
}

export function sleeper(ctx: SocialContext): (ms: number) => Promise<void> {
  return ctx.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
}
