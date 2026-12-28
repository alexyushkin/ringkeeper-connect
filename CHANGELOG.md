# Changelog

What's new in each version of Ringkeeper Connect, in plain words. A release's page on GitHub
shows its section under "What's new". Versions before 0.2.0-beta.16 are described on their
[release pages](https://github.com/alexyushkin/ringkeeper-connect/releases).

## Unreleased

- **Email (IMAP) can send, if you allow it.** Tick the new **Allow sending** box when you add a
  mailbox, or with Edit on one you already have. The AI can then send new emails, replies and
  saved drafts by itself, without you opening Drafts. It's off until you tick it, so the mailboxes
  you have now still can't send.
  - A sent email goes out right away and can't be taken back. A copy goes in Sent.
  - The outgoing mail server is found automatically, and uses the same address and app password.
    Test connection checks it too, without sending anything. Private Email: turn on SMTP under
    Settings > Connect third-party apps in its webmail.
  - If any address is refused, it goes to no one. If the connection breaks at the last moment, the
    AI is told it may have gone out, so that it doesn't send it twice.
  - A client set to "Look only" still can't send.
- **New: ClickUp** (Beta). Sign in with the client's ClickUp account to work with its tasks, docs,
  comments, chat and time tracking. ClickUp's free plan allows 100 actions a day.

## 0.2.31

- **Sign in shows for more tools added by web address.** Some services answer the first question
  about their sign-in with a web page, and Ringkeeper Connect stopped looking there. It now tries
  the other usual places too, both when you sign in and when it renews a sign-in later. It also
  signs in to services that recognize an app by its web page instead of letting it register.
- **A short outage no longer hides Sign in.** If a service can't be checked just now, Ringkeeper
  Connect says so and looks again by itself, without a restart.
- **The service gave me a client ID.** Some services only let in apps they already know. If one
  gives you a client ID, fill it in under this new section, in "Something else" or with Edit on
  the tool, and sign in. The return address to give the service is there, with a Copy button.
  The client secret, if there is one, is kept encrypted, is never shown again, and isn't copied
  to another client.
- **Honest messages.** A tool with no key no longer says "didn't accept the key". It says that it
  needs a sign-in, that it only lets in apps it already knows, or that its sign-in couldn't be
  checked just now, and what to do.
- Saving a tool with Edit (a new name, say) no longer drops its sign-in.
- A new sign-in now needs the service's details to be its own and to include today's usual
  protection. If they don't, Ringkeeper Connect says so instead of signing in.

## 0.2.30

- When an AI app searches a client's tools, the list now also says whether each action only looks
  something up or changes something, so apps such as Ringkeeper Agents can ask you less often.
  What is allowed, asked about or blocked stays the same.

## 0.2.29

- **Never run these** shows "Untick all" only when something is ticked.

## 0.2.28

- **Never run these.** "More… > Never run these" on a tool lists actions that never run: not in
  any of the four settings for what the AI may do, not with an approval on your Ringkeeper
  Board, and not however a chat asks. Tick the tool's actions, or type patterns with one *
  (delete_* or *_drop). On a production tool, actions that look like they delete, drop, destroy,
  purge, truncate or remove are listed first; none is ticked until you tick it. A blocked call
  tells the chat plainly that nothing ran, and "What AI apps did" shows "Not run: on the never
  list". Nothing is started, asked or sent for it.
- **Your settings can't be changed behind your back.** Ringkeeper Connect keeps an encrypted
  copy of what the AI may do for each client and of each tool's environment and never list. If
  another program edits Ringkeeper Connect's files to change them, your setting is put back and
  the tool shows under Needs attention. A tool added to those files by something else stays off
  until you turn it on.
- The released app no longer has the hidden addresses the test scripts use to switch clients,
  change options or quit.

## 0.2.27

- **Corrected advice about Google's limits.** 0.2.26 suggested giving busy clients a Google app
  of their own to get more of Google's daily allowance. Google's terms don't allow working around
  its limits that way, so Ringkeeper Connect no longer suggests it. When a Google app's
  allowance runs short, turn on Google's paid tier for that app; past the number of accounts an
  unverified app can sign in, apply for Google's verification. A client can still have a Google
  app of their own for their own reasons: their admin only trusts their own app, they want their
  name on the sign-in, or their data should stay in their own project. Help's page is now "Your
  Google app, or your client's", and the warning at 80% points to Google's paid tier.

## 0.2.26

- **Google's own tools for Gmail, Drive, Calendar, Docs, Sheets, Slides, Chat and Tasks.** From
  February 1, 2027 Google requires AI tools to use them. Add a tool lists them by name, marked
  "Google's own tools". They sign in through a Google app of your own made for AI tools: create
  its client with "Use this client for an AI-powered agent" ticked (Your own apps has the steps
  and a tick box to mark the app). Google's tools are passed through unchanged, and Google's
  question before anything is sent, shared or deleted shows in Ringkeeper Connect's window.
- **Switch to Google's official connection.** A Google account added before shows this button.
  It adds Google's own tools to the same client with what the AI may do now, keeps Search
  Console, Analytics, YouTube and Google Ads where they are, and signs in once more. The old
  Gmail, Drive, Calendar, Sheets and Docs tools keep working until January 31, 2027 on this
  computer; a new install starts with Google's own tools only.
- **Google's daily allowance on each tool.** Google allows each Google app 5,000 requests a day
  per product. The tool shows today's count and warns at 80%. When Google refuses for its
  limits, the AI is told which limit and when it resets, so it waits instead of retrying. Help
  has "One Google app per client" for agencies with busy clients.
- **Nothing kept past 30 days.** The app's log now keeps 30 days at most, trimmed at start and
  once a day. Your Ringkeeper Board hears only that a Google tool failed, never Google's own
  wording, which can quote a message or a file.

## 0.2.25

- **Only what you approve on your Ringkeeper Board.** A fourth choice for what the AI may do
  for a client: anything that isn't just looking runs only after you approve it on your own
  Ringkeeper Board. Add your board's address and check key under Ringkeeper Board in the
  sidebar. Approve one exact call, or an action on a connection until you revoke it; a chat
  saying you approved never counts. If the board can't be reached, nothing runs.
- **Mark a connection as staging or dev.** In a connection's More menu. Your board is told, so
  an approval for staging never lets a production change through.

## 0.2.24

- **Fewer "Couldn't reach" messages.** A tool on the web (Netlify, Notion and others) that
  doesn't answer for a moment, for example while many tools start at once, is tried again
  twice before it's shown as not working. After that, Ringkeeper Connect keeps trying every
  half minute, so the message clears by itself once the network is back.

## 0.2.23

- **A simpler icon.** The keys are gone: the icon is now the ring with the cloud and plug
  inside, its cord running down to the ring, so it stays clear at small sizes (the taskbar,
  the tray and the Mac menu bar). The window's logo matches. Windows may show the old icon for
  a little while after updating, until it refreshes its icon cache.

## 0.2.22

- **Slow tools get time to start.** Some tools download a lot the first time they start
  (Twilio, ElevenLabs and Namecheap can take close to 2 minutes). Ringkeeper Connect used to
  give up after 1 minute and show the tool as not working until it was tried again; it now
  waits up to 5 minutes. If one is still too slow, it says it took too long to start and tries
  again the next time it's needed.

## 0.2.21

- **Email (IMAP) reads mail and drafts replies.** The AI can now list a mailbox's folders, list
  and search messages, and read one: who it's from and to, the subject and date, its text (made
  plain from HTML when needed, with quoted earlier mail marked) and the names and sizes of its
  attachments, which are never opened. Reading never marks a message as read. It can also draft a
  reply: it fills in who it goes to (everyone, with reply all, except you), "Re:" once, the
  earlier message quoted below, and keeps it in the same conversation in your mail app. Replies
  are saved in Drafts for you to review and send; it still can't send email, and nothing outside
  Drafts is ever changed. On a client set to Look only, it can read but not save drafts.
