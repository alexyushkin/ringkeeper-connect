import { useEffect, useMemo, useState } from "react";
import { hasWorkspaceTicks, switchNote, usageLine } from "./google-text";
import { GoogleSwitchDialog } from "./GoogleSwitch";
import { Copyable, OwnApps } from "./OwnApps";
import { ownAppsService, useOwnAppsInstead } from "@ringkeeper/gateway/own-app-hosts";
import { connectionInput, secretStillSaved, type FieldRow } from "./connection-form";
import logo from "./assets/logo.png";
import { AppsSection, FoundBanner, Setup } from "./Setup";
import { AddFromCatalog, SignIn } from "./Catalog";
import { SocialAccounts } from "./Social";
import { KeyTest, keyExpiryWarning } from "./KeyTest";
import { TickField } from "./TickField";
import { shownFields } from "./shown-fields";
import { CLIENT_SEARCH_FROM } from "./search";
import { Help } from "./Help";
import { ClientSafety } from "./ClientSafety";
import { ActionsDialog, MoreMenu, MoveToClientDialog, MoveToEveryDialog, NeverDialog, actionsNote } from "./ToolActions";
import { neverNote, outsideNote } from "./never-text";
import { restoreBody } from "./restore-text";
import { clientGroups, copiedNote, needsAttention, type Attention } from "./client-list";
import { MoveComputerDialog, SendToRingkeeperDialog } from "./MoveComputer";
import { SupportDialog } from "./SupportDialog";
import { signInEndWarning } from "../shared/key-expiry";
import { EVERY_CLIENT_ID, SIGN_IN_RETURN_PAGE, SOCIAL_SERVICE, updateStatusText, type AppState, type CatalogService, type ClientView, type ConnectionView, type HostView, type RingkeeperApi, type Result } from "../shared/api";

declare global {
  interface Window {
    ringkeeper: RingkeeperApi;
  }
}
const api = window.ringkeeper;

// Same rule as the main process uses (packages/gateway/src/store/client-store.ts).
const looksSecret = (n: string) => /key|token|secret|password|passwd|auth|credential|bearer|cookie|session/i.test(n);

const STATUS: Record<string, { word: string; tone: "ok" | "muted" | "warn" | "bad" }> = {
  ready: { word: "Ready", tone: "ok" },
  idle: { word: "Starts when needed", tone: "muted" },
  starting: { word: "Starting…", tone: "muted" },
  stopped: { word: "Stopped", tone: "muted" },
  needs_key: { word: "Needs a key", tone: "warn" },
  needs_signin: { word: "Needs sign-in", tone: "warn" },
  error: { word: "Not working", tone: "bad" },
  off: { word: "Turned off", tone: "muted" },
  check: { word: "Check settings", tone: "warn" },
};

/** The sidebar entry that lists every tool needing something, across clients. */
const ATTENTION_ID = "~attention";

