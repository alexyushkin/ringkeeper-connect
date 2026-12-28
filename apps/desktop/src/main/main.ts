// Ringkeeper Connect's main process: owns the clients and keys, runs the
// gateway that AI apps connect to, and keeps a tray menu for switching clients.
import fs from "node:fs";
import os from "node:os";
import { basename, dirname, join } from "node:path";
import { BrowserWindow, Menu, Notification, Tray, app, clipboard, dialog, globalShortcut, ipcMain, nativeImage, nativeTheme, safeStorage, shell } from "electron";
import { ActivityLog } from "./activity.js";
import {
  APP_DIR_NAME,
  ClientStore,
  Gateway,
  SecretStorageUnavailableError,
  SecretStore,
  StoreError,
  secretOAuthStore,
  dataFiles,
  fileLogger,
  pruneLog,
  loadOrCreateInstallSettings,
  readRuntimeInfo,
  resolveDataDir,
  writeJsonAtomic,
  EVERY_CLIENT_ID,
  UserFacingError,
  CopyError,
  checkNewPassword,
  isCopyFile,
  openCopy,
  sealCopy,
  HandoverError,
  ringkeeperFolder,
  sendToRingkeeper,
  GoogleUsage,
  type CopyPayload,
  type Cipher,
  type RegisteredApp,
  type LaunchInfo,
  type RuntimeInfo,
  type SwitchSource,
} from "@ringkeeper/gateway";
import { HostConfigError } from "@ringkeeper/hostconfig";
import { IPC, type ApiMethod, type AppState, type HostView, type Result } from "../shared/api.js";
import { AppsError, AppsService, bridgeLaunch, bundledRuntimes } from "./apps.js";
import { bridgeHome } from "./bridge-copy.js";
import { CatalogActionError, CatalogActions, FEEDBACK_EMAIL, feedbackMailto } from "./catalog.js";
import { savedValuesOf, supportDetails, toolLogLines } from "./support.js";
import { serviceOf } from "./help.js";
import { catalog } from "@ringkeeper/catalog";
import { Updates } from "./updates.js";
import { SignInFinder } from "./sign-in-finder.js";
import { OwnApps, OwnAppsError } from "./own-apps.js";
import { SocialAccountsManager, SocialError, isSocial } from "./social.js";
import { Approvals } from "./approvals.js";
import { helpAnswer } from "./help.js";

const dataDir = resolveDataDir();
const files = dataFiles(dataDir);
// Keep Electron's own files (including the key safeStorage depends on) in a
// fixed place, so saved keys stay readable across versions.
app.setPath("userData", join(dataDir, "electron"));
// Windows only shows notifications for a registered app id; an unpackaged dev
// run is registered under its executable path.
app.setAppUserModelId(app.isPackaged ? "com.ringkeeper.connect" : process.execPath);

const startedInBackground = process.argv.includes("--background");
// The window follows the system theme. For screenshots and testing, RINGKEEPER_THEME=light|dark overrides it.
if (process.env.RINGKEEPER_THEME === "light" || process.env.RINGKEEPER_THEME === "dark") nativeTheme.themeSource = process.env.RINGKEEPER_THEME;
// Nothing in the log is kept past 30 days (Google's AI tools terms): trimmed now and once a day.
pruneLog(files.log);
setInterval(() => pruneLog(files.log), 24 * 3600_000).unref();
const log = fileLogger(files.log);
// What AI apps did for each client (never what was sent or returned).
const activity = new ActivityLog(join(dataDir, "activity.json"));
let activityCount = 0;

let store: ClientStore;
let apps: AppsService;
let catalogActions: CatalogActions;
let ownApps: OwnApps;
let social: SocialAccountsManager;
let updates: Updates | undefined;
let signIns: SignInFinder | undefined;
let gateway: Gateway;
let tray: Tray | undefined;
let window: BrowserWindow | undefined;
let quitting = false;

// Actions Ringkeeper Connect's own tools wait on the person for (pausing Meta ads).
const approvals = new Approvals({
  async ask(q, signal) {
    const options: Electron.MessageBoxOptions = { type: "question", title: "Ringkeeper Connect", ...q, defaultId: 1, cancelId: 1, noLink: true, signal };
    const parent = window && !window.isDestroyed() && window.isVisible() ? window : undefined;
    if (parent) parent.flashFrame(true);
    else app.focus({ steal: true });
    const { response } = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
    parent?.flashFrame(false);
    return response;
  },
});

const cipher: Cipher = {
  isAvailable: () => safeStorage.isEncryptionAvailable(),
  encrypt: (s) => safeStorage.encryptString(s),
  decrypt: (b) => safeStorage.decryptString(b),
};

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", (_e, argv) => {
    // The uninstaller asks the running app to restore the AI apps' settings.
    if (argv.includes("--restore")) {
      const r = apps?.restore();
      log({ ev: "restore_requested", restored: r?.restored, problems: r?.problems?.length });
      return;
    }
    if (!argv.includes("--background")) showWindow();
  });
  app.whenReady().then(start).catch((err) => fatal(err));
}

function fatal(err: unknown): void {
  const message = err instanceof StoreError ? err.message : `Ringkeeper Connect couldn't start: ${err instanceof Error ? err.message : String(err)}`;
  log({ ev: "fatal", error: String(err) });
  dialog.showErrorBox("Ringkeeper Connect", message);
  app.exit(1);
}

