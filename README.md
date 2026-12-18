<p align="center">
  <img src="apps/desktop/build/icon.png" width="96" height="96" alt="Ringkeeper Connect">
</p>

# Ringkeeper Connect

**Connect each client's tools once, and never switch again, even across 100 clients.**

If you run an agency, every client has their own n8n, Airtable, Notion or Stripe. Normally that means editing your AI apps' settings and swapping keys whenever you move from one client to the next. With Ringkeeper Connect you add each client's tools once. Claude Desktop, Cursor and Claude Code then see a single connection, Ringkeeper Connect, which always points at the client you're working on.

- **Pick the client, not the settings.** Switch clients from the tray or the menu bar, or just ask the AI ("work on Globex now").
- **The right account, every time.** Every action the AI takes is labelled with the client it ran against. Ringkeeper refuses anything aimed at a different client than the one you're working on.
- **No terminal, ever.** Everything happens in the app. Ringkeeper ships with everything it needs to run, so you don't install Node, Python or Docker.
- **Your keys stay yours.** Keys and sign-ins are stored encrypted by your computer's own secure storage, and never shown again.
- **Nothing to lose.** Ringkeeper backs up your AI apps' settings before changing them. "Restore original settings" (or uninstalling) puts everything back.

## Install

1. Download the installer for your computer from the [latest release](https://github.com/alexyushkin/ringkeeper-connect/releases/latest):
   - **Windows:** `Ringkeeper-Connect-Setup-<version>.exe`
   - **Mac with Apple silicon (M1 and later):** `Ringkeeper-Connect-<version>-arm64.dmg`
   - **Mac with Intel:** `Ringkeeper-Connect-<version>-x64.dmg`
2. Open it. On Windows it installs and starts by itself. On a Mac, drag Ringkeeper Connect into Applications and open it.
3. Ringkeeper finds Claude Desktop, Cursor and Claude Code on your computer and shows the connections already set up in them. Choose which to bring in and click **Connect apps**.
4. Restart Claude Desktop (and Cursor, if it's open). That's it.

To add a client, click **Add client**, then **Add connection** and pick the service: n8n, Supabase, Airtable, Notion or Stripe. For most services you just sign in with the client's account. For the others, each key comes with a link to where to find it.

Ringkeeper Connect updates itself.

## Ready for Google's February 1, 2027 rules for AI tools

**What changes.** From February 1, 2027, Google requires AI tools to reach Gmail, Drive, Calendar, Docs, Sheets, Slides, Chat and Tasks through Google's own tools. Tools that call Google's older programming interfaces directly get only Google's smallest free allowance.

**What Ringkeeper Connect does.**
- **Google's own tools, unchanged.** It connects to Google's own tools and passes them through unchanged: Google's names, Google's descriptions, and Google's own question before anything is sent, shared or deleted, which shows in Ringkeeper Connect's window.
- **Today's count.** It counts each Google app's requests for the day and shows them on the tool, with a warning before Google's free daily allowance runs out.
- **Plain refusals.** When Google says no for its limits, the AI is told in plain words when to try again.
- **Nothing kept long.** Nothing from your clients' mail or files is kept: the app's own log keeps 30 days at most.

**What you do.**
1. Make a Google app for AI tools. Under **Your own apps**, add a Google app whose client was created with **"Use this client for an AI-powered agent"** ticked, and turn on the services the steps list. It's free.
2. Switch existing Google accounts. On each client's Google account, click **Switch to Google's official connection**. It keeps the client and what the AI may do, and signs in once more. Until January 31, 2027 the old Gmail, Drive, Calendar, Sheets and Docs tools keep working.
3. Plan for Google's daily allowance. Each Google app gets 5,000 requests a day per product, shared by every client that signs in through it. When that runs short, turn on Google's paid tier for that app; adding more apps to get more isn't allowed by Google's terms. A client can still have a Google app of their own for their own reasons: their admin only trusts their own app, they want their name on the sign-in, or their data should stay in their own Google Cloud project (Help: **Your Google app, or your client's**).

Search Console, Analytics, YouTube and Google Ads aren't part of Google's rules and work as before.

## Screenshots

| Your clients | Adding a client's tools |
| --- | --- |
| ![Clients](docs/images/clients.jpg) | ![Add a connection](docs/images/add-connection.jpg) |
| **Connecting your AI apps** | **Dark mode** |
| ![Setup](docs/images/setup.jpg) | ![Clients in dark mode](docs/images/clients-dark.jpg) |

## Need help setting it up for your clients?

Get in touch at <https://yushkin.us> or on [LinkedIn](https://www.linkedin.com/in/alexey-yushkin).

---

## How it works (for the curious)

- Ringkeeper Connect runs quietly in the tray (Windows) or menu bar (macOS). Each AI app gets one entry in its own settings that points at Ringkeeper. Behind it, Ringkeeper starts the active client's connections and passes the AI's requests through.
- AI apps that can refresh their tool list (Claude Code, Cursor) see the active client's tools directly. Claude Desktop, which loads its tools only at startup, gets four fixed tools: list clients, switch client, find a tool, run a tool.
- When it edits an AI app's settings, Ringkeeper changes only that app's list of connections. Every other setting stays exactly as it was, and each change is backed up first.
- Details and decisions are in [docs/SPEC.md](docs/SPEC.md) and the milestone write-ups in [docs/](docs/).

## Building from source

Requires Node 24 and pnpm (via `corepack enable`).

```bash
pnpm install
```

```bash
node scripts/fetch-runtimes.mjs
```

```bash
pnpm test
```

```bash
pnpm desktop
```

- `node scripts/fetch-runtimes.mjs` downloads the Node and uv builds the app ships with, and checks them against pinned checksums.
- `pnpm desktop` starts the app. While developing, set `RINGKEEPER_FAKE_HOME` and `RINGKEEPER_DATA_DIR` so you never touch your own AI apps' settings; see [spike/README.md](spike/README.md).
- `pnpm package:desktop` builds an installer. Releases are built by GitHub Actions when a `v*` tag is pushed. They're signed when the signing secrets are configured (see [`.github/workflows/release.yml`](.github/workflows/release.yml)), and unsigned otherwise.

## License

[MIT](LICENSE) © 2026 Alexey Yushkin
