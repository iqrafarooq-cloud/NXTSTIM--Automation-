import * as fs from 'fs';
import * as path from 'path';
import { currentSlotIndex, slotLabel } from './rbacSlot';

/**
 * Cross-PROCESS advisory locks for the RBAC area.
 *
 * ## What changed, and why the old one was load-bearing
 *
 * There used to be exactly one lock, over the ONE QA role every sweeping
 * scenario reconfigured. It was necessary rather than defensive: two scenarios
 * editing that role interleave — worker A sets the all-ON baseline while worker
 * B has just revoked a category — and each then asserts against the permission
 * set the other wrote, producing mismatches on a perfectly correct app.
 *
 * That is fixed at the source now: each worker owns its own role, keyed by
 * Playwright's parallel index (see utils/rbacSlot.ts), so within one run there
 * is nothing to arbitrate. Two locks remain, for two narrower reasons:
 *
 *   - `withRoleLock()` is now PER SLOT. Within a run it is uncontended by
 *     construction, so it costs one file create per acquisition. It still earns
 *     its place across runs: two `playwright test` invocations on the same
 *     machine (or a stray `--grep` re-run alongside a full one) both start at
 *     parallel index 0 and would otherwise interleave on slot 0's role.
 *   - `withSharedFixtureLock()` is GLOBAL, and is the one that does real work.
 *     The reference patient and the two reference target users are single shared
 *     records, provisioned on demand by whichever worker gets there first; every
 *     other worker must wait rather than provision a duplicate, because this app
 *     cannot delete a user and creating a second reference patient would strand
 *     the first.
 *
 * A file lock rather than an in-process mutex because the workers are separate
 * PROCESSES, so nothing in memory is shared between them. `O_EXCL` create is the
 * atomic primitive: on every platform this repo runs, an exclusive create either
 * wins or throws, with no window in which two callers both believe they hold it.
 */

interface LockRecord {
  pid: number;
  label: string;
  acquiredAt: number;
}

/**
 * How long a held lock is believed before it is treated as abandoned.
 *
 * Sized per lock, from what the holder legitimately does:
 *
 *   - a slot's role lock now wraps ONE scenario's configuration (open the role,
 *     flip toggles, save), minutes at worst. The old value was 90 minutes,
 *     because the old holder was a single scenario that swept every category in
 *     one loop; keeping that here would leave a crashed worker's slot unusable
 *     for an hour and a half.
 *   - the shared-fixture lock genuinely can be held for a long time: seeding the
 *     reference patient drives patient creation, the Add Program wizard, two
 *     clinic tags, a form, the analog time picker and N notes, and its step
 *     raises its own timeout to 20 minutes for exactly that reason. Breaking
 *     that lock mid-provisioning is how you get two reference patients.
 */
const SLOT_LOCK_STALE_AFTER_MS = 20 * 60 * 1000;
const SHARED_LOCK_STALE_AFTER_MS = 90 * 60 * 1000;

/**
 * The lock FILE for `name`, under `testData/`.
 *
 * Exported alongside `withLock()` because this O_EXCL primitive is no longer
 * RBAC-only: `utils/referenceClinicFixture.ts` seeds shared records on the
 * reference clinic and needs exactly the same "one worker provisions, the rest
 * wait and re-check" guarantee. Copying the implementation into a second file is
 * what this repo already paid for once with the reset-link resolver, so the
 * primitive is shared and only the lock NAME and stale window differ per caller.
 */
export function lockPath(name: string): string {
  return path.join(__dirname, '..', 'testData', name);
}

function readLock(file: string): LockRecord | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf-8')) as LockRecord;
  } catch {
    return null;
  }
}

function tryAcquire(file: string, label: string, staleAfterMs: number): boolean {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    // wx: create-exclusive. Throws EEXIST if someone already holds it.
    const handle = fs.openSync(file, 'wx');
    const record: LockRecord = { pid: process.pid, label, acquiredAt: Date.now() };
    fs.writeFileSync(handle, JSON.stringify(record, null, 2));
    fs.closeSync(handle);
    return true;
  } catch {
    const held = readLock(file);
    // An unreadable or ancient lock file is a crashed holder, not a live one.
    if (!held || Date.now() - held.acquiredAt > staleAfterMs) {
      console.log(
        `[RBAC lock] Reclaiming a stale ${path.basename(file)} held by pid ${held?.pid ?? 'unknown'} ` +
          `(${held?.label ?? 'unknown'})`
      );
      fs.rmSync(file, { force: true });
      return tryAcquire(file, label, staleAfterMs);
    }
    return false;
  }
}

export async function withLock<T>(file: string, label: string, staleAfterMs: number, body: () => Promise<T>): Promise<T> {
  const startedWaiting = Date.now();
  while (!tryAcquire(file, label, staleAfterMs)) {
    const held = readLock(file);
    console.log(
      `[RBAC lock] Waiting on ${path.basename(file)} — held by "${held?.label ?? 'unknown'}" ` +
        `(pid ${held?.pid ?? '?'}) for ${Math.round((Date.now() - startedWaiting) / 1000)}s so far`
    );
    await new Promise((resolve) => setTimeout(resolve, 5000));
  }
  try {
    return await body();
  } finally {
    fs.rmSync(file, { force: true });
  }
}

/**
 * Runs `body` while holding THIS WORKER'S slot role lock.
 *
 * Uncontended within a run by construction (one worker per parallel index), so
 * it is effectively free; see the module comment for the cross-run case it
 * still covers.
 */
export async function withRoleLock<T>(label: string, body: () => Promise<T>): Promise<T> {
  const slot = currentSlotIndex();
  return await withLock(
    lockPath(`rbacRoleSweep.${slot}.lock`),
    `${label} (${slotLabel(slot)})`,
    SLOT_LOCK_STALE_AFTER_MS,
    body
  );
}

/**
 * Runs `body` while holding the GLOBAL shared-fixture lock.
 *
 * Every worker that needs the reference patient or a reference target user
 * queues here on a cold environment, and each one re-checks its record after
 * acquiring — the holder before it has usually just written the very thing it
 * was about to create. That double-check is the whole point: without it, N
 * workers create N reference patients on an app that cannot delete them.
 *
 * Polls rather than queues: the waiter's own scenario timeout is the backstop if
 * a holder never finishes, so waiting surfaces as a named timeout rather than as
 * a silent deadlock. NB the `chromium-rbac` project's timeout is sized to admit
 * one full cold provisioning plus the wait for it.
 */
export async function withSharedFixtureLock<T>(label: string, body: () => Promise<T>): Promise<T> {
  return await withLock(lockPath('rbacSharedFixtures.lock'), label, SHARED_LOCK_STALE_AFTER_MS, body);
}
