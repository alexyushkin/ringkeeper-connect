// Sign-in for web connections that use OAuth (Notion, Airtable, Supabase…).
//
// - signIn(): run by the desktop app when the user clicks "Sign in". Opens the
//   vendor's page in the browser and catches the result on a short-lived
//   127.0.0.1 address (RFC 8252 loopback redirect), using PKCE and dynamic
//   client registration through the MCP SDK.
// - StoredOAuthProvider: used by the gateway at run time. Reads the saved
//   tokens, saves refreshed ones straight away (some vendors rotate refresh
//   tokens and revoke on reuse), and never opens a browser by itself.
import http from "node:http";
import { createHash, randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import { auth, type OAuthClientProvider, type OAuthDiscoveryState } from "@modelcontextprotocol/sdk/client/auth.js";
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import { OAuthError } from "@modelcontextprotocol/sdk/server/auth/errors.js";
import { LoginCheckError, acceptsAppIdPage, askForSignIn, checkSignIn, discoveryStateOf, findLogin, resourceHint, type Login } from "./login-service.js";

export interface OAuthState {
  client?: OAuthClientInformationMixed;
  tokens?: OAuthTokens;
  redirectUrl?: string;
  obtainedAt?: number;
}

export interface OAuthStateStore {
  load(key: string): OAuthState | undefined;
  save(key: string, state: OAuthState): void;
}

export class SignInError extends Error {}

/** A sign-in that lasts less than this is renewed or redone as a matter of course: not worth a warning ahead. */
const SHORT_SIGN_IN_MS = 24 * 60 * 60 * 1000;

/**
 * When a saved sign-in ends and has to be done again, where the service said so: the refresh
 * token's own lifetime, or, with no refresh token, the access token's. Undefined when it isn't
 * known, or when it's short-lived by design (renewed or redone within a day).
 */
export function signInEndsAt(state: OAuthState | undefined): number | undefined {
  const t = state?.tokens as (OAuthTokens & { refresh_token_expires_in?: unknown }) | undefined;
  if (!t || typeof state?.obtainedAt !== "number") return undefined;
  const seconds = t.refresh_token ? t.refresh_token_expires_in : t.expires_in;
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) return undefined;
  const lasts = seconds * 1000;
  return lasts > SHORT_SIGN_IN_MS ? state.obtainedAt + lasts : undefined;
}

/**
 * Ringkeeper Connect's app-ID page (an OAuth client ID metadata document, the newer sign-in
 * method): services that support it take this address as the app's ID instead of registering
 * it (Vercel). Hosted on yushkin.us: public/ringkeeper-connect/oauth/client.json.
 */
export const APP_ID_PAGE = "https://yushkin.us/ringkeeper-connect/oauth/client.json";
/** The https page a sign-in can come back to, which hands it on to this computer (yushkin.us: public/ringkeeper-connect/oauth/callback). */
export const RETURN_PAGE = "https://yushkin.us/ringkeeper-connect/oauth/callback";

/** Starts the message for a service that only lets apps it approved sign in: trying again can't help. */
export const NOT_APPROVED = "only lets apps it has approved sign in";

/** In the message for a service that lets no new app in and took none of ours: trying again can't help, a client ID can. */
export const ONLY_KNOWN = "only lets in apps it already knows";

/**
 * An app Ringkeeper Connect registered with a vendor in advance (Google,
 * Microsoft): for vendors that don't let apps register themselves. Its ID is
 * used instead of registering, for the sign-in and for every refresh.
 */