function notify(title: string, body: string): void {
  const note = new Notification({ title, body });
  note.on("click", () => showWindow());
  if (Notification.isSupported()) note.show();
}

async function start(): Promise<void> {
  const secrets = new SecretStore(files.secrets, cipher);
  store = new ClientStore(files.clients, secrets);
  // Ringkeeper Connect's own Gmail, Drive, Calendar, Sheets and Docs tools: kept until Google's
  // cutoff on a computer that used Ringkeeper Connect before; a new one starts with Google's own.
  store.settleGoogleWorkspaceRest();
  const runtimes = bundledRuntimes({ packaged: app.isPackaged, resourcesPath: process.resourcesPath, appDir: join(__dirname, "..") });
  const oauthStore = secretOAuthStore(secrets);
  // The apps sign-ins go through: only the user's own, kept current by ownApps. There's no
  // Ringkeeper Connect app for Google or Microsoft (docs/SPEC.md, "Google and Microsoft OAuth").
  const signInApps: Record<string, RegisteredApp> = {};
  ownApps = new OwnApps({ store, secrets, apps: signInApps, restart: (clientId, connId) => gateway?.restartConnection(clientId, connId) });
  social = new SocialAccountsManager({
    store,
    apps: signInApps,
    ownApps: () => ownApps.list(),
    openExternal: (url) => void shell.openExternal(url),
    showSignInLink: (url) => window?.webContents.send(IPC.signInLink, url),
    restart: (clientId, connId) => {
      gateway?.applyConfig(store.toGatewayConfig(), store.activeClientId);
      gateway?.restartConnection(clientId, connId);
    },
    onChange: () => scheduleRefresh(),
  });
  catalogActions = new CatalogActions({
    apps: signInApps,
    ownApps: () => ownApps.list(),
    store,
    gateway: () => gateway,
    oauthStore,
    openExternal: (url) => void shell.openExternal(url),
    showSignInLink: (url) => window?.webContents.send(IPC.signInLink, url),
    onChange: () => scheduleRefresh(),
  });
  // AI apps run the bridge from a copy here, so installing an update doesn't stop it.
  const bridgeDir = bridgeHome({
    platform: process.platform,
    dataDir,
    dataDirOverride: process.env.RINGKEEPER_DATA_DIR,
    localAppData: process.env.LOCALAPPDATA,
    appDirName: APP_DIR_NAME,
  });
  let launchCommand: ReturnType<typeof bridgeLaunch> | undefined;
  apps = new AppsService({
    dataDir,
    cipher,
    store,
    // Worked out once per run: it may copy Node the first time.
    launch: () =>
      (launchCommand ??= bridgeLaunch({
        packaged: app.isPackaged,
        resourcesPath: process.resourcesPath,
        distDir: __dirname,
        dataDirOverride: process.env.RINGKEEPER_DATA_DIR,
        runtimes,
        copyTo: bridgeDir,
        warn: (msg) => log({ ev: "bridge_copy_failed", error: msg }),
      })),
    onChange: () => scheduleRefresh(),
    notify,
    log,
  });

  // Run by the uninstaller (M5): put the AI apps back and exit.
  if (process.argv.includes("--restore")) {
    const r = apps.restore();
    log({ ev: "restore_on_uninstall", restored: r.restored, problems: r.problems });
    // The bridge copy isn't needed anymore. If an AI app still runs it, Windows keeps that file and it stays behind.
    if (!r.problems.length) {
      try {
        fs.rmSync(bridgeDir, { recursive: true, force: true, maxRetries: 2 });
      } catch {
        // Best effort.
      }
    }
    app.exit(r.problems.length ? 1 : 0);
    return;
  }
  const install = loadOrCreateInstallSettings(dataDir);

  gateway = new Gateway({
    config: store.toGatewayConfig(),
    activeClientId: store.activeClientId,
    token: install.token,
    port: install.port,
    log,
    onActiveClientChanged: onSwitched,
    onStatusChanged: () => scheduleRefresh(),
    upstreamEnv: {
      runtimes,
      oauthStore,
      apps: signInApps,
      // Ringkeeper Connect's own tools: next to the app when installed, next to main.cjs in development.
      toolsProgram: app.isPackaged ? join(process.resourcesPath, "tools.mjs") : join(__dirname, "tools.mjs"),
      // Files the tools keep for each client (Social's drafts).
      toolsDataDir: join(dataDir, "tools"),
      approve: (q) => approvals.approve(q),
    },
    onAppContact: (contact) => apps.recordContact(contact),
    onActivity: (a) => {
      activity.record(a);
      activityCount++;
      scheduleRefresh();
    },
    // Requests to Google's own tools today, per Google app and product: counts only.
    googleUsage: new GoogleUsage(join(dataDir, "google-usage.json")),
    appName: (appId) => ownApps.list().find((a) => a.id === appId)?.name,
    help: ({ question, host }) => {
      const s = appState();
      return helpAnswer({ question, host, clients: s.clients, everyClient: s.everyClient, statuses: s.statuses, hosts: s.hosts, version: s.version, update: s.update, packaged: s.packaged, settings: s.settings });
    },
  });
  log({ ev: "runtimes", node: !!runtimes.nodeDir, uv: !!runtimes.uvDir });
  const port = await gateway.start();

  writeJsonAtomic(files.runtime, {
    version: 1,
    port,
    token: install.token,
    pid: process.pid,
    startedAt: new Date().toISOString(),
  } satisfies RuntimeInfo);
  // Tell the bridge how to start us when an AI app opens and we're not running.
  writeJsonAtomic(files.launcher, {
    command: process.execPath,
    args: app.isPackaged ? ["--background"] : [app.getAppPath(), "--background"],
  } satisfies LaunchInfo);

  // Keyless web connections whose server supports sign-in get "Sign in" instead of "needs a key".
  signIns = new SignInFinder({ store, log });
  store.onChange(() => {
    gateway.applyConfig(store.toGatewayConfig(), store.activeClientId);
    applyLoginItem();
    applySwitchShortcut();
    activity.keepOnly(store.list().map((c) => c.id));
    scheduleRefresh();
    signIns?.schedule();
  });
  signIns.schedule(3000);
  // Social's sign-ins: Threads renewed in its last 30 days, Facebook Pages checked daily.
  setTimeout(() => void social.renew(), 20_000);
  setInterval(() => void social.renew(), 6 * 60 * 60_000).unref();

  registerIpc();
  createTray();
  apps.start();
  applyLoginItem();
  applySwitchShortcut();
  if (app.isPackaged) {
    updates = new Updates({ log, notify, onChange: () => scheduleRefresh() });
    updates.start();
  }
  if (!startedInBackground || !store.settings.setupDone) showWindow();
  log({ ev: "app_started", port, background: startedInBackground });
}