- **Fixed:** the Email (IMAP) card refused some email addresses (any with an "s" before the @).

## 0.2.20

- **Work on several clients at once.** The AI can now name the client an action is for, and it
  runs with that client's tools and keys without switching, so a scheduled task can work on one
  client while your chat is on another. The result says when it ran for a client that isn't the
  active one, and "What AI apps did" shows it under the right client. Each client's own "What
  the AI may do" and chosen actions apply, whichever client is active. Actions that don't name a
  client still run for the active client. Turn "AI apps may use this client without switching"
  off on a client's page to keep the old behaviour for that client.
- **Calls wait for a tool to start.** When a tool isn't running yet, a call now waits for it
  (up to about 50 seconds, or 3 minutes in Claude Code) instead of saying the tool doesn't exist.
  A first start that downloads the tool and takes longer says so, and the AI tries again.
- **New: Email (IMAP).** Saves email drafts into a mailbox's Drafts folder for you to
  review and send yourself, from this computer, so it reaches mail servers the cloud can't. It
  can't send email. "Private Email (Namecheap)" fills in the server for you; Test connection
  signs in and shows which folder drafts go to. Deleting a draft asks you first.

## 0.2.19

- **The new logo in the window too.** The top of the Ringkeeper Connect window now shows its own
  logo (the key ring with a cloud and a plug) instead of Ringkeeper's, to match the icon from
  0.2.18.

