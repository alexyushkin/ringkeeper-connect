// Social in Ringkeeper Connect: adding it, "Sign in with Facebook" (Pages with their own tokens,
// and their Instagram accounts) and "Sign in with Threads" through the agency's own Meta app,
// Bluesky with an app password, each client's accounts kept apart and encrypted, Threads
// renewed before it runs out, and a sign-in Meta stopped accepting marked as needing a new one.
import fs from "node:fs";
import http from "node:http";
import { createHash } from "node:crypto";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CatalogActions } from "../apps/desktop/src/main/catalog.js";
import { OwnApps, OwnAppsError } from "../apps/desktop/src/main/own-apps.js";
import { SocialAccountsManager, SocialError, socialScopes } from "../apps/desktop/src/main/social.js";
import { META_RETURN_PAGE } from "../apps/desktop/src/shared/api.js";
import type { RegisteredApp } from "../packages/gateway/src/oauth.js";
import { ClientStore, secretOAuthStore, threadsSecretKey } from "../packages/gateway/src/store/client-store.js";
import { SecretStore, type Cipher } from "../packages/gateway/src/store/secrets.js";
import { SOCIAL_TOOLS, forgetBlueskySessions, parseAccounts } from "../packages/social/src/index.js";

const APP_ID = "1234567890123456";
const APP_SECRET = "0123456789abcdef0123456789abcdef";
const THREADS_ID = "9876543210987654";
const THREADS_SECRET = "fedcba9876543210fedcba9876543210";
const USER_TOKEN = "EAAuserlonglivedtokenSECRET0000000000";
const PAGE_TOKEN = "EAApagetokenSECRET111111111111111111";
const THREADS_SHORT = "THshortSECRET";
const THREADS_LONG = "THlonglivedSECRET2222222222";
const DAY = 24 * 60 * 60_000;

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});
beforeEach(() => forgetBlueskySessions());

const cipher: Cipher = {
  isAvailable: () => true,
  encrypt: (s) => Buffer.from(Buffer.from(s, "utf8").map((b) => b ^ 0x5a)),
  decrypt: (b) => Buffer.from(b.map((x) => x ^ 0x5a)).toString("utf8"),
};

interface Fake {
  base: string;
  seen: Array<Record<string, string>>;
  pages: Array<Record<string, unknown>>;
  /** Page tokens Meta no longer accepts. */
  revoked: Set<string>;
  refreshes: number;
  browser: (opened: string[]) => (url: string) => void;
}