/**
 * Start with the computer (in the background, tray only), so AI apps can
 * reach Ringkeeper right away. Only for installed builds: a development run
 * would register the bare Electron program.
 */
function applyLoginItem(): void {
  // Test runs use their own data folder (RINGKEEPER_DATA_DIR) and must never register at login.
  if (!app.isPackaged || process.env.RINGKEEPER_DATA_DIR) return;
  const openAtLogin = store.settings.startAtLogin;
  if (app.getLoginItemSettings({ args: ["--background"] }).openAtLogin !== openAtLogin) {
    app.setLoginItemSettings({ openAtLogin, args: ["--background"] });
  }
}

/** The gateway switched clients (an AI app asked, or a client was removed). */
function onSwitched(clientId: string, source: SwitchSource): void {
  if (store.activeClientId !== clientId) store.setActiveClient(clientId);
  if (source.by === "ai") {
    const name = store.list().find((c) => c.id === clientId)?.name ?? clientId;
    const note = new Notification({
      title: `Switched to ${name}`,
      body: `${source.host} switched the active client to ${name}. Every chat in every connected AI app now uses ${name} unless it names another client.`,
      silent: false,
    });
    note.on("show", () => log({ ev: "notification_shown", client: clientId, host: source.host }));
    note.on("failed", (_e, error) => log({ ev: "notification_failed", error }));
    note.on("click", () => showWindow());
    if (Notification.isSupported()) note.show();
    else log({ ev: "notification_unsupported" });
  }
  scheduleRefresh();
}

// ---------- window ----------

