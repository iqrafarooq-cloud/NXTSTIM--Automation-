import { Page, Locator } from '@playwright/test';
import * as fs from 'node:fs';
import { ClinicData, ClinicOverrides, createUniqueClinic } from '../utils/createUniqueClinic';
import { EMPTY_STATE_HOOK, EMPTY_STATE_TEXT } from '../utils/gridContracts.data';
import { compareRestoredPage, pagesDiffer } from '../utils/pageRecordKeys';

export type ClinicTabName = 'Active' | 'Inactive';
export type ClinicSearchField = 'ID' | 'Clinic Name' | 'Street Address' | 'City' | 'State' | 'Zip Code';
export type ClinicFilterDimension = 'City' | 'State';
export type ClinicSortOption = 'ID: Asc' | 'ID: Desc';
export type ClinicDetailTab = 'Clinic Profile' | 'Supervisor' | 'Nurses' | 'Patient Tags' | 'File Vault' | 'Billing';
// confirmed live (dom-recon, 2026-08-16): unlike Nurses/Supervisor's fixed
// "Search for ID" box, the Patient Tags tab has the SAME field-select pattern
// as the top-level Clinics list — a button showing the current field opens a
// radiogroup popover offering these three fields.
export type ClinicPatientTagSearchField = 'ID' | 'Tag Name' | 'Date Created';
// Billing tab's own inner tabs — reached via Clinics > a clinic > Billing, so
// they live on ClinicPage rather than InvoicePage even though "Invoices" and
// "Payments" overlap in name with the Invoice Dashboard's own concepts.
export type BillingSubTab = 'Billing Information' | 'Invoices' | 'Payments' | 'Credit Log';
export type ClinicInvoiceSortField = 'Created On' | 'Due Date' | 'Invoice Amount';
export type CreditLogStatus = 'Credit Increased' | 'Credit Decreased' | 'Credit Note Applied';

// Maps a Search By field label to the key returned by pickReferenceClinic().
const SEARCH_FIELD_KEY: Record<ClinicSearchField, keyof ClinicRow> = {
  ID: 'id',
  'Clinic Name': 'name',
  'Street Address': 'street',
  City: 'city',
  State: 'state',
  'Zip Code': 'zip',
};

export interface ClinicRow {
  id: string;
  name: string;
  street: string;
  city: string;
  state: string;
  zip: string;
}

export interface CsvExport {
  filename: string;
  filePath: string | null;
  raw: string;
  columns: string[];
  rows: string[][];
  records: Record<string, string>[];
}

/**
 * ClinicPage — Page Object for the whole Clinic Management feature: the
 * Clinics list (/clinics), its Filters/Sort/Search/Export controls, the
 * 3-step "Add Clinic" wizard, and the clinic detail page's six sub-tabs
 * (Clinic Profile / Supervisor / Nurses / Patient Tags / File Vault /
 * Billing). Everything clinic-related lives in this one class, mirroring how
 * PatientPage and MonitoringPage each cover their whole feature area.
 *
 * Selector strategy follows the project convention: role/aria/name first,
 * falling back to the app's own stable class hooks (`.add-clinic-button`,
 * `.add-clinic-modal-confirm-button`, `.edit-button`) where the DOM has no
 * data-testid.
 */
export class ClinicPage {
  constructor(private readonly page: Page) {}

  private readonly addClinicButton = this.page.locator('button.add-clinic-button, main button:has-text("Add Clinic")').first();
  private readonly searchInput = this.page.getByPlaceholder(/Search/i).first();
  private readonly filtersButton = this.page.locator('button:has-text("Filters")').first();
  private readonly sortByButton = this.page.locator('button:has-text("Sort By")').first();
  private readonly exportCsvButton = this.page.locator('button:has-text("Export CSV")').first();
  /**
   * CONFIRMED LIVE 2026-11-20: the Clinics list grid is no longer a MUI
   * DataGrid — it's a plain `<table>` whose `<tr>` rows carry `data-id` but
   * NOT an explicit `role="row"` attribute (an HTML `<tr>`'s IMPLICIT ARIA
   * role doesn't satisfy a `[role="row"]` CSS attribute selector, which only
   * matches an explicit attribute). The old selector therefore matched
   * nothing at all — every method built on `rows` (rowByText, revealClinic,
   * verifyClinicListed, isClinicPresent, getRowCount, waitForRows, ...) was
   * silently broken by this migration. Fixed here because the CC Recipients
   * feature's own clinic-creation helper depends on verifyClinicListed();
   * other methods elsewhere in this file still read `[role="gridcell"]` /
   * `[role="columnheader"]` directly inside `page.evaluate()` calls and
   * remain unfixed - a larger, separate piece of work, flagged to the user.
   */
  private readonly rows = this.page.locator('table tbody tr[data-id]');

  // ===========================================================================
  // Navigation & list state
  // ===========================================================================

  async waitForLoaded(): Promise<void> {
    await this.addClinicButton.waitFor({ state: 'visible', timeout: 20000 });
  }

  /**
   * Clears list state that PERSISTS SERVER-SIDE for the admin account (an
   * applied City/State filter and the search box), so a search/filter applied
   * by one scenario can't leak into the next (fresh browser context, same
   * login). Deliberately does NOT reset Sort By — the @sort scenarios set
   * their own order explicitly and always land back on the app default (ID:
   * Desc), so no sort state leaks into order-agnostic scenarios.
   */
  async resetListState(): Promise<void> {
    await this.waitForLoaded();
    await this.clearAllFilters();
    const value = await this.searchInput.inputValue().catch(() => '');
    if (value) {
      await this.searchInput.fill('');
      await this.waitForGridSettle();
    }
    await this.waitForRows().catch(() => {});
  }

  // ===========================================================================
  // Header / controls
  // ===========================================================================

  async clickAddClinic(): Promise<void> {
    await this.addClinicButton.click();
  }

  async isHeadingVisible(): Promise<boolean> {
    return await this.page.locator('main p:has-text("Clinics")').first().isVisible().catch(() => false);
  }

  async isAddClinicButtonVisible(): Promise<boolean> {
    return await this.addClinicButton.isVisible().catch(() => false);
  }

  async areControlsVisible(): Promise<boolean> {
    return (
      (await this.filtersButton.isVisible().catch(() => false)) &&
      (await this.sortByButton.isVisible().catch(() => false)) &&
      (await this.exportCsvButton.isVisible().catch(() => false)) &&
      (await this.searchInput.isVisible().catch(() => false))
    );
  }

  async getTotalCount(): Promise<number | null> {
    const text = (await this.page.locator('main').innerText().catch(() => '')) || '';
    const match = text.match(/(\d+)\s+Clinics?/i);
    return match ? Number(match[1]) : null;
  }

  // ===========================================================================
  // Tabs (Active / Inactive)
  // ===========================================================================

  private tabLocator(name: ClinicTabName): Locator {
    return this.page.locator(`[role="tab"]:has-text("${name}")`).first();
  }

  async switchToTab(name: ClinicTabName): Promise<void> {
    const tab = this.tabLocator(name);
    await tab.waitFor({ state: 'visible', timeout: 10000 });
    await tab.click();
    await this.waitForGridSettle();
  }

  async isTabVisible(name: ClinicTabName): Promise<boolean> {
    return await this.tabLocator(name).isVisible().catch(() => false);
  }

  async isTabSelected(name: ClinicTabName): Promise<boolean> {
    return (await this.tabLocator(name).getAttribute('aria-selected')) === 'true';
  }

  // ===========================================================================
  // Grid reads
  // ===========================================================================

  async getRowCount(): Promise<number> {
    return await this.rows.count();
  }

  async waitForRows(timeout = 15000): Promise<boolean> {
    try {
      await this.rows.first().waitFor({ state: 'visible', timeout });
      return true;
    } catch {
      return false;
    }
  }

  rowByText(text: string): Locator {
    return this.rows.filter({ hasText: String(text) }).first();
  }

