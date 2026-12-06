// Bluesky with a handle and an app password: a session on the account's own server (found
// from its DID document), renewed with refreshSession and made again when that fails, plus
// the post record's details (links, mentions and tags as UTF-8 byte ranges, pictures as blobs).
import { SocialError, type SocialContext } from "./types.js";
import { request, scrub, secretsOf, type Json } from "./http.js";

export const BLUESKY_ENTRY = "https://bsky.social";
export const BLUESKY_APPVIEW = "https://public.api.bsky.app";
export const PLC_DIRECTORY = "https://plc.directory";
/** A post's limit, in graphemes (what a person sees as one character). */
export const BLUESKY_MAX_GRAPHEMES = 300;
/** The most a picture may weigh (the app.bsky.embed.images lexicon: 2,000,000 bytes since 2025). */
export const BLUESKY_MAX_IMAGE_BYTES = 2_000_000;
export const BLUESKY_MAX_IMAGES = 4;

export const HANDLE_PATTERN = "^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)+$";
export const APP_PASSWORD_PATTERN = "^[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}$";

interface Session {
  did: string;
  handle: string;
  accessJwt: string;
  refreshJwt: string;
  /** The account's own server. */
  pds: string;
}

/** One session per handle for as long as this program runs. */
const sessions = new Map<string, Session>();

/** For tests: forget every session. */
export function forgetBlueskySessions(): void {
  sessions.clear();
}

export function graphemes(text: string): number {
  let n = 0;
  for (const _ of new Intl.Segmenter("en", { granularity: "grapheme" }).segment(text)) n++;
  return n;
}

const encoder = new TextEncoder();
function byteIndex(text: string, charIndex: number): number {
  return encoder.encode(text.slice(0, charIndex)).length;
}

export interface Facet {
  index: { byteStart: number; byteEnd: number };
  features: Json[];
}

