// Where a web connection has no key and its server supports signing in, offer
// "Sign in" instead of "needs a key": no key to make, nothing to copy or
// update elsewhere. Covers connections brought in from AI apps (whose own
// sign-in can't be copied), ones added by address, and older ones.
import { signInAnswer, type ClientStore, type ConnectionView, type Logger } from "@ringkeeper/gateway";

/** What asking an address came to. "unclear": it couldn't be asked just now. */
export type FinderAnswer = boolean | "unclear";

/** After an unclear answer, look again this much later; twice as long each time it stays unclear. */
const LOOK_AGAIN_MS = 60_000;
const LOOK_AGAIN_MOST_MS = 15 * 60_000;

/** Make a web connection with no key one that signs in. */
export function switchToSignIn(store: ClientStore, clientId: string, conn: Extract<ConnectionView, { kind: "remote" }>): void {
  store.updateConnection(clientId, conn.id, {
    kind: "remote",
    name: conn.name,
    url: conn.url,
    ...(conn.transport ? { transport: conn.transport } : {}),
    auth: "oauth",
    fields: [],
  });
}

export class SignInFinder {
  /** One look per address per run, once it gave a clear answer. */
  private readonly answers = new Map<string, Promise<FinderAnswer>>();
  private unclearRuns = 0;
  private timer?: NodeJS.Timeout;
  /** Apart from `timer`, so looking again in a while never puts off a look that's due now. */
  private laterTimer?: NodeJS.Timeout;
  private running?: Promise<number>;
  private again = false;
  private stopped = false;

  constructor(
    private readonly deps: {
      store: ClientStore;
      probe?: (url: string) => Promise<FinderAnswer>;
      lookAgainMs?: number;
      log?: Logger;
    },
  ) {}

  /** Look again shortly (after the connections changed). */
  schedule(delayMs = 500): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.run(), delayMs);
    this.timer.unref?.();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.laterTimer) clearTimeout(this.laterTimer);
  }

  private lookAgain(): void {
    if (this.stopped) return;
    if (this.laterTimer) clearTimeout(this.laterTimer);
    const wait = Math.min((this.deps.lookAgainMs ?? LOOK_AGAIN_MS) * 2 ** (this.unclearRuns - 1), LOOK_AGAIN_MOST_MS);
    this.laterTimer = setTimeout(() => void this.run(), wait);
    this.laterTimer.unref?.();
  }

  /** Switch every keyless web connection whose server supports sign-in. Returns how many were switched. */
  async run(): Promise<number> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = this.pass().finally(() => {
      this.running = undefined;
      if (this.again) {
        this.again = false;
        this.schedule(0);
      }
    });
    return this.running;
  }

  private keyless() {
    return this.deps.store
      .listAll()
      .flatMap((cl) => cl.connections.map((c) => ({ clientId: cl.id, conn: c })))
      .filter((x) => x.conn.kind === "remote" && !x.conn.auth && x.conn.fields.length === 0);
  }

  private async pass(): Promise<number> {
    const probe = this.deps.probe ?? (async (u: string): Promise<FinderAnswer> => {
      const answer = await signInAnswer(u);
      return answer === "unclear" ? answer : answer === "yes";
    });
    let switched = 0;
    let unclear = false;
    for (const { clientId, conn } of this.keyless()) {
      if (conn.kind !== "remote") continue;
      let answer = this.answers.get(conn.url);
      if (!answer) {
        answer = probe(conn.url).catch(() => "unclear" as const);
        this.answers.set(conn.url, answer);
      }
      const offers = await answer;
      if (offers === "unclear") {
        // A short outage isn't "no sign-in": forget the answer, and look again in a while.
        this.answers.delete(conn.url);
        unclear = true;
      }
      if (offers !== true) continue;
      // Still the same, keyless connection? (The user may have changed it meanwhile.)
      const now = this.keyless().find((x) => x.clientId === clientId && x.conn.id === conn.id);
      if (!now || now.conn.kind !== "remote" || now.conn.url !== conn.url) continue;
      try {
        switchToSignIn(this.deps.store, clientId, conn);
        switched++;
        this.deps.log?.({ ev: "sign_in_offered", client: clientId, conn: conn.id });
      } catch {
        // Removed or changed meanwhile: nothing to do.
      }
    }
    this.unclearRuns = unclear ? this.unclearRuns + 1 : 0;
    if (unclear) this.lookAgain();
    return switched;
  }
}
