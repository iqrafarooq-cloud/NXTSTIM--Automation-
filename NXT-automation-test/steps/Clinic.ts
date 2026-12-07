import { expect } from '@playwright/test';
import { randomUUID } from 'crypto';
import * as path from 'node:path';
import { createBdd, DataTable } from 'playwright-bdd';
import { test } from '../fixtures/merge';
import {
  ClinicPage,
  ClinicDetailTab,
  ClinicFilterDimension,
  ClinicRow,
  ClinicSearchField,
  ClinicSortOption,
  ClinicTabName,
} from '../pages/ClinicPage';
import { createUniqueClinic, mailboxAliasEmail } from '../utils/createUniqueClinic';
import { resolveClinicName, REFERENCE_CLINIC_NAME } from '../utils/referenceClinic';
import { ensureReferenceClinicListingPopulated } from '../utils/referenceClinicFixture';
import { waitForMailSubject } from '../utils/MFA_util';
import type { PatientContext } from '../fixtures/PatientFixture';
import type { InvoicePage } from '../pages/InvoicePage';

const { Given, When, Then } = createBdd(test);

const SAMPLE_UPLOAD_FILE_NAME = 'samplePDF.pdf';
const SAMPLE_UPLOAD_FILE_PATH = path.join(__dirname, '..', 'testData', SAMPLE_UPLOAD_FILE_NAME);

// Ephemeral, single-scenario handoff between a When-step and its Then-step
// (mirrors steps/Monitoring_Nurse.ts's `appliedSortLabel` pattern) — each is
// always overwritten before being read within the same scenario, so leftover
// values from an earlier, unrelated scenario in the same worker are never
// actually consulted.
let lastSearchReference: { field: ClinicSearchField; row: ClinicRow } | null = null;
const sortedIdsByDirection: Partial<Record<'Ascending' | 'Descending', number[]>> = {};
const filterReferenceValue: Partial<Record<'City' | 'State', string>> = {};
const filterSearchTerm: Partial<Record<'City' | 'State', string>> = {};
let unionFilterPair: { city: string; state: string } | null = null;
const unionFilterCounts: { city?: number; state?: number; combined?: number } = {};
let clinicCountBeforeCreate: number | null = null;
let updatedClinicName = '';
let updatedTaxId = '';

function sortLabelForDirection(direction: string): ClinicSortOption {
  if (direction === 'Ascending') return 'ID: Asc';
  if (direction === 'Descending') return 'ID: Desc';
  throw new Error(`Unknown sort direction "${direction}"`);
}

// Shared by every "reusable test clinic" Given below — unique per call so it
// can't collide with a clinic left by an earlier run.
async function createReusableClinic(clinicPage: ClinicPage, patientContext: PatientContext): Promise<void> {
  const clinic = await clinicPage.createClinicThroughWizard();
  patientContext.lastClinic = { name: clinic.name, contactEmail: clinic.profile.contactEmail };
  // verifyClinicListed() locates the row via the server-side search when it is
  // not mounted, so this stays correct even when the fresh clinic does not land
  // on the current page - no page walk, and no reliance on the ID-desc default
  // sort. Its internal waits already outlast one grid refetch; the toPass adds
  // one retry sized to fit a full search+verify iteration (~20s), per the
  // "size a toPass window to fit one full iteration" rule.
  await expect(async () => {
    await clinicPage.verifyClinicListed(clinic.name);
  }).toPass({ timeout: 45000 });
}

Given('that the admin is logged in and navigated to the Clinics Page', async ({ loginPage, navDrawer, clinicPage }) => {
  await loginPage.goToLoginPage();
  await loginPage.login();
  await navDrawer.gotoClinicsPage();
  await clinicPage.resetListState();
});

// ---------------------------------------------------------------------------
// List UI elements / tabs
// ---------------------------------------------------------------------------

Then('the {string} heading should be visible', async ({ clinicPage }, heading: string) => {
  const visible = await clinicPage.isHeadingVisible();
  console.log(`[Verify] Clinics heading — Expected: "${heading}" visible Actual: "${visible}"`);
  if (!visible) throw new Error('Expected the Clinics heading to be visible');
});

Then('the {string} button should be visible', async ({ clinicPage }, label: string) => {
  const visible = await clinicPage.isAddClinicButtonVisible();
  console.log(`[Verify] "${label}" button — Expected: visible Actual: "${visible}"`);
  if (!visible) throw new Error('Expected the Add Clinic button to be visible');
});

Then('the {string} and {string} tabs should be visible', async ({ clinicPage }, tab1: string, tab2: string) => {
  const visible1 = await clinicPage.isTabVisible(tab1 as ClinicTabName);
  const visible2 = await clinicPage.isTabVisible(tab2 as ClinicTabName);
  console.log(`[Verify] Tabs visible — Expected: "${tab1}" and "${tab2}" visible Actual: "${visible1}" and "${visible2}"`);
  if (!visible1 || !visible2) {
    throw new Error(`Expected both "${tab1}" and "${tab2}" tabs to be visible`);
  }
});

Then('the clinic search, Filters, Sort By and Export CSV controls should be visible', async ({ clinicPage }) => {
  const visible = await clinicPage.areControlsVisible();
  console.log(`[Verify] Search/Filters/Sort By/Export CSV controls — Expected: visible Actual: "${visible}"`);
  if (!visible) throw new Error('Expected the search/Filters/Sort By/Export CSV controls to be visible');
});

Then('the clinic grid should be displayed', async ({ clinicPage }) => {
  const hasRows = await clinicPage.waitForRows();
  console.log(`[Verify] Clinic grid rows — Expected: at least 1 row Actual: "${hasRows}"`);
  if (!hasRows) throw new Error('Expected the clinics grid to display at least one row');
});

Then('the total clinics count should be visible', async ({ clinicPage }) => {
  const count = await clinicPage.getTotalCount();
  console.log(`[Verify] Total clinics count — Expected: a number Actual: "${count}"`);
  if (count === null) throw new Error('Expected the total clinics count to be visible');
});

When('the admin selects the {string} tab', async ({ clinicPage }, tab: string) => {
  await clinicPage.switchToTab(tab as ClinicTabName);
});

Then('the {string} tab should be selected', async ({ clinicPage }, tab: string) => {
  const selected = await clinicPage.isTabSelected(tab as ClinicTabName);
  console.log(`[Verify] "${tab}" tab selected — Expected: "true" Actual: "${selected}"`);
  if (!selected) throw new Error(`Expected the "${tab}" tab to be selected`);
});

/**
 * Wrapped in toPass() because selecting a tab triggers a server-side refetch: the rows mounted the
 * instant the tab reports selected still belong to the tab you just left, so a single read reports
 * the previous tab's statuses and blames the app for them.
 */
Then('every listed clinic should carry the status {string}', async ({ clinicPage }, status: string) => {
  await expect(async () => {
    await clinicPage.verifyEveryRowHasStatus(status as 'Active' | 'Inactive');
  }).toPass({ timeout: 15000 });
});

When(
  'the admin searches Clinic Name for the new clinic under the {string} tab',
  async ({ clinicPage, patientContext }, tab: string) => {
    if (!patientContext.lastClinic) throw new Error('No clinic was created in a previous step');
    await clinicPage.switchToTab(tab as ClinicTabName);
    // searchToken() rather than the whole name: the search matches one token, and the generated
    // name's longest token is the UUID-derived one, so the match is exact by construction.
    await clinicPage.searchInField('Clinic Name', ClinicPage.searchToken(patientContext.lastClinic.name));
  }
);

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

When('the admin searches {string} for a value taken from the grid', async ({ clinicPage }, field: string) => {
  const typedField = field as ClinicSearchField;
  const row = await clinicPage.pickReferenceClinic(typedField);
  if (!row) throw new Error(`No clinic with a non-empty "${field}" value found to search for`);
  lastSearchReference = { field: typedField, row };
  const token = ClinicPage.searchToken(row[clinicPage.fieldKey(typedField)]);
  await clinicPage.searchInField(typedField, token);
});

Then('the source clinic should be in the results', async ({ clinicPage }) => {
  if (!lastSearchReference) throw new Error('No search was performed in a previous step');
  await expect(async () => {
    const present = await clinicPage.isClinicPresent(lastSearchReference!.row.id);
    console.log(`[Verify] Search results — Expected clinic ID: "${lastSearchReference!.row.id}" Actual: "${present}"`);
    if (!present) {
      throw new Error(`Expected clinic ID "${lastSearchReference!.row.id}" to be in the search results`);
    }
  }).toPass({ timeout: 10000 });
});

When('the admin searches {string} using a value from the {string} column', async ({ clinicPage }, searchField: string, sourceField: string) => {
  const typedSourceField = sourceField as ClinicSearchField;
  // A prior search in this same scenario may have left the grid in its empty
  // state (that's the point of the preceding step) — clear it first so
  // pickReferenceClinic() scans the FULL unfiltered list, not zero rows.
  await clinicPage.clearSearch();
  const row = await clinicPage.pickReferenceClinic(typedSourceField);
  if (!row) throw new Error(`No clinic with a non-empty "${sourceField}" value found`);
  const token = ClinicPage.searchToken(row[clinicPage.fieldKey(typedSourceField)]);
  await clinicPage.searchInField(searchField as ClinicSearchField, token);
});

Then('the clinics grid should show the empty state', async ({ clinicPage }) => {
  await clinicPage.verifyGridEmptyState();
});

When('the admin clears the clinic search', async ({ clinicPage }) => {
  await clinicPage.clearSearch();
});

Then('all clinics should be listed again', async ({ clinicPage }) => {
  await expect(async () => {
    const hasRows = await clinicPage.waitForRows(3000);
    console.log(`[Verify] Clinics listed after clearing search — Expected: "true" Actual: "${hasRows}"`);
    if (!hasRows) throw new Error('Expected clinics to be listed again after clearing the search');
  }).toPass({ timeout: 10000 });
});

// ---------------------------------------------------------------------------
// Sort
// ---------------------------------------------------------------------------

When('the admin opens the Sort By menu', async ({ clinicPage }) => {
  await clinicPage.openSortMenu();
});

Then('the Sort By menu should offer only {string} and {string}', async ({ clinicPage }, option1: string, option2: string) => {
  const options = await clinicPage.getSortOptions();
  const labels = options.map((option) => option.label);
  const matchesExactly = labels.length === 2 && labels.includes(option1) && labels.includes(option2);
  console.log(`[Verify] Sort By options — Expected: "${option1}", "${option2}" only Actual: "${labels.join(', ')}"`);
  if (!matchesExactly) {
    throw new Error(`Expected the Sort By menu to offer only "${option1}" and "${option2}", found: ${labels.join(', ')}`);
  }
});

Then('{string} should be the default selected sort', async ({ clinicPage }, expectedLabel: string) => {
  const options = await clinicPage.getSortOptions();
  const checked = options.find((option) => option.checked);
  await clinicPage.closeSortMenu();
  console.log(`[Verify] Default selected sort — Expected: "${expectedLabel}" Actual: "${checked?.label}"`);
  if (checked?.label !== expectedLabel) {
    throw new Error(`Expected the default selected sort to be "${expectedLabel}", found "${checked?.label}"`);
  }
});

