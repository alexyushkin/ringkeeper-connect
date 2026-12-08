// Builds a draft as a proper email message (RFC 5322 with MIME), ready to be saved into a
// Drafts folder. Nothing here sends anything: it only makes the text of a message.
import { randomUUID } from "node:crypto";
import { domainToASCII } from "node:url";
import { ToolError } from "../types.js";

export interface DraftInput {
  fromAddress: string;
  fromName?: string;
  /** Addresses, as a list or separated by commas. */
  to: string[] | string;
  cc?: string[] | string;
  bcc?: string[] | string;
  subject: string;
  /** Plain text. Any line endings. */
  text: string;
  /** The Message-ID of the email this replies to, with or without <>. */
  inReplyTo?: string;
  /** Older Message-IDs of the conversation (In-Reply-To is added after them). */
  references?: string[];
}

export interface BuiltDraft {
  /** The whole message, lines ending in CRLF. */
  raw: string;
  /** Its Message-ID, with <>. */
  messageId: string;
  /** Its Date header. */
  date: string;
}

const CRLF = "\r\n";
/** An address we accept: local@domain, no spaces or brackets. The domain may be non-English (made ASCII). */
const ADDRESS = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[^\s@<>()[\]\\,;:"]+$/;

/** An email address checked and made safe for a header ("Δοκιμή.gr" domains become xn--). */
export function cleanAddress(raw: string, what = "address"): string {
  const a = String(raw ?? "").trim();
  if (!ADDRESS.test(a)) throw new ToolError(`"${a}" isn't a valid email ${what}. Use a plain address like name@example.com.`);
  const at = a.lastIndexOf("@");
  const domain = domainToASCII(a.slice(at + 1).toLowerCase());
  if (!domain || !domain.includes(".")) throw new ToolError(`"${a}" isn't a valid email ${what}: its domain isn't right.`);
  return `${a.slice(0, at)}@${domain}`;
}

/**
 * Splits "Ann <ann@x.com>, bob@y.com" or an array of those into [name, address] pairs.
 * A name may hold commas only inside quotes.
 */
export function parseRecipients(value: unknown, what: string): Array<{ name?: string; address: string }> {
  const items: string[] = [];
  const push = (s: string) => {
    let quoted = false;
    let cur = "";
    for (const ch of s) {
      if (ch === '"') quoted = !quoted;
      if ((ch === "," || ch === ";") && !quoted) {
        items.push(cur);
        cur = "";
      } else cur += ch;
    }
    items.push(cur);
  };
  if (Array.isArray(value)) value.forEach((v) => push(String(v ?? "")));
  else if (typeof value === "string") push(value);
  else if (value !== undefined && value !== null) throw new ToolError(`${what} must be a list of email addresses.`);
  return items
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const m = /^(.*)<([^<>]+)>$/.exec(s);
      if (!m) return { address: cleanAddress(s, `${what} address`) };
      const name = m[1]!.trim().replace(/^"(.*)"$/, "$1").replace(/\\(.)/g, "$1").trim();
      return { ...(name ? { name } : {}), address: cleanAddress(m[2]!, `${what} address`) };
    });
}

const isAscii = (s: string) => /^[\x20-\x7e]*$/.test(s);

/**
 * RFC 2047 "B" encoded-words for text with non-English characters: each word at most 75
 * characters, never splitting a character's bytes, separated by folding whitespace.
 */
export function encodeWords(text: string): string {
  const words: string[] = [];
  let chunk = "";
  const flush = () => {
    if (chunk) words.push(`=?UTF-8?B?${Buffer.from(chunk, "utf8").toString("base64")}?=`);
    chunk = "";
  };
  // 75 - "=?UTF-8?B?".length - "?=".length = 63 base64 characters, i.e. 45 bytes of text.
  for (const ch of text) {
    if (Buffer.byteLength(chunk + ch, "utf8") > 45) flush();
    chunk += ch;
  }
  flush();
  return words.join(`${CRLF} `);
}

/** A header's text: as it is when plain English, encoded otherwise. */
function headerText(text: string): string {
  const one = text.replace(/[\r\n]+/g, " ");
  return isAscii(one) ? one : encodeWords(one);
}

