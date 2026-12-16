// "Only what I approve on my Ringkeeper Board": before anything that isn't known to only read,
// Ringkeeper Connect asks the user's own board and runs the call only on a clear yes. These tests use a
// fake board (a small web server on this computer) and the fixture CRM; nothing real is called.
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { Gateway } from "../packages/gateway/src/gateway.js";
import type { ClientConfig, GatewayConfig } from "../packages/gateway/src/config.js";
import { CLIENT_GUARDS, knownRead, type Activity } from "../packages/gateway/src/guard.js";
import { argsHash, argumentsSummary, boardUrlProblem, canonicalJson, maskSecrets, type BoardLink } from "../packages/gateway/src/board.js";
import { mcpUrl, newToken } from "../packages/gateway/src/runtime.js";
import { BOARD_KEY, ClientStore } from "../packages/gateway/src/store/client-store.js";
import { SecretStore, type Cipher } from "../packages/gateway/src/store/secrets.js";
import type { ApprovalRequest } from "../packages/gateway/src/upstream.js";

const fixture = join(resolve("dist"), "fixture-server.mjs");
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

function tempDir(): string {
  const d = fs.mkdtempSync(join(tmpdir(), "rk-board-"));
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

const KEY = `rkb_${"ab".repeat(24)}`;

type Seen = { path: string; auth: string; body: Record<string, unknown> };
type Answer = { status?: number; body?: unknown; raw?: string; delayMs?: number };

/** A fake Ringkeeper Board: records what it's sent and answers what the test says. */
async function fakeBoard(answer: (seen: Seen) => Answer, report: (seen: Seen) => Answer = () => ({ body: { recorded: true } })) {
  const checks: Seen[] = [];
  const reports: Seen[] = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(raw);
      } catch {
        // left empty
      }
      const seen = { path: req.url ?? "", auth: String(req.headers.authorization ?? ""), body };
      const isReport = seen.path.startsWith("/grants/checks/");
      (isReport ? reports : checks).push(seen);
      const a = isReport ? report(seen) : answer(seen);
      const send = () => {
        res.writeHead(a.status ?? 200, { "Content-Type": "application/json" });
        res.end(a.raw ?? JSON.stringify(a.body ?? {}));
      };
      if (a.delayMs) setTimeout(send, a.delayMs);
      else send();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  cleanups.push(() => new Promise<void>((r) => server.close(() => r())));
  server.unref();
  const url = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
  return { url, checks, reports };
}

const allowed = (id = "chk_0123456789abcdef") => ({ body: { allowed: true, check_id: id, grant_id: 4, environment: "staging", message: `Allowed: update_contact. Check ${id}.` } });
const blocked = (message = "Blocked: nothing approves update_contact on CRM (staging) for Acme. Nothing ran.") => ({
  body: { allowed: false, check_id: "chk_fedcba9876543210", grant_id: null, environment: "staging", message },
});

const crm = { id: "crm", uid: "cn_1c2d3e4f5a6b7c80", name: "CRM", environment: "staging" as const, command: process.execPath, args: [fixture, "--service", "crm", "--account", "Acme"] };
const acme: ClientConfig = { id: "acme", uid: "cl_7f3a9c2e1b4d5a60", name: "Acme", guard: "board_grant", connections: [crm] };

async function start(opts: { board?: BoardLink; clients?: ClientConfig[]; boardCheckMs?: number; approve?: (q: ApprovalRequest) => boolean } = {}) {
  const config: GatewayConfig = { clients: structuredClone(opts.clients ?? [acme]), options: { requireClientArg: false }, ...(opts.board ? { board: opts.board } : {}) };
  const token = newToken();
  const activity: Activity[] = [];
  const asked: ApprovalRequest[] = [];
  const gateway = new Gateway({
    config,
    activeClientId: config.clients[0]!.id,
    token,
    port: await freePort(),
    onActivity: (a) => activity.push(a),
    ...(opts.boardCheckMs ? { timings: { boardCheckMs: opts.boardCheckMs } } : {}),
    upstreamEnv: opts.approve ? { approve: async (q) => (asked.push(q), opts.approve!(q)) } : {},
  });
  await gateway.start();
  cleanups.push(() => gateway.stop());
  const c = new Client({ name: "cursor-vscode", version: "1" });
  await c.connect(new StreamableHTTPClientTransport(new URL(mcpUrl(gateway.port)), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  cleanups.push(() => c.close());
  const call = async (tool: string, args: Record<string, unknown> = {}) => (await c.callTool({ name: tool, arguments: args })) as CallToolResult;
  return { gateway, call, activity, asked };
}

const text = (r: CallToolResult) => (r.content ?? []).map((x) => (x.type === "text" ? x.text : "")).join("\n");

async function until(check: () => boolean, ms = 3_000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 20));
  }
}

