// One upstream connection for one client: a program the gateway launches, or
// a server on the web. Started on demand and stopped when idle.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport, getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport, StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { ElicitRequestSchema, ErrorCode, McpError, ToolListChangedNotificationSchema, type CallToolResult, type Tool } from "@modelcontextprotocol/sdk/types.js";
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js";
import { OAuthError } from "@modelcontextprotocol/sdk/server/auth/errors.js";
import type { ClientConfig, ConnectionConfig } from "./config.js";
import { InvalidClientError, UnauthorizedClientError } from "@modelcontextprotocol/sdk/server/auth/errors.js";
import {
  NeedsSignInError,
  ONLY_KNOWN,
  StoredOAuthProvider,
  appFromService,
  clientIdRefused,
  directAccessToken,
  signInUnclear,
  signInUnusable,
  type OAuthStateStore,
  type RegisteredApp,
} from "./oauth.js";
import { LoginCheckError, checkSignIn } from "./login-service.js";
import { BUILTIN_TOOLS_COMMAND } from "./config.js";
import { vendorName } from "./store/client-store.js";
import { resolveLaunch, type BundledRuntimes } from "./runtimes.js";
import type { Logger } from "./log.js";
import { appOnlyHelper } from "./app-only.js";
import { googleProduct } from "./google-workspace.js";
import fs from "node:fs";
import { isAbsolute, join } from "node:path";

export type UpstreamStatus = "idle" | "starting" | "ready" | "error" | "needs_key" | "needs_signin" | "stopped";

/** What upstreams need from the app around them. */
export interface UpstreamEnv {
  runtimes?: BundledRuntimes;
  oauthStore?: OAuthStateStore;
  /** Ringkeeper Connect's registered apps (Google, Microsoft), by id; those this build has. */
  apps?: Record<string, RegisteredApp>;
  /** Path of the built-in tools program (tools.mjs), run with the bundled Node. */
  toolsProgram?: string;
  /** Where built-in tools keep files of their own (Social's drafts): one folder per client and connection under it. */
  toolsDataDir?: string;
  /**
   * Asks the person to allow an action one of Ringkeeper Connect's own tools wants to take
   * (pausing ads). Resolves true only if they allowed it. Without it, such actions are refused.
   */
  approve?: (q: ApprovalRequest) => Promise<boolean>;
  /** How long a program may take to start and list its tools (tests make it short). */
  startTimeoutMs?: number;
}

/** An action waiting for the person's OK, and whose it is. */
export interface ApprovalRequest {
  clientName: string;
  connectionName: string;
  message: string;
}

/** How long a tool call may take when it may wait for the person's OK (the tools wait up to 2 minutes). */
const CALL_TIMEOUT_MS = 180_000;

/** Restart a program whose access token has less than this left, so it never runs with an expired one. */
const TOKEN_RENEW_BEFORE_MS = 2 * 60_000;

/**
 * How long a program may take to start and list its tools. Some download a lot the first time
 * (Twilio, ElevenLabs and Namecheap have taken close to 2 minutes), so this is well past that.
 * A call waits only part of it (see the gateway's startWaitMs); the start carries on behind.
 */
export const START_TIMEOUT_MS = 300_000;

/**
 * A web-based tool that couldn't be reached because of a momentary network problem (many tools
 * starting at once, a dropped connection): tried again this many times, this far apart, before
 * it's shown as not working. After that it keeps trying in the background, so the message
 * clears by itself once the network is back.
 */
const NETWORK_RETRIES_MS = [2_000, 5_000];
const NETWORK_ERROR = /fetch failed|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|socket hang up|network|UND_ERR/i;

/** After a failed start, wait this long before trying again on the next request. */
const RETRY_AFTER_MS = 30_000;

/**
 * Programs that only take a key as an argument (Twilio) get `${NAME}` there:
 * filled in from the connection's own settings (kept secret) just before
 * starting, so the key is never saved in the plain list of arguments. Only
 * the connection's own settings, never this computer's environment. Exported for tests.
 */
