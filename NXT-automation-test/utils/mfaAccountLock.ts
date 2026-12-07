import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';

/**
 * A cross-worker advisory lock over ONE MFA test account.
 *
 * Necessary, not defensive — the same reasoning as utils/rbacRoleLock.ts, which
 * this mirrors. The suite runs `fullyParallel`, playwright-bdd compiles a feature
 * file into sibling tests inside one spec, and every MFA scenario reconfigures
 * the SAME account's multi-factor settings: enable Authenticator, switch to
 * Email, disable, re-activate to mint fresh recovery codes. Two of those running
 * at once interleave, and each then asserts against the state the other wrote —
 * producing "the method is still enabled" / "Incorrect Code" mismatches on a
 * completely correct app. Worse, an Authenticator re-activation ROTATES the TOTP
 * secret, so a concurrent scenario's already-captured secret silently stops
 * working.
 *
 * A file lock rather than an in-process mutex because Playwright workers are
 * separate processes and share nothing in memory.
 *
 * Held for a whole scenario (acquired in a Before hook, released in After), not
 * per step: the invariant being protected is "this account's MFA state is what
 * my Given left it as", which spans every step in the scenario.
 */

const LOCK_DIR = path.join(__dirname, '..', 'testData');

/**
 * How long a held lock is believed before it is treated as abandoned.
 *
 * The per-scenario Playwright timeout is the real bound on a healthy holder, and
 * the MFA features raise it to 15 minutes (`@timeout:` in the feature files),
 * so 25 minutes only ever reclaims a CRASHED holder — a process killed mid-run
 * cannot clean up after itself, and without reclamation the next run would wait
 * forever on a lock nobody holds.
 */
const STALE_AFTER_MS = 25 * 60 * 1000;

interface LockRecord {
  pid: number;
  account: string;
  label: string;
  acquiredAt: number;
}

function lockFile(account: string): string {
  const digest = createHash('sha1').update(account.trim().toLowerCase()).digest('hex').slice(0, 8);
  return path.join(LOCK_DIR, `mfaAccount-${digest}.lock`);
}

function readLock(account: string): LockRecord | null {
  try {
    return JSON.parse(fs.readFileSync(lockFile(account), 'utf-8')) as LockRecord;
  } catch {
    return null;
  }
}

function tryAcquire(account: string, label: string): boolean {
  fs.mkdirSync(LOCK_DIR, { recursive: true });
  try {
    // wx: create-exclusive. Atomic on every platform this repo runs on — the
    // create either wins or throws EEXIST, with no window where two callers both
    // believe they hold it.
    const handle = fs.openSync(lockFile(account), 'wx');
    const record: LockRecord = { pid: process.pid, account, label, acquiredAt: Date.now() };
    fs.writeFileSync(handle, JSON.stringify(record, null, 2));
    fs.closeSync(handle);
    return true;
  } catch {
    const held = readLock(account);
    if (!held || Date.now() - held.acquiredAt > STALE_AFTER_MS) {
      console.log(
        `[MFA lock] Reclaiming a stale lock on "${account}" held by pid ${held?.pid ?? 'unknown'} (${held?.label ?? 'unknown'})`
      );
      fs.rmSync(lockFile(account), { force: true });
      return tryAcquire(account, label);
    }
    return false;
  }
}

/**
 * Blocks until this worker owns `account`.
 *
 * Polls rather than queues: only a handful of scenarios ever contend, and the
 * per-scenario Playwright timeout is the backstop — so a holder that never
 * finishes surfaces as the WAITING scenario's own timeout with these log lines
 * above it, rather than as a silent deadlock.
 */
export async function acquireMfaAccountLock(account: string, label: string): Promise<void> {
  const startedWaiting = Date.now();
  // Log the first wait, then only once a minute. At the 5s poll interval this
  // used to print a line every 5 seconds, which buried every other line of a
  // long serial run - and repeating "still waiting" twelve times a minute adds
  // nothing the elapsed counter does not already say. The heartbeat is kept so
  // a lock that never releases is still visible above the waiting scenario's
  // own timeout, which is the diagnostic this logging exists for.
  const LOG_EVERY_MS = 60_000;
  let loggedAt = 0;
  while (!tryAcquire(account, label)) {
    const waitedMs = Date.now() - startedWaiting;
    if (loggedAt === 0 || waitedMs - loggedAt >= LOG_EVERY_MS) {
      const held = readLock(account);
      console.log(
        `[MFA lock] Waiting for "${account}" — held by "${held?.label ?? 'unknown'}" (pid ${held?.pid ?? '?'}) ` +
          `for ${Math.round(waitedMs / 1000)}s so far`
      );
      loggedAt = waitedMs;
    }
    await new Promise((resolve) => setTimeout(resolve, 5000));
  }
  console.log(`[MFA lock] Acquired "${account}" for "${label}"`);
}

/**
 * Releases the lock, but only if THIS process holds it.
 *
 * The pid check matters because the reclamation path above can hand the lock to
 * someone else while a stalled holder is still running: an unconditional delete
 * would then release a lock belonging to another worker and allow exactly the
 * interleaving this module prevents.
 */
export function releaseMfaAccountLock(account: string): void {
  const held = readLock(account);
  if (held && held.pid !== process.pid) {
    console.log(
      `[MFA lock] NOT releasing "${account}" — it is now held by pid ${held.pid} ("${held.label}"), not this process`
    );
    return;
  }
  fs.rmSync(lockFile(account), { force: true });
  console.log(`[MFA lock] Released "${account}"`);
}