export interface RegisteredApp {
  id: string;
  clientId: string;
  /** Desktop apps' "secret" (Google issues one); not truly secret, but kept out of the code and logs. */
  clientSecret?: string;
  /** Added to the sign-in address, e.g. Google's access_type=offline so the sign-in lasts. */
  authParams?: Record<string, string>;
  /** For a direct sign-in (signInDirect: Microsoft), the vendor's sign-in and token addresses. */
  authorizationEndpoint?: string;
  tokenEndpoint?: string;
  /** Repeat the permissions when renewing a sign-in (Microsoft wants them; Google keeps what was granted). */
  scopeOnRefresh?: boolean;
  /**
   * An https page the vendor sends the sign-in back to, which hands it on to this computer
   * (Meta only takes https return addresses). The page is fixed; the port on this computer
   * travels at the front of the state ("<port>.<random>"), and the code is no use without
   * the app's secret and this sign-in's PKCE verifier.
   */
  returnPage?: string;
  /** How the vendor wants the permissions joined (Meta: commas). */
  scopeSeparator?: string;
  /** Meta: the token address is asked with GET, as Meta documents it. */
  tokenByGet?: boolean;
  /** Meta: swap the short sign-in for one lasting about 60 days (Meta gives no way to renew it). */
  longLivedExchange?: boolean;
  /** Asana: send no permissions at all (it refuses any it's sent, even the ones it lists). */
  noScope?: boolean;
  /**
   * The client ID (and secret, if any) a service gave the user for one connection, typed in
   * under "The service gave me a client ID": messages then say to check it.
   */
  fromService?: boolean;
}

/** The app a connection signs in through when the service gave the user a client ID for it. */
export function appFromService(clientId: string, clientSecret?: string): RegisteredApp {
  return { id: "from-service", clientId, ...(clientSecret ? { clientSecret } : {}), returnPage: RETURN_PAGE, fromService: true };
}

/** Said when a service turned down the client ID it gave (or its secret, or the return address). */
export function clientIdRefused(label: string): string {
  return `${label} didn't accept the client ID. Check the client ID and the client secret under Edit, and check that the service has this return address for it: ${RETURN_PAGE}`;
}

/** Said when the sign-in service can't be asked right now: not the same as having no sign-in. */
export function signInUnclear(label: string): string {
  return `${label} needs a sign-in, but its sign-in service couldn't be checked just now. Try again in a few minutes.`;
}

/** Said when the service names a sign-in that's broken or not safe to use. */
export function signInUnusable(label: string): string {
  return `${label} needs a sign-in, but the service hasn't set it up in a way Ringkeeper Connect can use safely. Ask whoever runs the service to check it.`;
}

function appClient(app: RegisteredApp): OAuthClientInformationMixed {
  return { client_id: app.clientId, ...(app.clientSecret ? { client_secret: app.clientSecret } : {}) };
}

function metadata(redirectUrl: string): OAuthClientMetadata {
  return {
    client_name: "Ringkeeper Connect",
    redirect_uris: [redirectUrl],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  };
}

/** Gateway side: use saved tokens and keep refreshed ones. */
export class StoredOAuthProvider implements OAuthClientProvider {
  private verifier = "";
  /** Set when the vendor wants a fresh sign-in; the gateway reports it instead of opening a browser. */
  needsSignIn = false;

  constructor(
    private readonly store: OAuthStateStore,
    private readonly key: string,
    readonly app?: RegisteredApp,
    /** The connection's web address, to find its sign-in service when renewing. */
    private readonly serverUrl?: string,
  ) {}

  /** Where the server said its sign-in details are, from its last refusal. */
  private hint?: URL;

  /** The connection's fetch, keeping what a refusal says about where to sign in. */
  readonly fetch: typeof fetch = async (input, init) => {
    const res = await fetch(input, init);
    if (res.status === 401) this.hint = resourceHint(res) ?? this.hint;
    return res;
  };

  /**
   * The sign-in service, found the same way as when signing in (login-service.ts), so a sign-in
   * that worked once can also be renewed. Throws LoginCheckError when it can't be used now.
   */
  async discoveryState(): Promise<OAuthDiscoveryState | undefined> {
    if (!this.serverUrl) return undefined;
    const login = await findLogin(this.serverUrl, { hint: this.hint });
    const signedInWith = (this.saved.tokens as { issuer?: string } | undefined)?.issuer;
    // Only a guess while the server can't say which service it uses: never swap the saved one for it.
    if (login.kind === "found" && login.guessed && signedInWith && signedInWith !== login.authorizationServerUrl) throw new LoginCheckError("unclear");
    return usableLogin(login, this.app);
  }

