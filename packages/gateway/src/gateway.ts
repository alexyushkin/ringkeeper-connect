// The gateway: one MCP endpoint on 127.0.0.1 that shows the active client's
// tools and routes each call to that client's upstream connection.
import http from "node:http";
import { randomUUID, timingSafeEqual } from "node:crypto";
import type { AddressInfo } from "node:net";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  isInitializeRequest,
  type CallToolResult,
  type JSONRPCMessage,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";
import {
  BUILTIN_TOOLS_COMMAND,
  EVERY_CLIENT_ID,
  TOOL_PREFIX_SEPARATOR,
  connectionFingerprint,
  findClient,
  type ClientConfig,
  type ConnectionConfig,
  type GatewayConfig,
} from "./config.js";
import { Upstream, type UpstreamEnv, type UpstreamStatus } from "./upstream.js";
import { originalArguments, safeInputSchema } from "./schema-names.js";
import { nullLogger, type Logger } from "./log.js";
import { DEFAULT_GUARD, aboutAction, actionKind, knownRead, offersAction, type ActionKind, type Activity } from "./guard.js";
import { BOARD_CHECK_MS, askBoard, reportToBoard } from "./board.js";
import { chooseClient, resultLabel } from "./which-client.js";
import { neverMessage, onNeverList } from "./never.js";
import { GoogleUsage, googleProduct, googleToolLabel, isThrottled, throttleNotice, type UsageToday } from "./google-workspace.js";
import {
  META_CALL_TOOL,
  META_HELP,
  META_LIST_CLIENTS,
  META_SEARCH_TOOLS,
  META_USE_CLIENT,
  fixedModeTools,
  serverInstructions,
  toolModeFor,
  type ToolMode,
} from "./meta-tools.js";

export const CLIENT_ARG = "ringkeeper_client";

/** Defined (as true) only by the release build of the desktop app. */
declare const __RINGKEEPER_RELEASE__: boolean | undefined;

/**
 * What the person is asked before a deletion. The first line becomes the headline (after the
 * client's name); the rest is shown below it. What the AI sent is shown as plain lines
 * ("• id: c-1"), shortened, so the person can see what would go. It is shown on this computer
 * only and never written to the log.
 */
export function deleteQuestion(tool: string, args: Record<string, unknown>): string {
  const lines: string[] = [];
  for (const [key, value] of Object.entries(args ?? {})) {
    if (value === undefined || value === null || value === "") continue;
    let shown: string;
    if (typeof value === "string") shown = value;
    else if (typeof value === "number" || typeof value === "boolean") shown = String(value);
    else if (Array.isArray(value) && value.every((v) => typeof v === "string" || typeof v === "number")) shown = value.join(", ");
    else {
      try {
        shown = JSON.stringify(value);
      } catch {
        continue;
      }
    }
    if (shown.length > 160) shown = `${shown.slice(0, 160)}…`;
    lines.push(`• ${key.replace(/_/g, " ")}: ${shown}`);
    if (lines.length === 8) break;
  }
  return `Let the AI run "${tool}"?\n\nIt looks like this deletes or removes something, and that usually can't be undone.${lines.length ? `\n\nWhat it sent:\n${lines.join("\n")}` : ""}`;
}

/** Marks a built-in tool that asks the person itself before it deletes (packages/tools ASKS_FIRST_META). */
const ASKS_FIRST_META = "ringkeeper/asks_first";
const VERSION = "0.1.0";
const UPSTREAM_WAIT_MS = 10_000;
const MAX_TOOL_NAME = 64;

export interface GatewayTimings {
  /** Stop a non-active client's connections after this long unused. */
  upstreamIdleMs: number;
  /** Forget a host session with no open stream after this long without requests. */
  sessionIdleMs: number;
  /** How often to check for both. */
  sweepMs: number;
  /**
   * How long a call waits for its tool to start. Claude Desktop gives up on a call after about
   * 60 seconds, so this stays under it; Claude Code waits far longer (startWaitLongMs).
   */
  startWaitMs: number;
  /** The same, for AI apps that wait longer (Claude Code). */
  startWaitLongMs: number;
  /** Most programs on this computer for clients other than the active one (MAX_OTHER_PROGRAMS). */
  maxOtherPrograms: number;
  /** How long the user's Ringkeeper Board may take to answer a check before the call is blocked. */
  boardCheckMs: number;
}

const DEFAULT_TIMINGS: GatewayTimings = {
  upstreamIdleMs: 10 * 60_000,
  sessionIdleMs: 30 * 60_000,
  sweepMs: 60_000,
  startWaitMs: 50_000,
  startWaitLongMs: 180_000,
  maxOtherPrograms: 12,
  boardCheckMs: BOARD_CHECK_MS,
};

/** AI apps (clientInfo.name) known to wait minutes for a tool call, not about a minute. */
const PATIENT_HOSTS = ["claude-code"];

/**
 * At most this many programs on this computer for clients other than the active one. Past it,
 * the one used longest ago is stopped (it starts again when it's next needed). The active
 * client's own keep running; web tools (n8n, Notion) aren't programs here and don't count.
 */
export const MAX_OTHER_PROGRAMS = DEFAULT_TIMINGS.maxOtherPrograms;

/** Who changed the active client. */
export type SwitchSource = { by: "app" } | { by: "ai"; host: string };

export interface ConnectionStatus {
  clientId: string;
  connectionId: string;
  status: UpstreamStatus;
  /** Plain-language problem, if any. */
  problem?: string;
  /** All the actions it has (once it has started). */
  tools: number;
  /** The ones the AI apps get, after the user's choice. */
  offered: number;
  /** One of Google's own servers: today's requests through its Google app, for this product. */
  googleUsage?: UsageToday & { product: string; appName: string };
}

/** One of a tool's actions, for choosing which ones the AI apps get. */
export interface ActionInfo {
  name: string;
  /** What the tool says it does, shortened. */
  description: string;
  kind: ActionKind;
}

/** Stands for the tools every client gets, as their owner. */
const EVERY_OWNER: ClientConfig = { id: EVERY_CLIENT_ID, name: "every client", connections: [] };

export interface GatewayOptions {
  config: GatewayConfig;
  activeClientId: string | null;
  token: string;
  /** Preferred port (picked once at install). Falls back to a free one if taken. */
  port: number;
  log?: Logger;
  onActiveClientChanged?: (clientId: string, source: SwitchSource) => void;
  onStatusChanged?: () => void;
  timings?: Partial<GatewayTimings>;
  /** Bundled Node/uv and the OAuth sign-in store, for upstream connections. */
  upstreamEnv?: UpstreamEnv;
  /**
   * An AI app connected and introduced itself: proof that it really uses us.
   * `app` comes from the bridge (which knows which app launched it), or from
   * the name the app reports; `hostName` is that reported name.
   */
  onAppContact?: (contact: { app?: string; hostName?: string; at: number }) => void;
  /**
   * Answers ringkeeper_help: a guide plus what's set up on this computer. Must
   * never include a key. `host` is the AI app asking, by the name people know.
   */
  help?: (request: { question: string; host: string }) => string | Promise<string>;
  /** Something was done, or refused, for a client. Never carries what was sent or returned. */
  onActivity?: (activity: Activity) => void;
  /** Requests to Google's own servers today, per Google app and product (google-workspace.ts). */
  googleUsage?: GoogleUsage;
  /** A Google app's name as the user gave it, by its id. */
  appName?: (appId: string) => string | undefined;
}

