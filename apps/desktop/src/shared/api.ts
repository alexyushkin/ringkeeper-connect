// The contract between the window and the main process. Secret values only
// ever travel window → main (when the user types a key), never back.
import type { ClientView, ConnectionInput, ConnectionView, CopyPreview, CopyResult, Settings } from "@ringkeeper/gateway/store";
import type { ActionChoice, ActionInfo, Activity, ClientGuard, ConnectionStatus } from "@ringkeeper/gateway";
import type { CatalogService } from "@ringkeeper/catalog";

export type { CatalogService };

export type { ActionChoice, ActionInfo, Activity, ClientGuard, ClientView, ConnectionInput, ConnectionView, CopyPreview, CopyResult, Settings, ConnectionStatus };

/** The tools every client gets are kept under this id (same as EVERY_CLIENT_ID in the gateway). */
export const EVERY_CLIENT_ID = "~every";

export type HostId = "claude-desktop" | "cursor" | "claude-code" | "vscode" | "kiro" | "antigravity" | "codex";

/**
 * Whether an AI app really uses Ringkeeper:
 * - connected: its bridge has contacted us since our entry was written
 * - added: entry written; restart the app to finish
 * - not_seeing: the app restarted since, and still no contact
 * - missing: the app removed our entry (Fix puts it back)
 * - not_connected / unreadable / not_installed
 */
export type AppStatus = "not_installed" | "unreadable" | "not_connected" | "missing" | "added" | "connected" | "not_seeing";

export interface HostView {
  id: HostId;
  label: string;
  status: AppStatus;
  problem?: string;
  /** Which settings file is used, when there was a choice. */
  note?: string;
  configPath: string;
  otherConnections: string[];
  lastContactAt?: number;
  /** Plain steps to check it's working. */
  howToCheck: string[];
  /** Added after the first release: not ticked in the wizard unless picked. */
  optIn: boolean;
  /** The app finds Ringkeeper through this other app's settings (so it has no entry of its own). */
  viaLabel?: string;
}

/** A connection found in an AI app that the user hasn't decided about yet. */
export interface FoundConnection {
  host: HostId;
  hostLabel: string;
  name: string;
}

export interface AppState {
  clients: ClientView[];
  /** The tools every client gets, shaped like a client (id EVERY_CLIENT_ID). */
  everyClient: ClientView;
  statuses: ConnectionStatus[];
  settings: Settings;
  hosts: HostView[];
  found: FoundConnection[];
  /** The first-run setup has been completed or skipped. */
  setupDone: boolean;
  version: string;
  /** A downloaded update waiting for a restart. */
  updateReady?: string;
  /** Where checking for updates is (installed copies only). */
  update?: UpdateState;
  /** Installed build (not a development run). */
  packaged: boolean;
  /** Goes up each time something is added to a client's activity, so an open list knows to reload. */
  activityCount: number;
  /** The keyboard shortcut that opens the list of clients, as this computer writes it; absent if it couldn't be set. */
  switchShortcut?: string;
}

/** What the setup wizard can bring in (no key values). */
export interface ImportCandidateView {
  key: string;
  name: string;
  from: string[];
  service?: string;
  /** Why it can't be brought in. */
  problem?: string;
  warnings: string[];
  /** Clients that already have it in Ringkeeper Connect (same name or same address); EVERY_CLIENT_ID for the tools every client gets. */
  inClients: Array<{ clientId: string; clientName: string; same: boolean }>;
  /** A helper that isn't any client's account (a browser helper, say): suggested for every client. */
  shared?: boolean;
}

/** An app Ringkeeper only reads connections from. */
export interface SourceView {
  label: string;
  count: number;
  /** Files that couldn't be read, each with a plain reason. */
  problems: string[];
}

/** A Claude Desktop extension, and the catalog tool for the same service if there is one. */
export interface ExtensionView {
  name: string;
  toolId?: string;
  toolName?: string;
}

export interface ImportScan {
  hosts: HostView[];
  candidates: ImportCandidateView[];
  /** Other AI apps that were read (connections only brought in, never changed there). */
  sources: SourceView[];
  extensions: ExtensionView[];
  /** Per client id: the catalog tools it already has. */
  clientTools: Record<string, string[]>;
}

export interface SetupRequest {
  /** Existing client id, or a name for a new client. */
  client: { id: string } | { newName: string };
  /** Candidate keys to bring in. */
  take: string[];
  /** Of those, the ones that go to the tools for every client instead of the client. */
  everyClient?: string[];
  /** The AI apps to set up. */
  hosts: HostId[];
  /** Catalog tools to add next (from extensions or web connectors); each still needs a sign-in or key. */
  tools: string[];
  /** Online connectors added by their address (Claude's or ChatGPT's own ones can't be read). */
  addresses?: Array<{ name: string; url: string }>;
}

