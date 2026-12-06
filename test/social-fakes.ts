// A stand-in world for the Social tests: Meta's Graph API (a Facebook Page and its Instagram
// account), the Threads API and a Bluesky server, with just enough state to sign in, read,
// draft, publish, reply, hide and delete. One handler serves a fake fetch (unit tests) and a
// real http server (the end-to-end tests through the gateway).
import http from "node:http";
import type { AddressInfo } from "node:net";

export const PAGE_TOKEN = "EAAPageTokenForAcmeWindows1234567890abcdefSECRET";
export const PAGE2_TOKEN = "EAAPageTokenForAcmeRoofing0987654321zyxwvuSECRET";
export const THREADS_TOKEN = "THQVJThreadsTokenForAcme1234567890abcdefSECRET";
export const BSKY_PASSWORD = "abcd-efgh-ijkl-mnop";
export const BSKY_DID = "did:plc:acmewindows0000000000000";
export const BSKY_HANDLE = "acme.bsky.social";
/** The smallest file that's still a JPEG to the tools (starts with FF D8 FF). */
export const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9]);
export const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);

export interface Seen {
  method: string;
  url: URL;
  /** The path without the service's prefix (/meta, /threads). */
  path: string;
  service: "meta" | "threads" | "bluesky" | "cdn" | "web" | "other";
  headers: Record<string, string>;
  form: Record<string, string>;
  json?: any;
  file?: { name: string; type: string; size: number };
  rawType?: string;
}

type Reply = { status?: number; json?: unknown; bytes?: Uint8Array; type?: string; text?: string };

export interface World {
  seen: Seen[];
  /** Answers the next Meta call with this error instead. */
  failNext?: { service: "meta" | "threads"; status: number; error: Record<string, unknown> };
  /** The next Bluesky call gets ExpiredToken (to test renewal). */
  expireBluesky: boolean;
  fbPosts: Map<string, { message?: string; link?: string; published: boolean; scheduled?: number; media?: string[] }>;
  fbPhotos: Map<string, { published: boolean; size: number; deleted?: boolean }>;
  hidden: Map<string, boolean>;
  replies: Array<{ to: string; text: string; service: string }>;
  igContainers: Map<string, { image_url?: string; children?: string; caption?: string; carousel?: boolean; checks: number }>;
  igPosts: Map<string, { container: string }>;
  threadsContainers: Map<string, { text?: string; image_url?: string; link?: string; reply_to?: string; checks: number }>;
  threadsPosts: Map<string, { container: string }>;
  bskyRecords: Map<string, { collection: string; record: any; cid: string }>;
  bskyBlobs: number;
  deleted: string[];
}

export function newWorld(): World {
  const w: World = {
    seen: [],
    expireBluesky: false,
    fbPosts: new Map([["111_1", { message: "Spring sale on windows", published: true }]]),
    fbPhotos: new Map(),
    hidden: new Map(),
    replies: [],
    igContainers: new Map(),
    igPosts: new Map([["17900000000000001", { container: "seed" }]]),
    threadsContainers: new Map(),
    threadsPosts: new Map([["18000000000000001", { container: "seed" }]]),
    bskyRecords: new Map(),
    bskyBlobs: 0,
    deleted: [],
  };
  const root = `at://${BSKY_DID}/app.bsky.feed.post/3kroot`;
  w.bskyRecords.set(root, { collection: "app.bsky.feed.post", record: { $type: "app.bsky.feed.post", text: "Our new showroom is open", createdAt: "2026-11-30T10:00:00Z" }, cid: "bafyroot" });
  w.bskyRecords.set(`at://did:plc:fan/app.bsky.feed.post/3kreply`, {
    collection: "app.bsky.feed.post",
    record: { $type: "app.bsky.feed.post", text: "Love it!", createdAt: "2026-11-30T11:00:00Z", reply: { root: { uri: root, cid: "bafyroot" }, parent: { uri: root, cid: "bafyroot" } } },
    cid: "bafyreply",
  });
  return w;
}