interface Session {
  id: string;
  server: Server;
  transport: StreamableHTTPServerTransport;
  hostName?: string;
  host?: string;
  mode: ToolMode;
  /** Whether the host currently holds its listening (GET) stream open. */
  streamOpen: boolean;
  /** A tools-changed notice the host hasn't received yet. */
  pendingListChanged: boolean;
  lastSeen: number;
}

const LIST_CHANGED = { method: "notifications/tools/list_changed" as const };

/** The name people know each AI app by. */
export function hostLabel(hostName: string | undefined): string {
  if (!hostName) return "An AI app";
  if (hostName === "claude-code") return "Claude Code";
  if (hostName.startsWith("cursor")) return "Cursor";
  if (hostName === "claude-ai" || hostName.startsWith("local-agent-mode-")) return "Claude Desktop";
  return hostName;
}

export class Gateway {
  private upstreams: Upstream[] = [];
  private readonly sessions = new Map<string, Session>();
  private httpServer?: http.Server;
  private activeClientId: string | null;
  private config: GatewayConfig;
  private readonly log: Logger;
  private readonly timings: GatewayTimings;
  private sweepTimer?: NodeJS.Timeout;
  port = 0;
  usedFallbackPort = false;

  constructor(private readonly opts: GatewayOptions) {
    this.log = opts.log ?? nullLogger;
    this.config = opts.config;
    this.timings = { ...DEFAULT_TIMINGS, ...(opts.timings ?? {}) };
    this.activeClientId = this.pickActive(opts.activeClientId);
  }

  private pickActive(wanted: string | null): string | null {
    if (wanted && findClient(this.config, wanted)) return findClient(this.config, wanted)!.id;
    return this.config.clients[0]?.id ?? null;
  }

  get activeClient(): ClientConfig | undefined {
    return this.config.clients.find((c) => c.id === this.activeClientId);
  }

  get options() {
    return this.config.options;
  }

  async start(): Promise<number> {
    this.syncUpstreams();
    this.prewarmActive();
    this.port = await this.listen(this.opts.port);
    this.sweepTimer = setInterval(() => this.sweep(), this.timings.sweepMs);
    this.sweepTimer.unref();
    this.log({ ev: "gateway_started", port: this.port, fallback: this.usedFallbackPort, active: this.activeClientId });
    return this.port;
  }

  async stop(): Promise<void> {
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    for (const s of this.sessions.values()) await s.transport.close().catch(() => {});
    this.sessions.clear();
    await Promise.all(this.upstreams.map((u) => u.stop()));
    await new Promise<void>((r) => (this.httpServer ? this.httpServer.close(() => r()) : r()));
    this.httpServer?.closeAllConnections?.();
  }

  // ---------- config ----------

  /**
   * Take a new config (clients, connections, keys or settings changed).
   * Connections whose settings didn't change keep running.
   */
  applyConfig(config: GatewayConfig, activeClientId?: string | null): void {
    this.config = config;
    const wanted = activeClientId === undefined ? this.activeClientId : activeClientId;
    const before = this.activeClientId;
    this.activeClientId = this.pickActive(wanted);
    this.syncUpstreams();
    this.prewarmActive();
    this.log({ ev: "config_applied", clients: config.clients.length, active: this.activeClientId });
    if (before !== this.activeClientId && this.activeClientId) {
      this.opts.onActiveClientChanged?.(this.activeClientId, { by: "app" });
    }
    this.notifyToolsChanged("config_changed");
    this.opts.onStatusChanged?.();
  }

  private syncUpstreams(): void {
    const next: Upstream[] = [];
    const keep = new Set<Upstream>();
    const owners = [...this.config.clients, ...(this.config.everyClient?.length ? [{ ...EVERY_OWNER, connections: this.config.everyClient }] : [])];
    for (const client of owners) {
      for (const conn of client.connections) {
        // Turned off: kept in the app, but nothing runs.
        if (conn.off) continue;
        const existing = this.upstreams.find(
          (u) =>
            u.owner.id === client.id &&
            u.conn.id === conn.id &&
            connectionFingerprint(u.conn) === connectionFingerprint(conn),
        );
        if (existing) {
          // Same settings: keep it running, but pick up renamed client/connection and the actions chosen.
          Object.assign(existing.owner, { name: client.name });
          // The environment and the never list too: the board hears the one, the gateway checks the other on the next call.
          Object.assign(existing.conn, { name: conn.name, actions: conn.actions, environment: conn.environment, never: conn.never });
          keep.add(existing);
          next.push(existing);
        } else {
          next.push(new Upstream({ ...client }, conn, (u) => this.onUpstreamChanged(u), this.log, this.opts.upstreamEnv));
        }
      }
    }
    for (const u of this.upstreams) if (!keep.has(u)) void u.stop();
    this.upstreams = next;
  }

  /** Start one connection afresh (after the user signs in again, say). */
  restartConnection(clientId: string, connectionId: string): void {
    const i = this.upstreams.findIndex((u) => u.owner.id === clientId && u.conn.id === connectionId);
    const old = this.upstreams[i];
    if (!old) return;
    const fresh = new Upstream(old.owner, old.conn, (u) => this.onUpstreamChanged(u), this.log, this.opts.upstreamEnv);
    this.upstreams[i] = fresh;
    void old.stop();
    if (clientId === this.activeClientId) void fresh.ensureStarted();
    this.opts.onStatusChanged?.();
  }

  private prewarmActive(): void {
    for (const u of this.activeUpstreams()) void u.ensureStarted();
  }

  // ---------- active client ----------

  /** `from` is the session that asked for the switch (an AI app); it gets the notice inline with its reply. */
  setActiveClient(idOrName: string, from?: Session): ClientConfig {
    const client = findClient(this.config, idOrName);
    if (!client) {
      const names = this.config.clients.map((c) => c.name).join(", ");
      throw new UserFacingError(
        names ? `There's no client called "${idOrName}". The clients are: ${names}.` : "No clients are set up yet. Add one in Ringkeeper Connect.",
      );
    }
    if (client.id !== this.activeClientId) {
      this.activeClientId = client.id;
      const source: SwitchSource = from ? { by: "ai", host: hostLabel(from.hostName) } : { by: "app" };
      this.log({ ev: "active_client_changed", active: client.id, by: source.by, host: from?.hostName });
      this.prewarmActive();
      this.opts.onActiveClientChanged?.(client.id, source);
      this.notifyToolsChanged("active_client_changed", from);
      this.opts.onStatusChanged?.();
    }
    return client;
  }

  private onUpstreamChanged(u: Upstream): void {
    if (u.owner.id === this.activeClientId || u.owner.id === EVERY_CLIENT_ID) this.notifyToolsChanged(`upstream:${u.conn.id}`);
    this.opts.onStatusChanged?.();
  }

