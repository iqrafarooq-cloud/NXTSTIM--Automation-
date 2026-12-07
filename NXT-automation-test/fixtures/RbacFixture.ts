import { test as base } from 'playwright-bdd';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { RolePage } from '../pages/RolePage';
import { UsersPage } from '../pages/UsersPage';
import { PatientPage } from '../pages/PatientPage';
import { ClinicPage } from '../pages/ClinicPage';
import { MonitoringPage } from '../pages/MonitoringPage';
import { LoginPage } from '../pages/LoginPage';
import { createRoleContext } from '../auth/roleContext';
import { attachTokenKeepAlive } from '../auth/tokenRefresh';
import { RbacTestIdentity, persistedTestUserPath } from '../utils/rbacTestIdentity';
import { ensureRbacQaIdentity } from '../utils/rbacQaIdentity';
import { ensureRbacReferencePatient } from '../utils/rbacReferencePatientSetup';
import { ensureRbacSharedTargets } from '../utils/rbacSharedFixtureSetup';
import type { RbacReferencePatient } from '../utils/rbacReferencePatient';
import type { RbacSharedFixtures } from '../utils/rbacSharedFixtures';
import { declareSlotIndex, slotLabel, MAX_RBAC_SLOTS } from '../utils/rbacSlot';
import { installActivityKeepAlive } from '../utils/activityKeepAlive';

/**
 * Fixtures for the RBAC permission sweep.
 *
 * Each scenario needs TWO live sessions: an Executive_Admin one that edits a
 * role's permissions, and the QA user's own one that observes what those
 * permissions changed. Same shape as MonitoringFixture's admin/nurse pair, with
 * two differences that matter.
 *
 * ## 1. The QA session is WORKER-scoped, not test-scoped
 *
 * It used to be per-scenario, which was affordable when the whole area was two
 * enormous scenarios. Broken into ~28, a per-scenario `loginAsUser(…, {
 * forceFresh: true })` would mean ~28 full credential logins per run — the
 * single most expensive and most failure-prone thing this suite does.
 *
 * A worker-scoped context pays it ONCE per worker and reuses the tab, which is
 * exactly what the sweep's central measurement makes safe: a permission change
 * reaches an already-open session on a plain RELOAD — no re-login, no MFA round
 * trip. Every configuration is therefore `reload()`, and `attachTokenKeepAlive`
 * keeps the 15-minute accessToken refreshed underneath a session that now lives
 * for the worker's whole run.
 *
 * A reload is also what makes the shared tab safe against itself: it destroys
 * any MUI dialog or backdrop a previous scenario's check left open, so one
 * wedged screen cannot poison the rest of the worker's scenarios.
 *
 * ## 2. Everything shared is provisioned ON DEMAND, never assumed
 *
 * `rbacIdentity`, `rbacReferencePatient` and `rbacSharedTargets` all CREATE what
 * they name if this environment has never had it. That is not convenience, it is
 * the only correct shape here, for two compounding reasons:
 *
 *   - all three records live under `testData/`, which is entirely gitignored
 *     (CLAUDE.md known-quirk #2), so no fresh clone has any of them;
 *   - the scenarios run fullyParallel, so NOTHING orders a provisioning
 *     scenario before a consuming one. "Run the provisioning scenario first" is
 *     not an instruction this project can honour.
 *
 * A guard that throws instead of provisioning was a measured deadlock here once
 * already (2026-09-02): playwright-bdd declares every fixture ANY step of a
 * scenario touches, and Playwright sets them all up BEFORE the first step, so
 * the provisioning scenario's own fixtures threw before its `When` could create
 * anything.
 */
type RbacWorkerFixtures = {
  /**
   * Which QA role/user this worker owns. See utils/rbacSlot.ts — the whole
   * parallel design rests on this being Playwright's `parallelIndex`.
   */
  rbacSlot: number;
  /** This slot's QA role + user, provisioned on first use. */
  rbacIdentity: RbacTestIdentity;
  /** The shared reference patient every patient-scoped check observes. */
  rbacReferencePatient: RbacReferencePatient;
  /** The shared reference target users the Users-module checks act on. */
  rbacSharedTargets: RbacSharedFixtures;
  qaUserContext: BrowserContext;
  qaUserPage: Page;
};

