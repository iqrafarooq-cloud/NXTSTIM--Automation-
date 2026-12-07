import type { Browser } from '@playwright/test';
import { RolePage } from '../pages/RolePage';
import { createRoleContext } from '../auth/roleContext';
import { SWEEPABLE_CATEGORIES } from './rolePermissionCatalogue';
import { provisionThrowawayMfaAccount } from './throwawayMfaAccount';
import { withRoleLock } from './rbacRoleLock';
import { slotRoleName, slotLastName, slotLabel } from './rbacSlot';
import {
  QA_TOGGLE_ROLE_DESCRIPTION,
  generateTestCredentials,
  readPersistedTestUser,
  writePersistedTestUser,
  persistedTestUserPath,
  type RbacTestIdentity,
} from './rbacTestIdentity';

/**
 * Gets the RBAC sweep's QA role + user FOR ONE WORKER SLOT, creating them if
 * this environment has never had that slot.
 *
 * WHY THIS IS A UTIL AND NOT JUST A STEP - the bug it closes, measured
 * 2026-09-02 on a fresh clone. The identity is persisted under `testData/`,
 * which is entirely gitignored (CLAUDE.md's known-quirk #2), so NO fresh clone
 * has the file. The `rbacIdentity` fixture used to THROW when it was missing,
 * telling the reader to "run the provision scenario first" - but playwright-bdd
 * declares every fixture that ANY step of a scenario touches on the generated
 * test's parameter list, and Playwright sets all of those up BEFORE the first
 * step runs. The provision scenario's own `Then` uses `rbacIdentity`, so the
 * fixture threw during that scenario's setup and the `When` that creates the
 * identity never got to run. The one scenario whose job is to bootstrap the file
 * could not run without the file already existing: a hard deadlock on every new
 * machine, invisible on any machine that had ever completed it once.
 *
 * So the check lives where it can actually be satisfied. Provisioning is
 * IDEMPOTENT and cheap when it is a no-op (one file read), which is what makes
 * it safe as a dependency of every scenario in the area: only the first run on a
 * given slot pays the ~2 minutes.
 *
 * ACTIVATION IS DELIBERATELY NOT REIMPLEMENTED HERE.
 * `provisionThrowawayMfaAccount()` already encodes the facts that make it work -
 * that the activation mail has TWO shapes and only one carries an inline OTP,
 * that a link must be resolved only far enough to read its `key` because it
 * points at production, that the app bounces an authenticated visitor off
 * `/reset-password`, and that the reset does not authenticate so a second login
 * is required. An earlier inline version predated all of that: it called
 * `getInitialPasswordFromEmail()`, which finds nothing in the LINK-shaped mail
 * and times out reporting "no mail" - and the link shape is what this app has
 * been sending. Do not re-inline an activation flow.
 *
 * ## Why it owns its own browser context
 *
 * It used to take the sweep's Executive_Admin `page` for the role-creation half.
 * It cannot any more: the `rbacIdentity` fixture is WORKER-scoped now (a
 * worker's QA login is paid once and reused by every scenario it runs), and a
 * worker-scoped fixture may not depend on a test-scoped one. Creating a
 * short-lived admin context here is also the honest shape - it is only needed on
 * the provisioning path, which is once per slot per environment.
 */
export interface EnsureQaIdentityOptions {
  browser: Browser;
  baseURL?: string;
  /** Which worker slot's identity to ensure. See utils/rbacSlot.ts. */
  slot: number;
}

