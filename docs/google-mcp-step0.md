# Google Workspace switch: step 0 report (2026-12-18)

This report checks Connect's built-in Google tools against Google's current docs, before anything is changed.

Sources (Google's own pages, read 2026-12-18):

- [Configure the Workspace MCP servers](https://developers.google.com/workspace/guides/configure-mcp-servers) (**CFG**)
- [Usage tiers](https://developers.google.com/workspace/guides/quota-usage-tiers) (**TIERS**)
- [Pricing](https://developers.google.com/workspace/guides/quota-pricing) (**PRICE**)
- [Gmail quotas](https://developers.google.com/workspace/gmail/api/guides/quotas) (**GQ**)
- [Quota overview](https://developers.google.com/workspace/guides/quota-overview) (**QO**)
- [Agent tools and safety](https://developers.google.com/workspace/tools-safety) (**SAFETY**)
- [Workspace CLI](https://developers.google.com/workspace/guides/workspace-cli) (**CLI**)
- [Workspace AI Tools Addendum](https://workspace.google.com/terms/ai-tools/) (**ADD**)
- [Workspace Updates, 24 Nov 2026](https://workspaceupdates.googleblog.com/2026/11/mcp-servers-cli-standardized-usage-tiers-now-available.html) (**BLOG**)
- [Google Cloud help: agentic OAuth clients](https://support.google.com/cloud/answer/15549257)

I checked these key points on the pages themselves:

- the agent checkbox on the OAuth client
- Desktop app clients are allowed
- the server addresses
- the 5,000-request daily cap
- Scaled is chosen per project
- the dates
- the 10-request Gmail tools
- the Pacific-time reset
- 429 throttling

## 1. Connect's built-in Google tools

The tools are in `packages/tools/src/google`. They run as one "Google account" connection, a local built-in program that signs in through the user's own Google app. Its scopes are chosen per ability in `access.ts`.

| Tool | REST endpoint | Workspace? |
|---|---|---|
| search_mail | gmail/v1 `GET users/me/messages`, `GET profile` | Yes (Gmail) |
| read_mail | gmail/v1 `GET messages/{id}?format=full` | Yes |
| read_attachment | gmail/v1 `GET messages/{id}/attachments/{aid}` (+ text extraction) | Yes |
| get_thread | gmail/v1 `GET threads/{id}?format=full` | Yes |
| send_mail | gmail/v1 `POST messages/send` | Yes |
| create_draft | gmail/v1 `POST drafts` | Yes |
| trash_mail | gmail/v1 `POST messages/{id}/trash` | Yes |
| search_files | drive/v3 `GET files` | Yes (Drive) |
| read_file | drive/v3 `GET files/{id}` + `/export` or `?alt=media` (+ text extraction) | Yes |
| upload_file | upload/drive/v3 `POST files` | Yes |
| share_file | drive/v3 `POST files/{id}/permissions` | Yes |
| list_events | calendar/v3 `GET calendars/primary/events` | Yes (Calendar) |
| create_event | calendar/v3 `POST calendars/primary/events` | Yes |
| read_sheet | sheets/v4 `GET spreadsheets/{id}/values/{range}` | Yes (Sheets) |
| update_sheet | sheets/v4 `PUT …/values/{range}` | Yes |
| append_rows | sheets/v4 `POST …/values/{range}:append` | Yes |
| read_doc | docs/v1 `GET documents/{id}` | Yes (Docs) |
| create_doc | docs/v1 `POST documents` + `:batchUpdate` | Yes |
| edit_doc | docs/v1 `POST documents/{id}:batchUpdate` | Yes |
| list_search_sites, search_performance | webmasters/v3 | No (Search Console) |
| list_analytics_properties, analytics_report | analyticsadmin/v1beta, analyticsdata/v1beta | No (Analytics) |
| youtube_channel, youtube_videos, youtube_comments, youtube_report, upload_video, edit_video, set_video_privacy, delete_video, reply_to_comment, delete_comment | youtube/v3, youtubeanalytics/v2, upload/youtube/v3 | No (YouTube) |
| list_ads_accounts, ads_report, ads_pause_campaigns | googleads/v26 | No (Google Ads) |

**Confirmed:** YouTube, Search Console, Analytics and Ads are out of scope. The Addendum covers Google Workspace data, and the covered products are Gmail, Drive, Docs, Sheets, Slides, Calendar, Chat, Tasks, People and (later) Keep (CFG, BLOG). None of those four is a Workspace product, and Google offers no Workspace server for them.

**Also confirmed:** `test/oauth.test.ts` already has a remote connection to `https://gmailmcp.googleapis.com/mcp/v1` that signs in through the user's own Google app.

## 2. Google's servers

Every server below is generally available (CFG). All use streamable HTTP at `https://<product>mcp.googleapis.com/mcp/v1`, except People, which is at `people.googleapis.com/mcp/v1`.

**`/mcp/v1` and `/mcp/v1self`.** `/mcp/v1` asks the user to approve some actions mid-call with a form (MCP form elicitation). `/mcp/v1self` is for apps that can't show that form, and leaves out the tools that always need it (CFG, GQ).

**Scopes** are listed without the `https://www.googleapis.com/auth/` prefix.

| Product | Server | Tools | Scopes |
|---|---|---|---|
| Gmail ([ref](https://developers.google.com/workspace/gmail/api/reference/mcp)) | gmailmcp | 30 on v1, 25 on v1self. search_threads, get_thread, get_message; list/get/create/update_draft; send_message\*, reply\*, forward\*; labels (list/create/update, label/unlabel message and thread, update_message_labels); list/create_filter; mark/unmark spam (message and thread); trash/untrash (message and thread); apply_sensitive_message/thread_label\* | gmail.readonly, gmail.compose, gmail.modify; gmail.settings.basic for create_filter |
| Drive ([ref](https://developers.google.com/workspace/drive/api/reference/mcp)) | drivemcp | 18 on v1, 12 on v1self. search_files, list_recent_files, get_file_metadata, get_file_permissions, read_file_content, download_file_content, create_file, copy_file, update_file, trash_file, list_file_revisions, get_shared_drive_metadata; v1 only: share_file, request_access, upload_file_revision, list_shared_drives, add_comment_reply, resolve_comment_thread | drive.readonly, drive.file |
| Calendar ([ref](https://developers.google.com/workspace/calendar/api/v3/reference/mcp)) | calendarmcp | list_calendars, list_events, search_events, get_event, create_event, update_event, delete_event\*, respond_to_event, suggest_time | calendar.calendarlist.readonly, calendar.events.freebusy, calendar.events.readonly, calendar.events |
| Docs ([ref](https://developers.google.com/workspace/docs/api/reference/mcp)) | docsmcp | read_doc, update_doc (no create: Drive's create_file makes a Doc) | drive.readonly, drive.file, documents.readonly, documents |
| Sheets ([ref](https://developers.google.com/workspace/sheets/api/reference/mcp)) | sheetsmcp | get_spreadsheet, get_values, update_values, append_values, update_formulas, batch_clear_values, insert_dimension, update_spreadsheet, copy_sheet_to_another_spreadsheet | drive.readonly, drive.file, spreadsheets.readonly, spreadsheets |
| Slides ([ref](https://developers.google.com/workspace/slides/api/reference/mcp)) | slidesmcp | read_presentation, read_slide_page, read_slide_page_thumbnail, update_presentation | drive and presentations scopes |
| Chat ([ref](https://developers.google.com/workspace/chat/api/reference/mcp)) | chatmcp | 14 on v1, 8 on v1self: messages, conversations, reactions, memberships, read state, notification settings. Sending needs a Chat app configured in the project. | chat scopes |
| Tasks ([ref](https://developers.google.com/workspace/tasks/reference/mcp)) | tasksmcp | 12 tools: task lists and tasks; delete_task is v1 only | tasks, tasks.readonly |
| People | people.googleapis.com/mcp/v1 | contacts | (not checked) |

\* = only on `/mcp/v1`.

### Sign-in

**The client must be marked as an agent.** User sign-ins must come from an OAuth client with **"Use this client for an AI-powered agent"** ticked. Otherwise calls fail with `invalid token`.

- CFG: "Existing client can't be updated: Create a new OAuth client with Use this client for an AI-powered agent selected."
- Google's help page says the same.
- Ticking it grants no extra scopes. Normal consent and app verification still apply.

**Desktop app clients are allowed.** CFG says: "For single-user personal setups, you can create a web, desktop, Android, or iOS client". The Workspace CLI itself uses a Desktop app client with the agent box ticked.

**Discovery.** The servers name `accounts.google.com` as the sign-in server, and Google offers no dynamic client registration. The client must bring its own client ID and secret (CFG), which is what Connect does already. `tools/list` works without sign-in; sign-in is enforced on `tools/call`.

**What the customer's project needs:**

- Each MCP service enabled (`gmailmcp.googleapis.com` …).
- The product API enabled as well (`gmail.googleapis.com`, `calendar-json.googleapis.com` …). Tasks needs only `tasksmcp` (CFG).

**Admin controls.** Admins control OAuth app access, review policy for external agents, agent attribution, DLP and audit, under Security > API Controls. A user's approval never overrides an admin block (CFG, BLOG).

**Not stated by Google:**

- protected-resource metadata
- whether Gmail and Drive restricted scopes through MCP need CASA verification

**External-audience apps.** These still need test users, or verification, as today.

## 3. Gaps: what our REST tools do that Google's tools don't

Nothing below gets filled with a REST call. This is a list only.

### Gmail

- **Attachment content.** `get_message` returns attachments as names and ids only, and there is no download tool ([get_message](https://developers.google.com/workspace/gmail/api/reference/mcp/tools_list/get_message)). Our `read_attachment` reads the attachment's text: Word, Excel, PowerPoint, CSV, HTML and .zip, with paging.
- **Paging long messages.** We return a long message in parts with `next_offset` and `total_chars`. Google returns the whole body, plain or HTML.
- **Quoted text.** Our `include_quoted` drops the earlier messages a reply quotes. Google doesn't.
- **Thread length.** Our `get_thread` caps each message's text with `body_chars` and pages through messages. Google's `get_thread` has no such limits.
- **Draft links.** Our `create_draft` returns a link to open the draft in Gmail. Not stated for Google's.
- **Sending.** `send_message`, `reply` and `forward` exist only on `/mcp/v1`, so they need the approval form (see note 1). We send directly once the user allows sending.
- **Sending scope.** We can sign in with `gmail.send` alone, the narrowest scope that can send. Google lists only readonly, compose and modify, so sending needs at least `gmail.compose`. Not stated outright.

### Drive

- **Text extraction.** `read_file_content` returns text for Docs, Sheets, Slides, PDF, Office files and images. That covers more than ours, which can't read PDFs. But the format isn't guaranteed and large files may be cut ([read_file_content](https://developers.google.com/workspace/drive/api/reference/mcp/tools_list/read_file_content)). We page by pages or slides, and read a file inside a .zip. Google can't page or open a .zip.
- **Sharing.** `share_file` is `/mcp/v1` only. Our `notify` option (email the person or not) isn't stated for Google's.
- **Uploads.** `create_file` takes text or base64 and converts to Google formats by default. That matches our `upload_file` with `as_google_doc`.

### Docs

- **Creating a Doc.** There's no create tool. Drive `create_file` makes a Doc from text, which covers our `create_doc`.
- **Editing.** `update_doc` takes raw batch-update requests such as `insertText` and `replaceAllText`, so it can do everything our `edit_doc` does. Ours is simpler for the AI: find/replace plus "add at the end". Google's also has a suggest mode, which ours doesn't.

### Sheets

None. `get_values`, `update_values` and `append_values` cover `read_sheet`, `update_sheet` and `append_rows`, and Google adds more.

### Calendar

None. Google's covers ours and adds update, search and suggest_time. `delete_event` is `/mcp/v1` only.

### Gained, not lost

Google adds things we don't have:

- Gmail labels, filters, spam and untrash
- Drive copy, revisions and comments
- Slides, Chat, Tasks and People

### Notes

**Note 1: the approval form.**

- **How `/mcp/v1` works.** Several actions stop mid-call and ask the user to approve them through an MCP form. These include sending, replying, forwarding, sharing a file and deleting an event.
- **What Connect does today.** It only lets its own built-in tools ask the user something (`upstream.ts` advertises form elicitation only for those).
- **What's needed to use `/mcp/v1`.** Connect must answer Google's forms itself, in its own approval window, the way it does for its built-in tools. The alternative is to pass them through to the AI app, which isn't reliable across apps.
- **What `/mcp/v1self` costs.** Connecting to it instead loses sending, sharing and some deleting.
- **My recommendation.** Use `/mcp/v1` with Connect showing the form. It also suits the "No relabeling" rule, since the user sees Google's own approval.

**Note 2: quotas are per project.** Google counts usage per project, so the per-Google-app counter in step 2 matches how Google counts.

## 4. The Workspace CLI

**What it is.** `gwscli` is Google's terminal client for agents. It covers Calendar, Chat, Docs, Drive, Gmail, People, Sheets, Slides and Tasks.

**How it's installed.** It comes as an install script, a prebuilt binary or an npm launcher (Node 22+), for Windows, macOS and Linux on x64 and ARM.

**How it signs in.** It uses the same kind of client: a Desktop app with the agent box ticked, or a token handed in through `GWSCLI_OAUTH_TOKEN` (CLI).

**What it adds over the servers.** It uploads local files by path, saves downloads to disk, and has read/write annotations (CLI).

**Recommendation: MCP alone, no CLI for now.**

- **Bundling.** Connect would have to bundle and update another binary, as it does Node and uv. Users must never install anything themselves.
- **Third-party use.** Google doesn't say whether a third-party app may bundle or drive it.
- **What it would solve.** Only local file upload and download, which `create_file` (base64) and `download_file_content` (base64) mostly cover.
- **When to revisit.** If attachment text or large files turn out to matter.

## 5. Corrections to the "Why" section

All nine numbers in the "Why" section match Google's docs:

- 5,000 per day per project per product
- no free MCP allowance for Gmail, Calendar and Drive under Scaled
- $0.10–$0.50 per 1,000 billable units
- Scaled is chosen per project
- `search_threads` and `list_drafts` count as 10
- the 30-day retention limit
- the internal-use exception conditions
- REST agents get Standard quotas from Feb 1
- Keep comes later

The ones not checked against Google's pages directly (the Addendum, pricing and the internal-use exception) come from my research helper's reading, with links above.

Five points need correcting or adding:

1. **Agent client.** Users' existing Google apps won't work with Google's servers. Their client must be a new one with "AI-powered agent" ticked, and an existing client can't be switched. So the "Switch to Google's official connection" plan can't simply reuse the same Google app. Each user creates one new client, with Connect's setup steps updated to tick the box. The account and connection name can stay. The project can stay too, as long as the MCP services are enabled in it. The user signs in once more.
2. **Retention.** The 30-day limit is for "Google Technical Information": embeddings, memory indexes, user profiles, org graphs, findings. That term excludes user data. User data itself may be processed only for an active task the user authorized, nothing may be kept after the user revokes access, and nothing may be used for training, fine-tuning, evaluation or distillation (ADD §2). For step 3 this is stricter than "30 days".
3. **Dates.** The Addendum's own text has no effective date; it's "Last modified November 24, 2026". The Feb 1, 2027 date comes from TIERS and SAFETY. Billing and quota enforcement start Apr 1, 2027, when projects over Standard limits drop to Standard unless they opt in to Scaled or claim the internal-use exception.
4. **Throttling.** A per-minute limit returns HTTP 429. Google gives no response format for the daily cap, and no Retry-After. A failed call returns `isError: true`, isn't billed, but still counts toward the quota, so don't auto-retry it (GQ). The throttle message in step 2 has to work out the reset itself: midnight Pacific.
5. **Google's own warnings.** Google flags its agent-run setup as not yet tested on Windows (CFG). Developers on Google's forum are still asking how the Addendum applies to third-party apps, with no answer from Google yet ([thread](https://discuss.google.dev/t/official-clarification-route-for-the-workspace-ai-tools-addendum/416951)).

## Ringkeeper (Python) note, for later

Ringkeeper has its own REST Google adapter and imports Connect's Google connections. It will need the same switch, the same agent-client requirement and the same usage counting. I'll spell this out before each PR, as asked.
