import { createBdd } from 'playwright-bdd';
import type { Page } from '@playwright/test';
import { test } from '../fixtures/merge';
import { refreshContextTokens } from '../auth/tokenRefresh';
import { RolePage } from '../pages/RolePage';
import { UsersPage } from '../pages/UsersPage';
import { ensureRbacQaIdentity } from '../utils/rbacQaIdentity';
import { readSharedFixtures } from '../utils/rbacSharedFixtures';
import { discoverDeactivationTarget, ensureRoleManagementTarget } from '../utils/rbacSharedFixtureSetup';
import { provisionRbacReferencePatient } from '../utils/rbacReferencePatientSetup';
import {
  SWEEPABLE_CATEGORIES,
  PERMISSION_CATEGORIES,
  diffCatalogue,
  triplesInCategory,
  tripleKey,
} from '../utils/rolePermissionCatalogue';
import {
  MODULE_CHECKS,
  TOGGLE_CHECKS,
  HIGH_RISK_TOGGLE_KEYS,
  checksForCategory,
  verifiableChecksForCategory,
  partitionByCoGrant,
  partitionByDependency,
  notVerifiable,
  coverageSummary,
  runChecks,
  visibleSidebarRoutes,
  SIDEBAR_ROUTES,
  CheckResult,
  ToggleCheck,
} from '../utils/permissionToggleChecks';
import { bankSweepResults, bankedSweepResults, reportSweepResults } from '../utils/rbacSweepReport';
import { withRoleLock } from '../utils/rbacRoleLock';
import {
  readReferencePatient,
  referencePatientPath,
  referenceNoteTitle,
  monthKey,
  type RbacReferencePatient,
} from '../utils/rbacReferencePatient';
import type { RbacSharedFixtures } from '../utils/rbacSharedFixtures';
import { slotLabel } from '../utils/rbacSlot';
import { highRiskTargetsInCategory, verifyScenarioCoverage } from '../utils/rbacScenarioCoverage';

const { Given, When, Then } = createBdd(test);

// ===========================================================================
// Helpers
// ===========================================================================

/**
 * Applies a permission configuration to this slot's QA role and returns whether
 * a save was needed.
 *
 * `openRoleForEditByName` searches for the role and matches its NAME CELL
 * exactly — load-bearing now that each worker slot owns a differently-suffixed
 * role, since the grid's ordinary row lookup is a substring match and slot 0's
 * name is a prefix of every other slot's. `saveRoleEditIfChanged` skips a save
 * the form would refuse anyway — "Save Changes" is disabled while nothing is
 * dirty, so re-asserting a baseline the role already holds is a normal no-op,
 * not a failure.
 */
async function applyConfiguration(
  rolePage: RolePage,
  roleName: string,
  configure: (rolePage: RolePage) => Promise<void>
): Promise<boolean> {
  await rolePage.openRoleForEditByName(roleName);
  await configure(rolePage);
  return await rolePage.saveRoleEditIfChanged();
}

/** Puts this slot's role back to the all-ON baseline before a configuration. */
async function grantEverySweepableCategory(rolePage: RolePage, roleName: string): Promise<boolean> {
  return await applyConfiguration(rolePage, roleName, async (page) => {
    await page.setCategoriesGrantAll(SWEEPABLE_CATEGORIES, true);
  });
}

/**
 * Reloads the QA user's tab so it picks up the permission change.
 *
 * MEASURED live: a reload is sufficient — the app re-reads the session's
 * permissions on load, so no re-login (and no MFA email round trip) is needed.
 * That measurement is what makes the whole design affordable, and it is what
 * lets the QA session be WORKER-scoped rather than per-scenario. If it ever
 * stops holding, the symptom is every scenario reporting the PREVIOUS
 * configuration's capabilities, and the fix is a forced fresh login here.
 *
 * It doubles as the reset that makes a worker-scoped tab safe to share between
 * scenarios: a reload destroys any MUI dialog or backdrop a previous check left
 * open, so a wedged screen cannot poison the scenarios that follow.
 */
async function refreshUserSession(page: Page): Promise<void> {
  // MINT A FRESH accessToken BEFORE reloading, and treat this as covering a
  // HYPOTHESIS rather than a measured fact - labelled as such deliberately.
  //
  // A permission change reaching an open session on a reload is measured; how
  // soon after the SAVE is not, and a 3-worker run showed the whole
  // all-revoked configuration reading stale (61 mismatches, `expected false,
  // got true`, with the role edit logged `saved: true`). Two explanations fit:
  // the app simply lags, or the permissions ride in the accessToken's claims -
  // in which case NO number of reloads helps until that token is reissued, and
  // the bounded sidebar waits would be papering over a 15-minute window.
  //
  // This costs one POST (`/api/auth/refresh-token`, no credentials and no MFA)
  // and closes the second explanation outright, so the two need not be told
  // apart to be safe. Non-fatal on purpose: if the refresh fails the reload
  // below is still the documented mechanism, and the sidebar waits plus this
  // project's single retry (RBAC_RETRIES) remain the backstop.
  await refreshContextTokens(page.context()).catch(() => false);
  await page.reload({ waitUntil: 'domcontentloaded' });
  // The app paints a boot splash before the sidebar mounts; reading capabilities
  // during that window reports every module as revoked.
  await page.waitForTimeout(6000);
  // Fail loud and immediately if the reload landed back on the login form —
  // that means the session was lost (most likely the app's mouse-inactivity
  // auto-logout; see installActivityKeepAlive) rather than merely re-reading
  // permissions. Left unchecked, every later screen would just read as
  // "unreachable" and the scenario would report a wall of phantom mismatches.
  const onLoginForm = await page.locator('input[name="email"]').first().isVisible().catch(() => false);
  if (onLoginForm) {
    throw new Error(
      `The QA user's session was lost on reload (back on the login form) instead of picking up the ` +
        `new permissions. Most likely the app's mouse-inactivity auto-logout firing mid-scenario — ` +
        `confirm installActivityKeepAlive() is installed on this page before its first navigation.`
    );
  }
}

