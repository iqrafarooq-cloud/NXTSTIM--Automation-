import type { Page } from '@playwright/test';
import { createBdd, DataTable } from 'playwright-bdd';
import { test } from '../fixtures/merge';
import type { PatientContext } from '../fixtures/PatientFixture';
import type { NavDrawer } from '../pages/NavDrawer';
import { ClinicPage } from '../pages/ClinicPage';
import { ClinicMonthlyGoalCsv, ReportsPage } from '../pages/ReportsPage';
import { CLINIC_MONTHLY_GOAL_REPORT, ClinicMonthlyGoalProgram } from '../utils/gridContracts.data';
import { describeReportMonth, ReportMonth } from '../utils/patientMonitoringReport';
import {
  ClinicMonthlyGoalApiRow,
  resolveClinicMonthlyGoalClinic,
  resolveClinicMonthlyGoalMonth,
} from '../utils/clinicMonthlyGoalReport';

const { When, Then } = createBdd(test);

// ===========================================================================
// Clinic Monthly Goal Report (features/Parallel/Reports/ClinicMonthlyGoalReport*.feature)
// ===========================================================================
//
// Clinics and months are named by phrase and resolved in utils/clinicMonthlyGoalReport.ts, because
// Gherkin cannot read the env vars that pick them. "the new clinic" is the clinic a scenario created
// (patientContext.lastClinic).
//
// Single-scenario handoff through module-level lets, safe for the reason steps/Reports.ts states:
// a worker runs one scenario at a time and each value is written before it is read.

let cmgSelection = '';
let cmgOfferedClinics = 0;
let cmgMonth: ReportMonth | null = null;
let cmgCsv: ClinicMonthlyGoalCsv | null = null;
let cmgPages: { page: number; pageSize: number; ids: string[] }[] = [];
let cmgSnapshot: { exchanges: number; clinics: string[]; total: number; month: string } | null = null;
let cmgExchangesBeforeClearing = 0;
let cmgNoted: ClinicMonthlyGoalApiRow | null = null;
let cmgViewMetrics: Record<string, string> = {};

function requireCsv(): ClinicMonthlyGoalCsv {
  if (!cmgCsv) throw new Error('No Clinic Monthly Goal Report CSV was exported in a previous step');
  return cmgCsv;
}

function requireNoted(): ClinicMonthlyGoalApiRow {
  if (!cmgNoted) throw new Error('No Clinic Monthly Goal Report figures were noted in a previous step');
  return cmgNoted;
}

function resolveClinic(phrase: string, patientContext: PatientContext): string {
  if (phrase.trim() === 'the new clinic') {
    if (!patientContext.lastClinic) throw new Error('"the new clinic" was named, but no clinic was created in a previous step');
    return patientContext.lastClinic.name;
  }
  return resolveClinicMonthlyGoalClinic(phrase);
}

function resolveClinics(csv: string, patientContext: PatientContext): string[] {
  return csv.split(',').map((c) => resolveClinic(c, patientContext)).filter(Boolean);
}

async function openReport(page: Page, navDrawer: NavDrawer, reportsPage: ReportsPage): Promise<void> {
  cmgSelection = '';
  cmgPages = [];
  cmgMonth = null;
  // Before the first load, so the report's persisted state from an earlier scenario is never inherited.
  await reportsPage.resetClinicMonthlyGoalStateOnLoad();
  // Patient- and clinic-creating steps leave the admin elsewhere, so always come back through the cards.
  await page.goto('/');
  await navDrawer.gotoReportsPage();
  await reportsPage.openClinicMonthlyGoalReport();
}

async function generateFor(page: Page, navDrawer: NavDrawer, reportsPage: ReportsPage, clinics: string[], month: ReportMonth): Promise<void> {
  await openReport(page, navDrawer, reportsPage);
  await reportsPage.generateClinicMonthlyGoalReportFor(clinics, month);
  cmgMonth = month;
  cmgPages = [reportsPage.readClinicMonthlyGoalPage()];
}

// --- Opening and the controls before a report exists ---------------------------------

When('the admin opens the Clinic Monthly Goal Report', async ({ adminPage, adminNavDrawer, adminReportsPage }) => {
  await openReport(adminPage, adminNavDrawer, adminReportsPage);
});

When('the admin opens the Clinic Monthly Goal Report from its URL', async ({ adminReportsPage }) => {
  await adminReportsPage.resetClinicMonthlyGoalStateOnLoad();
  await adminReportsPage.openClinicMonthlyGoalReportByUrl();
});