  // Notices sent while a host has no listening stream open are dropped by the
  // transport, so remember them and deliver on the next stream or request.
  private notifyToolsChanged(reason: string, skip?: Session): void {
    for (const s of this.sessions.values()) {
      // Fixed-mode tool lists never change, so there's nothing to tell those hosts.
      if (s === skip || s.mode === "fixed") continue;
      if (!s.streamOpen) {
        s.pendingListChanged = true;
        this.log({ ev: "list_changed_pending", session: short(s.id), reason });
        continue;
      }
      this.sendListChanged(s, reason);
    }
  }

  private sendListChanged(s: Session, reason: string): void {
    s.pendingListChanged = false;
    this.log({ ev: "send_list_changed", session: short(s.id), reason });
    s.server.notification(LIST_CHANGED).catch((err) => {
      s.pendingListChanged = true;
      this.log({ ev: "send_list_changed_failed", session: short(s.id), error: String(err) });
    });
  }

  // ---------- housekeeping ----------

  /** Park idle connections of other clients and forget abandoned host sessions. */
  sweep(now = Date.now()): void {
    for (const u of this.upstreams) {
      if (this.isOther(u) && u.status === "ready" && u.busy === 0 && now - u.lastUsed > this.timings.upstreamIdleMs) {
        void u.park().then(() => this.opts.onStatusChanged?.());
      }
    }
    this.enforceProgramCap();
    for (const s of [...this.sessions.values()]) {
      if (!s.streamOpen && now - s.lastSeen > this.timings.sessionIdleMs) {
        this.log({ ev: "session_expired", session: short(s.id), host: s.hostName });
        this.sessions.delete(s.id);
        void s.transport.close().catch(() => {});
      }
    }
  }

  /** A connection of a client that isn't the active one (not one every client gets). */
  private isOther(u: Upstream): boolean {
    return u.owner.id !== this.activeClientId && u.owner.id !== EVERY_CLIENT_ID;
  }

  /** Keep other clients' programs on this computer to MAX_OTHER_PROGRAMS: stop the ones used longest ago. */
  private enforceProgramCap(): void {
    const running = this.upstreams.filter((u) => this.isOther(u) && u.conn.kind !== "remote" && (u.status === "ready" || u.status === "starting"));
    let over = running.length - this.timings.maxOtherPrograms;
    if (over <= 0) return;
    const parkable = running.filter((u) => u.status === "ready" && u.busy === 0).sort((a, b) => a.lastUsed - b.lastUsed);
    for (const u of parkable) {
      if (over-- <= 0) break;
      this.log({ ev: "upstream_cap", client: u.owner.id, conn: u.conn.id });
      void u.park().then(() => this.opts.onStatusChanged?.());
    }
  }

  /** Whose tool this is, in the label the AI sees on each of its tools. */
  private toolLabel(u: Upstream, client: ClientConfig): string {
    const google = this.googleOf(u);
    if (google && u.owner.id !== EVERY_CLIENT_ID) return googleToolLabel(client.name, google.product);
    return `${u.owner.id === EVERY_CLIENT_ID ? `${u.conn.name}, for every client (now ${client.name})` : `${client.name}'s ${u.conn.name}`}, via Ringkeeper Connect`;
  }

  connectionStatuses(): ConnectionStatus[] {
    return this.upstreams.map((u) => {
      const google = this.googleOf(u);
      return {
        clientId: u.owner.id,
        connectionId: u.conn.id,
        status: u.status,
        problem: u.status === "error" || u.status === "needs_key" || u.status === "needs_signin" ? u.error : undefined,
        tools: u.tools.length,
        offered: u.tools.filter((t) => offersAction(u.conn.actions, t)).length,
        ...(google ? { googleUsage: { ...this.usage.get(google.appId, google.product.id), product: google.product.name, appName: google.appName } } : {}),
      };
    });
  }

  private get usage(): GoogleUsage {
    return (this.ownUsage ??= this.opts.googleUsage ?? new GoogleUsage());
  }
  private ownUsage?: GoogleUsage;

  /** One of Google's own servers, and the Google app it signs in through (whose quota it uses). */
  private googleOf(u: Upstream): { product: NonNullable<ReturnType<typeof googleProduct>>; appId: string; appName: string } | undefined {
    if (u.conn.kind !== "remote") return undefined;
    const product = googleProduct(u.conn.url);
    if (!product) return undefined;
    const appId = u.conn.oauth?.app ?? "";
    return { product, appId, appName: this.opts.appName?.(appId) ?? "your Google app" };
  }

  /**
   * All of a tool's actions, for choosing which ones the AI apps get. Starts the tool if it
   * isn't running (any client's; an unused one is stopped again later).
   */
  async actionsOf(clientId: string, connectionId: string, waitMs = 30_000): Promise<ActionInfo[]> {
    const u = this.upstreams.find((x) => x.owner.id === clientId && x.conn.id === connectionId);
    if (!u) {
      const conn = this.connectionConfig(clientId, connectionId);
      throw new UserFacingError(conn?.off ? `${conn.name} is turned off. Turn it on first.` : "That tool no longer exists. Close this window and open it again.");
    }
    await u.whenSettled(waitMs);
    if (u.status !== "ready") {
      throw new UserFacingError(u.error ?? `${u.conn.name} hasn't started yet, so its actions aren't known. Try again in a moment.`);
    }
    return u.tools.map((t) => ({ name: t.name, description: shorten(t.description ?? "", 240), kind: actionKind(t) }));
  }

  private connectionConfig(clientId: string, connectionId: string): ConnectionConfig | undefined {
    const list = clientId === EVERY_CLIENT_ID ? (this.config.everyClient ?? []) : (this.config.clients.find((c) => c.id === clientId)?.connections ?? []);
    return list.find((c) => c.id === connectionId);
  }

  // ---------- tools ----------

  private get clientNames(): string[] {
    return this.config.clients.map((c) => c.name);
  }

  modeForHost(hostName: string | undefined): ToolMode {
    return toolModeFor(hostName, this.options.dynamicHosts);
  }

  async listExposedTools(mode: ToolMode = "dynamic"): Promise<Tool[]> {
    // Both modes can reach any client through search and call; dynamic hosts also get the active client's tools directly.
    if (mode === "fixed") return fixedModeTools(this.clientNames);
    return [...fixedModeTools(this.clientNames), ...(await this.activeClientTools())];
  }

  /** A client's connections, then the ones every client gets. None for no client. */
  private clientUpstreams(clientId: string | null | undefined): Upstream[] {
    if (!clientId) return [];
    return [...this.upstreams.filter((u) => u.owner.id === clientId), ...this.upstreams.filter((u) => u.owner.id === EVERY_CLIENT_ID)];
  }

  /** The active client's connections, then the ones every client gets. None while there's no client. */
  private activeUpstreams(): Upstream[] {
    return this.clientUpstreams(this.activeClientId);
  }

  /** How long this AI app's call may wait for a tool to start. */
  private startWait(from?: Session): number {
    const host = from?.hostName ?? "";
    return PATIENT_HOSTS.some((h) => host === h || host.startsWith(`${h}-`)) ? this.timings.startWaitLongMs : this.timings.startWaitMs;
  }