describe("the arguments' hash and summary", () => {
  it("hashes the same arguments the same way whatever their key order, and different ones differently", () => {
    expect(canonicalJson({ b: [2, { y: 1, x: "é" }], a: null, skip: undefined })).toBe('{"a":null,"b":[2,{"x":"é","y":1}]}');
    expect(argsHash({ ids: [101, 102], status: "shipped" })).toBe(argsHash({ status: "shipped", ids: [101, 102] }));
    expect(argsHash({ ids: [101, 102] })).not.toBe(argsHash({ ids: [102, 101] }));
    expect(argsHash({})).toMatch(/^[0-9a-f]{64}$/);
    // The same canonical form as the boards' own tests (Python's json.dumps with sort_keys).
    expect(argsHash({})).toBe("44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a");
  });

  it("masks anything that looks like a secret before it's sent, by field name and by what a value looks like", () => {
    const masked = maskSecrets({
      api_key: "abc123",
      accessToken: "t0k3n",
      password: "hunter2",
      Authorization: "Bearer abcdefghijklmnop",
      headers: { "X-Api-Key": "k-1", cookie: "s=1" },
      note: "use sk-abcdefghijklmnopqrstuvwx and ghp_abcdefghijklmnopqrstuvwxyz0123 then Bearer zyxwvutsrqponmlk",
      url: "https://bob:secret-pass@db.example.com/orders",
      jwt: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
      ids: [101, 102],
      status: "shipped",
      enabled: true,
    }) as Record<string, unknown>;
    expect(masked).toMatchObject({ api_key: "[hidden]", accessToken: "[hidden]", password: "[hidden]", Authorization: "[hidden]", headers: { "X-Api-Key": "[hidden]", cookie: "[hidden]" } });
    expect(masked.note).toBe("use [hidden] and [hidden] then [hidden]");
    expect(masked.url).toBe("https://bob:[hidden]@db.example.com/orders");
    expect(masked.jwt).toBe("[hidden]");
    expect([masked.ids, masked.status, masked.enabled]).toEqual([[101, 102], "shipped", true]);
    const summary = argumentsSummary({ token: "x".repeat(50), body: "y".repeat(5000) });
    expect(summary.length).toBeLessThanOrEqual(1000);
    expect(summary).not.toContain("xxxxx");
  });
});

describe("what counts as only looking", () => {
  it("skips the board only for tools known to read; anything unclear is a write", () => {
    for (const name of ["find_contacts", "list_bases", "get_workflow", "TwilioApiV2010--FetchCall", "describe_table_schema"]) expect(knownRead({ name }), name).toBe(true);
    expect(knownRead({ name: "sales_summary", annotations: { readOnlyHint: true } })).toBe(true);
    // When the server says it only reads but the name says it runs something, it's a write.
    expect(knownRead({ name: "run_sql", annotations: { readOnlyHint: true } })).toBe(false);
    for (const name of ["update_contact", "delete_contact", "mystery_tool", "netlify-deploy-services-reader", "get_or_create_drive", "search_and_update"]) {
      expect(knownRead({ name }), name).toBe(false);
    }
    // A server that says it only reads isn't believed over a changing or deleting name; one that says it changes always is.
    expect(knownRead({ name: "update_contact", annotations: { readOnlyHint: true } })).toBe(false);
    expect(knownRead({ name: "list_deleted_items", annotations: { readOnlyHint: true } })).toBe(false);
    expect(knownRead({ name: "get_report", annotations: { readOnlyHint: false } })).toBe(false);
    expect(CLIENT_GUARDS).toContain("board_grant");
  });

  it("accepts only an https board address, or this computer while testing", () => {
    expect(boardUrlProblem("https://my-board.example.workers.dev")).toBeNull();
    expect(boardUrlProblem("http://localhost:8787")).toBeNull();
    expect(boardUrlProblem("http://my-board.example.com")).toContain("https");
    expect(boardUrlProblem("https://me:pw@my-board.example.com")).toContain("password");
    expect(boardUrlProblem("not a url")).toContain("web address");
  });
});

