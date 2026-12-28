import { useEffect, useState } from "react";
import {
  ASANA_MY_APPS,
  ENTRA_APP_REGISTRATIONS,
  GOOGLE_AGENT_APIS,
  GOOGLE_APIS,
  GOOGLE_CONSOLE,
  HUBSPOT_MCP_DOCS,
  META_APPS,
  META_RETURN_PAGE,
  MICROSOFT_RETURN_ADDRESS,
  VENDOR_LABEL,
  type OwnAppView,
  type Result,
} from "../shared/api";

type Run = <T>(p: Promise<Result<T>>) => Promise<{ value: T } | null>;
type Vendor = OwnAppView["vendor"];
const api = () => window.ringkeeper;

const LABEL: Record<Vendor, string> = VENDOR_LABEL;
/** HubSpot and Asana: apps for their own MCP servers, which sign in through the https page and aren't checked before the first sign-in. */
const mcpVendor = (v: Vendor) => v === "hubspot" || v === "asana";
/** What every Microsoft sign-in asks for, before what's ticked. */
const MICROSOFT_ALWAYS = ["openid", "profile", "email", "offline_access", "User.Read"];

/**
 * "Your own apps": an app in the agency's own Google Cloud project, Microsoft Entra
 * directory or Meta for Developers account, which Google, Microsoft 365 and Meta Ads tools
 * sign in through (instead of Ringkeeper Connect's; Meta Ads always needs one). With a vendor, only that one's apps (from "Add a tool").
 * The body of a dialog; the caller puts it in one.
 */
