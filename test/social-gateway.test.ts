// End to end: Social through the gateway (dist/tools.mjs), with each client's own accounts and
// drafts folder, the person's OK before anything is published, and a call for the wrong client
// refused; and the same Social server on its own (dist/social.mjs), as Ringkeeper runs it.
import fs from "node:fs";
import net from "node:net";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { Gateway } from "../packages/gateway/src/gateway.js";
import { BUILTIN_TOOLS_COMMAND, type ClientConfig } from "../packages/gateway/src/config.js";
import { mcpUrl, newToken } from "../packages/gateway/src/runtime.js";
import { BSKY_HANDLE, PAGE_TOKEN, THREADS_TOKEN, newWorld, worldAccounts, worldServer } from "./social-fakes.js";

const dist = resolve("dist");
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

async function freePort(): Promise<number> {
  return new Promise((r) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const p = (s.address() as AddressInfo).port;
      s.close(() => r(p));
    });
  });
}

function tempDir(): string {
  const d = fs.mkdtempSync(join(tmpdir(), "rk-social-e2e-"));
  cleanups.push(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
}

const text = (r: unknown) => ((r as CallToolResult).content ?? []).map((c) => (c.type === "text" ? c.text : "")).join("\n");

async function startGateway(approve: (q: { clientName: string; connectionName: string; message: string }) => Promise<boolean>, access = "read,comments,post") {
  const world = newWorld();
  const server = await worldServer(world);
  cleanups.push(() => server.close());
  const bases = { RINGKEEPER_TOOLS_BASE_META: `${server.base}/graph.test/meta`, RINGKEEPER_TOOLS_BASE_THREADS: `${server.base}/graph.test/threads`, RINGKEEPER_TOOLS_BASE_BLUESKY: `${server.base}/bsky.test` };
  const social = (accounts: unknown): ClientConfig["connections"][number] => ({
    id: "social",
    name: "Social",
    command: BUILTIN_TOOLS_COMMAND,
    args: ["social"],
    env: { SOCIAL_ACCOUNTS: JSON.stringify(accounts), RINGKEEPER_ACCESS: access, ...bases },
  });
  const clients: ClientConfig[] = [
    { id: "acme", name: "Acme", connections: [social(worldAccounts())] },
    { id: "globex", name: "Globex", connections: [social({ bluesky: { handle: "globex.bsky.social", appPassword: "wxyz-wxyz-wxyz-wxyz" } })] },
  ];
  const dataDir = tempDir();
  const token = newToken();
  const gateway = new Gateway({
    config: { clients, options: { requireClientArg: true } },
    activeClientId: "acme",
    token,
    port: await freePort(),
    upstreamEnv: { toolsProgram: join(dist, "tools.mjs"), toolsDataDir: dataDir, approve },
  });
  await gateway.start();
  cleanups.push(() => gateway.stop());
  const mcp = new Client({ name: "claude-code", version: "1" });
  await mcp.connect(new StreamableHTTPClientTransport(new URL(mcpUrl(gateway.port)), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  cleanups.push(() => mcp.close());
  return { mcp, world, dataDir };
}

const call = (mcp: Client, tool: string, args: Record<string, unknown>, client = "Acme") =>
  mcp.callTool({ name: "ringkeeper_call_tool", arguments: { client, tool, arguments: args } }) as Promise<CallToolResult>;

describe("Social in the gateway", () => {
  it("lists only the active client's accounts, and publishes a draft only after the person's OK", async () => {
    const asked: Array<{ clientName: string; connectionName: string; message: string }> = [];
    let answer = false;
    const { mcp, world, dataDir } = await startGateway(async (q) => (asked.push(q), answer));

    const listed = await call(mcp, "list_accounts", {});
    expect(listed.isError, text(listed)).toBeFalsy();
    expect(text(listed)).toContain("facebook:111");
    expect(text(listed)).toContain(`bluesky:${BSKY_HANDLE}`);
    for (const secret of [PAGE_TOKEN, THREADS_TOKEN, "abcd-efgh-ijkl-mnop"]) expect(text(listed)).not.toContain(secret);

    const draft = await call(mcp, "create_draft_post", { accounts: ["facebook:111"], text: "Winter sale starts Monday" });
    expect(draft.isError, text(draft)).toBeFalsy();
    const draftId = /"draft_id": "(d_[^"]+)"/.exec(text(draft))![1]!;
    // Kept in Acme's own folder.
    expect(fs.existsSync(join(dataDir, "acme", "social", "drafts", draftId, "draft.json"))).toBe(true);

    const declined = await call(mcp, "publish_post", { draft_id: draftId, confirm: true });
    expect(declined.isError).toBe(true);
    expect(text(declined)).toMatch(/didn't allow publishing, so nothing was posted/);
    expect(asked[0]).toMatchObject({ clientName: "Acme", connectionName: "Social" });
    expect(asked[0]!.message).toMatch(/^Publish this post\?\n• Facebook Acme Windows\n\nWinter sale starts Monday/);
    expect(world.seen.some((s) => s.path === "/111/feed")).toBe(false);

    answer = true;
    const published = await call(mcp, "publish_post", { draft_id: draftId, confirm: true });
    expect(published.isError, text(published)).toBeFalsy();
    expect(text(published)).toContain('"status": "published"');
    expect(world.seen.filter((s) => s.path === "/111/feed")).toHaveLength(1);
    expect(world.seen.find((s) => s.path === "/111/feed")!.headers.authorization).toBe(`Bearer ${PAGE_TOKEN}`);
  }, 60_000);

  it("asks once before deleting, in Social's own plain words (not the general question too)", async () => {
    const asked: Array<{ clientName: string; connectionName: string; message: string }> = [];
    let answer = false;
    const { mcp, world } = await startGateway(async (q) => (asked.push(q), answer), "read,post,delete");
    const declined = await call(mcp, "delete_post", { account: "facebook:111", post_id: "111_1", confirm: true });
    expect(declined.isError).toBe(true);
    expect(world.fbPosts.has("111_1")).toBe(true);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ clientName: "Acme", connectionName: "Social" });
    expect(asked[0]!.message).toBe("Delete this post for good?\n• Facebook Acme Windows\n\nSpring sale on windows\n\nIt can't be brought back.");
    answer = true;
    const done = await call(mcp, "delete_post", { account: "facebook:111", post_id: "111_1", confirm: true });
    expect(done.isError, text(done)).toBeFalsy();
    expect(asked).toHaveLength(2);
    expect(world.fbPosts.has("111_1")).toBe(false);
  }, 60_000);

  it("a call naming another client uses that client's own accounts, never the active one's, and posts nothing", async () => {
    const { mcp, world, dataDir } = await startGateway(async () => true);
    const tools = (await mcp.listTools()).tools.map((t) => t.name);
    const draftTool = tools.find((n) => n.endsWith("create_draft_post"))!;
    expect(draftTool).toBeTruthy();
    // Acme's Facebook Page isn't one of Globex's accounts, so Globex's Social can't use it.
    const wrong = (await mcp.callTool({ name: draftTool, arguments: { ringkeeper_client: "Globex", accounts: ["facebook:111"], text: "Oops" } })) as CallToolResult;
    expect(wrong.isError).toBe(true);
    expect(text(wrong)).toContain("Ran for Globex; the active client is Acme.");
    // Globex's own accounts, without switching: only its Bluesky, none of Acme's.
    const viaGlobex = await call(mcp, "list_accounts", {}, "Globex");
    expect(viaGlobex.isError).toBeFalsy();
    expect(text(viaGlobex)).toContain("globex.bsky.social");
    expect(text(viaGlobex)).not.toContain("111");
    expect(fs.existsSync(join(dataDir, "acme", "social", "drafts"))).toBe(false);
    expect(world.seen.filter((s) => s.method === "POST")).toEqual([]);
  }, 60_000);
});

