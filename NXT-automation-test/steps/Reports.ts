import type { Page } from '@playwright/test';
import { createBdd, DataTable } from 'playwright-bdd';
import { test } from '../fixtures/merge';
import type { MonitoringPage, TimeOfCall } from '../pages/MonitoringPage';
import type { NavDrawer } from '../pages/NavDrawer';
import {
  ReportName,
  CareCodeRow,
  DownloadedPdf,
  PatientDataReportRow,
  ReportsPage,
  DownloadedCsv,
  TimeTrackingPatientRow,
  TimeTrackingSessionRow,
  PatientMonitoringRow,
} from '../pages/ReportsPage';
import { getProgramCodes } from '../utils/careCodeRules';
import { PatientData, ProgramName } from '../pages/PatientPage';
import { resolveClinicName, REFERENCE_CLINIC_NAME } from '../utils/referenceClinic';
import { PATIENT_DATA_REPORT, PATIENT_MONITORING_REPORT, REPORT_EMPTY_STATES } from '../utils/gridContracts.data';
import {
  describeReportMonth,
  readCompletedPrograms,
  recordCompletedPrograms,
  ReportMonth,
  resolveReportMonth,
} from '../utils/patientMonitoringReport';
import type { PatientContext } from '../fixtures/PatientFixture';

const { Given, When, Then } = createBdd(test);

function requirePatient(patientContext: PatientContext): PatientData {
  if (!patientContext.patient) {
    throw new Error('No patient was created in a previous step');
  }
  return patientContext.patient;
}

// The grid's "username" column renders "<firstName> <lastname>" (confirmed live) — this app has
// no separate "username" field on PatientData, so it's derived the same way here as it's
// rendered, rather than duplicated as a stored value that could drift out of sync.
function patientUsername(patient: PatientData): string {
  return `${patient.firstName} ${patient.lastname}`;
}

// Ephemeral single-scenario handoff between a When and its own immediate Then steps — safe only
// because Playwright runs one scenario's steps sequentially within a worker (never interleaved
// with another scenario) and every value here is freshly overwritten before being read within its
// own scenario. Mirrors `appliedSortLabel` in steps/Monitoring_Nurse.ts and the module-level lets
// in steps/Clinic.ts — see CLAUDE.md's Fixtures conventions section for why this is safe here but
// would NOT be safe for a value that needs to survive a Background/Given boundary.
let lastFoundProgramsText = '';
let lastCareCodes: CareCodeRow[] = [];
let lastCodeSummaryDownload: { downloaded: boolean; pdf?: DownloadedPdf } = { downloaded: false };

Given('that the admin is logged in and navigated to the Reports Page', async ({ adminPage, adminNavDrawer }) => {
  await adminPage.goto('/');
  await adminNavDrawer.gotoReportsPage();
});

Then('the {string} should be available on the Reports Page', async ({ adminReportsPage }, reportName: string) => {
  await adminReportsPage.verifyReportCardVisible(reportName as ReportName);
});

// Opens a clinic-and-month report from the landing page and runs Select Clinic -> Select Month ->
// Generate Report for the current month. Used by the Codes Progress Report; the Clinic Monthly Goal
// Report has its own steps (steps/ClinicMonthlyGoalReport.ts).
When('the admin opens the {string} for {string}', async ({ adminPage, adminNavDrawer, adminReportsPage }, reportName: string, clinicName: string) => {
  await adminPage.goto('/');
  await adminNavDrawer.gotoReportsPage();
  await adminReportsPage.openReport(reportName as ReportName);
  await adminReportsPage.generateReportForClinic(resolveClinicName(clinicName));
});

Then('the Codes Progress table should list patients', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyCodesProgressListsPatients();
});

Then('every visible Codes Progress row should show at least one active program', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyEveryVisibleRowHasActiveProgram();
});

Then('every visible Codes Progress row should be expandable', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyEveryVisibleRowExpandable();
});

// Re-opens the report fresh each time it's called (it's called twice in the before/after
// monitoring scenario), then locates and expands the just-created patient's row, banking both its
// Programs cell text and its expanded care codes for the immediately-following Then steps.
When(
  'the admin finds that patient in the {string} for {string}',
  async ({ adminPage, adminNavDrawer, adminReportsPage, patientContext }, reportName: string, clinicName: string) => {
    const patient = requirePatient(patientContext);
    const username = patientUsername(patient);

    await adminPage.goto('/');
    await adminNavDrawer.gotoReportsPage();
    await adminReportsPage.openReport(reportName as ReportName);
    await adminReportsPage.generateReportForClinic(resolveClinicName(clinicName));
    // "Time" is the column that actually reflects monitoring progress (see ReportsPage) — off by
    // default and reset on every fresh page load, so re-enable it every time the report reopens.
    await adminReportsPage.enableTimeDetailColumn();

    const found = await adminReportsPage.findAndExpandPatientRow(username);
    if (!found) {
      throw new Error(`Expected to find patient "${username}" in the "${reportName}"`);
    }
    lastFoundProgramsText = found.programsText;
    lastCareCodes = await adminReportsPage.readExpandedCareCodes();
  }
);

Then('the patient\'s Codes Progress row should show {string} as an active program', async ({ adminReportsPage, patientContext }, program: string) => {
  const patient = requirePatient(patientContext);
  adminReportsPage.verifyActiveProgramIncluded(patientUsername(patient), lastFoundProgramsText, program);
});

Then('expanding the patient\'s Codes Progress row should list its {string} care codes', async ({ adminReportsPage, patientContext }, program: string) => {
  const patient = requirePatient(patientContext);
  await adminReportsPage.verifyExpandedRowNotEmpty(lastCareCodes, patientUsername(patient));
  const matching = lastCareCodes.filter((c) => c.program === program);
  console.log(`[Verify] Expanded Codes Progress rows for program "${program}" — Expected: at least one Actual: ${matching.length}`);
  if (matching.length === 0) {
    throw new Error(`Expected the expanded Codes Progress row to list at least one "${program}" care code, found programs: ${[...new Set(lastCareCodes.map((c) => c.program))].join(', ')}`);
  }
  lastCareCodes = matching;
});

Then('expanding the patient\'s Codes Progress row should list its care codes', async ({ adminReportsPage, patientContext }) => {
  const patient = requirePatient(patientContext);
  await adminReportsPage.verifyExpandedRowNotEmpty(lastCareCodes, patientUsername(patient));
});

Then('every care code\'s Time Remaining should show minutes remaining before monitoring', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyTimeRemainingBeforeMonitoring(lastCareCodes);
});

Then('every care code\'s Time Remaining should read "-" after monitoring completes it', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyTimeCompletedAfterMonitoring(lastCareCodes);
});

Then('the expanded care codes should cover both {string} and {string}', async ({}, programA: string, programB: string) => {
  const programsSeen = new Set(lastCareCodes.map((c) => c.program));
  console.log(`[Verify] Expanded Codes Progress programs — Expected to include: "${programA}", "${programB}" Actual: "${[...programsSeen].join(', ')}"`);
  for (const program of [programA, programB]) {
    if (!programsSeen.has(program)) {
      throw new Error(`Expected the expanded Codes Progress row to include a "${program}" care code, found programs: ${[...programsSeen].join(', ')}`);
    }
  }
});

// --- Patient Data Report (features/Parallel/Reports/PatientDataReport.feature) ----------------

type PatientDataSearchField = 'Username' | 'Patient ID';

function asSearchField(field: string): PatientDataSearchField {
  if (field !== 'Username' && field !== 'Patient ID') {
    throw new Error(`Unknown Patient Data Report search field "${field}" - expected "Username" or "Patient ID"`);
  }
  return field;
}

// Grid and PDF both render DOB as MM-DD-YYYY; the patient factory stores YYYY-MM-DD.
function toReportDob(isoDob: string): string {
  const [year, month, day] = isoDob.split('-');
  return `${month}-${day}-${year}`;
}

function daysFromToday(offset: number): Date {
  const date = new Date();
  date.setHours(0, 0, 0, 0);
  date.setDate(date.getDate() + offset);
  return date;
}

function parseUsDate(text: string): Date {
  const match = text.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!match) {
    throw new Error(`Expected a date in MM/DD/YYYY form, got "${text}"`);
  }
  return new Date(Number(match[3]), Number(match[1]) - 1, Number(match[2]));
}

function patientPrograms(patientContext: PatientContext, patient: PatientData): string[] {
  return patientContext.monitoredPrograms?.length
    ? [...patientContext.monitoredPrograms]
    : patient.activeProgram.map((p) => p.programName);
}

// Ephemeral When -> Then handoffs within one scenario (see the module-level note at the top).
let pdrPatientId: string | null = null;
let pdrUnfilteredCount: number | null = null;
let pdrFilteredCount: number | null = null;
let pdrPageSize = 10;
let pdrPreviousPage: PatientDataReportRow[] = [];
let pdrRange: { start: Date; end: Date } | null = null;
let pdrPdf: DownloadedPdf | null = null;
let pdrCancelResult: { downloadFired: boolean } = { downloadFired: false };

function requirePdrPatientId(): string {
  if (!pdrPatientId) {
    throw new Error('No Patient Data Report row was located - "the admin searches the Patient Data Report for that patient by ..." must run first');
  }
  return pdrPatientId;
}

async function openPatientDataReport(adminPage: Page, adminNavDrawer: NavDrawer, adminReportsPage: ReportsPage): Promise<void> {
  // Patient-creating steps leave the admin on /patients, so always come back through the cards.
  await adminPage.goto('/');
  await adminNavDrawer.gotoReportsPage();
  await adminReportsPage.openReport('Patient Data Report');
  await adminReportsPage.verifyPatientDataReportPageShown();
}

Then('the Patient Data Report page should be shown', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyPatientDataReportPageShown();
});

Then('the {string} should show its pre-search empty state', async ({ adminReportsPage }, report: string) => {
  await adminReportsPage.verifyReportEmptyState(report as keyof typeof REPORT_EMPTY_STATES);
});

Then('the Patient Data Report Filters and Sort By controls should be disabled', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyPatientDataGridControlsEnabled(false);
});

Then('the Patient Data Report Filters and Sort By controls should be enabled', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyPatientDataGridControlsEnabled(true);
});

Then('the Patient Data Report search-field selector should offer exactly the measured fields', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyPatientDataSearchFieldOptions(PATIENT_DATA_REPORT.searchFields);
});

When('the admin sets the Patient Data Report search field to {string}', async ({ adminReportsPage }, field: string) => {
  await adminReportsPage.selectPatientDataSearchField(asSearchField(field));
});

Then('the Patient Data Report search box should read {string}', async ({ adminReportsPage }, placeholder: string) => {
  await adminReportsPage.verifyPatientDataSearchPlaceholder(placeholder);
});

Then('the Patient Data Report search box should be empty', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyPatientDataSearchEmpty();
});

When(
  'the admin searches the Patient Data Report for that patient by {string}',
  async ({ adminPage, adminNavDrawer, adminReportsPage, patientContext }, field: string) => {
    const username = patientUsername(requirePatient(patientContext));
    await openPatientDataReport(adminPage, adminNavDrawer, adminReportsPage);
    // The Patient ID is only knowable from the report itself, so a by-ID search first finds the
    // patient by name to learn it - then proves the ID search on its own.
    pdrPatientId = await adminReportsPage.revealPatientInPatientDataReport('Username', username, username);
    if (asSearchField(field) === 'Patient ID') {
      pdrPatientId = await adminReportsPage.revealPatientInPatientDataReport('Patient ID', pdrPatientId, username);
    }
  }
);

When('the admin searches the Patient Data Report by {string} for {string}', async ({ adminReportsPage }, field: string, term: string) => {
  await adminReportsPage.searchPatientDataReport(asSearchField(field), term);
  pdrUnfilteredCount = await adminReportsPage.readPatientDataCount();
});

When('the admin clears the Patient Data Report search', async ({ adminReportsPage }) => {
  await adminReportsPage.clearPatientDataSearch();
});

Then('the Patient Data Report should list only that patient', async ({ adminReportsPage, patientContext }) => {
  await adminReportsPage.verifyOnlyPatientListed(patientUsername(requirePatient(patientContext)));
});

Then('the Patient Data Report should show the measured columns', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyPatientDataColumnHeaders(PATIENT_DATA_REPORT.columnHeaders);
});

Then(
  "the Patient Data Report row should match the patient's Username, Patient ID, DOB, clinic and programs",
  async ({ adminReportsPage, patientContext }) => {
    const patient = requirePatient(patientContext);
    await adminReportsPage.verifyPatientDataRowMatches(requirePdrPatientId(), {
      username: patientUsername(patient),
      dateOfBirth: toReportDob(patient.dob),
      clinicName: patient.clinicName,
      programs: patientPrograms(patientContext, patient),
    });
  }
);

