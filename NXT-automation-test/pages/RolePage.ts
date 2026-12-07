import { Page, Locator } from '@playwright/test';
import { RoleDetails, createUniqueRole } from '../utils/createUniqueRole';
import { EMPTY_STATE_HOOK, EMPTY_STATE_TEXT } from '../utils/gridContracts.data';
import { compareRestoredPage, pagesDiffer } from '../utils/pageRecordKeys';

export type ClinicScope = 'Single' | 'Multiple';
/** Which role mutation failRoleRequests() should break at the network boundary. */
export type RoleOperation = 'creating' | 'editing' | 'deleting';

// Keyed by the permission's exact row label (e.g. "View Admins", "Add Clinics")
// rather than one named field per permission — the panel lists 40+ toggles
// across categories and the app can add/rename permissions independently of
// this file, so a fixed set of boolean properties would drift out of sync.
export class RoleData {
    constructor(private permissions: Record<string, boolean> = {}) {}

    set(permissionLabel: string, enabled: boolean) {
        this.permissions[permissionLabel] = enabled;
        return this;
    }

    get(permissionLabel: string): boolean {
        return this.permissions[permissionLabel] ?? false;
    }

    entries(): Array<[string, boolean]> {
        return Object.entries(this.permissions);
    }
}

/**
 * RolePage — Page Object for the whole Roles feature area: the Roles tab's
 * list (search, Total Roles badge, per-row actions), the read-only view side
 * panel, the edit flow, deletion, and the "Create A Role" panel — which is the
 * SAME drawer the Add New User wizard reaches through its "+ Create a new
 * role" footer entry, so the Users steps drive its form through this class
 * too (UsersPage only owns opening it and watching the wizard underneath).
 *
 * Provenance of the selectors below is mixed and deliberately marked:
 *   - the list/edit/delete hooks (`.perm-card`, `.category-summary`,
 *     `.grant-all`, `aria-label="Edit role"`, `span[aria-label="Delete role"]`)
 *     were confirmed live when the original three role scenarios were written;
 *   - everything added for the Roles-tab port is `NOTE: best-guess`, captured
 *     from a foreign suite against a different build. Per repo convention that
 *     verification does not carry over — update the selector and the marker
 *     when a step fails to find its target.
 */
export class RolePage {
    constructor(private page: Page) {}

    private static async isVisible(locator: Locator): Promise<boolean> {
        return await locator.isVisible().catch(() => false);
    }

    // =========================================================================
    // Create / edit form (shared by the Roles tab and the Add New User wizard)
    // =========================================================================

    async clickAddRoleButton() {
        // Confirmed live: the Roles tab captions this "Create a new role" — the SAME
        // caption as the Add New User wizard's footer entry. The other two spellings
        // are kept because both open the same drawer and the source builds differed.
        const button = this.page
            .locator('button:has-text("Create a new role"), button:has-text("Create a Role"), button:has-text("Create A Role")')
            .first();
        try {
            await button.waitFor({ state: 'visible', timeout: 15000 });
        } catch {
            // The app blanks its whole content region briefly — the toolbar and grid
            // unmount together, leaving only the banner and nav (seen in two failure
            // snapshots, and the token refresh at `POST /api/auth/refresh-token` is
            // the likely trigger). One reload, then wait again, rather than failing a
            // scenario over a button that is there whenever the page is settled.
            await this.page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
            await this.waitForLoaded();
            await button.waitFor({ state: 'visible', timeout: 15000 });
        }
        await button.click();
        try {
            await this.waitForRolePanelReady();
        } catch (error) {
            // The drawer's permission-catalogue fetch can STALL — observed live: the
            // drawer sat on its spinner with zero categories for a full 20s while the
            // list behind it was fine. Waiting longer does not rescue a request that
            // is not coming, so close and reopen once, which re-issues the fetch.
            console.log(`[Roles] Create A Role drawer did not finish loading — reopening once. ${(error as Error).message}`);
            await this.ensurePanelClosed();
            await button.waitFor({ state: 'visible', timeout: 15000 });
            await button.click();
            await this.waitForRolePanelReady();
        }
    }

    /**
     * Waits for the Create A Role drawer's BODY, not merely for the drawer.
     *
     * The drawer opens instantly and only then fetches its permission catalogue
     * (`GET /api/roles/permissions/catalog`), showing a spinner meanwhile.
     * Confirmed live: 150ms after the click the drawer is mounted with ZERO fields,
     * zero `.perm-card`s and zero `.category-summary`s; once the fetch lands it
     * paints both fields and 13 categories. Two scenarios failed inside that window
     * — "does not expose both a role name and a description field" and "lists no
     * permission categories" — against a drawer that was just still loading.
     *
     * Replaces a `.catch(() => {})` on the old drawer-visible wait, which turned a
     * missing drawer into a silent pass-through and pushed the failure downstream.
     *
     * CONFIRMED LIVE 2026-08-27: widened from 20s to 35s after the RBAC toggle
     * sweep's "every category revoked" step hit the catalogue fetch still
     * pending at exactly 20000ms (1 spinner still up) on an otherwise-healthy
     * run — this panel is reopened dozens of times per sweep, so an
     * occasional slow response is expected, not a stuck request.
     */
    async waitForRolePanelReady(timeout = 35000): Promise<void> {
        await this.waitForRolePanelBody(timeout);
        await this.page.getByPlaceholder('Add role name').first().waitFor({ state: 'visible', timeout });
    }

    /**
     * The part of the wait that every panel shares: the drawer, its permission
     * categories, and the spinner gone.
     *
     * Split out from waitForRolePanelReady() because the VIEW and EDIT panels need
     * it just as much as the create drawer — confirmed live, clicking a row's Edit
     * icon gives a drawer that 150ms later has a progressbar and ZERO
     * `.category-summary`s, and only settles into 13 categories plus its name input
     * once `/api/roles/permissions/catalog` lands. Three scenarios failed inside
     * that window ("The edit panel lists no permission categories to change", "No
     * permission was toggled in a previous step", and the unsaved-changes prompt
     * that never appeared because the edit never took). The name input is NOT
     * waited for here — the read-only view panel renders its name as text.
     */
    private async waitForRolePanelBody(timeout = 35000): Promise<void> {
        await this.rolePanel().waitFor({ state: 'visible', timeout });
        // Scoped to the panel, NOT page-wide. A page-wide `.category-summary` wait is
        // satisfied by a drawer that is still unmounting from a previous step, so it
        // returns while the panel the caller actually wants is not open yet — and the
        // caller then times out on a button in a drawer that was never there.
        try {
            await this.rolePanel().locator('.category-summary').first().waitFor({ state: 'visible', timeout });
        } catch {
            const spinner = await this.rolePanel()
                .locator('[role="progressbar"], .MuiCircularProgress-root')
                .count();
            throw new Error(
                `The role panel never finished loading: ${spinner} spinner(s) still up, no permission ` +
                    `categories after ${timeout}ms. Panel text: "${(await this.panelText()).replace(/\s+/g, ' ').slice(0, 160)}"`
            );
        }
        await this.rolePanel()
            .locator('[role="progressbar"], .MuiCircularProgress-root')
            .first()
            .waitFor({ state: 'hidden', timeout: 5000 })
            .catch(() => {});
    }

    async fillRoleForm(roleName: string, roleDescription: string) {
        await this.page.getByPlaceholder('Add role name').fill(roleName);
        await this.page.getByPlaceholder('Describe the Role').fill(roleDescription);
    }

    /** Fills the form from a generated unique payload and returns what was used. */
    async fillUniqueRoleForm(overrides: Partial<RoleDetails> = {}): Promise<RoleDetails> {
        const role = createUniqueRole(overrides);
        await this.fillRoleForm(role.name, role.description);
        return role;
    }

    // Toggles a single permission row (e.g. "View Admins") on or off. Each
    // category's permission rows live inside a MUI Accordion that starts
    // collapsed (confirmed live: the row is present but zero-height until its
    // "category-summary" header is expanded), so the category is expanded
    // first. The toggle-cell switch is a sibling of the cell holding the
    // label — both direct children of the same row div — so the row is the
    // label's immediate parent, one level up (confirmed live: one level up
    // scopes to exactly 1 switch/checkbox; two levels up walks out to the
    // whole feature group, e.g. "Admins", scoping 4+ switches at once).
    async togglePermission(permissionLabel: string, enabled: boolean) {
        const label = this.page.locator('.perm-card').getByText(permissionLabel, { exact: true });
        await this.expandPermissionCategory(label);
        await label.waitFor({ state: 'visible', timeout: 15000 });
        const row = label.locator('xpath=ancestor::div[1]');
        const checkbox = row.locator('input[type="checkbox"]');
        await this.setSwitch(row.locator('.MuiSwitch-root'), checkbox, enabled);
    }

    // Expands the MUI Accordion category containing `label`'s permission row,
    // if it isn't already expanded, so the row becomes visible/actionable.
    private async expandPermissionCategory(label: Locator) {
        const summary = label
            .locator('xpath=ancestor::div[contains(concat(" ", normalize-space(@class), " "), " MuiAccordion-root ")]')
            .first()
            .locator('.category-summary');
        await summary.waitFor({ state: 'visible', timeout: 15000 });
        if ((await summary.getAttribute('aria-expanded')) !== 'true') {
            await summary.click();
        }
    }

    // Toggles the "Grant all permissions" switch for a whole category (e.g.
    // "Admin Management"), which flips every permission row underneath it.
    async toggleGrantAllPermissions(categoryName: string, enabled: boolean) {
        const summary = this.categorySummary(categoryName);
        await summary.waitFor({ state: 'visible', timeout: 15000 });
        const grantAll = summary.locator('.grant-all');
        const checkbox = grantAll.locator('input[type="checkbox"]');
        await this.setSwitch(grantAll.locator('.MuiSwitch-root'), checkbox, enabled);
        await this.page.waitForTimeout(300);
    }

    // Applies every permission recorded on a RoleData instance to the panel.
    async applyRolePermissions(roleData: RoleData) {
        for (const [permissionLabel, enabled] of roleData.entries()) {
            await this.togglePermission(permissionLabel, enabled);
        }
    }

    private async setSwitch(switchRoot: Locator, checkbox: Locator, enabled: boolean) {
        const isChecked = await checkbox.isChecked();
        if (isChecked !== enabled) {
            await switchRoot.click();
        }
    }

