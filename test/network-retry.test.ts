// A web-based tool that can't be reached for a moment (many tools starting at once, a dropped
// connection) is tried again before it's shown as not working, and keeps being tried after.
import http from "node:http";
import net from "node:net";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { Upstream } from "../packages/gateway/src/upstream.js";

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const c of closers.splice(0).reverse()) await c();
});

async function freePort(): Promise<number> {
  return new Promise((r) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const p = (s.address() as AddressInfo).port;
      s.close(() => r(p));
    });
  });
}

/** A stand-in web tool on this port, with one tool. */
async function serve(port: number): Promise<void> {
  const httpServer = http.createServer(async (req, res) => {
    const server = new Server({ name: "netlify-ish", version: "1" }, { capabilities: { tools: {} } });
    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [{ name: "get_site", description: "A site", inputSchema: { type: "object" as const, properties: {} } }],
    }));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => void transport.close());
    await server.connect(transport);
    await transport.handleRequest(req, res);
  });
  await new Promise<void>((r) => httpServer.listen(port, "127.0.0.1", () => r()));
  closers.push(
    () =>
      new Promise((r) => {
        httpServer.closeAllConnections();
        httpServer.close(() => r());
      }),
  );
}

function upstream(port: number, events: Array<Record<string, unknown>>): Upstream {
  const u = new Upstream(
    { id: "gi", name: "General Informatics", connections: [] },
    { kind: "remote", id: "netlify", name: "Netlify", url: `http://127.0.0.1:${port}/mcp`, headers: {} },
    () => {},
    (e) => events.push(e),
  );
  closers.push(() => u.stop());
  return u;
}

describe("a web-based tool that can't be reached for a moment", () => {
  it("is tried again, and works once the network answers, without showing an error", async () => {
    const port = await freePort();
    const events: Array<Record<string, unknown>> = [];
    const u = upstream(port, events);
    // Nothing listens yet: the first try fails. The tool comes up before the second.
    setTimeout(() => void serve(port), 500);
    await u.ensureStarted();
    expect(u.status).toBe("ready");
    expect(u.tools.map((t) => t.name)).toEqual(["get_site"]);
    expect(events.filter((e) => e.ev === "upstream_retry")).toHaveLength(1);
  }, 20_000);

  it("says it couldn't be reached only after the tries, and keeps trying in the background", async () => {
    const port = await freePort();
    const events: Array<Record<string, unknown>> = [];
    const u = upstream(port, events);
    await u.ensureStarted();
    expect(u.status).toBe("error");
    expect(u.error).toMatch(/Couldn't reach Netlify for General Informatics/);
    expect(events.filter((e) => e.ev === "upstream_retry")).toHaveLength(2);
    // Stopping it ends the background tries.
    await u.stop();
  }, 30_000);
});
