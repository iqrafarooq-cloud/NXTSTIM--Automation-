import * as fs from 'fs';
import * as path from 'path';
import { readLegacyIdentityRaw } from './rbacTestIdentity';

/**
 * The RBAC area's fixtures that are SHARED by every worker slot, rather than
 * owned by one.
 *
 * Two reference TARGET users live here. Both are things the sweep's checks act
 * ON rather than act AS, so nothing about them depends on which slot is acting —
 * one of each serves every worker, and provisioning a set per slot would put
 * more permanent, undeletable users on the shared tenant for no gain.
 *
 * They used to be recorded on the single shared identity record
 * (utils/rbacTestIdentity.ts). That record is now per-slot, so keeping them
 * there would have meant slot 1 and up could not see the users slot 0 had
 * already created — and would have created their own. `readSharedFixtures()`
 * therefore MIGRATES them out of a pre-slot slot-0 record on first read instead
 * of re-provisioning.
 *
 * Lives in testData/ (gitignored) rather than in a committed module because it
 * names live records on one specific environment — mirrors
 * utils/rbacReferencePatient.ts, which does the same for the patient fixture.
 */
export interface RbacSharedFixtures {
  /**
   * The User ID whose row the "Mark as Inactive" checks observe, and the role
   * that made it a valid target.
   *
   * Recorded rather than derived at check time because picking it costs a full
   * Users-list scan plus a Roles lookup per distinct role. MEASURED 2026-08-28,
   * four configurations against one live session (see the toggle's entry in
   * utils/permissionToggleChecks.ts for the table): the row action is gated by
   * the TARGET's role tier, so the target has to be a user on a CUSTOM
   * (non-system) role for User Management's own "Mark User as Inactive" to be
   * the permission under test. A system-seeded role's user is gated by that
   * tier's "Make X Inactive" instead, and would report a mismatch against a
   * perfectly correct app.
   *
   * Never any slot's QA user: the app withholds the item on the ACTING user's
   * own row regardless of permission, so a target that happened to be slot 3's
   * QA user would read "absent" on slot 3 and "present" everywhere else.
   */
  deactivationTargetUserId?: string;
  deactivationTargetRoleName?: string;
  /**
   * The User ID whose Edit-dialog Role field the "Manage User Roles" check
   * opens. A DEDICATED user created purely to be edited (never logged into,
   * never activated) — CONFIRMED LIVE 2026-08-31 a Pending (never-activated)
   * user's Edit dialog behaves identically to an Active one, so no activation
   * dance is needed here the way a QA identity itself requires one.
   *
   * Not any slot's QA user and not the deactivation target. CONFIRMED both
   * ways, 2026-08-31: the Edit dialog's Role field is a real, interactive
   * `.c-multi-select-dropdown` (an earlier note in UsersPage.ts wrongly called
   * it read-only text), AND self-editing IS blocked — the user confirmed live
   * that their own account's Edit dialog shows the Role dropdown disabled. So
   * this target being non-self is LOAD-BEARING, not merely cautious. Reusing
   * deactivationTargetUserId was considered and rejected: it would couple two
   * independently-toggled checks to one shared fixture.
   *
   * PERMANENTLY lives on the "Pending" status sub-tab, not "Active" — it is
   * never activated by design, and the Users list only searches within
   * whichever sub-tab is currently selected (defaults to "Active"). A consumer
   * that searches for this id MUST select the Pending tab first
   * (`UsersPage.openTab('Pending')`) or the row is silently not found —
   * MEASURED 2026-08-31: this was a real bug (not a permission problem) that
   * produced a false "Manage User Roles" mismatch, because "row not found"
   * cascades cleanly through every downstream step (open detail, open Edit,
   * open Role dropdown) to "false", reading exactly like a revoked permission.
   * It stayed hidden under manual recon because navigating straight to
   * `/users/details/:id` bypasses the list+tab+search path entirely.
   */
  roleManagementTargetUserId?: string;
}

const SHARED_FILE = path.join(__dirname, '..', 'testData', 'rbacSharedFixtures.json');

/** Where the record lives — surfaced so a failure message can name the file. */
export function sharedFixturesPath(): string {
  return SHARED_FILE;
}

export function readSharedFixtures(): RbacSharedFixtures {
  if (fs.existsSync(SHARED_FILE)) {
    try {
      return JSON.parse(fs.readFileSync(SHARED_FILE, 'utf-8')) as RbacSharedFixtures;
    } catch {
      // A corrupt file is treated as absent rather than fatal: both fields are
      // re-discoverable, and the alternative is an area that cannot run until
      // somebody deletes a file by hand.
      return {};
    }
  }

  // One-time migration off the pre-slot identity record. Both ids name
  // permanent users this app cannot delete, so recovering them is strictly
  // better than letting provisioning create replacements.
  const legacy = readLegacyIdentityRaw();
  if (legacy?.deactivationTargetUserId || legacy?.roleManagementTargetUserId) {
    const migrated: RbacSharedFixtures = {
      deactivationTargetUserId: legacy.deactivationTargetUserId,
      deactivationTargetRoleName: legacy.deactivationTargetRoleName,
      roleManagementTargetUserId: legacy.roleManagementTargetUserId,
    };
    writeSharedFixtures(migrated);
    console.log(
      `[RBAC] Migrated the shared reference target users out of the pre-slot identity record into ${SHARED_FILE}`
    );
    return migrated;
  }
  return {};
}

export function writeSharedFixtures(fixtures: RbacSharedFixtures): void {
  fs.mkdirSync(path.dirname(SHARED_FILE), { recursive: true });
  fs.writeFileSync(SHARED_FILE, JSON.stringify(fixtures, null, 2));
}

/** Merges one field set into the record without clobbering the others. */
export function updateSharedFixtures(patch: RbacSharedFixtures): RbacSharedFixtures {
  const merged = { ...readSharedFixtures(), ...patch };
  writeSharedFixtures(merged);
  return merged;
}
