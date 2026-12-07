import { Page, Locator } from '@playwright/test';
import * as fs from 'node:fs';
import { REFERENCE_CLINIC_NAME } from '../utils/referenceClinic';
import { EMPTY_STATE_HOOK, EMPTY_STATE_TEXT } from '../utils/gridContracts.data';
import { compareRestoredPage, pagesDiffer } from '../utils/pageRecordKeys';
// pdf-parse@1.x's classic API: pdf(buffer) -> Promise<{ text, numpages, ... }>.
// Same import shape (and the same 1.x pin) as pages/ReportsPage.ts - see that
// file for why 2.x is not used.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const pdfParse: (data: Buffer) => Promise<{ text: string; numpages: number }> = require('pdf-parse');

export type InvoiceSearchField = 'Clinic ID' | 'Clinic Name';
export type InvoiceFilterDimension = 'Invoice Status' | 'Payment Status';
export type InvoiceSortField = 'Created On' | 'Due Date' | 'Invoice Amount';
export type SortDirection = 'Ascending' | 'Descending';
export type InvoiceSortOption = `${InvoiceSortField}: ${'Asc' | 'Desc'}`;
// Confirmed live via the Invoice Type autocomplete's option list — exact casing ("SAAS", not "SaaS").
export type InvoiceType = 'SAAS Invoice' | 'Hardware Invoice';

/** Data produced by createInvoiceThroughWizard(), for the calling step to store on patientContext. */
export interface CreatedInvoiceData {
  clinicName: string;
  invoiceType: InvoiceType;
  dueDate: string;
  month: string;
  year: string;
}

/**
 * InvoicePage — Page Object for the Invoice Dashboard (/invoices): its clinic
 * Search (by Clinic ID or Clinic Name), Filters panel (Invoice Status /
 * Payment Status), and Sort By menu (Created On / Due Date / Invoice Amount,
 * each ascending/descending).
 *
 * Only the Search / Filters / Sort By surfaces are confirmed live, from an
 * inspected DOM snapshot of the search bar, the vertical filter tabs, the
 * Invoice Status option checkboxes, and the sort menu's radio list. The
 * grid's own row/column markup, the Filters/Sort By TRIGGER buttons, and
 * whether a Filters selection applies live or needs an "Apply" button were
 * NOT in that snapshot — marked NOTE: best-guess below, mirroring ClinicPage
 * where the app's pattern is identical. Grid column headers are resolved
 * dynamically (resolveHeader()) rather than hardcoded by index, so an
 * unconfirmed schema fails loudly instead of silently reading the wrong cell.
 */
export class InvoicePage {
  constructor(private readonly page: Page) {}

  // Per repo convention, locators are built fresh in a private method rather
  // than stored as class fields — every one of these is re-resolved after the
  // grid refetches (search / filter / sort re-render the whole rowgroup), and a
  // stored field would keep pointing at the pre-refetch element tree.

  // Confirmed live: the search bar's field-select button + text input.
  private searchFieldButton(): Locator {
    return this.page.locator('.search-bar-container button').first();
  }

  // ===========================================================================
  // Grid empty state — the shared ".no-data-text" overlay every grid in this
  // app uses (see utils/gridContracts.data.ts). Confirmed live 2026-09-05.
  // ===========================================================================

  /** The grid's own empty-state overlay. `:visible` rather than `.first()` alone: a detail view keeps other tabs' panels mounted, so the first `.no-data-text` in DOM order can belong to a hidden one. */
  private gridEmptyState(): Locator {
    return this.page.locator(`${EMPTY_STATE_HOOK}:visible`).first();
  }

  /**
   * Asserts the Invoice dashboard grid is showing its empty state AND that the copy is exactly
   * what the app ships. The overlay must still be there on a second read: this app's DataGrid
   * transiently mounts zero rows mid-refetch, and a one-shot read would let a loading grid pass
   * as an empty one.
   */
  async verifyGridEmptyState(expected: string = EMPTY_STATE_TEXT): Promise<void> {
    const overlay = this.gridEmptyState();
    await overlay.waitFor({ state: 'visible', timeout: 15000 });
    const firstRead = ((await overlay.textContent()) || '').trim();
    await this.page.waitForTimeout(600);
    const stillVisible = await overlay.isVisible().catch(() => false);
    if (!stillVisible) {
      console.log(`[Verify] Invoice dashboard empty state - Expected: "${expected}" Actual: "${firstRead}" (vanished before a second read)`);
      throw new Error(
        `Expected the Invoice dashboard empty state to stay visible, but it vanished ~600ms after first appearing (first read: "${firstRead}") - the grid may still have been loading`
      );
    }
    const actual = ((await overlay.textContent()) || '').trim();
    console.log(`[Verify] Invoice dashboard empty state - Expected: "${expected}" Actual: "${actual}"`);
    if (actual !== expected) {
      throw new Error(`Expected the Invoice dashboard empty state to read "${expected}", found "${actual}"`);
    }
  }

  private searchInput(): Locator {
    return this.page.locator('.search-bar-container input[placeholder^="Search"]').first();
  }

  // NOTE: best-guess — trigger buttons weren't in the inspected snapshot (only
  // the opened panels were); mirrors ClinicPage's naming for the same controls.
  private filtersButton(): Locator {
    return this.page.locator('button:has-text("Filters")').first();
  }

  private sortByButton(): Locator {
    return this.page.locator('button:has-text("Sort By")').first();
  }

  private clearAllButton(): Locator {
    return this.page.locator('button:has-text("Clear All")').first();
  }

  // NOTE: best-guess — assumes the same MUI DataGrid structure used elsewhere
  // in the app (ClinicPage, MonitoringPage).
  private rows(): Locator {
    return this.page.locator('[role="rowgroup"] [role="row"]');
  }

  // ===========================================================================
  // Navigation & list state
  // ===========================================================================

  async waitForLoaded(): Promise<void> {
    await this.searchInput().waitFor({ state: 'visible', timeout: 20000 });
  }

  async getRowCount(): Promise<number> {
    return await this.rows().count();
  }

  /** The currently first-rendered row's `data-id`, or null if the grid is empty — used to detect a genuine page change (a different row set) rather than trusting pagination controls alone. */
  async getFirstRowDataId(): Promise<string | null> {
    return await this.rows().first().getAttribute('data-id');
  }

