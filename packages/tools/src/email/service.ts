// Email (IMAP): saves drafts into the mailbox's Drafts folder for the person to review and send
// themselves. It can't send: there's no outgoing mail server here and no send action.
import { ToolError, type BuiltinService, type BuiltinTool, type ToolContext } from "../types.js";
import { ImapConnection, MailError, decodeFolderName, parseHeaders, type MailServer } from "./imap.js";
import { buildDraft, decodeWords } from "./mime.js";

/** The tool's settings (environment variables the gateway starts it with). */
export const EMAIL_SETTINGS = {
  host: "IMAP_HOST",
  port: "IMAP_PORT",
  ssl: "IMAP_SSL",
  address: "EMAIL_ADDRESS",
  name: "EMAIL_NAME",
  password: "EMAIL_APP_PASSWORD",
  drafts: "DRAFTS_FOLDER",
} as const;

export interface EmailSettings {
  server: MailServer;
  address: string;
  name: string;
  /** The Drafts folder's name as the person typed it; empty means find it. */
  drafts: string;
}

/** Settings from the environment, checked; a plain error naming what's missing. */
export function emailSettings(env: Record<string, string | undefined>): EmailSettings {
  const get = (k: string) => (env[k] ?? "").trim();
  const host = get(EMAIL_SETTINGS.host);
  const address = get(EMAIL_SETTINGS.address);
  const password = env[EMAIL_SETTINGS.password] ?? "";
  const portText = get(EMAIL_SETTINGS.port) || "993";
  const port = Number(portText);
  if (!host) throw new ToolError("The mail server name is missing. Add it in Ringkeeper Connect.");
  if (!address) throw new ToolError("The email address is missing. Add it in Ringkeeper Connect.");
  if (!password) throw new ToolError("The app password is missing. Add it in Ringkeeper Connect.");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new ToolError(`"${portText}" isn't a port number. It's usually 993.`);
  const sslText = get(EMAIL_SETTINGS.ssl).toLowerCase();
  const ssl = !["off", "no", "false", "0"].includes(sslText);
  return { server: { host, port, ssl, user: address, password }, address, name: get(EMAIL_SETTINGS.name), drafts: get(EMAIL_SETTINGS.drafts) };
}

/** Names Drafts folders often have, for servers that don't mark theirs. */
const USUAL_DRAFTS = ["drafts", "inbox.drafts", "inbox/drafts", "draft", "inbox.draft"];

/** The Drafts folder: the one named in the settings, else the one the server marks \Drafts, else a usual name. */
export async function findDrafts(c: ImapConnection, configured: string): Promise<{ name: string; raw: string }> {
  const folders = await c.folders();
  if (configured) {
    const want = configured.toLowerCase();
    const f = folders.find((x) => x.name.toLowerCase() === want || x.raw.toLowerCase() === want);
    if (!f) {
      const names = folders.map((x) => x.name).slice(0, 30).join(", ");
      throw new ToolError(`There's no folder called "${configured}" in this mailbox. Its folders: ${names}. Fix the Drafts folder in Ringkeeper Connect, or leave it empty to find it.`);
    }
    return f;
  }
  const marked = folders.find((x) => x.flags.includes("\\drafts"));
  if (marked) return marked;
  for (const usual of USUAL_DRAFTS) {
    const f = folders.find((x) => x.name.toLowerCase() === usual);
    if (f) return f;
  }
  throw new ToolError("Couldn't tell which folder holds drafts in this mailbox. Type its name as the Drafts folder in Ringkeeper Connect.");
}

/** A draft's id: the folder's UIDVALIDITY and the message's UID, so an id from before the folder was rebuilt can't hit another message. */
export function draftId(uidValidity: number, uid: number): string {
  return `${uidValidity}:${uid}`;
}

function parseDraftId(raw: unknown): { uidValidity: number; uid: number } {
  const m = /^(\d+):(\d+)$/.exec(String(raw ?? "").trim());
  if (!m) throw new ToolError(`"${String(raw ?? "")}" isn't a draft id. Use an id from list_drafts or save_draft (it looks like 1700000000:42).`);
  return { uidValidity: Number(m[1]), uid: Number(m[2]) };
}

async function withMailbox<T>(ctx: ToolContext, work: (c: ImapConnection, s: EmailSettings) => Promise<T>): Promise<T> {
  const settings = emailSettings(ctx.env ?? {});
  const c = await ImapConnection.open(settings.server);
  try {
    return await work(c, settings);
  } finally {
    await c.close();
  }
}

const addressList = { type: "array", items: { type: "string" } };

const saveDraft: BuiltinTool = {
  name: "save_draft",
  description:
    "Saves an email as a draft in the mailbox's Drafts folder, for the person to review and send from their mail app. It never sends anything. " +
    "Returns the draft's id (for delete_draft) and its Message-ID.",
  inputSchema: {
    type: "object",
    properties: {
      to: { ...addressList, description: 'Who it\'s to: addresses like "ann@example.com" or "Ann Lee <ann@example.com>", as a list or separated by commas.' },
      cc: { ...addressList, description: "Copied to (optional)." },
      bcc: { ...addressList, description: "Blind-copied to (optional)." },
      subject: { type: "string", description: "The subject line." },
      body: { type: "string", description: "The email's text, as plain text." },
      in_reply_to: { type: "string", description: "Optional: the Message-ID of the email this replies to, like <abc@mail.example.com>." },
    },
    required: ["to", "subject", "body"],
  },
  needs: [],
  async run(args, ctx) {
    return withMailbox(ctx, async (c, s) => {
      const built = buildDraft({
        fromAddress: s.address,
        fromName: s.name,
        to: args.to as string[],
        cc: args.cc as string[] | undefined,
        bcc: args.bcc as string[] | undefined,
        subject: String(args.subject ?? ""),
        text: String(args.body ?? ""),
        ...(typeof args.in_reply_to === "string" && args.in_reply_to.trim() ? { inReplyTo: args.in_reply_to } : {}),
      });
      const folder = await findDrafts(c, s.drafts);
      // Marked as a draft and as read, so it shows in Drafts and not as new mail.
      let { uidValidity, uid } = await c.append(folder.raw, ["\\Draft", "\\Seen"], built.raw);
      if (!uid) {
        // A server without UIDPLUS doesn't say where it went: find it by its Message-ID.
        uidValidity = await c.open(folder.raw, true);
        const found = await c.search(`HEADER Message-ID "${built.messageId}"`);
        uid = found[found.length - 1];
      }
      return {
        saved: true,
        id: uid && uidValidity ? draftId(uidValidity, uid) : null,
        message_id: built.messageId,
        date: built.date,
        folder: folder.name,
        note: "Saved as a draft. Nothing was sent: the person reviews and sends it from their mail app.",
      };
    });
  },
};

