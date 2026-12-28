// What the "Something else" form (and Edit) saves. Pure, so it's tested without the window.
import { ownAppsService } from "@ringkeeper/gateway/own-app-hosts";
import type { ConnectionInput, ConnectionView } from "../shared/api";

export interface FieldRow {
  name: string;
  value: string;
  secret: boolean;
  /** A saved secret we don't show; empty value means "keep it". */
  saved: boolean;
  /** The user ticked or unticked "Keep secret" themselves; stop guessing. */
  chosen: boolean;
}

export interface ConnectionForm {
  kind: "local" | "remote";
  name: string;
  url: string;
  command: string;
  args: string;
  rows: FieldRow[];
  /** "The service gave me a client ID". */
  signInId: string;
  signInSecret: string;
  /** "Remove the saved secret" was clicked. */
  forgetSecret: boolean;
}

/** Whether the saved client secret still goes with what's in the form: the same client ID, on the same site. */
export function secretStillSaved(form: Pick<ConnectionForm, "url" | "signInId" | "forgetSecret">, conn?: ConnectionView): boolean {
  if (conn?.kind !== "remote" || !conn.signInSecretSet || form.forgetSecret || conn.signInId !== form.signInId.trim()) return false;
  try {
    return new URL(form.url.trim()).origin === new URL(conn.url).origin;
  } catch {
    return false;
  }
}

export function connectionInput(form: ConnectionForm, conn?: ConnectionView): ConnectionInput {
  const rows = form.rows.filter((r) => r.name.trim());
  const fields = rows.map((r) => ({ name: r.name.trim(), secret: r.secret, value: r.secret && r.saved && r.value === "" ? undefined : r.value }));
  if (form.kind === "local") {
    return { kind: "local", name: form.name, command: form.command, args: form.args.split("\n").map((a) => a.trim()).filter(Boolean), fields };
  }
  const before = conn?.kind === "remote" ? conn : undefined;
  // Google, HubSpot…: the form points to "Your own apps" instead of asking for one.
  const ownApps = !!ownAppsService(form.url);
  const signInId = ownApps ? "" : form.signInId.trim();
  // Sent on without an ID too: saving then says to fill in the ID, instead of losing the secret.
  const secret = ownApps ? "" : form.signInSecret.trim();
  const sameAddress = before?.url === form.url.trim();
  // An edit that isn't about signing in (its name, say) keeps the sign-in. Adding a key, taking
  // the client ID out or changing the address drops it, as those change how it connects.
  const keysAdded = rows.some((r) => r.secret && r.value !== "" && !before?.fields.some((f) => f.name === r.name.trim()));
  const keepsSignIn = before?.auth === "oauth" && sameAddress && !keysAdded && !(before.signInId && !signInId);
  return {
    kind: "remote",
    name: form.name,
    url: form.url,
    ...(before?.transport && sameAddress ? { transport: before.transport } : {}),
    ...(signInId || keepsSignIn ? { auth: "oauth" as const } : {}),
    signInId,
    // Left out: keep the saved one. Empty: there isn't one (any more).
    ...(secret ? { signInSecret: secret } : secretStillSaved(form, conn) ? {} : { signInSecret: "" }),
    fields,
  };
}
