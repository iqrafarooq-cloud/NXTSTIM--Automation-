import type { Page } from '@playwright/test';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { ClinicPage } from '../pages/ClinicPage';
import { UsersPage, type UserStatusTab } from '../pages/UsersPage';
import { ReportsPage } from '../pages/ReportsPage';
import { InvoicePage } from '../pages/InvoicePage';
import { MonitoringPage } from '../pages/MonitoringPage';
import { allPermissionTriples, tripleKey, PermissionTriple } from './rolePermissionCatalogue';
import { readReferencePatient, referenceNoteTitle } from './rbacReferencePatient';
import { test } from '@playwright/test';
import { readSharedFixtures } from './rbacSharedFixtures';

/**
 * The check registry: for each of the 112 permission toggles, how to observe —
 * from a logged-in user's browser — whether the capability it grants is actually
 * available.
 *
 * The sweep asserts a toggle in BOTH directions: with the permission ON its
 * check must return true, with it OFF it must return false. A check therefore
 * has to be a signal the app genuinely gates, not merely something correlated
 * with the permission.
 *
 * ## Honest coverage
 *
 * Only a MINORITY of the 113 toggles have a trustworthy signal today, and this
 * file says so per toggle rather than approximating. The gaps are not oversights
 * — they are missing page objects, or checks too expensive/unreliable to be
 * worth adding:
 *
 *   - Reports (12) and Billing (8) now HAVE page objects (pages/ReportsPage.ts,
 *     pages/InvoicePage.ts), so most of their toggles are covered below —
 *     see the "Reports" and "Billing" sections of EXPLICIT_CHECKS. What is
 *     still gapped, and why, is stated per-toggle in gapFor(): the two report
 *     types Reports.feature deliberately left out of scope ("Patient
 *     Monitoring Report", "Mass Data Report"), the three in-scope report
 *     types with no standalone download control, and "Send Invoices" (no UI
 *     action distinct from "Create Invoices" — see GAPS below).
 *   - Clinic Management is now FULLY covered — all 21 toggles, with zero gaps
 *     (completed 2026-08-28). Clinic Metrics/Payments/Credit Log use ClinicPage's
 *     Billing sub-tab and listing-controls helpers; the last three (Edit Billing
 *     Information, Delete Files, Delete Patient Tags) closed together. Two
 *     things made that possible and are worth carrying to the other categories:
 *     a destructive permission does NOT need a durable reference record — the
 *     check can SEED its own target (an upload, a "QA Tag <hex>"), delete
 *     exactly that, and assert it is gone; and a "there is only one control and
 *     it is already mapped elsewhere" gap is worth re-probing before trusting,
 *     because that one turned out to be an over-broad page-object locator
 *     rather than the app conflating two permissions.
 *   - Patient Management's detail-view tabs (Overview, Patient Profile, Care
 *     Plan, Session History, Past Programs, Forms view/add, Patient Login
 *     History, Communications view/add) are now covered via a new `'patient-
 *     detail'` screen — reached by searching the patients grid for any patient
 *     literally named "Jane" (every patient this suite creates is named "Jane
 *     <random>", so this is a reliable, data-independent reference rather than
 *     a guess) and opening "View Details", which lands on the SAME shared
 *     tabbed component MonitoringPage already drives (confirmed live 2026-08-19:
 *     identical tab strip, identical `getByRole('tab', ...)` shape). Patient
 *     File Vault's all 4 toggles are covered too (added 2026-08-24) — a real
 *     upload+inspect probe confirmed it's the SAME shared "Media Upload"
 *     widget Clinic Management's own File Vault drives, with a row carrying
 *     exactly "View File" (the real signal for "Download") then "Delete
 *     File", no separate Download control (see MonitoringPage.ts's Patient
 *     File Vault section). What is still gapped there is stated per-toggle
 *     in gapFor(). Reworked 2026-08-28 by provisioning a REFERENCE PATIENT
 *     (utils/rbacReferencePatient.ts) that holds every patient-scoped
 *     precondition — an enrolled program, a tag in each enrolment state, a
 *     form, a communication. Seven toggles were gapped purely because an
 *     arbitrary "any patient named Jane" match guaranteed none of those, and
 *     a check whose target may not exist cannot tell a revoked permission
 *     from an absent fixture. Three of the seven closed: Log Monitoring Time,
 *     View Care Codes and Delete Communications.
 *
 *     The other four (Patient Tags enroll/unroll, Deactivate Programs, Delete
 *     Forms) turned out NOT to be closeable by any presence check, and the
 *     reason is a finding about the app rather than a limitation here: it
 *     leaves those controls rendered when the permission is revoked, while
 *     enforcing them server-side (`403 POST /api/patient-tags/enroll-patient`
 *     on the still-visible button). See GAPS.controlNotHiddenWhenRevoked —
 *     including why they must not be re-added as presence checks.
 *
 *     Two things from that pass generalise. First, an all-granted calibration
 *     PASS proves only that a check can SEE its control; it says nothing about
 *     whether the permission gates it, so a revoked-direction run is the other
 *     half of the gate and five of seven checks only failed there. Second,
 *     when a control survives its own toggle's revocation, read the NETWORK
 *     before concluding the app is broken — for View Care Codes that
 *     distinguished "not enforced" from "gates a different surface than
 *     assumed", and the check moved from the Care Plans code cards (fed by a
 *     200 `care-plans` response) to the monitoring timer (fed by the 403
 *     `currently-monitoring-care-codes` one).
 *
 *     Still gapped for their own separate reasons: Edit Patient Information
 *     (no edit method exists), Download Form (only a "View file" action, and
 *     which permission gates it is unconfirmed), and the three program-type-
 *     dependent tabs.
 *   - Special Notes is now FULLY covered — all 4 toggles (completed
 *     2026-08-28). It closed the same way Patient Management's did, with one
 *     addition worth carrying: the fixture is seeded by a DIFFERENT PRINCIPAL.
 *     Add/Edit/Delete Notes can only be observed against a patient that
 *     already has a note, and the QA user cannot create it — with "Add Notes"
 *     revoked it provably cannot, so a self-seeding check would be asserting
 *     the wrong permission. An Executive_Admin seeds one note on the reference
 *     patient (REFERENCE_NOTE_TITLE) and the QA user's checks act on it;
 *     confirmed live that a note's Edit/Delete affordances are offered to a
 *     user who did not author it, and that such a user's edit lands. All three
 *     controls were then measured as genuinely gated one toggle at a time —
 *     not assumed, precisely because the neighbouring Patient Management
 *     controls turned out not to be (GAPS.controlNotHiddenWhenRevoked).
 *   - User Management is now mostly covered (2026-08-24) via a new
 *     `'user-detail'` screen and UsersPage's row-action-menu/detail-view/Edit
 *     dialog/MFA-switch methods: Edit Users, User Communications, User Login
 *     History, and MFA's "Disable User's MFA" are checked.
 *   - "Mark User as Inactive" is now checked too (2026-08-28), and closing it
 *     RETRACTS this file's own earlier claim that "the row kebab offers only
 *     View Details, no Mark Inactive control exists anywhere". It does exist,
 *     and the reason the first recon missed it is worth carrying: a CLOSED row
 *     menu stays mounted (only `aria-hidden` marks it), so a global
 *     `[role="menuitem"]` read blends the row you just opened with the row
 *     before it — see UsersPage.liveRowMenu(). That is a vacuous-pass shape,
 *     not merely a missed selector.
 *     The check needed a REFERENCE TARGET USER for the same reason the patient
 *     checks needed a reference patient: the item is gated by the TARGET's role
 *     tier (custom role -> this toggle; seeded role -> that tier's "Make X
 *     Inactive"), and the acting user's own row never offers it at all. The
 *     target is discovered and persisted by its own provisioning scenario. See
 *     the toggle's own entry for the four-way probe.
 *   - "Manage User Roles" is now checked too (2026-08-31), and closing it
 *     RETRACTS another claim this file used to make: that the Edit User
 *     dialog shows Role as read-only text with no way to reassign it. Re-probed
 *     for exactly the reason the line above flagged — the recon that concluded
 *     "no control anywhere" was the same contaminated pass that missed "Mark
 *     as Inactive" — and the claim was simply wrong. The Role field is the
 *     same `.c-multi-select-dropdown` component the Add User wizard's role
 *     picker uses; see UsersPage's Edit User dialog section and
 *     canOpenEditUserRoleDropdown(). Sidesteps the self-row trap the same way
 *     "Mark as Inactive" had to: a DEDICATED target user (never the QA user,
 *     never the deactivation target — see roleManagementTargetUserId's own
 *     comment for why not reusing that fixture was deliberate) is created
 *     purely to be edited, never logged into. Confirmed live a never-activated
 *     (Pending) target's Edit dialog behaves identically to an Active one, so
 *     no activation dance is needed the way the QA identity itself requires.
 *   - "Login History" (5 toggles across 5 categories: Admin/Supervisor/
 *     Support-Staff/Nurse Management, still gapped, plus User Management's
 *     own, now covered) has no page object for the four *-Management ones —
 *     they act on screens reached through the Users module whose per-tier
 *     role mapping isn't discoverable from the UI (see the next bullet).
 *   - Admin / Supervisor / Support Staff / Nurse Management's CRUD +
 *     Communications + Login History (26 toggles) are STILL gapped despite
 *     the Users-module buildout above: the Add-User role dropdown is a flat
 *     list of the 11 seeded role names with no visible "this counts as
 *     Admin-tier/Supervisor-tier/…" grouping, so which named role a given
 *     check should target is not confirmed — closing these needs either a
 *     live differential-permission test or a product-confirmed mapping.
 *   - Security & Audit's one toggle has no page at all yet — see GAPS.auditLog.
 *
 * A `null` check is reported as `todo` — loud, counted, and never as a pass.
 *
 * ## Why some checks are category-level and some are toggle-level
 *
 * MODULE_CHECKS answers "is this whole category's surface gone?" — used by the
 * leave-one-category-out configs. TOGGLE_CHECKS answers "is this ONE capability
 * gone while its siblings remain?" — used by the curated leave-one-toggle-out
 * configs, and it is the only tier that can catch a granularity bug (a Delete
 * permission whose control survives being revoked).
 */

/** Screens a check can require; the runner navigates once per distinct screen. */
export type CheckScreen =
  | 'any' // no navigation — reads the persistent sidebar
  | 'clinics-list'
  | 'clinic-detail'
  | 'patients-list'
  | 'patient-detail'
  | 'monitoring-list'
  | 'users-list'
  | 'user-detail'
  | 'roles-list'
  | 'reports-list'
  | 'report-code-summary'
  | 'report-patient-data'
  | 'invoices-list';

export interface ToggleCheck extends PermissionTriple {
  screen: CheckScreen;
  /** null = no trustworthy signal today; `gap` says what is missing. */
  check: ((page: Page) => Promise<boolean>) | null;
  gap?: string;
  /**
   * Other categories that INDEPENDENTLY grant this same signal.
   *
   * Without this a leave-one-category-out configuration asserts something false.
   * MEASURED: the Users module is granted by the UNION of five categories —
   * revoking only "User Management" left `/users` and its "Add New User" button in
   * place; revoking "User Management" AND all four *-Management categories removed
   * it; revoking the four *-Management alone left it. That is the app behaving
   * sensibly (all five administer users), so a configuration that revokes just one
   * of them cannot expect the signal to disappear. Such a check is recorded as
   * `not-verifiable` for that configuration rather than as a mismatch.
   */
  coGrantedBy?: string[];
  /**
   * Other categories this capability DEPENDS ON — the mirror image of
   * `coGrantedBy`, and needed for a different half of the assertion.
   *
   * `coGrantedBy` says "another category also grants this, so do not expect it
   * to disappear when only mine is revoked". This says the opposite: "revoking
   * one of THESE legitimately takes my capability away, so do not expect it to
   * survive". Without it, the leave-one-category-out configuration's "and
   * nothing else went with them" half reports a mismatch against a correct app.
   *
   * MEASURED 2026-09-02: "Manage User Roles" reads absent when **Nurse
   * Management** is revoked, because its target user is on the Nurse role and
   * reaching a Nurse-tier user's detail view needs Nurse Management's own
   * view/edit permissions. That is the same "gated by the TARGET's role tier"
   * fact already documented for "Mark User as Inactive", arriving from the other
   * direction. It reproduced on retry, so it is the app behaving consistently,
   * not weather.
   */
  dependsOnCategories?: string[];
}

/** The categories that each independently grant the Users module. */
export const USERS_MODULE_GRANTERS = [
  'User Management',
  'Admin Management',
  'Supervisor Management',
  'Support Staff Management',
  'Nurse Management',
];

// ---------------------------------------------------------------------------
// Primitive signals
// ---------------------------------------------------------------------------

/**
 * Whether the persistent left sidebar offers a route.
 *
 * The cheapest and most reliable RBAC signal in this app: the sidebar is an
 * `<a href="/...">` list (confirmed live in pages/NavDrawer.ts) that the app
 * renders from the session's permissions, so a revoked module simply is not
 * there. Read with a short settle first — right after login the app shows a boot
 * splash with no sidebar at all, and a single immediate read would call every
 * module revoked.
 */
export async function sidebarHasRoute(page: Page, href: string): Promise<boolean> {
  const link = page.locator(`a[href="${href}"]`).first();
  return await link
    .waitFor({ state: 'visible', timeout: 12000 })
    .then(() => true)
    .catch(() => false);
}

/**
 * Whether the FIRST invoice row's action menu offers a row action labeled
 * `label` — the permission-level signal for the Billing → Invoices row
 * actions (Edit/Void/Download Invoice, Add External Payment, Adjust Credit
 * Balance). This suite's shared invoice list always has at least one row by
 * the time /invoices is reachable (this environment's invoice count only
 * grows — see CLAUDE.md's Invoice module notes), so the first row is a stable,
 * cheap target rather than one this specific sweep needs to create itself.
 * Deliberately reads presence only, via InvoicePage.getRowMenuItems() — NOT
 * isRowMenuItemDisabled(), which reads a DIFFERENT, business-rule-driven
 * signal (e.g. "Issue Credit Note" depends on the clinic's live credit
 * balance) that a permission sweep must not conflate with revocation.
 */
async function firstInvoiceRowMenuHas(page: Page, label: string): Promise<boolean> {
  const invoicePage = new InvoicePage(page);
  if (!(await invoicePage.waitForRows())) return false;
  const dataId = await invoicePage.getFirstRowDataId();
  if (!dataId) return false;
  const items = await invoicePage.getRowMenuItems(dataId).catch(() => [] as string[]);
  return items.some((item) => item.includes(label));
}

/**
 * Search term that finds "any existing patient" — createUniquePatient.ts
 * hardcodes every patient this suite creates to first name "Jane" (see its own
 * `firstName = 'Jane'`), so this always matches real rows on an environment this
 * suite has run against, without needing a durable named reference the way
 * Clinic Management has REFERENCE_CLINIC_NAME.
 *
 * MUST stay trimmed. CONFIRMED LIVE 2026-08-19, and this was a real bug: the
 * first version reused PatientPage.clickRecordActionButton() with a synthetic
 * `{firstName:'Jane', lastname:''}`, which that method turns into the search
 * string `` `${firstName} ${lastname}` `` = "Jane " — WITH a trailing space. The
 * app's username search does not trim its input, so "Jane " returns ZERO rows
 * where "Jane" returns nine. That made the whole 'patient-detail' screen
 * permanently unreachable and reported all 13 of its checks as
 * `not-verifiable` in every configuration — never as a pass, but never actually
 * observed either.
 */
const FALLBACK_PATIENT_SEARCH = 'Jane';