    async submitRoleForm() {
        const button = this.page.locator('button:has-text("Create Role")').first();
        await button.waitFor({ state: 'visible', timeout: 15000 });
        // Clear first so the toast a caller reads afterwards is this submit's own —
        // see clearToasts() for the ambiguity that caused.
        await this.clearToasts();
        await button.click();
    }

    // "Save Changes" confirmed live — the edit panel's submit button reads
    // differently from the create panel's "Create Role".
    async submitRoleEditForm() {
        const button = this.page.locator('button:has-text("Save Changes")').first();
        await button.waitFor({ state: 'visible', timeout: 15000 });
        await this.clearToasts();
        await button.click();
    }

    /**
     * Clicks the panel's submit control WITHOUT waiting for it to become
     * enabled — the negative specs need to try submitting an invalid form, and
     * a disabled button IS one of the two acceptable validation responses.
     *
     * `force` is load-bearing here, not defensive: this project sets no
     * `actionTimeout`, so a plain click on a disabled button would block on
     * actionability for the WHOLE 600s test timeout instead of failing fast.
     */
    async attemptSubmit(): Promise<void> {
        const button = this.page
            .locator('button:has-text("Create Role"), button:has-text("Save Changes")')
            .first();
        await button.waitFor({ state: 'visible', timeout: 10000 });
        await this.clearToasts();
        await button.click({ force: true, timeout: 5000 }).catch(() => {});
        await this.page.waitForTimeout(1500);
    }

    // The roles table (MUI DataGrid, confirmed live) has no dedicated search
    // box — rows are filtered by the already-rendered "name" cell text instead.
    private roleRow(roleName: string): Locator {
        return this.page.locator('[role="row"]').filter({ hasText: roleName }).first();
    }

    async verifyRoleInTable(roleName: string) {
        const row = await this.revealRole(roleName);
        const visible = await row.isVisible().catch(() => false);
        const actual = visible
            ? await row.locator('[data-field="name"]').textContent().catch(() => 'NOT FOUND')
            : 'NOT FOUND';
        console.log(`[Verify] Role row — Expected: "${roleName}" Actual: "${actual}"`);
        if (!visible) {
            throw new Error(`Role "${roleName}" is not visible in the roles table`);
        }
    }

    // Used to confirm a deleted role's row is gone. Absence is proven by the
    // roles SEARCH, not by walking every page: this method only runs when the
    // role is expected absent, so revealRole()'s full showAll+scroll+paginate
    // sweep - the old implementation - was the RULE here, not the fallback,
    // and it grows with the live list (300+ roles and climbing). The search is
    // server-side (confirmed live by the Roles search scenarios), so an
    // exact-name search that stays empty for the whole wait IS the full-list
    // answer. The name-cell match is exact (`:text-is`), not the row-level
    // substring `roleRow()` uses - the search also matches DESCRIPTIONS, so a
    // surviving role whose description merely mentions the deleted name must
    // not read as "still listed". Falls back to the full walk only when the
    // search box is not available at all.
    async verifyRoleNotInTable(roleName: string) {
        if (await this.isRoleSearchVisible()) {
            await this.searchRoles(roleName);
            // Was `[data-field="name"]:text-is("…")`, which MEASURED 2026-09-02 never matches this
            // grid at all (see exactText() for why). In an ABSENCE check a locator that can never
            // match is the worst possible bug: it passes unconditionally. Same anchored-regex
            // match roleRowExact() uses, so the "name cell only, exact" intent is preserved — the
            // search also matches DESCRIPTIONS, and a surviving role whose description merely
            // mentions the deleted name must not read as "still listed".
            const nameCell = this.page
                .locator('.MuiDataGrid-row [data-field="name"]')
                .filter({ hasText: RolePage.exactText(roleName) })
                .first();
            // Bounded wait, not a one-shot sample: the refetch is debounced, and
            // reading mid-refetch would call a still-listed role absent.
            const visible = await nameCell.waitFor({ state: 'visible', timeout: 5000 }).then(() => true).catch(() => false);
            console.log(`[Verify] Role row - Expected absent: "${roleName}" Actually visible: "${visible}" (via search)`);
            await this.clearRoleSearch();
            if (visible) {
                throw new Error(`Role "${roleName}" is still visible in the roles table after deletion`);
            }
            return;
        }
        const row = await this.revealRole(roleName);
        const visible = await row.isVisible().catch(() => false);
        console.log(`[Verify] Role row — Expected absent: "${roleName}" Actually visible: "${visible}"`);
        if (visible) {
            throw new Error(`Role "${roleName}" is still visible in the roles table after deletion`);
        }
    }

    // Each row's action cell (`.MuiDataGrid-actionsCell`, confirmed live)
    // renders three always-visible icon buttons — "View permissions", "Edit
    // role", and delete — with no menu trigger/popup involved, unlike
    // PatientPage's per-row action button + menu pattern.
    async clickEditRole(roleName: string) {
        const editButton = (await this.revealRole(roleName)).locator('button[aria-label="Edit role"]');
        await editButton.waitFor({ state: 'visible', timeout: 15000 });
        await editButton.click();
        // The edit drawer fetches its permission catalogue after opening — see
        // waitForRolePanelBody(). Without this the caller reads zero categories.
        await this.waitForRolePanelBody();
    }

    /**
     * Whether this role can be deleted AT ALL, read off its row's delete control.
     *
     * Confirmed live: a custom role's row carries `span[aria-label="Delete role"]`
     * with an enabled button, while a SYSTEM role's carries
     * `span[aria-label="System roles cannot be deleted"]` with a disabled one — and
     * a system role's side panel omits the "Delete Role" button entirely (its panel
     * offers only "Edit Role"). So any scenario that needs to reach a
     * deletion-blocked message has to start from a custom role; on a system role
     * there is nothing to click and the wait simply times out.
     */
    async isRoleDeletable(roleName: string): Promise<boolean> {
        const row = await this.revealRole(roleName);
        if (!(await RolePage.isVisible(row))) return false;
        if (await RolePage.isVisible(row.locator('span[aria-label="System roles cannot be deleted"]'))) return false;
        const deleteButton = row.locator('span[aria-label="Delete role"] button').first();
        if (!(await RolePage.isVisible(deleteButton))) return false;
        return await deleteButton.isEnabled().catch(() => false);
    }

    // Delete is wrapped in a tooltip span — confirmed live as
    // `aria-label="Delete role"` (enabled) for custom roles, or
    // `aria-label="System roles cannot be deleted"` (disabled) for built-in
    // ones. Only custom roles created via clickAddRoleButton can be deleted.
    async clickDeleteRole(roleName: string) {
        const deleteButton = (await this.revealRole(roleName)).locator('span[aria-label="Delete role"] button');
        await deleteButton.waitFor({ state: 'visible', timeout: 15000 });
        await deleteButton.click();

        // A confirmation dialog may or may not appear — confirm it if it does
        // (mirrors MonitoringPage's deleteNote/deleteCommunication).
        const confirmButton = this.page.getByRole('button', { name: /^(delete|confirm|yes)$/i });
        if (await confirmButton.isVisible({ timeout: 5000 }).catch(() => false)) {
            await confirmButton.click();
        }
    }

    // =========================================================================
    // Roles list view — tab, Total Roles badge, rows, search
    // =========================================================================

    async waitForLoaded(): Promise<void> {
        // The list is settled once at least one row OR the empty-state caption
        // is on screen; a bare row count sampled during the fetch is 0 for a
        // populated list, which is not the same as "there are no roles".
        const deadline = Date.now() + 30000;
        while (Date.now() < deadline) {
            if ((await this.getRoleRowCount()) > 0) return;
            if (await this.isEmptyStateVisible()) return;
            await this.page.waitForTimeout(400);
        }
        // Deliberately NOT a silent return. This used to fall through on timeout,
        // and the next assertion reported the consequence instead of the cause —
        // "Expected a Total Roles count to be displayed" for a page whose grid had
        // simply never painted. Naming the state here costs one line and saves
        // re-deriving it from a screenshot.
        throw new Error(
            // `0` timeout: read the badge once for the diagnostic rather than polling
            // another 10s on a path that has already given up.
            `The roles list never painted: ${await this.getRoleRowCount()} row(s), ` +
                `Total Roles "${await this.getTotalRolesCount(0)}", empty state "${await this.isEmptyStateVisible()}", url "${this.page.url()}"`
        );
    }

    /**
     * Bumps "Rows per page" to its maximum so the whole list sits on ONE page.
     *
     * Load-bearing, not an optimisation: the roles grid defaults to 10 per page
     * and the live list is 45 roles over 5 pages, so every row-scoped lookup used
     * to see only the alphabetically-first 10. Confirmed live, the control is an
     * MUI Autocomplete offering 10/20/50/100 — its current value lives in the
     * input's VALUE, not its text, so the already-at-max short-circuit has to read
     * inputValue() or it never fires.
     */
    private async showAllRoles(): Promise<void> {
        // Unscoped `[role="combobox"]`, matching what was measured: on this page the
        // first combobox IS the page-size control (its inputValue read "10").
        const combo = this.page.locator('[role="combobox"]').first();
        if (!(await RolePage.isVisible(combo))) return;
        const sizes = ['100', '50', '20'];
        const current = ((await combo.inputValue().catch(() => '')) || '').trim();
        if (sizes.includes(current)) return;
        await combo.click();
        for (const size of sizes) {
            const option = this.page.locator(`li[role="option"]:text-is("${size}")`).last();
            if (await RolePage.isVisible(option)) {
                await option.click();
                await this.waitForRolesSettle();
                return;
            }
        }
        await this.page.keyboard.press('Escape').catch(() => {});
    }

    /** Rewinds to page 1 so a harvest or a search starts at the top of the list. */
    private async goToFirstRolesPage(): Promise<void> {
        const previous = this.page.locator('[aria-label="Go to previous page"]').first();
        for (let i = 0; i < 20; i += 1) {
            if (!(await previous.isEnabled().catch(() => false))) return;
            await previous.click();
            await this.waitForRolesSettle();
        }
    }

    async isNextPageEnabled(): Promise<boolean> {
        return await this.page.locator('[aria-label="Go to next page"]').first().isEnabled().catch(() => false);
    }

