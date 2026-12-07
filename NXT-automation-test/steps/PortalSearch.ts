import { createBdd, DataTable } from 'playwright-bdd';
import type { Page } from '@playwright/test';
import { test } from '../fixtures/merge';
import type { NavDrawer } from '../pages/NavDrawer';
import type { ClinicPage } from '../pages/ClinicPage';
import type { MonitoringPage, MonitoringDetailTab } from '../pages/MonitoringPage';
import type { UsersPage } from '../pages/UsersPage';
import type { ReportsPage } from '../pages/ReportsPage';
import type { PortalSearchPage } from '../pages/PortalSearchPage';
import { isPortalSearchSurface, PortalSearchSurface, PORTAL_SEARCH_SURFACES } from '../utils/portalSearch.data';
import {
  portalSearchClinic,
  portalSearchClinicMonthlyGoalReport,
  portalSearchCodesProgressMonthName,
  portalSearchCommunicationUserEmail,
  portalSearchFileVaultClinic,
  portalSearchLoginHistoryUserEmail,
  portalSearchMassDataReport,
  portalSearchMonitoringReport,
  portalSearchPatient,
  portalSearchReportClinic,
} from '../utils/portalSearchReferences';

const { Given, When, Then } = createBdd(test);

/**
 * The reference communication's ticket. Letters and digits only: a hyphen anywhere disables the
 * Add Communication form (confirmed app defect, see MonitoringPage.AddCommunicationInput).
 */
const PORTAL_SEARCH_TICKET_NUMBER = 'PORTALSEARCH1';

type Openers = {
  page: Page;
  navDrawer: NavDrawer;
  clinicPage: ClinicPage;
  monitoringPage: MonitoringPage;
  usersPage: UsersPage;
  portalReportsPage: ReportsPage;
  portalSearchPage: PortalSearchPage;
};

