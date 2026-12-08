// Which client a call runs for: the client it names, or the active client when it names none.
// Naming another client runs that client's tools, with that client's rules, without switching.
import fs from "node:fs";
import net from "node:net";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ToolListChangedNotificationSchema, type CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { Gateway, type GatewayTimings } from "../packages/gateway/src/gateway.js";
import type { ClientConfig, GatewayConfig } from "../packages/gateway/src/config.js";
import type { Activity, ClientGuard } from "../packages/gateway/src/guard.js";
import { START_TIMEOUT_MS, type ApprovalRequest } from "../packages/gateway/src/upstream.js";
import { chooseClient, resultLabel } from "../packages/gateway/src/which-client.js";
import { mcpUrl, newToken } from "../packages/gateway/src/runtime.js";
import { ClientStore } from "../packages/gateway/src/store/client-store.js";
import { SecretStore, type Cipher } from "../packages/gateway/src/store/secrets.js";
import { tmpdir } from "node:os";

const cipher: Cipher = {
  isAvailable: () => true,
  encrypt: (s) => Buffer.from(Buffer.from(s, "utf8").map((b) => b ^ 0x5a)),
  decrypt: (b) => Buffer.from(b.map((x) => x ^ 0x5a)).toString("utf8"),
};

const fixture = join(resolve("dist"), "fixture-server.mjs");
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

const acme: ClientConfig = { id: "acme", name: "Acme", connections: [] };
const globex: ClientConfig = { id: "globex", name: "Globex", connections: [] };
const initech: ClientConfig = { id: "initech", name: "Initech", connections: [], switchFirst: true };
const cfg = (clients: ClientConfig[], archived: string[] = []): GatewayConfig => ({ clients, archivedClients: archived, options: { requireClientArg: false } });

describe("choosing the client a call runs for", () => {
  const config = cfg([acme, globex, initech], ["Umbrella"]);

  it("runs for the active client when the call names none", () => {
    for (const named of [undefined, "", "  ", 42]) {
      expect(chooseClient(config, "acme", named)).toMatchObject({ ok: true, client: { id: "acme" }, notActive: false });
    }
  });

  it("runs for the active client when the call names it, by name or id, in any case", () => {
    for (const named of ["Acme", "acme", " ACME "]) {
      expect(chooseClient(config, "acme", named)).toMatchObject({ ok: true, client: { id: "acme" }, notActive: false });
    }
  });

  it("runs for another client the call names, without switching, and says it isn't the active one", () => {
    const choice = chooseClient(config, "acme", "globex");
    expect(choice).toMatchObject({ ok: true, client: { id: "globex" }, notActive: true, active: { id: "acme" } });
  });

  it("refuses a client that doesn't exist, and lists the ones that do", () => {
    const choice = chooseClient(config, "acme", "Hooli");
    expect(choice).toMatchObject({ ok: false, reason: "unknown" });
    expect(!choice.ok && choice.message).toBe(`There's no client called "Hooli" in Ringkeeper Connect, so nothing was run. The clients are: Acme, Globex, Initech.`);
  });

  it("refuses an archived client, and says how to bring it back", () => {
    const choice = chooseClient(config, "acme", "umbrella");
    expect(choice).toMatchObject({ ok: false, reason: "archived" });
    expect(!choice.ok && choice.message).toMatch(/^Umbrella is archived in Ringkeeper Connect, so nothing was run\..*Bring back/);
  });

  it("refuses a client that must be switched to first, unless it's the active client", () => {
    const choice = chooseClient(config, "acme", "Initech");
    expect(choice).toMatchObject({ ok: false, reason: "switch_first", client: { id: "initech" } });
    expect(!choice.ok && choice.message).toMatch(/Initech is set so AI apps must switch to it.*the active client is Acme\. Nothing was run\./);
    expect(chooseClient(config, "initech", "Initech")).toMatchObject({ ok: true, client: { id: "initech" }, notActive: false });
    expect(chooseClient(config, "initech", undefined)).toMatchObject({ ok: true, client: { id: "initech" } });
  });

  it("refuses when there are no clients", () => {
    expect(chooseClient(cfg([]), null, undefined)).toMatchObject({ ok: false, reason: "no_clients" });
    expect(chooseClient(cfg([]), null, "Acme")).toMatchObject({ ok: false, reason: "no_clients" });
  });

  it("labels a result, with a note when it ran for a client that isn't the active one", () => {
    expect(resultLabel(acme, "n8n", false, acme)).toBe("[Client: Acme · n8n]");
    expect(resultLabel(globex, "n8n", true, acme)).toBe("[Client: Globex · n8n]\nRan for Globex; the active client is Acme.");
  });
});

