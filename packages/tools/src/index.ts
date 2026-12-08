// The built-in services, by id (the catalog's "builtin" options name them).
import type { BuiltinService } from "./types.js";
import { google } from "./google.js";
import { microsoft } from "./microsoft.js";
import { metaAds } from "./meta-ads.js";
import { social } from "./social.js";
import { emailImap } from "./email/service.js";

export const SERVICES: Record<string, BuiltinService> = {
  google,
  microsoft,
  "meta-ads": metaAds,
  social,
  "email-imap": emailImap,
};

export { SOCIAL_ACCOUNTS_SETTING } from "./social.js";

export { checkMetaToken, type MetaTokenCheck } from "./meta/check.js";
export { checkMailbox, EMAIL_SETTINGS } from "./email/service.js";

export { allowedTools, createToolServer, ASKS_FIRST_META } from "./server.js";
export { ToolError, type BuiltinService, type BuiltinTool, type ToolContext } from "./types.js";