/**
 * What the Patients grid is searched for to reach the shared patient-detail view.
 *
 * Prefers the PROVISIONED reference patient (utils/rbacReferencePatient.ts) and falls back to the
 * generic "Jane" match above. The distinction is not cosmetic — seven Patient Management toggles
 * are checkable only against the provisioned patient, because they act on things an arbitrary
 * patient is not guaranteed to hold (an enrolled program, a tag in each enrolment state, a form,
 * a communication). See that file's header for the false-mismatch this fixed.
 *
 * Read per call rather than captured at module load: the record is written by the provisioning
 * scenario, which runs in the same suite, so a module-level constant would freeze the value from
 * before it existed.
 */
function referencePatientSearchTerm(): string {
  return readReferencePatient()?.fullName ?? FALLBACK_PATIENT_SEARCH;
}

/**
 * Opens the shared patient-detail view from the Patients list's "View Details"
 * row action.
 *
 * CONFIRMED LIVE 2026-08-19: this lands on the same `/monitoring/details/:id`
 * route and tab strip MonitoringPage already drives from the Monitoring grid
 * (identical `getByRole('tab', ...)` shape), so MonitoringPage's own
 * isTabVisible()/openDetailTab()/isDetailViewOpen() work unmodified regardless
 * of which list the detail view was opened from — verified by opening the same
 * three patients from BOTH grids and getting byte-identical tab strips.
 *
 * Deliberately does the search/row/menu steps here rather than through
 * PatientPage.clickRecordActionButton(): that method's search-string
 * construction is what introduced the trailing-space bug above, and it takes a
 * full PatientData this check has no real instance of.
 *
 * Every step is individually bounded. Not cosmetic: an unbounded click on an
 * absent row-menu item is what turned one bad click into two full 600000ms
 * scenario timeouts on the previous run (this repo's config sets no
 * `actionTimeout`, so a missing element consumes the whole TEST budget).
 */
async function openPatientDetailFromList(page: Page): Promise<boolean> {
  const search = page.getByPlaceholder('Search for Username');
  if (!(await search.waitFor({ state: 'visible', timeout: 10000 }).then(() => true).catch(() => false))) {
    return false;
  }
  await search.fill(referencePatientSearchTerm());
  // The grid refetches on a debounce; without this the row read below can catch
  // the pre-search row set (or an empty in-between state).
  await page.waitForTimeout(2500);

  const row = page.locator('[role="row"][data-id]').first();
  if (!(await row.waitFor({ state: 'visible', timeout: 15000 }).then(() => true).catch(() => false))) {
    return false;
  }
  const actionButton = row.locator('[data-field="action"] button').first();
  if (!(await actionButton.waitFor({ state: 'visible', timeout: 15000 }).then(() => true).catch(() => false))) {
    return false;
  }
  await actionButton.click({ timeout: 8000 }).catch(() => {});

  const viewDetails = page.getByRole('menuitem', { name: 'View Details' });
  if (!(await viewDetails.waitFor({ state: 'visible', timeout: 8000 }).then(() => true).catch(() => false))) {
    // Leave no open menu behind — it would intercept the next screen's clicks.
    await page.keyboard.press('Escape').catch(() => {});
    return false;
  }
  await viewDetails.click({ timeout: 8000 }).catch(() => {});

  // isDetailViewOpen() waits for the Overview OR Care Plans tab. Care Plans is
  // one of the seven tabs present for EVERY patient (see the tab-set note in
  // GAPS.programTypeDependentTab), so this does not depend on program type.
  return await new MonitoringPage(page).isDetailViewOpen();
}

/**
 * The row-action menu items the Patients list offers for the reference patient.
 *
 * Separate from openPatientDetailFromList() because it must NOT navigate: the menu is the signal
 * (Deactivate Program is a menu item, not a screen), and a check that navigated away would leave
 * the shared 'patients-list' screen wrong for whatever check runs next on it.
 *
 * CONFIRMED LIVE 2026-08-28: for a patient holding an enrolled program the menu offers exactly
 * ["View Details", "Add Program", "Deactivate Program"]. "Deactivate Program" is conditional on
 * that enrolment, which is the whole reason this addresses the provisioned reference patient
 * rather than an arbitrary one — see utils/rbacReferencePatient.ts.
 *
 * Always closes the menu before returning. Not tidiness: an open MUI menu renders a body-level
 * backdrop that intercepts every later click on this screen, so leaving one behind would make
 * the NEXT check fail for a reason that has nothing to do with permissions — the same failure
 * mode already documented for the Add Communication form and the Adjust Balance dialog.
 */
async function patientRowMenuItems(page: Page): Promise<string[]> {
  const search = page.getByPlaceholder('Search for Username');
  if (!(await search.waitFor({ state: 'visible', timeout: 10000 }).then(() => true).catch(() => false))) {
    return [];
  }
  await search.fill(referencePatientSearchTerm());
  // Debounced server refetch — same margin openPatientDetailFromList() uses.
  await page.waitForTimeout(2500);

  const row = page.locator('[role="row"][data-id]').first();
  if (!(await row.waitFor({ state: 'visible', timeout: 15000 }).then(() => true).catch(() => false))) {
    return [];
  }
  const actionButton = row.locator('[data-field="action"] button').first();
  if (!(await actionButton.waitFor({ state: 'visible', timeout: 15000 }).then(() => true).catch(() => false))) {
    return [];
  }
  await actionButton.click({ timeout: 8000 }).catch(() => {});

  const menuItem = page.getByRole('menuitem').first();
  if (!(await menuItem.waitFor({ state: 'visible', timeout: 8000 }).then(() => true).catch(() => false))) {
    await page.keyboard.press('Escape').catch(() => {});
    return [];
  }
  const items = (await page.getByRole('menuitem').allTextContents()).map((item) => item.trim());
  await page.keyboard.press('Escape').catch(() => {});
  await page.locator('.MuiBackdrop-root').first().waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
  return items;
}

/**
 * Search term that finds "any existing user" — createUniqueUser.ts hardcodes
 * every user this suite creates to first name "QA" (mirrors
 * referencePatientSearchTerm()'s "Jane" fallback for patients). CONFIRMED LIVE
 * 2026-08-24: searching Users by First Name = "QA" returned 8 rows on this
 * environment, including the toggle sweep's own "QA Permission Toggle Role"
 * user — a reliable, data-independent reference rather than a guess.
 */
const REFERENCE_USER_SEARCH = 'QA';

/**
 * The same committed fixture steps/Clinic.ts's own File Vault scenarios
 * already upload (testData/samplePDF.pdf, ~4.6MB, under the app's 5MB cap) —
 * reused here rather than generating a new file, since it's already proven
 * live and avoids adding a second upload fixture for the same purpose.
 */
const SAMPLE_UPLOAD_FILE_PATH = path.join(__dirname, '..', 'testData', 'samplePDF.pdf');

/**
 * Copies the sample fixture to a per-call temp file with a UNIQUE base name.
 *
 * CONFIRMED LIVE: reusing the literal "samplePDF.pdf" name across checks is
 * what turned "Delete Patient Files" being swept into the high-risk
 * leave-one-toggle-out pass into a mismatch on an unrelated sibling. That
 * check's own cleanup correctly can't run when Delete is genuinely revoked
 * (see its own comment below), so it leaks an uploaded row — and the very
 * next "Download Patient Files" sibling check looks up that SAME literal
 * name via fileVaultRow()'s hasText filter, which now matches whichever of
 * the two same-named rows (the stale leak or its own fresh upload) happens
 * to be first, exactly the ambiguity CLAUDE.md warns about for substring/
 * duplicate-label matches elsewhere in this app. A unique name per call
 * removes the ambiguity regardless of whether an earlier cleanup succeeded,
 * mirroring this repo's own createUniqueX() convention for avoiding data
 * collisions rather than asserting a fresh environment.
 *
 * CONFIRMED LIVE 2026-08-27, root-caused by bisection across many live runs
 * (not a permission bug, not a Playwright bug): the app's own upload
 * validation silently rejects a file whose NAME contains certain words —
 * measured directly, filenames containing "download", "dl", "clinic", or
 * "patient" all independently left "Upload File" disabled forever
 * ("You must upload at least one file"), while byte-identical files under
 * plain/unrelated names (e.g. "foobar", "xyzzy") enabled it in the same
 * dialog in under 50ms every time. Re-issuing setInputFiles, waiting longer,
 * aging the file on disk before selecting it, and moving the copy out of
 * os.tmpdir() (an earlier, disproven theory) all made no difference — this
 * is a live, filename-content-based rejection, most likely a healthcare-app
 * keyword/PHI-conscious filename scanner given "clinic" and "patient" are
 * both on the list. This is what actually caused the RBAC toggle sweep's
 * Clinic Payments/Credit Log and Patient File Vault/Forms/Communications/
 * Notes false mismatches: the upload silently failed, confirmFileUpload()
 * ran out its click-retry budget and threw, and the still-open Media Upload
 * dialog intercepted whatever check ran next. Since the FULL set of flagged
 * words isn't known, the fix is to never embed any semantic word in the
 * generated filename at all — the old `label` parameter is gone; the name
 * is now a bare "samplePDF-<hex>.pdf" with no caller-supplied text.
 */
function uniqueSampleUploadFile(): { path: string; fileName: string } {
  const fileName = `samplePDF-${randomUUID().replace(/-/g, '').slice(0, 16)}.pdf`;
  const scratchDir = path.join(__dirname, '..', 'testData', 'tmp-uploads');
  fs.mkdirSync(scratchDir, { recursive: true });
  const tempPath = path.join(scratchDir, fileName);
  fs.copyFileSync(SAMPLE_UPLOAD_FILE_PATH, tempPath);
  return { path: tempPath, fileName };
}

/**
 * Brings the recorded deactivation-target user's row on screen, by User ID.
 *
 * Searched for rather than read off page 1: the list is ID-descending and this
 * app gains users continuously, so a target that sits on page 1 today drops off
 * it, and a row-scoped read of a row that is not mounted is indistinguishable
 * from a revoked permission — the vacuous-pass shape this file exists to avoid.
 */
async function focusRecordedUserRow(
  page: Page,
  userId: string,
  tab: UserStatusTab = 'Active'
): Promise<boolean> {
  const usersPage = new UsersPage(page);
  // The tab is NOT optional-and-ignorable, and defaulting it is not tidiness.
  // The Users list searches only within the currently selected status sub-tab,
  // and the checks on this screen SHARE one page: "Manage User Roles" selects
  // Pending (its target is never activated, by design), so whatever ran after
  // it inherited Pending and searched there for an ACTIVE user. MEASURED
  // 2026-09-02: that is what made "Mark User as Inactive" report `false` as a
  // sibling check inside the User Management granularity scenario — a row that
  // was never searched for on the right tab, reading exactly like a revoked
  // permission. Same bug as the 2026-08-31 one openUserDetailById() documents,
  // resurfacing between two checks instead of within one.
  await usersPage.openTab(tab).catch(() => {});
  await usersPage.selectSearchField('User ID').catch(() => {});
  const search = page.getByPlaceholder('Search for User ID');
  if (!(await search.waitFor({ state: 'visible', timeout: 10000 }).then(() => true).catch(() => false))) {
    return false;
  }
  await search.fill(userId);
  // Debounced server refetch — same margin openUserDetailFromList uses.
  await page.waitForTimeout(2500);
  return await usersPage.isUserPresent(userId, 15000);
}

/**
 * Opens the shared user-detail view for a SPECIFIC recorded user id, via that
 * row's own "View Details" action — unlike openUserDetailFromList() below,
 * which opens whatever the "QA" First-Name search happens to return first.
 * Needed for a check whose target must be ONE particular user (e.g. a
 * dedicated non-self fixture), not "any QA-named user".
 *
 * `tab` is NOT optional-and-ignorable: the Users list's search only searches
 * within whatever status sub-tab (Active/Pending/Suspended/Inactive) is
 * currently selected, and the page lands on "Active" by default. MEASURED
 * 2026-08-31 — the exact bug this parameter fixes: the role-management target
 * user (never activated, by design — see roleManagementTargetUserId's own
 * comment) sits under "Pending", so a tab-blind search finds nothing and
 * every step downstream (open detail, open Edit, open Role dropdown) reports
 * a clean "not found" — which reads exactly like a revoked permission, not
 * like a wrong tab. Manually navigating straight to `/users/details/:id`
 * (bypassing the list+tab+search path entirely) does not exhibit this at
 * all, which is why it stayed hidden under direct-URL recon.
 */
async function openUserDetailById(page: Page, userId: string, tab: UserStatusTab = 'Active'): Promise<boolean> {
  if (!(await focusRecordedUserRow(page, userId, tab))) return false;
  const usersPage = new UsersPage(page);
  await usersPage.openUserDetails(userId).catch(() => {});
  return await usersPage.isUserDetailViewOpen();
}

/**
 * Opens the shared user-detail view (User Details / Communication / Login
 * History / Settings) from the Users list's row-menu "View Details" action.
 *
 * CONFIRMED LIVE 2026-08-24: the row's kebab (`[data-field="action"] button`)
 * offers exactly one item, "View Details", regardless of the target's role or
 * status sub-tab — see UsersPage.ts's own row-action-menu section for the
 * full recon writeup. Every step below is individually bounded, for the same
 * reason openPatientDetailFromList's steps are (this repo sets no
 * `actionTimeout`, so an unbounded click on a missing element burns the whole
 * scenario budget instead of failing fast).
 */
async function openUserDetailFromList(page: Page): Promise<boolean> {
  const usersPage = new UsersPage(page);
  await usersPage.selectSearchField('First Name').catch(() => {});
  const search = page.getByPlaceholder('Search for First Name');
  if (!(await search.waitFor({ state: 'visible', timeout: 10000 }).then(() => true).catch(() => false))) {
    return false;
  }
  await search.fill(REFERENCE_USER_SEARCH);
  // Debounced server refetch — same margin openPatientDetailFromList uses.
  await page.waitForTimeout(2500);

  const row = page.locator('[role="row"][data-id]').first();
  if (!(await row.waitFor({ state: 'visible', timeout: 15000 }).then(() => true).catch(() => false))) {
    return false;
  }
  const userId = (await row.getAttribute('data-id')) || '';
  if (!userId) return false;

  const actionButton = row.locator('[data-field="action"] button').first();
  if (!(await actionButton.waitFor({ state: 'visible', timeout: 15000 }).then(() => true).catch(() => false))) {
    return false;
  }
  await actionButton.click({ timeout: 8000 }).catch(() => {});

  const viewDetails = page.getByRole('menuitem', { name: 'View Details' });
  if (!(await viewDetails.waitFor({ state: 'visible', timeout: 8000 }).then(() => true).catch(() => false))) {
    // Leave no open menu behind — it would intercept the next screen's clicks.
    await page.keyboard.press('Escape').catch(() => {});
    return false;
  }
  await viewDetails.click({ timeout: 8000 }).catch(() => {});

  // isUserDetailViewOpen() is a real waitFor(), NOT isDetailTabVisible()'s
  // point-in-time isVisible() — CONFIRMED LIVE 2026-08-24 this distinction is
  // load-bearing here: calling isDetailTabVisible() immediately after this
  // click raced the page's own render and returned false nondeterministically
  // (an empty tab strip on one run, a stale LIST-page tab strip on another)
  // despite the URL having already changed to `/users/details/:id`. Same trap
  // openPatientDetailFromList avoids by returning isDetailViewOpen(), not a
  // snapshot read.
  return await usersPage.isUserDetailViewOpen();
}

/**
 * Polls `predicate` until it is true, or gives up.
 *
 * Needed because a check's "false" has to mean "the app does not offer this",
 * never "the app had not painted it yet". MEASURED on the clinic detail page: the
 * tab strip holds ZERO tabs immediately after the URL changes and all six by
 * ~2s — so the first version of the clinic-detail checks read an empty strip and
 * reported eight capabilities missing on a fully-granted role. The all-granted
 * calibration configuration is what caught it.
 *
 * A short timeout on purpose: this runs once per check per configuration, and a
 * genuinely revoked control has to cost little to observe.
 */