Then('the Clinic Monthly Goal Report page should be shown', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyClinicMonthlyGoalPageShown();
});

Then('the Clinic Monthly Goal Report should not be generated yet', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyClinicMonthlyGoalNotGenerated();
});

Then('the Clinic Monthly Goal Report search and Export CSV should be {string}', async ({ adminReportsPage }, state: string) => {
  await adminReportsPage.verifyClinicMonthlyGoalToolbarShown(state === 'shown');
});

Then('the Clinic Monthly Goal Report Select Month picker should offer January to December with its hint', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyClinicMonthlyGoalMonthPicker();
});

When('the admin makes the Clinic Monthly Goal Report selection {string}', async ({ adminReportsPage }, selection: string) => {
  const clinic = resolveClinicMonthlyGoalClinic('the clinic monthly goal clinic');
  const second = resolveClinicMonthlyGoalClinic('the second clinic monthly goal clinic');
  const month = resolveClinicMonthlyGoalMonth('the clinic monthly goal month');
  switch (selection) {
    case 'nothing':
      break;
    case 'a clinic only':
      await adminReportsPage.selectClinicMonthlyGoalClinics([clinic]);
      break;
    case 'a month only':
      await adminReportsPage.selectClinicMonthlyGoalMonth(month);
      break;
    case 'a clinic and a month':
      await adminReportsPage.selectClinicMonthlyGoalClinics([clinic]);
      await adminReportsPage.selectClinicMonthlyGoalMonth(month);
      break;
    case 'two clinics and a month':
      await adminReportsPage.selectClinicMonthlyGoalClinics([clinic, second]);
      await adminReportsPage.selectClinicMonthlyGoalMonth(month);
      break;
    case 'a clinic and a month, then the clinic removed':
      await adminReportsPage.selectClinicMonthlyGoalClinics([clinic]);
      await adminReportsPage.selectClinicMonthlyGoalMonth(month);
      await adminReportsPage.removeClinicMonthlyGoalClinic(clinic);
      break;
    default:
      throw new Error(`Unknown Clinic Monthly Goal Report selection "${selection}"`);
  }
  cmgSelection = `with ${selection} selected`;
});

Then('the Clinic Monthly Goal Report Generate Report button should be {string}', async ({ adminReportsPage }, state: string) => {
  await adminReportsPage.verifyClinicMonthlyGoalGenerateEnabled(state === 'enabled', cmgSelection);
});

Then(
  'searching Select Clinic for part of {string} should offer it and only clinics containing that part',
  async ({ adminReportsPage }, phrase: string) => {
    const clinic = resolveClinicMonthlyGoalClinic(phrase);
    // An interior fragment, so a prefix-only search could not pass.
    const part = clinic.slice(1, Math.max(4, clinic.length - 2));
    const { options } = await adminReportsPage.readClinicMonthlyGoalClinicSearch(part);
    const strays = options.filter((o) => !o.toLowerCase().includes(part.toLowerCase()));
    console.log(`[Verify] Select Clinic search "${part}" - Expected: "${clinic}" offered, every option containing "${part}" Actual: ${options.length} option(s), ${strays.length} not containing it, "${clinic}" ${options.includes(clinic) ? 'offered' : 'missing'}`);
    if (!options.includes(clinic)) throw new Error(`Searching Select Clinic for "${part}" did not offer "${clinic}"; it offered "${options.slice(0, 10).join('", "')}"`);
    if (strays.length > 0) throw new Error(`Searching Select Clinic for "${part}" also offered clinics not containing it: "${strays.slice(0, 10).join('", "')}"`);
  }
);

Then('searching Select Clinic for {string} should offer no clinic and say No results', async ({ adminReportsPage }, term: string) => {
  const { options, noResults } = await adminReportsPage.readClinicMonthlyGoalClinicSearch(term);
  console.log(`[Verify] Select Clinic search "${term}" - Expected: no option, "No results" Actual: ${options.length} option(s), "No results" ${noResults ? 'shown' : 'not shown'}`);
  if (options.length > 0 || !noResults) {
    throw new Error(`Expected Select Clinic to offer nothing for "${term}" and say "No results"; it offers "${options.slice(0, 10).join('", "')}" (No results ${noResults ? 'shown' : 'not shown'})`);
  }
});

// --- Generating and reading the report ---------------------------------------------------