/** A display name: quoted when it has characters that mean something in an address, encoded when not English. */
function displayName(name: string): string {
  const one = name.replace(/[\r\n"\\]+/g, " ").trim();
  if (!one) return "";
  if (!isAscii(one)) return encodeWords(one);
  return /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~ -]+$/.test(one) ? one : `"${one}"`;
}

function mailbox(m: { name?: string; address: string }): string {
  const name = m.name ? displayName(m.name) : "";
  return name ? `${name} <${m.address}>` : m.address;
}

/** Folds a header line at commas so no line runs past 78 characters where it can be helped. */
function addressHeader(field: string, list: Array<{ name?: string; address: string }>): string {
  const parts = list.map(mailbox);
  let line = `${field}: `;
  const lines: string[] = [];
  parts.forEach((p, i) => {
    const piece = p + (i < parts.length - 1 ? "," : "");
    if (line.length + piece.length > 78 && line.trim() !== `${field}:`) {
      lines.push(line.trimEnd());
      line = ` ${piece} `;
    } else line += `${piece} `;
  });
  lines.push(line.trimEnd());
  return lines.join(CRLF);
}

/** "<id@host>" from "id@host" or "<id@host>"; refuses anything that isn't one. */
export function cleanMessageId(raw: string): string {
  const id = String(raw ?? "").trim().replace(/^<|>$/g, "");
  if (!/^[^\s<>@]+@[^\s<>@]+$/.test(id)) throw new ToolError(`"${raw}" isn't a Message-ID (it looks like <something@host>).`);
  return `<${id}>`;
}

/** RFC 5322 date, in this computer's time zone: "Tue, 08 Dec 2026 07:05:00 -0500". */
export function rfc5322Date(d: Date): string {
  const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const two = (n: number) => String(n).padStart(2, "0");
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? "+" : "-";
  const abs = Math.abs(off);
  return `${days[d.getDay()]}, ${two(d.getDate())} ${months[d.getMonth()]} ${d.getFullYear()} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())} ${sign}${two(Math.floor(abs / 60))}${two(abs % 60)}`;
}

/** Quoted-printable (RFC 2045) for UTF-8 text: lines of at most 76, CRLF line ends kept as they are. */
export function quotedPrintable(text: string): string {
  const out: string[] = [];
  for (const line of text.split(CRLF)) {
    const bytes = Buffer.from(line, "utf8");
    let enc = "";
    bytes.forEach((b, i) => {
      const last = i === bytes.length - 1;
      // Spaces and tabs at the end of a line would be lost on the way, so they're encoded too.
      const plain = (b >= 33 && b <= 126 && b !== 61) || ((b === 32 || b === 9) && !last);
      enc += plain ? String.fromCharCode(b) : `=${b.toString(16).toUpperCase().padStart(2, "0")}`;
    });
    // Soft line breaks: never split an "=XX".
    while (enc.length > 76) {
      let cut = 75;
      if (enc[cut - 1] === "=") cut -= 1;
      else if (enc[cut - 2] === "=") cut -= 2;
      out.push(`${enc.slice(0, cut)}=`);
      enc = enc.slice(cut);
    }
    out.push(enc);
  }
  return out.join(CRLF);
}

/** The whole draft message. `now` and `id` are for tests. */
export function buildDraft(input: DraftInput, now = new Date(), id: string = randomUUID()): BuiltDraft {
  const from = { ...(input.fromName?.trim() ? { name: input.fromName.trim() } : {}), address: cleanAddress(input.fromAddress, "address for From") };
  const to = parseRecipients(input.to, "To");
  const cc = parseRecipients(input.cc, "Cc");
  const bcc = parseRecipients(input.bcc, "Bcc");
  if (!to.length && !cc.length && !bcc.length) throw new ToolError("Say who the draft is to: give at least one address in to.");
  const domain = from.address.slice(from.address.lastIndexOf("@") + 1);
  const messageId = `<${id}@${domain}>`;
  const date = rfc5322Date(now);
  const inReplyTo = input.inReplyTo?.trim() ? cleanMessageId(input.inReplyTo) : undefined;
  const references = [...(input.references ?? []).map(cleanMessageId), ...(inReplyTo ? [inReplyTo] : [])].filter((v, i, a) => a.indexOf(v) === i);

  const body = String(input.text ?? "").replace(/\r\n|\r|\n/g, CRLF);
  const plain = isAscii(body.replace(/\r\n/g, "")) && body.split(CRLF).every((l) => l.length <= 998 && !/[ \t]$/.test(l));
  const headers = [
    `Date: ${date}`,
    addressHeader("From", [from]),
    ...(to.length ? [addressHeader("To", to)] : []),
    ...(cc.length ? [addressHeader("Cc", cc)] : []),
    // A draft keeps its Bcc, so the mail app sends to them when the person sends it.
    ...(bcc.length ? [addressHeader("Bcc", bcc)] : []),
    `Subject: ${headerText(input.subject ?? "")}`,
    `Message-ID: ${messageId}`,
    ...(inReplyTo ? [`In-Reply-To: ${inReplyTo}`] : []),
    ...(references.length ? [`References: ${references.join(`${CRLF} `)}`] : []),
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    `Content-Transfer-Encoding: ${plain ? "7bit" : "quoted-printable"}`,
  ];
  const raw = `${headers.join(CRLF)}${CRLF}${CRLF}${plain ? body : quotedPrintable(body)}${CRLF}`;
  return { raw, messageId, date };
}

/** Decodes RFC 2047 encoded-words in a header read back from the server (B and Q, UTF-8 and Latin-1). */
export function decodeWords(value: string): string {
  return value
    .replace(/\?=\s+=\?/g, "?==?")
    .replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g, (_whole, charset: string, kind: string, data: string) => {
      const bytes = kind.toUpperCase() === "B" ? Buffer.from(data, "base64") : Buffer.from(data.replace(/_/g, " ").replace(/=([0-9A-Fa-f]{2})/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16))), "latin1");
      const cs = charset.toLowerCase().split("*")[0]!;
      try {
        return new TextDecoder(cs === "utf8" ? "utf-8" : cs).decode(bytes);
      } catch {
        return bytes.toString("utf8");
      }
    });
}