## 0.2.18

- **A new icon of its own.** Ringkeeper Connect now has its own icon: the key ring with a cloud
  and a plug, so it's easy to tell apart from Ringkeeper in the taskbar, the tray and the Mac menu
  bar. Windows may show the old icon for a little while after updating, until it refreshes its
  icon cache.

## 0.2.17

- **New: Social (Beta).** One tool for a client's Facebook Pages, the Instagram business accounts
  linked to them, Threads and Bluesky. The AI can read posts, comments and results, reply to and
  hide comments, and draft posts. Nothing is posted until you've seen the draft and clicked Allow,
  and deleting a post asks you first, naming the Page and quoting the post. Facebook, Instagram
  and Threads sign in through a Meta app of your own ("Your own apps" has the steps); Bluesky
  uses an app password. It's under the new "Social media" group in "Add a tool", with Buffer,
  Hootsuite and Metricool.
- **Clearer question before something is deleted.** For any tool, what the AI sent is now shown
  as plain lines instead of raw text.
- **"What may the AI do?" is easier to read.** Each choice's note now sits under it instead of
  squeezed beside it.

## 0.2.16

- **Google and Microsoft always sign in through an app of your own.** Ringkeeper Connect won't
  have a Google or Microsoft app of its own, so your clients' mail and files only go through an
  app you control. "Your own apps" has the updated steps: it's free and takes about 10 minutes.
- **Google accounts in a company Workspace stay signed in.** The steps now show how to set your
  Google app to Internal, so those accounts aren't signed out every 7 days. Personal Gmail
  accounts still are, and sign in again.

## 0.2.15

- **Namecheap is no longer Beta.** It has now been tried with a real Namecheap account, so its
  tile sits with the other tried tools in "Add a tool". It's still made by the community, and
  its tile still says so.

## 0.2.14

- **Updating shows its progress and opens the app again.** Installing an update takes a minute
  or two on Windows, and until now nothing was on screen meanwhile, so it looked as if Ringkeeper
  Connect had closed for good. Now "Restart" shows the installer's progress and opens Ringkeeper
  Connect again when it's done. This works from the next update after this one: this update
  still installs the old, silent way.
- **"Restart to update" next to the version.** When an update is ready, it's in the sidebar
  beside "Check for updates", so a long list of clients doesn't have to be scrolled up to the
  banner.

## 0.2.13

- **Namecheap.** "Add a tool" has Namecheap under Websites: the AI can see the client's domains
  and change their DNS records, nameservers, email forwarding and domain lock. Namecheap has no
  connection of its own, so this one is made by the community, and its tile says so. It can't
  buy, renew or transfer anything. Namecheap turns on API access only for accounts with 20
  domains, a $50 balance or $50 spent in the last 2 years, and it only answers a computer whose
  internet address is on the account's allowed list. A Namecheap tool found in your AI apps is
  now recognised when you bring it in.