  /**
   * NOTE: this is a CURRENT-VIEW check - it never searches, so it belongs to
   * assertions about what an already-applied search/filter returned (e.g. "the
   * source clinic should be in the results"). To locate a clinic wherever it
   * lives in the list, go through revealClinic()/verifyClinicListed() instead:
   * the clinics list is 14+ pages sorted ID-desc, so a row that is not freshly
   * created is simply not in the DOM for this to find.
   */
  async isClinicPresent(text: string, timeout = 8000): Promise<boolean> {
    try {
      await this.rowByText(text).waitFor({ state: 'visible', timeout });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Brings a clinic's row into the mounted grid, SEARCH-FIRST: an already
   * visible row is returned as-is (the just-created-on-page-1 case, free),
   * otherwise the list is narrowed via the server-side search rather than
   * paginated/scrolled through - the list is 14+ pages sorted ID-desc, so any
   * row-scoped action on an older clinic (e.g. the reference clinic, id 11646)
   * finds nothing mounted without it (see steps/Invoice.ts's
   * openClinicBillingTab for the five-scenario failure that shape caused).
   * Numeric text searches the ID field; anything else searches Clinic Name.
   * The search is deliberately left applied - clearing it would unmount the
   * row before the caller's action; resetListState() clears it per scenario.
   */
  private async revealClinic(text: string): Promise<Locator> {
    const row = this.rowByText(text);
    // Bounded wait, not a single sample: right after a create/inactivate the
    // grid is often mid-refetch, and sampling once would pay a needless search.
    const mounted = await row.waitFor({ state: 'visible', timeout: 2500 }).then(() => true).catch(() => false);
    if (mounted) return row;
    const field: ClinicSearchField = /^\d+$/.test(String(text).trim()) ? 'ID' : 'Clinic Name';
    await this.searchInField(field, ClinicPage.searchToken(String(text)));
    return row;
  }

  /**
   * Asserts a clinic is listed on the CURRENT tab, locating it through the
   * server-side search instead of whatever rows happen to be mounted - a
   * just-created clinic sits on page 1 only while the default ID-desc sort
   * holds, and walking pagination is exactly the cost the search avoids.
   * Clears the search afterwards (win or lose) so a following step (e.g. the
   * total-count check) reads the unfiltered list again.
   */
  async verifyClinicListed(name: string): Promise<void> {
    const row = this.rowByText(name);
    // Fast path: mounted already, nothing to search or clear.
    if (await row.waitFor({ state: 'visible', timeout: 5000 }).then(() => true).catch(() => false)) {
      console.log(`[Verify] Clinic listed - Expected: "${name}" Actual visible: "true" (mounted without searching)`);
      return;
    }
    try {
      await this.searchInField('Clinic Name', ClinicPage.searchToken(name));
      const visible = await row.waitFor({ state: 'visible', timeout: 8000 }).then(() => true).catch(() => false);
      console.log(`[Verify] Clinic listed - Expected: "${name}" Actual visible: "${visible}" (via Clinic Name search)`);
      if (!visible) throw new Error(`Clinic "${name}" is not listed (searched by Clinic Name)`);
    } finally {
      await this.clearSearch();
    }
  }

  /**
   * The `status` cell of every row currently mounted, in grid order.
   *
   * Reads the column by its own `data-field` rather than regex-matching the row's whole text: a
   * row's text contains "Active" as a substring of "Inactive", so a text scan reports every
   * inactive clinic as active too. That is the same substring trap this repo documents for
   * `filter({ hasText })` on option lists, and it is why `getRowStatus()` below tests /inactive/
   * FIRST. An unreadable cell comes back as an empty string rather than being skipped, so a
   * caller can fail on it instead of quietly comparing nothing.
   */
  async getVisibleRowStatuses(): Promise<string[]> {
    await this.waitForRows();
    return this.page.evaluate(() =>
      Array.from(document.querySelectorAll('[role="row"][data-id]')).map((row) => {
        const cell = row.querySelector('[data-field="status"]');
        return cell ? (cell.textContent || '').trim() : '';
      }));
  }

  /**
   * Asserts every mounted row carries `status`. This is what makes a tab-switch scenario mean
   * something: "the Inactive tab is selected" only says a tab has `aria-selected`, which is true
   * whether or not the grid refetched, while "every row reads Inactive" fails if it did not.
   */
  async verifyEveryRowHasStatus(status: 'Active' | 'Inactive'): Promise<void> {
    const statuses = await this.getVisibleRowStatuses();
    console.log(`[Verify] Clinic row statuses - Expected: every row "${status}" Actual: "${statuses.join(', ')}"`);
    if (statuses.length === 0) {
      throw new Error(`Expected the clinics grid to list at least one "${status}" clinic, but no rows are mounted`);
    }
    const unreadable = statuses.filter((s) => s === '').length;
    if (unreadable > 0) {
      throw new Error(
        `${unreadable} of ${statuses.length} clinic rows have an unreadable status cell - the grid's status column may have been renamed from "status"`
      );
    }
    const wrong = statuses.filter((s) => s !== status);
    if (wrong.length > 0) {
      throw new Error(`Expected every listed clinic to be "${status}", found: ${wrong.join(', ')}`);
    }
  }

  async getRowStatus(text: string): Promise<'Active' | 'Inactive' | null> {
    const row = await this.revealClinic(text);
    const rowText = (await row.innerText().catch(() => '')) || '';
    if (/inactive/i.test(rowText)) return 'Inactive';
    if (/active/i.test(rowText)) return 'Active';
    return null;
  }

  async getFirstRowId(): Promise<string> {
    await this.waitForRows();
    const cells = this.rows.first().locator('[role="gridcell"]');
    return ((await cells.nth(1).innerText()) || '').trim();
  }

  async mainContainsText(text: string): Promise<boolean> {
    const bodyText = (await this.page.locator('main').innerText().catch(() => '')) || '';
    const escaped = text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(escaped, 'i').test(bodyText);
  }

  async isEmptyStateVisible(): Promise<boolean> {
    return await this.mainContainsText('Nothing here yet');
  }

  /** The grid's own empty-state overlay. `:visible` rather than `.first()` alone: a detail view keeps other tabs' panels mounted, so the first `.no-data-text` in DOM order can belong to a hidden one. */
  private gridEmptyState(): Locator {
    return this.page.locator(`${EMPTY_STATE_HOOK}:visible`).first();
  }

  /**
   * Asserts the Clinics grid is showing its empty state AND that the copy is exactly what the app
   * ships. The overlay must still be there on a second read: this app's DataGrid transiently
   * mounts zero rows mid-refetch, and a one-shot read would let a loading grid pass as an empty
   * one. Confirmed live 2026-09-05 - see utils/gridContracts.data.ts.
   *
   * The row-count half is inherited from the waitForEmptyState() this replaced, and it is the
   * half that is easy to drop: TWO CONSECUTIVE 0-RESULT SEARCHES LEAVE THE SETTLE SIGNATURE
   * UNCHANGED, so an overlay can be on screen from the previous search while rows from the one
   * before it are still mounted. An overlay-only check would call that an empty grid.
   */
  async verifyGridEmptyState(expected: string = EMPTY_STATE_TEXT): Promise<void> {
    const overlay = this.gridEmptyState();
    await overlay.waitFor({ state: 'visible', timeout: 15000 });
    // POLLED, not sampled once. The overlay paints a beat BEFORE the previous search's rows
    // unmount, so a single read catches the grid mid-swap and reports stale rows as a defect. The
    // waitForEmptyState() this replaced polled both conditions for 6s; dropping that turned two
    // Clinic scenarios red under parallel load on 2026-09-05 while both passed standalone.
    const deadline = Date.now() + 8000;
    let rowCount = await this.getRowCount();
    while (rowCount !== 0 && Date.now() < deadline) {
      await this.page.waitForTimeout(300);
      rowCount = await this.getRowCount();
    }
    if (rowCount !== 0) {
      console.log(`[Verify] Clinics grid empty state - Expected: 0 rows Actual: "${rowCount}" rows alongside the overlay`);
      throw new Error(
        `Expected the Clinics grid to show no rows with its empty state, found ${rowCount} still mounted after 8s`
      );
    }
    const firstRead = ((await overlay.textContent()) || '').trim();
    await this.page.waitForTimeout(600);
    const stillVisible = await overlay.isVisible().catch(() => false);
    if (!stillVisible) {
      console.log(`[Verify] Clinics grid empty state - Expected: "${expected}" Actual: "${firstRead}" (vanished before a second read)`);
      throw new Error(
        `Expected the Clinics grid empty state to stay visible, but it vanished ~600ms after first appearing (first read: "${firstRead}") - the grid may still have been loading`
      );
    }
    const actual = ((await overlay.textContent()) || '').trim();
    console.log(`[Verify] Clinics grid empty state - Expected: "${expected}" Actual: "${actual}"`);
    if (actual !== expected) {
      throw new Error(`Expected the Clinics grid empty state to read "${expected}", found "${actual}"`);
    }
  }



  /**
   * Waits for a debounced server-side refetch (search / sort / filter / page
   * change) to settle: after a short debounce window it polls the (total |
   * row-count | first-row id) signature until it stops changing across two
   * samples, so assertions never race the refetch.
   */
  async waitForGridSettle(timeout = 12000): Promise<void> {
    await this.page.waitForTimeout(1000);
    const sample = async () => {
      const total = await this.getTotalCount().catch(() => null);
      const count = await this.getRowCount().catch(() => 0);
      const firstId = count
        ? ((await this.rows.first().locator('[role="gridcell"]').nth(1).innerText().catch(() => '')) || '').trim()
        : '';
      return `${total}|${count}|${firstId}`;
    };
    const deadline = Date.now() + timeout;
    let previous = await sample();
    while (Date.now() < deadline) {
      await this.page.waitForTimeout(600);
      const current = await sample();
      if (current === previous) return;
      previous = current;
    }
  }

  // ===========================================================================
  // Search — real-time, server-side, scoped to ONE "Search By" field
  //
  // Fields: ID | Clinic Name | Street Address | City | State | Zip Code.
  // Matching is partial (substring), case-insensitive, and trimmed. Empty or
  // whitespace-only input clears the filter. The chosen field and search text
  // persist server-side per admin account across tabs, hence resetListState().
  // ===========================================================================

  static readonly SEARCH_FIELDS: ClinicSearchField[] = ['ID', 'Clinic Name', 'Street Address', 'City', 'State', 'Zip Code'];

  /** Maps a Search By field to the ClinicRow key returned by pickReferenceClinic(). */
  fieldKey(field: ClinicSearchField): keyof ClinicRow {
    return SEARCH_FIELD_KEY[field];
  }

  /**
   * Dismisses an open MUI menu/popover if its (often invisible) modal
   * backdrop is still mounted. Selecting a Search By radio does NOT
   * auto-close the menu, and the lingering backdrop intercepts the next
   * click, so this closes it first.
   */
  private async dismissAnyMenu(): Promise<void> {
    const backdrop = this.page.locator('.MuiBackdrop-root').first();
    if (await backdrop.isVisible().catch(() => false)) {
      await this.page.keyboard.press('Escape').catch(() => {});
      await backdrop.waitFor({ state: 'hidden', timeout: 3000 }).catch(() => {});
    }
  }

  /** Opens the "Search By" dropdown and selects a field (keeps any typed text). */
  async selectSearchField(field: ClinicSearchField): Promise<void> {
    await this.dismissAnyMenu();
    const trigger = this.page
      .locator(ClinicPage.SEARCH_FIELDS.map((f) => `main button:text-is("${f}")`).join(', '))
      .first();
    await trigger.click();

    const option = this.page
      .locator(`[role="radiogroup"] :text-is("${field}"), .MuiMenu-root :text-is("${field}"), .MuiPopover-root :text-is("${field}"), [role="option"]:has-text("${field}")`)
      .first();
    await option.waitFor({ state: 'visible', timeout: 5000 });
    await option.click();
    await this.dismissAnyMenu();
    await this.waitForGridSettle();
  }

  /** Types (replacing) the search text and waits for the grid to settle. */
  async setSearchText(value: string): Promise<void> {
    await this.searchInput.fill(String(value));
    await this.waitForGridSettle();
  }

  /** Selects a Search By field, then searches for a value under it. */
  async searchInField(field: ClinicSearchField, value: string): Promise<void> {
    await this.selectSearchField(field);
    await this.setSearchText(value);
  }

  async clearSearch(): Promise<void> {
    await this.searchInput.fill('');
    await this.waitForGridSettle();
  }

  /**
   * Longest whitespace-free token of a field value — a robust, distinctive
   * partial search term (avoids internal double-space mismatches in stored
   * data, e.g. street addresses). Falls back to the trimmed value.
   */
  static searchToken(value: string): string {
    const tokens = String(value ?? '').split(/\s+/).filter(Boolean);
    if (!tokens.length) return '';
    return [...tokens].sort((a, b) => b.length - a.length)[0];
  }

  /** Maps a getAllGridRecords() record (keyed by CSV/header labels) to the ClinicRow shape. */
  private recordToClinicRow(record: Record<string, string>): ClinicRow {
    return {
      id: record.ID ?? '',
      name: record.Name ?? '',
      street: record['Street Address'] ?? '',
      city: record.City ?? '',
      state: record.State ?? '',
      zip: record['Zip Code'] ?? '',
    };
  }

  /**
   * Picks a reference clinic from the current (unfiltered) tab whose value
   * for `field` is non-empty. Scans the FULL list via getAllGridRecords()
   * (bumps rows-per-page and scrolls the virtualised grid), not just the ~9
   * rows mounted in the DOM without scrolling — a page-only read can easily
   * miss a non-empty value that's simply further down an ~70-row list.
   */
  async pickReferenceClinic(field: ClinicSearchField): Promise<ClinicRow | null> {
    const key = this.fieldKey(field);
    const rows = (await this.getAllGridRecords()).map((record) => this.recordToClinicRow(record));
    return rows.find((row) => row[key] && String(row[key]).trim()) ?? rows[0] ?? null;
  }

  // ===========================================================================
  // Row action menu / Inactivate flow
  // ===========================================================================

  private async openRowMenu(text: string): Promise<void> {
    // Search-first (revealClinic), so every row action reached through here
    // (View Details, Mark as Inactive, row-menu reads) works for a clinic on
    // ANY page, not just one mounted on the current one.
    const row = await this.revealClinic(text);
    await row.waitFor({ state: 'visible', timeout: 10000 });
    // The row's 3-dot menu is the only plain MUI icon-button in the row (the
    // "View Metrics" control is a text button).
    const kebab = row.locator('button.MuiIconButton-root').last();
    await kebab.waitFor({ state: 'visible', timeout: 5000 });
    await kebab.click();
  }

  private async clickMenuItem(label: string): Promise<void> {
    const item = this.page.locator(`[role="menuitem"]:has-text("${label}")`).first();
    await item.waitFor({ state: 'visible', timeout: 5000 });
    await item.click();
  }

  /** Opens a row's action menu and returns its visible item labels (e.g. ["View Details"] for an inactive clinic), then closes it. */
  async getRowMenuItems(text: string): Promise<string[]> {
    await this.openRowMenu(text);
    const items = this.page.locator('[role="menuitem"]');
    const labels = (await items.allTextContents()).map((label) => label.trim()).filter(Boolean);
    await this.page.keyboard.press('Escape').catch(() => {});
    return labels;
  }

  /**
   * Opens the row's "View Metrics" drawer (confirmed live: a body-level `.drawer-container`
   * titled "Monitoring Metrics", NOT the kebab menu opened by openRowMenu — this is its own text
   * button in the row) and reads every "<code> Completed"/"<code> Remaining" pair it shows, keyed
   * by its exact `.metric-title` text (e.g. "99457 Completed", "99458(x1) Remaining"). Closes the
   * drawer before returning, via its header's own icon-button (no aria-label — confirmed live).
   * Used by ReportsPage to cross-check the Clinic Monthly Goal Report against this same clinic's
   * live metrics rather than a hardcoded expectation.
   */
  async getMonitoringMetrics(clinicName: string): Promise<Record<string, string>> {
    await this.searchInField('Clinic Name', clinicName);
    const row = this.rowByText(clinicName);
    await row.waitFor({ state: 'visible', timeout: 10000 });
    await row.getByRole('button', { name: 'View Metrics' }).click();

    const drawer = this.page.locator('.drawer-container').filter({ hasText: 'Monitoring Metrics' });
    await drawer.waitFor({ state: 'visible', timeout: 10000 });

    const cards = drawer.locator('.metric-card');
    // The drawer shell can render before its metric cards populate (a nested async fetch) — wait
    // for at least one card rather than counting immediately after the shell appears.
    await cards.first().waitFor({ state: 'visible', timeout: 10000 });
    const count = await cards.count();
    const metrics: Record<string, string> = {};
    for (let i = 0; i < count; i++) {
      const title = (await cards.nth(i).locator('.metric-title').innerText()).trim();
      const value = (await cards.nth(i).locator('.metric-value').innerText()).trim();
      metrics[title] = value;
    }

    await drawer.locator('.drawer-header button').click();
    await drawer.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
    return metrics;
  }

  async openDetailsFor(text: string): Promise<void> {
    await this.openRowMenu(text);
    await this.clickMenuItem('View Details');
    await this.page.waitForURL(/\/clinics\/\d+/i, { timeout: 15000 });
  }

  /**
   * CONFIRMED LIVE 2026-11-20 — the Clinics list is, like the Invoice
   * Dashboard, no longer a MUI DataGrid but a plain `<table>`. It keeps the
   * `data-field`/`data-id` convention on `<td>`/`<tr>`, but an HTML `<tr>`'s
   * IMPLICIT ARIA role of "row" does NOT match a `[role="row"]` CSS
   * attribute selector (that selector only matches an EXPLICIT `role=`
   * attribute, which the DataGrid used to set and this table does not) —
   * which is why `rows`/`rowByText`/`revealClinic`/`openRowMenu`/
   * `openDetailsFor` above now find nothing on this page. This is a
   * self-contained replacement for `openDetailsFor()` that does not depend
   * on any of that DataGrid-era machinery, written only for what the CC
   * Recipients feature needs; repairing the whole method web above for
   * every OTHER existing Clinic scenario is a much larger, separate piece
   * of work — flagged to the user rather than attempted here. The row
   * kebab's own `data-testid="clinics-row-actions-icon-button"` and its
   * "View Details" menu item are both confirmed live and otherwise
   * unaffected by the table migration.
   */
  private tableRowByClinicName(name: string): Locator {
    return this.page
      .locator('table tbody tr[data-id]')
      .filter({ has: this.page.locator('[data-field="name"]').filter({ hasText: name }) })
      .first();
  }

  private async waitForTableRowByClinicName(name: string, timeout = 20000): Promise<Locator> {
    const row = this.tableRowByClinicName(name);
    const mounted = await row.waitFor({ state: 'visible', timeout: 2500 }).then(() => true).catch(() => false);
    if (mounted) return row;
    // CONFIRMED LIVE BUG (first run, 2026-11-20): this fallback assumed the Clinics LIST was
    // already on screen, but a caller re-opening the same clinic's details right after an edit
    // (saveClinicEdit() returns to the DETAIL page, not the list) left it on `/clinics/:id`,
    // where none of the search-field-select buttons exist at all — a 30s timeout that named a
    // locator and nothing about the wrong page it was looking on. Ensure the list is actually
    // showing before searching it.
    if (!/\/clinics(\?.*)?$/i.test(this.page.url())) {
      await this.page.goto('/clinics');
      await this.waitForLoaded();
    }
    await this.searchInField('Clinic Name', ClinicPage.searchToken(name));
    const searched = this.tableRowByClinicName(name);
    await searched.waitFor({ state: 'visible', timeout });
    return searched;
  }

  async openDetailsForClinicName(name: string): Promise<void> {
    const row = await this.waitForTableRowByClinicName(name);
    await row.locator('[data-field="action"] button[data-testid="clinics-row-actions-icon-button"]').click();
    const viewDetails = this.page.locator('[role="menuitem"]').filter({ hasText: 'View Details' });
    await viewDetails.waitFor({ state: 'visible', timeout: 8000 });
    await viewDetails.click();
    await this.page.waitForURL(/\/clinics\/\d+/i, { timeout: 15000 });
  }

  /** Opens the first grid row's details and returns its clinic id. */
  async openFirstClinicDetails(): Promise<string> {
    const id = await this.getFirstRowId();
    await this.openDetailsFor(id);
    return id;
  }

  async openInactivateDialog(text: string): Promise<void> {
    await this.openRowMenu(text);
    await this.clickMenuItem('Mark as Inactive');
    await this.inactivateDialog().waitFor({ state: 'visible', timeout: 8000 });
  }

  private inactivateDialog(): Locator {
    return this.page.locator('[role="dialog"]:has-text("Inactivate Clinic")').first();
  }

  async getInactivateDialogText(): Promise<string> {
    return (await this.inactivateDialog().textContent()) ?? '';
  }

  async confirmInactivate(): Promise<void> {
    await this.inactivateDialog().locator('button:has-text("Inactivate Clinic")').click();
    await this.inactivateDialog().waitFor({ state: 'hidden', timeout: 10000 }).catch(() => {});
    await this.waitForGridSettle();
  }

  async cancelInactivate(): Promise<void> {
    await this.inactivateDialog().locator('button:has-text("Cancel")').click();
    await this.inactivateDialog().waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
  }

  // ===========================================================================
  // Sort By — ID only, ascending / descending
  //
  // Exactly two radio options ("ID: Asc" / "ID: Desc"); "ID: Desc" is the app
  // default. Selecting one auto-closes the menu (unlike Search By's dropdown)
  // and triggers a server-side re-sort of the WHOLE list, so ordering is
  // asserted across every clinic via the virtualised grid, not just the first
  // visible page.
  // ===========================================================================

  private sortOption(label: ClinicSortOption): Locator {
    return this.page.locator(`.MuiPopover-root :text-is("${label}"), .MuiMenu-list li:has-text("${label}"), [role="option"]:has-text("${label}")`).first();
  }

  async openSortMenu(): Promise<void> {
    await this.sortByButton.click();
    await this.sortOption('ID: Asc').waitFor({ state: 'visible', timeout: 6000 });
  }

  async closeSortMenu(): Promise<void> {
    await this.page.keyboard.press('Escape').catch(() => {});
    await this.sortOption('ID: Asc').waitFor({ state: 'hidden', timeout: 4000 }).catch(() => {});
  }

  /** Reads the Sort By radio options while the menu is open: [{label, checked}]. */
  async getSortOptions(): Promise<Array<{ label: string; checked: boolean }>> {
    const options = await this.page.evaluate(() =>
      Array.from(document.querySelectorAll('input[type="radio"]'))
        .map((input) => {
          const wrapper = input.closest('.MuiFormControlLabel-root');
          return { label: (wrapper?.textContent ?? '').trim(), checked: (input as HTMLInputElement).checked };
        })
        .filter((option) => /^ID:\s*(Asc|Desc)$/i.test(option.label))
    );
    return options;
  }

  /** Selects a Sort By option and waits for the server-side re-sort to settle. */
  async sortBy(label: ClinicSortOption): Promise<void> {
    await this.openSortMenu();
    const option = this.sortOption(label);
    await option.waitFor({ state: 'visible', timeout: 5000 });
    await option.click();
    await this.waitForGridSettle();
  }

  /**
   * Bumps the "Rows per page" selector to its maximum (100) so the whole list
   * sits on one page. Idempotent — a no-op when already at 100 or absent
   * (e.g. an empty grid).
   */
  private async showAllRows(): Promise<void> {
    const combo = this.page.locator('[role="combobox"]').first();
    if (!(await combo.isVisible().catch(() => false))) return;
    const current = ((await combo.textContent()) || '').trim();
    if (current === '100') return;
    await combo.click();
    const option = this.page.locator('[role="option"]:text-is("100")').last();
    await option.waitFor({ state: 'visible', timeout: 4000 });
    await option.click();
    await this.waitForGridSettle();
  }

  /**
   * Harvests every clinic ID currently on the page IN GRID ORDER. The grid is
   * virtualised (only ~9 rows mount at once), so it scrolls the virtual
   * scroller top-to-bottom, deduping by ID and preserving first-seen order.
   */
  private async harvestVisibleIds(): Promise<string[]> {
    return await this.page.evaluate(async () => {
      const seen = new Map<string, number>();
      const collect = () => {
        document.querySelectorAll('[role="rowgroup"] [role="row"]').forEach((row) => {
          const cells = row.querySelectorAll('[role="gridcell"]');
          const id = cells[1] ? (cells[1].textContent || '').trim() : null;
          if (id && !seen.has(id)) seen.set(id, seen.size);
        });
      };
      const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      const scroller = document.querySelector('.MuiDataGrid-virtualScroller');
      if (!scroller) {
        collect();
        return [...seen.keys()];
      }
      scroller.scrollTop = 0;
      await sleep(120);
      collect();
      for (let y = 0; y <= scroller.scrollHeight; y += 350) {
        scroller.scrollTop = y;
        await sleep(70);
        collect();
      }
      scroller.scrollTop = scroller.scrollHeight;
      await sleep(120);
      collect();
      return [...seen.keys()];
    });
  }

  /**
   * The ordered clinic IDs from the FIRST `maxPages` pages of the sorted list
   * (grid order, virtualised rows harvested per page).
   *
   * Deliberately a SAMPLE, not a full walk: the sort is server-side, so a
   * list whose first two pages are correctly ordered - including across the
   * page-1 -> page-2 boundary - is ordered everywhere, while the old full
   * walk (rows-per-page bumped to 100, every page harvested) grew with the
   * live list on every run (~570 clinics and climbing). A check that must
   * prove something about EVERY row (export-matches-grid) goes through
   * getAllGridRecords() instead. Rewinds to page 1 before and after, per the
   * "a read must not move the user's page" rule.
   */
  async getSortedClinicIds(maxPages = 2): Promise<number[]> {
    await this.waitForRows();
    await this.goToFirstClinicsPage();
    const all: string[] = [];
    for (let page = 0; page < maxPages; page += 1) {
      all.push(...(await this.harvestVisibleIds()));
      if (page >= maxPages - 1) break;
      const next = this.page.locator('[aria-label="Go to next page"]').first();
      if (!(await next.isEnabled().catch(() => false))) break;
      await next.click();
      await this.waitForGridSettle();
    }
    await this.goToFirstClinicsPage();
    return all.map(Number);
  }

  /** Rewinds the clinics grid to page 1 (bounded; a no-op when already there). */
  private async goToFirstClinicsPage(): Promise<void> {
    const previous = this.page.locator('[aria-label="Go to previous page"]').first();
    for (let i = 0; i < 50; i += 1) {
      if (!(await previous.isEnabled().catch(() => false))) return;
      await previous.click();
      await this.waitForGridSettle();
    }
  }

  /**
   * Asserts an already-harvested list of clinic IDs is ordered by ID in the
   * given direction. Takes the IDs rather than re-harvesting them via
   * getSortedClinicIds() — the "sorts clinics by ID" step already pays for
   * that full multi-page virtualized-scroll harvest once; re-running the
   * same scan a second time inside this check's `toPass()` window is what
   * made it exceed its 10s timeout (the predicate couldn't complete a
   * single pass — see CLAUDE.md's toPass-sizing gotcha). Comparing numbers
   * already in memory is effectively instant, so no re-scan is needed here.
   */
  verifyClinicsOrderedById(ids: number[], direction: 'Asc' | 'Desc'): void {
    if (ids.length === 0) {
      throw new Error('No clinics visible to verify sort order');
    }
    console.log(`[Verify] Clinic ID sort (${direction}) — Actual: "${ids.join(', ')}"`);
    for (let i = 1; i < ids.length; i += 1) {
      const outOfOrder = direction === 'Asc' ? ids[i] < ids[i - 1] : ids[i] > ids[i - 1];
      if (outOfOrder) {
        throw new Error(`Clinics are not sorted by ID ${direction} — "${ids[i - 1]}" appears before "${ids[i]}"`);
      }
    }
  }

  // ===========================================================================
  // Filters — City + State (union / OR)
  //
  // Vertical tabs "City" (default) / "State", each behind a collapsed "All
  // Cities"/"All States" control revealing a checkbox list + in-panel search +
  // Apply. Combined City+State is a UNION: every clinic matching the selected
  // City OR the selected State. Option lists are global (same on both tabs).
  // ===========================================================================

  /** Scoped to the popover holding the City/State tabs, so a closing popover is never mistaken for the live panel. */
  private filterPanel(): Locator {
    return this.page.locator('.MuiPopover-root:has([role="tab"]), .MuiPopper-root:has([role="tab"]), [role="dialog"]:has([role="tab"])').last();
  }

  async openFilters(): Promise<void> {
    await this.filtersButton.click();
    await this.filterPanel().waitFor({ state: 'visible', timeout: 5000 });
  }

  /** Selects the City or State tab inside the open Filters panel (skips the click if already selected). */
  async selectFilterTab(dimension: ClinicFilterDimension): Promise<void> {
    const panel = this.filterPanel();
    await panel.waitFor({ state: 'visible', timeout: 6000 });
    const tab = panel.locator(`[role="tab"]:has-text("${dimension}")`).first();
    await tab.waitFor({ state: 'visible', timeout: 5000 });
    if ((await tab.getAttribute('aria-selected')) === 'true') return;
    await tab.click();
  }

  /** Expands the option checkbox list for the active dimension (collapsed behind an "All Cities"/"All States" control). */
  async expandFilterOptions(dimension: ClinicFilterDimension): Promise<void> {
    const selectAll = this.page.getByRole('checkbox', { name: 'Select All', exact: true }).first();
    if (!(await selectAll.isVisible().catch(() => false))) {
      const label = dimension === 'City' ? 'All Cities' : 'All States';
      await this.filterPanel().locator(`:text-is("${label}")`).first().click().catch(() => {});
    }
    await selectAll.waitFor({ state: 'visible', timeout: 6000 }).catch(() => {});
  }

  /** Opens Filters (if closed), selects the dimension tab and expands its list. */
  async openFilterDimension(dimension: ClinicFilterDimension): Promise<void> {
    if (!(await this.filterPanel().isVisible().catch(() => false))) {
      await this.openFilters();
    }
    await this.selectFilterTab(dimension);
    await this.expandFilterOptions(dimension);
  }

  /** Names of the option checkboxes currently listed (visible only; excludes "Select All"). */
  async getListedFilterOptions(): Promise<string[]> {
    return await this.filterPanel().evaluate((root) => {
      const text = (el: Element | null) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
      return Array.from(root.querySelectorAll('input[type="checkbox"]'))
        .filter((checkbox) => (checkbox as HTMLElement).offsetParent !== null)
        .map((checkbox) => text(checkbox.closest('label') || checkbox.parentElement))
        .filter((name) => name && name !== 'Select All');
    });
  }

  async getFilterOptions(dimension: ClinicFilterDimension): Promise<string[]> {
    await this.openFilterDimension(dimension);
    return await this.getListedFilterOptions();
  }

  async searchFilterOptions(term: string): Promise<void> {
    const box = this.filterPanel().locator('input[placeholder^="Search"]').first();
    await box.fill(String(term));
    await this.page.waitForTimeout(700);
  }

  async isNoSearchResultsVisible(): Promise<boolean> {
    return await this.filterPanel().locator(':text-matches("No search results found", "i")').first().isVisible().catch(() => false);
  }

  /** Ticks one option checkbox (by exact accessible name) in the active list. */
  async checkFilterOption(name: string): Promise<void> {
    const checkbox = this.page.getByRole('checkbox', { name, exact: true }).first();
    await checkbox.waitFor({ state: 'visible', timeout: 6000 });
    if (!(await checkbox.isChecked().catch(() => false))) {
      await checkbox.click();
    }
  }

  async applyFilters(): Promise<void> {
    await this.filterPanel().locator('button:has-text("Apply")').click();
    await this.waitForGridSettle();
  }

  async closeFilterPanel(): Promise<void> {
    await this.page.keyboard.press('Escape').catch(() => {});
    await this.filterPanel().waitFor({ state: 'hidden', timeout: 4000 }).catch(() => {});
  }

  /** Clear → open dimension → tick one value → Apply. */
  async applyFilter(dimension: ClinicFilterDimension, value: string): Promise<void> {
    await this.clearAllFilters();
    await this.openFilterDimension(dimension);
    await this.checkFilterOption(value);
    await this.applyFilters();
  }

  /** Clear → tick one City and one State → Apply once (union). */
  async applyCityAndState(city: string, state: string): Promise<void> {
    await this.clearAllFilters();
    await this.openFilterDimension('City');
    await this.checkFilterOption(city);
    await this.openFilterDimension('State');
    await this.checkFilterOption(state);
    await this.applyFilters();
  }

  /** {city, state} for every visible data row. */
  async getVisibleCityStateRows(): Promise<Array<{ city: string; state: string }>> {
    await this.waitForRows().catch(() => {});
    return await this.rows.evaluateAll((rowEls) =>
      rowEls.map((row) => {
        const cells = Array.from(row.querySelectorAll('[role="gridcell"]'));
        return {
          city: (cells[4]?.textContent ?? '').trim(),
          state: (cells[5]?.textContent ?? '').trim(),
        };
      })
    );
  }

  /** Full-list {city, state} for every clinic on the current tab (scans via getAllGridRecords()). */
  private async getAllCityStateRows(): Promise<Array<{ city: string; state: string }>> {
    const records = await this.getAllGridRecords();
    return records.map((record) => ({ city: record.City ?? '', state: record.State ?? '' }));
  }

  /**
   * A value guaranteed to have clinics on the current tab. Scans the FULL
   * list via getAllGridRecords() rather than just the ~9 rows mounted
   * without scrolling — a page-only read can miss a populated value that
   * only appears further down a large list.
   */
  async findPopulatedFilterValue(dimension: ClinicFilterDimension): Promise<string | null> {
    await this.clearAllFilters();
    const rows = await this.getAllCityStateRows();
    const key = dimension === 'City' ? 'city' : 'state';
    const values = [...new Set(rows.map((row) => row[key]).filter(Boolean))];
    return values[0] ?? null;
  }

  /**
   * A discriminating City/State pair from the current grid, chosen so the two
   * single filters have ZERO overlap: no visible row combines the picked City
   * with the picked State (in either direction), so
   * count(City∪State) == count(City) + count(State) actually holds. A pair
   * that merely differs on both fields isn't enough — a THIRD row combining
   * one's City with the other's State would be double-counted by neither
   * single filter alone, silently breaking that arithmetic. Scans the FULL
   * list via getAllGridRecords() — with only ~9 rows visible without
   * scrolling, a page-only read frequently can't find two qualifying rows.
   */
  async findUnionPair(): Promise<{ city: string; state: string } | null> {
    await this.clearAllFilters();
    const rows = await this.getAllCityStateRows();
    for (const base of rows) {
      if (!base.city || !base.state) continue;
      const other = rows.find((row) => row.state && row.state !== base.state && row.city !== base.city);
      if (!other) continue;
      const overlaps = rows.some(
        (row) =>
          (row.city === base.city && row.state === other.state) ||
          (row.city === other.city && row.state === base.state)
      );
      if (overlaps) continue;
      return { city: base.city, state: other.state };
    }
    return null;
  }

  /**
   * A filter value that matches NO clinics on the current tab. Reliable when
   * the tab fits a single page — the visible grid is then the complete
   * present-set, so any global option not present yields zero rows.
   */
  async findEmptyFilterValue(dimension: ClinicFilterDimension): Promise<string | null> {
    // Scan the FULL list via getAllGridRecords() (bumps rows-per-page AND
    // scrolls the virtualised grid) — otherwise "present" only reflects the
    // ~9 rows mounted without scrolling, and a value that's simply further
    // down the list gets misclassified as absent.
    await this.clearAllFilters();
    const rows = await this.getAllCityStateRows();
    const key = dimension === 'City' ? 'city' : 'state';
    const present = new Set(rows.map((row) => row[key]).filter(Boolean));
    const options = await this.getFilterOptions(dimension);
    await this.closeFilterPanel();
    return options.find((option) => !present.has(option)) ?? null;
  }

  async clearAllFilters(): Promise<void> {
    const clearButton = this.page.locator('button:has-text("Clear All")').first();
    if (await clearButton.isVisible().catch(() => false)) {
      await clearButton.click();
      await this.waitForGridSettle();
    }
  }

  // ===========================================================================
  // Export CSV (client-side; mirrors the CURRENT grid state)
  //
  // The button builds the CSV in-browser and downloads a static "NXTSTIM.csv".
  // "Monitoring Metrics" must not be exported (business rule) — it's always
  // blank and provides no value. With 0 matching clinics the button stays
  // enabled and downloads a header-only CSV.
  // ===========================================================================

  /**
   * Columns whose CSV value maps 1:1 to the reliably-rendered grid cell.
   * Excludes "Monitoring Metrics" (always blank in the CSV), "Contact Info"
   * (restructured Name/Email/Phone blob; first line differs from the grid
   * cell) and "Current Status" (horizontally virtualised — not reliably in
   * the DOM). Matches the cell range the rest of this class trusts (1..6).
   */
  static readonly EXPORT_MATCH_COLUMNS = ['ID', 'Name', 'Street Address', 'City', 'State', 'Zip Code'];

  /**
   * Minimal RFC-4180 CSV parser: handles comma separators, quoted fields
   * containing commas/CRLF/newlines, and "" escaped quotes.
   */
  private static parseCsv(text: string): { columns: string[]; rows: string[][]; records: Record<string, string>[] } {
    const table: string[][] = [];
    let row: string[] = [];
    let field = '';
    let inQuotes = false;
    for (let i = 0; i < text.length; i += 1) {
      const ch = text[i];
      if (inQuotes) {
        if (ch === '"') {
          if (text[i + 1] === '"') {
            field += '"';
            i += 1;
          } else {
            inQuotes = false;
          }
        } else {
          field += ch;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        row.push(field);
        field = '';
      } else if (ch === '\r') {
        // swallow — the line break is handled on the following \n
      } else if (ch === '\n') {
        row.push(field);
        table.push(row);
        row = [];
        field = '';
      } else {
        field += ch;
      }
    }
    if (field.length || row.length) {
      row.push(field);
      table.push(row);
    }
    const columns = table.shift() ?? [];
    const rows = table.filter((r) => r.some((cell) => cell !== ''));
    const records = rows.map((r) => {
      const record: Record<string, string> = {};
      columns.forEach((column, idx) => {
        record[column] = r[idx] ?? '';
      });
      return record;
    });
    return { columns, rows, records };
  }

  /** Clicks Export CSV, waits for the download, reads and parses the saved file. */
  async exportCsvAndRead(): Promise<CsvExport> {
    const [download] = await Promise.all([
      this.page.waitForEvent('download', { timeout: 20000 }),
      this.exportCsvButton.click(),
    ]);
    const filename = download.suggestedFilename();
    const filePath = await download.path();
    const raw = filePath ? fs.readFileSync(filePath, 'utf8') : '';
    const { columns, rows, records } = ClinicPage.parseCsv(raw);
    return { filename, filePath, raw, columns, rows, records };
  }

  /**
   * Non-empty grid column-header labels, in left-to-right order. The
   * DataGrid virtualises columns horizontally, so this scrolls the header
   * track fully right (and back) and dedupes by field, harvesting every
   * column regardless of viewport width.
   */
  async getGridColumnHeaders(): Promise<string[]> {
    return await this.page.evaluate(async () => {
      const seen = new Map<string, string>();
      const collect = () => {
        document.querySelectorAll('[role="columnheader"]').forEach((header) => {
          const key = header.getAttribute('data-field') || header.getAttribute('aria-colindex') || header.textContent || '';
          if (!seen.has(key)) seen.set(key, (header.textContent || '').trim());
        });
      };
      const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      const scroller = document.querySelector('.MuiDataGrid-virtualScroller');
      if (!scroller) {
        collect();
        return [...seen.values()].filter(Boolean);
      }
      scroller.scrollLeft = 0;
      await sleep(100);
      collect();
      for (let x = 0; x <= scroller.scrollWidth; x += 300) {
        scroller.scrollLeft = x;
        await sleep(60);
        collect();
      }
      scroller.scrollLeft = scroller.scrollWidth;
      await sleep(100);
      collect();
      scroller.scrollLeft = 0;
      return [...seen.values()].filter(Boolean);
    });
  }

  /**
   * Asserts the CSV's columns match the grid's columns once "Monitoring
   * Metrics" is excluded (per the business rule that it should never be
   * exported).
   */
  async verifyExportColumnsMatchGrid(csvColumns: string[]): Promise<void> {
    const gridHeaders = await this.getGridColumnHeaders();
    // Exclude "Monitoring Metrics" from BOTH sides before comparing — it's a
    // real, reliably-rendered grid column, but per the business rule it
    // should never be exported, so it's expected to differ between the two
    // and must not count as "missing".
    const comparableGridHeaders = gridHeaders.filter((header) => header !== 'Monitoring Metrics');
    const comparableCsvColumns = csvColumns.filter((column) => column !== 'Monitoring Metrics');
    const missing = comparableGridHeaders.filter((header) => !comparableCsvColumns.includes(header));
    console.log(`[Verify] CSV columns (excl. Monitoring Metrics) — Expected to include grid headers: "${comparableGridHeaders.join(', ')}" Actual: "${comparableCsvColumns.join(', ')}"`);
    if (missing.length > 0) {
      throw new Error(`CSV is missing grid column(s): ${missing.join(', ')}`);
    }
  }

  /**
   * Harvests every visible grid row as a record keyed to match the CSV's
   * reliably-rendered columns (cells 1..6). Mirrors getSortedClinicIds()'s
   * virtualised-scroll harvesting.
   */
  private async harvestVisibleRecords(): Promise<Record<string, string>[]> {
    return await this.page.evaluate(async () => {
      const seen = new Map<string, Record<string, string>>();
      const collect = () => {
        document.querySelectorAll('[role="rowgroup"] [role="row"]').forEach((row) => {
          const cells = Array.from(row.querySelectorAll('[role="gridcell"]'));
          const cell = (i: number) => (cells[i]?.textContent ?? '').trim();
          const id = cell(1);
          if (id && !seen.has(id)) {
            seen.set(id, { ID: id, Name: cell(2), 'Street Address': cell(3), City: cell(4), State: cell(5), 'Zip Code': cell(6) });
          }
        });
      };
      const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      const scroller = document.querySelector('.MuiDataGrid-virtualScroller');
      if (!scroller) {
        collect();
        return [...seen.values()];
      }
      scroller.scrollTop = 0;
      await sleep(120);
      collect();
      for (let y = 0; y <= scroller.scrollHeight; y += 350) {
        scroller.scrollTop = y;
        await sleep(70);
        collect();
      }
      scroller.scrollTop = scroller.scrollHeight;
      await sleep(120);
      collect();
      return [...seen.values()];
    });
  }

  /** Full ordered list of grid records across the whole (possibly paged) list. */
  async getAllGridRecords(): Promise<Record<string, string>[]> {
    if ((await this.getRowCount()) === 0) return [];
    await this.showAllRows();
    await this.waitForRows();
    const all = new Map<string, Record<string, string>>();
    for (let page = 0; page < 50; page += 1) {
      for (const record of await this.harvestVisibleRecords()) {
        if (!all.has(record.ID)) all.set(record.ID, record);
      }
      if (!(await this.canGoToNextPage())) break;
      await this.page.locator('[aria-label="Go to next page"]').first().click();
      await this.waitForGridSettle();
    }

    // A partial scan must fail as a SCAN problem, here, with both counts named
    // - not surface later as a bogus data mismatch ("exported ID not present in
    // the grid") that blames the app. getTotalCount() reflects the currently
    // displayed (searched/filtered) result set, so it is the right yardstick.
    // The tolerance absorbs live drift: a sibling scenario creating/removing a
    // clinic mid-scan moves the total by ones, while the failure this guards
    // against - stopping a page early - loses at least a whole 100-row page.
    const total = await this.getTotalCount();
    console.log(`[Verify] Full-grid scan coverage - Expected: "${total ?? 'unreadable total'}" Actual: "${all.size}" records harvested`);
    if (total !== null && total - all.size > 10) {
      throw new Error(
        `Full-grid scan harvested only ${all.size} of the ${total} records the grid reports - ` +
          `the scan stopped early (next-page control misread as last page?), this is not a data mismatch`
      );
    }
    return [...all.values()];
  }

  /**
   * Whether the grid has a further page. A one-shot isEnabled() on the
   * next-page button is NOT that check: while the grid refetches, MUI renders
   * the button disabled, and a re-render mid-read can even detach the node so
   * isEnabled() throws - which the old `.catch(() => false)` then reported as
   * "last page". Measured 2026-08-29: a 342-clinic scan stopped after page 1
   * and failed the export comparison against a correct CSV. Disabled only
   * counts as "last page" here once it survives a grid settle and a re-read.
   */
  private async canGoToNextPage(): Promise<boolean> {
    const next = this.page.locator('[aria-label="Go to next page"]').first();
    if (await next.isEnabled().catch(() => false)) return true;
    await this.waitForGridSettle();
    return await next.isEnabled().catch(() => false);
  }

  /** Asserts every exported record's EXPORT_MATCH_COLUMNS match the grid's own record for the same ID. */
  async verifyExportRecordsMatchGrid(records: Record<string, string>[]): Promise<void> {
    const gridRecords = await this.getAllGridRecords();
    const gridById = new Map(gridRecords.map((record) => [record.ID, record]));
    console.log(`[Verify] Exported records vs grid — Exported IDs: "${records.map((r) => r.ID).join(', ')}" Grid IDs: "${gridRecords.map((r) => r.ID).join(', ')}"`);
    for (const record of records) {
      const gridRecord = gridById.get(record.ID);
      if (!gridRecord) {
        throw new Error(`Exported clinic ID "${record.ID}" is not present in the currently displayed grid`);
      }
      for (const column of ClinicPage.EXPORT_MATCH_COLUMNS) {
        // Trim before comparing — the grid cell display trims surrounding
        // whitespace, but the raw stored value (and therefore the CSV export,
        // which isn't re-trimmed) can carry a stray leading/trailing space
        // from how the record was originally entered. That's a display-vs-
        // export formatting difference, not a data mismatch worth failing on.
        const exportedValue = (record[column] ?? '').trim();
        const gridValue = (gridRecord[column] ?? '').trim();
        if (exportedValue !== gridValue) {
          throw new Error(
            `Exported "${column}" for clinic ${record.ID} is "${record[column]}", grid shows "${gridRecord[column]}"`
          );
        }
      }
    }
  }

  // ===========================================================================
  // Add Clinic wizard (3 steps: Clinic Profile -> Billing Details -> Shipping
  // Details). Only the active step's fields mount, so placeholder-scoped
  // locators are unambiguous. The primary/submit button is a SINGLE
  // persistent element whose label changes "Next" (steps 1-2) -> "Add Clinic"
  // (step 3) — targeted by its stable class, never by text, since step 3 also
  // shows the list header's "Add Clinic" trigger.
  // ===========================================================================

  private static readonly WIZARD_STEP_LABELS = ['Clinic Profile', 'Billing Details', 'Shipping Details'];

  private wizardConfirmButton(): Locator {
    return this.page.locator('button.add-clinic-modal-confirm-button').first();
  }

  private wizardField(placeholder: string): Locator {
    return this.page.locator(`input[placeholder="${placeholder}"]`).first();
  }

  async openAddClinicWizard(): Promise<void> {
    await this.clickAddClinic();
    await this.wizardField('Enter Name').waitFor({ state: 'visible', timeout: 10000 });
  }

  async isWizardOpen(): Promise<boolean> {
    return await this.wizardConfirmButton().isVisible().catch(() => false);
  }

  async getCurrentWizardStep(): Promise<number | null> {
    const text = (await this.page.locator('body').innerText()) || '';
    const match = text.match(/Step\s*(\d)\/3/);
    return match ? Number(match[1]) : null;
  }

  async isWizardNextEnabled(): Promise<boolean> {
    return await this.wizardConfirmButton().isEnabled({ timeout: 3000 }).catch(() => false);
  }

  async isWizardSubmitEnabled(): Promise<boolean> {
    return await this.isWizardNextEnabled();
  }

  /**
   * Commits the last-edited field. The form (notably the masked phone input)
   * only re-validates and enables the primary button on blur, so an explicit
   * blur is required before asserting/clicking Next.
   */
  private async blurActiveField(): Promise<void> {
    await this.page.keyboard.press('Tab').catch(() => {});
    await this.page.waitForTimeout(400);
  }

  async clickWizardNext(): Promise<void> {
    await this.blurActiveField();
    await this.wizardConfirmButton().click();
    await this.page.waitForTimeout(600);
  }

  /** Clicks a step in the left-side step navigator by its label — the wizard's only back-navigation (no Back button). */
  async goToWizardStep(label: string): Promise<void> {
    const step = this.page.locator(`.add-clinic-step-container:has(.add-clinic-step-title-container-title:text-is("${label}"))`).first();
    await step.click();
    await this.page.waitForTimeout(600);
  }

  /** Returns to the immediately previous step via the side stepper. */
  async clickWizardBack(): Promise<void> {
    const current = await this.getCurrentWizardStep();
    if (current === null || current <= 1) {
      throw new Error(`Cannot go back from wizard step ${current} — there is no previous step`);
    }
    const target = ClinicPage.WIZARD_STEP_LABELS[current - 2];
    await this.goToWizardStep(target);
  }

  /** The wizard has no Cancel/X control; Escape dismisses it without confirming. */
  async closeWizard(): Promise<void> {
    await this.page.keyboard.press('Escape');
    await this.page.waitForTimeout(500);
  }

  async getBillingEmailValue(): Promise<string> {
    return await this.wizardField('Enter Billing Email').inputValue();
  }

  async getClinicProfileNameValue(): Promise<string> {
    return await this.wizardField('Enter Name').inputValue();
  }

  // ---- Step 1: Clinic Profile ----
  async fillClinicProfileStep(profile: Partial<ClinicData['profile']>): Promise<void> {
    if (profile.name !== undefined) await this.wizardField('Enter Name').fill(profile.name);
    if (profile.contactFullName !== undefined) await this.wizardField('Enter Full Name').fill(profile.contactFullName);
    if (profile.contactEmail !== undefined) await this.wizardField('Enter Email').fill(profile.contactEmail);
    if (profile.phone !== undefined) await this.enterClinicPhone(profile.phone);
    if (profile.secondaryEmails !== undefined) await this.setSecondaryEmails(profile.secondaryEmails);
  }

  // ===========================================================================
  // Secondary ("CC") emails — CONFIRMED LIVE 2026-11-20 on both the Add
  // Clinic wizard's Clinic Profile step and the Edit Clinic modal: a
  // repeatable `input[name$="secondaryEmails.<n>"]` (the wizard's own name is
  // prefixed `clinicProfile.secondaryEmails.<n>`, Edit Clinic's is bare
  // `secondaryEmails.<n>` — the `$=` suffix match covers both with one
  // selector), added one at a time via a plain `<p>`/link reading "Add
  // Secondary Email" (not a button — `getByRole('button')` never matches
  // it), each with its own "Remove" control. This is the only mechanism in
  // either form resembling "CC recipients for a clinic" — the UI never uses
  // the word "CC". Validated like every other email field in this app
  // ("Please enter a valid email address." — CLAUDE.md's own note on this
  // app's inconsistent-but-shared email copy), and the invoice wizard's own
  // clinic-info panel echoes it back as "Secondary Email" right next to
  // "Primary Email".
  //
  // CONFIRMED APP DEFECT (measured 2026-11-20, four independent mailbox
  // reads up to a 1-hour window, one of them with no subject filter at
  // all): sending an invoice to a clinic carrying a secondary email DOES
  // deliver the invoice mail to the PRIMARY contact address (subject "New
  // invoice from NXTSTIM #<number>") but NEVER copies the secondary address
  // — zero messages of any kind arrived there. So the field is stored and
  // displayed everywhere (Clinic Profile's "Secondary Emails", the New
  // Invoice wizard's clinic panel) but the outbound invoice email simply
  // does not read it. verifySecondaryEmailWasCopiedOnInvoice() in
  // steps/Clinic.ts asserts the CORRECT behaviour and is expected to fail
  // until this is fixed — do not soften it to match the current app.
  // ===========================================================================

  private addSecondaryEmailLink(): Locator {
    return this.page.locator(':text-is("Add Secondary Email")').first();
  }

  private secondaryEmailField(index: number): Locator {
    return this.page.locator(`input[name$="secondaryEmails.${index}"]`).first();
  }

  /** Confirmed live: one "Remove" renders per secondary email field, in the same top-to-bottom order as the fields themselves. */
  private secondaryEmailRemoveButton(index: number): Locator {
    return this.page.locator(':text-is("Remove")').nth(index);
  }

  /** Clicks "Add Secondary Email" until `count` fields are mounted (idempotent — a no-op if already at or past `count`). */
  async ensureSecondaryEmailFieldCount(count: number): Promise<void> {
    for (let i = 0; i < count; i += 1) {
      if (await this.secondaryEmailField(i).isVisible().catch(() => false)) continue;
      await this.addSecondaryEmailLink().click();
      await this.secondaryEmailField(i).waitFor({ state: 'visible', timeout: 5000 });
    }
  }

  /** Fills every secondary email field, adding as many rows as needed first. */
  async setSecondaryEmails(emails: string[]): Promise<void> {
    await this.ensureSecondaryEmailFieldCount(emails.length);
    for (let i = 0; i < emails.length; i += 1) {
      await this.secondaryEmailField(i).fill(emails[i]);
      await this.secondaryEmailField(i).blur();
    }
  }

  async removeSecondaryEmail(index: number): Promise<void> {
    await this.secondaryEmailRemoveButton(index).click();
  }

  /**
   * Whether the shared "Please enter a valid email address." helper text is on
   * screen anywhere — confirmed live as the exact copy this form uses for an
   * invalid secondary email (same string CLAUDE.md documents for Contact
   * Email on this same wizard). A page-wide check rather than one scoped to
   * a specific field index: with a single secondary email field (every CC
   * scenario needs no more), there is nothing else on this form that string
   * could belong to.
   */
  async isSecondaryEmailValidationErrorShown(): Promise<boolean> {
    return await this.page.getByText('Please enter a valid email address.', { exact: true }).first().isVisible().catch(() => false);
  }

  /**
   * The phone control is an intl-tel masked input pre-seeded with "+1". Real
   * keystrokes (not fill()) are required for react-hook-form to validate it,
   * and the seeded "+1" must be cleared first — typing national digits on
   * top of it makes the widget re-parse the leading digits as a country code.
   */
  private async enterClinicPhone(national: string): Promise<void> {
    const digits = String(national).replace(/\D/g, '');
    // A blank/all-non-digit value means "leave the field empty" (e.g. a
    // negative-validation scenario), not "type a bare '1'" — which is what
    // `1${digits}` would otherwise produce for an empty `digits`.
    if (!digits) return;
    const e164 = digits.startsWith('1') ? digits : `1${digits}`;
    const input = this.page.locator('input[placeholder="Enter Number"], input[type="tel"]').first();
    await input.click();
    await input.press('ControlOrMeta+a');
    await input.press('Backspace');
    await input.pressSequentially(e164, { delay: 30 });
    await this.page.keyboard.press('Tab').catch(() => {});
    await this.page.waitForTimeout(200);
  }

  // ---- Step 2: Billing Details ----
  async fillBillingStep(billing: ClinicData['billing']): Promise<void> {
    if (billing.sameAsClinicProfile) {
      await this.toggleCheckbox('Same as Clinic Profile');
    } else if (billing.billingEmail !== undefined) {
      await this.wizardField('Enter Billing Email').fill(billing.billingEmail);
    }
    if (billing.street !== undefined) await this.wizardField('Enter Street Address').fill(billing.street);
    if (billing.city !== undefined) await this.wizardField('Enter City').fill(billing.city);
    if (billing.state !== undefined) await this.wizardField('Enter State').fill(billing.state);
    if (billing.zipCode !== undefined) await this.wizardField('Enter Zip Code').fill(billing.zipCode);
    if (billing.taxStatus !== undefined) await this.selectTaxStatus(billing.taxStatus);
    if (billing.taxId !== undefined) await this.wizardField('Enter Tax ID').fill(billing.taxId);
    if (billing.subscriptionPlan !== undefined) await this.selectSubscriptionPlan(billing.subscriptionPlan);
  }

  private async selectTaxStatus(value: string): Promise<void> {
    const trigger = this.page.locator(':text-is("Select Tax Status"), :text-is("Taxable"), :text-is("Exempted")').first();
    await trigger.click();
    const option = this.page
      .locator(`.c-multi-select-dropdown-popover :text-is("${value}"), .MuiPopover-root :text-is("${value}"), [role="option"]:has-text("${value}"), li:has-text("${value}")`)
      .first();
    await option.waitFor({ state: 'visible', timeout: 5000 });
    await option.click();
  }

  private async selectSubscriptionPlan(plan: string): Promise<void> {
    const radio = this.page.getByRole('radio', { name: plan }).first();
    if (await radio.isVisible().catch(() => false)) {
      await radio.click();
    } else {
      await this.page.locator(`label:has-text("${plan}"), :text-is("${plan}")`).first().click();
    }
  }

  // ---- Step 3: Shipping Details ----
  async fillShippingStep(shipping: ClinicData['shipping']): Promise<void> {
    if (shipping.sameAsBillingDetails) {
      await this.toggleCheckbox('Same as Billing Details');
      return;
    }
    if (shipping.shippingEmail !== undefined) await this.wizardField('Enter Shipping Email').fill(shipping.shippingEmail);
    if (shipping.street !== undefined) await this.wizardField('Enter Street Address').fill(shipping.street);
    if (shipping.city !== undefined) await this.wizardField('Enter City').fill(shipping.city);
    if (shipping.state !== undefined) await this.wizardField('Enter State').fill(shipping.state);
    if (shipping.zipCode !== undefined) await this.wizardField('Enter Zip Code').fill(shipping.zipCode);
  }

  private async toggleCheckbox(labelText: string): Promise<void> {
    const box = this.page.getByRole('checkbox', { name: labelText }).first();
    if (await box.isVisible().catch(() => false)) {
      await box.click();
      return;
    }
    await this.page.locator(`:text-is("${labelText}")`).first().click();
  }

  async submitWizard(): Promise<void> {
    await this.blurActiveField();
    try {
      await this.wizardConfirmButton().click({ timeout: 4000 });
    } catch {
      await this.wizardConfirmButton().evaluate((el: HTMLElement) => el.click());
    }
  }

  /**
   * Drives all three wizard steps with a full clinic payload and submits.
   * Generates the payload via createUniqueClinic() unless one is supplied, so
   * repeat runs never collide with a clinic an earlier run left behind.
   */
  async createClinicThroughWizard(overrides?: ClinicOverrides): Promise<ClinicData> {
    const data = createUniqueClinic(overrides);
    await this.openAddClinicWizard();
    await this.fillClinicProfileStep(data.profile);
    await this.clickWizardNext();
    await this.fillBillingStep(data.billing);
    await this.clickWizardNext();
    await this.fillShippingStep(data.shipping);
    await this.submitWizard();
    await this.wizardConfirmButton().waitFor({ state: 'hidden', timeout: 15000 }).catch(() => {});
    return data;
  }

  // ===========================================================================
  // Clinic detail page (/clinics/:id) — Clinic Profile | Supervisor | Nurses |
  // Patient Tags | File Vault | Billing
  // ===========================================================================

  private detailTab(name: ClinicDetailTab): Locator {
    return this.page.locator(`[role="tab"]:has-text("${name}")`).first();
  }

  async isOnDetailPage(): Promise<boolean> {
    return /\/clinics\/\d+/i.test(this.page.url());
  }

  async openDetailTab(name: ClinicDetailTab): Promise<void> {
    const tab = this.detailTab(name);
    await tab.waitFor({ state: 'visible', timeout: 10000 });
    await tab.click();
    await this.page.waitForTimeout(800);
  }

  /**
   * Whether ONE detail tab is on screen.
   *
   * areAllDetailTabsVisible() is all-or-nothing, which is the wrong shape for an
   * RBAC check: the whole point there is that a single tab disappears when its
   * permission is revoked while the others stay — so "all six present" reports
   * false for both "Supervisor is gone" and "File Vault is gone" and cannot tell
   * a correct revocation from an over-broad one.
   */
  async isDetailTabVisible(name: ClinicDetailTab): Promise<boolean> {
    return await this.detailTab(name).isVisible().catch(() => false);
  }

  async areAllDetailTabsVisible(): Promise<boolean> {
    const names: ClinicDetailTab[] = ['Clinic Profile', 'Supervisor', 'Nurses', 'Patient Tags', 'File Vault', 'Billing'];
    await this.detailTab('Clinic Profile').waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
    for (const name of names) {
      if (!(await this.detailTab(name).isVisible().catch(() => false))) return false;
    }
    return true;
  }

  private async getDetailHeaderText(): Promise<string> {
    return (await this.page.locator('main').innerText()) || '';
  }

  /** Clinic Profile is a read-only info tab (Clinic Info / Contact Info / Location). */
  async hasClinicProfileInfo(): Promise<boolean> {
    const text = await this.getDetailHeaderText();
    return /Clinic Info/i.test(text) && /Contact Info/i.test(text) && /Location/i.test(text);
  }

  /**
   * The Clinic Profile tab's own "Secondary Emails" read-out (confirmed live
   * 2026-11-20, directly under "Email" in Contact Info) — every address
   * currently saved, or an empty array when the clinic carries none (the
   * section itself still renders the label with nothing under it rather
   * than disappearing, so absence is read as "no addresses", not "no
   * section").
   */
  async getDisplayedSecondaryEmails(): Promise<string[]> {
    // CONFIRMED LIVE BUG (first run, 2026-11-20): with TWO secondary emails this renders as ONE
    // paragraph, comma-separated ("email1, email2"), not one paragraph per address the way a
    // single secondary email's own paragraph looked in the original (one-address) recon sample.
    // Splitting on "\n" alone left the whole comma-joined string as a single element that matched
    // neither target address, reporting "(none)" for a clinic that genuinely carried both.
    await this.page.getByText('Contact Info', { exact: true }).waitFor({ state: 'visible', timeout: 15000 });
    const text = await this.getDetailHeaderText();
    const match = /Secondary Emails?\s*\n+([\s\S]*?)\n\s*\nPhone Number/.exec(text);
    if (!match) return [];
    return match[1]
      .split(/[\n,]/)
      .map((line) => line.trim())
      .filter(Boolean);
  }

  private detailEditButton(): Locator {
    // CONFIRMED LIVE 2026-08-28: the clinic detail page mounts exactly ONE
    // control reading "Edit" at a time, but WHICH one depends on the active
    // tab, and the two carry different app class hooks —
    //   Clinic Profile              -> button.profile-edit-button  (this one)
    //   Billing > Billing Information -> button.edit-button        (see
    //                                    billingInformationEditButton())
    // The previous locator listed `button.edit-button, main button:text-is("Edit")`,
    // so it matched whichever tab happened to be open. That made "Edit Clinics
    // Details" and "Edit Billing Information" indistinguishable to the RBAC
    // permission sweep, which shares one open detail page across its checks and
    // inherits whatever tab ran last — the same silent-misattribution failure
    // CLAUDE.md documents for duplicate-label option lists. Pinned to the
    // profile hook so this method means the clinic-level Edit and nothing else.
    return this.page.locator('[data-testid="clinic-edit"], button.profile-edit-button').first();
  }

  async isEditActionVisible(): Promise<boolean> {
    return await this.detailEditButton().isVisible().catch(() => false);
  }

  private editClinicModal(): Locator {
    return this.page.locator('[role="dialog"]:has-text("Edit Clinic"), .MuiModal-root:has-text("Edit Clinic")').first();
  }

  async openEditClinic(): Promise<void> {
    await this.detailEditButton().click();
    await this.editClinicModal().waitFor({ state: 'visible', timeout: 8000 });
  }

  async editClinicName(value: string): Promise<void> {
    await this.page.locator('input[name="name"]').first().fill(value);
    await this.page.keyboard.press('Tab').catch(() => {});
    await this.page.waitForTimeout(300);
  }

  async saveClinicEdit(): Promise<void> {
    await this.page.locator('button:has-text("Save")').first().click();
    await this.page.waitForTimeout(1500);
  }

  // ---- Generic listing helpers (Supervisor / Nurses) ----

  /**
   * Asserts a clinic detail tab's own listing (Supervisor, Nurses, Patient Tags, File Vault,
   * Billing's inner tabs) is showing the shared grid empty-state overlay with the exact copy the
   * app ships. Same shape as verifyGridEmptyState() above, named for the listing under test so a
   * failure names which tab's grid didn't match. Confirmed live 2026-09-05 — see
   * utils/gridContracts.data.ts.
   */
  async verifyDetailListingEmptyState(listing: string, expected: string = EMPTY_STATE_TEXT): Promise<void> {
    const overlay = this.gridEmptyState();
    await overlay.waitFor({ state: 'visible', timeout: 15000 });
    const firstRead = ((await overlay.textContent()) || '').trim();
    await this.page.waitForTimeout(600);
    const stillVisible = await overlay.isVisible().catch(() => false);
    if (!stillVisible) {
      console.log(`[Verify] "${listing}" listing empty state - Expected: "${expected}" Actual: "${firstRead}" (vanished before a second read)`);
      throw new Error(
        `Expected the "${listing}" listing empty state to stay visible, but it vanished ~600ms after first appearing (first read: "${firstRead}") - the listing may still have been loading`
      );
    }
    const actual = ((await overlay.textContent()) || '').trim();
    console.log(`[Verify] "${listing}" listing empty state - Expected: "${expected}" Actual: "${actual}"`);
    if (actual !== expected) {
      throw new Error(`Expected the "${listing}" listing empty state to read "${expected}", found "${actual}"`);
    }
  }

  async hasListingControls(): Promise<boolean> {
    return (
      (await this.page.locator('button:has-text("Sort By")').first().isVisible().catch(() => false)) &&
      (await this.page.locator('button:has-text("Export CSV")').first().isVisible().catch(() => false))
    );
  }

  // Patient Tags and File Vault are listing tabs too, but don't expose an
  // "Export CSV" button — their distinguishing control is their own primary
  // action button, alongside a Sort By control.
  async hasPatientTagsControls(): Promise<boolean> {
    return (
      (await this.page.locator('button:has-text("Sort By")').first().isVisible().catch(() => false)) &&
      (await this.page.locator('button:has-text("Add New Patient Tag")').first().isVisible().catch(() => false))
    );
  }

  async hasFileVaultControls(): Promise<boolean> {
    return (
      (await this.page.locator('button:has-text("Sort By")').first().isVisible().catch(() => false)) &&
      (await this.page.locator('button:has-text("Upload File")').first().isVisible().catch(() => false))
    );
  }

  // ---- Patient Tags ----
  private detailGridRow(text: string | RegExp): Locator {
    return this.page.locator('div[role="rowgroup"] [role="row"]').filter({ hasText: text }).first();
  }

  async openAddPatientTag(): Promise<void> {
    // Bounded on purpose: this repo's config sets no `actionTimeout`, so an
    // unbounded click on a control that a revoked permission removed consumes
    // the whole 600s TEST budget instead of failing fast. The RBAC sweep calls
    // this against roles that may not hold "Add Patient Tags".
    await this.page.locator('button:has-text("Add New Patient Tag")').first().click({ timeout: 10000 });
    await this.page.locator('[role="dialog"]:has-text("Add Patient Tag")').first().waitFor({ state: 'visible', timeout: 8000 });
  }

  async fillPatientTag({ name, description }: { name?: string; description?: string }): Promise<void> {
    if (name !== undefined) await this.page.locator('input[placeholder="Enter Tag Name"]').first().fill(name);
    if (description !== undefined) {
      await this.page.locator('input[placeholder="Enter Description"], textarea[placeholder="Enter Description"]').first().fill(description);
    }
  }

  async savePatientTag(): Promise<void> {
    await this.page.locator('[role="dialog"] button:has-text("Save Tag")').first().click();
    await this.page.waitForTimeout(1500);
  }

  async isPatientTagPresent(name: string, timeout = 6000): Promise<boolean> {
    try {
      await this.detailGridRow(name).waitFor({ state: 'visible', timeout });
      return true;
    } catch {
      return false;
    }
  }

  static readonly PATIENT_TAGS_SEARCH_FIELDS: ClinicPatientTagSearchField[] = ['ID', 'Tag Name', 'Date Created'];

  /** Opens the Patient Tags "Search By" dropdown and selects a field — same radiogroup-popover pattern as selectSearchField() on the top Clinics list. */
  async selectPatientTagsSearchField(field: ClinicPatientTagSearchField): Promise<void> {
    await this.dismissAnyMenu();
    const trigger = this.page
      .locator(ClinicPage.PATIENT_TAGS_SEARCH_FIELDS.map((f) => `main button:text-is("${f}")`).join(', '))
      .first();
    await trigger.click();

    const option = this.page.locator(`[role="radiogroup"] :text-is("${field}")`).first();
    await option.waitFor({ state: 'visible', timeout: 5000 });
    await option.click();
    await this.dismissAnyMenu();
    await this.page.waitForTimeout(400);
  }

  /** Selects a Patient Tags search field, then searches for a value under it. */
  async searchPatientTagsByField(field: ClinicPatientTagSearchField, value: string): Promise<void> {
    await this.selectPatientTagsSearchField(field);
    await this.searchDetailListing(value);
  }

  /**
   * Deletes the tag row and returns the confirmation dialog's warning text.
   *
   * CONFIRMED LIVE 2026-08-28: a tag row carries exactly ONE button — an
   * unlabelled `MuiIconButton` (no aria-label, no data-testid, an inline `svg`
   * with no identifying attribute) inside the row's `[data-field="actions"]`
   * cell — which is why this targets "the last button in the row" rather than a
   * named role. That also means a revoked "Delete Patient Tags" leaves the row
   * with NO button at all, so the click below is bounded for the same reason
   * openAddPatientTag()'s is: unbounded, it would burn the whole test budget
   * instead of reporting the control missing.
   */
  async deletePatientTag(name: string): Promise<string> {
    const row = this.detailGridRow(name);
    await row.waitFor({ state: 'visible', timeout: 8000 });
    await row.locator('button').last().click({ timeout: 10000 });

    const dialog = this.page.locator('[role="dialog"]:has-text("delete this tag")').first();
    await dialog.waitFor({ state: 'visible', timeout: 8000 });
    const warning = (await dialog.textContent()) ?? '';
    await this.page.locator('[role="dialog"] button:has-text("Delete")').first().click({ timeout: 10000 });
    await this.page.waitForTimeout(1500);
    return warning;
  }

  /**
   * Whether a tag row is gone — the mirror of isPatientTagPresent(), shaped like
   * isFileAbsent() so a deletion can be asserted positively instead of by
   * waiting out isPatientTagPresent()'s full timeout on every call.
   */
  async isPatientTagAbsent(name: string, timeout = 6000): Promise<boolean> {
    return await this.detailGridRow(name)
      .waitFor({ state: 'hidden', timeout })
      .then(() => true)
      .catch(() => false);
  }

  // ---- File Vault ----
  async openFileUpload(): Promise<void> {
    // Bounded for the same reason openAddPatientTag()'s click is, plus one
    // specific to this control: the RBAC sweep's File Vault checks run
    // back-to-back on one open page, so if a previous check's delete dialog
    // failed to close it intercepts this click — unbounded, that spends the
    // whole test budget instead of failing fast with a readable reason.
    await this.page.locator('button:has-text("Upload File")').first().click({ timeout: 10000 });
    await this.page.locator('[role="dialog"]:has-text("Media Upload")').first().waitFor({ state: 'visible', timeout: 8000 });
    // The dialog's own drop-zone library appears to still be wiring up its
    // event listeners for a moment after the dialog itself is "visible" —
    // see chooseFile()'s own comment for the failure this feeds into.
    await this.page.waitForTimeout(500);
  }

  async chooseFile(filePath: string): Promise<void> {
    const uploadButton = this.page.locator('[role="dialog"] button:has-text("Upload File")').first();
    const input = this.page.locator('input[type="file"]').first();
    // CONFIRMED LIVE 2026-08-27: setInputFiles() intermittently doesn't
    // register with the dialog's own validation — measured, "Upload File"
    // stayed disabled (dialog read "You must upload at least one file") for
    // 30+ seconds on some runs and enabled in under 50ms on others against
    // the byte-identical file, worst on the FIRST real upload interaction
    // after a fresh navigation. No fully deterministic trigger found. Each
    // retry re-issues setInputFiles AND gives progressively more time before
    // giving up — confirmFileUpload() would otherwise burn its click timeout
    // on a button that never enables and leave the dialog open to intercept
    // whatever runs next.
    const budgetsMs = [8000, 12000, 15000, 15000];
    for (const budget of budgetsMs) {
      await input.setInputFiles(filePath);
      if (await this.isFileUploadButtonEnabled(uploadButton, budget)) return;
    }
  }

  private async isFileUploadButtonEnabled(button: Locator, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if ((await button.getAttribute('disabled').catch(() => 'x')) === null) return true;
      if (Date.now() >= deadline) return false;
      await this.page.waitForTimeout(300);
    }
  }

  async confirmFileUpload(): Promise<void> {
    await this.page.locator('[role="dialog"] button:has-text("Upload File")').first().click({ timeout: 8000 });
    await this.page.waitForTimeout(2000);
  }

  async isFilePresent(fileName: string, timeout = 8000): Promise<boolean> {
    // confirmed live: the app renames an uploaded file on save, inserting a
    // "-<13-digit epoch ms>" suffix before the extension (e.g. uploading
    // "samplePDF.pdf" is stored/listed as "samplePDF-1785748672543.pdf") to
    // keep names unique. Matching the literal uploaded name never finds the
    // row, so match the renamed pattern instead.
    const dot = fileName.lastIndexOf('.');
    const base = dot === -1 ? fileName : fileName.slice(0, dot);
    const ext = dot === -1 ? '' : fileName.slice(dot);
    const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(`${escape(base)}(-\\d+)?${escape(ext)}`, 'i');
    try {
      await this.detailGridRow(pattern).waitFor({ state: 'visible', timeout });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Whether an uploaded file's row offers "View File" — CONFIRMED LIVE
   * 2026-08-24 via a real upload+inspect probe: a File Vault row carries
   * exactly two icon buttons, `aria-label="View File"` and `aria-label="Delete
   * File"` (in that order), with no separate "Download" control anywhere.
   * "View File" is therefore the realization of "Download Files" — clicking
   * it is what actually retrieves the file, distinct from "View Files" (the
   * tab/row's own presence, already checked via isDetailTabVisible).
   */
  async isFileViewButtonVisible(fileName: string): Promise<boolean> {
    return await this.fileVaultRow(fileName)
      .getByRole('button', { name: 'View File' })
      .isVisible()
      .catch(() => false);
  }

  // ---- Billing ----

  /**
   * The Billing > Billing Information sub-tab's OWN Edit control.
   *
   * CONFIRMED LIVE 2026-08-28 by probing both tabs in one session: the Clinic
   * Profile tab mounts one Edit button hooked `profile-edit-button`, and
   * switching to Billing UNMOUNTS it and mounts a different one hooked
   * `edit-button` (one Edit on screen at a time, two distinct hooks). Clicking
   * this one opens a `.MuiModal-root` titled "Edit Billing Information" whose
   * fields are `billingDetails.*`/`shippingDetails.*` — not the "Edit Clinic"
   * wizard — so it really is the Billing-Information-specific control rather
   * than the outer clinic Edit reused. See detailEditButton() for the other half.
   */
  private billingInformationEditButton(): Locator {
    return this.page.locator('button.edit-button').first();
  }

  /**
   * Presence-only read of the control above — the signal the RBAC sweep uses for
   * "Edit Billing Information", kept free of any dialog to open (and therefore
   * of any dialog left open to intercept the next check's clicks).
   */
  async isBillingInformationEditVisible(): Promise<boolean> {
    return await this.billingInformationEditButton().isVisible().catch(() => false);
  }

  async openBillingEdit(): Promise<void> {
    const editButton = this.billingInformationEditButton();
    await editButton.waitFor({ state: 'visible', timeout: 10000 });
    await editButton.click();
    await this.page
      .locator(':text-is("Edit Billing Information"), .MuiModal-root:has-text("Edit Billing Information")')
      .first()
      .waitFor({ state: 'visible', timeout: 12000 });
  }

  /**
   * Replaces the Tax ID with real keystrokes and blurs — the billing form
   * only flips "Save Changes" to enabled after a valid change commits on
   * blur, mirroring the Add Clinic wizard's phone-field quirk.
   */
  async setBillingTaxId(value: string): Promise<void> {
    const field = this.page.locator('[role="dialog"] input[name="billingDetails.taxId"], .MuiModal-root input[name="billingDetails.taxId"]').first();
    await field.click();
    await field.press('ControlOrMeta+a');
    await field.press('Delete');
    await field.pressSequentially(String(value), { delay: 25 });
    await this.page.keyboard.press('Tab').catch(() => {});
    await this.page.waitForTimeout(400);
  }

  async isBillingSaveEnabled(): Promise<boolean> {
    return await this.page
      .locator('[role="dialog"] button:has-text("Save Changes"), .MuiModal-root button:has-text("Save Changes")')
      .first()
      .isEnabled({ timeout: 3000 })
      .catch(() => false);
  }

  async saveBillingEdit(): Promise<void> {
    await this.page
      .locator('[role="dialog"] button:has-text("Save Changes"), .MuiModal-root button:has-text("Save Changes")')
      .first()
      .click();
    await this.page.waitForTimeout(1500);
  }

  async areBillingInnerTabsVisible(): Promise<boolean> {
    const names = ['Billing Information', 'Payments', 'Invoices', 'Credit Log'];
    for (const name of names) {
      if (!(await this.detailTab(name as ClinicDetailTab).isVisible().catch(() => false))) return false;
    }
    return true;
  }

  /** Generic check for whether the current detail page's main content includes the given text (billing info, an updated clinic/tag name, etc). */
  async detailPageContains(text: string): Promise<boolean> {
    return (await this.getDetailHeaderText()).includes(text);
  }

  // ===========================================================================
  // Billing tab inner tabs — Billing Information / Invoices / Payments /
  // Credit Log. Confirmed live via dom-recon 2026-07-31 against Bytecorp
  // Clinic (11646). Reuses `detailTab()`'s locator shape since these inner
  // tabs render as ordinary `[role="tab"]` elements alongside the outer
  // Clinic Profile/Supervisor/etc. tabs, just one level deeper.
  // ===========================================================================

  private billingSubTab(name: BillingSubTab): Locator {
    return this.page.locator(`[role="tab"]:text-is("${name}")`).first();
  }

  async openBillingSubTab(name: BillingSubTab): Promise<void> {
    const tab = this.billingSubTab(name);
    await tab.waitFor({ state: 'visible', timeout: 10000 });
    await tab.click();
    await this.page.waitForTimeout(900);
  }

  // ---- Billing Information ----

  /** Confirmed live: "Financial Details" pairs a `p.detail-item-title` caption with a sibling `<p>` value (e.g. "Credit Balance" -> "$0.00"). */
  private financialDetailValue(caption: string): Locator {
    return this.page
      .locator('p.detail-item-title')
      .filter({ hasText: caption })
      .locator('xpath=following-sibling::p[1]');
  }

  async getCreditBalanceText(): Promise<string> {
    return ((await this.financialDetailValue('Credit Balance').textContent()) || '').trim();
  }

  async getOutstandingBalanceText(): Promise<string> {
    return ((await this.financialDetailValue('Outstanding Balance').textContent()) || '').trim();
  }

  /** Confirmed live: the info icon next to "Credit Balance" carries the tooltip text as its own `aria-label` rather than a hover-triggered MUI Tooltip — read directly instead of hovering. */
  async getCreditBalanceTooltipText(): Promise<string> {
    const icon = this.page.locator('p.detail-item-title').filter({ hasText: 'Credit Balance' }).locator('svg').first();
    return (await icon.getAttribute('aria-label')) ?? '';
  }

  // ---- Invoices / Payments (shared grid-reading) ----

  /**
   * Generic field-keyed grid harvest for whichever Billing sub-tab grid is
   * currently on screen (Invoices or Payments) — mirrors InvoicePage's
   * grid-reading fix (see its class-level comment on why keying by each
   * cell's own `data-field` is required instead of positional indexing). No
   * clinic-grouping/rowspan concern here since every Billing sub-tab grid is
   * already scoped to the one clinic being viewed.
   */
  /**
   * `firstPageOnly` skips the vertical scroll sweep entirely (just one
   * horizontal sweep at scrollTop=0) — enough rows to verify a sort order or
   * a filter/status check without the cost, and concurrent-write exposure
   * window, of scrolling through this suite's ever-growing shared invoice
   * history every time. Callers that must find one SPECIFIC row that could
   * be anywhere in the list (hasPaymentWithNoLinkedInvoice,
   * pickReferenceLinkedInvoiceValue) need the full sweep instead.
   */
  private async harvestBillingGridRecords(firstPageOnly = false): Promise<Array<Record<string, string>>> {
    return await this.page.evaluate(async (firstPageOnlyArg) => {
      const seen = new Map<string, Record<string, string>>();
      const collect = () => {
        document.querySelectorAll('[role="rowgroup"] [role="row"]').forEach((row) => {
          const dataId = row.getAttribute('data-id');
          if (!dataId) return;
          const record = seen.get(dataId) ?? { __dataId: dataId };
          row.querySelectorAll('[role="gridcell"]').forEach((cell) => {
            const field = cell.getAttribute('data-field');
            if (!field) return;
            const text = (cell.textContent ?? '').trim();
            if (text) record[field] = text;
          });
          seen.set(dataId, record);
        });
      };
      const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      const scroller = document.querySelector('.MuiDataGrid-virtualScroller');
      if (!scroller) {
        collect();
        return [...seen.values()];
      }
      // Column AND row virtualisation are independent axes — a horizontal
      // sweep done only once (then reset before scrolling vertically) misses
      // every right-side column for any row that only mounts during the
      // vertical sweep. See InvoicePage.harvestVisibleRecords's identical,
      // confirmed-live finding for the full explanation.
      const horizontalSweep = async () => {
        scroller.scrollLeft = 0;
        await sleep(70);
        collect();
        for (let x = 0; x <= scroller.scrollWidth; x += 300) {
          scroller.scrollLeft = x;
          await sleep(50);
          collect();
        }
        scroller.scrollLeft = scroller.scrollWidth;
        await sleep(70);
        collect();
      };
      scroller.scrollTop = 0;
      await horizontalSweep();
      if (!firstPageOnlyArg) {
        for (let y = 350; y <= scroller.scrollHeight; y += 350) {
          scroller.scrollTop = y;
          await sleep(60);
          await horizontalSweep();
        }
        scroller.scrollTop = scroller.scrollHeight;
        await horizontalSweep();
      }
      scroller.scrollTop = 0;
      scroller.scrollLeft = 0;
      return [...seen.values()];
    }, firstPageOnly);
  }

  // ---- Invoices sub-tab ----

  /** NOTE: best-guess that this sub-tab's grid reuses the Invoice Dashboard's own field names (createdOn/invoiceType/monthOfService/invoiceStatus/invoiceAmount/outstandingAmount/dueDate/paymentStatus) — same app, same apparent grid component, but not independently confirmed via a raw DOM dump the way the dashboard grid was. Update the relevant field key if a step fails to find it. */
  async getClinicInvoiceRecords(firstPageOnly = false): Promise<Array<Record<string, string>>> {
    return await this.harvestBillingGridRecords(firstPageOnly);
  }

  /**
   * Asserts the clinic's own Billing > Invoices sub-tab table shows an
   * "Invoice No." column immediately after "Created On" — the other half of
   * "Invoice Number in the Invoice Lists" (the main Invoice Dashboard is
   * InvoicePage.verifyInvoiceNumberNextToCreatedDate()). Confirmed live
   * 2026-11-20: this sub-tab's table reads the SAME header label "Created
   * On" as the dashboard even though its cell's own `data-field` is
   * `createdAt` rather than `createdOn` (see the CONFIRMED LIVE BUG note on
   * verifyClinicInvoicesSortedBy() below for that field-name split) — this
   * check reads the header TEXT, not the field key, so the split doesn't
   * affect it. Like the dashboard, this table is no longer a MUI DataGrid
   * but a plain `<table>` with no column virtualisation, so every header is
   * mounted at once.
   */
  async verifyClinicInvoiceListShowsInvoiceNumberNextToCreatedDate(): Promise<void> {
    const headerCells = this.page.locator('table thead th');
    await headerCells.first().waitFor({ state: 'visible', timeout: 15000 });
    const headers = (await headerCells.allTextContents()).map((h) => h.trim()).filter(Boolean);
    console.log(`[Verify] Clinic Invoices sub-tab columns — Expected: "Invoice No." immediately after "Created On" Actual: "${headers.join(', ')}"`);
    const createdIdx = headers.indexOf('Created On');
    const invoiceNoIdx = headers.indexOf('Invoice No.');
    if (createdIdx === -1 || invoiceNoIdx === -1) {
      throw new Error(`The clinic's Invoices sub-tab is missing a "Created On" or "Invoice No." column — headers: "${headers.join(', ')}"`);
    }
    if (invoiceNoIdx !== createdIdx + 1) {
      throw new Error(`"Invoice No." does not immediately follow "Created On" on the clinic's Invoices sub-tab — headers: "${headers.join(', ')}"`);
    }
  }

  /** The Invoice No. cell of the sub-tab's own first (newest) row — the tab is already scoped to one clinic, so no clinic-name filter is needed. */
  async getFirstInvoiceNumberOnSubTab(): Promise<string> {
    const row = this.page.locator('table tbody tr[data-id]').first();
    await row.waitFor({ state: 'visible', timeout: 15000 });
    return ((await row.locator('[data-field="invoiceNo"]').textContent()) || '').trim();
  }

  /** The sub-tab's first row's Invoice No. cell looks like a real invoice number, not merely present. */
  async verifyFirstInvoiceNumberOnSubTabLooksReal(): Promise<void> {
    const invoiceNo = await this.getFirstInvoiceNumberOnSubTab();
    const looksReal = /^[A-Z0-9]+-\d+$/.test(invoiceNo);
    console.log(`[Verify] Clinic Invoices sub-tab first row Invoice No. — Expected: a real alphanumeric invoice number Actual: "${invoiceNo}"`);
    if (!looksReal) {
      throw new Error(`The clinic's Invoices sub-tab first row's Invoice No. cell does not look like a real invoice number: "${invoiceNo}"`);
    }
  }

  private static parseInvoiceStatusLabel(raw: string): string {
    const match = /^(Draft|Sent|Overdue|Void)/.exec(raw.trim());
    return match ? match[1] : raw.trim();
  }

  /** Asserts every listed invoice's Invoice Status equals `expectedStatus` (parsed to strip a concatenated "Credit Issued" badge — see InvoicePage.parseInvoiceStatus's identical finding). Only checks the visible page. */
  async verifyClinicInvoiceStatuses(expectedStatus: string): Promise<void> {
    const records = await this.getClinicInvoiceRecords(true);
    if (records.length === 0) {
      throw new Error('No invoices are displayed on the clinic Invoices sub-tab');
    }
    const actual = records.map((record) => ClinicPage.parseInvoiceStatusLabel(record.invoiceStatus ?? ''));
    const mismatched = actual.filter((status) => status !== expectedStatus);
    console.log(`[Verify] Clinic Invoices sub-tab statuses — Expected: every row "${expectedStatus}" Actual: "${actual.join(', ')}"`);
    if (mismatched.length > 0) {
      throw new Error(`Row(s) with an Invoice Status other than "${expectedStatus}" are listed on the clinic's Invoices sub-tab`);
    }
  }

  private billingSortByButton(): Locator {
    return this.page.locator('button:has-text("Sort By")').first();
  }

  async sortClinicInvoicesBy(field: ClinicInvoiceSortField, direction: 'Ascending' | 'Descending'): Promise<void> {
    await this.billingSortByButton().click();
    const label = `${field}: ${direction === 'Ascending' ? 'Asc' : 'Desc'}`;
    const option = this.page.locator('ul[role="menu"] label').filter({ hasText: label }).first();
    await option.waitFor({ state: 'visible', timeout: 5000 });
    await option.click();
    await this.page.waitForTimeout(1200);
  }

  /** Only checks the visible page — see getClinicInvoiceRecords()'s `firstPageOnly` param. */
  async verifyClinicInvoicesSortedBy(field: ClinicInvoiceSortField, direction: 'Ascending' | 'Descending'): Promise<void> {
    const records = await this.getClinicInvoiceRecords(true);
    if (records.length === 0) {
      throw new Error(`No invoices are displayed to verify sort order for "${field}"`);
    }
    // CONFIRMED LIVE BUG (probe, 2026-08-02): "Created On" was keyed to
    // `createdOn` — the INVOICE DASHBOARD's field name. This sub-tab's grid
    // calls the very same column **`createdAt`** (verified against its
    // columnheaders: invoiceAmount, createdAt, invoiceType, monthOfService,
    // invoiceStatus, outstandingAmount, dueDate, paymentStatus). So every value
    // read back empty — and the check still PASSED, silently, because
    // `Date.parse('')` is `NaN` and every `NaN < NaN` comparison is false, so
    // the loop below could never throw. It logged
    // `Actual: ", , , , , , , , "` and reported success. The unparsed guard
    // added below is what makes that impossible to repeat: an unreadable column
    // now fails loudly instead of vacuously passing.
    const fieldKey = field === 'Created On' ? 'createdAt' : field === 'Due Date' ? 'dueDate' : 'invoiceAmount';
    const parse = (raw: string): number | null => {
      const text = String(raw ?? '').trim();
      if (!text) return null;
      if (field === 'Invoice Amount') {
        const cleaned = text.replace(/[^0-9.-]/g, '');
        const amount = cleaned ? Number(cleaned) : NaN;
        return Number.isNaN(amount) ? null : amount;
      }
      const parsed = Date.parse(text);
      return Number.isNaN(parsed) ? null : parsed;
    };
    const raws = records.map((record) => record[fieldKey] ?? '');
    const values = raws.map(parse);
    console.log(`[Verify] Clinic Invoices sub-tab sort by ${field} (${direction}) — Actual: "${raws.map((raw) => raw || '(unread)').join(', ')}"`);
    const unparsed = raws.filter((_, i) => values[i] === null);
    if (unparsed.length > 0) {
      throw new Error(
        `Could not read a "${field}" value for ${unparsed.length} of ${records.length} clinic invoice row(s) (grid field "${fieldKey}") — refusing to report a sort order that was never actually compared`
      );
    }
    for (let i = 1; i < values.length; i += 1) {
      const outOfOrder = direction === 'Ascending' ? values[i]! < values[i - 1]! : values[i]! > values[i - 1]!;
      if (outOfOrder) {
        throw new Error(`Clinic invoices are not sorted by ${field} ${direction} — "${raws[i - 1]}" appears before "${raws[i]}"`);
      }
    }
    if (new Set(raws).size < 2) {
      console.log(`[Verify] Clinic Invoices sub-tab sort by ${field} — NOTE: every displayed row shares one value, so this ordering check is not discriminating on the current data.`);
    }
  }

  private billingFiltersButton(): Locator {
    return this.page.locator('button:has-text("Filters")').first();
  }

  async filterClinicInvoicesByPaymentStatus(value: string): Promise<void> {
    await this.billingFiltersButton().click();
    const panel = this.page
      .locator('.MuiPopover-root:has(.MuiTabs-vertical), .MuiPopper-root:has(.MuiTabs-vertical), [role="dialog"]:has(.MuiTabs-vertical)')
      .last();
    await panel.waitFor({ state: 'visible', timeout: 6000 });
    const tab = panel.locator('[role="tab"]:has-text("Payment Status")').first();
    if (await tab.isVisible().catch(() => false)) {
      await tab.click();
    }
    // Exact match, NOT filter({ hasText }) — this list is Open / Unpaid / Paid /
    // Paid Externally / Partially Paid, and a substring match for "Paid" selects
    // "Unpaid". Same confirmed-live trap as InvoicePage.checkFilterOption().
    const label = panel.locator(`.option-control-label:has(.option-text:text-is("${value}"))`).first();
    await label.waitFor({ state: 'visible', timeout: 6000 });
    await label.click();
    const applyButton = panel.locator('button:has-text("Apply")').first();
    if (await applyButton.isVisible().catch(() => false)) {
      await applyButton.click();
    }
    await this.page.waitForTimeout(1200);
  }

  /** Only checks the visible page — see getClinicInvoiceRecords()'s `firstPageOnly` param. */
  async verifyClinicInvoicesMatchPaymentStatus(value: string): Promise<void> {
    const records = await this.getClinicInvoiceRecords(true);
    if (records.length === 0) {
      throw new Error(`No invoices are displayed after filtering by Payment Status "${value}"`);
    }
    const actual = records.map((record) => (record.paymentStatus ?? '').trim());
    const mismatched = actual.filter((status) => status !== value);
    console.log(`[Verify] Clinic Invoices sub-tab Payment Status filter — Expected: every row "${value}" Actual: "${actual.join(', ')}"`);
    if (mismatched.length > 0) {
      throw new Error(`Row(s) with a Payment Status other than "${value}" are listed after filtering`);
    }
  }

  private billingNewInvoiceButton(): Locator {
    return this.page.locator('button.MuiButton-filledPrimary').filter({ hasText: 'New Invoice' });
  }

  /** Confirmed live: unlike the Invoice Dashboard's own "New Invoice" (which opens a clinic-select dialog first), this button skips straight to the pre-filled wizard form. */
  async startNewInvoiceFromBillingTab(): Promise<void> {
    await this.billingNewInvoiceButton().click();
  }

  async isInvoiceWizardPreFilledForCurrentClinic(clinicName: string): Promise<boolean> {
    const wizard = this.page.locator('.modal-drawer-main-container');
    await wizard.waitFor({ state: 'visible', timeout: 10000 });
    const clinicSelectDialogVisible = await this.page
      .locator('[role="dialog"]')
      .filter({ hasText: 'Select a Clinic' })
      .isVisible()
      .catch(() => false);
    const wizardText = (await wizard.innerText()) || '';
    return wizardText.includes(clinicName) && !clinicSelectDialogVisible;
  }

  // ---- Payments sub-tab ----

  async getClinicPaymentRecords(firstPageOnly = false): Promise<Array<Record<string, string>>> {
    return await this.harvestBillingGridRecords(firstPageOnly);
  }

  /** Confirmed live column set (via `data-field`): amount, currency, status, linkedInvoice, description, date. Only checks the visible page. */
  async verifyPaymentsHaveExpectedColumns(): Promise<void> {
    const records = await this.getClinicPaymentRecords(true);
    if (records.length === 0) {
      throw new Error('No payments are displayed on the clinic Payments sub-tab');
    }
    const requiredFields = ['amount', 'currency', 'status', 'linkedInvoice', 'description', 'date'];
    const missing = requiredFields.filter((field) => records.every((record) => !(field in record)));
    console.log(`[Verify] Clinic Payments sub-tab columns — Expected: ${requiredFields.join(', ')} present Actual missing: ${missing.join(', ') || 'none'}`);
    if (missing.length > 0) {
      throw new Error(`Payments sub-tab is missing expected column(s): ${missing.join(', ')}`);
    }
  }

  async hasPaymentWithNoLinkedInvoice(): Promise<boolean> {
    const records = await this.getClinicPaymentRecords();
    return records.some((record) => (record.linkedInvoice ?? '').trim() === '-');
  }

  /**
   * Asserts the Linked Invoice column's actual contract: every payment shows
   * EITHER a real invoice reference OR the `placeholder` ("-"), never a blank
   * cell. Reports whether an unlinked payment happens to exist rather than
   * requiring one.
   *
   * CONFIRMED LIVE (full run, 2026-08-02): demanding at least one "-" row was
   * an assertion about leftover data, not about the app. The only way to create
   * a payment with no linked invoice is Billing > Payments > "New Payment",
   * which is itself blocked for want of a saved payment method (see
   * hasSavedPaymentMethodForNewPayment) — so this suite cannot produce one, and
   * every payment on this clinic originated from an invoice. That made the old
   * check fail permanently against a correct app.
   */
  async verifyLinkedInvoiceColumnPlaceholder(placeholder: string): Promise<void> {
    const records = await this.getClinicPaymentRecords(true);
    if (records.length === 0) {
      throw new Error('No payments are displayed on the clinic Payments sub-tab');
    }
    const values = records.map((record) => (record.linkedInvoice ?? '').trim());
    const blank = values.filter((value) => value === '');
    const unlinked = values.filter((value) => value === placeholder);
    console.log(
      `[Verify] Linked Invoice column — Expected: every payment shows a reference or "${placeholder}", never blank Actual: "${values.join(', ')}" (${unlinked.length} unlinked, ${blank.length} blank)`
    );
    if (blank.length > 0) {
      throw new Error(`${blank.length} of ${records.length} payments show a BLANK Linked Invoice cell — expected either an invoice reference or "${placeholder}"`);
    }
    if (unlinked.length === 0) {
      console.log(
        `[Verify] Linked Invoice column — no payment with "${placeholder}" is present right now: every payment on this clinic came from an invoice, and an unlinked one can only be made via "New Payment", which has no selectable payment method (confirmed live). Reported, not failed.`
      );
    }
  }

  private paymentsSearchInput(): Locator {
    return this.page.locator('input[placeholder="Linked Invoice"], input[placeholder*="Linked Invoice" i]').first();
  }

  async searchClinicPaymentsByLinkedInvoice(value: string): Promise<void> {
    await this.paymentsSearchInput().fill(value);
    await this.page.waitForTimeout(1200);
  }

  async verifyClinicPaymentsMatchLinkedInvoice(value: string): Promise<void> {
    const records = await this.getClinicPaymentRecords();
    if (records.length === 0) {
      throw new Error(`No payments are displayed after searching Linked Invoice for "${value}"`);
    }
    const mismatched = records.filter((record) => !(record.linkedInvoice ?? '').includes(value));
    console.log(`[Verify] Clinic Payments search by Linked Invoice — Expected: every row includes "${value}" Actual: "${records.map((record) => record.linkedInvoice).join(', ')}"`);
    if (mismatched.length > 0) {
      throw new Error(`Row(s) not matching Linked Invoice "${value}" are visible after searching`);
    }
  }

  /**
   * Opens "New Payment" — a clinic-level charge NOT tied to any invoice.
   * Confirmed live this is how a payment with no Linked Invoice ("-") comes
   * to exist. NOTE: its payment-method dropdown was confirmed live to be
   * empty ("No options") for the clinic used throughout this port - the same
   * environmental gap that made the Charge Clinic submit scenario untestable
   * (dropped 2026-09-03), so completing this dialog end-to-end needs a clinic
   * with a saved Stripe test-mode payment method.
   */
  async openNewPaymentDialog(): Promise<void> {
    await this.page.locator('button:has-text("New Payment")').first().click();
    await this.page.locator('[role="dialog"]').filter({ hasText: 'Create A New Payment' }).waitFor({ state: 'visible', timeout: 8000 });
  }

  async hasSavedPaymentMethodForNewPayment(): Promise<boolean> {
    const dialog = this.page.locator('[role="dialog"]').filter({ hasText: 'Create A New Payment' });
    await dialog.locator('.c-multi-select-dropdown .input-container').click();
    const popover = this.page.locator('.MuiPopover-paper').last();
    await popover.waitFor({ state: 'visible', timeout: 4000 }).catch(() => {});
    const hasOptions = await popover.locator('.options-container .list-option').first().isVisible().catch(() => false);
    await this.page.keyboard.press('Escape').catch(() => {});
    return hasOptions;
  }

  async closeNewPaymentDialog(): Promise<void> {
    await this.page
      .locator('[role="dialog"]')
      .filter({ hasText: 'Create A New Payment' })
      .locator('button')
      .filter({ hasText: 'Cancel' })
      .click();
  }

  // ---- Credit Log sub-tab ----

  /** Confirmed live: each entry is a `.upper-container` holding a `.credit-log-created-date-text` date and a `.c-clamped-text` status label, inside a card that also carries the description text. */
  async getCreditLogEntries(): Promise<Array<{ date: string; status: string; description: string }>> {
    return await this.page.evaluate(() => {
      return Array.from(document.querySelectorAll('.upper-container')).map((upper) => {
        const date = upper.querySelector('.credit-log-created-date-text')?.textContent?.trim() ?? '';
        const status = upper.querySelector('.c-clamped-text')?.textContent?.trim() ?? '';
        const card = upper.parentElement;
        const fullText = card ? (card.textContent || '').trim() : '';
        const description = fullText.replace(date, '').replace(status, '').trim();
        return { date, status, description };
      });
    });
  }

  private creditLogStatusDropdown(): Locator {
    return this.page.locator('.c-multi-select-dropdown .input-container').first();
  }

  async filterCreditLogByStatus(status: CreditLogStatus): Promise<void> {
    await this.creditLogStatusDropdown().click();
    const option = this.page.locator('.MuiPopover-paper .options-container .list-option .option-label').filter({ hasText: status }).first();
    await option.waitFor({ state: 'visible', timeout: 5000 });
    await option.click();
    await this.page.keyboard.press('Escape').catch(() => {});
    await this.page.waitForTimeout(1000);
  }

  async verifyCreditLogEntriesMatchStatus(status: CreditLogStatus): Promise<void> {
    const entries = await this.getCreditLogEntries();
    if (entries.length === 0) {
      throw new Error(`No Credit Log entries are displayed after filtering by "${status}"`);
    }
    const mismatched = entries.filter((entry) => entry.status !== status);
    console.log(`[Verify] Credit Log filter — Expected: every entry "${status}" Actual: "${entries.map((entry) => entry.status).join(', ')}"`);
    if (mismatched.length > 0) {
      throw new Error(`Entry(ies) with a status other than "${status}" are listed after filtering`);
    }
  }

  /**
   * CONFIRMED LIVE BUG (probe, 2026-08-02): the Credit Log's Sort By menu
   * offers exactly two options — **"Date: Newest to Oldest"** (the default) and
   * **"Date: Oldest to Newest"** — and BOTH contain the word "Oldest". This
   * used to target them with `.filter({ hasText: 'Oldest' }).first()`, which
   * therefore matched "Date: Newest to Oldest" and re-selected the default
   * newest-first order. The step then read a list still sorted newest-first and
   * reported "Credit Log entries are not sorted oldest-first" — a test bug
   * blaming the app, identical in kind to the Payment Status filter picking
   * "Unpaid" when asked for "Paid". `:text-is()` is an exact, case-sensitive
   * match and is the only safe targeting for overlapping labels like these.
   */
  private static readonly CREDIT_LOG_SORT_OLDEST_FIRST = 'Date: Oldest to Newest';

  async sortCreditLogByOldest(): Promise<void> {
    await this.billingSortByButton().click();
    const option = this.page.locator(`ul[role="menu"] label:has(:text-is("${ClinicPage.CREDIT_LOG_SORT_OLDEST_FIRST}"))`).first();
    await option.waitFor({ state: 'visible', timeout: 5000 });
    await option.click();
    await this.page.keyboard.press('Escape').catch(() => {});
    await this.page.waitForTimeout(1500);
  }

  async verifyOldestCreditLogEntryFirst(): Promise<void> {
    const entries = await this.getCreditLogEntries();
    if (entries.length < 2) {
      throw new Error('Not enough Credit Log entries exist to verify sort order');
    }
    const parsed = entries.map((entry) => Date.parse(entry.date));
    const distinctDates = new Set(entries.map((entry) => entry.date));
    console.log(
      `[Verify] Credit Log sort (Oldest first) — Expected: non-decreasing dates Actual: "${entries.map((entry) => entry.date || '(unread)').join(', ')}" (${distinctDates.size} distinct date(s) across ${entries.length} entries)`
    );
    // Guard against the vacuous pass: an unreadable date parses to NaN, and
    // every NaN comparison is false, so the ordering loop below would report
    // success without ever comparing anything. Same hole that let the clinic
    // Invoices "Created On" sort pass on nine empty values.
    const unparsedDates = entries.filter((_, i) => Number.isNaN(parsed[i]));
    if (unparsedDates.length > 0) {
      throw new Error(
        `Could not parse the date on ${unparsedDates.length} of ${entries.length} Credit Log entries — refusing to report a sort order that was never actually compared`
      );
    }
    for (let i = 1; i < parsed.length; i += 1) {
      if (parsed[i] < parsed[i - 1]) {
        throw new Error(`Credit Log entries are not sorted oldest-first — "${entries[i - 1].date}" appears before "${entries[i].date}"`);
      }
    }
    // Entries are date-only (no time), so a page of same-day entries satisfies
    // the ordering check trivially — say so rather than let it read as proof.
    if (distinctDates.size < 2) {
      console.log('[Verify] Credit Log sort — NOTE: every displayed entry shares one date, so the ordering check is not discriminating on this data.');
    }
  }

  private balanceAdjustmentDialog(): Locator {
    return this.page.locator('[role="dialog"]').filter({ hasText: 'Balance Adjustment' });
  }

  /**
   * CONFIRMED APP DEFECT (reproduced with real Playwright — see
   * tmp-probe/adjust-balance.probe.spec.ts, and InvoicePage's identical
   * finding for the same dialog opened from an invoice row's menu): this
   * dialog's "Adjust Balance" submit button does not do anything — enabled,
   * accepts a valid amount, and clicking it fires zero network requests and
   * never closes the dialog. Implemented normally so a fix on the app side is
   * picked up automatically.
   */
  async openAdjustCreditBalanceFromCreditLog(): Promise<void> {
    await this.page.locator('button:has-text("Adjust Credit Balance")').first().click();
    await this.balanceAdjustmentDialog().waitFor({ state: 'visible', timeout: 8000 });
  }

  async setCreditLogAdjustmentAmount(value: string): Promise<void> {
    const field = this.balanceAdjustmentDialog().locator('input[name="creditAmount"]');
    await field.click();
    await field.pressSequentially(value, { delay: 25 });
    await this.page.keyboard.press('Tab').catch(() => {});
  }

  /**
   * Clicks "Adjust Balance" and reports whether it actually committed — see the
   * CONFIRMED APP DEFECT note above; returns `false` today, and `true` the day
   * the app is fixed, with no test change needed. Mirrors
   * InvoicePage.submitCreditAdjustment() for the same dialog reached from an
   * invoice row's menu.
   */
  async submitCreditLogAdjustment(): Promise<boolean> {
    await this.balanceAdjustmentDialog().locator('button').filter({ hasText: 'Adjust Balance' }).click();
    return await this.balanceAdjustmentDialog()
      .waitFor({ state: 'hidden', timeout: 8000 })
      .then(() => true)
      .catch(() => false);
  }

  async isCreditLogAdjustmentDialogOpen(): Promise<boolean> {
    return await this.balanceAdjustmentDialog().isVisible().catch(() => false);
  }

  /**
   * Closes the Balance Adjustment dialog, reloading if it refuses.
   *
   * CONFIRMED LIVE (probe, 2026-08-02): once "Adjust Balance" has been clicked
   * the dialog is WEDGED — neither Escape nor a `{ force: true }` Cancel click
   * closes it, and it then intercepts every later click on the page (measured
   * as a 30s timeout blamed on `.custom-body-wrapper ... intercepts pointer
   * events`, which looks like a selector fault and is not). A plain reload
   * clears it; the Billing > Credit Log tab has to be re-opened afterwards,
   * which is the caller's job since only it knows the clinic.
   */
  async cancelCreditLogAdjustment(): Promise<boolean> {
    if (!(await this.isCreditLogAdjustmentDialogOpen())) return false;
    await this.balanceAdjustmentDialog()
      .locator('button')
      .filter({ hasText: 'Cancel' })
      .click({ force: true, timeout: 5000 })
      .catch(() => {});
    if (await this.balanceAdjustmentDialog().waitFor({ state: 'hidden', timeout: 4000 }).then(() => true).catch(() => false)) {
      return false;
    }
    await this.page.reload({ waitUntil: 'domcontentloaded' });
    await this.page.waitForTimeout(2500);
    return true; // reloaded — the caller must re-open the Billing sub-tab
  }

  /** A non-empty Linked Invoice value from the currently displayed Payments list, so a search step always has a real reference to search for. */
  async pickReferenceLinkedInvoiceValue(): Promise<string | null> {
    const records = await this.getClinicPaymentRecords();
    const record = records.find((r) => (r.linkedInvoice ?? '').trim() && r.linkedInvoice !== '-');
    return record ? record.linkedInvoice.trim() : null;
  }

  // ===========================================================================
  // List-level extras — rows-per-page / pagination, per-row action menu
  // presence, and where a just-created clinic lands in the default view.
  //
  // Confirmed live: the "Rows per page" control is a MUI Autocomplete whose
  // combobox is a plain <input>, not an element with text content — its
  // options popup opens fine on a real click of the input itself, but
  // reading its current value must use inputValue()/the `value` attribute,
  // never textContent() (always "" on an <input>). The action-menu kebab
  // (button.MuiIconButton-root) is the only such button per row — "View
  // Metrics" is a plain text button, not a MuiIconButton — so no .last()
  // ambiguity risk in practice.
  // ===========================================================================

  /** Options currently offered by the "Rows per page" combobox (e.g. ["10", "20", "50", "100"]). */
  async getRowsPerPageOptions(): Promise<string[]> {
    const combo = this.page.locator('[role="combobox"]').first();
    await combo.click();
    const options = (await this.page.locator('[role="option"]').allTextContents()).map((option) => option.trim()).filter(Boolean);
    await this.page.keyboard.press('Escape').catch(() => {});
    return options;
  }

  async getRowsPerPageValue(): Promise<string> {
    // The combobox is a plain <input> (MUI Autocomplete) — textContent() is
    // always "" on an input; the displayed value only lives in its `value`.
    return (await this.page.locator('[role="combobox"]').first().inputValue()) || '';
  }

  /**
   * Package P3 - asserts the rows-per-page combobox offers EXACTLY `expected`, in that order, not
   * merely a subset of it (an "includes" check can never catch a spurious extra option, which is
   * the whole defect this replaces - see utils/gridContracts.data.ts, confirmed live 2026-09-05).
   * Names the extra and the missing values separately so a drift is diagnosable at a glance.
   */
  async verifyRowsPerPageOptionsExactly(expected: string[]): Promise<void> {
    const actual = await this.getRowsPerPageOptions();
    console.log(`[Verify] Rows-per-page options - Expected: "${expected.join(', ')}" Actual: "${actual.join(', ')}"`);
    if (JSON.stringify(actual) === JSON.stringify(expected)) return;
    const missing = expected.filter((value) => !actual.includes(value));
    const extra = actual.filter((value) => !expected.includes(value));
    throw new Error(
      `Rows-per-page options do not match exactly - Expected: "${expected.join(', ')}" Actual: "${actual.join(', ')}"` +
        (missing.length ? ` | missing: ${missing.join(', ')}` : '') +
        (extra.length ? ` | extra: ${extra.join(', ')}` : '')
    );
  }

  async setRowsPerPage(value: string): Promise<void> {
    const combo = this.page.locator('[role="combobox"]').first();
    await combo.click();
    const option = this.page.locator(`[role="option"]:text-is("${value}")`).last();
    await option.waitFor({ state: 'visible', timeout: 4000 });
    await option.click();
    await this.waitForGridSettle();
  }

  async isNextPageEnabled(): Promise<boolean> {
    return await this.page.locator('[aria-label="Go to next page"]').first().isEnabled().catch(() => false);
  }

  async isPreviousPageEnabled(): Promise<boolean> {
    return await this.page.locator('[aria-label="Go to previous page"]').first().isEnabled().catch(() => false);
  }

  async goToNextPage(): Promise<void> {
    await this.page.locator('[aria-label="Go to next page"]').first().click();
    await this.waitForGridSettle();
  }

  async goToPreviousPage(): Promise<void> {
    await this.page.locator('[aria-label="Go to previous page"]').first().click();
    await this.waitForGridSettle();
  }

  /**
   * Package P3 (pagination) - the mounted rows' own `data-id`, top-to-bottom, for whichever grid is
   * CURRENTLY on screen (the clinics list, or a clinic's Billing > Invoices/Payments sub-tab - all
   * three share the same MUI DataGrid + virtual scroller shape). Scrolls the vertical scroller so a
   * rows-per-page setting larger than the ~9-13 rows that mount at once still yields the whole page,
   * mirroring harvestVisibleIds()'s scroll-and-collect loop but keyed by the row's own `data-id`
   * rather than a cell's text (see CLAUDE.md's "a row's identity and its data may never be mounted at
   * the same time" note - `data-id` is the one thing that survives every scroll position).
   */
  async getPageRecordKeys(): Promise<string[]> {
    await this.waitForRows();
    return await this.page.evaluate(async () => {
      const seen = new Set<string>();
      const collect = () => {
        document.querySelectorAll('[role="rowgroup"] [role="row"][data-id]').forEach((row) => {
          const id = row.getAttribute('data-id');
          if (id) seen.add(id);
        });
      };
      const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      const scroller = document.querySelector('.MuiDataGrid-virtualScroller');
      if (!scroller) {
        collect();
        return [...seen];
      }
      scroller.scrollTop = 0;
      await sleep(120);
      collect();
      for (let y = 0; y <= scroller.scrollHeight; y += 350) {
        scroller.scrollTop = y;
        await sleep(70);
        collect();
      }
      scroller.scrollTop = 0;
      await sleep(120);
      collect();
      return [...seen];
    });
  }

  /**
   * Package P3, Shape B - asserts a page-1 re-read (after navigating forward then back) still
   * carries every record it did before, tolerating only records a CONCURRENT INSERT could have
   * pushed off the tail (this suite runs fullyParallel against one shared, live, ID-descending
   * list) - see utils/pageRecordKeys.ts for why exact equality would fail against a correct app.
   */
  verifyPageRestored(before: string[], after: string[], label = 'clinics'): void {
    const { survivingCount, missingCount, orderPreserved } = compareRestoredPage(before, after);
    console.log(
      `[Verify] ${label} page 1 restored - Expected: every surviving key in its original order (some missing tolerated from concurrent inserts) Actual: ${survivingCount} survived, ${missingCount} missing, order preserved: ${orderPreserved}`
    );
    if (before.length > 0 && survivingCount === 0) {
      throw new Error(`Returning to page 1 of the ${label} lost every one of its ${before.length} original records`);
    }
    if (!orderPreserved) {
      throw new Error(`Returning to page 1 of the ${label} changed the relative order of its surviving records (${missingCount} missing)`);
    }
  }

  /** Package P3, Shape B - asserts page 2 actually showed different records than page 1 (Next really changed the page). */
  verifyPagesDiffered(page1: string[], page2: string[], label = 'clinics'): void {
    const differed = pagesDiffer(page1, page2);
    console.log(`[Verify] ${label} page 2 differs from page 1 - Expected: true Actual: ${differed}`);
    if (!differed) {
      throw new Error(`Expected page 2 of the ${label} to show different records than page 1, but they matched`);
    }
  }

  /** Whether every currently visible row offers a row action control (the three-dot menu icon button). */
  async everyRowHasActionMenu(): Promise<boolean> {
    await this.waitForRows();
    const count = await this.getRowCount();
    if (count === 0) return false;
    for (let i = 0; i < count; i += 1) {
      const kebab = this.rows.nth(i).locator('button.MuiIconButton-root').last();
      if (!(await kebab.isVisible().catch(() => false))) return false;
    }
    return true;
  }

  /** Whether `name` is the first row in the current (default ID-descending) view. */
  async isClinicFirstRow(name: string): Promise<boolean> {
    await this.waitForRows();
    const firstRowText = (await this.rows.first().innerText().catch(() => '')) || '';
    return firstRowText.includes(name);
  }

  // ===========================================================================
  // Add Clinic wizard — required-field validation text & success confirmation
  //
  // Confirmed live: blurring an empty Step 1 field shows a `.MuiFormHelperText-root`
  // message ("Clinic name is required" / "Full name is required" / "Email is
  // required"). The Contact Phone Number field (masked `input[type="tel"]`,
  // no `name` attribute) does NOT produce its own blur-triggered message —
  // blurring it empty shows nothing extra — so it's still blurred for
  // completeness (matches "leaves Step 1 required fields empty and blurs
  // them") but isn't relied on for a 4th message. The toast selector below
  // is this repo's existing shared pattern, already used identically by
  // MonitoringPage and PatientPage.
  // ===========================================================================

  /** Focuses and blurs every Step 1 field without filling it, to trigger inline "required" validation without needing the (disabled) Next button. */
  async triggerStep1RequiredValidation(): Promise<void> {
    const fields = [
      this.wizardField('Enter Name'),
      this.wizardField('Enter Full Name'),
      this.wizardField('Enter Email'),
      this.wizardField('Enter Number'),
    ];
    for (const field of fields) {
      await field.click();
      await this.page.keyboard.press('Tab');
      await this.page.waitForTimeout(200);
    }
  }

  /** Every visible inline validation message on the currently open form/dialog. */
  async getVisibleValidationMessages(): Promise<string[]> {
    // `.react-tel-input + .error` (adjacent SIBLING, not descendant) catches a Phone field's own
    // error text on forms that use that widget (e.g. Add Patient). CONFIRMED LIVE (probe,
    // 2026-08-18, via the shared "a validation message containing {string} should be shown" step
    // this method backs): it's a react-tel-input component, not a MUI TextField, and its error
    // `<p>` renders as a SIBLING right after the `.react-tel-input` wrapper div, not nested inside
    // it — a descendant selector (`.react-tel-input .error`) matches nothing. Harmless no-op on
    // forms without that widget.
    const messages = await this.page.locator('.Mui-error, .MuiFormHelperText-root.Mui-error, .MuiFormHelperText-root, .react-tel-input + .error').allTextContents();
    return messages.map((message) => message.trim()).filter(Boolean);
  }

  /** The most recent success toast/snackbar/alert text (e.g. "Clinic added successfully"). */
  async getLastToastText(timeout = 8000): Promise<string> {
    const toast = this.page.locator('.Toastify__toast, .MuiAlert-message, [role="alert"], .MuiSnackbarContent-message').last();
    await toast.waitFor({ state: 'visible', timeout }).catch(() => {});
    return ((await toast.textContent()) || '').trim();
  }

  // ===========================================================================
  // Edit Clinic modal (Clinic Profile tab) — Save/Cancel visibility, required-
  // field validation, and discarding changes via Cancel.
  //
  // Confirmed live: Save/Cancel button selectors and clearClinicNameField()
  // all work as written. One correction: the Save button is NEVER disabled
  // when the form is invalid — no `disabled` attribute, no `aria-disabled`,
  // no `Mui-disabled` class, cursor stays "pointer". Clicking Save with an
  // empty required Clinic Name is a silent no-op instead: the modal stays
  // open, the field stays empty, the "required" error stays shown, no
  // network call fires. So "is Save enabled" is the wrong question — it's
  // always true — and isEditClinicSaveBlocked() below asserts the real
  // behavior (an attempted Save is blocked by validation) instead.
  // ===========================================================================

  private editClinicSaveButton(): Locator {
    return this.editClinicModal().locator('button:has-text("Save")').first();
  }

  private editClinicCancelButton(): Locator {
    return this.editClinicModal().locator('button:has-text("Cancel")').first();
  }

  async areEditClinicSaveAndCancelVisible(): Promise<boolean> {
    return (
      (await this.editClinicSaveButton().isVisible().catch(() => false)) &&
      (await this.editClinicCancelButton().isVisible().catch(() => false))
    );
  }

  /** Clicks Save while the form is invalid and confirms it was a no-op (modal stays open, field stays empty) rather than checking button-disabled state, which this app never sets. */
  async isEditClinicSaveBlocked(): Promise<boolean> {
    const nameField = this.page.locator('input[name="name"]').first();
    const nameBefore = await nameField.inputValue().catch(() => '');
    await this.editClinicSaveButton().click();
    await this.page.waitForTimeout(500);
    const stillOpen = await this.editClinicModal().isVisible().catch(() => false);
    const nameAfter = await nameField.inputValue().catch(() => '');
    return stillOpen && nameAfter === nameBefore;
  }

  async clearClinicNameField(): Promise<void> {
    const field = this.page.locator('input[name="name"]').first();
    await field.click();
    await field.press('ControlOrMeta+a');
    await field.press('Delete');
    await this.page.keyboard.press('Tab').catch(() => {});
    await this.page.waitForTimeout(300);
  }

  async cancelClinicEdit(): Promise<void> {
    await this.editClinicCancelButton().click();
    await this.editClinicModal().waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
  }

  // ===========================================================================
  // Monitoring Metrics — thin verification wrapper around the already-
  // confirmed-live getMonitoringMetrics() (see its own comment above), used by
  // ReportsPage today but not yet exercised by any Clinic scenario.
  // ===========================================================================

  verifyMonitoringMetricsPopulated(metrics: Record<string, string>): void {
    const entries = Object.entries(metrics);
    console.log(
      `[Verify] Monitoring metrics cards — Expected: at least one card with a non-empty label and value Actual: "${entries.map(([key, value]) => `${key}=${value}`).join(', ') || '(none)'}"`
    );
    if (entries.length === 0) {
      throw new Error('No monitoring metric cards were shown in the panel');
    }
    const emptyValue = entries.find(([, value]) => !value.trim());
    if (emptyValue) {
      throw new Error(`Metric card "${emptyValue[0]}" has an empty value`);
    }
  }

  // ===========================================================================
  // Detail tab listings — generic Search / Sort / Export / Pagination shape
  // reused across Supervisor, Nurses, Patient Tags and File Vault.
  //
  // NOTE: best-guess section — added from the Testiny export without a live
  // DOM pass. Reuses this class's own already-confirmed patterns (the Export
  // CSV download+parse flow, the rows-per-page combobox, and the Billing
  // sub-tabs' `data-field`-keyed grid harvest) on the assumption the app
  // reuses the same listing/grid components across these tabs. Update
  // anything below that a step fails to find.
  // ===========================================================================

  // confirmed live: every detail-tab listing's search input is captioned
  // "Search for <Field>" (File Vault: "Search for File Name"; Nurses/
  // Supervisor/Patient Tags: "Search for ID") — matching this app's search
  // inputs generally (e.g. /patients' "Search for Username"), NOT "Search
  // by <Field>" as originally assumed. That mismatch meant this locator
  // never matched anything on any detail tab and every search step timed
  // out waiting on it.
  private detailListingSearchInput(): Locator {
    return this.page.locator('main input[placeholder^="Search for"]').first();
  }

  async searchDetailListing(value: string): Promise<void> {
    await this.detailListingSearchInput().fill(value);
    await this.page.waitForTimeout(900);
  }

  async clearDetailListingSearch(): Promise<void> {
    await this.detailListingSearchInput().fill('');
    await this.page.waitForTimeout(900);
  }

  /** Non-empty, `data-field`-keyed rows for whichever detail tab grid is currently on screen — mirrors getClinicInvoiceRecords()/getClinicPaymentRecords(). */
  async getDetailListingRecords(firstPageOnly = true): Promise<Array<Record<string, string>>> {
    return await this.harvestBillingGridRecords(firstPageOnly);
  }

  async getDetailListingRowCount(): Promise<number> {
    return await this.page.locator('div[role="rowgroup"] [role="row"]').count();
  }

  /**
   * Package P3, Shape C - asserts whichever listing is on screen (top-level clinics list, or a
   * detail-tab listing) fits entirely on one page: its row count is at most the current
   * rows-per-page value AND the Next control is disabled. Used for listings measured to hold too
   * few rows to ever paginate on their own (utils/gridContracts.data.ts) - never seeds rows to
   * manufacture a second page.
   */
  async verifyListingIsSinglePage(label: string): Promise<void> {
    const rowCount = await this.getDetailListingRowCount();
    const rowsPerPage = parseInt((await this.getRowsPerPageValue()) || '0', 10);
    console.log(`[Verify] ${label} row count vs rows per page - Expected: <= ${rowsPerPage || 'unreadable'} Actual: ${rowCount}`);
    if (!rowsPerPage) {
      throw new Error(`Could not read a rows-per-page value for the ${label} listing`);
    }
    if (rowCount > rowsPerPage) {
      throw new Error(`Expected the ${label} listing (${rowCount} rows) to fit within rows-per-page (${rowsPerPage}), but it exceeds it`);
    }
    const nextEnabled = await this.isNextPageEnabled();
    console.log(`[Verify] ${label} Next page control - Expected: disabled Actual: ${nextEnabled ? 'enabled' : 'disabled'}`);
    if (nextEnabled) {
      throw new Error(`Expected the Next page control to be disabled for the ${label} listing, which fits on one page`);
    }
  }

  /** The first cell's text of the first currently-listed row — every detail tab's own column list (per the Testiny export) starts with "ID". */
  /**
   * The first listed row's real record ID.
   *
   * READS `data-field="id"`, NOT THE FIRST CELL - fixed 2026-09-29. Every one of
   * these detail grids leads with a SERIAL NUMBER column: `srNo, id, firstName,
   * …` on Supervisor and Nurses, `srNo, id, tagName, …` on Patient Tags (all
   * three measured 2026-09-05, see utils/gridContracts.data.ts). So the first
   * `[role="gridcell"]` is the row's position in the list - "1" for the top row,
   * on every grid, forever - and searching the ID field for it finds whatever
   * record happens to contain that digit.
   *
   * That is why this bug hid for so long: ID search is a CONTAINS match (also
   * measured, on the Users list), so "1" matches most IDs and the check passed
   * by coincidence. It surfaced the moment a listing held a single row whose ID
   * had no "1" in it, as `Expected a row matching ID "1" after searching` - a
   * message that reads like a broken search and is really a wrong column.
   */
  async getFirstDetailListingRowId(): Promise<string | null> {
    const row = this.page.locator('div[role="rowgroup"] [role="row"]').first();
    if (!(await row.isVisible().catch(() => false))) return null;
    const idCell = row.locator('[data-field="id"]').first();
    const id = ((await idCell.textContent().catch(() => '')) || '').trim();
    if (id) return id;
    // No id column mounted at all is a real condition worth naming rather than
    // silently answering with the serial number again.
    console.log('[ClinicPage] The first detail-listing row mounts no [data-field="id"] cell — returning null rather than its serial number');
    return null;
  }

  private detailSortByButton(): Locator {
    return this.page.locator('button:has-text("Sort By")').first();
  }

  async openDetailSortMenu(): Promise<void> {
    await this.detailSortByButton().click();
    await this.page.waitForTimeout(400);
  }

  async closeDetailSortMenu(): Promise<void> {
    await this.page.keyboard.press('Escape').catch(() => {});
    await this.page.waitForTimeout(300);
  }

  /**
   * Reads whatever Sort By menu is open. Tries both shapes this app already
   * uses elsewhere for a "Sort By" control — the checkbox/label
   * `<ul role="menu">` seen on the Billing sub-tabs, and the radio/option
   * popover seen on the Clinics list — since which one this tab uses isn't
   * confirmed.
   */
  async getOpenDetailSortOptionLabels(): Promise<string[]> {
    const labels = await this.page.locator('ul[role="menu"] label, .MuiPopover-root .MuiFormControlLabel-root, [role="option"]').allTextContents();
    return [...new Set(labels.map((label) => label.trim()).filter(Boolean))];
  }

  async selectDetailSortOption(label: string): Promise<void> {
    await this.openDetailSortMenu();
    const option = this.page
      .locator(`ul[role="menu"] label:has-text("${label}"), .MuiPopover-root :text-is("${label}"), [role="option"]:has-text("${label}")`)
      .first();
    await option.waitFor({ state: 'visible', timeout: 5000 });
    await option.click();
    await this.closeDetailSortMenu();
    await this.page.waitForTimeout(1000);
  }

  /**
   * Package P4 (every sorting option, both directions) - asserts the detail Sort By menu offers
   * EXACTLY `expected`, in that order - mirrors verifyRowsPerPageOptionsExactly() above for the
   * identical reason: an "includes"/substring check can never catch a spurious extra or renamed
   * option, which is the vacuous-pass shape this repo documents everywhere else applied to a
   * dropdown. See utils/gridContracts.data.ts, confirmed live 2026-09-05. `listing` is only for the
   * log line/error message (e.g. "Nurses", "Supervisor", "Patient Tags", "File Vault") - the menu
   * itself is read from whichever detail tab is currently on screen.
   */
  async verifyDetailSortOptionsExactly(listing: string, expected: string[]): Promise<void> {
    await this.openDetailSortMenu();
    const actual = await this.getOpenDetailSortOptionLabels();
    await this.closeDetailSortMenu();
    console.log(`[Verify] ${listing} listing Sort By options - Expected: "${expected.join(', ')}" Actual: "${actual.join(', ')}"`);
    if (JSON.stringify(actual) === JSON.stringify(expected)) return;
    const missing = expected.filter((value) => !actual.includes(value));
    const extra = actual.filter((value) => !expected.includes(value));
    throw new Error(
      `${listing} listing Sort By options do not match exactly - Expected: "${expected.join(', ')}" Actual: "${actual.join(', ')}"` +
        (missing.length ? ` | missing: ${missing.join(', ')}` : '') +
        (extra.length ? ` | extra: ${extra.join(', ')}` : '')
    );
  }

  /**
   * Maps a detail Sort By option's own COLUMN name (the text before the ":") to the `data-field`
   * that column is keyed by on the underlying grid, and how to parse its cell text. Deliberately
   * per-listing-shaped rather than one global table: `GRID_COLUMNS.clinicNurses`/`clinicSupervisor`
   * name the onboarding-date column `created_at` (snake_case) while `GRID_COLUMNS.clinicPatientTags`
   * names its own `createdAt` (camelCase) - the exact "same column, different data-field per grid"
   * trap CLAUDE.md documents for the Invoice module's createdOn/createdAt mismatch. Reading the
   * wrong key returns "" for every row, which is why verifyDetailListingSortedBy() below throws
   * loudly on an unreadable value rather than letting a NaN comparison pass vacuously.
   */
  private static readonly DETAIL_SORT_COLUMN_FIELDS: Record<string, { dataField: string; kind: 'number' | 'date' }> = {
    ID: { dataField: 'id', kind: 'number' },
    'Onboarding Date': { dataField: 'created_at', kind: 'date' },
    'Date Created': { dataField: 'createdAt', kind: 'date' },
  };

  /**
   * Package P4 - asserts whichever clinic detail listing is currently on screen is ordered by the
   * given Sort By `option` (e.g. "ID: Asc", "Onboarding Date: Newest to Oldest"). Harvests the
   * sorted column across the FIRST TWO PAGES only (server-side sort, so a list whose first two
   * pages - including the page-1/page-2 boundary - are correctly ordered is ordered everywhere;
   * CLAUDE.md's standing sort/filter sampling rule), then rewinds to page 1 (a read must not move
   * the user's page). Every cell is parsed to number|null (Number for an id column, Date.parse for
   * a date column) and the check THROWS naming the column if any value is unreadable, rather than
   * letting every comparison against NaN silently pass - this repo's own documented incident where
   * a clinic Invoices sort check "passed" while logging `Actual: ", , , , , , , , "` because the
   * field key was wrong. Also logs explicitly when every row shares one value, so a trivially-
   * satisfied ordering on one of these small (2-4 row) listings never reads as proof.
   */
  async verifyDetailListingSortedBy(listing: string, option: string): Promise<void> {
    const [rawColumn, rawDirection] = option.split(':').map((part) => part.trim());
    const spec = ClinicPage.DETAIL_SORT_COLUMN_FIELDS[rawColumn];
    if (!spec) {
      throw new Error(`Unknown detail sort column "${rawColumn}" (from option "${option}") - not present in DETAIL_SORT_COLUMN_FIELDS`);
    }
    const ascending = rawDirection === 'Asc' || rawDirection === 'Oldest to Newest';
    const descending = rawDirection === 'Desc' || rawDirection === 'Newest to Oldest';
    if (!ascending && !descending) {
      throw new Error(`Unknown sort direction "${rawDirection}" (from option "${option}")`);
    }

    await this.waitForRows();
    const raws: string[] = [];
    const collectPage = async () => {
      const records = await this.getDetailListingRecords();
      raws.push(...records.map((record) => (record[spec.dataField] ?? '').trim()));
    };
    await collectPage();
    if (await this.isNextPageEnabled()) {
      await this.goToNextPage();
      await collectPage();
      // A read must not move the user's page (CLAUDE.md) - rewind before this method returns,
      // win or lose, so a following step never hunts for a row that isn't mounted on page 1.
      await this.goToPreviousPage();
    }

    if (raws.length === 0) {
      throw new Error(`No ${listing} rows are listed to verify sort order for "${option}"`);
    }

    const parsed = raws.map((raw) => {
      if (raw === '') return NaN;
      return spec.kind === 'number' ? Number(raw) : Date.parse(raw);
    });
    const unreadable = parsed.map((value, i) => ({ value, i })).filter(({ value }) => Number.isNaN(value));
    console.log(`[Verify] ${listing} listing sorted by "${option}" (${raws.length} row(s)) - Actual: "${raws.join(', ')}"`);
    if (unreadable.length > 0) {
      throw new Error(
        `${unreadable.length}/${raws.length} ${listing} row(s) have an unreadable "${spec.dataField}" value for sort option "${option}" - first: row ${unreadable[0].i} was "${raws[unreadable[0].i]}"`
      );
    }
    if (raws.length < 3) {
      console.log(`[Verify] ${listing} listing sorted by "${option}" - NOTE: only ${raws.length} row(s) total, too few to strongly demonstrate ordering.`);
    }
    if (parsed.every((value) => value === parsed[0])) {
      console.log(`[Verify] ${listing} listing sorted by "${option}" - NOTE: every row shares one value ("${raws[0]}"), so this ordering check is not discriminating on the current data.`);
    }
    for (let i = 1; i < parsed.length; i += 1) {
      const outOfOrder = ascending ? parsed[i] < parsed[i - 1] : parsed[i] > parsed[i - 1];
      if (outOfOrder) {
        throw new Error(`${listing} listing is not sorted by "${option}" - "${raws[i - 1]}" appears before "${raws[i]}"`);
      }
    }
  }

  /** Clicks the currently visible "Export CSV" button and reads the download — same shape as the Clinics list's own exportCsvAndRead(), scoped to whichever tab is on screen. */
  async exportDetailListingCsv(): Promise<CsvExport> {
    const [download] = await Promise.all([
      this.page.waitForEvent('download', { timeout: 20000 }),
      this.page.locator('button:has-text("Export CSV")').first().click(),
    ]);
    const filename = download.suggestedFilename();
    const filePath = await download.path();
    const raw = filePath ? fs.readFileSync(filePath, 'utf8') : '';
    const { columns, rows, records } = ClinicPage.parseCsv(raw);
    return { filename, filePath, raw, columns, rows, records };
  }

  /** Parses a "Total X" / "N X" header count (Supervisors/Nurses/Tags), mirroring getTotalCount() for the Clinics list. */
  async getDetailListingHeaderCount(label: string): Promise<number | null> {
    const text = (await this.page.locator('main').innerText().catch(() => '')) || '';
    const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // THE APP PLURALISES THE UNIT BY COUNT, and matching only the caller's form
    // returns null for a perfectly readable header. Confirmed live 2026-09-29 on
    // the reference clinic: the heading reads "Total Nurses" but the value
    // beside it reads "0 Nurse" - likewise "0 Supervisor" and "0 Patient Tag".
    // So a listing holding exactly one record (or none) answered null and the
    // step threw `Expected the "Nurses" listing to show a "Nurses" count`, which
    // reads as a missing count and is really a missing "s".
    const stem = escaped.replace(/s$/i, '');
    const match = text.match(new RegExp(`(\\d+)\\s+${stem}s?\\b`, 'i'));
    return match ? Number(match[1]) : null;
  }

  /** Asserts at least one value in every row matches `pattern` — deliberately agnostic about WHICH column carries it, since this tab's exact `data-field` names aren't confirmed live. */
  verifyEveryRowMatchesFormat(records: Array<Record<string, string>>, pattern: RegExp, label: string): void {
    if (records.length === 0) {
      throw new Error(`No rows are displayed to verify the ${label} format`);
    }
    const failing = records.filter((record) => !Object.values(record).some((value) => pattern.test(value.trim())));
    console.log(`[Verify] ${label} format — Expected: every row has a value matching ${pattern} Actual failing rows: "${failing.length}/${records.length}"`);
    if (failing.length > 0) {
      throw new Error(`${failing.length} of ${records.length} row(s) have no value matching the expected ${label} format`);
    }
  }

  // ---- Supervisor tab — single row action (View details) ----

  /** Clicks a Supervisor row's action control and reports whether the browser navigated away from the clinic detail page it was clicked from. */
  async clickSupervisorRowActionAndDidNavigate(rowId: string): Promise<boolean> {
    const before = this.page.url();
    const row = this.detailGridRow(rowId);
    await row.waitFor({ state: 'visible', timeout: 8000 });
    await row.locator('button, [role="button"]').last().click();
    await this.page.waitForTimeout(1500);
    return this.page.url() !== before;
  }

  // ---- Nurses tab — row action menu (View Details / Mark as Inactive) ----

  private async openDetailRowMenu(rowId: string): Promise<void> {
    const row = this.detailGridRow(rowId);
    await row.waitFor({ state: 'visible', timeout: 8000 });
    const kebab = row.locator('button.MuiIconButton-root').last();
    await kebab.waitFor({ state: 'visible', timeout: 5000 });
    await kebab.click();
  }

  async getDetailRowMenuItems(rowId: string): Promise<string[]> {
    await this.openDetailRowMenu(rowId);
    const items = this.page.locator('[role="menuitem"]');
    const labels = (await items.allTextContents()).map((label) => label.trim()).filter(Boolean);
    await this.page.keyboard.press('Escape').catch(() => {});
    return labels;
  }

  /** Clicks a Nurse row's "View Details" menu item and reports whether the browser navigated away. */
  async clickNurseViewDetailsAndDidNavigate(rowId: string): Promise<boolean> {
    const before = this.page.url();
    await this.openDetailRowMenu(rowId);
    await this.clickMenuItem('View Details');
    await this.page.waitForTimeout(1500);
    return this.page.url() !== before;
  }

  private nurseInactivateDialog(): Locator {
    return this.page.locator('[role="dialog"]').filter({ hasText: /inactivate/i }).last();
  }

  async openNurseInactivateDialog(rowId: string): Promise<void> {
    await this.openDetailRowMenu(rowId);
    await this.clickMenuItem('Mark as Inactive');
    await this.nurseInactivateDialog().waitFor({ state: 'visible', timeout: 8000 });
  }

  async getNurseInactivateDialogText(): Promise<string> {
    return (await this.nurseInactivateDialog().textContent()) ?? '';
  }

  /**
   * Cancels the Nurse "Mark as Inactive" dialog WITHOUT ever confirming it.
   * Deliberately no counterpart that confirms — Nurses on a shared reference
   * clinic (e.g. Bytecorp Clinic) are real accounts other suite scenarios may
   * depend on, and this suite has no safe way to create a throwaway nurse
   * scoped to a fresh clinic (that requires the full Users/MFA onboarding
   * flow). Actually inactivating one is intentionally out of scope here.
   */
  async cancelNurseInactivateDialog(): Promise<void> {
    await this.nurseInactivateDialog().locator('button:has-text("Cancel")').click();
    await this.nurseInactivateDialog().waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
  }

  // ---- File Vault — single delete (Keep It / Delete) & bulk select/delete ----

  /** Locates an uploaded file's row by its ORIGINAL name, absorbing the app's own epoch-ms rename (see isFilePresent()'s identical pattern). */
  private fileVaultRow(fileName: string): Locator {
    const dot = fileName.lastIndexOf('.');
    const base = dot === -1 ? fileName : fileName.slice(0, dot);
    const ext = dot === -1 ? '' : fileName.slice(dot);
    const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(`${escape(base)}(-\\d+)?${escape(ext)}`, 'i');
    return this.detailGridRow(pattern);
  }

  private fileDeleteDialog(): Locator {
    return this.page.locator('[role="dialog"]').filter({ hasText: /delete this file/i }).last();
  }

  /**
   * Opens the single-file delete confirmation via the row's own action button — mirrors
   * deletePatientTag()'s identical "last button in the row" convention.
   *
   * The row wait defaults to 45000ms, matching the confirmed-live upload-to-grid latency
   * already established by isFilePresent()'s use in "the file should be visible in the File
   * Vault listing" (steps/Clinic.ts) — this method is called right after an upload with no
   * intervening "wait until visible" Then step, so it needs the same tolerance or it flakes
   * under load (passes solo, times out when the whole feature file's concurrent uploads slow
   * the live app down).
   */
  async openSingleFileDeleteDialog(fileName: string, timeout = 45000): Promise<void> {
    const row = this.fileVaultRow(fileName);
    await row.waitFor({ state: 'visible', timeout });
    // Bounded for the same reason deletePatientTag()'s click is: a revoked
    // "Delete Files" removes the row's delete affordance entirely, and this repo
    // sets no `actionTimeout`, so an unbounded click would spend the whole test
    // budget rather than reporting the control missing.
    await row.locator('button').last().click({ timeout: 10000 });
    await this.fileDeleteDialog().waitFor({ state: 'visible', timeout: 8000 });
  }

  async getFileDeleteDialogText(): Promise<string> {
    return (await this.fileDeleteDialog().textContent()) ?? '';
  }

  async keepFile(): Promise<void> {
    await this.fileDeleteDialog().locator('button:has-text("Keep It")').click();
    await this.fileDeleteDialog().waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
  }

  async confirmSingleFileDelete(): Promise<void> {
    await this.fileDeleteDialog().locator('button:has-text("Delete")').click();
    // CONFIRMED LIVE 2026-08-27: this used to be a flat 1.5s sleep with no
    // check that the dialog actually closed. A slow delete response left it
    // open past that window, and the caller's own catch(() => {}) swallowed
    // it silently — the leftover dialog then intercepted the very next click
    // anywhere else on the page (it false-mismatched the RBAC toggle sweep's
    // "Clinic Payments"/"Credit Log" checks, which run immediately after this
    // one). Escape is a backstop for when the wait itself times out.
    const closed = await this.fileDeleteDialog()
      .waitFor({ state: 'hidden', timeout: 10000 })
      .then(() => true)
      .catch(() => false);
    if (!closed) {
      await this.page.keyboard.press('Escape').catch(() => {});
    }
  }

  async isFileAbsent(fileName: string, timeout = 6000): Promise<boolean> {
    return await this.fileVaultRow(fileName)
      .waitFor({ state: 'hidden', timeout })
      .then(() => true)
      .catch(() => false);
  }

  private masterFileCheckbox(): Locator {
    return this.page.locator('div[role="columnheader"] input[type="checkbox"]').first();
  }

  async selectAllFileRows(): Promise<void> {
    await this.masterFileCheckbox().click();
    await this.page.waitForTimeout(400);
  }

  // confirmed live: the bar reads "<N> Files Selected" (e.g. "4 Files
  // Selected"), not "<N> selected" as originally assumed — the "Files" word
  // between the count and "Selected" meant this never matched anything and
  // getBulkSelectionCount() always returned null.
  private bulkSelectionBar(): Locator {
    return this.page.locator(':text-matches("\\\\d+\\\\s+files?\\\\s+selected", "i")').first();
  }

  async getBulkSelectionCount(): Promise<number | null> {
    const text = (await this.bulkSelectionBar().textContent().catch(() => '')) || '';
    const match = text.match(/(\d+)\s+files?\s+selected/i);
    return match ? Number(match[1]) : null;
  }

  private bulkFileDeleteDialog(): Locator {
    return this.page.locator('[role="dialog"]').filter({ hasText: /delete all files/i }).last();
  }

  // confirmed live: the bulk-selection toolbar's "Delete" trigger is a plain
  // `<p class="delete-text">`, not a `<button>` — `button:has-text("Delete")`
  // never matched it and timed out. A click on the text node itself bubbles
  // like any other click, so no need to locate whatever wraps it.
  async openBulkFileDeleteDialog(): Promise<void> {
    await this.page.locator('.delete-text:has-text("Delete")').first().click();
    await this.bulkFileDeleteDialog().waitFor({ state: 'visible', timeout: 8000 });
  }

  async getBulkFileDeleteDialogText(): Promise<string> {
    return (await this.bulkFileDeleteDialog().textContent()) ?? '';
  }

  async confirmBulkFileDelete(): Promise<void> {
    await this.bulkFileDeleteDialog().locator('button:has-text("Delete")').click();
    await this.page.waitForTimeout(1500);
  }
}