  /**
   * Start a connection if it isn't running and wait for it, as long as the AI app waits for a
   * call. Still starting after that (a first start that downloads it): say so plainly rather
   * than fail, so the AI can simply try again.
   */
  private async waitForStart(u: Upstream, from?: Session): Promise<void> {
    const wasOther = this.isOther(u) && u.status !== "ready";
    await u.whenSettled(this.startWait(from));
    if (wasOther) this.enforceProgramCap();
    if (u.status === "starting") {
      this.log({ ev: "refused_still_starting", client: u.owner.id, conn: u.conn.id });
      throw new UserFacingError(
        `${u.conn.name} for ${u.owner.id === EVERY_CLIENT_ID ? "every client" : u.owner.name} is still starting (the first start can take a few minutes while it downloads what it needs). Nothing was run. Try the same call again in a minute.`,
      );
    }
  }

  /** The active client's tools, prefixed and labelled, as a dynamic-mode host sees them. */
  private async activeClientTools(withClientArg = this.options.requireClientArg): Promise<Tool[]> {
    const client = this.activeClient;
    if (!client) return [];
    return this.clientTools(client, withClientArg, UPSTREAM_WAIT_MS);
  }

  /** A client's tools, prefixed and labelled. Waits up to `waitMs` for its connections to start. */
  private async clientTools(client: ClientConfig, withClientArg: boolean, waitMs: number): Promise<Tool[]> {
    const mine = this.clientUpstreams(client.id);
    await Promise.all(mine.map((u) => u.whenSettled(waitMs)));
    const tools: Tool[] = [];
    for (const u of mine) {
      if (u.status !== "ready") continue;
      for (const t of u.tools) {
        if (!offersAction(u.conn.actions, t)) continue;
        const exposed = this.exposeTool(client, u, t, withClientArg);
        if (exposed.name.length > MAX_TOOL_NAME) {
          this.log({ ev: "tool_name_too_long", tool: exposed.name });
          continue;
        }
        tools.push(exposed);
      }
    }
    return tools;
  }

  private exposeTool(client: ClientConfig, u: Upstream, t: Tool, withClientArg: boolean): Tool {
    // Input names AI apps refuse (Twilio's "DateSent<") are shown under valid ones; see schema-names.ts.
    const inputSchema = structuredClone(safeInputSchema(t.inputSchema ?? { type: "object" }).schema) as Tool["inputSchema"];
    if (withClientArg) {
      inputSchema.properties = {
        ...(inputSchema.properties ?? {}),
        [CLIENT_ARG]: {
          type: "string",
          description:
            `The client this call is for, by name: usually ${client.name}, the active client. Naming another client runs that client's tool of the same name without switching, if it has one; otherwise use ${META_SEARCH_TOOLS} and ${META_CALL_TOOL} with that client.`,
        },
      };
      inputSchema.required = [...(inputSchema.required ?? []).filter((r) => r !== CLIENT_ARG), CLIENT_ARG];
    }
    return {
      ...t,
      name: `${u.conn.id}${TOOL_PREFIX_SEPARATOR}${t.name}`,
      description: `[${this.toolLabel(u, client)}] ${t.description ?? ""}`.trim(),
      inputSchema,
    };
  }

  /** Plain lines about a client's connections that aren't working. */
  private problemsOf(clientId: string | null | undefined): string[] {
    return this.clientUpstreams(clientId)
      .filter((u) => (u.status === "error" || u.status === "needs_key" || u.status === "needs_signin") && u.error)
      .map((u) => u.error!);
  }

  /** Plain lines about connections of the active client that aren't working. */
  private activeProblems(): string[] {
    return this.problemsOf(this.activeClientId);
  }

