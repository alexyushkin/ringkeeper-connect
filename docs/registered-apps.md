# Sign-in apps people register themselves (Google, Microsoft, Meta)

Ringkeeper Connect has no sign-in app of its own with Google, Microsoft or Meta, and never will for
Google's or Microsoft's mail and files (see "Google and Microsoft OAuth" in [SPEC.md](SPEC.md)).
Each agency makes its own app, free, and adds it under **Your own apps** in the sidebar. The steps
people follow are in the app itself (`apps/desktop/src/renderer/OwnApps.tsx`); this page is what
the code relies on. Never paste a client secret into a chat, an issue or the code.

## Google (Gmail, Drive, Calendar, Sheets, Docs, Search Console, Analytics, YouTube, Google Ads)

Ringkeeper Connect calls Google's regular APIs, as Ringkeeper does, so no preview program is needed.

- **The app:** a "Desktop app" client in the agency's own Google Cloud project. No redirect address
  is needed: a desktop client returns to the computer itself, on any port. The client ID ends in
  `.apps.googleusercontent.com`; the secret is kept encrypted with the other keys.
- **Audience:**
  - **Internal** for accounts in one company's Google Workspace, with the project made in that
    Workspace. No verification, and sign-ins don't run out after 7 days. Only that Workspace's
    accounts can sign in, so a client's Workspace accounts need a project in the client's
    Workspace.
  - **External, left in Testing** for personal Gmail accounts, each listed as a test user.
    Google signs these out every 7 days; renewing then fails with `invalid_grant`, and the tool
    asks the person to sign in again. Not published: publishing with Gmail or Drive access
    would need Google's verification and a yearly paid security assessment.
- **APIs to turn on** (APIs & Services > Library, or in Cloud Shell):

  ```
  gcloud services enable gmail.googleapis.com drive.googleapis.com calendar-json.googleapis.com sheets.googleapis.com docs.googleapis.com searchconsole.googleapis.com analyticsdata.googleapis.com analyticsadmin.googleapis.com youtube.googleapis.com youtubeanalytics.googleapis.com googleads.googleapis.com --project=YOUR_PROJECT_ID
  ```

- **Permissions** (Data access > "Manually add scopes"):

  ```
  openid
  https://www.googleapis.com/auth/userinfo.email
  https://www.googleapis.com/auth/gmail.readonly
  https://www.googleapis.com/auth/gmail.send
  https://www.googleapis.com/auth/gmail.compose
  https://www.googleapis.com/auth/gmail.modify
  https://www.googleapis.com/auth/drive.file
  https://www.googleapis.com/auth/drive.readonly
  https://www.googleapis.com/auth/calendar.events.readonly
  https://www.googleapis.com/auth/calendar.events
  https://www.googleapis.com/auth/spreadsheets.readonly
  https://www.googleapis.com/auth/spreadsheets
  https://www.googleapis.com/auth/documents.readonly
  https://www.googleapis.com/auth/documents
  https://www.googleapis.com/auth/webmasters.readonly
  https://www.googleapis.com/auth/analytics.readonly
  https://www.googleapis.com/auth/youtube.readonly
  https://www.googleapis.com/auth/youtube.upload
  https://www.googleapis.com/auth/youtube.force-ssl
  https://www.googleapis.com/auth/yt-analytics.readonly
  https://www.googleapis.com/auth/adwords
  ```

  Each sign-in asks only for what's ticked for that account, so most clients see a short list.
  Ticking something new later (Edit) signs in once more for just that, and Google keeps what was
  already allowed (`include_granted_scopes`).
- **Google Ads** (`adwords`, both "Google Ads: reports" and "Google Ads: pause campaigns") needs
  no developer token anymore: access belongs to the Cloud project. Until Google approves the
  project for live ad accounts, the tools say so. To apply: APIs & Services > Google Ads API (in
  that project) > apply for **Explorer** access. A client reached through a manager account needs
  the manager's ID, which the tools send as `login-customer-id`.

## Microsoft 365 (Outlook mail and calendar, OneDrive, SharePoint)

