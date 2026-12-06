// What each tool does on each platform. Answers are made alike across platforms (id, text,
// created_at, link and counts), so the AI reads one shape.
import { SocialError, type PageAccount, type SocialContext } from "./types.js";
import type { Account } from "./accounts.js";
import { Graph, listed } from "./graph.js";
import { Bluesky, facetsFor, parseAtUri, postLink, BLUESKY_MAX_IMAGE_BYTES } from "./bluesky.js";
import { imageBytes, type DraftImage } from "./media.js";
import { sleeper, type Json } from "./http.js";
import type { Draft } from "./drafts.js";

export const NUMERIC_ID = "^[0-9]{1,40}(_[0-9]{1,40})?$";

function graphFor(ctx: SocialContext, a: Account): Graph {
  if (a.platform === "threads") return new Graph(ctx, "Threads", ctx.accounts.threads!.token);
  return new Graph(ctx, a.platform === "instagram" ? "Instagram" : "Facebook", a.page!.token);
}

function metaId(id: string, what: string): string {
  if (!new RegExp(NUMERIC_ID).test(id)) throw new SocialError(`"${id}" isn't a ${what} id from this account. Use an id from get_posts or get_post_comments.`);
  return id;
}

function blueskyUri(id: string, what: string): string {
  if (!parseAtUri(id)) throw new SocialError(`"${id}" isn't a Bluesky ${what} id. Use an id (at://…) from get_posts or get_post_comments.`);
  return id;
}

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

// ---------- reading ----------

export async function getPosts(ctx: SocialContext, a: Account, limit: number, next: string | undefined, scheduled: boolean): Promise<Json> {
  if (scheduled && a.platform !== "facebook") throw new SocialError("Only Facebook keeps scheduled posts: Instagram, Threads and Bluesky can't schedule through their APIs.");
  switch (a.platform) {
    case "facebook": {
      const g = graphFor(ctx, a);
      if (scheduled) {
        const r = await g.get(`/${a.id}/scheduled_posts`, { fields: "id,message,scheduled_publish_time,created_time", limit, after: next }, "the scheduled posts");
        return listed(r, (p) => ({ id: p.id, text: p.message ?? "", scheduled_for: typeof p.scheduled_publish_time === "number" ? new Date(p.scheduled_publish_time * 1000).toISOString() : p.scheduled_publish_time, created_at: p.created_time }));
      }
      const r = await g.get(`/${a.id}/posts`, { fields: "id,message,created_time,permalink_url,full_picture,status_type", limit, after: next }, "the Page's posts");
      return listed(r, (p) => ({ id: p.id, text: p.message ?? "", created_at: p.created_time, link: p.permalink_url, ...(p.full_picture ? { picture: p.full_picture } : {}) }));
    }
    case "instagram": {
      const r = await graphFor(ctx, a).get(`/${a.id}/media`, { fields: "id,caption,media_type,permalink,timestamp,like_count,comments_count", limit, after: next }, "the account's posts");
      return listed(r, (p) => ({ id: p.id, text: p.caption ?? "", type: p.media_type, created_at: p.timestamp, link: p.permalink, likes: p.like_count, comments: p.comments_count }));
    }
    case "threads": {
      const r = await graphFor(ctx, a).get(`/${a.id}/threads`, { fields: "id,text,media_type,permalink,timestamp", limit, after: next }, "the profile's posts");
      return listed(r, (p) => ({ id: p.id, text: p.text ?? "", type: p.media_type, created_at: p.timestamp, link: p.permalink }));
    }
    case "bluesky": {
      const b = new Bluesky(ctx);
      const r = await b.xrpc("GET", "app.bsky.feed.getAuthorFeed", { actor: await b.did, limit, cursor: next, filter: "posts_no_replies" }, undefined, "the account's posts");
      const items = (Array.isArray(r.feed) ? r.feed : []).map((f: Json) => bskyPost(f.post, b.handle));
      return { items, ...(typeof r.cursor === "string" && items.length >= limit ? { next_page: r.cursor } : {}) };
    }
  }
}

function bskyPost(p: Json, handle: string): Json {
  return {
    id: p.uri,
    text: p.record?.text ?? "",
    created_at: p.record?.createdAt ?? p.indexedAt,
    link: postLink(p.author?.handle ?? handle, p.uri),
    likes: p.likeCount,
    reposts: p.repostCount,
    replies: p.replyCount,
    quotes: p.quoteCount,
  };
}