async function waitForTrue(predicate: () => Promise<boolean>, timeoutMs = 8000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await predicate().catch(() => false)) return true;
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
}

/** Every gated route the sidebar currently offers — the Tier-0 signal. */
export const SIDEBAR_ROUTES = ['/monitoring', '/reports', '/invoices', '/clinics', '/patients', '/users', '/roles'];

export async function visibleSidebarRoutes(page: Page): Promise<string[]> {
  // One evaluate rather than seven waitFors: this runs on every config and the
  // sidebar is either painted or it is not — there is nothing to stagger.
  await page.waitForTimeout(2500);
  return await page.evaluate((routes: string[]) => {
    const hrefs = Array.from(document.querySelectorAll('a[href^="/"]'))
      .map((a) => a.getAttribute('href') || '')
      .filter((href) => routes.includes(href));
    return routes.filter((route) => hrefs.includes(route));
  }, SIDEBAR_ROUTES);
}

// ---------------------------------------------------------------------------
// Category-level (module) checks — the leave-one-category-out tier
// ---------------------------------------------------------------------------

/**
 * Per category, the module-level signal that its whole surface is present.
 *
 * `null` means this category grants nothing observable at module level — either
 * because its screens live inside another module (Special Notes lives inside a
 * patient's monitoring detail; the four *-Management categories act on screens
 * reached through Users) or because it has no UI surface of its own at all
 * (Multi Factor Authentication is a single row action).
 */
export const MODULE_CHECKS: Record<
  string,
  { screen: CheckScreen; check: ((page: Page) => Promise<boolean>) | null; gap?: string; coGrantedBy?: string[] }
> = {
  'Clinic Management': { screen: 'any', check: (page) => sidebarHasRoute(page, '/clinics') },
  'Patient Management': { screen: 'any', check: (page) => sidebarHasRoute(page, '/patients') },
  'User Management': {
    screen: 'any',
    check: (page) => sidebarHasRoute(page, '/users'),
    // Measured: four other categories also grant this module — see USERS_MODULE_GRANTERS.
    coGrantedBy: USERS_MODULE_GRANTERS.filter((category) => category !== 'User Management'),
  },
  'Role Management': { screen: 'any', check: (page) => sidebarHasRoute(page, '/roles') },
  Reports: { screen: 'any', check: (page) => sidebarHasRoute(page, '/reports') },
  Billing: { screen: 'any', check: (page) => sidebarHasRoute(page, '/invoices') },
  'Admin Management': {
    screen: 'any',
    check: null,
    gap: 'Admin screens are reached through the Users module and are not automated; no module-level signal of their own.',
  },
  'Supervisor Management': {
    screen: 'any',
    check: null,
    gap: 'Supervisor screens are reached through the Users module and are not automated.',
  },
  'Support Staff Management': {
    screen: 'any',
    check: null,
    gap: 'Support Staff screens are reached through the Users module and are not automated.',
  },
  'Nurse Management': {
    screen: 'any',
    check: null,
    gap: 'Nurse screens are reached through the Users module and are not automated.',
  },
  'Special Notes': {
    screen: 'patient-detail',
    // Notes live inside the patient-detail view's "Show All Notes" panel, not
    // behind a route of their own — reuses the same signal as the toggle-level
    // "View Notes" check below.
    //
    // Previously carried a re-navigate-and-retry loop, on the theory that a
    // populated notes panel removes the "Show All Notes" trigger, so a second
    // openNotesPanel() on the same already-open page could never succeed.
    // CORRECTED 2026-08-28: the trigger is not removed at all. The panel is a
    // MODAL drawer (`MuiDrawer-modal`), so once it is open its own backdrop
    // covers the still-present trigger and the second click is intercepted —
    // which reads identically from the outside, and is why the earlier probe
    // was misread. openNotesPanel() is now idempotent (it returns immediately
    // when the drawer is already up), so the retry was dead code and the whole
    // failure mode is gone.
    check: async (page) => {
      try {
        await new MonitoringPage(page).openNotesPanel();
        return true;
      } catch {
        return false;
      }
    },
  },
  'Multi Factor Authentication': {
    screen: 'any',
    check: null,
    gap: 'Single row action ("Disable User\'s MFA") on a user row; no row-action helper exists on UsersPage.',
  },
  'Full Access': {
    screen: 'any',
    check: null,
    gap: 'Server-side override with no surface of its own — exercised by its own config, not by leave-one-out.',
  },
  'Security & Audit': {
    screen: 'any',
    check: null,
    gap: 'No Audit Log page exists in the app yet (confirmed live 2026-08-19: /audit-log, /audit, /security and ' +
      '/activity all redirect to /monitoring, and there is no sidebar or Settings-menu entry) — this permission ' +
      'was added to the RBAC panel ahead of its UI.',
  },
};

// ---------------------------------------------------------------------------
// Toggle-level checks
// ---------------------------------------------------------------------------

/** Reason strings reused across the many toggles blocked by the same gap. */
const GAPS = {
  /**
   * MEASURED 2026-09-02, and deliberately NOT a check any more.
   *
   * The Add Program control is offered to an Executive_Admin - the Patients row
   * menu reads `["View Details", "Add Program", "Deactivate Program"]` on the
   * reference patient AND on an arbitrary one - but the sweep's QA user sees only
   * `["View Details"]`, and the patient-detail view offers it nowhere either (its
   * only actions are "Merge Accounts" and "Show All Notes"). So the check read
   * `false` in EVERY configuration, calibration included, and turned most of the
   * category tier red for a reason that has nothing to do with the category being
   * revoked.
   *
   * Everything cheap has been ruled out, so this is a gap rather than a guess:
   *   - the ROLE grants it. `isPermissionEnabledScoped()` reads
   *     "Patient Management → Programs → Add Programs" as `true` (and
   *     "Deactivate Programs" too);
   *   - it is not stale session state. A FORCED FRESH login (full credentials +
   *     email MFA) sees the same single-item menu as a restored session;
   *   - it is not the app. The admin sees all three items at the same moment;
   *   - it is not screen state. Measured with no dialog, drawer or backdrop
   *     mounted, on the Overview tab, and again after the Patient Tags tab and
   *     with the notes drawer open - `0` buttons named "Add Program" in all three.
   *
   * What is left is a difference between the two PRINCIPALS that the granted
   * toggle does not explain - the likeliest candidates being "Full System Access"
   * (which the sweep deliberately excludes from its baseline, so the admin has it
   * and the QA role never will) or the QA user's lack of any clinic association
   * (its Add User wizard is the 2-step, no-clinic variant for a custom role).
   * Both are testable and neither is tested, so the honest state is `todo`.
   *
   * TO SETTLE IT: read the row menu as a SECOND slot's QA user (is it every
   * custom-role user or just this one?), then grant "Full System Access" to a
   * throwaway role and re-read. Whichever it is, note that "Deactivate Programs"
   * is gapped for an unrelated reason and would light up from the same finding.
   */
  programRowActionsPrincipalScoped:
    'CONFIRMED 2026-09-02: the Add Program control is offered to an Executive_Admin but not to the ' +
    "sweep's QA user, on a role that grants \"Add Programs\" and after a forced fresh login. Not a " +
    'permission signal until that principal difference is explained - see this entry in ' +
    'utils/permissionToggleChecks.ts for the four things already ruled out and the two probes that ' +
    'would settle it.',
  reportsOutOfScope:
    'Reports.feature deliberately scopes this suite to four of the six report types (Codes Progress, Patient Data, ' +
    'Clinic Monthly Goal, Code Summary) — "Patient Monitoring Report" and "Mass Data Report" have no pages/ReportsPage.ts ' +
    'coverage at all, so their "View Report"/"Download Report" toggles cannot be checked.',
  reportsNoDownloadControl:
    'pages/ReportsPage.ts has no standalone download control for this report type: Codes Progress Report renders no ' +
    'download control at all. Code Summary Report (which has no on-screen table - the "Download Report" button IS the ' +
    'report) and Patient Data Report (per-row button, checked after one broad search since 2026-10-21) are checked.',
  reportsClinicMonthlyGoalExport:
    "Clinic Monthly Goal Report's \"Download Report\" gates its Export CSV button (read in the build 2026-11-04: " +
    'DOWNLOAD_CLINIC_MONTHLY_GOAL_REPORT wraps it). The button renders only once a generated report holds rows, and ' +
    'generating means a POST /api/reports/clinic-monthly-report measured at 22-150s uncached - so a check would add up ' +
    'to minutes to every sweep configuration. Not wired yet; the control is real (an earlier note here said otherwise).',
  billingSend:
    '"Send Invoices" has no UI action distinct from "Create Invoices": the New Invoice wizard has no save-as-draft ' +
    'path, so "Send Invoice" is the last step of the SAME wizard the "Create Invoices" check already exercises (see ' +
    "CLAUDE.md's Invoice module notes) — there is no independently-gated control to check.",
  loginHistory: 'No login-history screen is automated anywhere in the repo.',
  userSubScreens: 'Reached through a user detail screen that this suite does not automate.',
  managementCategory:
    'Admin/Supervisor/Support-Staff/Nurse screens are reached through the Users module and are not automated.',
  // Retained as the Patient/Clinic Management branches' safety-net return — every
  // triple that could reach it is now handled by a more specific branch below,
  // so this should never actually surface, but a stale/renamed catalogue entry
  // falling through to it is still safer than an unhandled case.
  patientDetailTab: 'Needs a patient-detail tab check; no more specific gap reason matched this toggle.',
  programTypeDependentTab:
    'This tab tracks PROGRAM TYPE, not permission. CONFIRMED LIVE 2026-08-19 by opening three patients from both ' +
    'the Patients and Monitoring grids (byte-identical tab strips from either entry point): an RPM patient renders ' +
    '10 tabs including "Overview", "Sessions History" and "Login History", while PCM/BHI patients render only the ' +
    'other 7 — these three are device/session-related and simply absent for a non-device program. Checking tab ' +
    'presence against the generic "any patient named Jane" reference would therefore report a mismatch against a ' +
    'correct app. Closing this needs a reference patient guaranteed to hold an RPM program, which no durable ' +
    'fixture provides today (contrast Clinic Management\'s REFERENCE_CLINIC_NAME).',
  formsDownload:
    'Only a "View file" action exists for a form attachment, not a Download action. Its presence is confirmed ' +
    'live (2026-08-28: a Forms row carries exactly `aria-label="View file"` then `aria-label="Delete form"`), but ' +
    'mapping it to "Download Form" would be a guess about WHICH permission gates it — "View Forms" is at least as ' +
    'plausible a gate for a view control, and Forms\' own viewer is separately documented as rendering ' +
    'non-deterministically and slowly (see MonitoringPage.isFormViewerOpen). Deliberately left as a stated gap ' +
    'rather than a guessed-safe check: unlike Patient File Vault — where recon confirmed the row has no Download ' +
    'control at all, making "View File" the only possible realization of that permission — Forms has not been ' +
    'shown to lack one, so the same inference does not carry over.',
  editPatientInfo: 'No edit-patient method exists anywhere in PatientPage — only creation and read-back are automated.',
  // PENDING — revisit once the app-side issue below is fixed. Three toggles sit
  // here for what looked like one reason and is really two, only one of which is
  // an app problem. Keeping the distinction because acting on the wrong one
  // wastes a live run.
  controlNotHiddenWhenRevoked:
    'PENDING (2026-08-28) — no presence check today, for two DIFFERENT reasons depending on the toggle. ' +
    'What was measured: revoking each toggle on its own, against a reference patient holding every precondition, ' +
    'left the control rendered in all three cases — the Patient Tags row action button, the Forms row\'s ' +
    '"Delete form" icon, and the Patients row menu\'s "Deactivate Program" item. ' +
    '(1) PATIENT TAGS Enroll/Unroll — NOT an app defect. The two permissions share ONE unlabelled button, so its ' +
    'presence is co-granted: revoking Enroll alone leaves Unroll still granting the button, and clicking it on an ' +
    'Unenrolled row then attempts an enrol the server refuses (measured: `403 POST /api/patient-tags/enroll-patient`, ' +
    'row unchanged). Confirmed by the repo owner that revoking BOTH does hide it, which is the app behaving ' +
    'correctly. The faulty part was the leave-one-toggle-out EXPECTATION, not the app — exactly the co-grant this ' +
    'file already models for the Users module via `coGrantedBy`, and it should have been applied here first. ' +
    'TODO: re-add both as real presence checks with `coGrantedBy` naming each other, so a single-toggle ' +
    'configuration records them as not-verifiable instead of asserting something false. Verify with a four-way ' +
    'probe (neither revoked / Enroll only / Unroll only / both) before trusting it — that probe was written and ' +
    'not run. ' +
    '(2) DEACTIVATE PROGRAMS — a REAL app defect, confirmed by the repo owner: the row menu still offers ' +
    '"Deactivate Program" with the permission revoked, and no sibling permission plausibly co-grants that item. ' +
    'TODO: add the presence check once the app hides it. ' +
    '(3) DELETE FORMS — UNRESOLVED, and do not assume it matches either case above. It was never retested against ' +
    'the co-grant explanation; a delete icon has no obvious sibling sharing it, which points at (2), but that is ' +
    'reasoning and not a measurement. Settle it the same four-way way before writing anything. ' +
    'Whatever the cause, a check that PERFORMS the action is not affordable for (2) or (3): both are destructive or ' +
    'one-way (deactivating moves a program to Past Programs; deleting consumes the form), the sweep re-runs every ' +
    'check ~39 times, and re-seeding means driving the Add Program wizard or the Add a Form drawer that many times. ' +
    'Contrast the File Vault delete check, which CAN seed its own target per call because an upload is one cheap dialog. ' +
    'Until each case is settled, do NOT add a bare presence check: it passes the all-granted calibration and then ' +
    'fails forever in the leave-one-toggle-out pass, which reads as an app regression rather than as a check that ' +
    'was never valid.',
  // Retired 2026-08-28 — closed together by provisioning a reference patient
  // that holds each capability's precondition (utils/rbacReferencePatient.ts),
  // so Patient Management now has an EXPLICIT_CHECKS entry for every toggle
  // except "Edit Patient Information", "Download Form" and the three
  // program-type-dependent tabs. What each said, and what was actually wrong
  // with it, is worth keeping because the same mistake is easy to repeat:
  //   - needsEnrolledProgram (Care Codes, Deactivate Programs): correct that
  //     the capability needs an enrolled program, wrong to conclude the check
  //     was unwritable. The precondition was a VARIABLE, not an obstacle —
  //     provisioning it makes the signal clean. Note the failure it caused was
  //     a false MISMATCH in the granted direction, which is loud; the same
  //     shape in the revoked direction would have been a vacuous PASS.
  //   - patientTagAssignment (Enroll/Unroll): said no per-patient
  //     tag-assignment UI was driven anywhere — true of this repo, not of the
  //     app — and that two same-named surfaces made the mapping ambiguous.
  //     Recon settled it: Clinic Management's tab DEFINES tags, the
  //     patient-detail tab ATTACHES them. Worth re-probing an "ambiguous
  //     surface" gap before trusting it, exactly as billingInfoEditAmbiguous
  //     turned out to be wrong when re-probed.
  //   - logMonitoringTime: said the field was confirmed role-scoped
  //     (Nurse-only). It is confirmed ABSENT for Admin, which is a different
  //     claim — "this principal does not see it" does not establish WHY, and
  //     the permission-scoped reading explains the same observation. The
  //     all-granted calibration configuration is what distinguishes the two.
  // Retired 2026-08-28 — Special Notes' last three gaps closed together, and
  // both reasons turned out to rest on an untested assumption rather than a
  // measurement. Kept because the same mistakes generalise:
  //   - notesAddDataDependent: said the "Add Note" trigger is the panel's
  //     EMPTY-state control, so a populated panel might relocate it. It does
  //     relocate it — from `.drawer-content` to `.drawer-header` — and it is
  //     present in BOTH states, so the control was never data-dependent at all.
  //     The gap's own text admitted "that state is not confirmed live"; five
  //     minutes of recon settled it. A gap whose stated reason is "unverified"
  //     is a to-do, not a finding.
  //   - destructiveNeedsReference (Edit/Delete Notes): said the action needs a
  //     known existing record and no durable one exists. True at the time, and
  //     the answer was to CREATE one rather than to keep looking — the same
  //     move that closed Clinic Management's own destructive gaps, except the
  //     record here is seeded by a DIFFERENT PRINCIPAL (the admin) because the
  //     permission under test is what would otherwise be needed to seed it.
  //     Neither check ended up needing to perform a destructive action: Edit is
  //     non-destructive when it preserves the title, and Delete has a uniquely
  //     identifiable control to presence-check.
  clinicDetailRowAction: 'Needs a per-row action check inside the clinic detail tab; no helper exists.',
  // Retired 2026-08-28 — all three of Clinic Management's remaining gaps closed
  // in one pass, so this category now has an EXPLICIT_CHECKS entry for every one
  // of its 21 toggles:
  //   - clinicFileVaultDelete / patientTagsDeleteDestructive: both said the
  //     action was destructive with no guaranteed-safe target on an arbitrary
  //     clinic. True, and the answer was to stop looking for a pre-existing
  //     target — each check now SEEDS its own (an upload / a "QA Tag <hex>"),
  //     deletes exactly that, and asserts it is gone.
  //   - billingInfoEditAmbiguous: claimed the Billing tab reuses the outer
  //     clinic Edit button. Re-probed live and that was wrong — see the "Edit
  //     Billing Information" entry in EXPLICIT_CHECKS for what is actually there.
  mfaRowAction: 'No row-action helper on UsersPage for "Disable User\'s MFA".',
  usersRowAction:
    'The row menu has no control for this permission. NB the sibling "Mark User as Inactive" turned out ' +
    'to have one all along (closed 2026-08-28) — the 2026-08-24 recon that said otherwise had read a ' +
    'STALE menu, since a closed row menu stays mounted (see UsersPage.liveRowMenu). "Manage User Roles" ' +
    'turned out to have the same shape of miss, closed via the Edit User dialog\'s Role field rather than ' +
    'a row action — re-probe live before trusting THIS gap for anything still using it.',
  fullAccess: 'Server-side override — exercised by its own config rather than by a UI control.',
  auditLog:
    'No Audit Log page exists in the app yet (confirmed live 2026-08-19: /audit-log, /audit, /security and ' +
    '/activity all redirect to /monitoring, and there is no sidebar or Settings-menu entry) — this permission ' +
    'was added to the RBAC panel ahead of its UI.',
} as const;