export function App() {
  const [state, setState] = useState<AppState | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<DialogState | null>(null);
  // Setup stays on screen until the user leaves it, even after it marks itself done.
  const [showSetup, setShowSetup] = useState(false);
  const [hint, setHint] = useState<string | null>(null);
  const [clientQuery, setClientQuery] = useState("");
  const [showHelp, setShowHelp] = useState(false);
  const [showArchived, setShowArchived] = useState(false);

  useEffect(() => {
    void api.getState().then((s) => {
      setState(s);
      if (!s.setupDone) setShowSetup(true);
      // First run with only an empty client: offer to bring in what the AI apps already use (once).
      else if (s.clients.length === 1 && s.clients[0]!.connections.length === 0 && !s.settings.bringInOffered) {
        setShowSetup(true);
        void api.updateSettings({ bringInOffered: true });
      }
    });
    return api.onStateChanged(setState);
  }, []);

  const clients = state?.clients ?? [];
  const every = state?.everyClient;
  const selected =
    (selectedId === EVERY_CLIENT_ID ? every : undefined) ??
    clients.find((c) => c.id === selectedId) ??
    clients.find((c) => c.active) ??
    clients.find((c) => !c.archived) ??
    clients[0];
  // A search box once the list is long; a short list needs none.
  const searchable = clients.length >= CLIENT_SEARCH_FROM;
  const query = searchable ? clientQuery.trim() : "";
  const groups = clientGroups(clients, query);
  const firstShown = query ? groups.matches[0] : (groups.pinned[0] ?? groups.rest[0]);
  const attention = needsAttention(clients, every, state?.statuses ?? [], EVERY_CLIENT_ID);
  const showAttention = selectedId === ATTENTION_ID && attention.length > 0;
  const editDialog = (client: ClientView, conn: ConnectionView): DialogState =>
    conn.kind === "local" && conn.command === "ringkeeper-tools" ? { kind: "built-in", client, conn } : { kind: "connection", client, conn };
  const clientItem = (c: ClientView, group: string) => (
    <li key={`${group}:${c.id}`}>
      <button className={`client-item ${!showAttention && selected?.id === c.id ? "selected" : ""}`} onClick={() => setSelectedId(c.id)}>
        <span className="client-name">{c.name}</span>
        {c.active && <span className="badge">Active</span>}
        {c.archived && <span className="badge muted">Archived</span>}
      </button>
    </li>
  );

  /** Run an action; show its plain-language error if it fails. */
  async function run<T>(p: Promise<Result<T>>): Promise<Done<T> | null> {
    const r = await p;
    if (!r.ok) {
      setError(r.error);
      return null;
    }
    setError(null);
    setState(await api.getState());
    return { value: r.value };
  }

  if (!state) return <div className="loading">Loading…</div>;

  if (showSetup) {
    return (
      <div className="setup-page">
        {error && (
          <div className="banner" role="alert">
            <span>{error}</span>
            <button className="link" onClick={() => setError(null)}>
              Dismiss
            </button>
          </div>
        )}
        <Setup
          clients={clients}
          hosts={state.hosts}
          run={run}
          onDone={() => {
            setShowSetup(false);
            void api.getState().then(setState);
          }}
        />
      </div>
    );
  }

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <img src={logo} alt="" width={24} height={24} />
          Ringkeeper Connect
        </div>
        {attention.length > 0 && (
          <button
            className={`client-item attention-item ${showAttention ? "selected" : ""}`}
            title="Tools in any client that need a key, a sign-in or a check before they work"
            onClick={() => setSelectedId(ATTENTION_ID)}
          >
            <span className="client-name">Needs attention</span>
            <span className="count warn">{attention.length}</span>
          </button>
        )}
        {clients.length > 0 && every && (
          <button
            className={`client-item every-item ${!showAttention && selected?.id === EVERY_CLIENT_ID ? "selected" : ""}`}
            title="Tools that aren't a client's, like a browser helper or web search. Every client gets them."
            onClick={() => setSelectedId(EVERY_CLIENT_ID)}
          >
            <span className="client-name">For every client</span>
            {every.connections.length > 0 && <span className="count">{every.connections.length}</span>}
          </button>
        )}
        <div className="sidebar-label">Clients</div>
        {searchable && (
          <input
            className="client-search"
            type="search"
            placeholder="Search clients"
            aria-label="Search clients"
            value={clientQuery}
            onChange={(e) => setClientQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && firstShown) setSelectedId(firstShown.id);
              if (e.key === "Escape") setClientQuery("");
            }}
          />
        )}
        <ul className={`client-list ${searchable ? "long" : ""}`}>
          {query ? (
            <>
              {groups.matches.map((c) => clientItem(c, "match"))}
              {groups.matches.length === 0 && <li className="muted small no-match">No client matches "{query}".</li>}
            </>
          ) : (
            <>
              {groups.pinned.length > 0 && <li className="list-label">Pinned</li>}
              {groups.pinned.map((c) => clientItem(c, "pinned"))}
              {groups.recent.length > 0 && <li className="list-label">Recent</li>}
              {groups.recent.map((c) => clientItem(c, "recent"))}
              {(groups.pinned.length > 0 || groups.recent.length > 0) && groups.rest.length > 0 && <li className="list-label">All clients</li>}
              {groups.rest.map((c) => clientItem(c, "all"))}
              {groups.archived.length > 0 && (
                <li>
                  <button className="link small archived-toggle" aria-expanded={showArchived} onClick={() => setShowArchived((v) => !v)}>
                    {showArchived ? "Hide" : "Show"} archived ({groups.archived.length})
                  </button>
                </li>
              )}
              {showArchived && groups.archived.map((c) => clientItem(c, "archived"))}
            </>
          )}
        </ul>
        <button className="add-client" onClick={() => setDialog({ kind: "add-client" })}>
          + Add client
        </button>
        <AppsSection
          state={state}
          run={run}
          onSetup={() => setShowSetup(true)}
          onRestore={() => setDialog({ kind: "restore" })}
          onHelp={() => setShowHelp(true)}
          onHint={setHint}
        />
        <label className="setting">
          <input
            type="checkbox"
            checked={state.settings.requireClientArg}
            onChange={(e) => void run(api.updateSettings({ requireClientArg: e.target.checked }))}
          />
          <span>Ask AI apps to name the client on every action (recommended)</span>
        </label>
        {state.packaged && (
          <label className="setting tight">
            <input type="checkbox" checked={state.settings.startAtLogin} onChange={(e) => void run(api.updateSettings({ startAtLogin: e.target.checked }))} />
            <span>Start when I log in, so AI apps can always reach my clients</span>
          </label>
        )}
        <label className="setting tight">
          <input
            type="checkbox"
            checked={state.settings.switchShortcut !== false}
            onChange={(e) => void run(api.updateSettings({ switchShortcut: e.target.checked }))}
          />
          <span>
            Switch client from anywhere with a keyboard shortcut
            {state.settings.switchShortcut !== false && (state.switchShortcut ? `: ${state.switchShortcut}` : state.packaged ? " (another app is using it, so it's off for now)" : "")}
          </span>
        </label>
        <button className="link small left own-apps-link" onClick={() => setDialog({ kind: "own-apps" })}>
          Your own apps
        </button>
        <button className="link small left own-apps-link" onClick={() => setDialog({ kind: "board" })}>
          Ringkeeper Board
        </button>
        <button className="link small left own-apps-link" onClick={() => setDialog({ kind: "move-computer" })}>
          Move to another computer
        </button>
        <button className="link small left own-apps-link" onClick={() => setDialog({ kind: "send-to-ringkeeper" })}>
          Send to Ringkeeper
        </button>
        <div className="version">
          Version {state.version}
          {state.update && state.update.status !== "ready" && (
            <>
              {" · "}
              <button
                className="link small"
                disabled={state.update.status === "checking" || state.update.status === "downloading"}
                onClick={() => void run(api.checkForUpdates())}
              >
                Check for updates
              </button>
            </>
          )}
          {state.updateReady && (
            <>
              {" · "}
              <button className="link small" onClick={() => void run(api.restartToUpdate())}>
                Restart to update
              </button>
            </>
          )}
          {updateStatusText(state.update) && <div className={`update-status${state.update?.status === "failed" ? " warn" : ""}`}>{updateStatusText(state.update)}</div>}
        </div>
      </aside>

      <main className="main">
        {error && (
          <div className="banner" role="alert">
            <span>{error}</span>
            <button className="link" onClick={() => setError(null)}>
              Dismiss
            </button>
          </div>
        )}

        {hint && (
          <div className="banner info" role="status">
            <span>{hint}</span>
            <button className="link" onClick={() => setHint(null)}>
              OK
            </button>
          </div>
        )}
        {state.updateReady && (
          <div className="banner info" role="status">
            <span>Version {state.updateReady} is ready. Restart now to install it: Ringkeeper Connect opens again by itself in a minute or two.</span>
            <button className="link" onClick={() => void run(api.restartToUpdate())}>
              Restart now
            </button>
          </div>
        )}
        <FoundBanner state={state} run={run} />
        <FeedbackBanner state={state} run={run} />

        {showAttention ? (
          <AttentionPanel
            items={attention}
            onOpen={(id) => setSelectedId(id)}
            onFix={(a) =>
              a.fix === "outside"
                ? void run(api.acceptOutsideChange(a.client.id, a.conn.id))
                : setDialog(a.fix === "signin" ? (isSocialConn(a.conn) ? { kind: "social", client: a.client, conn: a.conn } : { kind: "signin", client: a.client, conn: a.conn }) : editDialog(a.client, a.conn))
            }
          />
        ) : !selected ? (
          <Empty onAdd={() => setDialog({ kind: "add-client" })} onBringIn={() => setDialog({ kind: "move-computer", start: "bring-in" })} />
        ) : (
          <ClientPanel
            client={selected}
            clients={clients}
            statuses={state.statuses}
            activityCount={state.activityCount}
            onActivate={() => void run(api.setActiveClient(selected.id))}
            onPin={(pinned) => void run(api.setClientPinned(selected.id, pinned))}
            onArchive={(archived) => void run(api.setClientArchived(selected.id, archived))}
            onLike={() => setDialog({ kind: "add-client", likeId: selected.id })}
            onRename={() => setDialog({ kind: "rename-client", client: selected })}
            onDelete={() => setDialog({ kind: "delete-client", client: selected })}
            onAddConnection={() => setDialog({ kind: "add", client: selected })}
            onAddTool={(toolId) => setDialog({ kind: "add", client: selected, toolId })}
            pendingTools={(state.settings.pendingTools ?? []).filter((p) => p.clientId === selected.id).map((p) => p.toolId)}
            run={run}
            onBringIn={() => setShowSetup(true)}
            onSignIn={(conn) => setDialog(isSocialConn(conn) ? { kind: "social", client: selected, conn } : { kind: "signin", client: selected, conn })}
            onEditConnection={(conn) => setDialog(editDialog(selected, conn))}
            onCopyConnection={(conn) => setDialog({ kind: "copy", client: selected, conn })}
            onRemoveConnection={(conn) => setDialog({ kind: "remove-connection", client: selected, conn })}
            onChooseActions={(conn) => setDialog({ kind: "actions", client: selected, conn })}
            onChooseNever={(conn) => setDialog({ kind: "never", client: selected, conn })}
            onMoveToEvery={(conn) => setDialog({ kind: "move-every", client: selected, conn })}
            onMoveToClient={(conn) => setDialog({ kind: "move-client", conn })}
            onSupport={(conn) => setDialog({ kind: "support", client: selected, conn })}
            boardSet={!!state.settings.board?.url}
            onBoard={() => setDialog({ kind: "board" })}
            googleRestOn={!!state.settings.googleWorkspaceRest}
            onSwitchGoogle={(conn) => setDialog({ kind: "google-switch", client: selected, conn })}
          />
        )}
      </main>

      {showHelp && <Help hosts={state.hosts} onClose={() => setShowHelp(false)} />}
      {dialog && (
        <Dialogs
          dialog={dialog}
          clients={clients}
          hosts={state.hosts}
          close={() => setDialog(null)}
          run={run}
          onClientAdded={(id) => setSelectedId(id)}
          onHint={setHint}
          onAdvanced={(client) => setDialog({ kind: "connection", client })}
          onOwnApps={() => setDialog({ kind: "own-apps" })}
        />
      )}
    </div>
  );
}

