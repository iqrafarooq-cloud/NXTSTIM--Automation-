import { Page } from '@playwright/test';

/**
 * Parses every currently-rendered row of the Monitoring MUI DataGrid into
 * plain objects keyed by each column's data-field. Unlike patientTableParser
 * (which has a fixed, known column set), the Monitoring grid's columns
 * aren't fully known ahead of time, so this stays untyped/generic.
 *
 * NOTE: MUI DataGrid virtualizes rows outside the viewport (they aren't in
 * the DOM at all until scrolled into view), so this only sees rows already
 * rendered.
 */
export async function parseMonitoringTableRows(page: Page): Promise<Record<string, string>[]> {
  const grid = page.locator('.MuiDataGrid-root').first();
  await grid.waitFor({ state: 'visible', timeout: 10000 });

  // Data rows carry data-id; the header row doesn't, so this excludes it
  // without needing to distinguish header vs. body containers. Right after
  // a sort/filter change the grid briefly re-fetches and renders zero rows,
  // so wait for the first row rather than counting immediately.
  const rows = grid.locator('[role="row"][data-id]');
  await rows.first().waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
  const rowCount = await rows.count();

  const result: Record<string, string>[] = [];
  for (let i = 0; i < rowCount; i += 1) {
    const row = rows.nth(i);
    const cells = row.locator('[role="gridcell"][data-field]');
    const cellCount = await cells.count();

    const record: Record<string, string> = {};
    for (let c = 0; c < cellCount; c += 1) {
      const cell = cells.nth(c);
      const field = await cell.getAttribute('data-field');
      if (!field) continue;
      record[field] = ((await cell.textContent()) || '').trim();
    }

    result.push(record);
  }

  return result;
}

export type MonitoringSortComparison =
  | { kind: 'numeric'; field: string; direction: 'asc' | 'desc' }
  | { kind: 'date'; field: string; direction: 'asc' | 'desc' }
  | { kind: 'statusPartition'; field: string; target: string };

/**
 * CONFIRMED LIVE 2026-08-18: the Sort By menu does NOT share one
 * "<Column> (Ascending)"/"(Descending)" label shape across columns — that
 * was a best-guess and is why every scenario in
 * Monitoring_SearchFilterSort_Admin.feature timed out looking for its menu
 * option. The real per-column wording is heterogeneous:
 *   Patient ID: Asc / Patient ID: Desc
 *   DOB: Oldest First / DOB: Newest First
 *   Current Status: Currently Enrolled / Current Status: Program Completed
 *   Activation Date: Oldest to Newest / Activation Date: Newest to Oldest
 * "Current Status" is not an ascending/descending sort at all — it
 * partitions the grid so every row matching the chosen status is grouped
 * ahead of every row that doesn't (confirmed by driving both options live
 * against a page with a mix of "Currently Enrolled"/"Program Completed"
 * rows). Field names (id/dateOfBirth/currentStatus/activationDate) are the
 * grid's own data-field attributes, confirmed by inspecting the DOM after
 * scrolling the virtualized columns fully into view.
 */
export const MONITORING_SORT_OPTIONS: Record<string, MonitoringSortComparison> = {
  'Patient ID: Asc': { kind: 'numeric', field: 'id', direction: 'asc' },
  'Patient ID: Desc': { kind: 'numeric', field: 'id', direction: 'desc' },
  'DOB: Oldest First': { kind: 'date', field: 'dateOfBirth', direction: 'asc' },
  'DOB: Newest First': { kind: 'date', field: 'dateOfBirth', direction: 'desc' },
  'Current Status: Currently Enrolled': { kind: 'statusPartition', field: 'currentStatus', target: 'Currently Enrolled' },
  'Current Status: Program Completed': { kind: 'statusPartition', field: 'currentStatus', target: 'Program Completed' },
  'Activation Date: Oldest to Newest': { kind: 'date', field: 'activationDate', direction: 'asc' },
  'Activation Date: Newest to Oldest': { kind: 'date', field: 'activationDate', direction: 'desc' },
};

/**
 * Parses the grid's own MM-DD-YYYY date rendering to an epoch-ms number, or
 * null when the value doesn't match that shape at all — including an empty
 * string, which every row in "Activation Date" renders as (see
 * verifyMonitoringSortedBy's handling). CONFIRMED LIVE 2026-08-18: the
 * format is month-first, confirmed against pre-existing shared-environment
 * data — e.g. "12-31-1899" (day 31 only valid as the second field) and
 * "02-21-1212" (month 21 is invalid, so the first field must be the month).
 * This is the app's real date format throughout the portal, not a bug.
 */
export function parseGridDate(value: string): number | null {
  const match = value.trim().match(/^(\d{2})-(\d{2})-(\d{4})$/);
  if (!match) return null;
  const [, month, day, year] = match;
  const ms = Date.UTC(Number(year), Number(month) - 1, Number(day));
  return Number.isNaN(ms) ? null : ms;
}
