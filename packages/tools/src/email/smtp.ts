// A small client for outgoing mail (SMTP, RFC 5321), just enough to hand one finished message to
// the mailbox's own mail server. Used only when the person ticked "Allow sending" on the tool.
// The line is always encrypted before the password goes over it, and a message goes to all of
// its recipients or to none.
import net from "node:net";
import tls from "node:tls";
import { MailError, plainLoginAllowed } from "./imap.js";

export interface OutgoingServer {
  host: string;
  /** 465: encrypted from the start. Any other: switched to encryption (STARTTLS) before signing in. */
  port: number;
  user: string;
  password: string;
  /** How long to wait for the server, in ms. */
  timeoutMs?: number;
}

export interface OutgoingMessage {
  from: string;
  /** Everyone it goes to (To, Cc and Bcc). Plain addresses, already checked. */
  to: string[];
  /** The whole message as bytes, lines ending in CRLF, without a Bcc header. */
  raw: Buffer;
}

/**
 * The line broke after the whole message was handed over and before the server answered, so no
 * one can say whether it went. Never "it failed": sending again could send it twice.
 */
export class SendUnsureError extends MailError {}

const CRLF = "\r\n";
interface Reply {
  code: number;
  text: string;
}

class SmtpConnection {
  private socket!: net.Socket;
  private buffer = "";
  private waiting?: () => void;
  private closed?: Error;
  private extensions = new Map<string, string>();

  constructor(private readonly server: OutgoingServer) {}