  private get saved(): OAuthState {
    return this.store.load(this.key) ?? {};
  }

  get redirectUrl(): string {
    return this.saved.redirectUrl ?? "http://127.0.0.1/callback";
  }

  get clientMetadata(): OAuthClientMetadata {
    return metadata(this.redirectUrl);
  }

  clientInformation() {
    return this.app ? appClient(this.app) : this.saved.client;
  }

  saveClientInformation(client: OAuthClientInformationMixed): void {
    if (this.app) return; // a registered app's ID never changes
    this.store.save(this.key, { ...this.saved, client });
  }

  tokens() {
    return this.saved.tokens;
  }

  saveTokens(tokens: OAuthTokens): void {
    this.store.save(this.key, { ...this.saved, tokens, obtainedAt: Date.now() });
  }

  redirectToAuthorization(): void {
    this.needsSignIn = true;
  }

  saveCodeVerifier(v: string): void {
    this.verifier = v;
  }

  codeVerifier(): string {
    return this.verifier;
  }
}

/** What the SDK needs of a sign-in service that was found; undefined leaves an older server, which names none, to the SDK. */
function usableLogin(login: Login, app?: RegisteredApp): OAuthDiscoveryState | undefined {
  if (login.kind === "unclear") throw new LoginCheckError("unclear");
  // A client ID's secret only ever goes to a service the server named (or is itself).
  if (login.kind === "none" ? login.named || app?.fromService : app?.fromService && !login.issuerMatches) throw new LoginCheckError("unusable");
  if (login.kind === "none") return undefined;
  // A secret is only sent the ways the service says it takes one.
  const ways = login.metadata.token_endpoint_auth_methods_supported;
  if (app?.fromService && app.clientSecret && ways && !ways.some((w) => ["client_secret_basic", "client_secret_post", "none"].includes(w))) throw new LoginCheckError("unusable");
  return discoveryStateOf(login);
}

/** Desktop side: one interactive sign-in. */
class InteractiveProvider implements OAuthClientProvider {
  verifier = "";
  client?: OAuthClientInformationMixed;
  tokensSaved?: OAuthTokens;
  readonly expectedState: string;

  constructor(
    readonly redirectUrl: string,
    private readonly open: (url: URL) => void,
    readonly app?: RegisteredApp,
    /** The app-ID page, for a service that takes it instead of a registration. */
    readonly clientMetadataUrl?: string,
    /** Through an https page: this computer's port goes at the front of the state ("<port>.<random>"). */
    port?: string,
    /** The sign-in service, already found and checked. */
    private readonly login?: OAuthDiscoveryState,
  ) {
    const random = randomBytes(16).toString("base64url");
    this.expectedState = port ? `${port}.${random}` : random;
  }

  get clientMetadata(): OAuthClientMetadata {
    return metadata(this.redirectUrl);
  }
  discoveryState(): OAuthDiscoveryState | undefined {
    return this.login;
  }
  state(): string {
    return this.expectedState;
  }
  // Always register afresh: the redirect address changes on every sign-in. (Not for a registered app.)
  clientInformation() {
    return this.app ? appClient(this.app) : this.client;
  }
  saveClientInformation(c: OAuthClientInformationMixed): void {
    if (!this.app) this.client = c;
  }
  tokens() {
    return this.tokensSaved;
  }
  saveTokens(t: OAuthTokens): void {
    this.tokensSaved = t;
  }
  redirectToAuthorization(url: URL): void {
    for (const [k, v] of Object.entries(this.app?.authParams ?? {})) url.searchParams.set(k, v);
    if (this.app?.noScope) url.searchParams.delete("scope");
    this.open(url);
  }
  saveCodeVerifier(v: string): void {
    this.verifier = v;
  }
  codeVerifier(): string {
    return this.verifier;
  }
}

const DONE_PAGE = (title: string, body: string) =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font:16px system-ui,sans-serif;max-width:520px;margin:15vh auto;padding:0 20px;color:#17201e"><h1 style="font-size:22px">${title}</h1><p>${body}</p></body>`;

