// Social's accounts for each client: "Sign in with Facebook" (its Pages and the Instagram
// accounts linked to them), "Sign in with Threads" and a Bluesky handle with an app password.
// They're kept with that client's Social connection only, encrypted like every key
// (SOCIAL_ACCOUNTS), and handed to the tools when they start. Page tokens made from a
// long-lived sign-in don't run out by themselves; a Threads sign-in lasts 60 days and is
// renewed here well before. When Meta stops accepting one, the account is marked as needing a
// new sign-in, and the window says so.
import { ACCESS_SETTING, BUILTIN_COMMAND, catalog, chosenAccess, scopeFor } from "@ringkeeper/catalog";
import { SignInError, StoreError, signInDirect, type ClientStore, type OAuthState, type RegisteredApp } from "@ringkeeper/gateway";
import { SOCIAL_ACCOUNTS_SETTING } from "@ringkeeper/tools";
import { APP_PASSWORD_PATTERN, HANDLE_PATTERN, META_GRAPH, THREADS_GRAPH, checkBluesky, parseAccounts, type SocialAccounts } from "@ringkeeper/social";
import { THREADS_GRAPH_ROOT, threadsAppIdOf } from "./registered-apps.js";

export class SocialError extends Error {}

/** The built-in service id Social's connections run. */
export const SOCIAL_SERVICE = "social";
/** Renew a Threads sign-in when it has less than this left (it lasts 60 days). */
const THREADS_RENEW_WITHIN_MS = 30 * 24 * 60 * 60_000;
/** Threads only renews a sign-in at least a day old. */
const THREADS_MIN_AGE_MS = 24 * 60 * 60_000;
/** How often the Facebook Pages' tokens are checked. */
const FACEBOOK_CHECK_EVERY_MS = 24 * 60 * 60_000;

/** What the window sees of a Social connection's accounts: never a token or password. */
export interface SocialSummary {
  facebook?: { signedInAs?: string; pages: Array<{ id: string; name: string; instagram?: string }>; needsSignIn: boolean };
  threads?: { username: string; expiresAt?: number; needsSignIn: boolean };
  bluesky?: { handle: string };
  /** Meta apps a sign-in can go through (the user's own): name, and whether its Threads side is set up. */
  metaApps: Array<{ id: string; name: string; threads: boolean }>;
}

type Connection = { kind: string; command?: string; args?: string[]; fields: Array<{ name: string; value?: string }> };

export function isSocial(conn: { kind: string; command?: string; args?: string[] }): boolean {
  return conn.kind === "local" && conn.command === BUILTIN_COMMAND && conn.args?.[0] === SOCIAL_SERVICE;
}

/** The permissions a sign-in asks for: the catalog's, plus each ticked box's, for Facebook (and Instagram) or Threads. */
export function socialScopes(conn: Connection, side: "facebook" | "threads"): string {
  const option = catalog.services.flatMap((s) => s.options).find((o) => o.kind === "local" && o.command === BUILTIN_COMMAND && o.args[0] === SOCIAL_SERVICE);
  if (!option?.access) return "";
  const ticked = conn.fields.find((f) => f.name === ACCESS_SETTING)?.value;
  const chosen = chosenAccess(option.access, ticked ? ticked.split(",").filter(Boolean) : undefined);
  const all = scopeFor(option.scope, chosen).split(" ");
  return all.filter((s) => (side === "threads" ? s.startsWith("threads_") : !s.startsWith("threads_"))).join(" ");
}

/** A sign-in kept only for as long as it takes (the tokens go into the accounts, not here). */
function memoryStore(): { load: (k: string) => OAuthState | undefined; save: (k: string, s: OAuthState) => void; saved?: OAuthState } {
  const box: { saved?: OAuthState } = {};
  return { load: () => box.saved, save: (_k, s) => (box.saved = s), get saved() {
      return box.saved;
    } };
}

