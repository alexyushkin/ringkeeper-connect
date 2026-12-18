# Google in Ringkeeper Connect

Connect has two kinds of Google tools:

- **Google's own tools.** These are Google's servers for Gmail, Drive, Calendar, Docs, Sheets, Slides, Chat and Tasks. Connect passes them through unchanged.
- **Connect's built-in Google account tool.** It calls Google's APIs itself, with tools for Search Console, Analytics, YouTube and Google Ads. On computers set up before version 0.2.26 it also covers Gmail, Drive, Calendar, Sheets and Docs, but only until January 31, 2027.

The step 0 report ([google-mcp-step0.md](google-mcp-step0.md)) has the sources and the full comparison.

## Why Workspace goes through Google's own tools

Google's [Workspace AI Tools Addendum](https://workspace.google.com/terms/ai-tools/) applies from February 1, 2027 ([usage tiers](https://developers.google.com/workspace/guides/quota-usage-tiers)). From then on, AI agents must reach Workspace data through Google's Workspace servers or the Workspace CLI. Agents still on the REST APIs are held to Standard tier quotas. The Addendum also bars hiding what a tool is, or routing around the requirement through proxies or connectors.

So Connect doesn't wrap the REST APIs and call them Google's tools. It connects to Google's servers and passes them through:

- **Names and descriptions.** Google's tool names and descriptions are passed on as they are. Each one is labelled "{client}'s Gmail: Google's own tool, passed through unchanged by Ringkeeper Connect".
- **Approvals.** Google's own approval forms, shown before it sends, shares or deletes, appear in Connect's approval window.

## Why Search Console, Analytics, YouTube and Google Ads stay

These aren't Workspace products, and the Addendum doesn't cover them. It covers Gmail, Drive, Docs, Sheets, Slides, Calendar, Chat, Tasks, People, and Keep later. Google also offers no Workspace server for any of the four. They stay in Connect's own Google account tool, on their REST APIs. Reconsider this if Google publishes servers for them or extends its terms.

## Sign-in

Google's servers accept only an OAuth client created with **"Use this client for an AI-powered agent"** ticked. Google can't add that to an existing client.

- **The Google app.** Your own apps has a tick box that marks a Google app as made for AI tools, and only marked apps are offered for Google's own tools.
- **Desktop app clients.** These work, and the sign-in is the same direct sign-in as before.
- **Services to turn on.** The Cloud project needs each product's MCP service turned on (`gmailmcp.googleapis.com` and so on), as well as the product's own API. The setup steps link both.

## Switching an existing Google account

A built-in Google account with Gmail, Drive, Calendar, Docs or Sheets ticked shows **Switch to Google's official connection**. The switch:

1. Adds Google's own tools for those products to the same client, with the same abilities (`apps/desktop/src/main/google-switch.ts`). Docs editing brings Drive, because a new document is Drive's `create_file`.
2. Keeps Search Console, Analytics, YouTube and Ads on the original tool, under its name, or removes the original when nothing is left on it.
3. Signs in once, through a Google app made for AI tools. One Google page asks for everything the new tools need, and each new tool keeps the same sign-in.

## The cutoff flag

The built-in Gmail, Drive, Calendar, Sheets and Docs tools are offered only while `Settings.googleWorkspaceRest` is true and it's before February 1, 2027 at midnight Pacific (`WORKSPACE_REST_ENDS`).

- **Which computers it's on for.** The setting is decided once, on the first start of this version. It's on for a computer that was already set up, and off for a new install.
- **How the program learns it.** The app gives the program the end date in `RINGKEEPER_GOOGLE_WORKSPACE_UNTIL`. The program drops those abilities outside the window (`packages/tools/src/google/access.ts`).
- **The code.** It stays until it's deliberately removed.

## Usage and limits

Google counts requests per Cloud project (one Google app), per product, per day. Its day ends at midnight Pacific time.

- **The free allowance.** The Standard tier allows 5,000 requests a day per product, and Gmail's `search_threads` and `list_drafts` count as 10 ([Gmail quotas](https://developers.google.com/workspace/gmail/api/guides/quotas)).
- **What Connect counts.** It keeps the same count in `google-usage.json`, which holds numbers only. Each tool's card shows today's count and warns from 80%.
- **When Google throttles.** When Google refuses a call for its limits (HTTP 429, or a failed result that says so), the AI gets a plain result, not an error. It says which limit was hit and when it resets, so the AI waits instead of retrying.

## What Connect keeps (retention)

Google's Addendum limits what may be kept from Workspace data:

- **What Google allows.** User data may be used only for the task the user asked for, and nothing may be kept after the user revokes access. Anything derived from it (memory, embeddings, profiles) may be kept at most 30 days. No training on it.
- **What Connect does.** It doesn't store tool results; they pass through to the AI app.

What's written to disk:

| File | Holds | Workspace content? |
|---|---|---|
| `clients.json`, `secrets.json` | Tools, settings, keys and sign-ins (encrypted) | No |
| `activity.json` | The last 200 actions per client: tool name, kind, outcome, app, time | No |
| `google-usage.json` | Today's request counts per Google app and product | No |
| `gateway.log` | Events. A tool's error text can quote what it worked on (a file's name, a subject). | Possibly, in error text: **kept 30 days at most**, trimmed at start and daily (`pruneLog`) |
| `backups/`, `host-ledger.enc` | The AI apps' own settings files, before Connect changed them | No |
| `tools/<client>/…` | Social's drafts and their pictures | No (not Workspace) |

Google's approval questions are shown in the window and not kept. The user's own Ringkeeper Board hears that a Google tool failed, never Google's own wording.

When a Google app's allowance runs short, the answer is Google's paid tier for that app's project, never more apps or projects: Google's terms don't allow working around its limits. Past the number of accounts an unverified app can sign in, the answer is Google's verification of the app. A client can have a Google app of their own only for their own reasons: their Workspace admin trusts only their own app, they want their name on the sign-in, or their data should stay in their project. That's the "Your Google app, or your client's" help page.
