# Ringkeeper: let each call name its client (built, not yet released)

Ringkeeper Connect lets a call name the client it's for, so a scheduled task can work on one
client while a chat works on another (0.2.20). This was the plan for the same thing in
Ringkeeper. It's now built there (services/passes.py `for_call`, migration 0046, the client's
"AI apps may use this client without switching" setting, docs/passes.md), with two changes
from the plan below: Ringkeeper has no archived clients, so only unknown ones are refused; and
a client with several projects is used through its default project, if it has one. Connect's
Email (IMAP) now comes over to Ringkeeper as a Mailbox set to Drafts only (also
when "Allow sending" is ticked in Connect: Ringkeeper has its own setting for that).

## How Ringkeeper works today

- There's no active client for the whole computer. AI apps reach Ringkeeper through **passes**:
  - a one-project pass is fixed to one project and can't switch;
  - an every-client pass lets the AI choose one **project** at a time with
    `ringkeeper_use_client`. The choice is held in memory by the bridge that AI app started
    (`src/ringkeeper/bridge.py`, `Choice` and `_Chosen`), sent to the gateway as the
    `x-ringkeeper-project` header, and lost when the app or Ringkeeper restarts.
- So the choice applies to every chat in one AI app. That's the same problem as Connect's: a
  6 a.m. scheduled task in Claude Desktop shares its bridge with every open Claude Desktop chat.
- Tools are named per service (`airtable_list_records`, `mcp_call_tool`), not through
  search/call tools like Connect's. A tool is listed before a project is chosen; each call then
  refuses with `CHOOSE_FIRST` (`services/passes.py`).
- There's no per-client "What the AI may do". Safety is on each connection (production writes
  are held for approval, `tool_rules`, `write_rules`) and each project link (`allowed_tools`,
  `preapproved_writes`). Send to Ringkeeper drops Connect's `guard` and `actions` on purpose
  (`docs/from-connect.md`).

## What to build

1. **A call may name its client or project.** On an every-client pass, every tool gets an
   optional `client` argument (a client's name with one project, or a project's name or
   title, as `bridge.pick()` matches today). The gateway reads it in `make_tool`
   (`gateway/app.py`), strips it before the adapter sees it, and resolves the project for that
   call only; the bridge's choice stays the default and isn't changed. A one-project pass
   refuses any other project, as `passes.verify` does for the header now.
2. **A per-client setting, "AI apps may use this client without switching"**, on by default:
   a new column on `clients` (migration 0046), shown on the client's page in the web app. When
   it's off, a call naming that client while another is chosen is refused, with words like
   Connect's.
3. **Safety follows the named project.** `services/calls.py authorize()` already takes the
   project from the `Caller`; building the `Caller` from the call's `client` means the
   project's links, `allowed_tools`, production holds and approvals are the named project's.
   Check `bound_instances` and `memory.py` use the same `Caller`.
4. **Activity.** `AuditEvent` already records the project per call. Add a flag (or a `reason`)
   when the project was named on the call while another was chosen, and show it in Activity.
5. **The result says so.** Start the result with "Ran for Globex; the chosen client is Acme."
   when they differ (the pass server's `about` result shape can stay as it is).
6. **Words.** `bridge.py` instructions (the `EVERY` text, the `ringkeeper_use_client` and
   `ringkeeper_list_clients` docstrings), `CHOOSE_FIRST` (a call can name a client instead of
   choosing first), `docs/passes.md` ("One pass for every client"), `help_index.json`, and
   `web/components/passes.tsx`.
7. **Send to Ringkeeper.** Connect now sends `switchFirst: true` on a client whose
   "use without switching" is off. `services/connect_handover.py plan()` reads it into the new
   column; leave it out to mean on. Update `docs/from-connect.md`, which says Connect's
   per-client rules don't come over: this one does. Test with
   `tests/test_connect_handover.py` (`payload()` fixture).
8. **Tests** (pytest): a call naming another project runs there and leaves the bridge's choice
   alone; an unknown, archived or switch-first client is refused and nothing runs; the named
   project's `allowed_tools` and production holds apply; Activity shows the flag; the
   handover carries the setting.

## Open questions

- Ringkeeper chooses projects, not clients. Should `client` accept only a client (and refuse
  a client with several projects, as `pick()` does), or a project too? The plan above takes
  both.
- Tool processes: Ringkeeper starts imported MCP servers per call and stops them after
  (`adapters/mcp.py`, `keep_alive=False`), so there's no process cap to add.