function showWindow(): void {
  if (process.platform === "darwin") void app.dock?.show();
  if (window && !window.isDestroyed()) {
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
    return;
  }
  window = new BrowserWindow({
    width: 980,
    height: 680,
    minWidth: 760,
    minHeight: 520,
    title: "Ringkeeper Connect",
    icon: nativeImage.createFromPath(join(__dirname, "..", "assets", "icon.png")),
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  window.removeMenu();
  window.once("ready-to-show", () => window?.show());
  // Closing the window keeps Ringkeeper running in the tray; AI apps still need it.
  window.on("close", (e) => {
    if (!quitting) {
      e.preventDefault();
      window?.hide();
      if (process.platform === "darwin") app.dock?.hide();
    }
  });
  // Never navigate away or open new windows from the app.
  window.webContents.on("will-navigate", (e) => e.preventDefault());
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  void window.loadFile(join(__dirname, "renderer", "index.html"));
}

// ---------- tray ----------

/**
 * The Ringkeeper keyring, 16 px with a sharp 32 px version for high-DPI
 * screens. On macOS a black "template" version, which the menu bar tints.
 */
function trayIcon(): Electron.NativeImage {
  if (process.platform === "darwin") {
    const t = nativeImage.createFromPath(join(__dirname, "..", "assets", "trayTemplate.png"));
    t.addRepresentation({ scaleFactor: 2, buffer: nativeImage.createFromPath(join(__dirname, "..", "assets", "trayTemplate@2x.png")).toPNG() });
    t.setTemplateImage(true);
    return t;
  }
  const big = nativeImage.createFromPath(join(__dirname, "..", "assets", "tray@2x.png"));
  const img = big.resize({ width: 16, height: 16, quality: "best" });
  img.addRepresentation({ scaleFactor: 2, buffer: big.toPNG() });
  return img;
}

/** The shortcut that opens the list of clients from anywhere. Rare on purpose, so it doesn't take a key from another app. */
const SWITCH_SHORTCUT = "CommandOrControl+Alt+Shift+K";
/** How the shortcut is written on this computer, once it's really set. */
let switchShortcutLabel: string | undefined;

/** Set or clear the shortcut to match the setting. If another app already has it, it's left alone and not shown. */
function applySwitchShortcut(): void {
  // Test runs never take a system-wide key.
  if (process.env.RINGKEEPER_DATA_DIR && !process.env.RINGKEEPER_TEST_SHORTCUT) return;
  const wanted = store.settings.switchShortcut !== false;
  const has = globalShortcut.isRegistered(SWITCH_SHORTCUT);
  if (wanted && !has) {
    let ok = false;
    try {
      ok = globalShortcut.register(SWITCH_SHORTCUT, () => tray?.popUpContextMenu());
    } catch {
      ok = false;
    }
    switchShortcutLabel = ok ? (process.platform === "darwin" ? "⌘⌥⇧K" : "Ctrl+Alt+Shift+K") : undefined;
    if (!ok) log({ ev: "switch_shortcut_unavailable" });
  } else if (!wanted && has) {
    globalShortcut.unregister(SWITCH_SHORTCUT);
    switchShortcutLabel = undefined;
  } else if (!wanted) {
    switchShortcutLabel = undefined;
  }
}

function createTray(): void {
  tray = new Tray(trayIcon());
  tray.setToolTip("Ringkeeper Connect");
  tray.on("click", () => (process.platform === "darwin" ? tray?.popUpContextMenu() : showWindow()));
  refreshTray();
}

const STATUS_WORDS: Record<string, string> = {
  ready: "ready",
  idle: "starts when needed",
  starting: "starting…",
  needs_key: "needs a key",
  needs_signin: "needs sign-in",
  error: "not working",
  stopped: "stopped",
};

function trayAppWord(h: HostView): string {
  switch (h.status) {
    case "connected":
      return "connected";
    case "added":
      return h.id === "claude-code" ? "added, start a new session to finish" : `added, restart ${h.label} to finish`;
    case "not_seeing":
      return "not seeing us yet";
    case "missing":
      return "entry missing";
    case "unreadable":
      return "can't read its settings";
    default:
      return "not connected";
  }
}

/** A tool picked in the wizard is no longer pending once it's added (or dismissed). */
function dropPendingTool(clientId: string, toolId: string): void {
  const pending = store.settings.pendingTools ?? [];
  const next = pending.filter((p) => !(p.clientId === clientId && p.toolId === toolId));
  if (next.length !== pending.length) store.updateSettings({ pendingTools: next });
}

function refreshTray(): void {
  if (!tray) return;
  const clients = store
    .list()
    .filter((c) => !c.archived)
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true }));
  const active = clients.find((c) => c.active);
  const statuses = gateway.connectionStatuses();
  const items: Electron.MenuItemConstructorOptions[] = [];

  items.push({ label: active ? `Working on: ${active.name}` : "No clients yet", enabled: false });
  items.push({ type: "separator" });
  if (clients.length) {
    for (const c of clients) {
      items.push({ label: c.name, type: "radio", checked: c.active, click: () => store.setActiveClient(c.id) });
    }
    items.push({ type: "separator" });
  }
  if (active) {
    if (active.connections.length === 0) items.push({ label: `${active.name} has no tools yet`, enabled: false });
    for (const conn of active.connections) {
      const s = statuses.find((x) => x.clientId === active.id && x.connectionId === conn.id);
      items.push({ label: `${conn.name}: ${conn.off ? "turned off" : STATUS_WORDS[s?.status ?? "idle"]}`, enabled: false });
    }
    for (const conn of store.everyClient().connections) {
      const s = statuses.find((x) => x.clientId === EVERY_CLIENT_ID && x.connectionId === conn.id);
      items.push({ label: `${conn.name} (every client): ${conn.off ? "turned off" : STATUS_WORDS[s?.status ?? "idle"]}`, enabled: false });
    }
    items.push({ type: "separator" });
  }
  // AI apps: "Connected" only once the app has actually contacted us.
  const hostViews = apps ? apps.hosts().filter((h) => h.status !== "not_installed" && h.status !== "not_connected") : [];
  if (hostViews.length) {
    for (const h of hostViews) items.push({ label: `${h.label}: ${trayAppWord(h)}`, enabled: false });
    if (hostViews.some((h) => h.status === "missing" || h.status === "not_seeing" || h.status === "unreadable")) {
      items.push({ label: "Check AI apps…", click: () => showWindow() });
    }
    items.push({ type: "separator" });
  }
  const problems = active
    ? statuses.filter((s) => (s.clientId === active.id || s.clientId === EVERY_CLIENT_ID) && (s.status === "error" || s.status === "needs_key" || s.status === "needs_signin")).length
    : 0;
  if (problems) items.push({ label: `Fix ${problems === 1 ? "1 connection" : `${problems} connections`}…`, click: () => showWindow() });
  items.push({ label: "Manage clients…", click: () => showWindow() });
  items.push({ type: "separator" });
  if (updates?.ready) {
    items.push({ label: `Restart to update to ${updates.ready}`, click: () => updates?.restartToUpdate() });
  } else if (updates) {
    items.push({ label: "Check for updates", click: () => updates?.check(true) });
  }
  if (app.isPackaged) {
    items.push({
      label: "Start when I log in",
      type: "checkbox",
      checked: store.settings.startAtLogin,
      click: (item) => store.updateSettings({ startAtLogin: item.checked }),
    });
  }
  items.push({ label: `Version ${app.getVersion()}`, enabled: false });
  items.push({ type: "separator" });
  items.push({ label: "Quit Ringkeeper Connect", click: () => quit() });

  tray.setContextMenu(Menu.buildFromTemplate(items));
  tray.setToolTip(active ? `Ringkeeper Connect: ${active.name}` : "Ringkeeper Connect");
}