describe("the setting, in the store", () => {
  it("is on for every client to begin with, carried by copies, and turned off per client", () => {
    const dir = fs.mkdtempSync(join(tmpdir(), "rk-choice-"));
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    const store = new ClientStore(join(dir, "clients.json"), new SecretStore(join(dir, "secrets.json"), cipher));
    const a = store.addClient("Acme");
    const b = store.addClient("Globex");
    expect(store.view(a.id)!.useWithoutSwitching).toBe(true);
    expect(store.toGatewayConfig().clients.every((c) => !c.switchFirst)).toBe(true);

    store.setClientUseWithoutSwitching(b.id, false);
    expect(store.view(b.id)!.useWithoutSwitching).toBe(false);
    expect(store.toGatewayConfig().clients.find((c) => c.id === b.id)!.switchFirst).toBe(true);
    expect(store.addClient("Globex West", b.id).useWithoutSwitching).toBe(false);

    const copy = store.exportCopy();
    expect(copy.clients.find((c) => c.name === "Globex")!.switchFirst).toBe(true);
    expect(copy.clients.find((c) => c.name === "Acme")!.switchFirst).toBeUndefined();

    store.setClientArchived(b.id, true);
    expect(store.toGatewayConfig().archivedClients).toEqual(["Globex"]);
    store.setClientUseWithoutSwitching(b.id, true);
    expect(store.view(b.id)!.useWithoutSwitching).toBe(true);
  });
});

// ---------- in the gateway ----------

async function freePort(): Promise<number> {
  return new Promise((res) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => res(p));
    });
  });
}

const crm = (account: string, extra: string[] = []) => ({ id: "crm", name: "CRM", command: process.execPath, args: [fixture, "--service", "crm", "--account", account, ...extra] });
const withCrm = (id: string, name: string, more: Partial<ClientConfig> = {}, extra: string[] = []): ClientConfig => ({ id, name, connections: [crm(name, extra)], ...more });