- **The app:** an app registration in the agency's own Entra directory (or a client's), as a
  **public client** with no secret (it runs on people's computers, where a secret couldn't be
  kept). Account types: any organisation's directory and personal Microsoft accounts, or one
  directory, whose ID is then pasted with the client ID.
- **Return address:** platform "Public client/native (mobile & desktop)",
  `http://127.0.0.1/callback` (Microsoft ignores the port for these, but the `/callback` path has
  to match). If the box refuses it, add `{ "url": "http://127.0.0.1/callback", "type":
  "InstalledClient" }` to `replyUrlsWithType` in the Manifest.
- **Permissions** (Microsoft Graph, Delegated): `openid`, `profile`, `email`, `offline_access`,
  `User.Read`, `Mail.Read`, `Mail.Send`, `Mail.ReadWrite`, `Calendars.Read`,
  `Calendars.ReadWrite`, `Files.Read.All`, `Files.ReadWrite.All`, `Sites.Read.All` (finding
  SharePoint sites). Each sign-in asks only for what's ticked for that account. Renewing repeats
  the permissions (`scopeOnRefresh`).
- **The check before saving:** a silent sign-in (nobody is signed in, nothing is created).
  Microsoft only sends the browser back when the app exists, takes that directory's accounts and
  has the `http://127.0.0.1/callback` address.
- A client's IT admin may have to approve the agency's app once before their accounts can sign in.

## Meta (Meta Ads, Social)

Meta Ads runs Ringkeeper Connect's own Meta Ads tools (packages/tools, Meta's Marketing API), with a
pasted access token or a sign-in. Meta's own ads server (`mcp.facebook.com/ads`) isn't used: it
lets in only the AI apps Meta approved (a System User token with every ads permission got 401, and a
Marketing API app can't even ask for its `ads_mcp_management`).

**Signing in** needs a Meta app, and Ringkeeper Connect has none of its own: a Meta app's sign-in
needs its **App secret**, which controls the whole app: shipped inside Ringkeeper Connect, anyone could
take it out. So, as in Ringkeeper, each agency makes its own Meta app (free, about 10 minutes) and
pastes its App ID and App secret under "Your own apps". The secret stays encrypted on that computer.
The app: use case **Create & manage ads with Marketing API**, with `business_management`,
`ads_read` and `ads_management`; `yushkin.us` under App Domains and a Website platform with Site
URL `https://yushkin.us/` (without them Meta says "Can't load URL"); the return page under Facebook
Login for Business > Valid OAuth Redirect URIs. The sign-in asks for `business_management` and
`ads_read`, plus `ads_management` when pausing is ticked. A Meta Ads tool brought in from an AI app
(Meta's ads server) becomes the built-in tools when you click Sign in.

Meta only takes https return addresses, so the sign-in comes back through
`https://yushkin.us/ringkeeper-connect/oauth/callback`, a static page (yushkin.us repo,
`public/ringkeeper-connect/oauth/callback/index.html`) that hands the code and state straight to
`http://127.0.0.1:<port>/callback` on the same computer. The port travels at the front of the state;
the page keeps nothing, and a code is no use without the app's secret and the sign-in's PKCE verifier.
Meta gives no refresh token: the first token is swapped for one lasting about 60 days.

**Social** (Facebook Pages, Instagram, Threads; Beta) signs in through the same own Meta app, with
the use cases **Manage everything on your Page**, **Manage messaging & content on Instagram** (API
setup with Facebook Login) and **Access the Threads API**. Threads shows its own Threads app ID and
secret: they're added to the same app under "Your own apps" (optional fields, the secret kept
encrypted like the App secret), and the same return page goes under the Threads use case's Redirect
Callback URLs. Social keeps the Page tokens (not the person's 60-day token), renews Threads itself,
and checks the Pages daily. The whole contract, permissions per tick box included, is in
[social-tools.md](social-tools.md); the plan for one shared, reviewed "Ringkeeper" app is in
[meta-app-review.md](meta-app-review.md).
