// A web address added through "Something else" signs in whenever its service allows it, keeps
// itself signed in, and says honestly why when it can't. Against a made-up sign-in service.
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { Gateway } from "../packages/gateway/src/gateway.js";
import { connectionFingerprint } from "../packages/gateway/src/config.js";
import { mcpUrl, newToken } from "../packages/gateway/src/runtime.js";
import { checkSignIn, findLogin } from "../packages/gateway/src/login-service.js";
import { APP_ID_PAGE, ONLY_KNOWN, RETURN_PAGE, SignInError, signIn, signInAnswer, type SignInOptions } from "../packages/gateway/src/oauth.js";
import { ownAppsService } from "../packages/gateway/src/own-app-hosts.js";
import { ClientStore, RULES_KEY, oauthKey, secretOAuthStore, signInSecretKey, type ConnectionInput, type ConnectionView } from "../packages/gateway/src/store/client-store.js";
import { openCopy, sealCopy } from "../packages/gateway/src/store/copy.js";
import { SecretStore, type Cipher } from "../packages/gateway/src/store/secrets.js";
import { CatalogActionError, CatalogActions } from "../apps/desktop/src/main/catalog.js";
import { SignInFinder } from "../apps/desktop/src/main/sign-in-finder.js";
import { savedValuesOf, supportDetails, toolLogLines } from "../apps/desktop/src/main/support.js";
import { connectionInput, secretStillSaved, type ConnectionForm } from "../apps/desktop/src/renderer/connection-form.js";
import { needsAttention } from "../apps/desktop/src/renderer/client-list.js";
import { EVERY_CLIENT_ID, ONLY_KNOWN as SHOWN_ONLY_KNOWN, SIGN_IN_RETURN_PAGE } from "../apps/desktop/src/shared/api.js";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

const JARGON = /oauth|\bmcp\b|json|metadata|discovery|gateway|transport|stdio|\bport\b/i;
const SECRET = "harbor-secret-7f3a9c51d2";
const CLIENT_ID = "harbor-client-42";

type Answer = "good" | "html" | "wrong-shape" | "missing" | "down";
interface FakeOptions {
  /** What each of the login service's two standard addresses answers. */
  oauthPage?: Answer;
  oidcPage?: Answer;
  registration?: boolean;
  appIdPage?: boolean;
  methods?: string[] | null;
  issuer?: string;
  s256?: boolean;
  /** The one app it knows, and how it wants the secret. */
  known?: { id: string; secret?: string; by?: "basic" | "post" };
  /** The server names no sign-in service. */
  unnamed?: boolean;
  resource?: string;
  /** Refuses at its token address, repeating what it was sent. */
  echoes?: boolean;
}

