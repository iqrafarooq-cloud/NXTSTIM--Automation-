import { expect } from '@playwright/test';
import { createBdd } from 'playwright-bdd';
import { test } from '../fixtures/merge';
import {
  UsersPage,
  UserFilterDimension,
  UserRow,
  UserSearchField,
  UserSortOption,
  UserStatusTab,
} from '../pages/UsersPage';
import type { UserData } from '../utils/createUniqueUser';
import type { RoleDetails } from '../utils/createUniqueRole';
import { LoginPage } from '../pages/LoginPage';
import { provisionThrowawayMfaAccount } from '../utils/throwawayMfaAccount';

const { Given, When, Then } = createBdd(test);

// Ephemeral, single-scenario handoff between a When-step and its Then-step
// (mirrors steps/Clinic.ts's `lastSearchReference` pattern) — each is always
// overwritten before being read within the same scenario, so leftover values
// from an earlier, unrelated scenario in the same worker are never consulted.
let lastSearch: { field: UserSearchField; term: string } | null = null;
let referenceUser: UserRow | null = null;
let unfilteredUserCount: number | null = null;
let sortedIdsByOption: Partial<Record<string, string[]>> = {};
let filterReference: Partial<Record<UserFilterDimension, { value: string; expectedIds: string[] }>> = {};
let filterOptionTerm: Partial<Record<UserFilterDimension, string>> = {};
let disjointRoles: { first: string; second: string; firstIds: string[]; secondIds: string[] } | null = null;
let roleClinicOverlap: { role: string; clinic: string; sharedIds: string[] } | null = null;
let notedRoleOptions: string[] = [];
let lastWizardUser: UserData | null = null;
let lastToast = '';
let existingEmail = '';
let inlineRole: RoleDetails | null = null;

/** The grid value a search term should be derived from, for the given field. */
function searchTermFor(usersPage: UsersPage, field: UserSearchField, row: UserRow): string {
  const raw = (row[usersPage.fieldKey(field)] ?? '').trim();
  // Onboarding Date is matched as a substring of a whole MM-DD-YYYY rendering,
  // so it must be searched intact — the longest-token trick every other field
  // uses would reduce "07-25-2026" to itself but would break the moment the
  // app renders the date with a space in it.
  return field === 'Onboarding Date' ? raw : UsersPage.searchToken(raw);
}

Given('that the admin is logged in and navigated to the Users Page', async ({ loginPage, navDrawer, usersPage }) => {
  // Clear the handoff variables above. Playwright runs a worker's scenarios
  // sequentially in ONE process, so anything an earlier scenario left behind is
  // still readable here — and a stale `filterReference.Roles` in particular
  // would make the "Associated Clinic" row of the filter outline compare
  // against the ids the PREVIOUS row harvested.
  lastSearch = null;
  referenceUser = null;
  unfilteredUserCount = null;
  sortedIdsByOption = {};
  filterReference = {};
  filterOptionTerm = {};
  disjointRoles = null;
  roleClinicOverlap = null;
  notedRoleOptions = [];
  lastWizardUser = null;
  lastToast = '';
  existingEmail = '';
  inlineRole = null;

  await loginPage.goToLoginPage();
  await loginPage.login();
  await navDrawer.gotoUsersPage();
  await usersPage.waitForLoaded();
  await usersPage.resetListState();
});

// ---------------------------------------------------------------------------
// List UI elements / sub-tabs
// ---------------------------------------------------------------------------

Then('the Add New User button should be visible', async ({ usersPage }) => {
  const visible = await usersPage.isAddNewUserButtonVisible();
  console.log(`[Verify] Add New User button — Expected: visible Actual: "${visible}"`);
  if (!visible) throw new Error('Expected the Add New User button to be visible');
});

Then('the user search, Filters, Sort By and Export CSV controls should be visible', async ({ usersPage }) => {
  const visible = await usersPage.areToolbarControlsVisible();
  console.log(`[Verify] Users toolbar controls — Expected: visible Actual: "${visible}"`);
  if (!visible) throw new Error('Expected the search/Search By/Filters/Sort By/Export CSV controls to be visible');
});

Then('the users grid should be displayed', async ({ usersPage }) => {
  const rowCount = await usersPage.waitForGridContent();
  console.log(`[Verify] Users grid — Expected: at least 1 row Actual: "${rowCount}"`);
  if (rowCount === 0) throw new Error('Expected the users grid to display at least one row');
});

Then('the total user count should be visible', async ({ usersPage }) => {
  const count = await usersPage.getTotalCount();
  console.log(`[Verify] Total user count — Expected: a number Actual: "${count}"`);
  if (count === null) throw new Error('Expected the total user count to be visible');
});

Then('the Export CSV control should be enabled', async ({ usersPage }) => {
  const visible = await usersPage.isExportVisible();
  const enabled = await usersPage.isExportEnabled();
  console.log(`[Verify] Export CSV control — Expected: visible and enabled Actual: visible "${visible}", enabled "${enabled}"`);
  if (!visible || !enabled) throw new Error('Expected the Export CSV control to be visible and enabled');
});

Then('the users list should offer the Active, Pending, Suspended and Inactive sub-tabs', async ({ usersPage }) => {
  const names = await usersPage.tabNames();
  const missing = UsersPage.STATUS_TABS.filter((tab) => !names.some((name) => name.trim() === tab));
  console.log(`[Verify] Users sub-tabs — Expected: "${UsersPage.STATUS_TABS.join(', ')}" Actual: "${names.join(', ')}"`);
  if (missing.length) throw new Error(`The users list is missing sub-tab(s): ${missing.join(', ')}`);
});

When('the admin opens the {string} users sub-tab', async ({ usersPage }, tab: string) => {
  await usersPage.openTab(tab as UserStatusTab);
});

Then('the {string} users sub-tab should be selected', async ({ usersPage }, tab: string) => {
  const selected = await usersPage.getSelectedTab();
  console.log(`[Verify] Selected users sub-tab — Expected: "${tab}" Actual: "${selected}"`);
  if (selected !== tab) throw new Error(`Expected the "${tab}" sub-tab to be selected, found "${selected}"`);
});

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

Then('the selected Search By field should be {string}', async ({ usersPage }, field: string) => {
  const selected = await usersPage.getSelectedSearchField();
  console.log(`[Verify] Selected Search By field — Expected: "${field}" Actual: "${selected}"`);
  if (selected !== field) throw new Error(`Expected the Search By field to be "${field}", found "${selected}"`);
});

Then('the user search box placeholder should be {string}', async ({ usersPage }, placeholder: string) => {
  const actual = await usersPage.searchPlaceholder();
  console.log(`[Verify] Search box placeholder — Expected: "${placeholder}" Actual: "${actual}"`);
  if (actual !== placeholder) throw new Error(`Expected the placeholder to be "${placeholder}", found "${actual}"`);
});

When('the admin opens the Search By dropdown', async ({ usersPage }) => {
  await usersPage.openSearchFieldMenu();
});

Then('the Search By dropdown should offer every searchable field', async ({ usersPage }) => {
  const options = await usersPage.searchFieldOptions();
  const missing = UsersPage.SEARCH_FIELDS.filter((field) => !options.includes(field));
  console.log(`[Verify] Search By options — Expected: "${UsersPage.SEARCH_FIELDS.join(', ')}" Actual: "${options.join(', ')}"`);
  if (missing.length) throw new Error(`The Search By dropdown is missing: ${missing.join(', ')}`);
});

Then('every Search By field should re-label the search box', async ({ usersPage }) => {
  await usersPage.verifySearchFieldsRelabelSearchBox();
});

When('the admin selects {string} as the Search By field', async ({ usersPage }, field: string) => {
  await usersPage.selectSearchField(field as UserSearchField);
});

When('the admin searches the {string} field for a value taken from the grid', async ({ usersPage }, field: string) => {
  const typedField = field as UserSearchField;
  const row = await usersPage.pickReferenceUser(typedField);
  if (!row) throw new Error(`No user with a non-empty "${field}" value found to search for`);
  referenceUser = row;
  const term = searchTermFor(usersPage, typedField, row);
  if (!term) throw new Error(`The reference user's "${field}" value is empty, so there is nothing to search for`);
  lastSearch = { field: typedField, term };
  await usersPage.searchInField(typedField, term);
});