/** The accounts one client's Social connection would hold for this world. */
export function worldAccounts(over: Record<string, unknown> = {}) {
  return {
    facebook: {
      pages: [
        { id: "111", name: "Acme Windows", token: PAGE_TOKEN, instagram: { id: "17841400000000001", username: "acmewindows" } },
        { id: "112", name: "Acme Roofing", token: PAGE2_TOKEN },
      ],
      signedInAs: "Pat Agency",
    },
    threads: { id: "222", username: "acmewindows", token: THREADS_TOKEN, expiresAt: Date.parse("2027-01-30T00:00:00Z") },
    bluesky: { handle: BSKY_HANDLE, appPassword: BSKY_PASSWORD },
    ...over,
  };
}

let counter = 1000;
const next = () => String(++counter);
const err = (code: number, message: string, status = 400, sub?: number) => ({ status, json: { error: { message, type: "OAuthException", code, ...(sub ? { error_subcode: sub } : {}) } } });

async function normalize(req: Request): Promise<Seen> {
  const url = new URL(req.url);
  const headers: Record<string, string> = {};
  req.headers.forEach((v, k) => (headers[k] = v));
  const type = headers["content-type"] ?? "";
  const seen: Seen = { method: req.method, url, path: url.pathname, service: "other", headers, form: {} };
  if (url.hostname === "graph.test" && url.pathname.startsWith("/meta")) (seen.service = "meta"), (seen.path = url.pathname.slice(5));
  else if (url.hostname === "graph.test" && url.pathname.startsWith("/threads")) (seen.service = "threads"), (seen.path = url.pathname.slice(8));
  else if (url.hostname === "bsky.test") seen.service = "bluesky";
  else if (url.hostname === "cdn.test") seen.service = "cdn";
  else if (url.hostname === "web.test") seen.service = "web";
  for (const [k, v] of url.searchParams) seen.form[k] = v;
  if (req.method !== "GET" && req.method !== "DELETE") {
    if (type.startsWith("multipart/form-data")) {
      const fd = await req.formData();
      for (const [k, v] of fd) {
        if (typeof v === "string") seen.form[k] = v;
        else seen.file = { name: v.name, type: v.type, size: v.size };
      }
    } else if (type.startsWith("application/x-www-form-urlencoded")) {
      for (const [k, v] of new URLSearchParams(await req.text())) seen.form[k] = v;
    } else if (type.startsWith("application/json")) {
      seen.json = JSON.parse((await req.text()) || "{}");
    } else {
      const bytes = new Uint8Array(await req.arrayBuffer());
      seen.rawType = type;
      seen.file = { name: "raw", type, size: bytes.length };
    }
  }
  return seen;
}

function metaAuthOk(s: Seen): boolean {
  const auth = s.headers.authorization ?? "";
  return auth === `Bearer ${PAGE_TOKEN}` || auth === `Bearer ${PAGE2_TOKEN}`;
}