  async callTool(name: string, args: Record<string, unknown>, from?: Session): Promise<CallToolResult> {
    try {
      if (name === META_LIST_CLIENTS) return this.listClientsResult();
      if (name === META_HELP) {
        const question = typeof args.question === "string" ? args.question.slice(0, 2000) : "";
        this.log({ ev: "help_asked", host: from?.hostName });
        if (!this.opts.help) return text("Ringkeeper Connect's help isn't available here. Open the Ringkeeper Connect window and click How it works.");
        return text(await this.opts.help({ question, host: hostLabel(from?.hostName) }));
      }
      if (name === META_USE_CLIENT) {
        const wanted = typeof args.client === "string" ? args.client : "";
        const client = this.setActiveClient(wanted, from);
        const toolNames = (await this.activeClientTools(false)).map((t) => t.name);
        const how = from?.mode === "fixed" ? ` Find and run them with ${META_SEARCH_TOOLS} and ${META_CALL_TOOL}.` : "";
        const problems = this.activeProblems();
        return text(
          `${client.name} is now the active client, in every chat of this app: calls that don't name a client run for it. Its tools: ${toolNames.join(", ") || "none yet"}.${how}` +
            (problems.length ? `\nNot working right now: ${problems.join(" ")}` : ""),
        );
      }
      if (name === META_SEARCH_TOOLS) return await this.searchTools(typeof args.query === "string" ? args.query : "", args.client, from);
      if (name === META_CALL_TOOL) {
        const toolArgs = (args.arguments && typeof args.arguments === "object" ? args.arguments : {}) as Record<string, unknown>;
        // The chat's own words for the user's board: shown and linked there, never matched.
        const words = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
        const scope = words(args.approval_scope, 20).toLowerCase().replace(/[\s-]+/g, "_");
        const forBoard = {
          purpose: words(args.purpose, 1_000),
          debateId: words(args.board_session, 100),
          ...(scope === "once" || scope === "until_revoked" ? { scope: scope as "once" | "until_revoked" } : {}),
        };
        return await this.callProxied(typeof args.tool === "string" ? args.tool : "", toolArgs, { required: false, value: args.client, resolve: true }, from, forBoard);
      }
      const forwarded = { ...args };
      const claimed = forwarded[CLIENT_ARG];
      delete forwarded[CLIENT_ARG];
      return await this.callProxied(name, forwarded, { required: this.options.requireClientArg, value: claimed, resolve: false }, from);
    } catch (err) {
      if (err instanceof UserFacingError) return errorResult(err.message);
      this.log({ ev: "call_failed", tool: name, error: String(err).slice(0, 300) });
      return errorResult(`Something went wrong running ${name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private requireActive(): ClientConfig {
    const active = this.activeClient;
    if (!active) throw new UserFacingError("No clients are set up yet. Add one in Ringkeeper Connect, then try again.");
    return active;
  }

  /** Accept "list_bases" as well as "airtable_main__list_bases" when it's unambiguous for the client. */
  private async resolveToolName(tool: string, clientId: string, from?: Session): Promise<string> {
    if (tool.includes(TOOL_PREFIX_SEPARATOR)) return tool;
    const mine = this.clientUpstreams(clientId);
    await Promise.all(mine.map((u) => u.whenSettled(this.startWait(from))));
    const matches = mine.filter((u) => u.tools.some((t) => t.name === tool && offersAction(u.conn.actions, t)));
    return matches.length === 1 ? `${matches[0]!.conn.id}${TOOL_PREFIX_SEPARATOR}${tool}` : tool;
  }

  /**
   * The connection whose never list has this tool, from the settings alone (nothing is started).
   * "orders__delete_project" is checked against Orders; a bare "delete_project" against every
   * connection of the client and every tool for every client.
   */
  private neverListed(rawName: string, client: ClientConfig): { conn: ConnectionConfig; shared: boolean; toolName: string } | undefined {
    const all = [...client.connections.map((conn) => ({ conn, shared: false })), ...(this.config.everyClient ?? []).map((conn) => ({ conn, shared: true }))];
    const sepAt = rawName.indexOf(TOOL_PREFIX_SEPARATOR);
    if (sepAt > 0) {
      const owner = all.find((x) => x.conn.id === rawName.slice(0, sepAt));
      if (owner) {
        const toolName = rawName.slice(sepAt + TOOL_PREFIX_SEPARATOR.length);
        return onNeverList(owner.conn.never, toolName) ? { ...owner, toolName } : undefined;
      }
    }
    const hit = all.find((x) => onNeverList(x.conn.never, rawName));
    return hit ? { ...hit, toolName: rawName } : undefined;
  }

  private async searchTools(query: string, named: unknown, from?: Session): Promise<CallToolResult> {
    const choice = chooseClient(this.config, this.activeClientId, named);
    if (!choice.ok) {
      this.log({ ev: `refused_${choice.reason}`, tool: META_SEARCH_TOOLS });
      throw new UserFacingError(choice.message);
    }
    const { client, notActive, active } = choice;
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    // Another client's tools may not be running yet: wait for them as long as this AI app waits.
    const wait = notActive ? this.startWait(from) : UPSTREAM_WAIT_MS;
    const all = await this.clientTools(client, false, wait);
    if (notActive) this.enforceProgramCap();
    const starting = this.clientUpstreams(client.id).filter((u) => u.status === "starting").map((u) => u.conn.name);
    const hits = all.filter((t) => {
      const hay = `${t.name} ${t.description ?? ""}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    });
    const shown = hits.length ? hits : all;
    const whose = notActive ? `${client.name} (not the active client; the active client is ${active?.name ?? "none"})` : `${client.name} (the active client)`;
    const header = hits.length || !words.length ? `Tools for ${whose}:` : `No ${client.name} tool matched "${query}", so here are all of them, for ${whose}:`;
    // Judged by the action's own name: the connection's id in front of it says nothing about what it does.
    const ownName = (name: string) => name.slice(name.indexOf(TOOL_PREFIX_SEPARATOR) + TOOL_PREFIX_SEPARATOR.length);
    const list = shown.map((t) => ({ name: t.name, description: t.description, arguments: t.inputSchema, ...aboutAction({ name: ownName(t.name), annotations: t.annotations }) }));
    const problems = this.problemsOf(client.id);
    return {
      content: [
        { type: "text", text: `[Client: ${client.name}]` },
        {
          type: "text",
          text:
            `${header}\n${JSON.stringify(list, null, 1)}\n\nRun one with ${META_CALL_TOOL} (client: "${client.name}").` +
            (starting.length ? `\nStill starting (try again in a minute for these): ${starting.join(", ")}.` : "") +
            (problems.length ? `\nNot working right now (tell the user; don't use another connector instead): ${problems.join(" ")}` : ""),
        },
      ],
      _meta: { "ringkeeper/client": client.id },
    };
  }