/** The module-level checks for one category, shaped as ToggleCheck entries. */
function moduleCheckFor(category: string): ToggleCheck[] {
  const module = MODULE_CHECKS[category];
  if (!module || !module.check) return [];
  return [
    {
      category,
      feature: '(module)',
      permission: '(module surface)',
      screen: module.screen,
      check: module.check,
      // Must be carried through, not dropped: the Users module is co-granted by four
      // other categories, and without this the module check asserted /users would
      // vanish when only "User Management" was revoked — a mismatch against a
      // correct app, and the last one left after the co-grant model went in.
      coGrantedBy: module.coGrantedBy,
    },
  ];
}

/**
 * Reloads the QA session until a category's revocation is actually OBSERVABLE,
 * bounded — then returns whether it ever became so.
 *
 * ## The race this closes
 *
 * The design rests on a measured fact: a permission change reaches an open
 * session on a plain RELOAD. True — but it says nothing about how soon after the
 * SAVE, and that gap is real. MEASURED 2026-09-02: the "Billing" configuration
 * saved successfully (`saved: true`) and the QA session, reloaded straight
 * afterwards, still offered every Invoices control — six mismatches reading
 * "should have been REVOKED but is still available". The identical scenario was
 * clean on retry. So the save had landed and the session had simply not caught
 * up yet.
 *
 * ## Why this is not a vacuous wait
 *
 * The obvious version of this — poll until the thing you are about to assert is
 * gone — would guarantee its own assertion and convert a genuine
 * ungated-control defect into a timeout. This deliberately avoids that:
 *
 *   - it polls the MODULE-level signal (a sidebar route), which is a cheap proxy
 *     requiring no navigation, and it does NOT bank that reading as an
 *     observation. Every check, module tier included, is run afterwards by
 *     `runChecks()` against the live page and reports what it then sees;
 *   - the wait is BOUNDED. If the app never gates the module, this returns false
 *     and the checks run anyway, so a real defect still surfaces as a clean
 *     mismatch rather than as a timeout;
 *   - it is skipped entirely where it could not work: a category with no module
 *     check, or one whose module is CO-GRANTED (User Management's `/users` is
 *     granted by four other categories, so it correctly never disappears and
 *     polling for it would always burn the full budget).
 */
async function waitForRevocationToSettle(page: Page, category: string): Promise<boolean> {
  const module = MODULE_CHECKS[category];
  if (!module?.check || module.screen !== 'any' || (module.coGrantedBy ?? []).length) {
    console.log(
      `[RBAC] No navigation-free propagation signal for "${category}" — proceeding on the single reload`
    );
    return false;
  }

  const deadline = Date.now() + 40_000;
  for (let attempt = 1; ; attempt += 1) {
    if (!(await module.check(page).catch(() => false))) {
      console.log(`[RBAC] "${category}" revocation observable in the QA session after ${attempt} reload(s)`);
      return true;
    }
    if (Date.now() >= deadline) {
      // Loud, because this is the one line that tells a reader whether the
      // mismatches below are "the app did not gate it" or "the app had not
      // caught up" - and the checks are about to run either way.
      console.log(
        `[RBAC] "${category}" module surface was STILL present after waiting 40s for the revocation to ` +
          `propagate. Running the checks anyway; if they mismatch, the app is not gating this category ` +
          `rather than merely lagging.`
      );
      return false;
    }
    await refreshUserSession(page);
  }
}

/**
 * Reloads the QA session until its SIDEBAR reaches an expected shape, bounded.
 *
 * The generalisation of waitForRevocationToSettle() to the two baseline
 * configurations, and it exists for the same measured reason — extended in both
 * directions. MEASURED 2026-09-02, on a 3-worker run:
 *
 *   - "every permission category REVOKED" reported **61 mismatches**, all
 *     `expected false, got true`, with the role edit logged `saved: true`. Every
 *     capability was still there because the session had not caught up;
 *   - "every permission category GRANTED" reported 1-2 the other way.
 *
 * Both had passed on earlier runs, which is exactly what a race looks like. The
 * sidebar is the right signal because it is navigation-free and it moves for
 * whole-catalogue changes.
 *
 * NOT vacuous, by the same three properties waitForRevocationToSettle()
 * documents: the reading is never banked as an observation, every check runs
 * afterwards against the live page, and the wait is BOUNDED — so an app that
 * genuinely fails to apply a change yields clean mismatches rather than a
 * timeout.
 */
async function waitForSidebarToSettle(
  page: Page,
  label: string,
  satisfied: (routes: string[]) => boolean,
  expectation: string
): Promise<boolean> {
  const deadline = Date.now() + 40_000;
  for (let attempt = 1; ; attempt += 1) {
    const routes = await visibleSidebarRoutes(page);
    if (satisfied(routes)) {
      console.log(`[RBAC] ${label} visible in the QA session after ${attempt} read(s) — routes: "${routes.join(', ')}"`);
      return true;
    }
    if (Date.now() >= deadline) {
      console.log(
        `[RBAC] ${label} did NOT settle within 40s — expected ${expectation}, sidebar still shows ` +
          `"${routes.join(', ')}". Running the checks anyway; mismatches below mean the app did not ` +
          `apply the change rather than merely lagging.`
      );
      return false;
    }
    await refreshUserSession(page);
  }
}