/**
 * The explicit, verified checks. Anything absent from this map falls through to
 * a `null` check with a gap reason (see buildRegistry below), so adding coverage
 * later is a matter of adding an entry here — never of editing the catalogue.
 *
 * Keyed by `tripleKey()`.
 */
const EXPLICIT_CHECKS: Record<
  string,
  {
    screen: CheckScreen;
    check: (page: Page) => Promise<boolean>;
    coGrantedBy?: string[];
    /** See ToggleCheck.dependsOnCategories — carried through by buildRegistry(). */
    dependsOnCategories?: string[];
  }
> = {
  // ---- Role Management: fully covered, every selector confirmed live -------
  'Role Management → Roles → View Role': {
    screen: 'any',
    check: (page) => sidebarHasRoute(page, '/roles'),
  },
  'Role Management → Roles → Add Role': {
    screen: 'roles-list',
    check: async (page) =>
      await page
        .locator('button:has-text("Create a new role"), button:has-text("Create a Role"), button:has-text("Create A Role")')
        .first()
        .isVisible()
        .catch(() => false),
  },
  'Role Management → Roles → Edit Role': {
    screen: 'roles-list',
    check: async (page) => (await page.locator('button[aria-label="Edit role"]').count()) > 0,
  },
  'Role Management → Roles → Delete Role': {
    screen: 'roles-list',
    // The ENABLED delete affordance, not merely a delete cell: a system role's row
    // renders `span[aria-label="System roles cannot be deleted"]` instead, and
    // counting that as "delete is available" would pass even with the permission
    // revoked (confirmed live in RolePage.isRoleDeletable).
    check: async (page) => (await page.locator('span[aria-label="Delete role"] button').count()) > 0,
  },

  // ---- User Management ----------------------------------------------------
  'User Management → Users → View Users': {
    screen: 'any',
    check: (page) => sidebarHasRoute(page, '/users'),
    coGrantedBy: USERS_MODULE_GRANTERS.filter((category) => category !== 'User Management'),
  },
  'User Management → Users → Add Users': {
    screen: 'users-list',
    check: async (page) => await new UsersPage(page).isAddNewUserButtonVisible(),
    // Same union: with any *-Management category granted the Users screen — and its
    // "Add New User" button — stays reachable.
    coGrantedBy: USERS_MODULE_GRANTERS.filter((category) => category !== 'User Management'),
  },
  // MEASURED LIVE 2026-08-28 — the row menu's "Mark as Inactive" item
  // (`[data-field="action"]` kebab -> menu; see UsersPage's row-action-menu
  // section, whose earlier "the menu offers only View Details" reading this
  // corrects).
  //
  // Two rules govern the item, and conflating them is what makes a naive check
  // wrong in BOTH directions:
  //   1. The acting user's OWN row never offers it — you cannot deactivate
  //      yourself. That held with every category granted, so a check pointed at
  //      the QA user reads "absent" on a fully granted role: a permanent false
  //      mismatch. The target must be someone else.
  //   2. Otherwise it is gated by the TARGET's role tier, not by one global
  //      permission. Four configurations, one live session, same five rows:
  //
  //        configuration                          | system-role target | custom-role target
  //        ---------------------------------------|--------------------|-------------------
  //        everything granted                     | present            | present
  //        only "Mark User as Inactive" revoked    | PRESENT            | ABSENT
  //        only the four "Make X Inactive" revoked | ABSENT             | PRESENT
  //        all five revoked                       | absent             | absent
  //
  //      i.e. this toggle gates the item for a user on a CUSTOM role, and each
  //      *-Management category's "Make X Inactive" gates it for that tier's
  //      users. The separation is orthogonal, so there is NO coGrantedBy here —
  //      but only because the target is pinned to a custom-role user. Point it
  //      at a Nurse and the four tier categories co-grant it, and the
  //      leave-one-category-out pass reports a mismatch against a correct app.
  //
  // "System role" is the discriminator, and it is readable: the Roles list marks
  // a seeded role with `span[aria-label="System roles cannot be deleted"]` and a
  // custom one with an enabled `span[aria-label="Delete role"]`. Confirmed the
  // correspondence holds on all six roles measured (Nurse, Support Staff,
  // NXTSTIM Nurse and Elevated Supervisor are system + tier-gated; "Automated
  // Role …" and the sweep's own QA role are custom). That is what the
  // provisioning step uses to pick and persist the target.
  'User Management → Users → Mark User as Inactive': {
    screen: 'users-list',
    check: async (page) => {
      const targetId = readSharedFixtures().deactivationTargetUserId;
      if (!targetId) {
        // Loud rather than silently false: an unprovisioned fixture and a
        // revoked permission look identical from here, and this file's whole
        // discipline is that they must not.
        throw new Error(
          'No deactivation target user recorded — run the "reference deactivation target user" ' +
            'provisioning scenario in RBAC_Permission_Toggles.feature first'
        );
      }
      if (!(await focusRecordedUserRow(page, targetId))) return false;
      return await new UsersPage(page).isMarkInactiveActionAvailable(targetId);
    },
  },
  // CONFIRMED LIVE 2026-08-24: the "Edit" button on a user's detail view
  // (User Details tab) opens a dialog with First/Last Name, Email (disabled),
  // Phone, Gender, Language. Checked against the reference "QA"-named user
  // (see REFERENCE_USER_SEARCH); the shared detail view is the same component
  // regardless of the target's own role.
  //
  // CORRECTION 2026-08-31: this entry used to also claim the dialog has "no
  // Role field, so this is genuinely 'Edit Users' and not 'Manage User Roles'
  // in disguise" — that half was wrong (see "Manage User Roles"'s own entry
  // below). The dialog DOES carry a Role field; it just happens to be a
  // SEPARATE, independently-gated control from the rest of this form, not
  // "Edit Users" wearing a disguise. Both toggles are real and both are now
  // checked.
  'User Management → Users → Edit Users': {
    screen: 'user-detail',
    // Co-granted by the same five categories the Users MODULE is (see
    // USERS_MODULE_GRANTERS): each *-Management category carries its own
    // "Edit <tier> Details", and the detail view being edited belongs to some
    // tier. OBSERVED 2026-09-02 that revoking ONLY "User Management" leaves the
    // Edit button in place, and — this is the half that makes it a co-grant
    // rather than an ungated control — the all-revoked baseline in the same run
    // showed it correctly ABSENT. So it is gated by something; it just is not
    // gated by this one toggle alone.
    //
    // NOT yet confirmed by the four-way probe this repo requires before calling
    // a co-grant measured (revoke User Management AND all four *-Management,
    // expect it gone). Recording it here makes the leave-one-category-out
    // configuration report `not-verifiable` — an honest "this configuration
    // cannot observe it" — instead of a mismatch against a possibly-correct
    // app. Run the probe before promoting this comment.
    coGrantedBy: USERS_MODULE_GRANTERS.filter((category) => category !== 'User Management'),
    // CONFIRMED LIVE 2026-08-24, found by the all-granted calibration run
    // (this file's own required gate before trusting a mismatch): "Edit" is
    // scoped to the "User Details" tab being the ACTIVE one, not merely
    // present in the strip — isUserDetailViewOpen() only confirms the tab
    // BUTTON is there. Since checks share one open detail view and the MFA
    // check (which runs first, alphabetically/registration-order earlier)
    // leaves "Settings" active on the SAME reference user, a bare visibility
    // read here saw whatever tab a PRIOR check last selected instead of
    // "User Details" and reported a false mismatch on an all-granted role.
    // Explicitly reselecting the tab (openDetailTab is a real waitFor, not a
    // snapshot) makes this check independent of what ran before it.
    check: async (page) => {
      const usersPage = new UsersPage(page);
      await usersPage.openDetailTab('User Details');
      return await waitForTrue(() => usersPage.isEditUserButtonVisible(), 5000);
    },
  },
  // CONFIRMED LIVE 2026-08-24: the "Communication" tab on the shared
  // user-detail view — a read-only log grid (Communication Type, Billable
  // Service, Clinic ID, Patient Name, Patient ID, Date Uploaded, Time &
  // Duration, Comments), no Add control (matches the catalogue: User
  // Management's "User Communications" feature has only "View Communications",
  // no Add/Edit/Delete).
  'User Management → User Communications → View Communications': {
    screen: 'user-detail',
    // Co-granted by the tier categories, same union as the Users module: the
    // catalogue gives each tier its own "View <tier> Communications", and the
    // user-detail Communication tab is one shared component. MEASURED
    // 2026-09-02 (reproduced on retry): revoking only "User Management" leaves
    // the tab in place, while the all-revoked baseline in the same run showed it
    // correctly ABSENT — so it is gated, just not by this toggle alone.
    coGrantedBy: USERS_MODULE_GRANTERS.filter((category) => category !== 'User Management'),
    check: async (page) => await new UsersPage(page).isDetailTabVisible('Communication'),
  },
  // CONFIRMED LIVE 2026-08-24: the "Login History" tab on the shared
  // user-detail view (User ID, Device, Log In, Log Out, Country columns).
  'User Management → User Login History → View Login History': {
    screen: 'user-detail',
    // Co-granted by the tier categories — identical reasoning and identical
    // measurement to "View Communications" directly above (each tier carries its
    // own "View <tier> Login History"; the tab is one shared component).
    coGrantedBy: USERS_MODULE_GRANTERS.filter((category) => category !== 'User Management'),
    check: async (page) => await new UsersPage(page).isDetailTabVisible('Login History'),
  },
  // CONFIRMED LIVE 2026-08-31: the Edit User dialog's Role field (see
  // UsersPage's Edit User dialog section) is a real, interactive
  // `.c-multi-select-dropdown` — the identical component the Add User
  // wizard's role picker uses — not read-only text as an earlier recon here
  // claimed (see the "Edit Users" entry's own correction above).
  //
  // DEPENDS ON "Nurse Management", because the target is a Nurse. MEASURED
  // 2026-09-02 (and reproduced on retry): revoking Nurse Management alone makes
  // this read absent, since reaching a Nurse-tier user's detail view needs that
  // category's own view/edit permissions. Same "gated by the TARGET's tier" rule
  // "Mark User as Inactive" is documented for; the deactivation target sidesteps
  // it by being on a CUSTOM role, and moving this target to a custom role too
  // would make it observable in all 13 configurations — the reason that was not
  // done is that this app cannot delete a user, so it would strand the existing
  // one. Recorded as a dependency instead, which is honest: the configuration
  // reports `not-verifiable` rather than a mismatch.
  //
  // Targets a DEDICATED user (roleManagementTargetUserId) created purely to
  // be edited, never the QA user itself and never the deactivation target —
  // see that field's own comment in rbacTestIdentity.ts for why a THIRD
  // fixture, rather than reusing one of the other two, was the deliberate
  // choice: self-targeting risks the same self-row trap "Mark User as
  // Inactive" needed a dedicated fixture to avoid, and reusing the
  // deactivation target would couple two independently-toggled checks to one
  // shared fixture.
  //
  // screen: 'users-list', not 'user-detail' — this check's target is a
  // specific recorded id, not "whichever QA-named user the shared screen's
  // First-Name search returns first", so it does its own navigation inside
  // check() the same way "Mark User as Inactive" does.
  'User Management → Users → Manage User Roles': {
    screen: 'users-list',
    dependsOnCategories: ['Nurse Management'],
    check: async (page) => {
      const targetId = readSharedFixtures().roleManagementTargetUserId;
      if (!targetId) {
        // Loud rather than silently false — same rationale as the identical
        // guard on "Mark User as Inactive" above.
        throw new Error(
          'No role-management target user recorded — run the "reference role management target user" ' +
            'provisioning scenario in RBAC_Permission_Toggles.feature first'
        );
      }
      // 'Pending', not 'Active': the target is never activated by design (see
      // roleManagementTargetUserId's comment), so it permanently lives on the
      // Pending sub-tab — see openUserDetailById's own comment for what this
      // fixes.
      if (!(await openUserDetailById(page, targetId, 'Pending'))) return false;
      const usersPage = new UsersPage(page);
      await usersPage.openDetailTab('User Details');
      if (!(await waitForTrue(() => usersPage.isEditUserButtonVisible(), 5000))) return false;
      await usersPage.openEditUser();
      const canOpen = await usersPage.canOpenEditUserRoleDropdown();
      await usersPage.cancelEditUser();
      return canOpen;
    },
  },

  // ---- Multi Factor Authentication -----------------------------------------
  // CONFIRMED LIVE 2026-08-24: NOT a row action (corrects this toggle's
  // original GAPS.mfaRowAction assumption) — a single MuiSwitch under a
  // "Multifactor Authentication" heading on the user-detail Settings tab.
  // Checked only against a target whose MFA is currently OFF, where the
  // switch renders `Mui-disabled` regardless of permission (nothing to turn
  // off) — see UsersPage.isMfaDisableActionAvailable()'s own comment for what
  // is and isn't yet confirmed about the ON case.
  'Multi Factor Authentication → MFA → Disable User\'s MFA': {
    screen: 'user-detail',
    check: async (page) => {
      const usersPage = new UsersPage(page);
      if (!(await usersPage.isDetailTabVisible('Settings'))) return false;
      await usersPage.openDetailTab('Settings');
      return await usersPage.isMfaSwitchVisible();
    },
  },

  // ---- Clinic Management --------------------------------------------------
  'Clinic Management → Clinics → View Clinics': {
    screen: 'any',
    check: (page) => sidebarHasRoute(page, '/clinics'),
  },
  'Clinic Management → Clinics → Add Clinics': {
    screen: 'clinics-list',
    check: async (page) => await new ClinicPage(page).isAddClinicButtonVisible(),
  },
  'Clinic Management → Clinics → Make Clinics Inactive': {
    screen: 'clinics-list',
    // Read off a row's own action menu — the only place the action is offered.
    check: async (page) => {
      const clinicPage = new ClinicPage(page);
      if (!(await clinicPage.waitForRows())) return false;
      const firstRowId = await clinicPage.getFirstRowId().catch(() => '');
      if (!firstRowId) return false;
      const items = await clinicPage.getRowMenuItems(firstRowId).catch(() => [] as string[]);
      return items.some((item) => /inactiv/i.test(item));
    },
  },
  'Clinic Management → Clinics → Edit Clinics Details': {
    screen: 'clinic-detail',
    // Reselects Clinic Profile first, and that is load-bearing rather than tidy.
    // isEditActionVisible() is now pinned to `button.profile-edit-button`, which
    // is mounted ONLY while the Clinic Profile tab is active (confirmed live
    // 2026-08-28 — switching to Billing unmounts it and mounts the separate
    // `edit-button` this category's "Edit Billing Information" check reads). Every
    // clinic-detail check shares one open page, so without this the result would
    // depend on whichever tab the previous check happened to leave selected —
    // the exact trap "User Management → Users → Edit Users" documents and solves
    // the same way. Before the pin, the old locator matched EITHER button, so
    // this check silently passed off the Billing control when Billing was open.
    check: async (page) => {
      const clinicPage = new ClinicPage(page);
      if (!(await waitForTrue(() => clinicPage.isDetailTabVisible('Clinic Profile'), 8000))) return false;
      await clinicPage.openDetailTab('Clinic Profile');
      return await waitForTrue(() => clinicPage.isEditActionVisible(), 5000);
    },
  },
  'Clinic Management → Clinic Supervisors → View Clinic Supervisors': {
    screen: 'clinic-detail',
    check: async (page) => await new ClinicPage(page).isDetailTabVisible('Supervisor'),
  },
  'Clinic Management → Clinic Nurses → View Clinic Nurses': {
    screen: 'clinic-detail',
    check: async (page) => await new ClinicPage(page).isDetailTabVisible('Nurses'),
  },
  'Clinic Management → Patient Tags → View Patient Tags': {
    screen: 'clinic-detail',
    check: async (page) => await new ClinicPage(page).isDetailTabVisible('Patient Tags'),
  },
  'Clinic Management → Patient Tags → Add Patient Tags': {
    screen: 'clinic-detail',
    check: async (page) => {
      const clinicPage = new ClinicPage(page);
      if (!(await clinicPage.isDetailTabVisible('Patient Tags'))) return false;
      await clinicPage.openDetailTab('Patient Tags');
      return await waitForTrue(() => clinicPage.hasPatientTagsControls(), 5000);
    },
  },
  // Creates its own uniquely-named tag and deletes THAT one, closing the
  // previous gap ("irreversible with no cancel/back-out path and no
  // guaranteed-safe target tag") — the target is now one this check made
  // moments earlier, so nothing pre-existing is ever at risk. Mirrors the File
  // Vault delete check above and Patient Management's "Delete Patient Files".
  //
  // CONFIRMED LIVE 2026-08-28: a tag row's only affordance is a single
  // unlabelled MuiIconButton in its `[data-field="actions"]` cell (no
  // aria-label, no data-testid, an inline svg with no identifying attribute),
  // so there is no named control to presence-check — performing the delete and
  // asserting the row is gone is the only trustworthy signal, which is exactly
  // why this needs a self-seeded target. Same accepted trade-off as the File
  // Vault check: with the permission genuinely revoked the tag cannot be
  // removed and one disposable "QA Tag <hex>" row leaks per sweep run.
  'Clinic Management → Patient Tags → Delete Patient Tags': {
    screen: 'clinic-detail',
    check: async (page) => {
      const clinicPage = new ClinicPage(page);
      if (!(await waitForTrue(() => clinicPage.isDetailTabVisible('Patient Tags'), 8000))) return false;
      await clinicPage.openDetailTab('Patient Tags');
      // Matches steps/Clinic.ts's own "QA Tag <8 hex>" naming so a leaked row is
      // recognisable as this suite's, not a real clinic's data.
      const unique = randomUUID().replace(/-/g, '').slice(0, 8);
      const name = `QA Tag ${unique}`;
      try {
        await clinicPage.openAddPatientTag();
        await clinicPage.fillPatientTag({ name, description: `RBAC permission toggle sweep probe ${unique}` });
        await clinicPage.savePatientTag();
        // No seeded row means nothing to delete; returning true would be vacuous.
        if (!(await clinicPage.isPatientTagPresent(name, 20000))) return false;
        await clinicPage.deletePatientTag(name);
        return await clinicPage.isPatientTagAbsent(name, 10000);
      } catch {
        // Leave no Add-Patient-Tag or delete-confirmation dialog open — it would
        // intercept every later click on this shared clinic-detail page.
        await page.keyboard.press('Escape').catch(() => {});
        return false;
      }
    },
  },
  'Clinic Management → Clinic File Vault → View Files': {
    screen: 'clinic-detail',
    check: async (page) => await new ClinicPage(page).isDetailTabVisible('File Vault'),
  },
  'Clinic Management → Clinic File Vault → Upload Files': {
    screen: 'clinic-detail',
    check: async (page) => {
      const clinicPage = new ClinicPage(page);
      if (!(await clinicPage.isDetailTabVisible('File Vault'))) return false;
      await clinicPage.openDetailTab('File Vault');
      return await waitForTrue(() => clinicPage.hasFileVaultControls(), 5000);
    },
  },
  // CONFIRMED LIVE 2026-08-24: no clinic checked during recon already had a
  // File Vault entry, so this seeds one disposable upload (the same
  // testData/samplePDF.pdf fixture steps/Clinic.ts's own scenarios already
  // rely on) to get a real row to read "View File" off, then cleans it up —
  // closes a gap that previously had no download method at all to call.
  // Distinct from GAPS.clinicFileVaultDelete (still gapped):
  // that one is about DELETING an unknown PRE-EXISTING file found on an
  // arbitrary clinic, not about deleting a file this check uploaded itself.
  'Clinic Management → Clinic File Vault → Download Files': {
    screen: 'clinic-detail',
    check: async (page) => {
      const clinicPage = new ClinicPage(page);
      // See the "Billing" gate above — same isVisible()-never-waits race, same fix.
      if (!(await waitForTrue(() => clinicPage.isDetailTabVisible('File Vault'), 8000))) return false;
      await clinicPage.openDetailTab('File Vault');
      const { path: uploadPath, fileName } = uniqueSampleUploadFile();
      let seeded = false;
      try {
        await clinicPage.openFileUpload();
        await clinicPage.chooseFile(uploadPath);
        await clinicPage.confirmFileUpload();
        seeded = await clinicPage.isFilePresent(fileName, 45000);
        if (!seeded) return false;
        return await clinicPage.isFileViewButtonVisible(fileName);
      } catch {
        // A stuck "Media Upload" dialog (e.g. confirmFileUpload()'s click
        // never found the button enabled even after chooseFile()'s 3
        // retries) must not survive this check — left open, it intercepts
        // whatever check runs next on this same screen. CONFIRMED LIVE
        // 2026-08-27: this is what turned an app-side upload-validation
        // flake into Clinic Payments/Credit Log false mismatches downstream
        // — this catch fixes THAT. This one check can still occasionally
        // fail on its own, in isolation, when the retries aren't enough; that
        // residual is accepted as a contained flake rather than chased
        // further — not yet root-caused on the app side.
        await page.keyboard.press('Escape').catch(() => {});
        return false;
      } finally {
        if (seeded) {
          await clinicPage
            .openSingleFileDeleteDialog(fileName, 45000)
            .then(() => clinicPage.confirmSingleFileDelete())
            .catch(() => {});
        }
        fs.unlink(uploadPath, () => {});
      }
    },
  },
  'Clinic Management → Billing Information → View Billing Information': {
    screen: 'clinic-detail',
    check: async (page) => await new ClinicPage(page).isDetailTabVisible('Billing'),
  },
  // CONFIRMED LIVE 2026-08-28 — and this CORRECTS the 2026-08-19 finding that
  // used to sit here (that only one shared "Edit" button exists on the clinic
  // detail page, making this permission unobservable). Re-probed directly by
  // reading every `button` whose text is exactly "Edit" on each tab:
  //   Clinic Profile                -> 1 button, class `profile-edit-button`
  //   Billing > Billing Information -> 1 button, class `edit-button`
  // i.e. ONE Edit control is mounted at a time and the two are different
  // elements carrying different app hooks — the earlier reading was of the
  // page-object LOCATOR being over-broad (it listed `button.edit-button` AND
  // `main button:text-is("Edit")`, so it matched whichever tab was open), not of
  // the app conflating the two. Clicking the Billing one opens a
  // `.MuiModal-root` titled "Edit Billing Information" holding
  // `billingDetails.*`/`shippingDetails.*` fields (Cancel + Save Changes), NOT
  // the "Edit Clinic" wizard, so it is genuinely this permission's own control.
  // ClinicPage.detailEditButton() is now pinned to `profile-edit-button` so
  // "Edit Clinics Details" and this check can no longer read the same element.
  //
  // Presence-only, mirroring "Add Payments": nothing is opened, so there is no
  // dialog to cancel and none can survive into the next check on this screen.
  'Clinic Management → Billing Information → Edit Billing Information': {
    screen: 'clinic-detail',
    check: async (page) => {
      const clinicPage = new ClinicPage(page);
      // Same isVisible()-never-waits race the Payments/Credit Log checks below
      // document — the tab strip can still be mid-render right after gotoScreen.
      if (!(await waitForTrue(() => clinicPage.isDetailTabVisible('Billing'), 8000))) return false;
      await clinicPage.openDetailTab('Billing');
      try {
        // Explicit rather than relying on Billing defaulting to it: the checks
        // on this screen share one open page, so a sibling may have left
        // Payments or Credit Log selected — and THOSE sub-tabs render no Edit
        // control at all, which would read as a revoked permission.
        await clinicPage.openBillingSubTab('Billing Information');
      } catch {
        return false;
      }
      return await waitForTrue(() => clinicPage.isBillingInformationEditVisible(), 5000);
    },
  },
  // Seeds its own disposable upload and deletes THAT file, which is what closes
  // the previous gap ("needs a KNOWN existing file … no guaranteed-safe target
  // on an arbitrary clinic"). CONFIRMED LIVE 2026-08-28 that seeding is not a
  // convenience but a requirement: the probed clinic's File Vault read "Nothing
  // here yet." and its grid rendered no actions column at all, so on an
  // arbitrary clinic there is frequently nothing to target. Same shape as
  // Patient Management's "Delete Patient Files" check, including its accepted
  // trade-off: when this permission is genuinely revoked the delete cannot run
  // and the uploaded row leaks (no other account is available to clean up with
  // once Delete is off), and uniqueSampleUploadFile() gives every call its own
  // filename so a leaked row can never be mistaken for a sibling check's own
  // upload (see that helper's comment for the mismatch that caused).
  'Clinic Management → Clinic File Vault → Delete Files': {
    screen: 'clinic-detail',
    check: async (page) => {
      const clinicPage = new ClinicPage(page);
      if (!(await waitForTrue(() => clinicPage.isDetailTabVisible('File Vault'), 8000))) return false;
      await clinicPage.openDetailTab('File Vault');
      const { path: uploadPath, fileName } = uniqueSampleUploadFile();
      try {
        await clinicPage.openFileUpload();
        await clinicPage.chooseFile(uploadPath);
        await clinicPage.confirmFileUpload();
        // Without the seed actually landing there is nothing to delete, and
        // returning true here would be a vacuous pass.
        if (!(await clinicPage.isFilePresent(fileName, 45000))) return false;
        const opened = await clinicPage
          .openSingleFileDeleteDialog(fileName, 45000)
          .then(() => true)
          .catch(() => false);
        if (!opened) return false;
        await clinicPage.confirmSingleFileDelete();
        // The row actually going away is the signal — not the dialog having
        // opened, which only proves the affordance was rendered.
        return await clinicPage.isFileAbsent(fileName, 10000);
      } catch {
        // A stuck "Media Upload" or delete-confirmation dialog must not survive
        // into the next check on this shared page — see the "Download Files"
        // sibling for the false mismatches that caused.
        await page.keyboard.press('Escape').catch(() => {});
        return false;
      } finally {
        fs.unlink(uploadPath, () => {});
      }
    },
  },

  // Sub-tabs below all reuse openBillingSubTab()'s own waitFor() as the presence
  // signal: it throws if the sub-tab never renders, so each check wraps it in a
  // try/catch rather than checking visibility twice.
  'Clinic Management → Clinic Supervisors → Export Clinic Supervisors CSV': {
    screen: 'clinic-detail',
    check: async (page) => {
      const clinicPage = new ClinicPage(page);
      if (!(await clinicPage.isDetailTabVisible('Supervisor'))) return false;
      await clinicPage.openDetailTab('Supervisor');
      // hasListingControls() requires BOTH "Sort By" AND "Export CSV" — Sort By
      // is unaffected by this permission, so requiring both still isolates
      // Export CSV's own presence rather than passing on Sort By alone.
      return await waitForTrue(() => clinicPage.hasListingControls(), 5000);
    },
  },
  'Clinic Management → Clinic Nurses → Export Clinic Nurses CSV': {
    screen: 'clinic-detail',
    check: async (page) => {
      const clinicPage = new ClinicPage(page);
      if (!(await clinicPage.isDetailTabVisible('Nurses'))) return false;
      await clinicPage.openDetailTab('Nurses');
      return await waitForTrue(() => clinicPage.hasListingControls(), 5000);
    },
  },
  // Presence of the row's own "View Metrics" text button — NOT
  // getMonitoringMetrics(), which was the first implementation and had to be
  // replaced. Two independent reasons, both observed on the live run:
  //   1. It reported a false mismatch (expected true, actual false). It opens
  //      the Monitoring Metrics drawer and throws unless at least one
  //      `.metric-card` renders, so it conflates "the permission is granted"
  //      with "this clinic currently has monitoring data" — and it is wrapped
  //      in waitForTrue(), which re-ran the whole search+drawer cycle on a miss.
  //   2. It mutates screen state the checks after it inherit: searchInField()
  //      leaves the clinics grid filtered to one clinic and the drawer has to
  //      close cleanly. The very next configuration's 'clinic-detail' screen
  //      came back unreachable, taking its own checks down as not-verifiable.
  // The button is the actual permission-gated affordance, it is per-row
  // (confirmed live: exactly one in the first row, alongside the kebab), and
  // reading it leaves the grid exactly as it was.
  'Clinic Management → Clinic Metrics → View Clinic Metrics': {
    screen: 'clinics-list',
    check: async (page) => {
      const clinicPage = new ClinicPage(page);
      if (!(await clinicPage.waitForRows())) return false;
      return await page
        .locator('.MuiDataGrid-row')
        .first()
        .getByRole('button', { name: 'View Metrics' })
        .isVisible()
        .catch(() => false);
    },
  },
  'Clinic Management → Clinic Payments → View Payments': {
    screen: 'clinic-detail',
    check: async (page) => {
      const clinicPage = new ClinicPage(page);
      // isDetailTabVisible() is Locator.isVisible(), which never actually waits
      // (Playwright's own types say so) — right after gotoScreen the tab strip
      // can still be mid-render, so an un-retried read here raced "Billing" and
      // reported it absent moments before it mounted. CONFIRMED LIVE 2026-08-27.
      if (!(await waitForTrue(() => clinicPage.isDetailTabVisible('Billing'), 8000))) return false;
      await clinicPage.openDetailTab('Billing');
      try {
        await clinicPage.openBillingSubTab('Payments');
        return true;
      } catch {
        return false;
      }
    },
  },
  'Clinic Management → Clinic Payments → Add Payments': {
    screen: 'clinic-detail',
    // Presence-only: confirmed live the Payments sub-tab renders a "New
    // Payment" button matching openNewPaymentDialog()'s own locator — reading
    // its visibility avoids opening (and needing to cleanly cancel) a real
    // dialog for a check this cheap.
    check: async (page) => {
      const clinicPage = new ClinicPage(page);
      // isDetailTabVisible() is Locator.isVisible(), which never actually waits
      // (Playwright's own types say so) — right after gotoScreen the tab strip
      // can still be mid-render, so an un-retried read here raced "Billing" and
      // reported it absent moments before it mounted. CONFIRMED LIVE 2026-08-27.
      if (!(await waitForTrue(() => clinicPage.isDetailTabVisible('Billing'), 8000))) return false;
      await clinicPage.openDetailTab('Billing');
      try {
        await clinicPage.openBillingSubTab('Payments');
      } catch {
        return false;
      }
      return await page.locator('button:has-text("New Payment")').first().isVisible().catch(() => false);
    },
  },
  'Clinic Management → Credit Log → View Credit Log': {
    screen: 'clinic-detail',
    check: async (page) => {
      const clinicPage = new ClinicPage(page);
      // isDetailTabVisible() is Locator.isVisible(), which never actually waits
      // (Playwright's own types say so) — right after gotoScreen the tab strip
      // can still be mid-render, so an un-retried read here raced "Billing" and
      // reported it absent moments before it mounted. CONFIRMED LIVE 2026-08-27.
      if (!(await waitForTrue(() => clinicPage.isDetailTabVisible('Billing'), 8000))) return false;
      await clinicPage.openDetailTab('Billing');
      try {
        await clinicPage.openBillingSubTab('Credit Log');
        return true;
      } catch {
        return false;
      }
    },
  },

  // ---- Patient Management -------------------------------------------------
  'Patient Management → Patient Data → View All Patient Data': {
    screen: 'any',
    check: (page) => sidebarHasRoute(page, '/patients'),
  },
  'Patient Management → Patient Information → Add New Patients': {
    screen: 'patients-list',
    check: async (page) => await page.locator('button:has-text("Add Patient")').first().isVisible().catch(() => false),
  },
  'Patient Management → Patient Monitoring → View All Patient Monitoring Details': {
    screen: 'any',
    check: (page) => sidebarHasRoute(page, '/monitoring'),
  },
  'Patient Management → Patient Information → Merge Patient Accounts': {
    screen: 'patients-list',
    check: async (page) => await page.locator('button:has-text("Merge Accounts")').first().isVisible().catch(() => false),
  },
  // "Deactivate Programs" — CLOSED 2026-08-28. The 2026-08-19 false mismatch
  // this used to be gapped for was never about the permission: the "any patient
  // named Jane" reference could match a patient with no enrolled program, and
  // the row menu only offers "Deactivate Program" for one that has one. With a
  // PROVISIONED patient guaranteed to hold a program (utils/rbacReferencePatient.ts)
  // the precondition is no longer a variable, so the menu item's presence is a
  // clean signal.
  //
  // ...and that half of the diagnosis was right: with a provisioned patient the
  // menu item IS reliably offered. It is still not a usable signal, for the
  // OTHER reason measured on 2026-08-28 — the item stays in the menu with the
  // toggle revoked. See GAPS.controlNotHiddenWhenRevoked.
  //
  // Performing the deactivation instead is not an option here the way seeding
  // an upload is for the File Vault checks: deactivating is one-way through
  // this UI (the program moves to Past Programs), so it would consume the very
  // precondition every OTHER check against this patient depends on — and the
  // sweep runs it ~39 times, once per configuration.

  // ---- Patient Management: shared patient-detail view tabs — each reuses
  // MonitoringPage.isTabVisible()/openDetailTab() against the SAME detail view
  // openPatientDetailFromList() opens (see gotoScreen's 'patient-detail' case).
  // View-only checks read the tab bar directly; Add checks open (then cancel)
  // the real form/drawer since there's no separate "add button visible" reader.
  //
  // ONLY the seven tabs present for EVERY patient are checked here. CONFIRMED
  // LIVE 2026-08-19 by opening three patients from BOTH grids: "Overview",
  // "Sessions History" and "Login History" are present for an RPM patient (10
  // tabs) and ABSENT for PCM/BHI patients (7 tabs) — they track program type,
  // not permission, so checking them against an arbitrary reference patient
  // would report mismatches against a correct app. See
  // GAPS.programTypeDependentTab.
  'Patient Management → Patient Profile → View Patient Profile': {
    screen: 'patient-detail',
    check: async (page) => await new MonitoringPage(page).isTabVisible('Patient Profile'),
  },
  // NAMING NOTE (confirmed live 2026-08-19): catalogue says "Care Plan"
  // (singular); the live tab reads "Care Plans" (plural) — same drift pattern
  // already documented for Reports' "Code Progress Report"/"Codes Progress Report".
  'Patient Management → Care Plan → View Care Plan': {
    screen: 'patient-detail',
    check: async (page) => await new MonitoringPage(page).isTabVisible('Care Plans'),
  },
  'Patient Management → Past Programs → View Past Programs': {
    screen: 'patient-detail',
    check: async (page) => await new MonitoringPage(page).isTabVisible('Past Programs'),
  },
  'Patient Management → Forms → View Forms': {
    screen: 'patient-detail',
    // isTabVisible()'s {timeout} option is silently ignored by Playwright's
    // isVisible() (confirmed in its own type defs) — right after gotoScreen
    // the tab strip can still be mid-render, so wrap it for real retries.
    // CONFIRMED LIVE 2026-08-27: reproducibly false-mismatched at baseline.
    check: async (page) => await waitForTrue(() => new MonitoringPage(page).isTabVisible('Forms'), 8000),
  },
  // The patient-level File Vault, distinct from Clinic Management's own file
  // vault. CONFIRMED LIVE 2026-08-24 via a real upload+inspect+cleanup probe:
  // it's the SAME shared "Media Upload" widget Clinic Management's own File
  // Vault drives (identical dialog, epoch-ms rename-on-save, and a row's
  // exactly two buttons — "View File" then "Delete File", no separate
  // Download control) — see MonitoringPage.ts's own Patient File Vault
  // section for the full writeup.
  'Patient Management → Patient File Vault → View Patient Files': {
    screen: 'patient-detail',
    check: async (page) => await new MonitoringPage(page).isTabVisible('File Vault'),
  },
  'Patient Management → Patient File Vault → Upload Patient Files': {
    screen: 'patient-detail',
    // Panel-level presence only (the Upload trigger + dialog), not a real
    // upload — mirrors ClinicPage's own "Upload Files" check
    // (hasFileVaultControls()), which is checked the same way for the
    // identical reason: uploading is destructive to nothing, but a real
    // upload per calibration pass is unnecessary cost when the trigger's own
    // presence is the permission-gated affordance.
    check: async (page) => {
      const monitoringPage = new MonitoringPage(page);
      // See "Forms → View Forms" above — isTabVisible()'s timeout is ignored
      // by Playwright, so this needs an explicit retry to not race the tab
      // strip's render. CONFIRMED LIVE 2026-08-27.
      if (!(await waitForTrue(() => monitoringPage.isTabVisible('File Vault'), 8000))) return false;
      await monitoringPage.openFileVaultTab();
      return await waitForTrue(
        () => page.getByRole('button', { name: 'Upload File', exact: true }).first().isVisible().catch(() => false),
        5000
      );
    },
  },
  // Seeds one disposable upload (the same testData/samplePDF.pdf fixture
  // Clinic Management's own File Vault check reuses) to get a real row to
  // read "View File" off — "View File" is the realization of "Download
  // Patient Files", not a separate control (see the section comment above).
  'Patient Management → Patient File Vault → Download Patient Files': {
    screen: 'patient-detail',
    check: async (page) => {
      const monitoringPage = new MonitoringPage(page);
      // See "Forms → View Forms" above — isTabVisible()'s timeout is ignored
      // by Playwright, so this needs an explicit retry to not race the tab
      // strip's render. CONFIRMED LIVE 2026-08-27.
      if (!(await waitForTrue(() => monitoringPage.isTabVisible('File Vault'), 8000))) return false;
      await monitoringPage.openFileVaultTab();
      const { path: uploadPath, fileName } = uniqueSampleUploadFile();
      let seeded = false;
      try {
        await monitoringPage.openPatientFileUpload();
        await monitoringPage.choosePatientFile(uploadPath);
        await monitoringPage.confirmPatientFileUpload();
        seeded = await monitoringPage.isPatientFilePresent(fileName, 45000);
        if (!seeded) return false;
        return await monitoringPage.isPatientFileViewButtonVisible(fileName);
      } catch {
        // See the clinic-side "Download Files" check — a stuck Media Upload
        // dialog must not survive into whatever check runs next.
        await page.keyboard.press('Escape').catch(() => {});
        return false;
      } finally {
        if (seeded) {
          await monitoringPage
            .openPatientFileDeleteDialog(fileName, 45000)
            .then(() => monitoringPage.confirmPatientFileDelete())
            .catch(() => {});
        }
        fs.unlink(uploadPath, () => {});
      }
    },
  },
  // Unlike the other cases the since-retired `destructiveNeedsReference` gap
  // covered (which need a KNOWN PRE-EXISTING record), this seeds and
  // deletes its own disposable file — the same seed-then-verify shape as
  // "Download Patient Files" above, just asserting the Delete action itself
  // rather than using delete purely as cleanup.
  //
  // CONFIRMED LIVE — this toggle IS now in the curated high-risk
  // leave-one-toggle-out pass (its permission name starts with "Delete",
  // matching HIGH_RISK_TOGGLE_KEYS' regex), so the risk the previous version
  // of this comment called theoretical does fire: when Delete Patient Files
  // is the one revoked, the upload above succeeds but the delete correctly
  // can't, leaking a disposable file onto the reference patient's vault. That
  // leak is still accepted (there is no other account to clean it up with
  // once Delete is off) — what changed is uniqueSampleUploadFile() giving
  // every check its own filename, so the leaked row no longer collides with
  // "Download Patient Files"' OWN literal-named lookup when it runs as this
  // toggle's sibling straight afterward (see that helper's own comment for
  // the mismatch this caused).
  'Patient Management → Patient File Vault → Delete Patient Files': {
    screen: 'patient-detail',
    check: async (page) => {
      const monitoringPage = new MonitoringPage(page);
      // See "Forms → View Forms" above — isTabVisible()'s timeout is ignored
      // by Playwright, so this needs an explicit retry to not race the tab
      // strip's render. CONFIRMED LIVE 2026-08-27.
      if (!(await waitForTrue(() => monitoringPage.isTabVisible('File Vault'), 8000))) return false;
      await monitoringPage.openFileVaultTab();
      const { path: uploadPath, fileName } = uniqueSampleUploadFile();
      try {
        await monitoringPage.openPatientFileUpload();
        await monitoringPage.choosePatientFile(uploadPath);
        await monitoringPage.confirmPatientFileUpload();
        if (!(await monitoringPage.isPatientFilePresent(fileName, 45000))) return false;
        const opened = await monitoringPage
          .openPatientFileDeleteDialog(fileName, 45000)
          .then(() => true)
          .catch(() => false);
        if (!opened) return false;
        await monitoringPage.confirmPatientFileDelete();
        return await monitoringPage.isPatientFileAbsent(fileName, 10000);
      } catch {
        // See "Download Patient Files" — a stuck dialog (Media Upload or the
        // delete confirmation) must not survive into the next check.
        await page.keyboard.press('Escape').catch(() => {});
        return false;
      } finally {
        fs.unlink(uploadPath, () => {});
      }
    },
  },
  // The PATIENT's own tags tab, mirroring how Clinic Management's same-named
  // "View Patient Tags" permission maps to the CLINIC detail's Patient Tags tab.
  'Patient Management → Patient Tags → View Patient Tags': {
    screen: 'patient-detail',
    check: async (page) => await new MonitoringPage(page).isTabVisible('Patient Tags'),
  },
  // Enroll/Unroll Patient Tags: NOT checked — see GAPS.controlNotHiddenWhenRevoked.
  // Both were written as presence checks against the patient-detail Patient Tags
  // tab (the surface recon confirmed is the right one, unlike the old gap's
  // "which of two same-named tabs?" doubt) and both were then MEASURED as
  // unusable: with the toggle revoked the action button is still rendered.
  // "View Care Codes" — CLOSED 2026-08-28, and the surface it reads was found
  // by measurement rather than by the obvious guess, which was wrong.
  //
  // The obvious guess is the Care Plans tab's CODE CARDS, since those are
  // literally captioned with CPT codes. CONFIRMED LIVE that they are the wrong
  // surface: with only this toggle revoked the cards still render in full, and
  // the network says exactly why — `GET /api/monitorings/care-plans` answers
  // 200 (it is gated by "View Care Plan", already checked off the tab strip)
  // while `GET /api/monitorings/currently-monitoring-care-codes` answers 403.
  // That second endpoint feeds the on-page monitoring TIMER, which names the
  // currently-accruing care code ("01 : 43 / 10 : 00 - 19 : 59"). Measured in
  // both directions on the reference patient: timer present with the toggle
  // granted, absent with it revoked.
  //
  // Worth remembering as a method, not just a fact: when a check reports a
  // control still present after its own toggle is revoked, reading the NETWORK
  // separates "this permission is not enforced" from "this permission gates a
  // different surface than I assumed". Here it was the latter, and a card-based
  // check would have been a permanent false mismatch.
  'Patient Management → Care Codes → View Care Codes': {
    screen: 'patient-detail',
    check: async (page) => {
      const monitoringPage = new MonitoringPage(page);
      if (!(await waitForTrue(() => monitoringPage.isTabVisible('Care Plans'), 8000))) return false;
      // openCarePlansTab() waits on the first code card and THROWS when none
      // appears, which is a legitimate observation here rather than an error —
      // so tolerate it and let the timer read below be the actual answer.
      await monitoringPage.openDetailTab('Care Plans').catch(() => {});
      return (await monitoringPage.getVisibleTimerText(12000)) !== null;
    },
  },
  // "Log Monitoring Time" — CLOSED 2026-08-28. The old gap called the only
  // candidate signal role-scoped (Nurse-only) rather than permission-scoped.
  // Recon showed the field is absent for Executive_Admin too, which is what
  // "role-scoped" was inferred from — but Admin not holding this permission
  // explains that observation just as well, and the field IS the capability:
  // "Log Time from Patient Profile" is the only control in the app that credits
  // time to a patient's program timer (see MonitoringPage.addCommunication).
  // The all-granted calibration configuration is the gate on that reading.
  'Patient Management → Patient Monitoring → Log Monitoring Time': {
    screen: 'patient-detail',
    check: async (page) => {
      const monitoringPage = new MonitoringPage(page);
      if (!(await waitForTrue(() => monitoringPage.isTabVisible('Communications'), 8000))) return false;
      await monitoringPage.openDetailTab('Communications');
      try {
        await monitoringPage.openAddCommunicationForm();
      } catch {
        return false;
      }
      const present = await monitoringPage.isLogTimeFieldPresent();
      await monitoringPage.cancelAddCommunicationForm().catch(() => {});
      // cancelAddCommunicationForm() swallows a failure to close, and a stuck
      // form's backdrop intercepts the next check's clicks on this same page —
      // CONFIRMED LIVE as the cause of a false mismatch on the check that ran
      // next (see "Add Communications" below for the full history).
      if (await monitoringPage.isAddCommunicationFormOpen().catch(() => false)) {
        await page.keyboard.press('Escape').catch(() => {});
      }
      return present;
    },
  },
  // "Delete Forms": NOT checked — see GAPS.controlNotHiddenWhenRevoked. The old
  // gap ("no delete-form action exists anywhere in PatientPage/MonitoringPage")
  // was true of this repo and not of the app — a Forms row carries
  // `aria-label="View file"` then `aria-label="Delete form"`, both always
  // rendered, and MonitoringPage.deleteForm() now drives the real flow for the
  // Nurse scenario that needed it. It is still not a usable RBAC signal: the
  // icon stays rendered with the toggle revoked.
  //
  // "Delete Communications" — CLOSED 2026-08-28. The old gap
  // (destructiveNeedsReference) said the action needed a known existing record
  // and no durable reference existed. One does now: the reference patient is
  // provisioned with a communication, so the row's delete affordance is always
  // there to read. Presence-only for the same reason Delete Forms is.
  'Patient Management → Communications → Delete Communications': {
    screen: 'patient-detail',
    check: async (page) => {
      const monitoringPage = new MonitoringPage(page);
      if (!(await waitForTrue(() => monitoringPage.isTabVisible('Communications'), 8000))) return false;
      await monitoringPage.openDetailTab('Communications');
      return await monitoringPage.isCommunicationDeleteActionAvailable();
    },
  },
  'Patient Management → Forms → Add Forms': {
    screen: 'patient-detail',
    check: async (page) => {
      const monitoringPage = new MonitoringPage(page);
      // See "Forms → View Forms" — isTabVisible() never actually waits.
      if (!(await waitForTrue(() => monitoringPage.isTabVisible('Forms'), 8000))) return false;
      await monitoringPage.openDetailTab('Forms');
      try {
        await monitoringPage.openAddFormDrawer();
      } catch {
        return false;
      }
      const opened = await monitoringPage.isAddFormDrawerOpen();
      await monitoringPage.clickCancelOnAddForm().catch(() => {});
      return opened;
    },
  },
  'Patient Management → Communications → View Communications': {
    screen: 'patient-detail',
    // See "Forms → View Forms" — isTabVisible() never actually waits.
    check: async (page) => await waitForTrue(() => new MonitoringPage(page).isTabVisible('Communications'), 8000),
  },
  'Patient Management → Communications → Add Communications': {
    screen: 'patient-detail',
    check: async (page) => {
      const monitoringPage = new MonitoringPage(page);
      if (!(await waitForTrue(() => monitoringPage.isTabVisible('Communications'), 8000))) return false;
      await monitoringPage.openDetailTab('Communications');
      try {
        await monitoringPage.openAddCommunicationForm();
      } catch {
        return false;
      }
      const opened = await monitoringPage.isAddCommunicationFormOpen();
      await monitoringPage.cancelAddCommunicationForm().catch(() => {});
      // cancelAddCommunicationForm()'s own "wait for hidden" swallows a
      // failure to close, so a stuck form/backdrop can survive into whatever
      // check runs next on this same patient-detail page and intercept ITS
      // click. CONFIRMED LIVE 2026-08-27: this is what made the very next
      // check in registry order ("Special Notes → View Notes") false-mismatch
      // — its own openNotesPanel() properly waits, but the tab switch it needs
      // was blocked by this form never actually closing. Escape as a backstop.
      if (await monitoringPage.isAddCommunicationFormOpen().catch(() => false)) {
        await page.keyboard.press('Escape').catch(() => {});
      }
      return opened;
    },
  },

  // ---- Special Notes: lives inside the patient-detail view's "Show All
  // Notes" panel, not behind its own tab. FULLY covered as of 2026-08-28 —
  // all four toggles, closed by seeding one note on the reference patient AS
  // THE ADMIN (utils/rbacReferencePatient.ts's REFERENCE_NOTE_TITLE) so the QA
  // user has a card to act on that it did not need "Add Notes" to create.
  //
  // All three affordances were MEASURED as genuinely gated, one toggle at a
  // time on a live role, which matters because the sibling Patient Management
  // controls turned out NOT to be (see GAPS.controlNotHiddenWhenRevoked — the
  // reason that gap exists is exactly why these three were verified rather
  // than assumed):
  //   - "Add Notes" revoked  -> the "Add Note" trigger is gone; the list, the
  //     edit icon and the delete icon all remain.
  //   - "Edit Notes" revoked -> the edit icon is gone; delete and "Add Note"
  //     remain.
  //   - "Delete Notes" revoked -> the red trash icon is gone; edit and "Add
  //     Note" remain.
  // Each returned when its toggle was granted again.
  'Special Notes → Notes → View Notes': {
    screen: 'patient-detail',
    check: async (page) => {
      try {
        await new MonitoringPage(page).openNotesPanel();
        return true;
      } catch {
        return false;
      }
    },
  },
  // Retires the former `notesAddDataDependent` gap, whose whole premise —
  // that "Add Note" is an EMPTY-state-only control — is wrong. CONFIRMED LIVE
  // 2026-08-28: the trigger exists in both panel states and simply moves, from
  // `.drawer-content` beside the empty text to `.drawer-header` beside the
  // close X. So a populated panel (which the seeded note guarantees) still
  // offers it, and the check is data-independent rather than data-dependent.
  'Special Notes → Notes → Add Notes': {
    screen: 'patient-detail',
    check: async (page) => await new MonitoringPage(page).isAddNoteControlVisible(),
  },
  // PERFORMS the edit rather than reading the icon. The icon's presence is
  // itself a confirmed-gated signal, but an edit that actually lands proves the
  // whole capability, and it stays repeatable across all ~39 configurations
  // because tryEditNoteBody() preserves the title — the seeded note is still
  // findable by the next configuration, unlike a rename which would break its
  // own lookup. Non-destructive for the same reason.
  'Special Notes → Notes → Edit Notes': {
    screen: 'patient-detail',
    check: async (page) => {
      const reference = readReferencePatient();
      const probe = `RBAC toggle sweep edit probe ${randomUUID().replace(/-/g, '').slice(0, 8)}`;
      return await new MonitoringPage(page).tryEditNoteBody(referenceNoteTitle(reference), probe);
    },
  },
  // Presence, deliberately NOT the seed-then-delete shape Patient File Vault's
  // own Delete check uses. Two concrete reasons:
  //   1. The seeded note is SHARED and must survive. "Delete Notes" matches
  //      HIGH_RISK_TOGGLE_KEYS' `^Delete`, so the leave-one-toggle-out pass
  //      runs View/Add/Edit as its siblings in the SAME configuration — consume
  //      the note here and they have nothing left to hover.
  //   2. A note HAS an individually identifiable delete control (the red
  //      #CC142B trash, distinct from the blue edit icon beside it), which is
  //      precisely what a clinic tag row and a file vault row lack — their only
  //      affordance is one unlabelled icon button, which is what forced those
  //      checks to perform-and-assert-gone instead.
  // Safe as a presence check only because the gating was measured rather than
  // assumed; GAPS.controlNotHiddenWhenRevoked documents what happens when it is
  // not (a check that passes calibration and then fails forever afterwards).
  'Special Notes → Notes → Delete Notes': {
    screen: 'patient-detail',
    check: async (page) => {
      const reference = readReferencePatient();
      return await new MonitoringPage(page).isNoteDeleteActionVisible(referenceNoteTitle(reference));
    },
  },

  // ---- Reports: "View Report" per in-scope report type — the report CARD's
  // own presence, which (unlike the /reports sidebar link MODULE_CHECKS
  // already uses) is the one signal that can distinguish one report type from
  // another. Only the four report types Reports.feature/ReportsPage.ts cover
  // have a check; "Patient Monitoring Report" and "Mass Data Report" fall
  // through to GAPS.reportsOutOfScope. -------------------------------------
  'Reports → Code Progress Report → View Report': {
    // NAMING NOTE (confirmed live in pages/ReportsPage.ts): the catalogue
    // spells this "Code Progress Report" (singular); the live report card
    // reads "Codes Progress Report" (plural) — the check targets the live text.
    screen: 'reports-list',
    check: async (page) => await new ReportsPage(page).isReportCardVisible('Codes Progress Report'),
  },
  'Reports → Patient Data Report → View Report': {
    screen: 'reports-list',
    check: async (page) => await new ReportsPage(page).isReportCardVisible('Patient Data Report'),
  },
  'Reports → Clinic Monthly Goal Report → View Report': {
    screen: 'reports-list',
    check: async (page) => await new ReportsPage(page).isReportCardVisible('Clinic Monthly Goal Report'),
  },
  'Reports → Code Summary Report → View Report': {
    screen: 'reports-list',
    check: async (page) => await new ReportsPage(page).isReportCardVisible('Code Summary Report'),
  },
  // "Download Report": Code Summary Report's is a standalone button; Patient
  // Data Report's is per row, so its check runs one broad search first (added
  // 2026-10-21). Codes Progress renders no download control at all - see
  // GAPS.reportsNoDownloadControl; Clinic Monthly Goal's is its Export CSV,
  // not wired yet - see GAPS.reportsClinicMonthlyGoalExport.
  'Reports → Patient Data Report → Download Report': {
    screen: 'report-patient-data',
    check: async (page) => {
      const available = await new ReportsPage(page).isPatientDataDownloadActionAvailable();
      if (available === null) {
        // A search for "a" matching nobody means the grid itself is broken; say so rather than
        // let an absent row read as a revoked permission.
        console.log('[RBAC] Patient Data Report returned no rows for "a" - its Download Report control could not be observed');
        return false;
      }
      return available;
    },
  },
  'Reports → Code Summary Report → Download Report': {
    screen: 'report-code-summary',
    check: async (page) => await new ReportsPage(page).isDownloadReportButtonVisible(),
  },

  // ---- Billing: Invoices — row-menu action presence on the first invoice
  // row distinguishes each per-invoice capability; "Create Invoices" reads
  // the dashboard's own "New Invoice" button. --------------------------------
  'Billing → Invoices → View Invoices': {
    screen: 'any',
    check: (page) => sidebarHasRoute(page, '/invoices'),
  },
  'Billing → Invoices → Create Invoices': {
    screen: 'invoices-list',
    check: async (page) => await new InvoicePage(page).isNewInvoiceButtonVisible(),
  },
  'Billing → Invoices → Edit Invoices': {
    screen: 'invoices-list',
    check: (page) => firstInvoiceRowMenuHas(page, 'Edit Invoice'),
  },
  'Billing → Invoices → Void Invoices': {
    screen: 'invoices-list',
    check: (page) => firstInvoiceRowMenuHas(page, 'Void Invoice'),
  },
  'Billing → Invoices → Download Invoices': {
    screen: 'invoices-list',
    check: (page) => firstInvoiceRowMenuHas(page, 'Download Invoice'),
  },
  // NOTE: best-guess — mapped to the row menu's "Add External Payment"
  // action (the literal mark-as-paid-EXTERNALLY control). "Charge Clinic" is
  // a separate ONLINE-payment row action that may share this same permission
  // gate or may not; not confirmed live, so it is deliberately left unchecked
  // here rather than guessed at (see CLAUDE.md's option-list substring-match
  // warning — the same caution applies to guessing a permission mapping).
  'Billing → Invoices → Mark Invoices as Paid': {
    screen: 'invoices-list',
    check: (page) => firstInvoiceRowMenuHas(page, 'Add External Payment'),
  },
  // "Send Invoices": no independent check — see GAPS.billingSend.

  // ---- Billing: Credit Balances ---------------------------------------------
  // NOTE: best-guess — "Issue Credit Note" is a second row action that also
  // mutates a clinic's credit balance and may share this same permission
  // gate; not confirmed live, so only the literally-named "Adjust Credit
  // Balance" action is checked. Presence only, not the submit action itself —
  // "Adjust Balance" is a CONFIRMED APP DEFECT (see InvoicePage.submitCreditAdjustment)
  // that wedges the page, so this stops at opening the menu.
  'Billing → Credit Balances → Adjust Clinic Credit Balances': {
    screen: 'invoices-list',
    check: (page) => firstInvoiceRowMenuHas(page, 'Adjust Credit Balance'),
  },
};

