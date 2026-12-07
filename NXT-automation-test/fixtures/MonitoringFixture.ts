import { test as base } from 'playwright-bdd';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { MonitoringPage } from '../pages/MonitoringPage';
import { PatientPage } from '../pages/PatientPage';
import { NavDrawer } from '../pages/NavDrawer';
import { ReportsPage } from '../pages/ReportsPage';
import { createRoleContext } from '../auth/roleContext';

type MonitoringFixtures = {
  monitoringPage: MonitoringPage;

  // Role-scoped fixtures: each role gets its OWN authenticated browser context
  // so a single scenario can act as admin (create the patient) and nurse
  // (monitor it) without sharing cookies. The context is seeded from the saved
  // role session, or self-heals via a fresh login. Requested lazily — a
  // scenario that only needs the nurse never spins up an admin context.
  adminContext: BrowserContext;
  adminPage: Page;
  adminPatientPage: PatientPage;
  adminNavDrawer: NavDrawer;
  // Admin-perspective Monitoring page object — used by every Monitoring_Admin_*.feature file
  // (grid search/filter/sort/pagination/export, and every static detail-view tab) since those
  // scenarios are UI/display verification rather than the actual care-code monitoring workflow,
  // which stays on the Nurse role per CLAUDE.md's role-split rule.
  adminMonitoringPage: MonitoringPage;
  // Reports.feature's dual-role scenarios (admin views/downloads a report,
  // nurse monitors the patient it reports on) reuse this SAME admin context —
  // a report search run from a different context than the one that created
  // the patient would still work (both are Executive_Admin), but keeping every
  // admin-role page object on adminPage avoids the mismatched-context bug
  // CLAUDE.md documents in steps/Monitoring_Nurse.ts's stub-scenario notes.
  adminReportsPage: ReportsPage;

  nurseContext: BrowserContext;
  nursePage: Page;
  nurseNavDrawer: NavDrawer;
  nurseMonitoringPage: MonitoringPage;
  // Nurse-perspective Reports page object. TimeTracking.feature drives the Time Tracking Report
  // as BOTH roles - admin for the bulk of the acceptance criteria, nurse for the role check and
  // the cross-role comparison - and the two must read from their OWN contexts for the comparison
  // to mean anything, hence a second ReportsPage rather than reusing adminReportsPage.
  nurseReportsPage: ReportsPage;
};

async function useRoleContext(
  browser: Browser,
  baseURL: string | undefined,
  role: Parameters<typeof createRoleContext>[1],
  use: (context: BrowserContext) => Promise<void>
) {
  const context = await createRoleContext(browser, role, baseURL);
  await use(context);
  await context.close();
}

export const test = base.extend<MonitoringFixtures>({
  monitoringPage: async ({ page }, use) => {
    await use(new MonitoringPage(page));
  },

  // --- Admin role -----------------------------------------------------------
  adminContext: async ({ browser, baseURL }, use) => {
    await useRoleContext(browser, baseURL, 'Executive_Admin', use);
  },
  adminPage: async ({ adminContext }, use) => {
    await use(await adminContext.newPage());
  },
  adminPatientPage: async ({ adminPage }, use) => {
    await use(new PatientPage(adminPage));
  },
  adminNavDrawer: async ({ adminPage }, use) => {
    await use(new NavDrawer(adminPage));
  },
  adminReportsPage: async ({ adminPage }, use) => {
    await use(new ReportsPage(adminPage));
  },
  adminMonitoringPage: async ({ adminPage }, use) => {
    await use(new MonitoringPage(adminPage));
  },

  // --- Nurse role -----------------------------------------------------------
  nurseContext: async ({ browser, baseURL }, use) => {
    await useRoleContext(browser, baseURL, 'Nurse', use);
  },
  nursePage: async ({ nurseContext }, use) => {
    await use(await nurseContext.newPage());
  },
  nurseNavDrawer: async ({ nursePage }, use) => {
    await use(new NavDrawer(nursePage));
  },
  nurseMonitoringPage: async ({ nursePage }, use) => {
    await use(new MonitoringPage(nursePage));
  },
  nurseReportsPage: async ({ nursePage }, use) => {
    await use(new ReportsPage(nursePage));
  },
});
