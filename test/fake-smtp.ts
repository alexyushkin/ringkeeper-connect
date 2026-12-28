// A stand-in outgoing mail server for tests, on this computer only. It keeps what it was given and
// passes nothing on.
import net from "node:net";

export interface FakeSmtpOptions {
  user?: string;
  password?: string;
  /** What EHLO offers. */
  offers?: string[];
  /** Addresses it refuses. */
  refuse?: string[];
  /** Hangs up after taking the whole message, before saying whether it did. */
  dropAfterData?: boolean;
  /** Refuses the message itself. */
  rejectData?: boolean;
  listen?: string;
}

export interface FakeSmtp {
  port: number;
  sent: Array<{ from: string; to: string[]; raw: string }>;
  /** Every command, with passwords left out. */
  commands: string[];
  signIns: number;
  close: () => Promise<void>;
}

export async function fakeSmtp(opts: FakeSmtpOptions = {}): Promise<FakeSmtp> {
  const user = opts.user ?? "alex@example.com";
  const password = opts.password ?? "app-pass-1234";
  const sockets = new Set<net.Socket>();
  const out: FakeSmtp = { port: 0, sent: [], commands: [], signIns: 0, close: async () => {} };
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    let buffer = "";
    let data = false;
    let authed = false;
    let login: string[] | undefined;
    let mail = { from: "", to: [] as string[] };
    const say = (s: string) => socket.write(`${s}\r\n`);
    const signIn = (u: string, p: string) => {
      authed = u === user && p === password;
      if (authed) out.signIns++;
      say(authed ? "235 ok" : "535 authentication failed");
    };
    const unb64 = (s: string) => Buffer.from(s, "base64").toString("utf8");
    say("220 fake ready");
    const handle = (line: string) => {
      if (login) {
        login.push(unb64(line));
        if (login.length === 1) return say("334 UGFzc3dvcmQ6");
        const [u, p] = login;
        login = undefined;
        return signIn(u!, p!);
      }
      out.commands.push(line.replace(/^(AUTH \w+) .*/, "$1 ***"));
      const up = line.toUpperCase();
      if (up.startsWith("EHLO")) {
        const lines = ["fake", ...(opts.offers ?? ["AUTH PLAIN LOGIN", "8BITMIME"])];
        return lines.forEach((l, i) => say(`250${i < lines.length - 1 ? "-" : " "}${l}`));
      }
      if (up.startsWith("AUTH PLAIN ")) {
        const [, u, p] = unb64(line.slice(11)).split("\0");
        return signIn(u ?? "", p ?? "");
      }
      if (up === "AUTH LOGIN") {
        login = [];
        return say("334 VXNlcm5hbWU6");
      }
      if (up === "QUIT") {
        say("221 bye");
        return socket.end();
      }
      if (!authed) return say("530 sign in first");
      if (up.startsWith("MAIL FROM:")) {
        mail = { from: /<(.*?)>/.exec(line)![1]!, to: [] };
        return say("250 ok");
      }
      if (up.startsWith("RCPT TO:")) {
        const to = /<(.*?)>/.exec(line)![1]!;
        if (opts.refuse?.includes(to)) return say("550 no such user");
        mail.to.push(to);
        return say("250 ok");
      }
      if (up === "DATA") {
        data = true;
        return say("354 go ahead");
      }
      return say("502 unknown command");
    };
    socket.on("data", (d) => {
      buffer += d.toString("latin1");
      for (;;) {
        if (data) {
          const end = buffer.indexOf("\r\n.\r\n");
          if (end < 0) return;
          const raw = buffer.slice(0, end + 2).replace(/(^|\r\n)\.\./g, "$1.");
          buffer = buffer.slice(end + 5);
          data = false;
          if (opts.rejectData) {
            say("554 looks like spam");
            continue;
          }
          out.sent.push({ ...mail, raw });
          if (opts.dropAfterData) return socket.destroy();
          say("250 queued");
          continue;
        }
        const at = buffer.indexOf("\r\n");
        if (at < 0) return;
        const line = buffer.slice(0, at);
        buffer = buffer.slice(at + 2);
        handle(line);
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, opts.listen ?? "127.0.0.1", () => r()));
  out.port = (server.address() as net.AddressInfo).port;
  out.close = () =>
    new Promise<void>((r) => {
      for (const s of sockets) s.destroy();
      server.close(() => r());
    });
  return out;
}
