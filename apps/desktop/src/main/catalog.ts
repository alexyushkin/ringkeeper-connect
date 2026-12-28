// Catalog actions for the window: add a known service, sign in to it, and
// open a vendor's "where to find this key" page.
import {
  ACCESS_SETTING,
  BUILTIN_COMMAND,
  CatalogInputError,
  KEY_EXPIRES_SETTING,
  buildConnection,
  catalog,
  checkField,
  chosenAccess,
  optionSettings,
  scopeFor,
  type CatalogOption,
  type CatalogService,
  type KeyCheck,
} from "@ringkeeper/catalog";
import { SOCIAL_ACCOUNTS_SETTING, checkMailbox, checkMetaToken } from "@ringkeeper/tools";
import {
  SignInError,
  StoreError,
  oauthKey,
  signIn,
  signInDirect,
  type ClientStore,
  type Gateway,
  type OAuthStateStore,
  type RegisteredApp,
  vendorName,
  WORKSPACE_REST_ENDS,
} from "@ringkeeper/gateway";

import { OWN_APP_LINKS, type ConnectionView } from "../shared/api.js";
import { hasWorkspace, switchPlan } from "./google-switch.js";
import { serviceOf } from "./help.js";
import { switchToSignIn } from "./sign-in-finder.js";

export class CatalogActionError extends Error {}

/** The built-in Google account once Google's cutoff applies: what's left in it. */
const GOOGLE_ACCOUNT_AFTER_CUTOFF =
  "Search Console, Analytics, YouTube and Google Ads for one of the client's Google accounts. For Gmail, Drive, Calendar, Docs and Sheets, add Google's own tools (Gmail, Google Drive…).";

/** The built-in Google option without its Gmail, Drive, Calendar, Sheets and Docs tick boxes. */
function withoutWorkspaceTicks(o: CatalogOption): CatalogOption {
  if (!o.access) return o;
  const kept = o.access.filter((a) => !WORKSPACE_TICKS.has(a.id));
  // Something stays ticked to begin with.
  return { ...o, access: kept.some((a) => a.default) ? kept : kept.map((a, i) => (i === 0 ? { ...a, default: true } : a)) };
}
const WORKSPACE_TICKS = new Set(["mail_read", "mail_send", "mail_drafts", "mail_trash", "drive_files", "drive_read_all", "calendar_read", "calendar_write", "sheets_read", "sheets_write", "docs_read", "docs_write"]);

/** Google's own tools: what to do when no Google app of the user's is made for AI tools. */
export const GOOGLE_AGENT_APP_NEEDED =
  'Google only lets AI tools reach its own tools through a Google app made for them. Under "Your own apps", add a Google app whose client was created with "Use this client for an AI-powered agent" ticked (the steps are there), then try again.';

/** Meta's own ads server: it only lets the AI apps Meta approved in (a token from any other app gets 401). */
export const META_ADS_SERVER = "https://mcp.facebook.com/ads";

/** What "Test connection" found. `reached` is false when the vendor couldn't be asked at all (offline). */
export interface KeyCheckResult {
  ok: boolean;
  message: string;
  /** When the key stops working (ISO), or null when it doesn't run out or isn't known. */
  expiresAt: string | null;
  reached: boolean;
}

