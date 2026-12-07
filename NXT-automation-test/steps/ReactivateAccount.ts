import { expect, type Page } from '@playwright/test';
import { createBdd } from 'playwright-bdd';
import { test } from '../fixtures/merge';
import { LoginPage } from '../pages/LoginPage';
import { UsersPage, type UserStatusTab } from '../pages/UsersPage';
import { ACTIVATION_MAIL_TIMEOUT_MS, activateUserAccount } from '../utils/activateUserAccount';
import { installActivityKeepAlive } from '../utils/activityKeepAlive';
import { installAppAssetCache } from '../utils/appAssetCache';
import { createUniqueRole } from '../utils/createUniqueRole';

const { When, Then } = createBdd(test);

// Steps for features/Parallel/Users/ReactivateAccount.feature — the whole
// Pending -> Active -> Inactive -> Pending -> Active lifecycle of a user who
// holds a CUSTOM role. The Background ("that the admin is logged in and
// navigated to the Users Page") and "the new user should appear in the
// {string} users sub-tab" are reused from steps/Users.ts, which is why this
// file stores the user on `patientContext.lastUser` exactly as that file does.
//
// A custom role is not decoration here: the build HIDES "Mark as Inactive" and
// "Reactivate" for any user carrying Executive Admin (see the row-action banner
// in UsersPage.ts), so the lifecycle can only be driven on a non-admin user.

// Ephemeral handoff from a "marks … inactive" / "reactivates" When to its own
// Then, per the module-level-`let` convention in CLAUDE.md. Always overwritten
// before it is read within the same scenario.
let lastLifecycleAction: { action: string; dialogText: string; toast: string } | null = null;

// OTP mail timestamps are whole seconds, and this machine's clock and the mail
// server's are not in lockstep — stamping the cutoff a minute early costs
// nothing, because the subject + recipient already pin the right mail.
const MAIL_CLOCK_SKEW_MS = 60000;

function requireUser(patientContext: { lastUser?: { data: { email: string; firstName: string; lastName: string } } }) {
  if (!patientContext.lastUser) throw new Error('No user was created in a previous step');
  return patientContext.lastUser.data;
}

function verifyContains(label: string, actual: string, expected: string): void {
  console.log(`[Verify] ${label} — Expected to contain: "${expected}" Actual: "${actual}"`);
  if (!actual.toLowerCase().includes(expected.toLowerCase())) {
    throw new Error(`${label} reads "${actual}", which does not contain "${expected}"`);
  }
}

// ---------------------------------------------------------------------------
// Setup: the custom role and its user
// ---------------------------------------------------------------------------

When(
  'the admin has created a custom role {string} granting {string} with {string} clinic assignment',
  async ({ page, navDrawer, rolePage, usersPage, patientContext }, roleName: string, categories: string, clinicScope: string) => {
    const granted = categories.split(',').map((category) => category.trim()).filter(Boolean);
    const role = createUniqueRole({}, roleName);

    await navDrawer.gotoRolesPage();
    await rolePage.waitForLoaded();
    await rolePage.clickAddRoleButton();
    await rolePage.fillRoleForm(role.name, role.description);
    await rolePage.setCategoriesGrantAll(granted, true);
    // "no" leaves the toggle at its off default, which is what gives the Add
    // New User wizard its 2-step shape; a scope makes it 3 steps with a clinic.
    const scoped = !/^no(ne)?$/i.test(clinicScope.trim());
    if (scoped) {
      await rolePage.setClinicAssignment(true);
      await rolePage.selectClinicScope(clinicScope);
    }
    await rolePage.submitRoleForm();
    const toast = await rolePage.captureToast();
    verifyContains('Create role toast', toast, 'Role created successfully');
    patientContext.lastRole = { name: role.name, description: role.description, ...(scoped ? { clinicScope } : {}) };
    console.log(`[Reactivate] Created custom role "${role.name}" granting [${granted.join(', ')}], clinic assignment: ${clinicScope}`);

    await expect(async () => {
      await rolePage.verifyRoleInTable(role.name);
    }).toPass({ timeout: 30000 });

    // A full load, not a sidebar click: the Add New User Role dropdown keeps a
    // stale client-side role list until the page reloads (the DEFECT recorded
    // in Users.feature), so an in-app navigation would not offer this role.
    await page.goto('/users', { waitUntil: 'domcontentloaded' });
    await usersPage.waitForLoaded();
  }
);