let refreshTimer: NodeJS.Timeout | undefined;
function scheduleRefresh(): void {
  if (refreshTimer) return;
  refreshTimer = setTimeout(() => {
    refreshTimer = undefined;
    refreshTray();
    if (window && !window.isDestroyed()) window.webContents.send(IPC.state, appState());
  }, 50);
}

// ---------- IPC ----------

function appState(): AppState {
  return {
    clients: store.list(),
    everyClient: store.everyClient(),
    statuses: statusesWithSocial(),
    settings: store.settings,
    hosts: apps.hosts(),
    found: apps.pendingFound(),
    version: app.getVersion(),
    updateReady: updates?.ready,
    ...(updates ? { update: updates.state } : {}),
    packaged: app.isPackaged,
    setupDone: store.settings.setupDone,
    activityCount,
    ...(switchShortcutLabel ? { switchShortcut: switchShortcutLabel } : {}),
  };
}

/**
 * The tools' statuses, with a Social connection whose Facebook or Threads sign-in Meta stopped
 * accepting shown as needing a sign-in (the tool itself keeps running for its other accounts).
 */
function statusesWithSocial(): ReturnType<Gateway["connectionStatuses"]> {
  const all = gateway.connectionStatuses();
  return all.map((s) => {
    if (s.status === "error" || s.status === "needs_key" || s.status === "needs_signin") return s;
    const client = store.listAll().find((c) => c.id === s.clientId);
    const conn = client?.connections.find((c) => c.id === s.connectionId);
    if (!client || !conn || !isSocial(conn)) return s;
    let broken: string[] = [];
    try {
      broken = social.needsSignIn(client.id, conn.id);
    } catch {
      return s;
    }
    if (!broken.length) return s;
    return { ...s, status: "needs_signin" as const, problem: `${broken.join(" and ")} for ${client.name} needs a new sign-in. Open ${client.name} > ${conn.name} and sign in again.` };
  });
}

