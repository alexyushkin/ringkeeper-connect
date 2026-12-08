// A stand-in IMAP server for tests: one mailbox, plain text on this computer only, with just the
// commands the Email (IMAP) tool uses. It records every command so tests can see what was asked.
// Like a real server, fetching a body without .PEEK from a folder opened with SELECT marks the
// message read, so tests can check the tool never does.
import net from "node:net";
import { decodeWords } from "../packages/tools/src/email/mime.js";

export interface FakeMessage {
  uid: number;
  flags: string[];
  raw: string;
  internalDate?: string;
}

export interface FakeFolder {
  name: string;
  /** Special-use flags, like \Drafts. */
  special?: string;
  uidValidity: number;
  nextUid: number;
  messages: FakeMessage[];
}

export interface FakeImapOptions {
  user?: string;
  password?: string;
  /** Capabilities to advertise beyond IMAP4rev1. */
  caps?: string[];
  folders?: FakeFolder[];
  /** Where to listen; 0.0.0.0 lets tests reach it as 127.0.0.2, an address the tool treats as another computer. */
  listen?: string;
}

export interface FakeImap {
  port: number;
  folders: FakeFolder[];
  commands: string[];
  close: () => Promise<void>;
}

const CRLF = "\r\n";

export function folder(name: string, special?: string, messages: FakeMessage[] = [], uidValidity = 1700000000): FakeFolder {
  return { name, ...(special ? { special } : {}), uidValidity, nextUid: (messages.at(-1)?.uid ?? 0) + 1, messages };
}

export function message(uid: number, headers: Record<string, string>, flags: string[] = ["\\Draft", "\\Seen"], body = "Hello"): FakeMessage {
  const raw = Object.entries(headers).map(([k, v]) => `${k}: ${v}`).join(CRLF) + CRLF + CRLF + body.replace(/\r?\n/g, CRLF) + CRLF;
  return { uid, flags, raw };
}

// ---------- a little MIME reading, to describe messages the way a real server does ----------

interface Node {
  head: string;
  headers: Record<string, string>;
  body: Buffer;
  type: string;
  subtype: string;
  params: Record<string, string>;
  children?: Node[];
}

function headersOf(head: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of head.replace(/\r\n[ \t]+/g, " ").split(CRLF)) {
    const at = line.indexOf(":");
    if (at > 0) out[line.slice(0, at).trim().toLowerCase()] = line.slice(at + 1).trim();
  }
  return out;
}

function paramsOf(value: string): { main: string; params: Record<string, string> } {
  const [main, ...rest] = value.split(";");
  const params: Record<string, string> = {};
  for (const p of rest) {
    const at = p.indexOf("=");
    if (at > 0) params[p.slice(0, at).trim().toLowerCase()] = p.slice(at + 1).trim().replace(/^"(.*)"$/, "$1");
  }
  return { main: (main ?? "").trim().toLowerCase(), params };
}