export function withSettings(args: string[], env: Record<string, string>): string[] {
  return args.map((a) => a.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (whole, name: string) => (Object.hasOwn(env, name) ? env[name]! : whole)));
}

/** Quick-tunnel services whose addresses are random and change on every restart. */
const TEMPORARY_HOSTS = [".trycloudflare.com", ".loca.lt"];

/** The address's host when it's one of those temporary ones. Exported for tests. */
export function temporaryHost(url: string): string | undefined {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return TEMPORARY_HOSTS.some((suffix) => host.endsWith(suffix)) ? host : undefined;
  } catch {
    return undefined;
  }
}

export class Upstream {
  status: UpstreamStatus = "idle";
  /** Plain-language problem, safe to show the user and the model. */
  error?: string;
  tools: Tool[] = [];
  lastUsed = 0;
  /** Calls running now: a busy connection is never stopped for being idle or over the limit. */
  busy = 0;
  private client?: Client;
  private starting?: Promise<void>;
  private failedAt = 0;
  private lastStartError = "";
  private retryTimer?: ReturnType<typeof setTimeout>;
  private stopped = false;
  private readonly secretsToRedact: string[];
  /** The last start failed because the sign-in service couldn't be asked: tried again by itself. */
  private loginUnclear = false;
  private oauth?: StoredOAuthProvider;
  /** Last lines the program printed, to explain a failed start (e.g. an offline download). */
  private stderrTail = "";
  /** When the access token a signed-in program was started with runs out. */
  private tokenExpiresAt?: number;

  constructor(
    readonly owner: ClientConfig,
    readonly conn: ConnectionConfig,
    private readonly onToolsChanged: (u: Upstream) => void,
    private readonly log: Logger,
    private readonly env: UpstreamEnv = {},
  ) {
    const values = conn.kind === "remote" ? Object.values(conn.headers ?? {}) : Object.values(conn.env ?? {});
    // A client secret can also travel as part of a Basic sign-in, or encoded in a form.
    const { clientId, clientSecret } = (conn.kind === "remote" ? conn.oauth : undefined) ?? {};
    const secret = clientSecret ? [clientSecret, encodeURIComponent(clientSecret), Buffer.from(`${clientId}:${clientSecret}`).toString("base64")] : [];
    this.secretsToRedact = [...values, ...secret].filter((v) => v.length >= 6);
    if (conn.missingKeys?.length) {
      this.status = "needs_key";
      this.error = `${conn.name} for ${owner.name} needs ${conn.missingKeys.join(" and ")}. Add it in Ringkeeper Connect under ${owner.name} > ${conn.name}.`;
    } else if (conn.oauth?.app && !env.apps?.[conn.oauth.app]) {
      // One of the user's own apps that's gone, a Ringkeeper Connect app for Google or Microsoft
      // (there's none any more: docs/SPEC.md), or an app this version doesn't know yet.
      this.status = "needs_signin";
      this.error = conn.oauth.app.includes(":")
        ? `${conn.name} for ${owner.name} signs in through a ${vendorName(conn.oauth.app)} app that isn't set up on this computer anymore. Add it again under "Your own apps" in Ringkeeper Connect.`
        : conn.oauth.app === "google" || conn.oauth.app === "microsoft"
          ? `${conn.name} for ${owner.name} signs in through a ${vendorName(conn.oauth.app)} app of your own now. In Ringkeeper Connect, set one up under "Your own apps", then remove this tool and add it again.`
          : `${conn.name} for ${owner.name} needs a newer version of Ringkeeper Connect. Update it, then sign in under ${owner.name} > ${conn.name}.`;
    } else if (conn.needsSignIn) {
      this.status = "needs_signin";
      this.error = this.signInMessage(false);
    }
  }

  private signInMessage(again: boolean): string {
    return `${this.conn.name} for ${this.owner.name} needs you to sign in${again ? " again" : ""}. Choose Sign in under ${this.owner.name} > ${this.conn.name} in Ringkeeper Connect.`;
  }

  private redact(text: string): string {
    let out = text;
    for (const s of this.secretsToRedact) out = out.split(s).join("•••");
    return out;
  }