/** Reaches a detail view by its own address, after looking its record up through the list search. */
async function gotoRecord(f: Openers, path: string): Promise<void> {
  await f.page.goto(path, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await f.navDrawer.waitForAppBoot();
}

async function openClinicTab(f: Openers, clinicName: string, tab: 'Supervisor' | 'Nurses' | 'Patient Tags' | 'File Vault' | 'Payments', surface: PortalSearchSurface): Promise<void> {
  const id = await f.portalSearchPage.lookUpRecordId('Clinics', () => f.navDrawer.gotoClinicsPage(), 'Clinic Name', clinicName);
  await f.portalSearchPage.openSurface(surface, async () => {
    await gotoRecord(f, `/clinics/${id}`);
    if (tab === 'Payments') {
      await f.clinicPage.openDetailTab('Billing');
      await f.clinicPage.openBillingSubTab('Payments');
    } else {
      await f.clinicPage.openDetailTab(tab);
    }
  });
}

async function openPatientTab(f: Openers, tab: MonitoringDetailTab, surface: PortalSearchSurface): Promise<void> {
  const id = await f.portalSearchPage.lookUpRecordId('Monitoring', () => f.navDrawer.gotoMonitoringPage(), 'Username', portalSearchPatient());
  await f.portalSearchPage.openSurface(surface, async () => {
    await gotoRecord(f, `/monitoring/details/${id}`);
    await f.monitoringPage.openDetailTab(tab);
  });
}

async function openUserTab(f: Openers, email: string, tab: 'Communication' | 'Login History', surface: PortalSearchSurface): Promise<void> {
  const id = await f.portalSearchPage.lookUpRecordId('Users', () => f.navDrawer.gotoUsersPage(), 'Email', email);
  await f.portalSearchPage.openSurface(surface, async () => {
    await gotoRecord(f, `/users/details/${id}`);
    await f.usersPage.openDetailTab(tab);
  });
}

/**
 * How each surface is reached. Reports are generated for records measured to hold data
 * (utils/portalSearchReferences.ts); detail tabs belong to records that hold rows in that tab.
 */
const OPEN: Record<PortalSearchSurface, (f: Openers) => Promise<void>> = {
  Patients: (f) => f.portalSearchPage.openSurface('Patients', () => f.navDrawer.gotoPatientsPage()),
  Monitoring: (f) => f.portalSearchPage.openSurface('Monitoring', () => f.navDrawer.gotoMonitoringPage()),
  Clinics: (f) => f.portalSearchPage.openSurface('Clinics', () => f.navDrawer.gotoClinicsPage()),
  Users: (f) => f.portalSearchPage.openSurface('Users', () => f.navDrawer.gotoUsersPage()),
  Invoices: (f) => f.portalSearchPage.openSurface('Invoices', () => f.navDrawer.gotoInvoicePage()),
  Roles: (f) => f.portalSearchPage.openSurface('Roles', () => f.navDrawer.gotoRolesPage()),

  'Report > Patient Data': (f) =>
    f.portalSearchPage.openSurface('Report > Patient Data', () => f.portalReportsPage.openPatientDataReportByUrl()),
  'Report > Codes Progress': (f) =>
    f.portalSearchPage.openSurface('Report > Codes Progress', async () => {
      await f.navDrawer.gotoReportsPage();
      await f.portalReportsPage.openReport('Codes Progress Report');
      await f.portalReportsPage.selectClinic(portalSearchReportClinic());
      await f.portalReportsPage.selectMonth(portalSearchCodesProgressMonthName());
      await f.portalReportsPage.generateReport();
    }),
  'Report > Patient Monitoring': (f) =>
    f.portalSearchPage.openSurface('Report > Patient Monitoring', async () => {
      const { clinic, month } = portalSearchMonitoringReport();
      await f.portalReportsPage.resetPatientMonitoringStateOnLoad();
      await f.portalReportsPage.openPatientMonitoringReportByUrl();
      await f.portalReportsPage.generatePatientMonitoringReportFor([clinic], month);
    }),
  'Report > Clinic Monthly Goal': (f) =>
    f.portalSearchPage.openSurface('Report > Clinic Monthly Goal', async () => {
      const { clinics, month } = portalSearchClinicMonthlyGoalReport();
      await f.portalReportsPage.resetClinicMonthlyGoalStateOnLoad();
      await f.portalReportsPage.openClinicMonthlyGoalReportByUrl();
      await f.portalReportsPage.generateClinicMonthlyGoalReportFor(clinics, month);
    }),
  'Report > Mass Data': (f) =>
    f.portalSearchPage.openSurface('Report > Mass Data', async () => {
      const { clinic, month } = portalSearchMassDataReport();
      await f.portalReportsPage.resetMassDataStateOnLoad();
      await f.navDrawer.gotoReportsPage();
      await f.portalReportsPage.openMassDataReport();
      await f.portalReportsPage.generateMassDataReportFor([clinic], month);
    }),
  'Report > Time Tracking': (f) =>
    f.portalSearchPage.openSurface('Report > Time Tracking', async () => {
      await f.navDrawer.gotoReportsPage();
      await f.portalReportsPage.openReport('Time Tracking Report');
      await f.portalReportsPage.generateTimeTrackingReport(portalSearchReportClinic());
    }),

  'Clinic > Supervisor': (f) => openClinicTab(f, portalSearchClinic(), 'Supervisor', 'Clinic > Supervisor'),
  'Clinic > Nurses': (f) => openClinicTab(f, portalSearchClinic(), 'Nurses', 'Clinic > Nurses'),
  'Clinic > Patient Tags': (f) => openClinicTab(f, portalSearchClinic(), 'Patient Tags', 'Clinic > Patient Tags'),
  'Clinic > File Vault': (f) => openClinicTab(f, portalSearchFileVaultClinic(), 'File Vault', 'Clinic > File Vault'),
  'Clinic > Billing > Payments': (f) => openClinicTab(f, portalSearchClinic(), 'Payments', 'Clinic > Billing > Payments'),

  'Patient > Forms': (f) => openPatientTab(f, 'Forms', 'Patient > Forms'),
  'Patient > Communications': async (f) => {
    await openPatientTab(f, 'Communications', 'Patient > Communications');
    // None of the reference patient's 139 communications carries a Ticket Number (measured
    // 2026-11-05), so that field would have nothing to find. Seed ONE, once: logged without
    // crediting any timer, and found again by its fixed ticket on every later run.
    if (!(await f.portalSearchPage.hasRecordWith('Ticket Number', PORTAL_SEARCH_TICKET_NUMBER))) {
      await f.monitoringPage.addCommunication({
        durationValue: 1,
        ticketNumber: PORTAL_SEARCH_TICKET_NUMBER,
        note: 'Portal search reference communication',
        logTimeToPatientProfile: false,
      });
      console.log(`[PortalSearch] seeded a communication with Ticket Number ${PORTAL_SEARCH_TICKET_NUMBER} on ${portalSearchPatient()}`);
    }
  },
  'Patient > Past Programs': (f) => openPatientTab(f, 'Past Programs', 'Patient > Past Programs'),
  'Patient > File Vault': (f) => openPatientTab(f, 'File Vault', 'Patient > File Vault'),
  'Patient > Patient Tags': (f) => openPatientTab(f, 'Patient Tags', 'Patient > Patient Tags'),

  'User > Communication': (f) => openUserTab(f, portalSearchCommunicationUserEmail(), 'Communication', 'User > Communication'),
  'User > Login History': (f) => openUserTab(f, portalSearchLoginHistoryUserEmail(), 'Login History', 'User > Login History'),
};

function surfaceOf(name: string): PortalSearchSurface {
  if (!isPortalSearchSurface(name)) {
    throw new Error(`"${name}" is not a search surface - expected one of ${JSON.stringify(PORTAL_SEARCH_SURFACES)}`);
  }
  return name;
}

/** "Username, Patient ID, DOB" -> ["Username", "Patient ID", "DOB"]. */
function listOf(csv: string): string[] {
  return csv.split(',').map((s) => s.trim()).filter(Boolean);
}

Given('that the admin is logged in to the portal', async ({ loginPage }) => {
  await loginPage.goToLoginPage();
  await loginPage.login();
});

/**
 * Time budget per search request on top of the scenario timeout. A report search is the slowest
 * request in the app (Clinic Monthly Goal measured 22-150s uncached, CLAUDE.md), and a batch of 33
 * of them cannot fit the default 10 minutes under parallel load - measured 2026-11-05: special
 * character batches ran 20+ minutes with four workers while the same batch takes 1.9 min alone.
 */
const PER_SEARCH_BUDGET_MS = 45_000;
const REPORT_GENERATION_BUDGET_MS = 300_000;

When(
  'the admin opens the {string} search',
  async ({ page, navDrawer, clinicPage, monitoringPage, usersPage, portalReportsPage, portalSearchPage, $testInfo }, surface: string) => {
    const name = surfaceOf(surface);
    if (name.startsWith('Report >')) $testInfo.setTimeout($testInfo.timeout + REPORT_GENERATION_BUDGET_MS);
    await OPEN[name]({ page, navDrawer, clinicPage, monitoringPage, usersPage, portalReportsPage, portalSearchPage });
  }
);

When('the admin searches by every Search By field', async ({ portalSearchPage, $testInfo }) => {
  // Each field costs a search, a clear and possibly a few seed searches.
  $testInfo.setTimeout($testInfo.timeout + 9 * 4 * PER_SEARCH_BUDGET_MS);
  await portalSearchPage.searchByEveryField();
});

When(
  'the admin searches by {string} for each of these special characters:',
  async ({ portalSearchPage, $testInfo }, field: string, table: DataTable) => {
    // Raw rows, header dropped: a Gherkin cell is trimmed, so whitespace terms belong to the spaces scenarios.
    const terms = table.raw().slice(1).map((row) => row[0]);
    $testInfo.setTimeout($testInfo.timeout + terms.length * PER_SEARCH_BUDGET_MS);
    await portalSearchPage.searchForEach(field, terms);
  }
);

When('the admin searches by {string} with and without spaces around the value', async ({ portalSearchPage }, field: string) => {
  await portalSearchPage.searchWithAndWithoutSurroundingSpaces(field);
});

When('the admin replaces a narrowed search with only spaces', async ({ portalSearchPage }) => {
  await portalSearchPage.searchForOnlySpaces();
});

Then(
  'the Search By dropdown should open on {string} and offer {string}, each one taking effect',
  async ({ portalSearchPage }, defaultField: string, fields: string) => {
    const expected = listOf(fields);
    portalSearchPage.verifyContractMatches(expected);
    await portalSearchPage.verifyDefaultField(defaultField);
    await portalSearchPage.verifySearchFieldsOffered(expected);
  }
);

Then('every Search By field search should find its reference record and only matching records', async ({ portalSearchPage }) => {
  portalSearchPage.verifyEveryFieldSearch();
});

Then('every special character should be searched as literal text without an error', async ({ portalSearchPage }) => {
  portalSearchPage.verifySpecialCharacterSearches();
});

Then('the spaces around the value should not change the results', async ({ portalSearchPage }) => {
  portalSearchPage.verifySurroundingSpacesIgnored();
});

Then('the search should show what an empty search shows, without an error', async ({ portalSearchPage }) => {
  portalSearchPage.verifyOnlySpacesListsEverything();
});
