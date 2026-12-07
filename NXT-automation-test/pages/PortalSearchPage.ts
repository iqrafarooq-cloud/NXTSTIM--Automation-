import { Page, Locator, Request, expect } from '@playwright/test';
import { EMPTY_STATE_HOOK, EMPTY_STATE_TEXT } from '../utils/gridContracts.data';
import {
  PORTAL_SEARCH,
  PortalSearchContract,
  PortalSearchSurface,
  SearchFieldContract,
} from '../utils/portalSearch.data';

/**
 * Every search box in the portal (24 surfaces, utils/portalSearch.data.ts): the sidebar list
 * screens, the generated reports, and the clinic / patient / user detail tabs.
 *
 * Mirrors ReportsPage's "compare against the server's own answer" shape: on the 23 server-side
 * surfaces every search is read from the request the app sent (GET query or POST body) and the
 * response it got, never from the grid's rendering alone - a page-only read cannot tell "the search
 * matched nothing" from "the grid has not refreshed yet". The grid is then checked to AGREE with that
 * answer. Roles filters in the browser, so it is read from the grid and its Total Roles badge.
 *
 * Opening a surface (navigating, generating a report, choosing a tab) is the caller's job, passed in
 * as a function: those flows already live on NavDrawer, ReportsPage, ClinicPage, MonitoringPage and
 * UsersPage, and are reused rather than duplicated here.
 *
 * All selectors below were confirmed live 2026-11-05.
 */

/** One search, as the app performed it. */
export interface SearchOutcome {
  surface: PortalSearchSurface;
  field: string;
  /** What was typed into the box. */
  typed: string;
  /** Whether typing fired a search request (always false for Roles, which filters client-side). */
  requestFired: boolean;
  /** `searchTerm` as sent; null when the request carried none (or there was no request). */
  sentTerm: string | null;
  /** `searchAttribute` as sent; null when none was sent. */
  sentAttribute: string | null;
  /** HTTP status of the answer; null for Roles, or when nothing was sent. */
  status: number | null;
  /** Total matching records, or the Total Roles badge; null when unreadable. */
  total: number | null;
  /** The rows of the first page, as the server returned them (Roles: as the grid shows them). */
  rows: Record<string, unknown>[];
  /** The request's `timezone` parameter, when it carried one (the Users list does). */
  timeZone: string | null;
  /** True when this is a blank search on a surface that shows NOTHING for an empty search. */
  blankState: boolean;
  /** What the search box held after the search had settled. */
  boxValue: string;
  /** Whether the grid ended up agreeing with the answer, and what it showed. */
  gridAgrees: boolean;
  gridState: string;
}

/** One Search By field searched with a value taken from a reference record. */
export interface FieldSearchResult {
  field: string;
  term: string;
  referenceId: string;
  outcome: SearchOutcome;
}

/** The two halves of a "spaces around the value" comparison. */
export interface PaddedSearchPair {
  field: string;
  plain: SearchOutcome;
  padded: SearchOutcome;
}

/** The three readings of a "spaces only" comparison. */
export interface BlankSearchPair {
  unfiltered: SearchOutcome;
  noMatch: SearchOutcome;
  spacesOnly: SearchOutcome;
}

export class PortalSearchPage {
  constructor(private readonly page: Page) {}

  /** The surface being searched; drives the request filter and the fixture's restore-defaults teardown. */
  private surface: PortalSearchSurface | null = null;
  private listening = false;
  /** Every search request the current surface sent, in order. */
  private requests: Request[] = [];
  private pending = new Set<Request>();

  // Results handed from a batching When to its Then (this object is scenario-scoped).
  private fieldResults: FieldSearchResult[] = [];
  private specialResults: SearchOutcome[] = [];
  private paddedPair: PaddedSearchPair | null = null;
  private blankPair: BlankSearchPair | null = null;

  // ===========================================================================
  // Locators
  // ===========================================================================

  /**
   * The search box, matched on its placeholder PREFIX because the caption follows the selected
   * field ("Search for Username" -> "Search for Email") and Time Tracking reads "Search by ...".
   * `:visible` because a detail view keeps other tabs' panels mounted. Scoped to `main` so a
   * filter popover's own "Search Clinics" box (a body-level portal) is never taken for it.
   */
  private searchBox(): Locator {
    return this.page.locator('main input[placeholder^="Search"]:visible').first();
  }

  /**
   * The Search By button. Confirmed live on all 23 surfaces that have one: the first button of the
   * nearest ancestor div that has a button child, i.e. it sits right before the input in one
   * wrapper. Only Patients and Patient Data Report give it a data-testid, so it is reached from the
   * input everywhere. NEVER used on Roles: there the same walk lands on "Create a new role".
   */
  private searchFieldButton(): Locator {
    return this.searchBox().locator('xpath=ancestor::div[button][1]/button[1]');
  }

  /** The open Search By menu - a body-level MUI popover; closed ones stay mounted with aria-hidden. */
  private searchMenu(): Locator {
    return this.page.locator('.MuiPopover-root:not([aria-hidden="true"])').last();
  }

  /** Each option is `<label><input type="radio" value="<attribute>"><span>Label</span></label>`. */
  private searchMenuOptions(): Locator {
    return this.searchMenu().locator('label');
  }

  private gridRows(): Locator {
    return this.page.locator('main .MuiDataGrid-row:visible');
  }

  private emptyState(): Locator {
    return this.page.locator(`main ${EMPTY_STATE_HOOK}:visible`);
  }

  // ===========================================================================
  // Opening a surface
  // ===========================================================================