/** Every verifiable check that does NOT belong to `category`, module tier included. */
function checksOutsideCategory(category: string): ToggleCheck[] {
  return [
    ...TOGGLE_CHECKS.filter((entry) => entry.check !== null && entry.category !== category),
    ...SWEEPABLE_CATEGORIES.filter((other) => other !== category).flatMap(moduleCheckFor),
  ];
}

/**
 * Logs which SHARED reference records this configuration is observing against.
 *
 * The logging is the smaller half of why this exists. The larger half is that
 * every step that runs a broad check set must DECLARE `rbacReferencePatient` and
 * `rbacSharedTargets`, because that declaration is the only thing that provisions
 * them: playwright-bdd puts every fixture a scenario's steps touch on the
 * generated test's parameter list, and Playwright then sets them up before the
 * first step. A step that merely calls a check which reads
 * `readReferencePatient()` internally does NOT request the fixture, so on a cold
 * environment every patient-scoped check would read a null record and report its
 * capability missing — blaming the app for an unprovisioned fixture, which is the
 * exact failure mode this area is built to avoid.
 */
function logReferenceFixtures(
  reference: RbacReferencePatient,
  targets: RbacSharedFixtures,
  slot: number
): void {
  console.log(
    `[RBAC] Observing against reference patient "${reference.fullName}", note ` +
      `"${referenceNoteTitle(reference, slot)}" (${slotLabel(slot)}), deactivation target ` +
      `${targets.deactivationTargetUserId}, role-management target ${targets.roleManagementTargetUserId}`
  );
}

/** Fails a step that was handed a category the catalogue does not know. */
function assertKnownCategory(category: string): void {
  if (!PERMISSION_CATEGORIES.includes(category)) {
    throw new Error(
      `"${category}" is not a permission category. The live catalogue holds: ` +
        `${PERMISSION_CATEGORIES.join(', ')}. An Examples row naming a category that no longer exists ` +
        `would otherwise revoke nothing and then "pass".`
    );
  }
}

// ===========================================================================
// Background
// ===========================================================================

Given('that the admin is logged in and navigated to the Roles Page for the permission sweep', async ({ rbacAdminPage }) => {
  await new RolePage(rbacAdminPage).gotoRolesPage();
});

// ===========================================================================
// Provisioning
// ===========================================================================

/**
 * States, as a scenario, the precondition every other scenario in this area
 * depends on: THIS WORKER'S QA role and user exist and their recorded password
 * works.
 *
 * Idempotent on purpose - a slot's identity is created once per environment and
 * reused forever, so a second run must NOT add a second role or a second user.
 * By the time this step runs the worker-scoped `rbacIdentity` fixture has
 * normally already provisioned it (fixtures are set up before the first step),
 * so this is usually a file read that reports what is there. It is kept as a
 * real step so the scenario still states the precondition it guarantees.
 *
 * The activation flow lives in utils/rbacQaIdentity.ts on top of
 * provisionThrowawayMfaAccount(). That is not a tidy-up: an earlier inline
 * version read the mail with getInitialPasswordFromEmail(), which only
 * understands the INLINE-OTP shape of the activation mail, and this app has been
 * sending the LINK shape - so on any machine that actually had to provision, it
 * timed out reporting "no mail" for a mail that had arrived.
 */
When('the admin ensures the RBAC sweep QA role and user exist', async ({ browser, baseURL, rbacSlot }) => {
  const identity = await ensureRbacQaIdentity({ browser, baseURL, slot: rbacSlot });
  console.log(`[RBAC] ${slotLabel(rbacSlot)} QA identity ready: ${identity.email} (role "${identity.roleName}")`);
});

Then('the QA sweep identity should be usable for a permission sweep', async ({ qaUserPage, rbacIdentity, rbacSlot }) => {
  const routes = await visibleSidebarRoutes(qaUserPage);
  const coverage = coverageSummary();
  console.log(
    `[Verify] QA identity "${rbacIdentity.email}" (${slotLabel(rbacSlot)}) — ` +
      `Expected: at least one reachable module Actual: "${routes.join(', ')}"`
  );
  console.log(
    `[RBAC] Check coverage — ${coverage.verifiable}/${coverage.total} toggles have an automatable signal, ` +
      `${coverage.todo} are recorded as todo; ${coverage.categoriesWithModuleCheck}/${PERMISSION_CATEGORIES.length} ` +
      `categories have a module-level check; high-risk toggles: ${coverage.highRiskVerifiable}/${coverage.highRisk} verifiable`
  );
  if (!routes.length) {
    throw new Error(
      `The QA user authenticated but no gated module is reachable — the sweep would have nothing to observe. ` +
        `If this slot's role was left revoked by an interrupted run, re-run the all-granted baseline scenario.`
    );
  }
});