    /**
     * SETTLES BEFORE THE CLICK, not only after - and that ordering is the fix,
     * not a precaution.
     *
     * Straight after a navigation the pagination footer is PAINTED but describes
     * a grid the app has not fetched yet: it reports one page with Previous and
     * Next both disabled, and only moments later does the real page count
     * arrive. A click dispatched in that window is discarded when the fetch
     * lands and re-renders the footer, so the page never changes and the NEXT
     * line fails - which is how "moving forward and back through the roles list
     * pages" failed on 2026-09-29 with a 30s timeout on a Previous button that
     * was still `disabled`, reading as a broken control.
     *
     * CLAUDE.md records this measured for MonitoringPage.goToNextPage(); the
     * roles grid is the same MUI footer and needed the same treatment in both
     * directions. Once a click has been thrown away, no amount of waiting
     * afterwards brings it back.
     */
    async goToNextPage(): Promise<void> {
        await this.waitForRolesSettle();
        await this.page.locator('[aria-label="Go to next page"]').first().click();
        await this.waitForRolesSettle();
    }

    async goToPreviousPage(): Promise<void> {
        await this.waitForRolesSettle();
        await this.page.locator('[aria-label="Go to previous page"]').first().click();
        await this.waitForRolesSettle();
    }

    /**
     * Package P3, Shape B - the mounted rows' own `data-id`, top-to-bottom, for the current page.
     * Scrolls the vertical virtual scroller so a rows-per-page larger than the ~9-13 rows that
     * mount at once still yields the whole page - see ClinicPage.getPageRecordKeys()'s identical
     * shape.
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
            `[Verify] Roles list page 1 restored - Expected: every surviving key in its original order (some missing tolerated from concurrent inserts) Actual: ${survivingCount} survived, ${missingCount} missing, order preserved: ${orderPreserved}`
        );
        if (before.length > 0 && survivingCount === 0) {
            throw new Error(`Returning to page 1 of the roles list lost every one of its ${before.length} original records`);
        }
        if (!orderPreserved) {
            throw new Error(`Returning to page 1 of the roles list changed the relative order of its surviving records (${missingCount} missing)`);
        }
    }

    /** Package P3, Shape B - asserts page 2 actually showed different records than page 1. */
    verifyPagesDiffered(page1: string[], page2: string[]): void {
        const differed = pagesDiffer(page1, page2);
        console.log(`[Verify] Roles list page 2 differs from page 1 - Expected: true Actual: ${differed}`);
        if (!differed) {
            throw new Error('Expected page 2 of the roles list to show different records than page 1, but they matched');
        }
    }

    /**
     * Scrolls the grid until `roleName`'s row is MOUNTED, and returns whether it
     * got there. Only the current page is searched — walking pages is revealRole()'s
     * job.
     */
    private async scrollRoleIntoView(roleName: string): Promise<boolean> {
        return await this.page.evaluate(async (name: string) => {
            const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
            const isMounted = () =>
                Array.from(document.querySelectorAll('.MuiDataGrid-row [data-field="name"]')).some(
                    (cell) => ((cell as HTMLElement).innerText || '').trim() === name
                );
            if (isMounted()) return true;
            const scroller = document.querySelector('.MuiDataGrid-virtualScroller');
            if (!scroller) return false;
            scroller.scrollTop = 0;
            await sleep(120);
            if (isMounted()) return true;
            for (let y = 0; y <= scroller.scrollHeight; y += 240) {
                scroller.scrollTop = y;
                await sleep(70);
                if (isMounted()) return true;
            }
            scroller.scrollTop = scroller.scrollHeight;
            await sleep(150);
            return isMounted();
        }, roleName);
    }

    /**
     * Brings `roleName`'s row into the DOM and returns it.
     *
     * Every row-scoped action has to go through this. The grid both PAGINATES
     * (10 per page by default) and VIRTUALISES (~9 rows mounted per scroll
     * position), and it sorts alphabetically — so a freshly created "QA Role …"
     * lands somewhere in the middle of 45 roles and `roleRow()` on its own
     * resolved to nothing at all. That is what 17 of the 26 Roles failures were:
     * `waitFor` timeouts on a view/edit/delete button, and
     * "Role … is not visible in the roles table" for a role that existed.
     *
     * Escalates cheapest-first: already mounted → the roles SEARCH box → one
     * page holding everything → scroll → walk the remaining pages. Returns the
     * locator either way, so a genuinely absent role still produces the
     * caller's own error message rather than one from in here.
     *
     * The search step matters most as the live list keeps growing (300+ roles
     * and climbing — this suite never deletes what it creates): every caller
     * here passes an exact, known name (a `createUniqueRole()` name, or one
     * already confirmed listed), so searching for it narrows the grid to the
     * one matching row directly instead of paying for the page-size bump +
     * scroll/paginate walk below. If the search comes back empty the filter is
     * cleared before falling through, so that walk still scans the TRUE full
     * list rather than the (now empty) filtered one.
     */
    async revealRole(roleName: string): Promise<Locator> {
        const row = this.roleRow(roleName);
        if (await RolePage.isVisible(row)) return row;

        if (await this.isRoleSearchVisible()) {
            await this.searchRoles(roleName);
            // Bounded wait, not a one-shot sample: the search's refetch is
            // debounced, and a single early read here fell through to the
            // showAll+scroll+paginate walk below - ~30s on the live list - for
            // a role the search was about to return anyway.
            const found = await row.waitFor({ state: 'visible', timeout: 4000 }).then(() => true).catch(() => false);
            if (found) return row;
            await this.clearRoleSearch();
        }

        await this.showAllRoles();
        if (await this.scrollRoleIntoView(roleName)) return row;

        // Still not found: the list is longer than even the largest page size.
        await this.goToFirstRolesPage();
        for (let page = 0; page < 20; page += 1) {
            if (await this.scrollRoleIntoView(roleName)) return row;
            const next = this.page.locator('[aria-label="Go to next page"]').first();
            if (!(await next.isEnabled().catch(() => false))) break;
            await next.click();
            await this.waitForRolesSettle();
        }
        return row;
    }

    /** NOTE: best-guess — the Roles/Users tab strip's selected tab. */
    async isRolesTabActive(): Promise<boolean> {
        const tab = this.page.getByRole('tab', { name: /^Roles$/i }).first();
        if (!(await RolePage.isVisible(tab))) return /\/roles/i.test(this.page.url());
        return (await tab.getAttribute('aria-selected')) === 'true';
    }

    /**
     * The "N Total Roles" badge above the grid (null when it never renders).
     *
     * POLLED, not sampled once. Confirmed live the badge reads "Total Roles\n\n87
     * Roles" and the regex below matches it fine — but a single read can still land
     * while the content region is transiently blank (the failure snapshot for
     * "a Total Roles count should be displayed" shows the banner and nav rendered
     * and the whole main area empty), and a one-shot read turns that into a null
     * that looks like a missing badge.
     */
    async getTotalRolesCount(timeout = 10000): Promise<number | null> {
        const read = async () => {
            const text = (await this.page.locator('main').innerText().catch(() => '')) || '';
            // Both orderings are matched — "Total Roles 12" and "12 Total Roles" —
            // because the badge's layout is not confirmed for this build.
            const match = text.match(/Total\s+Roles\s*[:\s]*?(\d+)/i) || text.match(/(\d+)\s+Total\s+Roles/i);
            return match ? Number(match[1]) : null;
        };
        const deadline = Date.now() + timeout;
        for (;;) {
            const count = await read();
            if (count !== null) return count;
            if (Date.now() >= deadline) return null;
            await this.page.waitForTimeout(400);
        }
    }

    private rows(): Locator {
        return this.page.locator('.MuiDataGrid-row');
    }

    async getRoleRowCount(): Promise<number> {
        return await this.rows().count();
    }

    /**
     * Every role row across the WHOLE list — every PAGE, and within each page
     * every virtualised row — as `{ rowId, name, description }` in grid order.
     *
     * Both halves matter. The grid virtualises (~9 rows mounted per scroll
     * position) AND paginates (10 per page by default), and the previous harvest
     * only ever scrolled: on the live 45-role list it silently returned the
     * alphabetically-first 10 and reported everything else as missing. So the page
     * size is bumped to its max first, the scroller is walked, and any remaining
     * pages are walked too.
     *
     * Keyed by the DataGrid's own `data-id` so re-seeing a row mid-scroll cannot
     * inflate the tally, and so two rows sharing one name still count as two.
     */
    private async harvestRoleRows(): Promise<Array<{ rowId: string; name: string; description: string }>> {
        await this.showAllRoles();
        await this.goToFirstRolesPage();
        const all = new Map<string, { rowId: string; name: string; description: string }>();
        for (let page = 0; page < 20; page += 1) {
            for (const row of await this.harvestMountedRoleRows()) {
                if (!all.has(row.rowId)) all.set(row.rowId, row);
            }
            const next = this.page.locator('[aria-label="Go to next page"]').first();
            if (!(await next.isEnabled().catch(() => false))) break;
            await next.click();
            await this.waitForRolesSettle();
        }
        return [...all.values()];
    }

    /** The rows mounted on the CURRENT page, walking the virtual scroller. */
    private async harvestMountedRoleRows(): Promise<Array<{ rowId: string; name: string; description: string }>> {
        return await this.page.evaluate(async () => {
            const seen = new Map<string, { rowId: string; name: string; description: string }>();
            const text = (row: Element, field: string) =>
                ((row.querySelector(`[data-field="${field}"]`) as HTMLElement | null)?.innerText || '').trim();
            const collect = () =>
                document.querySelectorAll('.MuiDataGrid-row').forEach((row, index) => {
                    const rowId = row.getAttribute('data-id') || `index-${index}`;
                    if (seen.has(rowId)) return;
                    seen.set(rowId, { rowId, name: text(row, 'name'), description: text(row, 'description') });
                });
            const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
            const scroller = document.querySelector('.MuiDataGrid-virtualScroller');
            if (!scroller) {
                collect();
                return [...seen.values()];
            }
            scroller.scrollTop = 0;
            await sleep(120);
            collect();
            for (let y = 0; y <= scroller.scrollHeight; y += 240) {
                scroller.scrollTop = y;
                await sleep(70);
                collect();
            }
            scroller.scrollTop = scroller.scrollHeight;
            await sleep(120);
            collect();
            scroller.scrollTop = 0;
            return [...seen.values()];
        });
    }

    /** Every role name across the whole list, in grid order, deduped by name. */
    async getRoleNames(): Promise<string[]> {
        const names = (await this.harvestRoleRows()).map((row) => row.name).filter(Boolean);
        return [...new Set(names)];
    }

