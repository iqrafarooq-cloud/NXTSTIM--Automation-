import * as fs from 'fs';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { slotRoleName, MAX_RBAC_SLOTS } from './rbacSlot';

/**
 * ONE PER WORKER SLOT: a custom role whose permissions that worker is free to
 * flip, and a user holding it.
 *
 * Why a dedicated custom role rather than one of the eleven system-seeded
 * business roles: seeded roles cannot be deleted or reset (see CLAUDE.md's
 * Deferred section), and mutating a real business role's permissions mid-sweep
 * would leave the shared live app in a state other scenarios do not expect.
 * Verifying that the eleven seeded roles hold the RIGHT permissions is a
 * separate effort against the RBAC sheet — this sweep only asks whether the
 * toggle MECHANISM works.
 *
 * ## Why there is now one per slot
 *
 * There used to be exactly one, shared by every scenario and arbitrated by a
 * global lock, which serialised the whole area. See utils/rbacSlot.ts for the
 * full reasoning; the short version is that Playwright already guarantees at
 * most one worker per parallel index, so a role owned by an index needs no lock
 * at all.
 *
 * ## Where the records live
 *
 * Slot 0 keeps the ORIGINAL path (`testData/rbacToggleTestUser.json`) and the
 * original role name, so every environment that has already provisioned one
 * reuses it — this app cannot delete a user, so a rename or a new path would
 * abandon a permanent account and create a second. Slots 1+ get
 * `testData/rbacIdentity.<slot>.json`.
 *
 * All of them live in testData/ (gitignored) and NOT in a committed module,
 * deliberately: they hold working passwords. The catalogue of permissions the
 * sweep walks is committed instead — see utils/rolePermissionCatalogue.ts.
 */

export interface RbacTestIdentity {
  /** The custom role whose permissions this slot's scenarios flip. */
  roleName: string;
  email: string;
  /** The durable password, set by the sweep on first login. */
  password: string;
  createdAt: string;
  /** Last time a login with `password` was confirmed to reach the app. */
  verifiedAt?: string;
  /**
   * LEGACY, read-only. The two reference TARGET users used to be recorded here,
   * on the single shared identity record. They are shared fixtures rather than
   * per-slot ones (nothing about them depends on who is acting), so they moved
   * to utils/rbacSharedFixtures.ts — but a slot-0 record written before that
   * move still carries them, and both name permanent, undeletable users. They
   * are migrated out of here on first read rather than re-created.
   */
  deactivationTargetUserId?: string;
  deactivationTargetRoleName?: string;
  roleManagementTargetUserId?: string;
}

/**
 * The description every slot's role carries.
 *
 * Says "do not assign to real users" because these roles are permanently
 * visible in the app's own Roles list to anybody browsing the tenant.
 */
export const QA_TOGGLE_ROLE_DESCRIPTION =
  'Automation-owned role whose permissions the RBAC toggle sweep flips. Do not assign to real users.';

/**
 * Kept as a named export because `utils/rbacQaIdentity.ts` and this repo's own
 * docs refer to it; it is exactly slot 0's role name.
 */
export const QA_TOGGLE_ROLE_NAME = slotRoleName(0);

const LEGACY_IDENTITY_FILE = path.join(__dirname, '..', 'testData', 'rbacToggleTestUser.json');

/** Where a slot's record lives — surfaced so a failure message can name the file. */
export function persistedTestUserPath(slot: number): string {
  return slot === 0
    ? LEGACY_IDENTITY_FILE
    : path.join(__dirname, '..', 'testData', `rbacIdentity.${slot}.json`);
}

/**
 * A password satisfying the reset screen's stated rules, read off the live
 * screen: at least 8 characters, one uppercase, one lowercase, a number, and a
 * special character.
 *
 * Randomised per call rather than a fixed literal so the same credential is
 * never reused across provisioned accounts, and generated locally because this
 * is a throwaway account on a staging environment — no real person's data is
 * behind it.
 */
export function generateTestCredentials(): { password: string } {
  // Slice of a UUID for entropy, mapped so the result provably contains one of
  // each required class regardless of what the random hex happened to be.
  const entropy = randomUUID().replace(/-/g, '').slice(0, 10);
  return { password: `Qa${entropy}!7Z` };
}

export function readPersistedTestUser(slot: number): RbacTestIdentity | null {
  const file = persistedTestUserPath(slot);
  if (!fs.existsSync(file)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf-8')) as RbacTestIdentity;
    // A record missing any half is worse than no record: the sweep would try to
    // log in with `undefined` and report an app failure for a bad file.
    if (!parsed.email || !parsed.password || !parsed.roleName) return null;
    // A record whose role name does not match the slot it was read from is a
    // file copied between machines or slots, and using it would have two
    // workers editing one role — precisely the interleaving the slot model
    // exists to prevent, reintroduced silently. Refuse it instead.
    if (parsed.roleName !== slotRoleName(slot)) {
      console.log(
        `[RBAC] Ignoring ${file}: it names role "${parsed.roleName}" but slot ${slot} owns ` +
          `"${slotRoleName(slot)}". Two workers sharing a role interleave their edits, so this ` +
          `record is not usable for this slot.`
      );
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function writePersistedTestUser(slot: number, identity: RbacTestIdentity): void {
  const file = persistedTestUserPath(slot);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(identity, null, 2));
}

/**
 * Every slot email this environment has provisioned so far, lower-cased.
 *
 * Needed by the shared-fixture provisioning: the reference DEACTIVATION target
 * must not be any slot's QA user, because the app withholds "Mark as Inactive"
 * on the ACTING user's own row regardless of permission. A target that happened
 * to be slot 3's QA user would therefore read "absent" on slot 3 and "present"
 * on every other slot - a mismatch that moves with the scheduler.
 */
export function provisionedIdentityEmails(): string[] {
  const emails: string[] = [];
  for (let slot = 0; slot < MAX_RBAC_SLOTS; slot += 1) {
    const record = readPersistedTestUser(slot);
    if (record?.email) emails.push(record.email.toLowerCase());
  }
  return emails;
}

/**
 * Reads slot 0's record WITHOUT the role-name check above.
 *
 * Used only to migrate the two shared target-user ids out of a pre-slot record
 * (see the fields' comment). Those ids name permanent users, so recovering them
 * from a record this module would otherwise reject is worth a narrow reader.
 */
export function readLegacyIdentityRaw(): RbacTestIdentity | null {
  if (!fs.existsSync(LEGACY_IDENTITY_FILE)) return null;
  try {
    return JSON.parse(fs.readFileSync(LEGACY_IDENTITY_FILE, 'utf-8')) as RbacTestIdentity;
  } catch {
    return null;
  }
}