function routeMeta(w: World, s: Seen): Reply {
  if (s.url.searchParams.has("access_token")) return err(100, "The test expects the token in the Authorization header, not the address.");
  if (!metaAuthOk(s)) return err(190, "Invalid OAuth access token - Cannot parse access token", 401);
  const p = s.path;
  const f = s.form;
  let m: RegExpExecArray | null;
  // Facebook Page
  if (s.method === "GET" && (m = /^\/(\d+)\/posts$/.exec(p))) {
    const data = [...w.fbPosts].filter(([id, x]) => id.startsWith(`${m![1]}_`) && x.published && !x.scheduled).map(([id, x]) => ({ id, message: x.message, created_time: "2026-11-30T10:00:00+0000", permalink_url: `https://www.facebook.com/${id}` }));
    return { json: { data, paging: { cursors: { after: "AFTER1" }, next: "https://graph.test/next" } } };
  }
  if (s.method === "GET" && (m = /^\/(\d+)\/scheduled_posts$/.exec(p))) {
    const data = [...w.fbPosts].filter(([, x]) => x.scheduled).map(([id, x]) => ({ id, message: x.message, scheduled_publish_time: x.scheduled }));
    return { json: { data } };
  }
  if (s.method === "POST" && (m = /^\/(\d+)\/photos$/.exec(p))) {
    const id = `9${next()}`;
    w.fbPhotos.set(id, { published: f.published !== "false", size: s.file?.size ?? 0 });
    return { json: { id } };
  }
  if (s.method === "POST" && (m = /^\/(\d+)\/feed$/.exec(p))) {
    const id = `${m[1]}_${next()}`;
    const media = Object.keys(f).filter((k) => k.startsWith("attached_media")).map((k) => JSON.parse(f[k]!).media_fbid as string);
    const scheduled = f.scheduled_publish_time ? Number(f.scheduled_publish_time) : undefined;
    if (scheduled !== undefined && f.published !== "false") return err(100, "Scheduled posts can't be published");
    w.fbPosts.set(id, { message: f.message, link: f.link, published: f.published !== "false", ...(scheduled ? { scheduled } : {}), media });
    return { json: { id } };
  }
  if (s.method === "GET" && (m = /^\/(\d+_\d+)\/comments$/.exec(p))) {
    return { json: { data: [{ id: `${m[1]!.split("_")[1]}_77`, from: { id: "9", name: "Jo Customer" }, message: "When does it end?", created_time: "2026-11-30T12:00:00+0000", like_count: 1, comment_count: 0, is_hidden: w.hidden.get(`${m[1]!.split("_")[1]}_77`) === true }] } };
  }
  if (s.method === "POST" && (m = /^\/(\d+_\d+)\/comments$/.exec(p))) {
    w.replies.push({ to: m[1]!, text: f.message!, service: "facebook" });
    return { json: { id: `${m[1]}_r1` } };
  }
  if (s.method === "GET" && /^\/(?!17841)\d+\/insights$/.test(p)) {
    if (f.metric?.includes("page_impressions")) return err(100, "(#100) The value must be a valid insights metric");
    const names = (f.metric ?? "").split(",");
    if (names.includes("page_daily_unfollows_unique")) return err(100, "(#100) The value must be a valid insights metric");
    return { json: { data: names.filter((n) => n !== "page_daily_unfollows_unique").map((name) => ({ name, period: "day", values: [{ value: 10, end_time: "2026-11-29T08:00:00+0000" }, { value: 12, end_time: "2026-11-30T08:00:00+0000" }] })) } };
  }
  if (s.method === "GET" && /^\/\d+_\d+\/insights$/.test(p)) return { json: { data: (f.metric ?? "").split(",").map((name) => ({ name, period: "lifetime", values: [{ value: 42 }] })) } };
  // Instagram
  if (s.method === "GET" && (m = /^\/(17841\d+)\/media$/.exec(p))) {
    return { json: { data: [...w.igPosts.keys()].map((id) => ({ id, caption: "Before and after", media_type: "IMAGE", permalink: `https://www.instagram.com/p/${id}`, timestamp: "2026-11-30T10:00:00+0000", like_count: 5, comments_count: 1 })) } };
  }
  if (s.method === "POST" && (m = /^\/(17841\d+)\/media$/.exec(p))) {
    if (f.image_url && !f.image_url.startsWith("https://")) return err(9004, "Media download has failed.");
    const id = `c${next()}`;
    w.igContainers.set(id, { image_url: f.image_url, children: f.children, caption: f.caption, carousel: f.media_type === "CAROUSEL", checks: 0 });
    return { json: { id } };
  }
  if (s.method === "POST" && (m = /^\/(17841\d+)\/media_publish$/.exec(p))) {
    const c = w.igContainers.get(f.creation_id!);
    if (!c) return err(100, "Invalid parameter");
    if (c.checks < 1) return err(9007, "Media ID is not available");
    const id = `179${next()}`;
    w.igPosts.set(id, { container: f.creation_id! });
    return { json: { id } };
  }
  if (s.method === "GET" && /^\/c\d+$/.test(p)) {
    const c = w.igContainers.get(p.slice(1));
    if (!c) return err(100, "Unsupported get request.");
    c.checks++;
    return { json: { id: p.slice(1), status_code: c.checks >= 2 ? "FINISHED" : "IN_PROGRESS" } };
  }
  if (s.method === "GET" && (m = /^\/(17841\d+)$/.exec(p))) return { json: { id: m[1], followers_count: 1200, follows_count: 80, media_count: 64 } };
  if (s.method === "GET" && /^\/17841\d+\/insights$/.test(p)) return { json: { data: (f.metric ?? "").split(",").map((name) => ({ name, period: "day", total_value: { value: 300 } })) } };
  if (s.method === "POST" && (m = /^\/(178\d+)\/replies$/.exec(p))) {
    w.replies.push({ to: m[1]!, text: f.message!, service: "instagram" });
    return { json: { id: "reply1" } };
  }
  // Shared: a photo's sizes, a post's link, hiding a comment, deleting
  if (s.method === "GET" && (m = /^\/(9\d+)$/.exec(p)) && f.fields === "images") {
    const ph = w.fbPhotos.get(m[1]!);
    if (!ph || ph.deleted) return err(100, "Unsupported get request.");
    return { json: { images: [{ width: 320, source: `https://scontent.test/${m[1]}_s.jpg` }, { width: 1440, source: `https://scontent.test/${m[1]}_n.jpg` }] } };
  }
  if (s.method === "GET" && (m = /^\/(\d+(_\d+)?)$/.exec(p)) && /permalink/.test(f.fields ?? "")) {
    return { json: { id: m[1], permalink_url: `https://www.facebook.com/${m[1]}`, permalink: `https://www.instagram.com/p/${m[1]}` } };
  }
  if (s.method === "POST" && (m = /^\/([\d_]+)$/.exec(p)) && ("is_hidden" in f || "hide" in f)) {
    w.hidden.set(m[1]!, (f.is_hidden ?? f.hide) === "true");
    return { json: { success: true } };
  }
  if (s.method === "GET" && (m = /^\/(\d+_\d+)$/.exec(p)) && w.fbPosts.has(m[1]!)) {
    return { json: { id: m[1], message: w.fbPosts.get(m[1]!)!.message } };
  }
  if (s.method === "DELETE" && (m = /^\/([\d_]+)$/.exec(p))) {
    const id = m[1]!;
    if (w.fbPhotos.has(id)) w.fbPhotos.get(id)!.deleted = true;
    else if (!w.fbPosts.delete(id) && !w.igPosts.delete(id)) return err(100, "Object with ID does not exist, cannot be loaded due to missing permissions");
    w.deleted.push(id);
    return { json: { success: true } };
  }
  return err(100, `Unsupported ${s.method.toLowerCase()} request. (${p})`);
}