  /** Start if not started (or retry a failed start after a pause). Resolves when settled. */
  ensureStarted(): Promise<void> {
    this.lastUsed = Date.now();
    if (this.starting) return this.starting;
    // A program started with an access token that's about to run out: restart it with a fresh one.
    if (this.status === "ready" && this.tokenExpiresAt !== undefined && this.tokenExpiresAt - Date.now() < TOKEN_RENEW_BEFORE_MS) {
      this.log({ ev: "upstream_token_renew", client: this.owner.id, conn: this.conn.id });
      this.starting = this.stop()
        .then(() => this.start())
        .finally(() => (this.starting = undefined));
      return this.starting;
    }
    if (this.status === "needs_key" || this.status === "needs_signin" || this.status === "ready") return Promise.resolve();
    if (this.status === "error" && Date.now() - this.failedAt < RETRY_AFTER_MS) return Promise.resolve();
    this.starting = this.start().finally(() => (this.starting = undefined));
    return this.starting;
  }

  /** Start and wait, but give up waiting after `timeoutMs` (the start carries on). */
  async whenSettled(timeoutMs: number): Promise<void> {
    await Promise.race([this.ensureStarted(), new Promise((r) => setTimeout(r, timeoutMs))]);
  }

  private async makeTransport(): Promise<Transport> {
    const c = this.conn;
    if (c.kind === "remote") {
      const headers = c.headers ?? {};
      if (c.transport === "sse") {
        return new SSEClientTransport(new URL(c.url), { requestInit: { headers }, eventSourceInit: { fetch: (u, init) => fetch(u, { ...init, headers: { ...(init?.headers as Record<string, string>), ...headers } }) } });
      }
      const app = c.oauth?.app ? this.env.apps?.[c.oauth.app] : c.oauth?.clientId ? appFromService(c.oauth.clientId, c.oauth.clientSecret) : undefined;
      this.oauth = c.oauth && this.env.oauthStore ? new StoredOAuthProvider(this.env.oauthStore, c.oauth.key, app, c.url) : undefined;
      return new StreamableHTTPClientTransport(new URL(c.url), { requestInit: { headers }, ...(this.oauth ? { authProvider: this.oauth, fetch: this.oauth.fetch } : {}) });
    }
    const env: Record<string, string> = { ...(c.env ?? {}) };
    let command = c.command;
    let args = c.args ?? [];
    if (command === BUILTIN_TOOLS_COMMAND) {
      if (!this.env.toolsProgram) throw new Error("built-in tools program missing");
      command = "node";
      args = [this.env.toolsProgram, ...args];
      // Each client's own folder, so one client's drafts are never another's.
      if (this.env.toolsDataDir) env.RINGKEEPER_TOOLS_DATA = join(this.env.toolsDataDir, this.owner.id, c.id);
    }
    if (c.oauth) {
      // Signed in through a registered app: a current access token, renewed first if it's about to run out.
      const app = c.oauth.app ? this.env.apps?.[c.oauth.app] : undefined;
      if (!app || !this.env.oauthStore) throw new NeedsSignInError();
      const fresh = await directAccessToken(this.env.oauthStore, c.oauth.key, app, c.oauth.scope);
      env.RINGKEEPER_ACCESS_TOKEN = fresh.token;
      this.secretsToRedact.push(fresh.token);
      this.tokenExpiresAt = fresh.expiresAt;
    }
    // npx / node / uvx run on the copies bundled with Ringkeeper Connect when present.
    const launch = resolveLaunch(command, withSettings(args, env), { ...getDefaultEnvironment(), ...env }, this.env.runtimes ?? {});
    const t = new StdioClientTransport({ command: launch.command, args: launch.args, env: launch.env, stderr: "pipe" });
    this.stderrTail = "";
    // Must drain stderr or a chatty server blocks once the pipe buffer fills.
    t.stderr?.on("data", (chunk: Buffer) => {
      const text = this.redact(chunk.toString());
      this.stderrTail = (this.stderrTail + text).slice(-2000);
      this.log({ ev: "upstream_stderr", client: this.owner.id, conn: this.conn.id, text: text.slice(0, 500) });
    });
    return t;
  }

