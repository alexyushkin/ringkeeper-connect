// Email (IMAP) sending: off unless the person ticks "Allow sending", and then sent once, to the
// people named, with a copy in Sent. Everything goes to stand-in servers on this computer.
import fs from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, describe, expect, it } from "vitest";
import { CatalogActions, checkKeyWithVendor } from "../apps/desktop/src/main/catalog.js";
import { shownFields } from "../apps/desktop/src/renderer/shown-fields.js";
import { catalog, findService } from "../packages/catalog/src/index.js";
import { BUILTIN_TOOLS_COMMAND } from "../packages/gateway/src/config.js";
import { Gateway } from "../packages/gateway/src/gateway.js";
import { actionKind, knownRead, type ClientGuard } from "../packages/gateway/src/guard.js";
import { mcpUrl, newToken } from "../packages/gateway/src/runtime.js";
import { ClientStore, secretOAuthStore } from "../packages/gateway/src/store/client-store.js";
import { SecretStore } from "../packages/gateway/src/store/secrets.js";
import { changeHeaders } from "../packages/tools/src/email/mime.js";
import { checkMailbox, emailImap, emailSettings, usualOutgoingHost } from "../packages/tools/src/email/service.js";
import { allowedTools } from "../packages/tools/src/server.js";
import { fakeImap, folder, message, type FakeImap } from "./fake-imap.js";
import { fakeSmtp, type FakeSmtp, type FakeSmtpOptions } from "./fake-smtp.js";

const cleanups: Array<() => Promise<unknown> | void> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

const SENDS = ["send_email", "send_reply", "send_draft"];
const PASSWORD = "app-pass-1234";

async function servers(smtp: FakeSmtpOptions = {}, imap: Parameters<typeof fakeImap>[0] = {}) {
  const m = await fakeImap(imap);
  const o = await fakeSmtp(smtp);
  cleanups.push(() => m.close(), () => o.close());
  return { m, o };
}
function env(m: FakeImap, o: FakeSmtp, extra: Record<string, string> = {}): Record<string, string> {
  return {
    IMAP_HOST: "127.0.0.1", IMAP_PORT: String(m.port), IMAP_SSL: "off", EMAIL_ADDRESS: "alex@example.com", EMAIL_NAME: "Alex Smith", EMAIL_APP_PASSWORD: PASSWORD,
    EMAIL_SENDING: "on", SMTP_HOST: "127.0.0.1", SMTP_PORT: String(o.port), ...extra,
  };
}
const run = (name: string, args: Record<string, unknown>, e: Record<string, string>) =>
  emailImap.tools.find((t) => t.name === name)!.run(args, { token: "", fetch, base: (_n, f) => f, env: e }) as Promise<Record<string, any>>;
const inFolder = (m: FakeImap, name: string) => m.folders.find((f) => f.name === name)!.messages;
const HELLO = { to: ["Ann <ann@example.com>"], subject: "Hello", body: "Hi Ann" };

describe("sending is off unless allowed", () => {
  it("offers no send action until the setting is exactly on, so existing mailboxes don't change", () => {
    const offered = (e: Record<string, string>) => allowedTools(emailImap, new Set(), e).map((t) => t.name).filter((n) => SENDS.includes(n));
    for (const e of [{}, { EMAIL_SENDING: "" }, { EMAIL_SENDING: "off" }, { EMAIL_SENDING: "yes" }, { EMAIL_SENDING: "{{EMAIL_SENDING}}" }] as Array<Record<string, string>>) expect(offered(e), JSON.stringify(e)).toEqual([]);
    expect(offered({ EMAIL_SENDING: "on" })).toEqual(SENDS);
  });

  it("refuses a send that's called anyway, and never reaches the outgoing server", async () => {
    const { m, o } = await servers({}, { folders: [folder("INBOX", undefined, [message(1, { From: "ann@example.com" }, [])]), folder("Drafts", "\\Drafts", [message(1, { To: "ann@example.com" })])] });
    const off = env(m, o, { EMAIL_SENDING: "off" });
    for (const [name, args] of [["send_email", HELLO], ["send_reply", { id: "INBOX:1700000000:1", body: "x" }], ["send_draft", { id: "1700000000:1" }]] as const)
      await expect(run(name, args, off), name).rejects.toThrow(/Sending is off.*nothing was sent.*Allow sending/);
    expect(o.commands).toEqual([]);
    expect(inFolder(m, "Drafts")).toHaveLength(1);
  });

  it("counts as a change, never as looking", () => {
    for (const name of SENDS) {
      expect(actionKind({ name }), name).toBe("change");
      expect(knownRead({ name }), name).toBe(false);
    }
  });
});