export interface SignInOptions {
  serverUrl: string;
  /** e.g. "Notion for Acme", used in messages. */
  label: string;
  store: OAuthStateStore;
  key: string;
  /** Open the sign-in page (the desktop app uses the system browser). Also gets the URL for a "copy link" fallback. */
  openBrowser: (url: string) => void;
  timeoutMs?: number;
  signal?: AbortSignal;
  fetchFn?: typeof fetch;
  /** Sign in through Ringkeeper Connect's registered app instead of registering (Google, Microsoft). */
  app?: RegisteredApp;
  /** The permissions to ask for, space-separated (otherwise the server's own list). */
  scope?: string;
  /**
   * Use Ringkeeper Connect's app-ID page (the newer sign-in method) where the service supports
   * it, instead of registering (Vercel). The sign-in then comes back through the https page.
   */
  appIdPage?: boolean;
}

/**
 * A short-lived 127.0.0.1 address the browser comes back to after the sign-in
 * page (RFC 8252 loopback redirect). `codeArrived` gets the code, or a
 * plain-language error (cancelled, out of date, too slow).
 */
async function catchRedirect(label: string, expectedState: () => string | undefined, timeoutMs: number | undefined, signal?: AbortSignal, app?: RegisteredApp) {
  let resolveCode!: (code: string) => void;
  let rejectCode!: (err: Error) => void;
  const codeArrived = new Promise<string>((res, rej) => {
    resolveCode = res;
    rejectCode = rej;
  });
  const opts = { label };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname !== "/callback") {
      res.writeHead(404).end();
      return;
    }
    const error = url.searchParams.get("error");
    const code = url.searchParams.get("code");
    const state = url.searchParams.get("state");
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    if (error) {
      res.end(DONE_PAGE("Sign-in didn't finish", "You can close this tab and try again from Ringkeeper Connect."));
      rejectCode(
        new SignInError(
          error === "access_denied"
            ? `Sign-in to ${opts.label} was cancelled.`
            : app?.fromService && !/^(server_error|temporarily_unavailable|invalid_scope)$/.test(error)
              ? clientIdRefused(label)
              : `${opts.label} didn't complete the sign-in (${error}). Try again.`,
        ),
      );
    } else if (!code || state !== expectedState()) {
      res.end(DONE_PAGE("Sign-in didn't finish", "This sign-in link is out of date. Start again from Ringkeeper Connect."));
      rejectCode(new SignInError(`The sign-in to ${opts.label} came back incomplete. Try again.`));
    } else {
      res.end(DONE_PAGE("You're signed in", "You can close this tab and go back to Ringkeeper Connect."));
      resolveCode(code);
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const port = (server.address() as AddressInfo).port;
  // A client ID the service refuses is often only said on its own page, which never comes back here.
  const tooLong = app?.fromService
    ? `Sign-in to ${label} took too long. If the service's page showed an error, check the client ID under Edit, and check that the service has this return address for it: ${RETURN_PAGE}`
    : `Sign-in to ${label} took too long. Try again.`;
  const timer = setTimeout(() => rejectCode(new SignInError(tooLong)), timeoutMs ?? 5 * 60_000);
  signal?.addEventListener("abort", () => rejectCode(new SignInError(`Sign-in to ${label} was cancelled.`)));
  codeArrived.catch(() => {}); // handled by whoever awaits it
  return {
    redirectUrl: `http://127.0.0.1:${port}/callback`,
    codeArrived,
    close: () => {
      clearTimeout(timer);
      server.close();
      server.closeAllConnections?.();
    },
  };
}

