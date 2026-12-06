// The Social tools (the contract is docs/social-tools.md): few, and the same on every
// platform. Nothing is posted without a draft the person has seen and said yes to.
import { SocialError, type Platform, type SocialAccessKey, type SocialContext } from "./types.js";
import { object, s, type Args, type Schema } from "./schema.js";
import { ACCOUNT_PATTERN, PLATFORM_NAME, allAccounts, findAccount, type Account } from "./accounts.js";
import { DRAFT_ID_PATTERN, Drafts, type Draft } from "./drafts.js";
import { takeImage } from "./media.js";
import { graphemes, BLUESKY_MAX_GRAPHEMES, BLUESKY_MAX_IMAGES, BLUESKY_MAX_IMAGE_BYTES } from "./bluesky.js";
import { deletePost, getComments, getInsights, getPosts, hide, postWords, publish, reply } from "./platforms.js";
import type { Json } from "./http.js";

export interface SocialTool {
  name: string;
  description: string;
  inputSchema: { type: "object"; properties: Record<string, unknown>; required?: string[] };
  /** Offered when any one of these is allowed. */
  needs: SocialAccessKey[];
  /** It asks the person itself (in plain words) before it deletes, when the host can ask. */
  asksFirst?: true;
  run(args: Record<string, unknown>, ctx: SocialContext): Promise<unknown>;
}

interface Def {
  name: string;
  description: string;
  needs: SocialAccessKey[];
  properties: Record<string, Schema>;
  required?: string[];
  asksFirst?: true;
  run(a: Args, ctx: SocialContext): Promise<unknown>;
}

function tool(def: Def): SocialTool {
  const schema: Schema = { type: "object", properties: def.properties, required: def.required ?? [] };
  return {
    name: def.name,
    description: def.description,
    inputSchema: { type: "object", properties: def.properties as Record<string, unknown>, ...(def.required?.length ? { required: def.required } : {}) },
    needs: def.needs,
    ...(def.asksFirst ? { asksFirst: true as const } : {}),
    run: async (args, ctx) => def.run(object(schema, args ?? {}, ""), ctx),
  };
}

const ACCOUNT: Schema = s.str({ pattern: ACCOUNT_PATTERN, description: "The account's id from list_accounts, e.g. facebook:1234567890 or bluesky:acme.bsky.social." });
const NEXT: Schema = s.str({ minLength: 1, maxLength: 2000, description: "next_page from the last answer, to read on." });
const POST_ID: Schema = s.str({ minLength: 1, maxLength: 600, description: "The post's id from get_posts (on Bluesky an at:// address)." });
const COMMENT_ID: Schema = s.str({ minLength: 1, maxLength: 600, description: "The comment's id from get_post_comments (on Threads and Bluesky, the reply's id)." });
const DATE: Schema = s.str({ pattern: "^[0-9]{4}-[0-9]{2}-[0-9]{2}$" });

const str = (a: Args, k: string) => (typeof a[k] === "string" ? (a[k] as string) : undefined);

function blocked(a: Account): void {
  if (a.needsSignIn) {
    throw new SocialError(
      `${PLATFORM_NAME[a.platform]} needs a new sign-in for ${a.name} before it can be used. ${a.platform === "threads" ? "Sign in with Threads" : "Sign in with Facebook"} again in the Social connection's settings.`,
    );
  }
}

function account(ctx: SocialContext, ref: string): Account {
  const a = findAccount(ctx.accounts, ref);
  blocked(a);
  return a;
}

// ---------- reading ----------

const listAccounts = tool({
  name: "list_accounts",
  description:
    "The social accounts connected for this client: Facebook Pages, the Instagram accounts linked to them, the Threads profile and the Bluesky account. Each has an id (use it as `account` in the other tools). Accounts that need a new sign-in say so.",
  needs: ["read", "comments", "post", "delete"],
  properties: {},
  run: async (_a, ctx) => {
    const accounts = allAccounts(ctx.accounts).map((x) => ({
      account: x.ref,
      platform: PLATFORM_NAME[x.platform],
      name: x.name,
      ...(x.platform === "facebook" ? { can_schedule: true } : {}),
      ...(x.needsSignIn ? { needs_sign_in: true } : {}),
    }));
    if (!accounts.length) return { accounts, note: "No social accounts are connected for this client yet. The person can connect them in the Social connection's settings." };
    return { accounts };
  },
});