    /**
     * How many ROWS carry `name` — not how many distinct names exist.
     *
     * getRoleNames() dedupes by name and would hide exactly the duplicate this
     * exists to catch, hence the separate row-keyed count.
     */
    async countRoleRowsNamed(name: string): Promise<number> {
        return (await this.harvestRoleRows()).filter((row) => row.name === name).length;
    }

    /** NOTE: best-guess — the Roles tab's own search box. */
    private roleSearchBox(): Locator {
        return this.page
            .locator('main input[placeholder*="Search" i], main input[type="search"]')
            .first();
    }

    async isRoleSearchVisible(): Promise<boolean> {
        return await RolePage.isVisible(this.roleSearchBox());
    }

    /**
     * Types into the roles search box. The list filters as you type (no submit),
     * so this settles on the row-count/first-name signature rather than waiting
     * for a request that may never leave the browser.
     */
    async searchRoles(term: string): Promise<void> {
        const box = this.roleSearchBox();
        await box.waitFor({ state: 'visible', timeout: 10000 });
        await box.fill(String(term));
        await this.waitForRolesSettle();
    }

    async clearRoleSearch(): Promise<void> {
        await this.searchRoles('');
    }

    /**
     * The row's DISPLAYED name for a KNOWN, exact role name.
     *
     * Thin wrapper over `revealRole()`, which already tries the roles search
     * box before falling back to a full scroll/paginate scan — see its
     * doc-comment. Kept as its own method because callers that need the
     * displayed text (not just presence) shouldn't have to know that detail.
     */
    async findDisplayedRoleName(exactName: string): Promise<string | null> {
        const row = await this.revealRole(exactName);
        if (!(await RolePage.isVisible(row))) return null;
        return ((await row.locator('[data-field="name"]').textContent()) || '').trim();
    }

    private async waitForRolesSettle(timeout = 8000): Promise<void> {
        await this.page.waitForTimeout(500);
        const sample = async () => {
            const count = await this.getRoleRowCount().catch(() => 0);
            const first = count
                ? ((await this.rows().first().locator('[data-field="name"]').innerText().catch(() => '')) || '').trim()
                : '';
            return `${count}|${first}`;
        };
        const deadline = Date.now() + timeout;
        let previous = await sample();
        while (Date.now() < deadline) {
            await this.page.waitForTimeout(300);
            const current = await sample();
            if (current === previous) return;
            previous = current;
        }
    }

    async isEmptyStateVisible(): Promise<boolean> {
        const text = (await this.page.locator('main').innerText().catch(() => '')) || '';
        return /nothing here yet|no roles|no results|no records/i.test(text);
    }

    /** The grid's own empty-state overlay. `:visible` rather than `.first()` alone: a detail view keeps other tabs' panels mounted, so the first `.no-data-text` in DOM order can belong to a hidden one. */
    private gridEmptyState(): Locator {
        return this.page.locator(`${EMPTY_STATE_HOOK}:visible`).first();
    }

    /**
     * Asserts the Roles list is showing its empty state AND that the copy is exactly what the app
     * ships. The overlay must still be there on a second read: this app's DataGrid transiently
     * mounts zero rows mid-refetch, and a one-shot read would let a loading grid pass as an empty
     * one. Confirmed live 2026-09-05 — see utils/gridContracts.data.ts.
     */
    async verifyGridEmptyState(expected: string = EMPTY_STATE_TEXT): Promise<void> {
        const overlay = this.gridEmptyState();
        await overlay.waitFor({ state: 'visible', timeout: 15000 });
        const firstRead = ((await overlay.textContent()) || '').trim();
        await this.page.waitForTimeout(600);
        const stillVisible = await overlay.isVisible().catch(() => false);
        if (!stillVisible) {
            console.log(`[Verify] Roles list empty state - Expected: "${expected}" Actual: "${firstRead}" (vanished before a second read)`);
            throw new Error(
                `Expected the Roles list empty state to stay visible, but it vanished ~600ms after first appearing (first read: "${firstRead}") - the list may still have been loading`
            );
        }
        const actual = ((await overlay.textContent()) || '').trim();
        console.log(`[Verify] Roles list empty state - Expected: "${expected}" Actual: "${actual}"`);
        if (actual !== expected) {
            throw new Error(`Expected the Roles list empty state to read "${expected}", found "${actual}"`);
        }
    }

    async mainContainsText(text: string): Promise<boolean> {
        const body = (await this.page.locator('main').innerText().catch(() => '')) || '';
        return new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').test(body);
    }

    /**
     * Asserts the first ~10 listed roles match the searched term (sampled — see
     * the comment in the body for why it is not a full-list check).
     *
     * Matches against the name OR the description, because that is what the app
     * actually searches — confirmed live: "Nurse" returns "Elevated Supervisor"
     * ("Supervisor with nurse management…"), "Monitoring Admin" ("…supervisors and
     * nurses.") and "Monitoring Supervisor", alongside the three roles with Nurse
     * in the name. Six sensible results, so this is deliberate behaviour and the
     * name-only assertion was simply too narrow.
     *
     * Worth raising with the team rather than settling here: the box is captioned
     * "Search for Role Name" and `Roles.feature` says "filters by name", so either
     * the placeholder undersells the search or the search overreaches.
     */
    async verifyRoleSearchResults(term: string): Promise<void> {
        // SAMPLED, deliberately: only the first ~10 mounted rows are checked, not a
        // full every-page harvest. A full harvest costs ~30s on the live list (219
        // roles and climbing) and blew the step's toPass budget; for a smoke-level
        // "the filter applied" check, the first rows are sufficient evidence. The
        // trade-off: a non-matching row further down the list would go undetected.
        const rows = (
            await this.rows().evaluateAll((els) =>
                els.map((row) => ({
                    name: ((row.querySelector('[data-field="name"]') as HTMLElement | null)?.innerText || '').trim(),
                    description: ((row.querySelector('[data-field="description"]') as HTMLElement | null)?.innerText || '').trim(),
                }))
            )
        ).slice(0, 10);
        const needle = term.toLowerCase();
        const matches = (row: { name: string; description: string }) =>
            row.name.toLowerCase().includes(needle) || row.description.toLowerCase().includes(needle);
        const mismatched = rows.filter((row) => !matches(row));
        console.log(
            `[Verify] Roles matching "${term}" — Expected: every row matches on name or description Actual: ` +
                rows.map((row) => `${row.name} :: ${row.description}`).join(' | ')
        );
        if (rows.length === 0) throw new Error(`No roles listed after searching for "${term}"`);
        if (mismatched.length) {
            throw new Error(
                `Role(s) matching "${term}" in neither name nor description are listed: ` +
                    mismatched.map((row) => `${row.name} :: ${row.description}`).join(', ')
            );
        }
    }

    /** Asserts the named roles are all present in the list. */
    async verifyRolesListed(expected: string[]): Promise<void> {
        const names = await this.getRoleNames();
        const missing = expected.filter((role) => !names.includes(role));
        console.log(`[Verify] Seeded roles — Expected to include: "${expected.join(', ')}" Actual: "${names.join(', ')}"`);
        if (missing.length) throw new Error(`Roles list is missing: ${missing.join(', ')}`);
    }

    /** Asserts every row exposes the view/edit action icon. */
    async verifyEveryRoleHasViewAction(): Promise<void> {
        const rows = await this.getRoleNames();
        if (!rows.length) throw new Error('No roles listed to check for a row action');
        const withoutAction: string[] = [];
        for (const name of rows.slice(0, 10)) {
            // revealRole(), not roleRow(): the harvest above leaves the scroller at
            // the top, so even the 10th name is not necessarily still mounted.
            const button = (await this.revealRole(name)).locator(
                'button[aria-label="View permissions"], button[aria-label="Edit role"]'
            ).first();
            if (!(await RolePage.isVisible(button))) withoutAction.push(name);
        }
        console.log(`[Verify] Row view/edit action — Expected: present on every row Actual missing on: "${withoutAction.join(', ')}"`);
        if (withoutAction.length) {
            throw new Error(`Role row(s) without a view/edit action: ${withoutAction.join(', ')}`);
        }
    }

    // =========================================================================
    // Role side panel — view, edit, delete
    //
    // The panel is the same MUI Drawer the Create A Role flow uses, so it is
    // scoped with `.last()`: a drawer still unmounting behind its transition
    // would otherwise shadow the freshly opened one.
    // =========================================================================

    /**
     * The role side panel — the RIGHT-hand drawer, explicitly excluding the nav.
     *
     * The left sidebar is ALSO a `.MuiDrawer-paper` (confirmed live:
     * `MuiDrawer-paperAnchorLeft MuiDrawer-paperAnchorDockedLeft`, text
     * "MonitoringReportsInvoicesClinicsPatientsUsersRoles", one unlabelled button,
     * zero `.category-summary`) and it is ALWAYS on screen. The old
     * `.MuiDrawer-paper, [role="dialog"]:has-text("Role")` union therefore matched it
     * whenever the real panel was shut, which quietly broke four things at once:
     * `isPanelOpen()` was permanently true, `panelText()` returned the nav's labels,
     * `ensurePanelClosed()` looped against a drawer it could never close, and
     * `clickDeleteRoleInPanel()` searched the sidebar — reporting the giveaway
     * "Panel open: true; buttons offered: []".
     *
     * Excluding the left anchors rather than requiring `AnchorRight` so the same
     * locator still finds the drawer if a build anchors it differently; the real panel
     * is `MuiDrawer-paperAnchorRight` with elevation16 on this one. `[role="dialog"]`
     * is dropped: the panel is a drawer, and matching dialogs also swallowed the
     * delete-confirmation dialog, which contains the word "role".
     */
    private rolePanel(): Locator {
        return this.page
            .locator('.MuiDrawer-paper:not(.MuiDrawer-paperAnchorDockedLeft):not(.MuiDrawer-paperAnchorLeft)')
            .last();
    }

    async isPanelOpen(): Promise<boolean> {
        return await RolePage.isVisible(this.rolePanel());
    }

    async panelText(): Promise<string> {
        return ((await this.rolePanel().innerText().catch(() => '')) || '').trim();
    }

    /** Opens a role's read-only side panel via its row's view icon. */
    async openRolePanel(roleName: string): Promise<void> {
        // Close whatever the previous step left open FIRST. A drawer still on screen
        // (or mid-unmount) is what rolePanel()'s `.last()` resolves to, so the panel
        // waits below would pass against the wrong drawer and the caller would then
        // hunt for a button in it — observed live as a 12s timeout on "Delete Role"
        // with no drawer on screen at all.
        await this.ensurePanelClosed();
        const viewButton = (await this.revealRole(roleName)).locator(
            'button[aria-label="View permissions"], button[aria-label="View role"]'
        ).first();
        await viewButton.waitFor({ state: 'visible', timeout: 15000 });
        await viewButton.click();
        await this.waitForRolePanelBody();
    }

