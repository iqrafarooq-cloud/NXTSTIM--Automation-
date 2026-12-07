/**
 * Which QA identity a worker owns — the one fact that makes the RBAC area
 * parallel.
 *
 * ## What this replaces, and why
 *
 * The area used to sweep ONE shared QA role ("QA Permission Toggle Role"),
 * serialised by a global file lock (utils/rbacRoleLock.ts) and pinned to a
 * single-worker project. Two consequences, both of which this closes:
 *
 *   - every mutating scenario queued behind every other one, so the whole area
 *     was a ~1-2 hour serial tail on any full run;
 *   - the lock was doing real work. Two workers editing one role interleave —
 *     worker A re-asserts the all-ON baseline while worker B has just revoked a
 *     category — and each then asserts against the permission set the other
 *     wrote. That reports mismatches against a perfectly correct app, which is
 *     the single worst failure mode for a sweep whose entire output is a
 *     mismatch list.
 *
 * Giving every worker its own role + user removes the contention rather than
 * arbitrating it. The key is Playwright's `parallelIndex`, NOT its worker index:
 * a worker that crashes is replaced by a new one carrying the SAME parallel
 * index, and Playwright never runs two workers on one index at the same time.
 * That is exactly the "nobody else is editing my role" invariant the global lock
 * was buying, obtained for free from the scheduler.
 *
 * ## Slots are provisioned LAZILY
 *
 * Nothing here declares how many identities exist. A slot's role and user are
 * created the first time a worker with that index actually runs (see
 * utils/rbacQaIdentity.ts), so a `PARALLEL=2` run only ever provisions two, and
 * raising the worker count later provisions the extra ones on demand. That
 * matters because this app CANNOT DELETE A USER — every slot is a permanent
 * account on the shared staging tenant, so they are created on proof of need
 * rather than up front.
 *
 * ## Why there is a cap at all
 *
 * MAX_RBAC_SLOTS bounds the one fixture that cannot be created lazily: the
 * per-slot note on the shared reference patient. It has to be authored by an
 * ADMIN (see REFERENCE_NOTE_TITLE — the QA user provably cannot create it with
 * "Add Notes" revoked), so it is seeded once during provisioning, for every slot
 * up to this cap, rather than by the worker that needs it. `configs/playwright
 * .config.ts` clamps the `chromium-rbac` project's worker count to this number,
 * so the cap can never be exceeded silently.
 */

/**
 * The highest number of RBAC workers supported, and therefore the number of
 * per-slot notes provisioning seeds. See the module comment for why a cap
 * exists; raising it only requires re-running the reference-patient
 * provisioning scenario, which seeds the missing notes.
 */
export const MAX_RBAC_SLOTS = 8;

/**
 * Set from `workerInfo.parallelIndex` by the RBAC fixtures.
 *
 * The env var below is Playwright's own and is authoritative, so this exists
 * only as a cross-check: the fixture asserts the two agree, which turns a
 * future change in how workers are launched into a loud failure rather than
 * two workers silently sharing one role.
 */
let declaredSlot: number | null = null;

export function declareSlotIndex(slot: number): void {
  declaredSlot = slot;
}

/**
 * This worker's slot.
 *
 * Readable from ANYWHERE, including inside a capability check in
 * utils/permissionToggleChecks.ts — which is the reason it is resolved from
 * process state rather than threaded through as a parameter. A check receives
 * only a `Page`, and the one check that needs its slot (Special Notes' "Edit
 * Notes", which WRITES to its note and reads the value back) would otherwise
 * have forced a signature change on all 69 of them.
 *
 * `TEST_PARALLEL_INDEX` is set by Playwright in every worker process
 * (node_modules/playwright/lib/worker/workerProcessEntry.js). Outside a worker —
 * a bare ts-node script, say — it is absent and slot 0 is the right answer.
 */
export function currentSlotIndex(): number {
  if (declaredSlot !== null) return declaredSlot;
  const fromEnv = Number(process.env.TEST_PARALLEL_INDEX);
  return Number.isInteger(fromEnv) && fromEnv >= 0 ? fromEnv : 0;
}

/**
 * The role whose permissions the given slot flips.
 *
 * Slot 0 keeps the ORIGINAL unsuffixed name on purpose. Every environment this
 * suite has ever run against already has that role, with a QA user on it, and
 * neither can be deleted — so renaming would abandon a permanent account and
 * force a fresh one. Slot 0 therefore reuses what is there and the new slots
 * are additive.
 *
 * The cost of that decision is that the slot-0 name is a PREFIX of every other
 * slot's, and the roles grid's row lookup is a case-insensitive SUBSTRING match
 * (`filter({ hasText })` — see CLAUDE.md's rule about it). Left alone, slot 0
 * would open whichever of the nine matching rows the grid happened to list
 * first. That is why RolePage.openRoleForEditByName() matches the name CELL
 * exactly (`:text-is`) rather than the row's text: the naming choice is only
 * safe because of that, so the two must move together.
 */
export function slotRoleName(slot: number): string {
  return slot === 0 ? 'QA Permission Toggle Role' : `QA Permission Toggle Role ${slot + 1}`;
}

/**
 * The LAST NAME this slot's QA user is created with.
 *
 * A LETTER suffix, not the slot number, and that is a measured requirement
 * rather than a style choice. CONFIRMED LIVE 2026-09-02: the Add User wizard's
 * Last Name field rejects digits — `"QaUser1"` yields
 * `"Last name may only contain letters, spaces, hyphens and apostrophes"` and
 * leaves "Add User" `disabled` with no other symptom, so the click retries for
 * its full 30s action timeout and the failure names the BUTTON. That is exactly
 * the trap `createUniqueUser()` already avoids with its own `toLetters()`
 * mapping, and slot-tagging the name walked straight back into it: slot 0's
 * account predates the tagging, so every existing environment worked and only a
 * NEW slot failed.
 *
 * Slot 0 stays unsuffixed for the same reason slotRoleName() does — its account
 * already exists on every environment this suite has run against, and cannot be
 * deleted.
 */
export function slotLastName(slot: number): string {
  return slot === 0 ? 'QaUser' : `QaUser${String.fromCharCode(65 + slot)}`;
}

/** Short human label for logs, e.g. `slot 2/8`. */
export function slotLabel(slot: number): string {
  return `slot ${slot}`;
}
