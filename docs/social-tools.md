# Social tools: the shared contract

The Social server (`packages/social`) is one MCP server for a client's Facebook Pages, the
Instagram professional accounts linked to them, a Threads profile and a Bluesky account. Two
products use it and follow this document:

- **Ringkeeper Connect** ships it built in: the tools run inside `tools.mjs <social>` (see
  `packages/tools/src/social.ts`), and the app connects the accounts (`apps/desktop/src/main/social.ts`).
- **Ringkeeper** (the orchestrator) runs it on its own: `node social.mjs` (built from
  `packages/social/src/main.ts` by `scripts/build.mjs` into `dist/social.mjs`, one self-contained file
  that runs on the bundled Node 20+).

A change to a tool's name, arguments, answer or safety rules is a change to this contract: update
this file, `packages/social` and its tests (`test/social-*.test.ts`) together, and tell Ringkeeper.

Versions: Graph API **v27.0** (`https://graph.facebook.com/v27.0`), Threads API **v1.0**
(`https://graph.threads.com/v1.0`), Bluesky XRPC (`https://bsky.social`, then the account's own server
from its DID document).

## Running it on its own

Settings (environment), per client: one process per client.

| Setting | Meaning |
| --- | --- |
| `SOCIAL_ACCOUNTS` | The client's accounts and tokens, as JSON (below). Unreadable or missing: no accounts, never a crash. |
| `SOCIAL_DATA_DIR` | A folder for this client's drafts. **One folder per client**: a draft id is only found in its own client's folder. Without it, drafts can't be made. |
| `SOCIAL_ACCESS` | What the AI may do, comma-separated: `read`, `comments`, `post`, `delete`. Default `read,comments,post` (no deleting). |
| `SOCIAL_BASE_<NAME>` | Tests only: a stand-in address for `META`, `THREADS`, `BLUESKY`, `BLUESKY_APPVIEW`, `PLC`. |