/** Which gap reason applies to a triple that has no explicit check. */
function gapFor(triple: PermissionTriple): string {
  const { category, feature, permission } = triple;
  if (category === 'Reports') {
    // Every EXPLICIT_CHECKS entry for an in-scope report type's "View Report"
    // (and Code Summary Report's "Download Report") is covered above, so any
    // Reports triple reaching this fallback is either an out-of-scope report
    // type or a "Download Report" toggle with no standalone download control.
    if (feature === 'Patient Monitoring Report' || feature === 'Mass Data Report') return GAPS.reportsOutOfScope;
    return feature === 'Clinic Monthly Goal Report' ? GAPS.reportsClinicMonthlyGoalExport : GAPS.reportsNoDownloadControl;
  }
  if (category === 'Billing') return GAPS.billingSend;
  if (category === 'Full Access') return GAPS.fullAccess;
  if (category === 'Security & Audit') return GAPS.auditLog;
  if (category === 'Multi Factor Authentication') return GAPS.mfaRowAction;
  // Patient Management's own "Patient Login History" is excluded: unlike the
  // other categories' login-history features (which have no screen at all), its
  // tab DOES exist — it is just program-type-dependent, which is a different
  // reason and is stated in the Patient Management branch below.
  if (/Login History/i.test(feature) && category !== 'Patient Management') return GAPS.loginHistory;
  if (/^(Admin|Supervisor|Support Staff|Nurse) Management$/.test(category)) return GAPS.managementCategory;
  // Special Notes has no branch: all four of its toggles now have EXPLICIT_CHECKS
  // entries (closed 2026-08-28 by seeding an admin-authored reference note), so
  // nothing in that category can reach this function.
  if (category === 'Patient Management' && feature === 'Programs' && permission === 'Add Programs') {
    return GAPS.programRowActionsPrincipalScoped;
  }
  if (category === 'User Management') {
    return /Communications/i.test(feature) ? GAPS.userSubScreens : GAPS.usersRowAction;
  }
  if (category === 'Patient Management') {
    if (feature === 'Patient Information' && permission === 'Edit Patient Information') return GAPS.editPatientInfo;
    // The three patient-detail tabs that track program type rather than
    // permission — see GAPS.programTypeDependentTab for the live measurement.
    if (feature === 'Patient Overview' || feature === 'Session History' || feature === 'Patient Login History') {
      return GAPS.programTypeDependentTab;
    }
    // Reworked 2026-08-28 after provisioning a reference patient that holds
    // every patient-scoped precondition (utils/rbacReferencePatient.ts). That
    // closed Log Monitoring Time, View Care Codes and Delete Communications;
    // it also proved the remaining four are not closeable by ANY presence
    // check, because the app leaves their controls rendered after revocation.
    if (
      (feature === 'Patient Tags' && permission !== 'View Patient Tags') ||
      (feature === 'Forms' && permission === 'Delete Forms') ||
      feature === 'Programs'
    ) {
      return GAPS.controlNotHiddenWhenRevoked;
    }
    // Forms: "View Forms"/"Add Forms" are checked and "Delete Forms" is handled
    // just above; only "Download Form" reaches here.
    if (feature === 'Forms') return GAPS.formsDownload;
    // Safety net: every feature above is handled explicitly, so this only fires
    // if the catalogue grows a new Patient Management feature this file hasn't
    // been updated for yet.
    return GAPS.patientDetailTab;
  }
  if (category === 'Clinic Management') {
    // Every one of this category's 21 toggles now has an EXPLICIT_CHECKS entry
    // (the last three — Edit Billing Information, Delete Files, Delete Patient
    // Tags — closed 2026-08-28), so nothing should reach here. Kept as the
    // safety net for a catalogue that grows a new Clinic Management permission
    // this file has not been updated for yet, same rationale as Patient
    // Management's above.
    return GAPS.clinicDetailRowAction;
  }
  return 'No automatable signal identified yet.';
}