  private attach(socket: net.Socket): void {
    this.socket = socket;
    socket.setTimeout(this.server.timeoutMs ?? 60_000, () => socket.destroy(new MailError(`${this.server.host} stopped answering. Try again in a moment.`)));
    socket.on("data", (d: Buffer) => {
      this.buffer += d.toString("latin1");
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

  private reachError(err: unknown): MailError {
    if (err instanceof MailError) return err;
    const code = (err as NodeJS.ErrnoException)?.code ?? "";
    const { host, port } = this.server;
    if (code === "ENOTFOUND" || code === "EAI_AGAIN") return new MailError(`Couldn't find the outgoing mail server ${host}. Check its name and your internet connection.`);
    if (/certificate|SSL|TLS|wrong version|altname/i.test(String(err))) return new MailError(`Couldn't set up an encrypted connection to the outgoing mail server ${host} on port ${port}. Check its name and port (usually 465 or 587).`);
    return new MailError(`Couldn't reach the outgoing mail server ${host} on port ${port}. Check its name and port, and your internet connection.`);
  }

  /** One reply; "250-..." lines continue it, "250 ..." ends it. */
  private async reply(): Promise<Reply> {
    const lines: string[] = [];
    for (;;) {
      const at = this.buffer.indexOf(CRLF);
      if (at >= 0) {
        const line = this.buffer.slice(0, at);
        this.buffer = this.buffer.slice(at + 2);
        const m = /^(\d{3})([ -]?)(.*)$/.exec(line);
        if (!m) throw new MailError(`${this.server.host} didn't answer like an outgoing mail server. Check its name and port.`);
        lines.push(m[3]!);
        if (m[2] !== "-") return { code: Number(m[1]), text: lines.join("\n") };
        continue;
      }
      if (this.closed) throw this.reachError(this.closed);
      await new Promise<void>((r) => (this.waiting = r));
      this.waiting = undefined;
    }
  }

  private async command(line: string): Promise<Reply> {
    if (/[\r\n]/.test(line)) throw new Error("a command is one line");
    this.socket.write(line + CRLF);
    return this.reply();
  }

  private async hello(): Promise<void> {
    // Says nothing about this computer: the address form is allowed for one with no public name.
    const r = await this.command("EHLO [127.0.0.1]");
    if (r.code !== 250) throw new MailError(`The outgoing mail server ${this.server.host} didn't accept the connection. Check its name and port.`);
    this.extensions = new Map(r.text.split("\n").slice(1).map((l) => [l.split(/[ =]/)[0]!.toUpperCase(), l.replace(/^\S+?[ =]/, "").toUpperCase()]));
  }

  /** Connects, makes sure the line is encrypted, and signs in. */
  async open(): Promise<void> {
    const { host, port, user, password } = this.server;
    const servername = net.isIP(host) ? undefined : host;
    const ssl = port === 465;
    const socket = ssl ? tls.connect({ host, port, servername }) : net.connect({ host, port });
    this.attach(socket);
    try {
      await new Promise<void>((resolve, reject) => {
        socket.once(ssl ? "secureConnect" : "connect", () => resolve());
        socket.once("error", reject);
      });
    } catch (err) {
      throw this.reachError(err);
    }
    if ((await this.reply()).code !== 220) throw new MailError(`The outgoing mail server ${host} isn't taking connections right now. Try again in a moment.`);
    await this.hello();
    if (!ssl) {
      if (this.extensions.has("STARTTLS")) {
        const r = await this.command("STARTTLS");
        if (r.code !== 220) throw new MailError(`The outgoing mail server ${host} couldn't switch to an encrypted connection, so the password wasn't sent.`);
        // Anything sent before the switch isn't protected: forget it.
        this.buffer = "";
        socket.removeAllListeners("data");
        const secure = tls.connect({ socket, servername });
        this.attach(secure);
        await new Promise<void>((resolve, reject) => {
          secure.once("secureConnect", () => resolve());
          secure.once("error", (err) => reject(this.reachError(err)));
        });
        await this.hello();
      } else if (!plainLoginAllowed(host)) {
        throw new MailError(`The outgoing mail server ${host} doesn't offer an encrypted connection on port ${port}, so the password wasn't sent. Try port 465.`);
      }
    }
    const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");
    const ways = (this.extensions.get("AUTH") ?? "").split(/\s+/);
    let r: Reply;
    if (ways.includes("PLAIN") || !ways.includes("LOGIN")) r = await this.command(`AUTH PLAIN ${b64(`\0${user}\0${password}`)}`);
    else {
      r = await this.command("AUTH LOGIN");
      if (r.code === 334) r = await this.command(b64(user));
      if (r.code === 334) r = await this.command(b64(password));
    }
    // The server's own words are left out: some repeat what was sent.
    if (r.code !== 235) {
      throw new MailError(
        r.code >= 400 && r.code < 500
          ? `The outgoing mail server ${host} couldn't sign in ${user} just now. Try again in a moment.`
          : `The outgoing mail server ${host} didn't accept ${user} with that app password. Check them in Ringkeeper Connect, and that the mailbox is allowed to send from mail apps.`,
      );
    }
  }

  /** Hands over one message. Any refused recipient stops it before anything is sent. */
  async send(m: OutgoingMessage): Promise<void> {
    const said = (r: Reply) => r.text.replace(/\s+/g, " ").trim().slice(0, 300);
    const eightBit = m.raw.some((b) => b > 127);
    if (eightBit && !this.extensions.has("8BITMIME")) throw new MailError("This mail server can't take this draft as it's written. Nothing was sent. Send it from your mail app.");
    const from = await this.command(`MAIL FROM:<${m.from}>${eightBit ? " BODY=8BITMIME" : ""}`);
    if (from.code !== 250) throw new MailError(`The mail server didn't accept mail from ${m.from}. Nothing was sent. It said: ${said(from)}`);
    for (const to of m.to) {
      const r = await this.command(`RCPT TO:<${to}>`);
      if (r.code !== 250 && r.code !== 251) throw new MailError(`The mail server didn't accept the address ${to}, so nothing was sent to anyone. It said: ${said(r)}`);
    }
    const go = await this.command("DATA");
    if (go.code !== 354) throw new MailError(`The mail server didn't take the message. Nothing was sent. It said: ${said(go)}`);
    // A line starting with a dot gets another one: a dot alone ends the message.
    const text = m.raw.toString("latin1").replace(/\r?\n/g, CRLF).replace(/(^|\r\n)\./g, "$1..");
    this.socket.write(Buffer.from(`${text}${text.endsWith(CRLF) ? "" : CRLF}.${CRLF}`, "latin1"));
    let done: Reply;
    try {
      done = await this.reply();
    } catch {
      throw new SendUnsureError(
        "The connection broke right after the message was handed over, so it may or may not have been sent. Don't send it again: ask the person to check their Sent folder, or with the recipient, first.",
      );
    }
    if (done.code !== 250) throw new MailError(`The mail server refused the message. Nothing was sent. It said: ${said(done)}`);
  }

  async close(): Promise<void> {
    if (!this.closed && this.socket) {
      await Promise.race([this.command("QUIT").catch(() => {}), new Promise((r) => setTimeout(r, 2_000).unref())]);
    }
    this.socket?.destroy();
  }
}

async function withServer(server: OutgoingServer, work: (c: SmtpConnection) => Promise<void>): Promise<void> {
  const c = new SmtpConnection(server);
  try {
    await c.open();
    await work(c);
  } finally {
    await c.close().catch(() => {});
  }
}

/** Signs in and leaves: for "Test connection". Sends nothing. */
export async function checkOutgoing(server: OutgoingServer): Promise<void> {
  await withServer(server, async () => {});
}

export async function sendMessage(server: OutgoingServer, message: OutgoingMessage): Promise<void> {
  if (!message.to.length) throw new MailError("There's no one to send it to. Nothing was sent.");
  await withServer(server, (c) => c.send(message));
}