  private contract(): PortalSearchContract {
    if (!this.surface) throw new Error('No search surface has been opened yet - open one before searching it');
    return PORTAL_SEARCH[this.surface];
  }

  private fieldContract(field: string): SearchFieldContract {
    const contract = this.contract().fields[field];
    if (!contract) {
      throw new Error(
        `"${field}" is not a Search By field of ${this.surface} - utils/portalSearch.data.ts lists ` +
          `${JSON.stringify(Object.keys(this.contract().fields))}`
      );
    }
    return contract;
  }

  /** The placeholder the box should show for `field`. */
  private expectedPlaceholder(field: string): string {
    return this.contract().fixedPlaceholder ?? `Search for ${field}`;
  }

  /** The search request's own parameters: query string for GET, JSON body for POST. */
  private static requestParams(request: Request): Record<string, unknown> {
    if (request.method() === 'GET') return Object.fromEntries(new URL(request.url()).searchParams.entries());
    try {
      return JSON.parse(request.postData() ?? '{}') as Record<string, unknown>;
    } catch {
      return {};
    }
  }

  /**
   * Starts recording the current surface's search requests. Runs before the surface is opened, so
   * its own first load is recorded too. A `pageSize` of 0 is never a search: several screens load
   * `/api/clinic/list?pageSize=0` as a dropdown source, and Clinic Monthly Goal's CSV export is
   * the report endpoint with `pageSize: 0`.
   */
  private startListening(): void {
    if (this.listening) return;
    this.listening = true;
    this.page.on('request', (request) => {
      const contract = this.surface ? PORTAL_SEARCH[this.surface].request : null;
      if (!contract || request.method() !== contract.method) return;
      if (!['fetch', 'xhr'].includes(request.resourceType())) return;
      if (!contract.pathPattern.test(new URL(request.url()).pathname)) return;
      if (String(PortalSearchPage.requestParams(request).pageSize) === '0') return;
      this.requests.push(request);
      this.pending.add(request);
      const settle = () => this.pending.delete(request);
      request.response().then(settle, settle);
    });
  }

  /**
   * Opens a surface through `open` (a NavDrawer / ReportsPage / ClinicPage / ... flow), waits for its
   * search box and grid, then pins the DEFAULT field and an empty term - the list screens persist
   * both per account, and a sibling scenario may have left anything there.
   */
  async openSurface(surface: PortalSearchSurface, open: () => Promise<void>): Promise<void> {
    this.surface = surface;
    this.requests = [];
    this.startListening();
    await open();
    await this.searchBox().waitFor({ state: 'visible', timeout: 90000 });
    await this.waitForGridPainted();
    await this.restoreDefaults();
    console.log(`[PortalSearch] ${surface} opened - field "${await this.getSelectedField()}", empty search`);
  }

  /**
   * Finds the id of the record whose `field` value equals `value` exactly, by searching a list
   * surface opened through `open`, and restores that list's defaults afterwards. Used to reach a
   * detail view by its own address without leaving a term behind in the list's persisted search.
   */
  async lookUpRecordId(
    surface: PortalSearchSurface,
    open: () => Promise<void>,
    field: string,
    value: string
  ): Promise<string> {
    await this.openSurface(surface, open);
    await this.selectSearchField(field);
    const outcome = await this.search(value);
    const contract = this.fieldContract(field);
    const wanted = value.trim().toLowerCase();
    const row = outcome.rows.find((r) => PortalSearchPage.rowValues(r, contract).some((v) => v.trim().toLowerCase() === wanted));
    await this.restoreDefaults();
    if (!row) {
      throw new Error(
        `${surface}: no record whose ${field} is exactly "${value}" (HTTP ${outcome.status}, ${outcome.total} partial match(es)) - ` +
          `set the matching PORTAL_SEARCH_* variable in .env to a record that exists on this environment`
      );
    }
    return String(row.id);
  }

  /** Whether a search of `field` for `value` finds at least one record; restores the defaults after. */
  async hasRecordWith(field: string, value: string): Promise<boolean> {
    await this.selectSearchField(field);
    const outcome = await this.search(value);
    await this.restoreDefaults();
    console.log(`[PortalSearch] ${this.surface}: a "${field}" search for "${value}" found ${outcome.total} record(s) (HTTP ${outcome.status})`);
    return (outcome.total ?? 0) > 0;
  }

  /** Waits for the grid to show either rows or an empty state - a painted box is not a loaded one. */
  private async waitForGridPainted(timeout = 90000): Promise<void> {
    await expect
      .poll(async () => (await this.gridRows().count()) > 0 || (await this.emptyState().count()) > 0, {
        timeout,
        message: `${this.surface}: the grid never showed rows or an empty state`,
      })
      .toBe(true);
  }

  /** Selects the surface's default field and clears the box. Used on open and by the fixture teardown. */
  async restoreDefaults(): Promise<void> {
    if (!this.surface) return;
    const contract = this.contract();
    if (contract.hasFieldDropdown && (await this.getSelectedField()) !== contract.defaultField) {
      await this.selectSearchField(contract.defaultField);
    }
    if ((await this.searchBox().inputValue()) !== '') await this.search('');
  }

  /** True once a surface has been opened in this scenario. */
  hasOpenedSurface(): boolean {
    return this.surface !== null;
  }

  // ===========================================================================
  // Search By dropdown
  // ===========================================================================

  /** The selected field: the Search By button's text, or the fixed field on Roles. */
  async getSelectedField(): Promise<string> {
    const contract = this.contract();
    if (!contract.hasFieldDropdown) return contract.defaultField;
    return ((await this.searchFieldButton().innerText().catch(() => '')) || '').trim();
  }