/** "Did it work?" after the first sign-in to a tool: either answer opens an email the user can choose to send. */
function FeedbackBanner(props: { state: AppState; run: Run }) {
  const ask = props.state.settings.feedbackAsk;
  const owner = ask && (ask.clientId === EVERY_CLIENT_ID ? props.state.everyClient : props.state.clients.find((c) => c.id === ask.clientId));
  const conn = owner?.connections.find((c) => c.id === ask?.connectionId);
  if (!ask || !owner || !conn) return null;
  const forWhom = owner.id === EVERY_CLIENT_ID ? "" : ` for ${owner.name}`;
  return (
    <div className="banner info feedback" role="status">
      <span>
        <strong>Did {conn.name} work?</strong> You've signed in to it{forWhom}. Once you've tried it from your AI app, tell us how it went: either button
        opens an email you can read and choose to send. Nothing is sent by itself, and your client's name and keys aren't in it.
      </span>
      <span className="banner-actions">
        <button onClick={() => void props.run(api.answerToolFeedback("worked"))}>Worked</button>
        <button onClick={() => void props.run(api.answerToolFeedback("problem"))}>Had a problem</button>
        <button className="link" onClick={() => void props.run(api.answerToolFeedback("skipped"))}>
          No thanks
        </button>
      </span>
    </div>
  );
}