/**
 * Creates and seeds the reference patient the sweep's patient-scoped checks
 * observe, and REPAIRS an existing one's fixtures.
 *
 * The `rbacReferencePatient` fixture already guarantees a record exists — it
 * provisions on demand, because nothing orders one scenario before another in a
 * parallel project. What this scenario adds is the repair pass: the fixture is a
 * "does a record exist" gate, whereas provisionRbacReferencePatient() re-asserts
 * every seeded fixture (both tag enrolments, the form, the communication, and
 * one note per worker slot) and puts back whatever has gone missing.
 */
When(
  'the admin ensures the RBAC sweep reference patient exists',
  async ({ rbacAdminPage, rbacPatientPage, rbacClinicPage, rbacMonitoringPage }) => {
    // NB no test.setTimeout() here. This is the longest step in the area (patient creation, the
    // Add Program wizard, two clinic tags, a form, the analog time picker, a note per slot), and
    // the chromium-rbac project's own 40-minute ceiling is sized FOR it — so a local
    // setTimeout would only ever LOWER the budget this step needs.
    const record = await provisionRbacReferencePatient({
      adminPage: rbacAdminPage,
      patientPage: rbacPatientPage,
      clinicPage: rbacClinicPage,
      monitoringPage: rbacMonitoringPage,
    });
    console.log(`[RBAC] Reference patient ready: "${record.fullName}"`);
  }
);

/**
 * Proves the seeded fixtures are actually all there before any sweep trusts them.
 *
 * Without this a fixture that silently failed to seed (a form the drawer rejected, an enrolment
 * that did not commit) would surface much later as "this capability is missing" against a fully
 * granted role — blaming the app for the provisioning. Reads as the ADMIN, who provably holds
 * every permission involved, so a false here is a fixture problem and never a permission one.
 */
Then('the RBAC sweep reference patient should carry every seeded fixture', async ({ rbacAdminPage, rbacPatientPage, rbacMonitoringPage, rbacSlot }) => {
  const reference = readReferencePatient();
  if (!reference) {
    throw new Error(`No provisioned reference patient at ${referencePatientPath()} — the provisioning step did not persist one`);
  }

  await rbacAdminPage.goto('/patients', { waitUntil: 'domcontentloaded' });
  await rbacAdminPage.waitForTimeout(3000);
  await rbacPatientPage.openPatientDetailsView(reference.patient);
  await rbacMonitoringPage.isDetailViewOpen();

  await rbacMonitoringPage.openPatientTagsTab();
  const enrolledStatus = await rbacMonitoringPage.getPatientTagStatus(reference.enrolledTagName);
  const unenrolledStatus = await rbacMonitoringPage.getPatientTagStatus(reference.unenrolledTagName);

  await rbacMonitoringPage.openDetailTab('Forms');
  const hasForm = await rbacMonitoringPage.isFormPresent(reference.formName);

  await rbacMonitoringPage.openDetailTab('Communications');
  const hasCommunication = await rbacMonitoringPage.isCommunicationDeleteActionAvailable();

  // THIS WORKER'S note, not "the" note: each slot edits its own, because the
  // "Edit Notes" check writes a probe into the body and reads it back, and two
  // workers sharing one note read each other's value. See referenceNoteTitle().
  const noteTitle = referenceNoteTitle(reference, rbacSlot);
  await rbacMonitoringPage.openNotesPanel();
  const hasNote = await rbacMonitoringPage.isNoteVisible(noteTitle);
  // Closed before the Care Plans read below: the notes panel is a modal drawer whose backdrop
  // would otherwise swallow that tab click and report the care-code cards missing.
  await rbacMonitoringPage.closeNotesPanel();

  // The tab-open failure is CAPTURED, not swallowed. A `.catch(() => {})` here
  // is what turned a stuck notes drawer into "the Care Plans tab renders no
  // care-code cards (is a program still enrolled?)" — a message that sent the
  // reader to the patient's programs when the real cause was a modal backdrop
  // two steps earlier. "Could not reach the screen" and "the screen is empty"
  // are different observations and must report differently.
  let carePlansOpened = true;
  await rbacMonitoringPage.openDetailTab('Care Plans').catch(() => {
    carePlansOpened = false;
  });
  const hasCareCodes = carePlansOpened ? await rbacMonitoringPage.hasCareCodeCards() : false;

  const problems: string[] = [];
  console.log(`[Verify] Reference tag "${reference.enrolledTagName}" — Expected: "Enrolled" Actual: "${enrolledStatus ?? '(no row)'}"`);
  if (enrolledStatus !== 'Enrolled') problems.push(`tag "${reference.enrolledTagName}" reads "${enrolledStatus ?? '(no row)'}", not "Enrolled"`);
  console.log(`[Verify] Reference tag "${reference.unenrolledTagName}" — Expected: "Unenrolled" Actual: "${unenrolledStatus ?? '(no row)'}"`);
  if (unenrolledStatus !== 'Unenrolled') problems.push(`tag "${reference.unenrolledTagName}" reads "${unenrolledStatus ?? '(no row)'}", not "Unenrolled"`);
  console.log(`[Verify] Reference form "${reference.formName}" — Expected: present Actual: "${hasForm}"`);
  if (!hasForm) problems.push(`form "${reference.formName}" is not listed`);
  console.log(
    `[Verify] Reference communication delete affordance (month ${monthKey()}) — ` +
      `Expected: present Actual: "${hasCommunication}"`
  );
  if (!hasCommunication) {
    // Naming the calendar-month rule, because the bare message sent a reader
    // hunting for a permission problem: the app only allows a communication to
    // be deleted within the month it was uploaded, so the usual cause is a
    // fixture that simply aged out rather than anything being revoked.
    problems.push(
      `no communication row offers a Delete action — the app only allows deletion within the calendar ` +
        `month of upload, and this patient's newest communication is from ` +
        `${reference.communicationMonth ?? 'an unrecorded month'} (now ${monthKey()})`
    );
  }
  console.log(`[Verify] Reference note "${noteTitle}" (${slotLabel(rbacSlot)}) — Expected: present Actual: "${hasNote}"`);
  if (!hasNote) problems.push(`note "${noteTitle}" is not listed in the patient's notes panel`);
  console.log(
    `[Verify] Reference care-code cards — Expected: present Actual: "${hasCareCodes}"` +
      (carePlansOpened ? '' : ' (the Care Plans tab could not be opened)')
  );
  if (!carePlansOpened) {
    problems.push(
      'the Care Plans tab could not be opened — something is layered over the detail view ' +
        '(a modal drawer left open by an earlier read is the usual cause), so this says nothing ' +
        "about the patient's programs"
    );
  } else if (!hasCareCodes) {
    problems.push('the Care Plans tab renders no care-code cards (is a program still enrolled?)');
  }

  // Banked and reported together rather than thrown one at a time: a re-provisioning run should
  // learn about every missing fixture in one pass, not rediscover them one scenario at a time.
  if (problems.length) {
    throw new Error(
      `The reference patient "${reference.fullName}" is missing fixtures the sweep depends on. ` +
        `Delete ${referencePatientPath()} and re-run the provisioning scenario:\n  - ${problems.join('\n  - ')}`
    );
  }
});

