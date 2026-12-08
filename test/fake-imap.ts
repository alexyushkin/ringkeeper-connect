// A stand-in IMAP server for tests: one mailbox, plain text on this computer only, with just the
// commands the Email (IMAP) tool uses. It records every command so tests can see what was asked.
import net from "node:net";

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
  const raw = Object.entries(headers).map(([k, v]) => `${k}: ${v}`).join(CRLF) + CRLF + CRLF + body + CRLF;
  return { uid, flags, raw };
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
      if (cmd === "SELECT" || cmd === "EXAMINE") {
        const f = find(words[1] ?? "");
        if (!f) return no("no such folder");
        selected = f;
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
          const crit = words.slice(2);
          let found = selected.messages;
          if ((crit[0] ?? "").toUpperCase() === "HEADER") {
            const name = (crit[1] ?? "").toLowerCase();
            found = found.filter((m) => headerFields(m.raw, [name]).toLowerCase().includes((crit[2] ?? "").toLowerCase()));
          }
          send(`* SEARCH${found.map((m) => ` ${m.uid}`).join("")}`);
          return ok();
        }
        if (sub === "FETCH") {
          const set = (words[2] ?? "").split(",").map(Number);
          const fields = /HEADER\.FIELDS \(([^)]*)\)/i.exec(rest)?.[1]?.split(" ") ?? [];
          selected.messages.forEach((m, i) => {
            if (!set.includes(m.uid)) return;
            const h = headerFields(m.raw, fields);
            socket.write(`* ${i + 1} FETCH (UID ${m.uid} FLAGS (${m.flags.join(" ")}) INTERNALDATE "08-Dec-2026 07:00:00 +0000" BODY[HEADER.FIELDS (${fields.join(" ")})] {${Buffer.byteLength(h)}}${CRLF}${h})${CRLF}`);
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