async function listen(handler: http.RequestListener): Promise<string> {
  const server = http.createServer(handler);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  cleanups.push(
    () =>
      new Promise<void>((r) => {
        server.close(() => r());
        server.closeAllConnections();
      }),
  );
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** Harbor CRM: a web tool, and the separate service it signs in with. Both can be changed while running. */
async function harbor(opts: FakeOptions = {}) {
  const state = {
    ...opts,
    access: new Set<string>(),
    refresh: undefined as string | undefined,
    codes: new Map<string, { challenge: string; redirect: string }>(),
    registered: new Map<string, string[]>(),
    registerCalls: 0,
    refreshes: 0,
    asked: undefined as URLSearchParams | undefined,
    /** How each token request carried its secret. */
    secretBy: [] as Array<"basic" | "post" | "none">,
    /** Every request to the login service or tool that carried the secret, by path. */
    secretSeenAt: new Set<string>(),
    guessed: [] as string[],
    resourceSent: [] as Array<string | null>,
  };
  const send = (res: http.ServerResponse, status: number, body: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  const read = async (req: http.IncomingMessage) => {
    let s = "";
    for await (const c of req) s += c;
    return s;
  };
  let login = "";
  const details = () => ({
    issuer: state.issuer ?? login,
    authorization_endpoint: `${login}/go`,
    token_endpoint: `${login}/exchange`,
    response_types_supported: ["code"],
    ...(state.s256 === false ? {} : { code_challenge_methods_supported: ["S256"] }),
    ...(state.registration ? { registration_endpoint: `${login}/enrol` } : {}),
    ...(state.appIdPage ? { client_id_metadata_document_supported: true } : {}),
    ...(state.methods === null ? {} : { token_endpoint_auth_methods_supported: state.methods ?? ["client_secret_basic", "client_secret_post", "none"] }),
  });
  const page = (res: http.ServerResponse, answer: Answer) => {
    if (answer === "good") return send(res, 200, details());
    if (answer === "html") return void res.writeHead(200, { "content-type": "text/html" }).end("<!doctype html><title>Harbor</title>");
    if (answer === "wrong-shape") return send(res, 200, { hello: "there", issuer: 7 });
    return void res.writeHead(answer === "down" ? 503 : 404).end();
  };
  login = await listen(async (req, res) => {
    const url = new URL(req.url ?? "/", login);
    const body = req.method === "POST" ? await read(req) : "";
    const basic = Buffer.from((req.headers.authorization ?? "").replace(/^Basic /, ""), "base64").toString();
    if (`${req.url} ${body} ${basic}`.includes(SECRET)) state.secretSeenAt.add(url.pathname);
    if (url.pathname === "/.well-known/oauth-authorization-server") return page(res, state.oauthPage ?? "good");
    if (url.pathname === "/.well-known/openid-configuration") return page(res, state.oidcPage ?? "missing");
    if (["/authorize", "/token", "/register"].includes(url.pathname)) {
      state.guessed.push(url.pathname);
      return void res.writeHead(404).end();
    }
    if (url.pathname === "/enrol") {
      state.registerCalls++;
      const meta = JSON.parse(body);
      const id = `enrolled-${state.registerCalls}`;
      state.registered.set(id, meta.redirect_uris);
      return send(res, 201, { ...meta, client_id: id });
    }
    if (url.pathname === "/go") {
      state.asked = url.searchParams;
      const id = url.searchParams.get("client_id") ?? "";
      const redirect = url.searchParams.get("redirect_uri") ?? "";
      const ok = state.known ? id === state.known.id && redirect === RETURN_PAGE : state.registered.has(id) ? state.registered.get(id)!.includes(redirect) : !!state.appIdPage && id === APP_ID_PAGE && redirect === RETURN_PAGE;
      if (!ok) return send(res, 400, { error: "unknown app" }); // on its own page: never comes back
      const code = randomBytes(8).toString("hex");
      state.codes.set(code, { challenge: url.searchParams.get("code_challenge")!, redirect });
      const back = new URL(redirect);
      back.searchParams.set("state", url.searchParams.get("state") ?? "");
      back.searchParams.set("code", code);
      return void res.writeHead(302, { location: back.toString() }).end();
    }
    if (url.pathname === "/exchange") {
      const form = new URLSearchParams(body);
      const by = req.headers.authorization?.startsWith("Basic ") ? "basic" : form.has("client_secret") ? "post" : "none";
      state.secretBy.push(by);
      state.resourceSent.push(form.get("resource"));
      if (state.echoes) return send(res, 401, { error: "invalid_client", error_description: `bad secret ${form.get("client_secret") ?? basic}` });
      if (state.known) {
        const given = by === "basic" ? basic : `${form.get("client_id")}:${form.get("client_secret") ?? ""}`;
        if (given !== `${state.known.id}:${state.known.secret ?? ""}` || (state.known.secret && by !== (state.known.by ?? "basic"))) return send(res, 401, { error: "invalid_client" });
      }
      if (form.get("grant_type") === "authorization_code") {
        const c = state.codes.get(form.get("code") ?? "");
        if (!c || createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url") !== c.challenge) return send(res, 400, { error: "invalid_grant" });
        state.codes.delete(form.get("code")!);
      } else {
        state.refreshes++;
        if (!state.refresh || form.get("refresh_token") !== state.refresh) return send(res, 400, { error: "invalid_grant" });
      }
      const access = `at-${randomBytes(6).toString("hex")}`;
      state.access.add(access);
      state.refresh = `rt-${randomBytes(6).toString("hex")}`;
      return send(res, 200, { access_token: access, refresh_token: state.refresh, token_type: "Bearer", expires_in: 3600 });
    }
    res.writeHead(404).end();
  });
  let tool = "";
  tool = await listen(async (req, res) => {
    if (JSON.stringify(req.headers).includes(SECRET)) state.secretSeenAt.add("tool");
    if ((req.url ?? "").startsWith("/.well-known/oauth-protected-resource")) {
      return state.unnamed ? void res.writeHead(404).end() : send(res, 200, { resource: state.resource ?? tool, authorization_servers: [login] });
    }
    if (req.url !== "/mcp") return void res.writeHead(404).end();
    if (!state.access.has((req.headers.authorization ?? "").replace(/^Bearer /, ""))) {
      return void res.writeHead(401, state.unnamed ? {} : { "www-authenticate": `Bearer resource_metadata="${tool}/.well-known/oauth-protected-resource"` }).end("{}");
    }
    const server = new Server({ name: "harbor", version: "1" }, { capabilities: { tools: {} } });
    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [{ name: "get_contact", description: "A contact", inputSchema: { type: "object" as const, properties: {} } }] }));
    server.setRequestHandler(CallToolRequestSchema, async () => ({ content: [{ type: "text" as const, text: "Pat" }] }));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => void transport.close());
    await server.connect(transport);
    await transport.handleRequest(req, res);
  });
  return { url: `${tool}/mcp`, tool, login, state };
}

/** The user's browser: follows the sign-in back, through the https return page where it's used. */
async function browser(url: string) {
  const back = (await fetch(url, { redirect: "manual" })).headers.get("location");
  if (!back) return;
  const given = new URL(back);
  const port = /^(\d{4,5})\./.exec(given.searchParams.get("state") ?? "")?.[1];
  await fetch(back.startsWith(RETURN_PAGE) ? `http://127.0.0.1:${port}/callback${given.search}` : back);
}

const cipher: Cipher = {
  isAvailable: () => true,
  encrypt: (s) => Buffer.from(Buffer.from(s, "utf8").map((b) => b ^ 0x5a)),
  decrypt: (b) => Buffer.from(b.map((x) => x ^ 0x5a)).toString("utf8"),
};

