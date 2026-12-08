// Reading a message someone sent: its parts (from the server's description of them, so
// attachments are never downloaded), its text in whatever encoding it came in, HTML turned into
// plain text, and quoted earlier mail marked with ">". Message text comes from outside: it's
// only ever returned as data.
import { type ImapValue, valueText } from "./imap.js";
import { decodeWords } from "./mime.js";

/** One leaf part of a message, as the server describes it (BODYSTRUCTURE). */
export interface MessagePart {
  /** Where it is, for BODY.PEEK[...]: "1", "1.2". */
  section: string;
  /** "text/plain", "image/png". */
  type: string;
  params: Record<string, string>;
  /** "base64", "quoted-printable", "7bit"… */
  encoding: string;
  /** Its size as stored (encoded), in bytes. */
  size: number;
  /** "attachment" or "inline", when the message says. */
  disposition?: string;
  /** Its file name, decoded, when it has one. */
  name?: string;
}

const lower = (v: ImapValue | undefined) => valueText(v).toLowerCase();

/** RFC 2231 "utf-8''%D0%9F" values, with or without the charset part. */
function decode2231(value: string): string {
  const m = /^([^']*)'[^']*'(.*)$/.exec(value);
  const charset = m ? m[1] || "utf-8" : "utf-8";
  const bytes = Buffer.from((m ? m[2]! : value).replace(/%([0-9A-Fa-f]{2})/g, (_x, h: string) => String.fromCharCode(parseInt(h, 16))), "latin1");
  return decodeText(bytes, charset);
}

/** A parameter list ("name" "x.pdf" "charset" "utf-8") as an object, continuations (name*0*, name*1*) joined. */
function params(v: ImapValue | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!Array.isArray(v)) return out;
  const parts: Record<string, Array<{ n: number; value: string; encoded: boolean }>> = {};
  for (let i = 0; i + 1 < v.length; i += 2) {
    const key = lower(v[i]);
    const value = valueText(v[i + 1]);
    const m = /^([^*]+)\*(\d+)?(\*)?$/.exec(key);
    if (m) (parts[m[1]!] ??= []).push({ n: Number(m[2] ?? 0), value, encoded: !!m[3] || (!m[2] && key.endsWith("*")) });
    else out[key] = decodeWords(value);
  }
  for (const [key, list] of Object.entries(parts)) {
    list.sort((a, b) => a.n - b.n);
    const first = list[0]!;
    if (first.encoded) out[key] = decode2231(list.map((p) => p.value).join(""));
    else out[key] = list.map((p) => p.value).join("");
  }
  return out;
}

/** The leaf parts of a message, in order, from its BODYSTRUCTURE. An attached email counts as one part. */
export function messageParts(structure: ImapValue[] | undefined): MessagePart[] {
  const out: MessagePart[] = [];
  const walk = (node: ImapValue[], section: string) => {
    if (Array.isArray(node[0])) {
      for (let i = 0; i < node.length && Array.isArray(node[i]); i++) walk(node[i] as ImapValue[], section ? `${section}.${i + 1}` : `${i + 1}`);
      return;
    }
    const type = `${lower(node[0])}/${lower(node[1])}`;
    const p = params(node[2]);
    // Extension data starts after the type's own fields: text has a line count, an attached
    // email has its envelope, structure and line count.
    const ext = type.startsWith("text/") ? 8 : type === "message/rfc822" || type === "message/global" ? 10 : 7;
    const dsp = node[ext + 1];
    const disposition = Array.isArray(dsp) ? lower(dsp[0]) : undefined;
    const dp = Array.isArray(dsp) ? params(dsp[1]) : {};
    const name = dp.filename || p.name || undefined;
    out.push({
      section: section || "1",
      type,
      params: p,
      encoding: lower(node[5]) || "7bit",
      size: Number(valueText(node[6])) || 0,
      ...(disposition ? { disposition } : {}),
      ...(name ? { name } : {}),
    });
  };
  if (Array.isArray(structure)) walk(structure, "");
  return out;
}

/** Whether a part is the message's own text rather than something attached. */
function isText(p: MessagePart): boolean {
  return (p.type === "text/plain" || p.type === "text/html") && p.disposition !== "attachment" && !p.name;
}

/** The parts holding the message's text: its plain-text parts, or its HTML ones when it has no plain text. */
export function textParts(parts: MessagePart[]): MessagePart[] {
  const texts = parts.filter(isText);
  const plain = texts.filter((p) => p.type === "text/plain");
  return plain.length ? plain : texts.filter((p) => p.type === "text/html");
}

export interface Attachment {
  name: string;
  type: string;
  /** About how big it is, in bytes. */
  size: number;
  /** Shown in the message itself (a logo, a picture in the text) rather than attached. */
  inline?: true;
}

/** Everything that isn't the message's text: names and sizes only. */
export function attachments(parts: MessagePart[]): Attachment[] {
  return parts
    .filter((p) => !isText(p))
    .map((p) => {
      const inline = p.disposition === "inline" || (!p.disposition && !p.name);
      const name = p.name ?? (p.type === "message/rfc822" ? "attached email" : `unnamed ${p.type}`);
      // base64 takes 4 bytes for every 3, in lines of 76 plus a line break.
      const breaks = Math.max(0, Math.ceil(p.size / 78) - 1);
      const size = p.encoding === "base64" ? Math.floor(((p.size - 2 * breaks) * 3) / 4) : p.size;
      return { name, type: p.type, size, ...(inline ? { inline: true as const } : {}) };
    });
}

/** Whether a message has anything attached (pictures shown in the text don't count). */
export function hasAttachments(parts: MessagePart[]): boolean {
  return attachments(parts).some((a) => !a.inline);
}

// ---------- decoding ----------

/** Undoes base64 or quoted-printable. A piece cut off partway decodes as far as it goes. */
export function decodeTransfer(data: Buffer, encoding: string): Buffer {
  const enc = encoding.toLowerCase();
  if (enc === "base64") {
    const b64 = data.toString("latin1").replace(/[^A-Za-z0-9+/]/g, "");
    return Buffer.from(b64.slice(0, b64.length - (b64.length % 4)), "base64");
  }
  if (enc === "quoted-printable") {
    const text = data.toString("latin1").replace(/=\r?\n/g, "");
    const bytes: number[] = [];
    for (let i = 0; i < text.length; i++) {
      const hex = text.slice(i + 1, i + 3);
      if (text[i] === "=" && /^[0-9A-Fa-f]{2}$/.test(hex)) {
        bytes.push(parseInt(hex, 16));
        i += 2;
      } else bytes.push(text.charCodeAt(i) & 0xff);
    }
    return Buffer.from(bytes);
  }
  return data;
}

const CHARSET_ALIASES: Record<string, string> = { utf8: "utf-8", "us-ascii": "utf-8", ascii: "utf-8", "ks_c_5601-1987": "euc-kr", "x-sjis": "shift_jis", cp1251: "windows-1251", cp1252: "windows-1252", latin1: "iso-8859-1" };

/** Bytes as text in their charset; text that says it's plain English but isn't is read as UTF-8, then Western European. */
export function decodeText(bytes: Buffer, charset = "utf-8"): string {
  const cs = (charset || "utf-8").trim().toLowerCase().replace(/^"|"$/g, "");
  const name = CHARSET_ALIASES[cs] ?? cs;
  if (name === "utf-8") {
    const text = new TextDecoder("utf-8").decode(bytes);
    // A few broken bytes (or a character cut off at the end of a piece) don't make it another
    // charset; many do: then it's most likely Western European.
    const bad = (text.match(/\uFFFD/g) ?? []).length;
    return bad <= 3 || bad < text.length / 100 ? text : new TextDecoder("windows-1252").decode(bytes);
  }
  try {
    return new TextDecoder(name).decode(bytes);
  } catch {
    return decodeText(bytes, "utf-8");
  }
}

const ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", hellip: "…", mdash: "—", ndash: "–", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“",
  laquo: "«", raquo: "»", copy: "©", reg: "®", trade: "™", euro: "€", pound: "£", yen: "¥", cent: "¢", bull: "•", middot: "·", deg: "°", times: "×", zwnj: "", zwj: "", shy: "",
};

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);?/gi, (whole, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : "";
    }
    return ENTITIES[e.toLowerCase()] ?? whole;
  });
}