/**
 * Every toggle in the catalogue, each with either a check or a stated gap.
 *
 * Built from the catalogue rather than hand-listed so a permission can never be
 * silently omitted: if the app grows a toggle, it appears here as a `todo` the
 * moment the catalogue is updated, instead of vanishing from the sweep.
 */
function buildRegistry(): ToggleCheck[] {
  return allPermissionTriples().map((triple) => {
    const explicit = EXPLICIT_CHECKS[tripleKey(triple)];
    if (explicit) {
      // Every optional field must be listed here explicitly. A field added to
      // EXPLICIT_CHECKS but forgotten in this spread type-checks fine and is
      // silently dropped, so the behaviour it was meant to change simply never
      // happens — which is exactly what nearly shipped with
      // `dependsOnCategories`.
      return {
        ...triple,
        screen: explicit.screen,
        check: explicit.check,
        coGrantedBy: explicit.coGrantedBy,
        dependsOnCategories: explicit.dependsOnCategories,
      };
    }
    return { ...triple, screen: 'any' as CheckScreen, check: null, gap: gapFor(triple) };
  });
}

export const TOGGLE_CHECKS: ToggleCheck[] = buildRegistry();

export function checksForCategory(category: string): ToggleCheck[] {
  return TOGGLE_CHECKS.filter((entry) => entry.category === category);
}