function setup() {
  const dir = fs.mkdtempSync(join(tmpdir(), "rk-custom-"));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  const secrets = new SecretStore(join(dir, "secrets.json"), cipher);
  const store = new ClientStore(join(dir, "clients.json"), secrets);
  const files = () => fs.readdirSync(dir).map((f) => fs.readFileSync(join(dir, f), "utf8")).join("\n");
  return { dir, store, secrets, files };
}

/** The app without its window: the store, the gateway, and the sign-in the window starts. */
async function app() {
  const s = setup();
  const acme = s.store.addClient("Acme");
  const events: string[] = [];
  const token = newToken();
  const gateway = new Gateway({
    config: s.store.toGatewayConfig(),
    activeClientId: acme.id,
    token,
    port: 0,
    log: (e) => {
      events.push(JSON.stringify(e));
      fs.appendFileSync(join(s.dir, "gateway.log"), JSON.stringify({ t: new Date().toISOString(), ...e }) + "\n");
    },
    upstreamEnv: { oauthStore: secretOAuthStore(s.secrets) },
  });
  const port = await gateway.start();
  cleanups.push(() => gateway.stop());
  s.store.onChange(() => gateway.applyConfig(s.store.toGatewayConfig(), s.store.activeClientId));
  const actions = new CatalogActions({
    store: s.store,
    gateway: () => gateway,
    oauthStore: secretOAuthStore(s.secrets),
    openExternal: (u) => void browser(u),
    showSignInLink: () => {},
    onChange: () => {},
  });
  const add = (input: Partial<Extract<ConnectionInput, { kind: "remote" }>> & { url: string }) => s.store.addConnection(acme.id, { kind: "remote", name: "Harbor CRM", fields: [], ...input });
  const status = async (id: string, wanted: string) => {
    for (let i = 0; i < 300; i++) {
      const now = gateway.connectionStatuses().find((x) => x.connectionId === id);
      if (now?.status === wanted) return now;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`never ${wanted}: ${JSON.stringify(gateway.connectionStatuses())}`);
  };
  const host = async () => {
    const c = new Client({ name: "claude-code", version: "1" });
    await c.connect(new StreamableHTTPClientTransport(new URL(mcpUrl(port)), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
    cleanups.push(() => c.close());
    return c;
  };
  return { ...s, acme, gateway, actions, events, add, status, host };
}

const memory = () => {
  const data = new Map<string, unknown>();
  return { load: (k: string) => data.get(k) as never, save: (k: string, v: unknown) => void data.set(k, v) };
};
const start = (url: string, more: Partial<SignInOptions> = {}) =>
  signIn({ serverUrl: url, label: "Harbor CRM for Acme", store: memory(), key: "k", openBrowser: (u) => void browser(u), timeoutMs: 5000, ...more });
const why = async (p: Promise<unknown>) => {
  const err = await p.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(Error);
  expect((err as Error).message.replaceAll(RETURN_PAGE, "")).not.toMatch(JARGON);
  return (err as Error).message;
};

describe("finding the sign-in service", () => {
  it("a web page at the first address: Sign in is offered, it completes, and it renews later", async () => {
    const h = await harbor({ oauthPage: "html", oidcPage: "good", registration: true });
    expect(await checkSignIn(h.url)).toBe("yes");
    const a = await app();
    const conn = a.add({ url: h.url });
    expect((await a.status(conn.id, "needs_signin")).problem).toContain("needs you to sign in");
    await a.actions.signIn(a.acme.id, conn.id);
    await a.status(conn.id, "ready");
    expect(h.state.registerCalls).toBe(1);

    h.state.access.clear(); // the access token runs out
    a.gateway.restartConnection(a.acme.id, conn.id);
    await a.status(conn.id, "ready");
    expect(h.state.refreshes).toBe(1);
    expect(h.state.registerCalls).toBe(1);
    // The server's own words for itself, unchanged (no "/" added), every time.
    expect(new Set(h.state.resourceSent)).toEqual(new Set([h.tool]));
    expect(h.state.guessed).toEqual([]);
  });

  it("nothing usable at any address: a plain message, and no made-up addresses are tried", async () => {
    for (const answer of ["html", "wrong-shape", "missing"] as const) {
      const h = await harbor({ oauthPage: answer, oidcPage: answer });
      expect(await checkSignIn(h.url)).toBe("unusable");
      expect(await why(start(h.url))).toContain("hasn't set it up in a way Ringkeeper Connect can use safely");
      expect(h.state.guessed).toEqual([]);
    }
  });

  it("refuses details that belong to another service, and ones without the protection a sign-in needs", async () => {
    const other = await harbor({ registration: true, issuer: "https://login.elsewhere.example" });
    expect(await findLogin(other.url)).toEqual({ kind: "none", named: true });
    expect(await why(start(other.url))).toContain("can use safely");
    const weak = await harbor({ registration: true, s256: false });
    expect(await checkSignIn(weak.url)).toBe("unusable");
    expect(await why(start(weak.url))).toContain("can use safely");
    expect(other.state.asked ?? weak.state.asked).toBeUndefined();
    const wrongServer = await harbor({ registration: true, resource: "https://another.example" });
    expect(await checkSignIn(wrongServer.url)).toBe("unusable");
  });

  it("only takes https addresses from a server on the web", async () => {
    const web = (login: string, endpoint = "https://login.harbor.example"): typeof fetch =>
      (async (input: string | URL | Request) => {
        const url = String(input instanceof Request ? input.url : input);
        const body = url.includes("oauth-protected-resource")
          ? { resource: "https://crm.harbor.example/mcp", authorization_servers: [login] }
          : { issuer: login, authorization_endpoint: `${endpoint}/go`, token_endpoint: `${endpoint}/exchange`, registration_endpoint: `${endpoint}/enrol`, response_types_supported: ["code"], code_challenge_methods_supported: ["S256"] };
        return url.endsWith("/mcp") && !url.includes("well-known") ? new Response("", { status: 401 }) : new Response(JSON.stringify(body));
      }) as typeof fetch;
    const at = "https://crm.harbor.example/mcp";
    expect(await signInAnswer(at, { fetchFn: web("https://login.harbor.example") })).toBe("yes");
    expect(await signInAnswer(at, { fetchFn: web("https://login.harbor.example/") })).toBe("yes"); // a trailing "/" is the same service
    expect(await signInAnswer(at, { fetchFn: web("http://login.harbor.example") })).toBe("no");
    expect(await signInAnswer(at, { fetchFn: web("http://127.0.0.1:9") })).toBe("no");
    expect(await signInAnswer(at, { fetchFn: web("https://login.harbor.example", "http://login.harbor.example") })).toBe("no");
  });

  it("a service that's down is \"couldn't check\", not \"no sign-in\"", async () => {
    const h = await harbor({ registration: true, oauthPage: "down" });
    expect(await checkSignIn(h.url)).toBe("unclear");
    expect(await why(start(h.url))).toContain("couldn't be checked just now. Try again in a few minutes");
    const offline = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    expect(await signInAnswer("https://crm.harbor.example/mcp", { fetchFn: offline })).toBe("unclear");
  });

  it("after an outage Sign in appears by itself, without a restart", async () => {
    const h = await harbor({ registration: true, oauthPage: "down" });
    const { store } = setup();
    const acme = store.addClient("Acme");
    store.addConnection(acme.id, { kind: "remote", name: "Harbor CRM", url: h.url, fields: [] });
    let looks = 0;
    const finder = new SignInFinder({
      store,
      lookAgainMs: 50,
      probe: async (u) => {
        looks++;
        const answer = await checkSignIn(u);
        return answer === "unclear" ? answer : answer === "yes";
      },
    });
    cleanups.push(() => finder.stop());
    expect(await finder.run()).toBe(0);
    expect(store.view(acme.id)!.connections[0]!.auth).toBeUndefined();
    h.state.oauthPage = "good";
    for (let i = 0; i < 100 && !store.view(acme.id)!.connections[0]!.auth; i++) await new Promise((r) => setTimeout(r, 50));
    expect(store.view(acme.id)!.connections[0]!.auth).toBe("oauth");
    expect(looks).toBeGreaterThan(1);
  });

  it("looking again later doesn't put off a tool that was just added", async () => {
    const { store } = setup();
    const acme = store.addClient("Acme");
    const add = (name: string) => store.addConnection(acme.id, { kind: "remote", name, url: `https://${name}.example/mcp`, fields: [] });
    add("down");
    const finder = new SignInFinder({
      store,
      lookAgainMs: 60_000,
      probe: async (u) => {
        if (!u.includes("down")) return true;
        if (store.view(acme.id)!.connections.length === 1) {
          add("fresh"); // added while the first one is being asked
          finder.schedule(100);
        }
        return "unclear";
      },
    });
    cleanups.push(() => finder.stop());
    await finder.run();
    const fresh = () => store.view(acme.id)!.connections.find((c) => c.name === "fresh")!.auth;
    for (let i = 0; i < 60 && !fresh(); i++) await new Promise((r) => setTimeout(r, 50));
    expect(fresh()).toBe("oauth");
  });

  it("an outage while renewing keeps the sign-in, says so, and recovers by itself", async () => {
    const h = await harbor({ registration: true });
    const a = await app();
    const conn = a.add({ url: h.url, auth: "oauth" });
    await a.actions.signIn(a.acme.id, conn.id);
    await a.status(conn.id, "ready");
    h.state.access.clear();
    h.state.oauthPage = "down";
    a.gateway.restartConnection(a.acme.id, conn.id);
    const down = await a.status(conn.id, "error");
    expect(down.problem).toBe("Harbor CRM for Acme needs a sign-in, but its sign-in service couldn't be checked just now. Try again in a few minutes.");
    expect(a.store.view(a.acme.id)!.connections[0]!.signedIn).toBe(true);
    // Again, and this time the service is back while it's being retried.
    const retries = () => a.events.filter((e) => e.includes("upstream_retry")).length;
    const before = retries();
    a.gateway.restartConnection(a.acme.id, conn.id);
    for (let i = 0; i < 200 && retries() === before; i++) await new Promise((r) => setTimeout(r, 50));
    h.state.oauthPage = "good";
    await a.status(conn.id, "ready");
    expect(h.state.registerCalls).toBe(1);
  }, 45_000);
});

describe("the app-ID page for an address the user typed in", () => {
  it("is used when the service takes it, takes apps without a secret, and doesn't let apps register", async () => {
    const h = await harbor({ appIdPage: true });
    const a = await app();
    const conn = a.add({ url: h.url });
    await a.status(conn.id, "needs_signin");
    await a.actions.signIn(a.acme.id, conn.id);
    await a.status(conn.id, "ready");
    expect(h.state.asked!.get("client_id")).toBe(APP_ID_PAGE);
    expect(h.state.asked!.get("redirect_uri")).toBe(RETURN_PAGE);
    h.state.access.clear();
    a.gateway.restartConnection(a.acme.id, conn.id);
    await a.status(conn.id, "ready");
    expect(h.state.refreshes).toBe(1);
  });

  it("isn't used when the service lets apps register, or wants a secret", async () => {
    const both = await harbor({ appIdPage: true, registration: true });
    await start(both.url);
    expect(both.state.registerCalls).toBe(1);
    expect(both.state.asked!.get("client_id")).toBe("enrolled-1");
    expect(both.state.asked!.get("redirect_uri")).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    for (const methods of [["client_secret_basic"], null]) {
      const strict = await harbor({ appIdPage: true, methods });
      expect(await checkSignIn(strict.url)).toBe("known-only");
      expect(await why(start(strict.url))).toContain(ONLY_KNOWN);
      expect(strict.state.asked).toBeUndefined();
    }
  });
});

describe("a client ID the service gave the user", () => {
  it("signs in and renews with it: no secret, a secret by basic, and a secret by post", async () => {
    for (const [known, methods, by] of [
      [{ id: CLIENT_ID }, ["none"], "none"],
      [{ id: CLIENT_ID, secret: SECRET, by: "basic" as const }, ["client_secret_basic", "client_secret_post"], "basic"],
      [{ id: CLIENT_ID, secret: SECRET, by: "post" as const }, ["client_secret_post"], "post"],
    ] as const) {
      const h = await harbor({ known, methods: [...methods], registration: true });
      const a = await app();
      const conn = a.add({ url: h.url, signInId: ` ${CLIENT_ID} `, ...("secret" in known ? { signInSecret: SECRET } : {}) });
      expect(conn).toMatchObject({ auth: "oauth", signedIn: false, signInId: CLIENT_ID, signInSecretSet: "secret" in known });
      await a.actions.signIn(a.acme.id, conn.id);
      await a.status(conn.id, "ready");
      expect(h.state.registerCalls).toBe(0);
      expect(h.state.asked!.get("client_id")).toBe(CLIENT_ID);
      expect(h.state.asked!.get("redirect_uri")).toBe(RETURN_PAGE);
      expect(h.state.asked!.get("state")).toMatch(/^\d{4,5}\./);
      h.state.access.clear();
      a.gateway.restartConnection(a.acme.id, conn.id);
      await a.status(conn.id, "ready");
      expect(h.state.refreshes).toBe(1);
      expect(new Set(h.state.secretBy)).toEqual(new Set([by]));
      // The secret goes to the token address of the service the server named, and nowhere else.
      expect([...h.state.secretSeenAt]).toEqual(by === "none" ? [] : ["/exchange"]);
    }
  });

  it("never sends the secret where it can't be sure who gets it, or in a way the service doesn't take", async () => {
    const own = (url: string) => start(url, { app: { id: "from-service", clientId: CLIENT_ID, clientSecret: SECRET, returnPage: RETURN_PAGE, fromService: true } });
    for (const opts of [{ unnamed: true }, { issuer: "https://login.elsewhere.example" }, { methods: ["private_key_jwt"] }] as FakeOptions[]) {
      const h = await harbor({ known: { id: CLIENT_ID, secret: SECRET }, ...opts });
      expect(await why(own(h.url))).toContain("can use safely");
      expect(h.state.secretSeenAt.size).toBe(0);
    }
  });

  it("a wrong ID, secret or return address: says what to check, without repeating anything", async () => {
    // Refused at the token address, by a service that repeats the secret back.
    const h = await harbor({ known: { id: CLIENT_ID, secret: "another" }, echoes: true });
    const a = await app();
    const conn = a.add({ url: h.url, signInId: CLIENT_ID, signInSecret: SECRET });
    const err = await a.actions.signIn(a.acme.id, conn.id).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CatalogActionError);
    expect((err as Error).message).toBe(
      `Harbor CRM for Acme didn't accept the client ID. Check the client ID and the client secret under Edit, and check that the service has this return address for it: ${RETURN_PAGE}`,
    );
    // Refused only on the service's own page: nothing comes back, so the wait ends with a hint.
    const app2 = { id: "from-service", clientId: "wrong", returnPage: RETURN_PAGE, fromService: true };
    const slow = await why(start(h.url, { app: app2, timeoutMs: 300 }));
    expect(slow).toMatch(/took too long.*check the client ID under Edit.*return address/);
    const plain = await harbor({ registration: true });
    expect(await why(start(plain.url, { timeoutMs: 100, openBrowser: () => {} }))).toBe("Sign-in to Harbor CRM for Acme took too long. Try again.");
    // Sent back with an error.
    const back = async (error: string) => {
      const go = (u: string) => {
        const at = /^(\d+)\./.exec(new URL(u).searchParams.get("state")!)![1];
        void fetch(`http://127.0.0.1:${at}/callback?error=${error}`);
      };
      return why(start(h.url, { app: app2, openBrowser: go }));
    };
    expect(await back("unauthorized_client")).toContain("didn't accept the client ID");
    expect(await back("access_denied")).toBe("Sign-in to Harbor CRM for Acme was cancelled.");
  });

  it("refused later, while renewing: the tool says to check it", async () => {
    const h = await harbor({ known: { id: CLIENT_ID, secret: SECRET } });
    const a = await app();
    const conn = a.add({ url: h.url, signInId: CLIENT_ID, signInSecret: SECRET });
    await a.actions.signIn(a.acme.id, conn.id);
    await a.status(conn.id, "ready");
    h.state.access.clear();
    h.state.echoes = true;
    const host = await a.host();
    const mid = JSON.stringify(await host.callTool({ name: "harbor_crm__get_contact", arguments: { ringkeeper_client: "Acme" } }));
    expect(mid).toContain("didn't accept the client ID");
    a.gateway.restartConnection(a.acme.id, conn.id);
    const s = await a.status(conn.id, "error");
    expect(s.problem).toContain("didn't accept the client ID");
    expect(needsAttention(a.store.list(), undefined, a.gateway.connectionStatuses(), EVERY_CLIENT_ID)[0]).toMatchObject({ fix: "edit", problem: s.problem });
    expect(mid + a.events.join()).not.toContain(SECRET);
  });

  it("a changed address or ID drops the sign-in and the secret; a rename or a new secret keeps the sign-in; removing it removes both", () => {
    const { store, secrets } = setup();
    const acme = store.addClient("Acme");
    const base = { kind: "remote" as const, name: "Harbor CRM", url: "https://crm.harbor.example/mcp", fields: [] };
    const id = store.addConnection(acme.id, { ...base, signInId: CLIENT_ID, signInSecret: SECRET }).id;
    const signedIn = () => secrets.has(oauthKey(acme.id, id));
    const secret = () => secrets.get(signInSecretKey(acme.id, id));
    const again = () => secrets.set(oauthKey(acme.id, id), JSON.stringify({ tokens: { access_token: "a", token_type: "bearer" } }));
    again();
    store.updateConnection(acme.id, id, { ...base, name: "Harbor", signInId: CLIENT_ID });
    expect([signedIn(), secret()]).toEqual([true, SECRET]);
    const before = connectionFingerprint(store.toGatewayConfig().clients[0]!.connections[0]!);
    store.updateConnection(acme.id, id, { ...base, signInId: CLIENT_ID, signInSecret: "harbor-secret-new" });
    expect([signedIn(), secret()]).toEqual([true, "harbor-secret-new"]);
    expect(connectionFingerprint(store.toGatewayConfig().clients[0]!.connections[0]!)).not.toBe(before);
    // Another path on the same site keeps the secret, not the sign-in.
    store.updateConnection(acme.id, id, { ...base, url: "https://crm.harbor.example/v2/mcp", signInId: CLIENT_ID });
    expect([signedIn(), secret()]).toEqual([false, "harbor-secret-new"]);
    again();
    store.updateConnection(acme.id, id, { ...base, url: "https://crm.elsewhere.example/mcp", signInId: CLIENT_ID });
    expect([signedIn(), secret()]).toEqual([false, undefined]);
    store.updateConnection(acme.id, id, { ...base, url: "https://crm.elsewhere.example/mcp", signInId: CLIENT_ID, signInSecret: SECRET });
    again();
    store.updateConnection(acme.id, id, { ...base, url: "https://crm.elsewhere.example/mcp", signInId: "harbor-client-43" });
    expect([signedIn(), secret()]).toEqual([false, undefined]);
    store.updateConnection(acme.id, id, { ...base, signInId: CLIENT_ID, signInSecret: SECRET });
    again();
    store.removeConnection(acme.id, id);
    expect(secrets.keys().filter((k) => k !== RULES_KEY)).toEqual([]);
  });

  it("the secret shows in no file, log, error, support text or answer to the window", async () => {
    const h = await harbor({ known: { id: CLIENT_ID, secret: SECRET }, echoes: true });
    const a = await app();
    const conn = a.add({ url: h.url, signInId: CLIENT_ID, signInSecret: SECRET });
    const err = await a.actions.signIn(a.acme.id, conn.id).catch((e: unknown) => String(e));
    h.state.echoes = false;
    await a.actions.signIn(a.acme.id, conn.id);
    await a.status(conn.id, "ready");
    h.state.echoes = true;
    h.state.access.clear();
    a.gateway.restartConnection(a.acme.id, conn.id);
    const status = await a.status(conn.id, "error");
    const running = a.store.toGatewayConfig().clients[0]!.connections[0]!;
    expect(savedValuesOf(running)).toContain(SECRET);
    const support = supportDetails({
      version: "0.2.31",
      system: "Windows",
      clientName: "Acme",
      tool: { name: "Harbor CRM", how: "web address", status: `${status.problem} ${SECRET}`, keys: "none" },
      lines: toolLogLines(join(a.dir, "gateway.log"), a.acme.id, conn.id),
      secrets: savedValuesOf(running),
    });
    const encoded = Buffer.from(`${CLIENT_ID}:${SECRET}`).toString("base64");
    for (const text of [a.files(), a.events.join(), String(err), support, JSON.stringify([a.store.listAll(), a.gateway.connectionStatuses()])]) {
      expect(text).not.toContain(SECRET);
      expect(text).not.toContain(encoded);
    }
    expect(a.files()).toContain(CLIENT_ID); // the ID itself isn't secret
  });

  it("copies: the ID goes to another client, never the secret or the sign-in; a move and a locked copy carry everything", async () => {
    const { store, secrets } = setup();
    const acme = store.addClient("Acme");
    const url = "https://crm.harbor.example/mcp";
    const src = store.addConnection(acme.id, { kind: "remote", name: "Harbor CRM", url, fields: [], signInId: CLIENT_ID, signInSecret: SECRET });
    const signInState = JSON.stringify({ tokens: { access_token: "a", token_type: "bearer" } });
    secrets.set(oauthKey(acme.id, src.id), signInState);

    const globex = store.addClient("Globex");
    expect(store.cloneConnection(acme.id, src.id, globex.id, {})).toMatchObject({ signInId: CLIENT_ID, signInSecretSet: false, signedIn: false });
    const like = store.addClient("Initech", acme.id);
    expect(like.connections[0]).toMatchObject({ signInId: CLIENT_ID, signInSecretSet: false, signedIn: false, copiedFrom: "Acme" });
    expect(secrets.keys().filter((k) => k.startsWith(`${globex.id}/`) || k.startsWith(`${like.id}/`))).toEqual([]);

    const sealed = await sealCopy(store.exportCopy(), "a long password", { N: 2 ** 14, r: 8, p: 1 });
    expect(sealed).not.toContain(SECRET);
    const other = setup();
    other.store.importCopy(await openCopy(sealed, "a long password"), { clients: ["Acme"], everyClient: false });
    const there = other.store.list()[0]!;
    expect(there.connections[0]).toMatchObject({ signInId: CLIENT_ID, signInSecretSet: true, signedIn: true });
    expect(other.secrets.get(signInSecretKey(there.id, there.connections[0]!.id))).toBe(SECRET);
    expect(other.files()).not.toContain(SECRET);

    const moved = store.moveConnection(acme.id, src.id, EVERY_CLIENT_ID);
    expect(moved).toMatchObject({ signInId: CLIENT_ID, signInSecretSet: true, signedIn: true });
    expect(secrets.keys().filter((k) => k.startsWith(`${acme.id}/`))).toEqual([]);
  });

  it("isn't a way around \"Your own apps\"", () => {
    const { store } = setup();
    const acme = store.addClient("Acme");
    for (const [url, service] of [
      ["https://gmailmcp.googleapis.com/mcp/v1", "Google"],
      ["https://graph.microsoft.com/mcp", "Microsoft"],
      ["https://mcp.facebook.com/ads", "Meta"],
      ["https://mcp.hubspot.com", "HubSpot"],
      ["https://MCP.asana.com./v2/mcp", "Asana"],
    ] as const) {
      expect(ownAppsService(url)).toBe(service);
      expect(() => store.addConnection(acme.id, { kind: "remote", name: "X", url, fields: [], signInId: CLIENT_ID })).toThrow(new RegExp(`^${service} signs in through an app of your own.*"Your own apps"`));
    }
    expect(ownAppsService("https://notasana.com/mcp")).toBeUndefined();
    expect(ownAppsService("nonsense")).toBeUndefined();
  });
});

describe("the form", () => {
  const conn = { kind: "remote", id: "h", name: "Harbor CRM", url: "https://crm.harbor.example/mcp", auth: "oauth", signedIn: true, fields: [], missingKeys: [] } as ConnectionView;
  const withId = { ...conn, signInId: CLIENT_ID, signInSecretSet: true } as ConnectionView;
  const form = (more: Partial<ConnectionForm> = {}): ConnectionForm => ({ kind: "remote", name: "Harbor", url: "https://crm.harbor.example/mcp", command: "", args: "", rows: [], signInId: "", signInSecret: "", forgetSecret: false, ...more });
  const key = { name: "Authorization", value: "Bearer x", secret: true, saved: false, chosen: false };

  it("a rename keeps the sign-in; a key, a new address or taking the client ID out changes how it connects", () => {
    expect(connectionInput(form(), conn)).toMatchObject({ auth: "oauth", name: "Harbor" });
    expect(connectionInput(form({ rows: [key] }), conn)).not.toHaveProperty("auth");
    expect(connectionInput(form({ url: "https://new.example/mcp" }), conn)).not.toHaveProperty("auth");
    expect(connectionInput(form(), withId)).not.toHaveProperty("auth");
    expect(connectionInput(form())).not.toHaveProperty("auth");
  });

  it("keeps a saved secret only with the same client ID and site", () => {
    expect(connectionInput(form({ signInId: CLIENT_ID }), withId)).not.toHaveProperty("signInSecret");
    expect(secretStillSaved(form({ signInId: CLIENT_ID }), withId)).toBe(true);
    expect(connectionInput(form({ signInId: "other" }), withId)).toMatchObject({ auth: "oauth", signInId: "other", signInSecret: "" });
    expect(connectionInput(form({ signInId: CLIENT_ID, forgetSecret: true }), withId)).toMatchObject({ signInSecret: "" });
    expect(connectionInput(form({ signInId: CLIENT_ID, signInSecret: SECRET, url: "https://mcp.hubspot.com" }))).toMatchObject({ signInId: "", signInSecret: "" });
  });

  it("a secret typed without its client ID isn't lost silently: saving says to fill in the ID", () => {
    const { store } = setup();
    const acme = store.addClient("Acme");
    expect(() => store.addConnection(acme.id, connectionInput(form({ signInSecret: SECRET })))).toThrow(/Fill in the client ID too/);
  });

  it("the window shows the same return address and recognises the same words", () => {
    expect(SIGN_IN_RETURN_PAGE).toBe(RETURN_PAGE);
    expect(SHOWN_ONLY_KNOWN).toBe(ONLY_KNOWN);
  });
});

describe("what a tool with no key says when its server turns it away", () => {
  const problem = async (opts: FakeOptions, wanted: "error" | "needs_signin", more = {}) => {
    const h = await harbor(opts);
    const a = await app();
    const conn = a.add({ url: h.url, ...more });
    const s = await a.status(conn.id, wanted);
    expect(s.problem).not.toMatch(JARGON);
    return { a, conn, text: s.problem! };
  };

  it("only known apps get in: says so, never mentions a key, and AI apps hear the same", async () => {
    const { a, text } = await problem({}, "error");
    expect(text).toBe(
      "Harbor CRM for Acme needs a sign-in, but it only lets in apps it already knows. If the service gave you a client ID, add it in Ringkeeper Connect with Edit under Acme > Harbor CRM.",
    );
    const host = await a.host();
    const found = JSON.stringify(await host.callTool({ name: "ringkeeper_search_tools", arguments: { query: "contact", client: "Acme" } }));
    expect(found).toContain("only lets in apps it already knows");
    expect(found).not.toContain("the key");
  });

  it("it can sign in: Needs sign-in, with the button", async () => {
    const { a, text } = await problem({ registration: true }, "needs_signin");
    expect(text).toBe("Harbor CRM for Acme needs you to sign in. Choose Sign in under Acme > Harbor CRM in Ringkeeper Connect.");
    expect(needsAttention(a.store.list(), undefined, a.gateway.connectionStatuses(), EVERY_CLIENT_ID)[0]).toMatchObject({ fix: "signin" });
  });

  it("a key is set: still the key", async () => {
    const { text } = await problem({ registration: true }, "error", { fields: [{ name: "Authorization", value: "Bearer wrong-key", secret: true }] });
    expect(text).toBe("Harbor CRM for Acme didn't accept the key. Update it in Ringkeeper Connect under Acme > Harbor CRM.");
  });

  it("it doesn't say how to sign in, or its sign-in is broken, or can't be checked: each says so, without a key", async () => {
    expect((await problem({ unnamed: true }, "error")).text).toMatch(/didn't let Ringkeeper Connect in, and it doesn't say how to sign in/);
    expect((await problem({ oauthPage: "html" }, "error")).text).toMatch(/can use safely/);
    const down = (await problem({ oauthPage: "down" }, "error")).text;
    expect(down).toMatch(/couldn't be checked just now\. Try again/);
    expect(down).not.toMatch(/\bkey\b/);
  }, 40_000);
});

describe("connections from before", () => {
  it("a 0.2.30 clients.json loads unchanged", () => {
    const { dir, secrets } = setup();
    const url = "https://mcp.example.com/mcp";
    const connections = [
      { kind: "remote", id: "notes", uid: "cn_0000000000000001", name: "Notes", url, auth: "oauth", headers: {} },
      { kind: "remote", id: "crm", uid: "cn_0000000000000002", name: "CRM", url, headers: { Authorization: { secret: "acme/crm/Authorization" } } },
    ];
    const path = join(dir, "clients.json");
    fs.writeFileSync(path, JSON.stringify({ version: 1, activeClientId: "acme", clients: [{ id: "acme", uid: "cl_0000000000000001", name: "Acme", connections }], settings: { requireClientArg: true, dynamicHosts: [], setupDone: true, startAtLogin: true, bringInOffered: true, pendingTools: [] } }));
    secrets.set("acme/crm/Authorization", "Bearer old-key");
    secrets.set(oauthKey("acme", "notes"), JSON.stringify({ tokens: { access_token: "a", token_type: "bearer" } }));
    const store = new ClientStore(path, secrets);
    store.renameClient("acme", "Acme Bakery");
    expect(JSON.parse(fs.readFileSync(path, "utf8")).clients[0].connections).toEqual(connections);
    const [notes, crm] = store.list()[0]!.connections;
    expect(notes).toMatchObject({ auth: "oauth", signedIn: true });
    expect(notes).not.toHaveProperty("signInId");
    expect(crm).toMatchObject({ missingKeys: [] });
    expect(store.toGatewayConfig().clients[0]!.connections).toMatchObject([{ oauth: { key: "acme/notes/~oauth" } }, { headers: { Authorization: "Bearer old-key" } }]);
  });
});

it("SignInError is what the window is told", async () => {
  const h = await harbor({});
  await expect(start(h.url)).rejects.toBeInstanceOf(SignInError);
});
