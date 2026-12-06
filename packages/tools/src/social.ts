// Social (Facebook Pages, Instagram, Threads, Bluesky) as one of Ringkeeper Connect's built-in
// services. The tools themselves are packages/social, the same server Ringkeeper runs on its
// own; here they get the connection's accounts (SOCIAL_ACCOUNTS, kept encrypted by the app) and
// this client's own folder for drafts (RINGKEEPER_TOOLS_DATA, given by the gateway).
import { SOCIAL_TOOLS, SocialError, parseAccounts, scrub, secretsOf } from "@ringkeeper/social";
import { ToolError, type BuiltinService, type BuiltinTool } from "./types.js";

/** The setting that holds the connection's accounts and tokens (JSON). */
export const SOCIAL_ACCOUNTS_SETTING = "SOCIAL_ACCOUNTS";

const tools: BuiltinTool[] = SOCIAL_TOOLS.map((t) => ({
  name: t.name,
  description: t.description,
  inputSchema: t.inputSchema,
  needs: t.needs,
  ...(t.asksFirst ? { asksFirst: true as const } : {}),
  run: async (args, ctx) => {
    const accounts = parseAccounts(ctx.token);
    try {
      return await t.run(args, {
        accounts,
        fetch: ctx.fetch,
        base: ctx.base,
        dataDir: process.env.RINGKEEPER_TOOLS_DATA ?? "",
        ...(ctx.approve ? { approve: ctx.approve } : {}),
      });
    } catch (err) {
      // The same plain words, as the built-in tools' own failure (and never a token).
      if (err instanceof SocialError) throw new ToolError(err.message);
      throw new ToolError(scrub(`Social: ${err instanceof Error ? err.message : String(err)}`, secretsOf(accounts)));
    }
  },
}));

export const social: BuiltinService = { id: "social", name: "Social", tokenSetting: SOCIAL_ACCOUNTS_SETTING, tools };
