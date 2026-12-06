# LinkedIn company pages: Community Management API application

Status: **plan, nothing applied for yet** (written 2026-12-06). Facts come from Microsoft's
LinkedIn docs, checked 2026-12-06:
[Community Management overview](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/community-management-overview),
[Community Management App Review](https://learn.microsoft.com/en-us/linkedin/marketing/community-management-app-review),
[Increasing access](https://learn.microsoft.com/en-us/linkedin/marketing/increasing-access).
Anything marked **(unverified)** must be checked before relying on it.

Related: [meta-app-review.md](meta-app-review.md) (same approach for Meta; the token-exchange
endpoint is shared), [social-later.md](social-later.md).

## 1. Purpose

Add **LinkedIn company pages** to the built-in Social connection (`packages/social`), with the same
tool contract as Facebook, Instagram and Threads, for both Ringkeeper Connect and Ringkeeper. As with
Meta, one LinkedIn app named neutrally **"Ringkeeper"**, owned by **General Informatics LLC**, serves
both products.

LinkedIn company page posting and comments need the **Community Management API**. Unlike Meta, there
is no useful "development mode with your own app" path for agencies: access is granted per app after
a business review, so the shared app is the only realistic route.

## 2. What LinkedIn requires (facts)

- Only **registered legal organizations**, for **commercial use**.
- The access request needs a **verified business email** (personal addresses such as Gmail fail),
  the **legal name**, **address**, **website** and **privacy policy**.
- A **super admin of the company's LinkedIn Page** must verify the app (associate it with the Page).
- Community Management must be requested on a **new developer app with no other API products** on
  it. Don't add "Sign In with LinkedIn" or "Share on LinkedIn" to that app first.
- **If rejected, you must create a new app** to apply again. Prepare carefully before submitting.
- **Development tier** (what you get first): 500 calls per app and 100 calls per member per 24
  hours; no `BATCH_GET`; no webhooks; the integration must be finished within **12 months**.
- **Standard tier**: a separate form, with **test credentials** and a **high-resolution screen
  recording per use case**.
- Permissions: `w_organization_social`, `r_organization_social`, `rw_organization_admin` (needs the
  member to hold the Page's **ADMINISTRATOR** role), `r_organization_followers`, `w_member_social`.
  `r_member_social` is **closed to new requests**.
- The API is **versioned** by month (`LinkedIn-Version: YYYYMM` header). Each version is supported
  for about a year; for example `202601` sunsets on 2027-01-15. Use a current version and plan a
  yearly bump.

## 3. Prerequisites for General Informatics LLC

- [ ] **LinkedIn Page for General Informatics LLC** (company page), with the legal name, website
      `https://yushkin.us` (or wherever General Informatics' site is), address and a logo.
- [ ] **A super admin** on that Page: Alexey's own LinkedIn profile.
- [ ] **A business email on the yushkin.us domain** (e.g. the address chosen for the Meta app). It
      must be verified on the developer account. Whether its domain must match the Page's website is
      **unverified**; keep them the same domain to be safe.
- [ ] **Privacy policy URL** covering LinkedIn data for both products. The same page as for Meta
      (`https://yushkin.us/ringkeeper/privacy`, placeholder to confirm) with a LinkedIn section. Name
      General Informatics LLC as publisher.
- [ ] **Legal name and address** exactly as registered (same as Meta Business Verification).
- [ ] **Token-exchange endpoint** extended with a `linkedin` provider (section 7).
- [ ] App logo (square; Ringkeeper mark, no "Connect").

## 4. Step-by-step application

1. Sign in at the LinkedIn Developer Portal (developer.linkedin.com) with Alexey's profile.
2. **Create app**: name `Ringkeeper`; LinkedIn Page: General Informatics LLC; privacy policy URL;
   logo; accept the API terms.
3. **Verify** the app: Settings > Verify > generate the verification link; the Page super admin opens
   it and approves. (The menu names are from memory, **check them**.)
4. Settings > Auth: add the redirect URLs (section 6).
5. Products tab: request **Community Management API**, and nothing else on this app.
6. Fill in the access request form: legal name, address, website, verified business email, privacy
   policy, and the use case text (section 5).
7. Wait for the decision. If approved, the app gets the **Development tier**.
8. Build and test the integration within 12 months, inside the Development limits.
9. Apply for the **Standard tier** with the separate form: test credentials, and a high-resolution
   screen recording per use case (script: same shape as Meta's, see section 8).
10. If anything is rejected: read the reason, fix it, and apply on a **new** app (the rejected app
    can't reapply).

## 5. Use case description (ready to paste)

> Ringkeeper is desktop software by General Informatics LLC for marketing agencies. Agencies use it
> to manage their clients' LinkedIn company pages from the AI assistant they already use, alongside
> the clients' other social accounts.
>
> A person at the agency who is an administrator of the client's LinkedIn Page signs in with
> LinkedIn. Ringkeeper then lists the Pages they administer, shows the Page's recent posts, their
> comments and basic statistics (impressions, clicks, reactions, comments, shares, followers), and
> lets the person reply to comments. When the person asks for a new post, the assistant drafts it
> (text, link, images) and Ringkeeper shows a preview; the post is published to the Page only after
> the person approves it. The person can also delete a post they published, after confirming.
> Ringkeeper never posts, replies or deletes on its own.
>
> Ringkeeper runs on the person's computer. Sign-in tokens are stored encrypted there; General
> Informatics runs only a small sign-in step that exchanges the authorization code and keeps
> nothing. No LinkedIn data is stored on our servers, sold, used for advertising or used to train AI
> models.

## 6. Redirect URIs

Add both to the app's Auth settings:

- `https://yushkin.us/ringkeeper-connect/oauth/callback` (Ringkeeper Connect)
- `https://yushkin.us/ringkeeper/oauth/callback` (Ringkeeper)

They're the static pages already used for Meta: they hand `code` and `state` to `127.0.0.1` on the
same computer. Check they pass LinkedIn's `error` / `error_description` parameters through too.
Whether LinkedIn would accept `http://127.0.0.1` redirects directly is **unverified**; the https pages
avoid the question.

## 7. Sign-in and tokens

- LinkedIn's 3-legged flow swaps the code for a token with the **client secret**, so as with Meta the
  secret can't ship in the desktop app: the General Informatics token-exchange endpoint
  ([meta-app-review.md](meta-app-review.md), section 12) gets a `linkedin` provider.
- Token lifetimes and refresh tokens (believed: access tokens about 60 days, refresh tokens for
  approved Marketing/Community Management apps about a year, refresh also needing the secret) are
  **unverified**. If refresh needs the secret, the endpoint must also handle refresh, still storing
  nothing.
- Whether LinkedIn's PKCE support would let a desktop app skip the secret is **unverified**.

## 8. Tools and permissions

Calls go to `https://api.linkedin.com/rest/` with `LinkedIn-Version: <current YYYYMM>` and
`X-Restli-Protocol-Version: 2.0.0`. Endpoint paths below are our reading of the docs; **check each
against the current version's reference** before building.

| Tool | LinkedIn behaviour | Permission(s) | Calls (indicative) |
| --- | --- | --- | --- |
| `list_accounts` | The company pages the person administers | `rw_organization_admin` | `GET /organizationAcls?q=roleAssignee&role=ADMINISTRATOR`, `GET /organizations/{id}` |
| `get_posts` | The Page's recent posts | `r_organization_social` | `GET /posts?q=author&author=urn:li:organization:{id}` |
| `get_post_comments` | Comments on a Page post | `r_organization_social` | `GET /socialActions/{post-urn}/comments` |
| `reply_to_comment` | Reply as the Page | `w_organization_social` | `POST /socialActions/{post-urn}/comments` with the parent comment |
| `hide_comment` | **No hide on LinkedIn as far as we know (unverified)**; the tool says so plainly instead of deleting someone's comment | (none) | (none) |
| `create_draft_post` | Draft + preview, kept on the computer; **no schedule time** (no native scheduling, unverified) | (none) | (none) |
| `publish_post` | Post as the Page after approval; images are uploaded directly, so no public image address is needed | `w_organization_social` | `POST /images?action=initializeUpload`, upload, `POST /posts` |
| `delete_post` | Delete a Page post after confirmation | `w_organization_social` | `DELETE /posts/{post-urn}` |
| `get_insights` | Page and post statistics, follower counts | `rw_organization_admin`, `r_organization_followers` (which call needs which: **check**) | `GET /organizationalEntityShareStatistics`, `GET /organizationalEntityFollowerStatistics`, follower count |

Not requested: `w_member_social` (posting as the person, not the Page), unless we later add personal
profiles. `r_member_social` is closed.

## 9. Tiers and what they mean for agencies

| | Development | Standard |
| --- | --- | --- |
| How to get it | Approval of the access request | Separate form, test credentials, screen recording per use case |
| Limits | 500 calls per app and 100 per member per 24 hours | Higher (check the numbers in the docs at the time) |
| Features | No `BATCH_GET`, no webhooks | Full |
| Time limit | Integration must be finished within 12 months | (none) |

What it means:

- **Development is for us, not agencies.** 500 calls a day for the whole app, shared by every user
  of both products, is a few busy agencies at most. Ship LinkedIn to everyone only on Standard.
- **100 calls per member per day:** an agency person checking comments on many client pages can run
  out. Cache Page lists for the session and fetch posts in pages of a sensible size.
- **No webhooks:** new comments are found only when the person asks (that's how the Social tools
  work anyway: no background polling).
- **No `BATCH_GET`:** looking up several posts or organizations is one call each; keep `get_posts`
  and `get_insights` lean.
- When a limit is hit, the error must be plain: "LinkedIn's daily limit for this account is used up.
  Try again tomorrow."

## 10. Checklist

- [ ] General Informatics LLC LinkedIn Page exists, with Alexey as super admin
- [ ] Business email on yushkin.us verified on the developer account
- [ ] Privacy policy covers LinkedIn, both products, the sign-in endpoint and the AI provider
- [ ] New developer app "Ringkeeper" created, associated with the General Informatics Page, verified by the super admin
- [ ] No other products on that app
- [ ] Both redirect URLs added
- [ ] Community Management API requested with the use case text
- [ ] Development tier granted (note the date: 12-month clock starts)
- [ ] Token-exchange endpoint supports `linkedin` (exchange, and refresh if it needs the secret)
- [ ] `packages/social` LinkedIn provider built against a current `LinkedIn-Version`
- [ ] Every tool tested inside the Development limits
- [ ] Standard tier form submitted with test credentials and a recording per use case
- [ ] Standard approved: LinkedIn enabled for everyone
- [ ] Calendar reminder to bump `LinkedIn-Version` before each version's sunset

## 11. Open questions

1. Does the verified business email's domain have to match the company Page's website?
2. Token lifetimes, refresh tokens, and whether refresh needs the client secret (decides how much the
   endpoint does).
3. Is there a way to hide (not delete) a comment on a company page post through the API?
4. Is there native post scheduling for organization posts through the API?
5. Which statistics endpoints need `rw_organization_admin` vs `r_organization_followers`, and which
   metrics are available in the current version.
6. Standard tier limits (the numbers), and how long Standard review takes.
7. What "test credentials" means for a desktop app with no account of its own: likely a LinkedIn test
   member with admin rights on a test Page. Confirm with the form.
8. Does applying under General Informatics with an app named "Ringkeeper" cause any mismatch
   questions (the Page is General Informatics, the product is Ringkeeper)? Say so clearly in the use
   case text, as above.
