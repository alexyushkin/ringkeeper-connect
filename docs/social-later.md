# Social: platforms for later

Status: notes, written 2026-12-06. The Social connection (`packages/social`) starts with Facebook
Pages, Instagram, Threads and Bluesky ([meta-app-review.md](meta-app-review.md)); LinkedIn company
pages are next ([linkedin-api-application.md](linkedin-api-application.md)). These are the others,
with what each would take. Anything marked **(unverified)** needs checking before work starts.

| Platform | Effort | Main blocker | Recommendation |
| --- | --- | --- | --- |
| Google Business Profile | Medium | Every agency must apply for API access on its own Google Cloud project | Later, as an option of the agency's own Google app |
| YouTube | Small (mostly done) | None new; tools already exist under the Google account connection | Don't rebuild in Social; point to the existing tools |
| TikTok | Medium to large | Audit needed before anything can be posted publicly | After LinkedIn, only if agencies ask |
| X | (none) | Paid API | Out of scope |

## Google Business Profile

Source: [GBP API prerequisites](https://developers.google.com/my-business/content/prereqs).

**What we'd need**

- Access is granted per Google Cloud project: apply through the GBP API contact form, choosing
  **"Application for Basic API Access"**, with the Cloud **project number**.
- The applicant needs a Business Profile that is **verified and active for 60+ days**, and a
  **business website**.
- Quota is **0 until approved**, then **300 requests per minute**.
- The sign-in goes through the **agency's own Google app**, never a Ringkeeper one: the repo rule is
  that Ringkeeper ships no Google OAuth client at all (see "Google and Microsoft OAuth" in
  [SPEC.md](SPEC.md), and [registered-apps.md](registered-apps.md)). The agency would add the
  `business.manage` scope (sensitivity class **unverified**) and the Business Profile APIs to the
  project they already use for Gmail, Drive and YouTube.
- Tools that would fit the Social contract: `list_accounts` (locations), `get_posts` /
  `create_draft_post` / `publish_post` / `delete_post` (local posts), `get_post_comments` /
  `reply_to_comment` (reviews and review replies), `get_insights` (Business Profile Performance
  API). Which API version still serves local posts is **unverified**.

**Effort:** medium. The API work is ordinary; the setup guide for agencies is the bigger part.

**Blockers:** each agency must apply on its own project and wait, and the 60-day verified profile
requirement applies to them, not us. Agencies that manage many clients' profiles through one
account are fine once approved; a brand-new agency may not qualify yet.

**Recommendation:** later. Add it as an optional part of the agency's own Google app, with the
application steps in "Your own apps", and say plainly that Google must approve their project first.
Don't promise it as a built-in.

## YouTube

Source: [quota and compliance audits](https://developers.google.com/youtube/v3/guides/quota_and_compliance_audits).

**What exists already:** the Google account connection has YouTube tools through the agency's own
Google app (`packages/tools/src/google/media.ts`): `youtube_channel`, `youtube_videos`,
`youtube_comments`, `youtube_report`, `upload_video`, `edit_video`, `set_video_privacy`,
`delete_video`, `reply_to_comment`, `delete_comment`. Scopes `youtube.readonly`, `youtube.upload`,
`youtube.force-ssl`, `yt-analytics.readonly` are already in the own-app list
([registered-apps.md](registered-apps.md)).

**Quota (since 2026-06-23):** separate buckets per project: **100 `search.list` calls a day**, **100
`videos.insert` (uploads) a day**, and **10,000 units a day** for everything else. More needs a
**compliance audit**. Because each agency uses its own project, the quota is per agency, which is
plenty for normal client work.

**Scopes:** `youtube.upload` and `youtube.force-ssl` are believed to be **sensitive, not restricted**
(**unverified**). It doesn't change the plan: there is still no Ringkeeper Google app.

**Effort:** small. At most, make Social's `list_accounts` mention that YouTube lives under the
client's Google account connection, so the AI app looks there.

**Blockers:** none new.

**Recommendation:** don't duplicate YouTube in Social. If agencies want one "social" view later,
have Social call the existing Google account tools rather than adding a second YouTube sign-in.

## TikTok (Content Posting API)

Source: [Content Posting API, get started](https://developers.tiktok.com/doc/content-posting-api-get-started).

**What we'd need**

- A TikTok developer app ("Ringkeeper", General Informatics LLC) with Login Kit and the Content
  Posting API. No repo rule forbids a Ringkeeper-owned TikTok app.
- **Unaudited clients** can only post **private** content, to **private** accounts. Public posting
  needs TikTok's **audit**.
- Rate limit: **6 requests per minute per user token**.
- **Photo posting is supported**, as well as video.
- `PULL_FROM_URL` (TikTok fetches the media) needs a **verified domain**; direct file upload doesn't,
  which suits local files.
- The token swap needs the app's client secret **(believed; verify)**, so the General Informatics
  token-exchange endpoint ([meta-app-review.md](meta-app-review.md), section 12) would get a
  `tiktok` provider.
- Whether TikTok lets a desktop app return through our https callback pages is **unverified**.

**Effort:** medium to large: a new provider, chunked video upload, publish status polling, plus the
audit (recordings, policy pages, likely the same privacy and data deletion pages).

**Blockers:** until audited, posts are private-only, which is useless to agencies. The audit is the
real gate.

**Recommendation:** after LinkedIn, and only if agencies ask for it. Not related to the existing
`tiktok_ads` catalog entry (TikTok's own ads server), which stays as it is.

## X (Twitter)

**Out of scope.** X's API is paid, and the product rule is no paid third-party services. Revisit only
if X brings back a usable free tier for posting.