export async function ensureRbacQaIdentity(options: EnsureQaIdentityOptions): Promise<RbacTestIdentity> {
  const { slot } = options;
  const existing = readPersistedTestUser(slot);
  if (existing) return existing;

  let provisioned: RbacTestIdentity | null = null;

  await withRoleLock(`provision QA identity`, async () => {
    // Double-checked under the lock, the same shape as LoginPage's login lock.
    // The lock is per-slot, so the case this covers is a SECOND run on the same
    // machine racing this one on slot 0 - without the re-check each would create
    // its own user, and this app cannot delete a user.
    const raced = readPersistedTestUser(slot);
    if (raced) {
      provisioned = raced;
      return;
    }

    const roleName = slotRoleName(slot);

    // One admin context for the role, closed before the account work starts.
    // provisionThrowawayMfaAccount() logs in as Executive_Admin itself, then
    // CLEARS COOKIES and logs in as the new user to complete its forced reset,
    // so it must not be handed a context anything else still needs.
    const adminContext = await createRoleContext(options.browser, 'Executive_Admin', options.baseURL);
    try {
      await ensureQaRoleExists(new RolePage(await adminContext.newPage()), roleName, slot);
    } finally {
      await adminContext.close();
    }

    const context = await options.browser.newContext({ baseURL: options.baseURL });
    try {
      const page = await context.newPage();
      const { password } = generateTestCredentials();
      const account = await provisionThrowawayMfaAccount(page, {
        // Slot-tagged so the permanent accounts this leaves on the tenant are
        // attributable to a slot rather than to an anonymous "rbac" pool. The
        // EMAIL may carry the digit; the LAST NAME may not - see slotLastName()
        // for the measurement, and note that the symptom of getting this wrong
        // is a 30s timeout on a disabled "Add User" button, naming nothing.
        emailTag: `rbac${slot}`,
        firstName: 'RbacSweep',
        lastName: slotLastName(slot),
        password,
        roles: roleName,
        purpose: `The RBAC permission-toggle sweep (${slotLabel(slot)})`,
      });
      // NB: `account.release()` is deliberately never called. Every other caller
      // of that helper wants a throwaway; these identities are meant to be
      // created once per environment and reused forever, so deactivating one
      // would make the next run provision another.
      provisioned = {
        roleName,
        email: account.account.email,
        password: account.account.password,
        createdAt: new Date().toISOString(),
        verifiedAt: new Date().toISOString(),
      };
      writePersistedTestUser(slot, provisioned);
      console.log(`[RBAC] Persisted the ${slotLabel(slot)} QA identity to ${persistedTestUserPath(slot)}`);
    } finally {
      await context.close();
    }
  });

  if (!provisioned) {
    throw new Error(
      `Provisioning the RBAC QA identity for ${slotLabel(slot)} completed without producing a record at ` +
        persistedTestUserPath(slot)
    );
  }
  return provisioned;
}

/**
 * Creates the slot's role with every sweepable category granted, unless it is
 * already there.
 *
 * Search-first rather than a scan of whatever page is mounted, per this repo's
 * rule for locating a known record. The presence check is EXACT
 * (`RolePage.isRoleListed`) and that is load-bearing, not tidiness: slot 0's
 * name is a prefix of every other slot's, and the grid's ordinary row lookup is
 * a case-insensitive substring match - so a substring check would report slot
 * 0's role as existing whenever any higher slot's did. See slotRoleName()'s own
 * comment.
 *
 * "Full System Access" stays OUT of the baseline on purpose: it is a server-side
 * override, and with it on the per-category differences the sweep exists to
 * measure cannot be observed at all.
 */
async function ensureQaRoleExists(rolePage: RolePage, roleName: string, slot: number): Promise<void> {
  await rolePage.gotoRolesPage();

  if (await rolePage.isRoleListed(roleName)) {
    console.log(`[RBAC] Role "${roleName}" already exists - reusing it for ${slotLabel(slot)}`);
    return;
  }

  await rolePage.clickAddRoleButton();
  await rolePage.fillRoleForm(roleName, QA_TOGGLE_ROLE_DESCRIPTION);
  await rolePage.setCategoriesGrantAll(SWEEPABLE_CATEGORIES, true);
  await rolePage.submitRoleForm();
  console.log(`[RBAC] Created role "${roleName}" - toast: "${await rolePage.captureToast()}"`);
  await rolePage.waitForRolesToSettle();
}