When('the admin searches the {string} field for {string}', async ({ usersPage }, field: string, term: string) => {
  const typedField = field as UserSearchField;
  lastSearch = { field: typedField, term };
  await usersPage.searchInField(typedField, term);
});

When('the admin searches the {string} field for a reference user\'s value in UPPERCASE', async ({ usersPage }, field: string) => {
  const typedField = field as UserSearchField;
  const row = await usersPage.pickReferenceUser(typedField);
  if (!row) throw new Error(`No user with a non-empty "${field}" value found to search for`);
  referenceUser = row;
  const term = searchTermFor(usersPage, typedField, row).toUpperCase();
  lastSearch = { field: typedField, term };
  await usersPage.searchInField(typedField, term);
});

When('the admin searches the {string} field for a partial fragment of that user\'s value', async ({ usersPage }, field: string) => {
  if (!referenceUser) throw new Error('No reference user was noted in a previous step');
  const typedField = field as UserSearchField;
  const value = (referenceUser[usersPage.fieldKey(typedField)] ?? '').trim();
  if (!value) throw new Error(`The reference user has no "${field}" value to take a fragment from`);
  const term = value.slice(0, Math.max(3, Math.ceil(value.length / 2)));
  lastSearch = { field: typedField, term };
  await usersPage.searchInField(typedField, term);
});

When('the admin searches the {string} field for that user\'s value padded with spaces', async ({ usersPage }, field: string) => {
  if (!referenceUser) throw new Error('No reference user was noted in a previous step');
  const typedField = field as UserSearchField;
  const value = (referenceUser[usersPage.fieldKey(typedField)] ?? '').trim();
  if (!value) throw new Error(`The reference user has no "${field}" value to pad`);
  lastSearch = { field: typedField, term: value };
  await usersPage.searchInField(typedField, `   ${value}   `);
});

When('the admin searches the {string} field using a reference user\'s {string} value', async ({ usersPage }, searchField: string, sourceField: string) => {
  // A prior step in the same scenario may have left the grid in its empty
  // state, so clear first — otherwise pickReferenceUser() scans zero rows.
  await usersPage.clearSearch();
  const typedSource = sourceField as UserSearchField;
  const row = await usersPage.pickReferenceUser(typedSource);
  if (!row) throw new Error(`No user with a non-empty "${sourceField}" value found`);
  referenceUser = row;
  const term = searchTermFor(usersPage, typedSource, row);
  lastSearch = { field: searchField as UserSearchField, term };
  await usersPage.searchInField(searchField as UserSearchField, term);
});

When('the admin searches the {string} field for a 300 character term', async ({ usersPage }, field: string) => {
  const typedField = field as UserSearchField;
  const term = 'a'.repeat(300);
  lastSearch = { field: typedField, term };
  await usersPage.searchInField(typedField, term);
});

When('the admin clears the user search', async ({ usersPage }) => {
  await usersPage.clearSearch();
  lastSearch = null;
});

Then('the source user should be listed', async ({ usersPage }) => {
  if (!referenceUser) throw new Error('No reference user was noted in a previous step');
  await expect(async () => {
    await usersPage.verifyUserInResults(referenceUser!.id);
  }).toPass({ timeout: 10000 });
});

Then('every listed user\'s {string} value should contain the searched term', async ({ usersPage }, field: string) => {
  if (!lastSearch) throw new Error('No search was performed in a previous step');
  await expect(async () => {
    await usersPage.verifyEveryRowMatches(field as UserSearchField, lastSearch!.term);
  }).toPass({ timeout: 15000 });
});

Then('the users grid should show the empty state', async ({ usersPage }) => {
  await usersPage.verifyGridEmptyState();
});

Then('the users grid should show {string}', async ({ usersPage }, message: string) => {
  // Exact match, not a substring/includes check - the whole point of asserting the literal copy
  // is that it's compared exactly, not merely found somewhere in the overlay's text.
  await usersPage.verifyGridEmptyState(message);
});

Then('the user search box should still hold the searched term', async ({ usersPage }) => {
  if (!lastSearch) throw new Error('No search was performed in a previous step');
  const actual = await usersPage.getSearchText();
  console.log(`[Verify] Search box text retained — Expected: "${lastSearch.term}" Actual: "${actual}"`);
  if (actual.trim() !== lastSearch.term.trim()) {
    throw new Error(`Expected the search box to still hold "${lastSearch.term}", found "${actual}"`);
  }
});

Given('the admin notes the unfiltered user count', async ({ usersPage }) => {
  unfilteredUserCount = await usersPage.getTotalCount();
  console.log(`[Verify] Unfiltered user count baseline — Actual: "${unfilteredUserCount}"`);
  if (unfilteredUserCount === null) throw new Error('Could not read the unfiltered user count');
});

Then('the total user count should be {int}', async ({ usersPage }, expected: number) => {
  await expect(async () => {
    const actual = await usersPage.getTotalCount();
    console.log(`[Verify] Total user count — Expected: "${expected}" Actual: "${actual}"`);
    if ((actual ?? 0) !== expected) {
      throw new Error(`Expected the total user count to be ${expected}, found ${actual}`);
    }
  }).toPass({ timeout: 10000 });
});

Then('the total user count should equal the number of listed users', async ({ usersPage }) => {
  await expect(async () => {
    await usersPage.verifyTotalMatchesListedUsers();
  }).toPass({ timeout: 15000 });
});

Then('the total user count should equal the unfiltered user count', async ({ usersPage }) => {
  if (unfilteredUserCount === null) throw new Error('No unfiltered user count was noted in a previous step');
  // Asserts AT LEAST the baseline rather than exactly it: the suite runs
  // fullyParallel against a shared live app and this feature's own wizard
  // scenarios create users, so the unfiltered total can only have grown
  // between the baseline read and here. What this check exists to catch is the
  // count staying at the NARROWED value, which is always below the baseline.
  await expect(async () => {
    const actual = await usersPage.getTotalCount();
    console.log(`[Verify] Total user count restored — Expected: at least "${unfilteredUserCount}" Actual: "${actual}"`);
    if (actual === null || actual < unfilteredUserCount!) {
      throw new Error(`Expected the total user count to be back to at least ${unfilteredUserCount}, found ${actual}`);
    }
  }).toPass({ timeout: 10000 });
});

Then('no application error should be shown', async ({ page }) => {
  const text = (await page.locator('body').innerText().catch(() => '')) || '';
  const match = text.match(/something went wrong|unexpected error|internal server error|application error|failed to fetch/i);
  console.log(`[Verify] Application error banner — Expected: none Actual: "${match ? match[0] : 'none'}"`);
  if (match) throw new Error(`An application error is shown: "${match[0]}"`);
});

// ---------------------------------------------------------------------------
// Sort
// ---------------------------------------------------------------------------

When('the admin opens the Users Sort By menu', async ({ usersPage }) => {
  await usersPage.openSortMenu();
});

// Package P4 (every sorting option, both directions) - now checks for a spurious EXTRA option
// too, not just a missing one (UsersPage.SORT_OPTIONS already matches
// utils/gridContracts.data.ts's GRID_CONTRACTS.users.sortOptions verbatim, confirmed live
// 2026-09-05 - the "missing" half alone could never have caught an unexpected fifth option).
Then('the Sort By menu should offer every user sort option', async ({ usersPage }) => {
  const options = (await usersPage.sortOptions()).map((option) => option.label);
  const missing = UsersPage.SORT_OPTIONS.filter((option) => !options.includes(option));
  const extra = options.filter((option) => !UsersPage.SORT_OPTIONS.includes(option as UserSortOption));
  console.log(`[Verify] Sort By options — Expected: "${UsersPage.SORT_OPTIONS.join(', ')}" Actual: "${options.join(', ')}"`);
  if (missing.length || extra.length) {
    throw new Error(
      `The Sort By menu does not match exactly - Expected: "${UsersPage.SORT_OPTIONS.join(', ')}" Actual: "${options.join(', ')}"` +
        (missing.length ? ` | missing: ${missing.join(', ')}` : '') +
        (extra.length ? ` | extra: ${extra.join(', ')}` : '')
    );
  }
});