When(
  'the admin generates the Clinic Monthly Goal Report for {string} for {string}',
  async ({ adminPage, adminNavDrawer, adminReportsPage, patientContext }, clinics: string, month: string) => {
    await generateFor(adminPage, adminNavDrawer, adminReportsPage, resolveClinics(clinics, patientContext), resolveClinicMonthlyGoalMonth(month));
  }
);

When(
  'the admin selects every clinic and generates the Clinic Monthly Goal Report for {string}',
  async ({ adminPage, adminNavDrawer, adminReportsPage }, month: string) => {
    await openReport(adminPage, adminNavDrawer, adminReportsPage);
    cmgOfferedClinics = await adminReportsPage.selectAllClinicMonthlyGoalClinics();
    cmgMonth = resolveClinicMonthlyGoalMonth(month);
    await adminReportsPage.selectClinicMonthlyGoalMonth(cmgMonth);
    await adminReportsPage.generateClinicMonthlyGoalReport();
    cmgPages = [adminReportsPage.readClinicMonthlyGoalPage()];
  }
);

Then('the Clinic Monthly Goal Report request should cover {string} for {int} clinic\\(s)', async ({ adminReportsPage }, month: string, count: number) => {
  await adminReportsPage.verifyClinicMonthlyGoalRequestCovers(resolveClinicMonthlyGoalMonth(month), count);
});

Then('the Clinic Monthly Goal Report should show exactly what the server returned', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyClinicMonthlyGoalRowsMatchServer();
});

Then('the Clinic Monthly Goal Report should list exactly {string}', async ({ adminReportsPage, patientContext }, clinics: string) => {
  await adminReportsPage.verifyClinicMonthlyGoalListsExactly(resolveClinics(clinics, patientContext));
});

Then('the Clinic Monthly Goal Report should show its columns grouped by program', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyClinicMonthlyGoalColumns();
});

Then('the Clinic Monthly Goal Report figures should follow the care-code rules', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyClinicMonthlyGoalBusinessRules(true);
});

Then('every Clinic Monthly Goal Report figure of {string} should be 0', async ({ adminReportsPage, patientContext }, clinic: string) => {
  await adminReportsPage.verifyClinicMonthlyGoalAllZero(resolveClinic(clinic, patientContext));
});

Then(
  'every Clinic Monthly Goal Report figure of {string} should be 0, with 0 unique patients',
  async ({ adminReportsPage, patientContext }, clinic: string) => {
    await adminReportsPage.verifyClinicMonthlyGoalAllZero(resolveClinic(clinic, patientContext), 0);
  }
);

When('the admin opens View Metrics for {string} on the Clinics Page', async ({ adminPage, adminNavDrawer }, clinic: string) => {
  await adminNavDrawer.gotoClinicsPage();
  cmgViewMetrics = await new ClinicPage(adminPage).getMonitoringMetrics(resolveClinicMonthlyGoalClinic(clinic));
});

Then(
  'the Clinic Monthly Goal Report should match the View Metrics completed counts of {string}',
  async ({ adminReportsPage }, clinic: string) => {
    await adminReportsPage.verifyClinicMonthlyGoalMatchesViewMetrics(resolveClinicMonthlyGoalClinic(clinic), cmgViewMetrics);
  }
);

// --- Column groups -------------------------------------------------------------------------

When('the admin toggles the {string} column group of the Clinic Monthly Goal Report', async ({ adminReportsPage }, program: string) => {
  await adminReportsPage.toggleClinicMonthlyGoalGroup(program as ClinicMonthlyGoalProgram);
});

Then(
  'the {string} column group of the Clinic Monthly Goal Report should be {string}',
  async ({ adminReportsPage }, program: string, state: string) => {
    await adminReportsPage.verifyClinicMonthlyGoalGroupCollapsed(program as ClinicMonthlyGoalProgram, state === 'collapsed');
  }
);

// --- Search --------------------------------------------------------------------------------

Then('the Clinic Monthly Goal Report search should offer Clinic ID and Clinic Name, Clinic ID selected', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyClinicMonthlyGoalSearchFields();
});

Then(
  'searching the Clinic Monthly Goal Report should find {string} by every form of its ID and name',
  async ({ adminReportsPage }, clinic: string) => {
    await adminReportsPage.verifyClinicMonthlyGoalSearchVariants(resolveClinicMonthlyGoalClinic(clinic));
  }
);