When('the admin ensures a reference deactivation target user is recorded', async ({ rbacAdminPage, rbacUsersPage, rbacRolePage }) => {
  await discoverDeactivationTarget({ adminPage: rbacAdminPage, usersPage: rbacUsersPage, rolePage: rbacRolePage });
});

/**
 * Proves the recorded target is usable, AS THE QA USER — not as the admin.
 *
 * The sweep's checks run in the QA user's session, and "the admin can see the
 * item" says nothing about whether the QA user can: it is the QA user's own
 * permissions, and the QA user's own identity (the self-row rule), that decide.
 */
Then('the reference deactivation target user should be markable by the QA user', async ({ qaUserPage }) => {
  const record = readSharedFixtures();
  const targetId = record.deactivationTargetUserId;
  if (!targetId) throw new Error('No deactivation target user was recorded by the provisioning step');

  await qaUserPage.goto('/users', { waitUntil: 'domcontentloaded' });
  await qaUserPage.waitForTimeout(4000);
  const usersPage = new UsersPage(qaUserPage);
  // 'Active' EXPLICITLY, for the same reason the role-management calibration
  // below pins 'Pending'. The Users list searches only within the selected
  // status sub-tab, and the QA page is WORKER-scoped — so a scenario that ran
  // earlier on this worker (the role-management calibration, or the "Manage
  // User Roles" check) can leave Pending selected, and this search then looks
  // for an Active user on the wrong tab. MEASURED 2026-09-02: that is what made
  // this scenario report `The QA user cannot see the recorded target user 10926
  // on the Users list` and then pass on retry — order-dependent, so it presents
  // as flake rather than as the tab bug it is.
  await usersPage.openTab('Active');
  await usersPage.selectSearchField('User ID').catch(() => {
    // Best-effort, and deliberately not rethrown. It no-ops when "User ID" is
    // already the selected field, and a genuine failure to switch needs no
    // handling HERE because the next line fills `Search for User ID` BY
    // PLACEHOLDER - so a field that did not switch fails loudly on that
    // locator rather than silently searching the wrong column.
  });
  await qaUserPage.getByPlaceholder('Search for User ID').fill(targetId);
  await qaUserPage.waitForTimeout(2500);

  const present = await usersPage.isUserPresent(targetId, 15000);
  const offered = present ? await usersPage.isMarkInactiveActionAvailable(targetId) : false;
  console.log(
    `[Verify] Deactivation target ${targetId} (role "${record.deactivationTargetRoleName}") — ` +
      `Expected: "row present, Mark as Inactive offered" Actual: "row present: ${present}, offered: ${offered}"`
  );
  if (!present) throw new Error(`The QA user cannot see the recorded target user ${targetId} on the Users list`);
  if (!offered) {
    throw new Error(
      `The QA user does not see "Mark as Inactive" on user ${targetId}. With the all-granted baseline in ` +
        `place that means the target is not gated by "Mark User as Inactive" after all — re-run the ` +
        `provisioning step, and re-read the four-way probe in utils/permissionToggleChecks.ts before ` +
        `treating it as an app defect.`
    );
  }
});

When('the admin ensures a reference role management target user is recorded', async ({ rbacAdminPage, rbacUsersPage }) => {
  await ensureRoleManagementTarget({ adminPage: rbacAdminPage, usersPage: rbacUsersPage });
});

/**
 * Proves the recorded target is usable, AS THE QA USER — same rationale as the
 * deactivation target's own calibration Then: "the admin can open it" says
 * nothing about the QA user's own permissions.
 */
