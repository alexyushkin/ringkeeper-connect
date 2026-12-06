// The Social server's own types: the accounts it's handed, what a tool call gets, and the
// plain-language failure every tool throws. Nothing here depends on Ringkeeper Connect or
// Ringkeeper: both run the same server (docs/social-tools.md is the contract).

/** A Facebook Page, with its own token (made from a long-lived sign-in: it doesn't run out by itself). */
export interface PageAccount {
  id: string;
  name: string;
  token: string;
  /** The Instagram professional account linked to this Page, when there is one. */
  instagram?: { id: string; username: string };
}

/** Everything one client's Social connection is signed in to. Handed over whole, as JSON (SOCIAL_ACCOUNTS). */
export interface SocialAccounts {
  facebook?: {
    pages: PageAccount[];
    /** The person who signed in (for messages only). */
    signedInAs?: string;
    /** The host's name for the Meta app the sign-in went through (the server doesn't use it). */
    app?: string;
    /** Set by the host when Meta stopped accepting the sign-in. */
    needsSignIn?: boolean;
  };
  threads?: {
    id: string;
    username: string;
    token: string;
    /** When the token runs out (ms since 1970); the host renews it before then. */
    expiresAt?: number;
    /** When it was signed in or last renewed (Threads renews a token at least a day old). */
    obtainedAt?: number;
    /** The host's name for the app the sign-in went through (the server doesn't use it). */
    app?: string;
    needsSignIn?: boolean;
  };
  bluesky?: {
    /** e.g. acme.bsky.social */
    handle: string;
    /** An app password (xxxx-xxxx-xxxx-xxxx), never the account's own password. */
    appPassword: string;
  };
}

export type Platform = "facebook" | "instagram" | "threads" | "bluesky";

/** What a tool call gets. */
export interface SocialContext {
  accounts: SocialAccounts;
  fetch: typeof fetch;
  /** Base addresses by service name ("meta", "threads", "bluesky"), so tests can point at stand-ins. */
  base: (name: string, fallback: string) => string;
  /** Where drafts (and their pictures) are kept, for this client only. */
  dataDir: string;
  /** Asks the person to allow something; resolves true only if they did. Missing where no one can be asked. */
  approve?: (message: string) => Promise<boolean>;
  /** Waits (tests make it instant). */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/** A failure the AI reads as is: plain language, says what to do, never holds a token. */
export class SocialError extends Error {}

/** The tick boxes a host can offer: a tool is available when any one of its keys is allowed. */
export const SOCIAL_ACCESS = {
  read: { label: "Read posts, comments and results" },
  comments: { label: "Reply to and hide comments" },
  post: { label: "Draft and publish posts (asks you before each one goes out)" },
  delete: { label: "Delete posts" },
} as const;
export type SocialAccessKey = keyof typeof SOCIAL_ACCESS;
/** Allowed when a host says nothing: everything except deleting. */
export const DEFAULT_SOCIAL_ACCESS: SocialAccessKey[] = ["read", "comments", "post"];