When('the admin adds a new user with that custom role', async ({ usersPage, patientContext }) => {
  if (!patientContext.lastRole) throw new Error('No custom role was created in a previous step');
  patientContext.lastUserAccess = { mailSince: new Date(Date.now() - MAIL_CLOCK_SKEW_MS) };
  const created = await usersPage.createUser({ roles: patientContext.lastRole.name });
  patientContext.lastUser = { data: created.user, roles: [patientContext.lastRole.name], clinics: created.clinics };
  // Confirmed live: "User registered successfully. OTP sent to email."
  verifyContains('Add User toast', created.toast, 'OTP sent to email');
  console.log(`[Reactivate] Created user ${created.user.email}${created.clinics.length ? ` for clinic ${created.clinics.join(', ')}` : ''}`);
});

Then('the new user should have the custom role', async ({ usersPage, patientContext }) => {
  const user = requireUser(patientContext);
  if (!patientContext.lastRole) throw new Error('No custom role was created in a previous step');
  await expect(async () => {
    await usersPage.verifyUserRole(user.email, patientContext.lastRole!.name);
  }).toPass({ timeout: 20000 });
});

// ---------------------------------------------------------------------------
// Activation (first-time OTP -> forced password reset -> login)
// ---------------------------------------------------------------------------

When(
  'the new user activates their account with the one-time password from the {string} email',
  async ({ browser, baseURL, patientContext, $testInfo }, mail: string) => {
    const user = requireUser(patientContext);
    if (!patientContext.lastUserAccess) throw new Error('No OTP mail was triggered in a previous step');
    // A scenario activates up to three accounts, each allowed a slow mail;
    // grow the budget by that ceiling so a slow send reads as slow, not as a
    // test-level timeout.
    $testInfo.setTimeout($testInfo.timeout + ACTIVATION_MAIL_TIMEOUT_MS);
    const activated = await activateUserAccount(browser, baseURL, user.email, {
      mail,
      since: patientContext.lastUserAccess.mailSince,
    });
    patientContext.lastUserAccess.password = activated.password;
    if (mail === 'Get Started' && activated.otp) patientContext.lastUserAccess.originalOtp = activated.otp;
  }
);

Then('the new user should not be able to log in with their last password', async ({ browser, baseURL, patientContext }) => {
  const user = requireUser(patientContext);
  const password = patientContext.lastUserAccess?.password;
  if (!password) throw new Error('The new user has not set a password in a previous step');
  const context = await browser.newContext({ baseURL });
  await installAppAssetCache(context, baseURL);
  try {
    await new LoginPage(await context.newPage()).verifyLoginRejected(user.email, password);
  } finally {
    await context.close();
  }
});

// ---------------------------------------------------------------------------
// Row actions: Mark as Inactive / Reactivate
// ---------------------------------------------------------------------------

Then('the {string} row actions for the new user should be {string}', async ({ usersPage, patientContext }, tab: string, actions: string) => {
  const user = requireUser(patientContext);
  const expected = actions.split(',').map((action) => action.trim()).filter(Boolean);
  await expect(async () => {
    await usersPage.verifyRowActions(tab as UserStatusTab, user.email, expected);
  }).toPass({ timeout: 45000 });
});

When('the admin marks the new user as inactive', async ({ usersPage, patientContext }) => {
  const user = requireUser(patientContext);
  lastLifecycleAction = { action: 'Mark as Inactive', ...(await usersPage.markUserInactive(user.email)) };
});

When('the admin reactivates the new user', async ({ usersPage, patientContext }) => {
  const user = requireUser(patientContext);
  // Stamped BEFORE the confirm: this is the action that sends the
  // "Account Reactivation" OTP the next activation has to read.
  patientContext.lastUserAccess = { ...patientContext.lastUserAccess, mailSince: new Date(Date.now() - MAIL_CLOCK_SKEW_MS) };
  lastLifecycleAction = { action: 'Reactivate', ...(await usersPage.reactivateInactiveUser(user.email)) };
});

Then('the confirmation dialog should have warned {string}', async ({}, expected: string) => {
  if (!lastLifecycleAction) throw new Error('No row action was confirmed in a previous step');
  verifyContains(`"${lastLifecycleAction.action}" dialog`, lastLifecycleAction.dialogText, expected);
});

Then('a success message {string} should confirm the row action', async ({}, expected: string) => {
  if (!lastLifecycleAction) throw new Error('No row action was confirmed in a previous step');
  verifyContains(`"${lastLifecycleAction.action}" toast`, lastLifecycleAction.toast, expected);
});