Then('exactly one Sort By option should be selected', async ({ usersPage }) => {
  const selected = (await usersPage.sortOptions()).filter((option) => option.selected);
  console.log(`[Verify] Selected Sort By options — Expected: exactly 1 Actual: "${selected.map((option) => option.label).join(', ')}"`);
  if (selected.length !== 1) throw new Error(`Expected exactly one Sort By option to be selected, found ${selected.length}`);
});

Then('{string} should be the default selected user sort', async ({ usersPage }, expected: string) => {
  const selected = await usersPage.getSelectedSort();
  console.log(`[Verify] Default user sort — Expected: "${expected}" Actual: "${selected}"`);
  if (selected !== expected) throw new Error(`Expected the default sort to be "${expected}", found "${selected}"`);
});

When('the admin sorts the users by {string}', async ({ usersPage }, option: string) => {
  await usersPage.sortBy(option as UserSortOption);
  sortedIdsByOption[option] = await usersPage.collectSortedIds();
});

Then('the selected Sort By option should be {string}', async ({ usersPage }, expected: string) => {
  const selected = await usersPage.getSelectedSort();
  console.log(`[Verify] Selected Sort By option — Expected: "${expected}" Actual: "${selected}"`);
  if (selected !== expected) throw new Error(`Expected the selected sort to be "${expected}", found "${selected}"`);
});

Then('the users should be ordered by {string}', async ({ usersPage }, option: string) => {
  await expect(async () => {
    await usersPage.verifyUsersOrderedBy(option as UserSortOption);
  }).toPass({ timeout: 20000 });
});

Then('the descending user order should be the exact reverse of the ascending order', async () => {
  const ascending = sortedIdsByOption['ID: Asc'];
  const descending = sortedIdsByOption['ID: Desc'];
  if (!ascending || !descending) {
    throw new Error('Both the ascending and descending sorts must run in this scenario before comparing order');
  }
  // The captures are two-page SAMPLES from opposite ends of the sorted list
  // (see UsersPage.collectSortedIds), so first assert each sample is itself
  // ordered - in-memory, free - and then relate the two. Overlapping samples
  // (the whole list fits within them): the shared ids' relative order must
  // reverse exactly, intersection-only so a sibling scenario's insert can't
  // fail a correct sort. Disjoint samples (the list is longer than two
  // pages): the ascending sample holds the SMALLEST ids and the descending
  // sample the LARGEST, so every ascending-sample id must be strictly smaller
  // than every descending-sample id - and a concurrent insert only ever adds
  // a higher id, so the invariant survives it.
  const ascendingIds = ascending.map(Number);
  const descendingIds = descending.map(Number);
  const assertOrdered = (ids: number[], shouldAscend: boolean, label: string) => {
    for (let i = 1; i < ids.length; i += 1) {
      const outOfOrder = shouldAscend ? ids[i] < ids[i - 1] : ids[i] > ids[i - 1];
      if (outOfOrder) {
        throw new Error(`The ${label} sample is not itself ordered - ${ids[i - 1]} appears before ${ids[i]}`);
      }
    }
  };
  assertOrdered(ascendingIds, true, 'ascending');
  assertOrdered(descendingIds, false, 'descending');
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
  const maxAscending = Math.max(...ascendingIds);
  const minDescending = Math.min(...descendingIds);
  console.log(
    `[Verify] Descending order reverses ascending (opposite-end samples) - Expected: max of ascending sample < min of descending sample Actual: "${maxAscending}" vs "${minDescending}"`
  );
  expect(maxAscending).toBeLessThan(minDescending);
});

// ---------------------------------------------------------------------------
// Filters
// ---------------------------------------------------------------------------

When('the admin opens the Users Filters panel', async ({ usersPage }) => {
  await usersPage.openFilters();
});

Then('the Filters panel should offer the Roles and Associated Clinic dimensions', async ({ usersPage }) => {
  const tabs = await usersPage.filterTabNames();
  const missing = UsersPage.FILTER_TABS.filter((tab) => !tabs.some((name) => name.trim() === tab));
  await usersPage.closeFilters();
  console.log(`[Verify] Filters panel dimensions — Expected: "${UsersPage.FILTER_TABS.join(', ')}" Actual: "${tabs.join(', ')}"`);
  if (missing.length) throw new Error(`The Filters panel is missing dimension(s): ${missing.join(', ')}`);
});

When('the admin filters the users by a {string} value that has users', async ({ usersPage }, dimension: string) => {
  const typedDimension = dimension as UserFilterDimension;
  const populated = await usersPage.findPopulatedFilterValue(typedDimension);
  if (!populated) throw new Error(`No "${dimension}" value with users found to filter by on this sub-tab`);
  filterReference[typedDimension] = populated;
  await usersPage.applyFilter(typedDimension, populated.value);
});

Then('every listed user should carry the filtered {string}', async ({ usersPage }, dimension: string) => {
  const typedDimension = dimension as UserFilterDimension;
  const reference = filterReference[typedDimension];
  if (!reference) throw new Error(`No "${dimension}" filter value was recorded in a previous step`);
  await expect(async () => {
    await usersPage.verifyRowsCarryFilterValue(typedDimension, reference.value);
  }).toPass({ timeout: 15000 });
});

Then('the filtered result should hold exactly the users the grid showed for that value', async ({ usersPage }) => {
  const reference = filterReference.Roles ?? filterReference['Associated Clinic'];
  if (!reference) throw new Error('No filter value was recorded in a previous step');
  await usersPage.verifyFilteredIds(reference.expectedIds, `Filtered result for "${reference.value}"`);
});

Then('at least one user row should be listed', async ({ usersPage }) => {
  const count = await usersPage.waitForGridContent();
  console.log(`[Verify] User row count — Expected: at least 1 Actual: "${count}"`);
  if (count === 0) throw new Error('Expected at least one user row to be listed');
});

When('the admin filters the users by two Roles that no single user shares', async ({ usersPage }) => {
  const pair = await usersPage.findDisjointFilterPair('Roles');
  if (!pair) throw new Error('Could not find two Roles on this sub-tab that no single user holds together');
  disjointRoles = pair;
  await usersPage.applyFilter('Roles', [pair.first, pair.second]);
});

Then('the result should be the union of the two Role results', async ({ usersPage }) => {
  if (!disjointRoles) throw new Error('No disjoint Role pair was recorded in a previous step');
  const expected = [...new Set([...disjointRoles.firstIds, ...disjointRoles.secondIds])];
  await usersPage.verifyFilteredIds(expected, `Union of Roles "${disjointRoles.first}" and "${disjointRoles.second}"`);
});

Then('every listed user should carry one of the two filtered Roles', async ({ usersPage }) => {
  if (!disjointRoles) throw new Error('No disjoint Role pair was recorded in a previous step');
  await expect(async () => {
    await usersPage.verifyRowsCarryAnyFilterValue('Roles', [disjointRoles!.first, disjointRoles!.second]);
  }).toPass({ timeout: 15000 });
});

When('the admin filters the users by a Role and an Associated Clinic that share users', async ({ usersPage }) => {
  const overlap = await usersPage.findIntersectingRoleAndClinic();
  if (!overlap) throw new Error('Could not find a Role and an Associated Clinic that at least one user holds together');
  roleClinicOverlap = { role: overlap.role, clinic: overlap.clinic, sharedIds: overlap.sharedIds };
  await usersPage.applyFilterValues({ Roles: [overlap.role], 'Associated Clinic': [overlap.clinic] });
});

Then('the result should be the intersection of the Role and Clinic results', async ({ usersPage }) => {
  if (!roleClinicOverlap) throw new Error('No intersecting Role/Clinic pair was recorded in a previous step');
  await usersPage.verifyFilteredIds(
    roleClinicOverlap.sharedIds,
    `Intersection of Role "${roleClinicOverlap.role}" and Clinic "${roleClinicOverlap.clinic}"`
  );
});

Then('every listed user should carry both the filtered Role and Clinic', async ({ usersPage }) => {
  if (!roleClinicOverlap) throw new Error('No intersecting Role/Clinic pair was recorded in a previous step');
  await expect(async () => {
    await usersPage.verifyRowsCarryRoleAndClinic(roleClinicOverlap!.role, roleClinicOverlap!.clinic);
  }).toPass({ timeout: 15000 });
});