export function OwnApps(props: { run: Run; onDone: () => void; doneLabel?: string; vendor?: Vendor }) {
  const [apps, setApps] = useState<OwnAppView[] | null>(null);
  const [editing, setEditing] = useState<{ vendor: Vendor; app?: OwnAppView } | null>(null);
  const [scopes, setScopes] = useState<Record<Vendor, string[]>>({ google: [], microsoft: [], meta: [], hubspot: [], asana: [] });
  // Social's Threads permissions: added in the Meta app's Threads use case.
  const [threadsScopes, setThreadsScopes] = useState<string[]>([]);
  // Shown here, where the user is looking.
  const [error, setError] = useState<string | null>(null);
  const vendors: Vendor[] = props.vendor ? [props.vendor] : ["google", "microsoft", "meta", "hubspot", "asana"];

  async function reload() {
    const r = await api().listOwnApps();
    if (r.ok) setApps(r.value);
    else setError(r.error);
  }

  useEffect(() => {
    void reload();
    // The permissions the setup steps list: those of the Google and Microsoft account tools.
    void api()
      .catalogServices()
      .then((r) => {
        if (!r.ok) return;
        const of = (id: string) => (r.value.find((s) => s.id === id)?.options[0]?.access ?? []).flatMap((a) => a.scope.split(/\s+/));
        // Connect's own Google tools, and Google's own (Gmail, Drive…: services named google_…).
        const google = [...of("google"), ...r.value.filter((s) => s.id.startsWith("google_")).flatMap((s) => of(s.id))];
        const microsoft = of("microsoft");
        // Meta Ads' sign-in and Social's: their fixed permissions and each tick box's (Threads' go in its own use case).
        const signin = r.value.find((s) => s.id === "meta_ads")?.options.find((o) => o.app === "meta");
        const social = r.value.find((s) => s.id === "social")?.options[0];
        const all = [...new Set([signin?.scope ?? "", ...(signin?.access ?? []).map((a) => a.scope), social?.scope ?? "", ...(social?.access ?? []).map((a) => a.scope)].flatMap((x) => x.split(/\s+/)).filter(Boolean))];
        const meta = all.filter((s) => !s.startsWith("threads_"));
        setThreadsScopes(all.filter((s) => s.startsWith("threads_")));
        setScopes({
          google: google.length ? ["openid", "https://www.googleapis.com/auth/userinfo.email", ...new Set(google)] : [],
          microsoft: microsoft.length ? [...new Set([...MICROSOFT_ALWAYS, ...microsoft])] : [],
          meta,
          hubspot: [],
          asana: [],
        });
      });
  }, []);

  async function remove(app: OwnAppView) {
    setError(null);
    const r = await api().removeOwnApp(app.id);
    if (!r.ok) setError(r.error);
    await reload();
  }

  if (editing) {
    return (
      <AppForm
        vendor={editing.vendor}
        app={editing.app}
        scopes={scopes[editing.vendor]}
        threadsScopes={threadsScopes}
        run={props.run}
        onDone={() => {
          setEditing(null);
          void reload();
        }}
      />
    );
  }

  return (
    <>
      <h2>{props.vendor ? `Your own ${LABEL[props.vendor]} apps` : "Your own apps"}</h2>
      {vendors.includes("google") && (
        <p className="muted small">
          Google account tools sign in through a Google app of your own, in your Google Cloud project (or a client's). Ringkeeper Connect has no Google app of its own, so your
          clients' mail and files only go through an app you control.
        </p>
      )}
      {vendors.includes("microsoft") && (
        <p className="muted small">
          Microsoft 365 tools sign in through a Microsoft app of your own, in your Microsoft Entra directory (or a client's). Ringkeeper Connect has no Microsoft app of its
          own, so your clients' mail and files only go through an app you control.
        </p>
      )}
      {vendors.includes("meta") && (
        <p className="muted small">
          Meta Ads and Social (Facebook Pages, Instagram and Threads) sign in through a Meta app of your own. One app works for all your clients: each client's sign-in
          only shares the Pages and profiles you pick for them.
        </p>
      )}
      {props.vendor && mcpVendor(props.vendor) ? (
        <p className="muted small">
          {LABEL[props.vendor]} signs in through an app of your own: its server only lets in apps made in its developer console. One app works for all your
          clients' accounts.
        </p>
      ) : (
        !props.vendor && (
          <p className="muted small">
            HubSpot and Asana sign in through an app of your own too: their servers only let in apps made in their developer consoles. One app works for all
            your clients' accounts.
          </p>
        )
      )}
      {error && (
        <div className="notice bad" role="alert">
          {error}
        </div>
      )}
      {!apps ? (
        <p className="muted">Loading…</p>
      ) : (
        vendors.map((vendor) => {
          const theirs = apps.filter((a) => a.vendor === vendor);
          return (
            <section key={vendor} className="own-apps-group">
              {!props.vendor && <h3>{LABEL[vendor]}</h3>}
              {theirs.length === 0 ? (
                <p className="muted small">None yet.</p>
              ) : (
                <ul className="own-apps">
                  {theirs.map((a) => (
                    <li key={a.id}>
                      <div>
                        <strong>{a.name}</strong>
                        <div className="hint">
                          {a.clientId}
                          {a.tenant && a.tenant !== "common" ? ` (directory ${a.tenant})` : ""}
                        </div>
                        {a.vendor === "google" && (
                          <div className="hint">{a.agent ? "Made for AI tools: Google's own tools can sign in through it" : "Not made for AI tools: Google's own tools (Gmail, Drive…) can't sign in through it"}</div>
                        )}
                        <div className="hint">{a.usedBy.length ? `Used by ${a.usedBy.join(", ")}` : "Not used by any tool yet"}</div>
                      </div>
                      <div className="own-app-actions">
                        <button type="button" onClick={() => setEditing({ vendor, app: a })}>
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => void remove(a)}
                          disabled={a.usedBy.length > 0}
                          title={a.usedBy.length ? "Remove the tools that use it first" : undefined}
                        >
                          Remove
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
              <button type="button" className="link small left" onClick={() => setEditing({ vendor })}>
                + Add a {LABEL[vendor]} app
              </button>
            </section>
          );
        })
      )}
      <div className="modal-actions">
        <button type="button" className="primary" onClick={props.onDone}>
          {props.doneLabel ?? "Done"}
        </button>
      </div>
    </>
  );
}

function AppForm(props: { vendor: Vendor; app?: OwnAppView; scopes: string[]; threadsScopes: string[]; run: Run; onDone: () => void }) {
  const editing = props.app;
  const microsoft = props.vendor === "microsoft";
  const meta = props.vendor === "meta";
  const mcp = mcpVendor(props.vendor);
  const label = LABEL[props.vendor];
  const [name, setName] = useState(editing?.name ?? "");
  const [clientId, setClientId] = useState(editing?.clientId ?? "");
  const [secret, setSecret] = useState("");
  const [tenant, setTenant] = useState(editing?.tenant && editing.tenant !== "common" ? editing.tenant : "");
  // Meta only, optional: the Threads side of the same app (Social's Threads).
  const [threadsId, setThreadsId] = useState(editing?.threadsAppId ?? "");
  const [threadsSecret, setThreadsSecret] = useState("");
  const google = props.vendor === "google";
  const [agent, setAgent] = useState(editing ? !!editing.agent : true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inUse = !!editing?.usedBy.length;
  const needsSecret = !microsoft && !editing;

  async function save() {
    setBusy(true);
    setError(null);
    const input = microsoft
      ? { vendor: props.vendor, name, clientId, tenant }
      : { vendor: props.vendor, name, clientId, clientSecret: secret, ...(meta ? { threadsAppId: threadsId, threadsAppSecret: threadsSecret } : {}), ...(google ? { agent } : {}) };
    const r = editing ? await api().updateOwnApp(editing.id, input) : await api().addOwnApp(input);
    setBusy(false);
    if (r.ok) props.onDone();
    else setError(r.error);
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <h2>{editing ? `Edit ${editing.name}` : `Add your own ${label} app`}</h2>
      {!editing &&
        (microsoft ? (
          <MicrosoftSteps scopes={props.scopes} run={props.run} />
        ) : props.vendor === "hubspot" ? (
          <HubSpotSteps run={props.run} />
        ) : props.vendor === "asana" ? (
          <AsanaSteps run={props.run} />
        ) : meta ? (
          <MetaSteps scopes={props.scopes} threadsScopes={props.threadsScopes} run={props.run} />
        ) : (
          <GoogleSteps scopes={props.scopes} run={props.run} />
        ))}
      <label className="field">
        <span>Name in Ringkeeper Connect</span>
        <input value={name} placeholder={`e.g. Our agency's ${label} app`} onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="field">
        <span>{microsoft ? "Application (client) ID" : meta ? "App ID" : "Client ID"}</span>
        <input
          value={clientId}
          autoComplete="off"
          placeholder={microsoft || props.vendor === "hubspot" ? "1a2b3c4d-…" : meta || props.vendor === "asana" ? "1234567890123456" : "…apps.googleusercontent.com"}
          disabled={inUse}
          onChange={(e) => setClientId(e.target.value)}
        />
        {inUse && <span className="hint">Tools sign in through this app, so it can't change. Add a new one as another app.</span>}
      </label>
      {microsoft ? (
        <label className="field">
          <span>Directory (tenant) ID (optional)</span>
          <input value={tenant} autoComplete="off" placeholder="Empty: any account" disabled={inUse} onChange={(e) => setTenant(e.target.value)} />
          <span className="hint">
            Leave it empty if the app takes accounts from any organization. If it only takes one organization's accounts, paste the Directory (tenant) ID from its Overview page.
            Ringkeeper Connect checks the app with Microsoft before saving.
          </span>
        </label>
      ) : (
        <label className="field">
          <span>{meta ? "App secret" : "Client secret"}</span>
          <input type="password" value={secret} autoComplete="off" placeholder={editing ? "Leave empty to keep the saved one" : ""} onChange={(e) => setSecret(e.target.value)} />
          <span className="hint">
            Kept encrypted on this computer.{" "}
            {mcp ? `${label} has no way to check them before a sign-in: the first sign-in does.` : `Ringkeeper Connect checks both with ${label} before saving.`}
          </span>
        </label>
      )}
      {google && (
        <fieldset className="choice access">
          <legend>Made for AI tools?</legend>
          <label>
            <input type="checkbox" checked={agent} onChange={(e) => setAgent(e.target.checked)} />
            <span>
              "Use this client for an AI-powered agent" was ticked when this client was created
              <span className="hint">
                Google's own tools (Gmail, Drive, Calendar, Docs, Sheets, Slides, Chat, Tasks) only accept a client made that way. Google can't change an existing client: create a
                new one with it ticked.
              </span>
            </span>
          </label>
        </fieldset>
      )}
      {meta && (
        <fieldset className="choice fields">
          <legend>Threads (optional, for Social)</legend>
          <label className="field">
            <span>Threads app ID</span>
            <input value={threadsId} autoComplete="off" placeholder="Shown in the Threads use case's settings" onChange={(e) => setThreadsId(e.target.value)} />
          </label>
          <label className="field">
            <span>Threads app secret</span>
            <input
              type="password"
              value={threadsSecret}
              autoComplete="off"
              placeholder={editing?.threadsAppId ? "Leave empty to keep the saved one" : ""}
              onChange={(e) => setThreadsSecret(e.target.value)}
            />
            <span className="hint">Different from the App ID and secret above. Kept encrypted on this computer. Leave both empty if you don't use Threads.</span>
          </label>
        </fieldset>
      )}
      {error && (
        <div className="notice bad" role="alert">
          {error}
        </div>
      )}
      <div className="modal-actions">
        <button type="button" onClick={props.onDone}>
          Back
        </button>
        <button type="submit" className="primary" disabled={busy || !name.trim() || !clientId.trim() || (needsSecret && !secret.trim())}>
          {busy ? (mcp ? "Saving…" : `Checking with ${label}…`) : "Save"}
        </button>
      </div>
    </form>
  );
}

function Scopes(props: { scopes: string[] }) {
  return (
    <>
      <pre className="scopes">{props.scopes.join("\n")}</pre>
      <button type="button" className="link small left" onClick={() => void navigator.clipboard.writeText(props.scopes.join("\n"))}>
        Copy them
      </button>
    </>
  );
}

export function Copyable(props: { text: string }) {
  return (
    <>
      <code>{props.text}</code>{" "}
      <button type="button" className="link inline" onClick={() => void navigator.clipboard.writeText(props.text)}>
        Copy
      </button>
    </>
  );
}

/** How to create a Google app in a Google Cloud project (Ringkeeper's steps), and what to expect of it. */
function GoogleSteps(props: { scopes: string[]; run: Run }) {
  const open = (path: string) => void props.run(api().openLink(`${GOOGLE_CONSOLE}${path}`));
  const Link = (p: { path: string; children: React.ReactNode }) => (
    <button type="button" className="link inline" onClick={() => open(p.path)}>
      {p.children} ↗
    </button>
  );
  return (
    <details className="own-app-steps">
      <summary>How to create one (about 10 minutes, free)</summary>
      <ol className="steps">
        <li>
          Open the <Link path="/projectcreate">Google Cloud console</Link> signed in with your own Google account, and create a project (any name). No billing is needed.
        </li>
        <li>
          Turn on these APIs (each opens its page: click Enable):{" "}
          {GOOGLE_APIS.map(([label, id], i) => (
            <span key={id}>
              {i ? ", " : ""}
              <Link path={`/apis/library/${id}`}>{label}</Link>
            </span>
          ))}
          .
        </li>
        <li>
          For Google's own tools (Gmail, Drive and the rest, signed in through this app), also turn on:{" "}
          {GOOGLE_AGENT_APIS.map(([label, id], i) => (
            <span key={id}>
              {i ? ", " : ""}
              <Link path={`/apis/library/${id}`}>{label}</Link>
            </span>
          ))}
          .
        </li>
        <li>
          Open <Link path="/auth/branding">Branding</Link> and click Get started: an app name (your agency's) and your email as support email. Audience:{" "}
          <strong>Internal</strong> when the accounts you'll connect are all in one company's Google Workspace (make the project while signed in to that Workspace), or{" "}
          <strong>External</strong> for personal Gmail accounts. Then your email as contact, agree, Create.
        </li>
        <li>
          External only: open <Link path="/auth/audience">Audience</Link>, leave the app in Testing (don't publish it), and add each Gmail account you'll connect under Test
          users.
        </li>
        <li>
          Open <Link path="/auth/scopes">Data access</Link>, Add or remove scopes, paste these into "Manually add scopes", Add to table, Update, Save:
          <Scopes scopes={props.scopes} />
        </li>
        <li>
          Open <Link path="/auth/clients">Clients</Link>, Create client: Application type <strong>Desktop app</strong>, any name, and tick{" "}
          <strong>Use this client for an AI-powered agent</strong> (Google's own tools need it, and it can't be ticked later). Create. Copy the Client ID and the Client secret.
        </li>
        <li>Paste both below.</li>
      </ol>
      <div className="notice info small">
        Internal: accounts in that Workspace sign in with no warning and stay signed in. External: each account sees "Google hasn't verified this app" (click Continue: it's
        your own app), and Google signs it out every 7 days, so Ringkeeper Connect asks you to sign in again.
      </div>
    </details>
  );
}

/** How to register a Microsoft app in an Entra directory, and what to expect of it. */
function MicrosoftSteps(props: { scopes: string[]; run: Run }) {
  return (
    <details className="own-app-steps">
      <summary>How to create one (about 5 minutes, free)</summary>
      <ol className="steps">
        <li>
          Open{" "}
          <button type="button" className="link inline" onClick={() => void props.run(api().openLink(ENTRA_APP_REGISTRATIONS))}>
            App registrations ↗
          </button>{" "}
          in the Microsoft Entra admin center, signed in with your work Microsoft account, and click New registration. Name: your agency's.
        </li>
        <li>
          Supported account types: the one that takes accounts in <strong>any organization's directory and personal Microsoft accounts</strong>, so each client's account can sign
          in through this one app. (An app for one client's organization only: choose that organization's directory, and paste its Directory (tenant) ID below.)
        </li>
        <li>
          Redirect URI: platform <strong>Public client/native (mobile &amp; desktop)</strong>, address <Copyable text={MICROSOFT_RETURN_ADDRESS} />. Register. (If it won't take
          that address, open Manifest and add <code>{`{ "url": "${MICROSOFT_RETURN_ADDRESS}", "type": "InstalledClient" }`}</code> to replyUrlsWithType, then Save.)
        </li>
        <li>
          Open API permissions, Add a permission, Microsoft Graph, Delegated permissions, and add these. Don't click "Grant admin consent" unless all the accounts are in your own
          organization:
          <Scopes scopes={props.scopes} />
        </li>
        <li>No client secret is needed: this app runs on your computer. Copy the Application (client) ID from the Overview page and paste it below.</li>
      </ol>
      <div className="notice info small">
        A client's IT admin may have to approve your app once before their accounts can sign in (Microsoft says "Need admin approval"). Personal Microsoft accounts sign in
        straight away.
      </div>
    </details>
  );
}

/** How to make a HubSpot MCP connector (HubSpot's app for its MCP server), and what to expect of it. */
function HubSpotSteps(props: { run: Run }) {
  return (
    <details className="own-app-steps">
      <summary>How to create one (about 5 minutes, free)</summary>
      <ol className="steps">
        <li>
          Sign in to HubSpot with your own account (a free developer account works) and open <strong>Development</strong>, then{" "}
          <strong>MCP Connectors</strong>. HubSpot's steps:{" "}
          <button type="button" className="link inline" onClick={() => void props.run(api().openLink(HUBSPOT_MCP_DOCS))}>
            Integrate with the HubSpot MCP server ↗
          </button>
        </li>
        <li>
          Click Create MCP connector. Name it after your agency. As its Redirect URL, paste <Copyable text={META_RETURN_PAGE} />. That page hands the sign-in
          straight back to this computer and keeps nothing.
        </li>
        <li>Create it, then copy the Client ID and the Client secret from its details page and paste both below.</li>
      </ol>
      <div className="notice info small">
        Each client's HubSpot admin has to connect first, before other users of that account can. HubSpot works out what the AI may do from the user who signs in.
      </div>
    </details>
  );
}

/** How to make an Asana MCP app, and what to expect of it. */
function AsanaSteps(props: { run: Run }) {
  return (
    <details className="own-app-steps">
      <summary>How to create one (about 5 minutes, free)</summary>
      <ol className="steps">
        <li>
          Open{" "}
          <button type="button" className="link inline" onClick={() => void props.run(api().openLink(ASANA_MY_APPS))}>
            My apps in Asana's developer console ↗
          </button>{" "}
          signed in with your own Asana account, and click Create new app. Name it after your agency and choose the app type <strong>MCP app</strong>.
        </li>
        <li>
          Open OAuth and add <Copyable text={META_RETURN_PAGE} /> as a redirect URL. That page hands the sign-in straight back to this computer and keeps nothing.
        </li>
        <li>
          Open Manage distribution and choose <strong>Any workspace</strong>, so your clients' workspaces can use it (with none chosen, nobody can sign in).
        </li>
        <li>Back on OAuth, copy the Client ID and the Client secret, and paste both below.</li>
      </ol>
      <div className="notice info small">An Enterprise workspace's admin can block apps they don't know: if a client sees "ask your admin", their admin has to allow yours.</div>
    </details>
  );
}

/** How to make a Meta app for Meta Ads and Social (as Ringkeeper's), and what to expect of it. */
function MetaSteps(props: { scopes: string[]; threadsScopes: string[]; run: Run }) {
  return (
    <details className="own-app-steps">
      <summary>How to create one (about 15 minutes, free)</summary>
      <ol className="steps">
        <li>
          Open{" "}
          <button type="button" className="link inline" onClick={() => void props.run(api().openLink(META_APPS))}>
            My Apps on Meta for Developers ↗
          </button>{" "}
          signed in with your own Facebook account, and click Create app. Name it after your agency.
        </li>
        <li>
          Under Use cases, add the ones you need (they can't be removed later):
          <ul>
            <li>
              For Meta Ads: <strong>Create &amp; manage ads with Marketing API</strong>.
            </li>
            <li>
              For Social: <strong>Manage everything on your Page</strong>, <strong>Manage messaging &amp; content on Instagram</strong> (choose API setup with Facebook
              Login), and <strong>Access the Threads API</strong> if you post to Threads.
            </li>
          </ul>
          In each one, click Customize and add each of these permissions you use (a missing one stops the sign-in with "Invalid Scopes"):
          <Scopes scopes={props.scopes} />
        </li>
        <li>
          Open App settings, then Basic. Type <Copyable text="yushkin.us" /> under App Domains. At the bottom, click Add platform, choose Website, and enter{" "}
          <Copyable text="https://yushkin.us/" /> as Site URL. Save changes.
        </li>
        <li>
          Open Facebook Login for Business, then Settings (add that product first if it isn't there). Paste <Copyable text={META_RETURN_PAGE} /> under Valid OAuth Redirect
          URIs, then Save changes. That page hands the sign-in straight back to this computer and keeps nothing.
        </li>
        <li>Keep yourself under App roles: until Meta reviews the app, only people with a role on it can sign in, to Pages they manage.</li>
        <li>Back in App settings, then Basic: copy the App ID, and the App secret (click Show), and paste both below.</li>
        {props.threadsScopes.length > 0 && (
          <li>
            For Threads: open the Threads use case, Customize, and add these permissions:
            <Scopes scopes={props.threadsScopes} />
            In its Settings, paste <Copyable text={META_RETURN_PAGE} /> as the Redirect Callback URL and save. Under App roles, add each Threads profile you'll sign in
            with as a Threads Tester; its owner accepts in the Threads app (Settings, Account, Website permissions). Then copy the Threads app ID and Threads app secret
            from the use case's settings, and paste them below.
          </li>
        )}
      </ol>
      <div className="notice info small">
        Development mode is enough for Pages and ad accounts you manage yourself. A client's accounts may need Meta's app review for your app first. A Meta Ads
        sign-in lasts about 60 days; Social keeps its Pages connected until Facebook asks for a new sign-in, and renews Threads by itself. Have a System User token for
        Meta Ads? Skip all this: add Meta Ads with "Use an access token".
      </div>
    </details>
  );
}
