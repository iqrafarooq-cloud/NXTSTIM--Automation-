import { expect } from '@playwright/test';
import { createBdd } from 'playwright-bdd';
import { test } from '../fixtures/merge';
import { PatientSortField, SortDirection } from '../pages/PatientPage';

const { When, Then } = createBdd(test);

// Background's "the Admin is logged in and navigated to the Patients Page" is already
// implemented in steps/Patient_lifecycle(Admin).ts — step text is matched across the whole
// registry (CLAUDE.md), so it doesn't need its own definition here.

When('the admin sorts the patient table by {string} {string}', async ({ patientPage }, field: string, direction: string) => {
  await patientPage.sortPatientsByField(field as PatientSortField, direction as SortDirection);
});

Then('the patient table should be sorted by {string} {string}', async ({ patientPage }, field: string, direction: string) => {
  // The grid re-fetches asynchronously after a sort option is picked, same as every other
  // post-sort/filter read in this repo (see Patient_lifecycle_Admin.feature's own "sorted
  // results" step) — a one-shot check right after sortPatientsByField() can land on the grid's
  // momentary empty/loading state (confirmed live: "No rows visible in the table" against a
  // correct app), so retry rather than assume the very first render already reflects the new
  // order.
  // 30s, not 10s: the Start Date read legitimately changes page (nulls lead a
  // Descending sort on this list, so the dated rows are only reachable at the far
  // end - see verifyPatientsSortedByField). A window that cannot fit ONE full
  // iteration times out reporting nothing at all, naming no mismatch, which is
  // how this failed on 2026-09-29 and reads as a flaky app rather than a budget.
  await expect(async () => {
    await patientPage.verifyPatientsSortedByField(field as PatientSortField, direction as SortDirection);
  }).toPass({ timeout: 30000 });
});

// Package P4 (every sorting option, both directions) - replaces the old "should offer options
// for X, Y and Z" step, which only checked a field name was mentioned SOMEWHERE (via startsWith)
// and so could never catch a spurious extra/renamed option. One literal to split, compared
// EXACTLY and order-sensitively against utils/gridContracts.data.ts (GRID_CONTRACTS.patients.
// sortOptions), confirmed live 2026-09-05.
Then('the Sort By menu should offer exactly {string}', async ({ patientPage }, expectedCsv: string) => {
  const expected = expectedCsv.split(',').map((value) => value.trim()).filter(Boolean);
  await patientPage.verifySortMenuOptionsExactly(expected);
});
