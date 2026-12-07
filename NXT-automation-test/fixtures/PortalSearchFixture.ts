import { test as base } from 'playwright-bdd';
import { PortalSearchPage } from '../pages/PortalSearchPage';
import { ReportsPage } from '../pages/ReportsPage';

type PortalSearchFixtures = {
  portalSearchPage: PortalSearchPage;
  // ReportsPage on the scenario's own `page` - MonitoringFixture's adminReportsPage lives in a
  // separate admin context, while PortalSearch drives everything in the one logged-in page.
  portalReportsPage: ReportsPage;
};

export const test = base.extend<PortalSearchFixtures>({
  portalSearchPage: async ({ page }, use) => {
    const portalSearchPage = new PortalSearchPage(page);
    await use(portalSearchPage);
    // The list screens' selected Search By field and typed term PERSIST per account (confirmed live
    // 2026-11-05), so a scenario that leaves Monitoring on "Email" breaks every other feature file
    // that types into `input[placeholder="Search for Username"]`. Restore the surface's defaults
    // even when the scenario failed; best-effort, because a failed page may no longer be usable.
    if (portalSearchPage.hasOpenedSurface() && !page.isClosed()) {
      await portalSearchPage.restoreDefaults().catch((error) => {
        console.log(`[PortalSearch] could not restore the search defaults after the scenario: ${String(error).split('\n')[0]}`);
      });
    }
  },
  portalReportsPage: async ({ page }, use) => {
    await use(new ReportsPage(page));
  },
});