function parseNode(raw: Buffer): Node {
  const text = raw.toString("latin1");
  const at = text.indexOf(CRLF + CRLF);
  const head = at < 0 ? text : text.slice(0, at);
  const body = at < 0 ? Buffer.alloc(0) : raw.subarray(at + 4);
  const headers = headersOf(Buffer.from(head, "latin1").toString("utf8"));
  const { main, params } = paramsOf(headers["content-type"] ?? "text/plain; charset=us-ascii");
  const [type, subtype] = main.split("/");
  const node: Node = { head: Buffer.from(head, "latin1").toString("utf8"), headers, body, type: type ?? "text", subtype: subtype ?? "plain", params };
  if (node.type === "multipart" && params.boundary) {
    const b = body.toString("latin1");
    const marker = `--${params.boundary}`;
    const pieces = b.split(new RegExp(`(?:^|\\r\\n)${marker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
    node.children = pieces
      .slice(1)
      .filter((piece) => !piece.startsWith("--"))
      .map((piece) => parseNode(Buffer.from(piece.replace(/^[ \t]*\r\n/, ""), "latin1")));
  }
  return node;
}

function q(s: string | undefined): string {
  return s === undefined ? "NIL" : quote(s);
}

function list(params: Record<string, string>): string {
  const entries = Object.entries(params);
  return entries.length ? `(${entries.map(([k, v]) => `${quote(k)} ${quote(v)}`).join(" ")})` : "NIL";
}

function structure(n: Node): string {
  if (n.children) return `(${n.children.map(structure).join("")} ${quote(n.subtype)} ${list({ boundary: n.params.boundary ?? "" })} NIL NIL NIL)`;
  const dsp = n.headers["content-disposition"] ? paramsOf(n.headers["content-disposition"]) : undefined;
  const lines = n.type === "text" ? ` ${n.body.toString("latin1").split(CRLF).length}` : "";
  const enc = n.headers["content-transfer-encoding"] ?? "7bit";
  const dspText = dsp ? `(${quote(dsp.main)} ${list(dsp.params)})` : "NIL";
  return `(${quote(n.type)} ${quote(n.subtype)} ${list(n.params)} ${q(n.headers["content-id"])} NIL ${quote(enc)} ${n.body.length}${lines} NIL ${dspText} NIL NIL)`;
}

/** A part by its section number ("1", "2.1"); a message that isn't multipart has just part 1. */
function partAt(root: Node, section: string): Node | undefined {
  let node: Node | undefined = root;
  for (const n of section.split(".").map(Number)) {
    if (!node) return undefined;
    if (!node.children) return n === 1 ? node : undefined;
    node = node.children[n - 1];
  }
  return node;
}

/** What the server says a message's date is, for SINCE and BEFORE. */
function arrived(m: FakeMessage): Date {
  const d = new Date(m.internalDate ?? headersOf(m.raw.split(CRLF + CRLF)[0]!).date ?? "2026-12-08T07:00:00Z");
  return Number.isNaN(d.getTime()) ? new Date("2026-12-08T07:00:00Z") : d;
}

function day(text: string): number {
  const [d, mon, y] = text.split("-");
  return Date.UTC(Number(y), ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].indexOf((mon ?? "").toLowerCase()), Number(d));
}

/** UID SEARCH: the criteria the tool uses, all of which must match. */
function matches(m: FakeMessage, crit: string[]): boolean {
  const head = headersOf(m.raw.split(CRLF + CRLF)[0]!);
  const has = (field: string, value: string) => decodeWords(head[field] ?? "").toLowerCase().includes(value.toLowerCase());
  const at = arrived(m);
  const dayOf = Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate());
  for (let i = 0; i < crit.length; i++) {
    const c = crit[i]!.toUpperCase();
    const v = crit[i + 1] ?? "";
    if (c === "ALL") continue;
    if (c === "CHARSET") i++;
    else if (c === "UNSEEN") {
      if (m.flags.includes("\\Seen")) return false;
    } else if (c === "SEEN") {
      if (!m.flags.includes("\\Seen")) return false;
    } else if (c === "SINCE") {
      i++;
      if (dayOf < day(v)) return false;
    } else if (c === "BEFORE") {
      i++;
      if (dayOf >= day(v)) return false;
    } else if (c === "FROM" || c === "TO" || c === "SUBJECT" || c === "CC") {
      i++;
      if (!has(c.toLowerCase(), v)) return false;
    } else if (c === "TEXT") {
      i++;
      if (!decodeWords(m.raw).toLowerCase().includes(v.toLowerCase())) return false;
    } else if (c === "HEADER") {
      const name = v.toLowerCase();
      const want = crit[i + 2] ?? "";
      i += 2;
      if (!headerFields(m.raw, [name]).toLowerCase().includes(want.toLowerCase())) return false;
    } else throw new Error(`the stand-in server doesn't know the search ${c}`);
  }
  return true;
}

function headerFields(raw: string, fields: string[]): string {
  const head = raw.split(CRLF + CRLF)[0]!;
  const lines = head.replace(/\r\n[ \t]/g, "\u0001").split(CRLF);
  const want = fields.map((f) => f.toLowerCase());
  return lines.filter((l) => want.includes(l.slice(0, l.indexOf(":")).toLowerCase())).map((l) => l.replace(/\u0001/g, `${CRLF} `)).join(CRLF) + CRLF + CRLF;
}

function quote(s: string): string {
  return `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** Splits a command's arguments: atoms, quoted strings and parenthesised groups (kept whole). */
function args(text: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < text.length) {
    if (text[i] === " ") {
      i++;
      continue;
    }
    if (text[i] === '"') {
      let s = "";
      i++;
      while (i < text.length && text[i] !== '"') {
        if (text[i] === "\\") i++;
        s += text[i++];
      }
      i++;
      out.push(s);
    } else if (text[i] === "(") {
      let depth = 0;
      let s = "";
      do {
        if (text[i] === "(") depth++;
        if (text[i] === ")") depth--;
        s += text[i++];
      } while (i < text.length && depth > 0);
      out.push(s);
    } else {
      let s = "";
      let depth = 0;
      while (i < text.length && (depth > 0 || text[i] !== " ")) {
        if (text[i] === "[") depth++;
        if (text[i] === "]") depth--;
        s += text[i++];
      }
      out.push(s);
    }
  }
  return out;
}

export async function fakeImap(opts: FakeImapOptions = {}): Promise<FakeImap> {
  const user = opts.user ?? "alex@example.com";
  const password = opts.password ?? "app-pass-1234";
  const caps = ["IMAP4rev1", ...(opts.caps ?? ["SPECIAL-USE", "UIDPLUS", "LITERAL+"])];
  const folders = opts.folders ?? [folder("INBOX"), folder("Drafts", "\\Drafts"), folder("Sent", "\\Sent")];
  const commands: string[] = [];
  const sockets = new Set<net.Socket>();

  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    let buffer = Buffer.alloc(0);
    let authed = false;
    let selected: FakeFolder | undefined;
    let readOnly = false;
    // A command waiting for its literal: its text so far, the literal's size, and the rest.
    let pending: { line: string; size: number; literals: string[]; read?: boolean } | undefined;
    const send = (s: string) => socket.write(s + CRLF);
    send("* OK fake IMAP ready");

    const handle = (line: string, literals: string[]) => {
      const sp = line.indexOf(" ");
      const tag = line.slice(0, sp);
      const rest = line.slice(sp + 1);
      const words = args(rest.replace(/\u0000(\d+)\u0000/g, (_m, n: string) => quote(literals[Number(n)] ?? "")));
      const cmd = (words[0] ?? "").toUpperCase();
      commands.push(cmd === "LOGIN" ? "LOGIN ***" : rest.replace(/\u0000\d+\u0000/g, "{literal}"));
      const ok = (text = "done") => send(`${tag} OK ${text}`);
      const no = (text: string) => send(`${tag} NO ${text}`);
      const find = (name: string) => folders.find((f) => f.name.toLowerCase() === name.toLowerCase());
      if (cmd === "CAPABILITY") {
        send(`* CAPABILITY ${caps.join(" ")}`);
        return ok();
      }
      if (cmd === "LOGOUT") {
        send("* BYE");
        ok();
        return socket.end();
      }
      if (cmd === "LOGIN") {
        if (words[1] === user && words[2] === password) {
          authed = true;
          return ok("logged in");
        }
        return no("[AUTHENTICATIONFAILED] Authentication failed.");
      }
      if (!authed) return no("not logged in");
      if (cmd === "LIST") {
        for (const f of folders) {
          const flags = ["\\HasNoChildren", ...(caps.includes("SPECIAL-USE") && f.special ? [f.special] : [])];
          send(`* LIST (${flags.join(" ")}) "." ${quote(f.name)}`);
        }
        return ok();
      }
      if (cmd === "STATUS") {
        const f = find(words[1] ?? "");
        if (!f) return no("no such folder");
        send(`* STATUS ${quote(f.name)} (MESSAGES ${f.messages.length} UNSEEN ${f.messages.filter((x) => !x.flags.includes("\\Seen")).length})`);
        return ok();
      }
      if (cmd === "SELECT" || cmd === "EXAMINE") {
        const f = find(words[1] ?? "");
        if (!f) return no("no such folder");
        selected = f;
        readOnly = cmd === "EXAMINE";
        send(`* ${f.messages.length} EXISTS`);
        send(`* OK [UIDVALIDITY ${f.uidValidity}] UIDs valid`);
        return ok(`[${cmd === "EXAMINE" ? "READ-ONLY" : "READ-WRITE"}] selected`);
      }
      if (cmd === "APPEND") {
        const f = find(words[1] ?? "");
        if (!f) return no("[TRYCREATE] no such folder");
        const flags = (words[2] ?? "").replace(/[()]/g, "").split(" ").filter(Boolean);
        const uid = f.nextUid++;
        f.messages.push({ uid, flags, raw: literals[literals.length - 1] ?? "" });
        return ok(caps.includes("UIDPLUS") ? `[APPENDUID ${f.uidValidity} ${uid}] appended` : "appended");
      }
      if (cmd === "UID") {
        const sub = (words[1] ?? "").toUpperCase();
        if (!selected) return no("nothing selected");
        if (sub === "SEARCH") {
          const found = selected.messages.filter((m) => matches(m, words.slice(2)));
          send(`* SEARCH${found.map((m) => ` ${m.uid}`).join("")}`);
          return ok();
        }
        if (sub === "FETCH") {
          const set = (words[2] ?? "").split(",").map(Number);
          const items = (words[3] ?? "").replace(/^\(|\)$/g, "");
          // Items: atoms, and BODY sections with their brackets (and field lists) kept whole.
          const wanted = items.match(/BODY(\.PEEK)?\[[^\]]*\](<\d+\.\d+>)?|[A-Z0-9.]+/gi) ?? [];
          selected.messages.forEach((m, i) => {
            if (!set.includes(m.uid)) return;
            const raw = Buffer.from(m.raw, "utf8");
            const root = parseNode(raw);
            const out: Array<string | Buffer> = [];
            for (const item of wanted) {
              const up = item.toUpperCase();
              if (up === "UID") out.push(`UID ${m.uid}`);
              else if (up === "FLAGS") continue;
              else if (up === "INTERNALDATE") out.push(`INTERNALDATE "08-Dec-2026 07:00:00 +0000"`);
              else if (up === "RFC822.SIZE") out.push(`RFC822.SIZE ${raw.length}`);
              else if (up === "BODYSTRUCTURE") out.push(`BODYSTRUCTURE ${structure(root)}`);
              else if (up.startsWith("BODY")) {
                const b = /^BODY(\.PEEK)?\[([^\]]*)\](?:<(\d+)\.(\d+)>)?$/i.exec(item)!;
                if (!b[1] && !readOnly && !m.flags.includes("\\Seen")) m.flags.push("\\Seen");
                const section = b[2]!;
                let data: Buffer;
                if (/^HEADER\.FIELDS/i.test(section)) data = Buffer.from(headerFields(m.raw, /\(([^)]*)\)/.exec(section)![1]!.split(" ")), "utf8");
                else if (section.toUpperCase() === "HEADER") data = Buffer.from(`${root.head}${CRLF}${CRLF}`, "utf8");
                else if (section.toUpperCase() === "TEXT") data = root.body;
                else if (section === "") data = raw;
                else data = partAt(root, section)?.body ?? Buffer.alloc(0);
                if (b[3] !== undefined) data = data.subarray(Number(b[3]), Number(b[3]) + Number(b[4]));
                out.push(`BODY[${section}]${b[3] !== undefined ? `<${b[3]}>` : ""} {${data.length}}${CRLF}`, data);
              } else throw new Error(`the stand-in server doesn't know the fetch item ${item}`);
            }
            // Flags are written after the items are read, so a fetch that marks the message read shows it.
            out.splice(1, 0, `FLAGS (${m.flags.join(" ")})`);
            socket.write(`* ${i + 1} FETCH (`);
            out.forEach((piece, n) => {
              if (Buffer.isBuffer(piece)) socket.write(piece);
              else socket.write((n > 0 ? " " : "") + piece);
            });
            socket.write(`)${CRLF}`);
          });
          return ok();
        }
        if (sub === "STORE") {
          const m = selected.messages.find((x) => x.uid === Number(words[2]));
          if (m && /\\Deleted/.test(rest)) m.flags = [...new Set([...m.flags, "\\Deleted"])];
          return ok();
        }
        if (sub === "EXPUNGE") {
          const uid = Number(words[2]);
          selected.messages = selected.messages.filter((x) => !(x.uid === uid && x.flags.includes("\\Deleted")));
          return ok();
        }
      }
      return send(`${tag} BAD unknown command`);
    };

    socket.on("data", (d: Buffer) => {
      buffer = Buffer.concat([buffer, d]);
      for (;;) {
        if (pending) {
          if (!pending.read) {
            if (buffer.length < pending.size) return;
            pending.literals.push(buffer.subarray(0, pending.size).toString("utf8"));
            buffer = buffer.subarray(pending.size);
            pending.read = true;
          }
          const at = buffer.indexOf(CRLF);
          if (at < 0) return;
          const more = buffer.subarray(0, at).toString("utf8");
          buffer = buffer.subarray(at + 2);
          const line = `${pending.line}\u0000${pending.literals.length - 1}\u0000${more}`;
          const lit = /\{(\d+)(\+?)\}$/.exec(more);
          if (lit) {
            pending = { line: line.slice(0, line.length - lit[0].length), size: Number(lit[1]), literals: pending.literals };
            if (!lit[2]) send("+ go ahead");
            continue;
          }
          const literals = pending.literals;
          pending = undefined;
          handle(line, literals);
          continue;
        }
        const at = buffer.indexOf(CRLF);
        if (at < 0) return;
        const line = buffer.subarray(0, at).toString("utf8");
        buffer = buffer.subarray(at + 2);
        const lit = /\{(\d+)(\+?)\}$/.exec(line);
        if (lit) {
          pending = { line: line.slice(0, line.length - lit[0].length), size: Number(lit[1]), literals: [] };
          if (!lit[2]) send("+ go ahead");
          continue;
        }
        handle(line, []);
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, opts.listen ?? "127.0.0.1", () => r()));
  return {
    port: (server.address() as net.AddressInfo).port,
    folders,
    commands,
    close: () =>
      new Promise<void>((r) => {
        for (const s of sockets) s.destroy();
        server.close(() => r());
      }),
  };
}