## 0.2.12

- **Send to Ringkeeper.** If you also use Ringkeeper, the full app, "Send to Ringkeeper" in the
  sidebar hands it every client, with their tools and keys, and the tools for every client. No
  file and no password: it's locked so only the Ringkeeper on this computer can open it, and
  Ringkeeper asks before bringing anything in. Nothing here changes. Sign-ins don't move: sign
  in to those again in Ringkeeper.

## 0.2.11

- **Bring helpers in straight to "For every client".** When bringing in tools your AI apps
  already use, each one can go to "For every client" instead of the client: it's suggested for
  browser helpers like Playwright, and you choose. A connection found in an AI app later can go
  there too.

## 0.2.10

- **Tried tools first.** In "Add a tool", each group lists the tools already tried with a real
  account first, and the ones marked Beta after them, so the surest choice is the first you see.

## 0.2.9

- **HubSpot and Asana.** Both sign in through an app of your own, made in their developer
  consoles in a few minutes ("Your own apps" has the steps). One app works for all your clients.
- **Vercel**, with the newer sign-in method: Ringkeeper Connect's app ID is a page on yushkin.us,
  so there's nothing to set up. Tools that move to this method later work the same way.
- 81 tools in Add a tool.

## 0.2.8

- **Details for support.** A tool that isn't working has "Details for support…" under its
  problem (and every tool has it in its More menu). It shows the version, how the tool connects,
  its status and its last log lines, with keys, sign-ins and your client's name taken out. Copy
  it, or open an email to the developer that you read and choose to send.
- **A warning before a sign-in runs out.** Where a service sets an end to a sign-in (some do,
  after weeks or months), the tool says so a week ahead and shows under "Needs attention", so you
  can sign in again before it stops working.
- **"Try it" after setup.** The last setup screen gives a sentence to paste into your AI app
  ("Which tools do I have for Acme in Ringkeeper Connect?"), so you can see it working.

## 0.2.7

- **"Did it work?" after the first sign-in to a tool.** Once you've tried it, one click on
  "Worked" or "Had a problem" opens an email with the tool's name, its status and the version,
  for you to read and send if you want to. Nothing is sent by itself, and your client's name and
  keys aren't in it. "No thanks" stops asking about that tool. Your answers help confirm the tools
  still marked Beta.

## 0.2.6

- **Move to another computer.** "Move to another computer" in the sidebar saves every client,
  with its tools, keys and sign-ins, into one file locked with a password you choose. On the new
  computer, bring it in from the same place (or from the first screen) and tick the clients you
  want. Nothing already there is changed. Without the password the file can't be opened, and
  nobody can recover a forgotten one.
- **Pin, recent and archive.** "More…" on a client pins it to the top of the list, or archives a
  client you've finished with: it's kept with its tools and keys, but out of the list and out of
  your AI apps' reach until you bring it back. Once the list is long, "Recent" shows the clients
  you used last. The list is now in A to Z order.
- **New client like this one.** "More… > New client like this…", or "Start with" when adding a
  client, copies another client's tools and what the AI may do. Keys and sign-ins aren't copied,
  and each tool waits until you've checked its settings and saved it, so nothing of the other
  client's is used by mistake.
- **Needs attention.** One list, at the top of the sidebar, of every tool in any client that
  needs a key, a sign-in or a check, or isn't working, so it's fixed before a client call.

## 0.2.5

- **Choose which actions the AI gets from each tool.** "More… > Choose actions" on a tool: all of
  them, only the ones that read, or a few you tick. Some tools bring hundreds of actions (Twilio
  has over 200); fewer make the AI quicker and better at picking. An action left out isn't shown
  to the AI and isn't run.
- **Turn a tool off without removing it.** "More… > Turn off" keeps it with its keys and sign-in,
  but AI apps don't get it until you click Turn on.