function registerIpc(): void {
  const handlers: { [K in ApiMethod]: (...args: never[]) => unknown } = {
    addClient: (name: string, likeId?: string) => store.addClient(String(name ?? ""), typeof likeId === "string" && likeId ? likeId : undefined),
    renameClient: (id: string, name: string) => store.renameClient(id, name),
    setClientPinned: (id: string, pinned: boolean) => store.setClientPinned(String(id), pinned === true),
    setClientArchived: (id: string, archived: boolean) => store.setClientArchived(String(id), archived === true),
    setClientGuard: (id: string, guard) => store.setClientGuard(id, guard),
    setClientUseWithoutSwitching: (id: string, allowed: boolean) => store.setClientUseWithoutSwitching(String(id), allowed === true),
    clientActivity: (id: string) => activity.list(id),
    removeClient: (id: string) => store.removeClient(id),
    setActiveClient: (id: string) => store.setActiveClient(id),
    addConnection: (clientId: string, input) => store.addConnection(clientId, input),
    updateConnection: (clientId: string, connId: string, input) => {
      const updated = store.updateConnection(clientId, connId, input);
      // Saved by the user: a tool copied from another client has been checked now.
      store.markChecked(clientId, connId);
      return store.view(clientId)?.connections.find((c) => c.id === updated.id) ?? updated;
    },
    removeConnection: (clientId: string, connId: string) => store.removeConnection(clientId, connId),
    cloneConnection: (from: string, connId: string, to: string, keys: Record<string, string>) =>
      store.cloneConnection(from, connId, to, keys),
    moveConnection: (from: string, connId: string, to: string) => store.moveConnection(String(from), String(connId), String(to)),
    connectionActions: (clientId: string, connId: string) => gateway.actionsOf(String(clientId), String(connId)),
    setConnectionActions: (clientId: string, connId: string, choice) => store.setConnectionActions(String(clientId), String(connId), choice),
    setConnectionOff: (clientId: string, connId: string, off: boolean) => store.setConnectionOff(String(clientId), String(connId), off === true),
    setConnectionNever: (clientId: string, connId: string, entries: unknown) =>
      store.setConnectionNever(String(clientId), String(connId), Array.isArray(entries) ? entries : [String(entries ?? "")]),
    acceptOutsideChange: (clientId: string, connId: string) => store.acceptOutsideChange(String(clientId), String(connId)),
    setConnectionEnvironment: (clientId: string, connId: string, environment: unknown) =>
      store.setConnectionEnvironment(String(clientId), String(connId), environment === "staging" || environment === "dev" ? environment : environment === "production" ? null : (String(environment) as never)),
    boardSettings: () => store.boardSettings(),
    setBoard: (url: unknown, key: unknown) => store.setBoard(String(url ?? ""), typeof key === "string" ? key : undefined),
    removeBoard: () => store.removeBoard(),
    updateSettings: (patch) => store.updateSettings(patch),
    scanApps: () => apps.scan(),
    runSetup: (req) => apps.setup(req),
    skipSetup: () => apps.skipSetup(),
    connectApp: (host) => apps.connectApp(host),
    moveFound: (host, name: string, clientId: string) => apps.moveFound(host, name, clientId),
    leaveFound: (host, name: string) => apps.leaveFound(host, name),
    restoreApps: () => apps.restore(),
    fixApp: (host) => apps.fixApp(host),
    showAppSettingsFile: (host) => {
      const p = apps.configPathOf(host);
      if (fs.existsSync(p)) shell.showItemInFolder(p);
      else void shell.openPath(dirname(p));
    },
    catalogServices: () => catalogActions.services(),
    addFromCatalog: async (clientId: string, serviceId: string, optionId: string, answers: Record<string, string>, name?: string, access?: string[], appId?: string) => {
      const added = await catalogActions.addChecked(clientId, serviceId, optionId, answers ?? {}, name, Array.isArray(access) ? access.map(String) : undefined, typeof appId === "string" ? appId : undefined);
      dropPendingTool(clientId, serviceId);
      return added;
    },
    testKey: (serviceId: string, optionId: string, answers: Record<string, string>, existing?: { clientId: string; connectionId: string }) =>
      catalogActions.testKey(String(serviceId ?? ""), String(optionId ?? ""), answers ?? {}, existing ? { clientId: String(existing.clientId), connectionId: String(existing.connectionId) } : undefined),
    signIn: (clientId: string, connectionId: string) => catalogActions.signIn(clientId, connectionId),
    switchToGoogleOwn: (clientId: string, connectionId: string, appId?: string) =>
      catalogActions.switchToGoogleOwn(String(clientId), String(connectionId), typeof appId === "string" ? appId : undefined),
    signInTogether: (clientId: string, connectionIds: string[]) => catalogActions.signInTogether(String(clientId), Array.isArray(connectionIds) ? connectionIds.map(String) : []),
    editBuiltIn: async (clientId: string, connectionId: string, name: string, access?: string[], keys?: Record<string, string>) => {
      const r = await catalogActions.editBuiltInChecked(String(clientId), String(connectionId), String(name ?? ""), Array.isArray(access) ? access.map(String) : undefined, keys && typeof keys === "object" ? keys : undefined);
      store.markChecked(String(clientId), String(connectionId));
      return r;
    },
    saveCopy: (password: string, repeat: string) => saveCopy(String(password ?? ""), String(repeat ?? "")),
    sendToRingkeeper: () => sendToRingkeeperApp(),
    chooseCopy: () => chooseCopy(),
    previewCopy: (password: string) => previewCopy(String(password ?? "")),
    importCopy: (chosen) => importCopy(chosen),
    cancelCopy: () => {
      held = undefined;
    },
    listOwnApps: () => ownApps.list(),
    addOwnApp: (input) => ownApps.add(input ?? {}),
    updateOwnApp: (id: string, input) => ownApps.update(String(id), input ?? {}),
    removeOwnApp: (id: string) => ownApps.remove(String(id)),
    cancelSignIn: () => {
      catalogActions.cancelSignIn();
      social.cancelSignIn();
    },
    socialAccounts: (clientId: string, connectionId: string) => social.summary(String(clientId), String(connectionId)),
    socialSignIn: (clientId: string, connectionId: string, platform: string, appId?: string) =>
      platform === "threads"
        ? social.signInThreads(String(clientId), String(connectionId), typeof appId === "string" && appId ? appId : undefined)
        : social.signInFacebook(String(clientId), String(connectionId), typeof appId === "string" && appId ? appId : undefined),
    socialSetBluesky: (clientId: string, connectionId: string, handle: string, appPassword: string) => social.setBluesky(String(clientId), String(connectionId), String(handle ?? ""), String(appPassword ?? "")),
    socialRemove: (clientId: string, connectionId: string, platform: string) => {
      if (platform !== "facebook" && platform !== "threads" && platform !== "bluesky") throw new SocialError("That isn't one of Social's accounts.");
      return social.remove(String(clientId), String(connectionId), platform);
    },
    openLink: (url: string) => catalogActions.openLink(url),
    requestTool: (searched: string) => catalogActions.requestTool(searched),
    dismissPendingTool: (clientId: string, toolId: string) => dropPendingTool(clientId, toolId),
    answerToolFeedback: (answer: string) => answerToolFeedback(answer),
    supportDetails: (clientId: string, connId: string) => supportText(String(clientId), String(connId)),
    copyText: (text: string) => clipboard.writeText(String(text ?? "").slice(0, 100_000)),
    emailSupport: (clientId: string, connId: string) => {
      const text = supportText(String(clientId), String(connId));
      const conn = store.view(String(clientId))?.connections.find((c) => c.id === String(connId));
      // Mail apps cut off long links: the newest lines are the ones kept.
      const body = `What happened: \r\n\r\n${text.length > 1800 ? `…${text.slice(-1800)}` : text}`.replace(/\r?\n/g, "\r\n");
      void shell.openExternal(`mailto:${FEEDBACK_EMAIL}?subject=${encodeURIComponent(`Ringkeeper Connect: help with ${conn?.name ?? "a tool"}`)}&body=${encodeURIComponent(body)}`);
    },
    restartToUpdate: () => updates?.restartToUpdate(),
    checkForUpdates: () => updates?.check(true),
  };

  ipcMain.handle(IPC.state, () => appState());
  ipcMain.handle(IPC.call, async (_e, method: ApiMethod, args: unknown[]): Promise<Result<unknown>> => {
    const fn = handlers[method] as ((...a: unknown[]) => unknown) | undefined;
    if (!fn) return { ok: false, error: "Ringkeeper Connect didn't understand that request." };
    try {
      return { ok: true, value: (await fn(...args)) ?? undefined };
    } catch (err) {
      // Store and secret errors are already written for people; anything else gets a generic line.
      const plain =
        err instanceof StoreError ||
        err instanceof SecretStorageUnavailableError ||
        err instanceof AppsError ||
        err instanceof HostConfigError ||
        err instanceof CatalogActionError ||
        err instanceof OwnAppsError ||
        err instanceof SocialError ||
        err instanceof UserFacingError ||
        err instanceof CopyError ||
        err instanceof HandoverError
          ? err.message
          : "Something went wrong saving that. Try again, and if it keeps happening, restart Ringkeeper Connect.";
      log({ ev: "ipc_error", method, error: String(err).slice(0, 300) });
      return { ok: false, error: plain };
    }
  });
}