describe("sending", () => {
  it("sends a new email once, to everyone, with Bcc hidden from the others and a copy in Sent", async () => {
    const { m, o } = await servers();
    const r = await run("send_email", { to: ["Ann <ann@example.com>"], cc: ["bob@example.com"], bcc: ["cat@example.com", "ann@example.com"], subject: "Привет", body: "Hi\n.\n..dots\nend" }, env(m, o));
    expect(r).toMatchObject({ sent: true, copy_in: "Sent", subject: "Привет" });
    expect(o.sent).toHaveLength(1);
    expect(o.sent[0]).toMatchObject({ from: "alex@example.com", to: ["ann@example.com", "bob@example.com", "cat@example.com"] });
    expect(o.sent[0]!.raw).not.toMatch(/bcc|cat@/i);
    expect(o.sent[0]!.raw).toContain("Hi\r\n.\r\n..dots\r\nend");
    expect(inFolder(m, "Sent")).toHaveLength(1);
    expect(inFolder(m, "Sent")[0]!.flags).toEqual(["\\Seen"]);
    expect(inFolder(m, "Sent")[0]!.raw).toContain("Bcc: cat@example.com");
    expect(inFolder(m, "Drafts")).toHaveLength(0);
  });

  it("sends a reply in the same conversation", async () => {
    const inbox = [message(7, { From: "Ann <ann@example.com>", To: "alex@example.com, bob@example.com", Subject: "Quote", "Message-ID": "<q1@example.com>" }, [], "How much?")];
    const { m, o } = await servers({}, { folders: [folder("INBOX", undefined, inbox), folder("Drafts", "\\Drafts"), folder("Sent", "\\Sent")] });
    const r = await run("send_reply", { id: "INBOX:1700000000:7", body: "$10", reply_all: true }, env(m, o));
    expect(r).toMatchObject({ sent: true, subject: "Re: Quote" });
    expect(o.sent[0]!.to).toEqual(["ann@example.com", "bob@example.com"]);
    expect(o.sent[0]!.raw).toContain("In-Reply-To: <q1@example.com>");
    expect(o.sent[0]!.raw).toContain("> How much?");
    expect(inbox[0]!.flags).toEqual([]);
  });

  it("sends a saved draft as it is, dated now, then takes it out of Drafts", async () => {
    const { m, o } = await servers();
    const e = env(m, o);
    const saved = await run("save_draft", { ...HELLO, bcc: ["cat@example.com"] }, e);
    m.folders[1]!.messages[0]!.raw = m.folders[1]!.messages[0]!.raw.replace(/^Date: .*$/m, "Date: Tue, 01 Dec 2026 07:00:00 +0000");
    const r = await run("send_draft", { id: saved.id }, e);
    expect(r).toMatchObject({ sent: true, subject: "Hello" });
    expect(o.sent[0]!.to).toEqual(["ann@example.com", "cat@example.com"]);
    expect(o.sent[0]!.raw).not.toMatch(/bcc|01 Dec 2026/i);
    expect(o.sent[0]!.raw).toContain(`Message-ID: ${saved.message_id}`);
    expect(inFolder(m, "Drafts")).toHaveLength(0);
    expect(inFolder(m, "Sent")).toHaveLength(1);
  });

  it("won't send a draft with no one to send it to, a stale id, or a message that isn't a draft", async () => {
    const { m, o } = await servers({}, { folders: [folder("INBOX"), folder("Drafts", "\\Drafts", [message(1, { Subject: "x" }), message(2, { To: "ann@example.com" }, ["\\Seen"])])] });
    const e = env(m, o);
    await expect(run("send_draft", { id: "1700000000:1" }, e)).rejects.toThrow(/doesn't say who it's to.*nothing was sent/);
    await expect(run("send_draft", { id: "1700000000:2" }, e)).rejects.toThrow(/isn't marked as a draft/);
    await expect(run("send_draft", { id: "1600000000:1" }, e)).rejects.toThrow(/nothing was sent/);
    expect(o.sent).toEqual([]);
    expect(inFolder(m, "Drafts")).toHaveLength(2);
  });

  it("sends to no one when one address is refused, and files nothing", async () => {
    const { m, o } = await servers({ refuse: ["bob@example.com"] });
    await expect(run("send_email", { ...HELLO, cc: ["bob@example.com"] }, env(m, o))).rejects.toThrow(/bob@example.com, so nothing was sent to anyone/);
    expect(o.sent).toEqual([]);
    expect(inFolder(m, "Sent")).toHaveLength(0);
  });

  it("keeps the draft when the server refuses the message", async () => {
    const { m, o } = await servers({ rejectData: true });
    const e = env(m, o);
    const saved = await run("save_draft", HELLO, e);
    await expect(run("send_draft", { id: saved.id }, e)).rejects.toThrow(/refused the message. Nothing was sent.*spam/);
    expect(inFolder(m, "Drafts")).toHaveLength(1);
  });

  it("says it may have gone when the line breaks after handing over, so it isn't sent twice", async () => {
    const { m, o } = await servers({ dropAfterData: true });
    await expect(run("send_email", HELLO, env(m, o))).rejects.toThrow(/may or may not have been sent. Don't send it again/);
  });

  it("still says it was sent when the copy can't be filed", async () => {
    const { m, o } = await servers({}, { folders: [folder("INBOX"), folder("Drafts", "\\Drafts")] });
    const r = await run("send_email", HELLO, env(m, o));
    expect(r).toMatchObject({ sent: true });
    expect(r.copy_in).toBeUndefined();
    expect(r.note).toMatch(/Don't send it again/);
    expect(o.sent).toHaveLength(1);
  });

  it("doesn't let an address or subject add commands or headers", async () => {
    const { m, o } = await servers();
    const e = env(m, o);
    await expect(run("send_email", { ...HELLO, to: ["ann@example.com>\r\nRCPT TO:<eve@example.com"] }, e)).rejects.toThrow(/isn't a valid email/);
    await run("send_email", { ...HELLO, subject: "Hi\r\nBcc: eve@example.com" }, e);
    expect(o.sent).toHaveLength(1);
    expect(o.sent[0]!.to).toEqual(["ann@example.com"]);
    expect(o.sent[0]!.raw).not.toMatch(/^Bcc:/m);
  });

  it("signs in with the older way when that's all the server has, and never repeats the password", async () => {
    const { m, o } = await servers({ offers: ["AUTH LOGIN"] });
    expect(await run("send_email", HELLO, env(m, o))).toMatchObject({ sent: true });
    const wrong = await servers({ password: "different" });
    const err = await run("send_email", HELLO, env(wrong.m, wrong.o)).catch((x: Error) => x.message);
    expect(err).toMatch(/didn't accept alex@example.com with that app password/);
    expect(err).not.toContain(PASSWORD);
  });

  it("never sends the password over a line that isn't encrypted to another computer", async () => {
    // 0.0.0.0 reaches this computer on Windows, Mac and Linux, and the tool treats it as another
    // one. (127.0.0.2 would too, but a Mac never answers there.)
    const { m, o } = await servers({ listen: "0.0.0.0" });
    await expect(run("send_email", HELLO, env(m, o, { SMTP_HOST: "0.0.0.0" }))).rejects.toThrow(/password wasn't sent/);
    expect(o.commands.some((c) => c.startsWith("AUTH"))).toBe(false);
  }, 20_000);
});

describe("settings", () => {
  it("finds the usual outgoing server, and leaves it out while sending is off", () => {
    expect(usualOutgoingHost("imap.example.com")).toBe("smtp.example.com");
    expect(usualOutgoingHost("mail.privateemail.com")).toBe("mail.privateemail.com");
    const e = { IMAP_HOST: "imap.example.com", EMAIL_ADDRESS: "a@example.com", EMAIL_APP_PASSWORD: "x" };
    expect(emailSettings(e).outgoing).toBeUndefined();
    expect(emailSettings({ ...e, EMAIL_SENDING: "on" }).outgoing).toMatchObject({ host: "smtp.example.com", port: 465 });
    expect(() => emailSettings({ ...e, EMAIL_SENDING: "on", SMTP_PORT: "no" })).toThrow(/outgoing mail/);
  });

  it("Test connection signs in to the outgoing server only when sending is allowed, and sends nothing", async () => {
    const { m, o } = await servers();
    expect((await checkMailbox(env(m, o, { EMAIL_SENDING: "off" }))).message).not.toMatch(/Sending/);
    expect(o.signIns).toBe(0);
    expect(await checkMailbox(env(m, o))).toMatchObject({ ok: true, message: expect.stringMatching(/Sending is ready too/) });
    expect(o).toMatchObject({ signIns: 1, sent: [] });
    const bad = await servers({ password: "different" });
    expect(await checkMailbox(env(bad.m, bad.o))).toMatchObject({ ok: false, reached: true, message: expect.stringMatching(/outgoing mail server/) });
  });

  it("the form shows the outgoing server only while the box is ticked, and the box starts empty", () => {
    const fields = findService("email_imap")!.options[0]!.fields;
    const ids = (sending?: string) => shownFields(fields, (id) => (id === "EMAIL_SENDING" ? sending : undefined)).map((f) => f.id);
    expect(fields.find((f) => f.id === "EMAIL_SENDING")).toMatchObject({ tick: true, default: "off", label: "Allow sending" });
    expect(ids()).not.toContain("SMTP_HOST");
    expect(ids("off")).not.toContain("SMTP_PORT");
    expect(ids("on")).toEqual(expect.arrayContaining(["EMAIL_SENDING", "SMTP_HOST", "SMTP_PORT"]));
    expect(catalog.services.flatMap((s) => s.options).flatMap((o) => o.fields).filter((f) => f.tick)).toHaveLength(1);
  });

  it("a header change leaves the rest of the message byte for byte", () => {
    const raw = Buffer.from("To: a@b.co\r\nBCC: x@y.co,\r\n z@y.co\r\nSubject: hi\r\n\r\nBcc: in the body \xe9\r\n", "latin1");
    expect(changeHeaders(raw, ["bcc"]).toString("latin1")).toBe("To: a@b.co\r\nSubject: hi\r\n\r\nBcc: in the body \xe9\r\n");
  });
});

describe("allowing it on a mailbox added before", () => {
  async function saved() {
    const dir = fs.mkdtempSync(join(tmpdir(), "rk-email-send-"));
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    const flip = (b: Buffer) => Buffer.from(b.map((x) => x ^ 0x5a));
    const secrets = new SecretStore(join(dir, "secrets.json"), { isAvailable: () => true, encrypt: (s) => flip(Buffer.from(s, "utf8")), decrypt: (b) => flip(b).toString("utf8") });
    const store = new ClientStore(join(dir, "clients.json"), secrets);
    const checked: Array<Record<string, string>> = [];
    let answer = { ok: true, message: "", expiresAt: null, reached: true };
    const actions = new CatalogActions({
      store,
      gateway: () => ({ applyConfig: () => {}, restartConnection: () => {} }) as never,
      oauthStore: secretOAuthStore(secrets),
      openExternal: () => {},
      showSignInLink: () => {},
      onChange: () => {},
      checkKey: async (_c: string, _k: string, settings: Record<string, string>) => (checked.push(settings), answer),
    } as never);
    const acme = store.addClient("Acme");
    // As 0.2.31 saved it: no word about sending.
    const conn = store.addConnection(acme.id, {
      kind: "local", name: "Email (IMAP)", command: "ringkeeper-tools", args: ["email-imap"],
      fields: [
        { name: "IMAP_HOST", value: "mail.example.com", secret: false }, { name: "IMAP_PORT", value: "993", secret: false }, { name: "IMAP_SSL", value: "on", secret: false },
        { name: "EMAIL_ADDRESS", value: "alex@example.com", secret: false }, { name: "EMAIL_APP_PASSWORD", value: PASSWORD, secret: true },
      ],
    });
    const sending = () => store.view(acme.id)!.connections[0]!.fields.find((f) => f.name === "EMAIL_SENDING")?.value;
    return { store, actions, acme, conn, checked, sending, answers: (a: Partial<typeof answer>) => (answer = { ...answer, ...a }) };
  }

  it("ticking it tests the outgoing server with the saved password first; the password stays saved and hidden", async () => {
    const t = await saved();
    expect(t.sending()).toBeUndefined();
    await t.actions.editBuiltInChecked(t.acme.id, t.conn.id, "Email (IMAP)", undefined, { EMAIL_SENDING: "on" });
    expect(t.checked).toHaveLength(1);
    expect(t.checked[0]).toMatchObject({ EMAIL_SENDING: "on", EMAIL_APP_PASSWORD: PASSWORD });
    expect(t.sending()).toBe("on");
    expect(JSON.stringify(t.store.view(t.acme.id))).not.toContain(PASSWORD);
  });

  it("isn't turned on when the outgoing server refuses, and can always be turned off", async () => {
    const t = await saved();
    t.answers({ ok: false, message: "The outgoing mail server didn't accept it." });
    await expect(t.actions.editBuiltInChecked(t.acme.id, t.conn.id, "Email (IMAP)", undefined, { EMAIL_SENDING: "on" })).rejects.toThrow(/outgoing/);
    expect(t.sending()).toBeUndefined();
    t.answers({ ok: true });
    await t.actions.editBuiltInChecked(t.acme.id, t.conn.id, "Email (IMAP)", undefined, { EMAIL_SENDING: "on" });
    t.answers({ ok: false });
    await t.actions.editBuiltInChecked(t.acme.id, t.conn.id, "Email (IMAP)", undefined, { EMAIL_SENDING: "off" });
    expect(t.sending()).toBe("off");
  });

  it("the real check says which server refused", async () => {
    const { m, o } = await servers({ password: "different" });
    expect(await checkKeyWithVendor("imap-login", PASSWORD, fetch, env(m, o))).toMatchObject({ ok: false, message: expect.stringMatching(/outgoing mail server/) });
  });
});

describe("through Ringkeeper Connect, the client's rules apply", () => {
  async function via(e: Record<string, string>, guard: ClientGuard) {
    const token = newToken();
    const port = await new Promise<number>((r) => {
      const s = net.createServer().listen(0, "127.0.0.1", () => {
        const p = (s.address() as net.AddressInfo).port;
        s.close(() => r(p));
      });
    });
    const gateway = new Gateway({
      config: { clients: [{ id: "acme", name: "Acme", guard, connections: [{ id: "email", name: "Email (IMAP)", command: BUILTIN_TOOLS_COMMAND, args: ["email-imap"], env: e }] }], options: { requireClientArg: false } },
      activeClientId: "acme",
      token,
      port,
      upstreamEnv: { toolsProgram: join(resolve("dist"), "tools.mjs"), approve: async () => false },
    });
    await gateway.start();
    cleanups.push(() => gateway.stop());
    const mcp = new Client({ name: "claude-ai", version: "1" });
    await mcp.connect(new StreamableHTTPClientTransport(new URL(mcpUrl(gateway.port)), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
    cleanups.push(() => mcp.close());
    return async (tool: string, args: Record<string, unknown>) => {
      const r = (await mcp.callTool({ name: "ringkeeper_call_tool", arguments: { tool: `email__${tool}`, arguments: args } })) as CallToolResult;
      return { error: !!r.isError, text: r.content.map((c) => (c.type === "text" ? c.text : "")).join("\n") };
    };
  }

  it("sends where it's allowed, not on a Look only client, and has no such action while it's off", async () => {
    const { m, o } = await servers();
    const ok = await (await via(env(m, o), "ask_delete"))("send_email", HELLO);
    expect(ok.error, ok.text).toBe(false);
    expect(o.sent).toHaveLength(1);
    const look = await (await via(env(m, o), "look_only"))("send_email", HELLO);
    expect(look.text).toMatch(/Look only/);
    const off = await (await via(env(m, o, { EMAIL_SENDING: "off" }), "free"))("send_email", HELLO);
    expect(off.error).toBe(true);
    expect(o.sent).toHaveLength(1);
  }, 90_000);
});