  private async callProxied(
    rawName: string,
    args: Record<string, unknown>,
    claim: { required: boolean; value: unknown; resolve: boolean },
    from?: Session,
    forBoard: { purpose?: string; debateId?: string; scope?: "once" | "until_revoked" } = {},
  ): Promise<CallToolResult> {
    const sepAt = rawName.indexOf(TOOL_PREFIX_SEPARATOR);
    const claimed = typeof claim.value === "string" ? claim.value.trim() : "";
    if (claim.required && !claimed) {
      const active = this.requireActive();
      this.log({ ev: "refused_client_arg_missing", tool: rawName, active: active.id });
      throw new UserFacingError(`Say which client this is for (the active client is ${active.name}).`);
    }
    const choice = chooseClient(this.config, this.activeClientId, claimed);
    if (!choice.ok) {
      this.log({ ev: `refused_${choice.reason}`, tool: rawName, active: this.activeClientId, claimed });
      if (choice.client) {
        // Kept in "What AI apps did", under the client it was for, so the user sees what was asked.
        const connId = sepAt > 0 ? rawName.slice(0, sepAt) : "";
        const conn = [...choice.client.connections, ...(this.config.everyClient ?? [])].find((c) => c.id === connId);
        const toolName = sepAt > 0 ? rawName.slice(sepAt + TOOL_PREFIX_SEPARATOR.length) : rawName;
        this.noteActivity({ clientId: choice.client.id, connectionId: connId, connectionName: conn?.name ?? connId, tool: toolName, kind: actionKind({ name: toolName }), from, outcome: "switch_first", notActive: true });
      }
      throw new UserFacingError(choice.message);
    }
    const { client, notActive, active } = choice;

    // The never list comes first: before any connection is started or asked for its tools, before the
    // board and before any question, in every guard mode. Nothing is sent anywhere.
    const never = this.neverListed(rawName, client);
    if (never) {
      const { conn, shared, toolName } = never;
      const env = conn.environment ?? "production";
      this.log({ ev: "refused_never_list", tool: rawName, client: client.id, conn: conn.id });
      this.noteActivity({
        clientId: client.id,
        connectionId: conn.id,
        connectionName: shared ? `${conn.name} (for every client)` : conn.name,
        tool: toolName,
        kind: actionKind({ name: toolName }),
        from,
        outcome: "never_list",
        notActive,
      });
      // An answer for the chat, not an error it might retry.
      return labelResult(text(neverMessage(toolName, shared ? `${conn.name} (for every client, ${env})` : `${conn.name} (${env})`)), client, shared ? `${conn.name}, for every client` : conn.name, notActive, active);
    }

    const name = claim.resolve ? await this.resolveToolName(rawName, client.id, from) : rawName;
    const sep = name.indexOf(TOOL_PREFIX_SEPARATOR);
    const connId = sep > 0 ? name.slice(0, sep) : "";
    const toolName = sep > 0 ? name.slice(sep + TOOL_PREFIX_SEPARATOR.length) : name;
    const upstream = this.clientUpstreams(client.id).find((u) => u.conn.id === connId);
    // Not running yet (another client's tool, or one that stopped when unused): wait for it to start.
    if (upstream) await this.waitForStart(upstream, from);

    if (upstream && (upstream.status === "error" || upstream.status === "needs_key" || upstream.status === "needs_signin")) {
      this.log({ ev: "refused_connection_not_working", tool: name, client: client.id, status: upstream.status });
      throw new UserFacingError(`${upstream.error} Nothing was run. Don't use another connector for ${client.name}'s data instead.`);
    }

    if (!upstream) {
      // Turned off by the user: say so, rather than "no such tool".
      const off = [...client.connections, ...(this.config.everyClient ?? [])].find((c) => c.id === connId && c.off);
      if (off) {
        this.log({ ev: "refused_connection_off", tool: name, client: client.id });
        throw new UserFacingError(
          `${off.name} is turned off in Ringkeeper Connect for ${client.name}, so ${name} wasn't run. Tell the user: they can turn it on in Ringkeeper Connect. Don't use another connector instead.`,
        );
      }
    }
    const hidden = upstream?.tools.find((t) => t.name === toolName && !offersAction(upstream.conn.actions, t));
    if (upstream && hidden) {
      this.log({ ev: "refused_action_not_offered", tool: name, client: client.id });
      throw new UserFacingError(
        `${name} isn't one of the actions chosen for ${client.name}'s ${upstream.conn.name} in Ringkeeper Connect, so it wasn't run. Tell the user: they can choose its actions in Ringkeeper Connect. Don't use another connector instead.`,
      );
    }

    if (!upstream || !upstream.tools.some((t) => t.name === toolName)) {
      // Don't start other clients' connections just to explain; their names are enough.
      const elsewhere = this.upstreams.find((u) => u.owner.id !== client.id && u.owner.id !== EVERY_CLIENT_ID && u.conn.id === connId);
      this.log({ ev: "refused_no_such_tool", tool: name, client: client.id, owner: elsewhere?.owner.id });
      if (elsewhere) {
        throw new UserFacingError(
          `${client.name} has no tool called ${name}; it belongs to ${elsewhere.owner.name}. Nothing was run. To run it for ${elsewhere.owner.name}, call ${META_CALL_TOOL} with client "${elsewhere.owner.name}" (no need to switch).`,
        );
      }
      throw new UserFacingError(
        `${client.name} has no tool called ${name || "that"}. Call ${META_SEARCH_TOOLS} with client "${client.name}" to see what's available, and don't use another connector instead.`,
      );
    }

    const tool = upstream.tools.find((t) => t.name === toolName)!;
    const kind = actionKind(tool);
    const shared = upstream.owner.id === EVERY_CLIENT_ID;
    // A tool for every client runs for the client the call is for, so it's listed, and asked about, under that client.
    const connLabel = shared ? `${upstream.conn.name} (for every client)` : upstream.conn.name;
    let checkId: string | undefined;
    const note = (outcome: Activity["outcome"]): void =>
      this.noteActivity({ clientId: client.id, connectionId: upstream.conn.id, connectionName: connLabel, tool: toolName, kind, from, outcome, notActive, ...(checkId ? { checkId } : {}) });

    const schema = tool.inputSchema;
    const original = schema ? (originalArguments(args, safeInputSchema(schema).map) as Record<string, unknown>) : args;

    // What this client allows (the client the call is for, not the active one). Ordinary changes are left to the AI app's own permission mode.
    const guard = client.guard ?? DEFAULT_GUARD;
    if (guard === "look_only" && kind !== "read") {
      this.log({ ev: "refused_look_only", tool: name, client: client.id, kind });
      note("look_only");
      throw new UserFacingError(
        `${client.name} is set to "Look only" in Ringkeeper Connect, so ${name} wasn't run and nothing was changed. Tell the user: they can change this on ${client.name}'s page in Ringkeeper Connect.`,
      );
    }
    // "Only what I approve on my board": anything not known to only read runs only on the board's clear yes.
    // This replaces asking before a delete, so nothing is asked about twice. Every failure blocks the call.
    const board = guard === "board_grant" && !knownRead(tool) ? this.config.board : undefined;
    if (guard === "board_grant" && !knownRead(tool)) {
      const blocked = (outcome: "not_approved" | "board_unreachable", message: string): CallToolResult => {
        this.log({ ev: outcome === "not_approved" ? "refused_not_approved" : "refused_board_unreachable", tool: name, client: client.id, kind, ...(checkId ? { checkId } : {}) });
        note(outcome);
        // Data for the chat, not an error to retry.
        return labelResult(text(message), client, connLabel, notActive, active);
      };
      if (!board) {
        return blocked(
          "board_unreachable",
          `${client.name} is set to "Only what I approve on my Ringkeeper Board" in Ringkeeper Connect, but no board is set up there, so ${name} wasn't run and nothing was changed. ` +
            "Tell the user: they can add their board's address and check key in Ringkeeper Connect's settings. Don't try another way to make the change.",
        );
      }
      const conn = upstream.conn;
      if (!client.uid || !conn.uid) {
        return blocked("board_unreachable", `Ringkeeper Connect has no board id for ${client.name}'s ${conn.name} yet, so ${name} wasn't run. Tell the user to restart Ringkeeper Connect.`);
      }
      const answer = await askBoard(
        board,
        {
          client: { id: client.uid, name: client.name },
          connection: { id: conn.uid, name: conn.name, ...(conn.environment ? { env: conn.environment } : {}) },
          action: toolName,
          args: original,
          ...forBoard,
        },
        { timeoutMs: this.timings.boardCheckMs },
      );
      if (!answer.allowed) {
        if (answer.reachable) checkId = answer.checkId;
        return blocked(answer.reachable ? "not_approved" : "board_unreachable", answer.message);
      }
      checkId = answer.checkId;
    }

    // A built-in tool that asks the person itself, in plainer words (Social's delete_post),
    // isn't asked about twice. Only Ringkeeper Connect's own tools are trusted to say so.
    const asksItself =
      upstream.conn.kind !== "remote" && upstream.conn.command === BUILTIN_TOOLS_COMMAND && tool._meta?.[ASKS_FIRST_META] === true && !!this.opts.upstreamEnv?.approve;
    if (guard === "ask_delete" && kind === "delete" && !asksItself) {
      const ask = this.opts.upstreamEnv?.approve;
      const allowed = ask
        ? await ask({ clientName: client.name, connectionName: connLabel, message: deleteQuestion(toolName, original) }).catch(() => false)
        : false;
      if (!allowed) {
        this.log({ ev: "refused_delete_not_allowed", tool: name, client: client.id, asked: !!ask });
        note("not_allowed");
        throw new UserFacingError(
          ask
            ? `The user didn't allow ${name} for ${client.name} in Ringkeeper Connect (it asks before anything is deleted). Nothing was deleted. Don't try another way: ask the user.`
            : `${name} would delete something for ${client.name}, and Ringkeeper Connect couldn't ask the user first. Nothing was deleted.`,
        );
      }
    }

    this.log({ ev: "call_proxied", tool: name, client: client.id, kind, notActive, ...(checkId ? { checkId } : {}) });
    // The board hears how an allowed call ended, without the call waiting for that.
    const report = (ran: "ok" | "failed", why = ""): void => {
      if (board && checkId) {
        const id = checkId;
        reportToBoard(board, id, ran, why, { onDone: (ok) => (ok ? undefined : this.log({ ev: "board_report_failed", checkId: id })) });
      }
    };
    let result: CallToolResult;
    const google = this.googleOf(upstream);
    const connLabelFor = shared ? `${upstream.conn.name}, for every client` : upstream.conn.name;
    // Google says plainly when it refuses a call for its limits: as a result, so the AI waits.
    const throttled = (said: string, usage: UsageToday): CallToolResult =>
      labelResult(text(throttleNotice({ product: google!.product, connectionLabel: client.name, appName: google!.appName, text: said, usage })), client, connLabelFor, notActive, active);
    try {
      result = await upstream.callTool(toolName, original);
    } catch (err) {
      const said = err instanceof Error ? err.message : String(err);
      note("failed");
      report("failed", google ? `Google's ${google.product.name} tool didn't answer.` : said);
      if (google && /HTTP|\b4\d\d\b|\b5\d\d\b/.test(said)) {
        const usage = this.usage.add(google.appId, google.product.id, toolName);
        if (isThrottled(said)) {
          this.log({ ev: "google_throttled", client: client.id, conn: upstream.conn.id, product: google.product.id });
          return throttled(said, usage);
        }
      }
      throw err;
    }
    if (google) {
      const usage = this.usage.add(google.appId, google.product.id, toolName);
      if (result.isError && isThrottled(firstText(result))) {
        this.log({ ev: "google_throttled", client: client.id, conn: upstream.conn.id, product: google.product.id });
        note("failed");
        report("failed", "Google's limit");
        return throttled(firstText(result), usage);
      }
    }
    note(result.isError ? "failed" : "ran");
    // Google's own failure wording can quote a message or a file: the board hears only that it failed.
    report(result.isError ? "failed" : "ok", result.isError ? (google ? `Google's ${google.product.name} tool said it failed.` : firstText(result)) : "");
    return labelResult(result, client, shared ? `${upstream.conn.name}, for every client` : upstream.conn.name, notActive, active);
  }

