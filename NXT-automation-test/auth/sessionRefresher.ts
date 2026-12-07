import * as path from 'path';
import { listSessionFiles, readSessionFile, writeSessionFile } from './sessionFile';
import { computeSessionExpiry } from './sessionExpiry';
import {
  REFRESH_INTERVAL_MS,
  REFRESH_RETRY_MS,
  accessTokenRemainingMs,
  isRefreshable,
  refreshStoredState,
} from './tokenRefresh';

/**
 * Keeps every saved session on disk continuously fresh for the whole run.
 *
 * WHAT THIS FIXES. A run's auth used to be fast at the start and ruinous in the
 * middle, and the reason was structural rather than flaky: a session's tokens
 * aged, nothing renewed them, and the store's answer to an aged session was to
 * delete it. Every scenario that started after that point performed a full
 * credentials + email-MFA login of its own — 20-60s each, against the IMAP
 * mailbox that is this suite's most failure-prone dependency (measured
 * 2026-08-29: the connection dies after ~2 minutes of polling, and a single
 * session miss mid-run took out four consecutive scenarios).
 *
 * The app never needed that. `POST /api/auth/refresh-token` mints a new
 * 15-minute accessToken from a refreshToken that lives 12 hours, with no
 * credentials and no MFA (see auth/tokenRefresh.ts for the live probes). So this
 * refresher spends one cheap POST per session every 10 minutes and the suite
 * performs ONE login per role per run.
 *
 * WHY IT RUNS HERE, in the runner process, rather than as a fixture. Workers are
 * separate processes and there are up to six of them; a per-worker refresher
 * would multiply the writes to one shared file by the worker count and make
 * every tick a write race. configs/globalSetup.ts runs exactly once, in the
 * process that outlives every worker, which makes this a single writer.
 *
 * It is invisible to test execution. Nothing here touches a browser, a page or a
 * fixture — it is an HTTP POST and a file rename on a timer, in a different
 * process from the tests, so no scenario is ever paused, resumed, or made to
 * wait for it.
 */

const label = (file: string) => path.basename(file).replace(/\.session\.json$/, '');

/**
 * When this run began. Everything below is scoped against it — see inThisRun().
 */
const RUN_STARTED_AT = Date.now();

/**
 * Is this session one THIS RUN could actually restore?
 *
 * WHY THIS SCOPE EXISTS. `auth/` accumulates a session file per throwaway
 * account the suite has ever provisioned, and those accounts are single-use by
 * construction: the password-reset area alone creates ~15 per run (`pw…`), and
 * the MFA rate-limit, trusted-device and RBAC areas add their own (`rl…`,
 * `tab…`, `rbac…`). This app cannot delete a user, so the pile only grows —
 * measured on this machine 2026-09-08: 122 session files, of which 3 were role
 * sessions and essentially all the rest belonged to accounts no future scenario
 * will ever log in as again.
 *
 * Refreshing all of them cost 122 POSTs and, worse, 122 log lines EVERY TEN
 * MINUTES for the whole run — drowning the console output that a live run is
 * actually read for. The count was self-reinforcing: each run's throwaways
 * became the next run's noise.
 *
 * Scoping is safe rather than merely cheap, and that is the load-bearing part:
 * a file this skips is NOT left to rot. Every restore path — createRoleContext()
 * and createCustomUserContext() alike — calls ensureContextRunway() before a
 * scenario is allowed to start on the session, which refreshes a snapshot whose
 * accessToken is nearly dead. So the background pass is an OPTIMISATION that
 * saves that on-demand round trip for sessions in active use, never the thing
 * correctness rests on. The worst case for a skipped-then-reused session is one
 * extra POST at restore time.
 *
 * Two kinds qualify:
 *   - ROLE sessions (`userType`), which are shared by the whole suite and
 *     restored by nearly every scenario;
 *   - per-user sessions logged in DURING this run, which later scenarios in the
 *     same run legitimately reuse (an RBAC slot identity is restored by every
 *     scenario that worker runs). `savedAt` is the LOGIN time and is deliberately
 *     never moved by a refresh, so this stays a stable test rather than one that
 *     drags every file into scope after the first tick touches it.
 */
function inThisRun(stored: { userType?: string; savedAt: number }): boolean {
  return Boolean(stored.userType) || stored.savedAt >= RUN_STARTED_AT;
}

/**
 * One pass over every session file THIS RUN could restore (see inThisRun).
 *
 * Refreshes unconditionally rather than only when a token is nearly dead: the
 * cost is one small POST per session per tick, and the benefit is that a
 * scenario restoring a snapshot at any moment finds an accessToken at most one
 * interval old. Reserving the refresh for tokens already near expiry would
 * reintroduce exactly the window this exists to close.
 *
 * Returns how many sessions were refreshed, and whether anything failed — the
 * caller uses the latter to retry sooner than the next scheduled tick.
 */