describe("asking the board before a write", () => {
  it("runs reads without asking, and a write only when the board says yes, sending ids, the environment and the hash", async () => {
    const board = await fakeBoard(() => allowed());
    const t = await start({ board: { url: board.url, key: KEY } });
    expect(text(await t.call("crm__find_contacts"))).toContain("Acme contact");
    expect(board.checks).toEqual([]);

    const args = { id: "c-1", api_key: "abc123" };
    const res = await t.call("ringkeeper_call_tool", { tool: "crm__update_contact", arguments: args, purpose: "Fix the typo in c-1", board_session: "d1a2b3c4", approval_scope: "until_revoked" });
    expect(text(res)).toContain("updated c-1 for Acme");
    expect(board.checks).toHaveLength(1);
    const sent = board.checks[0]!;
    expect(sent.path).toBe("/grants/check");
    expect(sent.auth).toBe(`Bearer ${KEY}`);
    expect(sent.body).toEqual({
      client: { id: "cl_7f3a9c2e1b4d5a60", name: "Acme" },
      connection: { id: "cn_1c2d3e4f5a6b7c80", name: "CRM", env: "staging" },
      action: "update_contact",
      args_hash: argsHash(args),
      arguments_summary: '{"api_key":"[hidden]","id":"c-1"}',
      purpose: "Fix the typo in c-1",
      debate_id: "d1a2b3c4",
      scope: "until_revoked",
    });
    // Afterwards the board hears it ran, once, without the call waiting for that.
    await until(() => board.reports.length === 1);
    expect(board.reports[0]).toMatchObject({ path: "/grants/checks/chk_0123456789abcdef/result", auth: `Bearer ${KEY}`, body: { ran: "ok" } });
    expect(t.activity.at(-1)).toMatchObject({ tool: "update_contact", outcome: "ran", checkId: "chk_0123456789abcdef" });
  });

  it("blocks when the board says no: its words go back to the chat as a result, not an error, and nothing runs", async () => {
    const board = await fakeBoard(() => blocked());
    const t = await start({ board: { url: board.url, key: KEY } });
    const res = await t.call("crm__update_contact", { id: "c-1" });
    expect(res.isError).toBeFalsy();
    expect(text(res)).toContain("Blocked: nothing approves update_contact");
    expect(text(res)).not.toContain("updated c-1");
    expect(t.activity.at(-1)).toMatchObject({ outcome: "not_approved", checkId: "chk_fedcba9876543210" });
    await new Promise((r) => setTimeout(r, 100));
    expect(board.reports).toEqual([]);
  });

  it("asks the board about a deletion instead of asking in Ringkeeper Connect, so nothing is asked twice", async () => {
    const board = await fakeBoard(() => allowed("chk_1111111111111111"));
    const t = await start({ board: { url: board.url, key: KEY }, approve: () => false });
    expect(text(await t.call("crm__delete_contact", { id: "c-1" }))).toContain("deleted c-1 for Acme");
    expect(t.asked).toEqual([]);
    expect(board.checks[0]!.body.action).toBe("delete_contact");
  });

  it("leaves the environment out for a production connection, so the board counts it as production", async () => {
    const board = await fakeBoard(() => blocked());
    const prod = { ...acme, connections: [{ ...crm, environment: undefined }] };
    const t = await start({ board: { url: board.url, key: KEY }, clients: [prod] });
    await t.call("crm__update_contact", { id: "c-1" });
    expect(board.checks[0]!.body.connection).toEqual({ id: "cn_1c2d3e4f5a6b7c80", name: "CRM" });
  });

  it("tells the board when an allowed call failed, with a short masked reason", async () => {
    const board = await fakeBoard(() => allowed("chk_2222222222222222"));
    const t = await start({ board: { url: board.url, key: KEY } });
    const res = await t.call("crm__update_contact", { id: "boom" });
    expect(res.isError).toBe(true);
    await until(() => board.reports.length === 1);
    expect(board.reports[0]!.body.ran).toBe("failed");
    const why = String(board.reports[0]!.body.error);
    expect(why.startsWith("The CRM said contact boom is locked")).toBe(true);
    expect(why).not.toContain("sk-abcdefghijklmnopqrstuvwx");
    expect(why.length).toBeLessThanOrEqual(200);
  });

  it("never waits for or fails on the outcome report", async () => {
    const board = await fakeBoard(() => allowed("chk_3333333333333333"), () => ({ status: 500, body: { error: "down" }, delayMs: 2_000 }));
    const t = await start({ board: { url: board.url, key: KEY } });
    const t0 = Date.now();
    expect(text(await t.call("crm__update_contact", { id: "c-1" }))).toContain("updated c-1 for Acme");
    expect(Date.now() - t0).toBeLessThan(1_500);
  });

  describe("fails closed: nothing runs unless the board clearly says yes", () => {
    const cases: Array<[string, Answer, string]> = [
      ["a refused key", { status: 401, body: { error: "The check key is wrong or was replaced." } }, "refused Ringkeeper Connect's check key"],
      ["an error answer", { status: 400, body: { error: "connection.env must be production, staging or dev" } }, "answered with an error (400)"],
      ["a server error", { status: 500, raw: "oops" }, "answered with an error (500)"],
      ["an answer that isn't JSON", { raw: "<html>sign in</html>" }, "wasn't one Ringkeeper Connect understands"],
      ["an answer without allowed", { body: { check_id: "chk_x", message: "ok" } }, "wasn't one Ringkeeper Connect understands"],
      ["allowed as words, not true", { body: { allowed: "true", check_id: "chk_x", message: "Allowed" } }, "wasn't one Ringkeeper Connect understands"],
    ];
    for (const [what, answer, words] of cases) {
      it(`on ${what}`, async () => {
        const board = await fakeBoard(() => answer);
        const t = await start({ board: { url: board.url, key: KEY } });
        const res = await t.call("crm__update_contact", { id: "c-1" });
        expect(text(res)).toContain(words);
        expect(text(res)).toContain("wasn't run and nothing was changed");
        expect(text(res)).not.toContain("updated c-1");
        expect(t.activity.at(-1)!.outcome).toBe("board_unreachable");
      });
    }

    it("when the board doesn't answer in time", async () => {
      const board = await fakeBoard(() => ({ ...allowed(), delayMs: 1_500 }));
      const t = await start({ board: { url: board.url, key: KEY }, boardCheckMs: 300 });
      const res = await t.call("crm__update_contact", { id: "c-1" });
      expect(text(res)).toContain("didn't answer within 10 seconds");
      expect(text(res)).not.toContain("updated c-1");
      expect(board.checks).toHaveLength(1); // never retried
    });

    it("when the board can't be reached", async () => {
      const t = await start({ board: { url: `http://127.0.0.1:${await freePort()}`, key: KEY } });
      expect(text(await t.call("crm__update_contact", { id: "c-1" }))).toContain("the board couldn't be reached");
    });

    it("when no board is set up", async () => {
      const t = await start();
      const res = await t.call("crm__update_contact", { id: "c-1" });
      expect(text(res)).toContain("no board is set up there");
      expect(text(await t.call("crm__find_contacts"))).toContain("Acme contact");
    });

    it("when the client has no board id", async () => {
      const board = await fakeBoard(() => allowed());
      const t = await start({ board: { url: board.url, key: KEY }, clients: [{ ...acme, uid: undefined }] });
      expect(text(await t.call("crm__update_contact", { id: "c-1" }))).toContain("no board id");
      expect(board.checks).toEqual([]);
    });
  });
});