Then('these Clinic Monthly Goal Report searches should find nothing:', async ({ adminReportsPage }, table: DataTable) => {
  await adminReportsPage.verifyClinicMonthlyGoalSearchesFindNothing(table.hashes().map((r) => ({ field: r.field, term: r.term })));
});

When(
  'the admin searches the Clinic Monthly Goal Report by {string} for {string}',
  async ({ adminReportsPage, patientContext }, field: string, phrase: string) => {
    if (!(field in CLINIC_MONTHLY_GOAL_REPORT.searchAttributes)) throw new Error(`"${field}" is not a Clinic Monthly Goal Report search field`);
    await adminReportsPage.selectClinicMonthlyGoalSearchField(field as keyof typeof CLINIC_MONTHLY_GOAL_REPORT.searchAttributes);
    await adminReportsPage.searchClinicMonthlyGoalReport(resolveClinic(phrase, patientContext));
  }
);

// --- Select All and pagination ---------------------------------------------------------------

Then('the Clinic Monthly Goal Report should offer the standard rows per page, 10 selected', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyClinicMonthlyGoalRowsPerPageOptions();
});

Then('the Clinic Monthly Goal Report should cover every clinic Select Clinic offered', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyClinicMonthlyGoalSelectAllCaption(cmgOfferedClinics);
  if (!cmgMonth) throw new Error('No Clinic Monthly Goal Report month was picked in a previous step');
  const month = cmgMonth;
  await adminReportsPage.verifyClinicMonthlyGoalRequestCovers(month, cmgOfferedClinics);
  const { pageSize } = adminReportsPage.readClinicMonthlyGoalPage();
  const total = (await adminReportsPage.readTotalReportsBadge()).count;
  console.log(`[Verify] Select All total - Expected: ${cmgOfferedClinics} Reports (${describeReportMonth(month)}, page size ${pageSize}) Actual: ${total}`);
  if (total !== cmgOfferedClinics) {
    throw new Error(`Select All offered ${cmgOfferedClinics} clinic(s); the report counts ${total}`);
  }
});

When('the admin moves to the next page of the Clinic Monthly Goal Report', async ({ adminReportsPage }) => {
  await adminReportsPage.goToClinicMonthlyGoalPage('next');
  cmgPages.push(adminReportsPage.readClinicMonthlyGoalPage());
});

When('the admin shows {int} rows per page of the Clinic Monthly Goal Report', async ({ adminReportsPage }, size: number) => {
  await adminReportsPage.setClinicMonthlyGoalRowsPerPage(size);
  // A new page size starts a new paging sequence at page 1.
  cmgPages = [adminReportsPage.readClinicMonthlyGoalPage()];
});

Then('the Clinic Monthly Goal Report pages should hold distinct clinics, each page numbered from 1', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyClinicMonthlyGoalPages(cmgPages);
});

// --- Export CSV ------------------------------------------------------------------------------

When('the admin exports the Clinic Monthly Goal Report as a CSV', async ({ adminReportsPage }) => {
  cmgCsv = await adminReportsPage.exportClinicMonthlyGoalCsv();
});

Then('the Clinic Monthly Goal export should request the report on screen', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyClinicMonthlyGoalExportRequestMatchesReport(requireCsv());
});

Then("the Clinic Monthly Goal CSV should have the report's layout", async ({ adminReportsPage }) => {
  await adminReportsPage.verifyClinicMonthlyGoalCsvLayout(requireCsv());
});

Then("the Clinic Monthly Goal CSV should hold exactly the report's clinics and figures", async ({ adminReportsPage }) => {
  await adminReportsPage.verifyClinicMonthlyGoalCsvMatchesReport(requireCsv());
});

Then('the Clinic Monthly Goal CSV should be named for {string}', async ({ adminReportsPage }, month: string) => {
  await adminReportsPage.verifyClinicMonthlyGoalCsvFilename(requireCsv(), resolveClinicMonthlyGoalMonth(month));
});

Then('the Clinic Monthly Goal CSV title should name {string}', async ({ adminReportsPage }, month: string) => {
  await adminReportsPage.verifyClinicMonthlyGoalCsvTitle(requireCsv(), resolveClinicMonthlyGoalMonth(month));
});

// --- Changing the selection after generating ------------------------------------------------

