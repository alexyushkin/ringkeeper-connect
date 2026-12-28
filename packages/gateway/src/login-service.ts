// Finding the service a web connection signs in with, and checking it's safe to use. One
// place for all of it: whether to offer "Sign in", the sign-in itself, why one failed, and
// renewing it later in the gateway. (The MCP SDK's own look-up stops at the first address that
// answers 200 with a web page, and doesn't check whose details it was given.)
import { buildDiscoveryUrls, type OAuthDiscoveryState } from "@modelcontextprotocol/sdk/client/auth.js";
import {
  OAuthMetadataSchema,
  OAuthProtectedResourceMetadataSchema,
  type OAuthMetadata,
  type OAuthProtectedResourceMetadata,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import { checkResourceAllowed, resourceUrlFromServerUrl } from "@modelcontextprotocol/sdk/shared/auth-utils.js";
import { LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/sdk/types.js";

/** How long one address may take to answer. */
const ANSWER_MS = 8000;

export interface LookUpOptions {
  timeoutMs?: number;
  /** For tests. */
  fetchFn?: typeof fetch;
}

export type Login =
  | {
      kind: "found";
      /** Exactly as the server wrote it: saved sign-ins are kept by it. */
      authorizationServerUrl: string;
      metadata: OAuthMetadata;
      resourceMetadata?: OAuthProtectedResourceMetadata;
      /** The server named this service; otherwise it's an older server that is its own sign-in service. */
      named: boolean;
      /** The details say they belong to the service that was asked. Always true for a named one. */
      issuerMatches: boolean;
      /** It protects the sign-in with PKCE's S256, which a new sign-in needs. */
      s256: boolean;
      /** The server couldn't say which service it uses just now, so this one is a guess. */
      guessed: boolean;
    }
  /** `named`: the server names a service (or gives details that aren't its own), but none of it can be used. */
  | { kind: "none"; named: boolean }
  /** Something didn't answer (network, timeout, 5xx): not the same as "none". */
  | { kind: "unclear" };

/** The sign-in service can't be used now: "unclear" may pass by itself, "unusable" won't. */
export class LoginCheckError extends Error {
  constructor(readonly why: "unclear" | "unusable") {
    super(`sign-in service ${why}`);
  }
}

const isLoopback = (u: URL) => ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);

/** https only. Plain http just for a server on this computer, and then only for addresses on this computer too. */
function isSafe(address: string, server: URL): boolean {
  if (!URL.canParse(address)) return false;
  const u = new URL(address);
  return u.protocol === "https:" || (u.protocol === "http:" && isLoopback(u) && isLoopback(server));
}

const sameService = (a: string, b: string) => URL.canParse(a) && URL.canParse(b) && new URL(a).href.replace(/\/+$/, "") === new URL(b).href.replace(/\/+$/, "");

/** A momentary problem, rather than an answer. */
const isOutage = (status: number) => status >= 500 || status === 429 || status === 408;

function timed(opts: LookUpOptions): typeof fetch {
  const base = opts.fetchFn ?? fetch;
  return (input, init) => base(input, { ...init, signal: AbortSignal.timeout(opts.timeoutMs ?? ANSWER_MS) });
}

/** One address: its JSON, "no" (nothing usable there: try the next), or "unclear" (it didn't answer). */
async function readDetails(address: URL, fetchFn: typeof fetch): Promise<{ body: unknown } | "no" | "unclear"> {
  let text: string;
  try {
    const res = await fetchFn(address, { headers: { accept: "application/json", "MCP-Protocol-Version": LATEST_PROTOCOL_VERSION } });
    if (!res.ok || (res.url && new URL(res.url).origin !== address.origin)) {
      await res.body?.cancel().catch(() => {});
      return isOutage(res.status) ? "unclear" : "no";
    }
    text = await res.text();
  } catch {
    return "unclear";
  }
  try {
    return { body: JSON.parse(text) as unknown };
  } catch {
    return "no"; // a web page, say
  }
}

/** Where a server's refusal says its sign-in details are. */
export function resourceHint(res: Response): URL | undefined {
  const hinted = /resource_metadata="?([^",\s]+)"?/i.exec(res.headers.get("www-authenticate") ?? "")?.[1];
  return hinted && URL.canParse(hinted) ? new URL(hinted) : undefined;
}

/** The standard addresses for a server's own details (RFC 9728): for its path, then for the whole site. */
function resourceAddresses(server: URL): URL[] {
  const path = server.pathname.replace(/\/+$/, "");
  const root = new URL("/.well-known/oauth-protected-resource", server.origin);
  return path ? [new URL(`/.well-known/oauth-protected-resource${path}${server.search}`, server.origin), root] : [root];
}

/**
 * The sign-in service of a web connection. Every standard address is tried in turn; one that
 * answers with a web page, or with something that isn't sign-in details, is passed over.
 */