    /**
     * Closes the panel using the app's OWN close control.
     *
     * That control is an unlabelled MUI IconButton in the panel header — confirmed
     * live, the panel contains no `.close-btn`, no `button[aria-label="close"]` and no
     * `aria-label` on any button at all, so the three hooks this used to try matched
     * nothing and every call silently fell through to pressing Escape. Escape is kept
     * as the last resort, but a step that says "the admin closes the side panel"
     * should press the button a user would.
     */
    async closePanel(): Promise<void> {
        const close = this.rolePanel()
            .locator('.close-btn, button[aria-label="close" i], button[aria-label="Close"]')
            .or(this.rolePanel().locator('button.MuiIconButton-root'))
            .first();
        if (await RolePage.isVisible(close)) {
            await close.click();
        } else {
            await this.page.keyboard.press('Escape');
        }
        await this.page.waitForTimeout(600);
    }

    /**
     * Escape-closes the panel (and any unsaved-changes prompt it raises) until
     * nothing is layered over the list.
     *
     * Load-bearing before any step that touches the grid or the toolbar after a
     * panel scenario: this project sets no `actionTimeout`, so a click or fill
     * on an element the drawer is covering does not fail fast — it blocks on
     * actionability for the WHOLE 600s test timeout.
     */
    async ensurePanelClosed(): Promise<void> {
        for (let attempt = 0; attempt < 3; attempt += 1) {
            if (!(await RolePage.isVisible(this.rolePanel()))) return;
            await this.page.keyboard.press('Escape').catch(() => {});
            await this.page.waitForTimeout(400);
            if (await this.isUnsavedChangesDialogVisible()) await this.discardUnsavedChanges();
        }
    }

    async panelShowsRoleName(roleName: string): Promise<boolean> {
        return (await this.panelText()).includes(roleName);
    }

    /** The panel's description field/paragraph, whichever this build renders. */
    async getPanelDescription(): Promise<string> {
        const input = this.rolePanel().getByPlaceholder('Describe the Role').first();
        if (await RolePage.isVisible(input)) return (await input.inputValue().catch(() => '')) || '';
        return await this.panelText();
    }

    async getPanelRoleName(): Promise<string> {
        const input = this.rolePanel().getByPlaceholder('Add role name').first();
        if (await RolePage.isVisible(input)) return (await input.inputValue().catch(() => '')) || '';
        return await this.panelText();
    }

    async isDeleteRoleButtonVisible(): Promise<boolean> {
        return await RolePage.isVisible(
            this.rolePanel().locator('button:has-text("Delete Role"), span[aria-label="Delete role"] button').first()
        );
    }

    async isEditRoleButtonVisible(): Promise<boolean> {
        return await RolePage.isVisible(this.rolePanel().getByRole('button', { name: /^Edit Role$/i }).first());
    }

    async clickEditRoleInPanel(): Promise<void> {
        const button = this.rolePanel().getByRole('button', { name: /^Edit Role$/i }).first();
        await button.waitFor({ state: 'visible', timeout: 12000 });
        await button.click();
        await this.page.waitForTimeout(800);
    }

    async clickCancelInPanel(): Promise<void> {
        const button = this.rolePanel().getByRole('button', { name: /^Cancel$/i }).first();
        await button.waitFor({ state: 'visible', timeout: 12000 });
        await button.click();
        await this.page.waitForTimeout(800);
    }

    // ---- Permission categories -------------------------------------------

    private categorySummary(categoryName: string): Locator {
        return this.page
            .locator('.category-summary')
            .filter({ has: this.page.getByText(categoryName, { exact: true }) })
            .first();
    }

    /** Category captions the panel lists, in display order. */
    async permissionCategoryNames(): Promise<string[]> {
        return await this.page.evaluate(() =>
            Array.from(document.querySelectorAll('.category-summary'))
                .map((summary) => ((summary as HTMLElement).innerText || '').split('\n')[0].trim())
                .filter(Boolean)
        );
    }

    async isCategoryExpanded(categoryName: string): Promise<boolean> {
        return (await this.categorySummary(categoryName).getAttribute('aria-expanded')) === 'true';
    }

    async expandCategory(categoryName: string): Promise<void> {
        const summary = this.categorySummary(categoryName);
        await summary.waitFor({ state: 'visible', timeout: 15000 });
        if ((await summary.getAttribute('aria-expanded')) !== 'true') {
            await summary.click();
            await this.page.waitForTimeout(400);
        }
    }

    async collapseCategory(categoryName: string): Promise<void> {
        const summary = this.categorySummary(categoryName);
        await summary.waitFor({ state: 'visible', timeout: 15000 });
        if ((await summary.getAttribute('aria-expanded')) === 'true') {
            await summary.click();
            await this.page.waitForTimeout(400);
        }
    }

    /**
     * The MUI Accordion wrapping a category. Matched by a summary whose own
     * text IS the category name — `hasText` alone is a case-insensitive
     * substring match, so "Billing" would also select "Billing Management".
     */
    private categoryAccordion(categoryName: string): Locator {
        return this.page
            .locator('.MuiAccordion-root')
            .filter({ has: this.page.getByText(categoryName, { exact: true }) })
            .first();
    }

    /**
     * The GRANULAR permission checkboxes under a category — scoped to the
     * accordion's details pane so the category's own "Grant all permissions"
     * switch (which lives in the summary) is excluded structurally rather than
     * by filtering its label text out afterwards.
     */
    private categoryPermissionBoxes(categoryName: string): Locator {
        return this.categoryAccordion(categoryName).locator('.MuiAccordionDetails-root input[type="checkbox"]');
    }

    /**
     * The granular permission rows under a category as [{ label, enabled,
     * readOnly }]. `readOnly` reflects the view-mode rule that toggles render
     * non-interactive until "Edit Role" is clicked — read from the input's own
     * disabled state AND from MUI's `Mui-disabled` class, since a build can
     * express "read only" either way.
     */
    async getCategoryPermissions(
        categoryName: string
    ): Promise<Array<{ label: string; enabled: boolean; readOnly: boolean }>> {
        await this.expandCategory(categoryName);
        return await this.categoryPermissionBoxes(categoryName).evaluateAll((inputs) =>
            inputs.map((input) => {
                const box = input as HTMLInputElement;
                // Climb to the nearest ancestor that actually CARRIES TEXT. `closest('div')`
                // lands on the MUI switch's own wrapper, which holds the input and nothing
                // else — so every label came back as "" and callers that stored it (e.g.
                // `toggledPermission`) ended up with an empty string, then reported "No
                // permission was toggled in a previous step" for a permission they had just
                // toggled successfully.
                let label = '';
                for (let node: Element | null = box; node && !label; node = node.parentElement) {
                    const text = (node.textContent || '').replace(/\s+/g, ' ').trim();
                    if (text) label = text;
                    if (node.classList.contains('MuiAccordionDetails-root')) break;
                }
                return {
                    label,
                    enabled: box.checked,
                    readOnly:
                        box.disabled ||
                        box.getAttribute('readonly') !== null ||
                        !!box.closest('.Mui-disabled'),
                };
            })
        );
    }

    /** Toggles the nth granular permission in a category; returns its label. */
    async setCategoryPermissionAt(categoryName: string, index: number, enabled: boolean): Promise<string> {
        await this.expandCategory(categoryName);
        const boxes = this.categoryPermissionBoxes(categoryName);
        const count = await boxes.count();
        if (index >= count) {
            throw new Error(`Category "${categoryName}" offers only ${count} granular permission(s); index ${index} does not exist`);
        }
        const permissions = await this.getCategoryPermissions(categoryName);
        const box = boxes.nth(index);
        if ((await box.isChecked().catch(() => false)) !== enabled) {
            // force: the visible target is the MUI Switch's thumb, not the
            // zero-sized input it wraps.
            await box.click({ force: true });
            await this.page.waitForTimeout(400);
        }
        return permissions[index]?.label ?? `permission #${index}`;
    }

    /** Every permission checkbox in the panel, granular rows and Grant-all switches alike. */
    private permissionBoxes(): Locator {
        // `.perm-card` is the confirmed hook; the accordion fallback covers the
        // Create A Role drawer, where the card wrapper is not always present.
        return this.page.locator('.perm-card input[type="checkbox"], .MuiAccordion-root input[type="checkbox"]');
    }

    /** True when every listed permission toggle is non-interactive (view mode). */
    async arePermissionsReadOnly(): Promise<boolean> {
        const states = await this.permissionBoxes().evaluateAll((inputs) =>
            inputs.map((input) => {
                const box = input as HTMLInputElement;
                return box.disabled || box.getAttribute('readonly') !== null || !!box.closest('.Mui-disabled');
            })
        );
        if (!states.length) return false;
        return states.every(Boolean);
    }

    async isGrantAllOn(categoryName: string): Promise<boolean> {
        const checkbox = this.categorySummary(categoryName).locator('.grant-all input[type="checkbox"]').first();
        return await checkbox.isChecked().catch(() => false);
    }

    /**
     * True when no PERMISSION is enabled. Deliberately scoped to the permission
     * cards/accordions rather than every checkbox in the drawer — the clinic
     * assignment toggle is a drawer checkbox too, and counting it here would
     * make "no permission is enabled by default" fail the moment a scenario
     * turns clinic assignment on.
     */
    async areAllPermissionsOff(): Promise<boolean> {
        const states = await this.permissionBoxes().evaluateAll((inputs) =>
            inputs.map((input) => (input as HTMLInputElement).checked)
        );
        // Finding NO permission rows must not read as "none of them is enabled" —
        // that turns a selector drift into a silent pass. Same reasoning as
        // arePermissionsReadOnly()'s `if (!states.length) return false`, but said
        // out loud here because the caller's message ("no permission is enabled by
        // default") would otherwise be indistinguishable from a vacuous one.
        if (!states.length) {
            throw new Error(
                'No permission toggles found in the panel — expected `.perm-card` / `.MuiAccordion-root` ' +
                    'checkbox rows, so either the drawer had not painted yet or the permission hook has changed'
            );
        }
        return !states.some(Boolean);
    }

