import type { Page } from '@playwright/test';
import { createBdd, DataTable } from 'playwright-bdd';
import { test } from '../fixtures/merge';
import type { NavDrawer } from '../pages/NavDrawer';
import { MassDataCsv, MassDataSection, ReportsPage } from '../pages/ReportsPage';
import { apiBaseUrl } from '../auth/tokenRefresh';
import { MASS_DATA_REPORT } from '../utils/gridContracts.data';
import { describeReportMonth, ReportMonth } from '../utils/patientMonitoringReport';
import {
  discoverMassDataPatient,
  massDataReferencePatient,
  massDataReferencePatientId,
  MassDataPatientPick,
  MassDataPatientProfile,
  resolveMassDataClinic,
  referenceMassDataPick,
  resolveMassDataMonth,
} from '../utils/massDataReport';

const { When, Then } = createBdd(test);

// ===========================================================================
// Mass Data Report (features/Parallel/Reports/MassDataReport.feature)
// ===========================================================================
//
// Clinics and months are named by phrase ("the reference clinic", "the mass data month") and resolved
// in utils/massDataReport.ts, because Gherkin cannot read the env vars that pick them. Patients for
// the program-specific CSV rules are discovered at run time (see that file's header).
//
// Single-scenario handoff through module-level lets, safe for the reason steps/Reports.ts states:
// a worker runs one scenario at a time and each value is written before it is read.

let mdrSelection = '';
let mdrClinics: string[] = [];
let mdrMonth: ReportMonth | null = null;
let mdrCsv: MassDataCsv | null = null;
let mdrPick: MassDataPatientPick | null = null;
let mdrUnfilteredTotal = 0;
let mdrPages: string[][] = [];
let mdrSnapshot: { exchanges: number; ids: string[]; total: number } | null = null;

function requireCsv(): MassDataCsv {
  if (!mdrCsv) throw new Error('No Mass Data Report CSV was exported in a previous step');
  return mdrCsv;
}

function requirePick(): MassDataPatientPick {
  if (!mdrPick) throw new Error('No Mass Data Report patient was picked in a previous step');
  return mdrPick;
}

function resolveClinics(csv: string): string[] {
  return csv.split(',').map((c) => resolveMassDataClinic(c)).filter(Boolean);
}

/** "the mass data reference patient" -> its Patient ID, read off the generated report's own rows. */
async function referencePatientId(reportsPage: ReportsPage): Promise<string> {
  const patientId = massDataReferencePatientId();
  const row = (await reportsPage.readMassDataRows()).find((r) => r.patientId === patientId);
  if (!row) {
    throw new Error(`Patient ${patientId} (MASS_DATA_REPORT_PATIENT_ID) is not listed by the generated Mass Data Report - check MASS_DATA_REPORT_MONTH and MASS_DATA_REPORT_CLINIC`);
  }
  return patientId;
}

/** PID 496794 for the RTM rule; the other profiles are discovered (they belong to other teams' clinics). */
async function pickPatient(page: Page, profile: string): Promise<MassDataPatientPick> {
  if (profile === 'RTM with EcoAI and Track data') return referenceMassDataPick();
  const state = await page.context().storageState();
  return discoverMassDataPatient(page.context().request, apiBaseUrl(state), profile as MassDataPatientProfile);
}

async function openMassDataReport(page: Page, navDrawer: NavDrawer, reportsPage: ReportsPage): Promise<void> {
  mdrSelection = '';
  mdrClinics = [];
  mdrMonth = null;
  mdrPages = [];
  await reportsPage.resetMassDataStateOnLoad();
  await page.goto('/');
  await navDrawer.gotoReportsPage();
  await reportsPage.openMassDataReport();
}

async function generateFor(page: Page, navDrawer: NavDrawer, reportsPage: ReportsPage, clinics: string[], month: ReportMonth): Promise<void> {
  await openMassDataReport(page, navDrawer, reportsPage);
  await reportsPage.generateMassDataReportFor(clinics, month);
  mdrClinics = clinics;
  mdrMonth = month;
}