Then('the Filters control should show a badge of {int}', async ({ usersPage }, expected: number) => {
  await expect(async () => {
    const badge = await usersPage.appliedFilterBadge();
    console.log(`[Verify] Filters badge — Expected: "${expected}" Actual: "${badge}"`);
    if (badge !== expected) throw new Error(`Expected the Filters badge to read ${expected}, found ${badge}`);
  }).toPass({ timeout: 8000 });
});

Then('a Clear All control should be available', async ({ usersPage }) => {
  const available = await usersPage.hasClearAll();
  console.log(`[Verify] Clear All control — Expected: available Actual: "${available}"`);
  if (!available) throw new Error('Expected a "Clear All" control to be available while filters are applied');
});

When('the admin clears all applied user filters', async ({ usersPage }) => {
  await usersPage.clearAllFilters();
});

Then('no user filter should remain applied', async ({ usersPage }) => {
  const badge = await usersPage.appliedFilterBadge();
  const clearAll = await usersPage.hasClearAll();
  console.log(`[Verify] Applied filters cleared — Expected: no badge and no Clear All Actual: badge "${badge}", Clear All "${clearAll}"`);
  if (badge !== null || clearAll) {
    throw new Error(`Filters are still applied after Clear All (badge: ${badge}, Clear All visible: ${clearAll})`);
  }
});

When('the admin filters the users by a Role and an Associated Clinic that share no users', async ({ usersPage }) => {
  const pair = await usersPage.findNonIntersectingRoleAndClinic();
  if (pair) {
    await usersPage.applyFilterValues({ Roles: [pair.role], 'Associated Clinic': [pair.clinic] });
    return;
  }
  // Fallback: pair a populated Role with a clinic that matches nobody on this
  // sub-tab. Weaker input (the clinic alone would return nothing), but the
  // check still discriminates — a build that ORed the two dimensions would
  // return the Role's users instead of the empty state.
  const role = await usersPage.findPopulatedFilterValue('Roles');
  const clinic = await usersPage.findEmptyFilterValue('Associated Clinic');
  if (!role || !clinic) {
    throw new Error('Could not build a Role + Associated Clinic combination that no user on this sub-tab satisfies');
  }
  console.log(`[Verify] No genuinely disjoint Role/Clinic pair on this sub-tab — falling back to Role "${role.value}" + unmatched Clinic "${clinic}"`);
  await usersPage.applyFilterValues({ Roles: [role.value], 'Associated Clinic': [clinic] });
});

When('the admin opens the {string} users filter', async ({ usersPage }, dimension: string) => {
  await usersPage.openFilterTab(dimension as UserFilterDimension);
});

When('the admin searches the {string} users filter for a partial term', async ({ usersPage }, dimension: string) => {
  const options = await usersPage.listedFilterOptions();
  const source = options.find((option) => option.length >= 4) ?? options[0];
  if (!source) throw new Error(`No "${dimension}" filter options available to derive a partial search term from`);
  const term = source.slice(0, Math.max(3, Math.ceil(source.length / 2)));
  filterOptionTerm[dimension as UserFilterDimension] = term;
  await usersPage.searchFilterOptions(term);
});

Then('only {string} user filter options containing the searched term should be listed', async ({ usersPage }, dimension: string) => {
  const term = filterOptionTerm[dimension as UserFilterDimension];
  if (!term) throw new Error(`No "${dimension}" filter search term was recorded in a previous step`);
  const options = await usersPage.listedFilterOptions();
  const mismatched = options.filter((option) => !option.toLowerCase().includes(term.toLowerCase()));
  console.log(`[Verify] ${dimension} filter options for "${term}" — Expected: all contain the term Actual: "${options.join(', ')}"`);
  if (options.length === 0) throw new Error(`No "${dimension}" options listed after searching for "${term}"`);
  if (mismatched.length) throw new Error(`"${dimension}" option(s) not containing "${term}" are listed: ${mismatched.join(', ')}`);
});

When('the admin searches the {string} users filter for {string}', async ({ usersPage }, _dimension: string, term: string) => {
  await usersPage.searchFilterOptions(term);
});

Then('the {string} users filter should show {string}', async ({ usersPage }, dimension: string, message: string) => {
  const visible = await usersPage.isNoSearchResultsVisible();
  await usersPage.closeFilters();
  console.log(`[Verify] ${dimension} filter message — Expected: "${message}" Actual visible: "${visible}"`);
  if (!visible) throw new Error(`Expected the "${dimension}" filter panel to show "${message}"`);
});

// ---------------------------------------------------------------------------
// Export CSV
// ---------------------------------------------------------------------------

When('the admin narrows the users list by {string}', async ({ usersPage }, scope: string) => {
  switch (scope) {
    case 'all displayed':
      break;
    case 'a search': {
      const row = await usersPage.pickReferenceUser('Email');
      if (!row) throw new Error('No user available to search for');
      referenceUser = row;
      await usersPage.searchInField('Email', searchTermFor(usersPage, 'Email', row));
      break;
    }
    case 'a Role filter': {
      const populated = await usersPage.findPopulatedFilterValue('Roles');
      if (!populated) throw new Error('No Role value with users found to filter by');
      filterReference.Roles = populated;
      await usersPage.applyFilter('Roles', populated.value);
      break;
    }
    case 'an Associated Clinic filter': {
      const populated = await usersPage.findPopulatedFilterValue('Associated Clinic');
      if (!populated) throw new Error('No Associated Clinic value with users found to filter by');
      filterReference['Associated Clinic'] = populated;
      await usersPage.applyFilter('Associated Clinic', populated.value);
      break;
    }
    case 'a search and a filter': {
      const populated = await usersPage.findPopulatedFilterValue('Roles');
      if (!populated) throw new Error('No Role value with users found to filter by');
      filterReference.Roles = populated;
      await usersPage.applyFilter('Roles', populated.value);
      const row = await usersPage.pickReferenceUser('Email');
      if (!row) throw new Error('No user available to search for after filtering');
      referenceUser = row;
      await usersPage.searchInField('Email', searchTermFor(usersPage, 'Email', row));
      break;
    }
    default:
      throw new Error(`Unknown export scope "${scope}"`);
  }
});

When('the admin exports the users list as CSV', async ({ usersPage, patientContext }) => {
  patientContext.lastExportedCsv = await usersPage.exportCsvAndRead();
});

Then('the exported user CSV columns should match the grid columns', async ({ usersPage, patientContext }) => {
  if (!patientContext.lastExportedCsv) throw new Error('No CSV was exported in a previous step');
  await usersPage.verifyExportColumns(patientContext.lastExportedCsv.columns);
  await usersPage.verifyExportColumnsMatchGrid(patientContext.lastExportedCsv.columns);
});

Then('the CSV record count should equal the displayed user count', async ({ usersPage, patientContext }) => {
  if (!patientContext.lastExportedCsv) throw new Error('No CSV was exported in a previous step');
  const displayed = await usersPage.getTotalCount();
  const recordCount = patientContext.lastExportedCsv.records.length;
  console.log(`[Verify] CSV record count — Expected: "${displayed}" Actual: "${recordCount}"`);
  if (recordCount !== displayed) {
    throw new Error(`CSV record count (${recordCount}) does not equal the displayed user count (${displayed})`);
  }
});

Then('the CSV should hold exactly the users the grid is showing', async ({ usersPage, patientContext }) => {
  if (!patientContext.lastExportedCsv) throw new Error('No CSV was exported in a previous step');
  await usersPage.verifyExportHoldsGridUsers(patientContext.lastExportedCsv.records);
});

Then('every CSV record should match the grid row with the same User ID', async ({ usersPage, patientContext }) => {
  if (!patientContext.lastExportedCsv) throw new Error('No CSV was exported in a previous step');
  await usersPage.verifyExportRecordsMatchGrid(patientContext.lastExportedCsv.records);
});

Then('the exported user CSV User ID column should be in ascending order', async ({ usersPage, patientContext }) => {
  if (!patientContext.lastExportedCsv) throw new Error('No CSV was exported in a previous step');
  await usersPage.verifyExportIdsAscending(patientContext.lastExportedCsv.records);
});

Then('the exported user CSV rows should be in the same order as the grid', async ({ usersPage, patientContext }) => {
  if (!patientContext.lastExportedCsv) throw new Error('No CSV was exported in a previous step');
  await usersPage.verifyExportOrderMatchesGrid(patientContext.lastExportedCsv.records);
});