export interface SetupOutcome {
  imported: string[];
  /** Plain-language problems, one per app or connection. */
  problems: string[];
  /** Apps that need a restart to pick up the change. */
  restart: string[];
  /** Plain-language warnings about built-in connectors or extensions for the same services. */
  overlaps: string[];
  /** Of `imported`, the ones that went to the tools for every client. */
  toEveryClient: string[];
  /** The client the tools went to, and the catalog tools still to add for it. */
  clientId: string;
  pendingTools: string[];
}

/** Every call resolves; failures carry a plain-language message instead of throwing. */
/** Google Cloud pages the "your own Google app" steps open (the only ones the window may open besides the catalog's). */
export const GOOGLE_CONSOLE = "https://console.cloud.google.com";
export const GOOGLE_APIS: Array<[label: string, id: string]> = [
  ["Gmail", "gmail.googleapis.com"],
  ["Drive", "drive.googleapis.com"],
  ["Calendar", "calendar-json.googleapis.com"],
  ["Sheets", "sheets.googleapis.com"],
  ["Docs", "docs.googleapis.com"],
  ["Search Console", "searchconsole.googleapis.com"],
  ["Analytics Data", "analyticsdata.googleapis.com"],
  ["Analytics Admin", "analyticsadmin.googleapis.com"],
  ["YouTube Data", "youtube.googleapis.com"],
  ["YouTube Analytics", "youtubeanalytics.googleapis.com"],
  ["Google Ads", "googleads.googleapis.com"],
];
/**
 * Google's own tools for AI (its Workspace servers): each needs its "for AI tools" service turned
 * on in the Google Cloud project, as well as the product's own (Slides and Chat aren't above).
 */
export const GOOGLE_AGENT_APIS: Array<[label: string, id: string]> = [
  ["Gmail for AI tools", "gmailmcp.googleapis.com"],
  ["Drive for AI tools", "drivemcp.googleapis.com"],
  ["Calendar for AI tools", "calendarmcp.googleapis.com"],
  ["Docs for AI tools", "docsmcp.googleapis.com"],
  ["Sheets for AI tools", "sheetsmcp.googleapis.com"],
  ["Slides for AI tools", "slidesmcp.googleapis.com"],
  ["Slides", "slides.googleapis.com"],
  ["Chat for AI tools", "chatmcp.googleapis.com"],
  ["Chat", "chat.googleapis.com"],
  ["Tasks for AI tools", "tasksmcp.googleapis.com"],
];
export const GOOGLE_CONSOLE_LINKS = [
  `${GOOGLE_CONSOLE}/projectcreate`,
  ...GOOGLE_APIS.map(([, id]) => `${GOOGLE_CONSOLE}/apis/library/${id}`),
  ...GOOGLE_AGENT_APIS.map(([, id]) => `${GOOGLE_CONSOLE}/apis/library/${id}`),
  `${GOOGLE_CONSOLE}/auth/branding`,
  `${GOOGLE_CONSOLE}/auth/audience`,
  `${GOOGLE_CONSOLE}/auth/scopes`,
  `${GOOGLE_CONSOLE}/auth/clients`,
];

/** Microsoft Entra's App registrations page, where "your own Microsoft app" is made. */
export const ENTRA_APP_REGISTRATIONS = "https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade";
/** Where the sign-in comes back on this computer (Microsoft ignores the port of these). */
export const MICROSOFT_RETURN_ADDRESS = "http://127.0.0.1/callback";
/** Meta for Developers' My Apps, where "your own Meta app" is made. */
export const META_APPS = "https://developers.facebook.com/apps";
/** Where a tool keeps when its pasted key stops working (the catalog's KEY_EXPIRES_SETTING). */
export const KEY_EXPIRES_SETTING = "RINGKEEPER_KEY_EXPIRES";
/** The https page a service sends a sign-in back to (Meta, HubSpot, Asana, and a client ID a service gave the user), which hands it on to this computer (yushkin.us: public/ringkeeper-connect/oauth/callback). */
export const SIGN_IN_RETURN_PAGE = "https://yushkin.us/ringkeeper-connect/oauth/callback";
export const META_RETURN_PAGE = SIGN_IN_RETURN_PAGE;
/** HubSpot's page on making an MCP connector (its "app" for the HubSpot MCP server). */
export const HUBSPOT_MCP_DOCS = "https://developers.hubspot.com/docs/apps/developer-platform/build-apps/integrate-with-the-remote-hubspot-mcp-server";
/** Asana's developer console, where an "MCP app" is made. */
export const ASANA_MY_APPS = "https://app.asana.com/0/my-apps";
export const OWN_APP_LINKS = [...GOOGLE_CONSOLE_LINKS, ENTRA_APP_REGISTRATIONS, META_APPS, HUBSPOT_MCP_DOCS, ASANA_MY_APPS];