export async function getComments(ctx: SocialContext, a: Account, postId: string, limit: number, next: string | undefined): Promise<Json> {
  switch (a.platform) {
    case "facebook": {
      const r = await graphFor(ctx, a).get(`/${metaId(postId, "post")}/comments`, { fields: "id,from{id,name},message,created_time,like_count,comment_count,is_hidden,permalink_url", limit, after: next, order: "reverse_chronological" }, "that post");
      return listed(r, (c) => ({ id: c.id, from: c.from?.name ?? "(hidden by Facebook)", text: c.message ?? "", created_at: c.created_time, likes: c.like_count, replies: c.comment_count, hidden: c.is_hidden === true }));
    }
    case "instagram": {
      const r = await graphFor(ctx, a).get(`/${metaId(postId, "post")}/comments`, { fields: "id,text,username,timestamp,like_count,hidden,replies{id,text,username,timestamp}", limit, after: next }, "that post");
      return listed(r, (c) => ({
        id: c.id,
        from: c.username ? `@${c.username}` : "",
        text: c.text ?? "",
        created_at: c.timestamp,
        likes: c.like_count,
        hidden: c.hidden === true,
        ...(Array.isArray(c.replies?.data) && c.replies.data.length ? { replies: c.replies.data.map((r: Json) => ({ id: r.id, from: `@${r.username}`, text: r.text, created_at: r.timestamp })) } : {}),
      }));
    }
    case "threads": {
      const r = await graphFor(ctx, a).get(`/${metaId(postId, "post")}/replies`, { fields: "id,text,username,timestamp,permalink,hide_status,has_replies", limit, after: next }, "that post");
      return listed(r, (c) => ({ id: c.id, from: c.username ? `@${c.username}` : "", text: c.text ?? "", created_at: c.timestamp, link: c.permalink, hidden: c.hide_status === "HIDDEN", has_replies: c.has_replies === true }));
    }
    case "bluesky": {
      const b = new Bluesky(ctx);
      const r = await b.xrpc("GET", "app.bsky.feed.getPostThread", { uri: blueskyUri(postId, "post"), depth: 2, parentHeight: 0 }, undefined, "that post");
      const replies: Json[] = Array.isArray(r.thread?.replies) ? r.thread.replies : [];
      const items = replies
        .filter((x) => x?.post)
        .slice(0, limit)
        .map((x) => ({
          id: x.post.uri,
          from: `@${x.post.author?.handle ?? "unknown"}`,
          text: x.post.record?.text ?? "",
          created_at: x.post.record?.createdAt,
          likes: x.post.likeCount,
          ...(Array.isArray(x.replies) && x.replies.length ? { replies: x.replies.filter((y: Json) => y?.post).map((y: Json) => ({ id: y.post.uri, from: `@${y.post.author?.handle}`, text: y.post.record?.text ?? "" })) } : {}),
        }));
      return { items };
    }
  }
}

/** Metrics one by one when Meta refuses the set (one may have been retired since). */
async function metrics(g: Graph, path: string, names: string[], params: Json, what: string): Promise<Json> {
  const shape = (rows: Json[]) => {
    const out: Json = {};
    for (const m of rows) {
      const values = Array.isArray(m.values) ? m.values : [];
      if (m.total_value) out[m.name] = m.total_value.value;
      else if (values.length === 1) out[m.name] = values[0].value;
      else if (values.length) out[m.name] = values.map((v: Json) => ({ date: String(v.end_time ?? "").slice(0, 10), value: v.value }));
    }
    return out;
  };
  try {
    const r = await g.get(path, { metric: names.join(","), ...params }, what);
    return shape(Array.isArray(r.data) ? r.data : []);
  } catch (err) {
    if (!(err instanceof SocialError) || !/didn't accept that|isn't|invalid|metric/i.test(err.message)) throw err;
    const out: Json = {};
    const missing: string[] = [];
    for (const name of names) {
      try {
        const r = await g.get(path, { metric: name, ...params }, what);
        Object.assign(out, shape(Array.isArray(r.data) ? r.data : []));
      } catch {
        missing.push(name);
      }
    }
    if (missing.length) out.not_available = missing;
    return out;
  }
}