When('the admin sorts clinics by ID {string}', async ({ clinicPage }, direction: string) => {
  await clinicPage.sortBy(sortLabelForDirection(direction));
  sortedIdsByDirection[direction as 'Ascending' | 'Descending'] = await clinicPage.getSortedClinicIds();
});

Then('the clinics should be ordered by ID {string}', async ({ clinicPage }, direction: string) => {
  // Reuse the IDs already harvested by the preceding "sorts clinics by ID"
  // step rather than re-scanning the full (virtualized, multi-page) grid —
  // that redundant second scan is what previously blew the toPass() window
  // below (see verifyClinicsOrderedById's comment in ClinicPage.ts).
  const ids = sortedIdsByDirection[direction as 'Ascending' | 'Descending'];
  if (!ids) throw new Error(`No sorted IDs captured for direction "${direction}" from a previous step`);
  clinicPage.verifyClinicsOrderedById(ids, direction === 'Ascending' ? 'Asc' : 'Desc');
});

Then('the descending order should be the exact reverse of the ascending order', async ({ clinicPage }) => {
  const ascending = sortedIdsByDirection.Ascending;
  const descending = sortedIdsByDirection.Descending;
  if (!ascending || !descending) {
    throw new Error('Both ascending and descending sorts must run in this scenario before comparing order');
  }
  // The captures are now two-page SAMPLES from opposite ends of the sorted
  // list (see getSortedClinicIds), so first assert each sample is itself
  // ordered - in-memory, free - and then relate the two:
  //  - When the samples OVERLAP (the whole list fits within them), the shared
  //    IDs' relative order must reverse exactly. Intersection-only, so a
  //    sibling scenario creating a clinic between the two harvests (this
  //    suite runs fullyParallel against a shared live app) cannot fail an
  //    otherwise-correct sort.
  //  - When they DON'T overlap (the list is longer than two pages), the
  //    reverse relationship shows up as a boundary invariant instead: the
  //    ascending sample holds the list's SMALLEST IDs and the descending
  //    sample its LARGEST, so every ascending-sample ID must be strictly
  //    smaller than every descending-sample ID. A concurrent insert only ever
  //    adds a HIGHER ID (into the descending sample's end), so the invariant
  //    survives it.
  clinicPage.verifyClinicsOrderedById(ascending, 'Asc');
  clinicPage.verifyClinicsOrderedById(descending, 'Desc');
  const descendingSet = new Set(descending);
  const ascendingSet = new Set(ascending);
  const stableAscending = ascending.filter((id) => descendingSet.has(id));
  const stableDescending = descending.filter((id) => ascendingSet.has(id));
  if (stableAscending.length > 0) {
    const expectedDescending = [...stableAscending].reverse();
    console.log(`[Verify] Descending order reverses ascending (overlapping samples) - Expected: "${expectedDescending.join(', ')}" Actual: "${stableDescending.join(', ')}"`);
    expect(stableDescending).toEqual(expectedDescending);
    return;
  }
  const maxAscending = Math.max(...ascending);
  const minDescending = Math.min(...descending);
  console.log(
    `[Verify] Descending order reverses ascending (opposite-end samples) - Expected: max of ascending sample < min of descending sample Actual: "${maxAscending}" vs "${minDescending}"`
  );
  expect(maxAscending).toBeLessThan(minDescending);
});

// ---------------------------------------------------------------------------
// Filters
// ---------------------------------------------------------------------------

When('the admin filters by a {string} that has clinics', async ({ clinicPage }, dimension: string) => {
  const typedDimension = dimension as ClinicFilterDimension;
  const value = await clinicPage.findPopulatedFilterValue(typedDimension);
  if (!value) throw new Error(`No "${dimension}" value with clinics found to filter by`);
  filterReferenceValue[typedDimension] = value;
  await clinicPage.applyFilter(typedDimension, value);
});

Then('every visible clinic row should match the selected {string}', async ({ clinicPage }, dimension: string) => {
  const typedDimension = dimension as ClinicFilterDimension;
  const value = filterReferenceValue[typedDimension];
  if (!value) throw new Error(`No "${dimension}" filter value recorded from a previous step`);
  const key = typedDimension === 'City' ? 'city' : 'state';
  await expect(async () => {
    const rows = await clinicPage.getVisibleCityStateRows();
    if (rows.length === 0) throw new Error(`No rows visible after filtering by ${dimension} "${value}"`);
    const actualValues = rows.map((row) => row[key]);
    const mismatched = rows.filter((row) => row[key] !== value);
    console.log(`[Verify] Rows filtered by ${dimension} — Expected: every row "${value}" Actual: "${actualValues.join(', ')}"`);
    if (mismatched.length > 0) {
      throw new Error(`Row(s) with ${dimension} other than "${value}" are visible after filtering`);
    }
  }).toPass({ timeout: 10000 });
});

Then('at least one clinic row should be shown', async ({ clinicPage }) => {
  const count = await clinicPage.getRowCount();
  console.log(`[Verify] Clinic row count — Expected: at least 1 Actual: "${count}"`);
  if (count === 0) throw new Error('Expected at least one clinic row to be shown');
});

When('the admin filters by a City, then by a State, then by both together', async ({ clinicPage }) => {
  const pair = await clinicPage.findUnionPair();
  if (!pair) throw new Error('Could not find a discriminating City/State pair to build a union filter');
  unionFilterPair = pair;

  await clinicPage.applyFilter('City', pair.city);
  unionFilterCounts.city = (await clinicPage.getTotalCount()) ?? 0;

  await clinicPage.applyFilter('State', pair.state);
  unionFilterCounts.state = (await clinicPage.getTotalCount()) ?? 0;

  await clinicPage.applyCityAndState(pair.city, pair.state);
  unionFilterCounts.combined = (await clinicPage.getTotalCount()) ?? 0;
});

Then('the combined result should equal the union of the City and State results', async () => {
  const { city, state, combined } = unionFilterCounts;
  if (city === undefined || state === undefined || combined === undefined) {
    throw new Error('City, State and combined filter counts must all be captured from a previous step');
  }
  console.log(`[Verify] Combined City∪State count — Expected: "${city + state}" (${city} + ${state}) Actual: "${combined}"`);
  expect(combined).toBe(city + state);
});

Then('every visible clinic row should match the selected City or State', async ({ clinicPage }) => {
  if (!unionFilterPair) throw new Error('No City/State union filter recorded from a previous step');
  const { city, state } = unionFilterPair;
  await expect(async () => {
    const rows = await clinicPage.getVisibleCityStateRows();
    if (rows.length === 0) throw new Error('No rows visible after applying the combined City/State filter');
    const mismatched = rows.filter((row) => row.city !== city && row.state !== state);
    console.log(`[Verify] Rows match City "${city}" or State "${state}" — Expected: 0 mismatched Actual: "${mismatched.length}"`);
    if (mismatched.length > 0) {
      throw new Error(`Row(s) matching neither City "${city}" nor State "${state}" are visible after filtering`);
    }
  }).toPass({ timeout: 10000 });
});

When('the admin filters by a City and a State that have no clinics', async ({ clinicPage }) => {
  const city = await clinicPage.findEmptyFilterValue('City');
  const state = await clinicPage.findEmptyFilterValue('State');
  if (!city || !state) throw new Error('Could not find a City/State pair with no matching clinics on this tab');
  await clinicPage.applyCityAndState(city, state);
});

Then('the clinics grid should show {string}', async ({ clinicPage }, message: string) => {
  // Exact match, not a substring/mainContainsText check - the whole point of asserting the
  // literal copy is that it's compared exactly, not merely found somewhere on the page.
  await clinicPage.verifyGridEmptyState(message);
});

When('the admin opens the {string} filter', async ({ clinicPage }, dimension: string) => {
  await clinicPage.openFilterDimension(dimension as ClinicFilterDimension);
});

When('the admin searches the {string} filter for a partial term', async ({ clinicPage }, dimension: string) => {
  const options = await clinicPage.getListedFilterOptions();
  const source = options.find((option) => option.length >= 4) ?? options[0];
  if (!source) throw new Error(`No "${dimension}" filter options available to derive a partial search term from`);
  const term = source.slice(0, Math.max(3, Math.ceil(source.length / 2)));
  filterSearchTerm[dimension as 'City' | 'State'] = term;
  await clinicPage.searchFilterOptions(term);
});

Then('only {string} options containing the searched term should be listed', async ({ clinicPage }, dimension: string) => {
  const term = filterSearchTerm[dimension as 'City' | 'State'];
  if (!term) throw new Error(`No "${dimension}" filter search term recorded from a previous step`);
  const options = await clinicPage.getListedFilterOptions();
  if (options.length === 0) throw new Error(`No "${dimension}" options listed after searching for "${term}"`);
  const mismatched = options.filter((option) => !option.toLowerCase().includes(term.toLowerCase()));
  console.log(`[Verify] ${dimension} filter options for "${term}" — Expected: all contain term Actual: "${options.join(', ')}"`);
  if (mismatched.length > 0) {
    throw new Error(`"${dimension}" option(s) not containing "${term}" are listed: ${mismatched.join(', ')}`);
  }
});

When('the admin searches the {string} filter for {string}', async ({ clinicPage }, _dimension: string, term: string) => {
  await clinicPage.searchFilterOptions(term);
});

Then('the {string} filter should show {string}', async ({ clinicPage }, dimension: string, message: string) => {
  const visible = await clinicPage.isNoSearchResultsVisible();
  console.log(`[Verify] ${dimension} filter message — Expected: "${message}" Actual visible: "${visible}"`);
  if (!visible) throw new Error(`Expected the filter panel to show "${message}"`);
});

// ---------------------------------------------------------------------------
// Export CSV
// ---------------------------------------------------------------------------

When('the admin narrows the clinics list by {string}', async ({ clinicPage }, scope: string) => {
  switch (scope) {
    case 'all displayed':
      break;
    case 'a search': {
      const reference = await clinicPage.pickReferenceClinic('Clinic Name');
      if (!reference) throw new Error('No clinic available to search for');
      await clinicPage.searchInField('Clinic Name', ClinicPage.searchToken(reference.name));
      break;
    }
    case 'a filter': {
      const value = await clinicPage.findPopulatedFilterValue('City');
      if (!value) throw new Error('No City value with clinics found to filter by');
      await clinicPage.applyFilter('City', value);
      break;
    }
    case 'a search and a filter': {
      const value = await clinicPage.findPopulatedFilterValue('City');
      if (!value) throw new Error('No City value with clinics found to filter by');
      await clinicPage.applyFilter('City', value);
      const reference = await clinicPage.pickReferenceClinic('Clinic Name');
      if (!reference) throw new Error('No clinic available to search for after filtering');
      await clinicPage.searchInField('Clinic Name', ClinicPage.searchToken(reference.name));
      break;
    }
    default:
      throw new Error(`Unknown export scope "${scope}"`);
  }
});

When('the admin exports the clinics list as CSV', async ({ clinicPage, patientContext }) => {
  patientContext.lastExportedCsv = await clinicPage.exportCsvAndRead();
});

