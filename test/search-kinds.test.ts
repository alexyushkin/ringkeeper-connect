// ringkeeper_search_tools says, for each action, how its own server marks it and what Ringkeeper
// Connect takes it for. Nothing else about the answer changes. Made-up clients and services only.
import net from "node:net";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import { Gateway } from "../packages/gateway/src/gateway.js";
import { aboutAction } from "../packages/gateway/src/guard.js";
import { mcpUrl, newToken } from "../packages/gateway/src/runtime.js";

const fixture = join(resolve("dist"), "fixture-server.mjs");
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

async function freePort(): Promise<number> {
  return new Promise((res) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => res(p));
    });
  });
}

describe("what search says about one action", () => {
  it("passes on the known marks and says read or not", () => {
    expect(aboutAction({ name: "sales_summary", annotations: { readOnlyHint: true } })).toEqual({ annotations: { readOnlyHint: true }, kind: "read" });
    expect(aboutAction({ name: "get_report", annotations: { readOnlyHint: false } })).toEqual({ annotations: { readOnlyHint: false }, kind: "change" });
    expect(aboutAction({ name: "delete_report", annotations: { readOnlyHint: false } }).kind).toBe("delete");
  });

  it("leaves the marks out when there are none, and never calls an unclear action a read", () => {
    expect(aboutAction({ name: "find_people" })).toEqual({ kind: "read" });
    expect(aboutAction({ name: "sales_summary", annotations: {} })).toEqual({ kind: "change" });
    expect(aboutAction({ name: "find_people", annotations: { title: "People" } })).toEqual({ kind: "read" });
  });

  it("drops marks that aren't true or false, and marks it doesn't know", () => {
    const odd = { readOnlyHint: "true", destructiveHint: 1, idempotentHint: null, openWorldHint: false, madeUpHint: true } as unknown as Tool["annotations"];
    expect(aboutAction({ name: "sales_summary", annotations: odd })).toEqual({ annotations: { openWorldHint: false }, kind: "change" });
    expect(aboutAction({ name: "sales_summary", annotations: { readOnlyHint: "true" } as unknown as Tool["annotations"] })).toEqual({ kind: "change" });
  });

  it("passes on both when the marks and Connect disagree", () => {
    expect(aboutAction({ name: "delete_ticket", annotations: { readOnlyHint: true } })).toEqual({ annotations: { readOnlyHint: true }, kind: "change" });
    expect(aboutAction({ name: "get_ticket", annotations: { destructiveHint: true } })).toEqual({ annotations: { destructiveHint: true }, kind: "read" });
  });
});

describe("the list an app gets from search", () => {
  it("has both for every action, and is otherwise what it was", async () => {
    const token = newToken();
    const gateway = new Gateway({
      // The connection's id has a changing word in it: only the action's own name may count.
      config: { clients: [{ id: "acme", name: "Acme", connections: [{ id: "update_desk", name: "Desk", command: process.execPath, args: [fixture, "--service", "desk", "--account", "Acme"] }] }], options: { requireClientArg: false } },
      activeClientId: "acme",
      token,
      port: await freePort(),
      upstreamEnv: {},
    });
    await gateway.start();
    cleanups.push(() => gateway.stop());
    const c = new Client({ name: "cursor-vscode", version: "1" });
    await c.connect(new StreamableHTTPClientTransport(new URL(mcpUrl(gateway.port)), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
    cleanups.push(() => c.close());
    const r = (await c.callTool({ name: "ringkeeper_search_tools", arguments: { client: "Acme" } })) as CallToolResult;
    const said = r.content.map((x) => (x.type === "text" ? x.text : ""));
    expect(said[0]).toBe("[Client: Acme]");

    // Read the way Ringkeeper Agents reads it: from the line that starts with [ to the line that starts with ].
    const lines = said[1]!.split("\n");
    const from = lines.findIndex((l) => l.startsWith("["));
    const to = lines.findIndex((l) => l.startsWith("]"));
    expect(lines.slice(0, from)).toEqual(["Tools for Acme (the active client):"]);
    expect(lines.slice(to + 1)).toEqual(["", 'Run one with ringkeeper_call_tool (client: "Acme").']);
    const about = (name: string, words: string) => ({ name: `update_desk__${name}`, description: `[Acme's Desk, via Ringkeeper Connect] ${words}`, arguments: { type: "object", properties: {} } });
    expect(JSON.parse(lines.slice(from, to + 1).join("\n"))).toEqual([
      { ...about("list_tickets", "List tickets."), annotations: { readOnlyHint: true, openWorldHint: false }, kind: "read" },
      { ...about("close_ticket", "Close a ticket."), annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true }, kind: "change" },
      { ...about("find_people", "Find people."), kind: "read" },
      { ...about("delete_ticket", "Delete a ticket."), annotations: { readOnlyHint: true }, kind: "change" },
    ]);
  });
});