export async function getInsights(ctx: SocialContext, a: Account, postId: string | undefined, since: string | undefined, until: string | undefined): Promise<Json> {
  const now = (ctx.now ?? Date.now)();
  const end = until ? Date.parse(`${until}T23:59:59Z`) : now;
  const start = since ? Date.parse(`${since}T00:00:00Z`) : end - 28 * 86_400_000;
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end) throw new SocialError("since and until should be dates like 2026-11-01, with since before until.");
  if (end - start > 92 * 86_400_000) throw new SocialError("Ask for at most 92 days at a time.");
  const range = { since: Math.floor(start / 1000), until: Math.floor(end / 1000) };
  const period = postId ? {} : { from: day(start), to: day(end) };
  switch (a.platform) {
    case "facebook": {
      const g = graphFor(ctx, a);
      if (postId) return { post: postId, ...(await metrics(g, `/${metaId(postId, "post")}/insights`, ["post_media_view", "post_total_media_view_unique", "post_clicks", "post_reactions_by_type_total"], {}, "that post")) };
      return { ...period, ...(await metrics(g, `/${a.id}/insights`, ["page_media_view", "page_total_media_view_unique", "page_post_engagements", "page_follows", "page_daily_follows_unique", "page_daily_unfollows_unique"], { period: "day", ...range }, "the Page")) };
    }
    case "instagram": {
      const g = graphFor(ctx, a);
      if (postId) return { post: postId, ...(await metrics(g, `/${metaId(postId, "post")}/insights`, ["views", "reach", "likes", "comments", "shares", "saved", "total_interactions"], {}, "that post")) };
      const counts = await g.get(`/${a.id}`, { fields: "followers_count,follows_count,media_count" }, "the account");
      const totals = await metrics(g, `/${a.id}/insights`, ["views", "reach", "accounts_engaged", "total_interactions"], { period: "day", metric_type: "total_value", ...range }, "the account");
      return { ...period, followers: counts.followers_count, following: counts.follows_count, posts: counts.media_count, ...totals };
    }
    case "threads": {
      const g = graphFor(ctx, a);
      if (postId) return { post: postId, ...(await metrics(g, `/${metaId(postId, "post")}/insights`, ["views", "likes", "replies", "reposts", "quotes", "shares"], {}, "that post")) };
      return { ...period, ...(await metrics(g, `/${a.id}/threads_insights`, ["views", "likes", "replies", "reposts", "quotes", "followers_count"], range, "the profile")) };
    }
    case "bluesky": {
      const b = new Bluesky(ctx);
      if (postId) {
        const r = await b.xrpc("GET", "app.bsky.feed.getPosts", { uris: [blueskyUri(postId, "post")] }, undefined, "that post");
        const p = Array.isArray(r.posts) ? r.posts[0] : undefined;
        if (!p) throw new SocialError("Bluesky couldn't find that post.");
        return { post: postId, likes: p.likeCount, reposts: p.repostCount, replies: p.replyCount, quotes: p.quoteCount, note: "Bluesky shares counts only: it has no views or reach." };
      }
      const p = await b.xrpc("GET", "app.bsky.actor.getProfile", { actor: await b.did }, undefined, "the account");
      return { followers: p.followersCount, following: p.followsCount, posts: p.postsCount, note: "Bluesky shares totals only, not results by date." };
    }
  }
}

// ---------- comments ----------

export async function reply(ctx: SocialContext, a: Account, commentId: string, text: string): Promise<Json> {
  switch (a.platform) {
    case "facebook": {
      const r = await graphFor(ctx, a).post(`/${metaId(commentId, "comment")}/comments`, { message: text }, "that comment");
      return { id: r.id, replied_to: commentId };
    }
    case "instagram": {
      const r = await graphFor(ctx, a).post(`/${metaId(commentId, "comment")}/replies`, { message: text }, "that comment");
      return { id: r.id, replied_to: commentId };
    }
    case "threads": {
      const g = graphFor(ctx, a);
      const container = await g.post(`/${a.id}/threads`, { media_type: "TEXT", text, reply_to_id: metaId(commentId, "reply") }, "that reply");
      await threadsReady(ctx, g, String(container.id));
      const r = await g.post(`/${a.id}/threads_publish`, { creation_id: container.id }, "the reply");
      return { id: r.id, replied_to: commentId };
    }
    case "bluesky": {
      const b = new Bluesky(ctx);
      const parent = await bskyGet(b, blueskyUri(commentId, "reply"));
      const root = parent.record?.reply?.root ?? { uri: parent.uri, cid: parent.cid };
      const record = { $type: "app.bsky.feed.post", text, createdAt: new Date((ctx.now ?? Date.now)()).toISOString(), facets: await facetsFor(text, (h) => b.resolveHandle(h)), reply: { root: { uri: root.uri, cid: root.cid }, parent: { uri: parent.uri, cid: parent.cid } } };
      const r = await b.xrpc("POST", "com.atproto.repo.createRecord", { repo: await b.did, collection: "app.bsky.feed.post", record }, undefined, "that reply");
      return { id: r.uri, replied_to: commentId, link: postLink(b.handle, r.uri) };
    }
  }
}