/** Sign in once and save the result. Resolves when done; rejects with a plain-language SignInError. */
export async function signIn(opts: SignInOptions): Promise<void> {
  const { login, appIdPage } = await prepareSignIn(opts);
  if (opts.signal?.aborted) throw new SignInError(`Sign-in to ${opts.label} was cancelled.`);
  let provider: InteractiveProvider | undefined;
  const back = await catchRedirect(opts.label, () => provider?.expectedState, opts.timeoutMs, opts.signal, opts.app);
  const codeArrived = back.codeArrived;
  // Through the https page when the service wants an exact, fixed return address: an app-ID page
  // lists it, and own apps (HubSpot, Asana) and client IDs from a service register it once.
  const returnPage = opts.app?.returnPage ?? (appIdPage ? RETURN_PAGE : undefined);
  provider = new InteractiveProvider(
    returnPage ?? back.redirectUrl,
    (u) => opts.openBrowser(u.toString()),
    opts.app,
    appIdPage && !opts.app ? APP_ID_PAGE : undefined,
    returnPage ? new URL(back.redirectUrl).port : undefined,
    login,
  );

  try {
    let first: string;
    try {
      first = await auth(provider, { serverUrl: opts.serverUrl, fetchFn: opts.fetchFn, ...(opts.scope ? { scope: opts.scope } : {}) });
    } catch {
      // No details from the service in the message: they're technical and not something the user can act on.
      throw new SignInError(await whySignInFailed(opts.label, opts.serverUrl, !!(provider?.client || opts.app), opts.fetchFn));
    }
    if (first !== "AUTHORIZED") {
      const code = await codeArrived;
      const done = await auth(provider, { serverUrl: opts.serverUrl, authorizationCode: code, fetchFn: opts.fetchFn, ...(opts.scope ? { scope: opts.scope } : {}) });
      if (done !== "AUTHORIZED" || !provider.tokensSaved) throw new SignInError(`${opts.label} didn't finish the sign-in. Try again.`);
    }
    opts.store.save(opts.key, { client: provider.client, tokens: provider.tokensSaved, redirectUrl: provider.redirectUrl, obtainedAt: Date.now() });
  } catch (err) {
    if (err instanceof SignInError) throw err;
    // Nothing the service answered goes in the message: it could repeat what it was sent.
    if (opts.app?.fromService) throw new SignInError(err instanceof OAuthError && isRefusal(err) ? clientIdRefused(opts.label) : `${opts.label} didn't finish the sign-in. Try again.`);
    throw new SignInError(`Sign-in to ${opts.label} failed: ${err instanceof Error ? err.message : String(err)}. Try again.`);
  } finally {
    back.close();
  }
}

/** The service turned down the app itself (its ID, secret or return address), rather than failing for a moment. */
function isRefusal(err: OAuthError): boolean {
  return /^(invalid_client|unauthorized_client|invalid_grant|invalid_request)$/.test(err.errorCode);
}

/** Find the sign-in service and decide how to sign in, or say plainly why it can't work. */
async function prepareSignIn(opts: SignInOptions): Promise<{ login?: OAuthDiscoveryState; appIdPage: boolean }> {
  // The server's refusal says where its sign-in details are; without one, the standard addresses are tried.
  const asked = await askForSignIn(opts.serverUrl, { fetchFn: opts.fetchFn });
  const found = await findLogin(opts.serverUrl, { fetchFn: opts.fetchFn, hint: asked.hint });
  let login: OAuthDiscoveryState | undefined;
  try {
    login = usableLogin(found, opts.app);
  } catch (err) {
    if (err instanceof LoginCheckError) throw new SignInError(err.why === "unclear" ? signInUnclear(opts.label) : signInUnusable(opts.label));
    throw err;
  }
  if (found.kind !== "found") return { login, appIdPage: !!opts.appIdPage };
  if (!found.s256) throw new SignInError(signInUnusable(opts.label));
  const canRegister = !!found.metadata.registration_endpoint;
  // A service that lets apps register keeps getting a registration, except the catalog's own exceptions.
  const appIdPage = !opts.app && (!!opts.appIdPage || (!canRegister && acceptsAppIdPage(found.metadata)));
  const pageWorks = appIdPage && found.metadata.client_id_metadata_document_supported === true;
  if (!opts.app && !canRegister && !pageWorks) {
    throw new SignInError(`${opts.label} needs a sign-in, but it ${ONLY_KNOWN}. If the service gave you a client ID, add it under Edit.`);
  }
  return { login, appIdPage };
}

