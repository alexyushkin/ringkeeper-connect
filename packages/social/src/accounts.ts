// The accounts one client's Social connection holds, by the id the tools use:
// "facebook:<page id>", "instagram:<account id>", "threads:<user id>", "bluesky:<handle>".
import { SocialError, type PageAccount, type Platform, type SocialAccounts } from "./types.js";

export interface Account {
  /** What the tools call it, e.g. "facebook:1234567890". */
  ref: string;
  platform: Platform;
  /** A name a person recognises: the Page's name, @username, or the handle. */
  name: string;
  /** Facebook and Instagram: the Page (and its token) they go through. */
  page?: PageAccount;
  /** Instagram and Threads: the account's own id. */
  id: string;
  needsSignIn?: boolean;
}

export const PLATFORM_NAME: Record<Platform, string> = { facebook: "Facebook", instagram: "Instagram", threads: "Threads", bluesky: "Bluesky" };

/** Every account, in a steady order: Facebook Pages, their Instagram accounts, Threads, Bluesky. */
export function allAccounts(a: SocialAccounts): Account[] {
  const out: Account[] = [];
  const fbBroken = a.facebook?.needsSignIn === true;
  for (const page of a.facebook?.pages ?? []) out.push({ ref: `facebook:${page.id}`, platform: "facebook", name: page.name, page, id: page.id, ...(fbBroken ? { needsSignIn: true } : {}) });
  for (const page of a.facebook?.pages ?? []) {
    if (page.instagram) out.push({ ref: `instagram:${page.instagram.id}`, platform: "instagram", name: `@${page.instagram.username}`, page, id: page.instagram.id, ...(fbBroken ? { needsSignIn: true } : {}) });
  }
  if (a.threads) out.push({ ref: `threads:${a.threads.id}`, platform: "threads", name: `@${a.threads.username}`, id: a.threads.id, ...(a.threads.needsSignIn ? { needsSignIn: true } : {}) });
  if (a.bluesky) {
    const handle = a.bluesky.handle.replace(/^@/, "").toLowerCase();
    out.push({ ref: `bluesky:${handle}`, platform: "bluesky", name: `@${handle}`, id: handle });
  }
  return out;
}

/** Parses SOCIAL_ACCOUNTS (JSON); anything unreadable counts as no accounts, never as an error that would stop the server. */
export function parseAccounts(raw: string | undefined): SocialAccounts {
  if (!raw?.trim()) return {};
  try {
    const v = JSON.parse(raw) as SocialAccounts;
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

export const ACCOUNT_PATTERN = "^(facebook|instagram|threads|bluesky):[A-Za-z0-9._-]{1,253}$";

/** One account by its id, or a SocialError listing the ones there are. */
export function findAccount(a: SocialAccounts, ref: string): Account {
  const all = allAccounts(a);
  const wanted = ref.trim().toLowerCase();
  const found = all.find((x) => x.ref.toLowerCase() === wanted);
  if (found) return found;
  if (!all.length) throw new SocialError("This client has no social accounts connected yet. Connect them in the Social connection's settings.");
  throw new SocialError(`This client has no account "${ref}". Its accounts are: ${all.map((x) => `${x.ref} (${PLATFORM_NAME[x.platform]} ${x.name})`).join(", ")}. Call list_accounts to see them.`);
}