- **Tools for every client.** "For every client", at the top of the client list, holds tools that
  aren't a client's, like a browser helper or web search. Set them up once and every client gets
  them, whichever one is active. "More… > Use for every client" moves a tool there from a client,
  keys included, and offers to remove the same tool from your other clients. What each client
  allows ("What the AI may do") applies to these tools too.

## 0.2.4

- **Choose what the AI may do for each client.** On a client's page:
  - **Ask me before it deletes anything** (the default): before a tool deletes or removes
    something for that client, Ringkeeper Connect shows what the AI wants to run and waits for your
    OK, whichever AI app asked.
  - **Work freely:** everything is left to your AI app's own permission setting.
  - **Look only:** the AI can read but can't change, send or delete anything for that client.

  Ordinary changes aren't asked about: your AI app already has its own setting for that.
- **See what AI apps did for each client.** "What AI apps did" on a client's page lists the last 200
  actions: which tool, whether it looked, changed or deleted, which AI app asked and how it ended,
  including actions that weren't run. It never shows what was sent or what came back.
- **Switch client from anywhere** with Ctrl+Alt+Shift+K (Cmd+Option+Shift+K on a Mac), which opens
  the list of clients. It can be turned off in the sidebar.

## 0.2.3

- **12 more tools in Add a tool (78 in all):**
  - Social: **Hootsuite** and **Metricool**. Both can schedule and publish posts.
  - Outreach: **Instantly**, **lemlist** and **Hunter**. They can start campaigns that send real
    email, and finding or checking addresses uses the account's credits.
  - Marketing data: **Similarweb** (paid plan, uses data credits) and **DataForSEO** (every lookup
    is paid for from the account's balance).
  - Customer messaging: **Customer.io**. An admin of the account turns it on first, and it starts
    with drafts only.
  - Meetings and tasks: **Granola**, **Otter** (read only) and **Todoist**.
  - Voice: **Vapi**. It can place real, billed phone calls.

  Each tile says before you sign in what the AI can send, publish, call or spend. Instantly,
  lemlist, Hunter, Metricool and DataForSEO also take a pasted key. All 12 are marked Beta until
  tried with a real account.

## 0.2.2

- **12 more tools in Add a tool (66 in all),** each signing in with the service's own server:
  - SEO: **Ahrefs** (Lite plan or higher) and **Semrush**. Lookups use the account's API units.
  - Ads: **TikTok Ads**. It's TikTok's own server and can create campaigns and change budgets, not
    only report, so ask the AI to show you a change before it makes it.
  - Email marketing: **Brevo**, **Kit (ConvertKit)** and **MailerLite**.
  - Social: **Buffer**.
  - Support: **Intercom**, for workspaces hosted in the US or Europe.
  - Forms: **Typeform**, **Jotform** and **Tally**.
  - Meetings: **Fireflies**.

  Semrush, Brevo and Fireflies also take a pasted key. All 12 are marked Beta until tried with a
  real account.

## 0.2.1

- **Codex's own helpers are left in Codex.** Codex adds helpers to its settings for its browser and
  screen control (node_repl, cua_repl, computer-use). They aren't a client's tool, they only work
  inside Codex, and they move every time Codex updates, so one brought into a client stopped working
  at the next update. Ringkeeper Connect no longer offers them, never moves them out of Codex and
  doesn't ask about them. If you brought one in earlier, remove it from the client: Codex keeps its
  own copy.
- **A clearer message when a program has moved.** A tool whose program is no longer where it was now
  says so, and that an update of the app it came with may have moved it, where it used to say it
  "stopped right after starting".

## 0.2.0

The first normal release since 0.1.1. Everything the 0.2.0 test versions added:

- **Ask your AI app about Ringkeeper Connect.** Claude, Cursor and the others can now answer "How do I
  add Globex's Airtable?" or "Why isn't Acme's n8n working?" from a built-in guide and from what's
  set up on this computer: your clients, their tools and whether each works. They never see your
  keys, and changes are still made by you in the Ringkeeper Connect window.
- **More AI apps:** VS Code (and Copilot CLI), Kiro, Antigravity and Codex join Claude Desktop,
  Cursor and Claude Code. Setup also brings in connections from Windsurf, Gemini CLI and other apps
  without changing them.
- **54 tools in Add a tool,** in groups with a search box: n8n, Airtable and Notion, Stripe and
  PayPal, GoHighLevel, Pipedrive and Close, accounting, website builders, Basecamp and more. Sign-in is offered wherever the
  service allows it, so there's no key to make. Tools not yet tried with a real account are marked
  Beta.
- **A client's Google account and Microsoft 365, built in:** Gmail, Calendar, Drive, Docs, Sheets,
  Search Console, Analytics, YouTube and Google Ads; Outlook mail and calendar, OneDrive and
  SharePoint. You tick what the AI may do (read mail but not send it, for example) and can change it
  later with Edit. Sign in through Ringkeeper Connect, or through your own Google or Microsoft app
  when a client's admin requires it.
- **Meta Ads:** reports on campaigns, ad sets and ads, with an access token or Sign in with Meta.
  Pausing is asked for in a window first and only runs if you click Allow.
- **Easier setup:** a client comes first, with search and select all, Connected shown per client,
  a searchable client list, and a "How it works" page. Restore names the apps it changes and what it
  keeps.
- **Steadier:** updates don't interrupt your AI apps, an AI app that drops Ringkeeper Connect gets it
  back, and saving works when Windows briefly locks a file.
- **Check for updates** next to the version, with what it's doing; a failed check tries again in 15
  minutes.

## 0.2.0-beta.19

- **Basecamp** in Add a tool, under Work and projects. Sign in as someone in the client's Basecamp
  and choose read-only or full access; it then works with their projects, to-dos, messages, card
  tables, docs and schedules, and only what that person can see and do. One sign-in covers one
  Basecamp account.
- **Basecamp connections already in an AI app** are recognised during setup, like the other tools.

## 0.2.0-beta.18

- **Check for updates in the window,** next to the version at the bottom of the sidebar, with what
  it's doing: checking, up to date, downloading, or ready. Checking from the tray says how it went
  too.
- **A failed check tries again in 15 minutes** instead of waiting 6 hours (it still checks every
  6 hours otherwise). The usual cause was a new version still being published.

## 0.2.0-beta.17

- **Sign in with Meta works with an ordinary Meta app.** It now runs the same built-in Meta Ads
  tools as an access token, and asks only for what a Marketing API app has: no more "Invalid
  Scopes". Pausing still asks you first, every time.
- **Clearer steps for your own Meta app,** including the App Domains setting Meta needs (without
  it, Meta says "Can't load URL").
- A Meta Ads tool brought in from an AI app becomes the built-in one when you sign in.

## 0.2.0-beta.16

- **Meta Ads with an access token.** Add a tool > Meta Ads > **Use an access token**
  (recommended): paste a token you already have, with no Meta app and no sign-in. A System User
  token from Meta Business Settings is best, because it doesn't run out. The AI can read ad
  accounts, campaigns, ad sets, ads and reports (date ranges, breakdowns by age, platform and
  more, per day, week or month). If you tick it, it can also pause campaigns, ad sets and ads,
  and Ringkeeper Connect asks you first, every time, in an Allow / Don't allow window. It can't
  create ads or change budgets.
- **Test connection** for the token: "Works: 3 ad accounts", or what to fix. A token Meta turns
  away isn't added.
- **A week's warning** before a personal Meta token runs out, on the tool's card. Edit takes a
  new token.
- **Google Ads in the Google account.** Two new tick boxes: **Google Ads: reports** (any report,
  with every page of it, and ad accounts under a manager account) and **Google Ads: pause
  campaigns** (asks you first, every time). If Google hasn't approved the Google app for live ad
  accounts yet, it says so and how to apply.
- **Ticking something new on a Google account** (Edit) signs in once more for just that, and
  Google keeps what you'd already allowed.