const getPostsTool = tool({
  name: "get_posts",
  description: "The account's latest posts, newest first: id, text, date, link and (where the platform shares them) counts. On Facebook, scheduled: true lists the posts waiting to go out instead.",
  needs: ["read", "comments", "post", "delete"],
  properties: {
    account: ACCOUNT,
    limit: s.int({ minimum: 1, maximum: 50, default: 10, description: "The most posts to return." }),
    next_page: NEXT,
    scheduled: s.bool({ default: false, description: "Facebook only: list scheduled posts." }),
  },
  required: ["account"],
  run: async (a, ctx) => getPosts(ctx, account(ctx, String(a.account)), Number(a.limit), str(a, "next_page"), a.scheduled === true),
});

const getCommentsTool = tool({
  name: "get_post_comments",
  description: "The comments on one post (replies on Threads and Bluesky), newest first: id (use it to reply or hide), who wrote it, text, date and whether it's hidden.",
  needs: ["read", "comments"],
  properties: { account: ACCOUNT, post_id: POST_ID, limit: s.int({ minimum: 1, maximum: 100, default: 25 }), next_page: NEXT },
  required: ["account", "post_id"],
  run: async (a, ctx) => getComments(ctx, account(ctx, String(a.account)), String(a.post_id), Number(a.limit), str(a, "next_page")),
});

const getInsightsTool = tool({
  name: "get_insights",
  description:
    "Basic results. With post_id: that post's views, reach and reactions (whatever the platform shares). Without: the account's results over a date range (default the last 28 days; at most 92): views, reach, engagement and followers. Bluesky shares counts only. A metric a platform has retired is listed under not_available.",
  needs: ["read"],
  properties: { account: ACCOUNT, post_id: POST_ID, since: { ...DATE, description: "First day, e.g. 2026-11-01." }, until: { ...DATE, description: "Last day, e.g. 2026-11-28." } },
  required: ["account"],
  run: async (a, ctx) => getInsights(ctx, account(ctx, String(a.account)), str(a, "post_id"), str(a, "since"), str(a, "until")),
});

// ---------- comments ----------

const replyTool = tool({
  name: "reply_to_comment",
  description: "Reply to a comment, publicly, as the account (the Page, the Instagram account, the Threads profile or the Bluesky account). The reply appears straight away: show the person the text and get their OK first.",
  needs: ["comments"],
  properties: { account: ACCOUNT, comment_id: COMMENT_ID, text: s.str({ minLength: 1, maxLength: 2000, description: "The reply." }) },
  required: ["account", "comment_id", "text"],
  run: async (a, ctx) => {
    const acct = account(ctx, String(a.account));
    const text = String(a.text).trim();
    if (acct.platform === "bluesky" && graphemes(text) > BLUESKY_MAX_GRAPHEMES) throw new SocialError(`That reply is too long for Bluesky (at most ${BLUESKY_MAX_GRAPHEMES} characters).`);
    if (acct.platform === "threads" && [...text].length > 500) throw new SocialError("That reply is too long for Threads (at most 500 characters).");
    return reply(ctx, acct, String(a.comment_id), text);
  },
});

const hideTool = tool({
  name: "hide_comment",
  description: "Hide a comment (or reply) on one of the account's posts, so only its writer and their friends see it; hide: false shows it again. Nothing is deleted, and the writer isn't told.",
  needs: ["comments"],
  properties: { account: ACCOUNT, comment_id: COMMENT_ID, hide: s.bool({ default: true, description: "true hides it, false shows it again." }) },
  required: ["account", "comment_id"],
  run: async (a, ctx) => hide(ctx, account(ctx, String(a.account)), String(a.comment_id), a.hide !== false),
});

// ---------- drafts and publishing ----------

interface Rules {
  maxText: number;
  maxImages: number;
  needsImage?: boolean;
  jpegOnly?: boolean;
  maxImageBytes?: number;
}
const RULES: Record<Platform, Rules> = {
  facebook: { maxText: 63_206, maxImages: 10 },
  instagram: { maxText: 2_200, maxImages: 10, needsImage: true, jpegOnly: true, maxImageBytes: 8_000_000 },
  threads: { maxText: 500, maxImages: 10, maxImageBytes: 8_000_000 },
  bluesky: { maxText: BLUESKY_MAX_GRAPHEMES, maxImages: BLUESKY_MAX_IMAGES, maxImageBytes: BLUESKY_MAX_IMAGE_BYTES },
};
/** Facebook's scheduling window. */
const SOONEST_MS = 10 * 60_000;
const LATEST_MS = 30 * 24 * 60 * 60_000;