async function bskyGet(b: Bluesky, uri: string): Promise<Json> {
  const r = await b.xrpc("GET", "app.bsky.feed.getPosts", { uris: [uri] }, undefined, "that post");
  const p = Array.isArray(r.posts) ? r.posts[0] : undefined;
  if (!p) throw new SocialError("Bluesky couldn't find that post or reply. It may have been deleted.");
  return p;
}

export async function hide(ctx: SocialContext, a: Account, commentId: string, hidden: boolean): Promise<Json> {
  switch (a.platform) {
    case "facebook":
      await graphFor(ctx, a).post(`/${metaId(commentId, "comment")}`, { is_hidden: hidden }, "that comment");
      return { id: commentId, hidden };
    case "instagram":
      await graphFor(ctx, a).post(`/${metaId(commentId, "comment")}`, { hide: hidden }, "that comment");
      return { id: commentId, hidden, ...(hidden ? { note: "Instagram always shows the account's own comments, even hidden." } : {}) };
    case "threads":
      await graphFor(ctx, a).post(`/${metaId(commentId, "reply")}/manage_reply`, { hide: hidden }, "that reply");
      return { id: commentId, hidden };
    case "bluesky": {
      // A thread gate on the post the reply belongs to lists the hidden replies.
      const b = new Bluesky(ctx);
      const replyPost = await bskyGet(b, blueskyUri(commentId, "reply"));
      const rootUri: string | undefined = replyPost.record?.reply?.root?.uri;
      const root = rootUri ? parseAtUri(rootUri) : undefined;
      const did = await b.did;
      if (!rootUri || !root || root.repo !== did) throw new SocialError("Bluesky only lets an account hide replies to its own posts.");
      let existing: Json = {};
      try {
        const r = await b.xrpc("GET", "com.atproto.repo.getRecord", { repo: did, collection: "app.bsky.feed.threadgate", rkey: root.rkey });
        existing = r.value ?? {};
      } catch {
        // no gate yet
      }
      const list = new Set<string>(Array.isArray(existing.hiddenReplies) ? existing.hiddenReplies : []);
      if (hidden) list.add(commentId);
      else list.delete(commentId);
      if (list.size > 300) throw new SocialError("Bluesky hides at most 300 replies on one post.");
      const record: Json = { $type: "app.bsky.feed.threadgate", post: rootUri, createdAt: existing.createdAt ?? new Date((ctx.now ?? Date.now)()).toISOString(), hiddenReplies: [...list] };
      if (Array.isArray(existing.allow)) record.allow = existing.allow;
      await b.xrpc("POST", "com.atproto.repo.putRecord", { repo: did, collection: "app.bsky.feed.threadgate", rkey: root.rkey, record });
      return { id: commentId, hidden };
    }
  }
}

// ---------- deleting ----------

/** The post's own words, to show the person before it's deleted. Undefined when it can't be read. */
export async function postWords(ctx: SocialContext, a: Account, postId: string): Promise<string | undefined> {
  try {
    switch (a.platform) {
      case "facebook":
        return (await graphFor(ctx, a).get(`/${metaId(postId, "post")}`, { fields: "message" })).message || undefined;
      case "instagram":
        return (await graphFor(ctx, a).get(`/${metaId(postId, "post")}`, { fields: "caption" })).caption || undefined;
      case "threads":
        return (await graphFor(ctx, a).get(`/${metaId(postId, "post")}`, { fields: "text" })).text || undefined;
      case "bluesky":
        return (await bskyGet(new Bluesky(ctx), blueskyUri(postId, "post"))).record?.text || undefined;
    }
  } catch {
    return undefined;
  }
}