/** Meta's sign-in and Graph API, Threads' and Bluesky's, on one address (/meta, /threads, /bsky). */
async function fakeServices(): Promise<Fake> {
  const fake = {
    seen: [] as Array<Record<string, string>>,
    pages: [{ id: "111", name: "Acme Windows", access_token: PAGE_TOKEN, instagram_business_account: { id: "17841400000000001", username: "acmewindows" } }] as Array<Record<string, unknown>>,
    revoked: new Set<string>(),
    refreshes: 0,
  };
  let challenge = "";
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    let body = "";
    for await (const c of req) body += c;
    const form = Object.fromEntries(new URLSearchParams(body));
    const q = { ...Object.fromEntries(url.searchParams), ...form };
    fake.seen.push({ method: req.method ?? "", path: url.pathname, auth: req.headers.authorization ?? "", ...q });
    const reply = (status: number, json: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(json));
    };
    const bearer = (req.headers.authorization ?? "").replace(/^Bearer /, "");
    const p = url.pathname;
    // Meta
    if (p === "/meta/oauth/access_token") {
      if (q.client_id !== APP_ID || q.client_secret !== APP_SECRET) return reply(400, { error: { message: "Error validating client secret.", code: 1 } });
      if (q.grant_type === "client_credentials") return reply(200, { access_token: `${APP_ID}|app`, token_type: "bearer" });
      if (q.grant_type === "authorization_code") {
        const pkce = createHash("sha256").update(q.code_verifier ?? "").digest("base64url") === challenge;
        if (q.code !== "meta-code" || !pkce || q.redirect_uri !== META_RETURN_PAGE) return reply(400, { error: { message: "Invalid verification code format.", code: 100 } });
        return reply(200, { access_token: "short", token_type: "bearer", expires_in: 5400 });
      }
      if (q.grant_type === "fb_exchange_token" && q.fb_exchange_token === "short") return reply(200, { access_token: USER_TOKEN, token_type: "bearer", expires_in: 5183944 });
      return reply(400, { error: { message: "Unsupported grant type", code: 100 } });
    }
    if (p === "/meta/me") {
      if (bearer === USER_TOKEN) return reply(200, { id: "5", name: "Pat Agency" });
      if (bearer === PAGE_TOKEN && !fake.revoked.has(PAGE_TOKEN)) return reply(200, { id: "111" });
      return reply(400, { error: { message: "Error validating access token: The session has been invalidated.", code: 190, error_subcode: 460 } });
    }
    if (p === "/meta/me/accounts") {
      if (bearer !== USER_TOKEN) return reply(400, { error: { message: "Invalid OAuth access token", code: 190 } });
      return reply(200, { data: fake.pages });
    }
    // Threads
    if (p === "/threads/oauth/access_token" && req.method === "POST") {
      if (q.client_id !== THREADS_ID || q.client_secret !== THREADS_SECRET || q.code !== "threads-code" || q.redirect_uri !== META_RETURN_PAGE) return reply(400, { error: { message: "Invalid code", code: 100 } });
      return reply(200, { access_token: THREADS_SHORT, user_id: "222" });
    }
    if (p === "/threads/access_token") {
      if (q.grant_type !== "th_exchange_token" || q.client_secret !== THREADS_SECRET || q.access_token !== THREADS_SHORT) return reply(400, { error: { message: "Invalid", code: 100 } });
      return reply(200, { access_token: THREADS_LONG, token_type: "bearer", expires_in: 5183944 });
    }
    if (p === "/threads/v1.0/me") return q.access_token === THREADS_LONG ? reply(200, { id: "222", username: "acmewindows" }) : reply(400, { error: { message: "Invalid OAuth access token", code: 190 } });
    if (p === "/threads/refresh_access_token") {
      fake.refreshes++;
      if (q.grant_type === "th_refresh_token" && q.access_token === THREADS_LONG) return reply(200, { access_token: THREADS_LONG, token_type: "bearer", expires_in: 5183944 });
      return reply(400, { error: { message: "Session has expired", code: 190 } });
    }
    // Bluesky
    if (p === "/bsky/xrpc/com.atproto.server.createSession") {
      const j = JSON.parse(body || "{}");
      if (j.identifier === "acme.bsky.social" && j.password === "abcd-efgh-ijkl-mnop") return reply(200, { did: "did:plc:acme", handle: "acme.bsky.social", accessJwt: "a-SECRETJWT", refreshJwt: "r-SECRETJWT" });
      return reply(401, { error: "AuthenticationRequired", message: "Invalid identifier or password" });
    }
    reply(404, {});
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  cleanups.push(() => new Promise<void>((r) => server.close(() => r())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  /** The browser: the sign-in page approves, and the https return page hands the code to the port in the state. */
  const browser = (opened: string[]) => (address: string) => {
    opened.push(address);
    const u = new URL(address);
    challenge = u.searchParams.get("code_challenge") ?? "";
    const state = u.searchParams.get("state")!;
    const port = /^(\d+)\./.exec(state)![1];
    const code = u.pathname.startsWith("/threads") ? "threads-code" : "meta-code";
    void fetch(`http://127.0.0.1:${port}/callback?code=${code}&state=${encodeURIComponent(state)}`).then((r) => r.text());
  };
  return Object.assign(fake, { base, browser });
}

async function setup(opts: { now?: () => number } = {}) {
  const fake = await fakeServices();
  const dir = fs.mkdtempSync(join(tmpdir(), "rk-social-signin-"));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  const secrets = new SecretStore(join(dir, "secrets.json"), cipher);
  const store = new ClientStore(join(dir, "clients.json"), secrets);
  const apps: Record<string, RegisteredApp> = {};
  const own = new OwnApps({
    store,
    secrets,
    apps,
    meta: { graph: `${fake.base}/meta`, dialog: `${fake.base}/meta/dialog/oauth` },
    threads: { authorize: `${fake.base}/threads/oauth/authorize`, graphRoot: `${fake.base}/threads` },
  });
  const opened: string[] = [];
  const restarted: string[] = [];
  const actions = new CatalogActions({
    store,
    gateway: () => ({ applyConfig: () => {}, restartConnection: () => {} }) as never,
    oauthStore: secretOAuthStore(secrets),
    openExternal: () => {},
    showSignInLink: () => {},
    onChange: () => {},
    apps,
    ownApps: () => own.list(),
  });
  const social = new SocialAccountsManager({
    store,
    apps,
    ownApps: () => own.list(),
    openExternal: (url) => fake.browser(opened)(url),
    showSignInLink: () => {},
    restart: (c, conn) => restarted.push(`${c}/${conn}`),
    onChange: () => {},
    endpoints: { graph: `${fake.base}/meta`, threadsRoot: `${fake.base}/threads`, bluesky: `${fake.base}/bsky` },
    ...(opts.now ? { now: opts.now } : {}),
  });
  const addSocial = (clientName: string, access?: string[]) => {
    const client = store.addClient(clientName);
    const { connectionId } = actions.add(client.id, "social", "accounts", {}, "Social", access);
    return { clientId: client.id, connectionId };
  };
  return { fake, dir, secrets, store, apps, own, actions, social, opened, restarted, addSocial };
}

const env = (t: { store: ClientStore }, clientId: string) => {
  const conn = t.store.toGatewayConfig().clients.find((c) => c.id === clientId)!.connections[0]!;
  return conn.kind === "local" ? conn.env ?? {} : {};
};

async function refusal(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    expect(err).toBeInstanceOf(SocialError);
    return (err as Error).message;
  }
  throw new Error("expected a refusal");
}