export function verifiableChecksForCategory(category: string): ToggleCheck[] {
  return checksForCategory(category).filter((entry) => entry.check !== null);
}

/**
 * The curated leave-one-toggle-out set: destructive, irreversible or
 * data-exfiltrating permissions, where a granularity bug is a real incident and
 * where the category-level tier provably cannot see the difference (revoking the
 * whole category removes the surrounding screen too).
 *
 * Listed by key regardless of whether a check exists yet, so the intent is
 * recorded and the entries light up as coverage lands. The sweep reports the ones
 * without a check as `todo` rather than skipping them silently.
 */
export const HIGH_RISK_TOGGLE_KEYS: string[] = TOGGLE_CHECKS.filter((entry) =>
  /^(Delete|Void|Export|Download|Adjust|Merge|Disable|Make .* Inactive|Mark .* as (Paid|Inactive)|Modify|Manage|Unroll|Deactivate)/i.test(
    entry.permission
  )
).map(tripleKey);

/** Counts for the coverage line a sweep prints before it starts. */
export function coverageSummary(): {
  total: number;
  verifiable: number;
  todo: number;
  categoriesWithModuleCheck: number;
  highRisk: number;
  highRiskVerifiable: number;
} {
  const verifiable = TOGGLE_CHECKS.filter((entry) => entry.check !== null);
  const highRiskVerifiable = verifiable.filter((entry) => HIGH_RISK_TOGGLE_KEYS.includes(tripleKey(entry)));
  return {
    total: TOGGLE_CHECKS.length,
    verifiable: verifiable.length,
    todo: TOGGLE_CHECKS.length - verifiable.length,
    categoriesWithModuleCheck: Object.values(MODULE_CHECKS).filter((entry) => entry.check !== null).length,
    highRisk: HIGH_RISK_TOGGLE_KEYS.length,
    highRiskVerifiable: highRiskVerifiable.length,
  };
}