// ---------- details for support ----------

function systemText(): string {
  return `${process.platform === "darwin" ? "Mac" : process.platform === "win32" ? "Windows" : process.platform} ${os.release()} (${process.arch})`;
}

/** "Copy details for support" on a tool: shown to the person first; keys, tokens and the client's name taken out. */
function supportText(clientId: string, connId: string): string {
  const client = store.view(clientId);
  const conn = client?.connections.find((c) => c.id === connId);
  if (!client || !conn) throw new UserFacingError("That tool no longer exists. Close this window and open it again.");
  const home = os.homedir();
  const at = (p: string) => (home ? p.split(home).join("~") : p);
  const s = gateway.connectionStatuses().find((x) => x.clientId === clientId && x.connectionId === connId);
  const status = conn.off
    ? "turned off"
    : conn.copiedFrom
      ? "copied from another client, not checked yet"
      : conn.missingKeys.length
        ? `needs ${conn.missingKeys.join(" and ")}`
        : s
          ? `${STATUS_WORDS[s.status] ?? s.status}${s.problem ? `: ${s.problem}` : ""}`
          : "starts when needed";
  const secretNames = conn.fields.filter((f) => f.secret).map((f) => `${f.name} ${f.isSet ? "saved" : "missing"}`);
  const plainNames = conn.fields.filter((f) => !f.secret).map((f) => f.name);
  const keys = [...secretNames, ...(plainNames.length ? [`other settings: ${plainNames.join(", ")}`] : [])].join("; ") || "none";
  let host = "";
  if (conn.kind === "remote") {
    try {
      host = new URL(conn.url).host;
    } catch {
      host = "an address that doesn't read right";
    }
  }
  const how = conn.kind === "remote" ? `web address on ${host}${conn.transport === "sse" ? " (older kind)" : ""}` : `program on this computer: ${at([conn.command, ...conn.args].join(" "))}`;
  const signIn =
    conn.auth === "oauth"
      ? `${conn.signedIn ? "signed in" : "not signed in"}${conn.oauthApp ? (conn.oauthApp.includes(":") ? ", through their own app" : ", through Ringkeeper Connect's app") : ""}${conn.kind === "remote" && conn.signInId ? `, with a client ID from the service${conn.signInSecretSet ? " and its secret" : ""}` : ""}${conn.signInEndsAt ? `, ends ${new Date(conn.signInEndsAt).toISOString().slice(0, 10)}` : ""}`
      : undefined;
  // The tool's own saved values, to be sure none shows (the log already leaves them out).
  const config = clientId === EVERY_CLIENT_ID ? store.toGatewayConfig().everyClient : store.toGatewayConfig().clients.find((c) => c.id === clientId)?.connections;
  const running = config?.find((c) => c.id === connId);
  return supportDetails({
    version: app.getVersion(),
    system: systemText(),
    clientName: clientId === EVERY_CLIENT_ID ? "" : client.name,
    tool: { name: conn.name, service: serviceOf(conn, catalog.services)?.name, how, status, keys, ...(signIn ? { signIn } : {}) },
    lines: toolLogLines(files.log, clientId, connId).map((l) => ({ ...l, ...(l.text ? { text: at(l.text) } : {}) })),
    secrets: savedValuesOf(running),
  });
}

// ---------- "Did it work?" after a first sign-in ----------

/**
 * Record the answer (so this service isn't asked about again) and, for "Worked" or "Had a problem",
 * open an email the user reads and chooses to send. Nothing is sent from here.
 */
function answerToolFeedback(answer: string): void {
  const ask = store.settings.feedbackAsk;
  if (!ask) return;
  const result = answer === "worked" ? "worked" : answer === "problem" ? "problem" : "skipped";
  store.updateSettings({ feedbackAsk: undefined, toolFeedback: { ...(store.settings.toolFeedback ?? {}), [ask.serviceId]: result } });
  if (result === "skipped") return;
  const client = store.view(ask.clientId);
  const conn = client?.connections.find((c) => c.id === ask.connectionId);
  const service = catalog.services.find((s) => s.id === ask.serviceId) ?? (conn ? serviceOf(conn, catalog.services) : undefined);
  if (!client || !conn || !service) return;
  const s = gateway.connectionStatuses().find((x) => x.clientId === client.id && x.connectionId === conn.id);
  const status = s ? `${STATUS_WORDS[s.status] ?? s.status}${s.problem ? `: ${s.problem}` : ""}` : "starts when needed";
  const how = `${conn.kind === "remote" ? "web address" : "program on this computer"}, signed in${conn.oauthApp ? (conn.oauthApp.includes(":") ? " through their own app" : " through Ringkeeper Connect's app") : ""}`;
  const system = systemText();
  void shell.openExternal(
    feedbackMailto({ worked: result === "worked", service, how, status, clientName: client.name, version: app.getVersion(), system }),
  );
  log({ ev: "tool_feedback", service: service.id, result });
}