Then('the Patient Data Report count should read in the {string} format', async ({ adminReportsPage }, _format: string) => {
  await adminReportsPage.verifyPatientDataCountLabel();
});

Then('the Patient Data Report should show no results', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyPatientDataNoResults();
});

// --- Patient Data Report: filters ---

When('the admin opens the Patient Data Report Filters panel', async ({ adminReportsPage }) => {
  await adminReportsPage.openPatientDataFilters();
});

Then('the Patient Data Report Filters panel should offer the measured tabs and programs', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyPatientDataFilterPanel(PATIENT_DATA_REPORT.filterTabs, PATIENT_DATA_REPORT.programOptions);
});

When('the admin filters the Patient Data Report by the {string} programs', async ({ adminReportsPage }, programsCsv: string) => {
  await adminReportsPage.applyPatientDataFilter('Programs', programsCsv.split(',').map((p) => p.trim()));
  pdrFilteredCount = await adminReportsPage.readPatientDataCount();
});

When('the admin filters the Patient Data Report by the clinic {string}', async ({ adminReportsPage }, clinicName: string) => {
  await adminReportsPage.applyPatientDataFilter('Clinic Name', [resolveClinicName(clinicName)]);
  pdrFilteredCount = await adminReportsPage.readPatientDataCount();
});

When('the admin clears all Patient Data Report filters', async ({ adminReportsPage }) => {
  await adminReportsPage.clearAllPatientDataFilters();
});

Then('every Patient Data Report row should carry one of the {string} programs', async ({ adminReportsPage }, programsCsv: string) => {
  await adminReportsPage.verifyRowsCarryAnyProgram(programsCsv.split(',').map((p) => p.trim()));
});

Then('every Patient Data Report row should belong to {string}', async ({ adminReportsPage }, clinicName: string) => {
  await adminReportsPage.verifyPatientDataRowsBelongToClinic(resolveClinicName(clinicName));
});

Then('the Patient Data Report filter badge should read {string}', async ({ adminReportsPage }, badge: string) => {
  await adminReportsPage.verifyPatientDataFilterIndicator(Number(badge));
});

Then('the Patient Data Report should show no active filter', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyPatientDataFilterIndicator(null);
});

Then('the Patient Data Report count should not exceed the unfiltered count', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyPatientDataCountAgainst(pdrUnfilteredCount, 'at most');
});

// "At least", not "equal": the broad search spans live data that sibling scenarios grow meanwhile.
// It must also beat the filtered count, or a Clear All that did nothing would pass.
Then('the Patient Data Report count should be back to at least the unfiltered count', async ({ adminReportsPage }) => {
  const floor = pdrUnfilteredCount === null ? null : Math.max(pdrUnfilteredCount, (pdrFilteredCount ?? 0) + 1);
  await adminReportsPage.verifyPatientDataCountAgainst(floor, 'at least');
});

// --- Patient Data Report: sort + pagination ---

Then('the Patient Data Report Sort By should offer exactly the measured orders', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyPatientDataSortOptions(PATIENT_DATA_REPORT.sortOptions);
});

When('the admin sorts the Patient Data Report by {string}', async ({ adminReportsPage }, order: string) => {
  await adminReportsPage.sortPatientDataReport(order);
});

Then('the Patient Data Report rows should be ordered by {string}', async ({ adminReportsPage }, order: string) => {
  await adminReportsPage.verifyPatientDataSortedBy(order);
});

Then('the Patient Data Report rows-per-page control should offer exactly the measured sizes', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyPatientDataRowsPerPageOptions(PATIENT_DATA_REPORT.rowsPerPage);
});

When('the admin sets the Patient Data Report to {int} rows per page', async ({ adminReportsPage }, size: number) => {
  pdrPageSize = size;
  await adminReportsPage.setPatientDataRowsPerPage(String(size));
});

Then('the first Patient Data Report page should hold {int} rows', async ({ adminReportsPage }, size: number) => {
  await adminReportsPage.verifyPageHoldsRowsPerPage(size);
});

Then('the Patient Data Report Previous page control should be disabled and Next enabled', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyPreviousPageDisabledOnFirstPage();
});

When('the admin moves to the next Patient Data Report page', async ({ adminReportsPage }) => {
  pdrPreviousPage = await adminReportsPage.harvestPatientDataPage();
  await adminReportsPage.goToNextPatientDataPage();
});

Then('the Patient Data Report page should continue from the previous page', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyPageContinuesFrom(pdrPreviousPage, pdrPageSize);
});

// --- Patient Data Report: Download Report dialog + PDF ---

When('the admin opens the Download Report dialog for that patient', async ({ adminReportsPage }) => {
  pdrRange = null;
  pdrPdf = null;
  await adminReportsPage.openPatientDataDownloadDialog(requirePdrPatientId());
});

Then(
  'the Download Report dialog should show its title, four required fields, Cancel and a disabled Download',
  async ({ adminReportsPage }) => {
    await adminReportsPage.verifyPatientDataDownloadDialogLayout();
  }
);

async function enterDownloadRange(adminReportsPage: ReportsPage, start: Date, end: Date): Promise<void> {
  pdrRange = { start, end };
  await adminReportsPage.setPatientDataDownloadDate('Start Date', start);
  await adminReportsPage.setPatientDataDownloadDate('End Date', end);
}

When('the admin enters a Download Report range from {int} days ago to today', async ({ adminReportsPage }, daysAgo: number) => {
  await enterDownloadRange(adminReportsPage, daysFromToday(-daysAgo), daysFromToday(0));
});

When('the admin enters a Download Report range from today to today', async ({ adminReportsPage }) => {
  await enterDownloadRange(adminReportsPage, daysFromToday(0), daysFromToday(0));
});

When('the admin enters a Download Report range from today to {int} days from now', async ({ adminReportsPage }, days: number) => {
  await enterDownloadRange(adminReportsPage, daysFromToday(0), daysFromToday(days));
});

When(
  'the admin enters a Download Report range from {int} days from now to {int} days from now',
  async ({ adminReportsPage }, startDays: number, endDays: number) => {
    await enterDownloadRange(adminReportsPage, daysFromToday(startDays), daysFromToday(endDays));
  }
);

When('the admin enters a Download Report range from {string} to {string}', async ({ adminReportsPage }, start: string, end: string) => {
  await enterDownloadRange(adminReportsPage, parseUsDate(start), parseUsDate(end));
});

When('the admin opens and closes {string} without choosing', async ({ adminReportsPage }, field: string) => {
  if (field !== 'Report Category' && field !== 'Form Submission') {
    throw new Error(`Unknown Download Report field "${field}"`);
  }
  await adminReportsPage.touchDownloadDialogField(field);
});

When('the admin selects the Report Category {string}', async ({ adminReportsPage }, category: string) => {
  await adminReportsPage.selectReportCategory(category);
});

When('the admin selects the Form Submission {string}', async ({ adminReportsPage }, answer: string) => {
  if (answer !== 'Yes' && answer !== 'No') {
    throw new Error(`Form Submission is "Yes" or "No", got "${answer}"`);
  }
  await adminReportsPage.selectFormSubmission(answer);
});

Then('the Form Submission dropdown should offer exactly {string}', async ({ adminReportsPage }, csv: string) => {
  const actual = await adminReportsPage.readFormSubmissionOptions();
  await adminReportsPage.verifyOptionsExactly('Form Submission', actual, csv.split(',').map((s) => s.trim()));
});

Then('the Report Category dropdown should offer exactly {string}', async ({ adminReportsPage }, csv: string) => {
  const actual = await adminReportsPage.readReportCategoryOptions();
  await adminReportsPage.verifyOptionsExactly('Report Category', actual, csv.split(',').map((s) => s.trim()));
});

Then('the Report Category dropdown should offer nothing', async ({ adminReportsPage }) => {
  const actual = await adminReportsPage.readReportCategoryOptions();
  await adminReportsPage.verifyOptionsExactly('Report Category', actual, []);
});

Then('the Download Report dialog should show the error {string}', async ({ adminReportsPage }, message: string) => {
  await adminReportsPage.verifyDownloadDialogShowsError(message);
});

Then('the Download Report dialog should not show the error {string}', async ({ adminReportsPage }, message: string) => {
  await adminReportsPage.verifyDownloadDialogDoesNotShowError(message);
});

Then("the Download Report dialog's Download button should be disabled", async ({ adminReportsPage }) => {
  await adminReportsPage.verifyDownloadButtonEnabled(false);
});

// Offsets are days from today: negative = past, positive = future.
When('the admin enters a Download Report Start Date {int} days from today', async ({ adminReportsPage }, offset: number) => {
  await adminReportsPage.setPatientDataDownloadDate('Start Date', daysFromToday(offset));
});

When('the admin enters a Download Report End Date {int} days from today', async ({ adminReportsPage }, offset: number) => {
  await adminReportsPage.setPatientDataDownloadDate('End Date', daysFromToday(offset));
});

When('the admin enters a Download Report Start Date of {string}', async ({ adminReportsPage }, date: string) => {
  await adminReportsPage.setPatientDataDownloadDate('Start Date', parseUsDate(date));
});

When('the admin enters a Download Report range from {int} to {int} days from today',async ({ adminReportsPage }, start: number, end: number) => {
  await enterDownloadRange(adminReportsPage, daysFromToday(start), daysFromToday(end));
});

When('the admin picks a future day from the {string} calendar', async ({ adminReportsPage }, which: string) => {
  if (which !== 'Start Date' && which !== 'End Date') {
    throw new Error(`Unknown date field "${which}" - expected "Start Date" or "End Date"`);
  }
  const value = await adminReportsPage.pickFutureDayFromCalendar(which);
  console.log(`[Reports] picked ${value} from the ${which} calendar`);
});

When('the admin cancels the Download Report dialog', async ({ adminReportsPage }) => {
  pdrCancelResult = await adminReportsPage.cancelPatientDataDownloadDialog();
});

Then('the Download Report dialog should be closed with nothing downloaded', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyDownloadDialogClosed(pdrCancelResult);
});

When('the admin downloads the Patient Data Report PDF', async ({ adminReportsPage }) => {
  pdrPdf = await adminReportsPage.confirmPatientDataDownload();
});

Then(
  'the downloaded PDF should be the {string} Patient Clinical Report for that patient and range',
  async ({ adminReportsPage, patientContext }, program: string) => {
    const patient = requirePatient(patientContext);
    if (!pdrPdf || !pdrRange) {
      throw new Error('No Patient Data Report PDF was downloaded in a previous step');
    }
    const enrolment = patient.activeProgram.find((p) => p.programName === program);
    if (!enrolment) {
      throw new Error(`The patient was not enrolled in "${program}" by this scenario, so its PDF details are unknown`);
    }
    await adminReportsPage.verifyPatientDataPdf(pdrPdf, {
      username: patientUsername(patient),
      patientId: requirePdrPatientId(),
      firstName: patient.firstName,
      lastName: patient.lastname,
      dateOfBirth: toReportDob(patient.dob),
      clinicName: patient.clinicName,
      email: patient.email,
      program,
      startDate: pdrRange.start,
      endDate: pdrRange.end,
      phone: patient.phone,
      supervisingProvider: enrolment.providerName,
      primaryDiagnosis: enrolment.primaryDiagnosis,
      secondaryDiagnosis: enrolment.secondaryDiagnosis,
      activationDate: toReportDob(new Date().toLocaleDateString('en-CA')),
    });
  }
);

// --- Patient Data Report: navigation, suggestions, edge input (2026-10-21) ---

let pdrSuggestions: string[] = [];
let pdrPickedSuggestion = '';
let pdrClinicSearch: { term: string; offered: string[] } = { term: '', offered: [] };
let pdrOutsidePatient: PatientDataReportRow | null = null;

When('the admin opens the Patient Data Report by its URL', async ({ adminReportsPage }) => {
  await adminReportsPage.openPatientDataReportByUrl();
});

When('the admin reloads the Patient Data Report', async ({ adminReportsPage }) => {
  await adminReportsPage.reloadPatientDataReport();
});

When('the admin follows the {string} breadcrumb', async ({ adminReportsPage }, label: string) => {
  await adminReportsPage.followPatientDataBreadcrumb(label);
});

Then('the Reports landing page should be shown', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyReportsLandingShown();
});

When('the admin types {string} into the Patient Data Report {string} search', async ({ adminReportsPage }, term: string, field: string) => {
  pdrSuggestions = await adminReportsPage.typePatientDataSearchKeepingSuggestions(asSearchField(field), term);
});

Then('every Patient Data Report suggestion should contain {string}', async ({ adminReportsPage }, term: string) => {
  await adminReportsPage.verifyPatientDataSuggestionsMatch(term, pdrSuggestions);
});

