// "How it works": what Ringkeeper Connect does, what it changes on this
// computer, and what Restore and uninstalling do. Plain words only.
import { useEffect } from "react";
import type { HostView } from "../shared/api";
import { RESTORE_POINTS, appsToRestore, listOf } from "./restore-text";

export function Help(props: { hosts: HostView[]; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && props.onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [props]);
  const changed = appsToRestore(props.hosts);

  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div className="modal wide help" role="dialog" aria-modal="true" aria-label="How Ringkeeper Connect works">
        <h2>How Ringkeeper Connect works</h2>

        <details open>
          <summary>What it does</summary>
          <p>
            Your AI apps (Claude Desktop, Cursor, Claude Code and others) connect to Ringkeeper Connect once. Ringkeeper Connect holds each client's
            tools, like their n8n, Airtable or Notion. Every action the AI takes is for one client, with that client's own accounts, so one client's
            data never ends up in another's. The AI names the client; when it doesn't, the action is for the active client.
          </p>
        </details>

        <details>
          <summary>Clients and the active client</summary>
          <ul>
            <li>Each client has its own tools and its own keys or sign-ins.</li>
            <li>
              The active client is the default: an action that doesn't name a client is for it, in every chat. Switch in Ringkeeper Connect, or ask
              the AI to switch. Switching changes every chat, so the AI only switches when you ask.
            </li>
            <li>
              Several clients at once: the AI can name a client on an action, and it runs for that client without switching. A scheduled task can
              work on one client while your chat is on another. The result says when it ran for a client that isn't the active one.
            </li>
            <li>
              "AI apps may use this client without switching", on each client's page, is on by default. Turn it off for a client the AI should only
              use while it's active.
            </li>
            <li>
              "Ask AI apps to name the client on every action" (recommended) makes the AI say which client each action is for, so nothing runs for the
              active client by mistake.
            </li>
            <li>"Copy to…" puts a tool into another client too. Keys aren't copied: each client uses its own.</li>
            <li>
              "What the AI may do", on each client's page: by default you're asked before anything is deleted for that client. "Look only" keeps
              a client read-only. Everything else follows your AI app's own permission setting.
            </li>
            <li>
              With many clients: "More…" on a client pins it to the top, starts "New client like this…" with the same tools (you add the new
              client's keys, and check each tool before AI apps get it), or archives it to keep it out of the list. "Needs attention", at the top
              of the list, shows every tool that needs a key, a sign-in or a check, in any client.
            </li>
            <li>"What AI apps did", on each client's page, lists what was run for that client and how it ended, never what was sent.</li>
            <li>
              "For every client", at the top of the list, holds tools that aren't a client's, like a browser helper or web search. They're set up
              once and every client gets them. "More… &gt; Use for every client" on a client's tool moves it there, and tools brought in from your
              AI apps can go there straight away.
            </li>
          </ul>
        </details>

        <details>
          <summary>Adding tools</summary>
          <ul>
            <li>
              <strong>Add a tool</strong> on a client's page: pick the service, then sign in or paste a key. Sign-in is offered wherever the service
              allows it, so there's no key to make.
            </li>
            <li>
              <strong>Something else</strong> adds any tool by its web address. If it wants a sign-in, leave the keys empty: <strong>Sign in</strong>{" "}
              shows next to the tool once it's added, wherever the service allows it.
            </li>
            <li>
              "It only lets in apps it already knows" means the service has to add Ringkeeper Connect itself first, so there's no Sign in to click.
              Ask the service for a client ID. If it gives you one, open <strong>Edit</strong> on the tool, then{" "}
              <strong>The service gave me a client ID</strong>: fill it in (and the client secret, if you got one), give the service the return
              address shown there, save, and click Sign in. If it doesn't give out client IDs, the tool can't be used here.
            </li>
            <li>
              <strong>More… &gt; Choose actions</strong> on a tool picks which of its actions the AI gets: all, only the ones that read, or a few
              you choose. Some tools have hundreds; fewer make the AI quicker and better at picking. <strong>Turn off</strong> keeps a tool with
              its keys but stops offering it.
            </li>
            <li>
              <strong>More… &gt; Never run these</strong> on a tool lists actions that never run: not in any of the four settings for what the AI
              may do, not with an approval on your board, and not however a chat asks. Tick them, or type patterns with one * (delete_* blocks
              delete_record, not undelete_record). On a production tool, actions that look like they delete, drop, destroy, purge, truncate or
              remove are listed first as suggestions; none is ticked until you tick it. Only you can change the list, here; a change counts from
              the next thing an AI app asks for. "What AI apps did" shows a blocked action as "Not run: on the never list".
            </li>
            <li>
              Ringkeeper Connect keeps an encrypted copy of each client's setting for what the AI may do, and of each tool's environment and
              never list. If something on this computer changes them in Ringkeeper Connect's files, the copy wins: the change is put back and
              the tool shows under Needs attention. A tool added to those files by something else stays off until you turn it on.
            </li>
            <li>
              After the first sign-in to a tool, "Did it work?" asks how it went. Either answer opens an email you read and choose to send:
              nothing is sent by itself, and your client's name and keys aren't in it.
            </li>
            <li>
              <strong>Bring in connections from apps</strong> moves tools already set up in your AI apps into a client, keys included. Tools other AI
              apps use (Windsurf, Gemini CLI and others) are copied; those apps aren't changed. An AI app's own helpers, like the one Codex adds
              for its browser and screen control, are left where they are: they aren't a client's tool and only work inside that app.
            </li>
            <li>
              Connectors added in your Claude or ChatGPT account online, and Claude Desktop extensions, keep their sign-ins to themselves. Add those
              again in Ringkeeper Connect (for your own connectors, paste their address in the setup). It's once: after that, every AI app uses the
              same connection, and a key or sign-in is changed in one place.
            </li>
          </ul>
        </details>

        <details>
          <summary>Google's rules for AI tools (from February 1, 2027)</summary>
          <ul>
            <li>
              Google requires AI tools to reach Gmail, Drive, Calendar, Docs, Sheets, Slides, Chat and Tasks through Google's own tools. Add a tool
              lists them by name, marked "Google's own tools". Ringkeeper Connect passes them through unchanged, and shows Google's own question
              before anything is sent, shared or deleted. Search Console, Analytics, YouTube and Google Ads aren't part of this and work as before.
            </li>
            <li>
              They sign in through a Google app of yours made for AI tools: in Google Cloud, create its client with{" "}
              <strong>Use this client for an AI-powered agent</strong> ticked (an existing client can't be changed). <strong>Your own apps</strong>{" "}
              has the steps and a tick box to mark the app.
            </li>
            <li>
              <strong>Switch to Google's official connection</strong> on a Google account added before: it adds Google's own tools to the same
              client with what the AI may do now, keeps Search Console, Analytics, YouTube and Google Ads on the original (or removes it if nothing is
              left), and opens Google once to sign in. The old Gmail, Drive, Calendar, Sheets and Docs tools work until January 31, 2027.
            </li>
            <li>
              Nothing from your clients' mail or files is kept: the app's log keeps 30 days at most.
            </li>
          </ul>
        </details>

        <details>
          <summary>Your Google app, or your client's</summary>
          <ul>
            <li>
              Google's own tools (Gmail, Google Drive, Calendar, Docs, Sheets, Slides, Chat, Tasks) sign in through a Google app of yours made for AI
              tools. Google allows each app 5,000 requests a day for each product, shared by every client that signs in through it, and starts again at
              midnight Pacific time. A tool's card shows today's count and warns at 80%.
            </li>
            <li>
              When that isn't enough, turn on Google's paid tier for that app, in its Google Cloud project. Don't add more Google apps or projects to
              get more requests or more accounts: Google's terms don't allow working around its limits. An app that Google hasn't verified can sign in
              a limited number of accounts; past that, apply for Google's verification of the app.
            </li>
            <li>
              A client can have a Google app of their own for their own reasons: their Workspace admin only trusts their own app, they want their
              name on the sign-in, or their data should stay in their own Google Cloud project. Add it under <strong>Your own apps</strong> and pick it
              when you add that client's Google tools.
            </li>
            <li>
              A Google account added before Google's own tools came shows <strong>Switch to Google's official connection</strong>. It keeps the
              client and what the AI may do, and signs in once more. From February 1, 2027, Google requires it.
            </li>
          </ul>
        </details>

        <details>
          <summary>What it changes on this computer</summary>
          <ul>
            <li>
              <strong>Each AI app you connect:</strong> one entry, "ringkeeper-connect", is added to the app's own settings, and the tools you chose to
              bring in are moved out of them. Nothing else in those settings is touched. A backup is kept before every change.
              {changed.length > 0 && <> Changed so far: {listOf(changed)}.</>}
            </li>
            <li>
              <strong>Its own folder:</strong> your clients and their tools. Keys and sign-ins are stored encrypted with your computer account's own
              protection, never as plain text.
            </li>
            <li>
              <strong>A small helper program</strong> the AI apps start to reach Ringkeeper Connect. It's kept outside the install folder, so updates
              don't interrupt them.
            </li>
            <li>
              <strong>Starting with your computer</strong> (if "Start when I log in" is on), in the background, so AI apps can always reach your clients.
            </li>
          </ul>
        </details>

        <details>
          <summary>If an AI app drops Ringkeeper Connect</summary>
          <p>
            An AI app that was open while Ringkeeper Connect set it up may save its old settings later, without the Ringkeeper Connect entry. It's put
            back straight away. If that keeps happening, you'll be asked to quit the app completely and open it again; the entry is put back as soon as
            the app is closed.
          </p>
        </details>

        <details>
          <summary>Restore original settings</summary>
          <ul>
            {RESTORE_POINTS.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
          <p className="muted small">Restart the AI apps afterwards. You can connect them again later with "Connect" next to each app.</p>
        </details>

        <details>
          <summary>Moving to another computer</summary>
          <ul>
            <li>
              "Move to another computer" in the sidebar saves every client, with its tools, keys and sign-ins, to one file locked with a password you
              choose. On the new computer, bring it in from the same place. Nothing already there is changed.
            </li>
            <li>Without the password the file can't be opened, and nobody can recover a forgotten one. Delete the file once it's brought in.</li>
            <li>Connect your AI apps on the new computer with "Connect" next to each one.</li>
          </ul>
        </details>

        <details>
          <summary>Moving to Ringkeeper, the full app</summary>
          <ul>
            <li>
              "Send to Ringkeeper" in the sidebar hands Ringkeeper, on this computer, every client with its tools and keys, and the tools for every
              client. Ringkeeper shows what came on its Home and asks before bringing it in. Nothing here changes.
            </li>
            <li>There's no file and no password: it's locked so only that Ringkeeper can open it. Open Ringkeeper once first, so it's ready.</li>
            <li>Sign-ins (Google, Microsoft and others) don&apos;t move: sign in to those again in Ringkeeper.</li>
          </ul>
        </details>

        <details>
          <summary>Updates and uninstalling</summary>
          <ul>
            <li>Updates download by themselves and install the next time Ringkeeper Connect restarts. Your AI apps keep working through them.</li>
            <li>
              Uninstalling runs Restore first, so your AI apps go back to how they were. Your clients and keys stay on this computer, so reinstalling
              brings them back.
            </li>
          </ul>
        </details>

        <details>
          <summary>Something not working?</summary>
          <ul>
            <li>
              Ask your AI app. It can read this guide and see what's set up here (your clients, their tools and whether each works, never your
              keys), so "Why isn't Acme's n8n working?" or "How do I add Globex's Airtable?" gets a real answer.
            </li>
            <li>A tool marked "Not working" says why and how to fix it, right under its name.</li>
            <li>
              "Details for support…" on a tool shows what someone helping needs (its status and last log lines, without keys or your client's
              name), to copy, or to email to the developer for you to send.
            </li>
            <li>A sign-in that a service set to end shows a warning on the tool a week before, so you can sign in again in time.</li>
            <li>"Show me how to check" next to an AI app walks you through checking that it uses Ringkeeper Connect.</li>
            <li>Missing a service? Use "Request a tool" at the bottom of "Add a tool".</li>
          </ul>
        </details>

        <div className="modal-actions">
          <button className="primary" onClick={props.onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