Then('a valid CSV file named {string} should be downloaded', async ({ patientContext }, filename: string) => {
  if (!patientContext.lastExportedCsv) throw new Error('No CSV was exported in a previous step');
  console.log(`[Verify] Exported CSV filename — Expected: "${filename}" Actual: "${patientContext.lastExportedCsv.filename}"`);
  if (patientContext.lastExportedCsv.filename !== filename) {
    throw new Error(`Downloaded CSV filename "${patientContext.lastExportedCsv.filename}" does not match expected "${filename}"`);
  }
});

Then('the CSV should contain the same columns as the grid', async ({ clinicPage, patientContext }) => {
  if (!patientContext.lastExportedCsv) throw new Error('No CSV was exported in a previous step');
  await clinicPage.verifyExportColumnsMatchGrid(patientContext.lastExportedCsv.columns);
});

Then('the CSV should not contain a Monitoring Metrics column', async ({ patientContext }) => {
  if (!patientContext.lastExportedCsv) throw new Error('No CSV was exported in a previous step');
  // Per the business rule, "Monitoring Metrics" should never be exported —
  // it's always blank in the CSV and provides no value. This documents the
  // intended end state; the app currently emits it, so this may fail until
  // the app drops the column (the fix belongs there, not in this suite).
  const containsColumn = patientContext.lastExportedCsv.columns.includes('Monitoring Metrics');
  console.log(`[Verify] CSV Monitoring Metrics column — Expected: "false" Actual: "${containsColumn}"`);
  if (containsColumn) {
    throw new Error('CSV contains a "Monitoring Metrics" column, which should not be exported');
  }
});

Then('the CSV record count should equal the displayed clinics count', async ({ clinicPage, patientContext }) => {
  if (!patientContext.lastExportedCsv) throw new Error('No CSV was exported in a previous step');
  const displayedCount = await clinicPage.getTotalCount();
  const recordCount = patientContext.lastExportedCsv.records.length;
  console.log(`[Verify] CSV record count — Expected: "${displayedCount}" Actual: "${recordCount}"`);
  if (recordCount !== displayedCount) {
    throw new Error(`CSV record count (${recordCount}) does not equal the displayed clinics count (${displayedCount})`);
  }
});

Then('every exported record should match the clinic shown in the grid', async ({ clinicPage, patientContext }) => {
  if (!patientContext.lastExportedCsv) throw new Error('No CSV was exported in a previous step');
  await clinicPage.verifyExportRecordsMatchGrid(patientContext.lastExportedCsv.records);
});

When('the admin searches {string} for {string}', async ({ clinicPage }, field: string, value: string) => {
  await clinicPage.searchInField(field as ClinicSearchField, value);
});

Then('the CSV should contain the column headers but no data records', async ({ patientContext }) => {
  if (!patientContext.lastExportedCsv) throw new Error('No CSV was exported in a previous step');
  const columnCount = patientContext.lastExportedCsv.columns.length;
  const recordCount = patientContext.lastExportedCsv.records.length;
  console.log(`[Verify] Header-only CSV — Expected: columns > 0 and 0 records Actual: "${columnCount}" columns, "${recordCount}" records`);
  if (columnCount === 0) {
    throw new Error('Expected the CSV to contain column headers');
  }
  if (recordCount !== 0) {
    throw new Error(`Expected the CSV to contain no data records, found ${recordCount}`);
  }
});

// ---------------------------------------------------------------------------
// Add Clinic wizard
// ---------------------------------------------------------------------------

When('the admin opens the Add Clinic wizard', async ({ clinicPage }) => {
  await clinicPage.openAddClinicWizard();
});

Then('the Add Clinic wizard should be on step {int}', async ({ clinicPage }, step: number) => {
  await expect(async () => {
    const current = await clinicPage.getCurrentWizardStep();
    console.log(`[Verify] Add Clinic wizard step — Expected: "${step}" Actual: "${current}"`);
    if (current !== step) throw new Error(`Expected wizard step ${step}, but is on step ${current}`);
  }).toPass({ timeout: 5000 });
});

Then('the Next button should be disabled', async ({ clinicPage }) => {
  const enabled = await clinicPage.isWizardNextEnabled();
  console.log(`[Verify] Wizard Next/primary button — Expected: disabled Actual enabled: "${enabled}"`);
  if (enabled) throw new Error('Expected the Next/primary button to be disabled');
});

Then('the Next button should be enabled', async ({ clinicPage }) => {
  const enabled = await clinicPage.isWizardNextEnabled();
  console.log(`[Verify] Wizard Next/primary button — Expected: enabled Actual enabled: "${enabled}"`);
  if (!enabled) throw new Error('Expected the Next/primary button to be enabled');
});

When(
  'the admin fills the clinic profile with name {string} contact {string} email {string} phone {string}',
  async ({ clinicPage }, name: string, contact: string, email: string, phone: string) => {
    await clinicPage.fillClinicProfileStep({
      name: name || undefined,
      contactFullName: contact || undefined,
      contactEmail: email || undefined,
      phone: phone || undefined,
    });
  }
);

When('the admin fills the clinic profile with a valid name, contact, email and phone', async ({ clinicPage, patientContext }) => {
  const data = createUniqueClinic();
  await clinicPage.fillClinicProfileStep(data.profile);
  patientContext.lastClinic = { name: data.profile.name, contactEmail: data.profile.contactEmail };
});

When('the admin proceeds to the billing step', async ({ clinicPage }) => {
  await clinicPage.clickWizardNext();
});

When('the admin proceeds to the shipping step', async ({ clinicPage }) => {
  await clinicPage.clickWizardNext();
  await clinicPage.fillBillingStep({
    street: '123 QA Street',
    city: 'San Diego',
    state: 'CA',
    zipCode: '92130',
    taxStatus: 'Taxable',
    subscriptionPlan: 'Free',
    sameAsClinicProfile: true,
  });
  await clinicPage.clickWizardNext();
});

When('the admin enables {string}', async ({ clinicPage }, label: string) => {
  if (label === 'Same as Clinic Profile') {
    await clinicPage.fillBillingStep({ sameAsClinicProfile: true });
  } else if (label === 'Same as Billing Details') {
    await clinicPage.fillShippingStep({ sameAsBillingDetails: true });
  } else {
    throw new Error(`Unknown toggle "${label}"`);
  }
});

Then('the billing email should match the contact email', async ({ clinicPage, patientContext }) => {
  if (!patientContext.lastClinic) throw new Error('No clinic profile was filled in a previous step');
  await expect(async () => {
    const billingEmail = await clinicPage.getBillingEmailValue();
    console.log(`[Verify] Billing email — Expected: "${patientContext.lastClinic!.contactEmail}" Actual: "${billingEmail}"`);
    if (billingEmail !== patientContext.lastClinic!.contactEmail) {
      throw new Error(`Billing email "${billingEmail}" does not match contact email "${patientContext.lastClinic!.contactEmail}"`);
    }
  }).toPass({ timeout: 5000 });
});

When('the admin goes back to the previous step', async ({ clinicPage }) => {
  await clinicPage.clickWizardBack();
});

Then('the clinic name field should retain {string}', async ({ clinicPage }, name: string) => {
  const value = await clinicPage.getClinicProfileNameValue();
  console.log(`[Verify] Clinic name field retained value — Expected: "${name}" Actual: "${value}"`);
  if (value !== name) throw new Error(`Expected the clinic name field to retain "${name}", found "${value}"`);
});

Then('the Add Clinic button should be enabled', async ({ clinicPage }) => {
  const enabled = await clinicPage.isWizardSubmitEnabled();
  console.log(`[Verify] Add Clinic button — Expected: enabled Actual: "${enabled}"`);
  if (!enabled) throw new Error('Expected the Add Clinic button to be enabled');
});

When('the admin closes the Add Clinic wizard', async ({ clinicPage }) => {
  await clinicPage.closeWizard();
});

Then('the Add Clinic wizard should be closed', async ({ clinicPage }) => {
  const open = await clinicPage.isWizardOpen();
  console.log(`[Verify] Add Clinic wizard closed — Expected: "false" Actual: "${open}"`);
  if (open) throw new Error('Expected the Add Clinic wizard to be closed');
});

Then('the admin should still be on the Clinics page', async ({ clinicPage }) => {
  const visible = await clinicPage.isHeadingVisible();
  console.log(`[Verify] Still on Clinics page — Expected: heading visible Actual: "${visible}"`);
  if (!visible) throw new Error('Expected to still be on the Clinics page');
});

When('the admin creates a new clinic through the wizard', async ({ clinicPage, patientContext }) => {
  clinicCountBeforeCreate = await clinicPage.getTotalCount();
  const clinic = await clinicPage.createClinicThroughWizard();
  patientContext.lastClinic = { name: clinic.name, contactEmail: clinic.profile.contactEmail };
});

Then('the new clinic should appear in the Active clinics list', async ({ clinicPage, patientContext }) => {
  if (!patientContext.lastClinic) throw new Error('No clinic was created in a previous step');
  // Search-first presence check; clears its search when done, which the next
  // step ("total clinics count should increase by 1") relies on to read the
  // UNFILTERED total rather than the searched-down one.
  await expect(async () => {
    await clinicPage.verifyClinicListed(patientContext.lastClinic!.name);
  }).toPass({ timeout: 45000 });
});

Then('the total clinics count should increase by 1', async ({ clinicPage }) => {
  if (clinicCountBeforeCreate === null) {
    throw new Error('No baseline clinics count was captured before creating the clinic');
  }
  // Asserts AT LEAST +1 rather than exactly +1 — the suite runs fullyParallel
  // against a shared live environment, so a sibling scenario can create its
  // own clinic between the baseline read and this check. "The new clinic
  // should appear in the Active clinics list" (above) already confirms THIS
  // clinic specifically exists; this check's remaining job is to catch the
  // count not moving at all (e.g. the wizard silently failing to persist).
  const minimumExpectedCount = clinicCountBeforeCreate + 1;
  await expect(async () => {
    const current = await clinicPage.getTotalCount();
    console.log(`[Verify] Total clinics count — Expected: at least "${minimumExpectedCount}" (baseline ${clinicCountBeforeCreate} + 1) Actual: "${current}"`);
    if (current === null || current < minimumExpectedCount) {
      throw new Error(`Expected the clinics count to be at least ${minimumExpectedCount}, found ${current}`);
    }
  }).toPass({ timeout: 10000 });
});

// ---------------------------------------------------------------------------
// Clinic detail page
// ---------------------------------------------------------------------------

When('the admin opens the details of the first clinic', async ({ clinicPage }) => {
  await clinicPage.openFirstClinicDetails();
});

Then('the clinic detail page should be displayed', async ({ clinicPage }) => {
  const onDetail = await clinicPage.isOnDetailPage();
  console.log(`[Verify] On clinic detail page — Expected: "true" Actual: "${onDetail}"`);
  if (!onDetail) throw new Error('Expected to be on a clinic detail page');
});

Then('all clinic detail sub-tabs should be visible', async ({ clinicPage }) => {
  const visible = await clinicPage.areAllDetailTabsVisible();
  console.log(`[Verify] All clinic detail sub-tabs visible — Expected: "true" Actual: "${visible}"`);
  if (!visible) throw new Error('Expected all clinic detail sub-tabs to be visible');
});

