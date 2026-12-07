import { Page, Locator } from '@playwright/test';
import * as fs from 'node:fs';
import { UserData, createUniqueUser } from '../utils/createUniqueUser';
// The Users export and the Clinics export are parsed into the same shape and
// both land on `patientContext.lastExportedCsv`, so the type is shared rather
// than duplicated — the Clinic port declared it first, hence the import
// direction. (Nothing else crosses between the two page objects.)
import type { CsvExport } from './ClinicPage';
import { EMPTY_STATE_HOOK, EMPTY_STATE_TEXT } from '../utils/gridContracts.data';
import { compareRestoredPage, pagesDiffer } from '../utils/pageRecordKeys';

export type UserStatusTab = 'Active' | 'Pending' | 'Suspended' | 'Inactive';
export type UserSearchField =
  | 'User ID'
  | 'Username'
  | 'First Name'
  | 'Last Name'
  | 'Email'
  | 'Phone Number'
  | 'Onboarding Date';
export type UserSortOption =
  | 'ID: Asc'
  | 'ID: Desc'
  | 'Onboarding Date: Oldest to Newest'
  | 'Onboarding Date: Newest to Oldest';
export type UserFilterDimension = 'Roles' | 'Associated Clinic';

/**
 * One grid row, keyed by the MUI DataGrid's own `data-field` attribute rather
 * than by column position: id | username | firstName | lastName | roles |
 * email | phoneNumber | created_at | associatedClinicsDisplay. Reading by
 * field name survives a column reorder; reading by index does not.
 */
export type UserRow = Record<string, string>;

/** Maps a "Search By" field label to the `data-field` holding the same value. */
const SEARCH_FIELD_KEY: Record<UserSearchField, string> = {
  'User ID': 'id',
  Username: 'username',
  'First Name': 'firstName',
  'Last Name': 'lastName',
  Email: 'email',
  'Phone Number': 'phoneNumber',
  'Onboarding Date': 'created_at',
};

/** Maps a Filters dimension to the `data-field` holding the same value. */
const FILTER_FIELD_KEY: Record<UserFilterDimension, string> = {
  Roles: 'roles',
  'Associated Clinic': 'associatedClinicsDisplay',
};

/** Maps a CSV column caption to the `data-field` holding the same value. */
const EXPORT_FIELD_KEY: Record<string, string> = {
  'User ID': 'id',
  Username: 'username',
  'First Name': 'firstName',
  'Last Name': 'lastName',
  Roles: 'roles',
  'Email Address': 'email',
  'Phone Number': 'phoneNumber',
  'Onboarding Date': 'created_at',
  'Associated Clinics': 'associatedClinicsDisplay',
};