export class SocialAccountsManager {
  private signingIn?: AbortController;
  private lastFacebookCheck = new Map<string, number>();

  constructor(
    private readonly deps: {
      store: ClientStore;
      /** The sign-in apps (the user's own), by id: Meta apps, and their Threads sides. */
      apps: Record<string, RegisteredApp>;
      ownApps: () => Array<{ id: string; vendor: string; name: string }>;
      openExternal: (url: string) => void;
      showSignInLink: (url: string) => void;
      /** Restart a connection so its tools start with the accounts just saved. */
      restart: (clientId: string, connectionId: string) => void;
      onChange: () => void;
      fetchFn?: typeof fetch;
      /** Meta's and Threads' addresses, and Bluesky's, unless a test says otherwise. */
      endpoints?: { graph?: string; threadsRoot?: string; bluesky?: string };
      now?: () => number;
    },
  ) {}

  private get fetch(): typeof fetch {
    return this.deps.fetchFn ?? fetch;
  }
  private get graph(): string {
    return this.deps.endpoints?.graph ?? META_GRAPH;
  }
  private get threadsRoot(): string {
    return this.deps.endpoints?.threadsRoot ?? THREADS_GRAPH_ROOT;
  }
  private get threadsApi(): string {
    return this.deps.endpoints?.threadsRoot ? `${this.deps.endpoints.threadsRoot}/v1.0` : THREADS_GRAPH;
  }
  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  private connection(clientId: string, connectionId: string): { clientName: string; conn: Connection & { id: string; name: string } } {
    const client = this.deps.store.view(clientId);
    const conn = client?.connections.find((c) => c.id === connectionId);
    if (!client || !conn) throw new StoreError("That tool no longer exists. Close this window and open it again.");
    if (!isSocial(conn)) throw new SocialError("That isn't a Social connection.");
    return { clientName: client.name, conn: conn as Connection & { id: string; name: string } };
  }

  accounts(clientId: string, connectionId: string): SocialAccounts {
    return parseAccounts(this.deps.store.secretSetting(clientId, connectionId, SOCIAL_ACCOUNTS_SETTING));
  }

  private save(clientId: string, connectionId: string, accounts: SocialAccounts): void {
    this.deps.store.setSecretSetting(clientId, connectionId, SOCIAL_ACCOUNTS_SETTING, JSON.stringify(accounts));
    this.deps.restart(clientId, connectionId);
    this.deps.onChange();
  }

  private metaApps(): Array<{ id: string; name: string; threads: boolean }> {
    return this.deps
      .ownApps()
      .filter((a) => a.vendor === "meta" && this.deps.apps[a.id])
      .map((a) => ({ id: a.id, name: a.name, threads: !!this.deps.apps[threadsAppIdOf(a.id)] }));
  }

  summary(clientId: string, connectionId: string): SocialSummary {
    this.connection(clientId, connectionId);
    const a = this.accounts(clientId, connectionId);
    return {
      ...(a.facebook
        ? {
            facebook: {
              ...(a.facebook.signedInAs ? { signedInAs: a.facebook.signedInAs } : {}),
              pages: a.facebook.pages.map((p) => ({ id: p.id, name: p.name, ...(p.instagram ? { instagram: `@${p.instagram.username}` } : {}) })),
              needsSignIn: a.facebook.needsSignIn === true,
            },
          }
        : {}),
      ...(a.threads ? { threads: { username: a.threads.username, ...(a.threads.expiresAt ? { expiresAt: a.threads.expiresAt } : {}), needsSignIn: a.threads.needsSignIn === true } } : {}),
      ...(a.bluesky ? { bluesky: { handle: a.bluesky.handle } } : {}),
      metaApps: this.metaApps(),
    };
  }

  /** Whether any of the connection's accounts needs a new sign-in (for the tool's status). */
  needsSignIn(clientId: string, connectionId: string): string[] {
    const a = this.accounts(clientId, connectionId);
    return [...(a.facebook?.needsSignIn ? ["Facebook"] : []), ...(a.threads?.needsSignIn ? ["Threads"] : [])];
  }