describe("Social: adding it", () => {
  it("adds the built-in tool with an empty, encrypted set of accounts and what the AI may do", async () => {
    const t = await setup();
    const { clientId } = t.addSocial("Acme");
    const conn = t.store.toGatewayConfig().clients[0]!.connections[0]!;
    expect(conn).toMatchObject({ kind: "local", command: "ringkeeper-tools", args: ["social"], env: { SOCIAL_ACCOUNTS: "{}", RINGKEEPER_ACCESS: "read,comments,post" } });
    expect(conn.missingKeys).toBeUndefined();
    expect("oauth" in conn).toBe(false); // it runs before any sign-in (Bluesky alone is fine)
    expect(fs.readFileSync(join(t.dir, "clients.json"), "utf8")).toContain(`"secret": "${clientId}/social/SOCIAL_ACCOUNTS"`);
  });

  it("asks Facebook and Threads only for what's ticked", async () => {
    const t = await setup();
    const fb = (access?: string[]) => {
      const { clientId, connectionId } = t.addSocial(`C${Math.random()}`, access);
      return t.store.view(clientId)!.connections.find((c) => c.id === connectionId)!;
    };
    const normal = fb();
    expect(socialScopes(normal, "facebook").split(" ")).toEqual(expect.arrayContaining(["pages_show_list", "pages_manage_posts", "instagram_content_publish", "pages_manage_engagement"]));
    expect(socialScopes(normal, "facebook")).not.toMatch(/threads_|instagram_manage_contents/);
    expect(socialScopes(normal, "threads").split(" ")).toEqual(expect.arrayContaining(["threads_basic", "threads_content_publish", "threads_manage_replies"]));
    expect(socialScopes(fb(["read", "delete"]), "facebook")).toMatch(/instagram_manage_contents/);
    expect(socialScopes(fb(["read"]), "facebook")).not.toMatch(/pages_manage_posts/);
  });
});