async function refreshAllSessions(): Promise<{
  refreshed: number;
  failed: number;
  skipped: number;
  /** Worst remaining accessToken life across the pass — the one number worth reporting. */
  minRunwayMs: number;
}> {
  let refreshed = 0;
  let failed = 0;
  let skipped = 0;
  let minRunwayMs = Number.POSITIVE_INFINITY;

  for (const file of listSessionFiles()) {
    const stored = readSessionFile(file);
    if (!stored) {
      skipped += 1;
      continue;
    }

    if (!inThisRun(stored)) {
      skipped += 1;
      continue;
    }

    // Past the refreshToken's absolute 12h ceiling there is nothing to renew;
    // leave the file for loadValidSession() to clear on its next read rather
    // than deleting another process's file from under it.
    if (!isRefreshable(stored.state)) {
      skipped += 1;
      continue;
    }

    const { state: next, detail } = await refreshStoredState(stored.state);
    if (!next) {
      failed += 1;
      // The REASON matters: a 5xx/network blip is worth retrying, while a 401/403
      // means the server has revoked this session and no number of retries will
      // help — the file needs dropping so the next scenario logs in instead.
      console.log(`[Auth refresher] "${label(file)}" refresh FAILED (${detail})`);
      continue;
    }

    // Optimistic concurrency. A worker performing its own fresh login writes a
    // brand-new session to this same path, and that state is strictly better
    // than the one refreshed from the snapshot read at the top of this
    // iteration. Re-read and only write when the file has not moved, or a
    // slow refresh could clobber a login that happened while it was in flight.
    const current = readSessionFile(file);
    if (!current || current.savedAt !== stored.savedAt) {
      skipped += 1;
      continue;
    }

    writeSessionFile(file, {
      ...current,
      state: next,
      // savedAt is the LOGIN time and must not move: the refreshToken's 12h
      // ceiling is absolute from it, so stamping it forward would make the
      // session look younger than the server considers it and let it be
      // trusted past the point the server stops honouring it.
      expiresAt: computeSessionExpiry(next, current.savedAt),
    });
    refreshed += 1;

    // Deliberately NOT logged per session — see the summary line in tick(). A
    // success carries no information a reader acts on, and one line per session
    // per tick is what made this output unreadable. Failures still print
    // individually, above, because those name a session to go and look at.
    const runwayMs = accessTokenRemainingMs(next);
    if (runwayMs !== null) minRunwayMs = Math.min(minRunwayMs, runwayMs);
  }

  return { refreshed, failed, skipped, minRunwayMs };
}

/**
 * Starts the refresh loop and returns a function that stops it.
 *
 * The timer is `unref`'d so it can never be the reason the runner process stays
 * alive: if the run finishes between two ticks, Node exits instead of waiting
 * out the interval.
 */
export function startSessionRefresher(): () => void {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;

  const schedule = (delayMs: number) => {
    if (stopped) return;
    timer = setTimeout(tick, delayMs);
    timer.unref?.();
  };

  const tick = async () => {
    if (stopped) return;
    let failed = 0;
    try {
      // ONE line per pass, not one per session. A pass over this machine's
      // auth/ folder used to print 122 of them every ten minutes, which is how
      // a genuinely useful signal (a refresh FAILING, printed above) became
      // impossible to see. The counts plus the worst runway say everything a
      // reader acts on; anything more specific belongs in the failure line.
      const pass = await refreshAllSessions();
      const { refreshed, skipped, minRunwayMs } = pass;
      failed = pass.failed;
      console.log(
        `[Auth refresher] ${refreshed} refreshed, ${failed} failed, ${skipped} skipped` +
          (Number.isFinite(minRunwayMs) ? ` — lowest accessToken runway ${Math.round(minRunwayMs / 60_000)} min` : '')
      );
    } catch (error) {
      failed = 1;
      console.log(`[Auth refresher] pass threw: ${(error as Error).message}`);
    }
    // A failed pass is retried well inside the accessToken's remaining life
    // rather than waiting out the full interval — at a 10-minute interval
    // against a 15-minute token, a second consecutive miss would lose it.
    schedule(failed > 0 ? REFRESH_RETRY_MS : REFRESH_INTERVAL_MS);
  };

  console.log(
    `[Auth refresher] started — role sessions and this run's own logins refreshed every ` +
      `${Math.round(REFRESH_INTERVAL_MS / 60_000)} min (one summary line per pass)`
  );
  schedule(REFRESH_INTERVAL_MS);

  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    console.log('[Auth refresher] stopped');
  };
}