/** Checks a pasted key with its vendor. `settings`: the tool's other settings, for checks that need them (a mail server's name and port). */
export async function checkKeyWithVendor(check: KeyCheck, key: string, f: typeof fetch = fetch, settings: Record<string, string> = {}): Promise<KeyCheckResult> {
  switch (check) {
    case "imap-login": {
      const r = await checkMailbox(settings);
      return { ...r, expiresAt: null };
    }
    case "meta-token": {
      const r = await checkMetaToken(key, f);
      if (r.ok) return { ok: true, message: r.message, expiresAt: r.expiresAt, reached: true };
      return { ok: false, message: r.message, expiresAt: null, reached: !/Couldn't reach|took too long/.test(r.message) };
    }
  }
}

/** The key a check looks at: the option's first required secret field. */
function checkedField(option: CatalogOption) {
  return option.fields.find((f) => f.secret && f.required);
}

/** Where "Request a tool" goes. Empty address: the public contact page instead. */
export const REQUEST_TOOL_EMAIL = "requests@yushkin.us";
export const REQUEST_TOOL_PAGE = "https://yushkin.us";

/** The email "Request a tool" opens: what was searched goes in the subject and the first line. */
export function requestToolMailto(
  searched: string,
  email = REQUEST_TOOL_EMAIL,
): string {
  const what = String(searched ?? "")
    .slice(0, 80)
    .replace(/\s+/g, " ")
    .trim();
  const subject = `Tool request: ${what}`;
  const body = [
    `Tool name: ${what}`,
    "What I'd like the AI to do with it: ",
    "How to reach me: ",
    "",
  ].join("\r\n");
  return `mailto:${email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

/** Where "Did it work?" reports go, as an email the user sees and chooses to send. */
export const FEEDBACK_EMAIL = "alexey@yushkin.us";

/** Whether to ask "Did it work?" after this sign-in: the first time for its service on this computer. */
export function feedbackServiceFor(
  conn: ConnectionView,
  answered: Record<string, unknown> | undefined,
  services: CatalogService[] = catalog.services,
): CatalogService | undefined {
  const service = serviceOf(conn, services);
  return service && !(service.id in (answered ?? {})) ? service : undefined;
}

/**
 * The email "Worked" or "Had a problem" opens. Only the service, how it connects, its status here,
 * the version and the system: never the client's name (taken out of the status too), never a key.
 */
export function feedbackMailto(
  input: {
    worked: boolean;
    service: { id: string; name: string; beta?: boolean };
    how: string;
    status: string;
    clientName: string;
    version: string;
    system: string;
  },
  email = FEEDBACK_EMAIL,
): string {
  const scrub = (t: string) => (input.clientName.trim() ? t.split(input.clientName).join("[client]") : t);
  const subject = input.worked ? `Ringkeeper Connect: ${input.service.name} worked` : `Ringkeeper Connect: a problem with ${input.service.name}`;
  const body = [
    `Tool: ${input.service.name}${input.service.beta ? " (Beta)" : ""}`,
    `How it connects: ${input.how}`,
    `Result: ${input.worked ? "Worked" : "Had a problem"}`,
    `Status in Ringkeeper Connect: ${scrub(input.status).slice(0, 500)}`,
    `Ringkeeper Connect ${input.version} on ${input.system}`,
    "",
    ...(input.worked ? ["Anything else (optional): ", ""] : ["What happened: ", "", "What you expected: ", ""]),
  ].join("\r\n");
  return `mailto:${email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

/** Every link the catalog may open, and the Google Cloud and Microsoft Entra pages of "your own app"; nothing else is opened from the window. */
const allowedLinks = new Set([
  ...catalog.services.flatMap((s) =>
    s.options.flatMap((o) =>
      o.fields.flatMap((f) => (f.where ? [f.where.url] : [])),
    ),
  ),
  ...OWN_APP_LINKS,
]);

/** The sign-in a Google account needs after Edit ticked something new: only the new permissions. */
export function incrementalScope(previous: string, wanted: string): string | undefined {
  const had = new Set(previous.split(/\s+/).filter(Boolean));
  const added = wanted.split(/\s+/).filter((s) => s && !had.has(s));
  return added.length ? [...new Set(["openid", "email", ...added])].join(" ") : undefined;
}

export class CatalogActions {
  private signingIn?: AbortController;
  /**
   * Google accounts whose Edit ticked something new, by client/connection: what they had
   * allowed before. Their next sign-in asks only for what's new, and Google keeps the rest
   * (include_granted_scopes). Kept until that sign-in; after a restart it's a full sign-in.
   */
  private readonly grantedBefore = new Map<string, string>();

  constructor(
    private readonly deps: {
      store: ClientStore;
      gateway: () => Gateway;
      oauthStore: OAuthStateStore;
      openExternal: (url: string) => void;
      /** Tells the window the sign-in address, for the "copy link" fallback. */
      showSignInLink: (url: string) => void;
      onChange: () => void;
      /** The apps sign-ins can use, by id: the user's own (Ringkeeper Connect ships none). */
      apps?: Record<string, RegisteredApp>;
      /** The user's own apps, by name (see own-apps.ts). */
      ownApps?: () => Array<{ id: string; vendor: string; name: string; agent?: boolean }>;
      /** Checks a pasted key with its vendor ("Test connection"); swappable in tests. */
      checkKey?: (check: KeyCheck, key: string, settings: Record<string, string>) => Promise<KeyCheckResult>;
    },
  ) {}

  /** The apps a sign-in with this vendor can go through: only the user's own, never one of Ringkeeper Connect's. */
  private signInApps(vendor: string, agentOnly = false): Array<{ id: string; name: string }> {
    const apps = this.deps.apps ?? {};
    return (this.deps.ownApps?.() ?? []).filter((a) => a.vendor === vendor && apps[a.id] && (!agentOnly || a.agent)).map((a) => ({ id: a.id, name: a.name }));
  }

  /** The catalog, with options that sign in through an app of the user's own marked unavailable until they've added one. */
  services(): CatalogService[] {
    const restOpen = this.workspaceRestOpen();
    return catalog.services.map((s) => ({
      ...s,
      ...(s.id === "google" && !restOpen ? { description: GOOGLE_ACCOUNT_AFTER_CUTOFF } : {}),
      options: s.options.map((original) => {
        // Gmail, Drive, Calendar, Sheets and Docs come from Google's own tools now.
        const o = s.id === "google" && !restOpen ? withoutWorkspaceTicks(original) : original;
        if (!o.app) return o;
        const signInApps = this.signInApps(o.app, !!o.agentApp);
        return signInApps.length ? { ...o, signInApps } : { ...o, unavailable: true };
      }),
    }));
  }

  add(
    clientId: string,
    serviceId: string,
    optionId: string,
    answers: Record<string, string>,
    name?: string,
    access?: string[],
    /** Which app it signs in through (one of the user's own); the first offered when left out. */
    appId?: string,
    /** When the pasted key stops working, from its check (kept so the tool can warn a week ahead). */
    keyExpires?: string | null,
  ): { connectionId: string; needsSignIn: boolean } {
    let input;
    try {
      input = buildConnection(serviceId, optionId, answers, name, access);
    } catch (err) {
      if (err instanceof CatalogInputError)
        throw new CatalogActionError(err.message);
      throw err;
    }
    if (keyExpires) input = { ...input, fields: [...input.fields, { name: KEY_EXPIRES_SETTING, value: keyExpires, secret: false }] };
    // Social: its accounts are connected next, in its own window, and kept here (encrypted).
    if (this.option(serviceId, optionId)?.accounts) input = { ...input, fields: [...input.fields, { name: SOCIAL_ACCOUNTS_SETTING, value: "{}", secret: true }] };
    if (input.oauthApp) {
      const vendor = input.oauthApp;
      const agentOnly = !!this.option(serviceId, optionId)?.agentApp;
      const choices = this.signInApps(vendor, agentOnly);
      const chosen = appId ?? choices[0]?.id;
      if (!chosen || !choices.some((c) => c.id === chosen))
        throw new CatalogActionError(
          agentOnly && !choices.length
            ? GOOGLE_AGENT_APP_NEEDED
            : choices.length
            ? `That ${vendorName(vendor)} app isn't set up anymore. Choose another one.`
            : vendor === "meta"
              ? 'Meta Ads signs in through your own Meta app. Set one up under "Your own apps" first.'
              : vendor === "hubspot" || vendor === "asana"
                ? `${vendorName(vendor)} signs in through your own ${vendorName(vendor)} app. Set one up under "Your own apps" first.`
                : `This signs in through a ${vendorName(vendor)} app of your own. Set one up under "Your own apps" first: it's free, and the steps are there.`,
        );
      input = { ...input, oauthApp: chosen };
    }
    const conn = this.deps.store.addConnection(clientId, input);
    return { connectionId: conn.id, needsSignIn: input.auth === "oauth" };
  }

  private option(serviceId: string, optionId: string): CatalogOption | undefined {
    return catalog.services.find((s) => s.id === serviceId)?.options.find((o) => o.id === optionId);
  }

  /** The catalog option one of Ringkeeper Connect's own tools was added with. */
  private builtInOption(conn: { kind: string; command?: string; args?: string[]; auth?: string }, preferCheck = false): CatalogOption | undefined {
    if (conn.kind !== "local" || conn.command !== BUILTIN_COMMAND) return undefined;
    const all = catalog.services
      .flatMap((s) => s.options)
      .filter((o) => o.kind === "local" && o.command === BUILTIN_COMMAND && o.args[0] === conn.args?.[0]);
    if (preferCheck) return all.find((o) => o.check) ?? all[0];
    // Meta Ads has two: the one this tool was added with signs in, or takes a pasted token.
    return all.find((o) => (o.auth === "oauth") === (conn.auth === "oauth")) ?? all[0];
  }

  /**
   * "Test connection": checks a pasted key with its vendor. For a tool already added, a
   * key left empty means the one saved for it.
   */
  async testKey(
    serviceId: string,
    optionId: string,
    answers: Record<string, string>,
    existing?: { clientId: string; connectionId: string },
  ): Promise<KeyCheckResult> {
    let option = this.option(serviceId, optionId);
    let saved: Record<string, string> = {};
    if (existing) {
      const client = this.deps.store.toGatewayConfig().clients.find((c) => c.id === existing.clientId);
      const conn = client?.connections.find((c) => c.id === existing.connectionId);
      if (!conn) throw new StoreError("That tool no longer exists.");
      option = this.builtInOption(conn as { kind: string; command?: string; args?: string[] }, true);
      saved = conn.kind === "local" ? (conn.env ?? {}) : {};
    }
    const field = option ? checkedField(option) : undefined;
    if (!option?.check || !field) throw new CatalogActionError("This tool can't be tested here.");
    const typed = (answers[field.id] ?? "").trim();
    let key = typed || saved[field.id] || "";
    if (!key) return { ok: false, message: `Paste the ${field.label.toLowerCase()} first.`, expiresAt: null, reached: false };
    try {
      key = checkField(field, key);
    } catch (err) {
      if (err instanceof CatalogInputError) return { ok: false, message: err.message, expiresAt: null, reached: false };
      throw err;
    }
    // A check that needs the tool's other settings too (signing in to a mail server): what was
    // typed, over what's saved; for a tool not added yet, everything it would start with.
    let settings: Record<string, string> = {};
    if (option.check === "imap-login") {
      const typedAll = Object.fromEntries(Object.entries(answers).map(([k, v]) => [k, String(v ?? "").trim()]).filter(([, v]) => v));
      try {
        settings = existing ? { ...saved, ...typedAll, [field.id]: key } : optionSettings(option, answers);
      } catch (err) {
        if (err instanceof CatalogInputError) return { ok: false, message: err.message, expiresAt: null, reached: false };
        throw err;
      }
    }
    return this.deps.checkKey ? this.deps.checkKey(option.check, key, settings) : checkKeyWithVendor(option.check, key, fetch, settings);
  }

  /**
   * Add from the catalog, checking a pasted key with its vendor first when the tool can
   * (Meta Ads): a key the vendor refused isn't added; when the vendor can't be reached,
   * it's added unchecked.
   */
  async addChecked(
    clientId: string,
    serviceId: string,
    optionId: string,
    answers: Record<string, string>,
    name?: string,
    access?: string[],
    appId?: string,
  ): Promise<{ connectionId: string; needsSignIn: boolean }> {
    const option = this.option(serviceId, optionId);
    let expires: string | null = null;
    if (option?.check) {
      const r = await this.testKey(serviceId, optionId, answers);
      if (!r.ok && r.reached) throw new CatalogActionError(r.message);
      expires = r.ok ? r.expiresAt : null;
    }
    return this.add(clientId, serviceId, optionId, answers, name, access, appId, expires);
  }

  /** editBuiltIn, checking a newly pasted key with its vendor first (as addChecked). */
  async editBuiltInChecked(
    clientId: string,
    connectionId: string,
    name: string,
    access?: string[],
    keys?: Record<string, string>,
  ): Promise<{ needsSignIn: boolean }> {
    const typed = Object.fromEntries(Object.entries(keys ?? {}).filter(([, v]) => String(v ?? "").trim()));
    if (!Object.keys(typed).length) return this.editBuiltIn(clientId, connectionId, name, access, keys);
    const conn = this.deps.store.view(clientId)?.connections.find((c) => c.id === connectionId);
    const option = conn ? this.builtInOption(conn as { kind: string; command?: string; args?: string[] }, true) : undefined;
    // Only a tool that can be tested is tested (a new Meta token, a changed mail server).
    // Unticking something (Allow sending) takes a power away: it's saved even when the vendor can't be asked or refuses.
    const onlyUnticks = Object.entries(typed).every(([id, v]) => v === "off" && option?.fields.some((f) => f.id === id && f.tick));
    if (!option?.check || onlyUnticks) return this.editBuiltIn(clientId, connectionId, name, access, keys);
    const r = await this.testKey("", "", typed, { clientId, connectionId });
    if (!r.ok && r.reached) throw new CatalogActionError(r.message);
    return this.editBuiltIn(clientId, connectionId, name, access, keys, r.ok ? r.expiresAt : undefined);
  }

  /**
   * Edit one of Ringkeeper Connect's own tools (a Google or Microsoft account): its name, and
   * what the AI may do. Ticking something new needs a new sign-in (the account has to allow
   * it); unticking keeps the sign-in, and the tool just stops offering those actions.
   */
  editBuiltIn(
    clientId: string,
    connectionId: string,
    name: string,
    access?: string[],
    /** A new key for a tool that takes one (Meta Ads), by field; empty keeps the saved one. */
    keys?: Record<string, string>,
    /** When that new key stops working: a date, null when it doesn't, undefined when unknown. */
    keyExpires?: string | null,
  ): { needsSignIn: boolean } {
    const client = this.deps.store.view(clientId);
    const conn = client?.connections.find((c) => c.id === connectionId);
    if (!client || !conn) throw new StoreError("That tool no longer exists.");
    if (conn.kind !== "local" || conn.command !== BUILTIN_COMMAND)
      throw new CatalogActionError("Only Ringkeeper Connect's own tools are edited here.");
    const option = this.builtInOption(conn, !!keys && Object.keys(keys).length > 0);
    let fields: Array<{ name: string; secret: boolean; value?: string }> = conn.fields.map((f) =>
      f.secret ? { name: f.name, secret: true } : { name: f.name, secret: false, value: f.value },
    );
    for (const [id, raw] of Object.entries(keys ?? {})) {
      const field = option?.fields.find((f) => f.id === id);
      // An empty key keeps the saved one; an empty plain setting (a mail folder's name) is cleared.
      if (!field || (field.secret && !String(raw ?? "").trim())) continue;
      let value;
      try {
        value = checkField(field, raw);
      } catch (err) {
        if (err instanceof CatalogInputError) throw new CatalogActionError(err.message);
        throw err;
      }
      const has = fields.some((f) => f.name === id);
      fields = has ? fields.map((f) => (f.name === id ? { name: id, secret: !!field.secret, value } : f)) : [...fields, { name: id, secret: !!field.secret, value }];
      if (!field.secret) continue;
      // A new key: when the old one ran out no longer applies.
      fields = fields.filter((f) => f.name !== KEY_EXPIRES_SETTING);
      if (keyExpires) fields.push({ name: KEY_EXPIRES_SETTING, secret: false, value: keyExpires });
    }
    let scope = conn.scope;
    const signedInBefore = conn.auth === "oauth" && !!conn.signedIn;
    if (option?.access && access) {
      let chosen;
      try {
        chosen = chosenAccess(option.access, access);
      } catch (err) {
        if (err instanceof CatalogInputError) throw new CatalogActionError(err.message);
        throw err;
      }
      fields = [
        ...fields.filter((f) => f.name !== ACCESS_SETTING),
        { name: ACCESS_SETTING, secret: false, value: chosen.map((a) => a.id).join(",") },
      ];
      if (conn.auth) scope = scopeFor(option.scope, chosen);
    }
    const updated = this.deps.store.updateConnection(clientId, connectionId, {
      kind: "local",
      name,
      command: conn.command,
      args: [...conn.args],
      fields,
      ...(conn.auth ? { auth: conn.auth } : {}),
      ...(conn.oauthApp ? { oauthApp: conn.oauthApp } : {}),
      ...(scope ? { scope } : {}),
    });
    const isGoogle = conn.oauthApp === "google" || !!conn.oauthApp?.startsWith("google:");
    if (isGoogle && signedInBefore && !updated.signedIn && conn.scope) this.grantedBefore.set(`${clientId}/${connectionId}`, conn.scope);
    // The tool restarts with the new ticks (and name).
    this.deps.gateway().applyConfig(this.deps.store.toGatewayConfig(), this.deps.store.activeClientId);
    this.deps.gateway().restartConnection(clientId, connectionId);
    this.deps.onChange();
    return { needsSignIn: updated.auth === "oauth" && !updated.signedIn };
  }

  /**
   * A web connection added by hand or brought in from an AI app, at an address the catalog
   * signs in to through a registered app (Meta's ads server): it takes the first such app
   * offered, with the catalog's permissions. Without one, says how to get one.
   */
  private adoptApp(clientId: string, connectionId: string): void {
    const client = this.deps.store.view(clientId);
    const conn = client?.connections.find((c) => c.id === connectionId);
    if (!client || !conn || conn.kind !== "remote") return;
    const same = (u: string) => u.replace(/\/+$/, "").toLowerCase();
    // Meta's own ads server takes only the AI apps Meta approved, whatever app signs in: it
    // becomes Ringkeeper Connect's own Meta Ads tools, signed in through your Meta app.
    if (same(conn.url) === same(META_ADS_SERVER)) {
      const meta = catalog.services.find((s) => s.id === "meta_ads")?.options.find((o) => o.kind === "local" && o.auth === "oauth");
      if (!meta || meta.kind !== "local" || !meta.app) return;
      const chosen = this.signInApps(meta.app)[0];
      if (!chosen)
        throw new CatalogActionError(
          `${conn.name} for ${client.name} signs in through your own Meta app. Set one up under "Your own apps", then click Sign in again. Or remove it and add Meta Ads with an access token instead.`,
        );
      const ticks = chosenAccess(meta.access ?? [], undefined);
      this.deps.store.updateConnection(clientId, connectionId, {
        kind: "local",
        name: conn.name,
        command: meta.command,
        args: [...meta.args],
        auth: "oauth",
        oauthApp: chosen.id,
        scope: scopeFor(meta.scope, ticks),
        fields: [{ name: ACCESS_SETTING, secret: false, value: ticks.map((a) => a.id).join(",") }],
      });
      return;
    }
    if (conn.oauthApp) return;
    const option = catalog.services
      .flatMap((s) => s.options.map((o) => ({ s, o })))
      .find(({ o }) => o.kind === "remote" && o.app && same(o.url) === same(conn.url));
    if (!option?.o.app) return;
    const chosen = this.signInApps(option.o.app)[0];
    if (!chosen)
      throw new CatalogActionError(
        `${conn.name} for ${client.name} only lets apps Meta approved sign in, so Ringkeeper Connect signs in to it through your own ${vendorName(option.o.app)} app. Set one up under "Your own apps", then click Sign in again.`,
      );
    this.deps.store.updateConnection(clientId, connectionId, {
      kind: "remote",
      name: conn.name,
      url: conn.url,
      ...(conn.transport ? { transport: conn.transport } : {}),
      auth: "oauth",
      oauthApp: chosen.id,
      ...(option.o.scope ? { scope: option.o.scope } : {}),
      fields: conn.fields.map((f) => (f.secret ? { name: f.name, secret: true } : { name: f.name, secret: false, value: f.value })),
    });
  }

  async signIn(clientId: string, connectionId: string): Promise<void> {
    this.adoptApp(clientId, connectionId);
    // A web connection with no key whose server turned out to want a sign-in.
    const keyless = this.deps.store.view(clientId)?.connections.find((c) => c.id === connectionId);
    if (keyless?.kind === "remote" && !keyless.auth && !keyless.fields.length) switchToSignIn(this.deps.store, clientId, keyless);
    const client = this.deps.store.view(clientId);
    const conn = client?.connections.find((c) => c.id === connectionId);
    if (!client || !conn || conn.auth !== "oauth")
      throw new StoreError("That connection doesn't use sign-in.");
    // One of the user's own apps, or the client ID the service gave them for this connection.
    const app = conn.oauthApp ? this.deps.apps?.[conn.oauthApp] : this.deps.store.signInApp(clientId, connectionId);
    if (conn.oauthApp?.includes(":") && !app)
      throw new CatalogActionError(
        `The ${vendorName(conn.oauthApp)} app ${conn.name} for ${client.name} signs in through isn't set up on this computer anymore. Add it again under "Your own apps", or remove this tool and add it again.`,
      );
    if (conn.oauthApp && !app)
      throw new CatalogActionError(
        conn.oauthApp === "google" || conn.oauthApp === "microsoft"
          ? `${conn.name} for ${client.name} signs in through a ${vendorName(conn.oauthApp)} app of your own now. Set one up under "Your own apps", then remove this tool and add it again.`
          : `Signing in to ${conn.name} needs a newer version of Ringkeeper Connect. Update it, then try again.`,
      );
    this.signingIn?.abort();
    const ctrl = new AbortController();
    this.signingIn = ctrl;
    const openBrowser = (url: string) => {
      this.deps.showSignInLink(url);
      this.deps.openExternal(url);
    };
    try {
      if (conn.kind === "local" || app?.authorizationEndpoint) {
        // Ringkeeper Connect's own tools, and web connections through an app with its own
        // sign-in addresses (Meta): sign in straight with the vendor through that app.
        if (!app)
          throw new CatalogActionError(
            `Signing in to ${conn.name} needs a newer version of Ringkeeper Connect. Update it, then try again.`,
          );
        // After Edit ticked something new on a Google account: ask only for that.
        const before = this.grantedBefore.get(`${clientId}/${connectionId}`);
        const onlyNew = before ? incrementalScope(before, conn.scope ?? "") : undefined;
        await signInDirect({
          label: `${conn.name} for ${client.name}`,
          store: this.deps.oauthStore,
          key: oauthKey(clientId, connectionId),
          openBrowser,
          signal: ctrl.signal,
          app,
          scope: onlyNew ?? conn.scope ?? "",
          ...(onlyNew ? { authParams: { include_granted_scopes: "true" } } : {}),
        });
        this.grantedBefore.delete(`${clientId}/${connectionId}`);
      } else
        await signIn({
          serverUrl: conn.url,
          // A service that takes Ringkeeper Connect's app-ID page instead of registrations (Vercel).
          ...(!app && this.usesAppIdPage(conn.url) ? { appIdPage: true } : {}),
          label: `${conn.name} for ${client.name}`,
          store: this.deps.oauthStore,
          key: oauthKey(clientId, connectionId),
          openBrowser,
          signal: ctrl.signal,
          ...(app ? { app } : {}),
          ...(conn.scope ? { scope: conn.scope } : {}),
        });
    } catch (err) {
      if (err instanceof SignInError) throw new CatalogActionError(err.message);
      throw err;
    } finally {
      if (this.signingIn === ctrl) this.signingIn = undefined;
    }
    // The saved sign-in changes what the gateway should run.
    this.deps
      .gateway()
      .applyConfig(
        this.deps.store.toGatewayConfig(),
        this.deps.store.activeClientId,
      );
    this.deps.gateway().restartConnection(clientId, connectionId);
    // The first sign-in to this service here: ask "Did it work?" (answered once per service).
    const signedIn = this.deps.store.view(clientId)?.connections.find((c) => c.id === connectionId);
    const settings = this.deps.store.settings;
    const ask = signedIn && feedbackServiceFor(signedIn, settings.toolFeedback);
    if (ask) this.deps.store.updateSettings({ feedbackAsk: { clientId, connectionId, serviceId: ask.id } });
    this.deps.onChange();
  }

  /** Ringkeeper Connect's own Gmail, Drive, Calendar, Sheets and Docs tools are still allowed on this computer. */
  workspaceRestOpen(now = Date.now()): boolean {
    return !!this.deps.store.settings.googleWorkspaceRest && now < WORKSPACE_REST_ENDS;
  }

  /**
   * "Switch to Google's official connection": a Google account with Ringkeeper Connect's own
   * tools becomes Google's own tools for its Gmail, Drive, Calendar, Docs and Sheets abilities, in
   * the same client, signing in through a Google app made for AI tools. What isn't Workspace stays
   * on the original; with nothing left, it's removed. The new tools then sign in together.
   */
  switchToGoogleOwn(clientId: string, connectionId: string, appId?: string): { connectionIds: string[]; kept: boolean } {
    const client = this.deps.store.view(clientId);
    const conn = client?.connections.find((c) => c.id === connectionId);
    if (!client || !conn) throw new StoreError("That tool no longer exists.");
    if (conn.kind !== "local" || conn.command !== BUILTIN_COMMAND || conn.args[0] !== "google")
      throw new CatalogActionError("Only a Google account added with Ringkeeper Connect's own tools can switch.");
    const ticked = (conn.fields.find((f) => f.name === ACCESS_SETTING)?.value ?? "").split(",").filter(Boolean);
    if (!hasWorkspace(ticked)) throw new CatalogActionError(`${conn.name} for ${client.name} has no Gmail, Drive, Calendar, Docs or Sheets to switch.`);
    const choices = this.signInApps("google", true);
    const chosen = appId ?? choices[0]?.id;
    if (!chosen || !choices.some((c) => c.id === chosen)) throw new CatalogActionError(choices.length ? "That Google app isn't set up anymore. Choose another one." : GOOGLE_AGENT_APP_NEEDED);
    const names = Object.fromEntries(catalog.services.map((x) => [x.id, x.name]));
    const plan = switchPlan(conn.name, ticked, names);
    const made: string[] = [];
    try {
      for (const p of plan.add) made.push(this.add(clientId, p.service, "signin", {}, p.name, p.access, chosen).connectionId);
    } catch (err) {
      // All or nothing: the original stays as it was.
      for (const id of made) this.deps.store.removeConnection(clientId, id);
      throw err;
    }
    if (plan.keep.length) {
      const option = this.builtInOption(conn);
      this.deps.store.updateConnection(clientId, connectionId, {
        kind: "local",
        name: conn.name,
        command: conn.command,
        args: [...conn.args],
        fields: [
          ...conn.fields.filter((f) => f.name !== ACCESS_SETTING).map((f) => (f.secret ? { name: f.name, secret: true } : { name: f.name, secret: false, value: f.value })),
          { name: ACCESS_SETTING, secret: false, value: plan.keep.join(",") },
        ],
        ...(conn.auth ? { auth: conn.auth } : {}),
        ...(conn.oauthApp ? { oauthApp: conn.oauthApp } : {}),
        // Fewer permissions: the saved sign-in still covers them.
        ...(option?.access ? { scope: scopeFor(option.scope, chosenAccess(option.access, plan.keep)) } : conn.scope ? { scope: conn.scope } : {}),
      });
    } else this.deps.store.removeConnection(clientId, connectionId);
    this.deps.gateway().applyConfig(this.deps.store.toGatewayConfig(), this.deps.store.activeClientId);
    this.deps.onChange();
    return { connectionIds: made, kept: plan.keep.length > 0 };
  }

  /**
   * Sign in once for several of Google's own tools of one client and account (after a switch): one
   * Google page asks for everything they need, and each keeps the same sign-in.
   */
  async signInTogether(clientId: string, connectionIds: string[]): Promise<void> {
    const client = this.deps.store.view(clientId);
    const conns = connectionIds.map((id) => client?.connections.find((c) => c.id === id));
    if (!client || !conns.length || conns.some((c) => !c || c.auth !== "oauth" || !c.oauthApp)) throw new StoreError("Those tools no longer exist.");
    const apps = new Set(conns.map((c) => c!.oauthApp));
    const app = this.deps.apps?.[[...apps][0]!];
    if (apps.size !== 1 || !app) throw new CatalogActionError("Sign in to each of these tools on its own.");
    const scope = [...new Set(conns.flatMap((c) => (c!.scope ?? "").split(/\s+/)).filter(Boolean))].join(" ");
    this.signingIn?.abort();
    const ctrl = new AbortController();
    this.signingIn = ctrl;
    const first = oauthKey(clientId, connectionIds[0]!);
    try {
      await signInDirect({
        label: `Google for ${client.name}`,
        store: this.deps.oauthStore,
        key: first,
        openBrowser: (url: string) => {
          this.deps.showSignInLink(url);
          this.deps.openExternal(url);
        },
        signal: ctrl.signal,
        app,
        scope,
      });
    } catch (err) {
      if (err instanceof SignInError) throw new CatalogActionError(err.message);
      throw err;
    } finally {
      if (this.signingIn === ctrl) this.signingIn = undefined;
    }
    const saved = this.deps.oauthStore.load(first);
    if (saved) for (const id of connectionIds.slice(1)) this.deps.oauthStore.save(oauthKey(clientId, id), structuredClone(saved));
    this.deps.gateway().applyConfig(this.deps.store.toGatewayConfig(), this.deps.store.activeClientId);
    for (const id of connectionIds) this.deps.gateway().restartConnection(clientId, id);
    this.deps.onChange();
  }

  /** Whether the catalog says this address signs in with the app-ID page. */
  private usesAppIdPage(url: string): boolean {
    const same = (a: string) => {
      try {
        const x = new URL(a);
        const y = new URL(url);
        return x.origin === y.origin && x.pathname.replace(/\/+$/, "") === y.pathname.replace(/\/+$/, "");
      } catch {
        return false;
      }
    };
    return catalog.services.some((s) => s.options.some((o) => o.kind === "remote" && o.appIdPage && same(o.url)));
  }

  cancelSignIn(): void {
    this.signingIn?.abort();
  }

  /** "Request a tool": an email with the search filled in, or the contact page until an address is set. */
  requestTool(searched: string): void {
    this.deps.openExternal(
      REQUEST_TOOL_EMAIL ? requestToolMailto(searched) : REQUEST_TOOL_PAGE,
    );
  }

  openLink(url: string): void {
    if (!allowedLinks.has(url))
      throw new CatalogActionError("That link can't be opened from here.");
    this.deps.openExternal(url);
  }
}
