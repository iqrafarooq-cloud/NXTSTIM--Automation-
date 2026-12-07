import type { Browser, Page } from '@playwright/test';
import { UsersPage } from '../pages/UsersPage';
import { RolePage } from '../pages/RolePage';
import { createRoleContext } from '../auth/roleContext';
import { installActivityKeepAlive } from './activityKeepAlive';
import { createUniqueUser } from './createUniqueUser';
import { withSharedFixtureLock } from './rbacRoleLock';
import { provisionedIdentityEmails } from './rbacTestIdentity';
import {
  readSharedFixtures,
  updateSharedFixtures,
  sharedFixturesPath,
  type RbacSharedFixtures,
} from './rbacSharedFixtures';

/**
 * Provisioning for the RBAC area's two shared reference TARGET users.
 *
 * Both are things the sweep acts ON rather than acts AS, so one of each serves
 * every worker slot — see utils/rbacSharedFixtures.ts for what each one is for
 * and the measurements that forced them to be recorded rather than picked at
 * check time.
 *
 * Same division of labour as the reference patient's own setup module:
 *
 *   - `ensureRbacSharedTargets()` is the cheap gate every scenario depends on
 *     through a fixture. Record present -> no browser work at all. Absent ->
 *     provision, once, under the global lock.
 *   - `discoverDeactivationTarget()` / `ensureRoleManagementTarget()` are the
 *     real routines, exported so the provisioning SCENARIOS can run them against
 *     their own admin page and re-VALIDATE a recorded target (is its row still
 *     where it should be?). That validation is deliberately not on the ensure
 *     path: it costs a Users-list round trip, and paying it in every one of the
 *     28 scenarios' fixtures would undo the parallel speedup it is there to
 *     serve.
 */

export async function ensureRbacSharedTargets(options: {
  browser: Browser;
  baseURL?: string;
}): Promise<RbacSharedFixtures> {
  const existing = readSharedFixtures();
  if (existing.deactivationTargetUserId && existing.roleManagementTargetUserId) return existing;

  await withSharedFixtureLock('provision the RBAC reference target users', async () => {
    const raced = readSharedFixtures();
    if (raced.deactivationTargetUserId && raced.roleManagementTargetUserId) return;

    const context = await createRoleContext(options.browser, 'Executive_Admin', options.baseURL);
    try {
      const adminPage = await context.newPage();
      // Before the first navigation — the app logs an idle session out after a
      // measured ~5.1s with no mouse movement, and the discovery scan below can
      // run for minutes.
      await installActivityKeepAlive(adminPage);
      const usersPage = new UsersPage(adminPage);
      const rolePage = new RolePage(adminPage);
      // Each half is guarded separately: an earlier run that recorded one target
      // and failed on the other must not re-create the one it already has, since
      // this app cannot delete a user.
      if (!raced.deactivationTargetUserId) {
        await discoverDeactivationTarget({ adminPage, usersPage, rolePage });
      }
      if (!raced.roleManagementTargetUserId) {
        await ensureRoleManagementTarget({ adminPage, usersPage });
      }
    } finally {
      await context.close();
    }
  });

  // Re-read rather than carry a value out of the closure: on the raced path the
  // record was written by ANOTHER process, so the file is the only source that
  // sees both outcomes.
  const provisioned = readSharedFixtures();
  if (!provisioned.deactivationTargetUserId || !provisioned.roleManagementTargetUserId) {
    throw new Error(
      `Provisioning the RBAC reference target users left ${sharedFixturesPath()} incomplete: ` +
        JSON.stringify(provisioned)
    );
  }
  return provisioned;
}

