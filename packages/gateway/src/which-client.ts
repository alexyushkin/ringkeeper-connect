// Which client a tool call runs for. A call may name a client; if it doesn't, it runs for the
// active client. Naming another client runs that client's tool without switching (so a
// scheduled task can work on one client while a chat is open on another), unless that client
// is set so AI apps must switch to it first. Every rule a call is checked against (what the AI
// may do, which actions are chosen) is the named client's, never the active one's.
import { findClient, type ClientConfig, type GatewayConfig } from "./config.js";

export type ClientChoice =
  | {
      ok: true;
      client: ClientConfig;
      /** It isn't the active client: the result says so. */
      notActive: boolean;
      /** The active client, when there is one. */
      active?: ClientConfig;
    }
  | {
      ok: false;
      /** Plain words for the AI and the user. */
      message: string;
      /** Why, for the log and "What AI apps did". */
      reason: "no_clients" | "unknown" | "archived" | "switch_first";
      /** The client named, when it exists (switch_first). */
      client?: ClientConfig;
    };

function names(config: GatewayConfig): string {
  return config.clients.map((c) => c.name).join(", ");
}

/** The client a call runs for. `named` is what the call said (a client's name or id), or nothing. */
export function chooseClient(config: GatewayConfig, activeId: string | null, named: unknown): ClientChoice {
  const active = activeId ? config.clients.find((c) => c.id === activeId) : undefined;
  const wanted = typeof named === "string" ? named.trim() : "";
  if (!config.clients.length) return { ok: false, reason: "no_clients", message: "No clients are set up yet. Add one in Ringkeeper Connect, then try again." };
  if (!wanted) {
    if (!active) return { ok: false, reason: "no_clients", message: "No clients are set up yet. Add one in Ringkeeper Connect, then try again." };
    return { ok: true, client: active, notActive: false, active };
  }
  const client = findClient(config, wanted);
  if (!client) {
    const archived = (config.archivedClients ?? []).find((n) => n.trim().toLowerCase() === wanted.toLowerCase());
    if (archived) {
      return {
        ok: false,
        reason: "archived",
        message: `${archived} is archived in Ringkeeper Connect, so nothing was run. Tell the user: they can bring it back there (Show archived, then Bring back).`,
      };
    }
    return {
      ok: false,
      reason: "unknown",
      message: `There's no client called "${wanted}" in Ringkeeper Connect, so nothing was run. The clients are: ${names(config)}.`,
    };
  }
  if (active && client.id === active.id) return { ok: true, client, notActive: false, active };
  if (client.switchFirst) {
    return {
      ok: false,
      reason: "switch_first",
      client,
      message:
        `${client.name} is set so AI apps must switch to it before using it, and the active client is ${active?.name ?? "none"}. Nothing was run. ` +
        `Ask the user before calling ringkeeper_use_client: switching changes the client for every chat in this app.`,
    };
  }
  return { ok: true, client, notActive: true, active };
}

/** The line a result starts with: whose tool ran, and a note when that isn't the active client. */
export function resultLabel(client: ClientConfig, connName: string, notActive: boolean, active?: ClientConfig): string {
  const label = `[Client: ${client.name} · ${connName}]`;
  if (!notActive) return label;
  return `${label}\nRan for ${client.name}; the active client is ${active?.name ?? "none"}.`;
}