  async getSearchPlaceholder(): Promise<string> {
    return (await this.searchBox().getAttribute('placeholder')) || '';
  }

  private async closeSearchMenu(): Promise<void> {
    if ((await this.searchMenu().count()) === 0) return;
    await this.page.keyboard.press('Escape');
    await expect(this.page.locator('.MuiPopover-root:not([aria-hidden="true"])')).toHaveCount(0, { timeout: 5000 });
  }

  /** Opens the Search By menu and waits for its options to PAINT, not just the popover. */
  private async openSearchMenu(): Promise<void> {
    await this.searchFieldButton().click();
    await this.searchMenuOptions().first().waitFor({ state: 'visible', timeout: 10000 });
  }

  /** The Search By options, in menu order. */
  async getSearchFieldOptions(): Promise<string[]> {
    if (!this.contract().hasFieldDropdown) return [];
    await this.openSearchMenu();
    const labels = (await this.searchMenuOptions().allInnerTexts()).map((t) => t.trim()).filter(Boolean);
    await this.closeSearchMenu();
    return labels;
  }

  /**
   * Selects a Search By field and waits for the refetch it triggers to land, so that request can
   * never be mistaken for the next search's. The option is matched on its EXACT text - a substring
   * match would let "Name" pick "First Name" (CLAUDE.md's standing rule about option lists).
   */
  async selectSearchField(field: string): Promise<void> {
    const contract = this.contract();
    if (!contract.hasFieldDropdown) {
      if (field !== contract.defaultField) {
        throw new Error(`${this.surface} has no Search By dropdown - its only field is "${contract.defaultField}", not "${field}"`);
      }
      return;
    }
    if ((await this.getSelectedField()) === field) return;
    await this.openSearchMenu();
    const option = this.searchMenu().getByText(field, { exact: true }).first();
    if ((await option.count()) === 0) {
      const offered = (await this.searchMenuOptions().allInnerTexts()).map((t) => t.trim());
      await this.closeSearchMenu();
      throw new Error(`${this.surface}: Search By offers no "${field}" option - it offers ${JSON.stringify(offered)}`);
    }
    await option.click();
    await this.closeSearchMenu();
    await expect(this.searchFieldButton()).toHaveText(field, { timeout: 5000 });
    await expect(this.searchBox()).toHaveAttribute('placeholder', this.expectedPlaceholder(field), { timeout: 5000 });
    await this.waitForSearchQuiet();
  }

  // ===========================================================================
  // Searching
  // ===========================================================================

  /** Waits until no search request has been in flight for 600ms (bounded - reports can be slow). */
  private async waitForSearchQuiet(timeout = 240000): Promise<void> {
    const deadline = Date.now() + timeout;
    let quietSince = this.pending.size === 0 ? Date.now() : 0;
    while (Date.now() < deadline) {
      if (this.pending.size === 0) {
        if (!quietSince) quietSince = Date.now();
        if (Date.now() - quietSince >= 600) return;
      } else {
        quietSince = 0;
      }
      await this.page.waitForTimeout(150);
    }
    throw new Error(`${this.surface}: a search request was still unanswered after ${timeout / 1000}s`);
  }

  /**
   * Types `term` into the search box (replacing what was there) and returns what the app did with
   * it. On a server-side surface, the outcome is read from the LAST search request sent after the
   * typing - a debounced box can send more than one - and from its response. If typing sent no
   * request at all (the app saw nothing to refetch), the outcome reports `requestFired: false` and
   * carries the previous answer, which is what the grid is still showing.
   */
  async search(term: string): Promise<SearchOutcome> {
    const contract = this.contract();
    const field = await this.getSelectedField();
    if (!contract.request) return await this.searchClientSide(field, term);

    await this.waitForSearchQuiet();
    const mark = this.requests.length;
    await this.searchBox().fill(term);
    const fired = await expect
      .poll(() => this.requests.length > mark, { timeout: 5000 })
      .toBe(true)
      .then(() => true)
      .catch(() => false);
    if (fired) await this.waitForSearchQuiet();

    const outcome = await this.readServerOutcome(field, term, fired ? this.requests[this.requests.length - 1] : this.cachedRequestFor(term), fired);
    if (term.trim() === '' && contract.emptySearch === 'nothing') {
      // Patient Data Report: a blank box is no search at all - nothing is listed.
      outcome.blankState = true;
      outcome.total = 0;
      outcome.rows = [];
    }
    await this.checkGridAgrees(outcome);
    outcome.boxValue = await this.searchBox().inputValue();
    return outcome;
  }

  /**
   * The answer the grid shows when typing sent NO request. Some tabs serve a term they have
   * already fetched from cache - measured on User > Communication: clearing the box after a search
   * sent nothing and the grid went back to its first, unfiltered answer. So the grid shows the
   * latest answer for the same trimmed term; failing that, simply the latest answer.
   */
  private cachedRequestFor(term: string): Request | null {
    const wanted = term.trim();
    for (let i = this.requests.length - 1; i >= 0; i -= 1) {
      const sent = PortalSearchPage.requestParams(this.requests[i]).searchTerm;
      if ((typeof sent === 'string' ? sent.trim() : '') === wanted) return this.requests[i];
    }
    return this.requests[this.requests.length - 1] ?? null;
  }

  private emptyOutcome(field: string, typed: string, fired: boolean): SearchOutcome {
    return {
      surface: this.surface!,
      field,
      typed,
      requestFired: fired,
      sentTerm: null,
      sentAttribute: null,
      status: null,
      total: null,
      rows: [],
      timeZone: null,
      blankState: false,
      boxValue: '',
      gridAgrees: false,
      gridState: '',
    };
  }