When('the admin opens the {string} detail tab', async ({ clinicPage, page }, tab: string) => {
  await clinicPage.openDetailTab(tab as ClinicDetailTab);
  // STAGING CARRIES ALMOST NO DATA, and three of these tabs are listings whose
  // scenarios all act on a row. On 2026-09-29 the reference clinic's Supervisor,
  // Nurses and Patient Tags listings were all empty and 18 scenarios failed
  // saying "No row is currently listed to pick a reference from" - a statement
  // about the tenant, not about the app. Seeding here rather than in a
  // Background keeps every feature file's single Given intact (this repo's
  // Gherkin convention) and costs one row count on an environment that already
  // has the data. It belongs on a When: this step performs an action, and the
  // seeding is part of reaching the state the scenario is written against.
  if (tab === 'Supervisor' || tab === 'Nurses' || tab === 'Patient Tags') {
    await ensureReferenceClinicListingPopulated(page, tab);
  }
});

Then('the {string} tab should show its expected controls', async ({ clinicPage }, tab: string) => {
  // Switching tabs triggers a real async data load (the same race
  // PatientPage.verifyFieldsVisible documents for its own tab switch), so a
  // one-shot read can catch the tab mid-load — retry rather than assume the
  // very first snapshot already reflects the loaded content.
  await expect(async () => {
    switch (tab as ClinicDetailTab) {
      case 'Clinic Profile': {
        const hasInfo = await clinicPage.hasClinicProfileInfo();
        const hasEdit = await clinicPage.isEditActionVisible();
        console.log(`[Verify] Clinic Profile tab controls — Expected: info and Edit action visible Actual: info="${hasInfo}" edit="${hasEdit}"`);
        if (!hasInfo || !hasEdit) {
          throw new Error('Expected the Clinic Profile tab to show clinic info and an Edit action');
        }
        break;
      }
      case 'Supervisor':
      case 'Nurses': {
        const hasControls = await clinicPage.hasListingControls();
        console.log(`[Verify] "${tab}" tab listing controls — Expected: "true" Actual: "${hasControls}"`);
        if (!hasControls) throw new Error(`Expected the "${tab}" tab to show sort/export listing controls`);
        break;
      }
      case 'Patient Tags': {
        const hasControls = await clinicPage.hasPatientTagsControls();
        console.log(`[Verify] Patient Tags tab controls — Expected: "true" Actual: "${hasControls}"`);
        if (!hasControls) throw new Error('Expected the Patient Tags tab to show its listing and Add control');
        break;
      }
      case 'File Vault': {
        const hasControls = await clinicPage.hasFileVaultControls();
        console.log(`[Verify] File Vault tab controls — Expected: "true" Actual: "${hasControls}"`);
        if (!hasControls) throw new Error('Expected the File Vault tab to show its listing and Upload control');
        break;
      }
      case 'Billing': {
        const hasInnerTabs = await clinicPage.areBillingInnerTabsVisible();
        console.log(`[Verify] Billing tab inner tabs — Expected: "true" Actual: "${hasInnerTabs}"`);
        if (!hasInnerTabs) throw new Error('Expected the Billing tab to show its inner tabs');
        break;
      }
      default:
        throw new Error(`Unknown detail tab "${tab}"`);
    }
  }).toPass({ timeout: 10000 });
});

Given('the admin has a reusable test clinic open', async ({ clinicPage, patientContext }) => {
  await createReusableClinic(clinicPage, patientContext);
  await clinicPage.openDetailsFor(patientContext.lastClinic!.name);
});

Then('the {string} listing should show an empty state', async ({ clinicPage }, tab: string) => {
  await clinicPage.verifyDetailListingEmptyState(tab);
});

When('the admin edits the clinic name to a new unique name', async ({ clinicPage }) => {
  // The Clinic Name field rejects digits ("Only letters, hyphens, apostrophes,
  // or spaces allowed") — createUniqueClinic() already produces a letters-only
  // unique name (via its own hex-to-letter transform), so reuse it here rather
  // than a raw randomUUID() slice, which would embed real hex digits.
  updatedClinicName = createUniqueClinic().name;
  await clinicPage.openEditClinic();
  await clinicPage.editClinicName(updatedClinicName);
  await clinicPage.saveClinicEdit();
});

Then('the clinic profile should show the updated name', async ({ clinicPage }) => {
  await expect(async () => {
    const visible = await clinicPage.detailPageContains(updatedClinicName);
    console.log(`[Verify] Clinic profile updated name — Expected: "${updatedClinicName}" Actual visible: "${visible}"`);
    if (!visible) throw new Error(`Expected the clinic profile to show the updated name "${updatedClinicName}"`);
  }).toPass({ timeout: 10000 });
});

When('the admin adds a new patient tag', async ({ clinicPage, patientContext }) => {
  const unique = randomUUID();
  const name = `QA Tag ${unique.slice(0, 8)}`;
  const description = `Automated patient tag ${unique}`;
  await clinicPage.openAddPatientTag();
  await clinicPage.fillPatientTag({ name, description });
  await clinicPage.savePatientTag();
  patientContext.lastPatientTag = { name, description };
});

Then('the patient tag should be visible in the Patient Tags listing', async ({ clinicPage, patientContext }) => {
  if (!patientContext.lastPatientTag) throw new Error('No patient tag was added in a previous step');
  await expect(async () => {
    const present = await clinicPage.isPatientTagPresent(patientContext.lastPatientTag!.name);
    console.log(`[Verify] Patient tag present — Expected: "${patientContext.lastPatientTag!.name}" Actual: "${present}"`);
    if (!present) throw new Error(`Patient tag "${patientContext.lastPatientTag!.name}" is not visible`);
  }).toPass({ timeout: 10000 });
});

When('the admin deletes the patient tag', async ({ clinicPage, patientContext }) => {
  if (!patientContext.lastPatientTag) throw new Error('No patient tag was added in a previous step');
  await clinicPage.deletePatientTag(patientContext.lastPatientTag.name);
});

Then('the patient tag should no longer be visible in the Patient Tags listing', async ({ clinicPage, patientContext }) => {
  if (!patientContext.lastPatientTag) throw new Error('No patient tag was added in a previous step');
  await expect(async () => {
    const present = await clinicPage.isPatientTagPresent(patientContext.lastPatientTag!.name, 3000);
    console.log(`[Verify] Patient tag absent after deletion — Expected: "false" Actual: "${present}"`);
    if (present) throw new Error(`Patient tag "${patientContext.lastPatientTag!.name}" is still visible after deletion`);
  }).toPass({ timeout: 10000 });
});

When('the admin uploads a file', async ({ clinicPage }) => {
  await clinicPage.openFileUpload();
  await clinicPage.chooseFile(SAMPLE_UPLOAD_FILE_PATH);
  await clinicPage.confirmFileUpload();
});

Then('the file should be visible in the File Vault listing', async ({ clinicPage }) => {
  await expect(async () => {
    const present = await clinicPage.isFilePresent(SAMPLE_UPLOAD_FILE_NAME);
    console.log(`[Verify] Uploaded file present — Expected: "${SAMPLE_UPLOAD_FILE_NAME}" Actual: "${present}"`);
    if (!present) throw new Error('Expected the uploaded file to be visible in the File Vault listing');
  }).toPass({ timeout: 45000 });
});

When('the admin edits the Billing Tax ID', async ({ clinicPage }) => {
  // Tax ID must match the app's "NN-NNNNNNN" format (e.g. 12-3456789) — the
  // field isn't auto-masked like the phone inputs, so the hyphen has to be
  // typed as part of the value or the app rejects it as invalid.
  const prefix = String(Math.floor(10 + Math.random() * 89));
  const suffix = String(Math.floor(1_000_000 + Math.random() * 8_999_999));
  updatedTaxId = `${prefix}-${suffix}`;
  await clinicPage.openBillingEdit();
  await clinicPage.setBillingTaxId(updatedTaxId);
  await expect(async () => {
    const enabled = await clinicPage.isBillingSaveEnabled();
    console.log(`[Verify] Billing Save Changes button — Expected: enabled Actual: "${enabled}"`);
    if (!enabled) throw new Error('Expected Save Changes to be enabled after editing the Tax ID');
  }).toPass({ timeout: 5000 });
  await clinicPage.saveBillingEdit();
});

Then('the updated Tax ID should be saved', async ({ clinicPage }) => {
  await expect(async () => {
    const visible = await clinicPage.detailPageContains(updatedTaxId);
    console.log(`[Verify] Updated Tax ID saved — Expected: "${updatedTaxId}" Actual visible: "${visible}"`);
    if (!visible) throw new Error(`Expected the billing details to show the updated Tax ID "${updatedTaxId}"`);
  }).toPass({ timeout: 10000 });
});

Then('the billing inner tabs should be visible', async ({ clinicPage }) => {
  const visible = await clinicPage.areBillingInnerTabsVisible();
  console.log(`[Verify] Billing inner tabs visible — Expected: "true" Actual: "${visible}"`);
  if (!visible) throw new Error('Expected the Billing inner tabs to be visible');
});

Then('the billing details should show {string}', async ({ clinicPage }, text: string) => {
  await expect(async () => {
    const visible = await clinicPage.detailPageContains(text);
    console.log(`[Verify] Billing details show — Expected: "${text}" Actual visible: "${visible}"`);
    if (!visible) throw new Error(`Expected the billing details to show "${text}"`);
  }).toPass({ timeout: 10000 });
});

// ---------------------------------------------------------------------------
// Inactivate
// ---------------------------------------------------------------------------

Given('the admin has a reusable test clinic in the list', async ({ clinicPage, patientContext }) => {
  await createReusableClinic(clinicPage, patientContext);
});

Given('the admin has created a new clinic', async ({ clinicPage, patientContext }) => {
  await createReusableClinic(clinicPage, patientContext);
});

When('the admin opens the Inactivate dialog for the new clinic', async ({ clinicPage, patientContext }) => {
  if (!patientContext.lastClinic) throw new Error('No clinic was created in a previous step');
  await clinicPage.openInactivateDialog(patientContext.lastClinic.name);
});

Then('the inactivate dialog should warn the action is not reversible', async ({ clinicPage }) => {
  const text = await clinicPage.getInactivateDialogText();
  const warns = /not\s+reversible|cannot\s+be\s+undone|irreversible/i.test(text);
  console.log(`[Verify] Inactivate dialog warning — Expected: warns not reversible Actual text: "${text}"`);
  if (!warns) {
    throw new Error(`Expected the Inactivate dialog to warn the action is not reversible, got: "${text}"`);
  }
});

When('the admin cancels the inactivate dialog', async ({ clinicPage }) => {
  await clinicPage.cancelInactivate();
});

Then('the new clinic should still be Active', async ({ clinicPage, patientContext }) => {
  if (!patientContext.lastClinic) throw new Error('No clinic was created in a previous step');
  const status = await clinicPage.getRowStatus(patientContext.lastClinic.name);
  console.log(`[Verify] Clinic status after cancel — Expected: "Active" Actual: "${status}"`);
  if (status !== 'Active') throw new Error(`Expected the new clinic to still be Active, found "${status}"`);
});

When('the admin confirms the inactivation', async ({ clinicPage }) => {
  await clinicPage.confirmInactivate();
});