// The reactivation dialog and toast both name the user ("Reactivate QA
// User-abc?" / "QA User-abc has been reactivated."), which a literal in the
// feature file cannot, since the name is generated per run.
Then('the reactivation dialog and success message should name the new user', async ({ patientContext }) => {
  const user = requireUser(patientContext);
  if (!lastLifecycleAction) throw new Error('No row action was confirmed in a previous step');
  const fullName = `${user.firstName} ${user.lastName}`;
  verifyContains('"Reactivate" dialog', lastLifecycleAction.dialogText, `Reactivate ${fullName}?`);
  verifyContains('"Reactivate" toast', lastLifecycleAction.toast, `${fullName} has been reactivated.`);
});

Then('the users list should have switched to the {string} sub-tab', async ({ usersPage }, tab: string) => {
  await expect(async () => {
    await usersPage.verifySelectedTab(tab as UserStatusTab);
  }).toPass({ timeout: 10000 });
});

// ---------------------------------------------------------------------------
// Acting user: a CUSTOM-role user (not Executive Admin) who deactivates and
// reactivates another user.
//
// Read from the Users bundle 2026-09-29: for a target user whose role is not a
// seeded one, the row menu is gated on the ACTOR's permissions
// MARK_USER_INACTIVE ("Mark as Inactive") and REACTIVATE_INACTIVE_USER
// ("Reactivate"). Executive Admin holds both by default; a custom role only
// gets them when its permissions are edited to grant them — which is what the
// edit step below does.
// ---------------------------------------------------------------------------

// The acting user's handles, alive for one scenario. The context itself is the
// `actingUserContext` fixture, which closes it with the scenario.
let actingUser: { email: string; password: string; page: Page | null; usersPage: UsersPage | null } | null = null;

function requireActingUsersPage(): UsersPage {
  if (!actingUser?.usersPage) throw new Error('The acting user has not signed in in a previous step');
  return actingUser.usersPage;
}

When(
  'the admin has edited that custom role to grant {string} under {string}',
  async ({ page, rolePage, usersPage, patientContext }, permissions: string, location: string) => {
    if (!patientContext.lastRole) throw new Error('No custom role was created in a previous step');
    // "<Category> > <Feature>", e.g. "User Management > Users". Scoped by both,
    // because permission captions repeat across categories.
    const [category, feature] = location.split('>').map((part) => part.trim());
    if (!category || !feature) throw new Error(`Expected "<Category> > <Feature>", got "${location}"`);
    const granted = permissions.split(',').map((permission) => permission.trim()).filter(Boolean);

    // Confirmed live 2026-09-29: WHICH toggles gate the row menu depends on the
    // TARGET's role. A custom-role target needs User Management > Users "Mark
    // User as Inactive" / "Reactivate Inactive User"; a seeded admin target
    // needs Admin Management > Admins "Make Admins Inactive" / "Reactivate
    // Inactive Admins"; seeded Billing Officer / Security Privacy Officer need
    // BOTH (menu vs server, see the feature header). The committed catalogue
    // predates the Reactivate toggles.
    await page.goto('/roles', { waitUntil: 'domcontentloaded' });
    await rolePage.openRoleForEditByName(patientContext.lastRole.name);
    for (const permission of granted) {
      await rolePage.togglePermissionScoped(category, feature, permission, true);
    }
    await rolePage.saveRoleEditIfChanged();

    // Re-open to prove the edit was SAVED, not just toggled in the form.
    await rolePage.openRoleForEditByName(patientContext.lastRole.name);
    for (const permission of granted) {
      await rolePage.verifyPermissionStateScoped(category, feature, permission, true);
    }
    // The app keeps this drawer open across in-app navigation, where it then
    // intercepts the next Roles-page click — close it explicitly.
    await rolePage.ensurePanelClosed();

    await page.goto('/users', { waitUntil: 'domcontentloaded' });
    await usersPage.waitForLoaded();
  }
);

// A SEEDED (built-in) role: nothing is created, the user just gets that role.
// `lastRole` is pointed at it so the later role checks read the same way as
// they do for a custom role.
When('the admin adds a new user with the seeded {string} role', async ({ usersPage, patientContext }, role: string) => {
  patientContext.lastRole = { name: role, description: '' };
  patientContext.lastUserAccess = { mailSince: new Date(Date.now() - MAIL_CLOCK_SKEW_MS) };
  const created = await usersPage.createUser({ roles: role });
  patientContext.lastUser = { data: created.user, roles: [role], clinics: created.clinics };
  // Log first: a failed toast check must still leave the address in the log.
  console.log(`[Reactivate] Created seeded "${role}" user ${created.user.email}${created.clinics.length ? ` for clinic ${created.clinics.join(', ')}` : ''}`);
  // Confirmed live 2026-09-29: seeded admin roles get "A set-password link has
  // been sent to their email", the others "OTP sent to email".
  verifyContains('Add User toast', created.toast, 'User registered successfully');
});