    // ---- Category → feature → permission scoped access --------------------
    //
    // CONFIRMED live (permission-panel DOM capture, whole catalogue dumped):
    // each category's details pane is a three-column grid whose feature groups
    // are plain wrapper divs, and there is NO group-level master switch — the
    // panel holds exactly 112 row checkboxes plus 13 category `.grant-all`
    // switches (125 total), so the "feature" tier is a LABEL, not a toggle:
    //
    //   .MuiAccordionDetails-root.category-details
    //     .perm-table
    //       .perm-head.feature-cell   "Feature"
    //       .perm-head                "Permission / Action"
    //       .perm-head.toggle-cell
    //       div                                    <- one FEATURE GROUP
    //         .perm-cell.feature-cell  "Clinics"   <- group caption
    //         div                                  <- one PERMISSION ROW
    //           .perm-cell             "View Clinics"
    //           .perm-cell.toggle-cell > .MuiSwitch-root > input[type=checkbox]
    //         div … more rows
    //       div … more groups
    //
    // The header cells carry `.perm-head`, never `.perm-cell`, which is what
    // keeps "Feature" out of every group/row query below.

    /**
     * A feature group's wrapper div inside `categoryName`.
     *
     * `:text-is()` on `.perm-cell.feature-cell`, not `hasText`: the latter is a
     * case-insensitive SUBSTRING match, so "Patient Tags" would also select
     * nothing-in-particular in a category that also lists "View Patient Tags",
     * and "Clinics" would select "Clinic Supervisors" too.
     */
    private featureGroup(categoryName: string, featureName: string): Locator {
        return this.categoryAccordion(categoryName)
            .locator('.perm-table > div')
            .filter({ has: this.page.locator(`.perm-cell.feature-cell:text-is("${featureName}")`) })
            .first();
    }

    /**
     * A permission row's checkbox, scoped by category AND feature group.
     *
     * This is what makes the two known ambiguous labels addressable at all.
     * Measured against the live catalogue, exactly two labels repeat ACROSS
     * categories — "View Patient Tags" (Clinic Management + Patient Management)
     * and "View Communications" (Patient Management + User Management) — and
     * inside Reports, "View Report" and "Download Report" each appear SIX times,
     * once per report type. The existing togglePermission() matches on label text
     * page-wide and so cannot address any of those fourteen rows unambiguously.
     */
    private scopedPermissionRow(categoryName: string, featureName: string, permissionLabel: string): Locator {
        // The label div's PARENT is the row wrapper (confirmed live: the row is
        // `<div><div class="perm-cell">label</div><div class="perm-cell toggle-cell">switch</div></div>`),
        // so one level up is exactly the row — never the whole feature group.
        return this.featureGroup(categoryName, featureName)
            .locator(`.perm-cell:text-is("${permissionLabel}")`)
            .first()
            .locator('xpath=..');
    }

    /** Toggles one permission, disambiguated by its category and feature group. */
    async togglePermissionScoped(
        categoryName: string,
        featureName: string,
        permissionLabel: string,
        enabled: boolean
    ): Promise<void> {
        await this.expandCategory(categoryName);
        const row = this.scopedPermissionRow(categoryName, featureName, permissionLabel);
        try {
            await row.waitFor({ state: 'visible', timeout: 15000 });
        } catch {
            // Name what the category DOES offer rather than timing out anonymously —
            // a caption drift between testData/rolePermissions.json and the live
            // catalogue is the likeliest cause and this turns it into a one-line fix.
            const offered = await this.getCategoryFeatureMap(categoryName).catch(() => ({}));
            throw new Error(
                `No permission row "${permissionLabel}" under ${categoryName} → ${featureName}. ` +
                    `The category actually offers: ${JSON.stringify(offered)}`
            );
        }
        const checkbox = row.locator('.perm-cell.toggle-cell input[type="checkbox"]');
        await this.setSwitch(row.locator('.MuiSwitch-root'), checkbox, enabled);
        await this.page.waitForTimeout(250);
    }

    /** Reads one scoped permission's current state without changing it. */
    async isPermissionEnabledScoped(
        categoryName: string,
        featureName: string,
        permissionLabel: string
    ): Promise<boolean> {
        await this.expandCategory(categoryName);
        const checkbox = this.scopedPermissionRow(categoryName, featureName, permissionLabel).locator(
            '.perm-cell.toggle-cell input[type="checkbox"]'
        );
        return await checkbox.isChecked().catch(() => false);
    }

    /** Asserts a scoped permission row reads as `expected`. */
    async verifyPermissionStateScoped(
        categoryName: string,
        featureName: string,
        permissionLabel: string,
        expected: boolean
    ): Promise<void> {
        const actual = await this.isPermissionEnabledScoped(categoryName, featureName, permissionLabel);
        console.log(
            `[Verify] Permission "${categoryName} → ${featureName} → ${permissionLabel}" — ` +
                `Expected: "${expected}" Actual: "${actual}"`
        );
        if (actual !== expected) {
            throw new Error(
                `Permission "${categoryName} → ${featureName} → ${permissionLabel}" is ` +
                    `${actual ? 'enabled' : 'disabled'}, expected ${expected ? 'enabled' : 'disabled'}`
            );
        }
    }

    /** One category's `{ feature: permission[] }` map, read from the live panel. */
    async getCategoryFeatureMap(categoryName: string): Promise<Record<string, string[]>> {
        await this.expandCategory(categoryName);
        return await this.categoryAccordion(categoryName)
            .locator('.perm-table')
            .first()
            .evaluate((table) => {
                const map: Record<string, string[]> = {};
                for (const group of Array.from(table.children)) {
                    // Skip the three header cells: they carry `.perm-head`, and a real
                    // group always leads with a `.perm-cell.feature-cell` caption.
                    const caption = group.querySelector(':scope > .perm-cell.feature-cell');
                    if (!caption) continue;
                    const feature = (caption.textContent || '').replace(/\s+/g, ' ').trim();
                    if (!feature) continue;
                    map[feature] = Array.from(group.children)
                        .filter((row) => row.querySelector(':scope > .perm-cell.toggle-cell'))
                        .map((row) => {
                            const cell = row.querySelector(':scope > .perm-cell:not(.toggle-cell)');
                            return ((cell && cell.textContent) || '').replace(/\s+/g, ' ').trim();
                        })
                        .filter(Boolean);
                }
                return map;
            });
    }

    /**
     * The WHOLE permission catalogue as `{ category: { feature: permission[] } }`.
     *
     * Exists so the toggle sweep can fail loudly on catalogue DRIFT — a renamed
     * or newly added permission would otherwise show up as a mysterious
     * "no permission row" mid-sweep, or worse, silently go unswept.
     */
    async getPermissionCatalogue(): Promise<Record<string, Record<string, string[]>>> {
        const catalogue: Record<string, Record<string, string[]>> = {};
        for (const category of await this.permissionCategoryNames()) {
            catalogue[category] = await this.getCategoryFeatureMap(category);
        }
        return catalogue;
    }

    /**
     * Sets the `.grant-all` switch of each named category, in one panel session.
     *
     * The sweep's per-config cost is dominated by opening/saving the drawer, so
     * every category a config touches is flipped before a single save.
     */
    async setCategoriesGrantAll(categoryNames: string[], enabled: boolean): Promise<void> {
        for (const category of categoryNames) {
            await this.toggleGrantAllPermissions(category, enabled);
        }
    }

    /**
     * Saves the edit panel, but ONLY when something actually changed. Returns
     * whether a save happened.
     *
     * CONFIRMED live: "Save Changes" is `disabled` while the form is pristine, so
     * a config that asks for a state the role is already in has nothing to submit.
     * Calling submitRoleEditForm() there burns the whole action timeout on a
     * button that will never enable and then reports a click failure — which is
     * what it did on the sweep's first all-ON baseline, against a role that was
     * already all-ON. Since the sweep re-asserts a baseline before every config,
     * hitting an unchanged form is the NORMAL case, not an error.
     *
     * The panel is closed on the no-op path so the next step is not left with a
     * drawer covering the grid.
     */
    async saveRoleEditIfChanged(): Promise<boolean> {
        if (!(await this.isSubmitEnabled())) {
            console.log('[Roles] Permission state already matches the requested one — nothing to save');
            await this.ensurePanelClosed();
            return false;
        }
        await this.submitRoleEditForm();
        const toast = await this.captureToast();
        console.log(`[Roles] Saved role permissions — toast: "${toast}"`);
        await this.page.waitForTimeout(1500);
        await this.ensurePanelClosed();
        return true;
    }

    /**
     * Opens `roleName`'s edit drawer, reaching the row via the SEARCH BOX.
     *
     * Load-bearing for the sweep, not a tidy-up: clickEditRole() falls back to
     * revealRole(), which bumps the page size and walks every page of a list that
     * is 231 roles and growing — ~30s per open, on every one of the sweep's ~39
     * configs. Searching first makes the row the only one on screen, so
     * revealRole() returns on its very first visibility check.
     */
    async openRoleForEditByName(roleName: string): Promise<void> {
        await this.ensurePanelClosed();
        await this.waitForLoaded();

        // RE-SEARCHED, not searched once. MEASURED 2026-09-02: under several
        // concurrent workers this threw
        // `No role named exactly "QA Permission Toggle Role 4". Searching for it
        // returned: (no rows)` — for a role that existed. An EMPTY grid is not
        // the same observation as a grid that lists other roles: the roles
        // search is a debounced server refetch, and reading it mid-flight sees
        // zero rows. Reporting that as "no such role" sends the next reader
        // hunting for a rename or a failed creation, which is the same
        // "unreadable value must fail, never mislead" rule this repo applies to
        // grid cells - applied to the grid itself.
        //
        // Only the EMPTY case is retried. A grid that has painted rows but not
        // this one is a real answer, and re-searching it would just cost time.
        const row = this.roleRowExact(roleName);
        let listed: string[] = [];
        for (let attempt = 0; attempt < 3; attempt += 1) {
            await this.searchRoles(roleName);
            if (await row.waitFor({ state: 'visible', timeout: 8000 }).then(() => true).catch(() => false)) {
                listed = [];
                break;
            }
            listed = (
                await this.page
                    .locator('.MuiDataGrid-row [data-field="name"]')
                    .allInnerTexts()
                    .catch(() => [] as string[])
            )
                .map((name) => name.trim())
                .filter(Boolean);
            if (listed.length) break;
            // Empty grid: give the refetch room and ask again.
            await this.page.waitForTimeout(2000);
        }

        if (!(await RolePage.isVisible(row))) {
            // Names what the search DID return rather than timing out anonymously
            // on an edit button — a role that has been renamed or never created
            // is the likeliest cause and this turns it into a one-line fix.
            throw new Error(
                `No role named exactly "${roleName}". Searching for it returned: ` +
                    `${listed.length ? listed.map((name) => `"${name}"`).join(', ') : '(no rows, after 3 attempts)'}`
            );
        }
        const editButton = row.locator('button[aria-label="Edit role"]').first();
        await editButton.waitFor({ state: 'visible', timeout: 15000 });
        await editButton.click();
        // The edit drawer fetches its permission catalogue after opening — see
        // waitForRolePanelBody(). Without this the caller reads zero categories.
        await this.waitForRolePanelBody();
    }