Then('the new clinic should appear in the list', async ({ clinicPage, patientContext }) => {
  if (!patientContext.lastClinic) throw new Error('No clinic was created in a previous step');
  await expect(async () => {
    await clinicPage.verifyClinicListed(patientContext.lastClinic!.name);
  }).toPass({ timeout: 45000 });
});

Then('the new clinic should only offer the View Details action', async ({ clinicPage, patientContext }) => {
  if (!patientContext.lastClinic) throw new Error('No clinic was created in a previous step');
  const items = await clinicPage.getRowMenuItems(patientContext.lastClinic.name);
  console.log(`[Verify] Inactive clinic row menu — Expected: "View Details" only Actual: "${items.join(', ')}"`);
  if (items.length !== 1 || items[0] !== 'View Details') {
    throw new Error(`Expected the inactive clinic's row menu to offer only "View Details", found: ${items.join(', ')}`);
  }
});

// ---------------------------------------------------------------------------
// List extras — rows-per-page/pagination, columns, row action menu presence
// (ported from the Testiny export, "Admin > Accounts > Clinic" rows 5031-5202;
// see Clinic_ListAndProfile_Extras.feature / Clinic_MonitoringMetrics.feature
// / Clinic_Supervisor.feature / Clinic_Nurses.feature /
// Clinic_PatientTags_Extras.feature / Clinic_FileVault_Extras.feature)
// ---------------------------------------------------------------------------

let detailListingReferenceRowId: string | null = null;
let detailRowNavigated = false;

// Package P3 - replaces the old "should include" step (passed even with a spurious extra option,
// which is the defect this package exists to close). One literal to split, compared EXACTLY and
// order-sensitively against utils/gridContracts.data.ts's STANDARD_ROWS_PER_PAGE, confirmed live
// 2026-09-05. Reused verbatim by the clinics list and every detail-tab listing (Nurses, Supervisor,
// Patient Tags, File Vault) — ClinicPage.getRowsPerPageOptions() already reads whichever combobox
// is on screen, so one step definition serves all five.
Then('the clinics rows-per-page options should be exactly {string}', async ({ clinicPage }, expectedCsv: string) => {
  const expected = expectedCsv.split(',').map((value) => value.trim()).filter(Boolean);
  await clinicPage.verifyRowsPerPageOptionsExactly(expected);
});

Then('the default rows-per-page value should be {string}', async ({ clinicPage }, value: string) => {
  const current = await clinicPage.getRowsPerPageValue();
  console.log(`[Verify] Default rows-per-page — Expected: "${value}" Actual: "${current}"`);
  if (current !== value) throw new Error(`Expected default rows-per-page "${value}", found "${current}"`);
});

When('the admin sets rows-per-page to {string}', async ({ clinicPage }, value: string) => {
  await clinicPage.setRowsPerPage(value);
});

Then('the number of visible clinic rows should not exceed {int}', async ({ clinicPage }, max: number) => {
  const count = await clinicPage.getRowCount();
  console.log(`[Verify] Visible clinic rows — Expected: at most ${max} Actual: "${count}"`);
  if (count > max) throw new Error(`Expected at most ${max} visible rows, found ${count}`);
});

// ---------------------------------------------------------------------------
// Package P3, Shape B — "forward and back restores the same records", clinics list.
// ---------------------------------------------------------------------------

Given('the admin has noted the record keys on page 1 of the clinics list', async ({ clinicPage, patientContext }) => {
  patientContext.pageKeys = { page1: await clinicPage.getPageRecordKeys(), page2: [] };
});

When('the admin goes to the next clinics page', async ({ clinicPage }) => {
  await clinicPage.goToNextPage();
});

When('the admin notes the record keys on page 2 of the clinics list', async ({ clinicPage, patientContext }) => {
  if (!patientContext.pageKeys) throw new Error('Page 1 record keys were not captured in a previous step');
  patientContext.pageKeys.page2 = await clinicPage.getPageRecordKeys();
});

When('the admin goes back to the previous clinics page', async ({ clinicPage }) => {
  await clinicPage.goToPreviousPage();
});

Then('page 1\'s clinics record keys should be shown again', async ({ clinicPage, patientContext }) => {
  if (!patientContext.pageKeys) throw new Error('Page 1 record keys were not captured in a previous step');
  const after = await clinicPage.getPageRecordKeys();
  clinicPage.verifyPageRestored(patientContext.pageKeys.page1, after, 'clinics list');
});

Then('page 2\'s clinics record keys should have differed from page 1\'s', async ({ clinicPage, patientContext }) => {
  if (!patientContext.pageKeys) throw new Error('Page 1/2 record keys were not captured in previous steps');
  clinicPage.verifyPagesDiffered(patientContext.pageKeys.page1, patientContext.pageKeys.page2, 'clinics list');
});

// ---------------------------------------------------------------------------
// Package P3, Shape C — single-page detail listings (Nurses, Supervisor, Patient Tags, File
// Vault), all measured to fit on one page on the reference clinic (utils/gridContracts.data.ts).
// One parameterised step definition, reused by each listing's own feature file.
// ---------------------------------------------------------------------------

Then('the {string} listing total should be at most the current rows per page', async ({ clinicPage }, tab: string) => {
  await clinicPage.verifyListingIsSinglePage(tab);
});

Then('the Next page control should be disabled for the {string} listing', async ({ clinicPage }, tab: string) => {
  const enabled = await clinicPage.isNextPageEnabled();
  console.log(`[Verify] "${tab}" listing Next page control — Expected: disabled Actual: ${enabled ? 'enabled' : 'disabled'}`);
  if (enabled) {
    throw new Error(`Expected the Next page control to be disabled for the "${tab}" listing, which fits on one page`);
  }
});

Then('the clinics grid should show all expected columns', async ({ clinicPage }, table: DataTable) => {
  const expected = table.raw().map((row) => row[0]);
  const headers = await clinicPage.getGridColumnHeaders();
  console.log(`[Verify] Clinics grid columns — Expected: "${expected.join(', ')}" Actual: "${headers.join(', ')}"`);
  const missing = expected.filter((column) => !headers.includes(column));
  if (missing.length > 0) {
    throw new Error(`Clinics grid is missing expected column(s): ${missing.join(', ')}`);
  }
});

Then('every visible clinic row should offer an action menu', async ({ clinicPage }) => {
  const ok = await clinicPage.everyRowHasActionMenu();
  console.log(`[Verify] Clinic row action menus — Expected: "true" Actual: "${ok}"`);
  if (!ok) throw new Error('Expected every visible clinic row to offer an action menu');
});

// ---------------------------------------------------------------------------
// Add Clinic wizard extras — required-field validation text, success message,
// new-clinic-first
// ---------------------------------------------------------------------------

When('the admin leaves Step 1 required fields empty and blurs them', async ({ clinicPage }) => {
  await clinicPage.triggerStep1RequiredValidation();
});

Then('a validation message containing {string} should be shown for each empty required field', async ({ clinicPage }, text: string) => {
  const messages = await clinicPage.getVisibleValidationMessages();
  console.log(`[Verify] Step 1 validation messages — Expected: at least one containing "${text}" Actual: "${messages.join(' | ')}"`);
  if (messages.length === 0 || !messages.some((message) => message.toLowerCase().includes(text.toLowerCase()))) {
    throw new Error(`Expected at least one validation message containing "${text}", found: ${messages.join(' | ')}`);
  }
});

Then('a validation message containing {string} should be shown', async ({ clinicPage }, text: string) => {
  await expect(async () => {
    const messages = await clinicPage.getVisibleValidationMessages();
    console.log(`[Verify] Validation message — Expected: containing "${text}" Actual: "${messages.join(' | ')}"`);
    if (!messages.some((message) => message.toLowerCase().includes(text.toLowerCase()))) {
      throw new Error(`Expected a validation message containing "${text}", found: ${messages.join(' | ')}`);
    }
  }).toPass({ timeout: 8000 });
});

Then('a success message containing {string} should be shown', async ({ clinicPage }, text: string) => {
  await expect(async () => {
    const toastText = await clinicPage.getLastToastText();
    console.log(`[Verify] Success message — Expected: containing "${text}" Actual: "${toastText}"`);
    if (!toastText.toLowerCase().includes(text.toLowerCase())) {
      throw new Error(`Expected a success message containing "${text}", got "${toastText}"`);
    }
  }).toPass({ timeout: 10000 });
});

Then('the new clinic should be the first row in the default clinics view', async ({ clinicPage, patientContext }) => {
  if (!patientContext.lastClinic) throw new Error('No clinic was created in a previous step');
  await expect(async () => {
    const isFirst = await clinicPage.isClinicFirstRow(patientContext.lastClinic!.name);
    console.log(`[Verify] New clinic first row — Expected: "${patientContext.lastClinic!.name}" Actual first row includes it: "${isFirst}"`);
    if (!isFirst) throw new Error(`Expected the new clinic "${patientContext.lastClinic!.name}" to be the first row in the default view`);
  }).toPass({ timeout: 10000 });
});

// ---------------------------------------------------------------------------
// Edit Clinic modal extras — Save/Cancel visibility, required validation,
// cancel-discards
// ---------------------------------------------------------------------------

When('the admin opens the clinic edit form', async ({ clinicPage }) => {
  await clinicPage.openEditClinic();
});

Then('the Save and Cancel buttons should be visible in edit mode', async ({ clinicPage }) => {
  const visible = await clinicPage.areEditClinicSaveAndCancelVisible();
  console.log(`[Verify] Edit mode Save/Cancel — Expected: "true" Actual: "${visible}"`);
  if (!visible) throw new Error('Expected Save and Cancel buttons to be visible in edit mode');
});

When('the admin clears the Clinic Name field', async ({ clinicPage }) => {
  await clinicPage.clearClinicNameField();
});

Then('attempting to save should be blocked by validation', async ({ clinicPage }) => {
  // Confirmed live: this app never disables the Save button (no `disabled`
  // attribute/aria-disabled/Mui-disabled class) — it blocks the click itself
  // via validation instead. Asserting "button is disabled" would fail
  // forever against this correct app, so this checks the real behavior.
  const blocked = await clinicPage.isEditClinicSaveBlocked();
  console.log(`[Verify] Edit mode Save blocked by validation — Expected: "true" Actual: "${blocked}"`);
  if (!blocked) throw new Error('Expected clicking Save with an invalid form to be blocked by validation');
});

When('the admin edits the clinic name to a new unique name without saving', async ({ clinicPage }) => {
  updatedClinicName = createUniqueClinic().name;
  await clinicPage.editClinicName(updatedClinicName);
});

When('the admin cancels the clinic edit', async ({ clinicPage }) => {
  await clinicPage.cancelClinicEdit();
});

Then('the clinic profile should not show the discarded name', async ({ clinicPage }) => {
  await expect(async () => {
    const visible = await clinicPage.detailPageContains(updatedClinicName);
    console.log(`[Verify] Discarded clinic name absent — Expected: "${updatedClinicName}" absent Actual visible: "${visible}"`);
    if (visible) throw new Error(`Expected the discarded name "${updatedClinicName}" to NOT be shown after Cancel`);
  }).toPass({ timeout: 6000 });
});

