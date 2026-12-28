// Email (IMAP): building a draft as a proper email, and saving, listing and deleting drafts in a
// stand-in mailbox. Sending, off unless the person allows it, is in email-sending.test.ts.
import fs from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildDraft, cleanAddress, decodeWords, encodeWords, parseRecipients, quotedPrintable } from "../packages/tools/src/email/mime.js";
import { decodeFolderName, encodeFolderName, parseValues, plainLoginAllowed } from "../packages/tools/src/email/imap.js";
import { checkMailbox, emailImap } from "../packages/tools/src/email/service.js";
import { actionKind } from "../packages/gateway/src/guard.js";
import { allowedTools } from "../packages/tools/src/server.js";
import { SERVICES } from "../packages/tools/src/index.js";
import { catalog, optionSettings, validateCatalog } from "../packages/catalog/src/index.js";
import { fakeImap, folder, message, type FakeImap } from "./fake-imap.js";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

const NOW = new Date("2026-12-08T12:05:09Z");

/** Undoes quoted-printable, to check the body comes back exactly. */
function unQP(s: string): string {
  const bytes: number[] = [];
  const text = s.replace(/=\r\n/g, "");
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "=" && /^[0-9A-F]{2}$/.test(text.slice(i + 1, i + 3))) {
      bytes.push(parseInt(text.slice(i + 1, i + 3), 16));
      i += 2;
    } else bytes.push(...Buffer.from(text[i]!, "utf8"));
  }
  return Buffer.from(bytes).toString("utf8");
}

function split(raw: string) {
  const at = raw.indexOf("\r\n\r\n");
  const head = raw.slice(0, at);
  const headers: Record<string, string> = {};
  for (const line of head.replace(/\r\n[ \t]+/g, " ").split("\r\n")) headers[line.slice(0, line.indexOf(":")).toLowerCase()] = line.slice(line.indexOf(":") + 1).trim();
  return { head, headers, body: raw.slice(at + 4) };
}