  private async readServerOutcome(field: string, typed: string, request: Request | null, fired: boolean): Promise<SearchOutcome> {
    const outcome = this.emptyOutcome(field, typed, fired);
    if (!request) return outcome;
    const params = PortalSearchPage.requestParams(request);
    outcome.sentTerm = typeof params.searchTerm === 'string' ? params.searchTerm : null;
    outcome.sentAttribute = typeof params.searchAttribute === 'string' ? params.searchAttribute : null;
    outcome.timeZone = typeof params.timezone === 'string' ? params.timezone : null;
    const response = await request.response().catch(() => null);
    if (!response) return outcome;
    outcome.status = response.status();
    const json = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    const contract = this.contract();
    const rows = json ? PortalSearchPage.rawAt(json, contract.rowsPath) : undefined;
    if (Array.isArray(rows)) outcome.rows = rows as Record<string, unknown>[];
    const total = json ? PortalSearchPage.rawAt(json, contract.totalPath) : undefined;
    outcome.total = typeof total === 'number' ? total : typeof total === 'string' && total !== '' ? Number(total) : null;
    return outcome;
  }

  /**
   * Roles filters in the browser, so there is no request to read: the outcome is the Total Roles
   * badge plus the mounted rows, read once two consecutive reads agree (the filter re-renders
   * asynchronously after typing).
   */
  private async searchClientSide(field: string, term: string): Promise<SearchOutcome> {
    await this.searchBox().fill(term);
    let previous = '';
    let snapshot: { total: number | null; rows: Record<string, unknown>[]; empty: boolean } = { total: null, rows: [], empty: false };
    const deadline = Date.now() + 15000;
    await this.page.waitForTimeout(500);
    while (Date.now() < deadline) {
      snapshot = await this.readRolesGrid();
      const signature = JSON.stringify(snapshot);
      if (signature === previous && (snapshot.rows.length > 0 || snapshot.empty)) break;
      previous = signature;
      await this.page.waitForTimeout(500);
    }
    const outcome = this.emptyOutcome(field, term, false);
    outcome.total = snapshot.total;
    outcome.rows = snapshot.rows;
    outcome.boxValue = await this.searchBox().inputValue();
    outcome.gridAgrees =
      snapshot.total === 0 ? snapshot.empty && snapshot.rows.length === 0 : (snapshot.total ?? 0) > 0 && snapshot.rows.length > 0 && !snapshot.empty;
    outcome.gridState = snapshot.empty ? `empty state, ${snapshot.rows.length} row(s)` : `${snapshot.rows.length} row(s) mounted`;
    return outcome;
  }

  /** Mounted Roles rows (name + description) and the "Total Roles N" badge. Polling-safe: no auto-wait. */
  private async readRolesGrid(): Promise<{ total: number | null; rows: Record<string, unknown>[]; empty: boolean }> {
    const rows = await this.gridRows().evaluateAll((els) =>
      els.map((row) => ({
        id: row.getAttribute('data-id') || '',
        name: ((row.querySelector('[data-field="name"]') as HTMLElement | null)?.innerText || '').trim(),
        description: ((row.querySelector('[data-field="description"]') as HTMLElement | null)?.innerText || '').trim(),
      }))
    );
    const mainText = await this.page.locator('main').evaluateAll((els) => els.map((e) => (e as HTMLElement).innerText).join('\n'));
    const match = mainText.match(/Total\s+Roles\s*(\d+)/i);
    const empty = (await this.emptyState().count()) > 0;
    return { total: match ? Number(match[1]) : null, rows, empty };
  }

  /**
   * Polls until the grid agrees with the server's answer: rows (and no empty state) when it matched
   * something; the shared "Nothing here yet." and no rows when it matched nothing; the surface's own
   * "nothing generated yet" copy for a blank search on Patient Data Report. An error answer has no
   * right grid state, so it is only recorded.
   */
  private async checkGridAgrees(outcome: SearchOutcome): Promise<void> {
    const expectedEmpty = outcome.blankState ? this.contract().emptySearchText ?? EMPTY_STATE_TEXT : EMPTY_STATE_TEXT;
    const read = async () => {
      const rows = await this.gridRows().count();
      const emptyTexts = await this.emptyState().evaluateAll((els) => els.map((e) => (e as HTMLElement).innerText.trim()));
      return { rows, emptyText: emptyTexts[0] ?? null };
    };
    const agrees = (s: { rows: number; emptyText: string | null }) =>
      outcome.total === 0 ? s.rows === 0 && s.emptyText === expectedEmpty : (outcome.total ?? 0) > 0 && s.rows > 0 && s.emptyText === null;
    const answered = outcome.blankState || (outcome.status !== null && outcome.status < 400);
    let state = await read();
    if (answered) {
      const deadline = Date.now() + 20000;
      while (!agrees(state) && Date.now() < deadline) {
        await this.page.waitForTimeout(300);
        state = await read();
      }
    }
    outcome.gridAgrees = answered && agrees(state);
    outcome.gridState = state.emptyText !== null ? `"${state.emptyText}", ${state.rows} row(s)` : `${state.rows} row(s) mounted`;
  }

  // ===========================================================================
  // Row values and matching
  // ===========================================================================

  /** The raw value at a dotted path (no array walking) - for an answer's rows and total. */
  private static rawAt(root: unknown, path: string): unknown {
    return path.split('.').reduce<unknown>((value, key) => (value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined), root);
  }