// --- Opening and the controls before a report exists ---------------------------------

When('the admin opens the Mass Data Report', async ({ adminPage, adminNavDrawer, adminReportsPage }) => {
  await openMassDataReport(adminPage, adminNavDrawer, adminReportsPage);
});

Then('the Mass Data Report page should be shown', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyMassDataReportPageShown();
});

Then('the Mass Data Report should show the empty state {string}', async ({ adminReportsPage }, copy: string) => {
  await adminReportsPage.verifyMassDataEmptyState(copy);
});

Then('the Mass Data Report search, Filters and Export CSV should be {string}', async ({ adminReportsPage }, state: string) => {
  await adminReportsPage.verifyMassDataToolbarShown(state === 'shown');
});

When('the admin makes the Mass Data Report selection {string}', async ({ adminReportsPage }, selection: string) => {
  const clinic = resolveMassDataClinic('the mass data clinic');
  const month = resolveMassDataMonth('the mass data month');
  switch (selection) {
    case 'nothing':
      break;
    case 'a clinic only':
      await adminReportsPage.selectMassDataClinics([clinic]);
      break;
    case 'a month only':
      await adminReportsPage.selectMassDataMonth(month);
      break;
    case 'a clinic and a month':
      await adminReportsPage.selectMassDataClinics([clinic]);
      await adminReportsPage.selectMassDataMonth(month);
      break;
    case 'a clinic and a month, then the clinic removed':
      await adminReportsPage.selectMassDataClinics([clinic]);
      await adminReportsPage.selectMassDataMonth(month);
      await adminReportsPage.removeMassDataClinic(clinic);
      break;
    default:
      throw new Error(`Unknown Mass Data Report selection "${selection}"`);
  }
  mdrSelection = `with ${selection} selected`;
});

Then('the Mass Data Report Generate Report button should be {string}', async ({ adminReportsPage }, state: string) => {
  await adminReportsPage.verifyMassDataGenerateEnabled(state === 'enabled', mdrSelection || 'with nothing selected');
});

// --- Generating ------------------------------------------------------------------------------

When(
  'the admin generates the Mass Data Report for {string} for {string}',
  async ({ adminPage, adminNavDrawer, adminReportsPage }, clinicsCsv: string, phrase: string) => {
    await generateFor(adminPage, adminNavDrawer, adminReportsPage, resolveClinics(clinicsCsv), resolveMassDataMonth(phrase));
  }
);

When('the admin shows {int} rows per page of the Mass Data Report', async ({ adminReportsPage }, size: number) => {
  await adminReportsPage.setMassDataRowsPerPage(size);
});

Then('the Mass Data Report request should cover {string} for {int} clinic\\(s)', async ({ adminReportsPage }, phrase: string, count: number) => {
  await adminReportsPage.verifyMassDataRequestCovers(resolveMassDataMonth(phrase), count);
});

Then('the Mass Data Report should show exactly what the server returned', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyMassDataRowsMatchServer();
});

Then('the Mass Data Report should list patients', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyMassDataHasRows();
});

Then('the Mass Data Report should show its default columns with a View Report icon on every row', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyMassDataColumns();
});

Then('every Mass Data Report row should belong to the selected clinics', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyMassDataRowsBelongTo(mdrClinics);
});

Then('the Source column should identify {string} for the mass data reference patient', async ({ adminReportsPage }, sourcesCsv: string) => {
  await adminReportsPage.verifyMassDataSources(massDataReferencePatient(), sourcesCsv.split(',').map((s) => s.trim()));
});

// --- Filters ---------------------------------------------------------------------------------

Then('the Mass Data Report Filters should offer the selected clinics and every source, none ticked', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyMassDataFilterPanel(mdrClinics);
});