/** The sign-in has to be done again (none saved, or the vendor withdrew it). */
export class NeedsSignInError extends Error {}

/** A vendor's token endpoint said no; `code` is its OAuth error code (invalid_grant…). */
class TokenRequestError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

async function tokenRequest(app: RegisteredApp, params: Record<string, string>, fetchFn: typeof fetch = fetch): Promise<OAuthTokens> {
  const body = new URLSearchParams({ client_id: app.clientId, ...(app.clientSecret ? { client_secret: app.clientSecret } : {}), ...params });
  const res = app.tokenByGet
    ? await fetchFn(`${app.tokenEndpoint!}?${body}`, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(20_000) })
    : await fetchFn(app.tokenEndpoint!, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        body,
        signal: AbortSignal.timeout(20_000),
      });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok || typeof json.access_token !== "string") throw new TokenRequestError(typeof json.error === "string" ? json.error : `http_${res.status}`);
  return json as unknown as OAuthTokens;
}

export interface DirectSignInOptions {
  /** e.g. "Microsoft 365 for Acme", used in messages. */
  label: string;
  store: OAuthStateStore;
  key: string;
  openBrowser: (url: string) => void;
  /** A registered app with its own sign-in addresses (Google, Microsoft). */
  app: RegisteredApp;
  /** The permissions to ask for, space-separated. */
  scope: string;
  /** More values for the sign-in address (Google's include_granted_scopes for a sign-in that only adds). */
  authParams?: Record<string, string>;
  timeoutMs?: number;
  signal?: AbortSignal;
  fetchFn?: typeof fetch;
}

/**
 * Sign in straight with a vendor's sign-in service, through Ringkeeper
 * Connect's registered app (Microsoft): for a program on this computer that
 * gets the result handed to it, rather than a web connection that asks for it.
 * PKCE, loopback redirect, tokens saved like any other sign-in.
 */
export async function signInDirect(opts: DirectSignInOptions): Promise<void> {
  if (!opts.app.authorizationEndpoint || !opts.app.tokenEndpoint) throw new SignInError(`Signing in to ${opts.label} needs a newer version of Ringkeeper Connect.`);
  let state = randomBytes(16).toString("base64url");
  const back = await catchRedirect(opts.label, () => state, opts.timeoutMs, opts.signal);
  // Through an https page: it reads this computer's port from the front of the state.
  if (opts.app.returnPage) state = `${new URL(back.redirectUrl).port}.${state}`;
  const redirectUri = opts.app.returnPage ?? back.redirectUrl;
  const scope = opts.scope.split(/\s+/).filter(Boolean).join(opts.app.scopeSeparator ?? " ");
  try {
    const verifier = randomBytes(32).toString("base64url");
    const url = new URL(opts.app.authorizationEndpoint);
    url.searchParams.set("client_id", opts.app.clientId);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("redirect_uri", redirectUri);
    url.searchParams.set("scope", scope);
    url.searchParams.set("state", state);
    url.searchParams.set("code_challenge", createHash("sha256").update(verifier).digest("base64url"));
    url.searchParams.set("code_challenge_method", "S256");
    for (const [k, v] of Object.entries({ ...opts.app.authParams, ...opts.authParams })) url.searchParams.set(k, v);
    opts.openBrowser(url.toString());
    const code = await back.codeArrived;
    let tokens: OAuthTokens;
    try {
      tokens = await tokenRequest(
        opts.app,
        { grant_type: "authorization_code", code, redirect_uri: redirectUri, code_verifier: verifier, ...(opts.app.tokenByGet ? {} : { scope: opts.scope }) },
        opts.fetchFn,
      );
      if (opts.app.longLivedExchange) {
        // Meta's first token lasts an hour or two; this one about 60 days.
        const lasting = await tokenRequest(opts.app, { grant_type: "fb_exchange_token", fb_exchange_token: tokens.access_token }, opts.fetchFn);
        tokens = { ...lasting, token_type: lasting.token_type ?? "bearer" };
      }
    } catch {
      throw new SignInError(`${opts.label} didn't finish the sign-in. Try again.`);
    }
    opts.store.save(opts.key, { tokens, redirectUrl: redirectUri, obtainedAt: Date.now() });
  } finally {
    back.close();
  }
}