Inside Ringkeeper Connect the same values arrive as `SOCIAL_ACCOUNTS` (an encrypted setting of the
connection), `RINGKEEPER_TOOLS_DATA` (the gateway's `toolsDataDir/<client>/<connection>`),
`RINGKEEPER_ACCESS` (the tick boxes) and `RINGKEEPER_TOOLS_BASE_<NAME>`.

The server never signs in by itself and never writes tokens anywhere: the host signs accounts in,
keeps tokens (encrypted), renews them, and restarts the server with new `SOCIAL_ACCOUNTS`.

### `SOCIAL_ACCOUNTS`

```json
{
  "facebook": {
    "pages": [
      { "id": "1234567890", "name": "Acme Windows", "token": "<Page token>",
        "instagram": { "id": "17841400000000001", "username": "acmewindows" } }
    ],
    "signedInAs": "Pat Agency",
    "needsSignIn": false
  },
  "threads": { "id": "222", "username": "acmewindows", "token": "<60-day token>",
               "expiresAt": 1769817600000, "obtainedAt": 1764633600000, "needsSignIn": false },
  "bluesky": { "handle": "acme.bsky.social", "appPassword": "abcd-efgh-ijkl-mnop" }
}
```

Every part is optional. `needsSignIn: true` (set by the host) makes that platform's tools refuse with
"sign in again" instead of calling Meta.

## What the host does

- **Facebook and Instagram:** "Sign in with Facebook" through the agency's Meta app (Facebook Login
  for Business, PKCE, return page `https://yushkin.us/ringkeeper-connect/oauth/callback` or
  Ringkeeper's own), code → token → `fb_exchange_token` (about 60 days), then
  `GET /me/accounts?fields=id,name,access_token,instagram_business_account{id,username}`. The Page
  tokens made from that long-lived sign-in don't run out by themselves, so the host keeps the Page
  tokens and not the person's token. Data access still ends after 90 days without use: the host
  checks a Page token daily (`GET /me`) and sets `needsSignIn` on code 190 or 102.
- **Threads:** "Sign in with Threads" with the Threads app ID and secret of the same Meta app
  (`https://threads.com/oauth/authorize`, code exchange `POST https://graph.threads.com/oauth/access_token`),
  then `th_exchange_token` (60 days), `GET /v1.0/me?fields=id,username`. Renew with
  `th_refresh_token` in the last 30 days (the token must be at least a day old); a 190 sets `needsSignIn`.
- **Bluesky:** the handle and an **app password** (`xxxx-xxxx-xxxx-xxxx`), checked with
  `com.atproto.server.createSession` before saving. Never the account's own password.
- **Permissions** to ask for, by tick box (`packages/catalog/catalog.json`, option `social/accounts`):
  always `business_management pages_show_list instagram_basic threads_basic`; `read` adds
  `pages_read_engagement pages_read_user_content read_insights instagram_manage_insights
  threads_read_replies threads_manage_insights`; `comments` adds `pages_manage_engagement
  instagram_manage_comments threads_manage_replies`; `post` adds `pages_manage_posts
  instagram_content_publish threads_content_publish`; `delete` adds `pages_manage_posts
  instagram_manage_contents threads_delete`. `threads_*` go to the Threads sign-in, the rest to Facebook's.
- **Clients apart:** one process, one `SOCIAL_ACCOUNTS` and one drafts folder per client. The
  `ringkeeper_client` guard (each call names its client; a call for another client than the active
  one is refused before it reaches the server) is the host's job: Ringkeeper Connect's gateway does it.
- **Asking the person:** before publishing and before deleting, the server asks through the host
  (an MCP elicitation: a message, answered Allow or Don't allow; no answer in 2 minutes counts as
  no). The delete question names the account and quotes the post. A host that can't ask leaves it
  to `confirm: true`, which the AI may only pass after the person said yes.
- **`delete_post` asks itself:** it is listed with `_meta: { "ringkeeper/asks_first": true }`, so a
  host that also asks before deletions can skip its own, less specific question (Ringkeeper
  Connect's gateway does, for its built-in tools only).

## Accounts

Tools name accounts as `facebook:<page id>`, `instagram:<account id>`, `threads:<user id>` and
`bluesky:<handle>`, as `list_accounts` gives them.

## Tools

| Tool | Allowed by | What it does |
| --- | --- | --- |
| `list_accounts` | any | The client's accounts: `account`, `platform`, `name`, `can_schedule` (Facebook), `needs_sign_in`. None: a note saying how to connect them. |
| `get_posts` | read, comments, post, delete | `account`, `limit` (1–50, default 10), `next_page`, `scheduled` (Facebook only). Newest first: `id`, `text`, `created_at`, `link`, and counts where the platform shares them. |
| `get_post_comments` | read, comments | `account`, `post_id`, `limit` (1–100, default 25), `next_page`. `id`, `from`, `text`, `created_at`, `likes`, `hidden`, replies where given. |
| `get_insights` | read | `account`, optional `post_id`, `since`, `until` (YYYY-MM-DD; default the last 28 days, at most 92). Basic results; a metric the platform retired is listed under `not_available`. |
| `reply_to_comment` | comments | `account`, `comment_id`, `text`. Public, straight away (descriptions tell the AI to get the person's OK). |
| `hide_comment` | comments | `account`, `comment_id`, `hide` (default true; false shows it again). |
| `create_draft_post` | post | `accounts` (1–10), `text`, `link`, `images` (files on this computer or https addresses, up to 10), `image_descriptions` (alt text, same order), `publish_at` (Facebook only, 10 minutes to 30 days ahead). Checks every platform's rules first and saves nothing if one fails. Answers `draft_id`, `preview` (to show word for word) and `next_step`. **Posts nothing.** |
| `publish_post` | post | `draft_id`, `confirm`. Refuses without `confirm: true`. Asks the person (when the host can), then posts the draft to every account it lists, saving after each one so nothing is posted twice. Answers each account's `status`, `post_id`, `link` or `problem`; calling it again retries only the failed ones. |
| `delete_post` | delete | `account`, `post_id`, `confirm`. Refuses without `confirm: true`; asks the person (when the host can), naming the account and quoting the post; can't be undone. Instagram needs `instagram_manage_contents`. Bluesky: only the account's own posts. |

Platform calls:

| | Facebook Page | Instagram | Threads | Bluesky |
| --- | --- | --- | --- | --- |
| Token | Page token, `Authorization: Bearer` | the linked Page's token, Bearer | `access_token` (query, or form body for POST) | session JWT, Bearer |
| Posts | `GET /{page}/posts`, `/scheduled_posts` | `GET /{ig}/media` | `GET /{user}/threads` | `app.bsky.feed.getAuthorFeed` (`posts_no_replies`) |
| Comments | `GET /{post}/comments` | `GET /{media}/comments` | `GET /{post}/replies` | `app.bsky.feed.getPostThread` |
| Reply | `POST /{comment}/comments` | `POST /{comment}/replies` | container with `reply_to_id`, then `threads_publish` | `createRecord` with `reply.root` and `reply.parent` |
| Hide | `POST /{comment}` `is_hidden` | `POST /{comment}` `hide` | `POST /{reply}/manage_reply` `hide` | the root post's `app.bsky.feed.threadgate` `hiddenReplies` |
| Publish | `POST /{page}/feed` (`message`, `link`); pictures uploaded unpublished (`/photos`, `published=false`, `temporary=true` when scheduled) then `attached_media[n]` | container(s) `POST /{ig}/media` (`image_url`, `caption`, `alt_text`; carousel with `is_carousel_item` then `media_type=CAROUSEL`, `children` comma-separated), wait for `status_code=FINISHED`, `POST /{ig}/media_publish` | container `POST /{user}/threads` (`TEXT` with `link_attachment`, `IMAGE`, or `CAROUSEL`), wait for `status=FINISHED`, `POST /{user}/threads_publish` | `uploadBlob` per picture, `createRecord` with facets (links, #tags, @mentions as UTF-8 byte ranges) and `app.bsky.embed.images`, or `app.bsky.embed.external` (the page's own title and picture) for a link |
| Schedule | `published=false` + `scheduled_publish_time` | no | no | no |
| Delete | `DELETE /{post}` | `DELETE /{media}` | `DELETE /{post}` | `deleteRecord` |
| Insights | `page_media_view`, `page_total_media_view_unique`, `page_post_engagements`, `page_follows`, `page_daily_follows_unique`, `page_daily_unfollows_unique`; post: `post_media_view`, `post_total_media_view_unique`, `post_clicks`, `post_reactions_by_type_total` | account: `views`, `reach`, `accounts_engaged`, `total_interactions` (`metric_type=total_value`) and follower counts; post: `views`, `reach`, `likes`, `comments`, `shares`, `saved`, `total_interactions` | `views`, `likes`, `replies`, `reposts`, `quotes`, `shares`; profile adds `followers_count` | counts from `getPosts` and `getProfile` (no views or reach) |

Rules checked before a draft is saved:

| | Text | Pictures | Other |
| --- | --- | --- | --- |
| Facebook | 63,206 characters | up to 10 | link as its own field; with pictures it goes at the end of the text |
| Instagram | 2,200 characters, 30 hashtags | 1 to 10, **JPEG only**, 8 MB each | needs a picture; links aren't clickable |
| Threads | 500 characters | up to 10, 8 MB each | at most 5 links |
| Bluesky | 300 graphemes | up to 4, 2 MB each | |

**Pictures from this computer** are copied into the draft. Instagram and Threads only take a public
address, so the server uploads the picture to the client's Facebook Page as an **unpublished photo**
(nobody sees it), gives that photo's address, and deletes the photo after posting. Meta doesn't
document this use: if it stops working, the answer says to use a picture at a public `https://`
address. A Threads-only client (no Page connected) needs public addresses.

## Safety rules (both products)

- Nothing is posted without a draft: `create_draft_post` makes one, `publish_post` only posts an
  existing one, with `confirm: true`, and after the person's OK when the host can ask.
- Tool descriptions tell the AI to show the preview word for word and get a clear yes first; to
  show a reply before sending it; and that deleting can't be undone.
- No token, app password or session ever appears in an answer or an error: each is replaced by
  `[hidden]` (every value in `SOCIAL_ACCOUNTS`, plus `access_token=` and similar in any address).
  Reads fix their own `fields=`, so no call can ask Meta for a Page's token.
- One client's drafts and accounts are never another's (separate processes and folders).
- Direct messages are left out on purpose (they need more of Meta's review).

## Not yet

- LinkedIn company pages: see `docs/linkedin-api-application.md`.
- Google Business Profile, YouTube, TikTok: see `docs/social-later.md`. X is out (paid API).
- The shared "Ringkeeper" Meta app: see `docs/meta-app-review.md` (needs a token-exchange endpoint,
  since an app secret can't ship inside a desktop app).
- Videos and Reels, stories, Instagram scheduling, editing a published post.