When('the new user becomes the acting user', async ({ patientContext }) => {
  const user = requireUser(patientContext);
  const password = patientContext.lastUserAccess?.password;
  if (!password) throw new Error('The acting user has not set a password in a previous step');
  actingUser = { email: user.email, password, page: null, usersPage: null };
  // Free the "new user" slot for the TARGET account the next steps create.
  patientContext.lastUser = undefined;
  patientContext.lastUserAccess = undefined;
  console.log(`[Reactivate] Acting user is ${user.email} (role "${patientContext.lastRole?.name}")`);
});

When('the acting user signs in and opens the Users page', async ({ actingUserContext }) => {
  if (!actingUser) throw new Error('No acting user was chosen in a previous step');
  const page = await actingUserContext.newPage();
  // Before the first navigation — the page sits idle through the admin's own
  // steps, well past the ~5s inactivity logout.
  await installActivityKeepAlive(page);
  const loginPage = new LoginPage(page);
  const result = await loginPage.loginAsUser(actingUser.email, actingUser.password, { forceFresh: true });
  if (result !== 'authenticated') throw new Error(`The acting user could not sign in (${result})`);
  // An account without MFA gets a blocking "Set-up Multifactor Authentication"
  // dialog that intercepts every click behind it.
  await loginPage.dismissMfaSetupReminder();
  await page.goto('/users', { waitUntil: 'domcontentloaded' });
  actingUser.page = page;
  actingUser.usersPage = new UsersPage(page);
  await actingUser.usersPage.waitForLoaded();
});

Then('the acting user should see the {string} row actions {string} for the new user', async ({ patientContext, $testInfo }, tab: string, actions: string) => {
  const user = requireUser(patientContext);
  const expected = actions.split(',').map((action) => action.trim()).filter(Boolean);
  const actingUsersPage = requireActingUsersPage();
  try {
    await expect(async () => {
      await actingUsersPage.verifyRowActions(tab as UserStatusTab, user.email, expected);
    }).toPass({ timeout: 45000 });
  } catch (error) {
    // Playwright's own failure screenshot shows the ADMIN's page, which says
    // nothing about what the acting user was shown — attach theirs.
    if (actingUser?.page) {
      await $testInfo.attach('acting-user-page', { body: await actingUser.page.screenshot(), contentType: 'image/png' }).catch(() => {});
    }
    throw error;
  }
});

When('the acting user marks the new user as inactive', async ({ patientContext }) => {
  const user = requireUser(patientContext);
  lastLifecycleAction = { action: 'Mark as Inactive', ...(await requireActingUsersPage().markUserInactive(user.email)) };
});

When('the acting user reactivates the new user', async ({ patientContext }) => {
  const user = requireUser(patientContext);
  patientContext.lastUserAccess = { ...patientContext.lastUserAccess, mailSince: new Date(Date.now() - MAIL_CLOCK_SKEW_MS) };
  lastLifecycleAction = { action: 'Reactivate', ...(await requireActingUsersPage().reactivateInactiveUser(user.email)) };
});

// ---------------------------------------------------------------------------
// Negative / edge helpers
// ---------------------------------------------------------------------------

When('the admin opens {string} for the new user and cancels it', async ({ usersPage, patientContext }, action: string) => {
  const user = requireUser(patientContext);
  if (action !== 'Mark as Inactive' && action !== 'Reactivate') {
    throw new Error(`Unknown row action "${action}" — expected "Mark as Inactive" or "Reactivate"`);
  }
  await usersPage.cancelRowAction(action, user.email);
});

Then('the new user should not be able to log in with their original one-time password', async ({ browser, baseURL, patientContext }) => {
  const user = requireUser(patientContext);
  const otp = patientContext.lastUserAccess?.originalOtp;
  if (!otp) throw new Error('No original OTP was recorded — this check only applies to an OTP-activated (custom-role) user');
  const context = await browser.newContext({ baseURL });
  await installAppAssetCache(context, baseURL);
  try {
    await new LoginPage(await context.newPage()).verifyLoginRejected(user.email, otp);
  } finally {
    await context.close();
  }
});