/**
 * A current access token for a direct sign-in, renewed (and the renewal saved
 * straight away) when it has less than five minutes left. Throws
 * NeedsSignInError when there's no sign-in or the vendor withdrew it.
 */
export async function directAccessToken(
  store: OAuthStateStore,
  key: string,
  app: RegisteredApp,
  scope: string | undefined,
  fetchFn?: typeof fetch,
  now = Date.now(),
): Promise<{ token: string; expiresAt: number }> {
  const saved = store.load(key);
  if (!saved?.tokens?.access_token) throw new NeedsSignInError();
  const expiresAt = (saved.obtainedAt ?? 0) + (saved.tokens.expires_in ?? 3600) * 1000;
  if (expiresAt - now > 5 * 60_000) return { token: saved.tokens.access_token, expiresAt };
  if (!saved.tokens.refresh_token) throw new NeedsSignInError();
  let fresh: OAuthTokens;
  try {
    fresh = await tokenRequest(app, { grant_type: "refresh_token", refresh_token: saved.tokens.refresh_token, ...(scope && app.scopeOnRefresh ? { scope } : {}) }, fetchFn);
  } catch (err) {
    if (err instanceof TokenRequestError && /^(invalid_grant|invalid_client|unauthorized_client|interaction_required)$/.test(err.code)) throw new NeedsSignInError();
    throw err;
  }
  // Microsoft hands out a new refresh token each time; keep the old one if a vendor doesn't.
  const tokens = { ...fresh, refresh_token: fresh.refresh_token ?? saved.tokens.refresh_token };
  store.save(key, { ...saved, tokens, obtainedAt: now });
  return { token: tokens.access_token, expiresAt: now + (tokens.expires_in ?? 3600) * 1000 };
}

/** Plain reason for a sign-in that failed before the browser part. Exported for tests. */
export async function whySignInFailed(label: string, serverUrl: string, registered: boolean, fetchFn?: typeof fetch): Promise<string> {
  if (registered) return `${label}'s sign-in page couldn't be opened. Try again in a few minutes.`;
  const found = await findLogin(serverUrl, { fetchFn });
  const offersRegistration = found.kind === "found" && !!found.metadata.registration_endpoint;
  return offersRegistration
    ? // It lets apps register, but refused this one: some services allow only apps they approved (Meta).
      `${label} ${NOT_APPROVED}, and Ringkeeper Connect isn't one of them yet, so this sign-in can't work. Nothing was changed. Use "Request a tool" to tell us you need it.`
    : `${label} doesn't offer a sign-in that Ringkeeper Connect can use. Use a key instead, if the service offers one.`;
}

/**
 * Does this web address need a sign-in that Ringkeeper Connect can do by itself
 * (no key to make)? Only when the server refuses a call without one (401),
 * names its sign-in service (RFC 9728), and that service lets a new app in: it can
 * register (RFC 7591) or use the app-ID page, the same as signIn() needs.
 * "unclear" when it couldn't be asked just now: ask again later. Never throws.
 */
export async function signInAnswer(serverUrl: string, opts: { timeoutMs?: number; fetchFn?: typeof fetch } = {}): Promise<"yes" | "no" | "unclear"> {
  if (!URL.canParse(serverUrl) || new URL(serverUrl).protocol !== "https:") return "no";
  const answer = await checkSignIn(serverUrl, opts);
  return answer === "yes" || answer === "unclear" ? answer : "no";
}

/** signInAnswer as yes or no: anything unclear is "no". */
export async function offersSignIn(serverUrl: string, opts: { timeoutMs?: number; fetchFn?: typeof fetch } = {}): Promise<boolean> {
  return (await signInAnswer(serverUrl, opts)) === "yes";
}