function routeThreads(w: World, s: Seen): Reply {
  if (s.headers.authorization) return err(100, "The test expects Threads' token as access_token.");
  if (s.form.access_token !== THREADS_TOKEN) return err(190, "Invalid OAuth access token", 401);
  const p = s.path;
  const f = s.form;
  let m: RegExpExecArray | null;
  if (s.method === "POST" && (m = /^\/(\d+)\/threads$/.exec(p))) {
    const id = `t${next()}`;
    w.threadsContainers.set(id, { text: f.text, image_url: f.image_url, link: f.link_attachment, reply_to: f.reply_to_id, checks: 0 });
    return { json: { id } };
  }
  if (s.method === "GET" && /^\/t\d+$/.test(p)) {
    const c = w.threadsContainers.get(p.slice(1));
    if (!c) return err(100, "Unsupported get request.");
    c.checks++;
    return { json: { id: p.slice(1), status: "FINISHED" } };
  }
  if (s.method === "POST" && /^\/\d+\/threads_publish$/.test(p)) {
    const c = w.threadsContainers.get(f.creation_id!);
    if (!c) return err(100, "Invalid parameter");
    if (c.checks < 1) return err(24, "The media is not ready");
    const id = `180${next()}`;
    w.threadsPosts.set(id, { container: f.creation_id! });
    if (c.reply_to) w.replies.push({ to: c.reply_to, text: c.text ?? "", service: "threads" });
    return { json: { id } };
  }
  if (s.method === "GET" && /^\/\d+\/threads$/.test(p)) return { json: { data: [...w.threadsPosts.keys()].map((id) => ({ id, text: "Window tip of the day", media_type: "TEXT_POST", permalink: `https://www.threads.com/@acmewindows/post/${id}`, timestamp: "2026-11-30T10:00:00+0000" })) } };
  if (s.method === "GET" && (m = /^\/(\d+)\/replies$/.exec(p))) return { json: { data: [{ id: "18000000000000099", text: "Nice!", username: "fan", timestamp: "2026-11-30T11:00:00+0000", hide_status: "NOT_HUSHED", has_replies: false }] } };
  if (s.method === "POST" && (m = /^\/(\d+)\/manage_reply$/.exec(p))) {
    w.hidden.set(m[1]!, f.hide === "true");
    return { json: { success: true } };
  }
  if (s.method === "GET" && (m = /^\/(\d+)$/.exec(p))) return { json: { id: m[1], permalink: `https://www.threads.com/@acmewindows/post/${m[1]}` } };
  if (s.method === "DELETE" && (m = /^\/(\d+)$/.exec(p))) {
    if (!w.threadsPosts.delete(m[1]!)) return err(100, "Object does not exist");
    w.deleted.push(m[1]!);
    return { json: { success: true } };
  }
  return err(100, `Unsupported ${s.method.toLowerCase()} request. (${p})`);
}