Then('the reference role management target user should be editable by the QA user', async ({ qaUserPage }) => {
  const targetId = readSharedFixtures().roleManagementTargetUserId;
  if (!targetId) throw new Error('No role-management target user was recorded by the provisioning step');

  await qaUserPage.goto('/users', { waitUntil: 'domcontentloaded' });
  await qaUserPage.waitForTimeout(4000);
  const usersPage = new UsersPage(qaUserPage);
  // 'Pending', not the page's default 'Active' tab: the target is never
  // activated by design, so it permanently lives on the Pending sub-tab, and
  // the list only searches within whichever sub-tab is currently selected —
  // MEASURED 2026-08-31, a real bug this fixes (see openUserDetailById's
  // comment in utils/permissionToggleChecks.ts for the full story of how it
  // stayed hidden under direct-URL recon).
  await usersPage.openTab('Pending');
  await usersPage.selectSearchField('User ID').catch(() => {
    // Best-effort, and deliberately not rethrown. It no-ops when "User ID" is
    // already the selected field, and a genuine failure to switch needs no
    // handling HERE because the next line fills `Search for User ID` BY
    // PLACEHOLDER - so a field that did not switch fails loudly on that
    // locator rather than silently searching the wrong column.
  });
  await qaUserPage.getByPlaceholder('Search for User ID').fill(targetId);
  await qaUserPage.waitForTimeout(2500);

  const present = await usersPage.isUserPresent(targetId, 15000);
  if (!present) throw new Error(`The QA user cannot see the recorded target user ${targetId} on the Pending tab`);

  await usersPage.openUserDetails(targetId);
  if (!(await usersPage.isUserDetailViewOpen())) {
    throw new Error(`The QA user could not open the detail view for target user ${targetId}`);
  }
  await usersPage.openDetailTab('User Details');
  await usersPage.openEditUser();
  const canOpen = await usersPage.canOpenEditUserRoleDropdown();
  await usersPage.cancelEditUser();

  console.log(
    `[Verify] Role-management target ${targetId} — Expected: "Role dropdown opens" Actual: "${canOpen}"`
  );
  if (!canOpen) {
    throw new Error(
      `The QA user cannot open the Role dropdown on target user ${targetId} even with the all-granted ` +
        `baseline in place — that means the check itself is broken (wrong selector, or the target user ` +
        `is not what it should be), not that the app is denying a granted permission.`
    );
  }
});

// ===========================================================================
// Catalogue and scenario drift
// ===========================================================================

Then('the live permission catalogue should match the committed catalogue', async ({ rbacRolePage, rbacIdentity }) => {
  await rbacRolePage.openRoleForEditByName(rbacIdentity.roleName);
  const live = await rbacRolePage.getPermissionCatalogue();
  const differences = diffCatalogue(live);
  const liveCount = Object.values(live).reduce(
    (total, features) => total + Object.values(features).reduce((sum, permissions) => sum + permissions.length, 0),
    0
  );
  console.log(
    `[Verify] Permission catalogue — Expected: ${TOGGLE_CHECKS.length} toggles matching utils/rolePermissionCatalogue.ts ` +
      `Actual: ${liveCount} toggles, ${differences.length} difference(s)`
  );
  await rbacRolePage.ensurePanelClosed();
  if (differences.length) {
    throw new Error(
      `The live permission panel no longer matches utils/rolePermissionCatalogue.ts. ` +
        `Until the catalogue is updated, the differing toggles are NOT swept:\n${differences.join('\n')}`
    );
  }
});

/**
 * Fails when a category exists that no scenario covers.
 *
 * The Examples tables in this area's feature files are the ONE place the
 * category list is duplicated, and they have to be: the Playwright report gets
 * its per-category rows from them, and Gherkin cannot read a TypeScript array.
 * So the duplication is made safe the same way `diffCatalogue()` makes the
 * committed permission catalogue safe — by reading the live source of truth and
 * failing on drift, rather than by trusting two lists to be edited together.
 */
Then('every permission category should have its own revocation scenario', async () => {
  const problems = verifyScenarioCoverage();
  console.log(
    `[Verify] Scenario coverage — Expected: every category and every high-risk category has a scenario ` +
      `Actual: ${problems.length} gap(s)`
  );
  if (problems.length) {
    throw new Error(
      `The RBAC feature files no longer cover the permission catalogue. Add or remove the Examples ` +
        `rows named below, then re-run:\n  - ${problems.join('\n  - ')}`
    );
  }
});

// ===========================================================================
// Role configuration
// ===========================================================================

Given('the QA sweep role has every permission category granted', async ({ rbacRolePage, rbacIdentity }) => {
  await withRoleLock('grant all categories', async () => {
    const saved = await grantEverySweepableCategory(rbacRolePage, rbacIdentity.roleName);
    console.log(`[RBAC] All ${SWEEPABLE_CATEGORIES.length} sweepable categories granted on "${rbacIdentity.roleName}" (saved: ${saved})`);
  });
});

Given('the QA sweep role has every permission category revoked', async ({ rbacRolePage, rbacIdentity }) => {
  await withRoleLock('revoke all categories', async () => {
    const saved = await applyConfiguration(rbacRolePage, rbacIdentity.roleName, async (rolePage) => {
      await rolePage.setCategoriesGrantAll(PERMISSION_CATEGORIES, false);
    });
    console.log(`[RBAC] All ${PERMISSION_CATEGORIES.length} categories revoked on "${rbacIdentity.roleName}" (saved: ${saved})`);
  });
});

/**
 * Puts this slot's role back to the all-granted baseline.
 *
 * Not tidiness — correctness for the NEXT scenario this worker runs. Scenarios
 * are independent and each starts by asserting the all-ON baseline, but one that
 * ends revoked would leave the provisioning scenario's "at least one module is
 * reachable" check failing against a perfectly healthy app if it happened to run
 * next.
 */