// ---------------------------------------------------------------------------
// Add New User wizard
// ---------------------------------------------------------------------------

Given('the Add New User modal is open', async ({ usersPage }) => {
  await usersPage.openAddUser();
});

When('the admin opens the Add New User modal', async ({ usersPage }) => {
  await usersPage.openAddUser();
});

When('the admin closes the Add New User modal', async ({ usersPage }) => {
  await usersPage.closeDialog().catch(async () => {
    await usersPage.clickBackdrop();
  });
});

Then('the Add New User modal should be closed', async ({ usersPage }) => {
  await expect(async () => {
    const open = await usersPage.isDialogOpen();
    console.log(`[Verify] Add New User modal — Expected: "false" Actual: "${open}"`);
    if (open) throw new Error('Expected the Add New User modal to be closed');
  }).toPass({ timeout: 10000 });
});

When('the admin adds a new {string} user through the Add New User wizard', async ({ usersPage, patientContext }, role: string) => {
  const created = await usersPage.createUser({ roles: role });
  lastToast = created.toast;
  lastWizardUser = created.user;
  patientContext.lastUser = { data: created.user, roles: [role], clinics: created.clinics };
});

Then('a success message should confirm the user was added', async () => {
  console.log(`[Verify] Add User toast — Expected: a success confirmation Actual: "${lastToast}"`);
  if (!/success|added|created/i.test(lastToast)) {
    throw new Error(`Expected a success message confirming the user was added, got "${lastToast}"`);
  }
});

Then('the new user should appear in the {string} users sub-tab', async ({ usersPage, patientContext }, tab: string) => {
  if (!patientContext.lastUser) throw new Error('No user was created in a previous step');
  await usersPage.openTab(tab as UserStatusTab);
  await expect(async () => {
    await usersPage.verifyUserOnTab(patientContext.lastUser!.data.email, tab as UserStatusTab);
    // 45s, not 20s: measured 2026-09-29, under 8 parallel reactivation
    // scenarios a user who HAD moved to Active took over 20s to be listed there.
  }).toPass({ timeout: 45000 });
});

Then('the new user should not appear in the {string} users sub-tab', async ({ usersPage, patientContext }, tab: string) => {
  if (!patientContext.lastUser) throw new Error('No user was created in a previous step');
  await usersPage.verifyUserAbsentOnTab(patientContext.lastUser.data.email, tab as UserStatusTab);
});

// ---------------------------------------------------------------------------
// Status-tab moves - a throwaway account that is ACTIVATED, then deactivated
//
// This needs its own account rather than reusing `lastUser`, and the reason is the app's own
// behaviour, not tidiness: a user invited through the wizard stays PENDING, and a Pending row's
// kebab offers "Resend Email" where an Active row offers "Mark as Inactive" - so the invited user
// cannot be deactivated through any UI path. Only an activated account can make this move.
//
// COST, stated plainly: one permanent account on the shared tenant per run of this scenario, plus
// about a minute of provisioning (create, read the activation mail over IMAP, set a password, log
// in to confirm). This app cannot delete a user, so that account is permanent. It is deliberately
// ONE scenario asserting both halves of the move in a single Then block rather than two scenarios
// asserting one half each, which would double the cost for no extra coverage.
// ---------------------------------------------------------------------------

Given('the admin has provisioned and activated a throwaway user', async ({ page, usersPage, patientContext }) => {
  const throwaway = await provisionThrowawayMfaAccount(page, {
    emailTag: 'tab',
    lastName: 'TabMove',
    // NURSE, not the helper's default of Executive Admin, and this is a measurement rather than a
    // preference. MEASURED LIVE 2026-09-05, same acting admin and same instant: an Executive
    // Admin target's Active row offers ["View Details"] alone, while a custom-role target's offers
    // ["View Details", "Mark as Inactive"]. "Mark as Inactive" is gated by the TARGET's role tier
    // (the rule CLAUDE.md's RBAC section already records), and Executive Admin is the one tier
    // that does not offer it - so the first version of this Given provisioned an account that
    // could never be deactivated and the scenario failed on a control the app was right to hide.
    roles: 'Nurse',
    purpose: 'The Users status-tab move scenario',
  });
  // Provisioning ends LOGGED IN AS THE THROWAWAY USER - its last act is a verifying login with the
  // new password. The scenario's own steps act as the admin, so the admin session has to be put
  // back before anything else runs, or every following step is executed by the wrong principal.
  await new LoginPage(page).login('Executive_Admin');
  await page.goto(`${process.env.BASE_URL}/users`, { waitUntil: 'domcontentloaded' });
  await usersPage.openTab('Active');
  const row = await usersPage.verifyUserOnTab(throwaway.account.email, 'Active');
  patientContext.lastThrowawayUser = {
    email: throwaway.account.email,
    password: throwaway.account.password,
    userId: row.id,
  };
});

When('the admin marks the throwaway user inactive', async ({ usersPage, patientContext }) => {
  const user = patientContext.lastThrowawayUser;
  if (!user) throw new Error('No throwaway user was provisioned in a previous step');
  await usersPage.openTab('Active');
  await usersPage.searchInField('Email', user.email);
  const marked = await usersPage.markUserInactive(user.userId);
  if (!marked) {
    // Report what the row DID offer. A bare "the action was not offered" cannot distinguish a
    // missing control from one that is deliberately withheld for this target's role tier, and it
    // cost three runs (and three permanent accounts) to tell those apart the first time.
    const offered = await usersPage.getRowMenuItems(user.userId).catch(() => ['(could not read the menu)']);
    throw new Error(
      `The "Mark as Inactive" action was not offered for "${user.email}" (id ${user.userId}) on the Active tab - ` +
        `that row's menu offers: ${offered.join(', ')}. This item is gated by the TARGET's role tier; ` +
        `an Executive Admin target never offers it.`
    );
  }
});

Then('the throwaway user should not appear in the {string} users sub-tab', async ({ usersPage, patientContext }, tab: string) => {
  const user = patientContext.lastThrowawayUser;
  if (!user) throw new Error('No throwaway user was provisioned in a previous step');
  await expect(async () => {
    await usersPage.verifyUserAbsentOnTab(user.email, tab as UserStatusTab);
  }).toPass({ timeout: 20000 });
});

Then('the throwaway user should appear in the {string} users sub-tab', async ({ usersPage, patientContext }, tab: string) => {
  const user = patientContext.lastThrowawayUser;
  if (!user) throw new Error('No throwaway user was provisioned in a previous step');
  await usersPage.openTab(tab as UserStatusTab);
  await expect(async () => {
    await usersPage.verifyUserOnTab(user.email, tab as UserStatusTab);
  }).toPass({ timeout: 20000 });
});

Then('the new user should have the role {string}', async ({ usersPage, patientContext }, role: string) => {
  if (!patientContext.lastUser) throw new Error('No user was created in a previous step');
  await expect(async () => {
    await usersPage.verifyUserRole(patientContext.lastUser!.data.email, role);
  }).toPass({ timeout: 15000 });
});

Then('the new user\'s Associated Clinic column should show the selected clinics', async ({ usersPage, patientContext }) => {
  if (!patientContext.lastUser) throw new Error('No user was created in a previous step');
  const { clinics, data } = patientContext.lastUser;
  if (!clinics.length) {
    // A 2-step (non clinic-scoped) role never renders the Permissions step, so
    // there is no clinic to show — say so rather than passing silently.
    console.log('[Verify] Associated Clinic column — the created role is not clinic-scoped, so no clinic was assigned');
    return;
  }
  await expect(async () => {
    await usersPage.verifyUserClinics(data.email, clinics);
  }).toPass({ timeout: 15000 });
});

When('the admin selects {string} from the Role dropdown', async ({ usersPage }, role: string) => {
  // replaceRole(), not selectRoles(): the picker is multi-select, so selecting
  // a second role in a scenario that walks several would leave BOTH ticked and
  // the step count would reflect whichever role won.
  await usersPage.replaceRole(role);
});

Then('the step counter should read {string}', async ({ usersPage }, expected: string) => {
  await expect(async () => {
    const counter = await usersPage.stepCounter();
    const actual = counter ? `Step ${counter.current}/${counter.total}` : 'not shown';
    console.log(`[Verify] Wizard step counter — Expected: "${expected}" Actual: "${actual}"`);
    if (actual !== expected) throw new Error(`Expected the step counter to read "${expected}", found "${actual}"`);
  }).toPass({ timeout: 8000 });
});