  private noteActivity(a: Omit<Activity, "at" | "app" | "notActive"> & { from?: Session; notActive: boolean }): void {
    const { from, notActive, ...rest } = a;
    try {
      this.opts.onActivity?.({ at: Date.now(), ...rest, app: hostLabel(from?.hostName), ...(notActive ? { notActive: true as const } : {}) });
    } catch {
      // Keeping the list must never break a call.
    }
  }

  private listClientsResult(): CallToolResult {
    if (!this.config.clients.length) return text("No clients are set up yet. Add one in Ringkeeper Connect.");
    const statusWord = (s: UpstreamStatus) =>
      s === "needs_key" ? "needs a key" : s === "needs_signin" ? "needs sign-in" : s === "error" ? "not working" : s === "ready" ? "ready" : "starts when needed";
    const lines = this.config.clients.map((c) => {
      const isActive = c.id === this.activeClientId;
      const conns =
        c.connections
          .map((x) => {
            if (x.off) return `${x.name}: turned off`;
            const u = this.upstreams.find((up) => up.owner.id === c.id && up.conn.id === x.id);
            return u && (isActive || u.status !== "idle") ? `${x.name}: ${statusWord(u.status)}` : x.name;
          })
          .join(", ") || "no connections yet";
      return `${isActive ? "* " : "  "}${c.name} (${conns})${isActive ? " ← active" : c.switchFirst ? " (switch to it first)" : ""}`;
    });
    const every = (this.config.everyClient ?? []).map((x) => {
      if (x.off) return `${x.name}: turned off`;
      const u = this.upstreams.find((up) => up.owner.id === EVERY_CLIENT_ID && up.conn.id === x.id);
      return u ? `${x.name}: ${statusWord(u.status)}` : x.name;
    });
    const problems = this.activeProblems();
    return text(
      `Clients in Ringkeeper Connect:\n${lines.join("\n")}` +
        (every.length ? `\n\nFor every client (whichever a call is for): ${every.join(", ")}` : "") +
        `\n\nTo work on a client, name it as client on ${META_SEARCH_TOOLS} and ${META_CALL_TOOL}: that doesn't switch, so other chats aren't affected` +
        ` (except clients marked "switch to it first"). Calls that don't name a client run for the active one. ${META_USE_CLIENT} changes the active client for every chat in this app: only switch when the user asks.` +
        (problems.length ? `\n\n${problems.join("\n")}` : ""),
    );
  }

  // ---------- HTTP ----------

  private listen(preferred: number): Promise<number> {
    const server = http.createServer((req, res) => {
      this.handleHttp(req, res).catch((err) => {
        this.log({ ev: "http_error", error: String(err) });
        if (!res.headersSent) sendJson(res, 500, { error: "Ringkeeper Connect hit an internal error." });
      });
    });
    this.httpServer = server;
    const tryPort = (port: number) =>
      new Promise<number>((resolve, reject) => {
        const onError = (err: NodeJS.ErrnoException) => {
          server.off("listening", onListening);
          reject(err);
        };
        const onListening = () => {
          server.off("error", onError);
          resolve((server.address() as AddressInfo).port);
        };
        server.once("error", onError);
        server.once("listening", onListening);
        server.listen(port, "127.0.0.1");
      });
    return tryPort(preferred).catch((err: NodeJS.ErrnoException) => {
      // EACCES happens on Windows when the port falls in an excluded range.
      if (err.code !== "EADDRINUSE" && err.code !== "EACCES") throw err;
      this.usedFallbackPort = true;
      this.log({ ev: "port_fallback", preferred, code: err.code });
      return tryPort(0);
    });
  }