  private async start(): Promise<void> {
    this.stopped = false;
    for (let attempt = 0; ; attempt++) {
      await this.startOnce();
      if (!this.networkFailure()) return;
      const wait = NETWORK_RETRIES_MS[attempt];
      if (wait === undefined) {
        this.retryLater();
        return;
      }
      this.log({ ev: "upstream_retry", client: this.owner.id, conn: this.conn.id, attempt: attempt + 1 });
      this.status = "starting";
      this.error = undefined;
      await new Promise((r) => setTimeout(r, wait));
      if (this.stopped) return;
    }
  }

  /** The last start of a web-based tool failed because the network didn't answer. */
  private networkFailure(): boolean {
    return this.conn.kind === "remote" && this.status === "error" && (this.loginUnclear || NETWORK_ERROR.test(this.lastStartError));
  }

  /** Try a web-based tool again in the background, so its message clears once the network is back. */
  private retryLater(): void {
    if (this.retryTimer) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      if (!this.stopped && this.status === "error") void this.ensureStarted().catch(() => {});
    }, RETRY_AFTER_MS + 1_000);
    this.retryTimer.unref?.();
  }

  private async startOnce(): Promise<void> {
    this.lastStartError = "";
    this.loginUnclear = false;
    this.status = "starting";
    this.error = undefined;
    // Only Ringkeeper Connect's own tools, and Google's own servers (which ask before sending,
    // sharing or deleting), may ask the person to allow something.
    const builtin = this.conn.kind !== "remote" && this.conn.command === BUILTIN_TOOLS_COMMAND;
    const google = this.conn.kind === "remote" && !!googleProduct(this.conn.url);
    const approve = builtin || google ? this.env.approve : undefined;
    const client = new Client({ name: "ringkeeper-connect", version: "0.1.0" }, { capabilities: approve ? { elicitation: { form: {} } } : {} });
    if (approve) {
      client.setRequestHandler(ElicitRequestSchema, async (req) => {
        const message = String((req.params as { message?: unknown }).message ?? "").slice(0, 4000);
        this.log({ ev: "approval_asked", client: this.owner.id, conn: this.conn.id });
        const allowed = await approve({ clientName: this.owner.name, connectionName: this.conn.name, message }).catch(() => false);
        this.log({ ev: "approval_answered", client: this.owner.id, conn: this.conn.id, allowed });
        return allowed ? { action: "accept", content: acceptedContent((req.params as { requestedSchema?: unknown }).requestedSchema) } : { action: "decline" };
      });
    }
    client.setNotificationHandler(ToolListChangedNotificationSchema, async () => {
      await this.refreshTools().catch(() => {});
      this.onToolsChanged(this);
    });
    client.onclose = () => {
      if (this.client === client && this.status === "ready") {
        this.status = "error";
        this.failedAt = Date.now();
        this.error = `${this.conn.name} for ${this.owner.name} stopped unexpectedly. It will restart the next time it's needed.`;
        this.client = undefined;
        this.log({ ev: "upstream_closed", client: this.owner.id, conn: this.conn.id });
        this.onToolsChanged(this);
      }
    };
    try {
      const timeout = this.env.startTimeoutMs ?? START_TIMEOUT_MS;
      await client.connect(await this.makeTransport(), { timeout });
      this.client = client;
      await this.refreshTools(timeout);
      this.status = "ready";
      this.log({ ev: "upstream_ready", client: this.owner.id, conn: this.conn.id, tools: this.tools.length });
    } catch (err) {
      await client.close().catch(() => {});
      this.client = undefined;
      const said = await this.signInProblem(err);
      if (said) {
        this.status = said.status;
        this.failedAt = Date.now();
        this.error = said.error;
        // Any refusal from the vendor's sign-in service (expired, revoked, unknown app) means: sign in again.
      } else if (err instanceof UnauthorizedError || err instanceof NeedsSignInError || (this.oauth && err instanceof OAuthError) || this.oauth?.needsSignIn) {
        this.status = "needs_signin";
        this.error = this.signInMessage(true);
      } else {
        this.status = "error";
        this.failedAt = Date.now();
        this.error = this.explain(err);
      }
      this.lastStartError = `${String(err)} ${String((err as { cause?: unknown })?.cause ?? "")}`;
      this.log({ ev: "upstream_error", client: this.owner.id, conn: this.conn.id, error: this.redact(String(err)).slice(0, 500) });
    } finally {
      this.onToolsChanged(this);
    }
  }

  /**
   * Why a web connection couldn't sign in, where the usual "sign in again" or "didn't accept the
   * key" would be wrong: no key and no sign-in set, a client ID turned down, or a sign-in
   * service that can't be used now. The words also reach AI apps, so they say where to go.
   */
  private async signInProblem(err: unknown): Promise<{ status: "error" | "needs_signin"; error: string } | undefined> {
    const c = this.conn;
    if (c.kind !== "remote") return undefined;
    const who = `${c.name} for ${this.owner.name}`;
    const where = `${this.owner.name} > ${c.name}`;
    const unclear = () => {
      this.loginUnclear = true;
      return { status: "error" as const, error: signInUnclear(who) };
    };
    if (err instanceof LoginCheckError) return err.why === "unclear" ? unclear() : { status: "error", error: signInUnusable(who) };
    if (this.oauth?.app?.fromService && (err instanceof InvalidClientError || err instanceof UnauthorizedClientError)) return { status: "error", error: clientIdRefused(who) };
    const refused = err instanceof StreamableHTTPError && (err.code === 401 || err.code === 403);
    if (!refused || Object.keys(c.headers ?? {}).length) return undefined;
    if (c.oauth) {
      return { status: "error", error: `${who} turned away the account that's signed in. Check with the service that this account is allowed to use it.` };
    }
    switch (await checkSignIn(c.url)) {
      case "yes":
        return { status: "needs_signin", error: this.signInMessage(false) };
      case "known-only":
        return { status: "error", error: `${who} needs a sign-in, but it ${ONLY_KNOWN}. If the service gave you a client ID, add it in Ringkeeper Connect with Edit under ${where}.` };
      case "unusable":
        return { status: "error", error: signInUnusable(who) };
      case "unclear":
        return unclear();
      default:
        return { status: "error", error: `${who} didn't let Ringkeeper Connect in, and it doesn't say how to sign in. Ask the service what it needs, then add that in Ringkeeper Connect with Edit under ${where}.` };
    }
  }

  /** Turn a start failure into something an agency owner can act on. */
  private explain(err: unknown): string {
    const who = `${this.conn.name} for ${this.owner.name}`;
    const where = `${this.owner.name} > ${this.conn.name}`;
    const e = err as NodeJS.ErrnoException;
    const httpStatus = err instanceof StreamableHTTPError ? (err as unknown as { code?: number }).code : undefined;
    if (httpStatus === 401 || httpStatus === 403) {
      return `${who} didn't accept the key. Update it in Ringkeeper Connect under ${where}.`;
    }
    if (httpStatus === 404) {
      return `${who}'s web address wasn't found. Check it in Ringkeeper Connect under ${where}.`;
    }
    if (this.conn.kind !== "remote") {
      // Another AI app's own helper (Codex's node_repl): it was never this client's tool, and can't work from here.
      const helper = appOnlyHelper(this.conn.name, this.conn.command, this.conn.args);
      if (helper) {
        return `${this.conn.name} is part of ${helper.app} and only works inside ${helper.app}, so it can't run for ${this.owner.name}. Remove it under ${where}: ${helper.app} keeps its own copy.`;
      }
      // A full path that's no longer there: usually the app it came with updated and moved it.
      if (isAbsolute(this.conn.command) && !fs.existsSync(this.conn.command)) {
        return `Couldn't start ${who}: its program isn't on this computer any more ("${this.conn.command}"). If it came with another app, an update may have moved it. Set the new location under ${where}, or remove it.`;
      }
      // Windows starts programs through its command prompt, which reports a missing one in words, not as an error code.
      if (e?.code === "ENOENT" || /is not recognized as an internal or external command|The system cannot find the (path|file) specified/i.test(this.stderrTail)) {
        return `Couldn't start ${who}: the program "${this.conn.command}" isn't on this computer.`;
      }
    }
    if (this.conn.kind === "remote" && /fetch failed|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|network/i.test(String(err))) {
      const host = temporaryHost(this.conn.url);
      if (host) {
        return `Couldn't reach ${who}. Its web address (${host}) is temporary and changes whenever it restarts. Ask whoever runs it for the new address, then update it under ${where}.`;
      }
      return `Couldn't reach ${who}. Check your internet connection and the web address under ${where}.`;
    }
    if (this.conn.kind !== "remote" && /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ETIMEDOUT|getaddrinfo|network|registry\.npmjs|Failed to fetch|failed to download/i.test(this.stderrTail)) {
      return `Couldn't download what ${who} needs to start. Check your internet connection, then try again.`;
    }
    if (err instanceof McpError && err.code === ErrorCode.RequestTimeout) {
      return `${who} took too long to start. It will try again the next time it's needed; if this keeps happening, check your internet connection.`;
    }
    if (/Connection closed/i.test(String(err))) {
      return `${who} stopped right after starting. Check its settings under ${where}.`;
    }
    return `${who} isn't working right now. Check its settings under ${where}, then try again.`;
  }

  private async refreshTools(timeout = this.env.startTimeoutMs ?? START_TIMEOUT_MS): Promise<void> {
    if (!this.client) return;
    const tools: Tool[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.client.listTools(cursor ? { cursor } : {}, { timeout });
      tools.push(...page.tools);
      cursor = page.nextCursor;
    } while (cursor);
    this.tools = tools;
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
    await this.ensureStarted();
    if (!this.client || this.status !== "ready") {
      throw new Error(this.error ?? `${this.conn.name} for ${this.owner.name} isn't ready yet.`);
    }
    this.lastUsed = Date.now();
    this.busy++;
    try {
      return (await this.client.callTool({ name, arguments: args }, undefined, { timeout: CALL_TIMEOUT_MS })) as CallToolResult;
    } catch (err) {
      // The sign-in ran out mid-way and couldn't be renewed: say why. And never repeat a key a service echoed.
      const problem = err instanceof LoginCheckError || err instanceof InvalidClientError || err instanceof UnauthorizedClientError ? await this.signInProblem(err) : undefined;
      if (problem) throw new Error(problem.error);
      if (err instanceof Error && this.redact(err.message) !== err.message) throw new Error(this.redact(err.message));
      throw err;
    } finally {
      this.busy--;
      this.lastUsed = Date.now();
    }
  }

  async stop(): Promise<void> {
    const wasRunning = this.client;
    this.stopped = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.tokenExpiresAt = undefined;
    this.status = this.conn.missingKeys?.length ? "needs_key" : "stopped";
    this.client = undefined;
    this.tools = [];
    await wasRunning?.close().catch(() => {});
  }

  /** Stopped because it was idle: can start again later. */
  async park(): Promise<void> {
    await this.stop();
    if (this.status === "stopped") this.status = "idle";
    this.log({ ev: "upstream_parked", client: this.owner.id, conn: this.conn.id });
  }
}

/**
 * What "Allow" answers to a form that asks for approval: each field's own default, and yes for
 * a yes-or-no field without one (the person said yes). Nothing is made up for other fields.
 */
export function acceptedContent(schema: unknown): Record<string, string | number | boolean> {
  const props = (schema as { properties?: Record<string, { type?: string; default?: unknown }> } | undefined)?.properties ?? {};
  const content: Record<string, string | number | boolean> = {};
  for (const [key, spec] of Object.entries(props)) {
    const d = spec?.default;
    if (typeof d === "string" || typeof d === "number" || typeof d === "boolean") content[key] = d;
    else if (spec?.type === "boolean") content[key] = true;
  }
  return content;
}