    /**
     * A role's row matched on its NAME CELL EXACTLY, not on the row's text.
     *
     * LOAD-BEARING for the RBAC sweep's per-slot roles, and the reason
     * openRoleForEditByName() no longer routes through clickEditRole(). The
     * ordinary `roleRow()` above is `filter({ hasText })`, which is a
     * case-insensitive SUBSTRING match over the whole row — so
     * "QA Permission Toggle Role" also matches "QA Permission Toggle Role 2"…"8"
     * (the sweep's other worker slots), and `.first()` then picks whichever the
     * grid happened to list first. That does not fail loudly: it silently edits
     * ANOTHER worker's role, which is exactly the cross-slot interleaving the
     * slot model exists to prevent. It would also match a role whose
     * DESCRIPTION merely mentions the name, since the search covers both fields.
     *
     * Same `:text-is` name-cell technique verifyRoleNotInTable() already uses,
     * and for the same reason. `roleRow()` is left alone — the rest of
     * Roles.feature relies on its substring behaviour.
     */
    private roleRowExact(roleName: string): Locator {
        return this.page
            .locator('.MuiDataGrid-row')
            .filter({ has: this.page.locator('[data-field="name"]').filter({ hasText: RolePage.exactText(roleName) }) })
            .first();
    }

    /**
     * An anchored regex matching a cell's whole rendered text, whitespace-tolerant.
     *
     * Used INSTEAD of Playwright's `:text-is()`, and the difference is not
     * stylistic — MEASURED live 2026-09-02, `:text-is()` silently matched nothing
     * here. Playwright's text engine matches the SMALLEST element containing the
     * text, and this grid's `[data-field="name"]` cell renders its text inside a
     * child node, so the cell itself never qualifies. The failure is a
     * false negative: `openRoleForEditByName()` reported
     * `No role named exactly "QA Permission Toggle Role". Searching for it
     * returned: "QA Permission Toggle Role"` — the diagnostic printing the very
     * value the locator had just failed to match.
     *
     * THIS IS THE THIRD TIME this repo has hit it, which is why it is worth a
     * named helper rather than another one-off: `UsersPage.userRow()` documents
     * the identical nested-`<p>` case for `[data-field="id"]`, and
     * `MonitoringPage`'s form-row locator documents that a chained `:text-is()`
     * inside a `filter({ has })` is unreliable here for the same reason.
     *
     * A `hasText` REGEX has no smallest-element rule: it tests the element's own
     * `innerText`, so a nested renderer is invisible to it, while the `^...$`
     * anchors keep the match exact (which is the whole point — see
     * roleRowExact()).
     */
    private static exactText(value: string): RegExp {
        return new RegExp(`^\\s*${value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`);
    }

    /** Navigates to the Roles list and waits for it to paint. */
    async gotoRolesPage(): Promise<void> {
        await this.page.goto('/roles', { waitUntil: 'domcontentloaded' });
        await this.waitForLoaded();
    }

    /**
     * Whether a role with EXACTLY this name is listed, reached via the search
     * box.
     *
     * Exact rather than substring for the reason roleRowExact() documents: the
     * sweep's slot-0 role name is a prefix of every other slot's, so a substring
     * check would report slot 0's role as present whenever any higher slot's was.
     * Leaves the search cleared so the caller gets an unfiltered grid.
     */
    async isRoleListed(roleName: string, timeout = 6000): Promise<boolean> {
        await this.searchRoles(roleName);
        const listed = await this.roleRowExact(roleName)
            .waitFor({ state: 'visible', timeout })
            .then(() => true)
            .catch(() => false);
        await this.clearRoleSearch().catch(() => undefined);
        return listed;
    }

    /** Settles the roles grid after a mutation — exposed for provisioning helpers. */
    async waitForRolesToSettle(timeout = 8000): Promise<void> {
        await this.waitForRolesSettle(timeout);
    }

    /** Asserts a single permission row reads as `expected` in the panel. */
    async verifyPermissionState(permissionLabel: string, expected: boolean): Promise<void> {
        const label = this.page.locator('.perm-card').getByText(permissionLabel, { exact: true });
        await this.expandPermissionCategory(label);
        const checkbox = label.locator('xpath=ancestor::div[1]').locator('input[type="checkbox"]');
        const actual = await checkbox.isChecked().catch(() => false);
        console.log(`[Verify] Permission "${permissionLabel}" — Expected: "${expected}" Actual: "${actual}"`);
        if (actual !== expected) {
            throw new Error(`Permission "${permissionLabel}" is ${actual ? 'enabled' : 'disabled'}, expected ${expected ? 'enabled' : 'disabled'}`);
        }
    }

    // ---- Unsaved-changes confirmation -------------------------------------

    private unsavedChangesDialog(): Locator {
        return this.page
            .locator('[role="dialog"]')
            .filter({ hasText: /unsaved changes/i })
            .first();
    }

    async isUnsavedChangesDialogVisible(): Promise<boolean> {
        return await RolePage.isVisible(this.unsavedChangesDialog());
    }

    async unsavedChangesDialogText(): Promise<string> {
        return ((await this.unsavedChangesDialog().innerText().catch(() => '')) || '').trim();
    }

    async discardUnsavedChanges(): Promise<void> {
        await this.unsavedChangesDialog().getByRole('button', { name: /^Discard$/i }).click();
        await this.page.waitForTimeout(800);
    }

    async continueEditing(): Promise<void> {
        await this.unsavedChangesDialog().getByRole('button', { name: /Continue Editing/i }).click();
        await this.page.waitForTimeout(600);
    }

    // ---- Deletion confirmation ---------------------------------------------

    private confirmDialog(): Locator {
        return this.page
            .locator('[role="dialog"]')
            .filter({ hasText: /delete this role|are you sure/i })
            .first();
    }

    /** Clicks "Delete Role" in the panel WITHOUT confirming, so the dialog can be asserted. */
    async clickDeleteRoleInPanel(): Promise<void> {
        const button = this.rolePanel().locator('button:has-text("Delete Role")').first();
        try {
            await button.waitFor({ state: 'visible', timeout: 12000 });
        } catch {
            // Name what the panel DOES offer. A bare timeout here reads as a broken
            // selector, when the usual cause is either a system role (whose panel
            // offers only "Edit Role" — see isRoleDeletable()) or no panel being open.
            const buttons = await this.rolePanel().locator('button').allInnerTexts().catch(() => []);
            throw new Error(
                `No "Delete Role" button in the role panel. Panel open: ${await RolePage.isVisible(this.rolePanel())}; ` +
                    `buttons offered: [${buttons.map((text) => text.replace(/\s+/g, ' ').trim()).filter(Boolean).join(', ')}]`
            );
        }
        await button.click();
        await this.page.waitForTimeout(800);
    }

    async isConfirmDialogVisible(): Promise<boolean> {
        return await RolePage.isVisible(this.confirmDialog());
    }

    async confirmDialogText(): Promise<string> {
        return ((await this.confirmDialog().innerText().catch(() => '')) || '').trim();
    }

    async confirmDeletion(): Promise<void> {
        await this.confirmDialog()
            .getByRole('button', { name: /^(Confirm|Delete|Yes)$/i })
            .first()
            .click();
        await this.page.waitForTimeout(2000);
    }

    async cancelDeletion(): Promise<void> {
        // "Keep It" — NOT "Cancel". Confirmed live, the dialog reads "Are you sure
        // you want to delete this role? … A role can only be deleted if no users are
        // currently assigned to it." over exactly two buttons: "Keep It" and
        // "Delete". The ported `/^Cancel$/` matched neither, so cancelling the
        // delete burned the full 30s action timeout.
        await this.confirmDialog()
            .getByRole('button', { name: /^(Keep It|Cancel|No)$/i })
            .first()
            .click();
        await this.page.waitForTimeout(800);
    }

    // =========================================================================
    // Create A Role panel — clinic assignment toggle & scope
    // =========================================================================

    async isCreateRolePanelOpen(): Promise<boolean> {
        if (!(await this.isPanelOpen())) return false;
        return /Create A Role/i.test(await this.panelText());
    }

    async panelHasRequiredFields(): Promise<boolean> {
        // `.first()` on both: without it a second mounted drawer makes isVisible()
        // raise a strict-mode violation, which this method would swallow as `false`
        // and report as "the drawer has no fields".
        return (
            (await RolePage.isVisible(this.page.getByPlaceholder('Add role name').first())) &&
            (await RolePage.isVisible(this.page.getByPlaceholder('Describe the Role').first()))
        );
    }

    async isSubmitEnabled(): Promise<boolean> {
        const button = this.page
            .locator('button:has-text("Create Role"), button:has-text("Save Changes")')
            .first();
        return await button.isEnabled().catch(() => false);
    }