Then('the {string} step should be {string} in the step indicator', async ({ usersPage }, step: string, presence: string) => {
  const names = await usersPage.indicatorStepNames();
  const listed = names.includes(step);
  const expected = presence === 'visible';
  console.log(`[Verify] "${step}" step in the indicator — Expected: "${presence}" Actual listed: "${listed}" (indicator: "${names.join(', ')}")`);
  if (listed !== expected) {
    throw new Error(`Expected the "${step}" step to be ${presence} in the step indicator, found it ${listed ? 'listed' : 'absent'}`);
  }
});

When('the admin notes the roles offered by the Users Roles filter', async ({ usersPage }) => {
  notedRoleOptions = await usersPage.filterOptions('Roles');
  await usersPage.closeFilters();
  console.log(`[Verify] Roles offered by the Filters panel — Actual: "${notedRoleOptions.join(', ')}"`);
  if (!notedRoleOptions.length) throw new Error('The Roles filter offered no options to compare the Role dropdown against');
});

Then('a multi-step modal should open on Step 1 {string}', async ({ usersPage }, stepName: string) => {
  const counter = await usersPage.stepCounter();
  const text = await usersPage.dialogText();
  console.log(`[Verify] Wizard opened — Expected: Step 1 of a multi-step wizard showing "${stepName}" Actual: "Step ${counter?.current}/${counter?.total}"`);
  if (!counter || counter.current !== 1 || counter.total < 2) {
    throw new Error(`Expected a multi-step modal on Step 1, found "Step ${counter?.current}/${counter?.total}"`);
  }
  if (!text.includes(stepName)) throw new Error(`The wizard does not name the "${stepName}" step`);
});

Then('the step indicator should list each step', async ({ usersPage }) => {
  const names = await usersPage.indicatorStepNames();
  console.log(`[Verify] Step indicator — Expected: at least 2 named steps Actual: "${names.join(', ')}"`);
  if (names.length < 2) throw new Error(`Expected the step indicator to list each step, found: ${names.join(', ') || 'none'}`);
});

When('the admin opens the Role dropdown', async ({ usersPage }) => {
  await usersPage.openRoleDropdown();
});

Then('every noted role should be offered in the Role dropdown', async ({ usersPage }) => {
  if (!notedRoleOptions.length) throw new Error('No roles were noted from the Filters panel in a previous step');
  const offered = (await usersPage.roleOptions()).filter((option) => !/^select all$/i.test(option.trim()));
  const missing = notedRoleOptions.filter((role) => !offered.includes(role));
  console.log(`[Verify] Role dropdown options — Expected to include: "${notedRoleOptions.join(', ')}" Actual: "${offered.join(', ')}"`);
  if (missing.length) throw new Error(`The Role dropdown does not offer: ${missing.join(', ')}`);
});

Then('a {string} option should be offered at the bottom of the Role dropdown', async ({ usersPage }, label: string) => {
  const present = await usersPage.hasCreateNewRoleOption();
  console.log(`[Verify] Role dropdown footer entry — Expected: "${label}" Actual: "${present}"`);
  if (!present) throw new Error(`The Role dropdown does not offer a "${label}" option`);
});

When('the admin clicks Next in the Add New User wizard', async ({ usersPage }) => {
  await usersPage.clickNext();
});

When('the admin completes Step 2 with valid basic details', async ({ usersPage, patientContext }) => {
  const counter = await usersPage.stepCounter();
  if (counter?.current === 1) await usersPage.clickNext();
  lastWizardUser = await usersPage.fillValidBasicDetails();
  // Also published on patientContext so a step in ANOTHER file (the Roles
  // end-to-end scenario finishes this wizard) can identify the same user — a
  // module-level variable is only visible inside this file.
  patientContext.lastUser = { data: lastWizardUser, roles: [], clinics: [] };
  await usersPage.clickNext();
});

Then('the wizard should be on Step 2 {string}', async ({ usersPage }, stepName: string) => {
  await expect(async () => {
    const counter = await usersPage.stepCounter();
    const text = await usersPage.dialogText();
    console.log(`[Verify] Wizard step — Expected: Step 2 "${stepName}" Actual: "Step ${counter?.current}/${counter?.total}"`);
    if (counter?.current !== 2) throw new Error(`Expected the wizard to be on Step 2, found step ${counter?.current}`);
    if (!text.includes(stepName)) throw new Error(`Step 2 does not name "${stepName}"`);
  }).toPass({ timeout: 10000 });
});

Then('the wizard should be on Step 3 {string}', async ({ usersPage }, stepName: string) => {
  await expect(async () => {
    const counter = await usersPage.stepCounter();
    const text = await usersPage.dialogText();
    console.log(`[Verify] Wizard step — Expected: Step 3 "${stepName}" Actual: "Step ${counter?.current}/${counter?.total}"`);
    if (counter?.current !== 3) throw new Error(`Expected the wizard to be on Step 3, found step ${counter?.current}`);
    if (!text.includes(stepName)) throw new Error(`Step 3 does not name "${stepName}"`);
  }).toPass({ timeout: 10000 });
});

Then('the wizard should remain on Step 2', async ({ usersPage }) => {
  const counter = await usersPage.stepCounter();
  console.log(`[Verify] Wizard stayed on Step 2 — Expected: 2 Actual: "${counter?.current}"`);
  if (counter?.current !== 2) throw new Error(`Expected the wizard to remain on Step 2, found step ${counter?.current}`);
});

Then('the {string} step should be marked completed', async ({ usersPage }, step: string) => {
  const states = await usersPage.stepStates();
  const state = states.find((candidate) => candidate.name === step);
  console.log(`[Verify] "${step}" step completion — Expected: completed Actual: "${state?.completed}"`);
  if (!state?.completed) throw new Error(`Expected the "${step}" step to be marked completed`);
});

Then('the {string} step should be highlighted as the current step', async ({ usersPage }, step: string) => {
  await usersPage.verifyStepRendersAs(step, 'current');
});

Then('the {string} step should be styled as an upcoming step', async ({ usersPage }, step: string) => {
  await usersPage.verifyStepRendersAs(step, 'upcoming');
});

Then('the wizard should show the required Basic Details fields', async ({ usersPage }) => {
  const expected = ['First Name', 'Last Name', 'Email Address', 'Phone Number', 'Gender', 'Language'];
  const { missing, present } = await usersPage.hasBasicDetailFields(expected);
  console.log(`[Verify] Basic Details fields — Expected: "${expected.join(', ')}" Actual: "${present.join(', ')}"`);
  if (missing.length) throw new Error(`Step 2 is missing field(s): ${missing.join(', ')}`);
});

Then('the Phone Number field should include a country code selector', async ({ usersPage }) => {
  const present = await usersPage.hasPhoneCountrySelector();
  console.log(`[Verify] Phone country code selector — Expected: "true" Actual: "${present}"`);
  if (!present) throw new Error('Expected the Phone Number field to include a country code selector');
});

Then('the {string} picker should offer at least {int} options', async ({ usersPage }, placeholder: string, minimum: number) => {
  const options = await usersPage.autocompleteOptions(placeholder);
  console.log(`[Verify] "${placeholder}" options — Expected: at least ${minimum} Actual: "${options.join(', ')}"`);
  if (options.length < minimum) {
    throw new Error(`Expected the "${placeholder}" picker to offer at least ${minimum} options, found ${options.length}`);
  }
});

Then('the {string} picker filtered by {string} should offer {string}', async ({ usersPage }, placeholder: string, filter: string, expected: string) => {
  const options = await usersPage.autocompleteOptions(placeholder, filter);
  const found = options.some((option) => option.toLowerCase().includes(expected.toLowerCase()));
  console.log(`[Verify] "${placeholder}" filtered by "${filter}" — Expected to offer: "${expected}" Actual: "${options.join(', ')}"`);
  if (!found) throw new Error(`The "${placeholder}" picker filtered by "${filter}" does not offer "${expected}"`);
});

