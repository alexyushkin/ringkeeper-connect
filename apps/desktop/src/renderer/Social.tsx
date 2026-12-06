// Social's accounts for one client: Sign in with Facebook (its Pages and their Instagram
// accounts), Sign in with Threads, and Bluesky with an app password. Opened right after Social
// is added, and from its row later.
import { useEffect, useState } from "react";
import type { ClientView, Result, SocialSummary } from "../shared/api";
import { OwnApps } from "./OwnApps";

type Run = <T>(p: Promise<Result<T>>) => Promise<{ value: T } | null>;
const api = () => window.ringkeeper;

function Overlay(props: { children: React.ReactNode; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && props.onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [props]);
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div className="modal wide" role="dialog" aria-modal="true">
        {props.children}
      </div>
    </div>
  );
}

const day = (ms: number) => new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });

export function SocialAccounts(props: { client: ClientView; connectionId: string; name: string; run: Run; onClose: () => void }) {
  const { client, connectionId } = props;
  const [summary, setSummary] = useState<SocialSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [waiting, setWaiting] = useState<"facebook" | "threads" | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [appId, setAppId] = useState<string | undefined>(undefined);
  const [settingUpApp, setSettingUpApp] = useState(false);
  const [handle, setHandle] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);

  async function load() {
    const r = await api().socialAccounts(client.id, connectionId);
    if (r.ok) setSummary(r.value);
    else setError(r.error);
  }

  useEffect(() => {
    void load();
    return api().onSignInLink(setLink);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function act(p: Promise<Result<SocialSummary>>) {
    setError(null);
    setBusy(true);
    const r = await p;
    setBusy(false);
    setWaiting(null);
    setLink(null);
    if (r.ok) setSummary(r.value);
    else setError(r.error);
    return r.ok;
  }

  async function signIn(platform: "facebook" | "threads") {
    setWaiting(platform);
    await act(api().socialSignIn(client.id, connectionId, platform, appId));
  }

  async function addBluesky() {
    if (await act(api().socialSetBluesky(client.id, connectionId, handle, password))) {
      setHandle("");
      setPassword("");
    }
  }

  function close() {
    if (waiting) void api().cancelSignIn();
    props.onClose();
  }

  if (settingUpApp) {
    return (
      <Overlay onClose={close}>
        <OwnApps
          run={props.run}
          vendor="meta"
          doneLabel="Back"
          onDone={() => {
            setSettingUpApp(false);
            void load();
          }}
        />
      </Overlay>
    );
  }

  const apps = summary?.metaApps ?? [];
  const chosen = apps.find((a) => a.id === appId) ?? apps[0];
  const threadsApps = apps.filter((a) => a.threads);
  const fb = summary?.facebook;
  const th = summary?.threads;
  const bs = summary?.bluesky;

  return (
    <Overlay onClose={close}>
      <h2>
        {props.name} for {client.name}: accounts
      </h2>
      <p className="muted small">
        Connect {client.name}'s own social accounts. The AI only sees them while {client.name} is the client you're working on.
      </p>

      {waiting ? (
        <div className="notice info">
          <p>
            Your browser opened {waiting === "facebook" ? "Facebook" : "Threads"}. Sign in with the profile that manages <strong>{client.name}'s</strong>{" "}
            {waiting === "facebook" ? "Pages" : "Threads profile"}
            {waiting === "facebook" ? ", choose their Pages when Facebook asks, and allow access." : ", and allow access."} Then come back here.
          </p>
          {link && (
            <div className="copy-row">
              <input readOnly value={link} onFocus={(e) => e.currentTarget.select()} />
              <button type="button" onClick={() => void navigator.clipboard.writeText(link).catch(() => {})}>
                Copy link
              </button>
            </div>
          )}
          <p className="muted small waiting">Waiting for you to finish signing in…</p>
          <button type="button" onClick={() => void api().cancelSignIn()}>
            Cancel
          </button>
        </div>
      ) : null}

      {error && (
        <div className="notice bad" role="alert">
          {error}
        </div>
      )}

      {!summary ? (
        <p className="muted">Loading…</p>
      ) : (
        <>
          {apps.length > 1 && (
            <label className="field">
              <span>Sign in to Facebook and Threads through</span>
              <select value={chosen?.id} onChange={(e) => setAppId(e.target.value)}>
                {apps.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </label>
          )}

          <section className="social-account">
            <h3>Facebook and Instagram</h3>
            {fb ? (
              <>
                {fb.needsSignIn && <div className="notice warn small">Facebook stopped accepting this sign-in. Sign in again to keep using these Pages.</div>}
                <ul className="plain">
                  {fb.pages.map((p) => (
                    <li key={p.id}>
                      {p.name}
                      {p.instagram ? <span className="muted"> · Instagram {p.instagram}</span> : null}
                    </li>
                  ))}
                </ul>
                {fb.signedInAs && <p className="muted small">Signed in as {fb.signedInAs}.</p>}
                <div className="row-actions">
                  <button type="button" className={fb.needsSignIn ? "primary" : ""} disabled={busy || !apps.length} onClick={() => void signIn("facebook")}>
                    Sign in again
                  </button>
                  <button type="button" disabled={busy} onClick={() => void act(api().socialRemove(client.id, connectionId, "facebook"))}>
                    Disconnect
                  </button>
                </div>
              </>
            ) : (
              <>
                <p className="muted small">
                  {client.name}'s Facebook Pages, and the Instagram business accounts linked to them. When Facebook asks which Pages to share, pick {client.name}'s.
                </p>
                <button type="button" className="primary" disabled={busy || !apps.length} onClick={() => void signIn("facebook")}>
                  Sign in with Facebook
                </button>
              </>
            )}
            {!apps.length && (
              <div className="notice info small">
                Facebook, Instagram and Threads sign in through a Meta app of your own. It's free, takes about 15 minutes, and the steps are there.{" "}
                <button type="button" className="link small" onClick={() => setSettingUpApp(true)}>
                  Set up your Meta app
                </button>
              </div>
            )}
          </section>

          <section className="social-account">
            <h3>Threads</h3>
            {th ? (
              <>
                {th.needsSignIn && <div className="notice warn small">Threads stopped accepting this sign-in. Sign in again to keep using it.</div>}
                <p>
                  @{th.username}
                  {th.expiresAt && !th.needsSignIn ? <span className="muted small"> · renewed automatically (next by {day(th.expiresAt)})</span> : null}
                </p>
                <div className="row-actions">
                  <button type="button" className={th.needsSignIn ? "primary" : ""} disabled={busy || !threadsApps.length} onClick={() => void signIn("threads")}>
                    Sign in again
                  </button>
                  <button type="button" disabled={busy} onClick={() => void act(api().socialRemove(client.id, connectionId, "threads"))}>
                    Disconnect
                  </button>
                </div>
              </>
            ) : (
              <>
                <p className="muted small">{client.name}'s Threads profile. Their profile must be added as a Threads tester on your Meta app until Meta approves it.</p>
                <button type="button" disabled={busy || !threadsApps.length} onClick={() => void signIn("threads")}>
                  Sign in with Threads
                </button>
                {apps.length > 0 && !threadsApps.length && (
                  <div className="notice info small">
                    Threads needs the Threads app ID and secret of your Meta app.{" "}
                    <button type="button" className="link small" onClick={() => setSettingUpApp(true)}>
                      Add them to your Meta app
                    </button>
                  </div>
                )}
              </>
            )}
          </section>

          <section className="social-account">
            <h3>Bluesky</h3>
            {bs ? (
              <>
                <p>@{bs.handle}</p>
                <div className="row-actions">
                  <button type="button" disabled={busy} onClick={() => void act(api().socialRemove(client.id, connectionId, "bluesky"))}>
                    Disconnect
                  </button>
                </div>
              </>
            ) : (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void addBluesky();
                }}
              >
                <label className="field">
                  <span>Handle</span>
                  <input value={handle} placeholder="acme.bsky.social" autoComplete="off" onChange={(e) => setHandle(e.target.value)} />
                </label>
                <label className="field">
                  <span>App password</span>
                  <input type="password" value={password} placeholder="abcd-efgh-ijkl-mnop" autoComplete="off" onChange={(e) => setPassword(e.target.value)} />
                  <span className="hint">
                    Not the account's own password. In Bluesky, open Settings &gt; Privacy and security &gt; App passwords, and add one called Ringkeeper.
                  </span>
                </label>
                <button type="submit" disabled={busy || !handle.trim() || !password.trim()}>
                  Connect Bluesky
                </button>
              </form>
            )}
          </section>
        </>
      )}

      <div className="modal-actions">
        <button className="primary" onClick={close}>
          Done
        </button>
      </div>
    </Overlay>
  );
}
