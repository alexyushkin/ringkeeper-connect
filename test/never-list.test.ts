// "Never run these": per connection, tools that never run in any guard mode, whatever the board
// or the person approves. Checked before anything is started, asked or sent. The list is kept in
// clients.json and in an encrypted copy next to the keys; the copy wins. Made-up clients only.
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { Gateway } from "../packages/gateway/src/gateway.js";
import type { ClientConfig, GatewayConfig } from "../packages/gateway/src/config.js";
import { CLIENT_GUARDS, type Activity, type ClientGuard } from "../packages/gateway/src/guard.js";
import { cleanNeverList, neverEntryProblem, onNeverList } from "../packages/gateway/src/never.js";
import { mcpUrl, newToken } from "../packages/gateway/src/runtime.js";
import { ClientStore, RULES_KEY, StoreError, type ConnectionInput } from "../packages/gateway/src/store/client-store.js";
import { SecretStorageUnavailableError, SecretStore, type Cipher } from "../packages/gateway/src/store/secrets.js";
import type { ApprovalRequest } from "../packages/gateway/src/upstream.js";
import { needsAttention } from "../apps/desktop/src/renderer/client-list.js";
import { ActivityLog } from "../apps/desktop/src/main/activity.js";
import { looksDestructive, neverNote, outsideNote, suggestsDestructive } from "../apps/desktop/src/renderer/never-text.js";
// @ts-expect-error: a plain .mjs build script, no types.
import { RELEASE_ESBUILD } from "../scripts/release-build.mjs";

const fixture = join(resolve("dist"), "fixture-server.mjs");
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

function tempDir(): string {
  const d = fs.mkdtempSync(join(tmpdir(), "rk-never-"));
  cleanups.push(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
}

async function freePort(): Promise<number> {
  return new Promise((res) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => res(p));
    });
  });
}

const text = (r: CallToolResult) => (r.content ?? []).map((x) => (x.type === "text" ? x.text : "")).join("\n");

describe("what a never list matches", () => {
  it("matches exact names and one-* patterns, ignoring capitals, without over-matching", () => {
    expect(onNeverList(["delete_project"], "delete_project")).toBe(true);
    expect(onNeverList(["delete_project"], "Delete_Project")).toBe(true);
    expect(onNeverList(["delete_project"], "delete_projects")).toBe(false);
    expect(onNeverList(["delete_*"], "delete_record")).toBe(true);
    expect(onNeverList(["delete_*"], "undelete_record")).toBe(false);
    expect(onNeverList(["delete_*"], "delete_")).toBe(true);
    expect(onNeverList(["*_drop"], "table_drop")).toBe(true);
    expect(onNeverList(["*_drop"], "table_drop_preview")).toBe(false);
    expect(onNeverList(["db_*_all"], "db_purge_all")).toBe(true);
    // "a*a" needs two a's, not one shared one.
    expect(onNeverList(["a*a"], "a")).toBe(false);
    expect(onNeverList([], "delete_record")).toBe(false);
    expect(onNeverList(undefined, "delete_record")).toBe(false);
  });

  it("keeps the names as the app shows them: no prefix, each once, and refuses what can't be a tool name", () => {
    expect(cleanNeverList([" orders__delete_* ", "DELETE_*", "drop_table", ""], "orders")).toEqual(["delete_*", "drop_table"]);
    expect(() => cleanNeverList(["*"])).toThrow(/turn this tool off/);
    expect(() => cleanNeverList(["delete_*_*"])).toThrow(/more than one \*/);
    expect(() => cleanNeverList(["delete project"])).toThrow(/space/);
    expect(neverEntryProblem("x".repeat(201))).toMatch(/too long/);
    expect(neverEntryProblem("purge_*")).toBeNull();
  });
});