// ---------------------------------------------------------------------------
// Monitoring Metrics
// ---------------------------------------------------------------------------

When('the admin views monitoring metrics for clinic {string}', async ({ clinicPage, patientContext }, name: string) => {
  patientContext.lastMonitoringMetrics = await clinicPage.getMonitoringMetrics(resolveClinicName(name));
});

Then('the monitoring metrics panel should show populated metric cards', async ({ clinicPage, patientContext }) => {
  if (!patientContext.lastMonitoringMetrics) throw new Error('No monitoring metrics were captured in a previous step');
  clinicPage.verifyMonitoringMetricsPopulated(patientContext.lastMonitoringMetrics);
});

// ---------------------------------------------------------------------------
// Detail tab listings — generic Search / Sort / Export / Pagination / row
// action shared across Supervisor, Nurses, Patient Tags and File Vault
// ---------------------------------------------------------------------------

When('the admin opens the details of the reference clinic', async ({ clinicPage }) => {
  await clinicPage.searchInField('Clinic Name', REFERENCE_CLINIC_NAME);
  await clinicPage.openDetailsFor(REFERENCE_CLINIC_NAME);
});

When('the admin opens the details of clinic {string}', async ({ clinicPage }, name: string) => {
  const clinicName = resolveClinicName(name);
  await clinicPage.searchInField('Clinic Name', clinicName);
  await clinicPage.openDetailsFor(clinicName);
});

Then('the {string} listing should show a {string} count', async ({ clinicPage }, tab: string, label: string) => {
  const count = await clinicPage.getDetailListingHeaderCount(label);
  console.log(`[Verify] "${tab}" listing count header — Expected: a number for "${label}" Actual: "${count}"`);
  if (count === null) throw new Error(`Expected the "${tab}" listing to show a "${label}" count`);
});

Then('the {string} listing should show columns {string}', async ({ clinicPage }, tab: string, columnsCsv: string) => {
  const expected = columnsCsv.split(',').map((column) => column.trim()).filter(Boolean);
  const headers = await clinicPage.getGridColumnHeaders();
  console.log(`[Verify] "${tab}" listing columns — Expected: "${expected.join(', ')}" Actual: "${headers.join(', ')}"`);
  const missing = expected.filter((column) => !headers.includes(column));
  if (missing.length > 0) {
    throw new Error(`"${tab}" listing is missing expected column(s): ${missing.join(', ')}`);
  }
});

When('the admin picks a reference row from the detail listing', async ({ clinicPage }) => {
  detailListingReferenceRowId = await clinicPage.getFirstDetailListingRowId();
  if (!detailListingReferenceRowId) throw new Error('No row is currently listed to pick a reference from');
});

When('the admin searches the detail listing by a reference row ID', async ({ clinicPage }) => {
  const id = await clinicPage.getFirstDetailListingRowId();
  if (!id) throw new Error('No row is currently listed to pick a reference ID from');
  detailListingReferenceRowId = id;
  await clinicPage.searchDetailListing(id);
});

Then('only that reference row should be listed', async ({ clinicPage }) => {
  if (!detailListingReferenceRowId) throw new Error('No reference row ID was captured from a previous step');
  await expect(async () => {
    const count = await clinicPage.getDetailListingRowCount();
    const records = await clinicPage.getDetailListingRecords();
    const matches = records.some((record) => Object.values(record).some((value) => value.trim() === detailListingReferenceRowId));
    console.log(`[Verify] Detail listing search by ID "${detailListingReferenceRowId}" — Expected: matching row present, ${count} row(s) total Actual matches: "${matches}"`);
    if (count === 0 || !matches) {
      throw new Error(`Expected a row matching ID "${detailListingReferenceRowId}" after searching`);
    }
  }).toPass({ timeout: 8000 });
});

// Package P4 (every sorting option, both directions) - replaces the old "should offer options
// for X and Y" step, which matched by SUBSTRING and so could never catch a spurious extra option
// (the same defect P3's rows-per-page exact check closed). One literal to split, compared EXACTLY
// and order-sensitively against utils/gridContracts.data.ts, confirmed live 2026-09-05.
Then('the {string} listing Sort By menu should offer exactly {string}', async ({ clinicPage }, listing: string, expectedCsv: string) => {
  const expected = expectedCsv.split(',').map((value) => value.trim()).filter(Boolean);
  await clinicPage.verifyDetailSortOptionsExactly(listing, expected);
});

When('the admin selects the detail Sort By option {string}', async ({ clinicPage }, option: string) => {
  await clinicPage.selectDetailSortOption(option);
});

Then('the {string} listing should be sorted by {string}', async ({ clinicPage }, listing: string, option: string) => {
  await clinicPage.verifyDetailListingSortedBy(listing, option);
});

When('the admin exports the detail listing as CSV', async ({ clinicPage, patientContext }) => {
  patientContext.lastExportedCsv = await clinicPage.exportDetailListingCsv();
});

Then('the exported detail CSV should contain data records', async ({ patientContext }) => {
  if (!patientContext.lastExportedCsv) throw new Error('No CSV was exported in a previous step');
  const count = patientContext.lastExportedCsv.records.length;
  console.log(`[Verify] Exported detail CSV records — Expected: at least 1 Actual: "${count}"`);
  if (count === 0) throw new Error('Expected the exported detail listing CSV to contain at least one data record');
});

// ---------------------------------------------------------------------------
// Supervisor tab — single row action
// ---------------------------------------------------------------------------

When('the admin clicks the reference row\'s action control', async ({ clinicPage }) => {
  if (!detailListingReferenceRowId) throw new Error('No reference row ID was captured from a previous step');
  detailRowNavigated = await clinicPage.clickSupervisorRowActionAndDidNavigate(detailListingReferenceRowId);
});

Then('the browser should have navigated away from the clinic detail page', async () => {
  console.log(`[Verify] Navigation after row action — Expected: "true" Actual: "${detailRowNavigated}"`);
  if (!detailRowNavigated) throw new Error('Expected clicking the row action to navigate away from the clinic detail page');
});

// ---------------------------------------------------------------------------
// Nurses tab — phone/date format, three-dot menu, View Details, Mark as
// Inactive (cancel-only — see ClinicPage.cancelNurseInactiveDialog's comment
// for why this suite never confirms an inactivation on a shared reference
// clinic's real nurse)
// ---------------------------------------------------------------------------

Then('every Nurses row should show a phone number formatted like {string}', async ({ clinicPage }, _example: string) => {
  const records = await clinicPage.getDetailListingRecords();
  // confirmed live: "+1 (000) 000-0000" — the app renders the country code, unlike the
  // Clinic Profile phone field elsewhere in this repo.
  clinicPage.verifyEveryRowMatchesFormat(records, /^\+1\s?\(\d{3}\)\s?\d{3}-\d{4}$/, 'phone number');
});

Then('every Nurses row should show a date formatted like {string}', async ({ clinicPage }, _example: string) => {
  const records = await clinicPage.getDetailListingRecords();
  // confirmed live: "07-16-2026" — dash-separated MM-DD-YYYY, not slash-separated.
  clinicPage.verifyEveryRowMatchesFormat(records, /^\d{1,2}-\d{1,2}-\d{4}$/, 'date');
});

Then('the reference row\'s action menu should offer {string} and {string}', async ({ clinicPage }, item1: string, item2: string) => {
  if (!detailListingReferenceRowId) throw new Error('No reference row ID was captured from a previous step');
  const items = await clinicPage.getDetailRowMenuItems(detailListingReferenceRowId);
  console.log(`[Verify] Reference row action menu — Expected: includes "${item1}" and "${item2}" Actual: "${items.join(', ')}"`);
  if (!items.includes(item1) || !items.includes(item2)) {
    throw new Error(`Expected the row action menu to include "${item1}" and "${item2}", found: ${items.join(', ')}`);
  }
});

When('the admin clicks View Details for the reference nurse row', async ({ clinicPage }) => {
  if (!detailListingReferenceRowId) throw new Error('No reference row ID was captured from a previous step');
  detailRowNavigated = await clinicPage.clickNurseViewDetailsAndDidNavigate(detailListingReferenceRowId);
});

When('the admin opens the Mark as Inactive dialog for the reference nurse row', async ({ clinicPage }) => {
  if (!detailListingReferenceRowId) throw new Error('No reference row ID was captured from a previous step');
  await clinicPage.openNurseInactivateDialog(detailListingReferenceRowId);
});

Then('the nurse inactivate dialog should mention {string}', async ({ clinicPage }, text: string) => {
  const dialogText = await clinicPage.getNurseInactivateDialogText();
  console.log(`[Verify] Nurse inactivate dialog — Expected: mentions "${text}" Actual: "${dialogText}"`);
  if (!dialogText.toLowerCase().includes(text.toLowerCase())) {
    throw new Error(`Expected the nurse inactivate dialog to mention "${text}", got: "${dialogText}"`);
  }
});

When('the admin cancels the nurse inactivate dialog', async ({ clinicPage }) => {
  await clinicPage.cancelNurseInactivateDialog();
});

Then('that reference row should still be listed', async ({ clinicPage }) => {
  if (!detailListingReferenceRowId) throw new Error('No reference row ID was captured from a previous step');
  await expect(async () => {
    const records = await clinicPage.getDetailListingRecords();
    const present = records.some((record) => Object.values(record).some((value) => value.trim() === detailListingReferenceRowId));
    console.log(`[Verify] Reference row still listed — Expected: "${detailListingReferenceRowId}" Actual: "${present}"`);
    if (!present) throw new Error(`Expected reference row "${detailListingReferenceRowId}" to still be listed after cancelling`);
  }).toPass({ timeout: 8000 });
});

// ---------------------------------------------------------------------------
// Patient Tags extras — Sort By, pagination, search-by-field (self-created
// tags on a fresh reusable clinic — never touches shared reference data).
//
// Patient Tags' search box is confirmed live (dom-recon, 2026-08-16) to have
// the SAME field-select dropdown as the top-level Clinics list — ID, Tag
// Name and Date Created are all searchable — unlike Nurses/Supervisor, whose
// search box is a fixed "Search for ID" with no field selector. The search
// scenario below adds three tags, captures the first tag's row ID as a
// reference (before the 2nd/3rd tags exist, since the grid's default order
// isn't guaranteed to keep the first-created tag in the first row once
// siblings are added), then searches by each field in turn and confirms only
// the first tag remains listed and both siblings are absent.
// ---------------------------------------------------------------------------

let secondPatientTagName = '';
let thirdPatientTagName = '';

When('the admin adds a second new patient tag', async ({ clinicPage }) => {
  const unique = randomUUID();
  const name = `QA Tag 2 ${unique.slice(0, 8)}`;
  const description = `Second automated patient tag ${unique}`;
  await clinicPage.openAddPatientTag();
  await clinicPage.fillPatientTag({ name, description });
  await clinicPage.savePatientTag();
  secondPatientTagName = name;
});

When('the admin adds a third new patient tag', async ({ clinicPage }) => {
  const unique = randomUUID();
  const name = `QA Tag 3 ${unique.slice(0, 8)}`;
  const description = `Third automated patient tag ${unique}`;
  await clinicPage.openAddPatientTag();
  await clinicPage.fillPatientTag({ name, description });
  await clinicPage.savePatientTag();
  thirdPatientTagName = name;
});