  /** Every scalar value at `path` on `row` (`a.b` walks objects; `a[].b` collects across an array). */
  private static valuesAt(row: unknown, path: string): string[] {
    let current: unknown[] = [row];
    for (const segment of path.split('.')) {
      const isArray = segment.endsWith('[]');
      const key = isArray ? segment.slice(0, -2) : segment;
      const next: unknown[] = [];
      for (const value of current) {
        if (value === null || typeof value !== 'object') continue;
        const child = (value as Record<string, unknown>)[key];
        if (isArray) {
          if (Array.isArray(child)) next.push(...child);
        } else if (child !== undefined) {
          next.push(child);
        }
      }
      current = next;
    }
    return current.filter((v) => v !== null && v !== undefined && typeof v !== 'object').map((v) => String(v));
  }

  private static rowValues(row: Record<string, unknown>, contract: SearchFieldContract): string[] {
    return contract.paths.flatMap((path) => PortalSearchPage.valuesAt(row, path));
  }

  /** A row's identity: its id path(s) joined (some reports carry no single id). */
  private rowId(row: Record<string, unknown>): string {
    return this.contract().idPaths.map((path) => PortalSearchPage.valuesAt(row, path).join('/')).join('|');
  }

  private static digits(value: string): string {
    return value.replace(/\D/g, '');
  }

  /** `YYYY-MM-DD` (optionally followed by a time) -> `MM-DD-YYYY`; anything else unchanged. */
  private static displayDate(value: string): string {
    const m = value.match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? `${m[2]}-${m[3]}-${m[1]}` : value;
  }

  /** An ISO timestamp as `MM-DD-YYYY` in `timeZone`, or in the browser's zone when none is named. */
  private static displayDateTime(value: string, timeZone: string | null): string {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return value;
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timeZone || undefined,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
    return `${get('month')}-${get('day')}-${get('year')}`;
  }

  /** A field value in the form the search compares against (see SearchFieldKind). */
  private static comparable(value: string, contract: SearchFieldContract, timeZone: string | null): string {
    switch (contract.kind) {
      case 'phone':
        return PortalSearchPage.digits(value);
      case 'date':
        return PortalSearchPage.displayDate(value.trim());
      case 'datetime':
        return PortalSearchPage.displayDateTime(value.trim(), timeZone);
      case 'extension':
        return PortalSearchPage.extensionOf(value);
      default:
        return value.trim().toLowerCase();
    }
  }

  /** "report.final.PDF" -> "pdf"; a bare type ("png") is returned as it is. */
  private static extensionOf(value: string): string {
    const v = value.trim().toLowerCase();
    return v.includes('.') ? v.slice(v.lastIndexOf('.') + 1) : v;
  }

  private static comparableTerm(term: string, contract: SearchFieldContract): string {
    if (contract.kind === 'phone' && PortalSearchPage.digits(term)) return PortalSearchPage.digits(term);
    return contract.kind === 'text' || contract.kind === 'extension' ? term.trim().toLowerCase() : term.trim();
  }

  /** Whether `row` carries `term` in the field, the way the app's search compares it. */
  private static rowMatches(row: Record<string, unknown>, contract: SearchFieldContract, term: string, timeZone: string | null): boolean {
    const needle = PortalSearchPage.comparableTerm(term, contract);
    return PortalSearchPage.rowValues(row, contract).some((v) => PortalSearchPage.comparable(v, contract, timeZone).includes(needle));
  }

  /**
   * A search term derived from a reference row's own value, in the form a user would type it:
   * the longest whitespace-free token of a text value (distinctive, and exercises the CONTAINS
   * match), the last seven digits of a phone, the displayed MM-DD-YYYY of a date.
   */
  private static termFor(row: Record<string, unknown>, contract: SearchFieldContract, timeZone: string | null): string | null {
    const value = PortalSearchPage.rowValues(row, contract).map((v) => v.trim()).find((v) => v !== '' && v !== '-');
    if (!value) return null;
    switch (contract.kind) {
      case 'phone': {
        const digits = PortalSearchPage.digits(value);
        return digits.length >= 7 ? digits.slice(-7) : digits || null;
      }
      case 'date':
        return PortalSearchPage.displayDate(value);
      case 'datetime':
        return PortalSearchPage.displayDateTime(value, timeZone);
      case 'extension':
        return PortalSearchPage.extensionOf(value) || null;
      default: {
        const tokens = value.split(/\s+/).filter(Boolean);
        return [...tokens].sort((a, b) => b.length - a.length)[0] ?? null;
      }
    }
  }

  /** A term no record carries: letters only, so no field's digit-matching can catch it either. */
  private static noMatchTerm(): string {
    const letters = 'abcdefghijklmnop';
    const hex = Date.now().toString(16) + Math.random().toString(16).slice(2, 10);
    return 'zqxj' + Array.from(hex.replace(/[^0-9a-f]/g, '')).map((c) => letters[parseInt(c, 16)]).join('');
  }

  /**
   * The first page of the UNFILTERED list, fetched fresh: a no-match search, then an empty one.
   * Clearing an already-empty box sends nothing, so the no-match step is what forces a request.
   */
  private async unfilteredAnswer(): Promise<{ noMatch: SearchOutcome; unfiltered: SearchOutcome }> {
    const noMatch = await this.search(PortalSearchPage.noMatchTerm());
    const unfiltered = await this.search('');
    return { noMatch, unfiltered };
  }