describe("board ids, environments and the board's settings in the client store", () => {
  const cipher: Cipher = { isAvailable: () => true, encrypt: (s) => Buffer.from(s, "utf8"), decrypt: (b) => b.toString("utf8") };
  const open = (dir: string) => new ClientStore(join(dir, "clients.json"), new SecretStore(join(dir, "secrets.json"), cipher));

  it("gives clients and connections random ids that survive a rename and an edit, and are never reused", () => {
    const dir = tempDir();
    const store = open(dir);
    const a = store.addClient("Acme");
    store.addConnection(a.id, { kind: "remote", name: "Orders", url: "https://orders.example.com/mcp", fields: [] });
    const first = store.toGatewayConfig().clients[0]!;
    expect(first.uid).toMatch(/^cl_[0-9a-f]{16}$/);
    expect(first.connections[0]!.uid).toMatch(/^cn_[0-9a-f]{16}$/);
    store.renameClient(a.id, "Acme Ltd");
    store.updateConnection(a.id, "orders", { kind: "remote", name: "Orders", url: "https://orders.example.com/mcp", fields: [] });
    const again = open(dir).toGatewayConfig().clients[0]!;
    expect([again.uid, again.connections[0]!.uid]).toEqual([first.uid, first.connections[0]!.uid]);
    // Removed and added back with the same names: the same slug ids, but new board ids.
    store.removeConnection(a.id, "orders");
    store.addConnection(a.id, { kind: "remote", name: "Orders", url: "https://orders.example.com/mcp", fields: [] });
    store.removeClient(a.id);
    const b = store.addClient("Acme Ltd");
    store.addConnection(b.id, { kind: "remote", name: "Orders", url: "https://orders.example.com/mcp", fields: [] });
    const fresh = store.toGatewayConfig().clients[0]!;
    expect(fresh.uid).not.toBe(first.uid);
    expect(fresh.connections[0]!.uid).not.toBe(first.connections[0]!.uid);
    // A new client like this one gets its own ids too.
    const c = store.addClient("Acme Two", b.id);
    const copy = store.toGatewayConfig().clients.find((x) => x.id === c.id)!;
    expect(copy.connections[0]!.uid).not.toBe(fresh.connections[0]!.uid);
  });

  it("gives ids, once, to clients saved before there were any", () => {
    const dir = tempDir();
    fs.writeFileSync(
      join(dir, "clients.json"),
      JSON.stringify({ version: 1, activeClientId: "acme", clients: [{ id: "acme", name: "Acme", connections: [{ kind: "remote", id: "orders", name: "Orders", url: "https://o.example.com/mcp", headers: {} }] }], settings: {} }),
    );
    const before = fs.readFileSync(join(dir, "clients.json"));
    const first = open(dir);
    const one = first.toGatewayConfig().clients[0]!;
    // The file as it was is kept next to it, byte for byte, before the ids are added.
    expect(first.backup).toMatch(/clients\.before-board-ids-\d{8}-\d{6}\.json$/);
    expect(fs.readFileSync(first.backup!)).toEqual(before);
    const second = open(dir);
    const two = second.toGatewayConfig().clients[0]!;
    expect(one.uid).toMatch(/^cl_/);
    expect([two.uid, two.connections[0]!.uid]).toEqual([one.uid, one.connections[0]!.uid]);
    // Only once: the second start changes nothing and keeps no second copy.
    expect(second.backup).toBeUndefined();
    expect(fs.readdirSync(dir).filter((f) => f.includes("before-board-ids"))).toHaveLength(1);
  });

  it("keeps a connection's environment, and the board's key encrypted, never in the clients file", () => {
    const dir = tempDir();
    const store = open(dir);
    const a = store.addClient("Acme");
    store.addConnection(a.id, { kind: "remote", name: "Orders", url: "https://orders.example.com/mcp", fields: [] });
    store.setConnectionEnvironment(a.id, "orders", "staging");
    expect(store.view(a.id)!.connections[0]!.environment).toBe("staging");
    expect(store.toGatewayConfig().clients[0]!.connections[0]!.environment).toBe("staging");
    store.updateConnection(a.id, "orders", { kind: "remote", name: "Orders", url: "https://orders.example.com/mcp", fields: [] });
    expect(store.view(a.id)!.connections[0]!.environment).toBe("staging");
    store.setConnectionEnvironment(a.id, "orders", "production");
    expect(store.view(a.id)!.connections[0]!.environment).toBeUndefined();
    expect(() => store.setConnectionEnvironment(a.id, "orders", "qa" as never)).toThrow("production, staging or dev");

    expect(() => store.setBoard("http://board.example.com", KEY)).toThrow("https");
    expect(() => store.setBoard("https://board.example.com", "nope")).toThrow("check key");
    expect(() => store.setBoard("https://board.example.com")).toThrow("check key");
    store.setBoard("https://board.example.com/", KEY);
    expect(store.boardSettings()).toEqual({ url: "https://board.example.com", keySet: true });
    expect(store.toGatewayConfig().board).toEqual({ url: "https://board.example.com", key: KEY });
    store.setBoard("https://board2.example.com");
    expect(store.toGatewayConfig().board).toEqual({ url: "https://board2.example.com", key: KEY });
    expect(fs.readFileSync(join(dir, "clients.json"), "utf8")).not.toContain(KEY);
    expect(BOARD_KEY.startsWith("~")).toBe(true);
    store.setClientGuard(a.id, "board_grant");
    expect(store.view(a.id)!.guard).toBe("board_grant");
    store.removeBoard();
    expect(store.boardSettings()).toBeNull();
    expect(store.toGatewayConfig().board).toBeUndefined();
  });
});