When('the admin picks the first Patient Data Report suggestion', async ({ adminReportsPage }) => {
  if (!pdrSuggestions.length) {
    throw new Error('The search box offered no suggestion to pick - "the admin types ... into the Patient Data Report ... search" must run first and find matches');
  }
  pdrPickedSuggestion = pdrSuggestions[0];
  await adminReportsPage.pickPatientDataSuggestion(pdrPickedSuggestion);
});

Then('the Patient Data Report should list only patients with the picked username', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyEveryPatientDataRowNamed(pdrPickedSuggestion);
});

When('the admin clears the Patient Data Report search with its X button', async ({ adminReportsPage }) => {
  await adminReportsPage.clearPatientDataSearchWithX();
});

Then('this Patient Data Report page should be the last one, holding the remaining numbered rows with Next disabled', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyOnLastPatientDataPage(await adminReportsPage.readCurrentPatientDataPage(), pdrPageSize);
});

// --- Patient Data Report: batched checks (one scenario, many inputs) -----------------------------
//
// Each runs every input, banks what went wrong, and fails ONCE at the end naming every input that
// misbehaved - so one scenario covers the whole set without the first bad input hiding the rest.

let pdrVariantFailures: string[] = [];
let pdrBatchFailures: string[] = [];
let pdrFirstRowPrograms: string[] = [];

When('the admin searches the Patient Data Report for that patient by every search variant', async ({ adminReportsPage, patientContext }) => {
  const patient = requirePatient(patientContext);
  const username = patientUsername(patient);
  const id = requirePdrPatientId();
  // [label, field, term, must the result be ONLY this patient?]
  const variants: [string, PatientDataSearchField, string, boolean][] = [
    ['exact Patient ID', 'Patient ID', id, true],
    ['username in upper case', 'Username', username.toUpperCase(), false],
    ['username with surrounding spaces', 'Username', `  ${username}  `, false],
    // 12 letters from inside the UUID-derived last name: only a CONTAINS match can find it.
    ['username fragment from the middle', 'Username', patient.lastname.slice(8, 20), false],
    ['Patient ID fragment from the middle', 'Patient ID', id.slice(1, -1), false],
    // A Username term is trimmed (measured); a padded Patient ID returned nothing (2026-10-21).
    ['Patient ID with surrounding spaces', 'Patient ID', `  ${id}  `, false],
  ];
  pdrVariantFailures = [];
  for (const [label, field, term, only] of variants) {
    try {
      await adminReportsPage.revealPatientInPatientDataReport(field, term, username, { newestFirst: term !== id, timeout: 30000 });
      if (only) await adminReportsPage.verifyOnlyPatientListed(username);
      console.log(`[Reports] search variant "${label}" (${field} "${term}") found ${username}`);
    } catch (error) {
      pdrVariantFailures.push(`${label} (${field} "${term}"): ${(error as Error).message.split('\n')[0]}`);
    }
  }
  // Leave the grid on the patient's own row, as the exact Username search does.
  pdrPatientId = await adminReportsPage.revealPatientInPatientDataReport('Username', username, username);
});

Then('every search variant should have found that patient', async () => {
  console.log(`[Verify] Patient Data Report search variants - Expected: all found Actual: ${pdrVariantFailures.length ? pdrVariantFailures.join(' | ') : 'all found'}`);
  if (pdrVariantFailures.length) {
    throw new Error(`${pdrVariantFailures.length} search variant(s) did not find the patient:\n  - ${pdrVariantFailures.join('\n  - ')}`);
  }
});

// Table columns: field (Username | Patient ID), term, expected ("no results" | "no search").
// Gherkin trims table cells, so a whitespace-only term is written <spaces>; "\\" is one backslash.
When('the admin runs these Patient Data Report searches:', async ({ adminReportsPage }, table: DataTable) => {
  pdrBatchFailures = [];
  for (const row of table.hashes()) {
    const term = row.term === '<spaces>' ? '   ' : row.term;
    const label = `${row.field} ${JSON.stringify(term)} -> ${row.expected}`;
    try {
      const raised = await adminReportsPage.searchPatientDataReportWatchingForScripts(asSearchField(row.field), term);
      await adminReportsPage.verifyNoScriptRanFromSearch(term, raised);
      if (row.expected === 'no results') {
        await adminReportsPage.verifyPatientDataNoResults();
      } else if (row.expected === 'no search') {
        await adminReportsPage.verifyReportEmptyState('Patient Data Report');
        await adminReportsPage.verifyPatientDataGridControlsEnabled(false);
      } else {
        throw new Error(`unknown expectation "${row.expected}" - use "no results" or "no search"`);
      }
    } catch (error) {
      pdrBatchFailures.push(`${label}: ${(error as Error).message.split('\n')[0]}`);
    }
  }
  await adminReportsPage.clearPatientDataSearch();
});

Then('every one of those Patient Data Report searches should have behaved as expected', async () => {
  console.log(`[Verify] Patient Data Report search batch - Expected: every term as listed Actual: ${pdrBatchFailures.length ? pdrBatchFailures.join(' | ') : 'all as expected'}`);
  if (pdrBatchFailures.length) {
    throw new Error(`${pdrBatchFailures.length} search(es) misbehaved:\n  - ${pdrBatchFailures.join('\n  - ')}`);
  }
});

// Superset, not exact: a program deactivated inside the range is offered too, and the grid's
// Programs cell shows only current ones (see the Programs filter finding).
Then("the Report Category dropdown should offer every program in that patient's row", async ({ adminReportsPage }) => {
  await adminReportsPage.verifyReportCategoryIncludes(pdrFirstRowPrograms);
});

When('the admin opens the Download Report dialog for a listed patient with no program', async ({ adminReportsPage }) => {
  const row = await adminReportsPage.findPatientDataRowWithoutProgram();
  pdrPatientId = row.rowId;
  pdrRange = null;
  pdrPdf = null;
  await adminReportsPage.openPatientDataDownloadDialog(pdrPatientId);
});

When('the admin opens the Download Report dialog for the first listed patient', async ({ adminReportsPage }) => {
  const rows = await adminReportsPage.harvestPatientDataPage();
  if (!rows.length) {
    throw new Error('The Patient Data Report lists no patient to open the Download Report dialog for');
  }
  pdrPatientId = rows[0].rowId;
  pdrFirstRowPrograms = rows[0].programs;
  pdrRange = null;
  pdrPdf = null;
  await adminReportsPage.openPatientDataDownloadDialog(pdrPatientId);
});

When('the admin searches the Clinic Name filter for {string}', async ({ adminReportsPage }, term: string) => {
  const resolved = resolveClinicName(term);
  pdrClinicSearch = { term: resolved, offered: await adminReportsPage.searchPatientDataClinicFilter(resolved) };
});

Then('the Clinic Name filter should offer only matching clinics, including {string}', async ({ adminReportsPage }, clinicName: string) => {
  await adminReportsPage.verifyClinicFilterNarrowedTo(pdrClinicSearch.term, pdrClinicSearch.offered, resolveClinicName(clinicName));
});

Then('the Clinic Name filter should say no clinic matches', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyClinicFilterShowsNoMatch(pdrClinicSearch.term, pdrClinicSearch.offered);
});

When('the admin closes the Download Report dialog with its X button', async ({ adminReportsPage }) => {
  pdrCancelResult = await adminReportsPage.closePatientDataDownloadDialogWithX();
});

// --- Patient Data Report: Nurse role (features/Parallel/Reports/PatientDataReport_Nurse.feature) ---
//
// MEASURED 2026-10-21: the nurse reaches the report through the sidebar (its landing page shows four
// cards: Patient Monitoring, Patient Data, Clinic Monthly Goal, Code Summary), belongs to exactly one
// clinic (GET /api/users/me -> clinics [Nurse-Clinic], which is REFERENCE_CLINIC_NAME), and is shown
// only that clinic's patients. The admin creates the patients these scenarios read back.

Given('that the nurse is logged in and navigated to the Reports Page', async ({ nursePage, nurseNavDrawer }) => {
  await nursePage.goto('/');
  await nurseNavDrawer.gotoReportsPage();
});

async function openNursePatientDataReport(nursePage: Page, nurseNavDrawer: NavDrawer, nurseReportsPage: ReportsPage): Promise<void> {
  await nursePage.goto('/');
  await nurseNavDrawer.gotoReportsPage();
  await nurseReportsPage.openReport('Patient Data Report');
  await nurseReportsPage.verifyPatientDataReportPageShown();
}

When('the nurse opens the Patient Data Report', async ({ nursePage, nurseNavDrawer, nurseReportsPage }) => {
  await openNursePatientDataReport(nursePage, nurseNavDrawer, nurseReportsPage);
});

Then("the nurse's Patient Data Report page should be shown", async ({ nurseReportsPage }) => {
  await nurseReportsPage.verifyPatientDataReportPageShown();
});

When('the nurse searches the Patient Data Report by {string} for {string}', async ({ nurseReportsPage }, field: string, term: string) => {
  await nurseReportsPage.searchPatientDataReport(asSearchField(field), term);
});

Then('every Patient Data Report row the nurse sees should belong to {string}', async ({ nurseReportsPage }, clinicName: string) => {
  await nurseReportsPage.verifyPatientDataRowsBelongToClinic(resolveClinicName(clinicName));
});

Then("the nurse's Patient Data Report Clinic Name filter should offer only {string}", async ({ nurseReportsPage }, clinicName: string) => {
  const offered = await nurseReportsPage.readPatientDataClinicFilterOptions();
  await nurseReportsPage.verifyClinicFilterOffersExactly([resolveClinicName(clinicName)], offered);
});

When(
  'the nurse searches the Patient Data Report for that patient by {string}',
  async ({ nursePage, nurseNavDrawer, nurseReportsPage, patientContext }, field: string) => {
    const username = patientUsername(requirePatient(patientContext));
    await openNursePatientDataReport(nursePage, nurseNavDrawer, nurseReportsPage);
    pdrPatientId = await nurseReportsPage.revealPatientInPatientDataReport('Username', username, username);
    if (asSearchField(field) === 'Patient ID') {
      pdrPatientId = await nurseReportsPage.revealPatientInPatientDataReport('Patient ID', pdrPatientId, username);
    }
  }
);

Then("the nurse's Patient Data Report should list only that patient", async ({ nurseReportsPage, patientContext }) => {
  await nurseReportsPage.verifyOnlyPatientListed(patientUsername(requirePatient(patientContext)));
});

When('the admin notes an existing patient outside {string}', async ({ adminPage, adminNavDrawer, adminReportsPage }, clinicName: string) => {
  await openPatientDataReport(adminPage, adminNavDrawer, adminReportsPage);
  pdrOutsidePatient = await adminReportsPage.findPatientDataRowOutsideClinic(resolveClinicName(clinicName));
});

When("the nurse searches the Patient Data Report for that outside patient's {string}", async ({ nursePage, nurseNavDrawer, nurseReportsPage }, field: string) => {
  if (!pdrOutsidePatient) {
    throw new Error('No outside patient was noted - "the admin notes an existing patient outside ..." must run first');
  }
  await openNursePatientDataReport(nursePage, nurseNavDrawer, nurseReportsPage);
  const searchField = asSearchField(field);
  await nurseReportsPage.searchPatientDataReport(searchField, searchField === 'Patient ID' ? pdrOutsidePatient.patientId : pdrOutsidePatient.username);
});

Then("the nurse's Patient Data Report should show no results", async ({ nurseReportsPage }) => {
  await nurseReportsPage.verifyPatientDataNoResults();
});

When(
  "the nurse downloads that patient's {string} Patient Data Report PDF for the last {int} days with Form Submission {string}",
  async ({ nurseReportsPage }, program: string, days: number, answer: string) => {
    if (answer !== 'Yes' && answer !== 'No') {
      throw new Error(`Form Submission is "Yes" or "No", got "${answer}"`);
    }
    pdrPdf = null;
    await nurseReportsPage.openPatientDataDownloadDialog(requirePdrPatientId());
    await enterDownloadRange(nurseReportsPage, daysFromToday(-days), daysFromToday(0));
    await nurseReportsPage.selectReportCategory(program);
    await nurseReportsPage.selectFormSubmission(answer);
    pdrPdf = await nurseReportsPage.confirmPatientDataDownload();
  }
);

// --- Code Summary Report --------------------------------------------------

When('the admin downloads the {string} for {string}', async ({ adminPage, adminNavDrawer, adminReportsPage }, reportName: string, clinicName: string) => {
  await adminPage.goto('/');
  await adminNavDrawer.gotoReportsPage();
  await adminReportsPage.openReport(reportName as ReportName);
  await adminReportsPage.selectClinic(resolveClinicName(clinicName));
  await adminReportsPage.selectCurrentMonth();
  lastCodeSummaryDownload = await adminReportsPage.attemptDownloadCodeSummaryReport();
});

Then('the downloaded Code Summary Report should be a readable PDF', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyDownloadedPdfReadable(lastCodeSummaryDownload);
});