describe("building a draft", () => {
  it("makes a plain English email with every header a draft needs, lines ending in CRLF", () => {
    const d = buildDraft({ fromAddress: "alex@permits.llc", fromName: "Alex Yushkin", to: ["ann@example.com"], subject: "Permit status", text: "Hi Ann,\nAll set.\n" }, NOW, "id-1");
    const { headers, body } = split(d.raw);
    expect(d.messageId).toBe("<id-1@permits.llc>");
    expect(headers["message-id"]).toBe("<id-1@permits.llc>");
    expect(headers.date).toBe(d.date);
    expect(Date.parse(headers.date!)).toBe(NOW.getTime());
    expect(headers.from).toBe("Alex Yushkin <alex@permits.llc>");
    expect(headers.to).toBe("ann@example.com");
    expect(headers.subject).toBe("Permit status");
    expect(headers["mime-version"]).toBe("1.0");
    expect(headers["content-type"]).toBe("text/plain; charset=utf-8");
    expect(headers["content-transfer-encoding"]).toBe("7bit");
    expect(body).toBe("Hi Ann,\r\nAll set.\r\n\r\n");
    expect(d.raw.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
  });

  it("encodes non-English names, subjects and text so they arrive exactly as written", () => {
    const subject = "Разрешение на строительство — готово ✅ (Ñandú, 東京)";
    const text = "Здравствуйте, Анна!\nВсё готово: café, naïve, 東京.\nA line with trailing spaces   \n" + "x".repeat(120);
    const d = buildDraft({ fromAddress: "alex@permits.llc", fromName: "Алексей Юшкин", to: ["Анна Петрова <anna@example.com>"], subject, text }, NOW, "id-2");
    const { head, headers, body } = split(d.raw);
    expect(decodeWords(headers.subject!)).toBe(subject);
    expect(decodeWords(headers.from!)).toBe("Алексей Юшкин <alex@permits.llc>");
    expect(decodeWords(headers.to!)).toBe("Анна Петрова <anna@example.com>");
    // Each encoded word fits (75), and every header line stays short.
    for (const w of head.match(/=\?[^?]+\?B\?[^?]*\?=/g) ?? []) expect(w.length).toBeLessThanOrEqual(75);
    for (const line of head.split("\r\n")) expect(line.length).toBeLessThanOrEqual(998);
    expect(head).not.toMatch(/[^\x00-\x7f]/);
    expect(headers["content-transfer-encoding"]).toBe("quoted-printable");
    for (const line of body.split("\r\n")) expect(line.length).toBeLessThanOrEqual(76);
    expect(unQP(body)).toBe(`${text.replace(/\n/g, "\r\n")}\r\n`);
  });

  it("never splits a character across encoded words", () => {
    const long = "🙂".repeat(40) + "ж".repeat(40);
    const enc = encodeWords(long);
    for (const w of enc.split("\r\n ")) expect(Buffer.from(w.slice(10, -2), "base64").toString("utf8")).not.toContain("�");
    expect(decodeWords(enc.replace(/\r\n /g, " "))).toBe(long);
  });

  it("keeps quoted-printable lines short without breaking an escape", () => {
    const qp = quotedPrintable("é".repeat(60));
    for (const line of qp.split("\r\n")) {
      expect(line.length).toBeLessThanOrEqual(76);
      expect(line.replace(/=$/, "")).not.toMatch(/=[0-9A-F]?$/);
    }
    expect(unQP(qp)).toBe("é".repeat(60));
  });

  it("adds Cc and Bcc, quotes names with commas, and makes non-English domains ASCII", () => {
    const d = buildDraft(
      { fromAddress: "alex@permits.llc", to: ['"Lee, Ann" <ann@example.com>', "bob@bücher.de"], cc: "carol@example.com; dan@example.com", bcc: ["eve@example.com"], subject: "Hi", text: "x" },
      NOW,
      "id-3",
    );
    const { headers } = split(d.raw);
    expect(headers.from).toBe("alex@permits.llc");
    expect(headers.to).toBe('"Lee, Ann" <ann@example.com>, bob@xn--bcher-kva.de');
    expect(headers.cc).toBe("carol@example.com, dan@example.com");
    // A draft keeps Bcc, so the mail app sends to them when the person sends it.
    expect(headers.bcc).toBe("eve@example.com");
  });

  it("threads a reply with In-Reply-To and References", () => {
    const d = buildDraft({ fromAddress: "alex@permits.llc", to: ["ann@example.com"], subject: "Re: Permit", text: "Thanks", inReplyTo: "abc.123@mail.example.com" }, NOW, "id-4");
    const { headers } = split(d.raw);
    expect(headers["in-reply-to"]).toBe("<abc.123@mail.example.com>");
    expect(headers.references).toBe("<abc.123@mail.example.com>");
  });

  it("refuses addresses that aren't addresses, and a draft to nobody", () => {
    expect(() => cleanAddress("not an address")).toThrow(/isn't a valid email/);
    expect(() => parseRecipients(["ann@example.com", "Bob <bob@>"], "To")).toThrow(/isn't a valid email To address/);
    expect(() => buildDraft({ fromAddress: "alex@permits.llc", to: [], subject: "x", text: "x" })).toThrow(/at least one address/);
    expect(() => buildDraft({ fromAddress: "alex@permits.llc", to: ["a@b.co"], subject: "x\r\nBcc: evil@x.com", text: "x" }).raw).not.toThrow();
    const injected = buildDraft({ fromAddress: "alex@permits.llc", to: ["a@b.co"], subject: "x\r\nBcc: evil@x.com", text: "x" }, NOW, "id-5");
    expect(split(injected.raw).headers.bcc).toBeUndefined();
    expect(() => buildDraft({ fromAddress: "alex@permits.llc", to: ["a@b.co"], subject: "x", text: "x", inReplyTo: "no brackets or at" })).toThrow(/isn't a Message-ID/);
  });
});

describe("IMAP details", () => {
  it("reads folder names in modified UTF-7 both ways", () => {
    for (const name of ["Drafts", "Entwürfe", "Черновики", "R&D", "下書き"]) expect(decodeFolderName(encodeFolderName(name))).toBe(name);
    expect(encodeFolderName("Entwürfe")).toBe("Entw&APw-rfe");
    expect(decodeFolderName("&BCcENQRABD0EPgQyBDgEOgQ4-")).toBe("Черновики");
  });

  it("parses lists, quoted strings, NIL, literals and bracketed sections", () => {
    expect(parseValues('* LIST (\\HasNoChildren \\Drafts) "." "Drafts"', [])).toEqual(["*", "LIST", ["\\HasNoChildren", "\\Drafts"], ".", "Drafts"]);
    expect(parseValues("* 1 FETCH (UID 7 FLAGS () BODY[HEADER.FIELDS (SUBJECT)] \u00000\u0000)", ["Subject: Hi\r\n\r\n"])).toEqual(["*", "1", "FETCH", ["UID", "7", "FLAGS", [], "BODY[HEADER.FIELDS (SUBJECT)]", "Subject: Hi\r\n\r\n"]]);
    expect(parseValues('* LIST () NIL "a \\"b\\""', [])).toEqual(["*", "LIST", [], null, 'a "b"']);
  });
});

// ---------- the tool, against a stand-in mailbox ----------

async function mailbox(opts: Parameters<typeof fakeImap>[0] = {}): Promise<FakeImap> {
  const m = await fakeImap(opts);
  cleanups.push(() => m.close());
  return m;
}

function ctx(m: FakeImap, extra: Record<string, string> = {}) {
  return {
    token: "",
    fetch,
    base: (_n: string, f: string) => f,
    env: { IMAP_HOST: "127.0.0.1", IMAP_PORT: String(m.port), IMAP_SSL: "off", EMAIL_ADDRESS: "alex@example.com", EMAIL_NAME: "Alex Smith", EMAIL_APP_PASSWORD: "app-pass-1234", ...extra },
  };
}
const tool = (name: string) => emailImap.tools.find((t) => t.name === name)!;
type Saved = { id: string; message_id: string; date: string; folder: string };

describe("Email (IMAP) in a mailbox", () => {
  it("saves a draft into the folder the server marks as Drafts, marked as a draft and read, and says where", async () => {
    const m = await mailbox({ folders: [folder("INBOX"), folder("Brouillons", "\\Drafts"), folder("Drafts")] });
    const saved = (await tool("save_draft").run({ to: ["Ann <ann@example.com>"], subject: "Hello", body: "Hi Ann" }, ctx(m))) as Saved;
    const drafts = m.folders.find((f) => f.name === "Brouillons")!;
    expect(drafts.messages).toHaveLength(1);
    expect(drafts.messages[0]!.flags).toEqual(["\\Draft", "\\Seen"]);
    expect(m.folders.find((f) => f.name === "Drafts")!.messages).toHaveLength(0);
    expect(saved).toMatchObject({ id: `1700000000:${drafts.messages[0]!.uid}`, folder: "Brouillons" });
    expect(saved.message_id).toMatch(/^<[0-9a-f-]+@example\.com>$/);
    const raw = drafts.messages[0]!.raw;
    expect(raw).toContain(`Message-ID: ${saved.message_id}`);
    expect(raw).toContain(`Date: ${saved.date}`);
    expect(raw).toContain("From: Alex Smith <alex@example.com>");
    expect(m.commands).toContain("LOGIN ***");
  });

  it("uses the folder named in the settings, and says which exist when it's wrong", async () => {
    const m = await mailbox({ folders: [folder("INBOX"), folder("Drafts", "\\Drafts"), folder("Outreach drafts")] });
    await tool("save_draft").run({ to: ["ann@example.com"], subject: "x", body: "x" }, ctx(m, { DRAFTS_FOLDER: "outreach drafts" }));
    expect(m.folders.find((f) => f.name === "Outreach drafts")!.messages).toHaveLength(1);
    await expect(tool("save_draft").run({ to: ["ann@example.com"], subject: "x", body: "x" }, ctx(m, { DRAFTS_FOLDER: "Nope" }))).rejects.toThrow(/no folder called "Nope".*INBOX, Drafts, Outreach drafts/);
  });

  it("finds Drafts by name on a server without special-use flags, and finds the new draft's id without UIDPLUS or LITERAL+", async () => {
    const m = await mailbox({ caps: [], folders: [folder("INBOX"), folder("INBOX.Drafts")] });
    const saved = (await tool("save_draft").run({ to: ["ann@example.com"], subject: "x", body: "x" }, ctx(m))) as Saved;
    expect(saved.id).toBe("1700000000:1");
    expect(m.folders[1]!.messages).toHaveLength(1);
  });

  it("lists the newest drafts first, up to the limit (50 to begin with)", async () => {
    const msgs = Array.from({ length: 60 }, (_, i) =>
      message(i + 1, { Date: new Date(Date.UTC(2026, 11, 1, 0, i)).toUTCString().replace("GMT", "+0000"), Subject: `Draft ${i + 1}`, To: "ann@example.com", "Message-ID": `<d${i + 1}@x>` }),
    );
    const m = await mailbox({ folders: [folder("INBOX"), folder("Drafts", "\\Drafts", msgs)] });
    const all = (await tool("list_drafts").run({}, ctx(m))) as { count: number; drafts: Array<{ id: string; subject: string; to: string; date: string }> };
    expect(all.count).toBe(50);
    expect(all.drafts[0]).toMatchObject({ id: "1700000000:60", subject: "Draft 60", to: "ann@example.com" });
    expect(all.drafts.at(-1)!.subject).toBe("Draft 11");
    const few = (await tool("list_drafts").run({ limit: 3 }, ctx(m))) as { drafts: Array<{ subject: string }> };
    expect(few.drafts.map((d) => d.subject)).toEqual(["Draft 60", "Draft 59", "Draft 58"]);
    // Listing only looks.
    expect(m.commands.some((c) => /^(SELECT|UID STORE|UID EXPUNGE|APPEND)/i.test(c))).toBe(false);
  });

  it("deletes only a message in the Drafts folder marked as a draft, and refuses any other id", async () => {
    const m = await mailbox({
      folders: [
        folder("INBOX", undefined, [message(1, { Subject: "Real mail" }, ["\\Seen"]), message(2, { Subject: "Also inbox" }, ["\\Draft"])]),
        folder("Drafts", "\\Drafts", [message(1, { Subject: "Old draft" }), message(2, { Subject: "Not a draft" }, ["\\Seen"])]),
      ],
    });
    const del = (id: string) => tool("delete_draft").run({ id }, ctx(m));
    await expect(del("1700000000:2")).rejects.toThrow(/isn't marked as a draft, so it wasn't deleted/);
    await expect(del("1700000000:9")).rejects.toThrow(/no message with id 1700000000:9 in Drafts/);
    await expect(del("1699999999:1")).rejects.toThrow(/from before the Drafts folder changed/);
    await expect(del("INBOX:1")).rejects.toThrow(/isn't a draft id/);
    await expect(del("1")).rejects.toThrow(/isn't a draft id/);
    expect(await del("1700000000:1")).toMatchObject({ deleted: true, subject: "Old draft" });
    expect(m.folders[1]!.messages.map((x) => x.uid)).toEqual([2]);
    // The inbox is never touched, even where its UIDs are the same.
    expect(m.folders[0]!.messages).toHaveLength(2);
    expect(m.folders[0]!.messages.every((x) => !x.flags.includes("\\Deleted"))).toBe(true);
  });

  it("says plainly when the address or app password is wrong", async () => {
    const m = await mailbox();
    await expect(tool("list_drafts").run({}, ctx(m, { EMAIL_APP_PASSWORD: "wrong" }))).rejects.toThrow(/didn't accept alex@example.com with that app password/);
  });

  it("won't send a password over an unencrypted line to another computer", async () => {
    // Only this computer itself may be signed in to without encryption (SSL or STARTTLS).
    for (const host of ["mail.privateemail.com", "127.0.0.2", "10.0.0.5", "localhost.example.com"]) expect(plainLoginAllowed(host), host).toBe(false);
    for (const host of ["127.0.0.1", "localhost", "LOCALHOST", "::1"]) expect(plainLoginAllowed(host), host).toBe(true);
    const m = await mailbox();
    expect((await checkMailbox({ ...ctx(m).env, IMAP_HOST: "localhost" })).ok).toBe(true);
  });

  it("Test connection signs in and names the Drafts folder, changing nothing", async () => {
    const m = await mailbox();
    const r = await checkMailbox(ctx(m).env);
    expect(r).toEqual({ ok: true, reached: true, message: 'Signed in as alex@example.com. Drafts will be saved in "Drafts".' });
    expect(m.commands.some((c) => /^(APPEND|UID STORE|UID EXPUNGE)/i.test(c))).toBe(false);
    const bad = await checkMailbox({ ...ctx(m).env, EMAIL_APP_PASSWORD: "nope" });
    expect(bad).toMatchObject({ ok: false, reached: true });
    const nobody = await checkMailbox({ ...ctx(m).env, IMAP_HOST: "no-such-host.invalid" });
    expect(nobody).toMatchObject({ ok: false, reached: false });
    expect(nobody.message).toMatch(/Couldn't find the mail server no-such-host.invalid/);
  });
});

describe("what the tool is", () => {
  it("has these actions only until sending is allowed, none of them sending, each the right kind for the client's rules", () => {
    expect(SERVICES["email-imap"]).toBe(emailImap);
    expect(allowedTools(emailImap, new Set()).map((t) => t.name)).toEqual([
      "list_folders", "list_messages", "search_messages", "read_message", "draft_reply", "save_draft", "list_drafts", "delete_draft",
    ]);
    // Reading is allowed on a "Look only" client; anything that saves is not.
    for (const name of ["list_folders", "list_messages", "search_messages", "read_message", "list_drafts"]) expect(actionKind({ name }), name).toBe("read");
    for (const name of ["draft_reply", "save_draft"]) expect(actionKind({ name }), name).toBe("change");
    // So "Ask me before it deletes anything" asks first, and "Look only" refuses it.
    expect(actionKind({ name: "delete_draft" })).toBe("delete");
  });

  it("talks to an outgoing mail server in one place only, which service.ts uses only where sending is allowed", () => {
    const dir = resolve("packages/tools/src/email");
    for (const file of fs.readdirSync(dir).filter((f) => f !== "smtp.ts")) {
      const code = fs.readFileSync(join(dir, file), "utf8").replace(/\/\/.*$/gm, "");
      expect(code, file).not.toMatch(/nodemailer|sendmail|MAIL FROM|RCPT TO/);
    }
  });

  it("is on the card with Private Email filling in the server, and Test connection", () => {
    expect(validateCatalog(catalog)).toEqual([]);
    const service = catalog.services.find((s) => s.id === "email_imap")!;
    expect(service.name).toBe("Email (IMAP)");
    // Reading and replies were tried on a real Private Email mailbox on 2026-12-08, so no longer Beta.
    expect(service.beta).toBeUndefined();
    expect(service.notes!.join(" ")).toMatch(/can't send email unless you tick "Allow sending"/);
    const option = service.options[0]!;
    expect(option).toMatchObject({ kind: "local", command: "ringkeeper-tools", args: ["email-imap"], check: "imap-login" });
    expect(option.presets).toEqual([{ label: "Private Email (Namecheap)", values: { IMAP_HOST: "mail.privateemail.com", IMAP_PORT: "993", IMAP_SSL: "on", SMTP_HOST: "mail.privateemail.com", SMTP_PORT: "465" } }]);
    expect(option.fields.find((f) => f.id === "EMAIL_APP_PASSWORD")).toMatchObject({ secret: true, required: true });
    const settings = optionSettings(option, { IMAP_HOST: "mail.privateemail.com", EMAIL_ADDRESS: "alex@permits.llc", EMAIL_APP_PASSWORD: "x" });
    expect(settings).toEqual({ IMAP_HOST: "mail.privateemail.com", IMAP_PORT: "993", IMAP_SSL: "on", EMAIL_ADDRESS: "alex@permits.llc", EMAIL_NAME: "", EMAIL_APP_PASSWORD: "x", DRAFTS_FOLDER: "", EMAIL_SENDING: "off", SMTP_HOST: "", SMTP_PORT: "465" });
    expect(() => optionSettings(option, { IMAP_HOST: "h", EMAIL_ADDRESS: "a@b.co", EMAIL_APP_PASSWORD: "x", IMAP_SSL: "maybe" })).toThrow(/Choose one of the options/);
    // The address check takes any plain address (0.2.20's refused one with an "s" before the @).
    const address = new RegExp(option.fields.find((f) => f.id === "EMAIL_ADDRESS")!.pattern!);
    for (const ok of ["sales@acme.com", "alex@permits.llc", "first.last+tag@sub.example.co.uk"]) expect(address.test(ok), ok).toBe(true);
    for (const bad of ["sales", "a b@x.co", "a@nodot", "@x.co"]) expect(address.test(bad), bad).toBe(false);
  });
});

// ---------- through the gateway: the client's rules apply ----------

import net from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { Gateway } from "../packages/gateway/src/gateway.js";
import { BUILTIN_TOOLS_COMMAND, type ClientConfig } from "../packages/gateway/src/config.js";
import type { ClientGuard } from "../packages/gateway/src/guard.js";
import { mcpUrl, newToken } from "../packages/gateway/src/runtime.js";

async function freePort(): Promise<number> {
  return new Promise((r) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => r(p));
    });
  });
}

async function viaGateway(m: FakeImap, guard: ClientGuard, answer: boolean) {
  const asked: string[] = [];
  const client: ClientConfig = {
    id: "acme",
    name: "Acme",
    guard,
    connections: [{ id: "email", name: "Email (IMAP)", command: BUILTIN_TOOLS_COMMAND, args: ["email-imap"], env: ctx(m).env as Record<string, string> }],
  };
  const token = newToken();
  const gateway = new Gateway({
    config: { clients: [client], options: { requireClientArg: false } },
    activeClientId: "acme",
    token,
    port: await freePort(),
    upstreamEnv: {
      toolsProgram: join(resolve("dist"), "tools.mjs"),
      approve: async (q) => {
        asked.push(q.message);
        return answer;
      },
    },
  });
  await gateway.start();
  cleanups.push(() => gateway.stop());
  const mcp = new Client({ name: "claude-ai", version: "1" });
  await mcp.connect(new StreamableHTTPClientTransport(new URL(mcpUrl(gateway.port)), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  cleanups.push(() => mcp.close());
  const call = async (tool: string, args: Record<string, unknown>) =>
    (await mcp.callTool({ name: "ringkeeper_call_tool", arguments: { tool: `email__${tool}`, arguments: args } })) as CallToolResult;
  const text = (r: CallToolResult) => (r.content ?? []).map((c) => (c.type === "text" ? c.text : "")).join("\n");
  return { call, text, asked };
}

describe("Email (IMAP) through Ringkeeper Connect", () => {
  it("saves a draft, and asks before deleting one; nothing is deleted when the person says no", async () => {
    const m = await mailbox();
    const g = await viaGateway(m, "ask_delete", false);
    const saved = await g.call("save_draft", { to: ["ann@example.com"], subject: "Пример", body: "Текст" });
    expect(saved.isError).toBeFalsy();
    expect(g.text(saved)).toContain("[Client: Acme · Email (IMAP)]");
    const id = JSON.parse(g.text(saved).split("\n").slice(1).join("\n")).id as string;
    const refused = await g.call("delete_draft", { id });
    expect(refused.isError).toBe(true);
    expect(g.asked).toHaveLength(1);
    expect(g.asked[0]).toContain(`• id: ${id}`);
    expect(m.folders[1]!.messages).toHaveLength(1);
  }, 60_000);

  it("deletes once the person allows it", async () => {
    const m = await mailbox();
    const g = await viaGateway(m, "ask_delete", true);
    const saved = await g.call("save_draft", { to: ["ann@example.com"], subject: "x", body: "x" });
    const id = JSON.parse(g.text(saved).split("\n").slice(1).join("\n")).id as string;
    const done = await g.call("delete_draft", { id });
    expect(done.isError).toBeFalsy();
    expect(m.folders[1]!.messages).toHaveLength(0);
  }, 60_000);

  it("on a Look only client, reads mail and lists drafts but won't save, reply or delete", async () => {
    const inbox = [message(1, { From: "Ann <ann@example.com>", To: "alex@example.com", Subject: "Hello", "Message-ID": "<h1@example.com>" }, [], "Hi Alex")];
    const m = await mailbox({ folders: [folder("INBOX", undefined, inbox), folder("Drafts", "\\Drafts", [message(1, { Subject: "Kept" })])] });
    const g = await viaGateway(m, "look_only", true);
    expect((await g.call("list_drafts", {})).isError).toBeFalsy();
    for (const [name, args] of [["list_folders", {}], ["list_messages", {}], ["search_messages", { from: "ann" }], ["read_message", { id: "INBOX:1700000000:1" }]] as const) {
      const r = await g.call(name, args);
      expect(r.isError, `${name}: ${g.text(r)}`).toBeFalsy();
    }
    expect(g.text(await g.call("read_message", { id: "INBOX:1700000000:1" }))).toContain('"body": "Hi Alex"');
    expect(g.text(await g.call("draft_reply", { id: "INBOX:1700000000:1", body: "Thanks" }))).toMatch(/Look only/);
    expect(g.text(await g.call("save_draft", { to: ["a@b.co"], subject: "x", body: "x" }))).toMatch(/Look only/);
    // Reading left the message unread.
    expect(m.folders[0]!.messages[0]!.flags).toEqual([]);
    expect(g.text(await g.call("delete_draft", { id: "1700000000:1" }))).toMatch(/Look only/);
    expect(m.folders[1]!.messages).toHaveLength(1);
    expect(m.commands.some((c) => /^APPEND/i.test(c))).toBe(false);
  }, 60_000);
});