Then('the clinic control should be {string}', async ({ usersPage }, kind: string) => {
  if (!['single-select', 'multi-select'].includes(kind)) {
    throw new Error(`Unknown clinic control kind "${kind}" — expected "single-select" or "multi-select"`);
  }
  const multi = await usersPage.isClinicMultiSelect();
  const actual = multi ? 'multi-select' : 'single-select';
  console.log(`[Verify] Step 3 clinic control — Expected: "${kind}" Actual: "${actual}"`);
  if (actual !== kind) throw new Error(`Expected the Step 3 clinic control to be ${kind}, found ${actual}`);
});

Then('the {string} field should not be present', async ({ usersPage }, field: string) => {
  if (field !== 'Allow Program Creation') throw new Error(`No presence check is implemented for the "${field}" field`);
  const present = await usersPage.hasAllowProgramCreation();
  console.log(`[Verify] "${field}" field — Expected: "false" Actual: "${present}"`);
  if (present) throw new Error(`Expected the "${field}" field to be absent on this step`);
});

Then('the {string} field should be present', async ({ usersPage }, field: string) => {
  if (field !== 'Allow Program Creation') throw new Error(`No presence check is implemented for the "${field}" field`);
  const present = await usersPage.hasAllowProgramCreation();
  console.log(`[Verify] "${field}" field — Expected: "true" Actual: "${present}"`);
  if (!present) throw new Error(`Expected the "${field}" field to be present on this step`);
});

Then('the {string} dropdown should offer {string} and {string}', async ({ usersPage }, field: string, first: string, second: string) => {
  if (field !== 'Allow Program Creation') throw new Error(`No option check is implemented for the "${field}" dropdown`);
  const options = await usersPage.allowProgramCreationOptions();
  const missing = [first, second].filter((option) => !options.includes(option));
  console.log(`[Verify] "${field}" options — Expected: "${first}", "${second}" Actual: "${options.join(', ')}"`);
  if (missing.length) throw new Error(`The "${field}" dropdown is missing: ${missing.join(', ')}`);
});

Then('the {string} dropdown should default to {string}', async ({ usersPage }, field: string, expected: string) => {
  if (field !== 'Allow Program Creation') throw new Error(`No default check is implemented for the "${field}" dropdown`);
  const actual = await usersPage.allowProgramCreationValue();
  console.log(`[Verify] "${field}" default — Expected: "${expected}" Actual: "${actual}"`);
  if (actual !== expected) throw new Error(`Expected "${field}" to default to "${expected}", found "${actual}"`);
});

When('the admin selects the first available clinic', async ({ usersPage }) => {
  await usersPage.selectFirstAvailableClinic();
});

Then('no pre-filled data should be present from the previous attempt', async ({ usersPage }) => {
  const empty = await usersPage.isRoleSelectionEmpty();
  console.log(`[Verify] Fresh wizard state — Expected: no role chip carried over Actual empty: "${empty}"`);
  if (!empty) throw new Error('The reopened wizard still carries the previous attempt\'s role selection');
});

Then('the user should not have been created', async ({ usersPage }) => {
  if (!lastWizardUser) {
    console.log('[Verify] User not created — no Basic Details were entered in this scenario, so there is no user to look for');
    return;
  }
  const email = lastWizardUser.email;
  await usersPage.searchInField('Email', email);
  const rows = await usersPage.collectAllRowsSettled();
  const match = rows.find((row) => (row.email || '').toLowerCase() === email.toLowerCase());
  console.log(`[Verify] Abandoned wizard — Expected: no user with "${email}" Actual: "${match ? match.id : 'none'}"`);
  if (match) throw new Error(`A user was created with "${email}" even though the wizard was closed without submitting`);
});

// ---- Negative: Step 2 / Step 3 validation ---------------------------------

Given('the admin is on Step 2 of the Add New User wizard for the {string} role', async ({ usersPage }, role: string) => {
  await usersPage.openAddUser();
  await usersPage.selectRoles(role);
  await usersPage.clickNext();
});

Given('the admin is on Step 3 of the Add New User wizard for the {string} role', async ({ usersPage, patientContext }, role: string) => {
  await usersPage.openAddUser();
  await usersPage.selectRoles(role);
  await usersPage.clickNext();
  lastWizardUser = await usersPage.fillValidBasicDetails();
  patientContext.lastUser = { data: lastWizardUser, roles: [role], clinics: [] };
  await usersPage.clickNext();
});

Then('the wizard action button should be disabled', async ({ usersPage }) => {
  const enabled = await usersPage.isActionEnabled();
  console.log(`[Verify] Wizard action button — Expected: disabled Actual enabled: "${enabled}"`);
  if (enabled) throw new Error('Expected the wizard action button to be disabled');
});

Then('the wizard action button should be enabled', async ({ usersPage }) => {
  await expect(async () => {
    const enabled = await usersPage.isActionEnabled();
    console.log(`[Verify] Wizard action button — Expected: enabled Actual: "${enabled}"`);
    if (!enabled) throw new Error('Expected the wizard action button to be enabled');
  }).toPass({ timeout: 8000 });
});

When('the admin fills every Basic Details field except {string}', async ({ usersPage }, field: string) => {
  lastWizardUser = await usersPage.fillBasicDetailsExcept(field);
});

When('the admin fills valid Basic Details', async ({ usersPage }) => {
  lastWizardUser = await usersPage.fillValidBasicDetails();
});

When('the admin attempts to proceed', async ({ usersPage }) => {
  await usersPage.attemptToProceed();
});

Then('a validation message should be shown for the {string} field', async ({ usersPage }, field: string) => {
  await usersPage.verifyValidationFor(field);
});

When('the admin enters {string} in the Email Address field', async ({ usersPage }, value: string) => {
  await usersPage.setEmail(value);
});

Then('a validation message {string} should be shown in the wizard', async ({ usersPage }, expected: string) => {
  await usersPage.verifyValidationMessage(expected);
});

When('the admin enters an email address that already exists', async ({ usersPage }) => {
  // The admin's own login address is the one email guaranteed to already belong
  // to a user, without needing to read the grid from behind the open modal.
  existingEmail = process.env.ADMIN_EMAIL || '';
  if (!existingEmail) throw new Error('ADMIN_EMAIL is not set, so no known-existing email is available');
  await usersPage.setEmail(existingEmail);
});

When('the admin enters that existing email address in UPPERCASE', async ({ usersPage }) => {
  if (!existingEmail) throw new Error('No existing email address was entered in a previous step');
  await usersPage.setEmail(existingEmail.toUpperCase());
});

Then('an error message {string} should be shown', async ({ usersPage }, expected: string) => {
  await usersPage.verifyErrorMessage(expected);
});

Then('the Add New User modal should still be open with the entered data intact', async ({ usersPage }) => {
  const open = await usersPage.isDialogOpen();
  const firstName = await usersPage.fieldValue('Enter First Name');
  const email = await usersPage.fieldValue('Enter Email Address');
  console.log(`[Verify] Modal after a rejected submit — Actual open: "${open}", First Name: "${firstName}", Email: "${email}"`);
  if (!open) throw new Error('The Add New User modal closed after a rejected submit');
  if (!firstName || !email) throw new Error('The Add New User modal lost the entered data after a rejected submit');
});

When('the admin enters {string} in the Phone Number field', async ({ usersPage }, value: string) => {
  await usersPage.typePhoneRaw(value);
});

// ---- Create A Role from inside the wizard ---------------------------------

When('the admin selects the {string} option', async ({ usersPage }, label: string) => {
  if (!/create a new role/i.test(label)) throw new Error(`No handler is implemented for the "${label}" option`);
  await usersPage.clickCreateNewRole();
});

Then('the Create A Role drawer should be open', async ({ usersPage }) => {
  await expect(async () => {
    const open = await usersPage.isCreateRoleDrawerOpen();
    console.log(`[Verify] Create A Role drawer — Expected: open Actual: "${open}"`);
    if (!open) throw new Error('Expected the Create A Role drawer to be open');
  }).toPass({ timeout: 12000 });
});

Then('the Create A Role drawer should be closed', async ({ usersPage }) => {
  await expect(async () => {
    const open = await usersPage.isCreateRoleDrawerOpen();
    console.log(`[Verify] Create A Role drawer — Expected: "false" Actual: "${open}"`);
    if (open) throw new Error('Expected the Create A Role drawer to be closed');
  }).toPass({ timeout: 10000 });
});