type RbacFixtures = {
  rbacAdminContext: BrowserContext;
  rbacAdminPage: Page;
  rbacRolePage: RolePage;
  rbacUsersPage: UsersPage;
  // Provisioning-only: the reference patient is created and seeded by the ADMIN
  // (see utils/rbacReferencePatient.ts for what it guarantees and why). All
  // three sit on rbacAdminPage, so they share its keep-alive and its session.
  rbacPatientPage: PatientPage;
  rbacClinicPage: ClinicPage;
  rbacMonitoringPage: MonitoringPage;
};

/**
 * The base URL, read from the environment rather than from Playwright's own
 * `baseURL` fixture.
 *
 * Not a shortcut: `baseURL` is a test-scoped option, and a worker-scoped fixture
 * may not depend on a test-scoped one. Same default as
 * configs/playwright.config.ts computes, so the two cannot disagree.
 */
function envBaseURL(): string | undefined {
  return process.env.BASE_URL || undefined;
}

export const test = base.extend<RbacFixtures, RbacWorkerFixtures>({
  rbacSlot: [
    async ({}, use, workerInfo) => {
      const slot = workerInfo.parallelIndex;
      if (slot >= MAX_RBAC_SLOTS) {
        // Reachable only if the project's worker count escapes the clamp in
        // configs/playwright.config.ts. Failing loudly here beats the silent
        // alternative: this slot would have no per-slot note on the reference
        // patient, so "Special Notes → Edit Notes" would look like an app
        // defect on this worker and nowhere else.
        throw new Error(
          `This worker has parallel index ${slot}, but the RBAC area supports ${MAX_RBAC_SLOTS} slots ` +
            `(MAX_RBAC_SLOTS in utils/rbacSlot.ts). The chromium-rbac project is supposed to clamp its ` +
            `worker count to that — check RBAC_WORKERS/PARALLEL and the clamp in configs/playwright.config.ts.`
        );
      }
      // Published so code with no access to fixtures can read it — the one
      // capability check that writes to its own per-slot fixture needs it. The
      // env var Playwright sets is authoritative; this is the cross-check.
      declareSlotIndex(slot);
      const fromEnv = Number(process.env.TEST_PARALLEL_INDEX);
      if (Number.isInteger(fromEnv) && fromEnv !== slot) {
        throw new Error(
          `Slot disagreement: workerInfo.parallelIndex is ${slot} but TEST_PARALLEL_INDEX is ${fromEnv}. ` +
            `Code outside a fixture resolves the slot from the env var, so these must agree or two workers ` +
            `can end up editing one role.`
        );
      }
      console.log(`[RBAC] Worker on ${slotLabel(slot)}`);
      await use(slot);
    },
    { scope: 'worker' },
  ],

  rbacIdentity: [
    async ({ browser, rbacSlot }, use) => {
      await use(await ensureRbacQaIdentity({ browser, baseURL: envBaseURL(), slot: rbacSlot }));
    },
    { scope: 'worker' },
  ],

  rbacReferencePatient: [
    async ({ browser, rbacSlot }, use) => {
      // The slot is passed because the patient carries ONE NOTE PER SLOT, and a
      // record that exists without this worker's note is not usable by it — see
      // ensureRbacReferencePatient().
      await use(await ensureRbacReferencePatient({ browser, baseURL: envBaseURL(), slot: rbacSlot }));
    },
    { scope: 'worker' },
  ],

  rbacSharedTargets: [
    async ({ browser }, use) => {
      await use(await ensureRbacSharedTargets({ browser, baseURL: envBaseURL() }));
    },
    { scope: 'worker' },
  ],

  // Deliberately NOT createUserContext(): the sweep wants the login to happen on
  // a page it keeps, so the same tab can be reloaded per configuration.
  qaUserContext: [
    async ({ browser }, use) => {
      const context = await browser.newContext({ baseURL: envBaseURL() });
      // This context now lives for the worker's ENTIRE run, well past the
      // accessToken's measured 15-minute life, so it needs the same Node-side
      // refresh timer long role-scoped scenarios use. Without it every scenario
      // after the first ~15 minutes would read as "no module is reachable" and
      // blame the permissions under test.
      attachTokenKeepAlive(context, 'rbac-qa-user');
      await use(context);
      await context.close();
    },
    { scope: 'worker' },
  ],

  qaUserPage: [
    async ({ qaUserContext, rbacIdentity, rbacSlot }, use) => {
      const page = await qaUserContext.newPage();
      // Must be installed before the first navigation (the login itself) — see
      // installActivityKeepAlive. This page sits idle for entire multi-second
      // admin role-edit operations, and the sweep's own checks read and navigate
      // without ever moving a real mouse, so without this the QA session can be
      // auto-logged-out mid-scenario with no recovery path.
      await installActivityKeepAlive(page);
      // SESSION REUSE, deliberately — this used to pass `forceFresh: true`.
      //
      // The old reasoning was that a stored session carries the app's persisted
      // permission stores from whenever it was saved, and this context's whole
      // job is to observe permission changes. That concern is real but it is
      // bounded, and the reload below closes it completely; what it was costing
      // was not.
      //
      // MEASURED: this account answers an EMAIL MFA challenge, so every fresh
      // login is an IMAP round trip against the most failure-prone dependency in
      // this suite — and with the login worker-scoped, that is one per worker per
      // run, every run. It sank three separate runs on 2026-09-02 alone: two
      // `Timed out after 60000ms waiting for MFA code email`, and one bare
      // `read ECONNRESET` when the IMAP connection dropped mid-read. None of
      // those say anything about a permission, and all of them land as red rows
      // in a permission report.
      //
      // loginAsUser() degrades gracefully: it restores a stored session when one
      // is valid and falls back to the full credential + MFA flow when it is not,
      // so the mailbox is still there when it is genuinely needed.
      const result = await new LoginPage(page).loginAsUser(rbacIdentity.email, rbacIdentity.password);
      if (result !== 'authenticated') {
        // Naming the file and the gesture, because "re-provision" is not
        // obvious: there is no command for it, and a record is only ever
        // rewritten when it is ABSENT (see ensureRbacQaIdentity - it
        // deliberately does not re-provision on a login failure, or one flaky
        // login would strand another undeletable user on the shared tenant). A
        // record copied from another machine, or one whose account was
        // deactivated, lands here.
        throw new Error(
          `The ${slotLabel(rbacSlot)} QA user "${rbacIdentity.email}" could not authenticate (${result}). ` +
            `An activation OTP expires 2 days after the account is created. If this persists, delete ` +
            `${persistedTestUserPath(rbacSlot)} and re-run — the rbacIdentity fixture provisions a fresh ` +
            `role and user when that file is missing.`
        );
      }
      // ONE reload before any scenario sees this page, and it is what makes
      // session reuse safe rather than merely cheap. A restored snapshot brings
      // back the app's persisted permission stores (`nxtstim:ROLES` and friends)
      // as they were when it was saved; the app re-reads permissions on load, so
      // a single reload here guarantees every scenario starts from server truth
      // no matter which path authenticated it. Cheap at once per worker.
      await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => undefined);
      await page.waitForTimeout(6000);
      await use(page);
    },
    { scope: 'worker' },
  ],

  rbacAdminContext: async ({ browser, baseURL }, use) => {
    await useRoleContext(browser, baseURL, use);
  },
  rbacAdminPage: async ({ rbacAdminContext }, use) => {
    const page = await rbacAdminContext.newPage();
    // Must be installed before the first navigation — see installActivityKeepAlive.
    // The admin page sits idle (real mouse-wise) while every check runs on the
    // OTHER (qaUser) page, which is well past the measured ~5.1s inactivity
    // threshold.
    await installActivityKeepAlive(page);
    await use(page);
  },
  rbacRolePage: async ({ rbacAdminPage }, use) => {
    await use(new RolePage(rbacAdminPage));
  },
  rbacUsersPage: async ({ rbacAdminPage }, use) => {
    await use(new UsersPage(rbacAdminPage));
  },
  rbacPatientPage: async ({ rbacAdminPage }, use) => {
    await use(new PatientPage(rbacAdminPage));
  },
  rbacClinicPage: async ({ rbacAdminPage }, use) => {
    await use(new ClinicPage(rbacAdminPage));
  },
  rbacMonitoringPage: async ({ rbacAdminPage }, use) => {
    await use(new MonitoringPage(rbacAdminPage));
  },
});

async function useRoleContext(
  browser: Browser,
  baseURL: string | undefined,
  use: (context: BrowserContext) => Promise<void>
) {
  const context = await createRoleContext(browser, 'Executive_Admin', baseURL);
  await use(context);
  await context.close();
}
