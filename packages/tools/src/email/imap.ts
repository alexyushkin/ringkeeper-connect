// A small IMAP client (RFC 9051 / 3501), just enough to keep drafts: sign in, find the Drafts
// folder, save a message into it, list it, and delete one message from it. IMAP is for reading
// and filing mail; it has no way to send any, and nothing here talks to an outgoing mail server.
import net from "node:net";
import tls from "node:tls";
import { ToolError } from "../types.js";

export interface MailServer {
  host: string;
  port: number;
  /** Encrypted from the start (port 993). Off: upgraded with STARTTLS before signing in. */
  ssl: boolean;
  user: string;
  password: string;
  /** How long to wait for the server, in ms. */
  timeoutMs?: number;
}

/** A value in a server response: an atom or string, NIL, a literal's text, or a parenthesised list. */
export type ImapValue = string | null | ImapValue[];

export interface Untagged {
  /** The line as text (literals replaced by their text). */
  line: string;
  values: ImapValue[];
}

/** A plain-language failure from the mail server. */
export class MailError extends ToolError {}

const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);

/** Whether a password may go over an unencrypted line: only to this computer itself. */
export function plainLoginAllowed(host: string): boolean {
  return LOOPBACK.has(host.trim().toLowerCase());
}
const CRLF = "\r\n";

// ---------- modified UTF-7, for folder names (RFC 3501 5.1.3) ----------

export function encodeFolderName(name: string): string {
  let out = "";
  let pending = "";
  const flush = () => {
    if (!pending) return;
    const buf = Buffer.alloc(pending.length * 2);
    for (let i = 0; i < pending.length; i++) buf.writeUInt16BE(pending.charCodeAt(i), i * 2);
    out += `&${buf.toString("base64").replace(/=+$/, "").replace(/\//g, ",")}-`;
    pending = "";
  };
  for (const ch of name) {
    const code = ch.codePointAt(0)!;
    if (code >= 0x20 && code <= 0x7e) {
      flush();
      out += ch === "&" ? "&-" : ch;
    } else pending += ch;
  }
  flush();
  return out;
}

export function decodeFolderName(name: string): string {
  return name.replace(/&([^-]*)-/g, (_m, b64: string) => {
    if (!b64) return "&";
    const buf = Buffer.from(b64.replace(/,/g, "/"), "base64");
    let s = "";
    for (let i = 0; i + 1 < buf.length; i += 2) s += String.fromCharCode(buf.readUInt16BE(i));
    return s;
  });
}

// ---------- reading responses ----------

/** Parses one response line (with its literals already put in) into values. */
export function parseValues(text: string, literals: string[]): ImapValue[] {
  let i = 0;
  const list = (): ImapValue[] => {
    const out: ImapValue[] = [];
    while (i < text.length) {
      const ch = text[i]!;
      if (ch === " ") {
        i++;
      } else if (ch === ")") {
        i++;
        return out;
      } else if (ch === "(") {
        i++;
        out.push(list());
      } else if (ch === '"') {
        let s = "";
        i++;
        while (i < text.length && text[i] !== '"') {
          if (text[i] === "\\" && i + 1 < text.length) i++;
          s += text[i++];
        }
        i++;
        out.push(s);
      } else if (ch === "\u0000") {
        const end = text.indexOf("\u0000", i + 1);
        out.push(literals[Number(text.slice(i + 1, end))] ?? "");
        i = end + 1;
      } else {
        // An atom; "BODY[HEADER.FIELDS (SUBJECT)]" keeps its bracketed part whole.
        let s = "";
        let depth = 0;
        while (i < text.length) {
          const c = text[i]!;
          if (c === "[") depth++;
          else if (c === "]") depth--;
          else if (depth === 0 && (c === " " || c === "(" || c === ")" || c === "\u0000")) break;
          s += c;
          i++;
        }
        out.push(s.toUpperCase() === "NIL" ? null : s);
      }
    }
    return out;
  };
  return list();
}

