// Sign-in end to end, against a fake vendor that behaves like the real ones:
// discovery, dynamic client registration, PKCE, rotating refresh tokens
// (reuse revokes, like Notion), and a 401 + resource_metadata challenge.
import { createHash, randomBytes } from "node:crypto";
import http from "node:http";
import net from "node:net";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Gateway } from "../packages/gateway/src/gateway.js";
import { spikeDefaultConfig } from "../packages/gateway/src/spike-config.js";
import { mcpUrl, newToken } from "../packages/gateway/src/runtime.js";
import { APP_ID_PAGE, RETURN_PAGE, SignInError, signIn, type OAuthState, type OAuthStateStore } from "../packages/gateway/src/oauth.js";
import type { ClientConfig } from "../packages/gateway/src/config.js";

const dist = resolve("dist");
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

async function freePort(): Promise<number> {
  return new Promise((r) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => r(p));
    });
  });
}

function memoryStore(): OAuthStateStore & { data: Map<string, OAuthState> } {
  const data = new Map<string, OAuthState>();
  return { data, load: (k) => data.get(k), save: (k, s) => void data.set(k, structuredClone(s)) };
}

/** The vendor: an OAuth server in front of a real MCP server (a Ringkeeper gateway). */
/** `registered`: like Google, no self-registration; only this pre-registered app (with its secret) is accepted. */
/** `cimd`: takes Ringkeeper Connect's app-ID page (and still offers registration, like Vercel). `returnPage`: the registered app comes back through the https page. `refuseScope`: like Asana, any permissions sent are refused. */
async function fakeVendor(
  opts: { denyConsent?: boolean; registered?: { clientId: string; secret: string }; cimd?: boolean; returnPage?: boolean; refuseScope?: boolean } = {},
) {
  const innerToken = newToken();
  const inner = new Gateway({ config: spikeDefaultConfig(join(dist, "fixture-server.mjs")), activeClientId: "acme", token: innerToken, port: await freePort() });
  await inner.start();
  cleanups.push(() => inner.stop());

  const state = {
    clients: new Map<string, string[]>(),
    codes: new Map<string, { challenge: string; redirect: string }>(),
    validAccess: new Set<string>(),
    currentRefresh: undefined as string | undefined,
    revoked: false,
    refreshCount: 0,
    registerCalls: 0,
    /** The last sign-in page request's parameters, and the secrets the token requests carried. */
    lastAuthorize: undefined as URLSearchParams | undefined,
    tokenSecrets: [] as Array<string | null>,
  };
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const issue = () => {
    const access = `at_${randomBytes(6).toString("hex")}`;
    const refresh = `rt_${randomBytes(6).toString("hex")}`;
    state.validAccess.add(access);
    state.currentRefresh = refresh;
    return { access_token: access, refresh_token: refresh, token_type: "Bearer", expires_in: 3600 };
  };
  const json = (res: http.ServerResponse, status: number, body: unknown) => res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
  const readBody = async (req: http.IncomingMessage) => {
    let s = "";
    for await (const c of req) s += c;
    return s;
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", base);
    if (url.pathname.startsWith("/.well-known/oauth-protected-resource")) {
      return json(res, 200, { resource: `${base}/mcp`, authorization_servers: [base] });
    }
    if (url.pathname === "/.well-known/oauth-authorization-server") {
      return json(res, 200, {
        issuer: base,
        authorization_endpoint: `${base}/authorize`,
        token_endpoint: `${base}/token`,
        ...(opts.registered ? {} : { registration_endpoint: `${base}/register` }),
        ...(opts.cimd ? { client_id_metadata_document_supported: true } : {}),
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: opts.registered ? ["client_secret_post"] : ["none"],
      });
    }
    if (url.pathname === "/register") {
      state.registerCalls++;
      if (opts.registered) return json(res, 400, { error: "invalid_client_metadata", error_description: "Dynamic registration is not available for this client." });
      const meta = JSON.parse(await readBody(req));
      const id = `client_${state.clients.size + 1}`;
      state.clients.set(id, meta.redirect_uris);
      return json(res, 201, { ...meta, client_id: id });
    }
    if (url.pathname === "/authorize") {
      // The user approves in the browser (or not).
      const redirect = url.searchParams.get("redirect_uri")!;
      state.lastAuthorize = url.searchParams;
      // A registered desktop app may come back to any loopback port.
      const okClient = opts.cimd
        ? url.searchParams.get("client_id") === APP_ID_PAGE && redirect === RETURN_PAGE
        : opts.registered
          ? url.searchParams.get("client_id") === opts.registered.clientId &&
            (opts.returnPage ? redirect === RETURN_PAGE : /^http:\/\/127\.0\.0\.1:\d+\/callback$/.test(redirect))
          : state.clients.get(url.searchParams.get("client_id") ?? "")?.includes(redirect);
      if (!okClient || url.searchParams.get("code_challenge_method") !== "S256") return json(res, 400, { error: "invalid_request" });
      if (opts.refuseScope && url.searchParams.has("scope")) return json(res, 400, { error: "invalid_scope", error_description: "Invalid scope(s) requested" });
      const back = new URL(redirect);
      back.searchParams.set("state", url.searchParams.get("state") ?? "");
      if (opts.denyConsent) back.searchParams.set("error", "access_denied");
      else {
        const code = randomBytes(8).toString("hex");
        state.codes.set(code, { challenge: url.searchParams.get("code_challenge")!, redirect });
        back.searchParams.set("code", code);
      }
      res.writeHead(302, { Location: back.toString() }).end();
      return;
    }
    if (url.pathname === "/token") {
      const form = new URLSearchParams(await readBody(req));
      if (opts.cimd && form.get("client_id") !== APP_ID_PAGE) return json(res, 401, { error: "invalid_client" });
      if (opts.registered) {
        state.tokenSecrets.push(form.get("client_secret"));
        if (form.get("client_id") !== opts.registered.clientId || form.get("client_secret") !== opts.registered.secret) return json(res, 401, { error: "invalid_client" });
      }
      if (form.get("grant_type") === "authorization_code") {
        const c = state.codes.get(form.get("code") ?? "");
        const verifier = form.get("code_verifier") ?? "";
        if (!c || createHash("sha256").update(verifier).digest("base64url") !== c.challenge) return json(res, 400, { error: "invalid_grant" });
        state.codes.delete(form.get("code")!);
        return json(res, 200, issue());
      }
      if (form.get("grant_type") === "refresh_token") {
        state.refreshCount++;
        if (state.revoked || form.get("refresh_token") !== state.currentRefresh) {
          state.revoked = true; // reuse of an old refresh token revokes the grant
          return json(res, 400, { error: "invalid_grant" });
        }
        return json(res, 200, issue());
      }
      return json(res, 400, { error: "unsupported_grant_type" });
    }
    if (url.pathname === "/mcp") {
      const token = (req.headers.authorization ?? "").replace(/^Bearer /, "");
      if (!state.validAccess.has(token)) {
        res
          .writeHead(401, { "WWW-Authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource"` })
          .end(JSON.stringify({ error: "invalid_token" }));
        return;
      }
      const proxied = http.request(
        { host: "127.0.0.1", port: inner.port, path: "/mcp", method: req.method, headers: { ...req.headers, host: `127.0.0.1:${inner.port}`, authorization: `Bearer ${innerToken}` } },
        (pres) => {
          res.writeHead(pres.statusCode ?? 500, pres.headers);
          pres.pipe(res);
        },
      );
      req.pipe(proxied);
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((r) => server.listen(port, "127.0.0.1", () => r()));
  cleanups.push(() => new Promise<void>((r) => server.close(() => r())));
  cleanups.push(() => server.closeAllConnections());
  return { base, url: `${base}/mcp`, state };
}

/**
 * Plays the user's browser: follow the vendor's redirect back to Ringkeeper's loopback address,
 * or through the https return page, which (like the real one) takes the port from the state.
 */
async function browser(url: string) {
  const r = await fetch(url, { redirect: "manual" });
  const back = r.headers.get("location");
  if (!back) return;
  if (back.startsWith(RETURN_PAGE)) {
    const given = new URL(back).searchParams;
    const port = /^(\d{4,5})\./.exec(given.get("state") ?? "")?.[1];
    if (port) await fetch(`http://127.0.0.1:${port}/callback?${given}`);
    return;
  }
  await fetch(back);
}

async function gatewayWith(conn: ClientConfig["connections"][number], store: OAuthStateStore) {
  const token = newToken();
  const g = new Gateway({
    config: { clients: [{ id: "initech", name: "Initech", connections: [conn] }], options: { requireClientArg: false } },
    activeClientId: "initech",
    token,
    port: await freePort(),
    upstreamEnv: { oauthStore: store },
  });
  await g.start();
  cleanups.push(() => g.stop());
  const host = new Client({ name: "claude-code", version: "1" });
  await host.connect(new StreamableHTTPClientTransport(new URL(mcpUrl(g.port)), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  cleanups.push(() => host.close());
  return { g, host };
}

describe("signing in through Ringkeeper Connect's registered app (Google, Microsoft)", () => {
  const app = { id: "google", clientId: "rk-desktop-client", clientSecret: "rk-desktop-secret", authParams: { access_type: "offline", prompt: "consent" } };

  it("uses the registered app instead of registering, asks for the right permissions, and the connection works", async () => {
    const vendor = await fakeVendor({ registered: { clientId: app.clientId, secret: app.clientSecret } });
    const store = memoryStore();
    await signIn({
      serverUrl: vendor.url,
      label: "Gmail for Initech",
      store,
      key: "initech/gmail/~oauth",
      openBrowser: (u) => void browser(u),
      app,
      scope: "https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.compose",
    });
    expect(vendor.state.registerCalls).toBe(0);
    const asked = vendor.state.lastAuthorize!;
    expect(asked.get("client_id")).toBe("rk-desktop-client");
    expect(asked.get("scope")).toBe("https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.compose");
    expect(asked.get("access_type")).toBe("offline");
    expect(asked.get("prompt")).toBe("consent");
    expect(vendor.state.tokenSecrets).toEqual(["rk-desktop-secret"]);
    expect(store.load("initech/gmail/~oauth")!.tokens?.access_token).toMatch(/^at_/);
    expect(store.load("initech/gmail/~oauth")!.client).toBeUndefined(); // nothing registered, nothing kept

    // The gateway refreshes through the same app.
    vendor.state.validAccess.clear();
    const token = newToken();
    const g = new Gateway({
      config: {
        clients: [{ id: "initech", name: "Initech", connections: [{ kind: "remote", id: "gmail", name: "Gmail", url: vendor.url, oauth: { key: "initech/gmail/~oauth", app: "google" } }] }],
        options: { requireClientArg: false },
      },
      activeClientId: "initech",
      token,
      port: await freePort(),
      upstreamEnv: { oauthStore: store, apps: { google: app } },
    });
    await g.start();
    cleanups.push(() => g.stop());
    const host = new Client({ name: "claude-code", version: "1" });
    await host.connect(new StreamableHTTPClientTransport(new URL(mcpUrl(g.port)), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
    cleanups.push(() => host.close());
    expect((await host.listTools()).tools.length).toBeGreaterThan(0);
    expect(vendor.state.refreshCount).toBe(1);
    expect(vendor.state.tokenSecrets.at(-1)).toBe("rk-desktop-secret");
    expect(g.connectionStatuses()[0]).toMatchObject({ status: "ready" });
  });

  it("a connection through a Ringkeeper Connect Google app (there's none) says to use your own, instead of failing quietly", async () => {
    const store = memoryStore();
    const token = newToken();
    const g = new Gateway({
      config: {
        clients: [{ id: "initech", name: "Initech", connections: [{ kind: "remote", id: "gmail", name: "Gmail", url: "https://gmailmcp.googleapis.com/mcp/v1", oauth: { key: "k", app: "google" } }] }],
        options: { requireClientArg: false },
      },
      activeClientId: "initech",
      token,
      port: await freePort(),
      upstreamEnv: { oauthStore: store, apps: {} },
    });
    await g.start();
    cleanups.push(() => g.stop());
    expect(g.connectionStatuses()[0]).toMatchObject({ status: "needs_signin", problem: expect.stringMatching(/signs in through a Google app of your own now/) });
  });
});

describe("the newer sign-in method and apps of the user's own (Vercel, HubSpot, Asana)", () => {
  it("uses the app-ID page where the service takes it, even when it also offers registration, and comes back through the https page", async () => {
    const vendor = await fakeVendor({ cimd: true });
    const store = memoryStore();
    await signIn({ serverUrl: vendor.url, label: "Vercel for Initech", store, key: "k", openBrowser: (u) => void browser(u), appIdPage: true });
    expect(vendor.state.registerCalls).toBe(0);
    const asked = vendor.state.lastAuthorize!;
    expect(asked.get("client_id")).toBe(APP_ID_PAGE);
    expect(asked.get("redirect_uri")).toBe(RETURN_PAGE);
    expect(asked.get("state")).toMatch(/^\d{4,5}\./);
    const saved = store.load("k")!;
    expect(saved.tokens?.access_token).toMatch(/^at_/);
    expect(saved.client?.client_id).toBe(APP_ID_PAGE);
    expect(saved.redirectUrl).toBe(RETURN_PAGE);

    // The gateway uses it, and renews it with the same app ID.
    vendor.state.validAccess.clear();
    const { g, host } = await gatewayWith({ kind: "remote", id: "vercel", name: "Vercel", url: vendor.url, oauth: { key: "k" } }, store);
    expect((await host.listTools()).tools.length).toBeGreaterThan(0);
    expect(vendor.state.refreshCount).toBe(1);
    expect(g.connectionStatuses()[0]).toMatchObject({ status: "ready" });
  });

  it("without the app-ID page asked for, registers as before", async () => {
    const vendor = await fakeVendor();
    await signIn({ serverUrl: vendor.url, label: "Notion for Initech", store: memoryStore(), key: "k", openBrowser: (u) => void browser(u) });
    expect(vendor.state.registerCalls).toBe(1);
    expect(vendor.state.lastAuthorize!.get("redirect_uri")).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
  });

  it("an app of the user's own (HubSpot) signs in with its secret, through the https page", async () => {
    const own = { id: "hubspot:agency", clientId: "1a2b3c4d-1234-5678-9abc-1a2b3c4d5e6f", clientSecret: "hs-secret", returnPage: RETURN_PAGE };
    const vendor = await fakeVendor({ registered: { clientId: own.clientId, secret: own.clientSecret }, returnPage: true });
    const store = memoryStore();
    await signIn({ serverUrl: vendor.url, label: "HubSpot for Initech", store, key: "k", openBrowser: (u) => void browser(u), app: own });
    expect(vendor.state.registerCalls).toBe(0);
    expect(vendor.state.lastAuthorize!.get("redirect_uri")).toBe(RETURN_PAGE);
    expect(vendor.state.tokenSecrets).toEqual(["hs-secret"]);
    expect(store.load("k")!.tokens?.access_token).toMatch(/^at_/);
  });

  it("Asana: sends no permissions at all, since it refuses any", async () => {
    const own = { id: "asana:agency", clientId: "1209876543210987", clientSecret: "as-secret", returnPage: RETURN_PAGE, noScope: true };
    const vendor = await fakeVendor({ registered: { clientId: own.clientId, secret: own.clientSecret }, returnPage: true, refuseScope: true });
    const store = memoryStore();
    await signIn({ serverUrl: vendor.url, label: "Asana for Initech", store, key: "k", openBrowser: (u) => void browser(u), app: own, scope: "default" });
    expect(vendor.state.lastAuthorize!.has("scope")).toBe(false);
    expect(store.load("k")!.tokens?.access_token).toMatch(/^at_/);
  });
});

describe("signing in to a web connection", () => {
  it("signs in through the browser, saves the tokens, and the connection works", async () => {
    const vendor = await fakeVendor();
    const store = memoryStore();
    await signIn({ serverUrl: vendor.url, label: "Notion for Initech", store, key: "initech/notion/~oauth", openBrowser: (u) => void browser(u) });
    const saved = store.load("initech/notion/~oauth")!;
    expect(saved.tokens?.access_token).toMatch(/^at_/);
    expect(saved.client).toMatchObject({ client_id: "client_1" });
    expect(saved.redirectUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);

    const { g, host } = await gatewayWith({ kind: "remote", id: "notion", name: "Notion", url: vendor.url, oauth: { key: "initech/notion/~oauth" } }, store);
    expect((await host.listTools()).tools.map((t) => t.name)).toContain("notion__ringkeeper_list_clients");
    expect(g.connectionStatuses()[0]).toMatchObject({ status: "ready" });
  });

  it("refreshes an expired sign-in by itself and keeps the new refresh token", async () => {
    const vendor = await fakeVendor();
    const store = memoryStore();
    await signIn({ serverUrl: vendor.url, label: "Notion for Initech", store, key: "k", openBrowser: (u) => void browser(u) });
    const firstRefresh = store.load("k")!.tokens!.refresh_token;
    vendor.state.validAccess.clear(); // the access token expires

    const { host } = await gatewayWith({ kind: "remote", id: "notion", name: "Notion", url: vendor.url, oauth: { key: "k" } }, store);
    expect((await host.listTools()).tools.length).toBeGreaterThan(0);
    expect(vendor.state.refreshCount).toBe(1);
    expect(store.load("k")!.tokens!.refresh_token).not.toBe(firstRefresh);
    expect(store.load("k")!.tokens!.refresh_token).toBe(vendor.state.currentRefresh);
  });

  it("asks the user to sign in again when the vendor has revoked it, without opening a browser", async () => {
    const vendor = await fakeVendor();
    const store = memoryStore();
    await signIn({ serverUrl: vendor.url, label: "Notion for Initech", store, key: "k", openBrowser: (u) => void browser(u) });
    vendor.state.validAccess.clear();
    vendor.state.revoked = true;

    const { g, host } = await gatewayWith({ kind: "remote", id: "notion", name: "Notion", url: vendor.url, oauth: { key: "k" } }, store);
    await host.listTools();
    expect(g.connectionStatuses()[0]).toMatchObject({
      status: "needs_signin",
      problem: "Notion for Initech needs you to sign in again. Choose Sign in under Initech > Notion in Ringkeeper Connect.",
    });
  });

  it("a connection that was never signed in says so, and isn't started", async () => {
    const store = memoryStore();
    const { g } = await gatewayWith({ kind: "remote", id: "notion", name: "Notion", url: "https://mcp.notion.com/mcp", oauth: { key: "k" }, needsSignIn: true }, store);
    expect(g.connectionStatuses()[0]).toMatchObject({ status: "needs_signin", problem: expect.stringMatching(/needs you to sign in\. Choose Sign in/) });
  });

  it("explains a cancelled sign-in in plain words", async () => {
    const vendor = await fakeVendor({ denyConsent: true });
    await expect(
      signIn({ serverUrl: vendor.url, label: "Notion for Initech", store: memoryStore(), key: "k", openBrowser: (u) => void browser(u) }),
    ).rejects.toThrow(new SignInError("Sign-in to Notion for Initech was cancelled."));
  });

  it("explains a service whose sign-in can't be used", async () => {
    const plain = http.createServer((_req, res) => res.writeHead(404).end());
    const port = await freePort();
    await new Promise<void>((r) => plain.listen(port, "127.0.0.1", () => r()));
    cleanups.push(() => new Promise<void>((r) => plain.close(() => r())));
    await expect(
      signIn({ serverUrl: `http://127.0.0.1:${port}/mcp`, label: "Stripe for Initech", store: memoryStore(), key: "k", openBrowser: () => {} }),
    ).rejects.toThrow(/doesn't offer a sign-in that Ringkeeper Connect can use. Use a key instead/);
  });
});