describe("the Social server on its own (dist/social.mjs)", () => {
  it("runs with Node and its settings, offers no deleting unless allowed, and publishes with confirm", async () => {
    const world = newWorld();
    const server = await worldServer(world);
    cleanups.push(() => server.close());
    const dataDir = tempDir();
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [join(dist, "social.mjs")],
      env: {
        ...(process.env as Record<string, string>),
        SOCIAL_ACCOUNTS: JSON.stringify(worldAccounts()),
        SOCIAL_DATA_DIR: dataDir,
        SOCIAL_BASE_META: `${server.base}/graph.test/meta`,
        SOCIAL_BASE_THREADS: `${server.base}/graph.test/threads`,
        SOCIAL_BASE_BLUESKY: `${server.base}/bsky.test`,
      },
      stderr: "pipe",
    });
    const mcp = new Client({ name: "ringkeeper", version: "1" });
    await mcp.connect(transport);
    cleanups.push(() => mcp.close());

    const names = (await mcp.listTools()).tools.map((t) => t.name).sort();
    expect(names).toEqual(["create_draft_post", "get_insights", "get_post_comments", "get_posts", "hide_comment", "list_accounts", "publish_post", "reply_to_comment"]);

    const posts = (await mcp.callTool({ name: "get_posts", arguments: { account: `bluesky:${BSKY_HANDLE}` } })) as CallToolResult;
    expect(posts.isError, text(posts)).toBeFalsy();
    expect(text(posts)).toContain("Our new showroom is open");

    const draft = (await mcp.callTool({ name: "create_draft_post", arguments: { accounts: [`bluesky:${BSKY_HANDLE}`], text: "Hello from Ringkeeper" } })) as CallToolResult;
    const draftId = /"draft_id": "(d_[^"]+)"/.exec(text(draft))![1]!;
    const unconfirmed = (await mcp.callTool({ name: "publish_post", arguments: { draft_id: draftId, confirm: false } })) as CallToolResult;
    expect(unconfirmed.isError).toBe(true);
    // This host can't ask the person, so the AI's confirm (after showing the draft) is what's left.
    const done = (await mcp.callTool({ name: "publish_post", arguments: { draft_id: draftId, confirm: true } })) as CallToolResult;
    expect(done.isError, text(done)).toBeFalsy();
    expect(text(done)).toMatch(/"link": "https:\/\/bsky\.app\/profile\/acme\.bsky\.social\/post\//);
  }, 60_000);
});