/** Quotes a string for a command, or says it needs to go as a literal (non-English, line breaks). */
function quoted(s: string): string | null {
  if (/[^\x20-\x7e]/.test(s)) return null;
  return `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

export class ImapConnection {
  private socket!: net.Socket;
  private buffer = Buffer.alloc(0);
  private waiting?: () => void;
  private closed?: Error;
  private tagCount = 0;
  capabilities = new Set<string>();

  private constructor(private readonly server: MailServer) {}

  /** Connects, makes sure the line is encrypted, and signs in. */
  static async open(server: MailServer): Promise<ImapConnection> {
    const c = new ImapConnection(server);
    await c.connect();
    return c;
  }

  private attach(socket: net.Socket): void {
    this.socket = socket;
    socket.setTimeout(this.server.timeoutMs ?? 30_000, () => socket.destroy(new MailError(`${this.server.host} stopped answering. Try again in a moment.`)));
    socket.on("data", (d: Buffer) => {
      this.buffer = Buffer.concat([this.buffer, d]);
      this.waiting?.();
    });
    socket.on("error", (err) => {
      this.closed ??= err;
      this.waiting?.();
    });
    socket.on("close", () => {
      this.closed ??= new MailError(`${this.server.host} closed the connection.`);
      this.waiting?.();
    });
  }

  private async connect(): Promise<void> {
    const { host, port, ssl } = this.server;
    const socket = ssl ? tls.connect({ host, port, servername: net.isIP(host) ? undefined : host }) : net.connect({ host, port });
    this.attach(socket);
    try {
      await new Promise<void>((resolve, reject) => {
        socket.once(ssl ? "secureConnect" : "connect", () => resolve());
        socket.once("error", reject);
      });
    } catch (err) {
      throw this.reachError(err);
    }
    const greeting = await this.readLine();
    if (!/^\* (OK|PREAUTH)/i.test(greeting.text)) throw new MailError(`${host} didn't answer like a mail server (IMAP). Check the server name and port.`);
    await this.refreshCapabilities();
    if (!ssl) {
      if (this.capabilities.has("STARTTLS")) {
        await this.command("STARTTLS");
        const secure = tls.connect({ socket, servername: net.isIP(host) ? undefined : host });
        this.buffer = Buffer.alloc(0);
        socket.removeAllListeners("data");
        this.attach(secure);
        await new Promise<void>((resolve, reject) => {
          secure.once("secureConnect", () => resolve());
          secure.once("error", (err) => reject(this.reachError(err)));
        });
        await this.refreshCapabilities();
      } else if (!plainLoginAllowed(host)) {
        await this.close();
        throw new MailError(`${host} doesn't offer an encrypted connection on port ${port}, so the password wasn't sent. Turn SSL on (usually port 993).`);
      }
    }
    const user = quoted(this.server.user);
    const pass = quoted(this.server.password);
    try {
      if (user && pass) await this.command(`LOGIN ${user} ${pass}`, { secret: true });
      else await this.command("LOGIN {} {}", { secret: true, literals: [this.server.user, this.server.password] });
    } catch (err) {
      if (err instanceof MailError && /^NO|^BAD/.test(err.message)) {
        throw new MailError(`The mail server didn't accept ${this.server.user} with that app password. Check the email address and the app password in Ringkeeper Connect.`);
      }
      throw err;
    }
    await this.refreshCapabilities();
  }

  private reachError(err: unknown): MailError {
    const code = (err as NodeJS.ErrnoException)?.code ?? "";
    const { host, port } = this.server;
    if (code === "ENOTFOUND" || code === "EAI_AGAIN") return new MailError(`Couldn't find the mail server ${host}. Check the server name and your internet connection.`);
    if (code === "ECONNREFUSED" || code === "ETIMEDOUT") return new MailError(`Couldn't reach ${host} on port ${port}. Check the port and your internet connection.`);
    if (/certificate|SSL|TLS|wrong version/i.test(String(err))) return new MailError(`Couldn't set up an encrypted connection to ${host} on port ${port}. Check the port and whether SSL should be on.`);
    return err instanceof MailError ? err : new MailError(`Couldn't reach ${host}: ${err instanceof Error ? err.message : String(err)}`);
  }

  private async refreshCapabilities(): Promise<void> {
    const { untagged } = await this.command("CAPABILITY");
    const cap = untagged.find((u) => /^\* CAPABILITY /i.test(u.line));
    if (cap) this.capabilities = new Set(cap.line.slice(13).toUpperCase().split(/\s+/).filter(Boolean));
  }

  /** Waits until the buffer holds what `ready` is looking for. */
  private async waitFor<T>(ready: () => T | undefined): Promise<T> {
    for (;;) {
      const got = ready();
      if (got !== undefined) return got;
      if (this.closed) throw this.closed instanceof MailError ? this.closed : this.reachError(this.closed);
      await new Promise<void>((r) => (this.waiting = r));
      this.waiting = undefined;
    }
  }

  /** One response, with any literals ({n} then n bytes) read in. */
  private async readLine(): Promise<{ text: string; literals: string[] }> {
    let text = "";
    const literals: string[] = [];
    for (;;) {
      const line = await this.waitFor(() => {
        const at = this.buffer.indexOf("\r\n");
        if (at < 0) return undefined;
        const l = this.buffer.subarray(0, at).toString("utf8");
        this.buffer = this.buffer.subarray(at + 2);
        return l;
      });
      const lit = /\{(\d+)\+?\}$/.exec(line);
      if (!lit) return { text: text + line, literals };
      const size = Number(lit[1]);
      const data = await this.waitFor(() => {
        if (this.buffer.length < size) return undefined;
        const d = this.buffer.subarray(0, size).toString("utf8");
        this.buffer = this.buffer.subarray(size);
        return d;
      });
      text += `${line.slice(0, lit.index)}\u0000${literals.length}\u0000`;
      literals.push(data);
    }
  }

  /**
   * Sends a command and reads until its tagged reply; a NO or BAD reply throws. Each "{}" in
   * `cmd` is where one of `literals` goes (sent as a literal: its size, then its bytes, after
   * the server's go-ahead unless it takes them straight away).
   */
  async command(cmd: string, opts: { literals?: string[]; secret?: boolean } = {}): Promise<{ untagged: Untagged[]; status: string }> {
    const tag = `R${++this.tagCount}`;
    const literals = opts.literals ?? [];
    const pieces = cmd.split("{}");
    if (pieces.length !== literals.length + 1) throw new Error("literal count doesn't match the command");
    const untagged: Untagged[] = [];
    let out = `${tag} ${pieces[0]}`;
    for (let i = 0; i < literals.length; i++) {
      const lit = Buffer.from(literals[i]!, "utf8");
      const nonSync = this.capabilities.has("LITERAL+") || (this.capabilities.has("LITERAL-") && lit.length <= 4096);
      this.socket.write(`${out}{${lit.length}${nonSync ? "+" : ""}}${CRLF}`);
      if (!nonSync) {
        // Wait for the server's go-ahead ("+") before sending the literal.
        for (;;) {
          const r = await this.readLine();
          if (r.text.startsWith("+")) break;
          if (r.text.startsWith(`${tag} `)) throw new MailError(r.text.slice(tag.length + 1));
          untagged.push({ line: r.text, values: parseValues(r.text, r.literals) });
        }
      }
      this.socket.write(lit);
      out = pieces[i + 1]!;
    }
    this.socket.write(`${out}${CRLF}`);
    for (;;) {
      const r = await this.readLine();
      if (r.text.startsWith(`${tag} `)) {
        const status = r.text.slice(tag.length + 1);
        if (!/^OK/i.test(status)) throw new MailError(status);
        return { untagged, status };
      }
      untagged.push({ line: r.text, values: parseValues(r.text, r.literals) });
    }
  }

  /** Every folder: its name (decoded), its name as the server spells it, and its flags (\Drafts…). */
  async folders(): Promise<Array<{ name: string; raw: string; flags: string[] }>> {
    const special = this.capabilities.has("SPECIAL-USE");
    const { untagged } = await this.command(special ? 'LIST "" "*" RETURN (SPECIAL-USE)' : 'LIST "" "*"');
    return untagged
      .filter((u) => /^\* LIST /i.test(u.line))
      .map((u) => {
        const [, , flags, , name] = u.values as [string, string, ImapValue[], ImapValue, ImapValue];
        const raw = typeof name === "string" ? name : "";
        return { name: decodeFolderName(raw), raw, flags: (Array.isArray(flags) ? flags : []).map((f) => String(f).toLowerCase()) };
      })
      .filter((f) => f.raw);
  }

  /** Opens a folder (read-only with `readOnly`); returns its UIDVALIDITY. */
  async open(rawName: string, readOnly = false): Promise<number> {
    const { untagged, status } = await this.command(`${readOnly ? "EXAMINE" : "SELECT"} ${quoted(rawName) ?? `"${rawName}"`}`);
    const found = [...untagged.map((u) => u.line), status].map((l) => /\[UIDVALIDITY (\d+)\]/i.exec(l)).find(Boolean);
    return found ? Number(found[1]) : 0;
  }

  /** Saves a message into a folder with these flags; the new message's UID when the server says (UIDPLUS). */
  async append(rawName: string, flags: string[], message: string): Promise<{ uidValidity?: number; uid?: number }> {
    const { status } = await this.command(`APPEND ${quoted(rawName) ?? `"${rawName}"`} (${flags.join(" ")}) {}`, { literals: [message] });
    const m = /\[APPENDUID (\d+) (\d+)\]/i.exec(status);
    return m ? { uidValidity: Number(m[1]), uid: Number(m[2]) } : {};
  }

  async search(criteria: string): Promise<number[]> {
    const { untagged } = await this.command(`UID SEARCH ${criteria}`);
    return untagged.filter((u) => /^\* SEARCH/i.test(u.line)).flatMap((u) => u.line.slice(8).trim().split(/\s+/).filter(Boolean).map(Number));
  }

  /** UID, flags, arrival date and the chosen headers of each message (headers as raw text). */
  async fetchHeaders(uids: number[], fields: string[]): Promise<Array<{ uid: number; flags: string[]; internalDate?: string; headers: string }>> {
    if (!uids.length) return [];
    const { untagged } = await this.command(`UID FETCH ${uids.join(",")} (UID FLAGS INTERNALDATE BODY.PEEK[HEADER.FIELDS (${fields.join(" ")})])`);
    const out: Array<{ uid: number; flags: string[]; internalDate?: string; headers: string }> = [];
    for (const u of untagged) {
      if (!/^\* \d+ FETCH /i.test(u.line)) continue;
      const items = u.values[3];
      if (!Array.isArray(items)) continue;
      const rec: { uid: number; flags: string[]; internalDate?: string; headers: string } = { uid: 0, flags: [], headers: "" };
      for (let i = 0; i + 1 < items.length; i += 2) {
        const key = String(items[i]).toUpperCase();
        const val = items[i + 1];
        if (key === "UID") rec.uid = Number(val);
        else if (key === "FLAGS") rec.flags = (Array.isArray(val) ? val : []).map((f) => String(f).toLowerCase());
        else if (key === "INTERNALDATE" && typeof val === "string") rec.internalDate = val;
        else if (key.startsWith("BODY[")) rec.headers = typeof val === "string" ? val : "";
      }
      if (rec.uid) out.push(rec);
    }
    return out;
  }

  /** Marks one message deleted, and removes it for good when the server can remove just that one (UIDPLUS). */
  async deleteUid(uid: number): Promise<"removed" | "marked"> {
    await this.command(`UID STORE ${uid} +FLAGS.SILENT (\\Deleted)`);
    if (!this.capabilities.has("UIDPLUS")) return "marked";
    await this.command(`UID EXPUNGE ${uid}`);
    return "removed";
  }

  async close(): Promise<void> {
    if (!this.closed) {
      await Promise.race([this.command("LOGOUT").catch(() => {}), new Promise((r) => setTimeout(r, 2_000))]);
    }
    this.socket?.destroy();
  }
}

/** Unfolds and splits raw header text into lower-cased names and values. */
export function parseHeaders(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of raw.replace(/\r\n[ \t]+/g, " ").split(/\r\n/)) {
    const at = line.indexOf(":");
    if (at > 0) out[line.slice(0, at).trim().toLowerCase()] = line.slice(at + 1).trim();
  }
  return out;
}