When('the admin filters the Mass Data Report by Source {string}', async ({ adminReportsPage }, source: string) => {
  mdrUnfilteredTotal = await adminReportsPage.readMassDataTotal();
  await adminReportsPage.applyMassDataFilter('Source', [source]);
});

When('the admin filters the Mass Data Report by Clinic Name {string}', async ({ adminReportsPage }, clinic: string) => {
  mdrUnfilteredTotal = await adminReportsPage.readMassDataTotal();
  const name = resolveMassDataClinic(clinic);
  await adminReportsPage.applyMassDataFilter('Clinic Name', [name]);
  mdrClinics = [name];
});

Then('every Mass Data Report row should carry the Source {string}', async ({ adminReportsPage }, source: string) => {
  await adminReportsPage.verifyMassDataRowsCarrySources([source], mdrUnfilteredTotal);
});

// --- Search ----------------------------------------------------------------------------------

Then('the Mass Data Report search should offer the fields the build ships, Clinic Name selected', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyMassDataSearchFieldsExactly();
});

Then('the Mass Data Report should support searching by {string}', async ({ adminReportsPage }, field: string) => {
  await adminReportsPage.verifyMassDataSearchFieldOffered(field);
});

Then(
  'searching the Mass Data Report by {string} should find the mass data reference patient in every variant',
  async ({ adminReportsPage }, field: string) => {
    const patientId = await referencePatientId(adminReportsPage);
    const value = field === 'Patient ID' ? patientId : field === 'Clinic Name' ? resolveMassDataClinic('the mass data clinic') : massDataReferencePatient();
    await adminReportsPage.verifyMassDataSearchVariants(field as 'Username' | 'Patient ID' | 'Clinic Name', value, patientId);
  }
);

Then('these Mass Data Report searches should find nothing:', async ({ adminReportsPage }, table: DataTable) => {
  await adminReportsPage.verifyMassDataSearchesFindNothing(table.hashes().map((r) => ({ field: r.field, term: r.term })));
});

// --- Pagination ------------------------------------------------------------------------------

Then('the Mass Data Report should offer the standard rows per page, 10 selected', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyMassDataRowsPerPageOptions();
});

When('the admin pages through the whole Mass Data Report', async ({ adminReportsPage }) => {
  mdrPages = [adminReportsPage.readMassDataPageIds()];
  const total = await adminReportsPage.readMassDataTotal();
  while (mdrPages.flat().length < total && mdrPages.length < 20) {
    await adminReportsPage.goToMassDataPage('next');
    mdrPages.push(adminReportsPage.readMassDataPageIds());
  }
});

Then('the Mass Data Report pages together should hold every reported patient once', async ({ adminReportsPage }) => {
  if (mdrPages.length < 2) throw new Error(`The scenario needs a report of more than one page; it had ${mdrPages.length}`);
  await adminReportsPage.verifyMassDataPagesCoverTotal(mdrPages);
});

// --- Patient Details drawer --------------------------------------------------------------------

When('the admin opens the Patient Details of the mass data reference patient', async ({ adminReportsPage }) => {
  await adminReportsPage.openMassDataPatientDetails(await referencePatientId(adminReportsPage));
});

When('the admin closes the Patient Details drawer', async ({ adminReportsPage }) => {
  await adminReportsPage.closeMassDataPatientDetails();
});

When('the admin toggles the {string} section of the Patient Details', async ({ adminReportsPage }, section: string) => {
  await adminReportsPage.toggleMassDataSection(section as MassDataSection);
});

Then('the Patient Details drawer should be {string}', async ({ adminReportsPage }, state: string) => {
  await adminReportsPage.verifyMassDataDrawerOpen(state === 'open');
});

Then(
  "the Patient Details header should show the patient's name, gender, clinic, email, phone number, onboarding date and source pills",
  async ({ adminReportsPage }) => {
    await adminReportsPage.verifyMassDataDrawerHeader();
  }
);