const HEADER_FIELDS = ["DATE", "SUBJECT", "FROM", "TO", "CC", "MESSAGE-ID"];

const listDrafts: BuiltinTool = {
  name: "list_drafts",
  description: "Lists the drafts in the mailbox's Drafts folder, newest first: each one's id, subject, recipients and date.",
  inputSchema: {
    type: "object",
    properties: { limit: { type: "integer", minimum: 1, maximum: 200, description: "How many of the newest to list (default 50)." } },
  },
  needs: [],
  async run(args, ctx) {
    const limit = Math.min(200, Math.max(1, Math.floor(Number(args.limit ?? 50)) || 50));
    return withMailbox(ctx, async (c, s) => {
      const folder = await findDrafts(c, s.drafts);
      const uidValidity = await c.open(folder.raw, true);
      // UIDs grow as messages arrive, so the highest are the newest.
      const uids = (await c.search("ALL")).sort((a, b) => a - b).slice(-limit);
      const rows = await c.fetchHeaders(uids, HEADER_FIELDS);
      const drafts = rows
        .map((r) => {
          const h = parseHeaders(r.headers);
          const when = Date.parse(h.date ?? "") || Date.parse(r.internalDate ?? "") || 0;
          return {
            id: draftId(uidValidity, r.uid),
            subject: decodeWords(h.subject ?? ""),
            to: decodeWords(h.to ?? ""),
            ...(h.cc ? { cc: decodeWords(h.cc) } : {}),
            date: when ? new Date(when).toISOString() : null,
            message_id: h["message-id"] ?? null,
            ...(r.flags.includes("\\draft") ? {} : { not_marked_draft: true }),
            _uid: r.uid,
            _when: when,
          };
        })
        .sort((a, b) => b._when - a._when || b._uid - a._uid)
        .map(({ _uid, _when, ...d }) => d);
      return { folder: folder.name, count: drafts.length, drafts };
    });
  },
};

const deleteDraft: BuiltinTool = {
  name: "delete_draft",
  description:
    "Deletes one draft from the mailbox's Drafts folder for good, by the id list_drafts or save_draft gave. " +
    "Only a message in the Drafts folder that's marked as a draft can be deleted; anything else is refused.",
  inputSchema: {
    type: "object",
    properties: { id: { type: "string", description: "The draft's id, like 1700000000:42." } },
    required: ["id"],
  },
  needs: [],
  async run(args, ctx) {
    const { uidValidity, uid } = parseDraftId(args.id);
    return withMailbox(ctx, async (c, s) => {
      const folder = await findDrafts(c, s.drafts);
      const current = await c.open(folder.raw);
      if (!current || current !== uidValidity) {
        throw new ToolError(`That id is from before the ${folder.name} folder changed, so nothing was deleted. Call list_drafts for current ids.`);
      }
      const [found] = await c.fetchHeaders([uid], ["SUBJECT"]);
      if (!found || found.uid !== uid) throw new ToolError(`There's no message with id ${args.id} in ${folder.name}, so nothing was deleted.`);
      if (!found.flags.includes("\\draft")) {
        throw new ToolError(`The message with id ${args.id} in ${folder.name} isn't marked as a draft, so it wasn't deleted.`);
      }
      const how = await c.deleteUid(uid);
      const subject = decodeWords(parseHeaders(found.headers).subject ?? "");
      return how === "removed"
        ? { deleted: true, id: args.id, subject }
        : { deleted: true, id: args.id, subject, note: "Marked as deleted. This mail server removes it when your mail app next tidies the folder." };
    });
  },
};

export const emailImap: BuiltinService = {
  id: "email-imap",
  name: "Email (IMAP)",
  tools: [saveDraft, listDrafts, deleteDraft],
};

/** "Test connection": signs in and finds the Drafts folder. Never changes anything. */
export async function checkMailbox(env: Record<string, string | undefined>): Promise<{ ok: boolean; message: string; reached: boolean }> {
  let settings: EmailSettings;
  try {
    settings = emailSettings(env);
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err), reached: false };
  }
  let c: ImapConnection | undefined;
  try {
    c = await ImapConnection.open({ ...settings.server, timeoutMs: 20_000 });
    const folder = await findDrafts(c, settings.drafts);
    return { ok: true, message: `Signed in as ${settings.address}. Drafts will be saved in "${decodeFolderName(folder.raw)}".`, reached: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const reached = !(err instanceof MailError && /^Couldn't (find|reach)|stopped answering/.test(message));
    return { ok: false, message, reached };
  } finally {
    await c?.close().catch(() => {});
  }
}
