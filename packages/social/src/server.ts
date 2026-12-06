// The Social MCP server for one client's accounts: only the tools the host allows, each
// called with that client's accounts. Before publishing it asks the person through the
// host (an MCP elicitation) when the host can ask; publish_post's confirm is always needed.
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { SocialError, type SocialContext } from "./types.js";
import { allowedSocialTools } from "./tools.js";
import { scrub, secretsOf } from "./http.js";

/** Marks delete_post in the tool list: it asks the person itself before deleting (see docs/social-tools.md). */
export const ASKS_FIRST_META = "ringkeeper/asks_first";

export const SOCIAL_SERVER_VERSION = "0.1.0";
/** How long an approval waits for the person; no answer by then counts as not allowed. */
export const APPROVAL_WAIT_MS = 120_000;

function asText(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value, null, 1);
}

export function createSocialServer(ctx: SocialContext, access: Set<string>): Server {
  const tools = allowedSocialTools(access);
  const server = new Server({ name: "ringkeeper-social", version: SOCIAL_SERVER_VERSION }, { capabilities: { tools: {} } });
  if (!ctx.approve) {
    ctx = {
      ...ctx,
      approve: async (message) => {
        // A host that can't ask leaves it to publish_post's confirm (the AI was told to ask first).
        if (!server.getClientCapabilities()?.elicitation) return true;
        try {
          const answer = await server.elicitInput({ message, requestedSchema: { type: "object", properties: {} } }, { timeout: APPROVAL_WAIT_MS + 5_000 });
          return answer.action === "accept";
        } catch {
          return false;
        }
      },
    };
  }
  const secrets = secretsOf(ctx.accounts);
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema, ...(t.asksFirst ? { _meta: { [ASKS_FIRST_META]: true } } : {}) })) }));
  server.setRequestHandler(CallToolRequestSchema, async (req): Promise<CallToolResult> => {
    const tool = tools.find((t) => t.name === req.params.name);
    if (!tool) return { content: [{ type: "text", text: `Social has no tool called ${req.params.name} here.` }], isError: true };
    try {
      const result = await tool.run((req.params.arguments ?? {}) as Record<string, unknown>, ctx);
      return { content: [{ type: "text", text: scrubAll(asText(result), secrets) }] };
    } catch (err) {
      const text = err instanceof SocialError ? err.message : `Social: ${err instanceof Error ? err.message : String(err)}`;
      return { content: [{ type: "text", text: scrub(text, secrets) }], isError: true };
    }
  });
  return server;
}

/** Hides secrets in a long answer without cutting it short. */
function scrubAll(text: string, secrets: string[]): string {
  let out = text;
  for (const s of secrets) out = out.split(s).join("[hidden]");
  return out;
}