Then('the Patient Details should hold the Web Application, EcoAI and Track sections, all collapsed', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyMassDataDrawerSectionsCollapsed();
});

Then('the {string} section should show the columns the build ships', async ({ adminReportsPage }, section: string) => {
  await adminReportsPage.verifyMassDataSectionColumnsExactly(section as MassDataSection);
});

Then("the {string} section should show the server's data", async ({ adminReportsPage }, section: string) => {
  await adminReportsPage.verifyMassDataSectionMatchesServer(section as MassDataSection);
});

Then('the {string} section should show at most 6 rows and scroll for the rest', async ({ adminReportsPage }, section: string) => {
  await adminReportsPage.verifyMassDataSectionHeightCapped(section as MassDataSection);
});

Then('the {string} section should be {string}', async ({ adminReportsPage }, section: string, state: string) => {
  await adminReportsPage.verifyMassDataSectionExpanded(section as MassDataSection, state === 'expanded');
});

Then('only the {string} section should be expanded', async ({ adminReportsPage }, section: string) => {
  await adminReportsPage.verifyOnlyMassDataSectionExpanded(section as MassDataSection);
});

Then('every Patient Details section the server has no data for should say {string}', async ({ adminReportsPage }, copy: string) => {
  if (copy !== MASS_DATA_REPORT.drawerSectionEmpty) throw new Error(`The feature's copy "${copy}" differs from the contract's "${MASS_DATA_REPORT.drawerSectionEmpty}"`);
  const sections = Object.keys(MASS_DATA_REPORT.drawerSections) as MassDataSection[];
  const empty: MassDataSection[] = [];
  for (const s of sections) if ((await adminReportsPage.readMassDataSectionRowCount(s)) === 0) empty.push(s);
  console.log(`[Verify] Sections with no data for ${requirePick().username} - Expected: >= 1 to check Actual: "${empty.join(', ')}"`);
  // An empty-state check over no empty section would pass by finding nothing.
  if (empty.length === 0) throw new Error(`Patient ${requirePick().patientId} has data in every section; the empty-section check needs one without`);
  for (const s of empty) await adminReportsPage.verifyMassDataSectionMatchesServer(s);
});

// --- Patients picked for a program rule -------------------------------------------------------

/**
 * Finds a patient with a `profile` program, generates the report for its clinic and month, narrows it
 * to the patient by Patient ID, opens its Patient Details (so the drawer's data is on hand) and
 * exports the CSV.
 */
When(
  'the admin exports the Mass Data Report of a patient with {string}',
  async ({ adminPage, adminNavDrawer, adminReportsPage }, profile: string) => {
    mdrPick = await pickPatient(adminPage, profile);
    await generateFor(adminPage, adminNavDrawer, adminReportsPage, [mdrPick.clinicName], mdrPick.month);
    await adminReportsPage.selectMassDataSearchField('Patient ID');
    await adminReportsPage.searchMassDataReport(mdrPick.patientId);
    await adminReportsPage.openMassDataPatientDetails(mdrPick.patientId);
    await adminReportsPage.closeMassDataPatientDetails();
    mdrCsv = await adminReportsPage.exportMassDataCsv();
  }
);

When('the admin opens the Patient Details of a patient with {string}', async ({ adminPage, adminNavDrawer, adminReportsPage }, profile: string) => {
  mdrPick = await pickPatient(adminPage, profile);
  await generateFor(adminPage, adminNavDrawer, adminReportsPage, [mdrPick.clinicName], mdrPick.month);
  await adminReportsPage.selectMassDataSearchField('Patient ID');
  await adminReportsPage.searchMassDataReport(mdrPick.patientId);
  await adminReportsPage.openMassDataPatientDetails(mdrPick.patientId);
});

Then("the picked patient's CSV rows should follow its program's row-grouping rule", async ({ adminReportsPage }) => {
  const pick = requirePick();
  await adminReportsPage.verifyMassDataCsvGrouping(requireCsv(), pick.patientId, pick.program);
});