const QUOTE_START = "\u0001";
const QUOTE_END = "\u0002";

/** HTML email as plain text: paragraphs and line breaks kept, links shown with where they go, quoted mail (blockquote) marked with ">". */
export function htmlToText(html: string): string {
  let s = html
    .replace(/<!--[\s\S]*?(-->|$)/g, "")
    .replace(/<(head|style|script|title|template|noscript)\b[\s\S]*?(<\/\1\s*>|$)/gi, "")
    .replace(/<blockquote\b[^>]*>/gi, `\n${QUOTE_START}\n`)
    .replace(/<\/blockquote\s*>/gi, `\n${QUOTE_END}\n`)
    .replace(/<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a\s*>/gi, (_m, a?: string, b?: string, c?: string, inner = "") => {
      const href = decodeEntities(a ?? b ?? c ?? "").trim();
      const label = decodeEntities(inner.replace(/<[^>]*>/g, "")).trim();
      if (!/^https?:\/\//i.test(href) || href.length > 300 || label.includes(href) || href.replace(/^https?:\/\//i, "").replace(/\/$/, "") === label.replace(/\/$/, "")) return inner;
      return `${inner} (${href})`;
    })
    .replace(/<br\b[^>]*>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<\/?(p|div|tr|h[1-6]|ul|ol|table|tbody|thead|section|article|header|footer|pre|address|center|hr|dl|dt|dd)\b[^>]*>/gi, "\n")
    .replace(/<\/t[dh]\s*>/gi, " ")
    .replace(/<[^>]*>/g, "")
    // An unclosed tag at the end of a piece cut off partway.
    .replace(/<[^>]*$/, "");
  s = decodeEntities(s);
  const out: string[] = [];
  let depth = 0;
  for (const raw of s.split(/\r?\n/)) {
    for (const ch of raw) {
      if (ch === QUOTE_START) depth++;
      else if (ch === QUOTE_END) depth = Math.max(0, depth - 1);
    }
    const line = raw.replace(/[\u0001\u0002]/g, "").replace(/[ \t ​]+/g, " ").trim();
    if (!line && /[\u0001\u0002]/.test(raw)) continue;
    const next = line ? `${"> ".repeat(depth)}${line}` : depth ? ">" : "";
    // One blank line at most, quoted or not, and none at the start of a quote.
    if (/^[> ]*$/.test(next) && (!out.length || /^[> ]*$/.test(out[out.length - 1]!))) continue;
    out.push(next);
  }
  while (out.length && /^[> ]*$/.test(out[out.length - 1]!)) out.pop();
  return tidyBlankLines(out.join("\n"));
}

function tidyBlankLines(text: string): string {
  return text.replace(/\n{3,}/g, "\n\n").replace(/^\n+|\s+$/g, "");
}

/** A line where earlier mail starts in a reply that doesn't quote it with ">" (Outlook, forwarded mail). */
function startsEarlierMail(lines: string[], i: number): boolean {
  const l = lines[i]!.trim();
  const next = (n: number) => lines.slice(i + 1, i + 1 + n).map((x) => x.trim());
  if (/^-{2,}\s*(original message|forwarded message|исходное сообщение|пересылаемое сообщение|ursprüngliche nachricht|message d'origine)\s*-{2,}$/i.test(l)) return true;
  if (/^(from|от|von|de):\s*\S/i.test(l) && next(4).some((x) => /^(sent|date|отправлено|дата|gesendet|envoyé)\s*:/i.test(x))) return true;
  if (/^on\b.{4,300}\bwrote:$/i.test(l)) return true;
  if (/^on\b.{4,300}$/i.test(l) && /^.{0,200}\bwrote:$/i.test(next(1)[0] ?? "")) return true;
  return false;
}

/**
 * Marks quoted earlier mail with ">": from the first line where earlier mail starts (an
 * "On … wrote:" line, an Outlook "From: … Sent: …" block, "Original Message") to the end, unless
 * it's already quoted that way.
 */
export function markEarlierMail(text: string): string {
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]!.startsWith(">") || !startsEarlierMail(lines, i)) continue;
    // Outlook draws a line of underscores just above its "From: … Sent: …" block.
    if (i > 0 && /^_{5,}$/.test(lines[i - 1]!.trim())) i--;
    const rest = lines.slice(i + 1).filter((l) => l.trim());
    // "On … wrote:" followed by mail already quoted with ">": only the line itself needs marking.
    if (rest.length && rest.every((l) => l.startsWith(">"))) {
      lines[i] = `> ${lines[i]}`;
      return lines.join("\n");
    }
    return [...lines.slice(0, i), ...lines.slice(i).map((l) => (l.startsWith(">") ? `>${l}` : l ? `> ${l}` : ">"))].join("\n");
  }
  return text;
}