// ---------- a copy for another computer ----------

/** The copy being brought in: its text until the password opens it, then what's in it. Memory only. */
let held: { file: string; text: string; payload?: CopyPayload; timer: NodeJS.Timeout } | undefined;
const COPY_EXTENSION = "ringkeeper";
const MOST_COPY_BYTES = 50 * 1024 * 1024;

function hold(next: { file: string; text: string; payload?: CopyPayload }): void {
  if (held) clearTimeout(held.timer);
  // Forgotten after a while, so keys don't sit in memory if the window is left open.
  const timer = setTimeout(() => (held = undefined), 15 * 60 * 1000);
  timer.unref();
  held = { ...next, timer };
}

function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Save every client, tool, key and sign-in to a file locked with the password. Null when the user cancels. */
async function saveCopy(password: string, repeat: string): Promise<{ file: string } | null> {
  checkNewPassword(password, repeat);
  const options: Electron.SaveDialogOptions = {
    title: "Save a copy of your clients",
    defaultPath: join(app.getPath("documents"), `Ringkeeper Connect clients ${today()}.${COPY_EXTENSION}`),
    filters: [{ name: "Ringkeeper Connect copy", extensions: [COPY_EXTENSION] }],
  };
  const parent = window && !window.isDestroyed() ? window : undefined;
  const picked = parent ? await dialog.showSaveDialog(parent, options) : await dialog.showSaveDialog(options);
  if (picked.canceled || !picked.filePath) return null;
  const text = await sealCopy(store.exportCopy(), password);
  const tmp = `${picked.filePath}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, text, { mode: 0o600 });
    fs.renameSync(tmp, picked.filePath);
  } catch {
    fs.rmSync(tmp, { force: true });
    throw new CopyError("Ringkeeper Connect couldn't save the copy there. Pick another folder, like Documents or a USB drive, and try again.");
  }
  log({ ev: "copy_saved", clients: store.list().length });
  return { file: basename(picked.filePath) };
}

/** Hand every client, tool, key and sign-in to the full Ringkeeper app on this computer, locked
 * so only it can open them. Ringkeeper shows them and brings them in with one click. */
function sendToRingkeeperApp(): { file: string; clients: number } {
  const folder = ringkeeperFolder(process.platform, process.env, app.getPath("home"));
  const payload = store.exportCopy();
  const file = sendToRingkeeper(payload, folder);
  log({ ev: "sent_to_ringkeeper", clients: payload.clients.length, every: payload.everyClient.length });
  return { file, clients: payload.clients.length };
}

/** Pick a copy to bring in. Null when the user cancels. */
async function chooseCopy(): Promise<{ file: string } | null> {
  const options: Electron.OpenDialogOptions = {
    title: "Bring in clients from a copy",
    properties: ["openFile"],
    filters: [
      { name: "Ringkeeper Connect copy", extensions: [COPY_EXTENSION] },
      { name: "All files", extensions: ["*"] },
    ],
  };
  const parent = window && !window.isDestroyed() ? window : undefined;
  const picked = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
  const path = picked.filePaths[0];
  if (picked.canceled || !path) return null;
  let text: string;
  try {
    if (fs.statSync(path).size > MOST_COPY_BYTES) throw new Error("too big");
    text = fs.readFileSync(path, "utf8");
  } catch {
    throw new CopyError("Ringkeeper Connect couldn't read that file. Check it's the copy you saved, and try again.");
  }
  if (!isCopyFile(text)) throw new CopyError("That file isn't a copy of Ringkeeper Connect clients. Pick the file that ends in .ringkeeper.");
  hold({ file: basename(path), text });
  return { file: basename(path) };
}

/** Open the chosen copy with its password and say what's in it. */
async function previewCopy(password: string) {
  if (!held) throw new CopyError("Pick the copy again: it was closed.");
  const payload = held.payload ?? (await openCopy(held.text, password));
  hold({ ...held, payload });
  return store.previewCopy(payload);
}

/** Bring in the chosen clients from the opened copy. */
function importCopy(chosen: { clients?: unknown; everyClient?: unknown }) {
  const payload = held?.payload;
  if (!payload) throw new CopyError("Pick the copy again: it was closed.");
  const result = store.importCopy(payload, {
    clients: Array.isArray(chosen?.clients) ? chosen.clients.map(String) : [],
    everyClient: chosen?.everyClient === true,
  });
  if (held) clearTimeout(held.timer);
  held = undefined;
  // Own apps the tools sign in through are usable straight away.
  if (result.ownApps.length) ownApps.sync();
  log({ ev: "copy_imported", clients: result.clients.length, every: result.everyClient.length, apps: result.ownApps.length });
  return result;
}

// ---------- quit ----------

function quit(): void {
  quitting = true;
  app.quit();
}

app.on("before-quit", () => {
  quitting = true;
});

app.on("will-quit", (e) => {
  apps?.stop();
  globalShortcut.unregisterAll();
  activity?.flush();
  if (!gateway) return;
  e.preventDefault();
  const current = readRuntimeInfo(dataDir);
  if (current?.pid === process.pid) fs.rmSync(files.runtime, { force: true });
  void gateway.stop().finally(() => {
    gateway = undefined as unknown as Gateway;
    app.exit(0);
  });
});

// Stay alive in the tray when the window closes.
app.on("window-all-closed", () => {});
