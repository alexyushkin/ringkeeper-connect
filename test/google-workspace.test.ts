// Google's own tools (docs/google.md): passed through and labelled as Google's, Google's approval
// questions asked in Connect's window, requests counted per Google app, product and Pacific day,
// a throttled call explained as a result, the switch from Connect's own Google tools, and the
// cutoff for those tools.
import fs from "node:fs";
import http from "node:http";
import { createHash, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { ACCESS_SETTING, catalog } from "../packages/catalog/src/index.js";
import { CatalogActions, GOOGLE_AGENT_APP_NEEDED } from "../apps/desktop/src/main/catalog.js";
import { switchPlan } from "../apps/desktop/src/main/google-switch.js";
import { googleApp } from "../apps/desktop/src/main/registered-apps.js";
import { Gateway, type ApprovalRequest } from "../packages/gateway/src/index.js";
import {
  GoogleUsage,
  WORKSPACE_REST_ENDS,
  WORKSPACE_REST_SETTING,
  googleProduct,
  pacificDay,
  treatAsGoogleForTests,
  untilPacificMidnight,
} from "../packages/gateway/src/google-workspace.js";
import { mcpUrl, newToken } from "../packages/gateway/src/runtime.js";
import { ClientStore, oauthKey, secretOAuthStore } from "../packages/gateway/src/store/client-store.js";
import { SecretStore, type Cipher } from "../packages/gateway/src/store/secrets.js";
import type { RegisteredApp } from "../packages/gateway/src/oauth.js";
import { allowedAccess } from "../packages/tools/src/google/access.js";

const G = "https://www.googleapis.com/auth/";
const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

function tempDir() {
  const dir = fs.mkdtempSync(join(tmpdir(), "rk-google-"));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const cipher: Cipher = {
  isAvailable: () => true,
  encrypt: (s) => Buffer.from(Buffer.from(s, "utf8").map((b) => b ^ 0x5a)),
  decrypt: (b) => Buffer.from(b.map((x) => x ^ 0x5a)).toString("utf8"),
};
const at = (iso: string) => Date.parse(iso);

describe("Google's quota day", () => {
  it("is the date in Pacific time, and ends at midnight there, clock changes included", () => {
    // 23:59 on December 17 in California is 07:59 the next morning in UTC.
    expect(pacificDay(at("2026-12-18T07:59:00Z"))).toBe("2026-12-17");
    expect(pacificDay(at("2026-12-18T08:01:00Z"))).toBe("2026-12-18");
    expect(untilPacificMidnight(at("2026-12-18T07:00:00Z"))).toBe(3600_000);
    // The spring clock change makes March 14, 2027 23 hours long; the autumn one makes November 1, 2026 25 hours.
    expect(untilPacificMidnight(at("2027-03-14T08:00:00Z"))).toBe(23 * 3600_000);
    expect(untilPacificMidnight(at("2026-11-01T07:00:00Z"))).toBe(25 * 3600_000);
  });

  it("knows Google's servers by their address, and nothing else", () => {
    expect(googleProduct("https://gmailmcp.googleapis.com/mcp/v1")?.id).toBe("gmail");
    expect(googleProduct("https://tasksmcp.googleapis.com/mcp/v1")?.name).toBe("Google Tasks");
    expect(googleProduct("https://gmail.googleapis.com/gmail/v1")).toBeUndefined();
    expect(googleProduct("https://gmailmcp.googleapis.com.example.com/mcp/v1")).toBeUndefined();
    expect(googleProduct("http://gmailmcp.googleapis.com/mcp/v1")).toBeUndefined();
  });
});

describe("counting requests", () => {
  it("per Google app and product, with Gmail's search as 10, warning at 80%, and new each Pacific day", () => {
    let now = at("2026-12-18T07:00:00Z"); // 11 pm on December 17 in California
    const file = join(tempDir(), "google-usage.json");
    const usage = new GoogleUsage(file, () => now);
    expect(usage.add("google:acme", "gmail", "search_threads").used).toBe(10);
    expect(usage.add("google:acme", "gmail", "get_message").used).toBe(11);
    expect(usage.add("google:other", "gmail", "get_message").used).toBe(1);
    expect(usage.add("google:acme", "drive", "search_files").used).toBe(1);
    for (let i = 0; i < 399; i++) usage.add("google:acme", "gmail", "list_drafts");
    expect(usage.get("google:acme", "gmail")).toMatchObject({ used: 4001, limit: 5000, warn: true, resetsInMs: 3600_000 });
    // Kept on disk, as numbers only.
    expect(new GoogleUsage(file, () => now).get("google:acme", "gmail").used).toBe(4001);
    expect(fs.readFileSync(file, "utf8")).not.toMatch(/subject|body|@/);
    // Midnight in California: Google starts again, and so does the count.
    now = at("2026-12-18T08:00:01Z");
    expect(usage.get("google:acme", "gmail")).toMatchObject({ used: 0, warn: false });
    expect(usage.add("google:acme", "gmail", "get_message").used).toBe(1);
  });
});

/** A stand-in for Google's Gmail server: a search, a send that asks first, and Google's refusals on demand. */
async function fakeGmail() {
  const state = { mode: "ok" as "ok" | "minute" | "daily", answers: [] as unknown[] };
  const server = new Server({ name: "gmail", version: "1" }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      { name: "search_threads", description: "Search Gmail threads.", inputSchema: { type: "object" as const, properties: { query: { type: "string" } } } },
      { name: "send_message", description: "Send an email.", inputSchema: { type: "object" as const, properties: { to: { type: "string" } } } },
    ],
  }));
  server.setRequestHandler(CallToolRequestSchema, async (req): Promise<CallToolResult> => {
    if (state.mode === "daily") return { isError: true, content: [{ type: "text", text: "Quota exceeded for quota metric 'Requests per day' of service gmailmcp.googleapis.com." }] };
    if (req.params.name === "send_message") {
      const answer = await server.elicitInput({ message: "Send this email to anna@acme.example?", requestedSchema: { type: "object", properties: { confirm: { type: "boolean" } }, required: ["confirm"] } });
      state.answers.push(answer);
      return { content: [{ type: "text", text: answer.action === "accept" ? "Sent." : "Not sent." }] };
    }
    return { content: [{ type: "text", text: "2 threads." }] };
  });
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: () => randomUUID() });
  await server.connect(transport);
  const httpServer = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const parsed = body ? (JSON.parse(body) as { method?: string }) : undefined;
      if (state.mode === "minute" && parsed?.method === "tools/call") {
        res.writeHead(429, { "content-type": "text/plain" });
        res.end("Too Many Requests");
        return;
      }
      void transport.handleRequest(req, res, parsed);
    });
  });
  await new Promise<void>((r) => httpServer.listen(0, "127.0.0.1", () => r()));
  const origin = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;
  treatAsGoogleForTests(origin, "gmail");
  cleanups.push(async () => {
    treatAsGoogleForTests(origin, undefined);
    httpServer.closeAllConnections();
    await new Promise<void>((r) => httpServer.close(() => r()));
  });
  return { url: `${origin}/mcp/v1`, state };
}