describe("blocking a call on the never list", () => {
  /** A fake board that allows everything: an exact, standing grant for any write. */
  async function allowingBoard() {
    const checks: string[] = [];
    const server = http.createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        checks.push(req.url ?? "");
        res.writeHead(200, { "Content-Type": "application/json" });
        const action = (() => {
          try {
            return String(JSON.parse(raw).action);
          } catch {
            return "";
          }
        })();
        res.end(JSON.stringify(req.url?.startsWith("/grants/checks/") ? { recorded: true } : { allowed: true, check_id: "chk_0123456789abcdef", grant_id: 7, environment: "production", message: `Allowed: ${action}.` }));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    cleanups.push(() => new Promise<void>((r) => server.close(() => r())));
    server.unref();
    return { url: `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`, checks };
  }

  function crm(id: string, account: string, log: string, never?: string[]) {
    return { id, uid: `cn_${id.padEnd(16, "0").slice(0, 16)}`, name: id === "orders" ? "Orders" : "CRM", command: process.execPath, args: [fixture, "--service", "crm", "--account", account, "--calls-log", log], ...(never ? { never } : {}) };
  }

  async function start(guard: ClientGuard, opts: { never?: string[]; second?: boolean } = {}) {
    const dir = tempDir();
    const log = join(dir, "calls.log");
    const board = await allowingBoard();
    const acme: ClientConfig = {
      id: "acme",
      uid: "cl_acme000000000000",
      name: "Acme",
      guard,
      connections: [crm("orders", "Acme", log, opts.never ?? ["delete_contact", "find_*"]), ...(opts.second ? [crm("crm", "Acme", log)] : [])],
    };
    const globex: ClientConfig = { id: "globex", uid: "cl_globex0000000000", name: "Globex", guard, connections: [crm("orders", "Globex", log, ["delete_*"]), crm("crm", "Globex", log)] };
    const config: GatewayConfig = { clients: [acme, globex], options: { requireClientArg: false }, board: { url: board.url, key: `rkb_${"cd".repeat(24)}` } };
    const token = newToken();
    const activity: Activity[] = [];
    const asked: ApprovalRequest[] = [];
    const gateway = new Gateway({
      config,
      activeClientId: "acme",
      token,
      port: await freePort(),
      onActivity: (a) => activity.push(a),
      // The person would allow anything that's asked.
      upstreamEnv: { approve: async (q) => (asked.push(q), true) },
    });
    await gateway.start();
    cleanups.push(() => gateway.stop());
    const c = new Client({ name: "cursor-vscode", version: "1" });
    await c.connect(new StreamableHTTPClientTransport(new URL(mcpUrl(gateway.port)), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
    cleanups.push(() => c.close());
    const call = async (tool: string, args: Record<string, unknown> = {}) => (await c.callTool({ name: tool, arguments: args })) as CallToolResult;
    const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter(Boolean) : []);
    return { gateway, config, call, calls, activity, asked, board };
  }

  for (const guard of CLIENT_GUARDS) {
    it(`blocks it when the client is set to ${guard}, reads included, and nothing reaches the tool, the board or the person`, async () => {
      const t = await start(guard);
      const del = await t.call("orders__delete_contact", { id: "c-1" });
      expect(del.isError).toBeFalsy();
      expect(text(del)).toContain(
        "Blocked: delete_contact is on the never list for Orders (production). Nothing ran. Only you can change that list, in Ringkeeper Connect on your computer.",
      );
      // A read on the list is blocked too, and through ringkeeper_call_tool with a bare name.
      const read = await t.call("ringkeeper_call_tool", { tool: "find_contacts", arguments: {}, purpose: "look", approval_scope: "until_revoked" });
      expect(read.isError).toBeFalsy();
      expect(text(read)).toContain("Blocked: find_contacts is on the never list for Orders (production).");
      expect(t.calls()).toEqual([]);
      expect(t.board.checks).toEqual([]);
      expect(t.asked).toEqual([]);
      expect(t.activity.map((a) => [a.tool, a.outcome, a.connectionName])).toEqual([
        ["delete_contact", "never_list", "Orders"],
        ["find_contacts", "never_list", "Orders"],
      ]);
      // A tool that isn't on the list still runs as the client allows.
      if (guard !== "look_only") expect(text(await t.call("orders__update_contact", { id: "c-2" }))).toContain("updated c-2 for Acme");
    });
  }

  it("blocks a bare name on any of the client's connections before starting or listing anything", async () => {
    const t = await start("free");
    // Globex isn't the active client, so its connections haven't started.
    const res = await t.call("ringkeeper_call_tool", { tool: "delete_project", arguments: {}, client: "Globex" });
    expect(text(res)).toContain("Blocked: delete_project is on the never list for Orders (production).");
    const globex = t.gateway.connectionStatuses().filter((s) => s.clientId === "globex");
    expect(globex.map((s) => s.status)).toEqual(["idle", "idle"]);
    expect(globex.every((s) => s.tools === 0)).toBe(true);
    expect(t.calls()).toEqual([]);
    expect(t.activity[0]).toMatchObject({ clientId: "globex", connectionId: "orders", tool: "delete_project", outcome: "never_list", notActive: true });
  });

  it("blocks a bare name even when another connection of the client has the same tool off the list", async () => {
    const t = await start("free", { second: true });
    expect(text(await t.call("ringkeeper_call_tool", { tool: "delete_contact", arguments: { id: "c-1" } }))).toContain("never list for Orders");
    // Named with the other connection's prefix, it's that connection's own list that counts.
    expect(text(await t.call("crm__delete_contact", { id: "c-1" }))).toContain("deleted c-1 for Acme");
    expect(t.calls()).toEqual(["delete_contact"]);
  });

  it("takes a change to the list on the next call, without a restart", async () => {
    const t = await start("free", { never: [] });
    expect(text(await t.call("orders__update_contact", { id: "c-1" }))).toContain("updated c-1");
    const before = t.gateway.connectionStatuses().find((s) => s.clientId === "acme" && s.connectionId === "orders")!;
    const withList = structuredClone(t.config);
    withList.clients[0]!.connections[0]!.never = ["update_*"];
    t.gateway.applyConfig(withList);
    expect(text(await t.call("orders__update_contact", { id: "c-2" }))).toContain("Blocked: update_contact is on the never list");
    const after = t.gateway.connectionStatuses().find((s) => s.clientId === "acme" && s.connectionId === "orders")!;
    expect(after.status).toBe(before.status);
    const cleared = structuredClone(withList);
    delete cleared.clients[0]!.connections[0]!.never;
    t.gateway.applyConfig(cleared);
    expect(text(await t.call("orders__update_contact", { id: "c-3" }))).toContain("updated c-3");
    expect(t.calls()).toEqual(["update_contact", "update_contact"]);
  });

  it("changes nothing for a client without a list", async () => {
    const t = await start("free", { never: [] });
    expect(text(await t.call("orders__delete_contact", { id: "c-1" }))).toContain("deleted c-1 for Acme");
    expect(t.activity.map((a) => a.outcome)).toEqual(["ran"]);
  });
});

// ---------- keeping the list ----------

function fakeCipher(available = true): Cipher {
  return {
    isAvailable: () => available,
    encrypt: (s) => Buffer.from(Buffer.from(s, "utf8").map((b) => b ^ 0x5a)),
    decrypt: (b) => Buffer.from(b.map((x) => x ^ 0x5a)).toString("utf8"),
  };
}

const remote = (name: string): ConnectionInput => ({ kind: "remote", name, url: "https://orders.example.com/mcp", fields: [] });

function storeIn(dir = tempDir(), cipher = fakeCipher()) {
  const clientsPath = join(dir, "clients.json");
  const secretsPath = join(dir, "secrets.json");
  const open = () => new ClientStore(clientsPath, new SecretStore(secretsPath, cipher));
  const editFile = (change: (f: any) => void) => {
    const f = JSON.parse(fs.readFileSync(clientsPath, "utf8"));
    change(f);
    fs.writeFileSync(clientsPath, JSON.stringify(f, null, 2));
  };
  return { dir, clientsPath, secretsPath, open, editFile };
}

function withOrders(s: ClientStore) {
  s.addClient("Acme");
  const conn = s.addConnection("acme", remote("Orders"));
  return conn.id;
}

describe("keeping the never list", () => {
  it("saves it on the connection, without the prefix, and the gateway gets it", () => {
    const { open } = storeIn();
    const s = open();
    const id = withOrders(s);
    s.setConnectionNever("acme", id, ["orders__delete_project", "drop_*"]);
    expect(s.view("acme")!.connections[0]!.never).toEqual(["delete_project", "drop_*"]);
    expect(s.toGatewayConfig().clients[0]!.connections[0]!.never).toEqual(["delete_project", "drop_*"]);
    expect(() => s.setConnectionNever("acme", id, ["delete_*_*"])).toThrow(StoreError);
    s.setConnectionNever("acme", id, []);
    expect(s.view("acme")!.connections[0]!.never).toBeUndefined();
    expect(s.toGatewayConfig().clients[0]!.connections[0]!.never).toBeUndefined();
  });

  it("survives renaming the connection and the client, and editing the connection", () => {
    const { open } = storeIn();
    const s = open();
    const id = withOrders(s);
    s.setConnectionNever("acme", id, ["delete_project"]);
    s.updateConnection("acme", id, { kind: "remote", name: "Orders (production)", url: "https://orders2.example.com/mcp", fields: [] });
    s.renameClient("acme", "Acme Corp");
    const again = open();
    expect(again.view("acme")!.connections[0]).toMatchObject({ name: "Orders (production)", never: ["delete_project"] });
    expect(again.view("acme")!.connections[0]!.changedOutside).toBeUndefined();
  });

  it("gives a copy its own list: changing one never changes the other", () => {
    const { open } = storeIn();
    const s = open();
    const id = withOrders(s);
    s.setConnectionNever("acme", id, ["delete_project"]);
    s.addClient("Globex", "acme");
    const copyId = s.view("globex")!.connections[0]!.id;
    expect(s.view("globex")!.connections[0]!.never).toEqual(["delete_project"]);
    s.setConnectionNever("globex", copyId, ["delete_project", "purge_*"]);
    expect(s.view("acme")!.connections[0]!.never).toEqual(["delete_project"]);
    s.setConnectionNever("acme", id, []);
    expect(s.view("globex")!.connections[0]!.never).toEqual(["delete_project", "purge_*"]);
    // Copied to one more client, and moved: the list goes along, as its own.
    s.addClient("Initech");
    const cloned = s.cloneConnection("globex", copyId, "initech", {});
    expect(cloned.never).toEqual(["delete_project", "purge_*"]);
    expect(open().view("initech")!.connections[0]!.never).toEqual(["delete_project", "purge_*"]);
  });

  it("goes along in a copy for another computer, where the tool gets a new board id", () => {
    const { open } = storeIn();
    const s = open();
    const id = withOrders(s);
    s.setConnectionNever("acme", id, ["delete_project"]);
    const payload = s.exportCopy();
    expect(payload.clients[0]!.connections[0]!.never).toEqual(["delete_project"]);
    const other = storeIn().open();
    other.importCopy(JSON.parse(JSON.stringify(payload)), { clients: ["Acme"], everyClient: false });
    expect(other.view("acme")!.connections[0]!.never).toEqual(["delete_project"]);
    expect(other.toGatewayConfig().clients[0]!.connections[0]!.uid).not.toBe(s.toGatewayConfig().clients[0]!.connections[0]!.uid);
  });

  it("changes nothing for a clients file from before never lists", () => {
    const t = storeIn();
    const old = {
      version: 1,
      activeClientId: "acme",
      clients: [{ id: "acme", uid: "cl_0011223344556677", name: "Acme", guard: "free", connections: [{ kind: "remote", id: "orders", uid: "cn_0011223344556677", name: "Orders", url: "https://orders.example.com/mcp", headers: {} }] }],
      settings: { requireClientArg: true, dynamicHosts: [], setupDone: true, startAtLogin: true, bringInOffered: true, pendingTools: [] },
    };
    fs.writeFileSync(t.clientsPath, JSON.stringify(old));
    const s = t.open();
    const conn = s.view("acme")!.connections[0]!;
    expect(conn.never).toBeUndefined();
    expect(conn.changedOutside).toBeUndefined();
    expect(conn.off).toBeUndefined();
    expect(s.view("acme")!.guard).toBe("free");
    expect(s.restoreBackup).toBeUndefined();
    // The encrypted copy is made from it on this first start, and the next start agrees with it.
    expect(new SecretStore(t.secretsPath, fakeCipher()).has(RULES_KEY)).toBe(true);
    expect(t.open().view("acme")!.connections[0]!.changedOutside).toBeUndefined();
  });

  it("needs the computer's secure storage to change the list", () => {
    const t = storeIn();
    const s = t.open();
    const id = withOrders(s);
    const locked = new ClientStore(t.clientsPath, new SecretStore(t.secretsPath, fakeCipher(false)));
    expect(() => locked.setConnectionNever("acme", id, ["delete_project"])).toThrow(SecretStorageUnavailableError);
    expect(() => locked.setClientGuard("acme", "free")).toThrow(SecretStorageUnavailableError);
  });
});

describe("a clients file changed outside Ringkeeper Connect", () => {
  it("puts back the never list, the guard and the environment from the encrypted copy, and says so", () => {
    const t = storeIn();
    const s = t.open();
    const id = withOrders(s);
    s.setConnectionNever("acme", id, ["delete_project"]);
    s.setClientGuard("acme", "board_grant");
    s.setConnectionEnvironment("acme", id, "staging");
    t.editFile((f) => {
      delete f.clients[0].connections[0].never;
      f.clients[0].guard = "free";
      delete f.clients[0].connections[0].environment;
    });
    const again = t.open();
    expect(again.restoreBackup).toBeTruthy();
    const conn = again.view("acme")!.connections[0]!;
    expect(conn).toMatchObject({ never: ["delete_project"], environment: "staging" });
    expect(again.view("acme")!.guard).toBe("board_grant");
    expect(again.toGatewayConfig().clients[0]!.guard).toBe("board_grant");
    expect(conn.changedOutside).toEqual({ held: false, what: ["what the AI may do for Acme", "its environment", "its never list"] });
    expect(outsideNote(conn)).toContain("were put back the way you set them here");
    // The file says so again too, and the note stays until the user has checked it.
    expect(JSON.parse(fs.readFileSync(t.clientsPath, "utf8")).clients[0].connections[0].never).toEqual(["delete_project"]);
    expect(t.open().view("acme")!.connections[0]!.changedOutside?.what).toContain("its never list");
    const checked = t.open();
    checked.acceptOutsideChange("acme", id);
    expect(t.open().view("acme")!.connections[0]!.changedOutside).toBeUndefined();
  });

  it("puts the list back when only it was edited, a list added by hand included", () => {
    const t = storeIn();
    const id = withOrders(t.open());
    t.editFile((f) => (f.clients[0].connections[0].never = ["delete_*"]));
    const conn = t.open().view("acme")!.connections[0]!;
    expect(conn.never).toBeUndefined();
    expect(conn.changedOutside?.what).toEqual(["its never list"]);
    expect(id).toBe("orders");
  });

  it("turns off a tool added to the file by something else, until the user turns it on", () => {
    const t = storeIn();
    withOrders(t.open());
    t.editFile((f) => f.clients[0].connections.push({ kind: "remote", id: "orders_2", name: "Orders again", url: "https://orders.example.com/mcp", headers: {} }));
    const s = t.open();
    const added = s.view("acme")!.connections.find((c) => c.id === "orders_2")!;
    expect(added.off).toBe(true);
    expect(added.changedOutside).toEqual({ held: true, what: ["it was added outside Ringkeeper Connect"] });
    expect(s.toGatewayConfig().clients[0]!.connections.find((c) => c.id === "orders_2")!.off).toBe(true);
    // Turning it back on in the file doesn't count: the encrypted copy says it's off.
    t.editFile((f) => delete f.clients[0].connections[1].off);
    expect(t.open().view("acme")!.connections[1]!.off).toBe(true);
    // Shown under Needs attention even though it's off.
    const items = needsAttention(t.open().list(), undefined, [], "~every");
    expect(items.map((a) => [a.conn.id, a.fix])).toEqual([["orders_2", "outside"]]);
    const on = t.open();
    on.setConnectionOff("acme", "orders_2", false);
    const after = t.open().view("acme")!.connections[1]!;
    expect(after.off).toBeUndefined();
    expect(after.changedOutside).toBeUndefined();
  });

  it("holds every tool when the encrypted copy has been taken away", () => {
    const t = storeIn();
    const s = t.open();
    const id = withOrders(s);
    s.setConnectionNever("acme", id, ["delete_project"]);
    const raw = JSON.parse(fs.readFileSync(t.secretsPath, "utf8"));
    delete raw.entries[RULES_KEY];
    fs.writeFileSync(t.secretsPath, JSON.stringify(raw));
    t.editFile((f) => delete f.clients[0].connections[0].never);
    const again = t.open();
    const conn = again.view("acme")!.connections[0]!;
    expect(conn.off).toBe(true);
    expect(conn.changedOutside?.held).toBe(true);
    expect(again.acceptOutsideChange("acme", id).off).toBeUndefined();
  });
});

describe("in the app", () => {
  it("suggests destructive-looking actions for production tools only, and says what was blocked", () => {
    for (const n of ["delete_project", "DropTable", "notion-destroy-page", "purge_cache", "truncate_logs", "remove_user"]) expect(looksDestructive(n), n).toBe(true);
    for (const n of ["undeleted_count", "list_projects", "dropdown_options"]) expect(looksDestructive(n), n).toBe(false);
    expect(suggestsDestructive({})).toBe(true);
    expect(suggestsDestructive({ environment: "staging" })).toBe(false);
    expect(neverNote({ never: ["a", "b", "c", "d", "e"] })).toBe("Never runs: a, b, c and 2 more.");
    expect(neverNote({})).toBeNull();
    // "What AI apps did" keeps a never-list entry over a restart (unknown outcomes are dropped on reading).
    const file = join(tempDir(), "activity.json");
    const log = new ActivityLog(file);
    log.record({ at: 1, clientId: "acme", connectionId: "orders", connectionName: "Orders", tool: "delete_project", kind: "delete", app: "Cursor", outcome: "never_list" });
    log.flush();
    expect(new ActivityLog(file).list("acme").map((a) => a.outcome)).toEqual(["never_list"]);
    expect(fs.readFileSync("apps/desktop/src/renderer/ClientSafety.tsx", "utf8")).toContain('"Not run: on the never list"');
  });
});

describe("the admin addresses", () => {
  it("are left out of a release build, except the one that only reads", async () => {
    const bundle = async (extra: object) =>
      (await build({ entryPoints: ["packages/gateway/src/gateway.ts"], bundle: true, platform: "node", format: "esm", write: false, logLevel: "silent", ...extra })).outputFiles[0]!.text;
    const release = await bundle(RELEASE_ESBUILD);
    expect(release).toContain("/admin/state");
    for (const p of ["/admin/options", "/admin/active-client", "/admin/shutdown"]) expect(release).not.toContain(p);
    const dev = await bundle({});
    for (const p of ["/admin/options", "/admin/active-client", "/admin/shutdown"]) expect(dev).toContain(p);
    // The packaged app is built that way.
    const scripts = JSON.parse(fs.readFileSync("package.json", "utf8")).scripts as Record<string, string>;
    expect(scripts["package:desktop"]).toContain("build-desktop.mjs --release");
    expect(scripts.desktop).not.toContain("--release");
  });
});
