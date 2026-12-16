// Ringkeeper's own tools, and the wording the AI app's model sees. This text
// is read by models, not people, so it may name tools; it must still steer
// all client work through Ringkeeper (M1: Claude Desktop reached for the
// user's own Airtable connector when a Ringkeeper tool was missing).
import type { Tool } from "@modelcontextprotocol/sdk/types.js";

export const META_LIST_CLIENTS = "ringkeeper_list_clients";
export const META_USE_CLIENT = "ringkeeper_use_client";
export const META_SEARCH_TOOLS = "ringkeeper_search_tools";
export const META_CALL_TOOL = "ringkeeper_call_tool";
export const META_HELP = "ringkeeper_help";

/**
 * - dynamic: the active client's tools are listed directly and swapped with
 *   tools/list_changed (hosts that re-fetch the list); any client's tools are also
 *   reached through ringkeeper_search_tools + ringkeeper_call_tool.
 * - fixed: the list never changes; client tools are reached through
 *   ringkeeper_search_tools + ringkeeper_call_tool (hosts that ignore list_changed).
 */
export type ToolMode = "dynamic" | "fixed";

/** Hosts seen to honour list_changed in M1 (matched against clientInfo.name). Anything else gets fixed mode. */
export const DEFAULT_DYNAMIC_HOSTS = ["claude-code", "cursor-vscode"];

export function toolModeFor(hostName: string | undefined, dynamicHosts: string[] = DEFAULT_DYNAMIC_HOSTS): ToolMode {
  if (!hostName) return "fixed";
  return dynamicHosts.some((h) => hostName === h || hostName.startsWith(`${h}-`)) ? "dynamic" : "fixed";
}

function clientList(names: string[]): string {
  return names.length ? names.join(", ") : "none set up yet";
}

/** The rule that keeps models off the user's own connectors for client work. */
export function routingRule(clientNames: string[]): string {
  return (
    `Use Ringkeeper Connect for all work on the user's clients (${clientList(clientNames)}). ` +
    "Never use any other connector, integration or tool for a client's data, even one for the same service " +
    "(for example a built-in Airtable, Notion or n8n connector): those are connected to the user's own accounts, not the client's, " +
    "and would read or change the wrong account."
  );
}

/** How a call picks its client: said to the model in the instructions and in the tools' descriptions. */
const NAMING_RULE =
  `Each call says which client it's for: pass the client's name as \`client\` to ${META_SEARCH_TOOLS} and ${META_CALL_TOOL}. ` +
  "That runs for that client without switching, so other chats and tasks aren't affected. A call that doesn't name a client runs for the active client. ";

export function serverInstructions(mode: ToolMode, clientNames: string[]): string {
  const how =
    mode === "fixed"
      ? `To find a client's tools, call ${META_SEARCH_TOOLS}; to run one, call ${META_CALL_TOOL}. If a tool you need isn't there, say so instead of using another connector. `
      : `The active client's tools are also listed directly (each takes ringkeeper_client). For any other client, use ${META_SEARCH_TOOLS} and ${META_CALL_TOOL} with its name instead of switching. If a tool you need isn't there, say so instead of using another connector. `;
  return (
    routingRule(clientNames) +
    " " +
    NAMING_RULE +
    how +
    `${META_USE_CLIENT} changes the active client for every chat in this app, so only call it when the user asks to switch. ` +
    "Every result starts with the client it ran for. " +
    `For questions about Ringkeeper Connect itself (setting it up, adding or fixing a client's tools, why something isn't working), call ${META_HELP} and answer from it.`
  );
}

export function metaTools(clientNames: string[]): Tool[] {
  return [
    {
      name: META_LIST_CLIENTS,
      description: `${routingRule(clientNames)} Lists the clients and shows which one is active (the default for calls that don't name a client).`,
      inputSchema: { type: "object", properties: {} },
      annotations: { readOnlyHint: true },
    },
    {
      name: META_USE_CLIENT,
      description:
        `Change the active client: the one calls run for when they don't name a client. This applies to every chat in this app, so only switch when the user asks to. ` +
        `To work on another client in this chat, don't switch: name it as client on ${META_SEARCH_TOOLS} and ${META_CALL_TOOL}. Pass the client's name as shown by ${META_LIST_CLIENTS}.`,
      inputSchema: {
        type: "object",
        properties: { client: { type: "string", description: 'The client\'s name, e.g. "Acme".' } },
        required: ["client"],
      },
    },
    {
      name: META_HELP,
      description:
        "Answers questions about Ringkeeper Connect itself: how it works, setting it up, adding a client or a tool, signing in or finding a key, " +
        "why a tool or an AI app isn't working, Restore, updates. Returns a guide, advice for the services the question names, and what is set up " +
        "on this computer right now (clients, their tools and whether each works, connected AI apps; never keys). Call it before answering such a " +
        "question, and answer from it in plain words. It only explains: changes are made by the user in the Ringkeeper Connect window.",
      inputSchema: {
        type: "object",
        properties: {
          question: { type: "string", description: 'The user\'s question, in their words, e.g. "How do I add Acme\'s Airtable?"' },
        },
      },
      annotations: { readOnlyHint: true },
    },
  ];
}

export function fixedModeTools(clientNames: string[]): Tool[] {
  return [
    ...metaTools(clientNames),
    {
      name: META_SEARCH_TOOLS,
      description:
        `${routingRule(clientNames)} Finds a client's tools (for example n8n workflows, Airtable bases or Notion pages) ` +
        `and returns each tool's name, what it does and its arguments. Call this first, then run the tool with ${META_CALL_TOOL} and the same client. ` +
        "Naming a client doesn't switch the active client, so other chats aren't affected.",
      inputSchema: {
        type: "object",
        properties: {
          client: { type: "string", description: "The client whose tools to find, by name. Leave out for the active client." },
          query: {
            type: "string",
            description: 'Words to match, e.g. "workflows" or "airtable bases". Leave empty to list every tool.',
          },
        },
      },
      annotations: { readOnlyHint: true },
    },
    {
      name: META_CALL_TOOL,
      description:
        `Runs one of a client's tools, found with ${META_SEARCH_TOOLS}. This is the only way to work on a client's accounts. ` +
        `Name the client the work is for: it runs for that client without switching the active client. Left out, it runs for the active client.`,
      inputSchema: {
        type: "object",
        properties: {
          client: { type: "string", description: "The client this call is for, by name. Leave out for the active client." },
          tool: { type: "string", description: `The tool's name exactly as ${META_SEARCH_TOOLS} returned it.` },
          arguments: { type: "object", description: "The tool's arguments.", additionalProperties: true },
          purpose: {
            type: "string",
            description:
              "What this call is for, in a few plain words. If the client only runs what the user approves on their Ringkeeper Board, it's shown to the user there. It never approves anything.",
          },
          board_session: {
            type: "string",
            description: "The Ringkeeper Board session id this work belongs to, if any. It only links an approval request to that session; it never approves anything.",
          },
          approval_scope: {
            type: "string",
            enum: ["once", "until_revoked"],
            description:
              "If the call needs the user's approval on their Ringkeeper Board: ask for this one call only (once, the default) or for this action on this connection until they revoke it. The user decides.",
          },
        },
        required: ["tool"],
      },
    },
  ];
}