async function freePort(): Promise<number> {
  const s = http.createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()));
  const p = (s.address() as AddressInfo).port;
  await new Promise<void>((r) => s.close(() => r()));
  return p;
}

async function gatewayWithGmail() {
  const gmail = await fakeGmail();
  const asked: ApprovalRequest[] = [];
  const token = newToken();
  const usage = new GoogleUsage(join(tempDir(), "google-usage.json"));
  const gateway = new Gateway({
    config: { clients: [{ id: "acme", name: "Acme", connections: [{ kind: "remote", id: "gmail", name: "Gmail", url: gmail.url, headers: {} }] }], options: { requireClientArg: false } },
    activeClientId: "acme",
    token,
    port: await freePort(),
    upstreamEnv: {
      approve: async (q) => {
        asked.push(q);
        return true;
      },
    },
    googleUsage: usage,
  });
  const port = await gateway.start();
  cleanups.push(() => gateway.stop());
  const host = new Client({ name: "claude-code", version: "1" });
  await host.connect(new StreamableHTTPClientTransport(new URL(mcpUrl(port)), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  cleanups.push(() => host.close());
  return { gmail, gateway, host, asked };
}

const textOf = (r: unknown) => ((r as CallToolResult).content ?? []).map((c) => (c.type === "text" ? c.text : "")).join("\n");

describe("Google's own tools through the gateway", () => {
  it("are labelled as Google's own, counted, and Google's questions are asked in Connect's window", async () => {
    const { gateway, host, asked } = await gatewayWithGmail();
    const tools = (await host.listTools()).tools;
    const search = tools.find((t) => t.name.endsWith("search_threads"))!;
    expect(search.description).toBe("[Acme's Gmail: Google's own tool, passed through unchanged by Ringkeeper Connect] Search Gmail threads.");

    const found = await host.callTool({ name: search.name, arguments: { query: "from:anna" } });
    expect(textOf(found)).toContain("2 threads.");
    expect(gateway.connectionStatuses()[0]!.googleUsage).toMatchObject({ used: 10, limit: 5000, product: "Gmail", warn: false });

    const send = tools.find((t) => t.name.endsWith("send_message"))!;
    const sent = await host.callTool({ name: send.name, arguments: { to: "anna@acme.example" } });
    expect(asked).toEqual([{ clientName: "Acme", connectionName: "Gmail", message: "Send this email to anna@acme.example?" }]);
    expect(textOf(sent)).toContain("Sent.");
    expect(gateway.connectionStatuses()[0]!.googleUsage!.used).toBe(11);
  });

  it("a throttled call says which limit and when it resets, as a result, so the AI waits instead of retrying", async () => {
    const { gmail, host } = await gatewayWithGmail();
    const search = (await host.listTools()).tools.find((t) => t.name.endsWith("search_threads"))!;

    gmail.state.mode = "minute";
    const minute = (await host.callTool({ name: search.name, arguments: {} })) as CallToolResult;
    expect(minute.isError).toBeFalsy();
    expect(textOf(minute)).toMatch(/too many Gmail requests in the last minute for Acme's Google app .*Wait about a minute/);

    gmail.state.mode = "daily";
    const daily = (await host.callTool({ name: search.name, arguments: {} })) as CallToolResult;
    expect(daily.isError).toBeFalsy();
    expect(textOf(daily)).toMatch(/Gmail has reached its daily limit .*resets at midnight Pacific time, in .*Don't try again before then/);
  });
});

describe("Switch to Google's official connection", () => {
  /** A stand-in for Google's sign-in, as in builtin-tools.test.ts. */
  async function fakeSignIn() {
    let challenge = "";
    const server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const p = Object.fromEntries(new URLSearchParams(body));
        const ok = p.grant_type === "authorization_code" && createHash("sha256").update(p.code_verifier ?? "").digest("base64url") === challenge;
        res.writeHead(ok ? 200 : 400, { "content-type": "application/json" });
        res.end(JSON.stringify(ok ? { access_token: "access-1", refresh_token: "refresh-1", expires_in: 3599, token_type: "Bearer" } : { error: "invalid_grant" }));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    cleanups.push(() => new Promise<void>((r) => server.close(() => r())));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const app: RegisteredApp = { ...googleApp("google:agents", "a-id", "a-secret"), authorizationEndpoint: `${base}/auth`, tokenEndpoint: `${base}/token` };
    const opened: string[] = [];
    const browser = (url: string) => {
      opened.push(url);
      const u = new URL(url);
      challenge = u.searchParams.get("code_challenge") ?? "";
      const back = new URL(u.searchParams.get("redirect_uri")!);
      back.searchParams.set("code", "the-code");
      back.searchParams.set("state", u.searchParams.get("state")!);
      void fetch(back).then((r) => r.text());
    };
    return { app, opened, browser };
  }

  function setup(ownApps: Array<{ id: string; agent: boolean }>, apps: Record<string, RegisteredApp>, openExternal: (u: string) => void = () => {}) {
    const dir = tempDir();
    const secrets = new SecretStore(join(dir, "secrets.json"), cipher);
    const store = new ClientStore(join(dir, "clients.json"), secrets);
    const oauthStore = secretOAuthStore(secrets);
    const restarted: string[] = [];
    const actions = new CatalogActions({
      store,
      gateway: () => ({ applyConfig: () => {}, restartConnection: (_c: string, id: string) => restarted.push(id) }) as never,
      oauthStore,
      openExternal,
      showSignInLink: () => {},
      onChange: () => {},
      apps,
      ownApps: () => ownApps.map((a) => ({ id: a.id, vendor: "google", name: a.id === "google:agents" ? "Agency (AI tools)" : "Agency", agent: a.agent })),
    });
    return { store, actions, oauthStore, restarted };
  }
  const plain = googleApp("google:agency", "g-id", "g-secret");

  it("plans Google's own tools from what was ticked, keeping what isn't Workspace", () => {
    const names = Object.fromEntries(catalog.services.map((s) => [s.id, s.name]));
    expect(switchPlan("Google account", ["mail_read", "mail_trash", "docs_write", "youtube_read"], names)).toEqual({
      add: [
        { service: "google_gmail", name: "Gmail", access: ["mail_read", "mail_organize"] },
        { service: "google_drive", name: "Google Drive", access: ["drive_files"] },
        { service: "google_docs", name: "Google Docs", access: ["docs_write"] },
      ],
      keep: ["youtube_read"],
    });
    expect(switchPlan("Acme Google", ["calendar_read"], names).add[0]!.name).toBe("Acme Google: Google Calendar");
  });

  it("keeps the client, what the AI may do and the name, signs in through an app made for AI tools, and signs in once for all", async () => {
    const signIn = await fakeSignIn();
    const { store, actions, oauthStore, restarted } = setup(
      [
        { id: "google:agency", agent: false },
        { id: "google:agents", agent: true },
      ],
      { "google:agency": plain, "google:agents": signIn.app },
      signIn.browser,
    );
    const acme = store.addClient("Acme");
    const old = actions.add(acme.id, "google", "signin", {}, "Acme Google", ["mail_read", "mail_send", "sheets_write", "analytics_read"], "google:agency");

    const done = actions.switchToGoogleOwn(acme.id, old.connectionId);
    const conns = store.view(acme.id)!.connections;
    const made = done.connectionIds.map((id) => conns.find((c) => c.id === id)!);
    expect(made.map((c) => [c.name, c.kind === "remote" && c.url, c.oauthApp, c.scope])).toEqual([
      ["Acme Google: Gmail", "https://gmailmcp.googleapis.com/mcp/v1", "google:agents", `openid email ${G}gmail.readonly ${G}gmail.send`],
      ["Acme Google: Google Sheets", "https://sheetsmcp.googleapis.com/mcp/v1", "google:agents", `openid email ${G}spreadsheets`],
    ]);
    // Analytics isn't Workspace: it stays on the original, under its name, with the same app.
    const kept = conns.find((c) => c.id === old.connectionId)!;
    expect(done.kept).toBe(true);
    expect(kept).toMatchObject({ name: "Acme Google", oauthApp: "google:agency", scope: `openid email ${G}analytics.readonly` });
    expect(kept.fields.find((f) => f.name === ACCESS_SETTING)!.value).toBe("analytics_read");

    // One Google page for both, asking for everything they need; each keeps the sign-in.
    await actions.signInTogether(acme.id, done.connectionIds);
    expect(signIn.opened).toHaveLength(1);
    expect(new URL(signIn.opened[0]!).searchParams.get("scope")).toBe(`openid email ${G}gmail.readonly ${G}gmail.send ${G}spreadsheets`);
    for (const c of made) expect(oauthStore.load(oauthKey(acme.id, c.id))?.tokens?.refresh_token).toBe("refresh-1");
    expect(store.view(acme.id)!.connections.filter((c) => done.connectionIds.includes(c.id)).every((c) => c.signedIn)).toBe(true);
    expect(restarted).toEqual(expect.arrayContaining(done.connectionIds));
  });

  it("removes the original when everything moves, and needs a Google app made for AI tools", () => {
    const none = setup([{ id: "google:agency", agent: false }], { "google:agency": plain });
    const acme = none.store.addClient("Acme");
    const old = none.actions.add(acme.id, "google", "signin", {}, "Google account", ["mail_read"]);
    expect(() => none.actions.switchToGoogleOwn(acme.id, old.connectionId)).toThrow(GOOGLE_AGENT_APP_NEEDED);
    // Not offered in Add a tool either, until there's one.
    expect(none.actions.services().find((s) => s.id === "google_gmail")!.options[0]).toMatchObject({ unavailable: true });

    const ok = setup([{ id: "google:agents", agent: true }], { "google:agents": plain });
    const globex = ok.store.addClient("Globex");
    const before = ok.actions.add(globex.id, "google", "signin", {}, "Google account", ["mail_read", "calendar_read"], "google:agents");
    const done = ok.actions.switchToGoogleOwn(globex.id, before.connectionId);
    expect(done.kept).toBe(false);
    expect(ok.store.view(globex.id)!.connections.map((c) => c.name)).toEqual(["Gmail", "Google Calendar"]);
  });
});

describe("Ringkeeper Connect's own Workspace tools after Google's cutoff", () => {
  const ticked = new Set(["mail_read", "docs_write", "youtube_read", "ads_read"]);
  const env = (until?: string) => (until ? { [WORKSPACE_REST_SETTING]: until } : {});

  it("are offered only while this computer still has them, and never after January 31, 2027", () => {
    const until = new Date(WORKSPACE_REST_ENDS).toISOString();
    expect([...allowedAccess(ticked, env(until), at("2027-01-31T12:00:00Z"))]).toEqual(["mail_read", "docs_write", "youtube_read", "ads_read"]);
    // 11:59 pm on January 31 in California is still before; a minute past midnight isn't.
    expect([...allowedAccess(ticked, env(until), at("2027-02-01T07:59:00Z"))]).toContain("mail_read");
    expect([...allowedAccess(ticked, env(until), at("2027-02-01T08:01:00Z"))]).toEqual(["youtube_read", "ads_read"]);
    // A computer without the setting (a new one): Search Console, Analytics, YouTube and Ads only.
    expect([...allowedAccess(ticked, env(), at("2026-12-18T12:00:00Z"))]).toEqual(["youtube_read", "ads_read"]);
  });

  it("stay on for a computer that was set up before, and not for a new one; Add a tool then leaves them out", () => {
    const usedDir = tempDir();
    const used = new ClientStore(join(usedDir, "clients.json"), new SecretStore(join(usedDir, "secrets.json"), cipher));
    const acme = used.addClient("Acme");
    used.addConnection(acme.id, { kind: "local", name: "Google account", command: "ringkeeper-tools", args: ["google"], fields: [{ name: ACCESS_SETTING, value: "mail_read", secret: false }] });
    used.settleGoogleWorkspaceRest();
    expect(used.settings.googleWorkspaceRest).toBe(true);
    const env = used.toGatewayConfig().clients[0]!.connections[0]! as { env?: Record<string, string> };
    expect(env.env?.[WORKSPACE_REST_SETTING]).toBe("2027-02-01T08:00:00.000Z");
    // Decided once: later starts don't change it.
    used.updateSettings({ googleWorkspaceRest: false });
    used.settleGoogleWorkspaceRest();
    expect(used.settings.googleWorkspaceRest).toBe(false);
    expect((used.toGatewayConfig().clients[0]!.connections[0]! as { env?: Record<string, string> }).env?.[WORKSPACE_REST_SETTING]).toBeUndefined();

    const freshDir = tempDir();
    const fresh = new ClientStore(join(freshDir, "clients.json"), new SecretStore(join(freshDir, "secrets.json"), cipher));
    fresh.settleGoogleWorkspaceRest();
    expect(fresh.settings.googleWorkspaceRest).toBe(false);
    const actions = new CatalogActions({ store: fresh, gateway: () => ({}) as never, oauthStore: secretOAuthStore(new SecretStore(join(freshDir, "s2.json"), cipher)), openExternal: () => {}, showSignInLink: () => {}, onChange: () => {} });
    const google = actions.services().find((s) => s.id === "google")!;
    const ids = google.options[0]!.access!.map((a) => a.id);
    expect(ids).not.toContain("mail_read");
    expect(ids).toContain("search_console_read");
    expect(google.options[0]!.access!.some((a) => a.default)).toBe(true);
    expect(google.description).toMatch(/^Search Console, Analytics, YouTube and Google Ads/);
  });
});

describe("keeping nothing past 30 days", () => {
  it("trims the log to its last 30 days, dropping lines with no readable time", async () => {
    const { pruneLog, LOG_KEEP_MS } = await import("../packages/gateway/src/log.js");
    const file = join(tempDir(), "gateway.log");
    const now = at("2027-01-31T12:00:00Z");
    const line = (iso: string, ev: string) => JSON.stringify({ t: iso, ev, text: "Couldn't open 'Q4 budget.xlsx'" });
    fs.writeFileSync(file, [line("2026-12-01T00:00:00Z", "old"), "not a line", line("2027-01-01T13:00:00Z", "recent"), line("2027-01-31T11:00:00Z", "today")].join("\n") + "\n");
    expect(LOG_KEEP_MS).toBe(30 * 24 * 3600_000);
    expect(pruneLog(file, LOG_KEEP_MS, now)).toBe(2);
    expect(fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => (JSON.parse(l) as { ev: string }).ev)).toEqual(["recent", "today"]);
    // Nothing more to drop: the file is left as it is.
    expect(pruneLog(file, LOG_KEEP_MS, now)).toBe(0);
    expect(pruneLog(join(tempDir(), "missing.log"), LOG_KEEP_MS, now)).toBe(0);
  });
});