/** The text as it will go out on this platform (the link added where it doesn't travel on its own). */
function finalText(p: Platform, text: string, link: string | undefined, images: number): string {
  const separate = (p === "facebook" && !images) || (p === "threads" && !images);
  return !link || separate || text.includes(link) ? text : `${text}${text ? "\n\n" : ""}${link}`;
}

function length(p: Platform, text: string): number {
  return p === "bluesky" ? graphemes(text) : [...text].length;
}

/** Problems that stop the draft for one account, and notes worth showing. */
function review(a: Account, draft: Omit<Draft, "id" | "createdAt" | "targets">): { problems: string[]; notes: string[] } {
  const r = RULES[a.platform];
  const p = a.platform;
  const problems: string[] = [];
  const notes: string[] = [];
  const text = finalText(p, draft.text, draft.link, draft.images.length);
  const n = length(p, text);
  if (n > r.maxText) problems.push(`the text is ${n.toLocaleString("en-US")} characters${draft.link && text !== draft.text ? " with the link" : ""}, and ${PLATFORM_NAME[p]} takes at most ${r.maxText.toLocaleString("en-US")}`);
  if (draft.images.length > r.maxImages) problems.push(`${PLATFORM_NAME[p]} takes at most ${r.maxImages} pictures in one post`);
  if (r.needsImage && !draft.images.length) problems.push("Instagram posts need at least one picture");
  if (r.jpegOnly) for (const img of draft.images) if (img.type && img.type !== "image/jpeg") problems.push(`Instagram only takes JPEG pictures, and ${img.label} isn't one (save it as .jpg first)`);
  if (r.maxImageBytes) for (const img of draft.images) if ((img.bytes ?? 0) > r.maxImageBytes) problems.push(`${img.label} is too big for ${PLATFORM_NAME[p]} (at most ${(r.maxImageBytes / 1_000_000).toFixed(0)} MB)`);
  if (draft.publishAt !== undefined && p !== "facebook") problems.push(`${PLATFORM_NAME[p]} can't schedule posts through its API (only Facebook can): leave publish_at out and publish it when it should go out`);
  if (p === "instagram" && (text.match(/#[^\s#]+/g) ?? []).length > 30) problems.push("Instagram allows at most 30 hashtags");
  if (p === "threads" && (text.match(/https?:\/\//g) ?? []).length + (draft.link && !draft.images.length ? 1 : 0) > 5) problems.push("Threads allows at most 5 links in a post");
  if (!draft.text && !draft.link && !draft.images.length) problems.push("there's nothing to post: give text, a link or a picture");
  if (draft.link && p === "instagram") notes.push("links aren't clickable on Instagram: it's shown as text");
  if (draft.link && draft.images.length && p !== "instagram") notes.push("with pictures, the link goes at the end of the text");
  if ((p === "instagram" || p === "threads") && draft.images.some((i) => i.file)) {
    notes.push(`${PLATFORM_NAME[p]} only takes pictures from a web address, so pictures from this computer are uploaded to ${p === "instagram" ? "the linked" : "this client's"} Facebook Page first, unpublished (nobody sees them), and removed after posting`);
  }
  return { problems, notes };
}

const createDraft = tool({
  name: "create_draft_post",
  description:
    "Prepare a post for one or more of this client's accounts and get a preview. Nothing is posted. Pictures can be files on this computer or https addresses; Instagram needs at least one JPEG. publish_at schedules it, on Facebook only. Show the person the preview word for word, then publish with publish_post only after they say yes.",
  needs: ["post"],
  properties: {
    accounts: s.list(ACCOUNT, { minItems: 1, maxItems: 10, description: "Where it should go: account ids from list_accounts." }),
    text: s.str({ maxLength: 63_206, description: "The post's text." }),
    link: s.str({ pattern: "^https?://\\S+$", maxLength: 2000, description: "A link to share with it." }),
    images: s.list(s.str({ minLength: 1, maxLength: 2000 }), { maxItems: 10, description: "Pictures: paths to files on this computer, or https addresses." }),
    image_descriptions: s.list(s.str({ maxLength: 1000 }), { maxItems: 10, description: "A description of each picture for people who can't see it (alt text), in the same order." }),
    publish_at: s.str({ maxLength: 40, description: "Facebook only: when it goes out, e.g. 2026-12-10T09:00:00-05:00. Between 10 minutes and 30 days from now." }),
  },
  required: ["accounts"],
  run: async (a, ctx) => {
    const now = (ctx.now ?? Date.now)();
    const refs = [...new Set((a.accounts as string[]).map((x) => x.trim().toLowerCase()))];
    const targets = refs.map((ref) => account(ctx, ref));
    const text = (str(a, "text") ?? "").trim();
    const link = str(a, "link")?.trim();
    let publishAt: number | undefined;
    if (str(a, "publish_at")) {
      publishAt = Date.parse(String(a.publish_at));
      if (!Number.isFinite(publishAt)) throw new SocialError("publish_at should be a date and time, e.g. 2026-12-10T09:00:00-05:00.");
      if (publishAt - now < SOONEST_MS || publishAt - now > LATEST_MS) throw new SocialError("Facebook schedules posts between 10 minutes and 30 days ahead. Pick a time in that window, or leave publish_at out to post when it's published.");
    }
    const drafts = new Drafts(ctx.dataDir);
    drafts.prune(now);
    const id = drafts.newId();
    const folder = drafts.folder(id);
    const descriptions = (a.image_descriptions as string[] | undefined) ?? [];
    const images = [];
    for (const [i, src] of ((a.images as string[] | undefined) ?? []).entries()) images.push(await takeImage(ctx, src, descriptions[i]?.trim() || undefined, folder, i));
    const body = { text, ...(link ? { link } : {}), images, ...(publishAt !== undefined ? { publishAt } : {}) };
    const reviews = targets.map((t) => ({ t, ...review(t, body) }));
    const stops = reviews.filter((r) => r.problems.length);
    if (stops.length) {
      drafts.discard(id);
      throw new SocialError(`The draft wasn't saved: ${stops.map((r) => `${PLATFORM_NAME[r.t.platform]} ${r.t.name}: ${r.problems.join("; ")}`).join(". ")}.`);
    }
    const draft: Draft = { id, createdAt: now, ...body, targets: targets.map((t) => ({ account: t.ref, label: `${PLATFORM_NAME[t.platform]} ${t.name}`, status: "draft" })) };
    drafts.save(draft);
    return {
      draft_id: id,
      preview: preview(draft, reviews.map((r) => ({ a: r.t, notes: r.notes }))),
      next_step: "Show the person this preview word for word and ask if it should go out. Only after they say yes, call publish_post with this draft_id and confirm: true. To change it, make a new draft.",
    };
  },
});

function preview(draft: Draft, where: Array<{ a: Account; notes: string[] }>): string {
  const lines = [`Draft ${draft.id}. Nothing has been posted yet.`, ""];
  if (draft.text) lines.push("Text:", draft.text, "");
  if (draft.link) lines.push(`Link: ${draft.link}`);
  if (draft.images.length) lines.push(`Pictures (${draft.images.length}): ${draft.images.map((i) => `${i.label}${i.alt ? ` (described as "${i.alt}")` : ""}`).join(", ")}`);
  if (draft.link || draft.images.length) lines.push("");
  lines.push("Where it goes:");
  for (const w of where) {
    const when = draft.publishAt !== undefined ? `scheduled for ${new Date(draft.publishAt).toUTCString()}` : "posted as soon as it's published";
    lines.push(`• ${PLATFORM_NAME[w.a.platform]}, ${w.a.name}: ${when}${w.notes.length ? `. Note: ${w.notes.join("; ")}` : ""}.`);
  }
  return lines.join("\n");
}

const publishTool = tool({
  name: "publish_post",
  description:
    "Publish a draft made with create_draft_post: it goes out publicly on every account the draft lists (or is scheduled, on Facebook). Only use it after showing the person the draft's preview and getting a clear yes, and pass confirm: true to say so. It can't change a draft or post anything else.",
  needs: ["post"],
  properties: {
    draft_id: s.str({ pattern: DRAFT_ID_PATTERN, description: "The draft_id create_draft_post gave." }),
    confirm: s.bool({ description: "true only when the person has seen the draft and said yes." }),
  },
  required: ["draft_id", "confirm"],
  run: async (a, ctx) => {
    if (a.confirm !== true) {
      throw new SocialError("Not published. Show the person the draft's preview first, and call publish_post with confirm: true only after they say yes.");
    }
    const drafts = new Drafts(ctx.dataDir);
    const draft = drafts.load(String(a.draft_id));
    const todo = draft.targets.filter((t) => t.status !== "published");
    if (!todo.length) return { draft_id: draft.id, note: "This draft was already published everywhere it lists.", results: draft.targets };
    if (ctx.approve) {
      const ok = await ctx.approve(approvalText(draft, todo.map((t) => t.label)));
      if (!ok) throw new SocialError("The person didn't allow publishing, so nothing was posted. Don't try again unless they ask.");
    }
    const folder = drafts.folder(draft.id);
    for (const t of todo) {
      try {
        const acct = account(ctx, t.account);
        const done = await publish(ctx, acct, draft, folder);
        Object.assign(t, { status: "published", postId: done.postId, ...(done.link ? { link: done.link } : {}), ...(done.scheduledFor ? { scheduledFor: done.scheduledFor } : {}) });
        delete t.error;
      } catch (err) {
        t.status = "failed";
        t.error = err instanceof SocialError ? err.message : "Something went wrong while posting.";
      }
      drafts.save(draft); // after each account, so a crash never posts twice
    }
    const failed = draft.targets.filter((t) => t.status === "failed");
    if (!failed.length) drafts.dropImages(draft);
    const results = draft.targets.map((t) => ({ account: t.account, where: t.label, status: t.status, ...(t.postId ? { post_id: t.postId } : {}), ...(t.link ? { link: t.link } : {}), ...(t.error ? { problem: t.error } : {}) }));
    return {
      draft_id: draft.id,
      results,
      ...(failed.length
        ? { note: `${failed.length === draft.targets.length ? "Nothing was posted" : "Some accounts didn't get it"}: see each problem. After fixing it, publish_post with the same draft_id tries those again (the ones that worked aren't posted twice).` }
        : draft.publishAt !== undefined
          ? { note: `Scheduled: Facebook publishes it at ${new Date(draft.publishAt).toUTCString()}.` }
          : {}),
    };
  },
});

export function approvalText(draft: Draft, where: string[]): string {
  const body = [draft.text, draft.link].filter(Boolean).join("\n");
  const short = body.length > 600 ? `${body.slice(0, 600)}…` : body;
  const pics = draft.images.length ? `\n${draft.images.length} picture${draft.images.length === 1 ? "" : "s"}: ${draft.images.map((i) => i.label).join(", ")}` : "";
  const when = draft.publishAt !== undefined ? `It's scheduled for ${new Date(draft.publishAt).toUTCString()}.` : "It goes out publicly straight away.";
  return `${draft.publishAt !== undefined ? "Schedule" : "Publish"} this post?\n${where.map((w) => `• ${w}`).join("\n")}\n\n${short}${pics}\n\n${when}`;
}

const deleteTool = tool({
  name: "delete_post",
  description:
    "Delete one of the account's posts for good: it can't be brought back. Only use it after telling the person which post it is and getting a clear yes, and pass confirm: true to say so. Deleting Instagram posts needs the instagram_manage_contents permission in the sign-in.",
  needs: ["delete"],
  properties: { account: ACCOUNT, post_id: POST_ID, confirm: s.bool({ description: "true only when the person has said yes to deleting this post." }) },
  required: ["account", "post_id", "confirm"],
  asksFirst: true,
  run: async (a, ctx) => {
    if (a.confirm !== true) throw new SocialError("Not deleted. Tell the person which post this is and that it can't be brought back, and call delete_post with confirm: true only after they say yes.");
    const acct = account(ctx, String(a.account));
    const postId = String(a.post_id);
    if (ctx.approve) {
      const words = await postWords(ctx, acct, postId);
      const ok = await ctx.approve(deleteText(`${PLATFORM_NAME[acct.platform]} ${acct.name}`, words));
      if (!ok) throw new SocialError("The person didn't allow deleting it, so nothing was deleted. Don't try another way: ask them.");
    }
    return deletePost(ctx, acct, postId);
  },
});

/** The question before a post is deleted: where it is and what it says, in plain words. */
export function deleteText(where: string, words: string | undefined): string {
  const short = words && words.length > 600 ? `${words.slice(0, 600)}…` : words;
  return `Delete this post for good?\n• ${where}\n\n${short ?? "(Its words couldn't be read.)"}\n\nIt can't be brought back.`;
}

export const SOCIAL_TOOLS: SocialTool[] = [listAccounts, getPostsTool, getCommentsTool, getInsightsTool, replyTool, hideTool, createDraft, publishTool, deleteTool];

/** The tools a host allows (by its tick boxes). */
export function allowedSocialTools(access: Set<string>): SocialTool[] {
  return SOCIAL_TOOLS.filter((t) => t.needs.some((n) => access.has(n)));
}

export type { Json };