Then('the downloaded Code Summary Report should list that patient\'s PCM and BHI care codes', async ({ adminReportsPage, patientContext }) => {
  const patient = requirePatient(patientContext);
  const programs: ProgramName[] = ['PCM', 'BHI'];
  const expectedCodes = [...new Set(programs.flatMap((program) => getProgramCodes(program).map((c) => c.code)))];
  await adminReportsPage.verifyCodeSummaryListsPatientCodes(lastCodeSummaryDownload, patientUsername(patient), expectedCodes);
});

// ===========================================================================
// Time Tracking Report (features/Parallel/Reports/TimeTracking.feature)
// ===========================================================================
//
// Same ephemeral module-level handoff pattern the rest of this file already uses (see the note
// above `lastFoundProgramsText`): every value is freshly written by a When before the Then that
// reads it, within one scenario, and Playwright never interleaves two scenarios' steps in one
// worker.
let ttGeneratedPeriod = '';
let ttRequestsBeforePeriodChange = 0;
let ttGeneratedRows: TimeTrackingPatientRow[] = [];
let ttExpandedRowIds: string[] = [];
let ttExpandedRowId = '';
let ttSessions: TimeTrackingSessionRow[] = [];
let ttSearchTerm = '';
let ttVisibleAfterSearch: { patientId: string; patientName: string; phoneNo: string; clinicName: string; sessions: TimeTrackingSessionRow[] }[] = [];
// The report's "Total Reports" count at export time - the CSV covers the whole result set, not one page.
let ttReportTotalAtExport = -1;
let ttMultiClinicMonth = '';
// The clinic the scenario generated the report for, so a check can generate the same report afresh.
let ttGeneratedClinic = '';
// A Total Reports count noted before the scenario's own seeding - a handoff between a When and a
// later Then of the same scenario, always written before it is read.
let ttNotedTotal = -1;
let ttExcludedPatientIds: string[] = [];
let ttCsv: DownloadedCsv | null = null;
// Seeded end-to-end handoff: the nurse step records WHAT it logged, the admin's Then steps assert
// the report shows exactly that. Same single-scenario module-level pattern as the values above.
let ttSeededCommunication: {
  type: string;
  durationSeconds: number;
  note: string;
  /** The Date + Time of Call chosen on the form, as an instant, and when the form was submitted. */
  communicatedAt?: number;
  addedAt?: number;
} | null = null;
let ttSeededSessions: TimeTrackingSessionRow[] = [];

/** The month the scenarios generate against, and its UTC bounds, so the edge-case rules can be checked. */
function currentPeriod(): { monthName: string; start: Date; end: Date } {
  const now = new Date();
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0));
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0, 23, 59, 59));
  return { monthName: now.toLocaleString('en-US', { month: 'long' }), start, end };
}

function requireTtCsv(): DownloadedCsv {
  if (!ttCsv) {
    throw new Error('No Time Tracking Report CSV was exported in a previous step');
  }
  return ttCsv;
}

// --- Opening the report ----------------------------------------------------

When('the admin opens the {string}', async ({ adminReportsPage }, reportName: string) => {
  await adminReportsPage.openReport(reportName as ReportName);
});

Then('the Time Tracking Report page should be shown', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyTimeTrackingReportPageShown();
});

Then('the Time Tracking Report should show no data', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyTimeTrackingShowsNoData();
});

Then(
  'the Time Tracking Report should show the {string} empty state beneath a folder icon',
  async ({ adminReportsPage }, expectedText: string) => {
    await adminReportsPage.verifyTimeTrackingEmptyState(expectedText);
  }
);

// --- Controls --------------------------------------------------------------

Then('the Select Clinic control should be a multi-select dropdown with a search field', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyClinicControlIsSearchableMultiSelect();
});

Then('the Select Clinic dropdown should list the clinics the admin has access to', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyClinicDropdownListsClinics(REFERENCE_CLINIC_NAME);
});

Then('the period control should be a custom date picker', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyPeriodControlIsCustomDatePicker();
});

When('the admin selects the current period on the Time Tracking Report', async ({ adminReportsPage }) => {
  await adminReportsPage.selectTimeTrackingPeriod();
});

Then('the selected time period should be rendered inside the period control button', async ({ adminReportsPage }) => {
  await adminReportsPage.verifySelectedPeriodRenderedInDateControl(currentPeriod().monthName);
});

When('the admin selects {string} on the Time Tracking Report', async ({ adminReportsPage }, clinicName: string) => {
  await adminReportsPage.selectClinic(resolveClinicName(clinicName));
});

Then('the Generate Report button should be disabled', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyGenerateReportDisabled();
});

Then('the Generate Report button should be enabled', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyGenerateReportEnabled();
});

// --- Generating ------------------------------------------------------------

When(
  'the admin generates the Time Tracking Report for {string}',
  async ({ adminPage, adminNavDrawer, adminReportsPage }, clinicName: string) => {
    await adminPage.goto('/');
    await adminNavDrawer.gotoReportsPage();
    await adminReportsPage.openReport('Time Tracking Report');
    ttGeneratedClinic = resolveClinicName(clinicName);
    await adminReportsPage.generateTimeTrackingReport(ttGeneratedClinic);
    ttGeneratedRows = await adminReportsPage.readTimeTrackingPatientRows();
  }
);

When(
  'the admin selects {string} and the current period without pressing Generate Report',
  async ({ adminReportsPage }, clinicName: string) => {
    await adminReportsPage.selectClinicAndPeriodWithoutGenerating(resolveClinicName(clinicName));
  }
);

Then('the Time Tracking Report should not be generated yet', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyReportNotGeneratedYet();
});

When('the admin presses Generate Report', async ({ adminReportsPage }) => {
  ttGeneratedPeriod = await adminReportsPage.pressGenerateReportCapturingRequest();
});

When('the admin changes the selected period without pressing Generate Report', async ({ adminReportsPage }) => {
  ttRequestsBeforePeriodChange = await adminReportsPage.changePeriodWithoutGenerating();
});

Then('the Time Tracking Report should refresh automatically for the new period', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyReportAutoRefreshed(ttGeneratedPeriod, ttRequestsBeforePeriodChange);
});

When('the admin presses Generate Report again', async ({ adminReportsPage }) => {
  await adminReportsPage.pressGenerateReport();
});

// --- Results header --------------------------------------------------------

Then('the Time Tracking Report should show a {string} heading with a count badge', async ({ adminReportsPage }, _heading: string) => {
  await adminReportsPage.verifyTotalReportsHeadingAndBadge();
});

Then('the count badge should equal the number of patient rows returned', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyCountBadgeMatchesPatientRows();
});

Then(
  'the Time Tracking Report search field should be shown above the table with the placeholder {string}',
  async ({ adminReportsPage }, placeholder: string) => {
    await adminReportsPage.verifySearchFieldAboveTable(placeholder);
  }
);

/**
 * Derives the search term from the FIRST returned patient rather than from a hardcoded literal —
 * this runs read-only against whatever the configured clinic holds, so the suite cannot know a
 * patient's ID or name in advance.
 */
When(
  'the admin searches the Time Tracking Report by the first patient\'s {string}',
  async ({ adminReportsPage }, variant: string) => {
    const rows = ttGeneratedRows.length > 0 ? ttGeneratedRows : await adminReportsPage.readTimeTrackingPatientRows();
    if (rows.length === 0) {
      throw new Error('Expected the generated Time Tracking Report to return at least one patient to search for');
    }
    const first = rows[0];
    ttExcludedPatientIds = rows.slice(1).map((r) => r.patientId);
    switch (variant) {
      case 'full Patient ID':
        ttSearchTerm = first.patientId;
        break;
      case 'partial Patient ID':
        ttSearchTerm = first.patientId.slice(-4);
        break;
      case 'full Patient Name':
        ttSearchTerm = first.patientName;
        break;
      case 'partial name':
        ttSearchTerm = first.patientName.split(/\s+/)[0].slice(0, 3);
        break;
      case 'uppercase name':
        ttSearchTerm = first.patientName.split(/\s+/)[0].toUpperCase();
        break;
      case 'lowercase name':
        ttSearchTerm = first.patientName.split(/\s+/)[0].toLowerCase();
        break;
      default:
        throw new Error(`Unknown Time Tracking Report search variant "${variant}"`);
    }
    await adminReportsPage.searchTimeTrackingReport(ttSearchTerm);
  }
);

Then('only Time Tracking Report rows matching that search should be shown', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyRowsMatchSearch(ttSearchTerm);
});

When('the admin searches the Time Tracking Report for {string}', async ({ adminReportsPage }, query: string) => {
  ttGeneratedRows = ttGeneratedRows.length > 0 ? ttGeneratedRows : await adminReportsPage.readTimeTrackingPatientRows();
  ttSearchTerm = query;
  await adminReportsPage.searchTimeTrackingReport(query);
});

Then('the Time Tracking Report should show the {string} message', async ({ adminReportsPage }, _expected: string) => {
  await adminReportsPage.verifyNoSearchMatchesMessage();
});

When('the admin clears the Time Tracking Report search', async ({ adminReportsPage }) => {
  await adminReportsPage.clearTimeTrackingSearch();
});

Then('the generated Time Tracking Report result set should be restored', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyResultSetRestored(ttGeneratedRows);
});

// --- Patient rows ----------------------------------------------------------

Then('the Time Tracking Report columns should be {string} in that order', async ({ adminReportsPage }, expected: string) => {
  await adminReportsPage.verifyParentColumnOrder(expected);
});

Then('the Time Tracking Report should show one row per patient', async ({ adminReportsPage }) => {
  ttGeneratedRows = await adminReportsPage.verifyOneRowPerPatient();
});

Then('every Time Tracking Report row should belong to the selected clinic', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyRowsBelongToClinic(REFERENCE_CLINIC_NAME);
});

Then('every Time Tracking Report row\'s Programs cell should render one programme pill per enrolled programme', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyProgramsRenderAsPills();
});

Then('every Time Tracking Report row should be collapsed', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyAllRowsCollapsed();
});

When('the admin expands the first two Time Tracking Report patient rows', async ({ adminReportsPage }) => {
  ttExpandedRowIds = await adminReportsPage.expandFirstTimeTrackingRows(2);
});

Then('both Time Tracking Report rows should stay expanded', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyRowsStayExpanded(ttExpandedRowIds);
});

// --- Monitoring session rows ----------------------------------------------

When('the admin expands the first Time Tracking Report patient row that has monitoring sessions', async ({ adminReportsPage }) => {
  const found = await adminReportsPage.expandFirstRowWithSessions();
  ttExpandedRowId = found.rowId;
  ttSessions = found.sessions;
});

Then('the nested monitoring session columns should be {string} in that order', async ({ adminReportsPage }, expected: string) => {
  await adminReportsPage.verifySessionColumnOrder(ttExpandedRowId, expected);
});

Then('every monitoring session row should show a Code and a Program pill', async ({ adminReportsPage }) => {
  await adminReportsPage.verifySessionsShowCodeAndProgramPill(ttSessions);
});

Then('every monitoring session\'s Start and End should show the full date and time in PST', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyTimestampsShowPst(ttSessions);
});

Then('every monitoring session\'s Duration should be formatted as minutes and seconds', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyDurationFormat(ttSessions);
});

Then('every monitoring session\'s Status should render as a pill using a defined status value', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyStatusPills(ttSessions);
});

Then('every monitoring session should be attributed to a nurse showing their id on a second line', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyNurseAttribution(ttSessions);
});

Then('the monitoring session rows should be sorted by Start with the newest first', async ({ adminReportsPage }) => {
  await adminReportsPage.verifySessionsSortedByStartNewestFirst(ttSessions);
});

When('the admin expands a Time Tracking Report patient row that has no monitoring sessions', async ({ adminReportsPage }) => {
  const found = await adminReportsPage.expandFirstRowWithoutSessions();
  // Cleared, never left stale: an earlier scenario's row id must not be asserted against here.
  ttExpandedRowId = found ? found.rowId : '';
});

Then('the expanded area should show the {string} message', async ({ adminReportsPage }, _expected: string) => {
  await adminReportsPage.verifyNoSessionsForPatientMessage(ttExpandedRowId || null);
});

// --- Sort ------------------------------------------------------------------

Then('a Sort By control should be shown alongside the Time Tracking Report search field', async ({ adminReportsPage }) => {
  await adminReportsPage.verifySortControlPresent();
});

// --- Aggregate steps ------------------------------------------------------
//
// Each replaces a Scenario Outline whose examples exercised ONE capability with different data.
// The page-object method banks every example's outcome and throws once listing them all, so a run
// still reports every variant - the Outline's real value - without producing N identical red
// scenarios for one broken capability.