function escapeRe(value: string): string {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Playwright `:text-is("…")` suffix — exact match on the element's trimmed text. */
function textIs(value: string): string {
  return `:text-is("${String(value).replace(/"/g, '\\"')}")`;
}

/**
 * UsersPage — Page Object for the whole User Management feature: the Users
 * list (/users) with its four status sub-tabs, the Search By / Filters /
 * Sort By / Export CSV toolbar, and the adaptive 2-or-3-step "Add New User"
 * wizard (including the point where it hands off to the Create A Role
 * drawer). Everything user-related lives in this one class, mirroring how
 * ClinicPage covers the whole Clinic feature area.
 *
 * Ported from a foreign Playwright suite's UsersPage.js, whose selectors were
 * captured against a different QA build. Per the repo convention, that
 * verification does NOT carry over: every selector below is marked
 * `NOTE: best-guess` unless this repo has since confirmed it. Update the
 * selector (and the marker) when a step fails to find its target.
 *
 * Selector strategy follows the project convention: role/aria/name first, then
 * the app's own stable class hooks (`.c-multi-select-dropdown`,
 * `.option-label`, `.footer-action`, `.close-btn`), then structural MUI
 * classes (`.MuiDataGrid-root`, `.MuiPopover-paper`) as a last resort.
 */
export class UsersPage {
  constructor(private readonly page: Page) {}

  // Per repo convention, locators are built fresh in a private method rather
  // than stored as class fields — several of them are parameterised, and the
  // ones that aren't still need re-resolving after the grid re-renders.
  private rows(): Locator {
    return this.page.locator('.MuiDataGrid-row');
  }

  /**
   * The list search box. Matched on the placeholder PREFIX, not the whole
   * caption: the placeholder tracks the selected Search By field ("Search for
   * User ID" -> "Search for Email"), so anything more specific breaks the
   * moment a scenario switches field.
   */
  private searchBox(): Locator {
    return this.page.locator('input[placeholder^="Search for"]').first();
  }

  private filtersButton(): Locator {
    return this.page.getByRole('button', { name: /^Filters$/i }).first();
  }

  private sortByButton(): Locator {
    return this.page.getByRole('button', { name: /^Sort By$/i }).first();
  }

  private exportCsvButton(): Locator {
    return this.page.getByRole('button', { name: /^Export CSV$/i }).first();
  }

  private clearAllButton(): Locator {
    return this.page.getByRole('button', { name: /^Clear All$/i }).first();
  }

  private addNewUserButton(): Locator {
    return this.page.getByRole('button', { name: /Add New User/i }).first();
  }

  private static async isVisible(locator: Locator): Promise<boolean> {
    return await locator.isVisible().catch(() => false);
  }

  // ===========================================================================
  // Navigation & list state
  // ===========================================================================

  async waitForLoaded(): Promise<void> {
    // 60s, not 20s: measured 2026-09-29, with six scenarios hitting staging at
    // once the Users screen took over 20s to paint three times in one run while
    // the app itself was healthy. A ceiling, so a normal load is not slowed.
    await this.tab('Active').waitFor({ state: 'visible', timeout: 60000 });
    await this.waitForGridContent();
  }

  /**
   * Clears every list control that PERSISTS SERVER-SIDE for the admin account
   * — the applied Roles/Associated Clinic filters, the search TEXT, the
   * selected Search By FIELD, and the Sort By option.
   *
   * Resetting the field and the sort is not belt-and-braces: both survive a
   * full page load on this app, so without this every scenario that reads the
   * placeholder, the selected field or the list order would silently depend on
   * whichever scenario happened to run before it — and a leftover "99999999"
   * would leave the next scenario's baseline at "0 Users".
   *
   * Order matters: text first, field second (flipping the field while a stale
   * term is still in the box costs an extra server round-trip for a result
   * nobody reads), sort last.
   */
  async resetListState(): Promise<void> {
    await this.dismissAnyMenu();
    await this.clearAllFilters();
    // Wait for the box to MOUNT before reading it — a fresh login renders the
    // grid before the toolbar, and an unguarded read throws "not mounted",
    // which would silently leave a server-side term in place.
    await this.searchBox().waitFor({ state: 'visible', timeout: 20000 }).catch(() => {});
    try {
      if (await this.searchBox().inputValue()) await this.setSearchText('');
    } catch {
      /* search box never mounted — nothing to clear */
    }
    await this.selectSearchField(UsersPage.DEFAULT_SEARCH_FIELD).catch(() => {});
    await this.resetSort().catch(() => {});
  }

  // ===========================================================================
  // Toolbar / counts
  // ===========================================================================

  async isAddNewUserButtonVisible(): Promise<boolean> {
    return await UsersPage.isVisible(this.addNewUserButton());
  }

  /** True when the whole list toolbar (search + the three controls) is on screen. */
  async areToolbarControlsVisible(): Promise<boolean> {
    return (
      (await UsersPage.isVisible(this.searchBox())) &&
      (await UsersPage.isVisible(this.searchFieldButton())) &&
      (await UsersPage.isVisible(this.filtersButton())) &&
      (await UsersPage.isVisible(this.sortByButton())) &&
      (await UsersPage.isVisible(this.exportCsvButton()))
    );
  }

  async isExportEnabled(): Promise<boolean> {
    return await this.exportCsvButton().isEnabled().catch(() => false);
  }

  async isExportVisible(): Promise<boolean> {
    return await UsersPage.isVisible(this.exportCsvButton());
  }

  /** The "N Users" counter above the grid (null when not rendered). */
  async getTotalCount(): Promise<number | null> {
    const text = (await this.page.locator('main').innerText().catch(() => '')) || '';
    const match = text.match(/(\d+)\s+Users?/i);
    return match ? Number(match[1]) : null;
  }

  // ===========================================================================
  // Status sub-tabs (Active / Pending / Suspended / Inactive)
  // ===========================================================================

  static readonly STATUS_TABS: UserStatusTab[] = ['Active', 'Pending', 'Suspended', 'Inactive'];

  private tab(name: string): Locator {
    return this.page.getByRole('tab', { name: new RegExp(`^${escapeRe(name)}$`, 'i') }).first();
  }

  async tabNames(): Promise<string[]> {
    return await this.page.evaluate(() =>
      Array.from(document.querySelectorAll('[role="tab"]')).map((t) => (t.textContent || '').trim())
    );
  }

  async openTab(name: UserStatusTab): Promise<void> {
    const tab = this.tab(name);
    await tab.waitFor({ state: 'visible', timeout: 15000 });
    const since = this.listMark(); // switching tab re-queries the backend
    await tab.click();
    await this.waitForListSettle(15000, since);
  }

  async getSelectedTab(): Promise<string | null> {
    return await this.page.evaluate(() => {
      const selected = Array.from(document.querySelectorAll('[role="tab"]')).find(
        (t) => t.getAttribute('aria-selected') === 'true'
      );
      return selected ? (selected.textContent || '').trim() : null;
    });
  }

  // ===========================================================================
  // Grid reads
  //
  // The grid is an MUI DataGrid that virtualises rows (~9 of a 100-row page are
  // ever mounted), so anything that must see the WHOLE list goes through
  // collectAllRows()/collectSortedIds() — never a bare readRows(). Every
  // "pick a reference value from the grid" helper below uses the full-list
  // path for exactly that reason.
  // ===========================================================================

  async getRowCount(): Promise<number> {
    return await this.rows().count();
  }

  /**
   * The grid's no-data overlay text ('' when rows are present).
   *
   * Read by polling textContent rather than waiting on visibility: MUI mounts
   * an `.MuiDataGrid-overlayWrapper` that measures 0x0, so Playwright considers
   * the first matching node hidden even while the caption renders inside it.
   */
  async emptyStateText(): Promise<string> {
    if ((await this.getRowCount()) > 0) return '';
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      const text = await this.overlayText();
      if (text) return text;
      await this.page.waitForTimeout(400);
    }
    return '';
  }

  private async overlayText(): Promise<string> {
    return await this.page
      .evaluate(
        () =>
          Array.from(document.querySelectorAll('.MuiDataGrid-overlay, .MuiDataGrid-overlayWrapper'))
            .map((node) => (node.textContent || '').trim())
            .find(Boolean) || ''
      )
      .catch(() => '');
  }

  /** The grid's own empty-state overlay. `:visible` rather than `.first()` alone: a detail view keeps other tabs' panels mounted, so the first `.no-data-text` in DOM order can belong to a hidden one. */
  private gridEmptyState(): Locator {
    return this.page.locator(`${EMPTY_STATE_HOOK}:visible`).first();
  }

  /**
   * Asserts the Users grid is showing its empty state AND that the copy is exactly what the app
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
    // POLLED, not sampled once - see the identical note in ClinicPage.verifyGridEmptyState().
    // The overlay paints before the previous search's rows unmount, and the waitForEmptyState()
    // this replaced polled both conditions for 8s.
    const deadline = Date.now() + 8000;
    let rowCount = await this.getRowCount();
    while (rowCount !== 0 && Date.now() < deadline) {
      await this.page.waitForTimeout(300);
      rowCount = await this.getRowCount();
    }
    if (rowCount !== 0) {
      console.log(`[Verify] Users grid empty state - Expected: 0 rows Actual: "${rowCount}" rows alongside the overlay`);
      throw new Error(
        `Expected the Users grid to show no rows with its empty state, found ${rowCount} still mounted after 8s`
      );
    }
    const firstRead = ((await overlay.textContent()) || '').trim();
    await this.page.waitForTimeout(600);
    const stillVisible = await overlay.isVisible().catch(() => false);
    if (!stillVisible) {
      console.log(`[Verify] Users grid empty state - Expected: "${expected}" Actual: "${firstRead}" (vanished before a second read)`);
      throw new Error(
        `Expected the Users grid empty state to stay visible, but it vanished ~600ms after first appearing (first read: "${firstRead}") - the grid may still have been loading`
      );
    }
    const actual = ((await overlay.textContent()) || '').trim();
    console.log(`[Verify] Users grid empty state - Expected: "${expected}" Actual: "${actual}"`);
    if (actual !== expected) {
      throw new Error(`Expected the Users grid empty state to read "${expected}", found "${actual}"`);
    }
  }



  /**
   * Blocks until the grid has actually resolved — rows mounted, or the no-data
   * overlay rendered — and returns the row count. A rowCount() sampled during
   * a refetch is legitimately 0, which is not the same as "the list is empty".
   */
  async waitForGridContent(timeout = 20000): Promise<number> {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      const count = await this.getRowCount().catch(() => 0);
      if (count > 0) return count;
      if (await this.overlayText()) return 0;
      await this.page.waitForTimeout(500);
    }
    return await this.getRowCount().catch(() => 0);
  }

  /**
   * True once the grid is SHOWING something — rows, or the empty-state overlay.
   *
   * A DataGrid with neither is still loading: MUI paints the empty grid before
   * the list response lands and only then mounts the overlay, so the settle
   * signature "0|0|" can repeat twice while the fetch is still in flight and
   * make an empty grid look settled on a populated sub-tab.
   */
  private async gridHasPainted(): Promise<boolean> {
    if ((await this.getRowCount().catch(() => 0)) > 0) return true;
    return Boolean(await this.overlayText());
  }

  /**
   * Per-page tally of list responses, attached once, so waitForListSettle can
   * tell "the grid has answered MY query" apart from "the grid is still showing
   * the previous one".
   *
   * Waiting on a single response is not enough: switching the Search By field
   * and typing a term both refetch, so the first response back can belong to a
   * query that is already obsolete. Counting them — and requiring a quiet
   * period with no further response — is what makes a superseded refetch
   * harmless.
   */
  private listResponses = { count: 0, last: 0 };
  private listWatchAttached = false;

  private listWatch(): { count: number; last: number } {
    if (!this.listWatchAttached) {
      this.page.on('response', (response) => {
        if (/\/users\/list/i.test(response.url())) {
          this.listResponses.count += 1;
          this.listResponses.last = Date.now();
        }
      });
      this.listWatchAttached = true;
    }
    return this.listResponses;
  }

  /** The response tally to hand waitForListSettle, read BEFORE the action. */
  private listMark(): number {
    return this.listWatch().count;
  }

  /**
   * Waits for the grid to be showing the CURRENT query's data.
   *
   * With `since` (a listMark() taken before the action) it waits for at least
   * one new list response AND a quiet period with no further one, so every
   * refetch the action kicked off — including ones it superseded — has landed.
   * Then the (total | row-count | first-row id) signature must repeat once to
   * prove MUI painted it. Without `since` there is nothing to count against, so
   * the debounce is covered by a sleep and the caller stays slower by design.
   */
  async waitForListSettle(timeout = 12000, since: number | null = null): Promise<void> {
    if (since === null) {
      await this.page.waitForTimeout(900);
    } else {
      const watch = this.listWatch();
      const quiet = 450;
      const deadline = Date.now() + timeout;
      while (Date.now() < deadline) {
        if (watch.count > since && Date.now() - watch.last >= quiet) break;
        await this.page.waitForTimeout(100);
      }
    }
    const sample = async () => {
      const total = await this.getTotalCount().catch(() => null);
      const count = await this.getRowCount().catch(() => 0);
      let first = '';
      if (count) {
        first = (
          (await this.rows().first().locator('[data-field="id"]').innerText().catch(() => '')) || ''
        ).trim();
      }
      return `${total}|${count}|${first}`;
    };
    const start = Date.now();
    let previous = await sample();
    while (Date.now() - start < timeout) {
      await this.page.waitForTimeout(300);
      const current = await sample();
      if (current === previous && (await this.gridHasPainted())) return;
      previous = current;
    }
  }

  /**
   * The grid's own DATA column captions, left to right — the blank `srNo` (row
   * number) and `action` (kebab) headers dropped. Read from `data-field`
   * rather than by scrolling the header track: unlike the Clinics DataGrid this
   * one mounts every header regardless of viewport width.
   */
  async dataColumnHeaders(): Promise<string[]> {
    return await this.page.evaluate(() =>
      Array.from(document.querySelectorAll('.MuiDataGrid-columnHeader'))
        .filter((header) => !['srNo', 'action'].includes(header.getAttribute('data-field') || ''))
        .map((header) => (header.textContent || '').trim())
        .filter(Boolean)
    );
  }

  /**
   * The `[data-field="id"]` cell whose OWN text is exactly `userId`. The regex is
   * ANCHORED because `hasText` is a substring match by default — unanchored,
   * "1092" would also match row "10920" and the wrong row would come back. The
   * `\s*` either side is belt-and-braces: Playwright normalises the text it
   * matches against, so padding should never reach the regex.
   */
  private idCell(userId: string): Locator {
    return this.page
      .locator('[data-field="id"]')
      .filter({ hasText: new RegExp(`^\\s*${escapeRe(userId)}\\s*$`) });
  }

  /**
   * Locator for the grid row carrying the given user id.
   *
   * NOT `:has([data-field="id"]:text-is("…"))`. Playwright's text engine matches
   * the SMALLEST element carrying the text, and this grid renders every cell
   * value in a nested `<p>` — so `:text-is()` resolved to the `<p>`, never to the
   * `[data-field="id"]` gridcell wrapping it, the `:has()` predicate was never
   * satisfied, and `isUserPresent()` returned false with the row plainly on
   * screen. Confirmed live: nine search scenarios failed on exactly this while
   * the app was behaving correctly. Filtering the cell on its own text reads
   * through the nested `<p>` instead.
   */
  rowById(userId: string): Locator {
    return this.rows().filter({ has: this.idCell(userId) }).first();
  }

  async isUserPresent(userId: string, timeout = 8000): Promise<boolean> {
    try {
      await this.rowById(userId).waitFor({ state: 'visible', timeout });
      return true;
    } catch {
      return false;
    }
  }

  /** Dismisses a lingering MUI menu/popover backdrop, which otherwise eats the next click. */
  private async dismissAnyMenu(): Promise<void> {
    const backdrop = this.page.locator('.MuiBackdrop-root').first();
    if (await UsersPage.isVisible(backdrop)) {
      await this.page.keyboard.press('Escape').catch(() => {});
      await backdrop.waitFor({ state: 'hidden', timeout: 3000 }).catch(() => {});
      await this.page.waitForTimeout(150);
    }
  }

  // ---- Pagination / full-list harvesting ------------------------------------

  /**
   * Bumps "Rows per page" to its maximum so the list sits on as few pages as
   * possible. The control is an MUI Autocomplete, i.e. an `<input
   * role="combobox">` whose current page size lives in its VALUE —
   * `textContent` is always '' on an input, so the already-at-max
   * short-circuit has to read inputValue() or it never fires.
   */
  private async showAllRows(): Promise<void> {
    const combo = this.page.locator('[role="combobox"]').first();
    if (!(await UsersPage.isVisible(combo))) return;
    const sizes = ['100', '50', '20'];
    const current = ((await combo.inputValue().catch(() => '')) || '').trim();
    if (sizes.includes(current)) return;
    await combo.click();
    for (const size of sizes) {
      const option = this.page.locator(`li[role="option"]${textIs(size)}`).last();
      if (await UsersPage.isVisible(option)) {
        await option.click();
        await this.waitForListSettle();
        return;
      }
    }
    await this.dismissAnyMenu();
  }

  /**
   * Rewinds the grid to page 1 so a harvest starts at the top of the list.
   *
   * The harvests below walk pagination FORWARD and leave the grid on the last
   * page. On a single-page list that is invisible — but on a multi-page sub-tab
   * the SECOND harvest in a scenario would start on the last page and return
   * only its rows, making a complete CSV look like it disagreed with a complete
   * grid. Paging is client-side (no new list request), so this settles the same
   * way the forward walk does rather than waiting on a response that never comes.
   */
  private async goToFirstPage(): Promise<void> {
    const previous = this.page.locator('[aria-label="Go to previous page"]').first();
    for (let i = 0; i < 50; i += 1) {
      if (!(await previous.isEnabled().catch(() => false))) return;
      await previous.click();
      await this.waitForListSettle();
    }
  }

  async isNextPageEnabled(): Promise<boolean> {
    return await this.page.locator('[aria-label="Go to next page"]').first().isEnabled().catch(() => false);
  }

  async goToNextPage(): Promise<void> {
    await this.page.locator('[aria-label="Go to next page"]').first().click();
    await this.waitForListSettle();
  }

  async goToPreviousPage(): Promise<void> {
    await this.page.locator('[aria-label="Go to previous page"]').first().click();
    await this.waitForListSettle();
  }

  /**
   * Package P3, Shape B - the mounted rows' own `data-id`, top-to-bottom, for the current page.
   * Scrolls the vertical virtual scroller so a rows-per-page larger than the ~9-13 rows that mount
   * at once still yields the whole page - see ClinicPage.getPageRecordKeys()'s identical shape.
   */
  async getPageRecordKeys(): Promise<string[]> {
    return await this.page.evaluate(async () => {
      const seen = new Set<string>();
      const collect = () => {
        document.querySelectorAll('.MuiDataGrid-row[data-id]').forEach((row) => {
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
      `[Verify] Users list page 1 restored - Expected: every surviving key in its original order (some missing tolerated from concurrent inserts) Actual: ${survivingCount} survived, ${missingCount} missing, order preserved: ${orderPreserved}`
    );
    if (before.length > 0 && survivingCount === 0) {
      throw new Error(`Returning to page 1 of the users list lost every one of its ${before.length} original records`);
    }
    if (!orderPreserved) {
      throw new Error(`Returning to page 1 of the users list changed the relative order of its surviving records (${missingCount} missing)`);
    }
  }

  /** Package P3, Shape B - asserts page 2 actually showed different records than page 1. */
  verifyPagesDiffered(page1: string[], page2: string[]): void {
    const differed = pagesDiffer(page1, page2);
    console.log(`[Verify] Users list page 2 differs from page 1 - Expected: true Actual: ${differed}`);
    if (!differed) {
      throw new Error('Expected page 2 of the users list to show different records than page 1, but they matched');
    }
  }

  /**
   * Every rendered row id on the CURRENT page, IN GRID ORDER. The DataGrid
   * virtualises vertically, so the virtual scroller is walked top-to-bottom and
   * ids are deduped preserving first-seen (visual) order.
   */
  private async harvestVisibleIds(): Promise<string[]> {
    return await this.page.evaluate(async () => {
      const seen = new Set<string>();
      const collect = () =>
        document.querySelectorAll('.MuiDataGrid-row [data-field="id"]').forEach((cell) => {
          const id = (cell.textContent || '').trim();
          if (id) seen.add(id);
        });
      const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      const scroller = document.querySelector('.MuiDataGrid-virtualScroller');
      if (!scroller) {
        collect();
        return [...seen];
      }
      scroller.scrollTop = 0;
      await sleep(120);
      collect();
      for (let y = 0; y <= scroller.scrollHeight; y += 300) {
        scroller.scrollTop = y;
        await sleep(70);
        collect();
      }
      scroller.scrollTop = scroller.scrollHeight;
      await sleep(120);
      collect();
      scroller.scrollTop = 0;
      return [...seen];
    });
  }

  /** Every row record on the CURRENT page, in grid order (same virtual-scroller walk). */
  private async harvestVisibleRows(): Promise<UserRow[]> {
    return await this.page.evaluate(async () => {
      const byId = new Map<string, Record<string, string>>();
      const collect = () =>
        document.querySelectorAll('.MuiDataGrid-row').forEach((row) => {
          const out: Record<string, string> = {};
          row.querySelectorAll('[data-field]').forEach((cell) => {
            const field = cell.getAttribute('data-field');
            if (!field) return;
            // "roles" renders one MuiChip per role with NO separator between
            // them (same pattern as MonitoringPage's "programs" column), so
            // innerText collapses two roles like "Elevated Supervisor" +
            // "Nurse" to "Elevated Supervisor\nNurse" -> (after whitespace
            // normalisation elsewhere) "Elevated Supervisor Nurse" — a string
            // that matches neither role as a filter/export token. Reading each
            // chip's own label and rejoining with ", " instead matches the
            // CSV export's own comma-joined rendering of the same cell.
            const chips = cell.querySelectorAll('.MuiChip-label');
            out[field] =
              field === 'roles' && chips.length
                ? Array.from(chips)
                    .map((chip) => (chip.textContent || '').trim())
                    .join(', ')
                : ((cell as HTMLElement).innerText || '').trim();
          });
          if (out.id && !byId.has(out.id)) byId.set(out.id, out);
        });
      const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      const scroller = document.querySelector('.MuiDataGrid-virtualScroller');
      if (!scroller) {
        collect();
        return [...byId.values()];
      }
      scroller.scrollTop = 0;
      await sleep(120);
      collect();
      for (let y = 0; y <= scroller.scrollHeight; y += 300) {
        scroller.scrollTop = y;
        await sleep(70);
        collect();
      }
      scroller.scrollTop = scroller.scrollHeight;
      await sleep(120);
      collect();
      scroller.scrollTop = 0;
      return [...byId.values()];
    });
  }

  /**
   * The ordered id list from the FIRST `maxPages` pages of the current
   * (sorted/filtered) list - a SAMPLE by default, per the same reasoning as
   * ClinicPage.getSortedClinicIds(): the sort is server-side, so a list whose
   * first two pages are ordered - across the page boundary included - is
   * ordered everywhere, and the old every-page walk grew with the live list
   * on every run. Only sort verifications call this; rows-per-page is left as
   * the user has it so "a page" means what the user sees.
   */
  async collectSortedIds(maxPages = 2): Promise<string[]> {
    if ((await this.waitForGridContent()) === 0) return [];
    await this.goToFirstPage();
    const all: string[] = [];
    for (let page = 0; page < maxPages; page += 1) {
      all.push(...(await this.harvestVisibleIds()));
      if (page >= maxPages - 1) break;
      const next = this.page.locator('[aria-label="Go to next page"]').first();
      if (!(await next.isEnabled().catch(() => false))) break;
      await next.click();
      await this.waitForListSettle();
    }
    return [...new Set(all)];
  }

  /**
   * Row records from the first `maxPages` pages, in grid order. The default
   * (50, with the rows-per-page bump) is the FULL list - required by the
   * export-matches-grid checks and the reference pickers, whose contracts are
   * about every row. Pass a small `maxPages` for a criteria check where a
   * sample suffices (see the filter verifications below); a sample skips the
   * rows-per-page bump so "a page" stays what the user sees.
   */
  async collectAllRows(maxPages = 50): Promise<UserRow[]> {
    if ((await this.waitForGridContent(30000)) === 0) return [];
    if (maxPages >= 50) await this.showAllRows();
    await this.goToFirstPage();
    const all: UserRow[] = [];
    const seen = new Set<string>();
    for (let page = 0; page < maxPages; page += 1) {
      for (const row of await this.harvestVisibleRows()) {
        if (row.id && !seen.has(row.id)) {
          seen.add(row.id);
          all.push(row);
        }
      }
      if (page >= maxPages - 1) break;
      const next = this.page.locator('[aria-label="Go to next page"]').first();
      if (!(await next.isEnabled().catch(() => false))) break;
      await next.click();
      await this.waitForListSettle();
    }
    return all;
  }

  /**
   * collectAllRows() for callers that MUST have rows — the filter-value
   * discovery below, which cannot tell "this sub-tab is empty" from "the fetch
   * has not landed yet". An empty harvest is only accepted once the no-data
   * overlay is actually up; otherwise the list is still in flight.
   */
  async collectAllRowsSettled(attempts = 3, maxPages = 50): Promise<UserRow[]> {
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const rows = await this.collectAllRows(maxPages);
      if (rows.length) return rows;
      if (await this.emptyStateText()) return rows; // genuinely empty, not loading
      await this.waitForListSettle();
    }
    return [];
  }

  // ===========================================================================
  // Search — real-time, SERVER-SIDE, scoped to ONE "Search By" field
  //
  // Fields: User ID | Username | First Name | Last Name | Email | Phone Number
  // | Onboarding Date. Matching is PARTIAL (substring) and CASE-INSENSITIVE;
  // empty/whitespace-only input clears the filter. The field AND the text
  // persist server-side per admin account, hence resetListState().
  //
  // Onboarding Date is the one field whose displayed and searchable values can
  // DISAGREE: the control is a plain text input matching a substring of an
  // MM-DD-YYYY rendering, but the grid renders created_at in the BROWSER'S
  // LOCAL zone while the search matches the UTC date — so a user created late
  // in the UTC day displays one date and is only found by the previous one.
  // That is a DEFECT and the suite asserts against it rather than allowing a
  // +/-1 day window, which would make the skew look like expected behaviour.
  // ===========================================================================

  static readonly SEARCH_FIELDS: UserSearchField[] = [
    'User ID',
    'Username',
    'First Name',
    'Last Name',
    'Email',
    'Phone Number',
    'Onboarding Date',
  ];

  static readonly DEFAULT_SEARCH_FIELD: UserSearchField = 'User ID';

  /** Maps a Search By field to the `data-field` its value lives in. */
  fieldKey(field: UserSearchField): string {
    return SEARCH_FIELD_KEY[field];
  }

  /**
   * The Search By trigger. It has no fixed caption — its label IS the selected
   * field — so it is matched against every field label rather than one of them.
   */
  private searchFieldButton(): Locator {
    const labels = UsersPage.SEARCH_FIELDS.map((field) => `main button${textIs(field)}`).join(', ');
    return this.page.locator(`[data-testid="user-search-field"], ${labels}`).first();
  }

  private searchMenus(): Locator {
    return this.page.locator('.MuiPopover-root, .MuiMenu-root');
  }

  /** Opens the Search By dropdown, reads its option labels, and closes it again. */
  async searchFieldOptions(): Promise<string[]> {
    await this.dismissAnyMenu();
    await this.searchFieldButton().click();
    await this.searchMenus().first().waitFor({ state: 'visible', timeout: 8000 });
    const options = await this.page.evaluate(() => {
      const popover = document.querySelector('.MuiPopover-root, .MuiMenu-root');
      if (!popover) return [] as string[];
      return Array.from(popover.querySelectorAll('label, li, [role="option"]'))
        .map((option) => (option.textContent || '').trim())
        .filter(Boolean);
    });
    await this.dismissAnyMenu();
    return options;
  }

  async openSearchFieldMenu(): Promise<void> {
    await this.dismissAnyMenu();
    await this.searchFieldButton().click();
    await this.searchMenus().first().waitFor({ state: 'visible', timeout: 8000 });
  }

  /**
   * Selects a Search By field, keeping whatever text is already typed.
   *
   * The option is matched on the menu's TEXT, not `label:text-is(...)`: each
   * option is a `<label><input type="radio"><span>Email</span></label>` and
   * `:text-is()` resolves to the smallest element carrying the text (the span),
   * so the label-scoped form never matches. Exact text keeps "Email" off
   * "Email Address". Scoped to every open popover so a stale portal left behind
   * by the Add New User wizard cannot shadow the real menu.
   *
   * `settle: false` skips waiting for the refetch this triggers — used by
   * searchInField(), which is about to overwrite the term anyway.
   */
  async selectSearchField(field: UserSearchField, options: { settle?: boolean } = {}): Promise<void> {
    const settle = options.settle ?? true;
    if ((await this.getSelectedSearchField()) === field) return;
    await this.dismissAnyMenu();
    await this.searchFieldButton().click();
    const menus = this.searchMenus();
    await menus.first().waitFor({ state: 'visible', timeout: 8000 });
    const option = menus.getByText(field, { exact: true }).first();
    await option.waitFor({ state: 'visible', timeout: 6000 }).catch(async () => {
      const open = await this.page.evaluate(() =>
        Array.from(document.querySelectorAll('.MuiPopover-root, .MuiMenu-root')).map((popover) =>
          ((popover as HTMLElement).innerText || '').replace(/\s+/g, ' ').trim()
        )
      );
      throw new Error(`Search By option "${field}" not found. Open popovers: ${JSON.stringify(open)}`);
    });
    const since = settle ? this.listMark() : null;
    await option.click();
    await this.dismissAnyMenu();
    if (settle) await this.waitForListSettle(12000, since);
  }

  async getSelectedSearchField(): Promise<string> {
    return ((await this.searchFieldButton().innerText().catch(() => '')) || '').trim();
  }

  /** The search input's placeholder, e.g. "Search for Email". */
  async searchPlaceholder(): Promise<string> {
    return (await this.searchBox().getAttribute('placeholder')) || '';
  }

  async getSearchText(): Promise<string> {
    return await this.searchBox().inputValue().catch(() => '');
  }

  /** Replaces the search text and waits for the grid to settle. */
  async setSearchText(value: string): Promise<void> {
    await this.searchBox().waitFor({ state: 'visible', timeout: 10000 });
    // Re-typing the identical term fires no request, so there is nothing to arm
    // a response waiter on — settle against the DOM instead of timing out.
    if ((await this.searchBox().inputValue().catch(() => null)) === String(value)) {
      await this.waitForListSettle();
      return;
    }
    const since = this.listMark();
    await this.searchBox().fill(String(value));
    await this.waitForListSettle(12000, since);
  }

  /**
   * Selects a field, then searches under it — ONE awaited round-trip, not two.
   * The field switch refetches under the stale term, but that result is about
   * to be replaced, so only the typed term's response is waited for.
   */
  async searchInField(field: UserSearchField, value: string): Promise<void> {
    await this.selectSearchField(field, { settle: false });
    await this.setSearchText(value);
  }

  async clearSearch(): Promise<void> {
    await this.setSearchText('');
  }

  /** Longest whitespace-free token of a value — a distinctive partial term. */
  static searchToken(value: string): string {
    const tokens = String(value ?? '').split(/\s+/).filter(Boolean);
    return tokens.length ? [...tokens].sort((a, b) => b.length - a.length)[0] : '';
  }

  /**
   * A user from the current (unfiltered) tab whose `field` value is non-empty.
   *
   * Scans the FULL list via collectAllRowsSettled() rather than the ~9 rows
   * mounted without scrolling — a page-only read intermittently misses a
   * populated value that simply sits further down the list, which reads as a
   * missing-data failure when the app is entirely correct.
   */
  async pickReferenceUser(field: UserSearchField): Promise<UserRow | null> {
    const key = this.fieldKey(field);
    const rows = await this.collectAllRowsSettled();
    return rows.find((row) => (row[key] || '').trim() && row[key] !== '-') ?? rows[0] ?? null;
  }

  // ---- Search verifications -------------------------------------------------

  /** Asserts the reference user's row is in the results. */
  async verifyUserInResults(userId: string): Promise<void> {
    const present = await this.isUserPresent(userId);
    console.log(`[Verify] Search results — Expected user ID: "${userId}" present Actual: "${present}"`);
    if (!present) throw new Error(`Expected user ID "${userId}" to be in the search results`);
  }

  /**
   * Asserts every listed user's `field` value contains `term`, i.e. the search
   * stayed scoped to the chosen field. Scans the whole list, not just the
   * mounted rows, so a non-matching row further down cannot slip through.
   */
  async verifyEveryRowMatches(field: UserSearchField, term: string): Promise<void> {
    const key = this.fieldKey(field);
    const rows = await this.collectAllRowsSettled();
    const needle = term.trim().toLowerCase();
    const values = rows.map((row) => row[key] ?? '');
    const mismatched = values.filter((value) => !value.toLowerCase().includes(needle));
    console.log(`[Verify] Rows matching "${field}" search "${term}" — Expected: every row contains it Actual: "${values.join(' | ')}"`);
    if (rows.length === 0) throw new Error(`No rows listed after searching "${field}" for "${term}"`);
    if (mismatched.length > 0) {
      throw new Error(`Row(s) whose "${field}" value does not contain "${term}" are listed: ${mismatched.join(', ')}`);
    }
  }

  /** Asserts the total counter agrees with the number of rows actually listed. */
  async verifyTotalMatchesListedUsers(): Promise<void> {
    const total = await this.getTotalCount();
    const rows = await this.collectAllRowsSettled();
    console.log(`[Verify] Total user count vs listed rows — Expected: "${total}" Actual: "${rows.length}"`);
    if (total !== rows.length) {
      throw new Error(`Total user count (${total}) does not equal the number of listed users (${rows.length})`);
    }
  }

  /**
   * Walks every Search By field and asserts the selection re-labels both the
   * trigger and the search box. Done as one loop in the page object rather than
   * one scenario per field — the seven cases are identical apart from the label.
   */
  async verifySearchFieldsRelabelSearchBox(): Promise<void> {
    for (const field of UsersPage.SEARCH_FIELDS) {
      await this.selectSearchField(field);
      const selected = await this.getSelectedSearchField();
      const placeholder = await this.searchPlaceholder();
      console.log(`[Verify] Search By "${field}" — Expected selected: "${field}" Actual: "${selected}"; Expected placeholder: "Search for ${field}" Actual: "${placeholder}"`);
      if (selected !== field) {
        throw new Error(`Selecting "${field}" left the Search By control reading "${selected}"`);
      }
      if (placeholder !== `Search for ${field}`) {
        throw new Error(`Selecting "${field}" left the search box placeholder reading "${placeholder}"`);
      }
    }
  }

  // ===========================================================================
  // Sort By — four server-side options
  //
  // Selecting one AUTO-CLOSES the menu (unlike Search By, which leaves a
  // backdrop) and triggers a server-side re-sort of the WHOLE list, so ordering
  // is asserted across every page, not just the first visible one. The app
  // default on this account is "Onboarding Date: Newest to Oldest", and the
  // selection survives a full page load — hence resetSort().
  // ===========================================================================

  static readonly SORT_OPTIONS: UserSortOption[] = [
    'ID: Asc',
    'ID: Desc',
    'Onboarding Date: Oldest to Newest',
    'Onboarding Date: Newest to Oldest',
  ];

  static readonly DEFAULT_SORT: UserSortOption = 'Onboarding Date: Newest to Oldest';

  /**
   * The Sort By menu, scoped to the popover holding RADIO options. The filter
   * panel uses checkboxes and the Search By menu is the only other radio menu,
   * and it is never open at the same time — without the predicate an unmounting
   * filter popover can shadow this one.
   */
  private sortMenu(): Locator {
    return this.page
      .locator('.MuiPopover-root:has(input[type="radio"]), .MuiMenu-root:has(input[type="radio"])')
      .last();
  }

  async openSortMenu(): Promise<void> {
    await this.dismissAnyMenu();
    await this.sortByButton().click();
    await this.sortMenu().waitFor({ state: 'visible', timeout: 8000 });
    await this.page.waitForTimeout(400);
  }

  /** Sort options as [{ label, selected }]; opens the menu and closes it again. */
  async sortOptions(): Promise<Array<{ label: string; selected: boolean }>> {
    await this.openSortMenu();
    const options = await this.page.evaluate(() => {
      // Picked by CONTENT (the last popover holding radios) for the same reason
      // sortMenu() is — an unmounting menu would otherwise answer instead.
      const popover = Array.from(document.querySelectorAll('.MuiPopover-root, .MuiMenu-root'))
        .filter((node) => node.querySelector('input[type="radio"]'))
        .pop();
      if (!popover) return [] as Array<{ label: string; selected: boolean }>;
      return Array.from(popover.querySelectorAll('label'))
        .filter((label) => label.querySelector('input[type="radio"]'))
        .map((label) => ({
          label: (label.textContent || '').trim(),
          selected: (label.querySelector('input') as HTMLInputElement).checked,
        }));
    });
    await this.dismissAnyMenu();
    return options;
  }

  async getSelectedSort(): Promise<string | null> {
    const options = await this.sortOptions();
    return options.find((option) => option.selected)?.label ?? null;
  }

  /**
   * Selects a Sort By option; the menu auto-closes and the list refetches.
   * Matched on the menu's TEXT rather than `label:text-is(...)` — each row is a
   * `<label><input type="radio"><p>ID: Asc</p></label>`, and the exact-text form
   * is brittle against the label's own whitespace.
   */
  async sortBy(label: UserSortOption): Promise<void> {
    await this.openSortMenu();
    const option = this.sortMenu().getByText(label, { exact: true }).first();
    await option.waitFor({ state: 'visible', timeout: 6000 });
    const since = this.listMark();
    await option.click();
    await this.dismissAnyMenu();
    await this.waitForListSettle(15000, since);
  }

  async resetSort(): Promise<void> {
    if ((await this.getSelectedSort()) !== UsersPage.DEFAULT_SORT) {
      await this.sortBy(UsersPage.DEFAULT_SORT);
    }
  }

  /** MM-DD-YYYY (what the grid renders) as epoch ms; NaN when unparseable. */
  private static parseGridDate(value: string): number {
    const match = String(value ?? '').trim().match(/^(\d{2})-(\d{2})-(\d{4})$/);
    if (!match) return Number.NaN;
    return Date.UTC(Number(match[3]), Number(match[1]) - 1, Number(match[2]));
  }

  /** The ordered onboarding dates from the first `maxPages` pages (a sample - see collectSortedIds). */
  async collectSortedOnboardingDates(maxPages = 2): Promise<string[]> {
    return (await this.collectAllRows(maxPages)).map((row) => row.created_at ?? '');
  }

  /**
   * Asserts the list is ordered as `option` says it should be, measured on
   * the FIRST TWO pages (boundary included) - a server-side sort that orders
   * those is ordering the whole list, and the old every-page harvest grew
   * with the live list on every run.
   */
  async verifyUsersOrderedBy(option: UserSortOption): Promise<void> {
    if (option.startsWith('ID:')) {
      const ids = (await this.collectSortedIds()).map(Number);
      if (ids.length === 0) throw new Error(`No users listed to verify the "${option}" order`);
      console.log(`[Verify] User ID sort (${option}) — Actual: "${ids.join(', ')}"`);
      const ascending = option === 'ID: Asc';
      for (let i = 1; i < ids.length; i += 1) {
        const outOfOrder = ascending ? ids[i] < ids[i - 1] : ids[i] > ids[i - 1];
        if (outOfOrder) {
          throw new Error(`Users are not sorted by "${option}" — ${ids[i - 1]} appears before ${ids[i]}`);
        }
      }
      return;
    }

    const dates = await this.collectSortedOnboardingDates();
    if (dates.length === 0) throw new Error(`No users listed to verify the "${option}" order`);
    console.log(`[Verify] Onboarding Date sort (${option}) — Actual: "${dates.join(', ')}"`);
    const oldestFirst = option === 'Onboarding Date: Oldest to Newest';
    const stamps = dates.map((date) => UsersPage.parseGridDate(date));
    for (let i = 1; i < stamps.length; i += 1) {
      // Skip unparseable/blank cells rather than failing on them — an empty
      // Onboarding Date is a data gap, not a sort defect.
      if (Number.isNaN(stamps[i]) || Number.isNaN(stamps[i - 1])) continue;
      const outOfOrder = oldestFirst ? stamps[i] < stamps[i - 1] : stamps[i] > stamps[i - 1];
      if (outOfOrder) {
        throw new Error(`Users are not sorted by "${option}" — "${dates[i - 1]}" appears before "${dates[i]}"`);
      }
    }
  }

  // ===========================================================================
  // Filters — Roles + Associated Clinic
  //
  // One MUI menu popover holding two horizontal tabs, "Roles" (selected on
  // open) and "Associated Clinic". Switching tab UNMOUNTS the other tab's
  // option list, so the visible checkboxes are always the active dimension's.
  //
  // Combining — and DIFFERENT from the Clinics screen, where City + State is a
  // union:
  //   - WITHIN one dimension the values OR together
  //   - ACROSS the two dimensions they AND together
  //   - "ALL CLINICS" IS A SCOPE, NOT A CLINIC, AND IT MATCHES EVERY NAMED
  //     CLINIC FILTER. This RETRACTS what this comment said until 2026-09-03
  //     ("the clinic match is STRICT: a user whose Associated Clinics cell
  //     reads 'All Clinics' is NOT returned by a named-clinic filter") - that
  //     was measured on a tab that happened to hold no such user, and the
  //     opposite is what the app does. Measured: filtering by "NXTSTIM"
  //     returned users 10829, 10544, 10122, 10121, every one of them reading
  //     "All Clinics", deterministically across two attempts. 10829 is this
  //     suite's own Nurse account, whose role payload carries
  //     `clinicAccessScope: "all"` - and the cell is rendered VERBATIM from the
  //     server (`valueGetter: r => r.associatedClinic`; the string "All
  //     Clinics" appears nowhere in the client bundle as a cell value), so the
  //     server is what decides both the label and the match. A user with
  //     access to every clinic IS associated with NXTSTIM, so including them is
  //     correct and the old expectation was the defect. See
  //     rowSatisfiesFilterValue() for where this is honoured, and note
  //     gridFilterValues() already excluded "All Clinics" from candidate filter
  //     VALUES, which was the same knowledge applied one step earlier.
  //
  // Option lists are GLOBAL — identical on every status sub-tab — so a value can
  // exist as an option and still match zero rows on the current tab, which is
  // what findEmptyFilterValue() exploits. Applied filters persist SERVER-SIDE
  // per admin account, hence resetListState().
  // ===========================================================================

  static readonly FILTER_TABS: UserFilterDimension[] = ['Roles', 'Associated Clinic'];

  /**
   * The filter panel, scoped to the popover paper that actually holds the
   * Roles / Associated Clinic TABS.
   *
   * The tab predicate is load-bearing, not defensive: Sort By and Search By
   * render into `.MuiPopover-paper.MuiMenu-paper` too, so a bare `.first()`
   * could resolve to one of those — including one still unmounting behind its
   * Grow transition, whose children are display:none. That is exactly how
   * "open the Roles filter" comes back with ZERO options. `.last()` then
   * prefers the most recently mounted panel over a leftover.
   */
  private filterPopover(): Locator {
    return this.page.locator('.MuiPopover-paper.MuiMenu-paper:has([role="tab"])').last();
  }

  async openFilters(): Promise<void> {
    if (await UsersPage.isVisible(this.filterPopover())) return;
    await this.dismissAnyMenu();
    await this.filtersButton().click();
    await this.filterPopover().waitFor({ state: 'visible', timeout: 8000 });
    // The Roles tab's option list can hold 200+ checkboxes (every custom/QA
    // role in this environment), and rendering that many right after a heavy
    // action (a full-list CSV export, a multi-page sort harvest) can outlast a
    // fixed sleep — confirmed live: listedFilterOptions() read back ZERO
    // checkboxes once, purely because the panel hadn't finished mounting them
    // yet. Wait for the first option to actually attach instead of a flat delay.
    await this.filterPopover()
      .locator('input[type="checkbox"]')
      .first()
      .waitFor({ state: 'attached', timeout: 8000 })
      .catch(() => {});
    await this.page.waitForTimeout(300);
  }

  async closeFilters(): Promise<void> {
    if (await UsersPage.isVisible(this.filterPopover())) {
      await this.page.keyboard.press('Escape');
      await this.filterPopover().waitFor({ state: 'hidden', timeout: 4000 }).catch(() => {});
      await this.page.waitForTimeout(200);
    }
  }

  async filterTabNames(): Promise<string[]> {
    await this.openFilters();
    return await this.filterPopover().evaluate((panel: Element) =>
      Array.from(panel.querySelectorAll('[role="tab"]')).map((tab) => (tab.textContent || '').trim())
    );
  }

  /**
   * Switches the filter popover between its two tabs. Skips the click when the
   * tab is already selected — Roles is selected on open, and re-clicking a
   * freshly mounted tab can catch it mid-transition.
   */
  async openFilterTab(dimension: UserFilterDimension): Promise<void> {
    await this.openFilters();
    const tab = this.filterPopover().getByRole('tab', { name: new RegExp(escapeRe(dimension), 'i') }).first();
    await tab.waitFor({ state: 'visible', timeout: 6000 });
    if ((await tab.getAttribute('aria-selected')) !== 'true') {
      await tab.click();
      // Same rendering-lag concern as openFilters() above, on the OTHER tab's
      // option list this time.
      await this.filterPopover()
        .locator('input[type="checkbox"]')
        .first()
        .waitFor({ state: 'attached', timeout: 8000 })
        .catch(() => {});
      await this.page.waitForTimeout(500);
    }
  }

  /**
   * Option names currently LISTED for the active dimension ("Select All"
   * excluded). Visibility filtering matters after an in-panel search: the
   * non-matching labels are dropped from the DOM, but the Select All row
   * survives and would otherwise read as an option.
   */
  async listedFilterOptions(): Promise<string[]> {
    return await this.filterPopover().evaluate((panel: Element) =>
      Array.from(panel.querySelectorAll('input[type="checkbox"]'))
        .filter((checkbox) => (checkbox as HTMLElement).offsetParent !== null)
        .map((checkbox) =>
          ((checkbox.closest('label') || checkbox.parentElement)?.textContent || '').replace(/\s+/g, ' ').trim()
        )
        .filter((text) => text && !/^select all$/i.test(text))
    );
  }

  async filterOptions(dimension: UserFilterDimension): Promise<string[]> {
    await this.openFilterTab(dimension);
    return await this.listedFilterOptions();
  }

  async searchFilterOptions(term: string): Promise<void> {
    const box = this.filterPopover().locator('input[placeholder^="Search"]').first();
    await box.waitFor({ state: 'visible', timeout: 6000 });
    await box.fill(String(term));
    await this.page.waitForTimeout(700);
  }

  async isNoSearchResultsVisible(): Promise<boolean> {
    return await UsersPage.isVisible(
      this.filterPopover().locator(':text-matches("No search results found", "i")').first()
    );
  }

  /**
   * Ticks one option by its EXACT label. The index is resolved in the page and
   * clicked by position rather than matched with a Playwright text locator: the
   * clinic list holds case-variant duplicates ("QAClinic" and "QAclinic") and
   * Playwright's `hasText` regex form is case-insensitive, so a name-based
   * locator can tick the wrong box. No-op when already ticked.
   */
  async checkFilterOption(name: string): Promise<void> {
    const boxes = this.filterPopover().locator('input[type="checkbox"]:visible');
    const index = await this.filterPopover().evaluate(
      (panel: Element, wanted: string) =>
        Array.from(panel.querySelectorAll('input[type="checkbox"]'))
          .filter((checkbox) => (checkbox as HTMLElement).offsetParent !== null)
          .map((checkbox) =>
            ((checkbox.closest('label') || checkbox.parentElement)?.textContent || '').replace(/\s+/g, ' ').trim()
          )
          .indexOf(wanted),
      name
    );
    if (index < 0) {
      throw new Error(
        `Filter option "${name}" is not listed — the panel offers: ${(await this.listedFilterOptions()).join(' | ')}`
      );
    }
    const box = boxes.nth(index);
    if (!(await box.isChecked().catch(() => false))) {
      await box.click({ force: true });
      await this.page.waitForTimeout(250);
    }
  }

  async submitFilters(): Promise<void> {
    const since = this.listMark();
    await this.filterPopover().getByRole('button', { name: /^Apply$/i }).click();
    await this.filterPopover().waitFor({ state: 'hidden', timeout: 6000 }).catch(() => {});
    await this.waitForListSettle(15000, since);
  }

  /**
   * Clears everything, then ticks values across BOTH dimensions and Applies
   * ONCE — the only way to exercise the cross-dimension AND, since a second
   * Apply from a re-opened panel would just add to the first selection.
   * Omitted or empty dimensions are skipped.
   */
  async applyFilterValues(selection: Partial<Record<UserFilterDimension, string | string[]>>): Promise<void> {
    await this.clearAllFilters();
    await this.openFilters();
    for (const dimension of UsersPage.FILTER_TABS) {
      const values = ([] as string[]).concat(selection[dimension] ?? []).filter(Boolean);
      if (!values.length) continue;
      await this.openFilterTab(dimension);
      for (const value of values) {
        await this.searchFilterOptions(value).catch(() => {});
        await this.checkFilterOption(value);
      }
    }
    await this.submitFilters();
  }

  /** Clear -> tick one dimension's values -> Apply. */
  async applyFilter(dimension: UserFilterDimension, values: string | string[]): Promise<void> {
    await this.applyFilterValues({ [dimension]: values });
  }

  /** Drops every applied filter via the toolbar's "Clear All" (a no-op if absent). */
  async clearAllFilters(): Promise<boolean> {
    await this.closeFilters();
    if (!(await UsersPage.isVisible(this.clearAllButton()))) return false;
    const since = this.listMark();
    await this.clearAllButton().click();
    await this.waitForListSettle(15000, since);
    return true;
  }

  async hasClearAll(): Promise<boolean> {
    return await UsersPage.isVisible(this.clearAllButton());
  }

  /**
   * The badge the toolbar renders next to "Filters" once values are applied —
   * the NUMBER OF SELECTED VALUES across both dimensions (2 for one role plus
   * one clinic). null when no filter is applied and the badge is absent.
   */
  async appliedFilterBadge(): Promise<number | null> {
    return await this.page.evaluate(() => {
      const button = Array.from(document.querySelectorAll('button')).find(
        (candidate) => (candidate.textContent || '').trim() === 'Filters'
      );
      if (!button) return null;
      // The badge sits alongside the button, not inside it.
      const scope = (button.parentElement || button) as HTMLElement;
      const match = (scope.innerText || '').match(/Filters\s*\n?\s*(\d+)/);
      return match ? Number(match[1]) : null;
    });
  }

  // ---- Data-driven filter-value discovery -----------------------------------

  /**
   * Distinct values a dimension actually holds across the WHOLE current list.
   *
   * Both cells are comma-joined lists, so they are split into tokens. The "-"
   * placeholder and the catch-all "All Clinics" pseudo-value are dropped:
   * neither is a filterable option, and a named-clinic filter deliberately
   * excludes All Clinics rows.
   */
  async gridFilterValues(dimension: UserFilterDimension): Promise<string[]> {
    const key = FILTER_FIELD_KEY[dimension];
    const rows = await this.collectAllRowsSettled();
    const values: string[] = [];
    for (const row of rows) {
      String(row[key] || '')
        .split(/\s*,\s*|\n/)
        .map((value) => value.trim())
        .filter((value) => value && value !== '-' && !/^all clinics$/i.test(value))
        .forEach((value) => {
          if (!values.includes(value)) values.push(value);
        });
    }
    return values;
  }

  /**
   * Whether one cell value legitimately satisfies a filter for `value`.
   *
   * Exact token match, PLUS the all-clinics scope: an Associated Clinic cell
   * reading exactly "All Clinics" satisfies a filter for ANY named clinic,
   * because that is the server's own label for a user whose role has access to
   * every clinic (see this section's header for the measurement). Roles get no
   * such allowance - there is no "all roles" scope.
   *
   * DELIBERATELY NOT FOLDED INTO rowsHolding(). That one PREDICTS which rows a
   * filter will return, and three callers depend on its strictness:
   * findDisjointFilterPair() needs two values no single user holds together,
   * and findIntersectingRoleAndClinic()/findUnionPair() need real
   * per-value membership. Loosening it would make every pair of clinics
   * overlap through the all-clinics users and quietly break that arithmetic.
   * The split matches verifyFilteredIds()'s own stated design: it TOLERATES
   * extra ids and leans on this check to prove the extras are legitimate
   * matches rather than a broken filter - so this is precisely the place that
   * has to know what "legitimate" means.
   */
  private static rowSatisfiesFilterValue(cell: string, dimension: UserFilterDimension, value: string): boolean {
    const tokens = String(cell || '')
      .split(/\s*,\s*|\n/)
      .map((token) => token.trim());
    if (tokens.includes(value)) return true;
    return dimension === 'Associated Clinic' && tokens.some((token) => /^all clinics$/i.test(token));
  }

  /** Rows whose `dimension` cell names `value` (exact token match). */
  static rowsHolding(rows: UserRow[], dimension: UserFilterDimension, value: string): UserRow[] {
    const key = FILTER_FIELD_KEY[dimension];
    return rows.filter((row) =>
      String(row[key] || '')
        .split(/\s*,\s*|\n/)
        .map((token) => token.trim())
        .includes(value)
    );
  }

  /**
   * A value that is BOTH offered as an option and present in the current tab's
   * grid, so filtering on it is guaranteed to return rows. Returns the value
   * plus the ids the filter must come back with.
   */
  async findPopulatedFilterValue(
    dimension: UserFilterDimension
  ): Promise<{ value: string; expectedIds: string[] } | null> {
    await this.clearAllFilters();
    const rows = await this.collectAllRowsSettled();
    if (!rows.length) {
      // Named explicitly: a bare null here reads as "no such value exists" when
      // the real cause is an empty sub-tab or list state that survived the reset.
      throw new Error(
        `Cannot pick a ${dimension} value — the "${await this.getSelectedTab()}" sub-tab lists no users ` +
          `(total counter: ${await this.getTotalCount()}, empty state: "${await this.emptyStateText()}")`
      );
    }
    const options = new Set(await this.filterOptions(dimension));
    await this.closeFilters();
    for (const value of await this.gridFilterValues(dimension)) {
      if (!options.has(value)) continue; // e.g. a clinic renamed since the option list loaded
      const holders = UsersPage.rowsHolding(rows, dimension, value);
      if (holders.length) return { value, expectedIds: holders.map((row) => row.id) };
    }
    return null;
  }

  /**
   * Two values of the SAME dimension that no single user holds together, so the
   * OR they combine into has zero overlap and count(A u B) === count(A) +
   * count(B) exactly. Merely picking two different values is not enough — a
   * user holding both would be counted once by the union and twice by the sum.
   */
  async findDisjointFilterPair(
    dimension: UserFilterDimension
  ): Promise<{ first: string; second: string; firstIds: string[]; secondIds: string[] } | null> {
    await this.clearAllFilters();
    const rows = await this.collectAllRowsSettled();
    const present = (await this.gridFilterValues(dimension)).filter(
      (value) => UsersPage.rowsHolding(rows, dimension, value).length
    );
    const options = new Set(await this.filterOptions(dimension));
    await this.closeFilters();
    const usable = present.filter((value) => options.has(value));
    for (let i = 0; i < usable.length; i += 1) {
      for (let j = i + 1; j < usable.length; j += 1) {
        const first = UsersPage.rowsHolding(rows, dimension, usable[i]).map((row) => row.id);
        const second = UsersPage.rowsHolding(rows, dimension, usable[j]).map((row) => row.id);
        if (!first.some((id) => second.includes(id))) {
          return { first: usable[i], second: usable[j], firstIds: first, secondIds: second };
        }
      }
    }
    return null;
  }

  /**
   * A Role + Associated Clinic pair that at least one user on the current tab
   * holds BOTH of — the input to the cross-dimension AND check.
   */
  async findIntersectingRoleAndClinic(): Promise<{
    role: string;
    clinic: string;
    roleIds: string[];
    clinicIds: string[];
    sharedIds: string[];
  } | null> {
    await this.clearAllFilters();
    const rows = await this.collectAllRowsSettled();
    const roleOptions = new Set(await this.filterOptions('Roles'));
    const clinicOptions = new Set(await this.filterOptions('Associated Clinic'));
    await this.closeFilters();
    for (const clinic of await this.gridFilterValues('Associated Clinic')) {
      if (!clinicOptions.has(clinic)) continue;
      const clinicRows = UsersPage.rowsHolding(rows, 'Associated Clinic', clinic);
      for (const row of clinicRows) {
        for (const role of String(row.roles || '').split(/\s*,\s*|\n/).map((value) => value.trim())) {
          if (!role || !roleOptions.has(role)) continue;
          const roleRows = UsersPage.rowsHolding(rows, 'Roles', role);
          const shared = clinicRows.filter((candidate) => roleRows.includes(candidate)).map((candidate) => candidate.id);
          if (shared.length) {
            return {
              role,
              clinic,
              roleIds: roleRows.map((candidate) => candidate.id),
              clinicIds: clinicRows.map((candidate) => candidate.id),
              sharedIds: shared,
            };
          }
        }
      }
    }
    return null;
  }

  /**
   * A Role + Associated Clinic pair that BOTH match users on the current tab
   * but that no single user holds together — the input to "a combination no
   * user satisfies shows the empty state, not their union".
   *
   * Both halves being individually populated is what makes the check
   * discriminating: if the app ORed the two dimensions instead of ANDing them,
   * the grid would come back with rows rather than the empty state. Returns
   * null when the tab holds no such pair; the caller then falls back to a
   * clinic that matches nobody, which still discriminates (an OR would return
   * the role's users) but is a weaker input.
   */
  async findNonIntersectingRoleAndClinic(): Promise<{ role: string; clinic: string } | null> {
    await this.clearAllFilters();
    const rows = await this.collectAllRowsSettled();
    const roleOptions = new Set(await this.filterOptions('Roles'));
    const clinicOptions = new Set(await this.filterOptions('Associated Clinic'));
    await this.closeFilters();
    const roles = (await this.gridFilterValues('Roles')).filter((role) => roleOptions.has(role));
    const clinics = (await this.gridFilterValues('Associated Clinic')).filter((clinic) => clinicOptions.has(clinic));
    for (const role of roles) {
      const roleRows = UsersPage.rowsHolding(rows, 'Roles', role);
      if (!roleRows.length) continue;
      for (const clinic of clinics) {
        const clinicRows = UsersPage.rowsHolding(rows, 'Associated Clinic', clinic);
        if (!clinicRows.length) continue;
        if (!clinicRows.some((row) => roleRows.includes(row))) return { role, clinic };
      }
    }
    return null;
  }

  /**
   * A globally-offered option that matches NO user on the current sub-tab.
   * Sound because the option lists are the same on every tab while the rows are
   * not — so a tab whose whole list has been harvested cannot hide a match.
   */
  async findEmptyFilterValue(dimension: UserFilterDimension): Promise<string | null> {
    await this.clearAllFilters();
    const present = new Set(await this.gridFilterValues(dimension));
    const options = await this.filterOptions(dimension);
    await this.closeFilters();
    return options.find((option) => !present.has(option)) ?? null;
  }

  // ---- Filter verifications -------------------------------------------------

  /**
   * Asserts every listed user's `dimension` cell names `value` - measured on
   * the first two pages: a server-side filter that holds there holds
   * everywhere, and the ids-match check (verifyFilteredIds) separately proves
   * the filtered SET is right, so this criteria check doesn't need the full
   * walk on top.
   */
  async verifyRowsCarryFilterValue(dimension: UserFilterDimension, value: string): Promise<void> {
    const rows = await this.collectAllRowsSettled(3, 2);
    const key = FILTER_FIELD_KEY[dimension];
    const actual = rows.map((row) => row[key] ?? '');
    const mismatched = rows.filter((row) => !UsersPage.rowSatisfiesFilterValue(String(row[key] || ''), dimension, value));
    console.log(
      `[Verify] Rows filtered by ${dimension} "${value}" — Expected: every row carries it (or, for a clinic, the "All Clinics" scope) Actual: "${actual.join(' | ')}"`
    );
    if (rows.length === 0) throw new Error(`No rows listed after filtering ${dimension} by "${value}"`);
    if (mismatched.length > 0) {
      throw new Error(`Row(s) not carrying ${dimension} "${value}" are listed: ${mismatched.map((row) => row.id).join(', ')}`);
    }
  }

  /** Asserts every listed user's `dimension` cell names AT LEAST ONE of `values` (the within-dimension OR). First-two-pages sample - see verifyRowsCarryFilterValue. */
  async verifyRowsCarryAnyFilterValue(dimension: UserFilterDimension, values: string[]): Promise<void> {
    const rows = await this.collectAllRowsSettled(3, 2);
    const key = FILTER_FIELD_KEY[dimension];
    const mismatched = rows.filter(
      (row) => !values.some((value) => UsersPage.rowSatisfiesFilterValue(String(row[key] || ''), dimension, value))
    );
    console.log(`[Verify] Rows carry one of ${dimension} [${values.join(', ')}] — Expected: 0 mismatched Actual: "${mismatched.length}"`);
    if (rows.length === 0) throw new Error(`No rows listed after filtering ${dimension} by [${values.join(', ')}]`);
    if (mismatched.length) {
      throw new Error(`Row(s) carrying neither ${dimension} value are listed: ${mismatched.map((row) => row.id).join(', ')}`);
    }
  }

  /**
   * Asserts every listed user carries BOTH the filtered Role and the filtered
   * Clinic — the cross-dimension AND. This is the check that actually
   * distinguishes an intersection from a union: a build that ORed the two
   * would list rows holding only one of them. First-two-pages sample - see
   * verifyRowsCarryFilterValue.
   */
  async verifyRowsCarryRoleAndClinic(role: string, clinic: string): Promise<void> {
    const rows = await this.collectAllRowsSettled(3, 2);
    const mismatched = rows.filter(
      (row) =>
        !UsersPage.rowSatisfiesFilterValue(String(row.roles || ''), 'Roles', role) ||
        !UsersPage.rowSatisfiesFilterValue(String(row.associatedClinicsDisplay || ''), 'Associated Clinic', clinic)
    );
    console.log(`[Verify] Rows carry Role "${role}" AND Clinic "${clinic}" — Expected: 0 mismatched Actual: "${mismatched.length}"`);
    if (rows.length === 0) throw new Error(`No rows listed after filtering by Role "${role}" and Clinic "${clinic}"`);
    if (mismatched.length) {
      throw new Error(`Row(s) not carrying both Role "${role}" and Clinic "${clinic}": ${mismatched.map((row) => row.id).join(', ')}`);
    }
  }

  /**
   * Asserts the filtered grid holds exactly the ids the pre-filter harvest
   * predicted.
   *
   * EXTRA ids are logged but not failed on: the suite runs fullyParallel
   * against a shared live app, so a sibling scenario can create a user
   * matching this filter between the harvest and the check. What must hold is
   * that nothing the harvest predicted went MISSING — and the paired
   * "every listed user carries the filtered value" step is what proves the
   * extras are legitimate matches rather than a broken filter.
   *
   * Deliberately NOT a two-page sample, unlike the criteria checks above:
   * `expectedIds` is a full-list prediction, so a truncated read here would
   * report every predicted id that sits past the sample as "missing" - a
   * false failure against a correct filter. The read stays bounded in
   * practice because it walks the FILTERED list, which the filter itself has
   * already narrowed.
   */
  async verifyFilteredIds(expectedIds: string[], label: string): Promise<void> {
    const actualIds = (await this.collectAllRowsSettled()).map((row) => row.id);
    const expected = [...expectedIds].sort();
    const actual = [...actualIds].sort();
    console.log(`[Verify] ${label} — Expected ids: "${expected.join(', ')}" Actual: "${actual.join(', ')}"`);
    const missing = expected.filter((id) => !actual.includes(id));
    const extra = actual.filter((id) => !expected.includes(id));
    if (extra.length) {
      console.log(`[Verify] ${label} — extra ids present (tolerated, a concurrent scenario can add a matching user): "${extra.join(', ')}"`);
    }
    if (missing.length) {
      throw new Error(`${label} is missing user(s) the unfiltered grid held for that value: [${missing.join(', ')}]`);
    }
  }

  // ===========================================================================
  // Export CSV (client-side; mirrors the CURRENT search/filter/sort state)
  //
  // The button builds the CSV in the BROWSER (Blob) and streams a download
  // whose name is the static "NXTSTIM.csv". The header is exactly the grid's
  // nine data columns, and the export covers the WHOLE list, not just the rows
  // on screen. Phone Number and Associated Clinics values carry a leading
  // apostrophe (an Excel text-guard) — stripped by unguard() before comparison.
  // With 0 matching users the button stays enabled and downloads a header-only
  // CSV.
  // ===========================================================================

  static readonly EXPORT_COLUMNS = [
    'User ID',
    'Username',
    'First Name',
    'Last Name',
    'Roles',
    'Email Address',
    'Phone Number',
    'Onboarding Date',
    'Associated Clinics',
  ];

  /**
   * Columns whose CSV value maps 1:1 to the grid cell. "Associated Clinics" is
   * excluded: the grid CLAMPS that cell to one line and only its wrapper's
   * `aria-label` carries the full comma-joined list, so a multi-clinic user
   * legitimately reads shorter in the DOM than in the export. That's a display
   * difference, not a data mismatch.
   */
  static readonly EXPORT_MATCH_COLUMNS = [
    'User ID',
    'Username',
    'First Name',
    'Last Name',
    'Roles',
    'Email Address',
    'Phone Number',
    'Onboarding Date',
  ];

  /** Strips the export's leading Excel text-guard apostrophe. */
  static unguard(value: string): string {
    return String(value ?? '').replace(/^'/, '').trim();
  }

  /**
   * One cell value, comparable across the grid and the CSV. Two rendering
   * differences have to be neutralised before a grid cell and its exported
   * counterpart can be compared:
   *
   * - **whitespace** — HTML collapses a run of spaces to one and drops the
   *   surrounding ones when the cell renders, but the raw stored value (and so the
   *   CSV) keeps them exactly as the record was entered. Confirmed live on user
   *   10740, whose username is stored `"Security  Officer"` with two spaces and can
   *   only ever render as `"Security Officer"` — a grid-vs-CSV comparison cannot
   *   see that difference, so asserting on it fails for a rendering reason rather
   *   than a data one;
   * - **`-`** — the grid's empty-value PLACEHOLDER, not data. The CSV correctly
   *   exports `""` for the same cell. Confirmed live: two export scenarios failed
   *   on `Exported "Phone Number" … is "", grid shows "-"` for a user with no
   *   phone number on record.
   *
   * Applied to BOTH sides so the comparison stays symmetric — a real value of
   * exactly `-` would still match a `-` on the other side.
   */
  static cellValue(value: string | undefined): string {
    const normalised = String(value ?? '').replace(/\s+/g, ' ').trim();
    return normalised === '-' ? '' : normalised;
  }

  /**
   * `cellValue()` for the multi-role "Roles" cell, which additionally sorts
   * the comma-joined role tokens before comparing. A user's roles come back
   * in an ORDER THAT IS NOT STABLE between the CSV export and the grid fetch
   * (confirmed live: the same two-role user compared "Elevated Supervisor,
   * Nurse" against "Nurse, Elevated Supervisor" one run and the reverse pairing
   * the next) — same membership, different order each time. Sorting before
   * comparing keeps the check sensitive to an actually wrong/missing role
   * while ignoring an ordering the app itself does not guarantee.
   */
  static rolesCellValue(value: string | undefined): string {
    return UsersPage.cellValue(value)
      .split(/\s*,\s*/)
      .filter(Boolean)
      .sort()
      .join(', ');
  }

  /** Minimal RFC-4180 parser: quoted fields, embedded commas/CRLF, "" escapes. */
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
    const columns = (table.shift() ?? []).map((column) => column.trim());
    const rows = table.filter((line) => line.some((cell) => cell !== ''));
    const records = rows.map((line) => {
      const record: Record<string, string> = {};
      columns.forEach((column, index) => {
        record[column] = line[index] !== undefined ? UsersPage.unguard(line[index]) : '';
      });
      return record;
    });
    return { columns, rows, records };
  }

  /** Clicks Export CSV, waits for the download, reads and parses the saved file. */
  async exportCsvAndRead(): Promise<CsvExport> {
    await this.dismissAnyMenu();
    const [download] = await Promise.all([
      this.page.waitForEvent('download', { timeout: 25000 }),
      this.exportCsvButton().click(),
    ]);
    const filename = download.suggestedFilename();
    const filePath = await download.path();
    const raw = filePath ? fs.readFileSync(filePath, 'utf8') : '';
    const { columns, rows, records } = UsersPage.parseCsv(raw);
    return { filename, filePath, raw, columns, rows, records };
  }

  async verifyExportColumns(csvColumns: string[]): Promise<void> {
    const missing = UsersPage.EXPORT_COLUMNS.filter((column) => !csvColumns.includes(column));
    console.log(`[Verify] CSV columns — Expected: "${UsersPage.EXPORT_COLUMNS.join(', ')}" Actual: "${csvColumns.join(', ')}"`);
    if (missing.length) throw new Error(`CSV is missing column(s): ${missing.join(', ')}`);
  }

  async verifyExportColumnsMatchGrid(csvColumns: string[]): Promise<void> {
    const gridHeaders = await this.dataColumnHeaders();
    // The grid captions the email column "Email Address" and the clinics column
    // "Associated Clinics", same as the CSV — so this is a straight comparison
    // with no per-column exceptions, unlike the Clinics export.
    const missing = gridHeaders.filter((header) => !csvColumns.includes(header));
    console.log(`[Verify] CSV columns vs grid — Expected to include: "${gridHeaders.join(', ')}" Actual: "${csvColumns.join(', ')}"`);
    if (missing.length) throw new Error(`CSV is missing grid column(s): ${missing.join(', ')}`);
  }

  /** Asserts the CSV holds exactly the users the grid is currently showing. */
  async verifyExportHoldsGridUsers(records: Record<string, string>[]): Promise<void> {
    const gridIds = (await this.collectAllRowsSettled()).map((row) => row.id);
    const csvIds = records.map((record) => record['User ID']);
    const missing = gridIds.filter((id) => !csvIds.includes(id));
    const extra = csvIds.filter((id) => !gridIds.includes(id));
    console.log(`[Verify] Exported users vs grid — Grid ids: "${gridIds.join(', ')}" CSV ids: "${csvIds.join(', ')}"`);
    if (missing.length || extra.length) {
      throw new Error(`CSV does not hold exactly the displayed users — missing: [${missing.join(', ')}], unexpected: [${extra.join(', ')}]`);
    }
  }

  /** Asserts each exported record's EXPORT_MATCH_COLUMNS equal the grid row with the same User ID. */
  async verifyExportRecordsMatchGrid(records: Record<string, string>[]): Promise<void> {
    const gridRows = await this.collectAllRowsSettled();
    const gridById = new Map(gridRows.map((row) => [row.id, row]));
    console.log(`[Verify] Exported records vs grid rows — Exported ids: "${records.map((record) => record['User ID']).join(', ')}" Grid ids: "${gridRows.map((row) => row.id).join(', ')}"`);
    for (const record of records) {
      const gridRow = gridById.get(record['User ID']);
      if (!gridRow) {
        throw new Error(`Exported user ID "${record['User ID']}" is not present in the currently displayed grid`);
      }
      for (const column of UsersPage.EXPORT_MATCH_COLUMNS) {
        // Normalise both sides through the same funnel — see cellValue(): the
        // difference is in how the grid RENDERS an empty/padded value, not in the
        // data. "Roles" additionally needs its tokens sorted — see rolesCellValue().
        const normalise = column === 'Roles' ? UsersPage.rolesCellValue : UsersPage.cellValue;
        const exported = normalise(record[column]);
        const displayed = normalise(gridRow[EXPORT_FIELD_KEY[column]]);
        if (exported !== displayed) {
          throw new Error(
            `Exported "${column}" for user ${record['User ID']} is "${record[column]}", grid shows "${displayed}"`
          );
        }
      }
    }
  }

  /** Asserts every exported record's `dimension` cell names `value`. */
  async verifyExportRecordsCarry(records: Record<string, string>[], dimension: UserFilterDimension, value: string): Promise<void> {
    const column = dimension === 'Roles' ? 'Roles' : 'Associated Clinics';
    // The CSV mirrors the grid, so it carries the same "All Clinics" scope rows
    // a named-clinic filter legitimately returns - see rowSatisfiesFilterValue.
    const mismatched = records.filter((record) => !UsersPage.rowSatisfiesFilterValue(String(record[column] || ''), dimension, value));
    console.log(`[Verify] Exported records carry ${dimension} "${value}" — Expected: 0 mismatched Actual: "${mismatched.length}"`);
    if (records.length === 0) throw new Error(`No records exported to check against ${dimension} "${value}"`);
    if (mismatched.length) {
      throw new Error(`Exported record(s) not carrying ${dimension} "${value}": ${mismatched.map((record) => record['User ID']).join(', ')}`);
    }
  }

  /** Asserts the CSV's User ID column is in ascending order. */
  async verifyExportIdsAscending(records: Record<string, string>[]): Promise<void> {
    const ids = records.map((record) => Number(record['User ID']));
    console.log(`[Verify] Exported User ID order — Expected: ascending Actual: "${ids.join(', ')}"`);
    for (let i = 1; i < ids.length; i += 1) {
      if (ids[i] < ids[i - 1]) {
        throw new Error(`Exported User IDs are not ascending — ${ids[i - 1]} appears before ${ids[i]}`);
      }
    }
  }

  /** Asserts the CSV rows are in the same order as the grid's rows. */
  async verifyExportOrderMatchesGrid(records: Record<string, string>[]): Promise<void> {
    const gridIds = (await this.collectAllRowsSettled()).map((row) => row.id);
    const csvIds = records.map((record) => record['User ID']);
    console.log(`[Verify] Exported row order — Expected: "${gridIds.join(', ')}" Actual: "${csvIds.join(', ')}"`);
    if (gridIds.join(',') !== csvIds.join(',')) {
      throw new Error('The exported rows are not in the same order as the grid rows');
    }
  }

  // ===========================================================================
  // Add New User wizard
  //
  // Adaptive: clinic-scoped roles (Nurse, Regular / Elevated Supervisor) get a
  // 3rd "Permissions" step; every other role is a 2-step flow. The header text
  // "Step N/M" is the authoritative step counter, and a COMPLETED step drops
  // its ordinal digit from the left-hand indicator (the app swaps it for a
  // check icon) — that is how completion is detected.
  //
  // Step 3 is NOT uniform: Nurse exposes a single-select `Clinic*` autocomplete
  // only, while Supervisor exposes a multi-select `Clinics*` popover PLUS an
  // `Allow Program Creation*` combobox (Yes / No). selectClinics() detects
  // which control is mounted rather than assuming.
  // ===========================================================================

  private dialog(): Locator {
    return this.page.getByRole('dialog').first();
  }

  async isDialogOpen(): Promise<boolean> {
    return await UsersPage.isVisible(this.dialog());
  }

  /**
   * Opens the wizard from wherever the previous block left the app.
   *
   * Self-healing on purpose: a merged scenario re-enters this helper while the
   * wizard — or one of its portal popovers — is STILL open, and the page-level
   * "Add New User" button then sits behind the dialog backdrop, so a plain
   * click would simply time out.
   */
  async openAddUser(): Promise<void> {
    await this.closeAnyPopover();
    if (await this.isDialogOpen()) {
      await this.closeDialog().catch(async () => {
        await this.page.keyboard.press('Escape');
        await this.dialog().waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
      });
    }
    await this.dismissAnyMenu();
    await this.addNewUserButton().click();
    await this.dialog().waitFor({ state: 'visible', timeout: 10000 });
    // Step 1 has painted once its role field is on screen — no blanket sleep.
    await this.dialog()
      .getByText(/Select A Role/i)
      .first()
      .waitFor({ state: 'visible', timeout: 10000 })
      .catch(() => this.page.waitForTimeout(800));
  }

  async closeDialog(): Promise<void> {
    await this.dialog().locator('.close-btn').first().click();
    await this.dialog().waitFor({ state: 'hidden', timeout: 10000 });
  }

  /**
   * Tears the whole Add New User modal stack down — portal popover first, then
   * the dialog — so the rest of the app is clickable again.
   *
   * For a step that LEAVES the Users screen while the wizard is still up. The
   * Role dropdown is a portal with its own invisible MUI backdrop, and confirmed
   * live, that backdrop survives the Create A Role drawer being cancelled and
   * then swallows every click on the left nav: Playwright reports the Roles link
   * as "visible, enabled and stable" and still times out for 30s on
   * `<div class="MuiBackdrop-root MuiBackdrop-invisible"> … intercepts pointer
   * events`. Escape-first rather than closeDialog() alone, because the dialog's
   * own X sits under that same backdrop.
   */
  async closeWizardStack(): Promise<void> {
    await this.closeAnyPopover();
    await this.dismissAnyMenu();
    if (await this.isDialogOpen()) {
      await this.closeDialog().catch(async () => {
        await this.page.keyboard.press('Escape');
        await this.dialog().waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
      });
    }
    await this.dismissAnyMenu();
  }

  /** Clicks the modal backdrop (outside the dialog) without touching the X. */
  async clickBackdrop(): Promise<void> {
    const backdrop = this.page.locator('.MuiDialog-root .MuiBackdrop-root, .MuiModal-backdrop').first();
    if (await UsersPage.isVisible(backdrop)) {
      await backdrop.click({ position: { x: 5, y: 5 }, force: true });
    } else {
      await this.page.mouse.click(5, 5);
    }
    await this.page.waitForTimeout(1200);
  }

  async dialogText(): Promise<string> {
    return ((await this.dialog().innerText()) || '').trim();
  }

  /** The wizard header's authoritative counter, e.g. { current: 2, total: 3 }. */
  async stepCounter(): Promise<{ current: number; total: number } | null> {
    const match = (await this.dialogText()).match(/Step\s+(\d+)\s*\/\s*(\d+)/i);
    return match ? { current: Number(match[1]), total: Number(match[2]) } : null;
  }

  /**
   * The wizard's state read straight off the DOM, for use while something else
   * is layered on top of it.
   *
   * Needed because MUI marks background content `aria-hidden` whenever a modal
   * opens over it — the "Create A Role" drawer and the role popover portal both
   * do this. An aria-hidden element is not in the accessibility tree, so
   * getByRole('dialog') stops matching the wizard and isDialogOpen() /
   * stepCounter() report it as gone (or hang for their full timeout) even
   * though it is still mounted and painted underneath.
   */
  async wizardSnapshot(): Promise<{
    mounted: boolean;
    painted: boolean;
    obscured: boolean;
    counter: { current: number; total: number } | null;
    steps: string[];
  }> {
    return await this.page.evaluate(() => {
      const dialog = document.querySelector('[role="dialog"], .MuiDialog-paper');
      if (!dialog) return { mounted: false, painted: false, obscured: false, counter: null, steps: [] };
      const rect = dialog.getBoundingClientRect();
      const text = (dialog as HTMLElement).innerText || '';
      const match = text.match(/Step\s+(\d+)\s*\/\s*(\d+)/i);
      return {
        mounted: true,
        painted: rect.width > 0 && rect.height > 0,
        // true while a drawer/popover portal is layered over the wizard
        obscured: !!dialog.closest('[aria-hidden="true"]'),
        counter: match ? { current: Number(match[1]), total: Number(match[2]) } : null,
        steps: ['Role Selection', 'Basic Details', 'Permissions'].filter((name) => text.includes(name)),
      };
    });
  }

  /**
   * Left-hand step indicator as [{ name, index, completed }]. A step that has
   * been completed no longer renders its ordinal digit, which is what
   * `completed` keys off.
   */
  async stepStates(): Promise<Array<{ name: string; index: number; completed: boolean }>> {
    return await this.page.evaluate(() => {
      const dialog = document.querySelector('[role="dialog"]');
      if (!dialog) return [] as Array<{ name: string; index: number; completed: boolean }>;
      const text = (dialog as HTMLElement).innerText;
      const names = ['Role Selection', 'Basic Details', 'Permissions'];
      return names
        .filter((name) => text.includes(name))
        .map((name, index) => ({
          name,
          index: index + 1,
          // "<digit>\n<Step Name>" only survives while the step is pending/current.
          completed: !new RegExp(`(^|\\n)\\s*\\d+\\s*\\n\\s*${name}`).test(text),
        }));
    });
  }

  async indicatorStepNames(): Promise<string[]> {
    return (await this.stepStates()).map((state) => state.name);
  }

  /**
   * Per-step VISUAL state of the left-hand indicator, for the "completed =
   * check/green, current = highlighted, upcoming = greyed out" rule.
   * `completed`/`current` come from the authoritative sources (missing ordinal
   * digit + the "Step N/M" header); the style fields let a scenario assert that
   * current and upcoming actually render differently without hard-coding this
   * build's palette.
   */
  async stepVisualStates(): Promise<
    Array<{
      name: string;
      index: number;
      completed: boolean;
      current: boolean;
      upcoming: boolean;
      color: string | null;
      opacity: string | null;
      fontWeight: string | null;
      hasIcon: boolean;
    }>
  > {
    const counter = await this.stepCounter();
    const states = await this.stepStates();
    const styles = await this.page.evaluate(
      (names: string[]) => {
        const dialog = document.querySelector('[role="dialog"]');
        const out: Record<string, { color: string; opacity: string; fontWeight: string; hasIcon: boolean }> = {};
        if (!dialog) return out;
        for (const name of names) {
          // Smallest element whose own trimmed text IS the step name — i.e. the
          // label itself rather than an ancestor that merely contains it.
          const label = Array.from(dialog.querySelectorAll('*'))
            .filter((element) => (element.textContent || '').trim() === name)
            .sort((a, b) => a.getElementsByTagName('*').length - b.getElementsByTagName('*').length)[0];
          if (!label) continue;
          const computed = getComputedStyle(label);
          const row = label.closest('li, div') || label;
          out[name] = {
            color: computed.color,
            opacity: computed.opacity,
            fontWeight: computed.fontWeight,
            hasIcon: !!row.querySelector('svg, img, .MuiSvgIcon-root'),
          };
        }
        return out;
      },
      states.map((state) => state.name)
    );

    return states.map((state) => {
      const style = styles[state.name];
      return {
        ...state,
        current: !!counter && state.index === counter.current,
        upcoming: !!counter && state.index > counter.current,
        color: style?.color ?? null,
        opacity: style?.opacity ?? null,
        fontWeight: style?.fontWeight ?? null,
        hasIcon: style?.hasIcon ?? false,
      };
    });
  }

  /**
   * Asserts a step renders as the current one / as an upcoming one, AND that
   * the two render differently from each other.
   *
   * The style comparison is relative, not absolute: asserting a literal colour
   * would hard-code this build's palette, whereas "the current step is styled
   * differently from an upcoming one" is the rule the spec actually states and
   * survives a theme change. When the wizard has no counterpart step to
   * compare against (a 2-step role on its last step) the style half is skipped
   * and only the position is asserted.
   */
  async verifyStepRendersAs(name: string, expected: 'current' | 'upcoming'): Promise<void> {
    const states = await this.stepVisualStates();
    const state = states.find((candidate) => candidate.name === name);
    const counterpart = states.find((candidate) =>
      expected === 'current' ? candidate.upcoming : candidate.current
    );
    const describe = (value: typeof state) =>
      value ? `color "${value.color}", opacity "${value.opacity}", weight "${value.fontWeight}"` : 'not rendered';
    console.log(`[Verify] "${name}" step renders as ${expected} — Actual: current "${state?.current}", upcoming "${state?.upcoming}", ${describe(state)}; counterpart "${counterpart?.name}": ${describe(counterpart)}`);
    if (!state) throw new Error(`The step indicator does not render a "${name}" step`);
    if (expected === 'current' && !state.current) throw new Error(`"${name}" is not the wizard's current step`);
    if (expected === 'upcoming' && !state.upcoming) throw new Error(`"${name}" is not an upcoming step`);
    if (!counterpart) return;
    const differs =
      state.color !== counterpart.color ||
      state.opacity !== counterpart.opacity ||
      state.fontWeight !== counterpart.fontWeight;
    if (!differs) {
      throw new Error(
        `"${name}" and "${counterpart.name}" render identically — a ${expected} step is not visually distinguished`
      );
    }
  }

  private nextButton(): Locator {
    return this.dialog().getByRole('button', { name: /^Next$/ }).first();
  }

  private addUserButton(): Locator {
    return this.dialog().getByRole('button', { name: /^Add User$/ }).first();
  }

  /** The wizard's forward action, whichever label the current step exposes. */
  private actionButton(): Locator {
    return this.dialog().getByRole('button', { name: /^(Next|Add User)$/ }).first();
  }

  async isActionEnabled(): Promise<boolean> {
    return await this.actionButton().isEnabled().catch(() => false);
  }

  /**
   * Advances the wizard, waiting for the "Step N/M" header to actually change
   * rather than sleeping a fixed beat — the header is the authoritative signal
   * that the next step has mounted, and this is on the hot path (up to ten
   * calls per scenario).
   */
  async clickNext(): Promise<void> {
    const before = await this.stepCounter();
    await this.nextButton().click();
    if (before) {
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline) {
        const now = await this.stepCounter().catch(() => null);
        if (now && now.current !== before.current) {
          await this.page.waitForTimeout(200); // let the new step's fields paint
          return;
        }
        await this.page.waitForTimeout(120);
      }
    }
    await this.page.waitForTimeout(800);
  }

  /** Clicks the forward action WITHOUT waiting for a step change — the negative specs' "attempt to proceed". */
  async attemptToProceed(): Promise<void> {
    await this.actionButton().click({ force: true }).catch(() => {});
    await this.page.waitForTimeout(800);
  }

  /**
   * Submits the wizard and returns the toast it raised.
   *
   * The toast is captured HERE rather than by the calling step: it
   * auto-dismisses, and a step that sleeps first and reads second regularly
   * finds nothing and has to weaken its assertion to compensate.
   */
  async submit(): Promise<string> {
    await this.addUserButton().click();
    const toast = await this.captureToast();
    await this.page.waitForTimeout(1500);
    return toast;
  }

  // ---- Step 1: role selection -----------------------------------------------

  private rolePopover(): Locator {
    return this.page.locator('.c-multi-select-dropdown-popover').first();
  }

  /**
   * The multi-select control mounted on the CURRENT wizard step — the Step 1
   * role picker, or the Supervisor clinic picker on Step 3.
   *
   * Matched on the component's own wrapper class rather than its placeholder
   * text: once a value is chosen the placeholder ("Select A Role" / "Select
   * Clinic") is REPLACED by a `.selected-option-chip`, so a text-based trigger
   * opens the picker exactly once and then times out on every re-open.
   *
   * `:visible` is load-bearing. The wizard does NOT unmount the Step 1 role
   * picker when it advances, so on Step 3 the dialog holds TWO
   * `.c-multi-select-dropdown` nodes — the 0x0 leftover still carrying the
   * chosen role, and the real "Select Clinic" control. A bare `.first()`
   * resolves to the invisible leftover and every Step 3 clinic click burns its
   * full timeout.
   */
  private multiSelectField(): Locator {
    return this.dialog().locator('.c-multi-select-dropdown:visible').first();
  }

  async openRoleDropdown(): Promise<void> {
    if (await UsersPage.isVisible(this.rolePopover())) return;
    const trigger = this.multiSelectField();
    if (await trigger.count()) await trigger.click();
    else await this.dialog().getByText(/Select A Role/i).first().click();
    await this.rolePopover().waitFor({ state: 'visible', timeout: 8000 });
    // The popover paints BEFORE its role list is fetched, so "visible" is not
    // "usable" - measured 2026-09-02, selectRoles() typed into the search box
    // while the list was still empty and then reported the app as offering no
    // roles at all. Deliberately non-throwing: an empty list is a legitimate
    // observation for roleOptions()/hasCreateNewRoleOption(), and selectRoles()
    // says something far more precise about it than a bare timeout here could.
    await this.rolePopover()
      .locator('p.option-label')
      .first()
      .waitFor({ state: 'visible', timeout: 20000 })
      .catch(() => undefined);
  }

  /**
   * The role captions the popover paints RIGHT NOW - i.e. still narrowed by
   * whatever is in its Search Roles box. A caller that wants the full catalogue
   * must clear that box first; see selectRoles() for why that distinction is
   * load-bearing rather than pedantic.
   */
  private async paintedRoleOptions(): Promise<string[]> {
    return await this.page.evaluate(() => {
      const popover = document.querySelector('.c-multi-select-dropdown-popover');
      if (!popover) return [] as string[];
      return Array.from(popover.querySelectorAll('p.option-label')).map((option) => (option.textContent || '').trim());
    });
  }

  async roleOptions(): Promise<string[]> {
    await this.openRoleDropdown();
    return await this.paintedRoleOptions();
  }

  /** True when the popover offers the "+ Create a new role" footer entry. */
  async hasCreateNewRoleOption(): Promise<boolean> {
    await this.openRoleDropdown();
    return await UsersPage.isVisible(this.rolePopover().locator('.footer-action'));
  }

  /**
   * Dismisses the role/clinic popover. MUST be a real key press: the portal's
   * invisible backdrop stays mounted (and swallows every subsequent click on
   * the dialog) if closed via a synthetic JS event.
   */
  async dismissPopover(): Promise<void> {
    await this.page.keyboard.press('Escape');
    // Wait for the portal to unmount instead of a blanket sleep. Both shapes
    // are covered: the role/clinic multi-select portal, and the plain MUI
    // Autocomplete listbox the Gender/Language/Clinic pickers render.
    await Promise.all([
      this.rolePopover().waitFor({ state: 'hidden', timeout: 3000 }).catch(() => {}),
      this.page.locator('li[role="option"]').first().waitFor({ state: 'hidden', timeout: 3000 }).catch(() => {}),
    ]);
    await this.page.waitForTimeout(150);
  }

  /**
   * Closes the role/clinic portal IF one is mounted. Unlike dismissPopover()
   * this checks first — a stray Escape with no popover open is delivered to the
   * wizard instead and closes the whole thing.
   */
  async closeAnyPopover(): Promise<void> {
    const popover = this.rolePopover();
    if (!(await UsersPage.isVisible(popover))) return;
    await this.page.keyboard.press('Escape');
    await popover.waitFor({ state: 'hidden', timeout: 3000 }).catch(() => {});
  }

  /** Ticks one or more roles (the picker is multi-select) and closes the portal. */
  async selectRoles(roleNames: string | string[]): Promise<void> {
    await this.openRoleDropdown();
    for (const role of ([] as string[]).concat(roleNames)) {
      const search = this.rolePopover().getByPlaceholder(/Search Roles/i).first();
      const hasSearch = await UsersPage.isVisible(search);
      if (hasSearch) {
        await search.fill(role);
        // Short settle only: the exact-text waitFor below is what actually
        // gates the click, filtered list or not.
        await this.page.waitForTimeout(250);
      }
      const option = this.rolePopover().locator(`p.option-label${textIs(role)}`).first();
      let found = await option
        .waitFor({ state: 'visible', timeout: 8000 })
        .then(() => true)
        .catch(() => false);

      if (!found && hasSearch) {
        // SECOND LOOK WITH THE FILTER CLEARED. Measured 2026-09-02: this step failed with
        // `it lists: ` - an EMPTY list - for "Executive Admin", a role that plainly exists,
        // and the same scenario passed on its own retry. Two separate things were wrong and
        // both are fixed here. The option list is fetched when the popover opens, so typing
        // into the search box before it lands filters an EMPTY list and the option never
        // appears; and the failure message then read that STILL-FILTERED list, so "offers
        // nothing" only ever meant "the filter matched nothing" - which points the next
        // reader at the app rather than at the search box. Clearing it recovers the run and
        // makes the message below report what the dropdown really offers.
        await search.fill('');
        found = await option
          .waitFor({ state: 'visible', timeout: 15000 })
          .then(() => true)
          .catch(() => false);
      }

      if (!found) {
        // Name the offered roles on failure: the two source specs this port drew
        // from disagree on several role captions (singular vs plural, "Security
        // Officer" vs "Security Privacy Officer"), so "role not found" usually
        // means the Gherkin needs the build's own wording, not that the app broke.
        const offered = await this.paintedRoleOptions();
        throw new Error(
          offered.length
            ? `Role "${role}" is not offered by the Role dropdown — it lists: ${offered.join(' | ')}`
            : `Role "${role}" could not be selected: the Role dropdown painted no options at all, ` +
              `even with its search box cleared - its option list never loaded, so this says ` +
              `nothing about whether the role exists`
        );
      }
      await option.click();
      await this.page.waitForTimeout(350);
    }
    await this.dismissPopover();
  }

  /**
   * True when Step 1 carries no role yet — i.e. the "Select A Role"
   * placeholder is still showing and no `.selected-option-chip` has replaced
   * it. This is what "no pre-filled data from the previous attempt" means on
   * Step 1: the Basic Details inputs are not mounted there, so the role
   * selection is the only state a discarded attempt could have left behind.
   */
  async isRoleSelectionEmpty(): Promise<boolean> {
    const chips = await this.dialog().locator('.selected-option-chip').count().catch(() => 0);
    return chips === 0;
  }

  /** Currently-ticked roles, read back off the open popover. */
  async selectedRoles(): Promise<string[]> {
    return await this.page.evaluate(() => {
      const popover = document.querySelector('.c-multi-select-dropdown-popover');
      if (!popover) return [] as string[];
      return Array.from(popover.querySelectorAll('p.option-label'))
        .filter((option) => {
          const row = option.closest('li, label, div');
          const checkbox = row && (row.querySelector('input[type="checkbox"]') as HTMLInputElement | null);
          return checkbox && checkbox.checked;
        })
        .map((option) => (option.textContent || '').trim());
    });
  }

  /**
   * Deselects whatever role is currently ticked and ticks `role` instead — the
   * picker is multi-select, so a plain selectRoles() would ADD to the previous
   * choice and leave the wizard on a two-role selection whose step count is
   * whichever role won.
   */
  async replaceRole(role: string): Promise<void> {
    await this.openRoleDropdown();
    for (const selected of await this.selectedRoles()) {
      if (selected === role) continue;
      const option = this.rolePopover().locator(`p.option-label${textIs(selected)}`).first();
      if (await UsersPage.isVisible(option)) {
        await option.click();
        await this.page.waitForTimeout(300);
      }
    }
    await this.dismissPopover();
    await this.selectRoles(role);
  }

  // ---- The Create A Role drawer, as reached from the wizard ------------------
  //
  // The drawer's own FORM lives on RolePage (it is Role UI, and the Roles tab
  // opens the same panel). What belongs here is only the wizard-side half: the
  // footer entry that opens it, and being able to see the wizard underneath it.

  private createRoleDrawer(): Locator {
    return this.page.locator('.MuiDrawer-modal .MuiDrawer-paper').first();
  }

  /** Footer "+ Create a new role" — opens the Create A Role drawer in place. */
  async clickCreateNewRole(): Promise<void> {
    await this.openRoleDropdown();
    await this.rolePopover().locator('.footer-action').first().click();
    await this.createRoleDrawer().waitFor({ state: 'visible', timeout: 12000 }).catch(() => {});
    await this.page.waitForTimeout(800);
  }

  async isCreateRoleDrawerOpen(): Promise<boolean> {
    const drawer = this.createRoleDrawer();
    if (!(await UsersPage.isVisible(drawer))) return false;
    return /Create A Role/i.test((await drawer.innerText()) || '');
  }

  // ---- Step 2: basic details ------------------------------------------------

  private field(placeholder: string): Locator {
    return this.dialog().locator(`input[placeholder="${placeholder}"]`).first();
  }

  /**
   * The country-code selector inside Phone Number. The control is
   * react-tel-input's `.flag-dropdown > .selected-flag`, a DIV carrying
   * role="button" — NOT a real <button> and NOT an <img>, so it has to be
   * matched structurally.
   */
  private phoneCountryButton(): Locator {
    return this.dialog()
      .locator(
        '[data-testid="phone-country-select"], .react-tel-input .flag-dropdown .selected-flag, .flag-dropdown [role="button"]'
      )
      .first();
  }

  async hasPhoneCountrySelector(): Promise<boolean> {
    return await UsersPage.isVisible(this.phoneCountryButton());
  }

  /** Step 2's required-field placeholders, keyed by the label the Gherkin names. */
  private static readonly BASIC_DETAIL_PLACEHOLDERS: Record<string, string> = {
    'First Name': 'Enter First Name',
    'Last Name': 'Enter Last Name',
    'Email Address': 'Enter Email Address',
    'Phone Number': 'Enter Phone Number',
    Gender: 'Select Gender',
    Language: 'Select Language',
  };

  /** True when every named Step 2 field is mounted and visible. */
  async hasBasicDetailFields(labels: string[]): Promise<{ missing: string[]; present: string[] }> {
    const present: string[] = [];
    const missing: string[] = [];
    for (const label of labels) {
      const placeholder = UsersPage.BASIC_DETAIL_PLACEHOLDERS[label];
      if (!placeholder) {
        missing.push(label);
        continue;
      }
      if (await UsersPage.isVisible(this.field(placeholder))) present.push(label);
      else missing.push(label);
    }
    return { missing, present };
  }

  /**
   * Picks an option from an MUI Autocomplete.
   *
   * Only the leading word is typed as a filter: typing a full label such as
   * "English (United States)" narrows the list to nothing — the widget matches
   * against the language name, not the parenthesised region.
   */
  async pickAutocomplete(placeholder: string, optionLabel: string): Promise<void> {
    const input = this.field(placeholder);
    await input.click();
    await input.fill(String(optionLabel).split('(')[0].trim());
    await this.page.waitForTimeout(1200);
    await this.clickOptionByText(optionLabel);
  }

  /* eslint-disable no-irregular-whitespace --
   * The two methods below match a LITERAL U+00A0 in a regex, which is what the
   * Language picker actually emits between its flag image and the language
   * name. Writing it as an escape would read the same to a human but the
   * literal is what was verified against the live DOM, so it stays — this
   * disable is scoped to just these two methods and re-enabled after them. */

  /**
   * Clicks the open Autocomplete's option whose NORMALISED text equals (or,
   * failing that, contains) `label`.
   *
   * Playwright's `:text-is()` normalises ASCII whitespace only, and the
   * Language picker renders a flag image followed by two NON-BREAKING spaces
   * ("  English (United States)"), so the exact-text form never matches those
   * labels. The index of the match is resolved in the page and clicked by
   * position instead.
   */
  async clickOptionByText(label: string): Promise<void> {
    const list = this.page.locator('li[role="option"]');
    await list.first().waitFor({ state: 'visible', timeout: 8000 });
    const index = await this.page.evaluate((wanted: string) => {
      const normalise = (text: string) =>
        String(text).replace(/ /g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
      const options = Array.from(document.querySelectorAll('li[role="option"]')).map((option) =>
        normalise(option.textContent || '')
      );
      const exact = options.indexOf(normalise(wanted));
      return exact >= 0 ? exact : options.findIndex((option) => option.includes(normalise(wanted)));
    }, label);
    if (index < 0) {
      const offered = await this.page.evaluate(() =>
        Array.from(document.querySelectorAll('li[role="option"]')).map((option) => (option.textContent || '').trim())
      );
      throw new Error(`Option "${label}" is not offered — the picker shows: ${offered.join(' | ')}`);
    }
    await list.nth(index).click();
    await this.page.waitForTimeout(500);
  }

  /**
   * Option labels an MUI Autocomplete offers, normalised. `filter` is typed
   * first for widgets that only render their list once the input narrows it
   * (Language), and omitted for the ones that list eagerly (Gender).
   */
  async autocompleteOptions(placeholder: string, filter?: string): Promise<string[]> {
    const input = this.field(placeholder);
    await input.click();
    if (filter !== undefined) await input.fill(String(filter));
    await this.page.waitForTimeout(1200);
    const options = await this.page.evaluate(() =>
      Array.from(document.querySelectorAll('li[role="option"]'))
        .map((option) => (option.textContent || '').replace(/ /g, ' ').replace(/\s+/g, ' ').trim())
        .filter(Boolean)
    );
    await this.dismissPopover();
    return options;
  }

  /* eslint-enable no-irregular-whitespace */

  /**
   * Enters a US phone number. The control is a react-tel-input mask pre-seeded
   * with "+1", and it needs the same two-part handling ClinicPage documents for
   * the identical widget on the Add Clinic wizard:
   *
   *   1. fill() alone does not fire the events react-hook-form listens for, so
   *      the field never validates and the action button stays disabled — real
   *      keystrokes (pressSequentially) are required.
   *   2. The seeded "+1" must be cleared FIRST. Typing national digits on top
   *      of it makes the widget re-parse the leading digits as a country code
   *      ("5551234567" -> "+55 (51) 234567", Brazil).
   */
  async enterPhone(national: string): Promise<void> {
    const digits = String(national).replace(/\D/g, '');
    await this.typePhoneRaw(digits.startsWith('1') ? digits : `1${digits}`);
  }

  /**
   * Types into the phone mask VERBATIM — no country-code normalisation — so the
   * negative specs can feed it "123" or "" exactly as written.
   *
   * fill('') clears rather than Ctrl+A/Backspace: on this widget the select-all
   * only lands intermittently, and a missed clear silently APPENDS to the
   * previous number.
   */
  async typePhoneRaw(value: string): Promise<void> {
    const input = this.field('Enter Phone Number');
    await input.click();
    await input.fill('');
    if (String(value).length) await input.pressSequentially(String(value), { delay: 30 });
    await this.page.keyboard.press('Tab').catch(() => {});
    await this.page.waitForTimeout(600);
  }

  /** Fills Step 2. Any omitted key is left untouched (used by the negative specs). */
  async fillBasicDetails(details: Partial<UserData>): Promise<void> {
    if (details.firstName !== undefined) await this.field('Enter First Name').fill(details.firstName);
    if (details.lastName !== undefined) await this.field('Enter Last Name').fill(details.lastName);
    if (details.email !== undefined) await this.field('Enter Email Address').fill(details.email);
    if (details.phone !== undefined) await this.enterPhone(details.phone);
    if (details.gender !== undefined) await this.pickAutocomplete('Select Gender', details.gender);
    if (details.language !== undefined) await this.pickAutocomplete('Select Language', details.language);
    await this.page.waitForTimeout(500);
  }

  /** Fills Step 2 with a freshly generated unique user and returns it. */
  async fillValidBasicDetails(overrides: Partial<UserData> = {}): Promise<UserData> {
    const user = createUniqueUser(overrides);
    await this.fillBasicDetails(user);
    return user;
  }

  /**
   * Fills every Step 2 field EXCEPT `omitted`, clearing that one so a
   * previously-valid value cannot satisfy the form. Returns the user data that
   * was used for the fields that were filled.
   */
  async fillBasicDetailsExcept(omitted: string): Promise<UserData> {
    const user = createUniqueUser();
    const details: Partial<UserData> = { ...user };
    switch (omitted) {
      case 'First Name':
        delete details.firstName;
        await this.field('Enter First Name').fill('');
        break;
      case 'Last Name':
        delete details.lastName;
        await this.field('Enter Last Name').fill('');
        break;
      case 'Email Address':
        delete details.email;
        await this.field('Enter Email Address').fill('');
        break;
      case 'Phone Number':
        delete details.phone;
        await this.typePhoneRaw('');
        break;
      case 'Gender':
        delete details.gender;
        await this.field('Select Gender').fill('');
        break;
      case 'Language':
        delete details.language;
        await this.field('Select Language').fill('');
        break;
      default:
        throw new Error(`Unknown Step 2 field "${omitted}"`);
    }
    await this.fillBasicDetails(details);
    // Re-clear AFTER filling the rest: picking Gender/Language leaves focus in
    // an Autocomplete whose blur can repopulate the input from its last value.
    if (omitted === 'Gender') await this.field('Select Gender').fill('');
    if (omitted === 'Language') await this.field('Select Language').fill('');
    if (omitted === 'Phone Number') await this.typePhoneRaw('');
    return user;
  }

  async setEmail(value: string): Promise<void> {
    await this.field('Enter Email Address').fill(value);
    await this.page.keyboard.press('Tab').catch(() => {});
    await this.page.waitForTimeout(500);
  }

  async fieldValue(placeholder: string): Promise<string> {
    return await this.field(placeholder).inputValue().catch(() => '');
  }

  /** Inline MUI helper-text errors currently shown in the wizard. */
  async validationMessages(): Promise<string[]> {
    return await this.page.evaluate(() =>
      Array.from(document.querySelectorAll('[role="dialog"] .MuiFormHelperText-root'))
        .map((element) => (element.textContent || '').trim())
        .filter(Boolean)
    );
  }

  /**
   * Inline errors, waited for rather than sampled once — react-hook-form
   * validates on blur/change and paints the helper text a beat later, so a
   * single read right after a keystroke can legitimately come back empty.
   *
   * Use this, not validationMessages(), whenever the assertion is that a
   * message IS shown; the plain reader is for asserting the absence of one.
   */
  async waitForValidationMessages(timeout = 5000): Promise<string[]> {
    const deadline = Date.now() + timeout;
    let messages = await this.validationMessages();
    while (!messages.length && Date.now() < deadline) {
      await this.page.waitForTimeout(300);
      messages = await this.validationMessages();
    }
    return messages;
  }

  /**
   * "Validation occurred" in the disjunctive sense: either an inline error
   * surfaced for the field, or the wizard refuses to advance (action button
   * disabled). Both are acceptable MUI form feedback for a missing value.
   */
  async hasValidationFor(fieldName: string): Promise<boolean> {
    const messages = await this.waitForValidationMessages();
    if (messages.some((message) => new RegExp(escapeRe(fieldName), 'i').test(message))) return true;
    return !(await this.isActionEnabled());
  }

  async verifyValidationFor(fieldName: string): Promise<void> {
    const messages = await this.waitForValidationMessages();
    const flagged = await this.hasValidationFor(fieldName);
    console.log(`[Verify] Validation for "${fieldName}" — Expected: flagged Actual: "${flagged}" (messages: "${messages.join(' | ')}", action button enabled: "${await this.isActionEnabled()}")`);
    if (!flagged) {
      throw new Error(`The wizard accepted a missing/invalid "${fieldName}" — no inline error and the action button is still enabled`);
    }
  }

  async verifyValidationMessage(expected: string): Promise<void> {
    const messages = await this.waitForValidationMessages();
    const found = messages.some((message) => message.toLowerCase().includes(expected.toLowerCase()));
    console.log(`[Verify] Wizard validation message — Expected: "${expected}" Actual: "${messages.join(' | ')}"`);
    if (!found) throw new Error(`The wizard did not show the validation message "${expected}"`);
  }

  /**
   * Asserts the wizard surfaced a submit-time error. The message can land in a
   * toast, in the dialog body, or as inline helper text depending on where the
   * app attributes the failure, so all three are read before failing.
   */
  async verifyErrorMessage(expected: string): Promise<void> {
    const toast = await this.captureToast();
    const inline = (await this.validationMessages()).join(' | ');
    const dialogText = await this.dialogText().catch(() => '');
    const haystack = `${toast} | ${inline} | ${dialogText}`.toLowerCase();
    console.log(`[Verify] Wizard error message — Expected: "${expected}" Actual toast: "${toast}" inline: "${inline}"`);
    if (!haystack.includes(expected.toLowerCase())) {
      throw new Error(`The wizard did not show the error "${expected}" (toast: "${toast}", inline: "${inline}")`);
    }
  }

  // ---- Step 3: permissions --------------------------------------------------

  private clinicPopover(): Locator {
    return this.page.locator('.c-multi-select-dropdown-popover').first();
  }

  private clinicAutocomplete(): Locator {
    return this.dialog().locator('input[placeholder="Select Clinic"]').first();
  }

  /**
   * Opens the Supervisor multi-select clinic popover. Same
   * placeholder-replaced-by-a-chip problem as the role picker, which matters
   * because selectFirstAvailableClinic() opens it twice — once to read the
   * options, once to tick one.
   */
  async openClinicPopover(): Promise<void> {
    if (await UsersPage.isVisible(this.clinicPopover())) return;
    const trigger = this.multiSelectField();
    if (await trigger.count()) await trigger.click();
    else await this.dialog().getByText(/^Select Clinic$/i).first().click();
    await this.clinicPopover().waitFor({ state: 'visible', timeout: 8000 });
  }

  /**
   * Assigns clinics. Two different controls exist depending on the role —
   * Nurse gets a single-select autocomplete, Supervisor a multi-select checkbox
   * popover — so the mounted one is detected rather than assumed.
   */
  async selectClinics(clinicNames: string | string[]): Promise<void> {
    const names = ([] as string[]).concat(clinicNames);
    if (await UsersPage.isVisible(this.clinicAutocomplete())) {
      await this.pickAutocomplete('Select Clinic', names[0]);
      return;
    }
    await this.openClinicPopover();
    for (const name of names) {
      const search = this.clinicPopover().getByPlaceholder(/Search Clinics/i).first();
      if (await UsersPage.isVisible(search)) {
        await search.fill(name);
        await this.page.waitForTimeout(700);
      }
      const option = this.clinicPopover().locator(`p.option-label${textIs(name)}`).first();
      await option.waitFor({ state: 'visible', timeout: 8000 });
      await option.click();
      await this.page.waitForTimeout(500);
    }
    await this.dismissPopover();
  }

  /** Available clinic names on Step 3 (whichever control is mounted). */
  async clinicOptions(): Promise<string[]> {
    if (await UsersPage.isVisible(this.clinicAutocomplete())) {
      await this.clinicAutocomplete().click();
      await this.page.waitForTimeout(1200);
      const options = await this.page.evaluate(() =>
        Array.from(document.querySelectorAll('li[role="option"]')).map((option) => (option.textContent || '').trim())
      );
      await this.dismissPopover();
      return options;
    }
    await this.openClinicPopover();
    const options = await this.page.evaluate(() => {
      const popover = document.querySelector('.c-multi-select-dropdown-popover');
      if (!popover) return [] as string[];
      return Array.from(popover.querySelectorAll('p.option-label')).map((option) => (option.textContent || '').trim());
    });
    await this.dismissPopover();
    return options;
  }

  /**
   * The REAL clinic names Step 3 offers. The Supervisor multi-select popover
   * renders its "Select All" toggle as an ordinary `p.option-label`, so it
   * comes back from clinicOptions() looking like a clinic — dropped here (as is
   * the "-" placeholder) to leave only assignable clinics.
   */
  async clinicNames(): Promise<string[]> {
    return (await this.clinicOptions()).filter(
      (name) => name && !/^select all$/i.test(name.trim()) && name.trim() !== '-'
    );
  }

  /**
   * Assigns whichever clinic the environment happens to offer first, and
   * returns its name. Preferred over hard-coding a clinic in the Gherkin: the
   * QA environment's clinic list is churned by the Clinic suite, so a literal
   * like "Bytecorp Clinic" is a standing flake risk.
   */
  async selectFirstAvailableClinic(): Promise<string> {
    const names = await this.clinicNames();
    if (!names.length) throw new Error('Step 3 offered no clinics to select');
    await this.selectClinics(names[0]);
    return names[0];
  }

  /** Assigns up to `count` clinics and returns the ones actually picked. */
  async selectClinicCount(count: number): Promise<string[]> {
    const names = (await this.clinicNames()).slice(0, count);
    if (!names.length) throw new Error('Step 3 offered no clinics to select');
    await this.selectClinics(names);
    return names;
  }

  /** True when Step 3 offers multi-select clinics (Supervisor-style). */
  async isClinicMultiSelect(): Promise<boolean> {
    return !(await UsersPage.isVisible(this.clinicAutocomplete()));
  }

  private allowProgramCreationInput(): Locator {
    return this.dialog().locator('input[placeholder="Select Option"]').first();
  }

  async hasAllowProgramCreation(): Promise<boolean> {
    const text = await this.dialogText();
    return /Allow Program Creation/i.test(text) && (await UsersPage.isVisible(this.allowProgramCreationInput()));
  }

  async allowProgramCreationOptions(): Promise<string[]> {
    await this.allowProgramCreationInput().click();
    await this.page.waitForTimeout(1000);
    const options = await this.page.evaluate(() =>
      Array.from(document.querySelectorAll('li[role="option"]')).map((option) => (option.textContent || '').trim())
    );
    await this.dismissPopover();
    return options;
  }

  /**
   * Whatever "Allow Program Creation" currently holds. The live build ships it
   * PRE-FILLED with "No", which is why Step 3 unlocks on the clinic assignment
   * alone — the field is never empty, so it never gates submission.
   */
  async allowProgramCreationValue(): Promise<string> {
    return ((await this.allowProgramCreationInput().inputValue().catch(() => '')) || '').trim();
  }

  // ===========================================================================
  // Toasts
  // ===========================================================================

  /** Toast text raised by the last action ('' when it auto-dismissed first). */
  async captureToast(timeout = 8000): Promise<string> {
    const toast = this.page
      .locator('.notistack-MuiContent, .MuiAlert-message, [role="alert"], [role="status"]')
      .first();
    try {
      await toast.waitFor({ state: 'visible', timeout });
      return ((await toast.textContent()) || '').trim();
    } catch {
      return '';
    }
  }

  // ===========================================================================
  // Row action menu — Mark as Inactive / Reactivate
  //
  // Confirmed live 2026-09-29 (menus read off real rows, the dialog wiring read
  // from the Users bundle and then driven end to end). The menu is built PER
  // SUB-TAB, so the same kebab offers different actions depending on which tab
  // the row is on:
  //
  //   Active    -> View Details, Mark as Inactive
  //   Pending   -> Resend Email
  //   Suspended -> Reactivate Account
  //   Inactive  -> View Details, Reactivate
  //
  // "Mark as Inactive" and "Reactivate" are additionally HIDDEN for a row whose
  // user carries Executive Admin, and for the signed-in admin's own row. That is
  // why an arbitrary Active row usually shows only "View Details" — any check
  // of these actions has to run on a user this suite created with a non-admin
  // role, never on "the first row".
  //
  // Every control below carries a data-testid in the build, which beats both
  // the role/name and the caption: "Reactivate" (Inactive tab) and "Reactivate
  // Account" (Suspended tab) are DIFFERENT actions with different dialogs, and a
  // caption match on "Reactivate" is exactly the substring trap CLAUDE.md warns
  // about.
  // ===========================================================================

  private rowByEmail(email: string): Locator {
    return this.rows().filter({ hasText: email }).first();
  }

  private rowActionsButton(email: string): Locator {
    return this.rowByEmail(email).getByTestId('users-row-actions-icon-button');
  }

  private rowActionItems(): Locator {
    return this.page.locator('[role="menuitem"]');
  }

  private markInactiveDialog(): Locator {
    return this.page.getByRole('dialog').filter({ hasText: 'Mark User as Inactive' }).first();
  }

  private reactivateDialog(): Locator {
    return this.page.getByRole('dialog').filter({ hasText: 'Reactivate User' }).first();
  }

  /**
   * Opens `tab`, narrows it to `email` and opens that row's kebab. Narrowing
   * first is not an optimisation: the grid virtualises rows, so a freshly
   * created user is usually not mounted on an unfiltered tab at all.
   */
  async openRowActions(tab: UserStatusTab, email: string): Promise<void> {
    await this.openTab(tab);
    await this.searchInField('Email', email);
    const button = this.rowActionsButton(email);
    await button.waitFor({ state: 'visible', timeout: 20000 });
    await button.click();
    await this.rowActionItems().first().waitFor({ state: 'visible', timeout: 8000 });
  }

  /** The row's action-menu captions on `tab`, read and then dismissed. */
  async rowActionLabels(tab: UserStatusTab, email: string): Promise<string[]> {
    await this.openRowActions(tab, email);
    const labels = (await this.rowActionItems().allInnerTexts()).map((label) => label.trim()).filter(Boolean);
    await this.dismissAnyMenu();
    return labels;
  }

  /**
   * Active -> Inactive through "Mark as Inactive" and its confirmation dialog.
   * Returns the dialog's own text (so a caller can assert the warning it gave)
   * and the toast the confirm raised.
   */
  async markUserInactive(email: string): Promise<{ dialogText: string; toast: string }> {
    await this.openRowActions('Active', email);
    await this.page.getByTestId('users-deactivate-menu-item').click();
    const dialog = this.markInactiveDialog();
    await dialog.waitFor({ state: 'visible', timeout: 10000 });
    const dialogText = ((await dialog.innerText()) || '').replace(/\s+/g, ' ').trim();
    const since = this.listMark();
    const startedAt = Date.now();
    await this.page.getByTestId('users-deactivate-confirm-button').click();
    // 60s, not 15s: measured 2026-09-29, reactivating a SEEDED-role user kept
    // this dialog open (button busy, no toast) for over 15s before the app
    // finished — the user did land in Pending. The elapsed time is logged so
    // slowness stays visible instead of being absorbed by the wait.
    const toast = await this.captureToast(60000);
    // A dialog that never closes means the app REFUSED the action; say what it
    // said instead of timing out anonymously.
    const closed = await dialog.waitFor({ state: 'hidden', timeout: 60000 }).then(() => true).catch(() => false);
    if (!closed) {
      const shown = (await this.page.locator('.notistack-MuiContent, .MuiAlert-message, [role="alert"]').allInnerTexts().catch(() => [])).map((t) => t.trim()).filter(Boolean);
      throw new Error(`The confirmation dialog for "${email}" was still open 60s after confirming. Toast: "${toast}"${shown.length ? `; on screen: ${shown.join(' | ')}` : ''}`);
    }
    console.log(`[Reactivate] "Mark as Inactive" confirm took ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
    await this.waitForListSettle(15000, since);
    return { dialogText, toast };
  }

  /**
   * Inactive -> Pending through "Reactivate" and its confirmation dialog.
   *
   * Confirmed live: on success the app switches the list to the PENDING sub-tab
   * by itself, and the account's old password stops working — the user is sent
   * a fresh "Account Reactivation" OTP and has to go through first-time
   * activation again.
   */
  async reactivateInactiveUser(email: string): Promise<{ dialogText: string; toast: string }> {
    await this.openRowActions('Inactive', email);
    await this.page.getByTestId('users-reactivate-inactive-menu-item').click();
    const dialog = this.reactivateDialog();
    await dialog.waitFor({ state: 'visible', timeout: 10000 });
    const dialogText = ((await dialog.innerText()) || '').replace(/\s+/g, ' ').trim();
    const since = this.listMark();
    const startedAt = Date.now();
    await this.page.getByTestId('users-reactivate-inactive-confirm-button').click();
    // 60s, not 15s: measured 2026-09-29, reactivating a SEEDED-role user kept
    // this dialog open (button busy, no toast) for over 15s before the app
    // finished — the user did land in Pending. The elapsed time is logged so
    // slowness stays visible instead of being absorbed by the wait.
    const toast = await this.captureToast(60000);
    // A dialog that never closes means the app REFUSED the action; say what it
    // said instead of timing out anonymously.
    const closed = await dialog.waitFor({ state: 'hidden', timeout: 60000 }).then(() => true).catch(() => false);
    if (!closed) {
      const shown = (await this.page.locator('.notistack-MuiContent, .MuiAlert-message, [role="alert"]').allInnerTexts().catch(() => [])).map((t) => t.trim()).filter(Boolean);
      throw new Error(`The confirmation dialog for "${email}" was still open 60s after confirming. Toast: "${toast}"${shown.length ? `; on screen: ${shown.join(' | ')}` : ''}`);
    }
    console.log(`[Reactivate] "Reactivate" confirm took ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
    await this.waitForListSettle(15000, since);
    return { dialogText, toast };
  }

  /**
   * Opens "Mark as Inactive" (Active tab) or "Reactivate" (Inactive tab) and
   * backs out through the dialog's Cancel. Cancel test ids read from the Users
   * bundle 2026-09-29.
   */
  async cancelRowAction(action: 'Mark as Inactive' | 'Reactivate', email: string): Promise<void> {
    const flow =
      action === 'Mark as Inactive'
        ? { tab: 'Active' as const, item: 'users-deactivate-menu-item', cancel: 'users-deactivate-cancel-button', dialog: this.markInactiveDialog() }
        : { tab: 'Inactive' as const, item: 'users-reactivate-inactive-menu-item', cancel: 'users-reactivate-inactive-cancel-button', dialog: this.reactivateDialog() };
    await this.openRowActions(flow.tab, email);
    await this.page.getByTestId(flow.item).click();
    await flow.dialog.waitFor({ state: 'visible', timeout: 10000 });
    await this.page.getByTestId(flow.cancel).click();
    await flow.dialog.waitFor({ state: 'hidden', timeout: 10000 });
  }

  /** Asserts the row's action menu on `tab` offers exactly `expected`, in order. */
  async verifyRowActions(tab: UserStatusTab, email: string, expected: string[]): Promise<void> {
    const actual = await this.rowActionLabels(tab, email);
    console.log(`[Verify] "${tab}" row actions — Expected: "${expected.join(', ')}" Actual: "${actual.join(', ')}"`);
    if (actual.join('|') !== expected.join('|')) {
      throw new Error(`The "${tab}" row menu for "${email}" offers [${actual.join(', ')}], expected [${expected.join(', ')}]`);
    }
  }

  /** Asserts no user with `email` is listed on `tab`. */
  async verifyUserNotOnTab(email: string, tab: UserStatusTab): Promise<void> {
    await this.openTab(tab);
    await this.searchInField('Email', email);
    const rows = await this.collectAllRowsSettled();
    const match = rows.find((row) => (row.email || '').toLowerCase() === email.toLowerCase());
    console.log(`[Verify] User absent from "${tab}" sub-tab — Expected: no row for "${email}" Actual rows: "${rows.map((row) => row.email).join(', ')}"`);
    if (match) throw new Error(`User "${email}" is still listed on the "${tab}" sub-tab`);
  }

  /** Asserts the sub-tab the app itself has selected, e.g. after a reactivation. */
  async verifySelectedTab(expected: UserStatusTab): Promise<void> {
    const actual = await this.getSelectedTab();
    console.log(`[Verify] Selected users sub-tab — Expected: "${expected}" Actual: "${actual}"`);
    if (actual !== expected) throw new Error(`Expected the "${expected}" sub-tab to be selected, got "${actual}"`);
  }

  // ===========================================================================
  // Composite helpers & verifications
  // ===========================================================================

  /**
   * Walks the wizard end to end and submits. `clinics` is only consumed when
   * the chosen role actually renders Step 3 — which is decided by reading the
   * step counter, not by guessing from the role name. "Allow Program Creation"
   * is left at its "No" default; the wizard never gates on it.
   */
  async createUser(options: {
    roles: string | string[];
    user?: UserData;
    clinics?: string | string[];
  }): Promise<{ user: UserData; clinics: string[]; toast: string }> {
    const user = options.user ?? createUniqueUser();
    const assigned: string[] = [];

    await this.openAddUser();
    await this.selectRoles(options.roles);
    await this.clickNext();
    await this.fillBasicDetails(user);

    const counter = await this.stepCounter();
    if (counter && counter.total === 3) {
      await this.clickNext();
      if (options.clinics) {
        await this.selectClinics(options.clinics);
        assigned.push(...([] as string[]).concat(options.clinics));
      } else {
        assigned.push(await this.selectFirstAvailableClinic());
      }
    }
    const toast = await this.submit();
    return { user, clinics: assigned, toast };
  }

  /** Asserts a user with `email` is listed on the current sub-tab. */
  async verifyUserOnTab(email: string, tab: UserStatusTab): Promise<UserRow> {
    await this.searchInField('Email', email);
    const rows = await this.collectAllRowsSettled();
    const match = rows.find((row) => (row.email || '').toLowerCase() === email.toLowerCase());
    console.log(`[Verify] User on "${tab}" sub-tab — Expected email: "${email}" Actual rows: "${rows.map((row) => row.email).join(', ')}"`);
    if (!match) throw new Error(`User "${email}" is not listed on the "${tab}" sub-tab`);
    return match;
  }

  /** Asserts the listed user's Roles cell names `role`. */
  /**
   * Asserts a user is NOT listed on `tab`, by searching that tab for their exact email.
   *
   * PINS THE TAB EXPLICITLY, and that is the whole reason this exists as its own method: the Users
   * list only searches within whichever status sub-tab is selected, so a tab-blind search inherits
   * whatever the previous scenario left behind and answers "not found" for a user who is plainly
   * there. That mistake has cost this repo three separate live failures (see CLAUDE.md's
   * "THE USERS SUB-TAB BUG HAS NOW BITTEN THREE TIMES"), every one of which read as a real defect.
   *
   * An absence check is only worth anything once the same search has been shown to FIND the record
   * somewhere, so the scenarios using this always pair it with a verifyUserOnTab() on the tab the
   * user is expected to be on.
   */
  async verifyUserAbsentOnTab(email: string, tab: UserStatusTab): Promise<void> {
    // RESTORES THE TAB IT FOUND SELECTED. A read must not move the user's page: this method's
    // first version left "Active" selected, and the very next step in its own scenario
    // (verifyUserRole, which searches whichever tab is current) then hunted a Pending user on the
    // Active tab and reported them missing. That is the Users sub-tab trap CLAUDE.md records,
    // introduced fresh by an ABSENCE check - the one kind of check whose side effects are easiest
    // to overlook, because it passes either way.
    const previousTab = (await this.getSelectedTab()) as UserStatusTab | null;
    try {
      await this.openTab(tab);
      await this.searchInField('Email', email);
      await this.waitForListSettle(15000);
      const rows = await this.collectAllRowsSettled();
      const emails = rows.map((row) => (row.email || '').trim().toLowerCase());
      const found = emails.includes(email.trim().toLowerCase());
      console.log(`[Verify] User "${email}" on the "${tab}" tab - Expected: absent Actual: "${found ? 'listed' : 'absent'}" (${rows.length} row(s) matched)`);
      if (found) {
        throw new Error(`Expected "${email}" not to be listed on the "${tab}" users tab, but the tab lists them`);
      }
    } finally {
      if (previousTab && previousTab !== tab) {
        await this.openTab(previousTab).catch(() => undefined);
      }
    }
  }

  async verifyUserRole(email: string, role: string): Promise<void> {
    const row = await this.verifyUserOnTab(email, (await this.getSelectedTab()) as UserStatusTab);
    const roles = String(row.roles || '')
      .split(/\s*,\s*|\n/)
      .map((value) => value.trim());
    console.log(`[Verify] New user role — Expected: "${role}" Actual: "${roles.join(', ')}"`);
    if (!roles.includes(role)) throw new Error(`User "${email}" carries roles [${roles.join(', ')}], not "${role}"`);
  }

  /** Asserts the listed user's Associated Clinic cell names every assigned clinic. */
  async verifyUserClinics(email: string, clinics: string[]): Promise<void> {
    const row = await this.verifyUserOnTab(email, (await this.getSelectedTab()) as UserStatusTab);
    // The cell clamps to one line; the full comma-joined list only survives in
    // the wrapper's aria-label, so read that when it is present.
    const displayed = await this.page.evaluate((userId: string) => {
      const row2 = Array.from(document.querySelectorAll('.MuiDataGrid-row')).find(
        (candidate) => ((candidate.querySelector('[data-field="id"]') as HTMLElement | null)?.innerText || '').trim() === userId
      );
      if (!row2) return '';
      const cell = row2.querySelector('[data-field="associatedClinicsDisplay"]');
      const labelled = cell && cell.querySelector('[aria-label]');
      return (labelled ? labelled.getAttribute('aria-label') : (cell as HTMLElement | null)?.innerText || '')?.trim() || '';
    }, row.id);
    const missing = clinics.filter((clinic) => !displayed.includes(clinic));
    console.log(`[Verify] Associated Clinic column — Expected to name: "${clinics.join(', ')}" Actual: "${displayed}"`);
    if (missing.length) {
      throw new Error(`Associated Clinic column for "${email}" reads "${displayed}" and does not name: ${missing.join(', ')}`);
    }
  }

  // ===========================================================================
  // Row action menu (kebab) → the per-user Detail view it opens
  // (User Details / Communication / Login History / Settings tabs).
  //
  // The row's kebab is an unlabeled MuiIconButton inside `[data-field="action"]`.
  //
  // CONFIRMED LIVE 2026-08-28, and this CORRECTS the 2026-08-24 recon that this
  // comment used to record: the menu does NOT offer only "View Details". An
  // Active row offers "View Details" AND "Mark as Inactive", and a Pending row
  // offers "Resend Email" instead. The earlier reading was wrong for a reason
  // worth keeping, because it is a trap in this app's markup rather than a
  // misreading — see liveRowMenu() below: a CLOSED row menu stays mounted, so a
  // global `[role="menuitem"]` read returns a blend of the row you just opened
  // and the row you opened before it, and which label lands in which slot is
  // whatever the DOM order happens to be.
  //
  // Two behaviours the menu's CONTENT depends on, both measured (see
  // utils/permissionToggleChecks.ts's "Mark User as Inactive" entry for the
  // four-way probe):
  //   1. The acting user's OWN row never offers "Mark as Inactive" — you cannot
  //      deactivate yourself. This is independent of permission: it held with
  //      every category granted.
  //   2. Otherwise the item is permission-gated, scoped to the TARGET's role
  //      tier — "Make Nurses Inactive" gates it on a Nurse's row, and User
  //      Management's own "Mark User as Inactive" gates it on a row whose role
  //      is a custom (non-tier) one.
  //
  // "View Details" navigates to `/users/details/:id` and renders a 4-tab
  // strip. CONFIRMED LIVE 2026-08-24 to be the SAME shared component
  // regardless of the viewed user's role (byte-identical tab names for a
  // single-role Executive Admin user and a dual Elevated-Supervisor/Nurse
  // user) — mirrors the Patient/Monitoring detail view's own
  // one-component-many-entry-points shape.
  // ===========================================================================

  private rowKebab(userId: string): Locator {
    return this.rowById(userId).locator('[data-field="action"] button');
  }

  /**
   * The row menu that is actually OPEN.
   *
   * CONFIRMED LIVE 2026-08-28: closing a row menu does not unmount it. Its
   * `.MuiMenu-root.MuiModal-root` stays in the DOM with `opacity: 1`, real
   * dimensions and `visibility: visible` — only `aria-hidden="true"` marks it
   * as closed. So the obvious `page.locator('[role="menuitem"]')` (which is what
   * getRowMenuItems() used to do) reads the previous row's items alongside this
   * row's: measured directly, opening five rows in turn returned four-label
   * lists for rows whose own menu held two.
   *
   * That is not cosmetic — it is the vacuous-pass shape CLAUDE.md warns about
   * for an RBAC presence check. An item a row does NOT offer is still found, on
   * the stale menu next door, so a revoked permission reads as granted. Scope
   * every menu read through here, never through a bare `[role="menuitem"]`.
   *
   * Note the grid also renders an empty inline `ul[role="menu"]` per row (10 of
   * them on a 10-row page, none inside a Modal), so `[role="menu"]` on its own
   * is not a usable hook either.
   */
  private liveRowMenu(): Locator {
    return this.page.locator('.MuiMenu-root.MuiModal-root:not([aria-hidden="true"])');
  }

  /**
   * Closes the open row menu, if any.
   *
   * Deliberately NOT dismissAnyMenu(): that waits on `.MuiBackdrop-root` going
   * hidden, and since a closed menu stays mounted (see liveRowMenu()) its
   * backdrop is still in the DOM, so the wait would burn its full timeout on
   * every menu read. Waiting on liveRowMenu() instead is exact — once the modal
   * is marked `aria-hidden` it stops matching the locator at all, which is what
   * `state: 'hidden'` resolves on.
   */
  private async closeRowMenu(): Promise<void> {
    if (!(await UsersPage.isVisible(this.liveRowMenu().first()))) return;
    await this.page.keyboard.press('Escape').catch(() => {});
    await this.liveRowMenu().first().waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
    await this.page.waitForTimeout(150);
  }

  private async openRowMenu(userId: string): Promise<void> {
    // A menu left open from a previous row puts its backdrop over this row's
    // kebab, so the click would land on the backdrop and merely close it.
    await this.closeRowMenu();
    const kebab = this.rowKebab(userId);
    await kebab.waitFor({ state: 'visible', timeout: 10000 });
    await kebab.click();
    await this.liveRowMenu().first().waitFor({ state: 'visible', timeout: 8000 });
  }

  /** The row's action-menu item labels (e.g. `["View Details", "Mark as Inactive"]`), closed again before returning. */
  async getRowMenuItems(userId: string): Promise<string[]> {
    await this.openRowMenu(userId);
    const items = this.liveRowMenu().locator('[role="menuitem"]');
    await items.first().waitFor({ state: 'visible', timeout: 5000 });
    const labels = (await items.allTextContents()).map((label) => label.trim()).filter(Boolean);
    await this.closeRowMenu();
    return labels;
  }

  /**
   * Whether the row menu offers `item`, matched EXACTLY.
   *
   * Exact, not `hasText`: the menu's labels are short and overlapping enough
   * that a substring match is the failure CLAUDE.md documents elsewhere in this
   * app — and here a false positive would report a revoked permission as
   * granted rather than merely picking the wrong row.
   */
  async rowMenuOffers(userId: string, item: string): Promise<boolean> {
    const labels = await this.getRowMenuItems(userId).catch(() => [] as string[]);
    return labels.includes(item);
  }

  /**
   * Whether the "Mark as Inactive" row action is offered for `userId`.
   *
   * The signal for User Management's "Mark User as Inactive" and for each
   * *-Management category's "Make X Inactive" — which of those gates it depends
   * on the TARGET's role tier, so the caller owns picking a target whose tier
   * matches the permission under test. Never pass the acting user's own id: the
   * app withholds the item there regardless of permission, which would read as a
   * revoked permission on a fully granted role.
   */
  async isMarkInactiveActionAvailable(userId: string): Promise<boolean> {
    return await this.rowMenuOffers(userId, 'Mark as Inactive');
  }

  /**
   * Opens a user's row menu and clicks "Mark as Inactive".
   *
   * Returns false when the row does not offer it rather than throwing - the item
   * is absent on the ACTING user's own row (you cannot deactivate yourself) and
   * on a row whose tier the actor lacks permission over, and a best-effort
   * cleanup must not fail a scenario over either.
   */
  async markUserInactive(userId: string): Promise<boolean> {
    await this.openRowMenu(userId);
    const item = this.liveRowMenu().getByRole('menuitem', { name: 'Mark as Inactive', exact: true });
    if (!(await item.isVisible().catch(() => false))) {
      await this.closeRowMenu();
      return false;
    }
    await item.click();
    // The confirmation is a portal dialog; its affirmative button carries the
    // action's own wording rather than a bare "Yes".
    const confirm = this.page
      .locator('[role="dialog"]')
      .getByRole('button', { name: /inactive|confirm|yes/i })
      .first();
    if (await confirm.isVisible({ timeout: 5000 }).catch(() => false)) await confirm.click();
    return true;
  }

  /** Opens a user's row menu and clicks "View Details", landing on `/users/details/:id`. */
  async openUserDetails(userId: string): Promise<void> {
    await this.openRowMenu(userId);
    const item = this.liveRowMenu().getByRole('menuitem', { name: 'View Details', exact: true });
    await item.waitFor({ state: 'visible', timeout: 5000 });
    await item.click();
    await this.page.waitForURL(/\/users\/details\/\d+/, { timeout: 15000 });
  }

  private detailTab(name: UserDetailTab): Locator {
    return this.page.getByRole('tab', { name, exact: true }).first();
  }

  /**
   * Point-in-time read — use this for a tab check that runs AFTER the detail
   * view is already known to have rendered (i.e. after isUserDetailViewOpen()
   * has resolved true). `isVisible({ timeout })` does NOT poll/retry despite
   * taking a timeout — mirrors MonitoringPage.isTabVisible()'s own doc comment
   * on the identical trap.
   */
  async isDetailTabVisible(name: UserDetailTab): Promise<boolean> {
    return await this.detailTab(name)
      .isVisible({ timeout: 15000 })
      .catch(() => false);
  }

  /**
   * Whether the detail view has actually FINISHED opening — a real `waitFor`,
   * not the point-in-time `isDetailTabVisible()` above. CONFIRMED LIVE
   * 2026-08-24 this distinction matters here exactly the way
   * MonitoringPage.isDetailViewOpen()'s own comment describes for patients:
   * calling isDetailTabVisible() immediately after the navigating click raced
   * the page's own render and returned false nondeterministically (observed
   * both an empty tab strip and a stale list-page tab strip on different
   * runs), even though the URL had already changed to `/users/details/:id`.
   * Use this as the entry gate before any per-tab isDetailTabVisible() read.
   */
  async isUserDetailViewOpen(): Promise<boolean> {
    return await this.detailTab('User Details')
      .waitFor({ state: 'visible', timeout: 15000 })
      .then(() => true)
      .catch(() => false);
  }

  /**
   * Opens a detail-view tab and waits for it to actually become selected —
   * not just clicked. Mirrors MonitoringPage.openGenericDetailTab()'s
   * aria-selected poll rather than importing `expect` (this file doesn't use
   * it elsewhere), since a click-then-immediately-read pattern would race the
   * tab panel's own paint.
   */
  async openDetailTab(name: UserDetailTab): Promise<void> {
    const tab = this.detailTab(name);
    await tab.waitFor({ state: 'visible', timeout: 20000 });
    await tab.click();
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      if ((await tab.getAttribute('aria-selected')) === 'true') break;
      await this.page.waitForTimeout(200);
    }
    await this.page.waitForTimeout(800);
  }

  // ===========================================================================
  // Edit User dialog — reached via the detail view's own "Edit" button, NOT a
  // row action.
  //
  // CONFIRMED LIVE 2026-08-24: fields are First Name, Last Name, Email
  // (disabled — read-only), Phone Number, Gender (combobox), Language
  // (combobox).
  //
  // CORRECTION — CONFIRMED LIVE 2026-08-31: the note that used to stand here
  // ("Role is shown as READ-ONLY TEXT, no way to reassign a role from this
  // dialog") was WRONG. It was re-probed precisely because this file's own
  // GAPS.usersRowAction already flagged that 2026-08-24 recon pass as
  // contaminated (it's the same pass that wrongly concluded "Mark as
  // Inactive" had no control anywhere — see UsersPage.liveRowMenu's own
  // writeup). The Role field is a real, interactive `Role*` control — the
  // IDENTICAL `.c-multi-select-dropdown` component the Add User wizard's Step
  // 1 role picker uses (same `p.option-label` options, `.footer-action`
  // "Create a new role", `Search Roles` placeholder). Clicking it opens a
  // real listbox of every role in the system, and multiSelectField() /
  // openRoleDropdown() / roleOptions() / dismissPopover() below are all
  // scoped to dialog() generically, not to the wizard specifically, so they
  // work against THIS dialog unmodified — see canOpenEditUserRoleDropdown().
  // A clinic-scoped target role (e.g. Nurse) additionally shows a "Clinic"
  // field alongside Role. "Manage User Roles" therefore IS reachable from
  // this dialog and has a real EXPLICIT_CHECKS entry now.
  // ===========================================================================

  private editUserButton(): Locator {
    return this.page.getByRole('button', { name: 'Edit', exact: true }).first();
  }

  async isEditUserButtonVisible(): Promise<boolean> {
    return await UsersPage.isVisible(this.editUserButton());
  }

  async openEditUser(): Promise<void> {
    const button = this.editUserButton();
    await button.waitFor({ state: 'visible', timeout: 10000 });
    await button.click();
    await this.page.locator('[role="dialog"]').waitFor({ state: 'visible', timeout: 10000 });
  }

  async cancelEditUser(): Promise<void> {
    const dialog = this.page.locator('[role="dialog"]').first();
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await dialog.waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});
  }

  /**
   * Opens the Edit User dialog's Role dropdown and reports whether it
   * actually opened, then closes it again — never selects an option, never
   * saves. Bounded and non-throwing by design: a revoked "Manage User Roles"
   * permission is expected to leave the field inert (the click does nothing
   * and no popover appears), not to throw, so a timeout here is read as
   * "false", the same way an absent element would be for a presence check.
   *
   * Waits for the chip's own VALUE text, not the static "Role*" label — the
   * label is part of the dialog's structure and can paint before the form's
   * data (fetched after the dialog opens) has loaded, so gating on the label
   * alone risks clicking a field whose click handler is not yet wired up.
   * Two attempts, not one: this check's own outer retry budget
   * (runChecks()'s `waitForTrue(entry.check, 6000)`) is generally exhausted
   * by the navigation alone (list search + detail view + dialog open all
   * happen before this method is even called), so a single hiccup here would
   * otherwise get no second chance.
   */
  async canOpenEditUserRoleDropdown(): Promise<boolean> {
    await this.dialog()
      .locator('.c-multi-select-dropdown .selected-option-chip-text')
      .first()
      .waitFor({ state: 'visible', timeout: 10000 })
      .catch(() => {});
    for (let attempt = 0; attempt < 2; attempt++) {
      const opened = await this.openRoleDropdown()
        .then(() => true)
        .catch(() => false);
      if (opened) {
        await this.closeAnyPopover();
        return true;
      }
      await this.page.waitForTimeout(500);
    }
    return false;
  }

  // ===========================================================================
  // Settings tab — "Disable User's MFA".
  //
  // CONFIRMED LIVE 2026-08-24: a single MuiSwitch under a "Multifactor
  // Authentication" heading, NOT a row action — corrects
  // GAPS.mfaRowAction's original assumption of a row-menu control. Only the
  // Settings tab renders a switch today, so no extra scoping beyond "the
  // tab's own switch" is needed (revisit if Settings ever grows a second
  // one). Verified only against a target whose MFA is currently OFF, where
  // the switch renders `Mui-disabled` (nothing to turn off, independent of
  // permission) — its rendering when a target's MFA is ON, and whether a
  // revoked permission HIDES vs. DISABLES it, is not yet observed live.
  // ===========================================================================

  private mfaSwitchInput(): Locator {
    return this.page.locator('.MuiSwitch-root input[type="checkbox"]').first();
  }

  async isMfaSwitchVisible(): Promise<boolean> {
    return await UsersPage.isVisible(this.mfaSwitchInput());
  }

  /** Whether the MFA switch is currently interactive (not `Mui-disabled`) — the closest observable signal for whether "Disable User's MFA" is available to the acting user. */
  async isMfaDisableActionAvailable(): Promise<boolean> {
    const input = this.mfaSwitchInput();
    if (!(await UsersPage.isVisible(input))) return false;
    return !(await input.isDisabled().catch(() => true));
  }
}

export type UserDetailTab = 'User Details' | 'Communication' | 'Login History' | 'Settings';