Then("each of the picked patient's data points should appear under one program only", async ({ adminReportsPage }) => {
  await adminReportsPage.verifyMassDataCsvDataPointsContextual(requireCsv(), requirePick().patientId);
});

Then("the picked patient's CSV rows should match its Patient Details", async ({ adminReportsPage }) => {
  await adminReportsPage.verifyMassDataCsvMatchesDrawer(requireCsv(), requirePick().patientId, false);
});

// --- Export CSV ---------------------------------------------------------------------------------

When('the admin exports the Mass Data Report CSV', async ({ adminReportsPage }) => {
  mdrCsv = await adminReportsPage.exportMassDataCsv();
});

/** Narrows the report to PID 496794 by a Patient ID search, so the export holds exactly that patient. */
When('the admin exports the Mass Data Report CSV of the mass data reference patient', async ({ adminReportsPage }) => {
  const patientId = await referencePatientId(adminReportsPage);
  await adminReportsPage.selectMassDataSearchField('Patient ID');
  await adminReportsPage.searchMassDataReport(patientId);
  mdrCsv = await adminReportsPage.exportMassDataCsv();
});

Then('the Mass Data CSV should be named for the download date', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyMassDataCsvFilename(requireCsv());
});

Then('the Mass Data CSV should open with the source captions row and the column row the build ships', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyMassDataCsvLayout(requireCsv());
});


Then('the Mass Data CSV should export the report on screen', async ({ adminReportsPage }) => {
  const csv = requireCsv();
  await adminReportsPage.verifyMassDataExportRequestMatchesReport(csv);
  await adminReportsPage.verifyMassDataCsvPatientsMatchReport(csv);
});

Then(
  "the Mass Data CSV should hold every EcoAI and Track data point the mass data reference patient's Patient Details show, and no other",
  async ({ adminReportsPage }) => {
    const patientId = await referencePatientId(adminReportsPage);
    await adminReportsPage.verifyMassDataCsvMatchesDrawer(requireCsv(), patientId, true);
  }
);

Then('the Mass Data CSV should export Session Duration in minutes, a Profile Type and a Service name for every EcoAI data point', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyMassDataCsvEcoAiMapping(requireCsv());
});

// --- Switching modules (side navigation) -----------------------------------------------------

When('the admin switches to {string} in the side navigation and back to Reports', async ({ adminReportsPage }, href: string) => {
  mdrSnapshot = await adminReportsPage.snapshotMassDataReport();
  await adminReportsPage.clickSidebarLink(href);
  await adminReportsPage.clickSidebarLink('/reports');
});

When('the admin clicks Reports in the side navigation', async ({ adminReportsPage }) => {
  await adminReportsPage.clickSidebarLink('/reports');
});

Then('the generated Mass Data Report should still be shown', async ({ adminReportsPage }) => {
  if (!mdrSnapshot) throw new Error('No Mass Data Report snapshot was taken before switching modules');
  await adminReportsPage.verifyMassDataReportRetained(mdrSnapshot);
});

Then('the Mass Data Report Source filter should still have {string} ticked', async ({ adminReportsPage }, source: string) => {
  await adminReportsPage.verifyMassDataFilterTicked('Source', [source]);
});

Then('the Reports dashboard should be shown', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyOnReportsDashboard();
});

// Kept for the month a report was generated for to appear in a failure's log.
Then('the Mass Data Report should have been generated for {string}', async ({ adminReportsPage }, phrase: string) => {
  const month = resolveMassDataMonth(phrase);
  if (!mdrMonth || mdrMonth.year !== month.year || mdrMonth.month !== month.month) {
    throw new Error(`Expected a report for ${describeReportMonth(month)}; the scenario generated ${mdrMonth ? describeReportMonth(mdrMonth) : 'none'}`);
  }
  await adminReportsPage.verifyMassDataMonthLabel(month);
});