/**
 * Records the user whose row the "Mark as Inactive" checks observe.
 *
 * WHY a recorded target at all, rather than "any row that isn't me": MEASURED
 * 2026-08-28 across four configurations, the row action is gated by the TARGET's
 * role tier. User Management's own "Mark User as Inactive" gates it for a user
 * on a CUSTOM role; each *-Management category's "Make X Inactive" gates it for
 * that tier's users; and the acting user's own row never offers it at all. So a
 * target picked at random verifies whichever permission its role happens to map
 * to — which reads as an app defect when the sweep revokes the one it thought it
 * was testing. The full table is in utils/permissionToggleChecks.ts's entry for
 * the toggle.
 *
 * The discriminator is readable without flipping a single permission: the Roles
 * list marks a seeded role `span[aria-label="System roles cannot be deleted"]`
 * and a custom one with an enabled `span[aria-label="Delete role"]`
 * (RolePage.isRoleDeletable). Confirmed live that this lines up exactly with the
 * measured gating on all six roles sampled.
 *
 * Idempotent and resumable: a recorded target is re-validated cheaply (is its
 * row still on the Active tab?) and only re-discovered when it has gone.
 */
export async function discoverDeactivationTarget(pages: {
  adminPage: Page;
  usersPage: UsersPage;
  rolePage: RolePage;
}): Promise<string> {
  const { adminPage, usersPage, rolePage } = pages;
  const record = readSharedFixtures();

  await adminPage.goto('/users', { waitUntil: 'domcontentloaded' });
  await adminPage.waitForTimeout(2500);
  await usersPage.openTab('Active');

  if (record.deactivationTargetUserId) {
    // Search-first, not a read of whatever page happens to be mounted: the
    // Active list is ID-descending and this app gains users continuously, so
    // the recorded target drifts off page 1 over time - an unsearched
    // isUserPresent() then reports a perfectly usable target as gone and pays
    // the full re-discovery scan below (collectAllRows + a /roles round trip
    // per distinct role) for nothing. Cleared again right away so that scan,
    // when it does run, sweeps the UNFILTERED list.
    await usersPage.searchInField('User ID', record.deactivationTargetUserId).catch(() => {});
    const stillThere = await usersPage.isUserPresent(record.deactivationTargetUserId, 8000).catch(() => false);
    await usersPage.clearSearch().catch(() => {});
    if (stillThere) {
      console.log(
        `[RBAC] Reusing deactivation target user ${record.deactivationTargetUserId} ` +
          `(role "${record.deactivationTargetRoleName}")`
      );
      return record.deactivationTargetUserId;
    }
    console.log(
      `[RBAC] Recorded deactivation target ${record.deactivationTargetUserId} is no longer an Active user — re-discovering`
    );
  }

  // EVERY slot's QA user is excluded, not just one: the app withholds the item
  // on the acting user's own row regardless of permission, so a target that is
  // some slot's QA user reads "absent" on that slot alone — a mismatch that
  // follows the scheduler around and looks nothing like a fixture problem.
  const ownEmails = new Set(provisionedIdentityEmails());

  // Full-list scan, not the ~10 rows the grid happens to mount: a page-only read
  // is the failure mode CLAUDE.md documents for every other "pick a reference
  // row" helper in this repo.
  const rows = await usersPage.collectAllRows();
  const systemRoleCache = new Map<string, boolean>();
  let target: { userId: string; roleName: string } | null = null;

  for (const row of rows) {
    const userId = (row.id || '').trim();
    const email = (row.email || '').trim().toLowerCase();
    const roleName = (row.roles || '').trim();
    if (!userId || !roleName) continue;
    if (email && ownEmails.has(email)) continue;
    // A multi-role user's tier is ambiguous — skip rather than guess which of
    // its roles the app gates on.
    if (roleName.includes(',')) continue;

    if (!systemRoleCache.has(roleName)) {
      await rolePage.gotoRolesPage();
      systemRoleCache.set(roleName, await rolePage.isRoleDeletable(roleName).catch(() => false));
      await adminPage.goto('/users', { waitUntil: 'domcontentloaded' });
      await adminPage.waitForTimeout(2000);
      await usersPage.openTab('Active');
    }
    // Deletable === custom === gated by "Mark User as Inactive".
    if (systemRoleCache.get(roleName)) {
      target = { userId, roleName };
      break;
    }
  }

  if (!target) {
    throw new Error(
      "No Active user on a custom (non-system) role was found, so User Management's " +
        '"Mark User as Inactive" has no valid target on this environment. Create one user ' +
        'holding any custom role and re-run this scenario.'
    );
  }

  updateSharedFixtures({
    deactivationTargetUserId: target.userId,
    deactivationTargetRoleName: target.roleName,
  });
  console.log(`[RBAC] Recorded deactivation target user ${target.userId} (role "${target.roleName}")`);
  return target.userId;
}