Then('the QA sweep role is restored to the all-granted baseline', async ({ rbacRolePage, rbacIdentity }) => {
  await withRoleLock('restore all-granted baseline', async () => {
    const saved = await grantEverySweepableCategory(rbacRolePage, rbacIdentity.roleName);
    console.log(`[RBAC] Restored the all-granted baseline on "${rbacIdentity.roleName}" (saved: ${saved})`);
  });
});

When('the QA user session is refreshed', async ({ qaUserPage }) => {
  await refreshUserSession(qaUserPage);
});

// ===========================================================================
// Calibration — everything on, then everything off
// ===========================================================================

When(
  'the QA user capabilities are checked with every permission granted',
  async ({ qaUserPage, patientContext, rbacReferencePatient, rbacSharedTargets, rbacSlot }) => {
    logReferenceFixtures(rbacReferencePatient, rbacSharedTargets, rbacSlot);
    await waitForSidebarToSettle(
      qaUserPage,
      'the all-granted baseline',
      (routes) => SIDEBAR_ROUTES.every((route) => routes.includes(route)),
      `every gated route (${SIDEBAR_ROUTES.join(', ')})`
    );
    const verifiable = TOGGLE_CHECKS.filter((entry) => entry.check !== null);
    bankSweepResults(
      patientContext,
      await runChecks(qaUserPage, [...verifiable, ...SWEEPABLE_CATEGORIES.flatMap(moduleCheckFor)], true)
    );
  }
);

/**
 * The calibration half of the sweep, and the reason it runs at all.
 *
 * If a check reports "absent" with EVERYTHING granted, the CHECK is wrong, not
 * the app — and every revoked-direction observation that check makes elsewhere
 * is then a vacuous pass. This scenario is what stops a broken check from
 * quietly reporting success for the rest of the run.
 */
Then('every mapped permission should be available', async ({ patientContext }) => {
  await reportSweepResults(bankedSweepResults(patientContext), 'every permission category granted');
});

When(
  'the QA user capabilities are checked with every permission revoked',
  async ({ qaUserPage, patientContext, rbacReferencePatient, rbacSharedTargets, rbacSlot }) => {
    logReferenceFixtures(rbacReferencePatient, rbacSharedTargets, rbacSlot);
    await waitForSidebarToSettle(
      qaUserPage,
      'the all-revoked configuration',
      (routes) => routes.length === 0,
      'no gated route at all'
    );
    const verifiable = TOGGLE_CHECKS.filter((entry) => entry.check !== null);
    bankSweepResults(
      patientContext,
      await runChecks(qaUserPage, [...verifiable, ...SWEEPABLE_CATEGORIES.flatMap(moduleCheckFor)], false)
    );
  }
);

Then('no mapped permission should be available', async ({ patientContext }) => {
  await reportSweepResults(bankedSweepResults(patientContext), 'every permission category revoked');
});

// ===========================================================================
// Leave one CATEGORY out — one scenario per category
// ===========================================================================

/**
 * Revokes exactly one category on this slot's role.
 *
 * The all-ON baseline is re-asserted by the scenario's own `Given` immediately
 * before this, so the only difference between configurations is the one
 * revocation — which is what makes the observation attributable.
 */
When('the admin revokes the {string} permission category', async ({ rbacRolePage, rbacIdentity }, category: string) => {
  assertKnownCategory(category);
  await withRoleLock(`revoke category "${category}"`, async () => {
    const saved = await applyConfiguration(rbacRolePage, rbacIdentity.roleName, async (rolePage) => {
      await rolePage.toggleGrantAllPermissions(category, false);
    });
    console.log(`[RBAC] Configuration: everything ON except "${category}" (saved: ${saved})`);
  });
});

/**
 * Observes BOTH halves of the leave-one-category-out assertion.
 *
 * 1. the revoked category's own capabilities must be gone — EXCEPT any that
 *    another still-granted category also grants. Measured: revoking only
 *    "User Management" leaves /users in place because four *-Management
 *    categories grant it too, so asserting its absence would be a mismatch
 *    against a correct app.
 * 2. nothing else may have gone with them. This half is what catches over-broad
 *    revocation — the higher-value bug class, and the one a single-category-ON
 *    design cannot see at all. It is also why a category with NO automatable
 *    signal of its own still earns a scenario: its own toggles report as `todo`,
 *    but the "nothing else went with them" half is a real assertion.
 */
When(
  'the QA user capabilities are checked against the {string} revocation',
  async (
    { qaUserPage, patientContext, rbacReferencePatient, rbacSharedTargets, rbacSlot },
    category: string
  ) => {
    assertKnownCategory(category);
    logReferenceFixtures(rbacReferencePatient, rbacSharedTargets, rbacSlot);
    // The scenario's own `And the QA user session is refreshed` has already
    // reloaded once; this waits for the revocation to actually become visible
    // when there is a cheap signal for it. See waitForRevocationToSettle() for
    // why it cannot make the assertions below vacuous.
    await waitForRevocationToSettle(qaUserPage, category);
    const own = [...verifiableChecksForCategory(category), ...moduleCheckFor(category)];
    const stillGranted = SWEEPABLE_CATEGORIES.filter((other) => other !== category);
    const { revocable, blocked } = partitionByCoGrant(own, stillGranted);

    bankSweepResults(patientContext, await runChecks(qaUserPage, revocable, false));
    for (const { entry, by } of blocked) {
      bankSweepResults(
        patientContext,
        notVerifiable([entry], false, `also granted by ${by.join(', ')}, still granted in this configuration`)
      );
    }
    // The category's own toggles that have no check are recorded as `todo` in
    // every configuration, so the report can never imply they were covered.
    bankSweepResults(
      patientContext,
      await runChecks(qaUserPage, checksForCategory(category).filter((entry) => entry.check === null), false)
    );
    // The "nothing else went with them" half, MINUS anything that legitimately
    // depends on the category just revoked. See `dependsOnCategories`: without
    // this split, a capability the app correctly removes reads as over-broad
    // revocation.
    const { observable, dependent } = partitionByDependency(checksOutsideCategory(category), category);
    bankSweepResults(patientContext, await runChecks(qaUserPage, observable, true));
    for (const { entry, on } of dependent) {
      bankSweepResults(
        patientContext,
        notVerifiable([entry], true, `depends on "${on}", which is the category revoked in this configuration`)
      );
    }
  }
);