  private chooseApp(appId: string | undefined, threads: boolean): RegisteredApp {
    const apps = this.metaApps().filter((a) => !threads || a.threads);
    if (!this.metaApps().length) throw new SocialError('Signing in with Facebook or Threads goes through a Meta app of your own. Set one up under "Your own apps" first: it\'s free, and the steps are there.');
    if (!apps.length) throw new SocialError('Threads needs the Threads app ID and secret of your Meta app. Add them to the app under "Your own apps" (the steps are there).');
    const chosen = appId ? apps.find((a) => a.id === appId) : apps[0];
    if (!chosen) throw new SocialError("That Meta app isn't set up anymore. Choose another one.");
    return this.deps.apps[threads ? threadsAppIdOf(chosen.id) : chosen.id]!;
  }

  private browser(): { open: (url: string) => void; signal: AbortSignal; done: () => void } {
    this.signingIn?.abort();
    const ctrl = new AbortController();
    this.signingIn = ctrl;
    return {
      open: (url) => {
        this.deps.showSignInLink(url);
        this.deps.openExternal(url);
      },
      signal: ctrl.signal,
      done: () => {
        if (this.signingIn === ctrl) this.signingIn = undefined;
      },
    };
  }

  cancelSignIn(): void {
    this.signingIn?.abort();
  }

  /** "Sign in with Facebook": the Pages the person chooses, each with its own token, and their Instagram accounts. */
  async signInFacebook(clientId: string, connectionId: string, appId?: string): Promise<SocialSummary> {
    const { clientName, conn } = this.connection(clientId, connectionId);
    const app = this.chooseApp(appId, false);
    const store = memoryStore();
    const b = this.browser();
    try {
      await signInDirect({ label: `Facebook for ${clientName}`, store, key: "facebook", openBrowser: b.open, signal: b.signal, app, scope: socialScopes(conn, "facebook"), fetchFn: this.fetch });
    } catch (err) {
      if (err instanceof SignInError) throw new SocialError(err.message);
      throw err;
    } finally {
      b.done();
    }
    const userToken = store.saved?.tokens?.access_token;
    if (!userToken) throw new SocialError(`Facebook didn't finish the sign-in for ${clientName}. Try again.`);
    const me = await this.metaGet("/me", { fields: "id,name" }, userToken);
    const pages: NonNullable<SocialAccounts["facebook"]>["pages"] = [];
    let path: string | undefined = "/me/accounts";
    let params: Record<string, string> = { fields: "id,name,access_token,instagram_business_account{id,username}", limit: "100" };
    for (let n = 0; path && n < 10; n++) {
      const page = await this.metaGet(path, params, userToken);
      for (const p of (Array.isArray(page.data) ? page.data : []) as Array<Record<string, any>>) {
        if (typeof p.id !== "string" || typeof p.access_token !== "string") continue;
        const ig = p.instagram_business_account;
        pages.push({ id: p.id, name: String(p.name ?? p.id), token: p.access_token, ...(ig?.id ? { instagram: { id: String(ig.id), username: String(ig.username ?? ig.id) } } : {}) });
      }
      const after = page.paging?.cursors?.after;
      path = typeof page.paging?.next === "string" && typeof after === "string" ? "/me/accounts" : undefined;
      params = { ...params, after: String(after) };
    }
    if (!pages.length) {
      throw new SocialError(
        `Facebook didn't share any Pages for ${clientName}. Sign in again and, when Facebook asks which Pages Ringkeeper may use, pick ${clientName}'s. The person signing in needs a role on those Pages, and (while your Meta app is in development) on the app.`,
      );
    }
    const accounts = this.accounts(clientId, connectionId);
    accounts.facebook = { pages, ...(typeof me.name === "string" ? { signedInAs: me.name } : {}), app: app.id };
    this.lastFacebookCheck.set(`${clientId}/${connectionId}`, this.now());
    this.save(clientId, connectionId, accounts);
    return this.summary(clientId, connectionId);
  }