let sessionN = 0;
const bskyErr = (status: number, error: string, message: string) => ({ status, json: { error, message } });

function routeBluesky(w: World, s: Seen): Reply {
  const nsid = s.path.replace(/^\/xrpc\//, "");
  const j = s.json ?? {};
  if (nsid === "com.atproto.server.createSession") {
    if (j.identifier !== BSKY_HANDLE || j.password !== BSKY_PASSWORD) return bskyErr(401, "AuthenticationRequired", "Invalid identifier or password");
    sessionN++;
    return { json: { did: BSKY_DID, handle: BSKY_HANDLE, accessJwt: `access-${sessionN}-SECRETJWT`, refreshJwt: `refresh-${sessionN}-SECRETJWT`, didDoc: { service: [{ id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: "https://pds.elsewhere.test" }] } } };
  }
  if (nsid === "com.atproto.identity.resolveHandle") {
    const handle = s.url.searchParams.get("handle");
    return handle === "jo.bsky.social" ? { json: { did: "did:plc:jo" } } : bskyErr(400, "InvalidRequest", "Unable to resolve handle");
  }
  const auth = s.headers.authorization ?? "";
  if (nsid === "com.atproto.server.refreshSession") {
    if (!/^Bearer refresh-\d+-SECRETJWT$/.test(auth)) return bskyErr(400, "ExpiredToken", "Token has expired");
    sessionN++;
    return { json: { did: BSKY_DID, handle: BSKY_HANDLE, accessJwt: `access-${sessionN}-SECRETJWT`, refreshJwt: `refresh-${sessionN}-SECRETJWT` } };
  }
  if (!/^Bearer access-\d+-SECRETJWT$/.test(auth)) return bskyErr(401, "AuthenticationRequired", "Authentication Required");
  if (w.expireBluesky) {
    w.expireBluesky = false;
    return bskyErr(400, "ExpiredToken", "Token has expired");
  }
  const post = (uri: string) => {
    const r = w.bskyRecords.get(uri)!;
    return { uri, cid: r.cid, author: { did: uri.split("/")[2], handle: uri.includes(BSKY_DID) ? BSKY_HANDLE : "fan.bsky.social" }, record: r.record, likeCount: 3, repostCount: 1, replyCount: 1, quoteCount: 0 };
  };
  switch (nsid) {
    case "app.bsky.feed.getAuthorFeed":
      return { json: { feed: [...w.bskyRecords].filter(([uri, r]) => uri.includes(BSKY_DID) && r.collection === "app.bsky.feed.post" && !r.record.reply).map(([uri]) => ({ post: post(uri) })) } };
    case "app.bsky.feed.getPostThread": {
      const uri = s.url.searchParams.get("uri")!;
      if (!w.bskyRecords.has(uri)) return bskyErr(400, "NotFound", `Post not found: ${uri}`);
      const replies = [...w.bskyRecords].filter(([, r]) => r.record.reply?.parent?.uri === uri).map(([u]) => ({ post: post(u), replies: [] }));
      return { json: { thread: { post: post(uri), replies } } };
    }
    case "app.bsky.feed.getPosts":
      return { json: { posts: s.url.searchParams.getAll("uris").filter((u) => w.bskyRecords.has(u)).map(post) } };
    case "app.bsky.actor.getProfile":
      return { json: { did: BSKY_DID, handle: BSKY_HANDLE, followersCount: 410, followsCount: 50, postsCount: 120 } };
    case "com.atproto.repo.uploadBlob":
      w.bskyBlobs++;
      return { json: { blob: { $type: "blob", ref: { $link: `bafyblob${w.bskyBlobs}` }, mimeType: s.rawType, size: s.file?.size ?? 0 } } };
    case "com.atproto.repo.createRecord": {
      if (j.repo !== BSKY_DID) return bskyErr(400, "InvalidRequest", "Wrong repo");
      const uri = `at://${BSKY_DID}/${j.collection}/3k${next()}`;
      w.bskyRecords.set(uri, { collection: j.collection, record: j.record, cid: `bafy${next()}` });
      return { json: { uri, cid: w.bskyRecords.get(uri)!.cid } };
    }
    case "com.atproto.repo.getRecord": {
      const uri = `at://${s.url.searchParams.get("repo")}/${s.url.searchParams.get("collection")}/${s.url.searchParams.get("rkey")}`;
      const r = w.bskyRecords.get(uri);
      return r ? { json: { uri, cid: r.cid, value: r.record } } : bskyErr(400, "RecordNotFound", "Could not locate record");
    }
    case "com.atproto.repo.putRecord": {
      const uri = `at://${j.repo}/${j.collection}/${j.rkey}`;
      w.bskyRecords.set(uri, { collection: j.collection, record: j.record, cid: `bafy${next()}` });
      return { json: { uri, cid: "x" } };
    }
    case "com.atproto.repo.deleteRecord": {
      const uri = `at://${j.repo}/${j.collection}/${j.rkey}`;
      if (!w.bskyRecords.delete(uri)) return bskyErr(400, "InvalidRequest", "Could not locate record");
      w.deleted.push(uri);
      return { json: {} };
    }
  }
  return bskyErr(400, "MethodNotImplemented", `Method Not Implemented: ${nsid}`);
}

export async function handle(w: World, req: Request): Promise<Response> {
  const s = await normalize(req);
  w.seen.push(s);
  let reply: Reply;
  if ((s.service === "meta" || s.service === "threads") && w.failNext?.service === s.service) {
    reply = { status: w.failNext.status, json: { error: w.failNext.error } };
    w.failNext = undefined;
  } else if (s.service === "meta") reply = routeMeta(w, s);
  else if (s.service === "threads") reply = routeThreads(w, s);
  else if (s.service === "bluesky") reply = routeBluesky(w, s);
  else if (s.service === "cdn") reply = s.path.endsWith(".png") ? { bytes: PNG, type: "image/png" } : s.path.endsWith(".jpg") ? { bytes: JPEG, type: "image/jpeg" } : { status: 404, text: "not found" };
  else if (s.service === "web") reply = { text: `<html><head><title>Acme</title><meta property="og:title" content="Acme Windows spring sale"><meta property="og:description" content="20% off"></head></html>`, type: "text/html" };
  else reply = { status: 404, text: "not found" };
  if (reply.bytes) return new Response(reply.bytes as Uint8Array<ArrayBuffer>, { status: reply.status ?? 200, headers: { "content-type": reply.type ?? "application/octet-stream" } });
  if (reply.text !== undefined) return new Response(reply.text, { status: reply.status ?? 200, headers: { "content-type": reply.type ?? "text/plain" } });
  return new Response(JSON.stringify(reply.json ?? {}), { status: reply.status ?? 200, headers: { "content-type": "application/json" } });
}

/** A fetch that answers from the world (hosts: graph.test, bsky.test, cdn.test, web.test). */
export function worldFetch(w: World): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => handle(w, new Request(input, init))) as typeof fetch;
}

export const BASES: Record<string, string> = { meta: "https://graph.test/meta", threads: "https://graph.test/threads", bluesky: "https://bsky.test" };

/** The same world on a real address, for a program on this computer (the gateway's tests). Its own host names map to paths. */
export async function worldServer(w: World): Promise<{ base: string; close: () => Promise<void> }> {
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks);
    // /<host>/<path>: e.g. /graph.test/meta/111/posts
    const [, host, ...rest] = (req.url ?? "/").split("/");
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
    const reply = await handle(w, new Request(`https://${host}/${rest.join("/")}`, { method: req.method, headers, ...(body.length ? { body } : {}) }));
    res.writeHead(reply.status, { "content-type": reply.headers.get("content-type") ?? "application/json" });
    res.end(Buffer.from(await reply.arrayBuffer()));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { base, close: () => new Promise((r) => server.close(() => r())) };
}