Then('the admin should be able to find the first patient by every supported search variant', async ({ adminReportsPage }) => {
  await adminReportsPage.verifySearchFindsFirstPatientByEveryVariant();
});

Then(
  'a Time Tracking Report search matching nothing should show only the {string} empty state, and clearing it should restore the results',
  async ({ adminReportsPage }, noMatchMessage: string) => {
    await adminReportsPage.verifyNonMatchingSearchesReportAndRestore(['zzz-no-match-99', '@#$%^&*()'], noMatchMessage);
  }
);

Then('the admin should be able to sort the Time Tracking Report by both Sort By options', async ({ adminReportsPage }) => {
  await adminReportsPage.verifySortByEveryDefinedOption();
});

Then('the admin should be able to filter the Time Tracking Report by Program', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyFilterByProgram();
});

Then('the Sort By control should offer the Patient ID Asc and Desc sort options', async ({ adminReportsPage }) => {
  await adminReportsPage.verifySortOptionsOffered();
});

Then('the Time Tracking Report sort should default to {string}', async ({ adminReportsPage }, option: string) => {
  await adminReportsPage.verifyDefaultSortOption(option);
});

When('the admin sorts the Time Tracking Report by {string}', async ({ adminReportsPage }, option: string) => {
  await adminReportsPage.sortTimeTrackingReportBy(option);
});

Then('the Time Tracking Report patient rows should be sorted by {string}', async ({ adminReportsPage }, option: string) => {
  await adminReportsPage.verifyPatientRowsSortedBy(option);
});

// --- Filters ---------------------------------------------------------------
//
// Follows the portal (requester's decision, 2026-09-24): one "Programs" filter with Select All
// and Apply. The story's Status/Nurse filters and Clear All are no longer asserted.

Then('a Filters control should be shown alongside the Time Tracking Report search field', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyFiltersControlPresent();
});

When('the admin opens the Time Tracking Report filter panel', async ({ adminReportsPage }) => {
  await adminReportsPage.openTimeTrackingFilterPanel();
});

Then('the filter panel should offer only the Programs filter', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyFilterDimensionsOffered();
});

Then('the Programs filter should offer {string}', async ({ adminReportsPage }, expected: string) => {
  await adminReportsPage.verifyFilterOptions('Programs', expected);
});

Then('the filter panel should show a Select All option and an Apply action', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyFilterPanelActions();
});

When('the admin selects all Time Tracking Report filter options', async ({ adminReportsPage }) => {
  await adminReportsPage.selectAllTimeTrackingFilterOptions();
});

Then('every Time Tracking Report filter option should be selected', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyAllFilterOptionsSelected();
});

// --- Nested session column sorting -------------------------------------------

Then('only the nested Start, End and Duration columns should be sortable, with Start sorted newest first', async ({ adminReportsPage }) => {
  await adminReportsPage.verifySortableSessionColumns(ttExpandedRowId);
});

Then('the nested {string} column should sort the monitoring session rows ascending and descending', async ({ adminReportsPage }, column: string) => {
  await adminReportsPage.verifySessionColumnSortsBothWays(ttExpandedRowId, column);
});

// --- Export ----------------------------------------------------------------

Then('an Export CSV button should be shown above the table on the right', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyExportCsvButtonAboveTableOnRight();
});

When('the admin exports the Time Tracking Report as CSV', async ({ adminReportsPage }) => {
  // Snapshot what is on screen BEFORE the export, so "every row currently visible" is compared
  // against the state the export was taken from rather than a later re-read.
  ttVisibleAfterSearch = await adminReportsPage.readAllSessions();
  ttReportTotalAtExport = (await adminReportsPage.readTotalReportsBadge()).count;
  ttCsv = await adminReportsPage.exportTimeTrackingCsv();
});

Then('the exported CSV should carry the Time Tracking Report columns', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyCsvColumns(requireTtCsv());
});

Then('every visible monitoring session should match its exported CSV row field by field', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyCsvMatchesTable(requireTtCsv(), ttVisibleAfterSearch);
});

Then('the exported CSV should cover exactly the patients the report returned', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyCsvPatientCountMatchesReport(requireTtCsv(), ttReportTotalAtExport, ttGeneratedClinic);
});

Then('the exported CSV timestamp columns should be headed Start and End with no timezone', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyCsvTimestampHeadersArePlain(requireTtCsv());
});

Then('every exported CSV Start and End should show the date and time in PST', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyCsvTimestampValuesInPst(requireTtCsv());
});

Then('the exported CSV should not contain the patients excluded by the search', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyCsvExcludesPatients(requireTtCsv(), ttExcludedPatientIds);
});


// --- Business rules and edge cases ----------------------------------------

Then('every monitoring session\'s Start should fall inside the selected period', async ({ adminReportsPage }) => {
  const period = currentPeriod();
  await adminReportsPage.verifyEverySessionStartsInPeriod(period.start, period.end);
});

Then('a monitoring session whose End falls outside the selected period should still show its true End', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyStraddlingSessionShowsTrueEnd(currentPeriod().end);
});

Then('every monitoring session should be closed with an End and a final status', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyNoOngoingSessions();
});

Then('every monitoring session row should show the care codes it credited and one nurse', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyCareCodesAndNursePerEntry();
});

Then('consecutive portal monitoring sessions should chain each Start to the previous End', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyPortalSessionsChain();
});

Then('monitoring sessions created from a single communication should share identical Start End and Duration', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyCommunicationEntriesShareTimings();
});

Then(
  'the seeded patient\'s sessions should show the {string} and {string} Programs',
  async ({ adminReportsPage, patientContext }, programA: string, programB: string) => {
    requirePatient(patientContext);
    await adminReportsPage.verifySeededSessionPrograms(ttSeededSessions, [programA, programB], []);
  }
);

Then(
  'the seeded patient\'s sessions should no longer show the {string} Program but still show {string}',
  async ({ adminReportsPage, patientContext }, removed: string, stillActive: string) => {
    requirePatient(patientContext);
    await adminReportsPage.verifySeededSessionPrograms(ttSeededSessions, [stillActive], [removed]);
  }
);

Then(
  'the seeded patient\'s Programs should no longer show {string} but still show {string}',
  async ({ adminReportsPage, patientContext }, removed: string, stillActiveCsv: string) => {
    const patient = requirePatient(patientContext);
    const stillActive = stillActiveCsv.split(',').map((p) => p.trim()).filter(Boolean);
    await adminReportsPage.verifySeededPatientProgramsAfterDeactivation(patientUsername(patient), removed, stillActive);
  }
);

Then('the seeded patient should not be listed in the Time Tracking Report', async ({ adminReportsPage, patientContext }) => {
  const patient = requirePatient(patientContext);
  await adminReportsPage.verifyPatientNotListed(patientUsername(patient));
});

// --- Periods, pagination, clinics and counts ------------------------------

Then(
  'every period shortcut should show only the data for its own dates, or {string} when it has none',
  async ({ adminReportsPage }, emptyMessage: string) => {
    await adminReportsPage.verifyEveryPeriodShortcut(emptyMessage);
  }
);

Then('every monitoring session shown should start inside the dates the report was run for', async ({ adminReportsPage }) => {
  await adminReportsPage.verifySessionsStartInsideRunPeriod();
});

When('the admin selects a custom period from the 1st of the current month to today', async ({ adminReportsPage }) => {
  await adminReportsPage.selectTimeTrackingCustomRange();
});

Then('the period control should read the custom range', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyPeriodControlReads('custom');
});

Then('the Time Tracking Report should be run for the custom range in Pacific time', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyReportRunForPeriod('custom');
});

Then('the seeded communication should not be reported under {string}', async ({ adminReportsPage, patientContext }, period: string) => {
  await adminReportsPage.verifySeededCommunicationNotInPeriod(patientUsername(requirePatient(patientContext)), period);
});

When('the admin changes the Time Tracking Report period to the {string} shortcut', async ({ adminReportsPage }, shortcut: string) => {
  await adminReportsPage.selectTimeTrackingPeriodShortcut(shortcut);
});

When('the admin changes the Time Tracking Report period to {string}', async ({ adminReportsPage }, monthName: string) => {
  await adminReportsPage.changeTimeTrackingPeriodToMonth(monthName);
});

Then('the Time Tracking Report should list no patients', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyNoPatientRows();
});

Then(
  'the seeded patient should be listed only under the period shortcuts that include its sessions',
  async ({ adminReportsPage, patientContext }) => {
    await adminReportsPage.verifySeededPatientListedOnlyForPeriodsContaining(patientUsername(requirePatient(patientContext)));
  }
);

When('the admin shows {int} rows per page in the Time Tracking Report', async ({ adminReportsPage }, size: number) => {
  await adminReportsPage.setTimeTrackingRowsPerPage(size);
});

Then('the Time Tracking Report should show {int} patients per page across the right number of pages', async ({ adminReportsPage }, size: number) => {
  await adminReportsPage.verifyTimeTrackingPageSize(size);
});

Then('re-picking {int} rows per page on a later page should keep the Time Tracking Report on screen', async ({ adminReportsPage }, size: number) => {
  await adminReportsPage.verifyReportSurvivesRowsPerPageReselection(size);
});

Then('paging through the Time Tracking Report at {int} rows per page should show every patient exactly once', async ({ adminReportsPage }, size: number) => {
  await adminReportsPage.verifyPagingShowsEveryPatientOnce(size);
});

When('the admin notes the Time Tracking Report\'s Total Reports count', async ({ adminReportsPage }) => {
  ttNotedTotal = await adminReportsPage.readTimeTrackingTotal();
});

Then('the Total Reports count should have grown by at least {int}', async ({ adminReportsPage }, atLeast: number) => {
  if (ttNotedTotal < 0) {
    throw new Error('No Total Reports count was noted in a previous step');
  }
  await adminReportsPage.verifyTotalGrewBy(ttNotedTotal, atLeast);
});

When(
  'the nurse logs a {string} communication of {int} seconds against each of those patients',
  async ({ nursePage, nurseNavDrawer, nurseMonitoringPage, patientContext }, communicationType: string, seconds: number) => {
    const patients = patientContext.seededPatients ?? [];
    if (patients.length === 0) {
      throw new Error('No patients were added by a previous "the admin adds <n> patients with ..." step');
    }
    for (const patient of patients) {
      patientContext.patient = patient;
      await logCommunicationAgainstSeededPatient(nursePage, nurseNavDrawer, nurseMonitoringPage, patientContext, {
        type: communicationType,
        durationValue: seconds,
        durationUnit: 'Seconds',
        logTime: true,
      });
    }
  }
);

Then('each of those patients should be listed with exactly {int} communication', async ({ adminReportsPage, nurseNavDrawer, patientContext }, expected: number) => {
  const patients = patientContext.seededPatients ?? [];
  if (patients.length === 0) {
    throw new Error('No patients were added by a previous "the admin adds <n> patients with ..." step');
  }
  const nurseName = await nurseNavDrawer.getSignedInUserName();
  for (const patient of patients) {
    await adminReportsPage.verifySeededPatientCommunicationCount(patientUsername(patient), expected, nurseName);
  }
});

When(
  'the admin finds a month with Time Tracking Report data for {string} and {string}',
  async ({ adminPage, adminNavDrawer, adminReportsPage, patientContext }, first: string, second: string) => {
    const clinics = [resolveClinicName(first), resolveClinicName(second)];
    const now = new Date();
    const candidateMonths = Array.from({ length: 12 }, (_, offset) => {
      const date = new Date(now.getFullYear(), now.getMonth() - offset, 1);
      return date.toLocaleString('en-US', { month: 'long' });
    });
    ttMultiClinicMonth = '';
    patientContext.reportClinicTotals = undefined;

    for (const month of candidateMonths) {
      const totals: Record<string, number> = {};
      for (const clinic of clinics) {
        await adminPage.goto('/');
        await adminNavDrawer.gotoReportsPage();
        await adminReportsPage.openReport('Time Tracking Report');
        await adminReportsPage.generateTimeTrackingReport(clinic, month);
        totals[clinic] = await adminReportsPage.readTimeTrackingTotal();
      }
      console.log(`[Reports] Time Tracking Report data for ${month}: ${JSON.stringify(totals)}`);
      if (Object.values(totals).every((total) => total > 0)) {
        ttMultiClinicMonth = month;
        patientContext.reportClinicTotals = totals;
        return;
      }
    }

    throw new Error(
      `No month in the last 12 months has Time Tracking Report data for both clinics: ${clinics.join(', ')}`
    );
  }
);

When(
  'the admin generates the Time Tracking Report for {string} and {string}',
  async ({ adminPage, adminNavDrawer, adminReportsPage }, first: string, second: string) => {
    if (!ttMultiClinicMonth) {
      throw new Error('The shared data month was not selected before generating the multi-clinic report');
    }
    await adminPage.goto('/');
    await adminNavDrawer.gotoReportsPage();
    await adminReportsPage.openReport('Time Tracking Report');
    await adminReportsPage.generateTimeTrackingReportForClinics([resolveClinicName(first), resolveClinicName(second)], ttMultiClinicMonth);
  }
);