async function start(clients: ClientConfig[], opts: { answer?: (q: ApprovalRequest) => boolean; timings?: Partial<GatewayTimings>; host?: string; requireClientArg?: boolean; startTimeoutMs?: number } = {}) {
  const token = newToken();
  const asked: ApprovalRequest[] = [];
  const activity: Activity[] = [];
  const events: Array<Record<string, unknown>> = [];
  const gateway = new Gateway({
    config: { clients: structuredClone(clients), archivedClients: ["Umbrella"], options: { requireClientArg: opts.requireClientArg ?? false } },
    activeClientId: clients[0]!.id,
    token,
    port: await freePort(),
    onActivity: (a) => activity.push(a),
    log: (e) => events.push(e),
    ...(opts.timings ? { timings: opts.timings } : {}),
    upstreamEnv: {
      ...(opts.answer
        ? {
            approve: async (q: ApprovalRequest) => {
              asked.push(q);
              return opts.answer!(q);
            },
          }
        : {}),
      ...(opts.startTimeoutMs ? { startTimeoutMs: opts.startTimeoutMs } : {}),
    },
  });
  await gateway.start();
  cleanups.push(() => gateway.stop());
  const mcp = new Client({ name: opts.host ?? "claude-ai", version: "1" });
  await mcp.connect(new StreamableHTTPClientTransport(new URL(mcpUrl(gateway.port)), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  cleanups.push(() => mcp.close());
  let listChanged = 0;
  mcp.setNotificationHandler(ToolListChangedNotificationSchema, async () => {
    listChanged++;
  });
  const call = async (client: string | undefined, tool: string, args: Record<string, unknown> = {}) =>
    (await mcp.callTool({ name: "ringkeeper_call_tool", arguments: { ...(client ? { client } : {}), tool, arguments: args } })) as CallToolResult;
  return { gateway, mcp, call, asked, activity, events, listChanged: () => listChanged };
}

const text = (r: CallToolResult) => (r.content ?? []).map((c) => (c.type === "text" ? c.text : "")).join("\n");
const statusOf = (g: Gateway, client: string) => g.connectionStatuses().find((s) => s.clientId === client && s.connectionId === "crm")?.status;

describe("calls that name a client, in the gateway", () => {
  it("run that client's own tool, leave the active client alone, and don't tell other chats anything changed", async () => {
    const t = await start([withCrm("acme", "Acme"), withCrm("globex", "Globex")]);
    expect(statusOf(t.gateway, "globex")).toBe("idle");
    const r = await t.call("Globex", "crm__find_contacts");
    expect(r.isError).toBeFalsy();
    expect(text(r)).toContain("Ran for Globex; the active client is Acme.");
    expect(text(r)).toContain("Globex contact");
    expect(text(r)).not.toContain("Acme contact");
    expect(t.gateway.activeClient?.id).toBe("acme");
    expect(statusOf(t.gateway, "globex")).toBe("ready");
    expect(t.listChanged()).toBe(0);
    // Not naming one still means the active client.
    expect(text(await t.call(undefined, "crm__find_contacts"))).toContain("Acme contact");
  });

  it("follow the named client's rules, not the active client's: look only", async () => {
    const t = await start([withCrm("acme", "Acme", { guard: "free" }), withCrm("globex", "Globex", { guard: "look_only" })]);
    const r = await t.call("Globex", "crm__update_contact", { id: "g-1" });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/Globex is set to "Look only"/);
    expect(text(await t.call(undefined, "crm__update_contact", { id: "a-1" }))).toContain("updated a-1 for Acme");
    expect(t.activity.map((a) => [a.clientId, a.tool, a.outcome, a.notActive])).toEqual([
      ["globex", "update_contact", "look_only", true],
      ["acme", "update_contact", "ran", undefined],
    ]);
  });

  it("follow the named client's rules, not the active client's: ask before deleting", async () => {
    const guards: Record<string, ClientGuard> = { acme: "free", globex: "ask_delete" };
    const t = await start([withCrm("acme", "Acme", { guard: guards.acme }), withCrm("globex", "Globex", { guard: guards.globex })], { answer: () => false });
    const r = await t.call("Globex", "crm__delete_contact", { id: "g-1" });
    expect(r.isError).toBe(true);
    expect(t.asked.map((q) => q.clientName)).toEqual(["Globex"]);
    expect(text(r)).toMatch(/didn't allow crm__delete_contact for Globex/);
    // Acme works freely, so its own deletion isn't asked about.
    expect(text(await t.call("Acme", "crm__delete_contact", { id: "a-1" }))).toContain("deleted a-1 for Acme");
    expect(t.asked).toHaveLength(1);
  });

  it("follow the named client's chosen actions", async () => {
    const globexReadOnly: ClientConfig = { id: "globex", name: "Globex", connections: [{ ...crm("Globex"), actions: ["find_contacts"] }] };
    const t = await start([withCrm("acme", "Acme"), globexReadOnly]);
    const r = await t.call("Globex", "crm__update_contact", { id: "g-1" });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/isn't one of the actions chosen for Globex's CRM/);
    expect(text(await t.call("Globex", "find_contacts"))).toContain("Globex contact");
  });

  it("refuse an unknown or archived client, and a client that must be switched to first, running nothing", async () => {
    const t = await start([withCrm("acme", "Acme"), withCrm("initech", "Initech", { switchFirst: true })]);
    const unknown = await t.call("Hooli", "crm__find_contacts");
    const archived = await t.call("Umbrella", "crm__find_contacts");
    const first = await t.call("Initech", "crm__find_contacts");
    for (const r of [unknown, archived, first]) {
      expect(r.isError).toBe(true);
      expect(text(r)).not.toContain("contact\"");
    }
    expect(text(unknown)).toContain(`There's no client called "Hooli"`);
    expect(text(archived)).toContain("Umbrella is archived");
    expect(text(first)).toContain("Initech is set so AI apps must switch to it");
    expect(statusOf(t.gateway, "initech")).toBe("idle");
    expect(t.activity.map((a) => [a.clientId, a.outcome])).toEqual([["initech", "switch_first"]]);
    // Once it's the active client, it runs.
    t.gateway.setActiveClient("Initech");
    expect(text(await t.call("Initech", "crm__find_contacts"))).toContain("Initech contact");
  });

  it("search finds the named client's tools without switching", async () => {
    const t = await start([withCrm("acme", "Acme"), withCrm("globex", "Globex")]);
    const r = (await t.mcp.callTool({ name: "ringkeeper_search_tools", arguments: { client: "Globex", query: "contacts" } })) as CallToolResult;
    expect(text(r)).toContain("Tools for Globex (not the active client; the active client is Acme)");
    expect(text(r)).toContain("crm__find_contacts");
    expect(r._meta?.["ringkeeper/client"]).toBe("globex");
    expect(t.gateway.activeClient?.id).toBe("acme");
    const archived = (await t.mcp.callTool({ name: "ringkeeper_search_tools", arguments: { client: "Umbrella" } })) as CallToolResult;
    expect(archived.isError).toBe(true);
  });

  it("a tool listed directly runs for the client its ringkeeper_client names, when that client has the same tool", async () => {
    const t = await start([withCrm("acme", "Acme"), withCrm("globex", "Globex")], { host: "claude-code", requireClientArg: true });
    const names = (await t.mcp.listTools()).tools.map((x) => x.name);
    expect(names).toEqual(expect.arrayContaining(["crm__find_contacts", "ringkeeper_search_tools", "ringkeeper_call_tool"]));
    const r = (await t.mcp.callTool({ name: "crm__find_contacts", arguments: { ringkeeper_client: "Globex" } })) as CallToolResult;
    expect(text(r)).toContain("Ran for Globex; the active client is Acme.");
    expect(text(r)).toContain("Globex contact");
    const missing = (await t.mcp.callTool({ name: "crm__find_contacts", arguments: {} })) as CallToolResult;
    expect(missing.isError).toBe(true);
  });
});

describe("starting another client's tools", () => {
  it("waits for a tool that takes a while to start, rather than failing", async () => {
    const t = await start([withCrm("acme", "Acme"), withCrm("globex", "Globex", {}, ["--start-delay", "1500"])], { timings: { startWaitMs: 10_000 } });
    const r = await t.call("Globex", "crm__find_contacts");
    expect(r.isError).toBeFalsy();
    expect(text(r)).toContain("Globex contact");
  });

  it("gives a slow tool minutes to start, not the usual 60 seconds, and says so plainly when it's too slow", async () => {
    // Twilio has taken close to 2 minutes to start the first time.
    expect(START_TIMEOUT_MS).toBeGreaterThanOrEqual(240_000);
    const t = await start([withCrm("acme", "Acme"), withCrm("globex", "Globex", {}, ["--start-delay", "3000"])], { timings: { startWaitMs: 10_000 }, startTimeoutMs: 500 });
    const r = await t.call("Globex", "crm__find_contacts");
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("CRM for Globex took too long to start. It will try again the next time it's needed");
  });

  it("says plainly when a tool is still starting after the wait, and runs nothing", async () => {
    const t = await start([withCrm("acme", "Acme"), withCrm("globex", "Globex", {}, ["--start-delay", "3000"])], { timings: { startWaitMs: 300 } });
    const r = await t.call("Globex", "crm__find_contacts");
    expect(r.isError).toBe(true);
    expect(text(r)).toBe("CRM for Globex is still starting (the first start can take a few minutes while it downloads what it needs). Nothing was run. Try the same call again in a minute.");
    // It carries on starting, so the next call works.
    for (let i = 0; i < 60 && statusOf(t.gateway, "globex") !== "ready"; i++) await new Promise((res) => setTimeout(res, 100));
    expect(text(await t.call("Globex", "crm__find_contacts"))).toContain("Globex contact");
  });

  it("waits longer for Claude Code, which waits minutes for a call", async () => {
    const t = await start([withCrm("acme", "Acme"), withCrm("globex", "Globex", {}, ["--start-delay", "1500"])], { timings: { startWaitMs: 300, startWaitLongMs: 10_000 }, host: "claude-code" });
    const r = await t.call("Globex", "crm__find_contacts");
    expect(r.isError).toBeFalsy();
    expect(text(r)).toContain("Globex contact");
  });

  it("keeps other clients' programs under the limit, stopping the one used longest ago, never the active client's", async () => {
    const t = await start([withCrm("acme", "Acme"), withCrm("globex", "Globex"), withCrm("initech", "Initech")], { timings: { maxOtherPrograms: 1 } });
    await t.call("Globex", "crm__find_contacts");
    expect(statusOf(t.gateway, "globex")).toBe("ready");
    await t.call("Initech", "crm__find_contacts");
    for (let i = 0; i < 50 && statusOf(t.gateway, "globex") !== "idle"; i++) await new Promise((res) => setTimeout(res, 100));
    expect(statusOf(t.gateway, "globex")).toBe("idle");
    expect(statusOf(t.gateway, "initech")).toBe("ready");
    expect(statusOf(t.gateway, "acme")).toBe("ready");
    expect(t.events.some((e) => e.ev === "upstream_cap" && e.client === "globex")).toBe(true);
    // It starts again when it's needed.
    expect(text(await t.call("Globex", "crm__find_contacts"))).toContain("Globex contact");
  });
});