describe("Social: Sign in with Facebook", () => {
  it("needs a Meta app of your own first, and says where to set one up", async () => {
    const t = await setup();
    const { clientId, connectionId } = t.addSocial("Acme");
    expect(await refusal(t.social.signInFacebook(clientId, connectionId))).toMatch(/Meta app of your own. Set one up under "Your own apps" first/);
    expect(t.opened).toEqual([]);
  });

  it("keeps the client's Pages with their own tokens, and their Instagram accounts, for that client only", async () => {
    const t = await setup();
    await t.own.add({ vendor: "meta", name: "Agency", clientId: APP_ID, clientSecret: APP_SECRET });
    const acme = t.addSocial("Acme");
    const globex = t.addSocial("Globex");
    const summary = await t.social.signInFacebook(acme.clientId, acme.connectionId);
    expect(summary).toMatchObject({ facebook: { signedInAs: "Pat Agency", pages: [{ id: "111", name: "Acme Windows", instagram: "@acmewindows" }], needsSignIn: false } });
    expect(JSON.stringify(summary)).not.toContain(PAGE_TOKEN);
    const dialog = new URL(t.opened[0]!);
    expect(dialog.searchParams.get("redirect_uri")).toBe(META_RETURN_PAGE);
    expect(dialog.searchParams.get("scope")!.split(",")).toEqual(expect.arrayContaining(["pages_manage_posts", "instagram_content_publish"]));
    expect(t.restarted).toEqual([`${acme.clientId}/${acme.connectionId}`]);
    // The Page's own token goes to that client's tools only; nothing on disk in the clear.
    expect(parseAccounts(env(t, acme.clientId).SOCIAL_ACCOUNTS).facebook!.pages[0]!.token).toBe(PAGE_TOKEN);
    expect(env(t, globex.clientId).SOCIAL_ACCOUNTS).toBe("{}");
    expect(t.social.summary(globex.clientId, globex.connectionId).facebook).toBeUndefined();
    for (const f of ["clients.json", "secrets.json"]) {
      const text = fs.readFileSync(join(t.dir, f), "utf8");
      expect(text).not.toContain(PAGE_TOKEN);
      expect(text).not.toContain(USER_TOKEN);
    }
  });

  it("shows the Meta app as used by Social after a sign-in, and keeps it from being removed meanwhile", async () => {
    const t = await setup();
    const app = await t.own.add({ vendor: "meta", name: "Agency", clientId: APP_ID, clientSecret: APP_SECRET });
    const acme = t.addSocial("Acme");
    expect(t.own.list()[0]!.usedBy).toEqual([]);
    await t.social.signInFacebook(acme.clientId, acme.connectionId);
    expect(t.own.list()[0]!.usedBy).toEqual(["Acme > Social"]);
    expect(() => t.own.remove(app.id)).toThrow(/Acme > Social signs in through this app/);
  });

  it("says what to do when Facebook shares no Pages", async () => {
    const t = await setup();
    await t.own.add({ vendor: "meta", name: "Agency", clientId: APP_ID, clientSecret: APP_SECRET });
    t.fake.pages = [];
    const { clientId, connectionId } = t.addSocial("Acme");
    expect(await refusal(t.social.signInFacebook(clientId, connectionId))).toMatch(/didn't share any Pages for Acme. Sign in again and, when Facebook asks which Pages Ringkeeper may use, pick Acme's/);
    expect(t.social.summary(clientId, connectionId).facebook).toBeUndefined();
  });

  it("marks Facebook as needing a new sign-in when Meta stops accepting the Page's token", async () => {
    let now = Date.parse("2026-12-06T12:00:00Z");
    const t = await setup({ now: () => now });
    await t.own.add({ vendor: "meta", name: "Agency", clientId: APP_ID, clientSecret: APP_SECRET });
    const { clientId, connectionId } = t.addSocial("Acme");
    await t.social.signInFacebook(clientId, connectionId);
    now += DAY + 1;
    await t.social.renew();
    expect(t.social.needsSignIn(clientId, connectionId)).toEqual([]);
    t.fake.revoked.add(PAGE_TOKEN);
    now += DAY + 1;
    await t.social.renew();
    expect(t.social.needsSignIn(clientId, connectionId)).toEqual(["Facebook"]);
    // The tools say so too, instead of failing on a call.
    const accounts = parseAccounts(env(t, clientId).SOCIAL_ACCOUNTS);
    const listed = (await SOCIAL_TOOLS.find((x) => x.name === "list_accounts")!.run({}, { accounts, fetch, base: (_n, f) => f, dataDir: "" })) as { accounts: Array<Record<string, unknown>> };
    expect(listed.accounts[0]).toMatchObject({ account: "facebook:111", needs_sign_in: true });
    // Signing in again clears it.
    await t.social.signInFacebook(clientId, connectionId);
    expect(t.social.needsSignIn(clientId, connectionId)).toEqual([]);
  });
});