/** The vendors "Your own apps" takes apps from. */
export type OwnAppVendor = "google" | "microsoft" | "meta" | "hubspot" | "asana";
export const VENDOR_LABEL: Record<OwnAppVendor, string> = { google: "Google", microsoft: "Microsoft", meta: "Meta", hubspot: "HubSpot", asana: "Asana" };

/** What the window sees of a Social connection's accounts: never a token or password. */
export interface SocialSummary {
  facebook?: { signedInAs?: string; pages: Array<{ id: string; name: string; instagram?: string }>; needsSignIn: boolean };
  threads?: { username: string; expiresAt?: number; needsSignIn: boolean };
  bluesky?: { handle: string };
  /** Meta apps a sign-in can go through (the user's own), and whether each has its Threads side set up. */
  metaApps: Array<{ id: string; name: string; threads: boolean }>;
}

/** The built-in service whose accounts are connected in a window of its own (packages/social). */
export const SOCIAL_SERVICE = "social";

/** One of the user's own apps, as the window sees it: never its secret. */
export interface OwnAppView {
  id: string;
  vendor: OwnAppVendor;
  name: string;
  clientId: string;
  /** Microsoft: the directory it signs in to ("common" for any account). */
  tenant?: string;
  /** Meta: the Threads app ID, when the app's Threads side is set up (for Social). */
  threadsAppId?: string;
  /** Google: made for AI tools, so it can sign in to Google's own tools (Gmail, Drive…). */
  agent?: boolean;
  /** The tools that sign in through it, as "Acme > Google". */
  usedBy: string[];
}

export interface OwnAppInput {
  /** On an add: whose app it is. */
  vendor?: OwnAppVendor;
  name?: string;
  clientId?: string;
  /** Google and Meta. Left empty on an edit: keep the saved one. */
  clientSecret?: string;
  /** Microsoft only: a directory (tenant) ID; empty for any account. */
  tenant?: string;
  /** Meta only, optional: the Threads app ID and secret (Social's Threads). An empty secret on an edit keeps the saved one; an empty ID removes Threads. */
  threadsAppId?: string;
  threadsAppSecret?: string;
  /** Google only: "Use this client for an AI-powered agent" was ticked when it was made. Left out on an edit: keep it. */
  agent?: boolean;
}

/** Checking for updates: what the window shows next to the version. */
export type UpdateState =
  | { status: "idle" }
  | { status: "checking" }
  | { status: "up-to-date"; checkedAt: string }
  | { status: "downloading"; version: string }
  | { status: "ready"; version: string }
  | { status: "failed"; message: string };

/** The few words next to the version for each state; null shows nothing. */
export function updateStatusText(s: UpdateState | undefined): string | null {
  switch (s?.status) {
    case "checking":
      return "Checking for updates…";
    case "up-to-date":
      return "Up to date.";
    case "downloading":
      return `Downloading ${s.version}…`;
    case "ready":
      return `${s.version} is ready.`;
    case "failed":
      return s.message;
    default:
      return null;
  }
}

export type Result<T = void> = { ok: true; value: T } | { ok: false; error: string };