export async function deletePost(ctx: SocialContext, a: Account, postId: string): Promise<Json> {
  switch (a.platform) {
    case "facebook":
    case "instagram":
    case "threads":
      await graphFor(ctx, a).delete(`/${metaId(postId, "post")}`, "that post");
      return { id: postId, deleted: true };
    case "bluesky": {
      const b = new Bluesky(ctx);
      const parts = parseAtUri(blueskyUri(postId, "post"));
      if (!parts || parts.repo !== (await b.did) || parts.collection !== "app.bsky.feed.post") throw new SocialError("That isn't one of this account's Bluesky posts, so it can't be deleted from here.");
      await b.xrpc("POST", "com.atproto.repo.deleteRecord", { repo: parts.repo, collection: parts.collection, rkey: parts.rkey }, undefined, "that post");
      return { id: postId, deleted: true };
    }
  }
}

// ---------- publishing ----------

export interface Published {
  postId: string;
  link?: string;
  scheduledFor?: string;
}

/** Waits for Meta to finish a container (Instagram or Threads), up to about a minute. */
async function waitFinished(ctx: SocialContext, g: Graph, id: string, field: "status_code" | "status"): Promise<void> {
  const sleep = sleeper(ctx);
  for (let i = 0; i < 30; i++) {
    const r = await g.get(`/${id}`, { fields: field === "status" ? "status,error_message" : "status_code,status" }, "the post being prepared");
    const status = String(r[field] ?? "");
    if (status === "FINISHED" || status === "PUBLISHED") return;
    if (status === "ERROR" || status === "EXPIRED") throw new SocialError(`${g.service} couldn't prepare the post${r.error_message ? ` (${r.error_message})` : typeof r.status === "string" && r.status !== status ? ` (${r.status})` : ""}. Check the picture (Instagram needs a JPEG) and try again.`);
    await sleep(2_000);
  }
  throw new SocialError(`${g.service} is still preparing the post. Try publishing the draft again in a few minutes.`);
}

const threadsReady = (ctx: SocialContext, g: Graph, id: string) => waitFinished(ctx, g, id, "status");

/**
 * A public address for a picture on this computer, for Instagram and Threads (they only take
 * addresses): uploaded to a Facebook Page as an unpublished photo, which nobody sees, and
 * removed again after posting. Meta doesn't document this use, so a refusal says so plainly.
 */
async function hostOnPage(ctx: SocialContext, page: PageAccount, image: DraftImage, folder: string, hosted: string[]): Promise<string> {
  const file = await imageBytes(ctx, image, folder);
  const g = new Graph(ctx, "Facebook", page.token);
  const photo = await g.upload(`/${page.id}/photos`, { published: "false" }, { name: file.name, type: file.type, bytes: file.bytes }, "the Page");
  hosted.push(String(photo.id));
  const info = await g.get(`/${photo.id}`, { fields: "images" }, "the uploaded picture");
  const best = (Array.isArray(info.images) ? info.images : []).sort((x: Json, y: Json) => (y.width ?? 0) - (x.width ?? 0))[0];
  if (typeof best?.source !== "string") throw new SocialError(`Facebook didn't give an address for ${image.label}, so it can't go to Instagram or Threads. Use a picture at a public web address (https://…) instead.`);
  return best.source;
}

/** Removes the stand-in photos; never fails a post that went out. */
async function unhost(ctx: SocialContext, page: PageAccount | undefined, hosted: string[]): Promise<void> {
  if (!page) return;
  const g = new Graph(ctx, "Facebook", page.token);
  for (const id of hosted) await g.delete(`/${id}`).catch(() => {});
}

/** The Page that lends a picture an address: Instagram's own Page, or (Threads) the first Page connected. */
function hostPage(ctx: SocialContext, a: Account): PageAccount | undefined {
  return a.platform === "instagram" ? a.page : ctx.accounts.facebook?.needsSignIn ? undefined : ctx.accounts.facebook?.pages[0];
}

async function publicUrls(ctx: SocialContext, a: Account, draft: Draft, folder: string, hosted: string[]): Promise<string[]> {
  const urls: string[] = [];
  for (const img of draft.images) {
    if (img.url) urls.push(img.url);
    else {
      const page = hostPage(ctx, a);
      if (!page) {
        throw new SocialError(
          `${a.platform === "threads" ? "Threads" : "Instagram"} only takes pictures from a public web address, and there's no Facebook Page connected for this client to lend ${img.label} one. Use a picture at a public address (https://…), or connect the client's Facebook Page.`,
        );
      }
      urls.push(await hostOnPage(ctx, page, img, folder, hosted));
    }
  }
  return urls;
}