/**
 * Navigates to the screen a check needs.
 *
 * Returns whether it got there. A false return is NOT automatically a failed
 * check: when a whole module is revoked its screen is legitimately unreachable,
 * which is the expected result for the OFF half of the assertion. The sweep
 * records reachability alongside each result so "the control is gone" can be told
 * apart from "the screen never loaded" — the difference between a real pass and a
 * vacuous one.
 */
export async function gotoScreen(page: Page, screen: CheckScreen): Promise<boolean> {
  switch (screen) {
    case 'any':
      return true;
    case 'clinics-list':
      return await navigate(page, '/clinics');
    case 'patients-list':
      return await navigate(page, '/patients');
    case 'patient-detail': {
      // Not a URL-prefix check like the other screens: "View Details" from the
      // Patients list navigates to `/monitoring/details/:id` (confirmed live
      // 2026-08-19), a different route entirely — reachability here means the
      // shared detail view's tab strip actually rendered, not any particular URL.
      if (!(await navigate(page, '/patients'))) return false;
      return await openPatientDetailFromList(page);
    }
    case 'monitoring-list':
      return await navigate(page, '/monitoring');
    case 'users-list':
      return await navigate(page, '/users');
    case 'user-detail': {
      // Not a URL-prefix check: "View Details" from the Users list navigates to
      // `/users/details/:id` (confirmed live 2026-08-24) — reachability here
      // means the shared detail view's tab strip actually rendered.
      if (!(await navigate(page, '/users'))) return false;
      return await openUserDetailFromList(page);
    }
    case 'roles-list':
      return await navigate(page, '/roles');
    case 'reports-list':
      return await navigate(page, '/reports');
    case 'invoices-list':
      return await navigate(page, '/invoices');
    case 'report-patient-data': {
      if (!(await navigate(page, '/reports'))) return false;
      const reportsPage = new ReportsPage(page);
      if (!(await reportsPage.isReportCardVisible('Patient Data Report'))) return false;
      await reportsPage.openReport('Patient Data Report').catch(() => {});
      return /^\/reports\/patient-data-report/i.test(new URL(page.url()).pathname);
    }
    case 'report-code-summary': {
      if (!(await navigate(page, '/reports'))) return false;
      const reportsPage = new ReportsPage(page);
      if (!(await reportsPage.isReportCardVisible('Code Summary Report'))) return false;
      await reportsPage.openReport('Code Summary Report').catch(() => {});
      if (!/\/reports\/code-summary-report/i.test(new URL(page.url()).pathname)) return false;
      // Same "did the screen actually paint" gate navigate() applies generically:
      // the URL updates before the report page's own content — including its
      // Download Report button, which isDownloadReportButtonVisible() reads with
      // no wait of its own — has necessarily rendered. Observed live as an
      // intermittent false mismatch on "Download Report" without this.
      await waitForTrue(async () => {
        const text = await page.locator('main').innerText().catch(() => '');
        return (text || '').trim().length > 80;
      }, 10000);
      return true;
    }
    case 'clinic-detail': {
      if (!(await navigate(page, '/clinics'))) return false;
      const clinicPage = new ClinicPage(page);
      if (!(await clinicPage.waitForRows())) return false;
      await clinicPage.openFirstClinicDetails().catch(() => {});
      if (!(await clinicPage.isOnDetailPage())) return false;
      // The URL changes BEFORE the detail page paints: measured, the tab strip
      // holds zero tabs at that moment and all six ~2s later. Returning here
      // without waiting made every clinic-detail check read an empty strip and
      // report its capability missing on a fully-granted role.
      await waitForTrue(async () => (await page.locator('[role="tab"]').count()) > 0, 15000);
      return true;
    }
    default:
      return false;
  }
}

async function navigate(page: Page, route: string): Promise<boolean> {
  await page.goto(route, { waitUntil: 'domcontentloaded' }).catch(() => {});
  await page.waitForTimeout(1500);
  // The app redirects an unpermitted route away rather than rendering a 403, so
  // "did we stay here" is the reachability test.
  const onRoute = () => new RegExp(`${route}(/|$|\\?)`).test(new URL(page.url()).pathname + '?');
  if (!onRoute()) return false;
  // Then wait for the screen to actually PAINT. Not cosmetic: a check that reads
  // an unpainted screen reports its control absent, which is a false MISMATCH
  // when the permission is on and — worse — a VACUOUS PASS when it is off.
  // Measured: the "Add Patient" button was missed in one of five configurations
  // purely because the list had not finished rendering.
  await waitForTrue(async () => {
    const text = await page.locator('main').innerText().catch(() => '');
    return (text || '').trim().length > 80;
  }, 12000);
  return onRoute();
}

// ---------------------------------------------------------------------------
// Running the checks
// ---------------------------------------------------------------------------

export type CheckOutcome = 'pass' | 'mismatch' | 'todo' | 'not-verifiable';

export interface CheckResult extends PermissionTriple {
  outcome: CheckOutcome;
  /** What the check was supposed to observe for this configuration. */
  expected: boolean;
  /** What it actually observed (null when it could not observe at all). */
  actual: boolean | null;
  /** Whether the screen the check needs was reachable. */
  screenReachable: boolean;
  detail?: string;
}

/**
 * Runs `checks` against `page` and returns one result each.
 *
 * Two things here are deliberate rather than incidental:
 *
 * 1. Checks are GROUPED BY SCREEN and each screen is navigated to once. Opening
 *    a clinic detail page costs several seconds and a dozen checks need the same
 *    one; navigating per check would multiply the sweep's cost by roughly the
 *    number of checks per screen.
 *
 * 2. An unreachable screen does NOT silently become "capability absent". When a
 *    whole module is revoked its screen is legitimately unreachable, so for
 *    `expected === false` that IS the correct observation and is recorded as a
 *    pass with `screenReachable: false` noted. But for `expected === true` an
 *    unreachable screen is recorded as `not-verifiable`, never as a mismatch —
 *    the check could not run, and reporting it as a failed permission would
 *    blame the app for a navigation problem.
 */
export async function runChecks(page: Page, checks: ToggleCheck[], expected: boolean): Promise<CheckResult[]> {
  const results: CheckResult[] = [];

  const withCheck = checks.filter((entry) => entry.check !== null);
  for (const entry of checks.filter((entry) => entry.check === null)) {
    results.push({
      category: entry.category,
      feature: entry.feature,
      permission: entry.permission,
      outcome: 'todo',
      expected,
      actual: null,
      screenReachable: false,
      detail: entry.gap,
    });
  }

  const screens = [...new Set(withCheck.map((entry) => entry.screen))];
  for (const screen of screens) {
    const reachable = await gotoScreen(page, screen);
    for (const entry of withCheck.filter((item) => item.screen === screen)) {
      // Each observation gets its OWN named node in the Playwright report.
      //
      // This is half of what makes a failing sweep readable. The area used to
      // report one Playwright test per sweep TIER, so a failure said
      // "83 mismatches" and named no permission anywhere a reader would look
      // without opening an attachment. The scenario breakdown supplies the
      // other half (the test's own title names the category under test); this
      // supplies the permission, with its own duration, so a check that HANGS
      // is as visible as one that mismatches. See assertNoSweepMismatches() in
      // utils/rbacSweepReport.ts for the soft assertion that turns a mismatch
      // into a red node under this one.
      await reportStep(`[RBAC] ${tripleKey(entry)}`, async () => {
        const key = tripleKey(entry);
        if (!reachable && expected) {
          console.log(`[Verify] ${key} — could not reach the "${screen}" screen; not verifiable this configuration`);
          results.push({
            category: entry.category,
            feature: entry.feature,
            permission: entry.permission,
            outcome: 'not-verifiable',
            expected,
            actual: null,
            screenReachable: false,
            detail: `The "${screen}" screen was not reachable while the permission was ON`,
          });
          return;
        }

        let actual: boolean;
        if (!reachable) {
          // expected === false and the screen is gone: the capability is provably
          // unavailable, which is exactly what was asserted.
          actual = false;
        } else if (expected) {
          // Retry ONLY when presence is expected. A control that is genuinely absent
          // can never become present, so polling the absence case would make every
          // revoked capability cost the full timeout for nothing; a control that IS
          // present may simply not have painted yet, and that was a real source of
          // false mismatches before this retry existed.
          actual = await waitForTrue(() => entry.check!(page), 6000);
        } else {
          actual = await entry.check!(page).catch(() => false);
        }

        const outcome: CheckOutcome = actual === expected ? 'pass' : 'mismatch';
        // Leads with PASS/MISMATCH so a long sweep log can be scanned for
        // failures at a glance, and only calls out the screen when it's the
        // unusual case (unreachable) rather than repeating "reachable: true"
        // on every single line.
        const screenNote = reachable ? `screen: ${screen}` : `screen: ${screen} — UNREACHABLE`;
        console.log(
          `[Verify] ${outcome.toUpperCase()}  ${key} — expected ${expected}, got ${actual} (${screenNote})`
        );
        results.push({
          category: entry.category,
          feature: entry.feature,
          permission: entry.permission,
          outcome,
          expected,
          actual,
          screenReachable: reachable,
        });
      });
    }
  }
  return results;
}

/**
 * Runs `body` as a named Playwright report step when a test is running, and
 * plainly otherwise.
 *
 * The fallback is not defensive padding: `test.step()` THROWS when there is no
 * running test, and this registry is also exercised by one-off ts-node probes
 * (the coverage/enumeration scripts). Detecting once and binding accordingly
 * keeps those usable without wrapping every call site in a try/catch that would
 * also swallow real failures from `body`.
 */
async function reportStep(title: string, body: () => Promise<void>): Promise<void> {
  if (insideRunningTest()) {
    await test.step(title, body);
    return;
  }
  await body();
}

function insideRunningTest(): boolean {
  try {
    test.info();
    return true;
  } catch {
    return false;
  }
}

/**
 * Records checks as `not-verifiable` without running them.
 *
 * Used when a configuration provably cannot observe a signal — most importantly
 * when the signal is co-granted by a category that is still granted (see
 * `coGrantedBy`). Recording rather than skipping keeps the count honest: the
 * report shows the observation was attempted and why it could not be made,
 * instead of the toggle silently vanishing from the tally.
 */
export function notVerifiable(checks: ToggleCheck[], expected: boolean, detail: string): CheckResult[] {
  return checks.map((entry) => {
    console.log(`[Verify] ${tripleKey(entry)} — not verifiable this configuration: ${detail}`);
    return {
      category: entry.category,
      feature: entry.feature,
      permission: entry.permission,
      outcome: 'not-verifiable' as CheckOutcome,
      expected,
      actual: null,
      screenReachable: false,
      detail,
    };
  });
}

/**
 * Splits checks into those a leave-one-out configuration can expect to see
 * REVOKED, and those it cannot because another still-granted category also grants
 * them.
 */
/**
 * Splits checks into those a leave-one-category-out configuration can expect to
 * still be PRESENT, and those it cannot because they depend on the very category
 * being revoked. See `dependsOnCategories`.
 */
export function partitionByDependency(
  checks: ToggleCheck[],
  revokedCategory: string
): { observable: ToggleCheck[]; dependent: Array<{ entry: ToggleCheck; on: string }> } {
  const observable: ToggleCheck[] = [];
  const dependent: Array<{ entry: ToggleCheck; on: string }> = [];
  for (const entry of checks) {
    if ((entry.dependsOnCategories ?? []).includes(revokedCategory)) {
      dependent.push({ entry, on: revokedCategory });
    } else {
      observable.push(entry);
    }
  }
  return { observable, dependent };
}

export function partitionByCoGrant(
  checks: ToggleCheck[],
  stillGranted: string[]
): { revocable: ToggleCheck[]; blocked: Array<{ entry: ToggleCheck; by: string[] }> } {
  const revocable: ToggleCheck[] = [];
  const blocked: Array<{ entry: ToggleCheck; by: string[] }> = [];
  for (const entry of checks) {
    const by = (entry.coGrantedBy ?? []).filter((category) => stillGranted.includes(category));
    if (by.length) blocked.push({ entry, by });
    else revocable.push(entry);
  }
  return { revocable, blocked };
}

/** A compact, greppable report line per result — used in the final failure text. */
export function formatResults(results: CheckResult[]): string {
  return results
    .map(
      (result) =>
        `${result.outcome.toUpperCase().padEnd(15)} ${tripleKey(result)} ` +
        `(expected ${result.expected}, actual ${result.actual}${result.detail ? `, ${result.detail}` : ''})`
    )
    .join('\n');
}

export function tally(results: CheckResult[]): Record<CheckOutcome, number> {
  const counts: Record<CheckOutcome, number> = { pass: 0, mismatch: 0, todo: 0, 'not-verifiable': 0 };
  for (const result of results) counts[result.outcome] += 1;
  return counts;
}