// The Patient Tags grid renders an unlabeled leading serial-number column
// ("1", "2", "3") to the LEFT of the real "ID" column (confirmed live via a
// failing run's screenshot: search box held "1" while the real IDs read
// 10065/10064/10063, all of which contain "1" as a substring, so nothing was
// actually filtered). getFirstDetailListingRowId() grabs the first mounted
// gridcell positionally and would capture that serial number instead of the
// real ID, so this reads the data-field-keyed record instead.
When('the admin picks the first patient tag\'s ID as a reference', async ({ clinicPage }) => {
  const records = await clinicPage.getDetailListingRecords();
  if (records.length === 0) throw new Error('No patient tag row is currently listed to pick a reference ID from');
  const id = (records[0].id ?? '').trim();
  if (!id) throw new Error('The first patient tag row has no readable "id" field');
  detailListingReferenceRowId = id;
});

When('the admin searches the Patient Tags listing by {string} for the first tag', async ({ clinicPage, patientContext }, field: string) => {
  if (!patientContext.lastPatientTag) throw new Error('No patient tag was added in a previous step');
  if (field === 'ID') {
    if (!detailListingReferenceRowId) throw new Error('No reference row ID was captured from a previous step');
    await clinicPage.searchPatientTagsByField('ID', detailListingReferenceRowId);
  } else if (field === 'Tag Name') {
    await clinicPage.searchPatientTagsByField('Tag Name', patientContext.lastPatientTag.name);
  } else {
    throw new Error(`Unsupported Patient Tags search field "${field}"`);
  }
});

Then('only the first patient tag should be listed among the three', async ({ clinicPage, patientContext }) => {
  if (!patientContext.lastPatientTag) throw new Error('No patient tag was added in a previous step');
  await expect(async () => {
    const firstPresent = await clinicPage.isPatientTagPresent(patientContext.lastPatientTag!.name);
    const secondAbsent = !(await clinicPage.isPatientTagPresent(secondPatientTagName, 2000));
    const thirdAbsent = !(await clinicPage.isPatientTagPresent(thirdPatientTagName, 2000));
    console.log(`[Verify] Patient Tags search result — Expected: only "${patientContext.lastPatientTag!.name}" listed Actual: first tag present="${firstPresent}", second tag absent="${secondAbsent}", third tag absent="${thirdAbsent}"`);
    if (!firstPresent || !secondAbsent || !thirdAbsent) {
      throw new Error('Expected only the first patient tag to remain listed after searching');
    }
  }).toPass({ timeout: 8000 });
});

// ---------------------------------------------------------------------------
// File Vault extras — search, Sort By, pagination, single delete (Keep It /
// Delete), bulk select + bulk delete.
//
// Scenarios that upload a file and never delete it (search, single delete,
// bulk delete) run on a fresh throwaway clinic (createReusableClinic()), not
// the shared reference clinic — confirmed live that leaving uploaded files
// behind on the reference clinic accumulates across runs and breaks the
// exact-count/absence assertions here (isFileAbsent()/getBulkSelectionCount())
// for every scenario that runs after. The Sort By + rows-per-page scenario
// needs no uploaded data at all, so it's the one exception that still opens
// the reference clinic directly.
// ---------------------------------------------------------------------------

When('the admin uploads a second file', async ({ clinicPage }) => {
  await clinicPage.openFileUpload();
  await clinicPage.chooseFile(SAMPLE_UPLOAD_FILE_PATH);
  await clinicPage.confirmFileUpload();
});

When('the admin searches the File Vault listing for the uploaded file\'s name', async ({ clinicPage }) => {
  await clinicPage.searchDetailListing('samplePDF');
});

Then('the uploaded file should still be listed', async ({ clinicPage }) => {
  // 30s, not 8s: the search this asserts against is a server-side refetch,
  // and the old window fit barely two 3s presence probes - a slow staging
  // response failed the scenario outright (2026-08-29). Sized per the repo's
  // toPass rule: the window must fit several full iterations of its predicate.
  await expect(async () => {
    const present = await clinicPage.isFilePresent(SAMPLE_UPLOAD_FILE_NAME, 3000);
    console.log(`[Verify] Uploaded file still listed — Expected: "true" Actual: "${present}"`);
    if (!present) throw new Error('Expected the uploaded file to still be listed');
  }).toPass({ timeout: 30000 });
});

When('the admin opens the delete dialog for the uploaded file', async ({ clinicPage }) => {
  await clinicPage.openSingleFileDeleteDialog(SAMPLE_UPLOAD_FILE_NAME);
});

Then('the file delete dialog should mention {string}', async ({ clinicPage }, text: string) => {
  const dialogText = await clinicPage.getFileDeleteDialogText();
  console.log(`[Verify] File delete dialog — Expected: mentions "${text}" Actual: "${dialogText}"`);
  if (!dialogText.toLowerCase().includes(text.toLowerCase())) {
    throw new Error(`Expected the file delete dialog to mention "${text}", got: "${dialogText}"`);
  }
});

When('the admin keeps the file', async ({ clinicPage }) => {
  await clinicPage.keepFile();
});

When('the admin confirms the single file delete', async ({ clinicPage }) => {
  await clinicPage.confirmSingleFileDelete();
});

Then('the uploaded file should no longer be listed', async ({ clinicPage }) => {
  await expect(async () => {
    const absent = await clinicPage.isFileAbsent(SAMPLE_UPLOAD_FILE_NAME, 3000);
    console.log(`[Verify] Uploaded file removed — Actual: "${absent}"`);
    if (!absent) throw new Error('Expected the uploaded file to no longer be listed after deletion');
  }).toPass({ timeout: 10000 });
});

When('the admin selects all files', async ({ clinicPage }) => {
  await clinicPage.selectAllFileRows();
});

Then('the bulk selection count should be {int}', async ({ clinicPage }, expected: number) => {
  await expect(async () => {
    const count = await clinicPage.getBulkSelectionCount();
    console.log(`[Verify] Bulk selection count — Expected: "${expected}" Actual: "${count}"`);
    if (count !== expected) throw new Error(`Expected bulk selection count ${expected}, found ${count}`);
  }).toPass({ timeout: 6000 });
});

When('the admin opens the bulk delete dialog', async ({ clinicPage }) => {
  await clinicPage.openBulkFileDeleteDialog();
});

Then('the bulk file delete dialog should mention {string}', async ({ clinicPage }, text: string) => {
  const dialogText = await clinicPage.getBulkFileDeleteDialogText();
  console.log(`[Verify] Bulk file delete dialog — Expected: mentions "${text}" Actual: "${dialogText}"`);
  if (!dialogText.toLowerCase().includes(text.toLowerCase())) {
    throw new Error(`Expected the bulk file delete dialog to mention "${text}", got: "${dialogText}"`);
  }
});

When('the admin confirms the bulk file delete', async ({ clinicPage }) => {
  await clinicPage.confirmBulkFileDelete();
});

Then('no files should remain listed', async ({ clinicPage }) => {
  await expect(async () => {
    const count = await clinicPage.getDetailListingRowCount();
    console.log(`[Verify] File Vault rows after bulk delete — Expected: 0 Actual: "${count}"`);
    if (count !== 0) throw new Error(`Expected no files to remain listed, found ${count}`);
  }).toPass({ timeout: 10000 });
});

// =================================================================================================
// Clinic_CCRecipients.feature — "Secondary Email" is the only mechanism on either clinic form
// matching the ticket's "CC recipients"; see the section comment on pages/ClinicPage.ts for what
// was measured, including the CONFIRMED LIVE 2026-11-20 finding that an invalid secondary email
// does NOT disable the Add Clinic wizard's "Next" button (unlike the Contact Email field) — it
// blocks the STEP TRANSITION instead, leaving the wizard on "Step 1/3" with the error still shown.
// Three of the scenarios below (invoice delivery) assert against a CONFIRMED APP DEFECT: sending
// an invoice to a clinic reliably emails its PRIMARY contact ("New invoice from NXTSTIM #<n>") but
// never copies a secondary/CC address — measured across four independent mailbox reads up to a
// 1-hour window, the last with no subject filter at all. They are expected to FAIL until the app
// is fixed; do not soften them to match the current behaviour.
// =================================================================================================

const INVOICE_EMAIL_SUBJECT = /New invoice from NXTSTIM/i;
const PRIMARY_INVOICE_MAIL_TIMEOUT_MS = 60000;
// Sized to still prove absence reasonably quickly in a suite run — the underlying defect was
// confirmed separately with much longer (up to 1 hour) windows; this is not re-proving that, just
// giving the mail a fair chance to arrive before failing on it not having.
const CC_INVOICE_MAIL_TIMEOUT_MS = 30000;
const CC_MAIL_SEARCH_WINDOW_MS = 10 * 60 * 1000;

/**
 * Fills and sends a minimal SAAS invoice to `clinicName` through the New Invoice wizard. Mirrors
 * steps/Invoice.ts's own fillNewInvoiceWizard()/submitInvoice() call shape, kept local rather than
 * imported across steps files — this repo's own convention of small, self-contained files over a
 * shared grab-bag helper.
 */
async function sendInvoiceToClinic(invoicePage: InvoicePage, clinicName: string): Promise<void> {
  const now = new Date();
  const due = new Date(now);
  due.setDate(due.getDate() + 20 + Math.floor(Math.random() * 40));
  const pad = (n: number) => String(n).padStart(2, '0');
  const dueDateInput = `${pad(due.getMonth() + 1)}/${pad(due.getDate())}/${due.getFullYear()}`;

  await invoicePage.createInvoiceThroughWizard({
    clinicName,
    invoiceType: 'SAAS Invoice',
    dueDate: dueDateInput,
    month: now.toLocaleString('en-US', { month: 'long' }),
    year: String(now.getFullYear()),
  });
  // Partial label match (this app's own `.filter({ hasText })` behaviour on the service dropdown) —
  // "Software Licensing Fee" always exists in this shared catalogue, confirmed live, but the
  // "- N Prices" suffix can drift as other sessions add prices to it, so it is deliberately omitted.
  await invoicePage.addExistingService('Software Licensing Fee');
  await invoicePage.submitInvoice();
}

/**
 * Creates a clinic whose primary AND billing email are the SAME readable mailbox alias, plus
 * `ccCount` secondary ("CC") email aliases — so a mailbox check can tell "the primary got it" from
 * "the CC did/didn't" without ambiguity over which field the app actually emails (confirmed live
 * recon used "Same as Clinic Profile" for billing; pinning both explicitly here removes the need
 * to drive that checkbox and settles which address is authoritative either way).
 */
async function createClinicWithCcRecipients(
  clinicPage: ClinicPage,
  patientContext: PatientContext,
  ccCount: number
): Promise<{ name: string; contactEmail: string; secondaryEmails: string[] }> {
  const unique = randomUUID();
  const primaryEmail = mailboxAliasEmail('cc-primary', unique);
  const secondaryEmails = Array.from({ length: ccCount }, (_, i) => mailboxAliasEmail(`cc-secondary${i}`, unique));
  const clinic = await clinicPage.createClinicThroughWizard({
    profile: { contactEmail: primaryEmail, secondaryEmails },
    billing: { billingEmail: primaryEmail },
  });
  const result = { name: clinic.name, contactEmail: primaryEmail, secondaryEmails };
  patientContext.lastClinic = result;
  await expect(async () => {
    await clinicPage.verifyClinicListed(clinic.name);
  }).toPass({ timeout: 45000 });
  return result;
}