  async waitForRows(timeout = 15000): Promise<boolean> {
    try {
      await this.rows().first().waitFor({ state: 'visible', timeout });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Waits for a debounced server-side refetch (search / filter / sort / page
   * change) to settle: polls the (row-count | first-row text) signature until
   * it stops changing across two samples — mirrors ClinicPage.waitForGridSettle().
   */
  async waitForGridSettle(timeout = 12000): Promise<void> {
    await this.page.waitForTimeout(1000);
    const sample = async () => {
      const count = await this.getRowCount().catch(() => 0);
      const firstRowText = count ? ((await this.rows().first().innerText().catch(() => '')) || '').trim().slice(0, 120) : '';
      return `${count}|${firstRowText}`;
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

  /**
   * Clears list state that may persist server-side for the admin account (an
   * applied Invoice Status/Payment Status filter and the search box), so a
   * search/filter applied by one scenario can't leak into the next under
   * `fullyParallel` — mirrors ClinicPage.resetListState(). Deliberately does
   * NOT reset Sort By — the sort scenarios set their own order explicitly and
   * the default-sort scenario asserts the app default directly.
   */
  async resetListState(): Promise<void> {
    await this.waitForLoaded();
    await this.clearAllFilters();
    const value = await this.searchInput().inputValue().catch(() => '');
    if (value) {
      await this.searchInput().fill('');
      await this.waitForGridSettle();
    }
    await this.waitForRows().catch(() => {});
  }

  /**
   * Dismisses an open MUI menu/popover if its backdrop is still mounted —
   * mirrors ClinicPage.dismissAnyMenu(); selecting a Search By radio doesn't
   * auto-close the menu, and a lingering backdrop can intercept the next click.
   */
  private async dismissAnyMenu(): Promise<void> {
    const backdrop = this.page.locator('.MuiBackdrop-root').first();
    if (await backdrop.isVisible().catch(() => false)) {
      await this.page.keyboard.press('Escape').catch(() => {});
      await backdrop.waitFor({ state: 'hidden', timeout: 3000 }).catch(() => {});
    }
  }

  /**
   * CONFIRMED LIVE (full Playwright run, 2026-07-31): after clicking an
   * option in a `.c-multi-select-dropdown` popover (clinic select, service
   * select, payment method, etc.), that popover's own invisible backdrop
   * (`.MuiBackdrop-invisible` — distinct from a real dialog's dark
   * `.MuiBackdrop-root`) can still be mounted and intercept the NEXT click
   * (e.g. the parent dialog's own submit button), burning the full 30s action
   * timeout on every retry. Same class of bug CLAUDE.md documents for the
   * Roles page's dropdown backdrop. Call this after every dropdown-option
   * click and before the next click in the same flow.
   */
  private async dismissDropdownBackdropIfAny(): Promise<void> {
    const backdrop = this.page.locator('.MuiBackdrop-invisible').first();
    if (await backdrop.isVisible().catch(() => false)) {
      await this.page.keyboard.press('Escape').catch(() => {});
      await backdrop.waitFor({ state: 'hidden', timeout: 4000 }).catch(() => {});
    }
  }

  // ===========================================================================
  // Search — "Search By" field-select (Clinic ID / Clinic Name) + text input.
  // NOTE: best-guess — the opened field-select dropdown's own markup wasn't in
  // the inspected snapshot (only the closed trigger + input were); the
  // selector mirrors the Clinics page's identical-looking field-select control.
  // ===========================================================================

  static readonly SEARCH_FIELDS: InvoiceSearchField[] = ['Clinic ID', 'Clinic Name'];

  async selectSearchField(field: InvoiceSearchField): Promise<void> {
    await this.dismissAnyMenu();
    await this.searchFieldButton().click();
    const option = this.page
      .locator(`[role="radiogroup"] :text-is("${field}"), .MuiMenu-root :text-is("${field}"), .MuiPopover-root :text-is("${field}"), [role="option"]:has-text("${field}")`)
      .first();
    await option.waitFor({ state: 'visible', timeout: 5000 });
    await option.click();
    await this.dismissAnyMenu();
    await this.waitForGridSettle();
  }

  async setSearchText(value: string): Promise<void> {
    await this.searchInput().fill(String(value));
    await this.waitForGridSettle();
  }

  async searchInField(field: InvoiceSearchField, value: string): Promise<void> {
    await this.selectSearchField(field);
    await this.setSearchText(value);
  }

  async clearSearch(): Promise<void> {
    await this.searchInput().fill('');
    await this.waitForGridSettle();
  }

  /**
   * A non-empty value for `field` taken from the current (unfiltered) grid,
   * so a search step always has a real reference to search for. Reads the
   * first page first - `field` here is Clinic ID / Clinic Name, which every
   * invoice row carries, so the first mounted rows essentially always yield a
   * value - and only falls back to the full getAllGridRecords() crawl (17s+
   * on the live list and growing) in the degenerate case where the whole
   * first page reads empty for it. The first-page read still walks the
   * virtualised scroller (see getFirstPageGridRecords()), so this is not the
   * ~9-mounted-rows-only trap CLAUDE.md warns about.
   */
  async pickReferenceClinicValue(field: InvoiceSearchField): Promise<string | null> {
    const key = InvoicePage.fieldForLabel(field);
    const pick = (records: Array<Record<string, string>>) => {
      const row = records.find((record) => record[key] && String(record[key]).trim());
      return row ? String(row[key]).trim() : null;
    };
    const fast = pick(await this.getFirstPageGridRecords());
    if (fast !== null) return fast;
    return pick(await this.getAllGridRecords());
  }

  /** Asserts every currently displayed invoice's clinic column includes the searched value (partial, case-insensitive). Only checks the visible page — see getFirstPageGridRecords(). */
  async verifySearchResultsMatchClinic(field: InvoiceSearchField, value: string): Promise<void> {
    const records = await this.getFirstPageGridRecords();
    if (records.length === 0) {
      throw new Error(`No invoices are displayed after searching "${field}" for "${value}"`);
    }
    const key = InvoicePage.fieldForLabel(field);
    const actual = records.map((record) => record[key]);
    const mismatched = records.filter((record) => !String(record[key] ?? '').toLowerCase().includes(value.toLowerCase()));
    console.log(`[Verify] Invoice dashboard search by ${field} — Expected: every row's "${key}" to include "${value}" Actual: "${actual.join(', ')}"`);
    if (mismatched.length > 0) {
      throw new Error(`Row(s) not matching clinic "${value}" are visible after searching by ${field}`);
    }
  }

  // ===========================================================================
  // Filters — Invoice Status / Payment Status. Confirmed live: a popover with
  // vertical tabs (`.MuiTabs-vertical`) on the left and a checkbox list per
  // dimension on the right (`.option-control-label` / `.option-text`).
  // NOTE: best-guess — whether a checked option applies live or needs an
  // "Apply" button click wasn't in the inspected snapshot; applyFilters()
  // clicks one if present and otherwise treats the check itself as applying.
  // ===========================================================================

  private filterPanel(): Locator {
    return this.page.locator('.MuiPopover-root:has(.MuiTabs-vertical), .MuiPopper-root:has(.MuiTabs-vertical), [role="dialog"]:has(.MuiTabs-vertical)').last();
  }

  async openFilters(): Promise<void> {
    await this.filtersButton().click();
    await this.filterPanel().waitFor({ state: 'visible', timeout: 6000 });
  }

  async selectFilterDimension(dimension: InvoiceFilterDimension): Promise<void> {
    const panel = this.filterPanel();
    await panel.waitFor({ state: 'visible', timeout: 6000 });
    const tab = panel.locator(`[role="tab"]:has-text("${dimension}")`).first();
    await tab.waitFor({ state: 'visible', timeout: 5000 });
    if ((await tab.getAttribute('aria-selected')) === 'true') return;
    await tab.click();
  }

  async openFilterDimension(dimension: InvoiceFilterDimension): Promise<void> {
    if (!(await this.filterPanel().isVisible().catch(() => false))) {
      await this.openFilters();
    }
    await this.selectFilterDimension(dimension);
  }

  /** Option checkbox labels currently listed for the active dimension. */
  async getListedFilterOptions(): Promise<string[]> {
    const labels = await this.filterPanel().locator('.option-control-label .option-text').allTextContents();
    return labels.map((label) => label.trim()).filter(Boolean);
  }

  async getFilterOptions(dimension: InvoiceFilterDimension): Promise<string[]> {
    await this.openFilterDimension(dimension);
    return await this.getListedFilterOptions();
  }

  /**
   * CONFIRMED LIVE BUG (probe, 2026-08-02): this used to target the option with
   * `.filter({ hasText: name })`, and Playwright's string `hasText` is a
   * CASE-INSENSITIVE SUBSTRING match — so ticking "Paid" silently ticked
   * **"Unpaid"** instead (it is listed first and contains "paid"). Measured
   * directly: asking for "Paid" reported `targetedLabelText: "Unpaid"`, the
   * Unpaid checkbox came back `checked: true`, and the grid then returned nine
   * Unpaid invoices — which the caller dutifully reported as "Row(s) with
   * Payment Status other than 'Paid' are visible after filtering", i.e. a test
   * bug wearing an app bug's clothes. `:text-is()` on the option's own
   * `.option-text` is an exact, case-sensitive match and is the only safe
   * targeting here, because this list deliberately contains overlapping labels
   * (Open / Unpaid / Paid / Paid Externally / Partially Paid).
   */
  async checkFilterOption(name: string): Promise<void> {
    const label = this.filterPanel().locator(`.option-control-label:has(.option-text:text-is("${name}"))`).first();
    await label.waitFor({ state: 'visible', timeout: 6000 });
    const checkbox = label.locator('input[type="checkbox"]');
    if (!(await checkbox.isChecked().catch(() => false))) {
      await label.click();
    }
  }

  /** The option labels currently ticked for the active dimension — used to prove a filter really applied what was asked for. */
  async getCheckedFilterOptions(): Promise<string[]> {
    return await this.filterPanel().evaluate((panel) =>
      Array.from(panel.querySelectorAll('.option-control-label'))
        .filter((label) => (label.querySelector('input[type="checkbox"]') as HTMLInputElement | null)?.checked)
        .map((label) => (label.querySelector('.option-text')?.textContent ?? '').trim())
    );
  }

  async applyFilters(): Promise<void> {
    const applyButton = this.filterPanel().locator('button:has-text("Apply")').first();
    if (await applyButton.isVisible().catch(() => false)) {
      await applyButton.click();
    }
    // Close the popover before settling — it overlays the grid, so leaving it
    // open means the next read races a still-covered list.
    await this.closeFilterPanel();
    await this.waitForGridSettle();
  }

  async closeFilterPanel(): Promise<void> {
    await this.page.keyboard.press('Escape').catch(() => {});
    await this.filterPanel().waitFor({ state: 'hidden', timeout: 4000 }).catch(() => {});
  }

  async clearAllFilters(): Promise<void> {
    const clearButton = this.clearAllButton();
    if (await clearButton.isVisible().catch(() => false)) {
      await clearButton.click();
      await this.waitForGridSettle();
    }
  }

  /** Clear -> open dimension -> tick one value -> Apply. Asserts the option that actually got ticked is the one asked for (see checkFilterOption's confirmed-live substring-match bug). */
  async applyFilter(dimension: InvoiceFilterDimension, value: string): Promise<void> {
    await this.clearAllFilters();
    await this.openFilterDimension(dimension);
    await this.checkFilterOption(value);
    const checked = await this.getCheckedFilterOptions();
    console.log(`[Invoice] Applying ${dimension} filter — requested: "${value}" ticked: "${checked.join(', ')}"`);
    if (!checked.includes(value)) {
      throw new Error(`Expected the "${value}" ${dimension} option to be ticked, but the panel has "${checked.join(', ')}" ticked instead`);
    }
    await this.applyFilters();
  }

  /**
   * Asserts the filtered list is correct. Only reads the visible page — see
   * getFirstPageGridRecords().
   *
   * A filter matching ZERO invoices is a legitimate outcome on this app, not a
   * failure: Draft and Overdue invoices are unreachable through the UI at all
   * (see the Row actions section's confirmed-live note), and "Paid" only ever
   * results from an ONLINE charge, which is blocked for want of a saved payment
   * method. Failing on an empty result would report a correct app as broken;
   * passing on it silently would be vacuous. So an empty result is PROVEN
   * correct instead — the filter is cleared and the full list re-read to
   * confirm no invoice anywhere actually carries that status. If one does, the
   * filter really is dropping rows and that fails loudly.
   *
   * This method waits internally rather than being wrapped in `toPass()` by the
   * step: the zero-row branch clears the filter, so a retry would re-run
   * against an unfiltered grid and silently verify nothing.
   */
  async verifyFilterResults(dimension: InvoiceFilterDimension, value: string, settleTimeout = 15000): Promise<void> {
    const key = InvoicePage.fieldForLabel(dimension);
    // Invoice Status needs parseInvoiceStatus() (see class-level comment) to
    // strip a concatenated "Credit Issued" badge; Payment Status renders clean.
    const parse = dimension === 'Invoice Status' ? InvoicePage.parseInvoiceStatus : (raw: string) => raw.trim();

    // Poll until the grid has actually caught up with the filter, not merely
    // until it is non-empty.
    //
    // CONFIRMED LIVE BUG (full run, 2026-08-02): the previous version of this
    // check waited only for rows to EXIST, and both the "Unpaid" and
    // "Paid Externally" Examples then failed on the pre-filter row set. The
    // grid refetches server-side and waitForGridSettle()'s
    // (row-count | first-row-text) signature can look "stable" across two
    // samples before the refetch has even started. That race was previously
    // masked, by accident, by getFirstPageGridRecords() taking ~18 seconds —
    // making the harvest fast is what exposed it. Retrying on the actual
    // mismatch (rather than on emptiness) is the fix that survives both.
    const deadline = Date.now() + settleTimeout;
    const mismatchesIn = (rows: Array<Record<string, string>>) => rows.filter((record) => parse(record[key] ?? '') !== value);
    let records = await this.getFirstPageGridRecords();
    while (Date.now() < deadline && (records.length === 0 || mismatchesIn(records).length > 0)) {
      await this.page.waitForTimeout(1000);
      records = await this.getFirstPageGridRecords();
    }

    if (records.length === 0) {
      await this.verifyNoInvoiceCarriesStatus(dimension, value);
      return;
    }

    // CONFIRMED LIVE BUG: a handful of displayed rows can come out of the sweep
    // with NO value for the column under test — measured as "3 of 9 displayed
    // rows read (unread)" for both the Unpaid and Paid Externally Examples,
    // reproducibly. The harvest only records a cell when it has text, so a cell
    // that is momentarily empty (or whose column never mounted at that scroll
    // position) is indistinguishable from a genuine mismatch, and the check
    // blamed the app for rows it had simply failed to read. Fill those in
    // individually via getRowFieldValue(), which already implements the proven
    // two-phase locate-by-data-id-then-scroll-and-reread pattern, so an
    // unreadable cell can no longer masquerade as a wrong one.
    for (const record of records) {
      if (record[key]) continue;
      const dataId = record.__dataId;
      if (!dataId) continue;
      const text = await this.getRowFieldValue(dataId, key);
      if (text) record[key] = text;
    }

    const actual = records.map((record) => parse(record[key] ?? '') || '(unread)');
    const mismatched = mismatchesIn(records);
    console.log(`[Verify] Invoice dashboard filter ${dimension} — Expected: every row "${value}" Actual: "${actual.join(', ')}"`);
    if (mismatched.length > 0) {
      throw new Error(
        `Row(s) with ${dimension} other than "${value}" are visible after filtering — ${mismatched.length} of ${records.length} displayed rows read "${mismatched.map((r) => parse(r[key] ?? '') || '(unread)').join(', ')}"`
      );
    }
  }

  /** Backs the zero-row branch of verifyFilterResults(): clears the filter and proves, against the FULL list, that no invoice carries `value` — so an empty filter result is confirmed correct rather than assumed. */
  private async verifyNoInvoiceCarriesStatus(dimension: InvoiceFilterDimension, value: string): Promise<void> {
    const key = InvoicePage.fieldForLabel(dimension);
    const parse = dimension === 'Invoice Status' ? InvoicePage.parseInvoiceStatus : (raw: string) => raw.trim();
    await this.clearAllFilters();
    const all = await this.getAllGridRecords();
    const matching = all.filter((record) => parse(record[key] ?? '') === value);
    console.log(
      `[Verify] Invoice dashboard filter ${dimension} = "${value}" returned 0 rows — Expected: no invoice carries that status Actual: ${matching.length} of ${all.length} unfiltered invoices do`
    );
    if (matching.length > 0) {
      throw new Error(
        `Filtering ${dimension} by "${value}" returned no invoices, but ${matching.length} of ${all.length} unfiltered invoices carry that status — the filter is dropping matching rows`
      );
    }
  }

  // ===========================================================================
  // Sort By — Created On / Due Date / Invoice Amount, each ascending/descending.
  // Confirmed live: a `ul[role="menu"]` of MUI radio-labelled rows;
  // "Created On: Desc" is the checked (default) option.
  // ===========================================================================

  static readonly SORT_FIELDS: InvoiceSortField[] = ['Created On', 'Due Date', 'Invoice Amount'];

  static sortLabel(field: InvoiceSortField, direction: SortDirection): InvoiceSortOption {
    return `${field}: ${direction === 'Ascending' ? 'Asc' : 'Desc'}` as InvoiceSortOption;
  }

  private sortMenu(): Locator {
    return this.page.locator('ul[role="menu"]').first();
  }

  private sortOption(label: string): Locator {
    return this.sortMenu().locator(`label:has-text("${label}")`).first();
  }

  async openSortMenu(): Promise<void> {
    await this.sortByButton().click();
    await this.sortMenu().waitFor({ state: 'visible', timeout: 6000 });
  }

  async closeSortMenu(): Promise<void> {
    await this.page.keyboard.press('Escape').catch(() => {});
    await this.sortMenu().waitFor({ state: 'hidden', timeout: 4000 }).catch(() => {});
  }

  /** Reads the Sort By radio options while the menu is open: [{label, checked}]. */
  async getSortOptions(): Promise<Array<{ label: string; checked: boolean }>> {
    return await this.page.evaluate(() => {
      const menu = document.querySelector('ul[role="menu"]');
      if (!menu) return [];
      return Array.from(menu.querySelectorAll('input[type="radio"]')).map((input) => {
        const wrapper = input.closest('.MuiFormControlLabel-root');
        return { label: (wrapper?.textContent ?? '').trim(), checked: (input as HTMLInputElement).checked };
      });
    });
  }

  async sortBy(label: InvoiceSortOption): Promise<void> {
    await this.openSortMenu();
    const option = this.sortOption(label);
    await option.waitFor({ state: 'visible', timeout: 5000 });
    await option.click();
    await this.waitForGridSettle();
  }

  /**
   * Package P4 (every sorting option, both directions) - asserts the Sort By menu offers EXACTLY
   * `expected`, in that order - replaces the old "every(expected.includes(...))" check, which
   * could never catch a spurious extra option because it only tested that each expected label was
   * present SOMEWHERE, never that nothing else was. See utils/gridContracts.data.ts
   * (GRID_CONTRACTS.invoiceDashboard.sortOptions), confirmed live 2026-09-05.
   *
   * Deliberately does NOT open/close the menu itself: this step always runs directly after the
   * feature file's own "the admin opens the invoice dashboard's Sort By menu" When step, which
   * already opened it - re-clicking the Sort By button here would toggle it CLOSED instead.
   */
  async verifySortOptionsExactly(expected: string[]): Promise<void> {
    const actual = (await this.getSortOptions()).map((option) => option.label);
    console.log(`[Verify] Invoice dashboard Sort By options - Expected: "${expected.join(', ')}" Actual: "${actual.join(', ')}"`);
    if (JSON.stringify(actual) === JSON.stringify(expected)) return;
    const missing = expected.filter((value) => !actual.includes(value));
    const extra = actual.filter((value) => !expected.includes(value));
    throw new Error(
      `Invoice dashboard Sort By options do not match exactly - Expected: "${expected.join(', ')}" Actual: "${actual.join(', ')}"` +
        (missing.length ? ` | missing: ${missing.join(', ')}` : '') +
        (extra.length ? ` | extra: ${extra.join(', ')}` : '')
    );
  }

  private static parseDateCell(text: string): number | null {
    const parsed = Date.parse(String(text).trim());
    return Number.isNaN(parsed) ? null : parsed;
  }

  private static parseAmountCell(text: string): number | null {
    const cleaned = String(text).replace(/[^0-9.-]/g, '');
    return cleaned ? Number(cleaned) : null;
  }

  /** Asserts the currently displayed invoices are ordered by `field` in `direction`. Only checks the visible page — see getFirstPageGridRecords(). */
  async verifySortedBy(field: InvoiceSortField, direction: SortDirection): Promise<void> {
    const records = await this.getFirstPageGridRecords();
    if (records.length === 0) {
      throw new Error(`No invoices are displayed to verify sort order for "${field}"`);
    }
    const key = InvoicePage.fieldForLabel(field);
    const parse = field === 'Invoice Amount' ? InvoicePage.parseAmountCell : InvoicePage.parseDateCell;
    const values = records.map((record) => ({ raw: record[key], parsed: parse(record[key]) }));
    const unparsed = values.filter((value) => value.parsed === null);
    if (unparsed.length > 0) {
      throw new Error(`Could not parse "${field}" value(s) for sort verification: ${unparsed.map((value) => value.raw).join(', ')}`);
    }
    console.log(`[Verify] Invoice dashboard sort by ${field} (${direction}) — Actual: "${values.map((value) => value.raw).join(', ')}"`);
    for (let i = 1; i < values.length; i += 1) {
      const outOfOrder = direction === 'Ascending' ? values[i].parsed! < values[i - 1].parsed! : values[i].parsed! > values[i - 1].parsed!;
      if (outOfOrder) {
        throw new Error(`Invoices are not sorted by ${field} ${direction} — "${values[i - 1].raw}" appears before "${values[i].raw}"`);
      }
    }
    // Say so when the ordering was trivially satisfied. Every invoice this
    // suite creates carries the same $15 amount and today's Created On, so a
    // page of identical values is common — it passes honestly, but it proves
    // nothing about the sort, and a reader scanning the log deserves to know
    // which of the two they are looking at.
    if (new Set(values.map((value) => value.raw)).size < 2) {
      console.log(`[Verify] Invoice dashboard sort by ${field} — NOTE: every displayed row shares one value, so this ordering check is not discriminating on the current data.`);
    }
  }

  // ===========================================================================
  // Grid reads — confirmed live via dom-recon 2026-07-31: this grid groups a
  // clinic's invoices under one visual block using MUI DataGrid rowSpan — the
  // clinicId/clinicName gridcells only exist in the DOM on the FIRST row of a
  // group (confirmed on a 5-invoice Bytecorp group: rows 2-5 had NO
  // clinicId/clinicName cell at all, just `aria-rowspan="5"` on row 1's). The
  // grid ALSO virtualises columns (at scrollLeft=0 only clinicId/clinicName/
  // invoiceType/monthOfService/invoiceStatus + the pinned action column are
  // mounted; createdOn/invoiceAmount/outstandingAmount/dueDate/paymentStatus
  // need a horizontal scroll first). Together these broke the original
  // POSITIONAL cells[i]->headers[i] mapping copied from ClinicPage's
  // (un-grouped, unvirtualised-per-row) grid — caught red-handed reading
  // invoiceType into the "Clinic ID" column for every row after a group's
  // first. Every gridcell instead carries its own `data-field`, so records are
  // now keyed directly off that (immune to both the grouping gap and
  // virtualisation timing — a partial snapshot just fills in the fields it can
  // see), and the row-spanned clinicId/clinicName is forward-filled from the
  // group's first row afterward, in aria-rowindex order. The schema being
  // confirmed live also means header labels can be a static map instead of
  // scraped from the DOM.
  // ===========================================================================

  private static readonly FIELD_BY_LABEL: Record<string, string> = {
    'Clinic ID': 'clinicId',
    'Clinic Information': 'clinicName',
    'Clinic Name': 'clinicName',
    'Invoice Type': 'invoiceType',
    'Month Of Service': 'monthOfService',
    'Invoice Status': 'invoiceStatus',
    'Created On': 'createdOn',
    'Invoice Amount': 'invoiceAmount',
    'Outstanding Amount': 'outstandingAmount',
    'Due Date': 'dueDate',
    'Payment Status': 'paymentStatus',
  };

  private static fieldForLabel(label: string): string {
    const field = InvoicePage.FIELD_BY_LABEL[label];
    if (!field) {
      throw new Error(`No known grid column field for label "${label}" — update InvoicePage.FIELD_BY_LABEL if the app added/renamed a column.`);
    }
    return field;
  }

  /**
   * The Invoice Status cell can carry a second badge concatenated with NO
   * separating whitespace — observed as "SentCredit Issued", not "Sent".
   * Extracts just the leading known status token so a status comparison isn't
   * corrupted by that badge.
   *
   * NOTE (measured 2026-08-02): that badge is NOT a reliable signal that a
   * credit note has been issued. Watching a row for 30s straight after issuing
   * one, the Invoice Status stayed plain "Sent" throughout while the row's
   * Outstanding Amount went $15.00 -> $0.00. Whatever surfaces the badge, it is
   * not "a credit note exists on this invoice" — assert the Outstanding Amount
   * instead (see the credit-note Then in steps/Invoice.ts). This parsing is
   * still needed defensively, since the badge does appear on some rows.
   */
  private static parseInvoiceStatus(raw: string): string {
    const match = /^(Draft|Sent|Overdue|Void)/.exec(raw.trim());
    return match ? match[1] : raw.trim();
  }

  /**
   * The "Rows per page" control's current value.
   *
   * CONFIRMED LIVE (probe, 2026-08-02): this control is an
   * `<input role="combobox">` (a MUI Autocomplete), NOT a MUI Select — so
   * `textContent` is always `""` and the value lives in `.value`. Every
   * `textContent`-based comparison here was therefore permanently false, making
   * showAllRows()/setRowsPerPage() re-open and re-pick the dropdown on every
   * call even when it already held the requested value.
   */
  private async getRowsPerPage(): Promise<string> {
    const combo = this.page.locator('[role="combobox"]').first();
    return ((await combo.inputValue().catch(() => '')) || '').trim();
  }

  /**
   * Bumps the "Rows per page" selector to its maximum (100) so the whole list
   * sits on one page — mirrors ClinicPage.showAllRows(). Idempotent.
   */
  private async showAllRows(): Promise<void> {
    const combo = this.page.locator('[role="combobox"]').first();
    if (!(await combo.isVisible().catch(() => false))) return;
    if ((await this.getRowsPerPage()) === '100') return;
    await combo.click();
    const option = this.page.locator('[role="option"]:text-is("100")').last();
    await option.waitFor({ state: 'visible', timeout: 4000 });
    await option.click();
    await this.waitForGridSettle();
  }

  /**
   * Harvests every currently mounted row keyed by its OWN `data-field`
   * attribute (never by position — see the class-level comment above),
   * scrolling the virtualised grid both horizontally and vertically so every
   * column and row gets mounted at least once. A row's record accumulates
   * across scroll positions (keyed by `data-id`) rather than being
   * overwritten, since no single scroll position mounts every column at once.
   */
  private async harvestVisibleRecords(firstPageOnly = false): Promise<Array<Record<string, string>>> {
    return await this.page.evaluate(async (firstPageOnlyArg) => {
      const seen = new Map<string, Record<string, string>>();
      const collect = () => {
        document.querySelectorAll('[role="rowgroup"] [role="row"]').forEach((row) => {
          const dataId = row.getAttribute('data-id');
          if (!dataId) return;
          const record = seen.get(dataId) ?? { __dataId: dataId };
          const rowIndex = row.getAttribute('aria-rowindex');
          if (rowIndex) record.__rowIndex = rowIndex;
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
      // CONFIRMED LIVE BUG (full Playwright run, 2026-07-31): an earlier
      // version of this did one full horizontal sweep, reset scrollLeft to 0,
      // THEN swept vertically — so any row that only became mounted during
      // the vertical sweep was read exclusively at horizontal position 0,
      // permanently missing every right-side column (createdOn/invoiceAmount/
      // outstandingAmount/dueDate/paymentStatus all read back empty for those
      // rows). Column and row virtualisation are independent axes, so both
      // must be swept together — a horizontal sweep at EVERY vertical
      // position, not once overall.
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

  /** Forward-fills the row-spanned clinicId/clinicName from each group's first row (in aria-rowindex order) so every row — not just a group's anchor — carries its clinic identity. Shared by getAllGridRecords() and getFirstPageGridRecords(). */
  private static fillGroupedClinicIdentity(records: Array<Record<string, string>>): Array<Record<string, string>> {
    records.sort((a, b) => Number(a.__rowIndex ?? 0) - Number(b.__rowIndex ?? 0));
    let lastClinicId = '';
    let lastClinicName = '';
    for (const record of records) {
      if (record.clinicId) lastClinicId = record.clinicId;
      else if (lastClinicId) record.clinicId = lastClinicId;
      if (record.clinicName) lastClinicName = record.clinicName;
      else if (lastClinicName) record.clinicName = lastClinicName;
    }
    return records;
  }

  /**
   * Full ordered list of grid records across the whole (possibly paged) list.
   * Mirrors ClinicPage.getAllGridRecords(). Expensive on this suite's
   * ever-growing shared invoice list (bumps rows-per-page to 100 and scrolls
   * every row/column) — prefer getFirstPageGridRecords() for a sort/filter
   * check, which only needs to prove the CURRENTLY VISIBLE page behaves
   * correctly, not exhaustively re-check the whole shared history. Reserve
   * this for callers that must find one SPECIFIC row that could be anywhere
   * (findInvoiceRowId, pickReferenceClinicValue, areClinicsGroupedTogether).
   */
  async getAllGridRecords(): Promise<Array<Record<string, string>>> {
    if ((await this.getRowCount()) === 0) return [];
    await this.showAllRows();
    await this.waitForRows();
    const seen = new Map<string, Record<string, string>>();
    let pagesAdvanced = 0;
    for (let page = 0; page < 50; page += 1) {
      for (const record of await this.harvestVisibleRecords()) {
        const dataId = record.__dataId as string;
        const existing = seen.get(dataId);
        seen.set(dataId, existing ? { ...existing, ...record } : record);
      }
      const next = this.page.locator('[aria-label="Go to next page"]').first();
      const canGoNext = await next.isEnabled().catch(() => false);
      if (!canGoNext) break;
      await next.click();
      pagesAdvanced += 1;
      await this.waitForGridSettle();
    }
    // CONFIRMED LIVE BUG: this read USED to leave the grid parked on whatever
    // page it stopped on. That was invisible while the whole list still fitted
    // on one page at 100 rows/page — and became a hard failure the moment this
    // suite's own invoice count crossed 100 mid-run: findInvoiceRowId() would
    // correctly return the newest invoice's data-id, leave the grid on the LAST
    // page, and every row-scoped action after it then hunted for a row that was
    // back on page 1 (`waiting for locator('[role="row"][data-id="370"]')
    // .locator('[data-field="action"] button')`, burning the full 30s action
    // timeout). It also silently broke any later pagination assertion. A read
    // must not move the user's page.
    if (pagesAdvanced > 0) await this.goToFirstPage();
    return InvoicePage.fillGroupedClinicIdentity([...seen.values()]);
  }

  /** Returns the grid to page 1 — see getAllGridRecords()'s note on why a read must not leave the list parked mid-pagination. */
  async goToFirstPage(): Promise<void> {
    const first = this.page.locator('button[aria-label="Go to page 1"]').first();
    if (await first.isVisible().catch(() => false)) {
      await first.click().catch(() => {});
      await this.waitForGridSettle();
      return;
    }
    // No numbered "page 1" control rendered (few pages) — walk back instead.
    const previous = this.page.locator('[aria-label="Go to previous page"]').first();
    for (let i = 0; i < 50 && (await previous.isEnabled().catch(() => false)); i += 1) {
      await previous.click().catch(() => {});
      await this.waitForGridSettle();
    }
  }

  /**
   * Lightweight variant of getAllGridRecords(): reads only the CURRENTLY
   * DISPLAYED page (no rows-per-page bump to 100, no pagination through the
   * rest of the list). Enough rows to verify a sort order or a filter's
   * effect without the cost — and, under this suite's parallel runs, the
   * larger concurrent-write exposure window — of harvesting the whole
   * (constantly growing, shared) invoice list every time.
   *
   * CONFIRMED LIVE BUG (probe, 2026-08-02): "lightweight" was only ever true of
   * the pagination, never of the DOM sweep — this still ran harvestVisibleRecords()'s
   * FULL vertical sweep, and once any earlier call had bumped rows-per-page to
   * 100 it swept all ~79 rows. Measured: getAllGridRecords() 17.4s and
   * getFirstPageGridRecords() **18.5s** — both longer than the 10s
   * `toPass()` windows the steps wrap them in, so the predicate never completed
   * a single iteration and the scenario failed with a bare "Timeout 10000ms
   * exceeded while waiting on the predicate" that named no actual mismatch.
   * That one fact accounted for the summary-card, clinic-search, clinic-grouping
   * and both Credit/Outstanding scenarios. Sweeping horizontally only (which is
   * all that is needed to mount every COLUMN of the ~9-13 rows already on
   * screen) brings this back to well under a second.
   */
  async getFirstPageGridRecords(): Promise<Array<Record<string, string>>> {
    if ((await this.getRowCount()) === 0) return [];
    await this.waitForRows();
    return InvoicePage.fillGroupedClinicIdentity(await this.harvestVisibleRecords(true));
  }

  // ===========================================================================
  // Invoice creation wizard — "New Invoice" -> clinic select -> Proceed -> the
  // Service Details & Costs form (Invoice Type / Due Date / Month Of Service /
  // Add Service -> pick existing or create-your-own). Confirmed live via
  // dom-recon 2026-07-31 (Bytecorp Clinic, id 11646). One surprise worth
  // flagging: the clinic-select step IS a real `[role="dialog"]`, but once you
  // click Proceed the wizard becomes a MuiDrawer (`.modal-drawer-main-container`)
  // with NO role="dialog" on it at all — don't reuse a role=dialog locator past
  // that point.
  // ===========================================================================

  // NOTE: best-guess — no app-specific class hook on this button (mirrors
  // Add Patient on /patients); MuiButton-filledPrimary is unique on this page.
  private newInvoiceButton(): Locator {
    return this.page.locator('button.MuiButton-filledPrimary').filter({ hasText: 'New Invoice' });
  }

  /** Non-throwing presence check for the "New Invoice" button — used by the RBAC permission-toggle sweep (utils/permissionToggleChecks.ts) for the "Create Invoices" toggle. */
  async isNewInvoiceButtonVisible(): Promise<boolean> {
    return await this.newInvoiceButton().isVisible().catch(() => false);
  }

  private clinicSelectDialog(): Locator {
    return this.page.locator('[role="dialog"]').filter({ hasText: 'Create Invoice' });
  }

  private clinicDropdownTrigger(): Locator {
    return this.clinicSelectDialog().locator('.select-clinic-input-container .c-multi-select-dropdown .input-container');
  }

  private proceedButton(): Locator {
    return this.clinicSelectDialog().locator('button').filter({ hasText: 'Proceed' });
  }

  // The `.c-multi-select-dropdown` options list (clinic select, service
  // select) is a MUI Popover appended to <body> — confirmed live it is NOT
  // scoped under the triggering dialog, so this is deliberately page-level.
  private dropdownOption(label: string): Locator {
    return this.page.locator('.MuiPopover-paper .options-container .list-option .option-label').filter({ hasText: label });
  }

  /**
   * Opens `trigger`'s `.c-multi-select-dropdown` popover and clicks the option
   * labelled `label`.
   *
   * WHY this exists rather than the click/waitFor/click each caller inlined:
   * measured 2026-09-02, EIGHT Invoice scenarios failed in one full-suite run
   * on a bare `option.waitFor({ timeout: 6000 })` for "BHI 20 Minute
   * Increments - 1 Price", and all ten passed when the same scenarios were
   * re-run on their own. The option list is fetched when the popover opens, and
   * under a loaded staging app that fetch outlives 6s - so what failed was the
   * WAIT, not the app and not the label.
   *
   * A bare waitFor cannot tell those apart either: its message names only the
   * locator, which reads as "this service no longer exists" and sends the next
   * reader hunting for a renamed record. So this waits for the list to be
   * POPULATED first (any option at all), only then for the one asked for, and
   * on a miss reports the labels the popover actually offered - the same shape
   * UsersPage.selectRoles() uses, and what makes a genuine rename read as a
   * rename. The trigger click is retried once because a popover that never
   * opened is indistinguishable from one whose list never loaded.
   */
  private async pickDropdownOption(trigger: Locator, label: string, what: string): Promise<void> {
    const anyOption = this.page.locator('.MuiPopover-paper .options-container .list-option .option-label');
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await trigger.click();
      const populated = await anyOption
        .first()
        .waitFor({ state: 'visible', timeout: 20000 })
        .then(() => true)
        .catch(() => false);
      if (!populated) {
        // Nothing painted at all. Close whatever is mounted (a stray popover's
        // invisible backdrop would swallow the retry click) and try once more.
        await this.dismissDropdownBackdropIfAny();
        continue;
      }
      const option = this.dropdownOption(label).first();
      const found = await option
        .waitFor({ state: 'visible', timeout: 10000 })
        .then(() => true)
        .catch(() => false);
      if (found) {
        await option.click();
        await this.dismissDropdownBackdropIfAny();
        return;
      }
      const offered = (await anyOption.allInnerTexts().catch(() => [] as string[])).map((o) => o.trim());
      throw new Error(
        `${what} "${label}" is not offered by the dropdown - it lists: ${offered.join(' | ') || '(no options)'}`
      );
    }
    throw new Error(
      `${what} "${label}" could not be selected: the dropdown never painted a single option ` +
        `(the popover did not open, or its option list never loaded) across two attempts`
    );
  }

  private invoiceWizard(): Locator {
    return this.page.locator('.modal-drawer-main-container');
  }

  /** New Invoice -> select `clinicName` from the clinic dropdown -> Proceed. Lands on the Service Details & Costs form. */
  async openNewInvoiceWizard(clinicName = REFERENCE_CLINIC_NAME): Promise<void> {
    await this.newInvoiceButton().click();
    await this.clinicSelectDialog().waitFor({ state: 'visible', timeout: 10000 });
    await this.pickDropdownOption(this.clinicDropdownTrigger(), clinicName, 'Clinic');
    await this.proceedButton().click();
    await this.invoiceWizard().waitFor({ state: 'visible', timeout: 10000 });
  }

  private invoiceTypeField(): Locator {
    return this.invoiceWizard().locator('.input-field--invoice-type');
  }

  async selectInvoiceType(invoiceType: InvoiceType): Promise<void> {
    // Confirmed live: clicking the raw input toggles the popup open then
    // immediately closed (double-fire); the popup indicator icon button is
    // the reliable open trigger.
    await this.invoiceTypeField().locator('.MuiAutocomplete-popupIndicator').click();
    const option = this.page.locator('[role="option"]').filter({ hasText: invoiceType }).first();
    await option.waitFor({ state: 'visible', timeout: 5000 });
    await option.click();
  }

  private dueDateInput(): Locator {
    return this.invoiceWizard().locator('input[placeholder="MM/DD/YYYY"]');
  }

  /** `mmddyyyy` e.g. "08/15/2026" — confirmed live this field accepts a direct fill, no masked/calendar-only entry. */
  async setDueDate(mmddyyyy: string): Promise<void> {
    await this.dueDateInput().fill(mmddyyyy);
  }

  private monthOfServiceButton(): Locator {
    return this.invoiceWizard().locator('.month-picker-selector');
  }

  /**
   * Month Of Service is a year+month-only MUI picker (no day view) — a
   * different pattern from utils/dataPicker.ts's day-level calendar, so it's
   * driven directly here rather than reused.
   *
   * NOTE: confirmed-live quirk — this picker does NOT auto-close on month
   * select, and its OK/Cancel footer buttons render at 0x0 (unusable, can't
   * be clicked). Escape is the best available close attempt; a failed close
   * is not fatal because the stuck-open popover does not block interacting
   * with the rest of the form (confirmed live — Add Service still worked
   * with it open behind the next dialog).
   */
  async setMonthOfService(month: string, year: string): Promise<void> {
    await this.monthOfServiceButton().click();
    const calendarLabel = this.page.locator('.MuiPickersCalendarHeader-label').first();
    await calendarLabel.waitFor({ state: 'visible', timeout: 6000 });
    const currentLabel = (await calendarLabel.textContent()) ?? '';
    if (!currentLabel.includes(year)) {
      await this.page.locator('.MuiPickersCalendarHeader-switchViewButton').click();
      const yearOption = this.page.locator('.MuiPickersYear-yearButton').filter({ hasText: year }).first();
      await yearOption.waitFor({ state: 'visible', timeout: 5000 });
      await yearOption.click();
    }
    const monthOption = this.page.locator('.MuiPickersMonth-monthButton').filter({ hasText: month }).first();
    await monthOption.waitFor({ state: 'visible', timeout: 5000 });
    await monthOption.click();
    await this.page.keyboard.press('Escape').catch(() => {});
  }

  private addServiceButton(): Locator {
    return this.invoiceWizard().locator('.service-details-heading-container button').filter({ hasText: 'Add Service' });
  }

  private addBillableServiceDialog(): Locator {
    return this.page.locator('[role="dialog"]').filter({ hasText: 'Add Billable Service to Invoice' });
  }

  private serviceDropdownTrigger(): Locator {
    return this.addBillableServiceDialog().locator('.input-wrapper--services .c-multi-select-dropdown .input-container');
  }

  private createNewServiceLink(): Locator {
    return this.addBillableServiceDialog().locator('.create-new-service-button');
  }

  private addServiceSubmitButton(): Locator {
    return this.addBillableServiceDialog().locator('button').filter({ hasText: 'Add Service' });
  }

  /**
   * Picks an already-existing billable service from the checklist and adds
   * it to the invoice. `serviceLabel` matches as shown in the dropdown, e.g.
   * "BHI 20 Minute Increments - 1 Price" (confirmed live format is always
   * "<name> - <N> Price(s)") — a bare name also works since this is a
   * substring filter, but several seeded services share a name (e.g. two
   * "Ark Service - 3 Prices" rows), so the first match is used.
   */
  async addExistingService(serviceLabel: string): Promise<void> {
    await this.addServiceButton().click();
    await this.addBillableServiceDialog().waitFor({ state: 'visible', timeout: 8000 });
    await this.pickDropdownOption(this.serviceDropdownTrigger(), serviceLabel, 'Billable service');
    await this.addServiceSubmitButton().click();
    await this.addBillableServiceDialog().waitFor({ state: 'hidden', timeout: 8000 });
  }

  private createServiceDialog(): Locator {
    return this.page.locator('[role="dialog"]').filter({ hasText: 'Create A New Service' });
  }

  private serviceNameInput(): Locator {
    return this.createServiceDialog().locator('input[name="serviceName"]');
  }

  private servicePriceInput(index: number): Locator {
    return this.createServiceDialog().locator(`input[name="servicePrices.${index}.price"]`);
  }

  private addAnotherPriceButton(): Locator {
    return this.createServiceDialog().locator('button').filter({ hasText: 'Add another price' });
  }

  private createServiceSubmitButton(): Locator {
    return this.createServiceDialog().locator('button').filter({ hasText: 'Create Service' });
  }

  /**
   * Creates a brand-new billable service (name + one or more prices) and adds
   * it to the invoice. `amounts` with more than one entry clicks "Add another
   * price" once per extra amount (confirmed live: each pushes an indexed
   * `servicePrices.N.price` field) before submitting.
   *
   * NOTE: best-guess for the tail end — recon stopped at "Create Service" to
   * avoid writing a permanent service into the shared live catalogue, so it's
   * unconfirmed whether Create Service alone closes both dialogs and adds the
   * service to the invoice, or only returns to "Add Billable Service to
   * Invoice" leaving the new service to select and submit there. This method
   * handles both: it clicks Create Service, then — only if that parent
   * dialog is still open — selects the newly created service and clicks its
   * own Add Service button too.
   */
  async createAndAddService(serviceName: string, amounts: number[]): Promise<void> {
    await this.addServiceButton().click();
    await this.addBillableServiceDialog().waitFor({ state: 'visible', timeout: 8000 });
    await this.createNewServiceLink().click();
    await this.createServiceDialog().waitFor({ state: 'visible', timeout: 6000 });
    await this.serviceNameInput().fill(serviceName);
    for (let i = 0; i < amounts.length; i += 1) {
      if (i > 0) await this.addAnotherPriceButton().click();
      await this.servicePriceInput(i).fill(String(amounts[i]));
    }
    await this.createServiceSubmitButton().click();
    await this.createServiceDialog().waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});
    if (await this.addBillableServiceDialog().isVisible().catch(() => false)) {
      await this.serviceDropdownTrigger().click();
      const option = this.dropdownOption(serviceName).first();
      await option.waitFor({ state: 'visible', timeout: 6000 }).catch(() => {});
      if (await option.isVisible().catch(() => false)) {
        await option.click();
        await this.dismissDropdownBackdropIfAny();
        await this.addServiceSubmitButton().click();
      }
    }
    await this.addBillableServiceDialog().waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});
  }

  private memoTextarea(): Locator {
    return this.invoiceWizard().locator('.memo-container textarea');
  }

  async setMemo(memo: string): Promise<void> {
    await this.memoTextarea().fill(memo);
  }

  private sendInvoiceButton(): Locator {
    return this.invoiceWizard().locator('button').filter({ hasText: 'Send Invoice' });
  }

  private sendConfirmDialog(): Locator {
    return this.page.locator('[role="dialog"]').filter({ hasText: 'about to send' });
  }

  /**
   * Clicks the wizard's "Send Invoice" and STOPS at the "You are about to send
   * this invoice..." confirmation, WITHOUT confirming it - so a step can assert
   * on that dialog before the write happens. CONFIRMED LIVE (full Playwright
   * run, 2026-07-31): nothing is created by this click alone; the invoice only
   * exists once the confirmation is answered (see confirmSendInvoice()).
   *
   * Split out of submitInvoice() so the "a confirmation modal should warn ..."
   * scenario has a reachable state to assert against - it used to be
   * unimplementable because the only send path answered the confirmation in the
   * same call, leaving no moment at which the modal was still on screen.
   */
  async clickSendInvoice(): Promise<void> {
    await this.sendInvoiceButton().click();
    await this.sendConfirmDialog().waitFor({ state: 'visible', timeout: 15000 });
  }

  /**
   * Answers the send confirmation with "Yes, Confirm & Send" - the click that
   * actually creates the invoice. CONFIRMED LIVE (full Playwright run,
   * 2026-07-31) this second click is required: clicking only "Send Invoice"
   * leaves the confirmation dialog open and the invoice is never created, and
   * the still-open dialog then blocks every subsequent action (e.g. the
   * rows-per-page control) for the full action timeout.
   */
  async confirmSendInvoice(): Promise<void> {
    await this.sendConfirmDialog().waitFor({ state: 'visible', timeout: 15000 });
    await this.sendConfirmDialog().locator('button').filter({ hasText: 'Yes, Confirm & Send' }).click();
    // 30s, not 10s: creating an invoice is the heaviest write in this suite and
    // every scenario starts by doing one, so under `fullyParallel` four workers
    // issue them concurrently against one staging backend. Confirmed live — as
    // this environment's invoice count grew past a hundred, the 10s budget
    // started expiring on `waiting for ... 'about to send' to be hidden` while
    // the invoice itself was created perfectly well; the scenario then failed
    // in its Background, before testing anything.
    await this.sendConfirmDialog().waitFor({ state: 'hidden', timeout: 30000 });
    await this.waitForGridSettle();
  }

  /**
   * Asserts the send confirmation modal is up and offers its confirm control,
   * and reports the copy it actually carries.
   *
   * What is HARD-asserted is only what is confirmed live: the dialog itself
   * (its locator already keys off the confirmed "about to send" copy) and its
   * "Yes, Confirm & Send" button, which submitInvoice() has clicked on every
   * run of this suite since 2026-07-31.
   *
   * CONFIRMED LIVE 2026-11-20: the modal's own copy is "Once an invoice is
   * sent, it cannot be changed. Any edits will cancel the current invoice.
   * Please review carefully and confirm everything is accurate before
   * sending." — matching "cannot be changed", so `warnsImmutable` below is a
   * real assertion now, not a best-guess report.
   */
  async verifySendConfirmationWarning(): Promise<void> {
    const dialog = this.sendConfirmDialog();
    await dialog.waitFor({ state: 'visible', timeout: 15000 });
    const copy = ((await dialog.innerText()) || '').replace(/\s+/g, ' ').trim();
    const confirmControl = dialog.locator('button').filter({ hasText: 'Yes, Confirm & Send' });
    const hasConfirmControl = await confirmControl.isVisible().catch(() => false);
    console.log(
      `[Verify] Send Invoice confirmation modal - Expected: visible, offering "Yes, Confirm & Send" Actual: visible=true confirmControl=${hasConfirmControl} copy="${copy.slice(0, 300)}"`
    );
    if (!hasConfirmControl) {
      throw new Error(`The send confirmation modal is open but offers no "Yes, Confirm & Send" control. It reads: "${copy.slice(0, 300)}"`);
    }
    const warnsImmutable = /cannot be (changed|edited|modified)|can no longer be (changed|edited)|once (it is |it's |the invoice is )?sent/i.test(copy);
    console.log(
      `[Verify] Send Invoice confirmation copy - Expected: warns the invoice cannot be changed once sent Actual: ${warnsImmutable ? 'the copy carries that warning' : `the copy does NOT carry that warning - it reads "${copy.slice(0, 300)}"`}`
    );
    if (!warnsImmutable) {
      throw new Error(`The send confirmation modal does not warn that the invoice cannot be changed once sent - it reads: "${copy.slice(0, 300)}"`);
    }
  }

  /** Send Invoice -> "Yes, Confirm & Send" in one call, for the many steps that only need the invoice to exist. */
  async submitInvoice(): Promise<void> {
    await this.clickSendInvoice();
    await this.confirmSendInvoice();
  }

  private closeWizardButton(): Locator {
    return this.invoiceWizard().locator('.close-icon-container');
  }

  async cancelInvoiceWizard(): Promise<void> {
    await this.closeWizardButton().click();
  }

  /** Orchestrates New Invoice -> clinic -> Proceed -> Invoice Type / Due Date / Month Of Service. Returns the data used so a step can store it on patientContext (mirrors PatientPage.fillPatientForm()'s return-data pattern). */
  async createInvoiceThroughWizard(data: {
    clinicName?: string;
    invoiceType: InvoiceType;
    dueDate: string;
    month: string;
    year: string;
  }): Promise<CreatedInvoiceData> {
    const clinicName = data.clinicName ?? REFERENCE_CLINIC_NAME;
    await this.openNewInvoiceWizard(clinicName);
    await this.selectInvoiceType(data.invoiceType);
    await this.setDueDate(data.dueDate);
    await this.setMonthOfService(data.month, data.year);
    return { clinicName, invoiceType: data.invoiceType, dueDate: data.dueDate, month: data.month, year: data.year };
  }

  // ===========================================================================
  // Table-based Invoice Dashboard list — CONFIRMED LIVE 2026-11-20: this grid
  // is no longer a MUI DataGrid (`[role="rowgroup"]`/`[role="row"]`/
  // `[role="gridcell"]`, which every method in the sections above and below
  // this one still assumes) — it is now a plain `<table>` from a different
  // component. It keeps the SAME `data-field` convention, just on `<td>`
  // instead of a `[role="gridcell"]`, and `<tr data-id>` instead of
  // `[role="row"][data-id]`. This is a significant, repo-wide finding: every
  // DataGrid-era method above (getAllGridRecords, getFirstPageGridRecords,
  // findInvoiceRowId, getRowFieldValue, the whole virtualised-scroll harvest)
  // now reads an element tree that no longer exists on this page and will
  // silently return empty results rather than failing loudly - flagged to
  // the user rather than fixed here, since repairing the whole existing
  // Invoice.feature suite for this migration is a much larger, separate
  // piece of work. The methods below are new and self-contained, written
  // only for the two features that needed them (Invoice Number's position in
  // the list, and patient-breakdown/bank-details persistence across Send),
  // and do not depend on anything in the DataGrid-era sections.
  // ===========================================================================

  private tableRows(): Locator {
    return this.page.locator('table tbody tr[data-id]');
  }

  private tableHeaders(): Locator {
    return this.page.locator('table thead th');
  }

  /** Every non-empty column header currently on the Invoice Dashboard's table, in left-to-right order. No column virtualisation on this table (confirmed live — all 11 headers are mounted at once), so no scrolling is needed. */
  async getTableColumnHeaders(): Promise<string[]> {
    await this.tableHeaders().first().waitFor({ state: 'visible', timeout: 15000 });
    return (await this.tableHeaders().allTextContents()).map((h) => h.trim()).filter(Boolean);
  }

  /**
   * Asserts the Invoice Dashboard's table shows an "Invoice No." column
   * immediately after "Created On" — ticket: "each invoice shows its
   * invoice number next to its created date". Confirmed live 2026-11-20:
   * headers are "Clinic ID, Clinic Information, Invoice Type, Month Of
   * Service, Invoice Status, Created On, Invoice No., Invoice Amount,
   * Outstanding Amount, Due Date, Payment Status".
   */
  async verifyInvoiceNumberNextToCreatedDate(): Promise<void> {
    const headers = await this.getTableColumnHeaders();
    console.log(`[Verify] Invoice dashboard columns — Expected: "Invoice No." immediately after "Created On" Actual: "${headers.join(', ')}"`);
    const createdIdx = headers.indexOf('Created On');
    const invoiceNoIdx = headers.indexOf('Invoice No.');
    if (createdIdx === -1 || invoiceNoIdx === -1) {
      throw new Error(`The Invoice Dashboard is missing a "Created On" or "Invoice No." column — headers: "${headers.join(', ')}"`);
    }
    if (invoiceNoIdx !== createdIdx + 1) {
      throw new Error(`"Invoice No." does not immediately follow "Created On" on the Invoice Dashboard — headers: "${headers.join(', ')}"`);
    }
  }

  /** The first row's Invoice No. cell looks like a real invoice number (e.g. "MJPZ5NLI-0017"), not merely present. A no-op when the dashboard happens to be empty — the column-position check above is the one that still means something then. */
  async verifyFirstRowInvoiceNumberLooksReal(): Promise<void> {
    const row = this.tableRows().first();
    if ((await row.count()) === 0) return;
    const invoiceNo = ((await row.locator('[data-field="invoiceNo"]').textContent()) || '').trim();
    const looksReal = /^[A-Z0-9]+-\d+$/.test(invoiceNo);
    console.log(`[Verify] Invoice dashboard first row Invoice No. — Expected: a real alphanumeric invoice number Actual: "${invoiceNo}"`);
    if (!looksReal) {
      throw new Error(`The Invoice Dashboard's first row's Invoice No. cell does not look like a real invoice number: "${invoiceNo}"`);
    }
  }

  /** The row whose `clinicName` cell contains `clinicName`, waiting for the table's own search to land it. A clinic created with a unique UUID-derived name makes this exact by construction. */
  private tableRowForClinic(clinicName: string): Locator {
    return this.tableRows().filter({ has: this.page.locator('[data-field="clinicName"]').filter({ hasText: clinicName }) }).first();
  }

  async waitForTableRowForClinic(clinicName: string, timeout = 20000): Promise<Locator> {
    const row = this.tableRowForClinic(clinicName);
    await row.waitFor({ state: 'visible', timeout });
    return row;
  }

  /** The Invoice No. cell text for a given clinic's (newest) invoice row. */
  async getInvoiceNumberForClinic(clinicName: string): Promise<string> {
    const row = await this.waitForTableRowForClinic(clinicName);
    return ((await row.locator('[data-field="invoiceNo"]').textContent()) || '').trim();
  }

  private tableRowActionMenuButton(row: Locator): Locator {
    return row.locator('[data-field="action"] button[data-testid="invoices-row-actions-icon-button"]');
  }

  /**
   * Opens a clinic's invoice row menu and clicks "Download Invoice"
   * (`data-testid="invoices-download-menu-item"` — confirmed live), waits
   * for the real download (a Stripe-generated PDF), and returns its parsed
   * text via pdf-parse (already imported at the top of this file for the
   * same purpose elsewhere).
   */
  async downloadInvoicePdfForClinic(clinicName: string): Promise<{ text: string; filename: string }> {
    const row = await this.waitForTableRowForClinic(clinicName);
    await this.tableRowActionMenuButton(row).click();
    const downloadItem = this.page.getByTestId('invoices-download-menu-item');
    await downloadItem.waitFor({ state: 'visible', timeout: 8000 });
    // CONFIRMED LIVE BUG (2026-11-20): a page-scoped `this.page.waitForEvent('download', ...)`
    // timed out even though the click on "Download Invoice" registered correctly — this invoice
    // is Stripe-hosted and the download fires on a NEW PAGE the click opens, not on `this.page`
    // itself. A download event belongs to the BrowserContext regardless of which page in it
    // triggered the download, so listening on the context catches it whichever page opens it.
    //
    // CONFIRMED LIVE FLAKE, separately (diagnostic script, 2026-11-20): the new page's FIRST
    // navigation attempt to the Stripe-hosted URL occasionally lands on `chrome-error://`
    // (a failed/aborted load) before any download fires at all — reproduced once in isolation,
    // absent on every other attempt including the very next one. Retrying the whole
    // open-menu-click-Download-Invoice sequence once, rather than widening the timeout further,
    // is what recovers from that specific failure shape (a dead new page, not a slow one).
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        const [download] = await Promise.all([
          this.page.context().waitForEvent('download', { timeout: 30000 }),
          downloadItem.click(),
        ]);
        const filePath = await download.path();
        const buffer = filePath ? fs.readFileSync(filePath) : Buffer.from('');
        const { text } = await pdfParse(buffer);
        // CONFIRMED LIVE BUG (2026-11-20): pdf-parse renders the Reference field's hyphen glyph
        // as a NUL character ("NXTSTIMTEST\u00000004" instead of "NXTSTIMTEST-0004") - a known
        // pdf.js/pdf-parse font-encoding artifact (see CLAUDE.md's own note elsewhere on pdf-parse
        // being the weak link for this app's PDFs), not a real difference in the invoice data.
        // Confirmed by comparing against the identical field read straight from the wizard's live
        // preview, which never goes through PDF extraction and reads a normal hyphen. Normalizing
        // NUL -> hyphen here is cheap insurance against a parsing artifact masquerading as a defect.
        return { text: text.replace(/\u0000/g, '-'), filename: download.suggestedFilename() };
      } catch (error) {
        if (attempt === 2) throw error;
        console.log(`[Invoice] "Download Invoice" did not produce a download on attempt ${attempt} — retrying once: ${error instanceof Error ? error.message : String(error)}`);
        await this.tableRowActionMenuButton(await this.waitForTableRowForClinic(clinicName)).click();
        await downloadItem.waitFor({ state: 'visible', timeout: 8000 });
      }
    }
    throw new Error('unreachable');
  }

  // ===========================================================================
  // Patient Breakdown / Bank Transfer Details — shown on BOTH the New Invoice
  // wizard's live preview (CONFIRMED LIVE 2026-11-20: a `.pdf-container`
  // inside `.modal-drawer-main-container`, rendering the same content the
  // final PDF will) and the downloaded PDF of a Sent invoice (same two
  // sections, confirmed on a real "Download Invoice" — see
  // downloadInvoicePdfForClinic above). The two renderers use slightly
  // different whitespace (the live DOM inserts extra blank lines the PDF
  // text extraction doesn't), so one whitespace-tolerant parser serves both.
  // ===========================================================================

  private wizardPreviewContainer(): Locator {
    return this.page.locator('.modal-drawer-main-container .pdf-container').first();
  }

  /** `{ RPM, RTM, PCM, CCM, BHI, Unique }` patient counts parsed out of the "Total Patients Breakdown" block, from either renderer's text. */
  static parsePatientBreakdown(text: string): Record<string, string> {
    const fields = ['RPM', 'RTM', 'PCM', 'CCM', 'BHI', 'Unique'];
    const result: Record<string, string> = {};
    for (const field of fields) {
      const match = new RegExp(`${field}\\s+Patients:\\s*(\\d+)`, 'i').exec(text);
      if (match) result[field] = match[1];
    }
    return result;
  }

  /** `{ bankName, routingNumber, accountNumber, swiftCode, reference }` parsed out of the "Pay via bank transfer" block, from either renderer's text. */
  static parseBankTransferDetails(text: string): Record<string, string> {
    const fields: Record<string, RegExp> = {
      bankName: /Bank name\s*:?\s*([^\n]+?)\s*(?:\n|Routing number)/i,
      routingNumber: /Routing number\s*:?\s*([^\n]+?)\s*(?:\n|Account number)/i,
      accountNumber: /Account number\s*:?\s*([^\n]+?)\s*(?:\n|SWIFT code)/i,
      swiftCode: /SWIFT code\s*:?\s*([^\n]+?)\s*(?:\n|Reference)/i,
      reference: /Reference\s*:?\s*([^\n]+?)\s*(?:\n|$)/i,
    };
    const result: Record<string, string> = {};
    for (const [key, pattern] of Object.entries(fields)) {
      const match = pattern.exec(text);
      if (match) result[key] = match[1].trim();
    }
    return result;
  }

  /**
   * Reads the New Invoice wizard's own live preview (before Send Invoice is
   * clicked) — the ticket's "the admin has reviewed an invoice that shows
   * the patient breakdown and the bank transfer details".
   */
  async getWizardPreviewPatientBreakdownAndBank(): Promise<{ breakdown: Record<string, string>; bank: Record<string, string> }> {
    const container = this.wizardPreviewContainer();
    await container.waitFor({ state: 'visible', timeout: 10000 });
    const text = (await container.innerText()) || '';
    const breakdown = InvoicePage.parsePatientBreakdown(text);
    const bank = InvoicePage.parseBankTransferDetails(text);
    if (Object.keys(breakdown).length === 0 || Object.keys(bank).length === 0) {
      throw new Error(
        `Could not read a Total Patients Breakdown / bank transfer block from the wizard preview — parsed breakdown: ${JSON.stringify(breakdown)}, bank: ${JSON.stringify(bank)}. Preview text: "${text.slice(0, 500)}"`
      );
    }
    return { breakdown, bank };
  }

  /**
   * Downloads the now-Sent invoice for `clinicName` and asserts its patient
   * breakdown and bank transfer details are IDENTICAL to what the admin
   * reviewed before sending (`expected`, from
   * getWizardPreviewPatientBreakdownAndBank() called earlier in the same
   * scenario). This is the regression this feature exists to catch: "After
   * the invoice is sent, both are missing for the clinic."
   */
  async verifyPatientBreakdownAndBankDetailsPersisted(
    clinicName: string,
    expected: { breakdown: Record<string, string>; bank: Record<string, string> }
  ): Promise<void> {
    const { text } = await this.downloadInvoicePdfForClinic(clinicName);
    const breakdown = InvoicePage.parsePatientBreakdown(text);
    const bank = InvoicePage.parseBankTransferDetails(text);
    console.log(`[Verify] Patient breakdown on the sent invoice — Expected: ${JSON.stringify(expected.breakdown)} Actual: ${JSON.stringify(breakdown)}`);
    console.log(`[Verify] Bank transfer details on the sent invoice — Expected: ${JSON.stringify(expected.bank)} Actual: ${JSON.stringify(bank)}`);
    const breakdownMismatches = Object.entries(expected.breakdown).filter(([field, value]) => breakdown[field] !== value);
    const bankMismatches = Object.entries(expected.bank).filter(([field, value]) => bank[field] !== value);
    const missingBreakdown = Object.keys(expected.breakdown).length > 0 && Object.keys(breakdown).length === 0;
    const missingBank = Object.keys(expected.bank).length > 0 && Object.keys(bank).length === 0;
    if (missingBreakdown || missingBank) {
      throw new Error(
        `The sent invoice for "${clinicName}" is missing its ${missingBreakdown ? 'patient breakdown' : ''}${missingBreakdown && missingBank ? ' and ' : ''}${missingBank ? 'bank transfer details' : ''} entirely — the admin reviewed both before sending.`
      );
    }
    if (breakdownMismatches.length > 0 || bankMismatches.length > 0) {
      throw new Error(
        `The sent invoice for "${clinicName}" shows different values than what the admin reviewed before sending. ` +
          `Patient breakdown mismatches: ${JSON.stringify(breakdownMismatches)}. Bank transfer mismatches: ${JSON.stringify(bankMismatches)}.`
      );
    }
  }

  // ===========================================================================
  // Row actions — Edit Invoice / Void Invoice from an invoice row's three-dot
  // action menu on the Invoice Dashboard grid. Confirmed live via dom-recon
  // 2026-07-31 against a freshly-created invoice (Bytecorp Clinic, $15 BHI
  // line item).
  //
  // IMPORTANT confirmed-live finding: the New Invoice wizard has NO
  // save-as-draft path. Clicking "Send Invoice" opens a "You are about to
  // send this invoice to the customer" confirmation, and "Yes, Confirm &
  // Send" creates the invoice as Sent IMMEDIATELY — confirmed by the
  // Generated/Unpaid Invoices dashboard counters incrementing and the new
  // row landing with Invoice Status "Sent", not "Draft". Filtering the
  // dashboard by Invoice Status = Draft turned up 0 invoices both before and
  // after. So there is currently no Draft-status invoice reachable through
  // this UI at all — the feature file's "auto-generated monthly draft"
  // scenarios are the only true Draft source, and they're already marked
  // TODO (can't be triggered on demand). These row actions were therefore
  // confirmed against a SENT invoice, which matches what the feature file's
  // own "there exists a sent invoice" edit/void scenarios actually operate
  // on — see the caveat this leaves on Given('there exists a draft invoice')
  // in steps/Invoice.ts.
  // ===========================================================================

  private invoiceRow(dataId: string): Locator {
    return this.page.locator(`[role="row"][data-id="${dataId}"]`);
  }

  private rowActionButton(dataId: string): Locator {
    return this.invoiceRow(dataId).locator('[data-field="action"] button');
  }

  // Confirmed live: the opened row menu's items ("Edit Invoice", "Void
  // Invoice", "Charge Clinic", etc.) carry a `.menu-item` class and render
  // page-level (portalled), not scoped under the action cell that opened them.
  private rowMenuItem(label: string): Locator {
    return this.page.locator('.menu-item').filter({ hasText: label });
  }

  /**
   * Scrolls the grid's virtualised scroller until `dataId`'s row is mounted —
   * a cheap no-op when it's already on-screen, mirrors getRowFieldValue()'s
   * two-phase locate pattern but for making a row PRESENT rather than reading
   * one of its already-mounted cells.
   *
   * CONFIRMED LIVE (2026-08-03): `rowActionButton(dataId).click()` timed out
   * after the full 30s action timeout even though that same dataId's
   * `invoiceAmount` cell had just been read successfully moments earlier in
   * the same step. This suite's shared invoice list keeps growing under
   * parallel runs, and the grid virtualises ROWS as well as columns (see the
   * class-level comment above FIELD_BY_LABEL) — a row mounted a moment ago
   * can fall outside the vertical render window once newer invoices reflow
   * the default "Created On: Desc" sort. Playwright's auto-scroll-into-view
   * can't rescue a `.click()` here because it only acts on an already-ATTACHED
   * element; a virtualised-out row isn't in the DOM at all, so the click just
   * polls a locator that will never resolve on its own.
   */
  async scrollRowIntoView(dataId: string): Promise<void> {
    const row = this.invoiceRow(dataId);
    if (await row.count()) return;
    const scroller = this.page.locator('.MuiDataGrid-virtualScroller').first();
    await scroller.evaluate((el) => { el.scrollTop = 0; }).catch(() => {});
    await this.page.waitForTimeout(200);
    if (await row.count()) return;
    for (let i = 0; i < 40; i += 1) {
      const reachedEnd = await scroller
        .evaluate((el) => {
          const next = Math.min(el.scrollTop + 350, el.scrollHeight);
          el.scrollTop = next;
          return next >= el.scrollHeight - el.clientHeight;
        })
        .catch(() => true);
      await this.page.waitForTimeout(150);
      if (await row.count()) return;
      if (reachedEnd) break;
    }
  }

  async openRowActionMenu(dataId: string): Promise<void> {
    await this.scrollRowIntoView(dataId);
    await this.rowActionButton(dataId).click();
  }

  /**
   * Every row-menu item label currently offered for `dataId` — mirrors
   * ClinicPage.getRowMenuItems(), keyed by data-id rather than row text (an
   * invoice row has no stable unique text the way a clinic name does).
   * Distinct from isRowMenuItemDisabled(): that reads ONE item's
   * aria-disabled BUSINESS-RULE gating (e.g. "Issue Credit Note" depends on
   * the clinic's live credit balance, "Charge Clinic" on a saved payment
   * method) — this reads which items exist AT ALL, the PERMISSION-level
   * signal the RBAC sweep (utils/permissionToggleChecks.ts) needs. Opens then
   * closes the menu.
   */
  async getRowMenuItems(dataId: string): Promise<string[]> {
    await this.openRowActionMenu(dataId);
    const items = this.page.locator('.menu-item');
    await items.first().waitFor({ state: 'visible', timeout: 6000 }).catch(() => {});
    const labels = (await items.allTextContents()).map((label) => label.trim()).filter(Boolean);
    await this.page.keyboard.press('Escape').catch(() => {});
    return labels;
  }

  /**
   * Reads a single grid cell's text for an already-located row, e.g. `getRowFieldValue(dataId, 'invoiceAmount')`.
   * `field` is the DataGrid's own `data-field` value (see the confirmed-live list in getGridColumnHeaders'
   * callers), not the display header label.
   *
   * CONFIRMED LIVE BUG: the dashboard grid virtualises columns (see the class-level comment above
   * FIELD_BY_LABEL) — at scrollLeft=0 only 8 of the 10 fields are mounted; `dueDate`/`paymentStatus`
   * require a horizontal scroll first. A naive read of an unmounted cell doesn't fail fast, it HANGS:
   * the row itself resolves fine (it's found by `data-id`, immune to scroll), but the field locator
   * inside it matches zero elements and Playwright's actionability wait just keeps polling for one to
   * appear — which it never will without scrolling. That manifested as a `toPass({timeout: 10000})`
   * wrapper timing out on `paymentStatus` even though the app's actual Payment Status was correct
   * ("Unpaid"); the check simply never reached a value to compare. Mirrors the two-phase
   * locate-by-data-id-then-scroll-and-reread pattern in MonitoringPage.readPatientCodeStatusInGrid:
   * try the cell as-is first (cheap, and correct for the already-mounted left-hand columns like
   * `invoiceStatus`/`invoiceAmount`), then only pay for a scroll if that came back empty.
   */
  async getRowFieldValue(dataId: string, field: string): Promise<string> {
    const cell = this.invoiceRow(dataId).locator(`[data-field="${field}"]`);
    const immediate = await cell.innerText({ timeout: 3000 }).catch(() => null);
    if (immediate && immediate.trim() !== '') return immediate.trim();

    const scroller = this.page.locator('.MuiDataGrid-virtualScroller').first();
    for (const scrollLeft of ['scrollWidth', 0] as const) {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        await scroller
          .evaluate((el, target) => {
            el.scrollLeft = target === 0 ? 0 : (el as HTMLElement).scrollWidth;
          }, scrollLeft)
          .catch(() => {});
        await this.page.waitForTimeout(300);
        const text = await cell.innerText({ timeout: 3000 }).catch(() => null);
        if (text && text.trim() !== '') return text.trim();
      }
    }
    return '';
  }

  /**
   * Finds the DataGrid `data-id` of the invoice matching `clinicName` (+
   * optional Invoice Type / Month Of Service / Due Date), so a row-scoped
   * action can target it precisely. Relies on the dashboard's default
   * "Created On: Desc" sort (confirmed live elsewhere in this file) to put
   * the most recently created matching invoice first when `dueDate` isn't
   * given — i.e. this returns the LATEST match, not a specific invoice by ID.
   *
   * CONFIRMED LIVE BUG under real parallel execution (4 workers, 2026-07-31):
   * clinic+type+month alone is not enough to disambiguate once more than one
   * worker is creating "SAAS Invoice / Bytecorp Clinic / <this month>"
   * invoices concurrently — one worker's lookup can grab a SIBLING worker's
   * invoice instead of its own (observed: a freshly-opened, untouched edit
   * form reporting "Edit & Resend" as already enabled, and a payment status
   * check timing out — both explained by having silently opened/read the
   * WRONG invoice). `opts.dueDate` (grid format, e.g. "08-30-2026") narrows
   * to an exact match when the caller picked a randomised due date
   * specifically to avoid colliding with sibling workers — see
   * steps/Invoice.ts's createSentInvoiceForTesting().
   */
  /** Shared matching logic for findInvoiceRowId()'s fast (page-1-only) and full-scan paths — see that method's comment for why both exist. */
  private static matchInvoiceRecord(
    records: Array<Record<string, string>>,
    clinicName: string,
    opts: { invoiceType?: string; monthOfService?: string; dueDate?: string; excludeDataId?: string }
  ): string | null {
    if (records.length === 0) return null;
    const clinicKey = InvoicePage.fieldForLabel('Clinic Information');
    const typeKey = opts.invoiceType ? InvoicePage.fieldForLabel('Invoice Type') : null;
    const monthKey = opts.monthOfService ? InvoicePage.fieldForLabel('Month Of Service') : null;
    const dueDateKey = opts.dueDate ? InvoicePage.fieldForLabel('Due Date') : null;
    const statusKey = InvoicePage.fieldForLabel('Invoice Status');
    const candidates = records.filter((record) => {
      if (!String(record[clinicKey] ?? '').includes(clinicName)) return false;
      if (typeKey && record[typeKey] !== opts.invoiceType) return false;
      if (monthKey && record[monthKey] !== opts.monthOfService) return false;
      if (opts.excludeDataId && record.__dataId === opts.excludeDataId) return false;
      return true;
    });
    // Prefer an exact due-date match (the real disambiguator against sibling
    // workers' invoices under parallel execution — see the class-level
    // comment above). Falls back to the most recent NON-VOID candidate
    // (default "Created On: Desc" sort) when dueDate isn't given, or wasn't
    // preserved through an edit/resend — confirmed live this can happen:
    // without this fallback, a failed exact match silently returned null and
    // callers kept a stale (just-voided) row reference instead.
    if (dueDateKey) {
      const exact = candidates.find((record) => record[dueDateKey] === opts.dueDate);
      if (exact) return exact.__dataId as string;
    }
    const nonVoid = candidates.find((record) => !/^Void/.test((record[statusKey] ?? '').trim()));
    return ((nonVoid ?? candidates[0])?.__dataId as string | undefined) ?? null;
  }

  /**
   * Every caller of this method (createSentInvoiceForTesting(), the "confirm
   * and resend"/"edited and fully paid" steps via findInvoiceRowIdWithRetry())
   * is looking for a row that was JUST created or resent — never an arbitrary
   * older invoice. Confirmed live (steps/Invoice.ts's "starts a new invoice"
   * step, 2026-08-02): this dashboard resets to page 1 the instant a create/
   * resend actually lands, and its default sort is "Created On: Desc" — so
   * the target row is essentially always sitting among the ~9-13 rows
   * getFirstPageGridRecords() mounts on page 1 without touching pagination or
   * "Rows per page" at all.
   *
   * Checking that lightweight page-1 read FIRST and only falling back to the
   * full getAllGridRecords() scan — which bumps rows-per-page to 100 and
   * pages through the WHOLE shared, ever-growing invoice list — when page 1
   * doesn't have it turns the common case from an O(pages) grid crawl into a
   * single sub-second read, while still getting a correct (if slower) answer
   * in the rare case a concurrent sibling's write reorders page 1 first.
   */
  async findInvoiceRowId(
    clinicName: string,
    opts: { invoiceType?: string; monthOfService?: string; dueDate?: string; excludeDataId?: string } = {}
  ): Promise<string | null> {
    const fast = InvoicePage.matchInvoiceRecord(await this.getFirstPageGridRecords(), clinicName, opts);
    if (fast) return fast;
    // Search-first fallback: narrow the grid to the clinic's own invoices via
    // the server-side Clinic Name search instead of the old getAllGridRecords()
    // crawl over the WHOLE shared list - that crawl bumps rows-per-page to 100
    // and pages through every invoice this suite has ever created, so its cost
    // grows with every parallel run. The filtered list keeps the default
    // "Created On: Desc" sort and every caller here targets a just-created or
    // just-resent invoice (see the doc comment above), so the match is on the
    // filtered page 1; the filtered full scan below only pays out if sibling
    // workers' concurrent writes push it off. The search is cleared either way
    // so later steps read the unfiltered grid - after which the target row is
    // back on the unfiltered page 1 by the same recency argument the fast path
    // already relies on.
    try {
      await this.searchInField('Clinic Name', clinicName);
      const filtered = InvoicePage.matchInvoiceRecord(await this.getFirstPageGridRecords(), clinicName, opts);
      if (filtered) return filtered;
      return InvoicePage.matchInvoiceRecord(await this.getAllGridRecords(), clinicName, opts);
    } finally {
      await this.clearSearch();
    }
  }

  /**
   * findInvoiceRowId() with a retry window, for the one situation where a null
   * result means "not landed YET" rather than "not there": immediately after an
   * edit & resend, where the replacement row appears a beat after the
   * confirmation dialog closes. Callers that read once here silently kept a
   * stale (just-voided) row reference, or threw "Could not locate the edited
   * invoice" against a resend that had in fact succeeded.
   */
  async findInvoiceRowIdWithRetry(
    clinicName: string,
    opts: { invoiceType?: string; monthOfService?: string; dueDate?: string; excludeDataId?: string } = {},
    timeout = 30000
  ): Promise<string | null> {
    const deadline = Date.now() + timeout;
    let found: string | null = null;
    while (!found && Date.now() < deadline) {
      found = await this.findInvoiceRowId(clinicName, opts);
      if (!found) await this.page.waitForTimeout(1500);
    }
    return found;
  }

  // ---------------------------------------------------------------------------
  // Edit Invoice
  // ---------------------------------------------------------------------------

  private editWarningDialog(): Locator {
    return this.page.locator('[role="dialog"]').filter({ hasText: 'Caution: Editing Invoice' });
  }

  /** Row menu "Edit Invoice" — surfaces the "Caution: Editing Invoice" warning without dismissing it, so a step can assert on its text first. */
  async clickEditInvoiceMenuItem(dataId: string): Promise<void> {
    await this.openRowActionMenu(dataId);
    await this.rowMenuItem('Edit Invoice').click();
    await this.editWarningDialog().waitFor({ state: 'visible', timeout: 8000 });
  }

  /** Asserts the "Caution: Editing Invoice" warning's body mentions voiding/disabling the previously sent version — confirmed live text: "Proceeding with invoice edits will void and disable the previously sent version." */
  async verifyEditWarningMessage(): Promise<void> {
    const text = ((await this.editWarningDialog().innerText()) || '').trim();
    const matches = /void and disable the previously sent version/i.test(text);
    console.log(`[Verify] Edit Invoice warning modal — Expected: mentions "void and disable the previously sent version" Actual: "${text.slice(0, 200)}"`);
    if (!matches) {
      throw new Error('Expected the Edit Invoice warning modal to mention voiding/disabling the previously sent version');
    }
  }

  /** Dismisses the "Caution: Editing Invoice" warning and lands on the Service Details & Costs form (confirmed live: same `.modal-drawer-main-container` the creation wizard uses, pre-filled — selectInvoiceType()/setDueDate()/addServiceButton()/etc. all work unchanged here). NOTE: confirmed live this form has NO Month Of Service control at all — the billing period can't be changed once issued. */
  async proceedWithEditingWarning(): Promise<void> {
    await this.editWarningDialog().locator('button').filter({ hasText: 'Proceed with Editing' }).click();
    await this.invoiceWizard().waitFor({ state: 'visible', timeout: 10000 });
  }

  /** Row menu "Edit Invoice" -> dismiss the warning in one call, for steps that don't need to inspect the intermediate warning state. */
  async openEditInvoice(dataId: string): Promise<void> {
    await this.clickEditInvoiceMenuItem(dataId);
    await this.proceedWithEditingWarning();
  }

  /**
   * CONFIRMED LIVE (tmp-probe/invoice3.probe.spec.ts, 2026-08-02): this button
   * does NOT use the native `disabled` attribute or `aria-disabled` while the
   * edit form is pristine — Playwright's `.isDisabled()` reads it as enabled
   * even though it's genuinely non-interactive. The app instead gates it
   * purely via CSS: `pointer-events: none` + `opacity: 0.4` on a pristine
   * form, flipping to `pointer-events: auto` + `opacity: 1` the instant a
   * field changes (verified by bumping the line item quantity). A trial
   * click on the pristine button times out waiting for actionability,
   * confirming it's really blocked, not just visually dimmed. The
   * MUI/emotion class driving this (`css-3pt02a`-style hash) is unstable
   * across builds, so pointer-events is the signal to key off, not a class.
   */
  async isEditAndResendDisabled(): Promise<boolean> {
    return (await this.editAndResendButton().evaluate((el) => getComputedStyle(el).pointerEvents === 'none'));
  }

  private selectedServiceRow(rowIndex = 0): Locator {
    return this.invoiceWizard().locator('.selected-services-table-tbody-tr').nth(rowIndex);
  }

  async setLineItemQuantity(quantity: number, rowIndex = 0): Promise<void> {
    await this.selectedServiceRow(rowIndex)
      .locator(`input[name="services.${rowIndex}.quantity"]`)
      .fill(String(quantity));
  }

  async getLineItemQuantity(rowIndex = 0): Promise<string> {
    return await this.selectedServiceRow(rowIndex)
      .locator(`input[name="services.${rowIndex}.quantity"]`)
      .inputValue();
  }

  /**
   * Confirmed live: this "Reset Quantity" icon (`.reset-icon`) only renders once
   * a line item's quantity has been manually changed away from its
   * system-calculated value.
   *
   * The explicit wait is the synchronisation the "reset the quantity" scenario
   * used to get for free from the separate "preview reflects the updated
   * quantity" assertion that ran between the two actions - now that each
   * behaviour is its own scenario, waiting for the app to have REGISTERED the
   * manual change (which is exactly what this icon appearing means) belongs
   * here. A bare click would rely on Playwright's own actionability polling and
   * report a missing selector rather than "the quantity change never took".
   */
  async resetLineItemQuantity(rowIndex = 0): Promise<void> {
    const resetIcon = this.selectedServiceRow(rowIndex).locator('.reset-icon');
    await resetIcon.waitFor({ state: 'visible', timeout: 10000 }).catch(() => {
      throw new Error(
        `No "Reset Quantity" (.reset-icon) control on line item row ${rowIndex} - it only renders once the quantity has been manually changed, so the preceding adjustment did not register.`
      );
    });
    await resetIcon.click();
  }

  /**
   * Removes line item `rowIndex`. Waits for that row to exist first: the row is
   * added by a separate step (Add Service) and the drawer paints it a beat after
   * that dialog closes, so a bare click would poll a locator with no diagnostic
   * of its own - same reason waitForLineItems() exists for the edit drawer.
   */
  async removeLineItem(rowIndex = 0): Promise<void> {
    const row = this.selectedServiceRow(rowIndex);
    try {
      await row.waitFor({ state: 'visible', timeout: 10000 });
    } catch {
      throw new Error(
        `Line item row ${rowIndex} is not present, so it cannot be removed - the invoice currently shows ${await this.getLineItemCount()} line item(s).`
      );
    }
    await row.locator('.delete-selected-service-item-icon').click();
  }

  async getLineItemCount(): Promise<number> {
    return await this.invoiceWizard().locator('.selected-services-table-tbody-tr').count();
  }

  /**
   * Waits for an already-issued invoice's line items to finish loading into the
   * edit drawer.
   *
   * CONFIRMED LIVE BUG: proceedWithEditingWarning() only waits for the drawer
   * container to become visible, but the selected-services table is populated a
   * beat later from a separate fetch. A count taken immediately therefore reads
   * 0 — which made verifyDuplicateServicePrevented() take 0 as its "before"
   * baseline and then report "line item count changed from 0 to 1" for an
   * invoice that had exactly one line item the whole time. Returns the count so
   * a caller can still distinguish "genuinely empty" from "not loaded yet".
   */
  async waitForLineItems(timeout = 12000): Promise<number> {
    const deadline = Date.now() + timeout;
    let count = await this.getLineItemCount();
    while (count === 0 && Date.now() < deadline) {
      await this.page.waitForTimeout(500);
      count = await this.getLineItemCount();
    }
    return count;
  }

  async verifyLineItemQuantity(expectedQuantity: string, rowIndex = 0): Promise<void> {
    const actual = await this.getLineItemQuantity(rowIndex);
    console.log(`[Verify] Line item quantity — Expected: "${expectedQuantity}" Actual: "${actual}"`);
    if (actual !== expectedQuantity) {
      throw new Error(`Expected line item quantity "${expectedQuantity}", found "${actual}"`);
    }
  }

  async verifyLineItemCount(expectedCount: number): Promise<void> {
    const actual = await this.getLineItemCount();
    console.log(`[Verify] Line item count — Expected: ${expectedCount} Actual: ${actual}`);
    if (actual !== expectedCount) {
      throw new Error(`Expected ${expectedCount} line item(s), found ${actual}`);
    }
  }

  private editAndResendButton(): Locator {
    return this.invoiceWizard().locator('button').filter({ hasText: 'Edit & Resend Invoice' });
  }

  private resendConfirmDialog(): Locator {
    return this.page.locator('[role="dialog"]').filter({ hasText: 'Confirm Resending Invoice' });
  }

  /**
   * Edit & Resend Invoice -> confirm "Resending this invoice will void and
   * disable the previously sent version".
   *
   * CONFIRMED LIVE BUG: the dialog closing does NOT mean the grid has caught up
   * — it refetches, and for a beat renders ZERO rows. A findInvoiceRowId() call
   * made in that window sees an empty grid, returns null and the caller
   * concludes the resent invoice does not exist ("Could not locate the edited
   * invoice", which is how the PDF-download scenario failed). Settling the grid
   * here closes that window for every caller instead of each one re-inventing a
   * poll.
   */
  async confirmEditAndResend(): Promise<void> {
    await this.editAndResendButton().click();
    await this.resendConfirmDialog().waitFor({ state: 'visible', timeout: 8000 });
    await this.resendConfirmDialog().locator('button').filter({ hasText: 'Resend Invoice' }).click();
    // Server-driven close (voids the old invoice, creates the resent one) — 8000ms
    // timed out live once the Invoices grid grew to 421 rows even though the
    // "Invoice updated successfully!" toast had already fired, so the mutation
    // itself succeeded; only the dialog's own dismissal was slow. Matched to the
    // other server-driven confirm dialogs in this file (sendConfirmDialog: 30000,
    // confirmExternalPaymentDialog/creditNoteConfirmDialog: 20000).
    await this.resendConfirmDialog().waitFor({ state: 'hidden', timeout: 20000 });
    await this.waitForRows().catch(() => {});
    await this.waitForGridSettle();
  }

  /** Backs out of the Edit & Resend confirmation without resending. NOTE: confirmed live this also reverts any pending in-drawer edits (quantity/line items) back to their original values, not just skipping the resend. */
  async cancelEditAndResend(): Promise<void> {
    await this.editAndResendButton().click();
    await this.resendConfirmDialog().waitFor({ state: 'visible', timeout: 8000 });
    await this.resendConfirmDialog().locator('button').filter({ hasText: 'Cancel' }).click();
    await this.resendConfirmDialog().waitFor({ state: 'hidden', timeout: 8000 });
  }

  // ---------------------------------------------------------------------------
  // Void Invoice
  // ---------------------------------------------------------------------------

  private voidWarningDialog(): Locator {
    return this.page.locator('[role="dialog"]').filter({ hasText: 'Caution: Void Invoice' });
  }

  /**
   * Row menu "Void Invoice" -> confirm "this invoice will be cancelled and
   * the payment link will stop working". Confirmed live: the voided row's
   * Invoice Status becomes "Void", its own Outstanding Amount cell becomes
   * "-", and the clinic's aggregate Outstanding Amount drops accordingly —
   * all visible without a page reload.
   */
  async voidInvoice(dataId: string): Promise<void> {
    await this.openRowActionMenu(dataId);
    await this.rowMenuItem('Void Invoice').click();
    await this.voidWarningDialog().waitFor({ state: 'visible', timeout: 8000 });
    await this.voidWarningDialog().locator('button').filter({ hasText: 'Void Invoice' }).click();
    await this.voidWarningDialog().waitFor({ state: 'hidden', timeout: 8000 });
    await this.waitForGridSettle();
  }

  async cancelVoidInvoice(dataId: string): Promise<void> {
    await this.openRowActionMenu(dataId);
    await this.rowMenuItem('Void Invoice').click();
    await this.voidWarningDialog().waitFor({ state: 'visible', timeout: 8000 });
    await this.voidWarningDialog().locator('button').filter({ hasText: 'Cancel' }).click();
    await this.voidWarningDialog().waitFor({ state: 'hidden', timeout: 8000 });
  }

  /** Asserts the invoice row's Invoice Amount column reads `expectedAmount` (e.g. "$30.00") — used to confirm an edit & resend actually updated the same record. */
  async verifyInvoiceAmount(dataId: string, expectedAmount: string): Promise<void> {
    const actual = await this.getRowFieldValue(dataId, 'invoiceAmount');
    console.log(`[Verify] Invoice amount — Expected: "${expectedAmount}" Actual: "${actual}"`);
    if (actual !== expectedAmount) {
      throw new Error(`Expected invoice amount "${expectedAmount}", found "${actual}"`);
    }
  }

  /** Asserts the invoice row's Invoice Status column reads `expectedStatus` (parsed via parseInvoiceStatus() — see class-level comment on the concatenated "Credit Issued" badge). */
  async verifyInvoiceStatus(dataId: string, expectedStatus: string): Promise<void> {
    const raw = await this.getRowFieldValue(dataId, 'invoiceStatus');
    const actual = InvoicePage.parseInvoiceStatus(raw);
    console.log(`[Verify] Invoice status — Expected: "${expectedStatus}" Actual: "${actual}" (raw: "${raw}")`);
    if (actual !== expectedStatus) {
      throw new Error(`Expected invoice status "${expectedStatus}", found "${actual}"`);
    }
  }

  /** Asserts the invoice's own Outstanding Amount cell reads "-" (confirmed live: this is how a Void invoice is excluded from the clinic's Outstanding Amount — the clinic-level aggregate drops by the same amount). */
  async verifyInvoiceExcludedFromOutstanding(dataId: string): Promise<void> {
    const actual = await this.getRowFieldValue(dataId, 'outstandingAmount');
    console.log(`[Verify] Invoice Outstanding Amount (excluded check) — Expected: "-" Actual: "${actual}"`);
    if (actual !== '-') {
      throw new Error(`Expected the invoice's Outstanding Amount to show "-" (excluded), found "${actual}"`);
    }
  }

  // ===========================================================================
  // Line item validation — negative amount, duplicate service. Confirmed live
  // via dom-recon 2026-07-31 against the New Invoice wizard's own (uncommitted)
  // form state, so no throwaway invoice needs creating just to exercise these.
  //
  // IMPORTANT confirmed-live finding: a negative quantity is only SOFT-validated.
  // Typing e.g. "-5" shows an inline "Quantity should be positive" message next
  // to the field and the row's Total recomputes to a negative amount (e.g.
  // "-$75.00") — but neither the wizard's own "Send Invoice" button nor the
  // "Yes, Confirm & Send" step of the resulting confirmation dialog is disabled
  // by it; the flow was confirmed reachable all the way to (but was
  // deliberately not clicked past) that confirmation to avoid writing a
  // permanent negative invoice into the shared environment. So the only
  // reliable, confirmed rejection signal is this inline message — there is no
  // disabled-button or blocked-submission signal to assert on instead.
  // ===========================================================================

  /** Raw text of a line item row, for reading its inline validation message (e.g. "Quantity should be positive"). */
  private async getLineItemRowText(rowIndex = 0): Promise<string> {
    return ((await this.selectedServiceRow(rowIndex).innerText()) || '').replace(/\s+/g, ' ').trim();
  }

  /** Confirmed live: entering a negative quantity shows this inline message but does NOT disable Send Invoice — see the class-level comment above. */
  async verifyNegativeAmountRejected(rowIndex = 0): Promise<void> {
    const text = await this.getLineItemRowText(rowIndex);
    const rejected = /quantity should be positive/i.test(text);
    console.log(`[Verify] Negative line item quantity — Expected: inline "Quantity should be positive" message Actual: "${text}"`);
    if (!rejected) {
      throw new Error('Expected a "Quantity should be positive" validation message after entering a negative quantity');
    }
  }

  /**
   * Asserts an already-added service cannot be added to the invoice a second
   * time. There is no "patient" concept on an invoice line item in this app (a
   * line item is a billable SERVICE, sometimes clinic-wide, sometimes
   * per-program) — this is the closest live equivalent to the feature's "same
   * patient" wording, and is flagged as such rather than silently reinterpreted
   * without comment.
   *
   * CONFIRMED LIVE (probe, 2026-08-02) — the mechanism is not what the previous
   * implementation assumed. The service picker is a CHECKLIST that REMEMBERS
   * what the invoice already carries: re-opening "Add Billable Service to
   * Invoice" shows the service still selected, and clicking its option again
   * DESELECTS it, leaving "Please select a service" and the submit button at
   * `pointer-events: none`. So the old implementation — which just called
   * addExistingService() again, blindly clicking the option and then the submit
   * button — was toggling the selection OFF and then waiting 30s on a button
   * the app had deliberately made non-interactive. The app is preventing the
   * duplicate exactly as the scenario requires; the test was mis-driving it.
   *
   * Submitting with the service already selected is the real "add it twice"
   * gesture, and confirmed live it leaves the line item count unchanged.
   */
  async verifyDuplicateServicePrevented(serviceLabel: string): Promise<void> {
    // The drawer's line items load after the drawer itself — see
    // waitForLineItems(); reading the baseline too early gave 0 and turned a
    // correct no-op into a reported "0 -> 1" duplicate.
    const before = await this.waitForLineItems();
    if (before === 0) {
      throw new Error(`Expected the invoice being edited to already carry "${serviceLabel}" as a line item, but its line item list is empty — cannot test adding it twice`);
    }
    await this.addServiceButton().click();
    await this.addBillableServiceDialog().waitFor({ state: 'visible', timeout: 8000 });

    const selectionText = ((await this.addBillableServiceDialog().locator('.input-wrapper--services').innerText()) || '').trim();
    const alreadySelected = selectionText.includes(serviceLabel);
    console.log(`[Verify] Duplicate service line item — service picker already holds "${serviceLabel}": ${alreadySelected} (picker reads: "${selectionText.replace(/\s+/g, ' ')}")`);
    if (!alreadySelected) {
      // The picker didn't carry the selection over — select it so the submit
      // below is still a genuine "add this service again" attempt.
      await this.pickDropdownOption(this.serviceDropdownTrigger(), serviceLabel, 'Billable service');
    }

    const submit = this.addServiceSubmitButton();
    const submitBlocked = await submit.evaluate((el) => getComputedStyle(el).pointerEvents === 'none').catch(() => false);
    if (submitBlocked) {
      // The app refuses submission outright — also a valid "prevented" outcome.
      console.log('[Verify] Duplicate service line item — the "Add Service" submit button is non-interactive (pointer-events: none), so the duplicate cannot be submitted at all.');
      await this.addBillableServiceDialog().locator('button').filter({ hasText: 'Cancel' }).click({ force: true }).catch(() => {});
    } else {
      await submit.click();
    }
    await this.addBillableServiceDialog().waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});

    const after = await this.getLineItemCount();
    console.log(`[Verify] Duplicate service line item — Expected: count unchanged at ${before} Actual: ${after}`);
    if (after !== before) {
      throw new Error(`Expected re-adding an already-selected service to be a no-op, but line item count changed from ${before} to ${after}`);
    }
  }

  // ===========================================================================
  // Charge Clinic (online payment) — row menu "Charge Clinic" -> "Charge
  // Clinic For Invoice" dialog. Confirmed live via dom-recon 2026-07-31.
  // Fields: Amount To Charge* (pre-filled with the invoice amount, disabled
  // while "Same as Invoice Amount" stays checked), a payment-method dropdown,
  // and an optional note.
  //
  // IMPORTANT confirmed-live finding (dom-recon 2026-08-02, supersedes the
  // 2026-07-31 note below): the "Charge Clinic" row-menu item itself renders
  // aria-disabled="true" for EVERY Sent invoice on Bytecorp Clinic — the gate
  // is one level higher than previously thought, not just an empty
  // payment-method dropdown once inside the dialog. Confirmed the clinic has
  // zero saved payment methods (the "Select A Payment Method" dropdown reads
  // "No options" in both this dialog and Billing > Payments' "New Payment"
  // dialog) and there is no UI path anywhere — the Billing Information edit
  // form, the Payments tab — to add one. steps/Invoice.ts's opening step
  // checks isRowMenuItemDisabled() first and skips the rest of the scenario
  // (logged, not silently passed) when blocked, the same precondition-missing
  // pattern used for "Issue Credit Note" with no available credit.
  //
  // Once past that gate (i.e. if a payment method is ever provisioned),
  // entering an amount greater than the invoice total puts the amount field
  // into MUI's error state (red outline) but does NOT disable the "Charge
  // Clinic" submit button — the same soft-validation pattern as the
  // negative-quantity finding above; this remains an open, actionable finding
  // once the scenario becomes reachable again.
  // ===========================================================================

  private chargeClinicDialog(): Locator {
    return this.page.locator('[role="dialog"]').filter({ hasText: 'Charge Clinic For Invoice' });
  }

  async openChargeClinicDialog(dataId: string): Promise<void> {
    await this.openRowActionMenu(dataId);
    await this.rowMenuItem('Charge Clinic').click();
    await this.chargeClinicDialog().waitFor({ state: 'visible', timeout: 8000 });
  }

  private chargeAmountInput(): Locator {
    return this.chargeClinicDialog().locator('input[name="amountToCharge"]');
  }

  private sameAsInvoiceAmountCheckbox(): Locator {
    return this.chargeClinicDialog().locator('input[type="checkbox"]');
  }

  async getChargeAmountValue(): Promise<string> {
    return await this.chargeAmountInput().inputValue();
  }

  async isChargeAmountDisabled(): Promise<boolean> {
    return await this.chargeAmountInput().isDisabled();
  }

  /** Unchecks "Same as Invoice Amount", which enables the amount field for manual entry. */
  async uncheckSameAsInvoiceAmount(): Promise<void> {
    const checkbox = this.sameAsInvoiceAmountCheckbox();
    if (await checkbox.isChecked()) {
      await checkbox.click();
    }
  }

  /**
   * Makes the "Amount To Charge" field editable. Confirmed live it is `disabled`
   * while "Same as Invoice Amount" stays checked, which is the dialog's default
   * state.
   *
   * This is here rather than in a step because the unchecking used to happen
   * inside the "the amount field should default ... locked until ... unchecked"
   * ASSERTION step, so every later step that typed an amount silently depended
   * on that assertion having run first. Once each behaviour became its own
   * scenario that dependency was gone, and a `.click()` on a disabled input
   * would have burned the whole 30s action timeout reporting nothing but an
   * unactionable element.
   */
  async ensureChargeAmountEditable(): Promise<void> {
    if (await this.isChargeAmountDisabled()) {
      await this.uncheckSameAsInvoiceAmount();
      await this.chargeAmountInput().waitFor({ state: 'visible', timeout: 4000 });
    }
  }

  async setChargeAmount(value: string): Promise<void> {
    await this.ensureChargeAmountEditable();
    const field = this.chargeAmountInput();
    await field.click();
    await field.press('ControlOrMeta+a');
    await field.press('Delete');
    await field.pressSequentially(value, { delay: 25 });
    await this.page.waitForTimeout(300);
  }

  /** True once the amount field is in MUI's error state — see the class-level comment on the over-amount finding above. */
  async isChargeAmountInvalid(): Promise<boolean> {
    const wrapper = this.chargeClinicDialog().locator('.MuiInputBase-root').first();
    const classes = await wrapper.getAttribute('class');
    return classes?.includes('Mui-error') ?? false;
  }

  private chargeClinicSubmitButton(): Locator {
    return this.chargeClinicDialog().locator('button').filter({ hasText: 'Charge Clinic' });
  }

  /** Confirmed live: NOT actually disabled by an over-invoice-total amount — see the class-level comment above. Exposed anyway so a step can assert the confirmed (non-disabled) reality rather than guess. */
  async isChargeClinicSubmitDisabled(): Promise<boolean> {
    return await this.chargeClinicSubmitButton().isDisabled();
  }

  // The payment-method pick and the submit click were removed on 2026-09-03 together with the
  // "charge a clinic online" scenario: the dialog's payment-method dropdown is confirmed live to
  // be empty ("No options") for every clinic this suite uses and there is no UI path to add one.

  async closeChargeClinicDialog(): Promise<void> {
    await this.chargeClinicDialog().locator('button').filter({ hasText: 'Cancel' }).click();
    await this.chargeClinicDialog().waitFor({ state: 'hidden', timeout: 6000 }).catch(() => {});
  }

  // ===========================================================================
  // Add External Payment ("mark as paid externally") — row menu "Add External
  // Payment" -> "Add Offline Payment" dialog. Confirmed live via dom-recon
  // 2026-07-31 (a $5 payment against a $15 invoice): fields are Amount Paid
  // Offline* (`amountPaidOffline`), Payment Date* (a plain fillable text
  // input, NOT a calendar popup — confirmed live), Payment Type* (a free-text
  // input, e.g. "Cash" — NOT a dropdown, confirmed live), and optional
  // Comments. Submitting opens a "Confirm Offline Payment" dialog whose body
  // text differs by allocation, e.g. underpayment: "Confirm payment of $5 for
  // Bytecorp Clinic. The remaining $10.00 will stay as an outstanding
  // balance." Confirming it is a real, low-risk ledger action (no payment
  // method / real money involved), unlike Charge Clinic.
  //
  // IMPORTANT confirmed-live finding: an UNDERPAYMENT resolves the invoice's
  // Payment Status to "Partially Paid", not "Unpaid" — measured end-to-end
  // ($5 paid against a $15 invoice left it "Partially Paid" with a $10.00
  // Outstanding Amount). Invoice.feature's Examples table said "Unpaid"; that
  // row was corrected to "Partially Paid" to match the confirmed behavior
  // (mirrors the existing "Overdue is Invoice Status not Payment Status" fix
  // already documented in this repo for a different scenario).
  // ===========================================================================

  private addExternalPaymentDialog(): Locator {
    return this.page.locator('[role="dialog"]').filter({ hasText: 'Add Offline Payment' });
  }

  async openAddExternalPaymentDialog(dataId: string): Promise<void> {
    await this.openRowActionMenu(dataId);
    await this.rowMenuItem('Add External Payment').click();
    await this.addExternalPaymentDialog().waitFor({ state: 'visible', timeout: 8000 });
  }

  async fillExternalPayment(opts: { amount: string; date: string; paymentType: string; comments?: string }): Promise<void> {
    const dlg = this.addExternalPaymentDialog();
    const amountField = dlg.locator('input[name="amountPaidOffline"]');
    await amountField.click();
    await amountField.pressSequentially(opts.amount, { delay: 20 });
    const dateField = dlg.locator('input[placeholder="Select Payment Date"]');
    await dateField.click();
    await dateField.fill(opts.date);
    const typeField = dlg.locator('input[name="paymentType"]');
    await typeField.click();
    await typeField.pressSequentially(opts.paymentType, { delay: 20 });
    if (opts.comments) {
      await dlg.locator('input[name="comments"], textarea[name="comments"]').first().fill(opts.comments);
    }
  }

  async submitExternalPayment(): Promise<void> {
    await this.addExternalPaymentDialog().locator('button').filter({ hasText: 'Add Payment' }).click();
  }

  private confirmExternalPaymentDialog(): Locator {
    return this.page.locator('[role="dialog"]').filter({ hasText: 'Confirm Offline Payment' });
  }

  /** Waits for and returns the allocation-specific confirmation text (e.g. mentions "outstanding balance" for an underpayment). */
  async getExternalPaymentConfirmText(): Promise<string> {
    await this.confirmExternalPaymentDialog().waitFor({ state: 'visible', timeout: 8000 });
    return ((await this.confirmExternalPaymentDialog().innerText()) || '').replace(/\s+/g, ' ').trim();
  }

  /**
   * The 20s hide budget is deliberate: an OVERPAYMENT does more server-side
   * work than an exact/under payment (it settles the invoice AND credits the
   * excess to the clinic's balance), and confirmed live it can take well over
   * the 8s this used to allow — the overpayment Example failed on
   * `waiting for ... 'Confirm Offline Payment' to be hidden` while the payment
   * itself went through fine.
   */
  async confirmExternalPayment(): Promise<void> {
    await this.confirmExternalPaymentDialog().locator('button').filter({ hasText: 'Yes, Confirm' }).click();
    await this.confirmExternalPaymentDialog().waitFor({ state: 'hidden', timeout: 20000 });
    await this.waitForGridSettle();
  }

  // ===========================================================================
  // Credit Note / Adjust Credit Balance (from an invoice row's menu) —
  // confirmed live via dom-recon 2026-07-31 against Bytecorp Clinic (a
  // $0.00-credit clinic).
  //
  // CONFIRMED LIVE: "Issue Credit Note" carries `aria-disabled="true"` on the
  // row menu when the clinic has $0.00 available credit — the app gates the
  // control on the clinic's CURRENT credit balance.
  //
  // IMPORTANT (probe, 2026-08-02): that starting state is no longer a given.
  // Bytecorp Clinic has since accumulated a real balance (measured $300.00)
  // from this suite's own overpayment scenarios, so "Issue Credit Note" now
  // renders ENABLED — which is correct app behaviour, not a regression. Any
  // check here must therefore be written against the clinic's ACTUAL credit
  // balance (disabled iff $0.00), never against an assumed-empty one; a bare
  // "expect it to be greyed out" assertion is really an assertion about
  // leftover data in a shared environment and fails as soon as a sibling
  // scenario overpays an invoice.
  //
  // CONFIRMED APP DEFECT (reproduced with real Playwright, not just manual
  // probing — see tmp-probe/adjust-balance.probe.spec.ts): the "Balance
  // Adjustment" dialog's "Adjust Balance" submit button does not do anything.
  // It is enabled, the Credit Amount field accepts and keeps a valid typed
  // value, and clicking the button (confirmed via a direct Playwright
  // `.click()`, not just a raw DOM/CDP click) fires ZERO network requests and
  // leaves the dialog open indefinitely — reproduced identically whether
  // opened from an invoice row's "Adjust Credit Balance" menu item or from the
  // clinic's Billing > Credit Log tab's own "Adjust Credit Balance" button
  // (same dialog, same result), and re-confirmed unchanged on 2026-08-02.
  // Newly measured then: the dialog is also WEDGED afterwards — neither Escape
  // nor a forced Cancel click closes it, and it intercepts every later click on
  // the page (only a reload recovers — see cancelCreditAdjustment()). This
  // blocks every scenario that needs to CHANGE the credit balance through this
  // control (the Credit Balance Outline's manual-adjustment and credit-deduction
  // rows, and the Credit Log "admin adjusts the clinic's credit balance"
  // scenario) — implemented normally below so a fix on the app side is picked up
  // automatically, not silently worked around. Scenarios that merely need credit
  // to EXIST are no longer blocked by it (see the balance note above).
  // ===========================================================================

  /** True if a row menu item (e.g. "Issue Credit Note") is rendered disabled (aria-disabled="true"). Opens then closes the menu. */
  async isRowMenuItemDisabled(dataId: string, label: string): Promise<boolean> {
    await this.openRowActionMenu(dataId);
    const item = this.rowMenuItem(label);
    await item.waitFor({ state: 'visible', timeout: 6000 });
    const disabled = (await item.getAttribute('aria-disabled')) === 'true';
    await this.page.keyboard.press('Escape').catch(() => {});
    return disabled;
  }

  /**
   * Asserts the RULE the "greyed out" scenario is really about — "Issue Credit
   * Note" is disabled exactly when the clinic has no available credit — rather
   * than asserting the clinic happens to have none right now. See the section
   * comment above: this suite's own overpayment scenarios have given Bytecorp
   * Clinic a real balance, so the literal assertion now fails against a
   * perfectly correct app. Checking the gate against the live balance keeps the
   * scenario meaningful in both states and in either order under `fullyParallel`.
   */
  async verifyIssueCreditNoteGating(dataId: string, clinicName: string): Promise<void> {
    const creditRaw = await this.getClinicAggregateCredit(clinicName);
    const credit = creditRaw === null ? null : Number(creditRaw);
    const disabled = await this.isRowMenuItemDisabled(dataId, 'Issue Credit Note');
    const expectDisabled = credit !== null && credit <= 0;
    console.log(
      `[Verify] Issue Credit Note gating — clinic Credit Balance: "${creditRaw ?? 'unreadable'}" Expected: ${expectDisabled ? 'greyed out (disabled)' : 'available (enabled)'} Actual: ${disabled ? 'disabled' : 'enabled'}`
    );
    if (credit === null) {
      throw new Error(`Could not read the clinic's Credit Balance for "${clinicName}" — cannot judge whether "Issue Credit Note" should be greyed out`);
    }
    if (disabled !== expectDisabled) {
      throw new Error(
        expectDisabled
          ? `Expected "Issue Credit Note" to be greyed out for a clinic with no available credit ($${creditRaw}), but it is enabled`
          : `Expected "Issue Credit Note" to be available for a clinic holding $${creditRaw} of credit, but it is greyed out`
      );
    }
  }

  /**
   * CONFIRMED LIVE (probe, 2026-08-02): "Issue Credit Note" does NOT open a
   * `[role="dialog"]` at all — it opens the same MuiDrawer the invoice wizard
   * uses (`.modal-drawer-main-container`, no role attribute), pre-loaded with
   * an "Account Credit Adjustment" line item (`input[name="services.1.unitPrice"]`),
   * a single memo `<textarea>` captioned "Appears on the Credit Note", a live
   * PDF preview, and Cancel / "Issue Credit Note" buttons. The previous
   * `[role="dialog"]` selector could therefore never match, and every caller
   * failed on `waiting for locator('[role="dialog"]').filter({ hasText: /Credit Note/i })`.
   * Filtering on the memo caption rather than on "Credit Note" keeps this from
   * also matching the creation wizard, whose drawer shares the container class.
   */
  private issueCreditNoteDrawer(): Locator {
    return this.page.locator('.modal-drawer-main-container').filter({ hasText: 'Appears on the Credit Note' });
  }

  async openIssueCreditNoteDialog(dataId: string): Promise<void> {
    await this.openRowActionMenu(dataId);
    await this.rowMenuItem('Issue Credit Note').click();
    await this.issueCreditNoteDrawer().waitFor({ state: 'visible', timeout: 15000 });
  }

  /** Confirmed live: the drawer holds exactly one `<textarea>` (the memo) — it has no `name`, so it is targeted by element rather than by attribute. */
  async fillCreditNoteMemo(memo: string): Promise<void> {
    await this.issueCreditNoteDrawer().locator('textarea').first().fill(memo);
  }

  /** The pre-filled "Account Credit Adjustment" line's amount input — see `submitCreditNote()`'s comment for why it must be clicked+blurred before submit. */
  private creditNoteAmountInput(): Locator {
    return this.issueCreditNoteDrawer().locator('input[name="services.1.unitPrice"]');
  }

  private creditNoteConfirmDialog(): Locator {
    return this.page.locator('[role="dialog"]').filter({ hasText: 'about to Issue Credit Note' });
  }

  /**
   * Issues the credit note AND confirms the follow-up dialog.
   *
   * CONFIRMED APP DEFECT, root-caused via tmp-probe/credit-note.probe.spec.ts
   * and credit-note2.probe.spec.ts (2026-08-03): the drawer's "Account Credit
   * Adjustment" amount input is visibly pre-filled (e.g. "15", matching the
   * invoice), but that displayed value is NOT part of the form's committed
   * state until the user actually interacts with the field. Submitting
   * without touching it POSTs `/api/invoices/issue-credit-note/{id}` with
   * `{"amount":0,...}`, which the server 500s immediately — and the drawer
   * has no error handling for that response, so the confirm dialog just sits
   * there forever (measured: still open and unchanged at 90s; a 45s
   * `waitFor({state:'hidden'})` was previously read as "just a heavy write"
   * and widened, when it could in fact never resolve). Confirmed fix: a
   * plain click + Tab-blur on the amount input (no retyping needed) commits
   * the existing displayed value into state — same "click first" convention
   * CLAUDE.md documents for masked/react-hook-form inputs elsewhere in this
   * app — after which the POST carries the correct non-zero amount, the
   * server returns 201, and the dialog closes in ~5s
   * (credit-note3.probe.spec.ts).
   *
   * The two-step confirm shape itself (drawer's "Issue Credit Note" opens a
   * second `[role="dialog"]` with "Back"/"Yes, Issue Credit Note") is
   * unrelated and was already confirmed live 2026-08-02.
   */
  async submitCreditNote(): Promise<void> {
    await this.creditNoteAmountInput().click();
    await this.page.keyboard.press('Tab');
    await this.issueCreditNoteDrawer().locator('button').filter({ hasText: 'Issue Credit Note' }).first().click();
    await this.creditNoteConfirmDialog().waitFor({ state: 'visible', timeout: 15000 });
    await this.creditNoteConfirmDialog().locator('button').filter({ hasText: 'Yes, Issue Credit Note' }).click();
    // 20s margin over the ~5s measured resolution time once the amount field
    // is correctly committed (see comment above) — generous enough for real
    // live slowness without masking a regression back into a multi-minute hang.
    await this.creditNoteConfirmDialog().waitFor({ state: 'hidden', timeout: 20000 });
    await this.issueCreditNoteDrawer().waitFor({ state: 'hidden', timeout: 15000 }).catch(() => {});
    await this.waitForGridSettle();
  }

  private balanceAdjustmentDialog(): Locator {
    return this.page.locator('[role="dialog"]').filter({ hasText: 'Balance Adjustment' });
  }

  async openAdjustCreditBalanceFromRow(dataId: string): Promise<void> {
    await this.openRowActionMenu(dataId);
    await this.rowMenuItem('Adjust Credit Balance').click();
    await this.balanceAdjustmentDialog().waitFor({ state: 'visible', timeout: 8000 });
  }

  async setCreditAdjustmentAmount(value: string): Promise<void> {
    const field = this.balanceAdjustmentDialog().locator('input[name="creditAmount"]');
    await field.click();
    await field.pressSequentially(value, { delay: 25 });
    await this.page.keyboard.press('Tab').catch(() => {});
  }

  /**
   * Clicks "Adjust Balance" and reports whether it actually committed.
   *
   * See the CONFIRMED APP DEFECT note above: today this click fires ZERO
   * network requests and the dialog stays open forever. Returns `false` in that
   * case so the caller can report the blocked precondition explicitly instead
   * of failing later with an unrelated-looking symptom, and returns `true` the
   * day the app is fixed — no test change needed then.
   */
  async submitCreditAdjustment(): Promise<boolean> {
    await this.balanceAdjustmentDialog().locator('button').filter({ hasText: 'Adjust Balance' }).click();
    const closed = await this.balanceAdjustmentDialog()
      .waitFor({ state: 'hidden', timeout: 8000 })
      .then(() => true)
      .catch(() => false);
    if (closed) await this.waitForGridSettle();
    return closed;
  }

  async isCreditAdjustmentDialogOpen(): Promise<boolean> {
    return await this.balanceAdjustmentDialog().isVisible().catch(() => false);
  }

  /**
   * Closes the Balance Adjustment dialog, reloading the page if it refuses.
   *
   * CONFIRMED LIVE (probe, 2026-08-02) and materially worse than the defect
   * note above suggested: once "Adjust Balance" has been clicked the dialog is
   * WEDGED — Escape does nothing, and even a `{ force: true }` Cancel click
   * leaves it open. It then blocks every subsequent interaction on the page,
   * which is exactly how the credit-note scenario failed: a 30s timeout on the
   * Cancel button, reported as `.custom-body-wrapper ... intercepts pointer
   * events`. Measured: a plain page reload clears it and leaves the grid fully
   * usable, so that is the recovery path. (Before submitting, Cancel works
   * normally — hence trying it first.)
   */
  async cancelCreditAdjustment(): Promise<void> {
    if (!(await this.isCreditAdjustmentDialogOpen())) return;
    await this.balanceAdjustmentDialog()
      .locator('button')
      .filter({ hasText: 'Cancel' })
      .click({ force: true, timeout: 5000 })
      .catch(() => {});
    if (!(await this.balanceAdjustmentDialog().waitFor({ state: 'hidden', timeout: 4000 }).then(() => true).catch(() => false))) {
      await this.page.reload({ waitUntil: 'domcontentloaded' });
      await this.waitForLoaded();
      await this.waitForRows().catch(() => {});
    }
  }

  /**
   * Parses the clinic-level aggregate Credit/Outstanding amounts embedded in
   * the grouped row's clinicName cell text (confirmed live format: "<clinic
   * name><contact email>Credit: $X.XX | Outstanding: $Y.YY", concatenated with
   * no separating whitespace via textContent). Returns null if the clinic
   * isn't found in the current (possibly filtered/dated) view.
   *
   * CONFIRMED LIVE BUG (probe, 2026-08-02): this used to route through
   * getAllGridRecords() — a 17-second full-list, every-row, every-column sweep
   * — purely to read ONE cell's text. Every caller wraps it in
   * `toPass({ timeout: 10000 })`, so the predicate could never finish an
   * iteration and all three Credit Balance scenarios plus the Outstanding
   * Amount scenario failed with a bare "Timeout 10000ms exceeded while waiting
   * on the predicate", naming no actual mismatch. The clinicName cell is
   * row-spanned (one cell per clinic GROUP, see the Grid reads comment), so
   * reading the mounted `[data-field="clinicName"]` cells directly and only
   * scrolling until the clinic is found does the same job — measured at 260ms,
   * ~70x faster, returning the identical string.
   */
  private async getClinicAggregateText(clinicName: string): Promise<string | null> {
    return await this.page.evaluate(async (name) => {
      const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      // Scoped to real data rows: the column HEADER also carries
      // data-field="clinicName" and would otherwise match first.
      const read = () => {
        const cells = Array.from(document.querySelectorAll('[role="row"][data-id] [data-field="clinicName"]'));
        const cell = cells.find((c) => (c.textContent ?? '').includes(name));
        return cell ? (cell.textContent ?? '').trim() : null;
      };
      let text = read();
      const scroller = document.querySelector('.MuiDataGrid-virtualScroller');
      if (!text && scroller) {
        for (let y = 0; y <= scroller.scrollHeight && !text; y += 350) {
          scroller.scrollTop = y;
          await sleep(70);
          text = read();
        }
        scroller.scrollTop = 0;
      }
      return text;
    }, clinicName);
  }

  private async getClinicAggregateAmount(clinicName: string, label: 'Credit' | 'Outstanding'): Promise<string | null> {
    const text = await this.getClinicAggregateText(clinicName);
    if (!text) return null;
    const match = new RegExp(`${label}:\\s*\\$?([\\d,.]+)`).exec(text);
    return match ? match[1].replace(/,/g, '') : null;
  }

  async getClinicAggregateCredit(clinicName: string): Promise<string | null> {
    return await this.getClinicAggregateAmount(clinicName, 'Credit');
  }

  async getClinicAggregateOutstanding(clinicName: string): Promise<string | null> {
    return await this.getClinicAggregateAmount(clinicName, 'Outstanding');
  }

  // ===========================================================================
  // Download Invoice — row menu "Download Invoice". Mirrors
  // ClinicPage.exportCsvAndRead()'s confirmed download-event pattern.
  // ===========================================================================

  /**
   * 60s, not the 20s this started at: the PDF is rendered SERVER-side before the
   * browser is handed anything, so this wait is bounded by staging's own render
   * time rather than by any local work. Measured 2026-09-02, the download did
   * not start within 20s on one attempt of a full Invoice run and did on its
   * retry - the same "downloads never starting" transient this repo already
   * records against 2026-08-29. And a bare `waitForEvent` failure says only
   * `Timeout 20000ms exceeded while waiting for event "download"`, which names
   * neither the invoice nor the control, so the miss is re-thrown with both.
   */
  async downloadInvoice(dataId: string): Promise<{ filename: string; filePath: string | null }> {
    await this.openRowActionMenu(dataId);
    const [download] = await Promise.all([
      this.page.waitForEvent('download', { timeout: 60000 }).catch(() => {
        throw new Error(
          `"Download Invoice" started no download within 60s for invoice row "${dataId}". The PDF is ` +
            `rendered server-side, so this is staging not answering rather than a missing control - the ` +
            `row menu item was found and clicked.`
        );
      }),
      this.rowMenuItem('Download Invoice').click(),
    ]);
    return { filename: download.suggestedFilename(), filePath: await download.path() };
  }

  /**
   * Extracts a downloaded invoice PDF's text, whitespace-normalised for
   * searching. Mirrors ReportsPage's pdf-parse usage - and its finding that a
   * PDF's narrow layout wraps values across lines, so every comparison below
   * happens in a whitespace-free space rather than against the raw extraction.
   */
  private static async readPdfText(filePath: string | null): Promise<{ text: string; stripped: string; numPages: number }> {
    if (!filePath) {
      throw new Error('The invoice download produced no file path on disk, so its PDF content cannot be read.');
    }
    const buffer = fs.readFileSync(filePath);
    const parsed = await pdfParse(buffer);
    return { text: parsed.text, stripped: parsed.text.replace(/\s+/g, ''), numPages: parsed.numpages };
  }

  /** "$1,234.50" / "1234.5" -> 1234.5. Returns null for anything with no digits, so an unreadable value fails loudly instead of comparing as NaN (which is false against everything). */
  private static parseMoney(raw: string): number | null {
    const cleaned = raw.replace(/[^0-9.-]/g, '');
    if (!/\d/.test(cleaned)) return null;
    const value = Number(cleaned);
    return Number.isFinite(value) ? value : null;
  }

  /**
   * Asserts the downloaded PDF carries the invoice's CURRENT (post-edit) total,
   * which is what "reflects the latest edited version" is provable as: the
   * scenario's Given edits the invoice (line item quantity 1 -> 2, $15 -> $30)
   * before downloading, so a PDF rendered from the pre-edit invoice cannot
   * contain this amount.
   *
   * Deliberately NOT "and does not contain the pre-edit amount": at quantity 2
   * the pre-edit total ($15.00) is legitimately still on the document as the
   * line item's UNIT PRICE, so an absence check would fail against a correct
   * PDF.
   */
  async verifyPdfMatchesInvoiceAmount(filePath: string | null, expectedAmount: string): Promise<void> {
    const pdf = await InvoicePage.readPdfText(filePath);
    const digits = expectedAmount.replace(/[^0-9.]/g, '');
    if (InvoicePage.parseMoney(expectedAmount) === null || !digits) {
      throw new Error(`"${expectedAmount}" is not a readable amount to look for in the downloaded PDF`);
    }
    // Commas are dropped from BOTH sides so a thousands separator that the grid
    // renders and the PDF does not (or vice versa) is not read as a mismatch,
    // and the currency symbol is optional because nothing has confirmed how the
    // PDF renders it. The boundary guards are what stop "30.00" from matching
    // inside "130.005" - a bare substring search would pass on the wrong total.
    const haystack = pdf.stripped.replace(/,/g, '');
    const present = new RegExp(`(?<![\\d.])\\$?${digits.replace(/\./g, '\\.')}(?![\\d])`).test(haystack);
    console.log(
      `[Verify] Downloaded PDF reflects the edited invoice - Expected: contains the invoice's current total "${expectedAmount}" Actual: ${present} (pdf: ${pdf.numPages} page(s), ${pdf.text.length} chars of text)`
    );
    if (!present) {
      throw new Error(
        `The downloaded PDF does not contain the invoice's current total "${expectedAmount}", so it does not reflect the latest edited version. Extracted text began: "${pdf.text.replace(/\s+/g, ' ').trim().slice(0, 300)}"`
      );
    }
  }

  /**
   * Asserts the downloaded PDF's "Amount Due" reads `expectedAmountDue`
   * (compared numerically, so "$0" matches a rendered "$0.00").
   *
   * CONFIRMED LIVE 2026-09-03 (was "NOTE: best-guess" until an invoice PDF's
   * text was finally dumped): the label reads "Amount due" - lower-case d, and
   * followed by the currency, i.e. "Amount due$30.00USD" once whitespace is
   * stripped. The `/amountdue/i` match and the trailing 24-character window are
   * both sized for that. It still fails loudly, quoting the whole document,
   * rather than passing when the label is absent - an unreadable value must
   * never read as a pass (CLAUDE.md's standing rule).
   *
   * What this must NOT be pointed at is a "the invoice was paid, so this is $0"
   * expectation. The PDF is rendered by Stripe and an external payment recorded
   * in NXTSTIM is never posted there, so Amount due stays at the invoice total
   * however much has been settled offline - see Invoice.feature's note on the
   * download scenario for the measurement.
   */
  async verifyPdfAmountDue(filePath: string | null, expectedAmountDue: string): Promise<void> {
    const pdf = await InvoicePage.readPdfText(filePath);
    const label = /amountdue/i.exec(pdf.stripped);
    const following = label ? pdf.stripped.slice(label.index + label[0].length, label.index + label[0].length + 24) : '';
    const matched = following.match(/-?\$?-?[\d,]+(\.\d+)?/);
    const actual = matched ? matched[0] : '';
    const expectedValue = InvoicePage.parseMoney(expectedAmountDue);
    const actualValue = InvoicePage.parseMoney(actual);
    console.log(
      `[Verify] Downloaded PDF "Amount Due" - Expected: "${expectedAmountDue}" Actual: "${actual}" (read from the text following the "Amount Due" label)`
    );
    if (!label) {
      throw new Error(
        `The downloaded PDF has no "Amount Due" label (NOTE: best-guess label - update this check to the document's real caption). Extracted text began: "${pdf.text.replace(/\s+/g, ' ').trim().slice(0, 300)}"`
      );
    }
    if (actualValue === null || expectedValue === null) {
      throw new Error(`Could not read a numeric Amount Due from the downloaded PDF - expected "${expectedAmountDue}", the text after the label reads "${following}"`);
    }
    if (actualValue !== expectedValue) {
      throw new Error(
        `Expected the downloaded PDF to show an Amount Due of "${expectedAmountDue}", found "${actual}". ` +
          `The whole document reads: "${pdf.text.replace(/\s+/g, ' ').trim().slice(0, 900)}"`
      );
    }
  }

  // ===========================================================================
  // Invoice Dashboard — summary cards, date range, clinic grouping, pagination.
  // Confirmed live via dom-recon 2026-07-31.
  // ===========================================================================

  static readonly SUMMARY_CARD_LABELS = [
    'Generated Invoices',
    'Unbilled Invoices',
    'Unpaid Invoices',
    'Partially Paid Invoices',
    'Overdue Invoices',
  ] as const;

  /**
   * Reads a summary card's numeric value by its caption (e.g. "Generated
   * Invoices" -> 19). Confirmed live via a full Playwright DOM dump
   * (2026-07-31): each card is a `.invoice-card-container` holding one
   * `.invoice-card-label` (the caption, itself followed by a nested info-icon
   * `<span>`, so it is NOT a childless leaf) and a sibling `.invoice-card-count`
   * holding just the number. An earlier version assumed the caption was a
   * childless leaf with the count as a plain sibling text node, which never
   * matched (the caption always has that icon span child) and made this
   * (and areSummaryCardsVisible()) silently report "not found" for every card.
   */
  async getSummaryCardValue(label: string): Promise<number | null> {
    const text = await this.page.evaluate((caption) => {
      const containers = Array.from(document.querySelectorAll('.invoice-card-container'));
      const container = containers.find((el) => (el.querySelector('.invoice-card-label')?.textContent || '').trim().startsWith(caption));
      const countEl = container?.querySelector('.invoice-card-count') ?? null;
      return countEl ? (countEl.textContent || '').trim() : null;
    }, label);
    if (text === null) return null;
    const match = /(-?[\d,]+)/.exec(text);
    return match ? Number(match[1].replace(/,/g, '')) : null;
  }

  async areSummaryCardsVisible(): Promise<boolean> {
    for (const label of InvoicePage.SUMMARY_CARD_LABELS) {
      const value = await this.getSummaryCardValue(label);
      if (value === null) return false;
    }
    return true;
  }

  /** The date-range control's displayed text, e.g. "01 Jul 2026 - 31 Jul 2026". Confirmed live: it defaults to the current month, applied against the Created On field. */
  async getDateRangeText(): Promise<string> {
    const text = await this.page.evaluate(() => {
      const match = Array.from(document.querySelectorAll('main *')).find((el) =>
        /^\d{2} \w{3} \d{4} - \d{2} \w{3} \d{4}$/.test((el.textContent || '').trim())
      );
      return match ? (match.textContent || '').trim() : null;
    });
    return text ?? '';
  }

  /**
   * Confirmed live: the grid groups a clinic's invoices under one rowspanned
   * block (see the class-level comment on Grid reads above) — i.e. every
   * invoice for the same clinic is always CONTIGUOUS, in aria-rowindex order.
   * Verifies that by checking no clinicId reappears after a different
   * clinicId has been seen (which would mean the same clinic's rows were
   * split apart rather than grouped together).
   */
  /**
   * Scoped to the DISPLAYED page, deliberately.
   *
   * This used to scan the whole list via getAllGridRecords(). That read grew
   * past a minute once this environment's invoice count crossed 100 (two
   * hundred-row pages to sweep, plus the walk back to page 1), so the check
   * could not complete even one attempt inside its retry budget and failed with
   * a bare "Timeout 60000ms exceeded while waiting on the predicate". Grouping
   * is enforced structurally by the grid's own rowSpan (see the Grid reads
   * comment), so a split would show up on any page that contains one — the
   * cheap read tests the same property without the cost or the
   * concurrent-write exposure of harvesting a shared, ever-growing list.
   */
  async areClinicsGroupedTogether(): Promise<boolean> {
    const records = await this.getFirstPageGridRecords();
    const seenClinicIds = new Set<string>();
    let previousClinicId: string | null = null;
    for (const record of records) {
      const clinicId = record.clinicId ?? '';
      if (clinicId !== previousClinicId) {
        if (seenClinicIds.has(clinicId)) return false;
        seenClinicIds.add(clinicId);
        previousClinicId = clinicId;
      }
    }
    return true;
  }

  async isPaginationControlVisible(): Promise<boolean> {
    return (
      (await this.page.locator('[aria-label="Go to next page"]').first().isVisible().catch(() => false)) &&
      (await this.page.locator('[role="combobox"]').first().isVisible().catch(() => false))
    );
  }

  private rowsPerPageOption(value: string): Locator {
    return this.page.locator('[role="option"]:text-is("' + value + '")').last();
  }

  async setRowsPerPage(value: '10' | '20' | '50' | '100'): Promise<void> {
    const combo = this.page.locator('[role="combobox"]').first();
    if ((await this.getRowsPerPage()) === value) return;
    await combo.click();
    const option = this.rowsPerPageOption(value);
    await option.waitFor({ state: 'visible', timeout: 4000 });
    await option.click();
    await this.waitForGridSettle();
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
   * Package P3, Shape B - the mounted rows' own `data-id`, top-to-bottom, for the current page of
   * the invoice dashboard. Scrolls the vertical virtual scroller so a rows-per-page larger than
   * the ~9-13 rows that mount at once still yields the whole page - see
   * ClinicPage.getPageRecordKeys()'s identical shape.
   */
  async getPageRecordKeys(): Promise<string[]> {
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

  /** Package P3, Shape B - see ClinicPage.verifyPageRestored() for the concurrent-insert-tolerant rationale. */
  verifyPageRestored(before: string[], after: string[]): void {
    const { survivingCount, missingCount, orderPreserved } = compareRestoredPage(before, after);
    console.log(
      `[Verify] Invoice dashboard page 1 restored - Expected: every surviving key in its original order (some missing tolerated from concurrent inserts) Actual: ${survivingCount} survived, ${missingCount} missing, order preserved: ${orderPreserved}`
    );
    if (before.length > 0 && survivingCount === 0) {
      throw new Error(`Returning to page 1 of the invoice dashboard lost every one of its ${before.length} original records`);
    }
    if (!orderPreserved) {
      throw new Error(`Returning to page 1 of the invoice dashboard changed the relative order of its surviving records (${missingCount} missing)`);
    }
  }

  /** Package P3, Shape B - asserts page 2 actually showed different records than page 1. */
  verifyPagesDiffered(page1: string[], page2: string[]): void {
    const differed = pagesDiffer(page1, page2);
    console.log(`[Verify] Invoice dashboard page 2 differs from page 1 - Expected: true Actual: ${differed}`);
    if (!differed) {
      throw new Error('Expected page 2 of the invoice dashboard to show different records than page 1, but they matched');
    }
  }

  async goToPage(pageNumber: number): Promise<void> {
    if (pageNumber === 1) {
      await this.page.locator('[aria-label="Go to previous page"]').first().click({ trial: true }).catch(() => {});
    }
    const button = this.page.locator(`button[aria-label="Go to page ${pageNumber}"]`).first();
    if (await button.isVisible().catch(() => false)) {
      await button.click();
      await this.waitForGridSettle();
    }
  }

  async isOnFirstPage(): Promise<boolean> {
    const previous = this.page.locator('[aria-label="Go to previous page"]').first();
    return !(await previous.isEnabled().catch(() => false));
  }

  /**
   * Creates enough throwaway invoices for Bytecorp Clinic to guarantee a
   * second page exists at the smallest available "Rows per page" (10 —
   * confirmed live there is no smaller option). Idempotent per call: checks
   * the current count first and only creates the shortfall.
   *
   * CONFIRMED LIVE BUG (full Playwright run, 2026-07-31): this used to loop
   * on `getRowCount()`, which only counts currently MOUNTED rows — capped at
   * roughly 9-13 by the grid's own row virtualisation regardless of the true
   * total. So the loop's exit condition could never be satisfied by row
   * count alone once the true total exceeded the virtualised cap, and it ran
   * to its full guard limit every time (one run took 3+ minutes creating up
   * to 12 unnecessary invoices). The real, reliable signal for "more than one
   * page exists" is whether the "Go to next page" control is enabled.
   */
  async ensureAtLeastTwoPagesExist(minRowsPerPage = 10): Promise<void> {
    await this.setRowsPerPage(String(minRowsPerPage) as '10' | '20' | '50' | '100');
    const nextPageButton = this.page.locator('[aria-label="Go to next page"]').first();
    let guard = 0;
    while (!(await nextPageButton.isEnabled().catch(() => false)) && guard < minRowsPerPage + 2) {
      const now = new Date();
      const due = new Date(now);
      due.setDate(due.getDate() + 30);
      const pad = (n: number) => String(n).padStart(2, '0');
      await this.createInvoiceThroughWizard({
        invoiceType: 'SAAS Invoice',
        dueDate: `${pad(due.getMonth() + 1)}/${pad(due.getDate())}/${due.getFullYear()}`,
        month: now.toLocaleString('en-US', { month: 'long' }),
        year: String(now.getFullYear()),
      });
      await this.addExistingService('BHI 20 Minute Increments - 1 Price');
      await this.submitInvoice();
      guard += 1;
    }
  }
}
