// "Switch to Google's official connection": a Google account with Ringkeeper Connect's own tools
// becomes Google's own tools for Gmail, Drive, Calendar, Docs and Sheets, in the same client and
// with the same abilities, then signs in once through a Google app made for AI tools.
import { useEffect, useState } from "react";
import type { ClientView, ConnectionView, OwnAppView, Result } from "../shared/api";

const api = window.ringkeeper;
type Run = <T>(p: Promise<Result<T>>) => Promise<{ value: T } | null>;

function Modal(props: { title: string; children: React.ReactNode; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && props.onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [props]);
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={props.title}>
        <h2>{props.title}</h2>
        {props.children}
      </div>
    </div>
  );
}

const WHAT: Array<[string, string]> = [
  ["mail_", "Gmail"],
  ["drive_", "Google Drive"],
  ["calendar_", "Google Calendar"],
  ["docs_", "Google Docs"],
  ["sheets_", "Google Sheets"],
];

export function GoogleSwitchDialog(props: { client: ClientView; conn: ConnectionView; onClose: () => void; onOwnApps: () => void; run: Run }) {
  const { client, conn } = props;
  const [apps, setApps] = useState<OwnAppView[] | null>(null);
  const [appId, setAppId] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ticked = (conn.fields.find((f) => f.name === "RINGKEEPER_ACCESS")?.value ?? "").split(",");
  const moving = WHAT.filter(([prefix]) => ticked.some((t) => t.startsWith(prefix))).map(([, name]) => name);
  const staying = ticked.some((t) => /^(search_console|analytics|youtube|ads)_/.test(t));

  useEffect(() => {
    void api.listOwnApps().then((r) => {
      if (r.ok) setApps(r.value.filter((a) => a.vendor === "google" && a.agent));
    });
  }, []);
  const chosen = appId ?? apps?.[0]?.id;

  async function go() {
    setBusy(true);
    setError(null);
    const r = await api.switchToGoogleOwn(client.id, conn.id, chosen);
    if (!r.ok) {
      setBusy(false);
      setError(r.error);
      return;
    }
    // One Google page for all of them: the browser opens now.
    const signed = await api.signInTogether(client.id, r.value.connectionIds);
    setBusy(false);
    if (signed.ok) props.onClose();
    else setError(`Switched. The sign-in didn't finish: ${signed.error} Use Sign in on each new tool.`);
  }

  return (
    <Modal title={`Switch ${conn.name} for ${client.name} to Google's official connection`} onClose={props.onClose}>
      <p>
        From February 1, 2027, Google requires AI tools to reach Gmail, Drive, Calendar, Docs and Sheets through Google's own tools. This adds them to {client.name}:{" "}
        <strong>{moving.join(", ")}</strong>, with what the AI may do now. Google's tools are passed through unchanged, and Google asks you here before anything is sent, shared or
        deleted.
      </p>
      <p className="muted small">
        {staying
          ? `${conn.name} keeps Search Console, Analytics, YouTube and Google Ads, which aren't part of this.`
          : `${conn.name} is removed: everything it did moves to Google's own tools.`}{" "}
        Then Google opens in your browser once: choose {client.name}'s account and allow access.
      </p>
      {apps && apps.length === 0 && (
        <div className="notice info">
          Google's own tools only take a Google app of your own made for AI tools: in Google Cloud, create a new client with "Use this client for an AI-powered agent" ticked (an
          existing one can't be changed), and add it under Your own apps.
          <div>
            <button type="button" className="link small left" onClick={props.onOwnApps}>
              Your own apps
            </button>
          </div>
        </div>
      )}
      {apps && apps.length > 1 && (
        <label className="field">
          <span>Sign in through</span>
          <select value={chosen} onChange={(e) => setAppId(e.target.value)}>
            {apps.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {error && (
        <div className="notice bad" role="alert">
          {error}
        </div>
      )}
      <div className="modal-actions">
        <button type="button" onClick={props.onClose}>
          Cancel
        </button>
        <button type="button" className="primary" disabled={busy || !chosen} onClick={() => void go()}>
          {busy ? "Waiting for Google…" : "Switch and sign in"}
        </button>
      </div>
    </Modal>
  );
}