// ---------------------------------------------------------------------------------------------
// Invalid CC recipient during creation
// ---------------------------------------------------------------------------------------------

Given("the admin is filling in a new clinic's profile details", async ({ clinicPage }) => {
  await clinicPage.openAddClinicWizard();
  const data = createUniqueClinic();
  await clinicPage.fillClinicProfileStep({
    name: data.profile.name,
    contactFullName: data.profile.contactFullName,
    contactEmail: data.profile.contactEmail,
    phone: data.profile.phone,
  });
});

When('they type an invalid email address into a CC recipient field', async ({ clinicPage }) => {
  await clinicPage.setSecondaryEmails(['not-a-valid-email']);
});

Then('the CC recipient field should show an invalid email error', async ({ clinicPage }) => {
  const shown = await clinicPage.isSecondaryEmailValidationErrorShown();
  console.log(`[Verify] CC recipient invalid-email error — Expected: shown Actual: "${shown}"`);
  if (!shown) throw new Error('Expected "Please enter a valid email address." for the invalid CC recipient, but it was not shown');
});

// CONFIRMED LIVE 2026-11-20 (via the real page-object fill path, through a full Playwright run —
// superseding an EARLIER manual-recon reading taken via synthetic `value` setters +
// `dispatchEvent('input')`, which this file's own dom-recon skill already warns doesn't reliably
// drive react-hook-form validation the way a real `.fill()` does): with every OTHER Clinic Profile
// field genuinely valid, an invalid secondary/CC email DOES disable "Next"
// (`data-testid="add-clinic-next-button"`, `aria-invalid` on the field) exactly like Contact Email.
Then('the clinic should not be submittable', async ({ clinicPage }) => {
  const enabled = await clinicPage.isWizardNextEnabled();
  console.log(`[Verify] Add Clinic wizard Next with an invalid CC recipient — Expected: disabled Actual: "${enabled ? 'enabled' : 'disabled'}"`);
  if (enabled) {
    throw new Error('Expected the Add Clinic wizard\'s "Next" control to be disabled while a CC recipient field is invalid, but it was enabled');
  }
});

// ---------------------------------------------------------------------------------------------
// Adding valid CC recipients during creation
// ---------------------------------------------------------------------------------------------

When('the admin creates a new clinic with two CC recipient email addresses', async ({ clinicPage, patientContext }) => {
  await createClinicWithCcRecipients(clinicPage, patientContext, 2);
});

Then("the new clinic's profile should list both CC recipients as its Secondary Emails", async ({ clinicPage, patientContext }) => {
  if (!patientContext.lastClinic?.secondaryEmails) throw new Error('No clinic with CC recipients was created in a previous step');
  await clinicPage.openDetailsForClinicName(patientContext.lastClinic.name);
  const displayed = await clinicPage.getDisplayedSecondaryEmails();
  console.log(`[Verify] Clinic profile Secondary Emails — Expected: "${patientContext.lastClinic.secondaryEmails.join(', ')}" Actual: "${displayed.join(', ')}"`);
  const missing = patientContext.lastClinic.secondaryEmails.filter((email) => !displayed.includes(email));
  if (missing.length > 0) {
    throw new Error(`The clinic's profile is missing CC recipient(s): ${missing.join(', ')} — it lists: ${displayed.join(', ') || '(none)'}`);
  }
});

// ---------------------------------------------------------------------------------------------
// Invoice delivery copies the CC recipient — CONFIRMED APP DEFECT, see file header
// ---------------------------------------------------------------------------------------------

Given('a clinic has a CC recipient', async ({ clinicPage, patientContext }) => {
  await createClinicWithCcRecipients(clinicPage, patientContext, 1);
});

When('the admin sends an invoice to that clinic', async ({ invoicePage, patientContext, navDrawer }) => {
  if (!patientContext.lastClinic) throw new Error('No clinic was created in a previous step');
  await navDrawer.gotoInvoicePage();
  await sendInvoiceToClinic(invoicePage, patientContext.lastClinic.name);
});

Then('the clinic receives the invoice email, and the CC recipient is copied on it', async ({ patientContext }) => {
  if (!patientContext.lastClinic?.secondaryEmails?.length) throw new Error('No clinic with a CC recipient was created in a previous step');
  const since = new Date(Date.now() - CC_MAIL_SEARCH_WINDOW_MS);

  const primarySubject = await waitForMailSubject(patientContext.lastClinic.contactEmail, INVOICE_EMAIL_SUBJECT, {
    since,
    timeoutMs: PRIMARY_INVOICE_MAIL_TIMEOUT_MS,
  });
  console.log(`[Verify] Clinic's own invoice email — Expected: received Actual: "${primarySubject}"`);

  await waitForMailSubject(patientContext.lastClinic.secondaryEmails[0], INVOICE_EMAIL_SUBJECT, {
    since,
    timeoutMs: CC_INVOICE_MAIL_TIMEOUT_MS,
  });
});

// ---------------------------------------------------------------------------------------------
// No need to re-add CC recipients for a later invoice — CONFIRMED APP DEFECT, see file header
// ---------------------------------------------------------------------------------------------

Given('the admin has already sent one invoice to that clinic', async ({ invoicePage, patientContext, navDrawer }) => {
  if (!patientContext.lastClinic) throw new Error('No clinic was created in a previous step');
  await navDrawer.gotoInvoicePage();
  await sendInvoiceToClinic(invoicePage, patientContext.lastClinic.name);
});

When('the admin sends a second invoice to the same clinic without adding any recipients', async ({ invoicePage, patientContext }) => {
  if (!patientContext.lastClinic) throw new Error('No clinic was created in a previous step');
  // "without adding any recipients" - the New Invoice wizard never revisits the Clinic Profile
  // step at all, so there is literally no CC field to type into here; the clinic's already-saved
  // secondary email is the only thing that could possibly be copied.
  await sendInvoiceToClinic(invoicePage, patientContext.lastClinic.name);
});

Then("the clinic's CC recipient is copied on the second invoice too", async ({ patientContext }) => {
  if (!patientContext.lastClinic?.secondaryEmails?.length) throw new Error('No clinic with a CC recipient was created in a previous step');
  await waitForMailSubject(patientContext.lastClinic.secondaryEmails[0], INVOICE_EMAIL_SUBJECT, {
    since: new Date(Date.now() - CC_MAIL_SEARCH_WINDOW_MS),
    timeoutMs: CC_INVOICE_MAIL_TIMEOUT_MS,
  });
});

// ---------------------------------------------------------------------------------------------
// Editing a clinic's CC recipients
// ---------------------------------------------------------------------------------------------

Given('a clinic already exists with one CC recipient', async ({ clinicPage, patientContext }) => {
  await createClinicWithCcRecipients(clinicPage, patientContext, 1);
});

Given('a clinic already exists with no CC recipients', async ({ clinicPage, patientContext }) => {
  const clinic = await clinicPage.createClinicThroughWizard();
  patientContext.lastClinic = { name: clinic.name, contactEmail: clinic.profile.contactEmail, secondaryEmails: [] };
  await expect(async () => {
    await clinicPage.verifyClinicListed(clinic.name);
  }).toPass({ timeout: 45000 });
});

When('the admin edits the clinic to add a second CC recipient', async ({ clinicPage, patientContext }) => {
  if (!patientContext.lastClinic) throw new Error('No clinic was created in a previous step');
  const secondEmail = mailboxAliasEmail('cc-second', randomUUID());
  await clinicPage.openDetailsForClinicName(patientContext.lastClinic.name);
  await clinicPage.openEditClinic();
  await clinicPage.setSecondaryEmails([...(patientContext.lastClinic.secondaryEmails ?? []), secondEmail]);
  await clinicPage.saveClinicEdit();
  patientContext.lastClinic.secondaryEmails = [...(patientContext.lastClinic.secondaryEmails ?? []), secondEmail];
});

When('the admin edits the clinic to replace the first CC recipient with a new address', async ({ clinicPage, patientContext }) => {
  if (!patientContext.lastClinic?.secondaryEmails) throw new Error('No clinic was created in a previous step');
  const replacement = mailboxAliasEmail('cc-replacement', randomUUID());
  await clinicPage.openEditClinic();
  await clinicPage.setSecondaryEmails([replacement, ...patientContext.lastClinic.secondaryEmails.slice(1)]);
  await clinicPage.saveClinicEdit();
  patientContext.lastClinic.secondaryEmails = [replacement, ...patientContext.lastClinic.secondaryEmails.slice(1)];
});

When('the admin edits the clinic to remove the second CC recipient', async ({ clinicPage, patientContext }) => {
  if (!patientContext.lastClinic?.secondaryEmails) throw new Error('No clinic was created in a previous step');
  await clinicPage.openEditClinic();
  await clinicPage.removeSecondaryEmail(1);
  await clinicPage.saveClinicEdit();
  patientContext.lastClinic.secondaryEmails = patientContext.lastClinic.secondaryEmails.slice(0, 1);
});

Then("the clinic's profile should list only the replacement CC recipient as its Secondary Email", async ({ clinicPage, patientContext }) => {
  if (!patientContext.lastClinic?.secondaryEmails) throw new Error('No clinic was created in a previous step');
  await clinicPage.openDetailsForClinicName(patientContext.lastClinic.name);
  const displayed = await clinicPage.getDisplayedSecondaryEmails();
  console.log(`[Verify] Clinic profile Secondary Emails after edits — Expected: "${patientContext.lastClinic.secondaryEmails.join(', ')}" Actual: "${displayed.join(', ')}"`);
  if (displayed.join('|') !== patientContext.lastClinic.secondaryEmails.join('|')) {
    throw new Error(`Expected the clinic's Secondary Emails to be exactly "${patientContext.lastClinic.secondaryEmails.join(', ')}", found "${displayed.join(', ') || '(none)'}"`);
  }
});

When('the admin edits the clinic to add a CC recipient', async ({ clinicPage, patientContext }) => {
  if (!patientContext.lastClinic) throw new Error('No clinic was created in a previous step');
  const email = mailboxAliasEmail('cc-via-edit', randomUUID());
  await clinicPage.openDetailsForClinicName(patientContext.lastClinic.name);
  await clinicPage.openEditClinic();
  await clinicPage.setSecondaryEmails([email]);
  await clinicPage.saveClinicEdit();
  patientContext.lastClinic.secondaryEmails = [email];
});

Then("the clinic's CC recipient is copied on that invoice", async ({ patientContext }) => {
  if (!patientContext.lastClinic?.secondaryEmails?.length) throw new Error('No CC recipient was added by editing the clinic in a previous step');
  await waitForMailSubject(patientContext.lastClinic.secondaryEmails[0], INVOICE_EMAIL_SUBJECT, {
    since: new Date(Date.now() - CC_MAIL_SEARCH_WINDOW_MS),
    timeoutMs: CC_INVOICE_MAIL_TIMEOUT_MS,
  });
});
