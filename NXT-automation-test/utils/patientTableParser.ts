import { Page } from '@playwright/test';

export interface PatientRow {
  srNo: string;
  username: string;
  id: string;
  clinicId: string;
  source: string;
  firstName: string;
  lastName: string;
  phoneNumber: string;
  dateOfBirth: string;
  associatedClinic: string;
}

/**
 * Parses every currently-rendered row of the Patients MUI DataGrid into
 * plain objects keyed by each column's data-field.
 *
 * NOTE: MUI DataGrid virtualizes rows outside the viewport (they aren't in
 * the DOM at all until scrolled into view), so this only sees rows already
 * rendered. If the target patient could be off-screen, scroll/paginate to
 * it before calling this.
 */
export async function parsePatientTableRows(page: Page): Promise<PatientRow[]> {
  const grid = page.locator('.MuiDataGrid-root').first();
  await grid.waitFor({ state: 'visible', timeout: 10000 });

  // Data rows carry data-id; the header row doesn't, so this excludes it
  // without needing to distinguish header vs. body containers.
  const rows = grid.locator('[role="row"][data-id]');
  const rowCount = await rows.count();

  const result: PatientRow[] = [];
  for (let i = 0; i < rowCount; i += 1) {
    const row = rows.nth(i);
    const cells = row.locator('[role="gridcell"][data-field]');
    const cellCount = await cells.count();

    const record: Record<string, string> = {};
    for (let c = 0; c < cellCount; c += 1) {
      const cell = cells.nth(c);
      const field = await cell.getAttribute('data-field');
      if (!field) continue; // the unlabeled "New" status-badge column
      record[field] = ((await cell.textContent()) || '').trim();
    }

    result.push(record as unknown as PatientRow);
  }

  return result;
}

/**
 * Finds the first currently-rendered row matching a predicate over its
 * parsed fields. Returns undefined if none match.
 */
export async function findPatientRow(
  page: Page,
  predicate: (row: PatientRow) => boolean
): Promise<PatientRow | undefined> {
  const rows = await parsePatientTableRows(page);
  return rows.find(predicate);
}

/** Convenience wrapper for the common case of matching by first/last name. */
export async function findPatientRowByName(
  page: Page,
  firstName: string,
  lastName: string
): Promise<PatientRow | undefined> {
  return findPatientRow(page, (row) => row.firstName === firstName && row.lastName === lastName);
}