  /**
   * Records to take search values from: the unfiltered first page, or - where an empty search lists
   * nothing (Patient Data Report) - the answer to the surface's seed term under its default field.
   * Leaves the box empty.
   */
  private async referenceAnswer(): Promise<SearchOutcome> {
    const contract = this.contract();
    if (contract.emptySearch === 'everything') return (await this.unfilteredAnswer()).unfiltered;
    const field = await this.getSelectedField();
    await this.selectSearchField(contract.defaultField);
    const seeded = await this.search(contract.referenceSeed ?? 'a');
    await this.search('');
    await this.selectSearchField(field);
    return seeded;
  }

  /**
   * A record carrying a `field` value to search for, with the time zone its answer was read in.
   * Taken from the reference answer when any of its records has one; otherwise found by searching
   * that field for a few common characters - measured on Patient > Communications, where none of
   * the first ten communications carries a Ticket Number although later ones do. Leaves the box
   * empty with `field` selected.
   */
  private async referenceRowFor(
    field: string,
    reference: SearchOutcome
  ): Promise<{ row: Record<string, unknown>; timeZone: string | null } | null> {
    const contract = this.fieldContract(field);
    const fromReference = reference.rows.find((r) => PortalSearchPage.termFor(r, contract, reference.timeZone));
    if (fromReference) return { row: fromReference, timeZone: reference.timeZone };
    await this.selectSearchField(field);
    for (const seed of ['e', 'a', '1', '0', '-']) {
      const seeded = await this.search(seed);
      const row = seeded.rows.find((r) => PortalSearchPage.termFor(r, contract, seeded.timeZone));
      if (row) {
        await this.search('');
        console.log(`[PortalSearch] ${this.surface}: no "${field}" value on the first page - took one from a search for "${seed}"`);
        return { row, timeZone: seeded.timeZone };
      }
    }
    await this.search('');
    return null;
  }

  // ===========================================================================
  // Search By field verifications
  // ===========================================================================

  /** Asserts the default field and the placeholder that names it. */
  async verifyDefaultField(expected: string): Promise<void> {
    const actual = await this.getSelectedField();
    const placeholder = await this.getSearchPlaceholder();
    const expectedPlaceholder = this.expectedPlaceholder(expected);
    console.log(`[Verify] ${this.surface} default Search By field - Expected: "${expected}" ("${expectedPlaceholder}") Actual: "${actual}" ("${placeholder}")`);
    if (actual !== expected || placeholder !== expectedPlaceholder) {
      throw new Error(`${this.surface}: expected the search to open on "${expected}" ("${expectedPlaceholder}"), got "${actual}" ("${placeholder}")`);
    }
  }