Then('the Create A Role drawer should require a role name and a description', async ({ rolePage }) => {
  const present = await rolePage.panelHasRequiredFields();
  console.log(`[Verify] Create A Role required fields — Expected: "true" Actual: "${present}"`);
  if (!present) throw new Error('The Create A Role drawer does not expose both a role name and a description field');
});

Then('the Create Role button should be disabled', async ({ rolePage }) => {
  const enabled = await rolePage.isSubmitEnabled();
  console.log(`[Verify] Create Role button — Expected: disabled Actual enabled: "${enabled}"`);
  if (enabled) throw new Error('Expected the Create Role button to be disabled before a name and description are entered');
});

Then('the Create Role button should be enabled', async ({ rolePage }) => {
  await expect(async () => {
    const enabled = await rolePage.isSubmitEnabled();
    console.log(`[Verify] Create Role button — Expected: enabled Actual: "${enabled}"`);
    if (!enabled) throw new Error('Expected the Create Role button to be enabled once a name and description are entered');
  }).toPass({ timeout: 8000 });
});

Then('the clinic assignment toggle should be off', async ({ rolePage }) => {
  const on = await rolePage.isClinicAssignmentOn();
  console.log(`[Verify] Clinic assignment toggle — Expected: off Actual on: "${on}"`);
  if (on) throw new Error('Expected the clinic assignment toggle to default to off');
});

Then('no permission should be enabled by default', async ({ rolePage }) => {
  const allOff = await rolePage.areAllPermissionsOff();
  console.log(`[Verify] Default permissions — Expected: all off Actual all off: "${allOff}"`);
  if (!allOff) throw new Error('Expected no permission to be enabled by default in a new role');
});

Then('the Add New User wizard should still be open behind the drawer', async ({ usersPage }) => {
  // Read from the DOM, not the accessibility tree: MUI marks the wizard
  // aria-hidden while the drawer is layered over it, so getByRole('dialog')
  // stops matching even though it is still mounted and painted.
  const snapshot = await usersPage.wizardSnapshot();
  console.log(`[Verify] Wizard behind the drawer — Expected: mounted and painted Actual: mounted "${snapshot.mounted}", painted "${snapshot.painted}", obscured "${snapshot.obscured}"`);
  if (!snapshot.mounted || !snapshot.painted) {
    throw new Error('The Add New User wizard is no longer mounted behind the Create A Role drawer');
  }
});

When('the admin fills in a new role name and description', async ({ rolePage, patientContext }) => {
  inlineRole = await rolePage.fillUniqueRoleForm();
  patientContext.lastRole = { name: inlineRole.name, description: inlineRole.description };
});

When('the admin enables the clinic assignment toggle', async ({ rolePage }) => {
  await rolePage.setClinicAssignment(true);
});

Then('the drawer should offer a Single and a Multiple clinic scope', async ({ rolePage }) => {
  const options = await rolePage.clinicScopeOptions();
  const hasSingle = options.some((option) => /^single/i.test(option));
  const hasMultiple = options.some((option) => /^(multi|multiple)/i.test(option));
  console.log(`[Verify] Clinic scope options — Expected: a Single and a Multiple choice Actual: "${options.join(', ')}"`);
  if (!hasSingle || !hasMultiple) {
    throw new Error(`Expected the drawer to offer a Single and a Multiple clinic scope, found: ${options.join(', ') || 'none'}`);
  }
});

When('the admin chooses the {string} clinic scope', async ({ rolePage, patientContext }, scope: string) => {
  await rolePage.selectClinicScope(scope);
  if (patientContext.lastRole) patientContext.lastRole.clinicScope = scope;
});

When('the admin cancels the Create A Role drawer', async ({ rolePage }) => {
  await rolePage.cancelRoleForm();
});

When('the admin submits the Create A Role drawer', async ({ rolePage }) => {
  await rolePage.submitRoleForm();
  lastToast = await rolePage.captureToast();
});

Then('a success message {string} should confirm the role was created', async ({}, expected: string) => {
  const normalise = (value: string) => value.replace(/\s+/g, ' ').replace(/\.$/, '').trim().toLowerCase();
  console.log(`[Verify] Create Role toast — Expected: "${expected}" Actual: "${lastToast}"`);
  if (!normalise(lastToast).includes(normalise(expected))) {
    throw new Error(`Expected a success message "${expected}", got "${lastToast}"`);
  }
});

Then('the Add New User wizard should still be on Step 1', async ({ usersPage }) => {
  await expect(async () => {
    const snapshot = await usersPage.wizardSnapshot();
    console.log(`[Verify] Wizard step after the drawer closed — Expected: Step 1 Actual: "Step ${snapshot.counter?.current}/${snapshot.counter?.total}"`);
    if (snapshot.counter?.current !== 1) {
      throw new Error(`Expected the wizard to still be on Step 1, found step ${snapshot.counter?.current}`);
    }
  }).toPass({ timeout: 10000 });
});

Then('the new role should not exist on the Roles tab', async ({ navDrawer, rolePage, usersPage }) => {
  if (!inlineRole) throw new Error('No role name was entered in a previous step');
  // The wizard is deliberately still open at this point (the previous step just
  // asserted it), and its Role dropdown popover keeps an invisible backdrop over
  // the left nav — so the stack has to come down before navigating, or the Roles
  // link click times out against an element Playwright calls clickable.
  await usersPage.closeWizardStack();
  await navDrawer.gotoRolesPage();
  await rolePage.waitForLoaded();
  if (await rolePage.isRoleSearchVisible()) await rolePage.searchRoles(inlineRole.name);
  await rolePage.verifyRoleNotInTable(inlineRole.name);
});

Then('the new role should be offered in the Role dropdown', async ({ usersPage }) => {
  if (!inlineRole) throw new Error('No role was created in a previous step');
  await expect(async () => {
    const offered = await usersPage.roleOptions();
    console.log(`[Verify] Role dropdown after an inline create — Expected to offer: "${inlineRole!.name}" Actual: "${offered.join(', ')}"`);
    if (!offered.includes(inlineRole!.name)) {
      throw new Error(`The Role dropdown does not offer the just-created role "${inlineRole!.name}"`);
    }
  }).toPass({ timeout: 10000 });
});

When('the admin reloads the Users screen and reopens the Add New User wizard', async ({ page, usersPage }) => {
  await page.reload();
  await usersPage.waitForLoaded();
  await usersPage.openAddUser();
});

When('the admin selects the new role from the Role dropdown', async ({ usersPage }) => {
  if (!inlineRole) throw new Error('No role was created in a previous step');
  await usersPage.replaceRole(inlineRole.name);
});

// ---------------------------------------------------------------------------
// Package P3, Shape B — "forward and back restores the same records", users list.
// Pinned to the Active tab explicitly (per this file's own standing rule: the Users list only
// searches/paginates within whichever status sub-tab is selected, defaulting to Active — never
// inherit whatever tab a previous scenario left selected).
// ---------------------------------------------------------------------------

Given('the admin has noted the record keys on page 1 of the users list', async ({ usersPage, patientContext }) => {
  await usersPage.openTab('Active');
  patientContext.pageKeys = { page1: await usersPage.getPageRecordKeys(), page2: [] };
});

When('the admin goes to the next users page', async ({ usersPage }) => {
  await usersPage.goToNextPage();
});

When('the admin notes the record keys on page 2 of the users list', async ({ usersPage, patientContext }) => {
  if (!patientContext.pageKeys) throw new Error('Page 1 record keys were not captured in a previous step');
  patientContext.pageKeys.page2 = await usersPage.getPageRecordKeys();
});

When('the admin goes back to the previous users page', async ({ usersPage }) => {
  await usersPage.goToPreviousPage();
});

Then('page 1\'s users record keys should be shown again', async ({ usersPage, patientContext }) => {
  if (!patientContext.pageKeys) throw new Error('Page 1 record keys were not captured in a previous step');
  const after = await usersPage.getPageRecordKeys();
  usersPage.verifyPageRestored(patientContext.pageKeys.page1, after);
});

Then('page 2\'s users record keys should have differed from page 1\'s', async ({ usersPage, patientContext }) => {
  if (!patientContext.pageKeys) throw new Error('Page 1/2 record keys were not captured in previous steps');
  usersPage.verifyPagesDiffered(patientContext.pageKeys.page1, patientContext.pageKeys.page2);
});