Then('the Time Tracking Report and its export should cover the patients of both clinics', async ({ adminReportsPage, patientContext }) => {
  if (!patientContext.reportClinicTotals) {
    throw new Error('No per-clinic Total Reports counts were noted in a previous step');
  }
  await adminReportsPage.verifyReportCoversClinics(requireTtCsv(), patientContext.reportClinicTotals);
});

When('the nurse generates the Time Tracking Report for {string}', async ({ nursePage, nurseNavDrawer, nurseReportsPage }, clinicName: string) => {
  await nursePage.goto('/');
  await nurseNavDrawer.gotoReportsPage();
  await nurseReportsPage.openReport('Time Tracking Report');
  await nurseReportsPage.generateTimeTrackingReport(resolveClinicName(clinicName));
});

Then('the seeded patient should be listed in the nurse\'s Time Tracking Report', async ({ nurseReportsPage, patientContext }) => {
  ttSeededSessions = await nurseReportsPage.verifySeededPatientAppears(patientUsername(requirePatient(patientContext)));
});

// --- Nurse role -----------------------------------------------------------
//
// CONFIRMED LIVE 2026-09-23: the Nurse role CANNOT open this report. Its sidebar has a Reports
// link and /reports loads, but the landing page renders zero report cards and navigating straight
// to /reports/time-tracking-report redirects to /monitoring. So the nurse is the role that
// PRODUCES monitoring sessions and the admin is the role that reads them back — which is exactly
// how the seeded end-to-end scenarios below are wired.

When('the nurse opens the Reports page', async ({ nursePage, nurseNavDrawer }) => {
  await nursePage.goto('/');
  await nurseNavDrawer.gotoReportsPage();
});

/**
 * RE-CHECKED 2026-09-23 (late): the Nurse role CAN now open this report - its Reports landing page
 * offers all seven cards including Time Tracking Report, and the route renders the report's own
 * controls. Earlier the same day it offered ZERO cards and redirected to /monitoring.
 *
 * So the access boundary moved, and the scenario that asserted the report was withheld was
 * asserting a state the app had left. It now checks the criterion the user story actually states -
 * "a NXTSTIM portal user WITH ACCESS TO REPORTS" can generate the report - rather than a
 * permission snapshot that has already proved volatile.
 */
Then('the nurse should be able to generate the Time Tracking Report for {string}', async ({ nurseReportsPage }, clinicName: string) => {
  await nurseReportsPage.verifyTimeTrackingReportAccessible();
  await nurseReportsPage.openReport('Time Tracking Report');
  await nurseReportsPage.verifyTimeTrackingReportPageShown();
  await nurseReportsPage.generateTimeTrackingReport(resolveClinicName(clinicName));
  await nurseReportsPage.verifyRowsBelongToClinic(resolveClinicName(clinicName));
});

// --- Seeded end-to-end: nurse activity surfacing in the report ------------

/**
 * The nurse logs a communication of a KNOWN type and duration against the patient the admin just
 * created on the reference clinic. Runs in the nurse's own browser context; the patient comes from
 * `patientContext`, which the admin step populated within this same scenario.
 *
 * `logTimeToPatientProfile` is true deliberately: only a communication whose time is logged
 * credits a care code, and the Code/duration assertions that follow this step need one. A
 * communication logged WITHOUT time still appears, with "-" in its Code cell - that rule has its
 * own scenario (the "with Log Time" steps below).
 */
async function logCommunicationAgainstSeededPatient(
  page: Page,
  navDrawer: NavDrawer,
  monitoringPage: MonitoringPage,
  patientContext: PatientContext,
  communication: {
    type: string;
    durationValue: number;
    durationUnit: 'Minutes' | 'Seconds';
    logTime: boolean;
    program?: ProgramName;
    date?: { day: number; month: number; year: number };
    timeOfCall?: TimeOfCall;
  }
): Promise<void> {
  const patient = requirePatient(patientContext);
  // addInitScript-based, so it has to be installed before the context's next navigation —
  // same ordering the Monitoring feature's Background uses.
  await monitoringPage.installActivityKeepAlive();
  await page.goto('/');
  await navDrawer.gotoMonitoringPage();
  await monitoringPage.installMonitoringPauseHandler();
  await monitoringPage.openPatientMonitoringDetail(patient);

  // Defaults to the patient's first programme; a scenario that needs time on a specific one
  // (e.g. to deactivate one programme and keep another) names it.
  const program = communication.program ?? patient.activeProgram[0].programName;
  const note = `Time Tracking Report coverage ${communication.type}`;
  await monitoringPage.selectCarePlan(program);
  await monitoringPage.openCommunicationTab();
  await monitoringPage.addCommunication(
    {
      durationValue: communication.durationValue,
      durationUnit: communication.durationUnit,
      communicationType: communication.type,
      logTimeToPatientProfile: communication.logTime,
      expectedBillableService: program,
      note,
      date: communication.date,
      timeOfCall: communication.timeOfCall,
    },
    // Re-selecting the care plan resets the detail tab back to Patient Profile, so a retry has
    // to redo both steps in order (see MonitoringPage.monitorCarePlan's note).
    async () => {
      await monitoringPage.selectCarePlan(program);
      await monitoringPage.openCommunicationTab();
    }
  );
  ttSeededCommunication = {
    type: communication.type,
    durationSeconds: communication.durationUnit === 'Minutes' ? communication.durationValue * 60 : communication.durationValue,
    note,
  };
}

When('the nurse deletes the logged communication', async ({ nursePage, nurseNavDrawer, nurseMonitoringPage, patientContext }) => {
  if (!ttSeededCommunication) {
    throw new Error('No communication was logged by the nurse in a previous step');
  }
  const patient = requirePatient(patientContext);
  await nursePage.goto('/');
  await nurseNavDrawer.gotoMonitoringPage();
  await nurseMonitoringPage.openPatientMonitoringDetail(patient);
  await nurseMonitoringPage.selectCarePlan(patient.activeProgram[0].programName);
  await nurseMonitoringPage.openCommunicationTab();
  await nurseMonitoringPage.deleteCommunication(ttSeededCommunication.note);
});

Then('the deleted communication should no longer appear in the Time Tracking Report', async ({ adminReportsPage, patientContext }) => {
  if (!ttSeededCommunication) {
    throw new Error('No communication was logged by the nurse in a previous step');
  }
  await adminReportsPage.verifySeededCommunicationRemoved(patientUsername(requirePatient(patientContext)), ttSeededCommunication.durationSeconds);
});

When(
  'the nurse logs a {string} communication of {int} minutes against the patient',
  async (
    { nursePage, nurseNavDrawer, nurseMonitoringPage, patientContext },
    communicationType: string,
    minutes: number
  ) => {
    await logCommunicationAgainstSeededPatient(nursePage, nurseNavDrawer, nurseMonitoringPage, patientContext, {
      type: communicationType,
      durationValue: minutes,
      durationUnit: 'Minutes',
      logTime: true,
    });
  }
);

When(
  'the nurse logs a {string} communication of {int} minutes on {string} against the patient',
  async (
    { nursePage, nurseNavDrawer, nurseMonitoringPage, patientContext },
    communicationType: string,
    minutes: number,
    program: string
  ) => {
    await logCommunicationAgainstSeededPatient(nursePage, nurseNavDrawer, nurseMonitoringPage, patientContext, {
      type: communicationType,
      durationValue: minutes,
      durationUnit: 'Minutes',
      logTime: true,
      program: program.trim().toUpperCase() as ProgramName,
    });
  }
);

/**
 * Logs a communication dated in the PAST at a known Time of Call. The Date is counted back on the
 * browser's own calendar and the instant is computed by the browser, so it is the moment the user
 * meant in their own zone - exactly what the report must convert to PST.
 */
When(
  'the nurse logs a {string} communication of {int} minutes against the patient dated {int} days ago at {string}',
  async (
    { nursePage, nurseNavDrawer, nurseMonitoringPage, patientContext },
    communicationType: string,
    minutes: number,
    daysAgo: number,
    time: string
  ) => {
    const match = time.trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
    if (!match) {
      throw new Error(`Time of Call must read like "10:30 AM", got "${time}"`);
    }
    const timeOfCall: TimeOfCall = { hour: Number(match[1]), minute: Number(match[2]), meridiem: match[3].toUpperCase() as 'AM' | 'PM' };
    if (timeOfCall.hour < 1 || timeOfCall.hour > 12 || timeOfCall.minute % 5 !== 0 || timeOfCall.minute > 55) {
      throw new Error(`Time of Call "${time}" cannot be picked: the clock offers hours 1-12 and minutes in steps of 5`);
    }
    const hour24 = (timeOfCall.hour % 12) + (timeOfCall.meridiem === 'PM' ? 12 : 0);
    const { date, communicatedAt } = await nursePage.evaluate(
      ({ daysAgo, hour24, minute }) => {
        const now = new Date();
        const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo, hour24, minute);
        return {
          date: { day: day.getDate(), month: day.getMonth() + 1, year: day.getFullYear() },
          communicatedAt: day.getTime(),
        };
      },
      { daysAgo, hour24, minute: timeOfCall.minute }
    );
    await logCommunicationAgainstSeededPatient(nursePage, nurseNavDrawer, nurseMonitoringPage, patientContext, {
      type: communicationType,
      durationValue: minutes,
      durationUnit: 'Minutes',
      logTime: true,
      date,
      timeOfCall,
    });
    ttSeededCommunication = { ...ttSeededCommunication!, communicatedAt, addedAt: Date.now() };
  }
);

Then('the seeded communication\'s Start should show its chosen Date and Time of Call converted to PST', async ({ adminReportsPage }) => {
  if (ttSeededCommunication?.communicatedAt === undefined || ttSeededCommunication.addedAt === undefined) {
    throw new Error('No dated communication recorded - "the nurse logs a ... communication ... dated ... days ago at ..." must run first');
  }
  await adminReportsPage.verifySeededCommunicationStartInPst(ttSeededSessions, ttSeededCommunication.communicatedAt, ttSeededCommunication.addedAt);
});

/**
 * Seconds twin of the step above, for a duration that has BOTH minutes and seconds (e.g. 125s ->
 * "2m 05s"). The Add Communication form's Duration Unit offers Seconds, so the exact value is
 * seeded rather than hoped for in live monitoring data.
 */
When(
  'the nurse logs a {string} communication of {int} seconds against the patient',
  async (
    { nursePage, nurseNavDrawer, nurseMonitoringPage, patientContext },
    communicationType: string,
    seconds: number
  ) => {
    await logCommunicationAgainstSeededPatient(nursePage, nurseNavDrawer, nurseMonitoringPage, patientContext, {
      type: communicationType,
      durationValue: seconds,
      durationUnit: 'Seconds',
      logTime: true,
    });
  }
);

/**
 * "Log Time from Patient Profile" decides whether a communication credits a care code, and so
 * whether its Time Tracking entry shows a Code or "-". The field is permission-scoped: the Nurse's
 * form offers Yes/No, the Admin's form does not render it at all, so an admin-added communication
 * is always "no time logged". "Not offered" in the feature file names that admin case explicitly.
 * Two step definitions rather than a role parameter, so the admin example never spins up the
 * nurse's browser context (fixtures are created as soon as a step requests them).
 */
When(
  'the admin logs a {string} communication of {int} minutes against the patient with Log Time {string}',
  async ({ adminPage, adminNavDrawer, adminMonitoringPage, patientContext }, communicationType: string, minutes: number, logTime: string) => {
    if (logTime.trim().toLowerCase() !== 'not offered') {
      throw new Error(`The Admin's Add Communication form has no "Log Time from Patient Profile" field, so Log Time must be "Not offered" for the admin, got "${logTime}"`);
    }
    await logCommunicationAgainstSeededPatient(adminPage, adminNavDrawer, adminMonitoringPage, patientContext, {
      type: communicationType,
      durationValue: minutes,
      durationUnit: 'Minutes',
      logTime: false,
    });
    recordLoggedCommunication(patientContext, { who: 'admin', logTime, durationSeconds: minutes * 60, timeLogged: false });
  }
);

When(
  'the nurse logs a {string} communication of {int} minutes against the patient with Log Time {string}',
  async ({ nursePage, nurseNavDrawer, nurseMonitoringPage, patientContext }, communicationType: string, minutes: number, logTime: string) => {
    const choice = logTime.trim().toLowerCase();
    if (choice !== 'yes' && choice !== 'no') {
      throw new Error(`The Nurse's Add Communication form offers "Log Time from Patient Profile" as Yes/No, got "${logTime}"`);
    }
    await logCommunicationAgainstSeededPatient(nursePage, nurseNavDrawer, nurseMonitoringPage, patientContext, {
      type: communicationType,
      durationValue: minutes,
      durationUnit: 'Minutes',
      logTime: choice === 'yes',
    });
    recordLoggedCommunication(patientContext, { who: 'nurse', logTime, durationSeconds: minutes * 60, timeLogged: choice === 'yes' });
  }
);