/**
 * Records the user whose Edit-dialog Role field the "Manage User Roles" check
 * opens.
 *
 * A DEDICATED user, created purely to be edited and never logged into — not the
 * deactivation target and not any slot's QA user. See
 * roleManagementTargetUserId's own comment in utils/rbacSharedFixtures.ts for
 * why: self-editing IS blocked (confirmed live — the Role dropdown renders
 * disabled on your own account), and reusing the deactivation target would
 * couple two independently-toggled checks to one shared fixture. No activation
 * dance is needed the way a QA identity's own provisioning requires one —
 * CONFIRMED LIVE 2026-08-31 a never-activated (Pending) user's Edit dialog
 * behaves identically to an Active one.
 *
 * Idempotent and resumable in the same spirit as the deactivation target.
 */
export async function ensureRoleManagementTarget(pages: {
  adminPage: Page;
  usersPage: UsersPage;
}): Promise<string> {
  const { adminPage, usersPage } = pages;
  const record = readSharedFixtures();

  await adminPage.goto('/users', { waitUntil: 'domcontentloaded' });
  await adminPage.waitForTimeout(2500);

  if (record.roleManagementTargetUserId) {
    // The target is never activated (by design), so it lives on the PENDING
    // sub-tab, and the list searches only within the selected tab (measured
    // 2026-08-31 - see openUserDetailById's comment in
    // utils/permissionToggleChecks.ts). A tab-blind check here could not find
    // the recorded target at all and re-created a fresh user on every run.
    await usersPage.openTab('Pending').catch(() => {});
    await usersPage.searchInField('User ID', record.roleManagementTargetUserId).catch(() => {});
    const stillThere = await usersPage.isUserPresent(record.roleManagementTargetUserId, 8000).catch(() => false);
    await usersPage.clearSearch().catch(() => {});
    if (stillThere) {
      console.log(`[RBAC] Reusing role-management target user ${record.roleManagementTargetUserId}`);
      return record.roleManagementTargetUserId;
    }
    console.log(
      `[RBAC] Recorded role-management target ${record.roleManagementTargetUserId} is no longer listed — re-creating`
    );
  }

  // "Nurse" because it is CONFIRMED present in the live role catalogue.
  //
  // CORRECTION 2026-09-02: this used to add "this target's own role never
  // matters to what the check observes, since only the ACTING QA user's
  // 'Manage User Roles' permission is under test". That is measurably WRONG.
  // Reaching a Nurse-tier user's detail view needs Nurse Management's own
  // view/edit permissions, so revoking THAT category makes the check read
  // absent — the same "gated by the TARGET's role tier" rule the deactivation
  // target sidesteps by being on a CUSTOM role. The check now declares
  // `dependsOnCategories: ['Nurse Management']` so that configuration reports
  // `not-verifiable` instead of a mismatch. Moving this target to a custom role
  // would remove the dependency outright and is the better fix if a fresh
  // environment is ever provisioned; it was not done here because this app
  // cannot delete a user, so it would strand the existing target.
  const user = createUniqueUser();
  const created = await usersPage.createUser({ roles: 'Nurse', user });
  console.log(`[RBAC] Created role-management target user ${user.email} — toast: "${created.toast}"`);

  await usersPage.openTab('Pending');
  const row = await usersPage.verifyUserOnTab(user.email, 'Pending');

  updateSharedFixtures({ roleManagementTargetUserId: row.id });
  console.log(`[RBAC] Recorded role-management target user ${row.id}`);
  return row.id;
}