export interface RingkeeperApi {
  getState(): Promise<AppState>;
  /** Add a client; with `likeId`, it starts with that client's tools (keys left to fill in). */
  addClient(name: string, likeId?: string): Promise<Result<ClientView>>;
  renameClient(id: string, name: string): Promise<Result>;
  /** Keep a client at the top of the list, or not. */
  setClientPinned(id: string, pinned: boolean): Promise<Result>;
  /** Archive a client (kept, but not offered to AI apps), or bring it back. */
  setClientArchived(id: string, archived: boolean): Promise<Result>;
  /** Save every client, keys included, to a file locked with this password. Null: the user cancelled. */
  saveCopy(password: string, repeat: string): Promise<Result<{ file: string } | null>>;
  /** Hand every client, keys included, to the full Ringkeeper app on this computer. */
  sendToRingkeeper(): Promise<Result<{ file: string; clients: number }>>;
  /** Pick a copy to bring in. Null: the user cancelled. */
  chooseCopy(): Promise<Result<{ file: string } | null>>;
  /** Open the picked copy with its password: what's in it. */
  previewCopy(password: string): Promise<Result<CopyPreview>>;
  /** Bring in the chosen clients (by their name in the copy) from the opened copy. */
  importCopy(chosen: { clients: string[]; everyClient: boolean }): Promise<Result<CopyResult>>;
  /** Forget the picked copy. */
  cancelCopy(): Promise<Result>;
  /** How much the AI may do for a client: work freely, ask before deleting, look only, or only what the user approves on their board. */
  setClientGuard(id: string, guard: ClientGuard): Promise<Result>;
  /** Whether AI apps may use the client by naming it, without switching to it. */
  setClientUseWithoutSwitching(id: string, allowed: boolean): Promise<Result>;
  /** What AI apps did for a client, newest first. Never what was sent or returned. */
  clientActivity(id: string): Promise<Result<Activity[]>>;
  removeClient(id: string): Promise<Result>;
  setActiveClient(id: string): Promise<Result>;
  addConnection(clientId: string, input: ConnectionInput): Promise<Result<ConnectionView>>;
  updateConnection(clientId: string, connectionId: string, input: ConnectionInput): Promise<Result<ConnectionView>>;
  removeConnection(clientId: string, connectionId: string): Promise<Result>;
  cloneConnection(fromClientId: string, connectionId: string, toClientId: string, keys: Record<string, string>): Promise<Result<ConnectionView>>;
  /** Move a tool, keys included, to another client or to the tools for every client (EVERY_CLIENT_ID), or back. */
  moveConnection(fromClientId: string, connectionId: string, toClientId: string): Promise<Result<ConnectionView>>;
  /** All of a tool's actions (starts it if needed), for choosing which the AI apps get. */
  connectionActions(clientId: string, connectionId: string): Promise<Result<ActionInfo[]>>;
  /** Which actions the AI apps get: all, only the ones that read, or the chosen ones. */
  setConnectionActions(clientId: string, connectionId: string, choice: "all" | ActionChoice): Promise<Result<ConnectionView>>;
  /** Turn a tool off (kept with its keys) or on again. */
  setConnectionOff(clientId: string, connectionId: string, off: boolean): Promise<Result<ConnectionView>>;
  /** "Never run these": the tools of a connection that never run (names, or patterns with one *). Empty clears it. */
  setConnectionNever(clientId: string, connectionId: string, entries: string[]): Promise<Result<ConnectionView>>;
  /** The user checked a tool whose settings were changed outside the app (one held off is turned on). */
  acceptOutsideChange(clientId: string, connectionId: string): Promise<Result<ConnectionView>>;
  /** Which environment a connection works on: production (the default), staging or dev. Sent to the user's Ringkeeper Board. */
  setConnectionEnvironment(clientId: string, connectionId: string, environment: "production" | "staging" | "dev"): Promise<Result>;
  /** The user's Ringkeeper Board: its address and whether a check key is saved (never the key). */
  boardSettings(): Promise<Result<{ url: string; keySet: boolean } | null>>;
  /** Save the board's address and, when given, a new check key (left empty: keep the saved one). */
  setBoard(url: string, key: string): Promise<Result>;
  /** Forget the board and its key. */
  removeBoard(): Promise<Result>;
  updateSettings(patch: Partial<Settings>): Promise<Result>;
  scanApps(): Promise<Result<ImportScan>>;
  runSetup(request: SetupRequest): Promise<Result<SetupOutcome>>;
  skipSetup(): Promise<Result>;
  connectApp(host: HostId): Promise<Result<string[]>>;
  moveFound(host: HostId, name: string, clientId: string): Promise<Result>;
  leaveFound(host: HostId, name: string): Promise<Result>;
  restoreApps(): Promise<Result<{ restored: string[]; problems: string[] }>>;
  fixApp(host: HostId): Promise<Result>;
  showAppSettingsFile(host: HostId): Promise<Result>;
  catalogServices(): Promise<Result<CatalogService[]>>;
  addFromCatalog(
    clientId: string,
    serviceId: string,
    optionId: string,
    answers: Record<string, string>,
    name?: string,
    /** The ticked "what the AI may do" boxes, for a tool that has them. */
    access?: string[],
    /** Which app it signs in through: one of the option's signInApps (the first when left out). */
    appId?: string,
  ): Promise<Result<{ connectionId: string; needsSignIn: boolean }>>;
  signIn(clientId: string, connectionId: string): Promise<Result>;
  /** Rename one of Ringkeeper Connect's own tools, change what the AI may do with it, or paste a new key for it (checked first). */
  editBuiltIn(clientId: string, connectionId: string, name: string, access?: string[], keys?: Record<string, string>): Promise<Result<{ needsSignIn: boolean }>>;
  /** "Switch to Google's official connection": Google's own tools for a Google account's Gmail, Drive, Calendar, Docs and Sheets. */
  switchToGoogleOwn(clientId: string, connectionId: string, appId?: string): Promise<Result<{ connectionIds: string[]; kept: boolean }>>;
  /** One Google sign-in for several of Google's own tools (after a switch). */
  signInTogether(clientId: string, connectionIds: string[]): Promise<Result>;
  /**
   * "Test connection": checks a pasted key with its vendor (Meta Ads). For a tool already
   * added, pass it as `existing`; a key left empty is then the saved one.
   */
  testKey(
    serviceId: string,
    optionId: string,
    answers: Record<string, string>,
    existing?: { clientId: string; connectionId: string },
  ): Promise<Result<{ ok: boolean; message: string; expiresAt: string | null }>>;
  /** The user's own Google apps (never their secrets). */
  listOwnApps(): Promise<Result<OwnAppView[]>>;
  addOwnApp(input: OwnAppInput): Promise<Result<OwnAppView>>;
  updateOwnApp(id: string, input: OwnAppInput): Promise<Result<OwnAppView>>;
  removeOwnApp(id: string): Promise<Result>;
  cancelSignIn(): Promise<Result>;
  /** Social: the client's connected accounts (never a token or password), and the Meta apps a sign-in can go through. */
  socialAccounts(clientId: string, connectionId: string): Promise<Result<SocialSummary>>;
  /** Social: "Sign in with Facebook" or "Sign in with Threads", through one of the user's own Meta apps. */
  socialSignIn(clientId: string, connectionId: string, platform: "facebook" | "threads", appId?: string): Promise<Result<SocialSummary>>;
  /** Social: a Bluesky account, checked with Bluesky first (an app password, never the account's own). */
  socialSetBluesky(clientId: string, connectionId: string, handle: string, appPassword: string): Promise<Result<SocialSummary>>;
  /** Social: disconnect one platform for this client. */
  socialRemove(clientId: string, connectionId: string, platform: "facebook" | "threads" | "bluesky"): Promise<Result<SocialSummary>>;
  openLink(url: string): Promise<Result>;
  /** "Did it work?" after a first sign-in: "worked" or "problem" open an email to send (or not); "skipped" just stops asking. */
  answerToolFeedback(answer: "worked" | "problem" | "skipped"): Promise<Result>;
  /** A tool's details for someone helping: version, status and its last log lines, with keys and the client's name taken out. */
  supportDetails(clientId: string, connectionId: string): Promise<Result<string>>;
  /** Put text on the clipboard. */
  copyText(text: string): Promise<Result>;
  /** Open an email to the developer with a tool's details for support, for the person to send (or not). */
  emailSupport(clientId: string, connectionId: string): Promise<Result>;
  /** Stop suggesting a picked tool for a client. */
  dismissPendingTool(clientId: string, toolId: string): Promise<Result>;
  /** Opens an email (or the contact page) to ask for a tool that isn't in the catalog. */
  requestTool(searched: string): Promise<Result>;
  restartToUpdate(): Promise<Result>;
  /** Check for an update now, and say how it went. */
  checkForUpdates(): Promise<Result>;
  /** The sign-in address, sent while a sign-in waits, for a "copy link" fallback. */
  onSignInLink(listener: (url: string) => void): () => void;
  onStateChanged(listener: (state: AppState) => void): () => void;
}

export const IPC = {
  call: "ringkeeper:call",
  state: "ringkeeper:state",
  signInLink: "ringkeeper:signin-link",
} as const;

export type ApiMethod = Exclude<keyof RingkeeperApi, "onStateChanged" | "getState" | "onSignInLink">;

/** In a sign-in error: the service only lets apps it approved sign in, so trying again can't help (same text as the gateway's NOT_APPROVED). */
export const NOT_APPROVED = "only lets apps it has approved sign in";
/** In a sign-in error: the service takes no new app, so trying again can't help but a client ID can (same text as the gateway's ONLY_KNOWN). */
export const ONLY_KNOWN = "only lets in apps it already knows";