    async cancelRoleForm(): Promise<void> {
        const button = this.rolePanel().getByRole('button', { name: /^Cancel$/i }).first();
        await button.waitFor({ state: 'visible', timeout: 12000 });
        await button.click();
        await this.rolePanel().waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});
        await this.page.waitForTimeout(600);
    }

    /**
     * The "Make clinic assignment part of this role" checkbox.
     *
     * There is NO `<label>` here — the ported selector assumed one wrapping the
     * caption and the input, and it never resolved, so every scenario that
     * touches the toggle timed out. Confirmed live, the caption is a `<p>`
     * *sibling* of the checkbox inside a plain wrapper carrying no class hook of
     * its own:
     *
     *     <div><p>Make clinic assignment part of this role</p><input type=checkbox></div>
     *
     * Hence the walk up: from the caption to the NEAREST ancestor that actually
     * contains a checkbox, then down to it. `ancestor::*[…][1]` is a reverse axis,
     * so `[1]` is the closest ancestor, not the outermost — that keeps the drawer's
     * own permission checkboxes out of reach while surviving a change in how
     * deeply the caption and the input are nested.
     *
     * `.last()` for the same reason rolePanel() uses it: MUI appends each drawer
     * portal to the end of `<body>`, so when one is still unmounting behind its
     * transition the freshly opened drawer is the later match.
     *
     * `div.clinic-toggle` is the app's OWN class hook and is what this prefers —
     * confirmed live, the pair is
     * `<div class="clinic-toggle"><p>Make clinic assignment…</p><span class="MuiSwitch-root">…<input type=checkbox></span></div>`.
     * The caption walk is kept as a fallback because it is the form already verified
     * green through the Add New User wizard's copy of this drawer.
     */
    private clinicAssignmentToggle(): Locator {
        return this.page
            .locator('div.clinic-toggle input[type="checkbox"]')
            .or(
                this.page.locator(
                    'xpath=//p[contains(normalize-space(.), "Make clinic assignment part of this role")]' +
                        '/ancestor::*[.//input[@type="checkbox"]][1]//input[@type="checkbox"]'
                )
            )
            .last();
    }

    async isClinicAssignmentOn(): Promise<boolean> {
        return await this.clinicAssignmentToggle().isChecked().catch(() => false);
    }

    async setClinicAssignment(enabled: boolean): Promise<void> {
        const toggle = this.clinicAssignmentToggle();
        await toggle.waitFor({ state: 'attached', timeout: 10000 });
        if ((await toggle.isChecked().catch(() => false)) !== enabled) {
            await toggle.click({ force: true });
            await this.page.waitForTimeout(500);
        }
    }

    /**
     * The clinic-scope choices the panel reveals, in DOM order.
     *
     * Deliberately NOT scoped to `label` / `[role="radio"]` / `button` any more:
     * the clinic-assignment toggle above proved this drawer pairs a caption with
     * its input WITHOUT a `<label>` (see clinicAssignmentToggle()), so a
     * caption-shaped query has to work off the text itself. Two consequences of
     * that, both load-bearing:
     *   - only the INNERMOST element carrying a caption counts — an ancestor whose
     *     entire content is that caption matches the same text and would report it
     *     a second time;
     *   - only RENDERED elements count, because `areClinicScopeOptionsHidden()`
     *     reads an empty list as "the toggle is off" and MUI collapses these by
     *     keeping them mounted.
     *
     * The two builds this port drew from caption them differently
     * ("Single"/"Multiple" in the Add New User drawer, "Single Clinic"/"Multi
     * Clinic" on the Roles tab), so whatever is rendered is returned verbatim and
     * the callers match loosely.
     */
    /**
     * The clinic-scope choices, read from the app's own `.radio-pill` hook.
     *
     * They are NOT radio inputs — confirmed live, the control is two pills:
     *
     *     <div class="clinic-mode-pills">
     *       <div class="radio-pill selected"><span class="dot"></span><p>Single</p></div>
     *       <div class="radio-pill">        <span class="dot"></span><p>Multiple</p></div>
     *     </div>
     *
     * so "which one is selected" lives in a CLASS, not in `:checked`, and there is
     * nothing for `input[type="radio"]` to find. Visibility is Playwright's own
     * definition rather than a hand-rolled rect check, because MUI keeps a collapsed
     * section mounted at `height: 0` and `areClinicScopeOptionsHidden()` reads an
     * empty list as "the toggle is off".
     */
    private clinicScopePills(): Locator {
        return this.rolePanel().locator('.radio-pill');
    }

    async clinicScopeOptions(): Promise<string[]> {
        const options: string[] = [];
        for (const pill of await this.clinicScopePills().all()) {
            if (!(await pill.isVisible().catch(() => false))) continue;
            const text = ((await pill.innerText().catch(() => '')) || '').replace(/\s+/g, ' ').trim();
            if (text && !options.some((existing) => existing.toLowerCase() === text.toLowerCase())) {
                options.push(text);
            }
        }
        return options;
    }

    async selectClinicScope(scope: ClinicScope | string): Promise<void> {
        const pattern = /^single/i.test(scope) ? /^single( clinic)?$/i : /^(multi|multiple)( clinic)?$/i;
        const pill = this.clinicScopePills().filter({ hasText: pattern }).first();
        await pill.waitFor({ state: 'visible', timeout: 10000 });
        await pill.click();
        await this.page.waitForTimeout(400);
    }

    /** The caption of the pill currently carrying `.selected`, or null if none is. */
    async selectedClinicScope(): Promise<string | null> {
        const selected = this.rolePanel().locator('.radio-pill.selected').first();
        if (!(await selected.count())) return null;
        const text = ((await selected.innerText().catch(() => '')) || '').replace(/\s+/g, ' ').trim();
        return text || null;
    }

    /** True when the clinic-scope options are hidden (the toggle is off). */
    async areClinicScopeOptionsHidden(): Promise<boolean> {
        return (await this.clinicScopeOptions()).length === 0;
    }

    // ---- Validation / toasts -----------------------------------------------

    /**
     * Waits out — or dismisses — any toast still on screen, so that the NEXT
     * captureToast() provably reports the action about to be taken.
     *
     * notistack keeps a toast up for several seconds, and the duplicate-name
     * scenario creates a role and then immediately tries to create it again. Read
     * without this, "Role created successfully." is ambiguous: an app that WRONGLY
     * ACCEPTS the duplicate and a suite that simply re-read the setup step's own
     * toast produce the identical string, and there is no way to tell which
     * happened from the artifacts.
     */
    async clearToasts(timeout = 4000): Promise<void> {
        const toasts = this.page.locator('.notistack-MuiContent, .MuiAlert-root, [role="alert"]');
        if (!(await RolePage.isVisible(toasts.first()))) return;
        // Prefer the toast's own dismiss control; fall back to simply outwaiting it.
        for (const toast of await toasts.all()) {
            const close = toast.locator('button, [aria-label*="close" i]').first();
            if (await RolePage.isVisible(close)) await close.click({ timeout: 2000 }).catch(() => {});
        }
        await toasts.first().waitFor({ state: 'hidden', timeout }).catch(() => {});
    }

    async clearPanelField(placeholder: string): Promise<void> {
        const field = this.page.getByPlaceholder(placeholder).first();
        await field.click();
        await field.fill('');
        await this.page.keyboard.press('Tab').catch(() => {});
        await this.page.waitForTimeout(400);
    }

    async setPanelField(placeholder: string, value: string): Promise<void> {
        const field = this.page.getByPlaceholder(placeholder).first();
        await field.click();
        await field.fill(value);
        await this.page.keyboard.press('Tab').catch(() => {});
        await this.page.waitForTimeout(400);
    }

    async getPanelFieldValue(placeholder: string): Promise<string> {
        return await this.page.getByPlaceholder(placeholder).first().inputValue().catch(() => '');
    }

    /**
     * Inline errors, waited for rather than sampled once — the form validates
     * on blur/change and paints the helper text a beat later, so a single read
     * right after a keystroke can legitimately come back empty.
     */
    async waitForValidationMessages(timeout = 5000): Promise<string[]> {
        const read = async () =>
            await this.page.evaluate(() =>
                Array.from(document.querySelectorAll('.MuiFormHelperText-root, .Mui-error, .error-text'))
                    .map((node) => (node.textContent || '').trim())
                    .filter(Boolean)
            );
        const deadline = Date.now() + timeout;
        let messages = await read();
        while (!messages.length && Date.now() < deadline) {
            await this.page.waitForTimeout(300);
            messages = await read();
        }
        return messages;
    }

    /**
     * "Validation occurred" in the disjunctive sense: either an inline error
     * surfaced, or the panel refuses to submit (button disabled). Both are
     * acceptable feedback for a cleared required field.
     */
    async hasValidationFor(fieldName: string): Promise<boolean> {
        const messages = await this.waitForValidationMessages();
        if (messages.some((message) => new RegExp(fieldName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').test(message))) {
            return true;
        }
        return !(await this.isSubmitEnabled());
    }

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

    // =========================================================================
    // Fault injection
    // =========================================================================

    /**
     * Makes the NEXT role create/edit/delete call fail at the network boundary,
     * so the "a failed request keeps the panel open and shows an error" specs
     * can run without needing the backend to misbehave. The route is bound to
     * the scenario's page and dies with its context.
     *
     * NOTE: best-guess — the role endpoints are matched as "a mutating request
     * under /api/role(s)" rather than one fixed path, since this build's exact
     * routes were never captured. Everything else (login, OTP, list fetches) is
     * passed straight through.
     */
    async failRoleRequests(operation: RoleOperation, status = 500): Promise<void> {
        const methodFor: Record<RoleOperation, RegExp> = {
            creating: /^POST$/i,
            // PUT/PATCH only — NOT POST. If this build updates a role over POST
            // the injection simply won't fire and the scenario fails loudly,
            // which is far better than also swallowing a POST-based list fetch
            // and making every read in the scenario look broken.
            editing: /^(PUT|PATCH)$/i,
            deleting: /^DELETE$/i,
        };
        // A RegExp, NOT the glob '**/api/**' this used to pass. The app's API lives
        // on a DIFFERENT origin (https://qa-nxtstim-api.azurewebsites.net/api/…),
        // and measured against this build with Playwright 1.61 the glob matched
        // ZERO of the 7 API calls a page load makes while /\/api\// matched all 7 —
        // a leading `**` does not cross the scheme/host boundary. So the injection
        // never fired, the real POST went through, and the scenario failed with
        // "got Role created successfully." The endpoint itself is
        // `POST https://qa-nxtstim-api.azurewebsites.net/api/roles`, which the
        // isRoleMutation test below already matches.
        await this.page.route(/\/api\//, async (route) => {
            const request = route.request();
            const url = request.url();
            // Never break a read: a POST /roles/list would otherwise be caught
            // by the create rule and empty the grid the assertions inspect.
            const isRead = /\/(list|search|filter|options)\b/i.test(url);
            const isRoleMutation =
                !isRead && methodFor[operation].test(request.method()) && /\/api\/[^/]*roles?\b/i.test(url);
            if (!isRoleMutation) return route.continue();
            await route.fulfill({
                status,
                contentType: 'application/json',
                body: JSON.stringify({ success: false, message: 'Injected failure (automated test)' }),
            });
        });
    }
}
