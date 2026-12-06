// social.mjs: the Social MCP server on its own, over stdio, for one client's accounts.
// Any app can run it with Node 20 or later (Ringkeeper does; Ringkeeper Connect ships the
// same tools built in). Settings, all optional except SOCIAL_ACCOUNTS for anything to show:
//   SOCIAL_ACCOUNTS   the client's accounts and tokens, as JSON (see docs/social-tools.md)
//   SOCIAL_DATA_DIR   a folder for this client's drafts (one folder per client)
//   SOCIAL_ACCESS     what the AI may do, comma-separated: read, comments, post, delete
//                     (default: read,comments,post)
//   SOCIAL_BASE_<NAME> a stand-in address for a service, for tests (META, THREADS, BLUESKY…)
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createSocialServer } from "./server.js";
import { parseAccounts } from "./accounts.js";
import { DEFAULT_SOCIAL_ACCESS } from "./types.js";

const access = new Set((process.env.SOCIAL_ACCESS ?? DEFAULT_SOCIAL_ACCESS.join(",")).split(",").map((s) => s.trim()).filter(Boolean));
const base = (name: string, fallback: string) => process.env[`SOCIAL_BASE_${name.toUpperCase().replace(/-/g, "_")}`] ?? fallback;

await createSocialServer({ accounts: parseAccounts(process.env.SOCIAL_ACCOUNTS), fetch, base, dataDir: process.env.SOCIAL_DATA_DIR ?? "" }, access).connect(new StdioServerTransport());