  /**
   * Asserts the Search By menu offers exactly `expected`, in order, and that choosing each option
   * selects it and labels the box accordingly. Restores the default field afterwards.
   */
  async verifySearchFieldsOffered(expected: string[]): Promise<void> {
    const actual = await this.getSearchFieldOptions();
    console.log(`[Verify] ${this.surface} Search By options - Expected: "${expected.join(', ')}" Actual: "${actual.join(', ')}"`);
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      throw new Error(`${this.surface}: Search By offers ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
    }
    const relabelFailures: string[] = [];
    for (const field of expected) {
      await this.selectSearchField(field);
      const placeholder = await this.getSearchPlaceholder();
      const selected = await this.getSelectedField();
      const expectedPlaceholder = this.expectedPlaceholder(field);
      console.log(`[Verify] ${this.surface} Search By "${field}" - Expected: placeholder "${expectedPlaceholder}", button "${field}" Actual: "${placeholder}", "${selected}"`);
      if (placeholder !== expectedPlaceholder || selected !== field) relabelFailures.push(`"${field}" -> placeholder "${placeholder}", button "${selected}"`);
    }
    await this.restoreDefaults();
    if (relabelFailures.length) {
      throw new Error(`${this.surface}: ${relabelFailures.length} Search By option(s) did not take effect:\n  ${relabelFailures.join('\n  ')}`);
    }
  }

  /** Asserts the data contract names the same fields as the feature file, so the two cannot drift. */
  verifyContractMatches(expected: string[]): void {
    const contracted = Object.keys(this.contract().fields);
    console.log(`[Verify] ${this.surface} contract fields - Expected: "${expected.join(', ')}" Actual: "${contracted.join(', ')}"`);
    if (JSON.stringify(contracted) !== JSON.stringify(expected)) {
      throw new Error(
        `utils/portalSearch.data.ts lists ${JSON.stringify(contracted)} for ${this.surface} but the feature file expects ` +
          `${JSON.stringify(expected)} - update whichever is stale`
      );
    }
  }

  /**
   * Searches every Search By field with a value taken from the first reference record that has one,
   * and banks each outcome for verifyEveryFieldSearch(). The reference records are read off the
   * server's own answer, so every term is something the app really holds.
   */
  async searchByEveryField(): Promise<void> {
    const reference = await this.referenceAnswer();
    if (reference.rows.length === 0) {
      throw new Error(
        `${this.surface}: the reference answer listed no records (HTTP ${reference.status}, total ${reference.total}), ` +
          `so there is no value to search for - point the surface's PORTAL_SEARCH_* setting at a record with data`
      );
    }
    this.fieldResults = [];
    for (const [field, contract] of Object.entries(this.contract().fields)) {
      const found = await this.referenceRowFor(field, reference);
      if (!found) {
        throw new Error(
          `${this.surface}: no record carries a "${field}" value at ${JSON.stringify(contract.paths)}, on the first page or ` +
            `in a search for common characters - either the field mapping in utils/portalSearch.data.ts is wrong or the records hold no such data`
        );
      }
      const { row } = found;
      const term = PortalSearchPage.termFor(row, contract, found.timeZone)!;
      await this.selectSearchField(field);
      const outcome = await this.search(term);
      this.fieldResults.push({ field, term, referenceId: this.rowId(row), outcome });
      await this.search('');
    }
    await this.restoreDefaults();
  }

  /**
   * For every field searched: the request named that field and carried the term, the answer was
   * a success, it found the reference record, every record it returned carries the term in that
   * field, and the grid agrees. Every field is checked before failing, listing all failures.
   */
  verifyEveryFieldSearch(): void {
    if (this.fieldResults.length === 0) throw new Error('No Search By field searches were recorded - run them first');
    const failures: string[] = [];
    for (const { field, term, referenceId, outcome } of this.fieldResults) {
      const contract = this.fieldContract(field);
      const misses = outcome.rows.filter((row) => !PortalSearchPage.rowMatches(row, contract, term, outcome.timeZone));
      const found = outcome.rows.some((row) => this.rowId(row) === referenceId);
      console.log(
        `[Verify] ${this.surface} search by "${field}" for "${term}" - Expected: HTTP 2xx, searchAttribute "${contract.attribute}", ` +
          `record ${referenceId} listed, every row's ${field} containing "${term}", grid agreeing ` +
          `Actual: HTTP ${outcome.status}, searchAttribute "${outcome.sentAttribute}", searchTerm ${JSON.stringify(outcome.sentTerm)}, ` +
          `total ${outcome.total}, record ${found ? 'listed' : 'MISSING'}, ${misses.length} of ${outcome.rows.length} row(s) not containing it, grid ${outcome.gridState}`
      );
      const problems: string[] = [];
      if (!outcome.requestFired) problems.push('typing sent no search request');
      if (outcome.status === null || outcome.status >= 400) problems.push(`answered HTTP ${outcome.status}`);
      if (outcome.sentAttribute !== contract.attribute) problems.push(`sent searchAttribute "${outcome.sentAttribute}", expected "${contract.attribute}"`);
      if ((outcome.sentTerm ?? '').trim() !== term) problems.push(`sent searchTerm ${JSON.stringify(outcome.sentTerm)}`);
      if (!found) problems.push(`reference record ${referenceId} not in the results (total ${outcome.total})`);
      if (misses.length) problems.push(`${misses.length} row(s) do not contain it: ${misses.slice(0, 3).map((r) => this.rowId(r)).join(', ')}`);
      if (!outcome.gridAgrees) problems.push(`grid shows ${outcome.gridState} for total ${outcome.total}`);
      if (problems.length) failures.push(`"${field}" = "${term}": ${problems.join('; ')}`);
    }
    if (failures.length) {
      throw new Error(`${this.surface}: ${failures.length} of ${this.fieldResults.length} Search By field search(es) failed:\n  ${failures.join('\n  ')}`);
    }
  }

  // ===========================================================================
  // Special characters
  // ===========================================================================

  /** Searches `field` for each term in turn, banking each outcome for verifySpecialCharacterSearches(). */
  async searchForEach(field: string, terms: string[]): Promise<void> {
    await this.selectSearchField(field);
    this.specialResults = [];
    for (const term of terms) {
      this.specialResults.push(await this.search(term));
    }
  }

  /**
   * A special character is SEARCH TEXT, not syntax. For every term: the box still holds exactly
   * what was typed, the server answered without an error, every record returned carries the term
   * literally in the searched field, and the grid shows those records or "Nothing here yet.". A
   * wildcard-style match (e.g. "_" or "%" listing records that do not contain it) fails here,
   * because to the user it is a search returning results that do not contain what they typed.
   */
  verifySpecialCharacterSearches(): void {
    if (this.specialResults.length === 0) throw new Error('No special-character searches were recorded - run them first');
    const failures: string[] = [];
    for (const outcome of this.specialResults) {
      const contract = this.fieldContract(outcome.field);
      const misses = outcome.rows.filter((row) => !PortalSearchPage.rowMatches(row, contract, outcome.typed, outcome.timeZone));
      console.log(
        `[Verify] ${this.surface} "${outcome.field}" search for ${JSON.stringify(outcome.typed)} - Expected: no error, box keeps the term, ` +
          `every row containing it literally, grid agreeing Actual: ${outcome.status === null ? 'client-side' : `HTTP ${outcome.status}`}, ` +
          `sent ${JSON.stringify(outcome.sentTerm)}, box ${JSON.stringify(outcome.boxValue)}, total ${outcome.total}, ` +
          `${misses.length} of ${outcome.rows.length} row(s) not containing it, grid ${outcome.gridState}`
      );
      const problems: string[] = [];
      if (outcome.boxValue !== outcome.typed) problems.push(`the box holds ${JSON.stringify(outcome.boxValue)}`);
      if (this.contract().request) {
        if (!outcome.requestFired) problems.push('typing sent no search request');
        if (outcome.status === null || outcome.status >= 400) problems.push(`answered HTTP ${outcome.status}`);
        if (outcome.sentTerm !== outcome.typed) problems.push(`sent searchTerm ${JSON.stringify(outcome.sentTerm)}`);
      }
      if (misses.length) {
        const sample = misses.slice(0, 3).map((r) => `${this.rowId(r) || '?'} ${JSON.stringify(PortalSearchPage.rowValues(r, contract).join(' | '))}`);
        problems.push(`${misses.length} returned row(s) do not contain it (e.g. ${sample.join('; ')})`);
      }
      if (!outcome.gridAgrees) problems.push(`grid shows ${outcome.gridState} for total ${outcome.total}`);
      if (problems.length) failures.push(`${JSON.stringify(outcome.typed)}: ${problems.join('; ')}`);
    }
    if (failures.length) {
      throw new Error(
        `${this.surface}: ${failures.length} of ${this.specialResults.length} special-character search(es) were not handled as literal text:\n  ${failures.join('\n  ')}`
      );
    }
  }

  // ===========================================================================
  // Spaces
  // ===========================================================================

  /**
   * Searches `field` for a value taken from a reference record, clears, then searches the same value
   * wrapped in spaces. Clearing in between matters: on a surface that trims, re-typing the same
   * trimmed term sends nothing, and the comparison would read the first answer twice.
   */
  async searchWithAndWithoutSurroundingSpaces(field: string): Promise<void> {
    const contract = this.fieldContract(field);
    await this.selectSearchField(field);
    const reference = await this.referenceAnswer();
    const found = await this.referenceRowFor(field, reference);
    if (!found) throw new Error(`${this.surface}: no record carries a "${field}" value to search for`);
    await this.selectSearchField(field);
    const term = PortalSearchPage.termFor(found.row, contract, found.timeZone)!;
    const plain = await this.search(term);
    await this.search('');
    const padded = await this.search(`   ${term}   `);
    this.paddedPair = { field, plain, padded };
  }

  /** The padded search lists exactly what the plain one did: same total, same first-page records. */
  verifySurroundingSpacesIgnored(): void {
    if (!this.paddedPair) throw new Error('No padded search was recorded - run it first');
    const { field, plain, padded } = this.paddedPair;
    const ids = (o: SearchOutcome) => o.rows.map((r) => this.rowId(r) || String(r.name ?? '')).join(',');
    console.log(
      `[Verify] ${this.surface} "${field}" search ${JSON.stringify(padded.typed)} vs ${JSON.stringify(plain.typed)} - Expected: same total and records, no error ` +
        `Actual: total ${padded.total} vs ${plain.total}, records [${ids(padded)}] vs [${ids(plain)}], ` +
        `status ${padded.status ?? 'client-side'}, sent ${JSON.stringify(padded.sentTerm)}, grid ${padded.gridState}`
    );
    const problems: string[] = [];
    if (plain.total === null || plain.total < 1) problems.push(`the plain search for ${JSON.stringify(plain.typed)} found nothing (total ${plain.total}), so the comparison proves nothing`);
    if (padded.status !== null && padded.status >= 400) problems.push(`the padded search was answered HTTP ${padded.status}`);
    if (this.contract().request && !padded.requestFired) problems.push('the padded search sent no request after the box was cleared');
    if (padded.total !== plain.total) problems.push(`total ${padded.total} with spaces vs ${plain.total} without`);
    if (ids(padded) !== ids(plain)) problems.push(`different records listed: [${ids(padded)}] vs [${ids(plain)}]`);
    if (!padded.gridAgrees) problems.push(`grid shows ${padded.gridState} for total ${padded.total}`);
    if (problems.length) throw new Error(`${this.surface}: leading/trailing spaces changed the "${field}" search: ${problems.join('; ')}`);
  }

  /**
   * Notes what an empty search shows, narrows the list with a no-match term, then replaces the term
   * with spaces only. Starting from a NARROWED list is what makes the check able to fail: from an
   * empty box, an app that ignored the spaces and one that searched for them could look identical.
   */
  async searchForOnlySpaces(): Promise<void> {
    const { noMatch, unfiltered } = await this.unfilteredAnswer();
    const narrowed = await this.search(noMatch.typed);
    const spacesOnly = await this.search('     ');
    this.blankPair = { unfiltered, noMatch: narrowed, spacesOnly };
  }

  /**
   * Spaces alone are no search at all: no error, and the surface shows what an empty search shows -
   * the full list (at least the unfiltered total; a sibling scenario may add records meanwhile, never
   * remove them), or on Patient Data Report its "nothing generated yet" state.
   */
  verifyOnlySpacesListsEverything(): void {
    if (!this.blankPair) throw new Error('No spaces-only search was recorded - run it first');
    const { unfiltered, noMatch, spacesOnly } = this.blankPair;
    const listsEverything = this.contract().emptySearch === 'everything';
    console.log(
      `[Verify] ${this.surface} spaces-only search - Expected: no error, ${listsEverything ? `total >= ${unfiltered.total} (the unfiltered list), rows shown` : `"${this.contract().emptySearchText}" as for an empty search`} ` +
        `Actual: ${spacesOnly.status === null ? 'no answer read' : `HTTP ${spacesOnly.status}`}, sent ${JSON.stringify(spacesOnly.sentTerm)}, ` +
        `total ${spacesOnly.total} (narrowed list beforehand: ${noMatch.total}), grid ${spacesOnly.gridState}`
    );
    const problems: string[] = [];
    if (noMatch.total !== 0) problems.push(`the no-match term ${JSON.stringify(noMatch.typed)} unexpectedly matched ${noMatch.total} record(s), so the list was never narrowed`);
    if (spacesOnly.requestFired && spacesOnly.status !== null && spacesOnly.status >= 400) problems.push(`the server answered HTTP ${spacesOnly.status}`);
    if (listsEverything) {
      if (unfiltered.total === null || unfiltered.total < 1) problems.push(`the unfiltered list could not be read (total ${unfiltered.total})`);
      if (spacesOnly.total === null || unfiltered.total === null || spacesOnly.total < unfiltered.total) {
        problems.push(`total ${spacesOnly.total}, expected the full list (${unfiltered.total})`);
      }
    }
    if (!spacesOnly.gridAgrees) problems.push(`grid shows ${spacesOnly.gridState}`);
    if (problems.length) throw new Error(`${this.surface}: a spaces-only search did not behave like an empty search: ${problems.join('; ')}`);
  }
}
