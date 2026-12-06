// Meta's Graph API (Facebook Pages and Instagram) and the Threads API, called with one
// account's token, and their refusals in plain language. On Facebook and Instagram the token
// goes in the Authorization header; Threads documents it as access_token, so it goes in the
// query or the form body there. Either way it never reaches a message.
import { SocialError, type SocialContext } from "./types.js";
import { form, query, request, scrub, secretsOf, type Json } from "./http.js";

/** Meta's current Graph API version (checked December 2026: v27.0, released 4 November 2026). */
export const META_GRAPH = "https://graph.facebook.com/v27.0";
/** Threads' API (graph.threads.com since June 2025; graph.threads.net still answers). */
export const THREADS_GRAPH = "https://graph.threads.com/v1.0";

/** Meta's "too many calls" codes. */
const THROTTLED = new Set([4, 17, 32, 613, 80001]);
/** Codes that mean the sign-in lacks a permission, or this person can't reach the Page or account. */
const NOT_ALLOWED = new Set([3, 10, 200, 210, 230, 270, 299]);

export type Service = "Facebook" | "Instagram" | "Threads";

/** Which sign-in to redo when a token stops working. */
const SIGN_IN: Record<Service, string> = {
  Facebook: "Facebook",
  Instagram: "Facebook (Instagram signs in through the Facebook Page it's linked to)",
  Threads: "Threads",
};

export class Graph {
  private readonly secrets: string[];

  constructor(
    private readonly ctx: SocialContext,
    readonly service: Service,
    private readonly token: string,
  ) {
    this.secrets = secretsOf(ctx.accounts);
  }

  base(): string {
    return this.service === "Threads" ? this.ctx.base("threads", THREADS_GRAPH).replace(/\/+$/, "") : this.ctx.base("meta", META_GRAPH).replace(/\/+$/, "");
  }

  fail(text: string): SocialError {
    return new SocialError(scrub(text, this.secrets));
  }

  async get(path: string, params?: Record<string, unknown>, what?: string): Promise<Json> {
    return this.call("GET", path, params, what);
  }

  async post(path: string, params?: Record<string, unknown>, what?: string): Promise<Json> {
    return this.call("POST", path, params, what);
  }

  async delete(path: string, what?: string): Promise<Json> {
    return this.call("DELETE", path, undefined, what);
  }

  /** A file sent as multipart (a Facebook photo upload). */
  async upload(path: string, params: Record<string, string>, file: { name: string; type: string; bytes: Uint8Array }, what?: string): Promise<Json> {
    const body = new FormData();
    for (const [k, v] of Object.entries(params)) body.append(k, v);
    body.append("source", new Blob([file.bytes as Uint8Array<ArrayBuffer>], { type: file.type }), file.name);
    const answer = await request(this.ctx, this.service, `${this.base()}${path}`, { method: "POST", headers: { Authorization: `Bearer ${this.token}` }, body });
    return this.checked(answer.status, answer.body, what);
  }

  async call(method: "GET" | "POST" | "DELETE", path: string, params?: Record<string, unknown>, what?: string): Promise<Json> {
    const threads = this.service === "Threads";
    let url = `${this.base()}${path}`;
    const init: RequestInit = { method, headers: {} };
    if (threads) {
      // Threads: the token travels as access_token (as documented), in the body for a POST.
      if (method === "POST") {
        const body = form(params);
        body.set("access_token", this.token);
        init.body = body;
      } else url += query({ ...params, access_token: this.token });
    } else {
      init.headers = { Authorization: `Bearer ${this.token}` };
      if (method === "POST") init.body = form(params);
      else url += query(params);
    }
    const answer = await request(this.ctx, this.service, url, init);
    return this.checked(answer.status, answer.body, what);
  }

  private checked(status: number, body: Json, what: string | undefined): Json {
    if (status >= 400 || body.error) throw this.refused(status, body.error, what);
    return body;
  }

  private refused(status: number, error: Json | undefined, what: string | undefined): SocialError {
    const code = typeof error?.code === "number" ? error.code : 0;
    const sub = typeof error?.error_subcode === "number" ? error.error_subcode : 0;
    const said = (typeof error?.error_user_msg === "string" && error.error_user_msg) || (typeof error?.message === "string" && error.message) || `status ${status}`;
    const s = this.service;
    if (code === 190 || code === 102 || status === 401 || sub === 458 || sub === 460 || sub === 463 || sub === 467) {
      return this.fail(
        `${s} stopped accepting this sign-in (it may have run out, the password changed, or the app was removed from the account). Sign in with ${SIGN_IN[s]} again in the Social connection's settings.`,
      );
    }
    if (sub === 459 || sub === 464) return this.fail(`${s} wants the person who signed in to log in on ${s === "Threads" ? "threads.com" : "facebook.com"} first and confirm their account. Then try again.`);
    if (sub === 492) return this.fail(`The person who signed in no longer has a role on this Page. Ask the Page's admin to give them one, then sign in with Facebook again.`);
    if (THROTTLED.has(code) || status === 429) return this.fail(`${s} is limiting how many requests this account can make right now. Wait a few minutes and try again.`);
    if (code === 368) return this.fail(`${s} has temporarily blocked this action for this account (${said}). Wait a while before trying again.`);
    if (code === 9004 || code === 2207052 || /media.*(download|fetch)|could not be fetched|image.*url/i.test(said)) {
      return this.fail(`${s} couldn't fetch the picture. It needs a public web address it can download (for Instagram, a JPEG). ${said}`);
    }
    if (code === 9007 || code === 2207027) return this.fail(`${s} hasn't finished preparing the post yet. Try publishing again in a minute.`);
    if (code === 2207042 || code === 2207051 || /publishing limit|limit reached/i.test(said)) return this.fail(`${s} won't take more posts from this account today: it has reached its daily posting limit.`);
    if (NOT_ALLOWED.has(code) || (code >= 200 && code < 300) || status === 403) {
      return this.fail(
        `${s} didn't allow this: ${said}. Check that the sign-in included the permission this needs (sign in again and tick every box Meta offers), and that the person who signed in can manage this ${s === "Facebook" ? "Page" : "account"}.`,
      );
    }
    if (code === 803 || (code === 100 && /does not exist|cannot be loaded|Unknown path|nonexisting field|Unsupported (get|post|delete) request/i.test(said)) || status === 404) {
      return this.fail(`${s} couldn't find ${what ?? "that"}. Check the id, and that it belongs to this account.`);
    }
    if (code === 100 || status === 400) return this.fail(`${s} didn't accept that: ${said}`);
    if (code === 1 || code === 2 || status >= 500) return this.fail(`${s} had a problem (${said}). Try again in a moment.`);
    return this.fail(`${s} returned an error: ${said}`);
  }
}

/** A list as a tool answers it: the items, and next_page when there's more. */
export function listed(answer: Json, items: (x: Json) => Json = (x) => x): Json {
  const out: Json = { items: (Array.isArray(answer.data) ? answer.data : []).map(items) };
  const after = answer.paging?.cursors?.after;
  if (typeof answer.paging?.next === "string" && typeof after === "string") out.next_page = after;
  return out;
}