function postText(draft: Draft, withLink: boolean): string {
  return withLink && draft.link && !draft.text.includes(draft.link) ? `${draft.text}${draft.text ? "\n\n" : ""}${draft.link}` : draft.text;
}

export async function publish(ctx: SocialContext, a: Account, draft: Draft, folder: string): Promise<Published> {
  switch (a.platform) {
    case "facebook":
      return publishFacebook(ctx, a, draft, folder);
    case "instagram": {
      const g = graphFor(ctx, a);
      const hosted: string[] = [];
      try {
        const urls = await publicUrls(ctx, a, draft, folder, hosted);
        const caption = postText(draft, true);
        let creation: string;
        if (urls.length === 1) {
          const c = await g.post(`/${a.id}/media`, { image_url: urls[0], caption, alt_text: draft.images[0]?.alt }, "the account");
          creation = String(c.id);
        } else {
          const children: string[] = [];
          for (const [i, url] of urls.entries()) {
            const c = await g.post(`/${a.id}/media`, { image_url: url, is_carousel_item: true, alt_text: draft.images[i]?.alt }, "the account");
            children.push(String(c.id));
          }
          for (const id of children) await waitFinished(ctx, g, id, "status_code");
          const c = await g.post(`/${a.id}/media`, { media_type: "CAROUSEL", children: children.join(","), caption }, "the account");
          creation = String(c.id);
        }
        await waitFinished(ctx, g, creation, "status_code");
        const r = await g.post(`/${a.id}/media_publish`, { creation_id: creation }, "the account");
        const info = await g.get(`/${r.id}`, { fields: "permalink" }).catch(() => ({}) as Json);
        return { postId: String(r.id), ...(info.permalink ? { link: info.permalink } : {}) };
      } finally {
        await unhost(ctx, hostPage(ctx, a), hosted);
      }
    }
    case "threads": {
      const g = graphFor(ctx, a);
      const hosted: string[] = [];
      try {
        const urls = await publicUrls(ctx, a, draft, folder, hosted);
        let creation: string;
        if (!urls.length) {
          const c = await g.post(`/${a.id}/threads`, { media_type: "TEXT", text: draft.text, ...(draft.link ? { link_attachment: draft.link } : {}) }, "the profile");
          creation = String(c.id);
        } else if (urls.length === 1) {
          const c = await g.post(`/${a.id}/threads`, { media_type: "IMAGE", image_url: urls[0], text: postText(draft, true), alt_text: draft.images[0]?.alt }, "the profile");
          creation = String(c.id);
        } else {
          const children: string[] = [];
          for (const [i, url] of urls.entries()) {
            const c = await g.post(`/${a.id}/threads`, { media_type: "IMAGE", image_url: url, is_carousel_item: true, alt_text: draft.images[i]?.alt }, "the profile");
            children.push(String(c.id));
          }
          for (const id of children) await threadsReady(ctx, g, id);
          const c = await g.post(`/${a.id}/threads`, { media_type: "CAROUSEL", children: children.join(","), text: postText(draft, true) }, "the profile");
          creation = String(c.id);
        }
        await threadsReady(ctx, g, creation);
        const r = await g.post(`/${a.id}/threads_publish`, { creation_id: creation }, "the profile");
        const info = await g.get(`/${r.id}`, { fields: "permalink" }).catch(() => ({}) as Json);
        return { postId: String(r.id), ...(info.permalink ? { link: info.permalink } : {}) };
      } finally {
        await unhost(ctx, hostPage(ctx, a), hosted);
      }
    }
    case "bluesky":
      return publishBluesky(ctx, draft, folder);
  }
}