  private async metaGet(path: string, params: Record<string, string>, token: string): Promise<Record<string, any>> {
    let res: Response;
    try {
      res = await this.fetch(`${this.graph}${path}?${new URLSearchParams(params)}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20_000) });
    } catch {
      throw new SocialError("Couldn't reach Facebook. Check this computer's internet connection and try again.");
    }
    const body = (await res.json().catch(() => ({}))) as Record<string, any>;
    if (!res.ok || body.error) {
      const said = typeof body.error?.message === "string" ? body.error.message.split(token).join("[hidden]") : `status ${res.status}`;
      throw new SocialError(`Facebook didn't share the Pages (${said}). Try signing in again.`);
    }
    return body;
  }

  /** "Sign in with Threads": the profile, with a sign-in lasting 60 days (renewed here). */
  async signInThreads(clientId: string, connectionId: string, appId?: string): Promise<SocialSummary> {
    const { clientName, conn } = this.connection(clientId, connectionId);
    const app = this.chooseApp(appId, true);
    const store = memoryStore();
    const b = this.browser();
    try {
      await signInDirect({ label: `Threads for ${clientName}`, store, key: "threads", openBrowser: b.open, signal: b.signal, app, scope: socialScopes(conn, "threads"), fetchFn: this.fetch });
    } catch (err) {
      if (err instanceof SignInError) throw new SocialError(err.message);
      throw err;
    } finally {
      b.done();
    }
    const short = store.saved?.tokens?.access_token;
    if (!short) throw new SocialError(`Threads didn't finish the sign-in for ${clientName}. Try again.`);
    const lasting = await this.threadsGet(`${this.threadsRoot}/access_token`, { grant_type: "th_exchange_token", client_secret: app.clientSecret ?? "", access_token: short }, [short, app.clientSecret ?? ""]);
    const token = String(lasting.access_token ?? "");
    if (!token) throw new SocialError(`Threads didn't finish the sign-in for ${clientName}. Try again.`);
    const me = await this.threadsGet(`${this.threadsApi}/me`, { fields: "id,username", access_token: token }, [token]);
    const accounts = this.accounts(clientId, connectionId);
    accounts.threads = {
      id: String(me.id),
      username: String(me.username ?? me.id),
      token,
      expiresAt: this.now() + Number(lasting.expires_in ?? 60 * 24 * 60 * 60) * 1000,
      obtainedAt: this.now(),
      app: app.id,
    };
    this.save(clientId, connectionId, accounts);
    return this.summary(clientId, connectionId);
  }

  private async threadsGet(url: string, params: Record<string, string>, secrets: string[]): Promise<Record<string, any>> {
    let res: Response;
    try {
      res = await this.fetch(`${url}?${new URLSearchParams(params)}`, { signal: AbortSignal.timeout(20_000) });
    } catch {
      throw new SocialError("Couldn't reach Threads. Check this computer's internet connection and try again.");
    }
    const body = (await res.json().catch(() => ({}))) as Record<string, any>;
    if (!res.ok || body.error) {
      let said = typeof body.error?.message === "string" ? body.error.message : `status ${res.status}`;
      for (const s of secrets) if (s) said = said.split(s).join("[hidden]");
      const err = new SocialError(`Threads didn't finish the sign-in (${said}). Try again.`);
      (err as SocialError & { code?: number }).code = typeof body.error?.code === "number" ? body.error.code : res.status === 401 ? 190 : 0;
      throw err;
    }
    return body;
  }

  /** A Bluesky account: checked with Bluesky (an app password only), then saved. */
  async setBluesky(clientId: string, connectionId: string, handle: string, appPassword: string): Promise<SocialSummary> {
    this.connection(clientId, connectionId);
    const h = handle.trim().replace(/^@/, "").toLowerCase();
    const p = appPassword.trim().toLowerCase();
    if (!new RegExp(HANDLE_PATTERN).test(h)) throw new SocialError("That isn't a Bluesky handle. It looks like acme.bsky.social (or the company's own domain).");
    if (!new RegExp(APP_PASSWORD_PATTERN).test(p)) {
      throw new SocialError("Use an app password, not the account's own password: Bluesky > Settings > Privacy and security > App passwords > Add App Password. It looks like abcd-efgh-ijkl-mnop.");
    }
    try {
      await checkBluesky(h, p, this.fetch, this.deps.endpoints?.bluesky);
    } catch (err) {
      throw new SocialError(err instanceof Error ? err.message : String(err));
    }
    const accounts = this.accounts(clientId, connectionId);
    accounts.bluesky = { handle: h, appPassword: p };
    this.save(clientId, connectionId, accounts);
    return this.summary(clientId, connectionId);
  }

  /** Disconnects one platform from this client's Social connection. (The sign-in can also be removed on the platform's own settings.) */
  remove(clientId: string, connectionId: string, platform: "facebook" | "threads" | "bluesky"): SocialSummary {
    this.connection(clientId, connectionId);
    const accounts = this.accounts(clientId, connectionId);
    delete accounts[platform];
    this.save(clientId, connectionId, accounts);
    return this.summary(clientId, connectionId);
  }

  /**
   * Keeps every Social connection's sign-ins working: renews a Threads sign-in in its last 30
   * days, and checks the Facebook Pages once a day. Marks one Meta no longer accepts as needing
   * a new sign-in. Never throws (offline just means: try again next time).
   */
  async renew(): Promise<void> {
    const now = this.now();
    for (const client of this.deps.store.listAll()) {
      for (const conn of client.connections) {
        if (!isSocial(conn)) continue;
        try {
          await this.renewOne(client.id, conn.id, now);
        } catch {
          // offline or the service was down: next time
        }
      }
    }
  }

  private async renewOne(clientId: string, connectionId: string, now: number): Promise<void> {
    const accounts = this.accounts(clientId, connectionId);
    let changed = false;
    const t = accounts.threads;
    if (t && !t.needsSignIn && t.expiresAt !== undefined) {
      if (t.expiresAt <= now) {
        t.needsSignIn = true;
        changed = true;
      } else if (t.expiresAt - now < THREADS_RENEW_WITHIN_MS && now - (t.obtainedAt ?? 0) >= THREADS_MIN_AGE_MS) {
        try {
          const fresh = await this.threadsGet(`${this.threadsRoot}/refresh_access_token`, { grant_type: "th_refresh_token", access_token: t.token }, [t.token]);
          if (typeof fresh.access_token === "string") {
            Object.assign(t, { token: fresh.access_token, expiresAt: now + Number(fresh.expires_in ?? 60 * 24 * 60 * 60) * 1000, obtainedAt: now });
            changed = true;
          }
        } catch (err) {
          if ((err as { code?: number }).code === 190) {
            t.needsSignIn = true;
            changed = true;
          }
        }
      }
    }
    const fb = accounts.facebook;
    const key = `${clientId}/${connectionId}`;
    if (fb?.pages.length && !fb.needsSignIn && now - (this.lastFacebookCheck.get(key) ?? 0) >= FACEBOOK_CHECK_EVERY_MS) {
      this.lastFacebookCheck.set(key, now);
      const page = fb.pages[0]!;
      const res = await this.fetch(`${this.graph}/me?fields=id`, { headers: { Authorization: `Bearer ${page.token}` }, signal: AbortSignal.timeout(20_000) });
      const body = (await res.json().catch(() => ({}))) as { error?: { code?: number } };
      if (body.error?.code === 190 || body.error?.code === 102) {
        fb.needsSignIn = true;
        changed = true;
      }
    }
    if (changed) this.save(clientId, connectionId, accounts);
  }
}