/** Every tool that needs something before it works, in every client, so they're fixed before a client call. */
function AttentionPanel(props: { items: Attention[]; onOpen: (clientId: string) => void; onFix: (a: Attention) => void }) {
  const byClient = new Map<string, Attention[]>();
  for (const a of props.items) byClient.set(a.client.id, [...(byClient.get(a.client.id) ?? []), a]);
  return (
    <section>
      <header className="client-header">
        <div>
          <h1>Needs attention</h1>
          <p className="muted">Tools in any client that need a key, a sign-in or a check before they work. Fix them here, before a client call.</p>
        </div>
      </header>
      {[...byClient.values()].map((items) => {
        const client = items[0]!.client;
        const title = client.id === EVERY_CLIENT_ID ? "For every client" : client.name;
        return (
          <div key={client.id} className="attention-group">
            <div className="section-title">
              <h2>{title}</h2>
              <button className="link" onClick={() => props.onOpen(client.id)}>
                Open {title}
              </button>
            </div>
            <ul className="connections">
              {items.map((a) => (
                <li key={a.conn.id} className="connection">
                  <div className="connection-main">
                    <div className="connection-name">{a.conn.name}</div>
                    <div className="problem warn">{a.problem}</div>
                  </div>
                  <div className="connection-actions">
                    <button className="primary" onClick={() => props.onFix(a)}>
                      {a.fix === "signin" ? "Sign in" : a.fix === "check" ? "Check settings" : a.fix === "outside" ? (a.conn.changedOutside?.held ? "Turn on" : "Looks right") : "Edit"}
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </section>
  );
}

function Empty({ onAdd, onBringIn }: { onAdd: () => void; onBringIn: () => void }) {
  return (
    <div className="empty">
      <h1>Add your first client</h1>
      <p>
        A client is one of the businesses you work for. Give each client its own connections (their n8n, their Airtable, …) once, and
        Claude, Cursor and Claude Code will always use the right ones.
      </p>
      <div className="empty-actions">
        <button className="primary" onClick={onAdd}>
          Add client
        </button>
        <button onClick={onBringIn}>Bring in clients from another computer</button>
      </div>
    </div>
  );
}

function ClientPanel(props: {
  client: ClientView;
  clients: ClientView[];
  statuses: AppState["statuses"];
  activityCount: number;
  onActivate: () => void;
  onPin: (pinned: boolean) => void;
  onArchive: (archived: boolean) => void;
  /** "New client like this one". */
  onLike: () => void;
  onRename: () => void;
  onDelete: () => void;
  onAddConnection: () => void;
  onEditConnection: (c: ConnectionView) => void;
  onCopyConnection: (c: ConnectionView) => void;
  onRemoveConnection: (c: ConnectionView) => void;
  onChooseActions: (c: ConnectionView) => void;
  onChooseNever: (c: ConnectionView) => void;
  onMoveToEvery: (c: ConnectionView) => void;
  onMoveToClient: (c: ConnectionView) => void;
  onSupport: (c: ConnectionView) => void;
  onSignIn: (c: ConnectionView) => void;
  onBringIn: () => void;
  /** Tools picked in the wizard that still need a sign-in or key. */
  pendingTools: string[];
  onAddTool: (toolId: string) => void;
  /** A Ringkeeper Board is set up (for "Only what I approve on my board"). */
  boardSet: boolean;
  onBoard: () => void;
  /** Ringkeeper Connect's own Gmail, Drive, Calendar, Sheets and Docs tools are still on here (until Google's cutoff). */
  googleRestOn: boolean;
  onSwitchGoogle: (c: ConnectionView) => void;
  run: Run;
}) {
  const { client } = props;
  const isEvery = client.id === EVERY_CLIENT_ID;
  const [toolNames, setToolNames] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!props.pendingTools.length) return;
    void props.run(api.catalogServices()).then((r) => r && setToolNames(Object.fromEntries(r.value.map((s) => [s.id, s.name]))));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.pendingTools.join(",")]);
  // Only tools still in the catalog (one may have been taken out, like Meta Ads).
  const pending = props.pendingTools.filter((id) => id in toolNames);
  return (
    <section>
      {isEvery ? (
        <header className="client-header">
          <div>
            <h1>For every client</h1>
            <p className="muted">
              Tools that aren't a client's, like a browser helper or web search. They're set up once, and every client gets them next to its
              own tools, whichever one is active. Don't put a client's account here.
            </p>
          </div>
        </header>
      ) : (
      <header className="client-header">
        <div>
          <h1>{client.name}</h1>
          {client.archived ? (
            <p className="muted">Archived. AI apps don't see {client.name} or its tools. Its tools and keys are kept, ready if you bring it back.</p>
          ) : client.active ? (
            <p className="active-note">The active client: AI apps use {client.name} whenever they don't name another client.</p>
          ) : client.useWithoutSwitching ? (
            <p className="muted">Not active. AI apps use {client.name}'s tools when they name {client.name}, without switching.</p>
          ) : (
            <p className="muted">Not active. AI apps can't use {client.name}'s tools until you switch to it.</p>
          )}
        </div>
        <div className="header-actions">
          {client.archived ? (
            <button className="primary" onClick={() => props.onArchive(false)}>
              Bring back
            </button>
          ) : (
            !client.active && (
              <button className="primary" onClick={props.onActivate}>
                Switch to {client.name}
              </button>
            )
          )}
          <button onClick={props.onRename}>Rename</button>
          <MoreMenu
            label={`More for ${client.name}`}
            items={[
              { label: client.pinned ? "Unpin" : "Pin to the top", onClick: () => props.onPin(!client.pinned), hidden: client.archived },
              { label: "New client like this…", onClick: props.onLike },
              { label: "Archive", onClick: () => props.onArchive(true), hidden: client.archived },
              { label: "Delete", onClick: props.onDelete, danger: true },
            ]}
          />
        </div>
      </header>
      )}

      {pending.length > 0 && (
        <div className="notice info pending-tools">
          <strong>Still to add for {client.name}:</strong>
          <ul>
            {pending.map((id) => (
              <li key={id}>
                <span>{toolNames[id] ?? id}</span>
                <button className="link" onClick={() => props.onAddTool(id)}>
                  Add
                </button>
                <button className="link muted" onClick={() => void props.run(api.dismissPendingTool(client.id, id))}>
                  Not needed
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="section-title">
        <h2>{isEvery ? "Tools for every client" : `Tools for ${client.name}`}</h2>
        {client.connections.length > 0 && <button onClick={props.onAddConnection}>+ Add a tool</button>}
      </div>

      {client.connections.length === 0 && isEvery ? (
        <div className="empty">
          <p className="muted">
            Nothing here yet. Add a tool, or use "More… &gt; Use for every client" on a tool that's in a client now (Playwright, say).
          </p>
          <div className="empty-actions">
            <button onClick={props.onAddConnection}>Add one</button>
          </div>
        </div>
      ) : client.connections.length === 0 ? (
        <div className="empty">
          <p className="muted">
            {client.name} has no tools yet. Bring in the ones you already use, or add one.
          </p>
          <div className="empty-actions">
            <button className="primary" onClick={props.onBringIn}>
              Bring in the ones you already use
            </button>
            <button onClick={props.onAddConnection}>Add one</button>
          </div>
        </div>
      ) : (
        <ul className="connections">
          {client.connections.map((conn) => {
            const s = props.statuses.find((x) => x.clientId === client.id && x.connectionId === conn.id);
            const notSignedIn = conn.auth === "oauth" && !conn.signedIn;
            // Ringkeeper Connect's own tools (a Google or Microsoft account): its name and what the AI may do are edited in their own dialog.
            const builtIn = conn.kind === "local" && conn.command === "ringkeeper-tools";
            const status =
              STATUS[conn.off ? "off" : conn.copiedFrom ? "check" : conn.missingKeys.length ? "needs_key" : notSignedIn ? "needs_signin" : (s?.status ?? "idle")] ?? STATUS.idle!;
            // Inside the app, say what to do here rather than repeating "in Ringkeeper Connect".
            const problem = conn.off
              ? "Kept with its keys, but AI apps don't get it."
              : conn.copiedFrom
                ? copiedNote(client, conn)
                : conn.missingKeys.length
                ? `Add ${conn.missingKeys.join(" and ")} with Edit to use it.`
                : isSocialConn(conn) && s?.status === "needs_signin"
                  ? (s.problem ?? "Sign in again under Accounts.")
                  : notSignedIn || s?.status === "needs_signin"
                  ? `Sign in with ${isEvery ? "your" : `${client.name}'s`} account to use it.`
                  : s?.problem;
            const chosen = actionsNote(conn, s);
            // Google's own tools: today's requests against Google's daily allowance for its app.
            const usage = s?.googleUsage ? usageLine(s.googleUsage) : null;
            const googleOwn = conn.kind === "remote" && /^https:\/\/[a-z]+mcp\.googleapis\.com\//.test(conn.url);
            // A Google account with Ringkeeper Connect's own Gmail, Drive…: offer Google's official connection.
            const toSwitch = builtIn && conn.kind === "local" && conn.args[0] === "google" && hasWorkspaceTicks(conn.fields.find((f) => f.name === "RINGKEEPER_ACCESS")?.value);
            const switching = toSwitch ? switchNote(props.googleRestOn, Date.now()) : null;
            // A pasted key (a Meta access token) that stops working within a week, or already has.
            const expiring = keyExpiryWarning(conn);
            // A sign-in the service set to end within a week, or that has.
            const ending = signInEndWarning(conn);
            return (
              <li key={conn.id} className="connection">
                <div className="connection-main">
                  <div className="connection-name">{conn.name}</div>
                  <div className="connection-where" title={conn.kind === "remote" ? conn.url : undefined}>
                    {googleOwn ? "Google's own tool, passed through unchanged" : conn.kind === "remote" ? conn.url : builtIn ? "Built into Ringkeeper Connect" : "Program on this computer"}
                  </div>
                  {chosen && <div className="connection-note">{chosen}</div>}
                  {neverNote(conn) && <div className="connection-note">{neverNote(conn)}</div>}
                  {outsideNote(conn) && <div className="problem warn">{outsideNote(conn)}</div>}
                  {usage && <div className={s?.googleUsage?.warn ? "problem warn" : "connection-note"}>{usage}</div>}
                  {switching && !conn.off && <div className={`problem ${switching.tone}`}>{switching.text}</div>}
                  {conn.environment && <div className="connection-note">{conn.environment === "dev" ? "Dev (development)" : "Staging"}: your Ringkeeper Board is told this.</div>}
                  {problem && status.tone !== "ok" && <div className={`problem ${status.tone}`}>{problem}</div>}
                  {expiring && <div className="problem warn">{expiring}</div>}
                  {ending && !conn.off && <div className="problem warn">{ending}</div>}
                  {status.tone === "bad" && (
                    <button className="link small left" onClick={() => props.onSupport(conn)}>
                      Details for support…
                    </button>
                  )}
                </div>
                <span className={`status ${status.tone}`}>{status.word}</span>
                <div className="connection-actions">
                  {conn.changedOutside && !conn.changedOutside.held && (
                    <button className="primary" onClick={() => void props.run(api.acceptOutsideChange(client.id, conn.id))}>
                      Looks right
                    </button>
                  )}
                  {conn.off ? (
                    <button className="primary" onClick={() => void props.run(api.setConnectionOff(client.id, conn.id, false))}>
                      Turn on
                    </button>
                  ) : conn.copiedFrom ? (
                    <button className="primary" onClick={() => props.onEditConnection(conn)}>
                      Check settings
                    </button>
                  ) : (
                    // A web tool with no key whose server wants a sign-in gets the button too.
                    (conn.auth === "oauth" ? s?.status === "needs_signin" || !conn.signedIn || !!ending : conn.kind === "remote" && s?.status === "needs_signin") && (
                      <button className="primary" onClick={() => props.onSignIn(conn)}>
                        Sign in
                      </button>
                    )
                  )}
                  {isSocialConn(conn) && !conn.off && !conn.copiedFrom && (
                    <button className={s?.status === "needs_signin" ? "primary" : ""} onClick={() => props.onSignIn(conn)}>
                      Accounts
                    </button>
                  )}
                  {toSwitch && !conn.off && !conn.copiedFrom && (
                    <button className={switching?.tone === "bad" ? "primary" : ""} onClick={() => props.onSwitchGoogle(conn)}>
                      Switch to Google's official connection
                    </button>
                  )}
                  {!conn.copiedFrom && <button onClick={() => props.onEditConnection(conn)}>Edit</button>}
                  <MoreMenu
                    label={`More for ${conn.name}`}
                    items={[
                      { label: "Choose actions…", onClick: () => props.onChooseActions(conn), hidden: !!conn.off },
                      { label: "Never run these…", onClick: () => props.onChooseNever(conn) },
                      { label: "Turn off", onClick: () => void props.run(api.setConnectionOff(client.id, conn.id, true)), hidden: !!conn.off },
                      ...(["production", "staging", "dev"] as const).map((env) => ({
                        label: `Mark as ${env === "production" ? "production" : env === "staging" ? "staging" : "dev (development)"}`,
                        onClick: () => void props.run(api.setConnectionEnvironment(client.id, conn.id, env)),
                        hidden: isEvery || (conn.environment ?? "production") === env,
                      })),
                      { label: "Copy to…", onClick: () => props.onCopyConnection(conn), hidden: isEvery || props.clients.length < 2 },
                      { label: "Use for every client…", onClick: () => props.onMoveToEvery(conn), hidden: isEvery },
                      { label: "Move to one client…", onClick: () => props.onMoveToClient(conn), hidden: !isEvery || props.clients.length === 0 },
                      { label: "Details for support…", onClick: () => props.onSupport(conn) },
                      { label: "Remove", onClick: () => props.onRemoveConnection(conn), danger: true },
                    ]}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {!isEvery && <ClientSafety client={client} activityCount={props.activityCount} run={props.run} boardSet={props.boardSet} onBoard={props.onBoard} />}
    </section>
  );
}

// ---------- dialogs ----------

/** Returned by run() on success, so even actions without a result can be told apart from failures. */
type Done<T> = { value: T };
type Run = <T>(p: Promise<Result<T>>) => Promise<Done<T> | null>;

type DialogState =
  | { kind: "add-client"; likeId?: string }
  | { kind: "move-computer"; start?: "save" | "bring-in" }
  | { kind: "send-to-ringkeeper" }
  | { kind: "rename-client"; client: ClientView }
  | { kind: "delete-client"; client: ClientView }
  | { kind: "connection"; client: ClientView; conn?: ConnectionView }
  | { kind: "built-in"; client: ClientView; conn: ConnectionView }
  | { kind: "copy"; client: ClientView; conn: ConnectionView }
  | { kind: "remove-connection"; client: ClientView; conn: ConnectionView }
  | { kind: "restore" }
  | { kind: "add"; client: ClientView; toolId?: string }
  | { kind: "signin"; client: ClientView; conn: ConnectionView }
  | { kind: "google-switch"; client: ClientView; conn: ConnectionView }
  | { kind: "social"; client: ClientView; conn: ConnectionView }
  | { kind: "actions"; client: ClientView; conn: ConnectionView }
  | { kind: "never"; client: ClientView; conn: ConnectionView }
  | { kind: "move-every"; client: ClientView; conn: ConnectionView }
  | { kind: "move-client"; conn: ConnectionView }
  | { kind: "support"; client: ClientView; conn: ConnectionView }
  | { kind: "own-apps" }
  | { kind: "board" };

function Dialogs(props: {
  dialog: DialogState;
  clients: ClientView[];
  hosts: HostView[];
  close: () => void;
  run: Run;
  onClientAdded: (id: string) => void;
  onHint: (text: string) => void;
  onAdvanced: (client: ClientView) => void;
  onOwnApps: () => void;
}) {
  const { dialog, close, run } = props;
  switch (dialog.kind) {
    case "board":
      return <BoardDialog onClose={close} run={run} />;
    case "own-apps":
      return (
        <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && close()}>
          <div className="modal wide" role="dialog" aria-modal="true" aria-label="Your own apps">
            <OwnApps run={run} onDone={close} />
          </div>
        </div>
      );
    case "add-client":
      return (
        <AddClientDialog
          clients={props.clients}
          likeId={dialog.likeId}
          onClose={close}
          onSubmit={async (name, likeId) => {
            const c = await run(api.addClient(name, likeId));
            if (c) {
              props.onClientAdded(c.value.id);
              close();
            }
          }}
        />
      );
    case "send-to-ringkeeper":
      return <SendToRingkeeperDialog clients={props.clients.length} onClose={close} onHint={props.onHint} />;
    case "move-computer":
      return <MoveComputerDialog start={dialog.start} hasClients={props.clients.length > 0} onClose={close} run={run} onHint={props.onHint} />;
    case "rename-client":
      return (
        <NameDialog
          title={`Rename ${dialog.client.name}`}
          label="New name"
          initial={dialog.client.name}
          confirm="Rename"
          onClose={close}
          onSubmit={async (name) => {
            if (await run(api.renameClient(dialog.client.id, name))) close();
          }}
        />
      );
    case "delete-client":
      return (
        <Confirm
          title={`Delete ${dialog.client.name}?`}
          body={`This removes ${dialog.client.name} and its ${dialog.client.connections.length} connection(s), including their saved keys. It can't be undone.`}
          confirm={`Delete ${dialog.client.name}`}
          danger
          onClose={close}
          onConfirm={async () => {
            if (await run(api.removeClient(dialog.client.id))) close();
          }}
        />
      );
    case "remove-connection":
      return (
        <Confirm
          title={dialog.client.id === EVERY_CLIENT_ID ? `Remove ${dialog.conn.name}?` : `Remove ${dialog.conn.name} from ${dialog.client.name}?`}
          body="Its saved keys are deleted too. It can't be undone."
          confirm="Remove"
          danger
          onClose={close}
          onConfirm={async () => {
            if (await run(api.removeConnection(dialog.client.id, dialog.conn.id))) close();
          }}
        />
      );
    case "add":
      return (
        <AddFromCatalog
          client={dialog.client}
          initialToolId={dialog.toolId}
          run={run}
          onClose={close}
          onAdvanced={() => props.onAdvanced(dialog.client)}
        />
      );
    case "signin":
      return <SignIn client={dialog.client} connectionId={dialog.conn.id} name={dialog.conn.name} run={run} onClose={close} />;
    case "google-switch":
      return <GoogleSwitchDialog client={dialog.client} conn={dialog.conn} run={run} onClose={close} onOwnApps={props.onOwnApps} />;
    case "social":
      return <SocialAccounts client={dialog.client} connectionId={dialog.conn.id} name={dialog.conn.name} run={run} onClose={close} />;
    case "restore":
      return (
        <Confirm
          title="Restore your AI apps' original settings?"
          body={restoreBody(props.hosts)}
          confirm="Restore"
          danger
          onClose={close}
          onConfirm={async () => {
            const r = await run(api.restoreApps());
            if (r) {
              props.onHint(
                r.value.problems.length
                  ? r.value.problems.join(" ")
                  : r.value.restored.length
                    ? `Restored ${r.value.restored.join(", ")}. Restart them to finish.`
                    : "There was nothing to restore.",
              );
              close();
            }
          }}
        />
      );
    case "connection":
      return <ConnectionDialog client={dialog.client} conn={dialog.conn} onClose={close} run={run} />;
    case "built-in":
      return <BuiltInDialog client={dialog.client} conn={dialog.conn} onClose={close} run={run} />;
    case "copy":
      return <CopyDialog from={dialog.client} conn={dialog.conn} clients={props.clients} onClose={close} run={run} />;
    case "actions":
      return <ActionsDialog client={dialog.client} conn={dialog.conn} onClose={close} run={run} />;
    case "never":
      return <NeverDialog client={dialog.client} conn={dialog.conn} onClose={close} run={run} />;
    case "move-every":
      return <MoveToEveryDialog client={dialog.client} conn={dialog.conn} clients={props.clients} onClose={close} run={run} />;
    case "move-client":
      return <MoveToClientDialog conn={dialog.conn} clients={props.clients} onClose={close} run={run} />;
    case "support":
      return <SupportDialog client={dialog.client} conn={dialog.conn} onClose={close} />;
  }
}

/** Social: its accounts (Facebook, Threads, Bluesky) have a window of their own. */
function isSocialConn(conn: ConnectionView): boolean {
  return conn.kind === "local" && conn.command === "ringkeeper-tools" && conn.args[0] === SOCIAL_SERVICE;
}

function Modal(props: { title: string; children: React.ReactNode; onClose: () => void; wide?: boolean }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && props.onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [props]);
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div className={`modal ${props.wide ? "wide" : ""}`} role="dialog" aria-modal="true" aria-label={props.title}>
        <h2>{props.title}</h2>
        {props.children}
      </div>
    </div>
  );
}

/** A new client, empty or starting with another client's tools (keys left to fill in). */
function AddClientDialog(props: { clients: ClientView[]; likeId?: string; onClose: () => void; onSubmit: (name: string, likeId?: string) => Promise<void> }) {
  const [name, setName] = useState("");
  const [likeId, setLikeId] = useState(props.likeId ?? "");
  const like = props.clients.find((c) => c.id === likeId);
  return (
    <Modal title={like && props.likeId ? `New client like ${like.name}` : "Add a client"} onClose={props.onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void props.onSubmit(name, likeId || undefined);
        }}
      >
        <label className="field">
          <span>Client name</span>
          <input autoFocus value={name} placeholder="e.g. Acme" onChange={(e) => setName(e.target.value)} />
        </label>
        {props.clients.length > 0 && (
          <label className="field">
            <span>Start with</span>
            <select value={likeId} onChange={(e) => setLikeId(e.target.value)}>
              <option value="">No tools yet</option>
              {props.clients.map((c) => (
                <option key={c.id} value={c.id}>
                  The same tools as {c.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {like && (
          <p className="muted small">
            {like.connections.length === 0
              ? `${like.name} has no tools yet, so the new client starts empty.`
              : `${like.connections.length === 1 ? "Its 1 tool is" : `Its ${like.connections.length} tools are`} copied with their settings and what the AI may do. Keys and sign-ins aren't: you add the new client's own. Each tool waits until you've checked it, since an address may still be ${like.name}'s.`}
          </p>
        )}
        <div className="modal-actions">
          <button type="button" onClick={props.onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={!name.trim()}>
            Add client
          </button>
        </div>
      </form>
    </Modal>
  );
}

function NameDialog(props: {
  title: string;
  label: string;
  confirm: string;
  placeholder?: string;
  initial?: string;
  onClose: () => void;
  onSubmit: (name: string) => Promise<void>;
}) {
  const [name, setName] = useState(props.initial ?? "");
  return (
    <Modal title={props.title} onClose={props.onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void props.onSubmit(name);
        }}
      >
        <label className="field">
          <span>{props.label}</span>
          <input autoFocus value={name} placeholder={props.placeholder} onChange={(e) => setName(e.target.value)} />
        </label>
        <div className="modal-actions">
          <button type="button" onClick={props.onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={!name.trim()}>
            {props.confirm}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** The user's own Ringkeeper Board: where Ringkeeper Connect asks before a write, for clients set to "Only what I approve on my board". */
function BoardDialog(props: { onClose: () => void; run: Run }) {
  const [url, setUrl] = useState("");
  const [key, setKey] = useState("");
  const [saved, setSaved] = useState<{ url: string; keySet: boolean } | null | undefined>(undefined);
  useEffect(() => {
    void api.boardSettings().then((r) => {
      const v = r.ok ? r.value : null;
      setSaved(v);
      if (v) setUrl(v.url);
    });
  }, []);
  return (
    <Modal title="Ringkeeper Board" onClose={props.onClose}>
      <p className="muted small">
        For clients set to "Only what I approve on my Ringkeeper Board": before anything that isn't just looking, Ringkeeper Connect asks your board whether you approved it there, and runs
        it only if you did. Your board's Approvals page makes the check key.
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void props.run(api.setBoard(url, key)).then((done) => done && props.onClose());
        }}
      >
        <label className="field">
          <span>Your board's address</span>
          <input autoFocus value={url} placeholder="https://my-board.example.workers.dev" onChange={(e) => setUrl(e.target.value)} />
        </label>
        <label className="field">
          <span>Check key{saved?.keySet ? " (one is saved; paste a new one only to replace it)" : ""}</span>
          <input type="password" value={key} autoComplete="off" placeholder="rkb_…" onChange={(e) => setKey(e.target.value)} />
        </label>
        <div className="modal-actions">
          {saved && (
            <button type="button" className="danger" onClick={() => void props.run(api.removeBoard()).then((done) => done && props.onClose())}>
              Remove board
            </button>
          )}
          <button type="button" onClick={props.onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={!url.trim() || (!key.trim() && !saved?.keySet)}>
            Save
          </button>
        </div>
      </form>
    </Modal>
  );
}

function Confirm(props: { title: string; body: string; confirm: string; danger?: boolean; onClose: () => void; onConfirm: () => Promise<void> }) {
  return (
    <Modal title={props.title} onClose={props.onClose}>
      <p>{props.body}</p>
      <div className="modal-actions">
        <button onClick={props.onClose}>Cancel</button>
        <button className={props.danger ? "danger" : "primary"} onClick={() => void props.onConfirm()}>
          {props.confirm}
        </button>
      </div>
    </Modal>
  );
}

/** Edit one of Ringkeeper Connect's own tools: its name, what the AI may do, and (shown) the app it signs in through. */
function BuiltInDialog(props: { client: ClientView; conn: ConnectionView; onClose: () => void; run: Run }) {
  const { client, conn } = props;
  const [name, setName] = useState(conn.name);
  const [option, setOption] = useState<CatalogService["options"][number] | null>(null);
  const current = conn.fields.find((f) => f.name === "RINGKEEPER_ACCESS")?.value;
  const [ticked, setTicked] = useState<Set<string>>(new Set((current ?? "").split(",").filter(Boolean)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A new key for a tool that takes one (Meta Ads); empty keeps the saved one.
  const [keys, setKeys] = useState<Record<string, string>>({});
  const service = conn.kind === "local" ? conn.args[0] : undefined;

  useEffect(() => {
    void api.catalogServices().then((r) => {
      if (!r.ok) return;
      // Meta Ads has two: the one this tool was added with signs in, or takes a pasted token.
      const same = r.value.flatMap((s) => s.options).filter((o) => o.kind === "local" && o.command === "ringkeeper-tools" && o.args[0] === service);
      const found = same.find((o) => (o.auth === "oauth") === (conn.auth === "oauth")) ?? same[0];
      setOption(found ?? null);
      // Saved before tick boxes existed: start from what's ticked by default.
      if (found?.access && !current) setTicked(new Set(found.access.filter((a) => a.default).map((a) => a.id)));
    });
  }, [service, current]);

  const access = option?.access;
  const had = new Set((current ?? "").split(",").filter(Boolean));
  const adds = !!access && [...ticked].some((id) => !had.has(id));
  const app = option?.signInApps?.find((a) => a.id === conn.oauthApp)?.name;
  const toggle = (id: string, on: boolean) =>
    setTicked((t) => {
      const next = new Set(t);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  async function save() {
    setBusy(true);
    setError(null);
    const r = await api.editBuiltIn(client.id, conn.id, name, access ? access.filter((a) => ticked.has(a.id)).map((a) => a.id) : undefined, keys);
    setBusy(false);
    if (r.ok) props.onClose();
    else setError(r.error);
  }

  return (
    <Modal title={`Edit ${conn.name} for ${client.name}`} onClose={props.onClose} wide>
      {conn.copiedFrom && (
        <div className="notice warn small">
          Copied from {conn.copiedFrom}. Check what the AI may do and which app it signs in through, then save, and sign in with {client.name}'s
          account.
        </div>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <label className="field">
          <span>Name</span>
          <input autoFocus value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        {shownFields(option?.fields ?? [], (id) => keys[id] ?? conn.fields.find((x) => x.name === id && !x.secret)?.value).map((f) => {
          // A key is never shown: empty keeps the saved one. A plain setting shows what's saved.
          const saved = conn.fields.find((x) => x.name === f.id && !x.secret)?.value ?? "";
          if (f.tick) return <TickField key={f.id} field={f} on={(keys[f.id] ?? saved) === "on"} onChange={(on) => setKeys((k) => ({ ...k, [f.id]: on ? "on" : "off" }))} />;
          const value = keys[f.id] ?? (f.secret ? "" : saved);
          const set = (v: string) => setKeys((k) => ({ ...k, [f.id]: v }));
          return (
            <div className="field" key={f.id}>
              <label htmlFor={`k-${f.id}`}>
                <span>{f.label}</span>
              </label>
              {f.choices ? (
                <select id={`k-${f.id}`} value={value || f.default || f.choices[0]!.value} onChange={(e) => set(e.target.value)}>
                  {f.choices.map((c) => (
                    <option key={c.value} value={c.value}>
                      {c.label}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  id={`k-${f.id}`}
                  type={f.secret ? "password" : "text"}
                  autoComplete="off"
                  placeholder={f.secret ? "Saved. Paste a new one to replace it" : f.placeholder}
                  value={value}
                  onChange={(e) => set(e.target.value)}
                />
              )}
              {f.help && <span className="hint">{f.help}</span>}
            </div>
          );
        })}
        {option?.check && (
          <KeyTest test={() => api.testKey("", "", keys, { clientId: client.id, connectionId: conn.id })} resetOn={JSON.stringify(keys)} />
        )}
        {keyExpiryWarning(conn) && !Object.values(keys).some((v) => v.trim()) && <div className="notice warn small">{keyExpiryWarning(conn)}</div>}
        {access && (
          <fieldset className="choice access">
            <legend>What may the AI do?</legend>
            {access.map((a) => (
              <label key={a.id}>
                <input type="checkbox" checked={ticked.has(a.id)} onChange={(e) => toggle(a.id, e.target.checked)} />
                <span>
                  {a.label}
                  {a.note && <span className="hint">{a.note}</span>}
                </span>
              </label>
            ))}
            {ticked.size === 0 && <span className="hint">Tick at least one.</span>}
          </fieldset>
        )}
        {adds && conn.auth === "oauth" && (
          <div className="notice info small">You ticked something new, so you'll sign in to {client.name}'s account again after saving, to allow it.</div>
        )}
        {conn.oauthApp && <p className="muted small">Signs in through {app ?? (conn.oauthApp.includes(":") ? "your own app" : "Ringkeeper Connect's app")}.</p>}
        {error && (
          <div className="notice bad" role="alert">
            {error}
          </div>
        )}
        <div className="modal-actions">
          <button type="button" onClick={props.onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={busy || !name.trim() || (!!access && ticked.size === 0)}>
            Save
          </button>
        </div>
      </form>
    </Modal>
  );
}

function ConnectionDialog(props: {
  client: ClientView;
  conn?: ConnectionView;
  onClose: () => void;
  run: Run;
}) {
  const { client, conn } = props;
  const [name, setName] = useState(conn?.name ?? "");
  const [kind, setKind] = useState<"local" | "remote">(conn?.kind ?? "remote");
  const [url, setUrl] = useState(conn?.kind === "remote" ? conn.url : "");
  const [command, setCommand] = useState(conn?.kind === "local" ? conn.command : "");
  const [args, setArgs] = useState(conn?.kind === "local" ? conn.args.join("\n") : "");
  const [rows, setRows] = useState<FieldRow[]>(
    conn?.fields.map((f) => ({ name: f.name, value: f.value ?? "", secret: f.secret, saved: f.secret && f.isSet, chosen: true })) ?? [],
  );

  const saved = conn?.kind === "remote" ? conn : undefined;
  const [signInId, setSignInId] = useState(saved?.signInId ?? "");
  const [signInSecret, setSignInSecret] = useState("");
  const [forgetSecret, setForgetSecret] = useState(false);
  const secretSaved = secretStillSaved({ url, signInId, forgetSecret }, conn);
  const ownApps = ownAppsService(url);

  const update = (i: number, patch: Partial<FieldRow>) => setRows((r) => r.map((row, j) => (j === i ? { ...row, ...patch } : row)));

  async function save() {
    const input = connectionInput({ kind, name, url, command, args, rows, signInId, signInSecret, forgetSecret }, conn);
    const done = await props.run(conn ? api.updateConnection(client.id, conn.id, input) : api.addConnection(client.id, input));
    if (done) props.onClose();
  }

  return (
    <Modal title={conn ? `Edit ${conn.name} for ${client.name}` : `Add a tool for ${client.name}`} onClose={props.onClose} wide>
      {conn?.copiedFrom && (
        <div className="notice warn small">
          Copied from {conn.copiedFrom}. Check that the address and settings are {client.name}'s, and add {client.name}'s keys. Saving makes it
          available to AI apps.
        </div>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <label className="field">
          <span>Name</span>
          <input autoFocus value={name} placeholder="e.g. n8n" onChange={(e) => setName(e.target.value)} />
        </label>

        <fieldset className="choice">
          <legend>How do you connect to it?</legend>
          <label>
            <input type="radio" checked={kind === "remote"} onChange={() => setKind("remote")} /> With a web address the service gave you
          </label>
          <label>
            <input type="radio" checked={kind === "local"} onChange={() => setKind("local")} /> With a program on this computer (advanced)
          </label>
        </fieldset>

        {kind === "remote" ? (
          <label className="field">
            <span>Web address</span>
            <input value={url} placeholder="https://…" onChange={(e) => setUrl(e.target.value)} />
          </label>
        ) : (
          <>
            <label className="field">
              <span>Program</span>
              <input value={command} placeholder="e.g. npx" onChange={(e) => setCommand(e.target.value)} />
            </label>
            <label className="field">
              <span>Program options, one per line</span>
              <textarea rows={3} value={args} onChange={(e) => setArgs(e.target.value)} />
            </label>
          </>
        )}

        <div className="fields-head">
          <span>{kind === "remote" ? "Keys and other settings sent with each request" : "Keys and other settings"}</span>
          <button type="button" className="link" onClick={() => setRows((r) => [...r, { name: "", value: "", secret: true, saved: false, chosen: false }])}>
            + Add
          </button>
        </div>
        {rows.length === 0 && (
          <p className="muted small">
            {kind === "remote"
              ? `If the service gave you a key, add it here using ${client.name}'s own account. If it wants a sign-in instead, leave this empty: Sign in shows next to the tool once it's added.`
              : `Most services need at least one key. Add it here using ${client.name}'s own account.`}
          </p>
        )}
        {rows.map((row, i) => (
          <div className="field-row" key={i}>
            <input
              className="field-name"
              placeholder={kind === "remote" ? "e.g. Authorization" : "e.g. N8N_API_KEY"}
              value={row.name}
              onChange={(e) => update(i, { name: e.target.value, ...(row.chosen ? {} : { secret: e.target.value === "" || looksSecret(e.target.value) }) })}
            />
            <input
              className="field-value"
              type={row.secret ? "password" : "text"}
              placeholder={row.saved ? "Saved. Type to replace" : "Value"}
              value={row.value}
              onChange={(e) => update(i, { value: e.target.value })}
            />
            <label className="secret-toggle" title="Keys are stored encrypted and never shown again">
              <input type="checkbox" checked={row.secret} onChange={(e) => update(i, { secret: e.target.checked, chosen: true })} /> Keep secret
            </label>
            <button type="button" className="link danger-text" onClick={() => setRows((r) => r.filter((_, j) => j !== i))}>
              Remove
            </button>
          </div>
        ))}

        {kind === "remote" && !saved?.oauthApp && (
          <details className="own-app-steps" open={!!saved?.signInId}>
            <summary>The service gave me a client ID</summary>
            {ownApps ? (
              <p className="small">{useOwnAppsInstead(ownApps)}</p>
            ) : (
              <>
                <p className="muted small">
                  Only for a service that lets in just the apps it already knows. Ask the service for a client ID, and give it this return address:
                </p>
                <p className="small">
                  <Copyable text={SIGN_IN_RETURN_PAGE} />
                </p>
                <label className="field">
                  <span>Client ID</span>
                  <input value={signInId} autoComplete="off" spellCheck={false} onChange={(e) => setSignInId(e.target.value)} />
                </label>
                <label className="field">
                  <span>Client secret (only if the service gave you one)</span>
                  <input
                    type="password"
                    autoComplete="off"
                    value={signInSecret}
                    placeholder={secretSaved ? "Saved. Type to replace" : ""}
                    onChange={(e) => setSignInSecret(e.target.value)}
                  />
                </label>
                {secretSaved && !signInSecret && (
                  <button type="button" className="link small left" onClick={() => setForgetSecret(true)}>
                    Remove the saved secret
                  </button>
                )}
                <p className="muted small">Then sign in with {client.name}'s account. A new client ID or web address needs a new sign-in.</p>
              </>
            )}
          </details>
        )}

        <div className="modal-actions">
          <button type="button" onClick={props.onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={!name.trim()}>
            {conn ? "Save" : "Add tool"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function CopyDialog(props: {
  from: ClientView;
  conn: ConnectionView;
  clients: ClientView[];
  onClose: () => void;
  run: Run;
}) {
  const targets = useMemo(() => props.clients.filter((c) => c.id !== props.from.id), [props.clients, props.from.id]);
  const [toId, setToId] = useState(targets[0]?.id ?? "");
  const secretFields = props.conn.fields.filter((f) => f.secret);
  const [keys, setKeys] = useState<Record<string, string>>({});
  const to = targets.find((c) => c.id === toId);

  return (
    <Modal title={`Copy ${props.conn.name} to another client`} onClose={props.onClose}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const done = await props.run(api.cloneConnection(props.from.id, props.conn.id, toId, keys));
          if (done) props.onClose();
        }}
      >
        <label className="field">
          <span>Copy to</span>
          <select value={toId} onChange={(e) => setToId(e.target.value)}>
            {targets.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        {props.conn.kind === "remote" && props.conn.auth === "oauth" && (
          <p className="small">
            The sign-in isn't copied: sign in with {to?.name ?? "the other client"}'s own account afterwards.
            {props.conn.signInId ? ` The client ID is copied${props.conn.signInSecretSet ? ", its secret isn't: add it with Edit" : ""}.` : ""}
          </p>
        )}
        {secretFields.length > 0 && (
          <>
            <p className="small">
              Settings are copied. Keys are not: {to?.name ?? "the other client"} needs its own. You can also add them later.
            </p>
            {secretFields.map((f) => (
              <label className="field" key={f.name}>
                <span>
                  {to?.name ?? "New"}'s {f.name}
                </span>
                <input type="password" value={keys[f.name] ?? ""} onChange={(e) => setKeys((k) => ({ ...k, [f.name]: e.target.value }))} />
              </label>
            ))}
          </>
        )}
        <div className="modal-actions">
          <button type="button" onClick={props.onClose}>
            Cancel
          </button>
          <button type="submit" className="primary" disabled={!toId}>
            Copy to {to?.name ?? "client"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