describe("Social: Sign in with Threads", () => {
  it("needs the Threads side of your Meta app, kept encrypted", async () => {
    const t = await setup();
    await t.own.add({ vendor: "meta", name: "Agency", clientId: APP_ID, clientSecret: APP_SECRET });
    const { clientId, connectionId } = t.addSocial("Acme");
    expect(await refusal(t.social.signInThreads(clientId, connectionId))).toMatch(/Threads app ID and secret of your Meta app/);
    const own = async (input: Record<string, string>) => {
      try {
        await t.own.update("meta:agency", input);
      } catch (err) {
        expect(err).toBeInstanceOf(OwnAppsError);
        return (err as Error).message;
      }
      return "saved";
    };
    expect(await own({ threadsAppId: THREADS_ID })).toMatch(/Paste the Threads app secret too/);
    expect(await own({ threadsAppId: "abc", threadsAppSecret: THREADS_SECRET })).toMatch(/isn't a Threads app ID/);
    expect(await own({ threadsAppId: THREADS_ID, threadsAppSecret: "short" })).toMatch(/isn't a Threads app secret/);
    expect(await own({ threadsAppId: THREADS_ID, threadsAppSecret: THREADS_SECRET })).toBe("saved");
    expect(t.own.list()[0]).toMatchObject({ threadsAppId: THREADS_ID });
    expect(t.secrets.get(threadsSecretKey("meta:agency"))).toBe(THREADS_SECRET);
    expect(fs.readFileSync(join(t.dir, "clients.json"), "utf8")).not.toContain(THREADS_SECRET);
    expect(t.apps["meta:agency/threads"]).toMatchObject({ clientId: THREADS_ID, returnPage: META_RETURN_PAGE, authorizationEndpoint: `${t.fake.base}/threads/oauth/authorize` });
    // Taking the Threads ID away removes it.
    expect(await own({ threadsAppId: "" })).toBe("saved");
    expect(t.apps["meta:agency/threads"]).toBeUndefined();
    expect(t.secrets.get(threadsSecretKey("meta:agency"))).toBeUndefined();
  });

  it("signs in for 60 days, renews in the last 30, and marks a sign-in Threads ended", async () => {
    let now = Date.parse("2026-12-06T12:00:00Z");
    const t = await setup({ now: () => now });
    await t.own.add({ vendor: "meta", name: "Agency", clientId: APP_ID, clientSecret: APP_SECRET, threadsAppId: THREADS_ID, threadsAppSecret: THREADS_SECRET });
    const { clientId, connectionId } = t.addSocial("Acme");
    const s = await t.social.signInThreads(clientId, connectionId);
    expect(s.threads).toMatchObject({ username: "acmewindows", needsSignIn: false });
    const dialog = new URL(t.opened[0]!);
    expect(dialog.pathname).toBe("/threads/oauth/authorize");
    expect(dialog.searchParams.get("client_id")).toBe(THREADS_ID);
    expect(dialog.searchParams.get("scope")).toMatch(/^threads_basic,/);
    expect(t.opened[0]).not.toContain(THREADS_SECRET);
    const saved = parseAccounts(env(t, clientId).SOCIAL_ACCOUNTS).threads!;
    expect(saved).toMatchObject({ id: "222", username: "acmewindows", token: THREADS_LONG, expiresAt: now + 5183944 * 1000 });

    await t.social.renew(); // plenty of time left: nothing to do
    expect(t.fake.refreshes).toBe(0);
    now += 35 * DAY; // 25 days left
    await t.social.renew();
    expect(t.fake.refreshes).toBe(1);
    expect(parseAccounts(env(t, clientId).SOCIAL_ACCOUNTS).threads!.expiresAt).toBe(now + 5183944 * 1000);

    // Threads ended the sign-in: marked, not retried forever.
    const accounts = t.social.accounts(clientId, connectionId);
    accounts.threads!.token = "THrevokedSECRET";
    t.store.setSecretSetting(clientId, connectionId, "SOCIAL_ACCOUNTS", JSON.stringify(accounts));
    now += 35 * DAY;
    await t.social.renew();
    expect(t.social.needsSignIn(clientId, connectionId)).toEqual(["Threads"]);
    expect(t.social.summary(clientId, connectionId).threads).toMatchObject({ needsSignIn: true });
  });
});

describe("Social: Bluesky", () => {
  it("takes an app password only, checks it with Bluesky, and keeps it encrypted", async () => {
    const t = await setup();
    const { clientId, connectionId } = t.addSocial("Acme");
    expect(await refusal(t.social.setBluesky(clientId, connectionId, "not a handle", "abcd-efgh-ijkl-mnop"))).toMatch(/isn't a Bluesky handle/);
    expect(await refusal(t.social.setBluesky(clientId, connectionId, "acme.bsky.social", "MyRealPassword!"))).toMatch(/Use an app password, not the account's own password/);
    expect(await refusal(t.social.setBluesky(clientId, connectionId, "acme.bsky.social", "zzzz-zzzz-zzzz-zzzz"))).toMatch(/didn't accept the handle acme\.bsky\.social with this app password/);
    const s = await t.social.setBluesky(clientId, connectionId, "@Acme.bsky.social", "ABCD-EFGH-IJKL-MNOP");
    expect(s.bluesky).toEqual({ handle: "acme.bsky.social" });
    expect(parseAccounts(env(t, clientId).SOCIAL_ACCOUNTS).bluesky).toEqual({ handle: "acme.bsky.social", appPassword: "abcd-efgh-ijkl-mnop" });
    expect(fs.readFileSync(join(t.dir, "secrets.json"), "utf8")).not.toContain("abcd-efgh-ijkl-mnop");
    expect(t.social.remove(clientId, connectionId, "bluesky").bluesky).toBeUndefined();
  });
});