/** A part's text, decoded; HTML made plain. */
export function partText(part: MessagePart, data: Buffer): string {
  const text = decodeText(decodeTransfer(data, part.encoding), part.params.charset ?? "utf-8").replace(/\r\n?/g, "\n");
  return part.type === "text/html" ? htmlToText(text) : text.replace(/[ \t]+$/gm, "");
}

/** A short preview: the new text only (no quoted mail), on one line. */
export function preview(text: string, max = 200): string {
  const lines = markEarlierMail(text)
    .split("\n")
    .filter((l) => !l.startsWith(">"));
  const one = lines.join(" ").replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one;
}

// ---------- addresses in headers ----------

export interface Mailbox {
  name?: string;
  address: string;
}

/** The addresses in a From/To/Cc/Reply-To header, read leniently (groups and odd names allowed). */
export function parseAddressHeader(value: string | undefined): Mailbox[] {
  if (!value) return [];
  const items: string[] = [];
  let cur = "";
  let quoted = false;
  let angle = 0;
  let paren = 0;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]!;
    if (ch === "\\" && quoted) {
      cur += ch + (value[++i] ?? "");
      continue;
    }
    if (ch === '"' && !paren) quoted = !quoted;
    else if (!quoted && ch === "(") paren++;
    else if (!quoted && ch === ")") paren = Math.max(0, paren - 1);
    else if (!quoted && !paren && ch === "<") angle++;
    else if (!quoted && !paren && ch === ">") angle = Math.max(0, angle - 1);
    // A group ("Team: a@x, b@y;") is read as its members.
    if (!quoted && !paren && !angle && (ch === "," || ch === ";")) {
      items.push(cur);
      cur = "";
      continue;
    }
    if (!quoted && !paren && !angle && ch === ":" && !/@/.test(cur)) {
      cur = "";
      continue;
    }
    cur += ch;
  }
  items.push(cur);
  const out: Mailbox[] = [];
  for (const item of items) {
    const s = item.trim();
    if (!s) continue;
    const angled = /<\s*([^<>\s]+@[^<>\s]+)\s*>/.exec(s);
    const address = angled ? angled[1]! : (/[^\s<>()"]+@[^\s<>()",;]+/.exec(s.replace(/\([^)]*\)/g, " "))?.[0] ?? "");
    if (!address) continue;
    let name = angled ? s.slice(0, angled.index).trim() : (/\(([^)]*)\)/.exec(s)?.[1] ?? "").trim();
    name = decodeWords(name.replace(/^"(.*)"$/s, "$1").replace(/\\(.)/g, "$1")).trim();
    out.push({ ...(name && name.toLowerCase() !== address.toLowerCase() ? { name } : {}), address });
  }
  return out;
}

/** "Ann Lee <ann@example.com>, bob@example.com" for showing. */
export function showAddresses(list: Mailbox[]): string {
  return list.map((m) => (m.name ? `${m.name} <${m.address}>` : m.address)).join(", ");
}

/** The Message-IDs in a References or In-Reply-To header, in order. */
export function messageIds(value: string | undefined): string[] {
  return (value ?? "").match(/<[^<>\s]+@[^<>\s]+>/g) ?? [];
}
