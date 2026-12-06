// The Social server's tools (packages/social) against a stand-in Meta, Threads and Bluesky:
// reading, drafts and previews, publishing only with confirm and the person's OK, the
// Instagram picture flow, Threads and Bluesky posting, comments, deleting, expired sign-ins,
// and tokens never reaching an answer.
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SOCIAL_TOOLS, SocialError, deleteText, facetsFor, forgetBlueskySessions, graphemes, type SocialContext } from "../packages/social/src/index.js";
import { BASES, BSKY_DID, BSKY_HANDLE, BSKY_PASSWORD, JPEG, PAGE_TOKEN, PNG, THREADS_TOKEN, newWorld, worldAccounts, worldFetch, type World } from "./social-fakes.js";

const NOW = Date.parse("2026-12-06T15:00:00Z");
const dirs: string[] = [];
function tempDir(): string {
  const d = fs.mkdtempSync(join(tmpdir(), "rk-social-"));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
beforeEach(() => forgetBlueskySessions());

function setup(opts: { accounts?: Record<string, unknown>; approve?: (m: string) => Promise<boolean>; dataDir?: string } = {}) {
  const world = newWorld();
  const asked: string[] = [];
  const ctx: SocialContext = {
    accounts: (opts.accounts ?? worldAccounts()) as SocialContext["accounts"],
    fetch: worldFetch(world),
    base: (name, fallback) => BASES[name] ?? fallback,
    dataDir: opts.dataDir ?? tempDir(),
    approve: async (m) => {
      asked.push(m);
      return opts.approve ? opts.approve(m) : true;
    },
    sleep: async () => {},
    now: () => NOW,
  };
  return { world, ctx, asked };
}

const tool = (name: string) => {
  const t = SOCIAL_TOOLS.find((x) => x.name === name);
  if (!t) throw new Error(`no tool ${name}`);
  return t;
};
const run = (ctx: SocialContext, name: string, args: Record<string, unknown> = {}) => tool(name).run(args, ctx) as Promise<any>;

async function failure(ctx: SocialContext, name: string, args: Record<string, unknown>): Promise<string> {
  try {
    await run(ctx, name, args);
  } catch (err) {
    expect(err).toBeInstanceOf(SocialError);
    const m = (err as Error).message;
    for (const secret of [PAGE_TOKEN, THREADS_TOKEN, BSKY_PASSWORD, "SECRETJWT"]) expect(m).not.toContain(secret);
    return m;
  }
  throw new Error("expected a failure");
}

function image(name: string, bytes: Uint8Array): string {
  const file = join(tempDir(), name);
  fs.writeFileSync(file, bytes);
  return file;
}

describe("Social: reading", () => {
  it("lists the client's accounts: Pages, their Instagram accounts, Threads and Bluesky", async () => {
    const { ctx } = setup();
    const r = await run(ctx, "list_accounts");
    expect(r.accounts.map((a: any) => a.account)).toEqual(["facebook:111", "facebook:112", "instagram:17841400000000001", "threads:222", `bluesky:${BSKY_HANDLE}`]);
    expect(r.accounts[0]).toMatchObject({ platform: "Facebook", name: "Acme Windows", can_schedule: true });
    expect(JSON.stringify(r)).not.toContain(PAGE_TOKEN);
  });

  it("says so plainly when nothing is connected, and lists what there is for an unknown account", async () => {
    const empty = setup({ accounts: {} });
    expect((await run(empty.ctx, "list_accounts")).note).toMatch(/No social accounts are connected/);
    const { ctx } = setup();
    expect(await failure(ctx, "get_posts", { account: "facebook:999" })).toMatch(/has no account "facebook:999".*facebook:111 \(Facebook Acme Windows\)/);
  });

  it("reads a Page's posts with the Page's own token in the header, never in the address", async () => {
    const { ctx, world } = setup();
    const r = await run(ctx, "get_posts", { account: "facebook:111" });
    expect(r.items[0]).toMatchObject({ id: "111_1", text: "Spring sale on windows", link: "https://www.facebook.com/111_1" });
    expect(r.next_page).toBe("AFTER1");
    const req = world.seen.find((s) => s.path === "/111/posts")!;
    expect(req.headers.authorization).toBe(`Bearer ${PAGE_TOKEN}`);
    expect(req.url.toString()).not.toContain(PAGE_TOKEN);
    expect(req.form.fields).toContain("permalink_url");
  });

  it("reads Instagram, Threads and Bluesky posts in the same shape", async () => {
    const { ctx, world } = setup();
    expect((await run(ctx, "get_posts", { account: "instagram:17841400000000001" })).items[0]).toMatchObject({ id: "17900000000000001", likes: 5, comments: 1 });
    expect((await run(ctx, "get_posts", { account: "threads:222" })).items[0]).toMatchObject({ id: "18000000000000001", text: "Window tip of the day" });
    const t = world.seen.find((s) => s.service === "threads")!;
    expect(t.form.access_token).toBe(THREADS_TOKEN);
    expect(t.headers.authorization).toBeUndefined();
    const b = await run(ctx, "get_posts", { account: `bluesky:${BSKY_HANDLE}` });
    expect(b.items).toEqual([expect.objectContaining({ id: `at://${BSKY_DID}/app.bsky.feed.post/3kroot`, link: `https://bsky.app/profile/${BSKY_HANDLE}/post/3kroot`, likes: 3 })]);
  });

  it("reads comments and basic results, listing a retired metric instead of failing", async () => {
    const { ctx } = setup();
    const c = await run(ctx, "get_post_comments", { account: "facebook:111", post_id: "111_1" });
    expect(c.items[0]).toMatchObject({ id: "1_77", from: "Jo Customer", hidden: false });
    const page = await run(ctx, "get_insights", { account: "facebook:111", since: "2026-11-01", until: "2026-11-30" });
    expect(page).toMatchObject({ from: "2026-11-01", to: "2026-11-30", not_available: ["page_daily_unfollows_unique"] });
    expect(page.page_media_view).toEqual([
      { date: "2026-11-29", value: 10 },
      { date: "2026-11-30", value: 12 },
    ]);
    expect(await run(ctx, "get_insights", { account: "instagram:17841400000000001" })).toMatchObject({ followers: 1200, reach: 300, views: 300 });
    expect(await run(ctx, "get_insights", { account: `bluesky:${BSKY_HANDLE}` })).toMatchObject({ followers: 410, posts: 120 });
    expect(await failure(ctx, "get_insights", { account: "facebook:111", since: "2026-01-01", until: "2026-11-30" })).toMatch(/at most 92 days/);
  });

  it("tells the person to sign in again when Meta stops accepting a token, without showing it", async () => {
    const { ctx, world } = setup();
    world.failNext = { service: "meta", status: 400, error: { message: `Error validating access token: Session has expired ${PAGE_TOKEN}`, type: "OAuthException", code: 190, error_subcode: 463 } };
    expect(await failure(ctx, "get_posts", { account: "facebook:111" })).toMatch(/Facebook stopped accepting this sign-in.*Sign in with Facebook again/);
    const flagged = setup({ accounts: worldAccounts({ threads: { ...worldAccounts().threads, needsSignIn: true } }) });
    expect(await failure(flagged.ctx, "get_posts", { account: "threads:222" })).toMatch(/Threads needs a new sign-in.*Sign in with Threads/);
  });
});

describe("Social: drafts and publishing", () => {
  it("makes a draft with a preview and posts nothing", async () => {
    const { ctx, world } = setup();
    const r = await run(ctx, "create_draft_post", { accounts: ["facebook:111", `bluesky:${BSKY_HANDLE}`], text: "Spring sale: 20% off", link: "https://web.test/sale" });
    expect(r.draft_id).toMatch(/^d_/);
    expect(r.preview).toContain("Nothing has been posted yet");
    expect(r.preview).toContain("• Facebook, Acme Windows: posted as soon as it's published");
    expect(r.next_step).toMatch(/word for word.*confirm: true/);
    expect(world.seen.filter((s) => s.method !== "GET")).toEqual([]);
  });

  it("refuses a draft a platform can't take, and says which and why", async () => {
    const { ctx } = setup();
    expect(await failure(ctx, "create_draft_post", { accounts: ["instagram:17841400000000001"], text: "No picture" })).toMatch(/Instagram @acmewindows: Instagram posts need at least one picture/);
    expect(await failure(ctx, "create_draft_post", { accounts: ["instagram:17841400000000001"], text: "PNG", images: [image("a.png", PNG)] })).toMatch(/only takes JPEG pictures, and a\.png isn't one/);
    expect(await failure(ctx, "create_draft_post", { accounts: [`bluesky:${BSKY_HANDLE}`], text: "é".repeat(301) })).toMatch(/301 characters.*at most 300/);
    expect(await failure(ctx, "create_draft_post", { accounts: ["threads:222"], text: "Later", publish_at: "2026-12-08T10:00:00Z" })).toMatch(/Threads can't schedule/);
    expect(await failure(ctx, "create_draft_post", { accounts: ["facebook:111"], text: "Too soon", publish_at: "2026-12-06T15:05:00Z" })).toMatch(/between 10 minutes and 30 days/);
    expect(await failure(ctx, "create_draft_post", { accounts: ["facebook:111"], images: ["C:/nowhere/missing.jpg"] })).toMatch(/Couldn't open the picture/);
  });

  it("publishes only with confirm: true and the person's OK, then not twice", async () => {
    const declined = setup({ approve: async () => false });
    const d = await run(declined.ctx, "create_draft_post", { accounts: ["facebook:111"], text: "Hello" });
    expect(await failure(declined.ctx, "publish_post", { draft_id: d.draft_id, confirm: false })).toMatch(/Not published. Show the person/);
    expect(declined.asked).toEqual([]);
    expect(await failure(declined.ctx, "publish_post", { draft_id: d.draft_id, confirm: true })).toMatch(/didn't allow publishing, so nothing was posted/);
    expect(declined.asked[0]).toMatch(/^Publish this post\?\n• Facebook Acme Windows\n\nHello/);
    expect(declined.world.seen.filter((s) => s.method === "POST")).toEqual([]);

    const { ctx, world, asked } = setup();
    const draft = await run(ctx, "create_draft_post", { accounts: ["facebook:111"], text: "Spring sale", link: "https://web.test/sale" });
    const done = await run(ctx, "publish_post", { draft_id: draft.draft_id, confirm: true });
    expect(asked).toHaveLength(1);
    expect(done.results).toEqual([expect.objectContaining({ account: "facebook:111", status: "published", link: expect.stringContaining("https://www.facebook.com/111_") })]);
    const feed = world.seen.find((s) => s.method === "POST" && s.path === "/111/feed")!;
    expect(feed.form).toMatchObject({ message: "Spring sale", link: "https://web.test/sale" });
    expect((await run(ctx, "publish_post", { draft_id: draft.draft_id, confirm: true })).note).toMatch(/already published/);
    expect(world.seen.filter((s) => s.path === "/111/feed")).toHaveLength(1);
  });

  it("keeps each client's drafts apart: a draft id from another client isn't found", async () => {
    const a = setup();
    const draft = await run(a.ctx, "create_draft_post", { accounts: ["facebook:111"], text: "For Acme" });
    const b = setup(); // another client: its own folder
    expect(await failure(b.ctx, "publish_post", { draft_id: draft.draft_id, confirm: true })).toMatch(/There's no draft .* for this client/);
    expect(b.world.seen.filter((s) => s.method === "POST")).toEqual([]);
  });

  it("schedules on Facebook with pictures from this computer", async () => {
    const { ctx, world } = setup();
    const draft = await run(ctx, "create_draft_post", { accounts: ["facebook:111"], text: "Coming soon", images: [image("a.jpg", JPEG), image("b.png", PNG)], publish_at: "2026-12-10T14:00:00Z" });
    expect(draft.preview).toContain("scheduled for Thu, 10 Dec 2026 14:00:00 GMT");
    const done = await run(ctx, "publish_post", { draft_id: draft.draft_id, confirm: true });
    expect(done.note).toMatch(/Scheduled: Facebook publishes it/);
    const photos = world.seen.filter((s) => s.path === "/111/photos");
    expect(photos.map((p) => [p.form.published, p.form.temporary, p.file?.type])).toEqual([
      ["false", "true", "image/jpeg"],
      ["false", "true", "image/png"],
    ]);
    const feed = world.seen.find((s) => s.path === "/111/feed")!;
    expect(feed.form).toMatchObject({ published: "false", scheduled_publish_time: String(Date.parse("2026-12-10T14:00:00Z") / 1000), unpublished_content_type: "SCHEDULED" });
    expect(Object.keys(feed.form).filter((k) => k.startsWith("attached_media"))).toHaveLength(2);
  });

  it("gives Instagram a picture from this computer through the Page, then removes the stand-in photo", async () => {
    const { ctx, world } = setup();
    const draft = await run(ctx, "create_draft_post", { accounts: ["instagram:17841400000000001"], text: "Before and after", link: "https://web.test/sale", images: [image("job.jpg", JPEG)], image_descriptions: ["A new bay window"] });
    expect(draft.preview).toMatch(/links aren't clickable on Instagram.*uploaded to the linked Facebook Page first, unpublished/);
    const done = await run(ctx, "publish_post", { draft_id: draft.draft_id, confirm: true });
    expect(done.results[0]).toMatchObject({ status: "published", link: expect.stringContaining("https://www.instagram.com/p/") });
    const upload = world.seen.find((s) => s.path === "/111/photos")!;
    expect(upload.form.published).toBe("false");
    expect(upload.headers.authorization).toBe(`Bearer ${PAGE_TOKEN}`);
    const photoId = [...world.fbPhotos.keys()][0]!;
    const container = world.seen.find((s) => s.method === "POST" && s.path === "/17841400000000001/media")!;
    expect(container.form).toMatchObject({ image_url: `https://scontent.test/${photoId}_n.jpg`, caption: "Before and after\n\nhttps://web.test/sale", alt_text: "A new bay window" });
    // It waited for Instagram to finish the container before publishing, then cleaned up.
    expect(world.seen.some((s) => s.method === "GET" && /^\/c\d+$/.test(s.path))).toBe(true);
    expect(world.fbPhotos.get(photoId)!.deleted).toBe(true);
  });

  it("makes an Instagram carousel from public addresses", async () => {
    const { ctx, world } = setup();
    const draft = await run(ctx, "create_draft_post", { accounts: ["instagram:17841400000000001"], text: "Gallery", images: ["https://cdn.test/1.jpg", "https://cdn.test/2.jpg"] });
    await run(ctx, "publish_post", { draft_id: draft.draft_id, confirm: true });
    const posts = world.seen.filter((s) => s.method === "POST" && s.path === "/17841400000000001/media");
    expect(posts.map((p) => p.form.is_carousel_item ?? p.form.media_type)).toEqual(["true", "true", "CAROUSEL"]);
    expect(posts[2]!.form.children).toMatch(/^c\d+,c\d+$/);
    expect(world.seen.some((s) => s.path === "/111/photos")).toBe(false);
  });

  it("posts to Threads with the link as a link card, and to Bluesky with links, tags, mentions and pictures", async () => {
    const { ctx, world } = setup();
    const text = "Café tip 🪟 for @jo.bsky.social #windows see https://web.test/tip.";
    const draft = await run(ctx, "create_draft_post", { accounts: ["threads:222", `bluesky:${BSKY_HANDLE}`], text, link: "https://web.test/sale" });
    const done = await run(ctx, "publish_post", { draft_id: draft.draft_id, confirm: true });
    expect(done.results.map((r: any) => r.status)).toEqual(["published", "published"]);
    const container = world.seen.find((s) => s.method === "POST" && s.path === "/222/threads")!;
    expect(container.form).toMatchObject({ media_type: "TEXT", text, link_attachment: "https://web.test/sale" });
    const created = world.seen.find((s) => s.service === "bluesky" && s.path.endsWith("createRecord"))!.json.record;
    expect(created.text).toBe(`${text}\n\nhttps://web.test/sale`);
    const bytes = new TextEncoder();
    const at = (s: string) => bytes.encode(created.text.slice(0, created.text.indexOf(s))).length;
    expect(created.facets).toEqual([
      { index: { byteStart: at("@jo"), byteEnd: at("@jo") + "@jo.bsky.social".length }, features: [{ $type: "app.bsky.richtext.facet#mention", did: "did:plc:jo" }] },
      { index: { byteStart: at("#windows"), byteEnd: at("#windows") + 8 }, features: [{ $type: "app.bsky.richtext.facet#tag", tag: "windows" }] },
      { index: { byteStart: at("https://web.test/tip"), byteEnd: at("https://web.test/tip") + "https://web.test/tip".length }, features: [{ $type: "app.bsky.richtext.facet#link", uri: "https://web.test/tip" }] },
      { index: { byteStart: at("https://web.test/sale"), byteEnd: at("https://web.test/sale") + "https://web.test/sale".length }, features: [{ $type: "app.bsky.richtext.facet#link", uri: "https://web.test/sale" }] },
    ]);
    expect(created.embed).toMatchObject({ $type: "app.bsky.embed.external", external: { uri: "https://web.test/sale", title: "Acme Windows spring sale", description: "20% off" } });

    const pics = await run(ctx, "create_draft_post", { accounts: [`bluesky:${BSKY_HANDLE}`], text: "Install day", images: [image("x.jpg", JPEG)], image_descriptions: ["Crew at work"] });
    world.expireBluesky = true; // the session ran out: renewed, then carried on
    await run(ctx, "publish_post", { draft_id: pics.draft_id, confirm: true });
    expect(world.seen.some((s) => s.path.endsWith("refreshSession"))).toBe(true);
    const withPic = world.seen.filter((s) => s.path.endsWith("createRecord")).pop()!.json.record;
    expect(withPic.embed).toMatchObject({ $type: "app.bsky.embed.images", images: [{ alt: "Crew at work", image: { $type: "blob" } }] });
  });

  it("can't give Threads a picture from this computer without a Facebook Page, and says what to do", async () => {
    const { ctx } = setup({ accounts: { threads: worldAccounts().threads } });
    const draft = await run(ctx, "create_draft_post", { accounts: ["threads:222"], text: "Pic", images: [image("p.jpg", JPEG)] });
    const done = await run(ctx, "publish_post", { draft_id: draft.draft_id, confirm: true });
    expect(done.results[0]).toMatchObject({ status: "failed", problem: expect.stringMatching(/only takes pictures from a public web address.*connect the client's Facebook Page/) });
    expect(done.note).toMatch(/Nothing was posted.*tries those again/);
  });
});

describe("Social: comments and deleting", () => {
  it("replies to and hides comments on every platform", async () => {
    const { ctx, world } = setup();
    await run(ctx, "reply_to_comment", { account: "facebook:111", comment_id: "1_77", text: "It ends Sunday!" });
    await run(ctx, "hide_comment", { account: "facebook:111", comment_id: "1_77" });
    expect(world.hidden.get("1_77")).toBe(true);
    await run(ctx, "reply_to_comment", { account: "instagram:17841400000000001", comment_id: "17858893269000001", text: "Thanks!" });
    await run(ctx, "reply_to_comment", { account: "threads:222", comment_id: "18000000000000099", text: "Thank you" });
    await run(ctx, "hide_comment", { account: "threads:222", comment_id: "18000000000000099" });
    expect(world.replies.map((r) => [r.service, r.to])).toEqual([
      ["facebook", "1_77"],
      ["instagram", "17858893269000001"],
      ["threads", "18000000000000099"],
    ]);
    const reply = "at://did:plc:fan/app.bsky.feed.post/3kreply";
    expect((await run(ctx, "get_post_comments", { account: `bluesky:${BSKY_HANDLE}`, post_id: `at://${BSKY_DID}/app.bsky.feed.post/3kroot` })).items[0]).toMatchObject({ id: reply, from: "@fan.bsky.social" });
    await run(ctx, "reply_to_comment", { account: `bluesky:${BSKY_HANDLE}`, comment_id: reply, text: "Thanks!" });
    const r = world.seen.filter((s) => s.path.endsWith("createRecord")).pop()!.json.record;
    expect(r.reply).toEqual({ root: { uri: `at://${BSKY_DID}/app.bsky.feed.post/3kroot`, cid: "bafyroot" }, parent: { uri: reply, cid: "bafyreply" } });
    await run(ctx, "hide_comment", { account: `bluesky:${BSKY_HANDLE}`, comment_id: reply });
    expect(world.bskyRecords.get(`at://${BSKY_DID}/app.bsky.feed.threadgate/3kroot`)!.record).toMatchObject({ post: `at://${BSKY_DID}/app.bsky.feed.post/3kroot`, hiddenReplies: [reply] });
  });

  it("deletes only with confirm: true, and only the account's own Bluesky posts", async () => {
    const { ctx, world } = setup();
    expect(await failure(ctx, "delete_post", { account: "facebook:111", post_id: "111_1", confirm: false })).toMatch(/Not deleted/);
    expect(world.fbPosts.has("111_1")).toBe(true);
    expect(await run(ctx, "delete_post", { account: "facebook:111", post_id: "111_1", confirm: true })).toEqual({ id: "111_1", deleted: true });
    expect(await run(ctx, "delete_post", { account: "threads:222", post_id: "18000000000000001", confirm: true })).toMatchObject({ deleted: true });
    expect(await failure(ctx, "delete_post", { account: `bluesky:${BSKY_HANDLE}`, post_id: "at://did:plc:fan/app.bsky.feed.post/3kreply", confirm: true })).toMatch(/isn't one of this account's Bluesky posts/);
    expect(await failure(ctx, "delete_post", { account: "facebook:111", post_id: "../me", confirm: true })).toMatch(/isn't a post id/);
  });

  it("asks the person in plain words (which account, what the post says) before deleting, and keeps it on a no", async () => {
    const no = setup({ approve: async () => false });
    expect(await failure(no.ctx, "delete_post", { account: "facebook:111", post_id: "111_1", confirm: true })).toMatch(/didn't allow deleting it, so nothing was deleted/);
    expect(no.world.fbPosts.has("111_1")).toBe(true);
    expect(no.asked).toEqual(["Delete this post for good?\n• Facebook Acme Windows\n\nSpring sale on windows\n\nIt can't be brought back."]);
    // Words that can't be read don't stop the question.
    const yes = setup();
    await run(yes.ctx, "delete_post", { account: "threads:222", post_id: "18000000000000001", confirm: true });
    expect(yes.asked[0]).toMatch(/^Delete this post for good\?\n• Threads @/);
    expect(deleteText("Bluesky @acme", undefined)).toContain("(Its words couldn't be read.)");
  });

  it("asks for a Bluesky app password, never the account's own password", async () => {
    const { ctx } = setup({ accounts: worldAccounts({ bluesky: { handle: BSKY_HANDLE, appPassword: "wrong-pass-word-0000" } }) });
    expect(await failure(ctx, "get_posts", { account: `bluesky:${BSKY_HANDLE}` })).toMatch(/didn't accept the handle acme\.bsky\.social with this app password/);
  });
});

describe("Social: text helpers", () => {
  it("counts what a person sees as one character, and marks links in UTF-8 bytes", async () => {
    expect(graphemes("👍🏽 Café")).toBe(6);
    const f = await facetsFor("Ü https://a.test/x).", async () => undefined);
    expect(f).toEqual([{ index: { byteStart: 3, byteEnd: 19 }, features: [{ $type: "app.bsky.richtext.facet#link", uri: "https://a.test/x" }] }]);
  });
});