Then(
  'only the {string} permissions should have been removed',
  async ({ patientContext }, category: string) => {
    await reportSweepResults(bankedSweepResults(patientContext), `revoked category "${category}"`);
  }
);

// ===========================================================================
// Leave one HIGH-RISK PERMISSION out — one scenario per category
// ===========================================================================

/**
 * Walks this category's high-risk permissions one at a time, revoking each on
 * its own and asserting that ONLY it disappeared.
 *
 * This is the granularity tier, and it is the only one that can catch the bug
 * class that matters most here: a Delete/Void/Export permission whose control
 * survives being revoked. The category tier provably cannot see it — revoking a
 * whole category removes the surrounding screen too, so "Delete Files is gone"
 * is indistinguishable from "the File Vault is gone".
 *
 * Grouped per CATEGORY rather than one scenario per permission because that is
 * the unit the report is organised around; the individual permission is still
 * named on its own report node (utils/permissionToggleChecks.ts opens one per
 * observation) and in its own soft-assertion message.
 */
When(
  'the admin revokes each high-risk {string} permission in turn and checks the QA user capabilities',
  async (
    {
      rbacRolePage,
      rbacIdentity,
      qaUserPage,
      patientContext,
      rbacReferencePatient,
      rbacSharedTargets,
      rbacSlot,
    },
    category: string
  ) => {
    assertKnownCategory(category);
    logReferenceFixtures(rbacReferencePatient, rbacSharedTargets, rbacSlot);
    // Each target costs a baseline re-assert, a scoped revoke, a save, a reload
    // and its own plus sibling checks — and Clinic Management has six of them,
    // two of which do a real file upload/cleanup round trip. The budget comes
    // from the chromium-rbac project's ceiling; a local setTimeout would only
    // narrow it.
    const targets = highRiskTargetsInCategory(category);
    if (!targets.length) {
      throw new Error(
        `"${category}" has no high-risk permission with an automatable check, so this scenario would ` +
          `observe nothing. Remove its Examples row — the drift scenario ("every permission category ` +
          `should have its own revocation scenario") lists which categories belong here.`
      );
    }

    // The category's high-risk toggles WITHOUT a check still get recorded, so
    // the report never implies they were covered.
    const uncovered = TOGGLE_CHECKS.filter(
      (entry) =>
        entry.category === category && HIGH_RISK_TOGGLE_KEYS.includes(tripleKey(entry)) && entry.check === null
    );
    bankSweepResults(patientContext, await runChecks(qaUserPage, uncovered, false));

    for (const target of targets) {
      console.log(`\n[RBAC] === configuration: everything ON except "${tripleKey(target)}" ===`);
      const saved = await withRoleLock(`revoke "${tripleKey(target)}"`, async () => {
        await grantEverySweepableCategory(rbacRolePage, rbacIdentity.roleName);
        return await applyConfiguration(rbacRolePage, rbacIdentity.roleName, async (rolePage) => {
          await rolePage.togglePermissionScoped(target.category, target.feature, target.permission, false);
        });
      });
      if (!saved) {
        console.log(`[RBAC] "${tripleKey(target)}" was already off after the baseline — recording as not verifiable`);
        bankSweepResults(patientContext, [
          {
            category: target.category,
            feature: target.feature,
            permission: target.permission,
            outcome: 'not-verifiable',
            expected: false,
            actual: null,
            screenReachable: false,
            detail: 'The baseline did not leave this permission ON, so revoking it changed nothing',
          } as CheckResult,
        ]);
        continue;
      }
      await refreshUserSession(qaUserPage);

      // Just this one capability gone...
      bankSweepResults(patientContext, await runChecks(qaUserPage, [target], false));
      // ...and its SIBLINGS in the same feature group still present. That is the
      // granularity assertion, and the reason a whole-category revocation cannot
      // substitute for it.
      const siblings = triplesInCategory(target.category)
        .filter((triple) => triple.feature === target.feature && triple.permission !== target.permission)
        .map((triple) => TOGGLE_CHECKS.find((entry) => tripleKey(entry) === tripleKey(triple)))
        .filter((entry): entry is ToggleCheck => !!entry && entry.check !== null);
      if (siblings.length) {
        bankSweepResults(patientContext, await runChecks(qaUserPage, siblings, true));
      }
    }
  }
);

Then(
  'revoking each high-risk {string} permission should have removed only that permission',
  async ({ patientContext }, category: string) => {
    await reportSweepResults(
      bankedSweepResults(patientContext),
      `leave-one-out over high-risk "${category}" permissions`
    );
  }
);