  private authorized(req: http.IncomingMessage): boolean {
    const header = req.headers.authorization ?? "";
    const expected = `Bearer ${this.opts.token}`;
    const a = Buffer.from(header);
    const b = Buffer.from(expected);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  private async handleHttp(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/health") return sendJson(res, 200, { app: "ringkeeper-connect", version: VERSION });

    if (!this.authorized(req)) {
      this.log({ ev: "http_unauthorized", path: url.pathname, method: req.method });
      return sendJson(res, 401, { error: "Ringkeeper Connect didn't recognise this app. Reconnect it from Ringkeeper Connect." });
    }

    if (url.pathname.startsWith("/admin/")) return this.handleAdmin(url.pathname, req, res);
    if (url.pathname !== "/mcp") return sendJson(res, 404, { error: "Not found" });

    const sessionId = header(req, "mcp-session-id");
    const session = sessionId ? this.sessions.get(sessionId) : undefined;
    if (session) session.lastSeen = Date.now();
    this.log({ ev: "http", method: req.method, session: sessionId ? short(sessionId) : undefined, known: !!session });

    if (req.method === "POST") {
      const body = await readBody(req);
      if (session) return session.transport.handleRequest(req, res, body);
      if (!sessionId && isInitializeRequest(body)) return this.createSession(req, res, body);
      if (sessionId) return sendJsonRpcError(res, 404, "This session has ended. Reconnect to continue.");
      return sendJsonRpcError(res, 400, "Start with an initialize request.");
    }

    if (req.method === "GET" || req.method === "DELETE") {
      if (!session) return sendJsonRpcError(res, sessionId ? 404 : 400, "Unknown or missing session.");
      if (req.method === "GET") {
        session.streamOpen = true;
        res.on("close", () => {
          session.streamOpen = false;
          session.lastSeen = Date.now();
          this.log({ ev: "stream_closed", session: short(session.id) });
        });
        // Let the transport register the stream before flushing a held notice.
        if (session.pendingListChanged) setTimeout(() => session.streamOpen && this.sendListChanged(session, "flush_on_stream"), 100);
      }
      return session.transport.handleRequest(req, res);
    }

    res.writeHead(405, { Allow: "GET, POST, DELETE" }).end();
  }

  private async createSession(req: http.IncomingMessage, res: http.ServerResponse, body: unknown): Promise<void> {
    const hostName = (body as { params?: { clientInfo?: { name?: string } } }).params?.clientInfo?.name;
    // The bridge says which app launched it (RINGKEEPER_APP in that app's settings).
    const declaredApp = header(req, "x-ringkeeper-app");
    const mode = this.modeForHost(hostName);
    const session = {
      id: "",
      hostName,
      mode,
      streamOpen: false,
      pendingListChanged: false,
      lastSeen: Date.now(),
    } as unknown as Session;
    const server = this.createSessionServer(session);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      keepAliveMs: 15_000,
      onsessioninitialized: (id) => {
        session.id = id;
        this.sessions.set(id, session);
        this.log({ ev: "session_created", session: short(id), via: userAgentKind(req.headers["user-agent"]), host: hostName, mode });
      },
    });
    transport.onclose = () => {
      if (transport.sessionId && this.sessions.get(transport.sessionId) === session) {
        this.sessions.delete(transport.sessionId);
        this.log({ ev: "session_closed", session: short(transport.sessionId) });
      }
    };
    server.oninitialized = () => {
      const info = server.getClientVersion();
      session.host = info ? `${info.name} ${info.version}` : undefined;
      this.log({
        ev: "host_initialized",
        session: transport.sessionId ? short(transport.sessionId) : undefined,
        host: info,
        app: declaredApp,
        capabilities: server.getClientCapabilities(),
      });
      this.opts.onAppContact?.({ app: declaredApp, hostName: info?.name ?? hostName, at: Date.now() });
    };
    session.server = server;
    session.transport = transport;
    await server.connect(transport);
    // Log every inbound method so we can see whether a host re-fetches tools after list_changed.
    const orig = transport.onmessage;
    transport.onmessage = (msg: JSONRPCMessage, extra) => {
      if ("method" in msg) {
        const tool = msg.method === "tools/call" ? (msg.params as { name?: string } | undefined)?.name : undefined;
        this.log({ ev: "rpc_in", session: transport.sessionId ? short(transport.sessionId) : undefined, method: msg.method, tool });
      }
      orig?.(msg, extra);
    };
    await transport.handleRequest(req, res, body);
  }

  private createSessionServer(session: Session): Server {
    const server = new Server(
      { name: "ringkeeper-connect", title: "Ringkeeper Connect", version: VERSION },
      {
        capabilities: { tools: { listChanged: session.mode === "dynamic" } },
        instructions: serverInstructions(session.mode, this.clientNames),
      },
    );
    server.setRequestHandler(ListToolsRequestSchema, async () => {
      session.pendingListChanged = false;
      return { tools: await this.listExposedTools(session.mode) };
    });
    server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
      const name = request.params.name;
      const result = await this.callTool(name, (request.params.arguments ?? {}) as Record<string, unknown>, session);
      // Deliver the notice on this reply's own stream: it doesn't depend on the
      // host keeping a listening stream open.
      const switched = name === META_USE_CLIENT && !result.isError;
      if (session.mode === "dynamic" && (switched || session.pendingListChanged)) {
        session.pendingListChanged = false;
        this.log({ ev: "send_list_changed_inline", session: short(session.id), tool: name });
        await extra.sendNotification(LIST_CHANGED).catch(() => {});
      }
      return result;
    });
    return server;
  }

  private async handleAdmin(path: string, req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (path === "/admin/state" && req.method === "GET") {
      return sendJson(res, 200, this.state());
    }
    // The addresses that change something are for the spike scripts and tests only. The key that
    // reaches them is in a plain file any program on the computer can read, so a release build
    // leaves them out altogether (scripts/build-desktop.mjs --release); /admin/state only reads.
    if (typeof __RINGKEEPER_RELEASE__ === "undefined") {
      if (path === "/admin/active-client" && req.method === "POST") {
        const body = (await readBody(req)) as { client?: string } | undefined;
        try {
          const c = this.setActiveClient(body?.client ?? "");
          return sendJson(res, 200, { active: c.id });
        } catch (err) {
          return sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
        }
      }
      if (path === "/admin/options" && req.method === "POST") {
        const body = (await readBody(req)) as Partial<GatewayConfig["options"]> | undefined;
        const options = { ...this.options };
        if (body && typeof body.requireClientArg === "boolean") options.requireClientArg = body.requireClientArg;
        // Applies to sessions that start after the change.
        if (body && Array.isArray(body.dynamicHosts)) options.dynamicHosts = body.dynamicHosts.map(String);
        this.applyConfig({ ...this.config, options });
        return sendJson(res, 200, this.options);
      }
      if (path === "/admin/shutdown" && req.method === "POST") {
        sendJson(res, 200, { ok: true });
        setTimeout(() => process.emit("SIGTERM"), 50);
        return;
      }
    }
    return sendJson(res, 404, { error: "Not found" });
  }

  state() {
    return {
      port: this.port,
      active: this.activeClientId,
      options: this.options,
      sessions: [...this.sessions.values()].map((s) => ({ id: short(s.id), host: s.host, mode: s.mode, streamOpen: s.streamOpen })),
      upstreams: this.connectionStatuses(),
    };
  }
}

export class UserFacingError extends Error {}

function labelResult(result: CallToolResult, client: ClientConfig, connName: string, notActive = false, active?: ClientConfig): CallToolResult {
  const label = { type: "text" as const, text: resultLabel(client, connName, notActive, active) };
  return {
    ...result,
    content: [label, ...(result.content ?? [])],
    _meta: { ...(result._meta ?? {}), "ringkeeper/client": client.id },
  };
}

function shorten(s: string, max: number): string {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

function firstText(r: CallToolResult): string {
  const t = (r.content ?? []).find((c) => c.type === "text") as { text?: string } | undefined;
  return t?.text ?? "The service reported an error.";
}

function text(t: string): CallToolResult {
  return { content: [{ type: "text", text: t }] };
}

function errorResult(t: string): CallToolResult {
  return { content: [{ type: "text", text: t }], isError: true };
}

/** The bridge talks over Node's fetch ("node"); anything else is a host connecting directly. */
function userAgentKind(ua: string | undefined): string {
  if (!ua) return "unknown";
  return ua === "node" || ua.startsWith("node/") || ua.startsWith("undici") ? "bridge" : `direct (${ua.slice(0, 40)})`;
}

function short(id: string): string {
  return id.slice(0, 8);
}

function header(req: http.IncomingMessage, name: string): string | undefined {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v;
}

const MAX_BODY = 4 * 1024 * 1024;

async function readBody(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new Error("Request too large");
    chunks.push(chunk as Buffer);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
}

function sendJsonRpcError(res: http.ServerResponse, status: number, message: string): void {
  sendJson(res, status, { jsonrpc: "2.0", error: { code: -32000, message }, id: null });
}