export async function findLogin(serverUrl: string, opts: LookUpOptions & { hint?: URL } = {}): Promise<Login> {
  const server = new URL(serverUrl);
  const fetchFn = timed(opts);

  let resourceMetadata: OAuthProtectedResourceMetadata | undefined;
  let resourceUnclear = false;
  const hint = opts.hint && isSafe(opts.hint.href, server) ? [opts.hint] : [];
  const addresses = [...hint, ...resourceAddresses(server)].filter((u, i, all) => all.findIndex((x) => x.href === u.href) === i);
  for (const address of addresses) {
    const answer = await readDetails(address, fetchFn);
    if (answer === "unclear") resourceUnclear = true;
    if (typeof answer === "string") continue;
    const parsed = OAuthProtectedResourceMetadataSchema.safeParse(answer.body);
    if (!parsed.success) continue;
    resourceMetadata = parsed.data;
    break;
  }
  // Details about some other server: a sign-in made with them would be for that one.
  if (resourceMetadata && !checkResourceAllowed({ requestedResource: resourceUrlFromServerUrl(server), configuredResource: resourceMetadata.resource })) {
    return { kind: "none", named: true };
  }

  const namedUrl = resourceMetadata?.authorization_servers?.[0];
  if (namedUrl && !isSafe(namedUrl, server)) return { kind: "none", named: true };
  const authorizationServerUrl = namedUrl ?? String(new URL("/", server));

  let withoutS256: Login | undefined;
  let unclear = false;
  for (const { url } of buildDiscoveryUrls(authorizationServerUrl)) {
    const answer = await readDetails(url, fetchFn);
    if (answer === "unclear") unclear = true;
    if (typeof answer === "string") continue;
    const parsed = OAuthMetadataSchema.safeParse(answer.body);
    if (!parsed.success) continue;
    const metadata = parsed.data;
    const issuerMatches = sameService(metadata.issuer, authorizationServerUrl);
    if (namedUrl && !issuerMatches) continue;
    if (!metadata.response_types_supported.includes("code")) continue;
    if (![metadata.authorization_endpoint, metadata.token_endpoint, metadata.registration_endpoint].every((e) => e === undefined || isSafe(e, server))) continue;
    const s256 = !!metadata.code_challenge_methods_supported?.includes("S256");
    const found: Login = { kind: "found", authorizationServerUrl, metadata, ...(resourceMetadata ? { resourceMetadata } : {}), named: !!namedUrl, issuerMatches, s256, guessed: !namedUrl && resourceUnclear };
    if (s256) return found;
    withoutS256 ??= found;
  }
  // Without S256 it can't start a sign-in, but one made before can still be renewed with it.
  if (withoutS256) return withoutS256;
  return unclear || (!namedUrl && resourceUnclear) ? { kind: "unclear" } : { kind: "none", named: !!namedUrl };
}

/** A found service, in the shape the MCP SDK takes instead of looking it up itself. */
export function discoveryStateOf(login: Extract<Login, { kind: "found" }>): OAuthDiscoveryState {
  return {
    authorizationServerUrl: login.authorizationServerUrl,
    authorizationServerMetadata: login.metadata,
    ...(login.resourceMetadata ? { resourceMetadata: login.resourceMetadata } : {}),
  };
}

/** The service takes the app-ID page as the app's ID, and an app without a secret. */
export function acceptsAppIdPage(metadata: OAuthMetadata): boolean {
  return metadata.client_id_metadata_document_supported === true && !!metadata.token_endpoint_auth_methods_supported?.includes("none");
}

/** Call the server without a sign-in, as an AI app would, to see whether it wants one and where. Never throws. */
export async function askForSignIn(serverUrl: string, opts: LookUpOptions = {}): Promise<{ status?: number; hint?: URL }> {
  try {
    const res = await timed(opts)(serverUrl, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "ringkeeper-connect", version: "1" } } }),
    });
    await res.body?.cancel().catch(() => {});
    const hint = res.status === 401 ? resourceHint(res) : undefined;
    return { status: res.status, ...(hint ? { hint } : {}) };
  } catch {
    return {};
  }
}

/**
 * What a server that has no key set wants:
 * - "yes": a sign-in Ringkeeper Connect can do by itself
 * - "known-only": a sign-in, but only for apps the service already knows
 * - "unusable": a sign-in that's broken or not safe to use
 * - "unclear": it couldn't be asked just now
 * - "unnamed": it refuses, and doesn't say where to sign in
 * - "open": it doesn't refuse a call without one
 */
export type SignInCheck = "yes" | "known-only" | "unusable" | "unclear" | "unnamed" | "open";

export async function checkSignIn(serverUrl: string, opts: LookUpOptions = {}): Promise<SignInCheck> {
  if (!URL.canParse(serverUrl) || !isSafe(serverUrl, new URL(serverUrl))) return "unusable";
  const { status, hint } = await askForSignIn(serverUrl, opts);
  if (status === undefined || isOutage(status)) return "unclear";
  if (status === 403) return "unnamed";
  if (status !== 401) return "open";
  const login = await findLogin(serverUrl, { ...opts, hint });
  if (login.kind === "unclear" || (login.kind === "found" && login.guessed)) return "unclear";
  if (login.kind === "none") return login.named ? "unusable" : "unnamed";
  if (!login.named) return "unnamed";
  if (!login.s256) return "unusable";
  return login.metadata.registration_endpoint || acceptsAppIdPage(login.metadata) ? "yes" : "known-only";
}