async function publishFacebook(ctx: SocialContext, a: Account, draft: Draft, folder: string): Promise<Published> {
  const g = graphFor(ctx, a);
  const scheduled = draft.publishAt !== undefined;
  const when = scheduled ? { published: false, scheduled_publish_time: Math.floor(draft.publishAt! / 1000) } : {};
  let r: Json;
  if (draft.images.length) {
    // Each picture goes up unpublished, then one post carries them all.
    const media: string[] = [];
    for (const img of draft.images) {
      const params: Record<string, string> = { published: "false", ...(scheduled ? { temporary: "true" } : {}) };
      const photo = img.url ? await g.post(`/${a.id}/photos`, { ...params, url: img.url }, "the Page") : await g.upload(`/${a.id}/photos`, params, await imageBytes(ctx, img, folder), "the Page");
      media.push(String(photo.id));
    }
    const attached: Json = {};
    media.forEach((id, i) => (attached[`attached_media[${i}]`] = JSON.stringify({ media_fbid: id })));
    r = await g.post(`/${a.id}/feed`, { message: postText(draft, true), ...attached, ...when, ...(scheduled ? { unpublished_content_type: "SCHEDULED" } : {}) }, "the Page");
  } else {
    r = await g.post(`/${a.id}/feed`, { message: draft.text, link: draft.link, ...when }, "the Page");
  }
  const id = String(r.id ?? r.post_id);
  const info = scheduled ? ({} as Json) : await g.get(`/${id}`, { fields: "permalink_url" }).catch(() => ({}) as Json);
  return { postId: id, ...(info.permalink_url ? { link: info.permalink_url } : {}), ...(scheduled ? { scheduledFor: new Date(draft.publishAt!).toISOString() } : {}) };
}

/** A link card for Bluesky from the page's own title and description (best effort; the link still works without it). */
async function linkCard(ctx: SocialContext, b: Bluesky, url: string): Promise<Json | undefined> {
  try {
    const res = await ctx.fetch(url, { signal: AbortSignal.timeout(10_000), headers: { accept: "text/html" } });
    if (!res.ok) return undefined;
    const html = (await res.text()).slice(0, 300_000);
    const meta = (name: string) => {
      const m = new RegExp(`<meta[^>]+(?:property|name)=["']${name}["'][^>]*content=["']([^"']*)["']`, "i").exec(html) ?? new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${name}["']`, "i").exec(html);
      return m?.[1]?.trim();
    };
    const title = meta("og:title") ?? /<title[^>]*>([^<]*)<\/title>/i.exec(html)?.[1]?.trim() ?? new URL(url).hostname;
    const description = meta("og:description") ?? meta("description") ?? "";
    const card: Json = { uri: url, title: title.slice(0, 300), description: description.slice(0, 1000) };
    const image = meta("og:image");
    if (image && /^https:\/\//.test(image)) {
      const pic = await ctx.fetch(image, { signal: AbortSignal.timeout(10_000) });
      const bytes = new Uint8Array(await pic.arrayBuffer());
      const type = pic.headers.get("content-type") ?? "image/jpeg";
      if (pic.ok && bytes.length <= 1_000_000 && /^image\//.test(type)) {
        const blob = await b.xrpc("POST", "com.atproto.repo.uploadBlob", undefined, { bytes, type });
        card.thumb = blob.blob;
      }
    }
    return { $type: "app.bsky.embed.external", external: card };
  } catch {
    return undefined;
  }
}

async function publishBluesky(ctx: SocialContext, draft: Draft, folder: string): Promise<Published> {
  const b = new Bluesky(ctx);
  // The link stays in the text (so it's clickable) and, without pictures, also gets a card.
  const text = postText(draft, true);
  const record: Json = { $type: "app.bsky.feed.post", text, createdAt: new Date((ctx.now ?? Date.now)()).toISOString() };
  const facets = await facetsFor(text, (h) => b.resolveHandle(h));
  if (facets.length) record.facets = facets;
  if (draft.images.length) {
    const images: Json[] = [];
    for (const img of draft.images) {
      const file = await imageBytes(ctx, img, folder);
      if (file.bytes.length > BLUESKY_MAX_IMAGE_BYTES) throw new SocialError(`${img.label} is too big for Bluesky (at most 2 MB).`);
      const blob = await b.xrpc("POST", "com.atproto.repo.uploadBlob", undefined, { bytes: file.bytes, type: file.type }, "the picture");
      images.push({ alt: img.alt ?? "", image: blob.blob });
    }
    record.embed = { $type: "app.bsky.embed.images", images };
  } else if (draft.link) {
    const card = await linkCard(ctx, b, draft.link);
    if (card) record.embed = card;
  }
  const r = await b.xrpc("POST", "com.atproto.repo.createRecord", { repo: await b.did, collection: "app.bsky.feed.post", record }, undefined, "the account");
  return { postId: String(r.uri), ...(postLink(b.handle, String(r.uri)) ? { link: postLink(b.handle, String(r.uri)) } : {}) };
}