/**
 * Durations must be distinct: the report entry of each communication is identified by its
 * Duration, so two communications of the same length could not be told apart and one would
 * silently be verified against the other's row.
 */
function recordLoggedCommunication(
  patientContext: PatientContext,
  communication: NonNullable<PatientContext['loggedCommunications']>[number]
): void {
  const logged = (patientContext.loggedCommunications ??= []);
  if (logged.some((c) => c.durationSeconds === communication.durationSeconds)) {
    throw new Error(
      `Each communication in one scenario needs a distinct duration so its report entry can be identified; ${communication.durationSeconds}s is already used`
    );
  }
  logged.push(communication);
}

Then(
  'each logged communication\'s entry should show the Code only when its time was logged',
  async ({ adminReportsPage, patientContext }) => {
    const logged = patientContext.loggedCommunications ?? [];
    if (logged.length === 0) {
      throw new Error('No communication with a Log Time choice was logged in a previous step');
    }
    const program = requirePatient(patientContext).activeProgram[0].programName;
    await adminReportsPage.verifySeededCommunicationCodes(
      ttSeededSessions,
      logged,
      getProgramCodes(program).map((c) => c.code)
    );
  }
);

Then('the seeded patient should be listed in the Time Tracking Report', async ({ adminReportsPage, patientContext }) => {
  const patient = requirePatient(patientContext);
  ttSeededSessions = await adminReportsPage.verifySeededPatientAppears(patientUsername(patient));
});

Then('the seeded communication\'s Duration should be shown in minutes and seconds', async ({ adminReportsPage }) => {
  if (!ttSeededCommunication) {
    throw new Error('No seeded communication recorded in this scenario - a "the nurse logs a ... communication of ... seconds" step must run first');
  }
  await adminReportsPage.verifySeededDurationShownAsMinutesAndSeconds(ttSeededSessions, ttSeededCommunication.durationSeconds);
});

Then(
  'the logged communication should appear as a monitoring session carrying its type duration and nurse',
  async ({ nurseNavDrawer, adminReportsPage }) => {
    if (!ttSeededCommunication) {
      throw new Error('No communication was logged by the nurse in a previous step');
    }
    // The report attributes sessions by the nurse's DISPLAY name, and .env only carries an email
    // alias — so it is read off the app's own topbar rather than hardcoded.
    const nurseName = await nurseNavDrawer.getSignedInUserName();
    await adminReportsPage.verifySeededCommunicationSession(ttSeededSessions, {
      communicationType: ttSeededCommunication.type,
      durationSeconds: ttSeededCommunication.durationSeconds,
      nurseName,
    });
  }
);

Then('the communication\'s entry should list {int} care code(s) with the time credited to each', async ({ adminReportsPage, patientContext }, expectedCodes: number) => {
  if (!ttSeededCommunication) {
    throw new Error('No communication was logged by the nurse in a previous step');
  }
  const program = requirePatient(patientContext).activeProgram[0].programName;
  await adminReportsPage.verifySeededCommunicationCreditsItsCareCodes(
    ttSeededSessions,
    ttSeededCommunication.durationSeconds,
    getProgramCodes(program).map((c) => c.code),
    expectedCodes
  );
});

Then(
  'the nurse\'s ongoing portal monitoring should appear as an In progress session attributed to the nurse',
  async ({ nurseNavDrawer, adminReportsPage }) => {
    const nurseName = await nurseNavDrawer.getSignedInUserName();
    await adminReportsPage.verifySeededPortalSessionInProgress(ttSeededSessions, nurseName);
  }
);

/**
 * Ends the nurse's portal session the way a nurse does: an in-app navigation away from the
 * patient's monitoring page (sidebar link, not a reload - a reload reads as a lost connection).
 * The report's status is then expected to move from "In progress" to a closing status.
 */
When('the nurse navigates away from the patient\'s monitoring page', async ({ nursePage, nurseNavDrawer }) => {
  await nurseNavDrawer.gotoReportsPage();
  await nursePage.waitForURL(/\/reports/, { timeout: 30000 });
  // Give the app a moment to post the session's closing event before the admin re-reads.
  await nursePage.waitForTimeout(5000);
});

Then('the nurse\'s portal monitoring Start should be shown converted to Pacific time labelled PST', async ({ adminReportsPage, patientContext }) => {
  if (!patientContext.monitoringWindow) {
    throw new Error('No monitoring window recorded - "the nurse monitors each enrolled program\'s care codes" must run first');
  }
  await adminReportsPage.verifySeededPortalSessionStartInPst(ttSeededSessions, patientContext.monitoringWindow);
});

Then(
  'the nurse\'s portal monitoring should appear as a closed monitoring session attributed to the nurse',
  async ({ nurseNavDrawer, adminReportsPage }) => {
    const nurseName = await nurseNavDrawer.getSignedInUserName();
    await adminReportsPage.verifySeededPortalSession(ttSeededSessions, nurseName);
  }
);

// ===========================================================================
// Patient Monitoring Report (features/Parallel/Reports/PatientMonitoringReport*.feature)
// ===========================================================================
//
// Clinics are named by phrase ("the monitoring report clinic", "the reference clinic") and months
// by role ("the monitoring report month", "last month", ...) - both resolved here, because Gherkin
// cannot read the env vars that pick them (utils/referenceClinic.ts, utils/patientMonitoringReport.ts).

function resolveClinicList(csv: string): string[] {
  return csv.split(',').map((name) => resolveClinicName(name.trim())).filter(Boolean);
}

// Single-scenario handoff, same rules as the module-level lets at the top of this file.
let pmrSelection = '';
let pmrSnapshot: { exchanges: number; rows: PatientMonitoringRow[] } | null = null;
let pmrExpandedRowId = '';
let pmrClaimDateShown = false;
let pmrMainColumns: string[] = [];
let pmrFilteredProgram = '';
let pmrUnfilteredTotal = 0;
let pmrPages: string[][] = [];
let pmrCsv: (DownloadedCsv & { request: Record<string, unknown> }) | null = null;
let pmrGeneratedMonth: ReportMonth | null = null;

function requirePmrCsv(): DownloadedCsv & { request: Record<string, unknown> } {
  if (!pmrCsv) throw new Error('No Patient Monitoring Report CSV was exported in a previous step');
  return pmrCsv;
}

function requirePmrMonth(): ReportMonth {
  if (!pmrGeneratedMonth) throw new Error('No Patient Monitoring Report was generated in a previous step');
  return pmrGeneratedMonth;
}

async function openPatientMonitoringReport(page: Page, navDrawer: NavDrawer, reportsPage: ReportsPage): Promise<void> {
  // Patient-creating steps leave the admin on /patients, so always come back through the cards.
  pmrSelection = '';
  pmrMainColumns = [];
  pmrClaimDateShown = false;
  pmrPages = [];
  await reportsPage.resetPatientMonitoringStateOnLoad();
  await page.goto('/');
  await navDrawer.gotoReportsPage();
  await reportsPage.openPatientMonitoringReport();
}

When('the admin opens the Patient Monitoring Report', async ({ adminPage, adminNavDrawer, adminReportsPage }) => {
  await openPatientMonitoringReport(adminPage, adminNavDrawer, adminReportsPage);
});

When('the admin opens the Patient Monitoring Report by its URL', async ({ adminReportsPage }) => {
  await adminReportsPage.openPatientMonitoringReportByUrl();
});

When('the admin reloads the Patient Monitoring Report', async ({ adminReportsPage }) => {
  await adminReportsPage.reloadPatientMonitoringReport();
});

When('the admin follows the {string} breadcrumb of the Patient Monitoring Report', async ({ adminReportsPage }, label: string) => {
  await adminReportsPage.followPatientMonitoringBreadcrumb(label);
});

Then('the Patient Monitoring Report page should be shown', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyPatientMonitoringReportPageShown();
});

Then('the Patient Monitoring Report page should be titled like its card', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyPatientMonitoringTitleMatchesCard();
});

When('the admin selects {string} on the Patient Monitoring Report', async ({ adminReportsPage }, clinicsCsv: string) => {
  const clinics = resolveClinicList(clinicsCsv);
  await adminReportsPage.selectPatientMonitoringClinics(clinics);
  pmrSelection = `with ${clinics.join(', ')} selected`;
});

When('the admin selects every clinic on the Patient Monitoring Report', async ({ adminReportsPage }) => {
  await adminReportsPage.selectAllPatientMonitoringClinics();
  pmrSelection = 'with every clinic selected';
});

When('the admin removes {string} from the Patient Monitoring Report clinics', async ({ adminReportsPage }, clinic: string) => {
  const name = resolveClinicName(clinic);
  await adminReportsPage.removePatientMonitoringClinic(name);
  pmrSelection = `after removing ${name}`;
});

When('the admin picks the month {string} on the Patient Monitoring Report', async ({ adminReportsPage }, phrase: string) => {
  const month = resolveReportMonth(phrase);
  await adminReportsPage.selectPatientMonitoringMonth(month);
  pmrSelection = `${pmrSelection.replace(/ and .* picked$/, '')}${pmrSelection ? ' and ' : 'with '}${describeReportMonth(month)} (${phrase}) picked`;
  pmrGeneratedMonth = month;
});

Then('the Patient Monitoring Report month should read {string}', async ({ adminReportsPage }, phrase: string) => {
  await adminReportsPage.verifyPatientMonitoringMonthLabel(resolveReportMonth(phrase));
});

Then('the Patient Monitoring Report Generate Report button should be {string}', async ({ adminReportsPage }, state: string) => {
  await adminReportsPage.verifyPatientMonitoringGenerateEnabled(state === 'enabled', pmrSelection || 'with nothing selected');
});

When('the admin generates the Patient Monitoring Report', async ({ adminReportsPage }) => {
  await adminReportsPage.generatePatientMonitoringReport();
});

When(
  'the admin generates the Patient Monitoring Report for {string} for {string}',
  async ({ adminPage, adminNavDrawer, adminReportsPage }, clinicsCsv: string, phrase: string) => {
    const month = resolveReportMonth(phrase);
    await openPatientMonitoringReport(adminPage, adminNavDrawer, adminReportsPage);
    await adminReportsPage.generatePatientMonitoringReportFor(resolveClinicList(clinicsCsv), month);
    pmrGeneratedMonth = month;
  }
);

When(
  'the admin generates the Patient Monitoring Report for every clinic for {string}',
  async ({ adminPage, adminNavDrawer, adminReportsPage }, phrase: string) => {
    const month = resolveReportMonth(phrase);
    await openPatientMonitoringReport(adminPage, adminNavDrawer, adminReportsPage);
    await adminReportsPage.selectAllPatientMonitoringClinics();
    await adminReportsPage.selectPatientMonitoringMonth(month);
    await adminReportsPage.generatePatientMonitoringReport();
    pmrGeneratedMonth = month;
  }
);

Then(
  'the Patient Monitoring Report request should cover {string} for {int} clinic(s)',
  async ({ adminReportsPage }, phrase: string, clinicCount: number) => {
    await adminReportsPage.verifyPatientMonitoringRequestCovers(resolveReportMonth(phrase), clinicCount);
  }
);

Then('the Patient Monitoring Report should list claimed patients', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyPatientMonitoringHasRows();
});

Then('the Patient Monitoring Report should show exactly what the server returned', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyPatientMonitoringRowsMatchServer();
});

Then('the Patient Monitoring Report should hold only claims dated in the generated month', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyPatientMonitoringServerClaimsInMonth(requirePmrMonth());
});

Then('the Patient Monitoring Report should list only patients of {string}', async ({ adminReportsPage }, clinicsCsv: string) => {
  await adminReportsPage.verifyPatientMonitoringRowsBelongTo(resolveClinicList(clinicsCsv));
});

Then('the Patient Monitoring Report should show no results', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyPatientMonitoringNoResults();
});

Then('the Patient Monitoring Report should show the default columns', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyPatientMonitoringColumns([]);
});

When('the admin notes the generated Patient Monitoring Report', async ({ adminReportsPage }) => {
  pmrSnapshot = await adminReportsPage.snapshotPatientMonitoringReport();
});

Then('the Patient Monitoring Report should not have been run again', async ({ adminReportsPage }) => {
  if (!pmrSnapshot) throw new Error('"the admin notes the generated Patient Monitoring Report" must run first');
  await adminReportsPage.verifyPatientMonitoringNotRerun(pmrSnapshot);
});

// --- Expanded rows and columns ---------------------------------------------------

