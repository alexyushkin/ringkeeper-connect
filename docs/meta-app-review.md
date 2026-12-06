# Meta App Review for the shared "Ringkeeper" app

Status: **plan, nothing submitted yet** (written 2026-12-06). Meta facts below were checked against
Meta's docs on 2026-12-06; each section links its source. Anything marked **(unverified)** is our
best understanding and must be checked in the App Dashboard or the current docs before relying on it.

Related: [registered-apps.md](registered-apps.md) (how agencies' own Meta apps work today),
[SPEC.md](SPEC.md) ("Google and Microsoft OAuth": why there is no Ringkeeper Google or Microsoft app;
that rule doesn't apply to Meta), [linkedin-api-application.md](linkedin-api-application.md),
[social-later.md](social-later.md).

## 1. Purpose and status

The built-in **Social** connection (`packages/social`) is one MCP server used by two products from
the same author:

- **Ringkeeper Connect** (this repo): the desktop app that connects each client's tools to AI apps.
- **Ringkeeper** (alexyushkin/ringkeeper): the orchestrator.

Its tools: `list_accounts`, `get_posts`, `get_post_comments`, `get_insights`, `reply_to_comment`,
`hide_comment`, `create_draft_post` (text, link, images; a schedule time only on Facebook; returns a
preview), `publish_post(draft_id, confirm=true)` (publishes an existing draft only after the person
OKs it), `delete_post(confirm=true)`. It covers Facebook Pages, Instagram professional accounts
linked to them, Threads profiles and Bluesky (Bluesky needs no Meta app and isn't part of this doc).

**Today:** each agency creates its own Meta app, leaves it in development mode and signs in through
it ("Your own apps", as for Meta Ads). Development mode means Standard Access: it only works for
people who have a role on that app ([access levels](https://developers.facebook.com/docs/graph-api/overview/access-levels)).

**Goal:** one shared Meta app, named and described neutrally as **"Ringkeeper"**, owned by
**General Informatics LLC**, used by both products, with Advanced Access granted through **one App
Review**. Agencies then just click "Sign in with Facebook" and skip creating an app. "Your own apps"
stays as a fallback.

Naming rule: everything Meta sees as the app's name or description says "Ringkeeper", never
"Ringkeeper Connect". (See open question 6 on the installer name reviewers will see.)

Out of scope here: Meta Ads keeps using agencies' own apps (Marketing API, see
[registered-apps.md](registered-apps.md)). Use cases can't be removed from an app later, so don't add
the ads use case to the shared app "just in case".

## 2. Order of work

1. Business Verification of General Informatics LLC, including domain verification of `yushkin.us`
   (section 11).
2. Privacy policy and data deletion pages live on yushkin.us (section 10).
3. Try the use case combination on a throwaway app first (section 4), then create the real app
   under the General Informatics business portfolio and fill in its settings (section 3).
4. Token-exchange endpoint live (section 12). **Prerequisite before any build signs in through the
   shared app**: the app secret must not ship inside a desktop app.
5. A test build of Ringkeeper Connect wired to the shared app (App ID built in, code exchanged
   through the endpoint). Install it only on a spare computer or VM, never on your own (CLAUDE.md:
   it registers at login and would set up your real AI apps).
6. Make at least one successful API call for every permission requested, within the 30 days before
   submitting (section 5 lists the call per permission).
7. Record the screencasts (section 8), write the reviewer notes (section 9).
8. Submit Pages + Instagram (section 6). Submit Threads separately afterwards if needed.
9. After approval: switch the app to Live, ship a release that signs in through it, keep "Your own
   apps" for agencies that prefer their own app.

## 3. App settings to fill in

Graph API version: **pin v27.0** (released 2026-11-04,
[announcement](https://developers.facebook.com/blog/post/2026/11/04/introducing-graph-api-v27-and-marketing-api-v27/)).
All Graph calls in `packages/social` go to `https://graph.facebook.com/v27.0/`. Threads calls go to
`https://graph.threads.com/v1.0/` (its own versioning; graph.threads.net still answers), and its sign-in page is
`https://threads.com/oauth/authorize`.

| Setting | Value |
| --- | --- |
| App name (display name) | `Ringkeeper` |
| Business portfolio | General Informatics LLC |
| App contact email | `<CONTACT EMAIL: to choose, an address on yushkin.us>` (yushkin.us pages currently show `alex@yushkin.us`) |
| Category | The closest to "business tools / Pages management" in the dashboard's list (e.g. "Business and pages" or "Productivity"; **check the list**) |
| App icon | 1024 x 1024 PNG, the Ringkeeper mark, no "Connect" in it |
| Privacy policy URL | `https://yushkin.us/ringkeeper/privacy` (**placeholder to confirm**; see section 10, that page already exists and needs a Meta section) |
| User data deletion | "Data deletion instructions URL": `https://yushkin.us/ringkeeper/data-deletion` (**placeholder to confirm**) |
| Terms of Service URL | Optional. If wanted: `https://yushkin.us/ringkeeper/terms` (placeholder, page doesn't exist) |
| App Domains | `yushkin.us` |
| Platform | Website, Site URL `https://yushkin.us/` (in our own-app setup Meta said "Can't load URL" without App Domains + Website platform, see [registered-apps.md](registered-apps.md)) |
| Facebook Login for Business > Valid OAuth Redirect URIs | `https://yushkin.us/ringkeeper-connect/oauth/callback` and `https://yushkin.us/ringkeeper/oauth/callback` |
| Login security | Use Strict Mode for redirect URIs: **on** (required). Enforce HTTPS: **on** (enforced). `http://localhost` redirects work only in development mode, so neither product uses them ([Login security](https://developers.facebook.com/docs/facebook-login/security)) |
| Threads use case > Settings > Redirect Callback URLs | The same two https addresses |
| Threads use case > Uninstall / Delete callback URLs | The Threads settings page asks for these **(unverified whether required)**; see open question 5 |
| Advanced > "Require App Secret" | **Off** (unverified setting name). The desktop calls Graph directly with the person's tokens and can't compute `appsecret_proof` without the secret |

### Description (what Meta sees)

Short description (tagline):

> Manage your clients' Facebook Pages, Instagram and Threads from your AI assistant, with every post
> approved by you.

Long description:

> Ringkeeper helps marketing agencies look after their clients' Facebook Pages, Instagram
> professional accounts and Threads profiles from the AI assistant they already use. The agency asks
> in plain words, for example "draft Monday's post for Acme" or "what did people say under
> yesterday's post?", and Ringkeeper reads the posts, comments and basic results, drafts posts and
> replies, and hides spam comments. Every post is shown to the person as a preview and goes out only
> after they approve it. Ringkeeper runs on the person's own computer: sign-ins are stored encrypted
> there, and no Ringkeeper server keeps their data.

## 4. Use cases to add

From [Create an app](https://developers.facebook.com/documentation/development/create-an-app):

| Use case | What it brings |
| --- | --- |
| **Manage everything on your Page** | Facebook Login for Business; adds `business_management`, `pages_show_list`, `public_profile`. The other Page permissions are added from its customize screen. |
| **Manage messaging & content on Instagram**, option **"API setup with Facebook Login"** | Adds `instagram_basic`, `instagram_content_publish`, `pages_read_engagement`, `pages_show_list`, `business_management` ([Instagram use case](https://developers.facebook.com/documentation/development/create-an-app/instagram-use-case)). Not the "Instagram Login" option: we reach Instagram through the client's Facebook Page. |
| **Access the Threads API** | Its own Threads app ID and app secret; documented as compatible with the Page use case ([Threads use case](https://developers.facebook.com/documentation/development/create-an-app/threads-use-case)). |

**Caution:**

- Use cases **can't be removed** later.
- Whether the Instagram use case can sit in the same app as the Page and Threads use cases **isn't
  documented**. Check it in the dashboard on a throwaway app first (create it, add all three, see
  what the dashboard allows, then delete it). Only then create the real "Ringkeeper" app.
- If the three can't coexist, the fallbacks (each worse) are: add the Instagram permissions to the
  Page use case's customize screen, if offered **(unverified)**; or a second app for Threads, which
  means a second review and a second token-exchange secret.
- Threads has its own app ID and secret: the endpoint (section 12) holds both secrets, and the
  desktop builds carry both IDs (IDs are public; that's fine).

## 5. Permissions

Exact names from the [permissions reference](https://developers.facebook.com/docs/permissions).
Standard Access works only for people with a role on the app; serving anyone else needs **Advanced
Access**, which needs Business Verification and App Review
([access levels](https://developers.facebook.com/docs/graph-api/overview/access-levels)). So every
permission below needs Advanced Access for the shared app. `public_profile` comes with every app.

The "API calls" column is what `packages/social` should call; make each one at least once through
the shared app in the 30 days before submitting
([submission guide](https://developers.facebook.com/docs/resp-plat-initiatives/individual-processes/app-review/submission-guide)).
Meta's reference lists each permission's dependencies; check them when requesting.

| Permission | Ringkeeper uses it for | API calls it enables (v27.0) | Access | First submission? |
| --- | --- | --- | --- | --- |
| `pages_show_list` | `list_accounts`: list the Pages the person manages | `GET /me/accounts` (Page IDs, names, Page tokens) | Advanced | Yes |
| `business_management` | `list_accounts`: find client Pages the person reaches through a business portfolio (typical agency setup) | `GET /me/businesses`, `GET /{business-id}/owned_pages`, `GET /{business-id}/client_pages` | Advanced | Yes, **if testing shows it's needed** (open question 3); App Review rejects permissions the app doesn't visibly use |
| `pages_read_engagement` | `get_posts` (Facebook), Page details, counts on posts | `GET /{page-id}/posts`, `GET /{page-id}/scheduled_posts`, `GET /{post-id}?fields=permalink_url` | Advanced | Yes |
| `pages_read_user_content` | `get_post_comments` (Facebook): comments people left | `GET /{post-id}/comments` | Advanced | Yes |
| `pages_manage_engagement` | `reply_to_comment`, `hide_comment` (Facebook) | `POST /{comment-id}/comments`, `POST /{comment-id}` with `is_hidden=true` | Advanced | Yes |
| `pages_manage_posts` | `publish_post`, `delete_post` (Facebook, incl. scheduled posts); hosting a local image for Instagram/Threads | `POST /{page-id}/feed`, `POST /{page-id}/photos` (also `published=false`, and `scheduled_publish_time` for scheduled posts), `DELETE /{post-id}`, `DELETE /{photo-id}` | Advanced | Yes |
| `read_insights` | `get_insights` (Facebook Page and posts) | `GET /{page-id}/insights?metric=page_media_view,page_post_engagements,page_follows`, `GET /{post-id}/insights?metric=post_media_view,post_clicks,post_reactions_by_type_total` | Advanced | Yes |
| `instagram_basic` | `list_accounts` (Instagram account linked to the Page), `get_posts` (Instagram) | `GET /{page-id}?fields=instagram_business_account`, `GET /{ig-user-id}`, `GET /{ig-user-id}/media` | Advanced | Yes |
| `instagram_content_publish` | `publish_post` (Instagram) | `POST /{ig-user-id}/media` (`image_url`, caption; carousels), `POST /{ig-user-id}/media_publish` | Advanced | Yes |
| `instagram_manage_comments` | `get_post_comments`, `reply_to_comment`, `hide_comment` (Instagram) | `GET /{ig-media-id}/comments`, `POST /{ig-comment-id}/replies`, `POST /{ig-comment-id}` with `hide=true` | Advanced | Yes |
| `instagram_manage_insights` | `get_insights` (Instagram account and posts) | `GET /{ig-user-id}/insights`, `GET /{ig-media-id}/insights` (metric names: **check the current Instagram insights reference**, they changed in 2025 like the Page ones) | Advanced | Yes |
| `instagram_manage_contents` | `delete_post` (Instagram). New in Dec 2025, needed to delete Instagram media | `DELETE /{ig-media-id}` | Advanced | Yes |
| `threads_basic` | `list_accounts` (Threads profile), `get_posts` (Threads) | `GET /me?fields=id,username,...`, `GET /me/threads` | Advanced | No: Threads review |
| `threads_content_publish` | `publish_post` (Threads); also needed to post a reply | `POST /me/threads`, `POST /me/threads_publish` | Advanced | No: Threads review |
| `threads_read_replies` | `get_post_comments` (Threads) | `GET /{threads-media-id}/replies`, `GET /{threads-media-id}/conversation` | Advanced | No: Threads review |
| `threads_manage_replies` | `reply_to_comment`, `hide_comment` (Threads) | `POST /me/threads` with `reply_to_id` then `threads_publish`; `POST /{reply-id}/manage_reply` with `hide=true` | Advanced | No: Threads review |
| `threads_manage_insights` | `get_insights` (Threads profile and posts) | `GET /{threads-media-id}/insights`, `GET /{threads-user-id}/threads_insights` | Advanced | No: Threads review |
| `threads_delete` | `delete_post` (Threads) | `DELETE /{threads-media-id}` | Advanced | No: Threads review |

Notes that matter to reviewers and to the code:

- `create_draft_post` makes no Meta call except image hosting (below): drafts and previews are kept
  on the person's computer. Nothing reaches Meta before `publish_post` with `confirm=true`.
- **Instagram and Threads need a public image address** (Instagram: JPEG only, no native
  scheduling, [content publishing](https://developers.facebook.com/docs/instagram-platform/content-publishing)).
  For a local file, Ringkeeper uploads it to the client's Facebook Page as an unpublished photo
  (`POST /{page-id}/photos`, `published=false`), uses that photo's address, then deletes the photo
  after publishing. That's why `pages_manage_posts` is used for Instagram and Threads too. A
  Threads-only client with no Page can't use this path (open question 2).
- Scheduling exists only on Facebook (`scheduled_publish_time`); `create_draft_post` refuses a
  schedule time for Instagram and Threads.
- Page insights: many metrics were removed in 2025 (`page_impressions`, `page_fans`,
  `post_impressions`, ...); use only the ones in the table
  ([deprecated metrics](https://developers.facebook.com/documentation/pages-api/platforminsights/page/deprecated-metrics)).

## 6. Recommended first submission

**Submit Pages + Instagram first:** `pages_show_list`, `pages_read_engagement`,
`pages_read_user_content`, `pages_manage_posts`, `pages_manage_engagement`, `read_insights`,
`business_management` (only if needed), `instagram_basic`, `instagram_content_publish`,
`instagram_manage_comments`, `instagram_manage_insights`, `instagram_manage_contents`.

Why: that's where agencies' clients are; it's one sign-in (Facebook Login for Business) and one
consent screen; screencasts share most of their footage.

**Threads as its own review** afterwards: it has its own sign-in (threads.net), its own consent
screen, its own app ID and its own callback settings, so it's a separate recording set anyway, and
a problem there shouldn't hold up Pages and Instagram. Until it's approved, Threads keeps working for
agencies through their own app.

## 7. Written justifications (ready to paste)

Each goes in the permission's "How will your app use this permission?" box. Replace "Acme Coffee
(test)" with the test Page's real name.

**pages_show_list**

> Ringkeeper is a desktop app that lets a marketing agency manage its clients' Facebook Pages from
> its AI assistant. After the person signs in with Facebook and picks the Pages to share, Ringkeeper
> uses pages_show_list to show those Pages, so the person (and their assistant) can choose which
> client's Page a request is about, for example "list Acme's accounts". We only list the Pages the
> person granted; we don't list or store anything else.

**business_management**

> Agencies usually reach their clients' Pages through a business portfolio rather than as a direct
> Page admin. Ringkeeper uses business_management only to read which Pages the signed-in person can
> manage through their business portfolios, so those client Pages appear in the account list. It
> doesn't create, change or remove anything in the portfolio.

**pages_read_engagement**

> Ringkeeper reads the Page's recent posts and their counts (reactions, comments, shares) so the
> person can ask their assistant things like "show Acme's last five posts" before writing new ones
> or replying. Posts are shown to the person in their assistant; nothing is kept after the answer.

**pages_read_user_content**

> Ringkeeper reads the comments people leave on the Page's posts, so the agency can see what
> customers are saying ("what did people say under yesterday's post?") and decide what to reply to
> or hide. Comments are shown only to the person managing the Page and aren't stored.

**pages_manage_engagement**

> Ringkeeper lets the person reply to comments on their client's Page and hide spam or abusive
> comments from their assistant. The assistant drafts the reply; it's sent only when the person asks
> for it, and a comment is hidden only when the person asks. Ringkeeper never replies or hides on
> its own.

**pages_manage_posts**

> Ringkeeper drafts posts for the client's Page (text, link, photos, optionally a time to publish).
> The draft is shown to the person as a preview, and it's published only after the person approves
> it; nothing is posted without that approval. The person can also delete a post they published,
> again only after confirming. When an Instagram or Threads post uses a photo from the person's
> computer, Ringkeeper uploads it to the client's Page as an unpublished photo to get an address
> Instagram and Threads can fetch, and deletes it right after the post goes out.

**read_insights**

> Ringkeeper shows basic results for the client's Page and posts (views, engagements, follows,
> clicks, reactions) when the person asks, for example "how did Acme's Page do this week?", so the
> agency can report to its client and plan the next posts. Results are shown, not stored.

**instagram_basic**

> Ringkeeper finds the Instagram professional account linked to each Page the person shared and
> reads its profile and recent posts, so the person can see them in their assistant and choose the
> account a new post is for.

**instagram_content_publish**

> Ringkeeper publishes posts to the client's Instagram professional account: a caption with one or
> more photos. The post is drafted first and shown to the person as a preview; it's published only
> after the person approves it.

**instagram_manage_comments**

> Ringkeeper reads comments on the client's Instagram posts, and replies to or hides a comment when
> the person asks. Replies are drafted by the assistant and sent only after the person asks for it.

**instagram_manage_insights**

> Ringkeeper shows basic results for the client's Instagram account and posts when the person asks,
> so the agency can report to its client. Results are shown, not stored.

**instagram_manage_contents**

> Ringkeeper lets the person delete a post from the client's Instagram account, for example a post
> published by mistake. It asks the person to confirm first and deletes only that post.

**Threads (second submission)**

> threads_basic: Ringkeeper shows the Threads profile the person connected and its recent posts, so
> they can choose the profile a request is about.
>
> threads_content_publish: Ringkeeper publishes posts to the person's Threads profile. Each post is
> drafted, shown as a preview, and published only after the person approves it. It also sends a reply
> the person approved.
>
> threads_read_replies: Ringkeeper reads the replies to the profile's posts so the person can see
> what people said and decide what to answer.
>
> threads_manage_replies: Ringkeeper sends a reply, or hides a reply, only when the person asks.
>
> threads_manage_insights: Ringkeeper shows basic results for the profile and its posts when the
> person asks, for client reports.
>
> threads_delete: Ringkeeper deletes a post the person published, only after they confirm.

## 8. Screencast script

### Recording requirements

From the [submission guide](https://developers.facebook.com/docs/resp-plat-initiatives/individual-processes/app-review/submission-guide):
one screen recording per permission, at least 1080p, no audio needed, app and Facebook in English.
Each video must show the sign-in with Meta's consent screen and then the feature using that
permission. Meta tests with its own accounts; decisions usually come within about a week.

Practical rules:

- Record at 1920 x 1080, on the spare computer or VM with the test build (never your own computer).
- Windows and AI app in English; turn off notifications; close anything showing personal data.
- Never show the App secret, tokens, or the token-exchange endpoint's settings.
- Captions on screen help, since there's no audio: add short text overlays ("Person approves the
  post", "Post is now live on the Page").
- Record one full walkthrough per platform, then cut one short clip per permission (sign-in +
  that permission's step). Whether one video may be reused for several permissions is
  **unverified**; focused clips are safer anyway.

### Before recording

- Test Page **"Acme Coffee (test)"** owned by the General Informatics business portfolio, with an
  Instagram professional account linked, and a Threads profile for the Threads set.
- A second, ordinary account that leaves two comments on the Page's and the Instagram account's
  latest posts: one normal ("Do you have oat milk?"), one spammy ("Cheap followers here!!!").
- Claude Desktop installed, Ringkeeper Connect test build installed and set up, a client "Acme"
  with the Social connection not yet signed in.
- A JPEG on the desktop for the image post.

### A. Sign-in (start of every clip)

1. Open Ringkeeper Connect > Acme > Social > **Sign in with Facebook**.
2. The browser opens Facebook's sign-in; sign in.
3. **Meta's consent screen** shows "Ringkeeper" and the permissions; choose "Acme Coffee (test)" and
   its Instagram account; continue. Hold on this screen for a few seconds.
4. The browser shows the "you can close this window" page; Ringkeeper Connect shows Acme > Social as
   connected, listing the Page and the Instagram account.

### B. Facebook Page (in Claude Desktop)

| Step | Person types | What's on screen | Permission(s) shown |
| --- | --- | --- | --- |
| 1 | "List Acme's social accounts." | `list_accounts`: the Page and the Instagram account | `pages_show_list`, `business_management`, `instagram_basic` |
| 2 | "Show the last 5 posts on Acme's Facebook Page." | `get_posts` result | `pages_read_engagement` |
| 3 | "Draft a Facebook post for Acme: 'Our winter menu is here', with the photo on my desktop." | `create_draft_post` returns a preview; the assistant shows it and asks for approval | `pages_manage_posts` |
| 4 | "Looks good, publish it." | Assistant calls `publish_post(confirm=true)`; switch to the browser and refresh the Page: the post is live | `pages_manage_posts` |
| 5 | "Draft another one for tomorrow at 9am" + approve | Scheduled post visible in Meta Business Suite's planner | `pages_manage_posts` |
| 6 | "Show the comments on that post." (use the commented post) | `get_post_comments` shows the two comments | `pages_read_user_content` |
| 7 | "Reply to the oat milk question: 'Yes, all week!'" | `reply_to_comment`; refresh the Page: reply visible | `pages_manage_engagement` |
| 8 | "Hide the spam comment." | `hide_comment`; on the Page, the comment shows as hidden | `pages_manage_engagement` |
| 9 | "How did Acme's Page do this week?" | `get_insights`: views, engagements, follows; post views, clicks, reactions | `read_insights` |
| 10 | "Delete the winter menu post." | Assistant asks to confirm; `delete_post(confirm=true)`; refresh the Page: gone | `pages_manage_posts` |

### C. Instagram (in Claude Desktop)

| Step | Person types | What's on screen | Permission(s) shown |
| --- | --- | --- | --- |
| 1 | "Show Acme's latest Instagram posts." | `get_posts` | `instagram_basic` |
| 2 | "Draft an Instagram post for Acme with the photo on my desktop: 'Winter menu, now on.'" | Preview | `instagram_content_publish` |
| 3 | "Publish it." | `publish_post(confirm=true)`; open instagram.com: post live. Optionally show the Page's photos: the temporary unpublished photo is gone | `instagram_content_publish`, `pages_manage_posts` |
| 4 | "Show the comments on that Instagram post." | `get_post_comments` | `instagram_manage_comments` |
| 5 | "Reply to the first one" / "Hide the spam one." | `reply_to_comment`, `hide_comment`; check on Instagram | `instagram_manage_comments` |
| 6 | "How is Acme's Instagram doing this month?" | `get_insights` | `instagram_manage_insights` |
| 7 | "Delete that Instagram post." | Confirm, `delete_post(confirm=true)`; gone on Instagram | `instagram_manage_contents` |

### D. Threads (second submission)

1. Sign-in: Ringkeeper Connect > Acme > Social > **Sign in with Threads**; threads.net consent screen
   showing "Ringkeeper" and the Threads permissions; back to the app.
2. `list_accounts` shows the Threads profile (`threads_basic`); `get_posts` (`threads_basic`).
3. Draft + preview + approve + `publish_post`; show it on threads.net (`threads_content_publish`).
4. `get_post_comments` (`threads_read_replies`); `reply_to_comment` and `hide_comment`
   (`threads_manage_replies`, `threads_content_publish`).
5. `get_insights` (`threads_manage_insights`).
6. `delete_post(confirm=true)`, show it gone (`threads_delete`).

## 9. Reviewer setup and instructions

Meta reviewers use their own Facebook accounts. Ringkeeper has no account or password of its own, so
there are no app credentials to give. What they need:

- **A downloadable app.** A desktop app must be downloadable by reviewers: link a GitHub release of
  the test build (a pre-release is fine). That build must sign in through the shared app, which
  normal releases don't do until approval, so publish a "for review" pre-release, or a normal
  release with the shared app turned on (it works in development mode only for people with a role
  on the app, so ordinary users would see a Meta error; prefer the pre-release).
- **An AI app to drive the tools.** Claude Desktop needs a Claude account. That's a real hurdle for
  reviewers (open question 7).
- **A Page with a linked Instagram professional account.** Reviewers may have their own test Page;
  otherwise they can create one. Our screencast shows the full flow on "Acme Coffee (test)".

Reviewer instructions (paste into "Instructions for reviewers"; plain language, English):

> 1. Download the Ringkeeper desktop app for Windows or Mac from: `<GITHUB PRE-RELEASE LINK>`
>    (Windows: run the .exe; Mac: open the .dmg and drag the app to Applications).
> 2. Install Claude Desktop from https://claude.ai/download and sign in. Ringkeeper adds itself to
>    Claude Desktop the first time it opens; restart Claude Desktop if it was already open.
> 3. In Ringkeeper, click "Add client", name it "Test", then add the "Social" connection and click
>    "Sign in with Facebook". Sign in with your test account and choose a Facebook Page that has an
>    Instagram professional account linked to it.
> 4. In Claude Desktop, try: "List the Test client's social accounts", "Show the last 5 posts on the
>    Facebook Page", "Draft a post saying Hello from the review team", then "Publish it". The post is
>    shown as a preview first and only goes out after you say to publish it.
> 5. Also try: "Show the comments on that post", "Reply to the first comment: Thanks!", "Hide that
>    comment", "How did the Page do this week?", "Delete that post". The same works for the
>    Instagram account ("Draft an Instagram post with this photo: <path to a JPEG>").
> 6. The screencasts show each step on our test Page "Acme Coffee (test)".

The wording of steps 2-3 must match the real UI of the build at the time; re-check before
submitting.

## 10. Privacy policy and data deletion pages

### Current state

`https://yushkin.us/ringkeeper/privacy` **already exists** (yushkin.us repo,
`src/pages/ringkeeper/privacy.astro`): Ringkeeper's policy, Google-focused, "by Alexey Yushkin".
`https://yushkin.us/ringkeeper-connect/privacy` also exists and already mentions Meta for Meta Ads.
For the shared app, the policy at the URL given to Meta must cover **both** products' use of
Facebook, Instagram and Threads, and should name **General Informatics LLC** (the app's owner and
the verified business) as the publisher. Options: a Meta section on `/ringkeeper/privacy` that says
it applies to both Ringkeeper apps, or a separate combined page. Decide before submitting.

### What the policy must say (outline)

1. **Who we are:** Ringkeeper apps are published by General Informatics LLC; contact
   `<CONTACT EMAIL>`; postal address (the same one used for Business Verification).
2. **What data is accessed, and why:** the Pages, Instagram professional accounts and Threads
   profiles the person chooses when signing in; their posts, comments and replies, and basic
   results (views, engagements, follows, clicks, reactions); only to do what the person asks.
   Posts, replies, hiding and deleting happen only when the person asks, and every post is shown as
   a preview and approved first.
3. **Where it's stored:** on the person's own computer only. Sign-in tokens are encrypted by the
   computer's secure storage (Electron safeStorage: Windows data protection or the macOS Keychain;
   Ringkeeper's vault for the orchestrator). Drafts and previews stay on the computer. Nothing is
   kept on a General Informatics server.
4. **What goes to General Informatics:** only the sign-in step. When the person signs in, the
   one-time code from Meta is sent to a General Informatics address that swaps it for a sign-in
   token using the app's secret and sends the token straight back. It isn't stored or logged. No
   other data reaches us; no analytics.
5. **Who else sees it:** Meta (to carry out the request) and the AI provider the person uses (for
   example Anthropic, when the person uses Claude): what their assistant reads from Facebook,
   Instagram or Threads to answer them is sent to that AI provider, under its own terms. (The
   existing Ringkeeper policy already says this for Google data; keep it equally clear here.)
6. **Images:** a photo from the person's computer for Instagram or Threads is uploaded to their
   client's Facebook Page as an unpublished photo, used for the post, then deleted.
7. **Not sold, not used for ads, not used to train AI models.**
8. **How to remove access:** in the app (remove the Social connection); in Facebook (Settings &
   privacy > Settings > Apps and websites (or Business integrations for Facebook Login for
   Business) > Ringkeeper > Remove; **check current menu names**); in Threads (Settings > Account >
   Website permissions > Ringkeeper > Remove; **check**); uninstalling deletes the data folder.
9. **Data deletion:** link to the data deletion page.
10. **Changes and date** at the top.

### Data deletion instructions page (draft)

Meta needs either a data deletion callback URL or a data deletion instructions URL
([data deletion callback](https://developers.facebook.com/docs/development/create-an-app/app-dashboard/data-deletion-callback)).
We hold no data on a server, so instructions are enough and **no callback is needed**. Draft for
`https://yushkin.us/ringkeeper/data-deletion`:

> **Delete your Ringkeeper data**
>
> Ringkeeper keeps your Facebook, Instagram and Threads data only on your own computer. General
> Informatics LLC has no copy, so there's nothing for us to delete on our side. To remove it:
>
> 1. **In Ringkeeper:** open the client, then Social > Remove connection. This deletes the sign-in
>    and any drafts from your computer. To remove everything, uninstall Ringkeeper (on Windows, tick
>    "Also delete my data" if asked).
> 2. **In Facebook:** go to Settings & privacy > Settings > Apps and websites (or Business
>    integrations), find Ringkeeper and click Remove. This stops Ringkeeper reaching your Pages and
>    Instagram accounts.
> 3. **In Threads:** go to Settings > Account > Website permissions, find Ringkeeper and click Remove.
>
> Posts and replies you published with Ringkeeper are on Facebook, Instagram or Threads like any
> other post; delete them there if you want them gone.
>
> Questions: `<CONTACT EMAIL>`.

The menu paths and the "Also delete my data" wording must be checked against Facebook, Threads and
both products' uninstallers before publishing.

## 11. Business Verification (General Informatics LLC)

Needed for Advanced Access and for serving other businesses; apps used only by people with a role
don't need it ([business verification](https://developers.facebook.com/docs/development/release/business-verification)).
Meta's Business Help Center step list couldn't be read on 2026-12-06, so the steps below are the
commonly known ones. **Check them against Meta's current form.**

1. Meta Business Suite / Business Settings for the **General Informatics LLC** business portfolio
   (create it if needed, with Alexey as admin) > **Security Center** > **Start verification**.
2. Enter the legal name exactly as registered ("General Informatics LLC"), the registered address,
   a business phone number and the website. They must match the documents and the website.
3. Upload documents, such as articles of organization, the EIN letter (IRS CP 575 or 147C), or a
   utility bill or bank statement in the business's name at that address.
4. Confirm the business by phone, email or domain. The email option needs an address on the
   business's domain.
5. Wait for the decision (usually days; resubmit with other documents if refused).

**Domain verification of yushkin.us:** Business Settings > Brand safety > **Domains** > Add
`yushkin.us`, then either a **DNS TXT record** (at the DNS host) or a **meta tag** in the home
page's `<head>` (yushkin.us repo, base layout). The website on the verification form should be
`yushkin.us`; it has to show General Informatics LLC somewhere (footer or about page) for the match
**(unverified, but commonly asked)**. Check all names against the current form.

**Tech Provider / Direct Integrator:** Access Verification for Tech Providers was retired on
2026-10-09. New apps default to "Direct Integrator"; an app becomes a Tech Provider when upgraded or
when it requests advanced permissions, and Business Verification is still required before accessing
data owned by other businesses
([announcement](https://developers.facebook.com/blog/post/2026/10/09/retiring-access-verification-for-tech-provider-apps/)).
Ringkeeper serves agencies who manage their clients' Pages, i.e. data owned by other businesses, so
expect the app to become a Tech Provider when it asks for Advanced Access. No separate Access
Verification step is needed any more.

## 12. Token-exchange endpoint (prerequisite, design note only)

**Why:** a Meta app's sign-in ends by swapping the one-time code for a token, which needs the **App
secret**. The secret controls the whole app, and Meta's guidance is that it must never ship inside a
desktop or mobile app. Today each agency's own secret sits encrypted on their computer, which is
fine because it's their app. The shared app's secret can't be on every agency's computer, so a small
endpoint run by General Informatics does the swap. **Nothing switches to the shared app until this
exists.**

**What it does (and nothing more):**

1. The desktop app signs the person in as today (system browser, PKCE, `state` carrying the local
   port, back through the yushkin.us callback page to `127.0.0.1`).
2. The desktop app POSTs `{ provider: "facebook" | "threads", code, code_verifier, redirect_uri }`
   over HTTPS to the endpoint.
3. The endpoint checks `redirect_uri` is one of the two allowed addresses, then calls
   `https://graph.facebook.com/v27.0/oauth/access_token` (or Threads' `oauth/access_token`) with
   the app ID and secret, then swaps the short-lived token for a long-lived one: `fb_exchange_token`
   (about 60 days,
   [long-lived tokens](https://developers.facebook.com/docs/facebook-login/guides/access-tokens/get-long-lived))
   or `th_exchange_token` (60 days,
   [Threads long-lived tokens](https://developers.facebook.com/docs/threads/get-started/long-lived-tokens)).
4. It returns the long-lived token in the response and forgets it. The desktop app stores it with
   safeStorage and fetches Page tokens itself (`GET /me/accounts`).

**Rules:** never store or log tokens, codes or request bodies (check the host's default request
logging); secrets only in the host's encrypted environment variables; HTTPS only; rate-limit per IP;
plain errors back to the app ("Couldn't finish signing in to Facebook. Try again in a minute.").
Agencies using their own app keep exchanging on their computer, as today.

**Renewals:**

- Facebook: no refresh token. Page tokens obtained from a long-lived user token don't expire, but
  data access expires 90 days after last use; renew by signing in again
  ([auth vs data access](https://developers.facebook.com/docs/facebook-login/auth-vs-data)). So the
  endpoint is needed only at sign-in.
- Threads: refresh with `th_refresh_token` once the token is at least 24 hours old. That call takes
  only the current token (no secret) **(believed; verify)**, so the desktop app can refresh by
  itself.

**Hosting candidate:** yushkin.us is an Astro site deployed on Vercel, so a Vercel Function in the
yushkin.us repo, e.g. `https://yushkin.us/api/ringkeeper/oauth/token` (placeholder), with
`META_APP_SECRET` and `THREADS_APP_SECRET` as environment variables. The privacy policy must mention
it (section 10, point 4). The LinkedIn app (see [linkedin-api-application.md](linkedin-api-application.md))
would need the same thing.

## 13. Checklist

- [ ] Business Verification of General Informatics LLC approved
- [ ] yushkin.us domain verified in the business portfolio
- [ ] Contact email chosen (on yushkin.us)
- [ ] Privacy policy URL decided and page covers both products, Meta data, the endpoint, the AI provider, and names General Informatics LLC
- [ ] Data deletion instructions page live
- [ ] Use case combination tried on a throwaway app (Page + Instagram + Threads)
- [ ] "Ringkeeper" app created under General Informatics with the three use cases
- [ ] Settings filled: name, description, category, icon, privacy, data deletion, App Domains, Website platform
- [ ] Both redirect URIs added to Facebook Login for Business and to the Threads use case; Strict Mode on
- [ ] Threads uninstall/delete callback fields checked (required or not)
- [ ] "Require App Secret" off
- [ ] Token-exchange endpoint deployed, tested, not logging bodies
- [ ] Test build with the shared app published as a GitHub pre-release; installed only on a spare computer or VM
- [ ] Every permission in the first submission called successfully through the shared app within the last 30 days
- [ ] `business_management` confirmed needed (or dropped)
- [ ] Unpublished-Page-photo image path tested for Instagram and Threads
- [ ] Screencasts recorded (1080p, English) and cut per permission
- [ ] Justifications pasted, reviewer instructions checked against the build's real UI
- [ ] Pages + Instagram submitted
- [ ] Approved: app switched to Live, release shipped, "Your own apps" kept as a fallback
- [ ] Threads review submitted and approved

## 14. Open questions

1. **Instagram use case alongside Page + Threads:** not documented whether one app can hold all
   three. Check on a throwaway app before creating the real one (use cases can't be removed).
2. **Image source for Instagram/Threads:** will reviewers accept an unpublished Page photo's address
   as the image source? And what about a Threads-only client with no Page? The alternative is asking
   the person for a public image URL (or hosting images ourselves, which breaks "no server holds
   user data"). Test, and describe it plainly in the `pages_manage_posts` justification.
3. **Development mode and client-owned Pages:** does an agency's own app in development mode reach a
   Page owned by the client's business when the agency person has a Page role (or business portfolio
   access) but the client has no role on the app? This decides how well the current "own app" path
   works and whether `business_management` is needed.
4. **Threads redirect rules:** does the Threads use case accept the same https callback pages (path
   rules, exact matching, `state` handling), and does the callback page pass Threads' `code`
   correctly (some Meta sign-ins append `#_` to the returned code; whether Threads does is
   **unverified**)?
5. **Threads uninstall and delete callbacks:** are they required by the Threads use case, and is a
   data deletion instructions URL accepted there instead?
6. **Name reviewers see:** the app is "Ringkeeper" to Meta, but the installer, window title and
   tray say "Ringkeeper Connect". Is that mismatch a review risk? Options: a reviewer note explaining
   it is one of the Ringkeeper apps, or a review build titled "Ringkeeper".
7. **Reviewers and the AI app:** reviewers need Claude Desktop and a Claude account to try the tools.
   Consider a simple "Try it" screen in the Social connection (list accounts, draft, preview,
   publish, delete) that works without an AI app, just for review and support.
8. **Category and toggles:** the exact category name and Facebook Login for Business toggles (Client
   OAuth login, Web OAuth login, "Require App Secret") must be read from the dashboard.
9. **Privacy policy page:** extend `/ringkeeper/privacy` or create a combined page; who's named as
   publisher (General Informatics LLC vs Alexey Yushkin) on both existing policies.
10. **Instagram insights metric names** for v27.0 must be checked before writing `get_insights` for
    Instagram.