When(
  'the admin removes {string} from the generated Clinic Monthly Goal Report',
  async ({ adminReportsPage, patientContext }, clinic: string) => {
    const before = adminReportsPage.snapshotClinicMonthlyGoalExchangeCount();
    await adminReportsPage.removeClinicMonthlyGoalClinic(resolveClinic(clinic, patientContext));
    await adminReportsPage.waitForClinicMonthlyGoalAutoRefresh(before, 'Removing a clinic from the generated report');
  }
);

When(
  'the admin picks the month {string} on the generated Clinic Monthly Goal Report',
  async ({ adminReportsPage }, month: string) => {
    const before = adminReportsPage.snapshotClinicMonthlyGoalExchangeCount();
    await adminReportsPage.selectClinicMonthlyGoalMonth(resolveClinicMonthlyGoalMonth(month));
    await adminReportsPage.waitForClinicMonthlyGoalAutoRefresh(before, 'Picking another month on the generated report');
  }
);

When('the admin removes every clinic from the generated Clinic Monthly Goal Report', async ({ adminReportsPage }) => {
  cmgExchangesBeforeClearing = adminReportsPage.snapshotClinicMonthlyGoalExchangeCount();
  for (const clinic of (await adminReportsPage.readClinicMonthlyGoalRows()).map((r) => r.clinicName)) {
    await adminReportsPage.removeClinicMonthlyGoalClinic(clinic);
  }
});

Then('the Clinic Monthly Goal Report should be left cleanly with no clinic selected', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyClinicMonthlyGoalClearedCleanly(cmgExchangesBeforeClearing);
});

// --- Leaving the report ----------------------------------------------------------------------

When(
  'the admin switches to {string} in the side navigation and back to the Clinic Monthly Goal Report',
  async ({ adminReportsPage }, href: string) => {
    cmgSnapshot = await adminReportsPage.snapshotClinicMonthlyGoalReport();
    await adminReportsPage.clickSidebarLink(href);
    await adminReportsPage.clickSidebarLink('/reports');
  }
);

Then('the generated Clinic Monthly Goal Report should still be shown', async ({ adminReportsPage }) => {
  if (!cmgSnapshot) throw new Error('No Clinic Monthly Goal Report snapshot was taken before switching modules');
  await adminReportsPage.verifyClinicMonthlyGoalReportRetained(cmgSnapshot);
});

When('the admin follows the {string} breadcrumb of the Clinic Monthly Goal Report', async ({ adminReportsPage }, label: string) => {
  await adminReportsPage.followClinicMonthlyGoalBreadcrumb(label);
});

// --- End to end -------------------------------------------------------------------------------

When(
  'the admin notes the Clinic Monthly Goal Report figures of {string} for {string}',
  async ({ adminPage, adminNavDrawer, adminReportsPage, patientContext }, clinic: string, month: string) => {
    const name = resolveClinic(clinic, patientContext);
    await generateFor(adminPage, adminNavDrawer, adminReportsPage, [name], resolveClinicMonthlyGoalMonth(month));
    cmgNoted = adminReportsPage.readClinicMonthlyGoalServerRow(name);
    console.log(`[CMG] Noted "${name}" for ${month}: ${cmgNoted.uniquePatientCount} unique patient(s), ${JSON.stringify(cmgNoted.programs)}`);
  }
);

function verifyGrewBy(what: string, clinic: string, before: number, after: number, atLeast: number): void {
  console.log(`[Verify] ${what} of "${clinic}" - Expected: >= ${before + atLeast} (noted ${before} + ${atLeast}) Actual: ${after}`);
  if (after < before + atLeast) {
    throw new Error(`Expected "${clinic}"'s ${what} to have grown by at least ${atLeast} from the noted ${before}; it reads ${after}`);
  }
}

Then(
  'the Clinic Monthly Goal Report should count at least {int} more {string} for {string} than noted',
  async ({ adminReportsPage, patientContext }, count: number, code: string, clinic: string) => {
    const name = resolveClinic(clinic, patientContext);
    await adminReportsPage.verifyClinicMonthlyGoalRowsMatchServer();
    const program = Object.entries(CLINIC_MONTHLY_GOAL_REPORT.programCodes).find(([, codes]) => (codes as readonly string[]).includes(code))?.[0];
    if (!program) throw new Error(`"${code}" is not a Clinic Monthly Goal Report code column`);
    const noted = requireNoted().programs?.[program]?.[code];
    const now = adminReportsPage.readClinicMonthlyGoalServerRow(name).programs?.[program]?.[code];
    if (typeof noted !== 'number' || typeof now !== 'number') throw new Error(`Unreadable ${code} figure: noted ${noted}, now ${now}`);
    verifyGrewBy(code, name, noted, now, count);
  }
);