When('the admin expands the first Patient Monitoring Report row', async ({ adminReportsPage }) => {
  pmrExpandedRowId = await adminReportsPage.rowIdAt(1);
  await adminReportsPage.expandPatientMonitoringRow(pmrExpandedRowId);
});

When('the admin collapses that Patient Monitoring Report row', async ({ adminReportsPage }) => {
  await adminReportsPage.collapsePatientMonitoringRow(pmrExpandedRowId);
});

Then('that Patient Monitoring Report row should be {string}', async ({ adminReportsPage }, state: string) => {
  await adminReportsPage.verifyPatientMonitoringRowExpanded(pmrExpandedRowId, state === 'expanded');
});

Then("that row's care codes should match the server's claims for the generated month", async ({ adminReportsPage }) => {
  await adminReportsPage.verifyPatientMonitoringCareCodesMatchServer(pmrExpandedRowId, 1, requirePmrMonth(), pmrClaimDateShown);
});

Then('the Patient Monitoring Report {string} menu should offer the measured columns, all off', async ({ adminReportsPage }, kind: string) => {
  await adminReportsPage.verifyPatientMonitoringColumnOptions(kind as 'Detail Columns' | 'Main Columns');
});

When(
  'the admin turns {word} the Patient Monitoring Report {string} option {string}',
  async ({ adminReportsPage }, state: string, kind: string, label: string) => {
    const enabled = state === 'on';
    await adminReportsPage.setPatientMonitoringColumn(kind as 'Detail Columns' | 'Main Columns', label, enabled);
    if (kind === 'Detail Columns') {
      pmrClaimDateShown = enabled;
    } else {
      const all = Object.keys(PATIENT_MONITORING_REPORT.mainColumns);
      const affected = label === 'Select All' ? all : [label];
      pmrMainColumns = enabled ? [...new Set([...pmrMainColumns, ...affected])] : pmrMainColumns.filter((c) => !affected.includes(c));
    }
  }
);

Then('the Patient Monitoring Report should show the default columns plus the Main Columns turned on', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyPatientMonitoringColumns(pmrMainColumns);
});

Then("the Main Columns turned on should show the server's values", async ({ adminReportsPage }) => {
  await adminReportsPage.verifyPatientMonitoringMainColumnValues(pmrMainColumns);
});

// --- Search, filters, sort, paging ----------------------------------------------

Then('the Patient Monitoring Report search-field selector should offer exactly the measured fields', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyPatientMonitoringSearchFields();
});

When('the admin sets the Patient Monitoring Report search field to {string}', async ({ adminReportsPage }, field: string) => {
  await adminReportsPage.selectPatientMonitoringSearchField(field as keyof typeof PATIENT_MONITORING_REPORT.searchFields);
});

Then('the Patient Monitoring Report search box should read {string}', async ({ adminReportsPage }, field: string) => {
  await adminReportsPage.verifyPatientMonitoringSearchPlaceholder(field);
});

Then("the Patient Monitoring Report search should find the first row's values by every variant", async ({ adminReportsPage }) => {
  await adminReportsPage.verifyPatientMonitoringSearchVariants();
});

Then('these Patient Monitoring Report searches should find nothing:', async ({ adminReportsPage }, table: DataTable) => {
  await adminReportsPage.verifyPatientMonitoringSearchesFindNothing(table.hashes() as { field: string; term: string }[]);
});

Then('the Patient Monitoring Report Filters panel should offer the measured programs', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyPatientMonitoringFilterPanel();
});

When("the admin filters the Patient Monitoring Report by one of its rows' programs", async ({ adminReportsPage }) => {
  pmrUnfilteredTotal = await adminReportsPage.readPatientMonitoringTotal();
  pmrFilteredProgram = await adminReportsPage.pickPatientMonitoringProgramToFilter();
  await adminReportsPage.applyPatientMonitoringProgramFilter([pmrFilteredProgram]);
});

Then('every Patient Monitoring Report row should carry that program', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyPatientMonitoringRowsCarryPrograms([pmrFilteredProgram], pmrUnfilteredTotal);
});

When('the admin clears the Patient Monitoring Report Programs filter', async ({ adminReportsPage }) => {
  await adminReportsPage.applyPatientMonitoringProgramFilter([]);
});

Then('the Patient Monitoring Report should be back to its unfiltered total', async ({ adminReportsPage }) => {
  const total = await adminReportsPage.readPatientMonitoringTotal();
  console.log(`[Verify] Total after clearing the Programs filter - Expected: ${pmrUnfilteredTotal} Actual: ${total}`);
  if (total !== pmrUnfilteredTotal) {
    throw new Error(`Expected clearing the Programs filter to bring back all ${pmrUnfilteredTotal} report(s); the count reads ${total}`);
  }
});

Then('the Patient Monitoring Report Sort By should offer exactly the measured orders', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyPatientMonitoringSortOptions();
});

When('the admin sorts the Patient Monitoring Report by {string}', async ({ adminReportsPage }, option: string) => {
  await adminReportsPage.sortPatientMonitoringReportBy(option);
});

Then('the Patient Monitoring Report rows should be ordered by {string}', async ({ adminReportsPage }, option: string) => {
  await adminReportsPage.verifyPatientMonitoringSortedBy(option);
});

Then('the Patient Monitoring Report rows-per-page control should offer exactly the measured sizes', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyPatientMonitoringRowsPerPageOptions();
});

When('the admin sets the Patient Monitoring Report to {int} rows per page', async ({ adminReportsPage }, size: number) => {
  await adminReportsPage.setPatientMonitoringRowsPerPage(size);
});

Then(
  'the Patient Monitoring Report pager should have Previous {string} and Next {string}',
  async ({ adminReportsPage }, previous: string, next: string) => {
    await adminReportsPage.verifyPatientMonitoringPagerState({ previous: previous === 'enabled', next: next === 'enabled' });
  }
);

When('the admin notes the Patient Monitoring Report page', async ({ adminReportsPage }) => {
  pmrPages.push(adminReportsPage.readPatientMonitoringPageIdentities());
});

When('the admin moves to the {word} Patient Monitoring Report page', async ({ adminReportsPage }, target: string) => {
  if (target !== 'next' && target !== 'previous') throw new Error(`"${target}" is not next or previous`);
  await adminReportsPage.goToPatientMonitoringPage(target);
});

Then('the noted Patient Monitoring Report pages should hold every reported patient once', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyPatientMonitoringPagesCoverTotal(pmrPages);
});

// --- Export CSV -----------------------------------------------------------------------

When('the admin exports the Patient Monitoring Report CSV', async ({ adminReportsPage }) => {
  pmrCsv = await adminReportsPage.exportPatientMonitoringCsv();
});

Then('the Patient Monitoring Report CSV should carry the columns on screen and every claim-date column', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyPatientMonitoringCsvHeader(requirePmrCsv(), pmrMainColumns);
});

Then('the Patient Monitoring Report CSV should export the report on screen', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyPatientMonitoringCsvRequestFollowsReport(requirePmrCsv(), pmrMainColumns);
});

Then('the Patient Monitoring Report CSV should match the whole report', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyPatientMonitoringCsvMatchesServer(requirePmrCsv(), requirePmrMonth());
});

Then('the Patient Monitoring Report CSV should be named after the first and last day of the generated month', async ({ adminReportsPage }) => {
  await adminReportsPage.verifyPatientMonitoringCsvFilename(requirePmrCsv(), requirePmrMonth());
});

// --- Month-end, end to end --------------------------------------------------------
//
// A completion is reported only after the month-end job claims it (requester, 2026-10-27), so the
// check spans two runs: this month's run completes and RECORDS a program; a run in a later month
// checks last month's records (utils/patientMonitoringReport.ts holds the ledger and the why).

When('the admin records the completed programs for the month-end Patient Monitoring Report check', async ({ patientContext }) => {
  const patient = requirePatient(patientContext);
  const plans = patientContext.monitoringPlans ?? [];
  if (plans.length === 0) {
    throw new Error('No monitoring plans on the scenario - "the nurse fully monitors each enrolled program\'s care codes" must run first');
  }
  const record = recordCompletedPrograms({
    clinicName: REFERENCE_CLINIC_NAME,
    firstName: patient.firstName,
    lastName: patient.lastname,
    programs: plans.map((plan) => ({ program: plan.program, codes: [...new Set(plan.expectedCompleted.map((c) => c.code))] })),
  });
  console.log(`[Reports] Recorded for the month-end check of ${record.month}: ${record.firstName} ${record.lastName} - ${record.programs.map((p) => `${p.program} ${p.codes.join('/')}`).join(', ')}`);
});

Then('that patient should not be listed in the generated Patient Monitoring Report', async ({ adminReportsPage, patientContext }) => {
  const patient = requirePatient(patientContext);
  await adminReportsPage.verifyPatientMonitoringPatientNotListed(patient.firstName, patient.lastname, requirePmrMonth());
});

Then(
  'every program recorded as completed last month should be reported in that month once it closed',
  async ({ adminPage, adminNavDrawer, adminReportsPage }) => {
    const month = resolveReportMonth('last month');
    const records = readCompletedPrograms(month);
    if (records.length === 0) {
      // A data condition, not a defect: nothing was completed through this suite on this machine
      // last month (a fresh clone, or no run last month).
      console.log(`[Reports] SKIPPED - no program was recorded as completed in ${describeReportMonth(month)} on this machine, so the month-end check has nothing to verify`);
      return;
    }
    const failures: string[] = [];
    for (const record of records) {
      try {
        await openPatientMonitoringReport(adminPage, adminNavDrawer, adminReportsPage);
        await adminReportsPage.generatePatientMonitoringReportFor([record.clinicName], month);
        await adminReportsPage.verifyPatientMonitoringReportsCompletion(record, month);
      } catch (error) {
        failures.push((error as Error).message);
      }
    }
    console.log(`[Verify] Last month's completions in the report - Expected: ${records.length} reported Actual: ${records.length - failures.length} reported`);
    if (failures.length > 0) {
      throw new Error(`${failures.length} of ${records.length} program completion(s) recorded in ${describeReportMonth(month)} are not reported as such:\n  - ${failures.join('\n  - ')}`);
    }
  }
);

// --- Nurse -------------------------------------------------------------------------

When('the nurse opens the Patient Monitoring Report', async ({ nursePage, nurseNavDrawer, nurseReportsPage }) => {
  await openPatientMonitoringReport(nursePage, nurseNavDrawer, nurseReportsPage);
});

Then("the {string} should be available on the nurse's Reports Page", async ({ nurseReportsPage }, reportName: string) => {
  await nurseReportsPage.verifyReportCardVisible(reportName as ReportName);
});

Then("the nurse's Patient Monitoring Report page should be shown", async ({ nurseReportsPage }) => {
  await nurseReportsPage.verifyPatientMonitoringReportPageShown();
});

Then("the nurse's Patient Monitoring Report should offer only {string} to select", async ({ nurseReportsPage }, clinic: string) => {
  await nurseReportsPage.verifyPatientMonitoringClinicOptionsExactly([resolveClinicName(clinic)]);
});

Then("the nurse's Patient Monitoring Report should offer no clinic when searching for {string}", async ({ nurseReportsPage }, clinic: string) => {
  await nurseReportsPage.verifyPatientMonitoringClinicOptionsExactly([], resolveClinicName(clinic));
});

When('the nurse selects {string} on the Patient Monitoring Report', async ({ nurseReportsPage }, clinic: string) => {
  const name = resolveClinicName(clinic);
  await nurseReportsPage.selectPatientMonitoringClinics([name]);
  pmrSelection = `with ${name} selected`;
});

When('the nurse picks the month {string} on the Patient Monitoring Report', async ({ nurseReportsPage }, phrase: string) => {
  const month = resolveReportMonth(phrase);
  await nurseReportsPage.selectPatientMonitoringMonth(month);
  pmrSelection = `${pmrSelection.replace(/ and .* picked$/, '')} and ${describeReportMonth(month)} (${phrase}) picked`;
  pmrGeneratedMonth = month;
});

Then("the nurse's Patient Monitoring Report Generate Report button should be {string}", async ({ nurseReportsPage }, state: string) => {
  await nurseReportsPage.verifyPatientMonitoringGenerateEnabled(state === 'enabled', pmrSelection);
});

When('the nurse generates the Patient Monitoring Report', async ({ nurseReportsPage }) => {
  await nurseReportsPage.generatePatientMonitoringReport();
});

Then("the nurse's Patient Monitoring Report request should cover the picked month for {int} clinic(s)", async ({ nurseReportsPage }, count: number) => {
  await nurseReportsPage.verifyPatientMonitoringRequestCovers(requirePmrMonth(), count);
});

Then("the nurse's Patient Monitoring Report should show no results", async ({ nurseReportsPage }) => {
  await nurseReportsPage.verifyPatientMonitoringNoResults();
});
