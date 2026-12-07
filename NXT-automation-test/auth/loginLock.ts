import * as fs from 'fs';
import * as path from 'path';
import { UserType } from '../utils/MFA_util';

/**
 * A cross-worker advisory lock over ONE role's fresh-login flow.
 *
 * Mirrors utils/mfaAccountLock.ts (same O_EXCL mechanics, same stale-holder
 * reclamation) but guards a different invariant: "at most one process is
 * performing a credentials + MFA login for this role at a time".
 *
 * WHY THIS EXISTS - measured 2026-09-01, run of 06:12 UTC. Staging hung for ~6
 * minutes; the Executive_Admin session file got discarded mid-hang, and every
 * scenario that started during the window then attempted its OWN fresh login,
 * back to back, against an app that could not paint its login form. Besides
 * burning 45s each, that stampede runs straight at the app's documented
 * `POST /auth/login` cap of 5 per 15 minutes - so by the time staging recovered,
 * logins could be refused for a reason that has nothing to do with staging OR
 * with credentials, and the app renders no error for a refused login. With the
 * lock, a dead session costs the run exactly ONE re-login (10s on TOTP): the
 * winner rewrites auth/<role>.session.json, and every waiter re-checks the file
 * and reuses it instead of logging in at all (see LoginPage.login()'s
 * double-checked restore).
 *
 * The lock file lives in auth/ next to the session files it guards, not in
 * testData/ - the whole folder is runtime-only and gitignored either way, but
 * keeping the pair together makes "delete auth state and retry" one directory.
 */

const LOCK_DIR = __dirname;

/**
 * How long a held lock is believed before it is treated as abandoned.
 *
 * A healthy holder is done in well under a minute (a TOTP login is ~10-20s; an
 * email one 20-60s). 3 minutes only ever reclaims a CRASHED holder - a process
 * killed mid-login cannot clean up after itself, and without reclamation every
 * later scenario in the run would queue forever on a lock nobody holds.
 */
const STALE_AFTER_MS = 3 * 60 * 1000;

/**
 * How long a waiter queues before giving up and logging in anyway.
 *
 * Generous against one login (so a healthy winner is always waited out) but
 * bounded, because proceeding unlocked risks only a duplicate login - the
 * pre-lock failure mode - while waiting forever turns one wedged process into a
 * whole-run outage.
 */
const MAX_WAIT_MS = 2 * 60 * 1000;

const POLL_MS = 500;

interface LockRecord {
  pid: number;
  role: string;
  acquiredAt: number;
}

function lockFile(role: UserType): string {
  return path.join(LOCK_DIR, `${role}.login.lock`);
}

function tryAcquire(role: UserType): boolean {
  const record: LockRecord = { pid: process.pid, role, acquiredAt: Date.now() };
  try {
    // 'wx' = O_EXCL: atomic create-if-absent, the cross-process primitive that
    // makes this a real lock rather than a check-then-write race.
    fs.writeFileSync(lockFile(role), JSON.stringify(record), { flag: 'wx' });
    return true;
  } catch {
    // Held by someone. Reclaim only if the holder looks crashed.
    try {
      const held = JSON.parse(fs.readFileSync(lockFile(role), 'utf-8')) as LockRecord;
      if (Date.now() - held.acquiredAt > STALE_AFTER_MS) {
        console.log(`[Auth lock] Reclaiming stale "${role}" login lock held by pid ${held.pid}`);
        fs.rmSync(lockFile(role), { force: true });
      }
    } catch {
      // Unreadable lock file (torn write from a dying process) - remove it and
      // let the next poll acquire cleanly.
      fs.rmSync(lockFile(role), { force: true });
    }
    return false;
  }
}

function release(role: UserType): void {
  // Only the holder should release, but a pid check is overkill here: the only
  // callers are the finally block of withRoleLoginLock, so a mismatched release
  // would require the same process to release twice, which the finally prevents.
  fs.rmSync(lockFile(role), { force: true });
}

/**
 * Runs `work` while holding the role's login lock, queueing behind another
 * holder for up to MAX_WAIT_MS.
 *
 * Returns whatever `work` returns. If the wait times out, `work` runs anyway -
 * unlocked - and says so in the log: a duplicate login is the recoverable
 * failure mode, a permanent queue is not.
 */
export async function withRoleLoginLock<T>(role: UserType, work: () => Promise<T>): Promise<T> {
  const deadline = Date.now() + MAX_WAIT_MS;
  let acquired = tryAcquire(role);
  let waited = false;

  while (!acquired && Date.now() < deadline) {
    waited = true;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    acquired = tryAcquire(role);
  }

  if (!acquired) {
    console.log(
      `[Auth lock] Gave up waiting ${Math.round(MAX_WAIT_MS / 1000)}s for the "${role}" login lock — ` +
        `proceeding unlocked (worst case is a duplicate login)`
    );
    return await work();
  }

  if (waited) {
    console.log(`[Auth lock] "${role}" login lock acquired after queueing — re-checking the session first`);
  }
  try {
    return await work();
  } finally {
    release(role);
  }
}