Then(
  'the Clinic Monthly Goal Report should count at least {int} more {string} Total for {string} than noted',
  async ({ adminReportsPage, patientContext }, count: number, program: string, clinic: string) => {
    const name = resolveClinic(clinic, patientContext);
    await adminReportsPage.verifyClinicMonthlyGoalRowsMatchServer();
    const noted = requireNoted().programs?.[program]?.total;
    const now = adminReportsPage.readClinicMonthlyGoalServerRow(name).programs?.[program]?.total;
    if (typeof noted !== 'number' || typeof now !== 'number') throw new Error(`Unreadable ${program} Total: noted ${noted}, now ${now}`);
    verifyGrewBy(`${program} Total`, name, noted, now, count);
  }
);

Then(
  'the Clinic Monthly Goal Report should count at least {int} more Unique Patients for {string} than noted',
  async ({ adminReportsPage, patientContext }, count: number, clinic: string) => {
    const name = resolveClinic(clinic, patientContext);
    await adminReportsPage.verifyClinicMonthlyGoalRowsMatchServer();
    verifyGrewBy('Unique Patients', name, requireNoted().uniquePatientCount, adminReportsPage.readClinicMonthlyGoalServerRow(name).uniquePatientCount, count);
  }
);

When('the admin creates a new clinic for the Clinic Monthly Goal Report', async ({ adminPage, adminNavDrawer, patientContext }) => {
  await adminPage.goto('/');
  await adminNavDrawer.gotoClinicsPage();
  const clinic = await new ClinicPage(adminPage).createClinicThroughWizard();
  patientContext.lastClinic = { name: clinic.name, contactEmail: clinic.profile.contactEmail };
  console.log(`[CMG] Created clinic "${clinic.name}"`);
});

// --- Nurse -------------------------------------------------------------------------------------

When('the nurse opens the Clinic Monthly Goal Report', async ({ nursePage, nurseNavDrawer, nurseReportsPage }) => {
  await openReport(nursePage, nurseNavDrawer, nurseReportsPage);
});

Then("the nurse's Clinic Monthly Goal Report page should be shown", async ({ nurseReportsPage }) => {
  await nurseReportsPage.verifyClinicMonthlyGoalPageShown();
});

Then("the nurse's Clinic Monthly Goal Report should offer only {string} to select", async ({ nurseReportsPage }, clinic: string) => {
  await nurseReportsPage.verifyPatientMonitoringClinicOptionsExactly([resolveClinicMonthlyGoalClinic(clinic)]);
});

Then(
  "the nurse's Clinic Monthly Goal Report should offer no clinic when searching for {string}",
  async ({ nurseReportsPage }, clinic: string) => {
    await nurseReportsPage.verifyPatientMonitoringClinicOptionsExactly([], resolveClinicMonthlyGoalClinic(clinic));
  }
);

When(
  'the nurse generates the Clinic Monthly Goal Report for {string} for {string}',
  async ({ nursePage, nurseNavDrawer, nurseReportsPage }, clinic: string, month: string) => {
    await generateFor(nursePage, nurseNavDrawer, nurseReportsPage, [resolveClinicMonthlyGoalClinic(clinic)], resolveClinicMonthlyGoalMonth(month));
  }
);

Then(
  "the nurse's Clinic Monthly Goal Report request should cover {string} for {int} clinic\\(s)",
  async ({ nurseReportsPage }, month: string, count: number) => {
    await nurseReportsPage.verifyClinicMonthlyGoalRequestCovers(resolveClinicMonthlyGoalMonth(month), count);
  }
);

Then("the nurse's Clinic Monthly Goal Report should list exactly {string}", async ({ nurseReportsPage }, clinic: string) => {
  await nurseReportsPage.verifyClinicMonthlyGoalListsExactly([resolveClinicMonthlyGoalClinic(clinic)]);
});

// The nurse's clinic may have no activity this month on another machine, so an all-zero report is
// accepted here; the admin scenario holds the non-vacuous version.
Then("the nurse's Clinic Monthly Goal Report figures should follow the care-code rules", async ({ nurseReportsPage }) => {
  await nurseReportsPage.verifyClinicMonthlyGoalBusinessRules(false);
});