/** Links, #tags and @mentions in a post's text, as Bluesky wants them (UTF-8 byte offsets). Mentions are resolved by `did`. */
export async function facetsFor(text: string, did: (handle: string) => Promise<string | undefined>): Promise<Facet[]> {
  const facets: Facet[] = [];
  const add = (start: number, end: number, feature: Json) => facets.push({ index: { byteStart: byteIndex(text, start), byteEnd: byteIndex(text, end) }, features: [feature] });
  for (const m of text.matchAll(/https?:\/\/[^\s<>"]+/g)) {
    const uri = m[0].replace(/[.,;:!?)\]'"]+$/, "");
    add(m.index!, m.index! + uri.length, { $type: "app.bsky.richtext.facet#link", uri });
  }
  for (const m of text.matchAll(/(^|\s)(#[^\s#.,;:!?()[\]{}"']{1,64})/gu)) {
    const start = m.index! + m[1]!.length;
    const tag = m[2]!;
    if (/^#\d+$/.test(tag)) continue; // "#1" isn't a tag
    add(start, start + tag.length, { $type: "app.bsky.richtext.facet#tag", tag: tag.slice(1) });
  }
  for (const m of text.matchAll(/(^|\s)@([a-zA-Z0-9][a-zA-Z0-9.-]*\.[a-zA-Z]{2,})/g)) {
    const start = m.index! + m[1]!.length;
    const handle = m[2]!.replace(/\.$/, "");
    const found = await did(handle).catch(() => undefined);
    if (found) add(start, start + 1 + handle.length, { $type: "app.bsky.richtext.facet#mention", did: found });
  }
  return facets.sort((a, b) => a.index.byteStart - b.index.byteStart);
}

/** at://did/app.bsky.feed.post/rkey → its parts. */
export function parseAtUri(uri: string): { repo: string; collection: string; rkey: string } | undefined {
  const m = /^at:\/\/(did:[a-z]+:[a-zA-Z0-9._:%-]+)\/([a-zA-Z0-9.]+)\/([A-Za-z0-9._~:-]{1,512})$/.exec(uri);
  return m ? { repo: m[1]!, collection: m[2]!, rkey: m[3]! } : undefined;
}

export function postLink(handle: string, uri: string): string | undefined {
  const parts = parseAtUri(uri);
  return parts ? `https://bsky.app/profile/${handle}/post/${parts.rkey}` : undefined;
}

/**
 * Checks a handle and app password with Bluesky (a real sign-in; the session is kept for this
 * program). Throws a SocialError in plain words when Bluesky says no.
 */
export async function checkBluesky(handle: string, appPassword: string, fetchFn: typeof fetch = fetch, entry?: string): Promise<void> {
  const h = handle.replace(/^@/, "").trim().toLowerCase();
  sessions.delete(h);
  const b = new Bluesky({ accounts: { bluesky: { handle: h, appPassword } }, fetch: fetchFn, base: (name, fallback) => (name === "bluesky" && entry ? entry : fallback), dataDir: "" });
  await b.session();
}

export class Bluesky {
  private readonly secrets: string[];
  readonly handle: string;
  private readonly password: string;

  constructor(private readonly ctx: SocialContext) {
    const b = ctx.accounts.bluesky;
    if (!b) throw new SocialError("This client has no Bluesky account connected. Add one in the Social connection's settings.");
    this.handle = b.handle.replace(/^@/, "").trim().toLowerCase();
    this.password = b.appPassword;
    this.secrets = secretsOf(ctx.accounts);
  }

  fail(text: string): SocialError {
    const extra = [...sessions.values()].flatMap((s) => [s.accessJwt, s.refreshJwt]);
    return new SocialError(scrub(text, [...extra, ...this.secrets]));
  }

  /** Overridden in tests: everything then goes to the one stand-in server. */
  private get entry(): string {
    return this.ctx.base("bluesky", BLUESKY_ENTRY).replace(/\/+$/, "");
  }
  private get pinned(): boolean {
    return this.ctx.base("bluesky", "") !== "";
  }

  async session(): Promise<Session> {
    return sessions.get(this.handle) ?? this.signIn();
  }

  get did(): Promise<string> {
    return this.session().then((s) => s.did);
  }

  private async signIn(): Promise<Session> {
    let answer = await this.createSession(this.entry);
    // An account on its own server: Bluesky's entryway doesn't know it, so find its server first.
    if (answer.status === 401 && !this.pinned && !this.handle.endsWith(".bsky.social")) {
      const pds = await this.findServer().catch(() => undefined);
      if (pds) answer = await this.createSession(pds);
    }
    const body = answer.body;
    if (answer.status === 401 || body.error === "AuthenticationRequired" || body.error === "AuthFactorTokenRequired") {
      throw this.fail(
        body.error === "AuthFactorTokenRequired"
          ? "Bluesky asked for an email code: that happens with the account's own password. Use an app password instead (Bluesky: Settings > Privacy and security > App passwords)."
          : `Bluesky didn't accept the handle ${this.handle} with this app password. Check both in the Social connection's settings, or make a new app password (Bluesky: Settings > Privacy and security > App passwords).`,
      );
    }
    if (answer.status === 429) throw this.fail("Bluesky is limiting sign-ins for this account right now. Wait a few minutes and try again.");
    if (answer.status >= 400 || typeof body.accessJwt !== "string") throw this.fail(`Bluesky couldn't sign in (${body.message ?? `status ${answer.status}`}). Try again in a moment.`);
    const fromDoc = (body.didDoc?.service as Json[] | undefined)?.find((s) => s.id === "#atproto_pds" || s.type === "AtprotoPersonalDataServer")?.serviceEndpoint;
    const session: Session = {
      did: String(body.did),
      handle: String(body.handle ?? this.handle),
      accessJwt: body.accessJwt,
      refreshJwt: String(body.refreshJwt ?? ""),
      pds: !this.pinned && typeof fromDoc === "string" && /^https:\/\//.test(fromDoc) ? fromDoc.replace(/\/+$/, "") : answer.base,
    };
    sessions.set(this.handle, session);
    return session;
  }

  private async createSession(base: string): Promise<{ status: number; body: Json; base: string }> {
    const a = await request(this.ctx, "Bluesky", `${base}/xrpc/com.atproto.server.createSession`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ identifier: this.handle, password: this.password }),
    });
    return { status: a.status, body: a.body, base };
  }

  /** The account's own server, from its handle and DID document. */
  private async findServer(): Promise<string | undefined> {
    const did = await this.resolveHandle(this.handle);
    if (!did) return undefined;
    const docUrl = did.startsWith("did:web:") ? `https://${did.slice(8)}/.well-known/did.json` : `${this.ctx.base("plc", PLC_DIRECTORY)}/${did}`;
    const doc = await request(this.ctx, "Bluesky", docUrl, { method: "GET" });
    const pds = (doc.body.service as Json[] | undefined)?.find((s) => s.id === "#atproto_pds")?.serviceEndpoint;
    return typeof pds === "string" && /^https:\/\//.test(pds) ? pds.replace(/\/+$/, "") : undefined;
  }

  async resolveHandle(handle: string): Promise<string | undefined> {
    const base = this.pinned ? this.entry : this.ctx.base("bluesky-appview", BLUESKY_APPVIEW);
    const a = await request(this.ctx, "Bluesky", `${base}/xrpc/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(handle)}`, { method: "GET" });
    return a.status < 400 && typeof a.body.did === "string" ? a.body.did : undefined;
  }

  private async refresh(old: Session): Promise<Session> {
    if (old.refreshJwt) {
      const a = await request(this.ctx, "Bluesky", `${old.pds}/xrpc/com.atproto.server.refreshSession`, { method: "POST", headers: { Authorization: `Bearer ${old.refreshJwt}` } });
      if (a.status < 400 && typeof a.body.accessJwt === "string") {
        const fresh = { ...old, accessJwt: a.body.accessJwt, refreshJwt: String(a.body.refreshJwt ?? old.refreshJwt) };
        sessions.set(this.handle, fresh);
        return fresh;
      }
    }
    sessions.delete(this.handle);
    return this.signIn();
  }

  /** One XRPC call on the account's server, renewing the session once if it ran out. */
  async xrpc(method: "GET" | "POST", nsid: string, params?: Json, raw?: { bytes: Uint8Array; type: string }, what?: string): Promise<Json> {
    let session = await this.session();
    for (let attempt = 0; ; attempt++) {
      const init: RequestInit = { method, headers: { Authorization: `Bearer ${session.accessJwt}` } };
      let url = `${session.pds}/xrpc/${nsid}`;
      if (method === "GET") {
        const q = new URLSearchParams();
        for (const [k, v] of Object.entries(params ?? {})) {
          if (v === undefined || v === null || v === "") continue;
          if (Array.isArray(v)) for (const x of v) q.append(k, String(x));
          else q.append(k, String(v));
        }
        if (q.size) url += `?${q}`;
      } else if (raw) {
        init.headers = { ...(init.headers as Json), "content-type": raw.type };
        init.body = new Blob([raw.bytes as Uint8Array<ArrayBuffer>], { type: raw.type });
      } else {
        init.headers = { ...(init.headers as Json), "content-type": "application/json" };
        init.body = JSON.stringify(params ?? {});
      }
      const a = await request(this.ctx, "Bluesky", url, init);
      const expired = (a.status === 400 || a.status === 401) && (a.body.error === "ExpiredToken" || a.body.error === "InvalidToken");
      if (expired && attempt === 0) {
        session = await this.refresh(session);
        continue;
      }
      if (a.status < 400) return a.body;
      throw this.refused(a.status, a.body, what);
    }
  }

  private refused(status: number, body: Json, what: string | undefined): SocialError {
    const said = typeof body.message === "string" ? body.message : `status ${status}`;
    if (status === 401) return this.fail(`Bluesky stopped accepting this sign-in. Check the handle and app password in the Social connection's settings.`);
    if (status === 429) return this.fail("Bluesky is limiting how many requests this account can make right now. Wait a few minutes and try again.");
    if (status === 413 || body.error === "BlobTooLarge") return this.fail(`That picture is too big for Bluesky (at most ${(BLUESKY_MAX_IMAGE_BYTES / 1_000_000).toFixed(0)} MB).`);
    if (body.error === "NotFound" || body.error === "RecordNotFound" || status === 404 || /not found|could not locate/i.test(said)) {
      return this.fail(`Bluesky couldn't find ${what ?? "that"}. Check the id, and that it belongs to this account.`);
    }
    if (status >= 500) return this.fail(`Bluesky had a problem (${said}). Try again in a moment.`);
    return this.fail(`Bluesky didn't accept that: ${said}`);
  }
}
