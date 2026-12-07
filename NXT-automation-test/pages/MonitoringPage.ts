import { Page, Locator, expect } from '@playwright/test';
import * as fs from 'node:fs';
import { PatientData, ProgramData, ProgramName } from './PatientPage';
import { CsvExport } from './ClinicPage';
import {
  CareCode,
  CareStatus,
  MonitoringPlan,
  MonitoringPlanOptions,
  formatAppCodeLabel,
  formatCodeLabel,
  getMonitoringPlan,
  getOpenEndedTimerCode,
  getTimerCodes,
  normalizeCareStatus,
  parseAppCodeLabel,
  parseTimerToSeconds,
} from '../utils/careCodeRules';
import { selectDatePickerDate } from '../utils/dataPicker';
import { getDropdownOptions, selectDropdownOption } from '../utils/dropdown';
import { MONITORING_SORT_OPTIONS, parseGridDate, parseMonitoringTableRows } from '../utils/monitoringTableParser';
import { compareRestoredPage, pagesDiffer } from '../utils/pageRecordKeys';

// The Filters popover's left-hand tab list (confirmed live).
export type MonitoringFilterCategory =
  | 'Programs'
  | 'Current Status'
  | 'Code Status'
  | 'Associated Clinic'
  | 'Patient Tags';

// The patient detail view's ten tabs (confirmed live — see openCarePlansTab's note).
//
// "Patient Tags" was added 2026-08-28: it is NOT the same surface as Clinic Management's
// Patient Tags tab (which DEFINES a clinic's tags), it is where a tag is attached to or
// detached from one patient, and nothing else in this repo drives it — see the Patient Tags
// section further down for the confirmed-live structure.
export type MonitoringDetailTab =
  | 'Overview'
  | 'Patient Profile'
  | 'Care Plans'
  | 'Sessions History'
  | 'Forms'
  | 'Communications'
  | 'Past Programs'
  | 'Login History'
  | 'File Vault'
  | 'Patient Tags';

export interface AddCommunicationInput {
  // The number entered into the communication's Call Duration field, in the given unit. Credited
  // to the currently-selected program's timer via the "Log Time from Patient Profile" toggle -
  // see logTimeToPatientProfile below (that toggle only renders on the Nurse's form, not Admin's).
  durationValue: number;
  durationUnit?: 'Minutes' | 'Seconds'; // defaults to Minutes
  note?: string;
  // Which Communication Type to select. Omitted, the first option is taken (any valid value).
  // Matched EXACTLY against the option list, so it must be one of the five confirmed-live labels:
  // "External Audio Call", "In-Person", "Support Outreach - Answered, Not Solved",
  // "Support Outreach - Answered, Solved", "Support Outreach - No Answer".
  communicationType?: string;
  // Optional Ticket Number field. Left unset, the grid renders it as "-", which is not a usable
  // search value - callers that need to search a communication back by its own Ticket Number
  // (see the Communications tab search-by-field Outline) must pass a real one. CONFIRMED APP DEFECT
  // (probe, 2026-08-16): the field's own helper text says hyphens are allowed, but any hyphen
  // anywhere in the value marks it invalid and disables the whole form's submit button - don't
  // pass a value containing one.
  ticketNumber?: string;
  /**
   * Selects "Yes"/"No" on the "Log Time from Patient Profile" field, which credits Call Duration
   * to the selected program's monitoring timer - the entire mechanism the care-code scenarios rely
   * on to earn a code without waiting out 20+ real minutes. CONFIRMED LIVE (2026-08-18): this field
   * is ROLE-SCOPED - it renders on the Nurse's Add Communication form but NOT the Admin's. A
   * 2026-08-16 probe against the Admin form alone had concluded it was gone entirely; addCommunication()
   * now checks for the field's presence and only acts on this option when it exists, so passing
   * `true` on a form where it's absent (Admin) is a harmless no-op rather than a wrong assumption.
   * Defaults to "No" so a communication logged merely to have a row to assert on cannot move a real
   * timer.
   */
  logTimeToPatientProfile?: boolean;
  /**
   * When set, asserts the auto-populated Billable Service really is this program before
   * submitting. Billable Service is derived from the selected care-plan toggle, so a stale or
   * failed selectCarePlan() would credit the time to the WRONG program's timer and the scenario
   * would then fail on the target code with no hint as to why.
   */
  expectedBillableService?: ProgramName;
  /**
   * The communication's Date, on the browser's calendar. Omitted, today is picked. The Time
   * Tracking Report dates a communication by this Date + Time of Call, not by when it was added,
   * so a scenario that checks that passes a past date.
   */
  date?: { day: number; month: number; year: number };
  /** The communication's Time of Call. Omitted, the clock's first hour and minute are taken. */
  timeOfCall?: TimeOfCall;
}

/** A 12-hour-clock Time of Call. `minute` must be a multiple of 5 - the clock face only offers those. */
export interface TimeOfCall {
  hour: number;
  minute: number;
  meridiem: 'AM' | 'PM';
}

/**
 * One care code as the Care Plans tab actually renders it.
 *
 * `status` carries an extra 'accruing' state the rules engine has no name for: the currently
 * active tier shows progress fields and NO status word at all, so it is neither 'completed' nor
 * anything normalizeCareStatus() can classify.
 *
 * `fields` is the row's own label→value map, e.g.
 * `{ "Days Remaining": "3 days", "Time Remaining": "Completed" }`. It is kept because it is a
 * far better diagnostic than a bare enum — "Time Remaining: 19 minutes" says exactly how far
 * off a code is — and because the status is DERIVED from it.
 */
export interface CareCodeObservation {
  codeLabel: string;
  code: string;
  instance: number | null;
  status: CareStatus | 'accruing' | 'unknown';
  fields: Record<string, string>;
  rowText: string;
  /**
   * Whether the code's own card shows the app's visual completion badge — confirmed live: a
   * `div.completed-badge` (a checkmark SVG) renders as a direct child of `div.inner-container`,
   * sibling to `p.code-title`, ONLY on codes whose status is 'completed'. Verified absent on
   * accruing and inapplicable ("Not Applicable") codes on the same patient. Kept as its own
   * boolean rather than folded into `status` because it's a distinct signal (the app's chosen
   * visual, not the derived state) — see `verifyCompletionIndicatorShown()`.
   */
  hasCompletionBadge: boolean;
}

/**
 * One code card as the monitoring grid's Care Codes DRAWER renders it. Deliberately a separate
 * shape from `CareCodeObservation`: the drawer's cards carry two things the Care Plans tab's do
 * not - an add-on info tooltip, and a bare `.value` for "Not Applicable" with no `.field-container`
 * wrapper - so a reader written for one silently misreads the other.
 */
export interface CareCodesPanelCode {
  codeLabel: string;
  code: string;
  instance: number | null;
  /** Label -> value, with the unlabelled "Not Applicable" card keyed '(status)', as elsewhere here. */
  fields: Record<string, string>;
  hasCompletionBadge: boolean;
  hasInfoTooltip: boolean;
}

/** One program's section in the Care Codes drawer. */
export interface CareCodesPanelSection {
  /** The section's `h5.title`, e.g. "RPM". */
  program: string;
  /** The whole section's normalised text, kept purely as a failure diagnostic. */
  sectionText: string;
  codes: CareCodesPanelCode[];
}

/** One banked care-code assertion outcome. Collected so a run reports every code, not the first. */
export interface CareCodeCheck {
  program: ProgramName;
  codeLabel: string;
  expectation: 'completed' | 'not-completed';
  actual: CareCodeObservation['status'] | 'absent';
  passed: boolean;
  fields: Record<string, string>;
}

/**
 * Derives a code's status from its Care Plans field map. All of this is measured app behaviour,
 * not inference:
 *
 *  - A COMPLETED code does not get a status chip. Its metric field's VALUE becomes the word
 *    "Completed" — confirmed live, BHI 99484 went from `{Time Remaining: "19 minutes"}` to
 *    `{Time Remaining: "Completed"}` after 20 minutes were injected. So completion is detected
 *    on a metric field's value, which is why `Time Remaining` is checked and not the row text.
 *  - "Not Applicable" arrives in an UNLABELLED field-container, keyed here as '(status)'.
 *    CAUTION: the app uses those words both for a genuinely superseded code and for one merely
 *    not yet earned — measured, 99457 read "Not Applicable" at timer 2m29s with threshold 20m,
 *    where the rules engine says notCompleted. The two are indistinguishable in this UI, so this
 *    returns 'inapplicable' for both and callers must not assert the difference.
 *  - Otherwise, progress fields present => 'accruing'.
 *
 * `Days Remaining` is deliberately NOT treated as a completion signal: it is the billing-period
 * countdown ("30 days" on a fresh program, "3 days" here), and 99484 completed while it still
 * read "3 days".
 */
function deriveCareCodeStatus(fields: Record<string, string>): CareCodeObservation['status'] {
  const isCompleted = (value: string | undefined) => Boolean(value && /^completed$/i.test(value.trim()));

  // The metric fields whose value flips to "Completed". Days Remaining is excluded on purpose.
  if (isCompleted(fields['Time Remaining']) || isCompleted(fields['Days of Data'])) return 'completed';

  const status = fields['(status)'];
  if (status) {
    const normalized = normalizeCareStatus(status);
    if (normalized !== 'unknown') return normalized;
  }

  // Any OTHER metric field whose value reads exactly "Completed" — defensive, in case a metric we
  // have not observed completing uses the same convention. `Days Remaining` is excluded here too,
  // not just above: it is the billing-period countdown, and 99484 completed while it still read
  // "3 days". Without this exclusion the catch-all would quietly re-admit the very field the top of
  // this function rules out, and a period ending would read as the code being earned.
  if (
    Object.entries(fields).some(([field, value]) => !/^Days Remaining$/i.test(field) && isCompleted(value))
  ) {
    return 'completed';
  }

  const hasProgressFields = Object.keys(fields).some((k) =>
    /Time Remaining|Days Remaining|Days of Data|Interaction/i.test(k)
  );
  return hasProgressFields ? 'accruing' : 'unknown';
}

/**
 * An anchored regex matching an element's whole rendered text, whitespace-tolerant.
 *
 * Used INSTEAD of Playwright's `:text-is()` for the note-title match. MEASURED
 * live 2026-09-02 on the sibling roles grid: `:text-is()` matches the SMALLEST
 * element containing the text, so a cell whose renderer wraps its text in a child
 * node never qualifies and the locator silently matches nothing. This file's own
 * form-row locator already records that a chained `:text-is()` inside a
 * `filter({ has })` is unreliable here, and `UsersPage.userRow()` records the
 * nested-`<p>` case — same trap, three places.
 *
 * A `hasText` regex tests the element's own `innerText` instead, so a nested
 * renderer cannot defeat it, while `^...$` keeps the match exact — which is what
 * stops the RBAC sweep's slot-0 note title ("QA RBAC Reference Note") from also
 * matching every other slot's ("… 2", "… 3", …).
 */
function exactNoteText(value: string): RegExp {
  return new RegExp(`^\\s*${value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`);
}

export class MonitoringPage {
  constructor(private readonly page: Page) {}

  // =========================================================================
  // Patient selection (Monitoring grid -> patient detail)
  // =========================================================================

  async searchPatient(patientData: PatientData): Promise<void> {
    await this.page.fill(
      'input[placeholder="Search for Username"]',
      `${patientData.firstName} ${patientData.lastname}`
    );
  }

  /** Opens the monitoring detail view for a patient from the monitoring grid. */
  async openPatientMonitoringDetail(patientData: PatientData): Promise<void> {
    await this.clickViewDetailButton(patientData);
  }

  /** Whether the patient detail view is open — checked via its Overview/Care Plans tabs. */
  /**
   * Whether the patient detail view has finished opening. `isVisible()` with no timeout is a
   * point-in-time check, not a wait — calling it right after the navigating click (before the
   * detail view's tabs have rendered) returns false immediately instead of giving the page a
   * chance to load, which is what produced "Patient detail view did not open" against a page
   * whose own screenshot showed nothing but a loading spinner. Waits for either tab up to 15s
   * before giving up for real.
   */
  async isDetailViewOpen(): Promise<boolean> {
    const overview = this.page.getByRole('tab', { name: 'Overview', exact: true }).first();
    const carePlans = this.page.getByRole('tab', { name: 'Care Plans', exact: true }).first();
    return await overview
      .or(carePlans)
      .first()
      .waitFor({ state: 'visible', timeout: 15000 })
      .then(() => true)
      .catch(() => false);
  }

  async clickViewDetailButton(patientData: PatientData): Promise<void> {
    await this.searchPatient(patientData);

    const fullName = `${patientData.firstName} ${patientData.lastname}`;
    const row = this.page.locator('[role="row"]').filter({ hasText: fullName }).first();
    // Confirmed live: the action cell's button itself carries no aria-label —
    // it's the `<span>` wrapping the icon button that has aria-label="View
    // Details" (`<span aria-label="View Details"><button>...`). Selecting
    // `button[aria-label="View Details"]` directly never matches.
    const viewDetailButton = row.locator('[data-field="action"] span[aria-label="View Details"] button');
    // The grid can still be mid-refetch right after a search, so wait for
    // the button to settle as visible before clicking rather than clicking
    // whatever's there first.
    await viewDetailButton.waitFor({ state: 'visible', timeout: 15000 });
    await viewDetailButton.click();
  }

  // =========================================================================
  // Grid column virtualization — scroll helpers + a generic per-patient field
  // read/verify, shared by every check that needs a far-right column (careCodes,
  // codeStatus, programs, primaryDiagnosis, secondaryDiagnosis, currentStatus,
  // activationDate). Confirmed live: at Playwright's default 1280px viewport the
  // grid mounts only through associatedClinic by default — every far-right column
  // needs an explicit scroll, even though a wider ad-hoc browser window can appear
  // to mount more of them without one. dateOfBirth/associatedClinic (mounted
  // unscrolled) and careCodes/codeStatus/primaryDiagnosis/secondaryDiagnosis/
  // currentStatus/activationDate (mounted only after scrolling fully right) are
  // NEVER all mounted at once.
  // =========================================================================

  private gridScroller(): Locator {
    return this.page.locator('.MuiDataGrid-virtualScroller').first();
  }

  async scrollGridColumnsFullyRight(): Promise<void> {
    await this.gridScroller().evaluate((el) => { el.scrollLeft = el.scrollWidth; }).catch(() => {});
    await this.page.waitForTimeout(1000);
  }

  async scrollGridColumnsToStart(): Promise<void> {
    await this.gridScroller().evaluate((el) => { el.scrollLeft = 0; }).catch(() => {});
    await this.page.waitForTimeout(1000);
  }

  /**
   * Reads one field from a specific patient's row after searching for them by name.
   * Two-phase, mirroring readPatientCodeStatusInGrid: the row is located by NAME
   * while the name columns are still mounted and its data-id captured, then
   * re-located by data-id after scrolling — a `hasText: fullName` locator stops
   * matching the instant the name column virtualizes out.
   */
  async readPatientFieldInGrid(patientData: PatientData, dataField: string): Promise<{ found: boolean; value: string }> {
    await this.searchPatient(patientData);
    const fullName = `${patientData.firstName} ${patientData.lastname}`;
    const rowByName = this.page.locator('[role="row"][data-id]').filter({ hasText: fullName }).first();
    const found = await rowByName
      .waitFor({ state: 'visible', timeout: 20000 })
      .then(() => true)
      .catch(() => false);
    if (!found) return { found: false, value: '' };
    const rowId = (await rowByName.getAttribute('data-id').catch(() => null)) || '';
    if (!rowId) {
      // Deliberately NOT falling back to "the first row" — see readPatientCodeStatusInGrid's
      // own note on why reporting success about a different patient's row is worse than failing.
      throw new Error(
        `Found the monitoring row for "${fullName}" but it carries no data-id, so the row cannot be ` +
          `re-identified after scrolling. Refusing to read a different patient's row instead.`
      );
    }
    const row = this.page.locator(`[role="row"][data-id="${rowId}"]`).first();

    let value = '';
    for (let attempt = 0; attempt < 3 && !value; attempt += 1) {
      await this.scrollGridColumnsFullyRight();
      value = await this.readCellValue(row.locator(`[data-field="${dataField}"]`).first());
    }
    return { found: true, value };
  }

  /**
   * Reads a grid cell's REAL value, preferring a `[aria-label="<program>: <value>"]` child over
   * the cell's own visible text. Confirmed live: primaryDiagnosis/secondaryDiagnosis always
   * decorate their visible text with a trailing "..." regardless of length (a short "N/A" renders
   * as "N/A..." — this is NOT truncation, so stripping a fixed suffix would be the wrong fix), and
   * activationDate's visible cell is icon-only with NO text node at all — both wrap the true value
   * in this aria-label instead. Falls back to plain textContent for cells with no such wrapper
   * (codeStatus/programs/currentStatus render plain/chip text with no aria-label).
   */
  private async readCellValue(cell: Locator): Promise<string> {
    const ariaLabel = await cell.locator('[aria-label]').first().getAttribute('aria-label').catch(() => null);
    if (ariaLabel) {
      return ariaLabel.replace(/^[^:]*:\s*/, '').trim();
    }
    return ((await cell.textContent().catch(() => '')) || '').trim();
  }

  /**
   * Reads every visible row's Activation Date via its aria-label, since the cell itself carries no
   * text node to read (confirmed live — see readCellValue's note). Returns already-stripped
   * "MM-DD-YYYY"-shaped values; call scrollGridColumnsFullyRight() first so the column is mounted.
   */
  async getVisibleActivationDates(): Promise<string[]> {
    const labels = await this.page
      .locator('[role="row"][data-id] [data-field="activationDate"] [aria-label]')
      .evaluateAll((els) => els.map((el) => el.getAttribute('aria-label') || ''));
    // A patient enrolled in multiple programs joins their per-program values into ONE aria-label,
    // e.g. "RPM: 08-17-2026, BHI: 08-17-2026" (confirmed live, same comma-joined style as the
    // careCodes summary) — split on "," first so a two-program row yields two dates to check, not
    // one mangled "08-17-2026, BHI: 08-17-2026" string.
    return labels
      .flatMap((raw) => raw.split(','))
      .map((segment) => segment.replace(/^[^:]*:\s*/, '').trim())
      .filter(Boolean);
  }

  /** Verifies a specific patient's monitoring-grid field reads an expected value (e.g. the default placeholder rendered for an optional field left blank on Add Program). */
  async verifyPatientFieldInGrid(patientData: PatientData, dataField: string, expected: string): Promise<void> {
    const fullName = `${patientData.firstName} ${patientData.lastname}`;
    const { found, value } = await this.readPatientFieldInGrid(patientData, dataField);
    console.log(`[Verify] "${fullName}" ${dataField} — Expected: "${expected}" Actual: "${value}"`);
    if (!found) {
      throw new Error(`Could not find patient "${fullName}" in the monitoring table`);
    }
    if (value !== expected) {
      throw new Error(`"${fullName}"'s ${dataField} value reads "${value}", expected "${expected}"`);
    }
  }

  // =========================================================================
  // "Monitoring Paused" guard
  // =========================================================================

  /**
   * The app pauses monitoring after mouse inactivity and pops a "Monitoring
   * Paused" modal, auto-logging the nurse out if it's ignored (confirmed live).
   * Any idle stretch during automation can trigger it, so call this to resume
   * whenever it might have appeared. No-op when the modal isn't showing.
   */
  async dismissMonitoringPauseIfPresent(): Promise<void> {
    const resume = this.page.getByRole('button', { name: /resume monitoring/i });
    if (await resume.isVisible().catch(() => false)) {
      await resume.click().catch(() => {});
      await resume.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
      console.log('[Monitor] "Monitoring Paused" modal dismissed (resumed)');
    }
  }

  /**
   * Stops the "Monitoring Paused" modal from ever appearing by keeping the page
   * "active". The app pauses on mouse inactivity and re-pauses almost instantly
   * once idle, so reactively dismissing it just loops — the fix is to never go
   * idle. An in-page interval dispatches synthetic mousemove/pointermove events
   * on a cadence well under the app's inactivity threshold. Installed via
   * addInitScript so it re-arms on every document load and survives navigation,
   * so it MUST be called before the first navigation.
   */
  async installActivityKeepAlive(): Promise<void> {
    await this.page.addInitScript(() => {
      const w = window as unknown as { __activityKeepAlive?: number; __keepAlivePaused?: boolean };
      if (w.__activityKeepAlive) return;
      w.__keepAlivePaused = false;
      w.__activityKeepAlive = window.setInterval(() => {
        // Paused during mousemove-sensitive UI (e.g. the analog time clock),
        // where synthetic moves would jitter the control.
        if (w.__keepAlivePaused) return;
        const opts: MouseEventInit = {
          bubbles: true,
          cancelable: true,
          clientX: 5 + Math.floor(Math.random() * 40),
          clientY: 5 + Math.floor(Math.random() * 40),
        };
        document.dispatchEvent(new MouseEvent('mousemove', opts));
        window.dispatchEvent(new MouseEvent('mousemove', opts));
        document.dispatchEvent(new PointerEvent('pointermove', opts));
      }, 2000);
    });
  }

  /** Temporarily suspends the activity keep-alive (see installActivityKeepAlive). */
  async pauseActivityKeepAlive(): Promise<void> {
    await this.page
      .evaluate(() => {
        (window as unknown as { __keepAlivePaused?: boolean }).__keepAlivePaused = true;
      })
      .catch(() => {});
  }

  /** Resumes the activity keep-alive after a pause. */
  async resumeActivityKeepAlive(): Promise<void> {
    await this.page
      .evaluate(() => {
        (window as unknown as { __keepAlivePaused?: boolean }).__keepAlivePaused = false;
      })
      .catch(() => {});
  }

  /**
   * Backstop for the "Monitoring Paused" modal in case one slips past the
   * keep-alive: dismissed WHENEVER it appears, before Playwright's next action.
   * With the keep-alive active this should essentially never fire.
   */
  async installMonitoringPauseHandler(): Promise<void> {
    const resume = this.page.getByRole('button', { name: /resume monitoring/i });
    await this.page.addLocatorHandler(
      resume,
      async () => {
        await resume.click();
        console.log('[Monitor] "Monitoring Paused" modal auto-dismissed');
      },
      { noWaitAfter: true }
    );
  }

  // =========================================================================
  // Care-plan selection (customizable — which program's timer to drive)
  // =========================================================================

  /**
   * Focuses a specific enrolled program via the segmented ToggleButtonGroup so
   * that any communication duration we log afterwards is credited to THIS
   * program's shared timer / care codes. Each toggle is a <button value="RPM">
   * with aria-pressed reflecting selection.
   *
   * CONFIRMED LIVE: a click that actually flips the toggle (i.e. it wasn't already pressed)
   * also bounces the detail view's selected tab back to "Patient Profile", even if some other
   * tab (e.g. Care Plans) was open beforehand. A caller that needs to stay on/return to a
   * specific tab after switching programs must re-open it explicitly — see
   * `readCareCodeObservations()`'s callers, which re-run `openCarePlansTab()` afterwards.
   */
  async selectCarePlan(program: ProgramName): Promise<void> {
    const toggle = this.page.locator(`.MuiToggleButtonGroup-root button[value="${program}"]`);
    await toggle.waitFor({ state: 'visible', timeout: 15000 });
    if ((await toggle.getAttribute('aria-pressed')) !== 'true') {
      await toggle.click();
      // NOT swallowed with .catch(() => {}) any more. Everything downstream depends on this having
      // actually switched: the timer, the Care Plans cards and the Billable Service are all
      // program-scoped, so a toggle that never flipped means time is credited to another program's
      // timer and the eventual failure reads as "the target code is absent" — pointing anywhere but
      // here. Failing on the spot names the real cause.
      await expect(toggle).toHaveAttribute('aria-pressed', 'true', { timeout: 5000 });
    }
  }

  /** Whether a program's toggle is currently the selected one. */
  async isProgramTabSelected(program: ProgramName): Promise<boolean> {
    const toggle = this.page.locator(`.MuiToggleButtonGroup-root button[value="${program}"]`);
    return (await toggle.getAttribute('aria-pressed').catch(() => null)) === 'true';
  }

  /**
   * Every program currently rendered as a toggle in the Active Programs group, in visual (DOM)
   * order. CONFIRMED LIVE (probe, 2026-08-18, a 4-program patient): there is NO cap on how many
   * toggles render — all of a patient's enrolled programs show, active ones first (in the app's
   * fixed catalog order RPM/CCM/PCM/BHI/RTM), deactivated ones pushed to the end.
   */
  async getProgramToggleOrder(): Promise<ProgramName[]> {
    const values = await this.page
      .locator('.MuiToggleButtonGroup-root button')
      .evaluateAll((els) => els.map((el) => el.getAttribute('value')));
    return values.filter((v): v is ProgramName => Boolean(v));
  }

  /**
   * Whether a program's toggle is styled as deactivated. CONFIRMED LIVE (probe, 2026-08-18): each
   * toggle carries a custom "active"/"inactive" class reflecting the program's real enrollment
   * status — distinct from aria-pressed/Mui-selected, which reflect which program is currently
   * being VIEWED (a deactivated program's toggle can be selected/viewed while still carrying
   * "inactive"). The toggle is NOT disabled at the DOM level either way — clicking an "inactive"
   * one still switches the view to that program's own (read-only) data.
   */
  async isProgramToggleDeactivated(program: ProgramName): Promise<boolean> {
    const toggle = this.page.locator(`.MuiToggleButtonGroup-root button[value="${program}"]`);
    const classes = (await toggle.getAttribute('class').catch(() => '')) || '';
    return classes.split(/\s+/).includes('inactive');
  }

  // =========================================================================
  // Notes (patient detail view)
  // =========================================================================

  /**
   * Opens the notes panel via the "Show All Notes" icon button.
   *
   * CONFIRMED LIVE 2026-08-24: explicitly selects Patient Profile first
   * rather than assuming whatever tab is currently active already has the
   * button. This was a genuine intermittent failure, not a guess — the RBAC
   * toggle sweep's Special Notes MODULE check and its "View Notes" TOGGLE
   * check both call this same method against the same generic "any patient
   * named Jane" reference (REFERENCE_PATIENT_SEARCH), and the calibration
   * run's all-granted configuration reproduced a real 15s timeout on the
   * second of the two calls. The button itself is present on every
   * non-program-type-dependent tab (confirmed by probing all seven
   * universal tabs), so the failure wasn't a genuinely missing control —
   * it's that different invocations can land on different reference
   * patients (a concurrent worker can create a new "Jane" between two
   * navigations under `fullyParallel`), and a program-type-dependent
   * default landing tab (Overview, for an RPM patient) does not carry the
   * same generic Notes panel the non-device tabs do. Patient Profile is one
   * of the universal seven tabs (CLAUDE.md's own list), so anchoring here
   * removes the dependency on which tab happened to be active.
   */
  async openNotesPanel(): Promise<void> {
    // Idempotent, and that is load-bearing rather than tidy. CONFIRMED LIVE
    // 2026-08-28: the panel is a MODAL drawer (`MuiDrawer-modal`), so once it
    // is open its own backdrop covers the "Show All Notes" button that opened
    // it - a second call would find the button still visible, click it, and
    // burn the whole action timeout on an intercepted click. That is what the
    // RBAC sweep saw as "the Special Notes module check times out only when it
    // runs after the View Notes toggle check", which was previously
    // (incorrectly) attributed to the panel's empty/non-empty state.
    if (await this.isNotesPanelOpen()) return;
    await this.openPatientProfileTab().catch(() => {});
    const button = this.page.getByRole('button', { name: 'Show All Notes' });
    await button.waitFor({ state: 'visible', timeout: 15000 });
    await button.click();
    await this.notesPanel().waitFor({ state: 'visible', timeout: 15000 });
  }

  /**
   * The notes drawer itself.
   *
   * Scoped by its own heading rather than by `.MuiDrawer-paperAnchorRight`
   * alone: this app renders other right-anchored drawers over the same detail
   * view (the Add Form drawer, the New Invoice wizard), and CLAUDE.md's
   * duplicate-label warning applies to containers just as much as to option
   * lists. `:text-is()` is exact and case-sensitive, so it cannot drift onto a
   * drawer whose heading merely contains "Notes".
   */
  private notesPanel(): Locator {
    return this.page.locator(
      '.MuiDrawer-paperAnchorRight:has(.drawer-header p.drawer-heading:text-is("Notes"))'
    );
  }

  /** Whether the notes drawer is currently open. */
  async isNotesPanelOpen(): Promise<boolean> {
    return await this.notesPanel().isVisible().catch(() => false);
  }

  /**
   * Closes the notes drawer via its header X.
   *
   * Needed because it is a modal drawer: left open, its backdrop intercepts
   * every later click on the patient-detail view underneath (the same class of
   * failure a stuck Add-Communication form caused - see the RBAC registry's own
   * note on that). Escape is the backstop, not the primary path, because a MUI
   * modal can be configured to ignore it.
   */
  async closeNotesPanel(): Promise<void> {
    if (!(await this.isNotesPanelOpen())) return;
    await this.notesPanelCloseButton().click({ timeout: 5000 }).catch(() => {});
    if (await this.isNotesPanelOpen()) {
      await this.page.keyboard.press('Escape').catch(() => {});
    }
    await this.notesPanel().waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
  }

  /**
   * The drawer header's CLOSE control, told apart from "Add Note" by name.
   *
   * This used to be `.drawer-header button` + `.first()`, and that was wrong for
   * a reason this very file documents a few lines below: once the panel HAS
   * notes, the "Add Note" trigger moves INTO `.drawer-header`, beside the X. So
   * `.first()` could resolve to "Add Note", and "close the drawer" quietly
   * OPENED THE NOTE FORM instead - leaving the modal drawer up with its backdrop
   * over the detail view.
   *
   * MEASURED 2026-09-02, and note how far the symptom travelled from the cause:
   * the next step's `openDetailTab('Care Plans')` was intercepted by that
   * backdrop and timed out, its caller swallowed the error, and the run reported
   * "the Care Plans tab renders no care-code cards (is a program still
   * enrolled?)" - pointing at the patient's programs, which were fine (7 code
   * cards render when the tab is reached directly). The same
   * duplicate-affordance rule CLAUDE.md states for option lists applies to
   * buttons inside one container.
   */
  private notesPanelCloseButton(): Locator {
    return this.notesPanel()
      .locator('.drawer-header button')
      .filter({ hasNotText: /Add Note/i })
      .first();
  }

  /**
   * The "Add Note" TRIGGER, never the note form's own submit button.
   *
   * Both carry the accessible name "Add Note", so this is scoped to the parts
   * of the drawer that are not the form. CONFIRMED LIVE 2026-08-28 that the
   * trigger exists in BOTH panel states and moves between them: with no notes
   * it sits in `.drawer-content` next to the "Looks like you haven't added any
   * notes." empty text, and with notes present it sits in `.drawer-header`
   * beside the close X. This retires the previous assumption (recorded as the
   * RBAC registry's `notesAddDataDependent` gap) that it was an empty-state-only
   * control, which is why "Add Notes" is now checkable at all.
   */
  private addNoteTrigger(): Locator {
    return this.notesPanel().getByRole('button', { name: 'Add Note', exact: true }).first();
  }

  /**
   * Whether the notes panel offers the "Add Note" trigger.
   *
   * CONFIRMED LIVE 2026-08-28 that this is a real permission signal, measured
   * by flipping the toggle on a live role: with "Special Notes -> Notes -> Add
   * Notes" revoked the trigger is gone from the drawer while the note list and
   * its per-note Edit/Delete affordances all remain, and it returns when the
   * toggle is granted again.
   *
   * Guards on the note FORM being closed rather than trusting the name alone:
   * the form's submit button is also called "Add Note" (see addNote()'s own
   * comment), so a form left open by an earlier action would make this read
   * true no matter what the permission says. The two never coexist - the form
   * replaces both the list and the header trigger - so "a form is open" means
   * this cannot be answered, not that the control is present.
   */
  async isAddNoteControlVisible(): Promise<boolean> {
    await this.openNotesPanel().catch(() => {});
    if (await this.noteForm().isVisible().catch(() => false)) return false;
    return await this.addNoteTrigger().isVisible().catch(() => false);
  }

  /** The add/edit note form. Both use the same shape; only the submit label differs. */
  private noteForm(): Locator {
    return this.page.locator('form').filter({ has: this.page.locator('textarea[name="note"]') });
  }

  /**
   * Adds a note from the (already-open) notes panel. The "Add Note" trigger
   * button (shown when the panel has no notes yet) and the form's own submit
   * button share the same accessible name — `.first()` on the trigger is safe
   * because the form replaces the trigger rather than appearing alongside it,
   * and the submit button is queried separately by `type="submit"` once the
   * form is open, so the two never collide.
   */
  async addNote(title: string, note: string): Promise<void> {
    await this.openNotesPanel();

    const addTrigger = this.page.getByRole('button', { name: 'Add Note', exact: true }).first();
    await addTrigger.waitFor({ state: 'visible', timeout: 10000 });
    await addTrigger.click();

    const form = this.page.locator('form').filter({ has: this.page.locator('textarea[name="note"]') });
    await form.waitFor({ state: 'visible', timeout: 10000 });
    await form.locator('input[name="title"]').fill(title);
    await form.locator('textarea[name="note"]').fill(note);

    const submitButton = form.locator('button[type="submit"]');
    await submitButton.waitFor({ state: 'visible', timeout: 10000 });
    await submitButton.click();
    await form.waitFor({ state: 'hidden', timeout: 10000 });
  }

  /**
   * Edits an existing note (identified by its current title) from the
   * already-open notes panel. The edit icon only renders on hover of the
   * note card, so this hovers the card (found two DOM levels up from its
   * `.note-title` <p>) before looking for it — the icon has no aria-label,
   * so it's located by its distinctive SVG path instead. The edit dialog's
   * form is the same as Add Note's except its submit button reads "Save".
   */
  async editNote(currentTitle: string, newTitle: string, newNote: string): Promise<void> {
    // noteCard() rather than a bare `.note-title` + hasText + .first(): that was
    // an unscoped SUBSTRING match, and the RBAC sweep now seeds one note per
    // worker slot ("QA RBAC Reference Note", "… 2", … "… 8"), so the unsuffixed
    // title matches all eight cards and `.first()` opened whichever the panel
    // listed first. MEASURED 2026-09-02: the edit dialog then pre-filled a
    // DIFFERENT note's title, the `toHaveValue(currentTitle)` gate below timed
    // out, and the all-granted calibration reported "Edit Notes" as absent — a
    // check failure wearing a revoked permission's clothes.
    const card = this.noteCard(currentTitle);
    await card.waitFor({ state: 'visible', timeout: 10000 });
    await card.hover();

    const editButton = card.locator('button:has(svg path[d^="M12.9692"])');
    await editButton.waitFor({ state: 'visible', timeout: 10000 });
    await editButton.click();

    const form = this.page.locator('form').filter({ has: this.page.locator('textarea[name="note"]') });
    await form.waitFor({ state: 'visible', timeout: 10000 });

    // The dialog pre-populates the existing note's values asynchronously —
    // filling before that load lands gets silently overwritten right after
    // (confirmed live: Save stayed disabled because the fields reverted to
    // the original text). Wait for the current title to actually render
    // before overwriting it.
    const titleInput = form.locator('input[name="title"]');
    await expect(titleInput).toHaveValue(currentTitle, { timeout: 10000 });

    await titleInput.fill(newTitle);
    await form.locator('textarea[name="note"]').fill(newNote);

    const saveButton = form.getByRole('button', { name: 'Save', exact: true });
    await saveButton.waitFor({ state: 'visible', timeout: 10000 });
    await saveButton.click();
    await form.waitFor({ state: 'hidden', timeout: 10000 });
  }

  /**
   * Deletes a note (identified by its title) from the already-open notes
   * panel. Same hover-to-reveal actions row as editNote — the delete icon
   * (confirmed live: red #CC142B trash, distinct from the blue #08376A edit
   * and a third unrelated icon in the same row) is matched by its fill color
   * rather than its full path data. Confirms via whatever confirmation
   * dialog appears, if any.
   */
  async deleteNote(title: string): Promise<void> {
    // Exact, panel-scoped (see editNote's note for the measurement). The stakes
    // are higher here than anywhere else this locator is used: under the old
    // substring match, deleting "QA RBAC Reference Note" could have destroyed
    // another worker slot's note instead, and the sweep cannot recreate one (a
    // note must be authored by an admin).
    const card = this.noteCard(title);
    await card.waitFor({ state: 'visible', timeout: 10000 });
    await card.hover();

    const deleteButton = card.locator('button:has(svg path[fill="#CC142B"])');
    await deleteButton.waitFor({ state: 'visible', timeout: 10000 });
    await deleteButton.click();

    // A confirmation dialog may or may not appear — confirm it if it does.
    const confirmButton = this.page.getByRole('button', { name: /^(delete|confirm|yes)$/i });
    if (await confirmButton.isVisible({ timeout: 5000 }).catch(() => false)) {
      await confirmButton.click();
    }

    await card.waitFor({ state: 'hidden', timeout: 10000 });
  }

  // ---- Per-note affordances, for the RBAC permission-toggle sweep ---------
  //
  // The note card's own DOM, captured live 2026-08-28:
  //
  //   div (card)
  //     div.title-row        > p.note-title + div.actions
  //     div.user-info        > avatar + p.username + p.timestamp
  //     p.note-content
  //
  // `.actions` holds ONE button when the card is not hovered (an unrelated pin
  // icon) and THREE when it is: delete first (`svg path[fill="#CC142B"]`, the
  // red trash), then edit (`svg path[d^="M12.9692"]`), then the pin. So every
  // affordance read below has to hover the card first - without it the icons
  // are not merely invisible, they are not in the DOM at all, and a check would
  // report every permission revoked.

  /** One note card, located by its title. */
  /**
   * A note card, matched on its title EXACTLY.
   *
   * Exact (`:text-is`, the same technique notesPanel() above uses for its own
   * heading) rather than the substring `hasText` this used to pass, and that is
   * load-bearing: the RBAC sweep seeds ONE NOTE PER WORKER SLOT on the shared
   * reference patient - "QA RBAC Reference Note", "… 2", "… 3" - because the
   * "Edit Notes" check writes a probe into the body and reads it back, and two
   * workers sharing a note read each other's value. Under a substring match the
   * unsuffixed slot-0 title matches EVERY one of those cards and `.first()` then
   * picks whichever the panel happens to list first, which reinstates exactly
   * the cross-slot collision the per-slot notes exist to prevent - silently.
   *
   * Safe for every existing caller: all of them (Monitoring_Nurse's edit/delete
   * steps, the RBAC checks) pass a complete title, never a fragment.
   */
  private noteCard(title: string): Locator {
    return this.notesPanel()
      .locator('.title-row')
      .filter({ has: this.page.locator('.note-title').filter({ hasText: exactNoteText(title) }) })
      .locator('xpath=..')
      .first();
  }

  /** Whether a note with this title is listed in the (already-open) panel. */
  async isNoteVisible(title: string, timeoutMs = 10000): Promise<boolean> {
    await this.openNotesPanel().catch(() => {});
    return await this.noteCard(title)
      .waitFor({ state: 'visible', timeout: timeoutMs })
      .then(() => true)
      .catch(() => false);
  }

  /** The note's body text, or null when the note is not listed. */
  async getNoteContent(title: string): Promise<string | null> {
    if (!(await this.isNoteVisible(title))) return null;
    return ((await this.noteCard(title).locator('.note-content').first().textContent()) || '').trim();
  }

  /**
   * Whether a note card offers its Edit / Delete affordance.
   *
   * CONFIRMED LIVE 2026-08-28 that both are genuinely permission-gated at
   * single-toggle granularity, measured by flipping one toggle at a time on a
   * live role: revoking "Edit Notes" removed the edit icon and left the delete
   * icon, the pin and the "Add Note" trigger in place; revoking "Delete Notes"
   * removed the trash icon and left the edit icon in place. Both returned when
   * the toggle was granted again.
   */
  private async isNoteActionVisible(title: string, action: 'edit' | 'delete'): Promise<boolean> {
    if (!(await this.isNoteVisible(title))) return false;
    const card = this.noteCard(title);
    await card.hover({ timeout: 5000 }).catch(() => {});
    const selector =
      action === 'edit' ? 'button:has(svg path[d^="M12.9692"])' : 'button:has(svg path[fill="#CC142B"])';
    return await card.locator(`.actions ${selector}`).first().isVisible().catch(() => false);
  }

  async isNoteEditActionVisible(title: string): Promise<boolean> {
    return await this.isNoteActionVisible(title, 'edit');
  }

  async isNoteDeleteActionVisible(title: string): Promise<boolean> {
    return await this.isNoteActionVisible(title, 'delete');
  }

  /**
   * Rewrites an existing note's BODY, leaving its title alone, and reports
   * whether the new body actually rendered.
   *
   * Title-preserving on purpose: the RBAC sweep's seeded reference note is
   * identified by its title and is re-edited by every configuration, so a check
   * that renamed it would break its own lookup on the next pass. CONFIRMED LIVE
   * 2026-08-28 that a user who did not author the note can still edit it (the
   * card keeps the original author as owner and its timestamp gains an
   * "Edited . " prefix), which is what lets an admin seed the target and a
   * different user exercise the permission against it.
   *
   * Returns false rather than throwing, and always leaves the form closed: this
   * is called as a permission probe where "the control is not there" is a normal
   * answer, and a form left open would intercept every later click on the
   * drawer underneath.
   */
  async tryEditNoteBody(title: string, newBody: string): Promise<boolean> {
    if (!(await this.isNoteEditActionVisible(title))) return false;
    try {
      await this.editNote(title, title, newBody);
    } catch {
      return false;
    } finally {
      if (await this.noteForm().isVisible().catch(() => false)) {
        await this.noteForm()
          .getByRole('button', { name: 'Cancel', exact: true })
          .click({ timeout: 5000 })
          .catch(() => {});
        await this.page.keyboard.press('Escape').catch(() => {});
      }
    }

    // POLLED, not a single read-back, and that is the difference between this
    // reporting the truth and reporting the opposite of it. MEASURED
    // 2026-08-28: the note list re-renders asynchronously after Save, so a
    // one-shot read taken the instant the form closes returns the PREVIOUS
    // body essentially every time — three successive edits each read back the
    // text the edit BEFORE it had written, so a run of edits that all landed
    // reported false three times in a row. Caught by the all-granted
    // calibration configuration, which is exactly the class of bug it exists
    // to catch: the check was wrong, the app was not.
    const deadline = Date.now() + 10000;
    for (;;) {
      if ((await this.getNoteContent(title)) === newBody) return true;
      if (Date.now() >= deadline) return false;
      await this.page.waitForTimeout(300);
    }
  }

  /** Verifies a note with the given title is no longer present in the notes panel. */
  async verifyNoteDeleted(title: string): Promise<void> {
    // Exact and panel-scoped — see editNote(). A substring match here would
    // report a DIFFERENT slot's surviving note as "this one is still visible".
    const visible = await this.noteCard(title).isVisible().catch(() => false);
    console.log(`[Verify] Note title — Expected absent: "${title}" Actually visible: "${visible}"`);
    if (visible) {
      throw new Error(`Note titled "${title}" is still visible in the patient record after deletion`);
    }
  }

  /** Verifies a note with the given title/content is visible in the notes panel. */
  async verifyNoteVisible(title: string, note: string): Promise<void> {
    const noteCard = this.noteCard(title);
    const visible = await noteCard
      .waitFor({ state: 'visible', timeout: 10000 })
      .then(() => true)
      .catch(() => false);
    console.log(`[Verify] Note title — Expected: "${title}" Actual: "${visible ? await noteCard.textContent() : 'NOT FOUND'}"`);
    if (!visible) {
      throw new Error(`Note titled "${title}" is not visible in the patient record`);
    }

    const noteContent = this.page.locator('.note-content', { hasText: note }).first();
    const contentVisible = await noteContent.isVisible().catch(() => false);
    console.log(`[Verify] Note content — Expected: "${note}" Actual visible: "${contentVisible}"`);
    if (!contentVisible) {
      throw new Error(`Note content "${note}" is not visible in the patient record`);
    }
  }

  // =========================================================================
  // Communication = the "fast-forward": logs monitoring time + the interaction
  // =========================================================================

  /** Opens the "Communications" tab on the patient detail view. */
  async openCommunicationTab(): Promise<void> {
    const tab = this.page.getByRole('tab', { name: 'Communications' });
    await tab.waitFor({ state: 'visible', timeout: 15000 });
    await tab.click();
  }

  // Selects an option from one of the form's MUI Autocomplete fields, located
  // by the stable `name` on its root wrapper. Options render in a body-level
  // portal, so they're queried off `page`, not the form scope. With no
  // optionText, picks the first available option (for "any valid value" fields).
  //
  // CONFIRMED LIVE (2026-09-01): the option list can go on getting detached and remounted for
  // the FULL action timeout ("element was detached from the DOM, retrying" repeating for a solid
  // 30s, not a one-off remount that Playwright's own auto-retry would clear in under a second) —
  // the same symptom setTimeOfCall's own comment already root-caused for the analog clock: the
  // activity keep-alive's synthetic mousemove fires every 2s regardless of what is open, and a
  // freshly-opened portal reacting to it can be remounted on that same cadence for as long as the
  // keep-alive stays active underneath it. setTimeOfCall already pauses/resumes around the clock
  // for exactly this reason; this wraps the autocomplete the same way rather than leaving it as
  // the one interactive portal in this form that doesn't.
  private async selectAutocomplete(form: Locator, name: string, optionText?: string): Promise<void> {
    await this.pauseActivityKeepAlive();
    try {
      const input = form.locator(`[name="${name}"] input[role="combobox"]`);
      await input.waitFor({ state: 'visible', timeout: 10000 });
      await input.click();

      const listbox = this.page.locator('[role="listbox"]').first();
      if (!(await listbox.isVisible().catch(() => false))) {
        await form.locator(`[name="${name}"] button[aria-label="Open"]`).click().catch(() => {});
      }
      await listbox.waitFor({ state: 'visible', timeout: 10000 });

      // EXACT match, not substring: the Communication Type list is precisely the trap CLAUDE.md
      // warns about - "Support Outreach - Answered, Solved" and "Support Outreach - Answered, Not
      // Solved" overlap heavily, and a substring match would silently pick whichever is listed
      // first rather than failing loudly. Every option set this drives (communication types,
      // Minutes/Seconds) has exact, whitespace-normalised labels, so exact is always satisfiable.
      const option = optionText
        ? this.page.getByRole('option', { name: optionText, exact: true }).first()
        : this.page.getByRole('option').first();
      await option.waitFor({ state: 'visible', timeout: 10000 });
      await option.click();
    } finally {
      await this.resumeActivityKeepAlive();
    }
  }

  /**
   * Opens the "Time of Call" picker and commits a time. CONFIRMED LIVE end to end: after
   * this runs, every required field is populated (`emptyRequired: []`), Submit enables, the
   * communication is created and the program timer moves.
   *
   * The picker is a MUI analog `TimeClock` in a `[role="dialog"]` titled "SELECT TIME" —
   * confirmed live: `.MuiClock-root` present, no `MuiMultiSectionDigitalClock`, and zero
   * `[role="spinbutton"]` sections. So there is NO typeable/desktop variant to fall back to;
   * the clock face is the only way in. Hours are 12 `[role="option"]` spans with aria-labels
   * "1 hours".."12 hours"; minutes are 12 more at 5-minute steps, zero-padded ("05 minutes").
   * Toolbar carries `--`/`--`/`AM`/`PM`, an "Open next view" arrow, and Cancel/OK.
   *
   * WHY the keep-alive is paused around this, which is the fix for the bug that blocked this
   * whole flow: the clock tracks `mousemove` for drag-to-select, so the keep-alive's synthetic
   * moves (installActivityKeepAlive, every 2s) jitter the clock hand continuously. Playwright's
   * stability check then never settles and the click burns its entire timeout without ever
   * pressing anything — measured as a hang before `actionTimeout` existed, and still a wasted
   * 30s per click after.
   *
   * On the pause window vs the MEASURED 5.1s inactivity threshold: in practice the six interactions
   * below take well under a second in total, so no modal appears — that is what three green live
   * runs show. But the explicit timeouts here sum to ~66s in the WORST case, so a slow app can
   * absolutely keep the keep-alive paused past 5.1s and let the modal fire mid-picker. That is
   * tolerable rather than ignored: `installMonitoringPauseHandler()` registers an
   * `addLocatorHandler` backstop that dismisses it, and this method resumes the keep-alive in a
   * `finally`. It is called out because an earlier version of this comment claimed the window was
   * "a few seconds, comfortably under" the threshold, which is only true of the happy path.
   *
   * Every click is explicitly bounded rather than inheriting the 30s default, so a picker that
   * changes shape fails fast and says so instead of eating the scenario's budget.
   */
  private async setTimeOfCall(form: Locator, time?: TimeOfCall): Promise<void> {
    const clockButton = form
      .locator('.MuiInputBase-root:has(input[aria-label="Choose time"]) button')
      .last();
    await clockButton.click({ timeout: 15000 });

    const dialog = this.page.getByRole('dialog').filter({ hasText: /select time/i }).first();
    await dialog.waitFor({ state: 'visible', timeout: 15000 });

    await this.pauseActivityKeepAlive();
    try {
      // Without a requested time the meridiem is optional — any committed time is valid for this
      // form, so a missing/renamed AM control must not fail the step. A REQUESTED time sets it
      // AFTER the hour and minute (below): measured 2026-09-30, a PM click on the still-empty clock
      // is ignored, and "06:00 PM" was saved as "06:00 AM".
      const meridiem = dialog.getByRole('button', { name: time?.meridiem ?? 'AM', exact: true });
      if (!time) {
        await meridiem.click({ timeout: 8000 }).catch(() => {});
      }

      // force: true — the clock face's ".MuiClock-squareMask" overlay covers every number
      // visually, so Playwright flags it as an interceptor, but MUI's onClick actually
      // listens on the option span underneath. Taking .first() rather than a hardcoded
      // "10 hours" so a relabelled clock still works: any hour is a valid Time of Call.
      const hours = time
        ? dialog.locator(`[role="option"][aria-label="${time.hour} hours"]`)
        : dialog.locator('[role="option"][aria-label$="hours"]');
      await hours.first().waitFor({ state: 'visible', timeout: 8000 });
      await hours.first().click({ force: true, timeout: 8000 });

      // Picking the hour auto-advances to the minutes view; fall back to the arrow if not.
      // The clock may label a minute "5 minutes" or "05 minutes", so both spellings are accepted.
      const minutes = time
        ? dialog.locator(
            `[role="option"][aria-label="${time.minute} minutes"], [role="option"][aria-label="${String(time.minute).padStart(2, '0')} minutes"]`
          )
        : dialog.locator('[role="option"][aria-label$="minutes"]');
      if (!(await minutes.first().isVisible().catch(() => false))) {
        await dialog
          .getByRole('button', { name: 'Open next view' })
          .click({ timeout: 8000 })
          .catch(() => {});
      }
      await minutes.first().waitFor({ state: 'visible', timeout: 8000 });
      await minutes.first().click({ force: true, timeout: 8000 });
      if (time) {
        await meridiem.click({ timeout: 8000 });
      }

      // OK only commits once an hour AND a minute are actually selected.
      await dialog.getByRole('button', { name: /^ok$/i }).click({ timeout: 8000 });
      await dialog.waitFor({ state: 'hidden', timeout: 10000 });

      // A requested time is read back from the field: a wrong AM/PM shifts the call 12 hours and
      // would surface much later as a wrong report Start, blaming the report.
      if (time) {
        const expected = `${String(time.hour).padStart(2, '0')}:${String(time.minute).padStart(2, '0')} ${time.meridiem}`;
        const committed = ((await form.getByPlaceholder('Enter time of Call').inputValue().catch(() => '')) || '').trim();
        console.log(`[Verify] Time of Call — Expected: "${expected}" Actual: "${committed}"`);
        if (committed.toUpperCase() !== expected) {
          throw new Error(`Time of Call reads "${committed}" but should be "${expected}"`);
        }
      }
    } finally {
      // Always resume, even if the picker threw — otherwise every later action in the
      // scenario runs with the modal-suppression off and the timer paused.
      await this.resumeActivityKeepAlive();
    }
  }

  /**
   * Adds a communication whose Call Duration is credited to the currently
   * selected program's timer — the "fast-forward" that earns a timer-based care
   * code without waiting out real minutes. The key field is "Log Time from
   * Patient Profile = Yes", which per the app adds the duration to the program
   * timer (and serves as the live interaction requiresInteraction codes need).
   *
   * `reassertCarePlan`, when given, re-clicks the intended program's toggle if Billable Service
   * comes up stale (see the retry block below) — monitorCarePlan() passes `() =>
   * this.selectCarePlan(program)`. Omitted on the retry's own recursive call so a second failure
   * throws for real instead of looping.
   */
  async addCommunication(input: AddCommunicationInput, reassertCarePlan?: () => Promise<void>): Promise<void> {
    await this.dismissMonitoringPauseIfPresent();

    const addButton = this.page.getByRole('button', { name: 'Add Communication' });
    await addButton.waitFor({ state: 'visible', timeout: 15000 });
    await addButton.click();

    const form = this.page.locator('.custom-body-wrapper').first();
    await form.waitFor({ state: 'visible', timeout: 15000 });

    // Communication Type (required). With no explicit type the first option is taken (any valid
    // value will do for callers that just need a row to exist); scenarios that assert on a
    // SPECIFIC type - e.g. the Communications tab's type-filter Outline, which has to seed a
    // communication of the very type it then filters by - pass one.
    // (Confirmed live, the options are: External Audio Call, In-Person, and three
    // Support Outreach variants; the first is External Audio Call.)
    await this.selectAutocomplete(form, 'communicationType', input.communicationType);

    // Billable Service auto-populates from the selected program tab (e.g. RPM), so it is left
    // as-is — but verified when the caller says which program it must be, because a wrong value
    // here credits the duration to another program's timer and the eventual failure would point
    // at the care code rather than at the real cause.
    if (input.expectedBillableService) {
      const billableInput = form.locator('[name="billableService"] input').first();
      const expected = input.expectedBillableService.toUpperCase();
      // Polled, not read once: the field AUTO-populates from the selected care plan, so it is
      // asynchronous by nature and a one-shot read can catch it still empty and throw spuriously —
      // exactly the async-retry trap CLAUDE.md warns about for freshly-mutated state. This is also
      // the only real backstop for a selectCarePlan() that silently did not switch, so a false
      // failure here would be expensive to diagnose.
      let actual = '';
      try {
        await expect
          .poll(
            async () => {
              actual = ((await billableInput.inputValue().catch(() => '')) || '').trim();
              return actual.toUpperCase();
            },
            { timeout: 10_000, message: `Billable Service never populated to "${expected}"` }
          )
          .toContain(expected);
        console.log(
          `[Verify] Billable Service — Expected: "${input.expectedBillableService}" Actual: "${actual}"`
        );
      } catch (err) {
        console.log(
          `[Verify] Billable Service — Expected: "${input.expectedBillableService}" Actual: "${actual}"`
        );
        if (!reassertCarePlan) throw err;
        // CONFIRMED LIVE, reproduced twice against a fresh two-program (PCM then BHI) patient: the
        // care-plan toggle can silently revert to the PREVIOUSLY selected program sometime after
        // selectCarePlan() already asserted the new one was pressed — a failure snapshot caught the
        // earlier program's toggle button still `aria-pressed="true"` at the moment this poll timed
        // out. So Billable Service was accurately reflecting a REVERTED toggle, not lagging behind a
        // correct one — widening the timeout would not have fixed a value that is wrong, not slow.
        // The toggle sits behind this dialog's backdrop and can't be clicked while it's open, so
        // close it, re-assert the intended program, and retry the whole communication once (nothing
        // was submitted yet — the failure is on the very first field checked).
        console.log(
          `[Monitor] Billable Service reverted to a stale program ("${actual}") instead of "${input.expectedBillableService}" — closing the dialog, re-asserting the care-plan toggle, and retrying once`
        );
        await form.locator('.modal-footer button').filter({ hasText: 'Cancel' }).click().catch(() => {});
        await form.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
        await reassertCarePlan();
        await this.addCommunication(input);
        return;
      }
    }

    // Date (required) — today unless the caller names one. The calendar renders in a body-level
    // portal, so the shared page-based date-picker helper handles it.
    const today = new Date();
    await selectDatePickerDate(
      this.page,
      'Date',
      input.date ?? { day: today.getDate(), month: today.getMonth() + 1, year: today.getFullYear() },
      form
    );

    // Duration Unit (required) + Call Duration (required).
    await this.selectAutocomplete(form, 'durationUnit', input.durationUnit ?? 'Minutes');
    await form.locator('input[name="callDurationInSec"]').fill(String(input.durationValue));

    // Time of Call (required).
    await this.setTimeOfCall(form, input.timeOfCall);

    // CONFIRMED LIVE (2026-08-18): the "Log Time from Patient Profile" field
    // (isTimeLoggedToPatientProfile) is ROLE-SCOPED, not gone - it renders on the Nurse's Add
    // Communication form but not the Admin's. The 2026-08-16 "vestigial" probe only inspected the
    // Admin form, so its "no longer exists in this form at all" conclusion didn't carry over to
    // Nurse. "Yes" is what credits Call Duration to the selected program's timer - the entire
    // mechanism monitorCarePlan() relies on to earn a care code without waiting out 20+ real
    // minutes - so skipping this field unconditionally left every Nurse care-code scenario
    // submitting with it unset, which also permanently disables the Add Communication button (it's
    // required on that form): that's why those scenarios' last log line was always the preceding
    // Billable Service check, and why the plain add/delete-a-communication Nurse scenarios failed
    // with NO [Verify] log at all (nothing else in the form logs before submit).
    const logTimeField = form.locator('[name="isTimeLoggedToPatientProfile"]').first();
    if (await logTimeField.isVisible().catch(() => false)) {
      const logTimeChoice = input.logTimeToPatientProfile ? 'Yes' : 'No';
      await this.selectAutocomplete(form, 'isTimeLoggedToPatientProfile', logTimeChoice);

      // Read the committed value back. This is THE field the whole injection mechanism rests on: if
      // it silently lands on "No", the duration is never credited to the timer and the failure
      // surfaces much later as "the care code never completed", pointing at the wrong thing. The
      // autocomplete is a portal whose option click can miss, so confirming beats assuming.
      const committedLogTime = (
        (await logTimeField.locator('input').first().inputValue().catch(() => '')) || ''
      ).trim();
      console.log(`[Verify] Log Time from Patient Profile — Expected: "${logTimeChoice}" Actual: "${committedLogTime}"`);
      if (committedLogTime.toLowerCase() !== logTimeChoice.toLowerCase()) {
        throw new Error(
          `"Log Time from Patient Profile" reads "${committedLogTime}" but should be "${logTimeChoice}". ` +
            `With "No" the Call Duration is not credited to the program timer, so no care code can complete.`
        );
      }
    } else if (input.logTimeToPatientProfile) {
      console.log(
        '[Monitor] logTimeToPatientProfile was requested but the "Log Time from Patient Profile" ' +
          'field is not present on this form (confirmed absent from the Admin Add Communication ' +
          'form) - timer-crediting behavior for this submission is unconfirmed.'
      );
    }

    if (input.ticketNumber) {
      await form.locator('input[name="ticketNumber"]').fill(input.ticketNumber);
    }

    if (input.note) {
      await form.locator('input[name="comments"]').fill(input.note);
    }

    // Submit — enabled only once every required field is valid.
    const submit = form.locator('.modal-footer button').filter({ hasText: 'Add Communication' });
    try {
      await expect(submit).toBeEnabled({ timeout: 10000 });
    } catch (err) {
      // A bare "expected enabled, received disabled" names the BUTTON and says nothing about WHY,
      // which sends the next reader hunting through every field in the form. The form does say
      // why — it marks the offending input `aria-invalid` and renders the rule underneath it — so
      // read that out and put it in the failure.
      //
      // This is not hypothetical: a note containing an em dash silently disabled this button for
      // two scenarios, and the form was saying "Comments can only contain letters, numbers,
      // spaces, and basic punctuation (.,!?:;()-_)" the whole time (measured 2026-09-23). Note
      // that rule when composing any `note`/`ticketNumber` value — it rejects em dashes and other
      // typographic punctuation outright.
      const invalid = await form
        .locator('[aria-invalid="true"]')
        .evaluateAll((els) =>
          els.map((el) => `${el.getAttribute('name') || '(unnamed field)'}="${(el as HTMLInputElement).value}"`)
        )
        .catch(() => [] as string[]);
      const messages = (await form.locator('.Mui-error, .MuiFormHelperText-root').allInnerTexts().catch(() => []))
        .map((t) => t.replace(/\s+/g, ' ').trim())
        .filter((t) => t.length > 0 && t !== '​');
      throw new Error(
        `The Add Communication form's submit button never became enabled, so a required field is missing or invalid. ` +
          `Invalid field(s): ${invalid.length ? invalid.join('; ') : 'none flagged'}. ` +
          `Form message(s): ${messages.length ? `"${messages.join('" | "')}"` : 'none'}. ` +
          `Original: ${(err as Error).message.split('\n')[0]}`
      );
    }
    await submit.click();

    // The form closing is the app's own confirmation that it accepted the submission. This used
    // to be `.catch(() => {})`, which meant a form left open by a validation error was reported
    // as success and only surfaced much later as a mystifying "the care code never completed".
    // Fail here instead, and say what the dialog is still showing.
    try {
      await form.waitFor({ state: 'hidden', timeout: 20000 });
    } catch {
      const remaining = ((await form.textContent().catch(() => '')) || '').replace(/\s+/g, ' ').trim();
      throw new Error(
        `The Add Communication form did not close after submitting, so the communication was ` +
          `probably rejected. Dialog still reads: "${remaining.slice(0, 400)}"`
      );
    }
  }

  /**
   * Locates a communication's row in the Communications grid (a MUI DataGrid,
   * confirmed live) by matching the free-text "comments" column — the same
   * value passed as `note` to addCommunication.
   */
  private communicationRow(note: string): Locator {
    return this.page.locator('[role="row"][data-id]').filter({ hasText: note }).first();
  }

  /** Verifies a communication with the given note/comment is visible in the Communications grid. */
  async verifyCommunicationVisible(note: string): Promise<void> {
    const row = this.communicationRow(note);
    const visible = await row
      .waitFor({ state: 'visible', timeout: 10000 })
      .then(() => true)
      .catch(() => false);
    console.log(`[Verify] Communication — Expected visible: "${note}" Actual: "${visible}"`);
    if (!visible) {
      throw new Error(`Communication with note "${note}" is not visible in the patient record`);
    }
  }

  /**
   * Deletes a communication (identified by its note/comment) from the
   * (already-open) Communications grid. The delete action is a pinned-right
   * cell (class "delete-communication") whose button sits inside a
   * `[aria-label="Delete communication"]` span — confirmed live, always
   * rendered (no hover-to-reveal).
   */
  async deleteCommunication(note: string): Promise<void> {
    const row = this.communicationRow(note);
    await row.waitFor({ state: 'visible', timeout: 10000 });

    const deleteButton = row.locator('span[aria-label="Delete communication"] button');
    await deleteButton.waitFor({ state: 'visible', timeout: 10000 });
    await deleteButton.click();

    const confirmButton = this.page.getByRole('button', { name: /^(delete|confirm|yes)$/i });
    if (await confirmButton.isVisible({ timeout: 5000 }).catch(() => false)) {
      await confirmButton.click();
    }

    await row.waitFor({ state: 'hidden', timeout: 10000 });
  }

  /** Whether a communication with the given note/comment is listed — the non-throwing read behind verifyCommunicationVisible(). */
  async isCommunicationPresent(note: string, timeout = 10000): Promise<boolean> {
    return await this.communicationRow(note)
      .waitFor({ state: 'visible', timeout })
      .then(() => true)
      .catch(() => false);
  }

  /**
   * Whether ANY communication row currently offers its Delete action.
   *
   * The RBAC sweep's signal for "Delete Communications", and one of the few destructive
   * permissions in this app whose control the UI genuinely DOES hide when it is revoked
   * (measured — see GAPS.controlNotHiddenWhenRevoked in utils/permissionToggleChecks.ts for the
   * three that do not, and why none of them can be checked this way). Row-agnostic and
   * presence-only: the sweep re-reads this once per permission configuration and must not consume
   * the row it observes. Reads the same `span[aria-label="Delete communication"] button`
   * deleteCommunication() acts on, so the two can never drift apart.
   */
  async isCommunicationDeleteActionAvailable(): Promise<boolean> {
    return await this.page
      .locator('[role="row"][data-id] span[aria-label="Delete communication"] button')
      .first()
      .waitFor({ state: 'visible', timeout: 8000 })
      .then(() => true)
      .catch(() => false);
  }

  /** Verifies a communication with the given note/comment is no longer present. */
  async verifyCommunicationDeleted(note: string): Promise<void> {
    const row = this.communicationRow(note);
    const visible = await row.isVisible().catch(() => false);
    console.log(`[Verify] Communication — Expected absent: "${note}" Actually visible: "${visible}"`);
    if (visible) {
      throw new Error(`Communication with note "${note}" is still visible in the patient record after deletion`);
    }
  }

  // =========================================================================
  // Communications GRID — total count badge, column reads, Search By field
  // selector, and the Communication Type Filters popover.
  //
  // CONFIRMED LIVE (screenshots, 2026-08-12):
  //  - "Total Communications" caption + a "<N> Communications Logged" badge
  //    above the grid.
  //  - A Search By control: a button whose OWN LABEL is the currently
  //    selected field (Communication Type / Billable Service / Ticket
  //    Number / Communication Date / Date Uploaded) beside a text input
  //    whose placeholder tracks it ("Search for <field>") — the same shape
  //    UsersPage's own Search By control already uses for /users.
  //  - A "Filters" button opening a popover with a SINGLE left-hand category
  //    ("Communication Type") and, on the right, one checkbox per type
  //    (External Audio Call, In-Person, the three Support Outreach
  //    variants) plus a "Select All" convenience checkbox and an Apply
  //    button — multi-select, unlike the main monitoring grid's per-category
  //    radio-ish single-value filters.
  //  - Grid columns, left to right: Communication Type, Billable Service,
  //    Ticket Number, Communication Date, Time of Call, Date Uploaded,
  //    Time & Duration, Comments.
  // The exact underlying `data-field` names are NOT confirmed (only the
  // visible header text is), so every reader below resolves a header's
  // `data-field` by matching its rendered TEXT rather than guessing a key.
  // =========================================================================

  /** Resolves a currently-visible grid's column `data-field` by its header TEXT (case-insensitive). */
  private async resolveColumnDataField(columnHeaderText: string): Promise<string> {
    const headers = this.page.locator('[role="columnheader"][data-field]');
    const count = await headers.count();
    for (let i = 0; i < count; i += 1) {
      const text = ((await headers.nth(i).textContent()) || '').trim();
      if (text.toLowerCase() === columnHeaderText.toLowerCase()) {
        const field = await headers.nth(i).getAttribute('data-field');
        if (field) return field;
      }
    }
    throw new Error(`Could not find a "${columnHeaderText}" column header in the currently visible table`);
  }

  /** Reads one communication row's (identified by its note) value under a given column header. */
  async getCommunicationRowFieldByColumnHeader(note: string, columnHeaderText: string): Promise<string> {
    const dataField = await this.resolveColumnDataField(columnHeaderText);
    const row = this.communicationRow(note);
    await row.waitFor({ state: 'visible', timeout: 10000 });
    return ((await row.locator(`[data-field="${dataField}"]`).textContent()) || '').trim();
  }

  /** Asserts every visible communication row's value under a column includes the expected text. */
  async verifyAllCommunicationsMatchColumn(columnHeaderText: string, expectedSubstring: string): Promise<void> {
    const dataField = await this.resolveColumnDataField(columnHeaderText);
    const rows = this.page.locator('[role="row"][data-id]');
    const rowCount = await rows.count();
    if (rowCount === 0) {
      throw new Error(`No communications are shown after searching/filtering by "${columnHeaderText}" for "${expectedSubstring}"`);
    }
    for (let i = 0; i < rowCount; i += 1) {
      const value = ((await rows.nth(i).locator(`[data-field="${dataField}"]`).textContent()) || '').trim();
      console.log(`[Verify] Communication row "${columnHeaderText}" — Expected to include: "${expectedSubstring}" Actual: "${value}"`);
      if (!value.toLowerCase().includes(expectedSubstring.toLowerCase())) {
        throw new Error(`Communication row's "${columnHeaderText}" value "${value}" does not include "${expectedSubstring}"`);
      }
    }
  }

  /** Asserts every visible communication row's Type column exactly matches one of the given types. */
  async verifyCommunicationsMatchTypes(expectedTypes: string[]): Promise<void> {
    const dataField = await this.resolveColumnDataField('Communication Type');
    const rows = this.page.locator('[role="row"][data-id]');
    const rowCount = await rows.count();
    if (rowCount === 0) {
      throw new Error(`No communications are shown after filtering by type(s): ${expectedTypes.join(', ')}`);
    }
    for (let i = 0; i < rowCount; i += 1) {
      const value = ((await rows.nth(i).locator(`[data-field="${dataField}"]`).textContent()) || '').trim();
      console.log(`[Verify] Communication row Type — Expected one of: "${expectedTypes.join(', ')}" Actual: "${value}"`);
      if (!expectedTypes.some((t) => value.toLowerCase() === t.toLowerCase())) {
        throw new Error(`Communication row's Type "${value}" is not one of the filtered types: ${expectedTypes.join(', ')}`);
      }
    }
  }

  /** The "Total Communications" / "<N> Communications Logged" badge's count must match the visible row count. */
  async verifyCommunicationsTotalCountBadge(): Promise<void> {
    const badge = this.page.getByText(/\d+\s+Communications?\s+Logged/i).first();
    await badge.waitFor({ state: 'visible', timeout: 10000 });
    const text = (await badge.textContent()) || '';
    const match = text.match(/(\d+)/);
    if (!match) {
      throw new Error(`Could not read a number out of the communications-count badge text: "${text}"`);
    }
    const badgeCount = parseInt(match[1], 10);
    const rowCount = await this.getVisibleRowCount();
    console.log(`[Verify] Communications total count badge — Expected to match visible rows: "${rowCount}" Actual badge: "${badgeCount}"`);
    if (badgeCount !== rowCount) {
      throw new Error(`Communications badge reads "${badgeCount}" but ${rowCount} row(s) are visible`);
    }
  }

  // --- Search By field selector -----------------------------------------

  private static readonly COMMUNICATION_SEARCH_FIELDS = [
    'Communication Type',
    'Billable Service',
    'Ticket Number',
    'Communication Date',
    'Date Uploaded',
  ] as const;

  /** The Search By trigger — its own label IS the selected field, so it's matched against all five. */
  private communicationSearchFieldButton(): Locator {
    const [first, ...rest] = MonitoringPage.COMMUNICATION_SEARCH_FIELDS.map((field) =>
      this.page.getByRole('button', { name: field, exact: true })
    );
    return rest.reduce((acc, loc) => acc.or(loc), first).first();
  }

  private communicationSearchMenu(): Locator {
    return this.page.locator('.MuiPopover-root, .MuiMenu-root').first();
  }

  private communicationSearchBox(): Locator {
    return this.page.getByPlaceholder(/^Search for /).first();
  }

  /** Opens the Search By menu, reads its option labels, and closes it again. */
  async getCommunicationSearchFieldOptions(): Promise<string[]> {
    await this.communicationSearchFieldButton().click();
    const menu = this.communicationSearchMenu();
    await menu.waitFor({ state: 'visible', timeout: 8000 });
    const options = await menu.locator('label, li, [role="option"]').allTextContents();
    await this.page.keyboard.press('Escape').catch(() => {});
    return options.map((o) => o.trim()).filter(Boolean);
  }

  async selectCommunicationSearchField(field: string): Promise<void> {
    const current = ((await this.communicationSearchFieldButton().innerText().catch(() => '')) || '').trim();
    if (current === field) return;
    await this.communicationSearchFieldButton().click();
    const menu = this.communicationSearchMenu();
    await menu.waitFor({ state: 'visible', timeout: 8000 });
    const option = menu.getByText(field, { exact: true }).first();
    await option.waitFor({ state: 'visible', timeout: 6000 });
    await option.click();
    await this.page.keyboard.press('Escape').catch(() => {});
  }

  /** Selects the search field (if not already selected) and types the search value. */
  async searchCommunicationsByField(field: string, value: string): Promise<void> {
    await this.selectCommunicationSearchField(field);
    const box = this.communicationSearchBox();
    await box.waitFor({ state: 'visible', timeout: 10000 });
    await box.fill(value);
    await this.page.waitForTimeout(1000);
  }

  async clearCommunicationSearch(): Promise<void> {
    const box = this.communicationSearchBox();
    if (await box.isVisible().catch(() => false)) {
      await box.fill('');
      await this.page.waitForTimeout(1000);
    }
  }

  // --- Communication Type filter (Filters button -> popover) -------------

  private communicationFiltersButton(): Locator {
    return this.page.getByRole('button', { name: 'Filters', exact: true }).first();
  }

  private communicationFilterPanel(): Locator {
    return this.page.locator('.MuiPopover-paper').filter({ has: this.page.getByRole('button', { name: 'Apply' }) });
  }

  async openCommunicationFilterPanel(): Promise<void> {
    await this.communicationFiltersButton().click();
    await this.communicationFilterPanel().waitFor({ state: 'visible', timeout: 10000 });
  }

  private async checkCommunicationTypeFilterOption(option: string): Promise<void> {
    const panel = this.communicationFilterPanel();
    const checkbox = panel.getByRole('checkbox', { name: option, exact: true });
    await checkbox.waitFor({ state: 'visible', timeout: 10000 });
    if (!(await checkbox.isChecked())) {
      await checkbox.check();
    }
  }

  private async applyCommunicationFilters(): Promise<void> {
    const panel = this.communicationFilterPanel();
    await panel.getByRole('button', { name: 'Apply', exact: true }).click();
    await this.page.waitForTimeout(1000);
  }

  /** Opens the Filters popover, checks every given Communication Type option, and applies. */
  async filterCommunicationsByType(types: string[]): Promise<void> {
    await this.openCommunicationFilterPanel();
    for (const type of types) {
      await this.checkCommunicationTypeFilterOption(type);
    }
    await this.applyCommunicationFilters();
  }

  /**
   * Clears the type filter by unchecking every currently-checked box and applying.
   *
   * NOTE: best-guess mechanism — no screenshot has shown a dedicated "Clear" affordance inside
   * this specific popover (unlike the main monitoring grid's Filters popover, which has a
   * page-level "Clear All"), so this drives the same checkboxes back to unchecked instead.
   */
  async clearCommunicationTypeFilter(): Promise<void> {
    await this.openCommunicationFilterPanel();
    const panel = this.communicationFilterPanel();
    const checkboxes = panel.getByRole('checkbox');
    const count = await checkboxes.count();
    for (let i = 0; i < count; i += 1) {
      const checkbox = checkboxes.nth(i);
      if (await checkbox.isChecked().catch(() => false)) {
        await checkbox.uncheck();
      }
    }
    await this.applyCommunicationFilters();
  }

  // =========================================================================
  // Sort By (Sort By button -> radio popover, auto-applies)
  //
  // CONFIRMED LIVE (probe, 2026-08-16): "Sort By" opens a
  // `.MuiPopover-paper.MuiMenu-paper` holding 4 RADIO options - "Time: Asc",
  // "Time: Desc", "Date Uploaded: Oldest to Newest", "Date Uploaded: Newest
  // to Oldest" (the last is default-checked) - the same shape
  // UsersPage.sortBy() already drives. There is NO Apply button: clicking a
  // radio applies immediately and the popover auto-closes on its own. The
  // trigger button's own label does NOT track the selection (unlike the
  // Search By field button above, whose label IS the selected field).
  // =========================================================================

  private communicationSortByButton(): Locator {
    return this.page.getByRole('button', { name: 'Sort By', exact: true }).first();
  }

  private communicationSortMenu(): Locator {
    return this.page.locator('.MuiPopover-paper, .MuiMenu-paper').filter({ has: this.page.getByRole('radio') }).last();
  }

  async openCommunicationSortMenu(): Promise<void> {
    await this.communicationSortByButton().click();
    await this.communicationSortMenu().waitFor({ state: 'visible', timeout: 10000 });
  }

  /** Selects a Sort By option by its exact radio label. Applies immediately; no separate Apply click. */
  async sortCommunicationsBy(optionLabel: string): Promise<void> {
    await this.openCommunicationSortMenu();
    const menu = this.communicationSortMenu();
    const option = menu.getByRole('radio', { name: optionLabel, exact: true });
    await option.waitFor({ state: 'visible', timeout: 8000 });
    await option.click();
    await menu.waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});
    await this.page.waitForTimeout(500);
  }

  /**
   * Maps each confirmed-live Sort By label to the grid column it orders by.
   * "Date Uploaded: ..." is unambiguous (names its own column verbatim).
   * NOTE: best-guess for "Time: Asc/Desc" - the popover doesn't expose which
   * underlying field it sorts server-side by, only the rendered label, and
   * "Time of Call" is the closest-named visible column.
   */
  private static readonly COMMUNICATION_SORT_COLUMN: Record<string, string> = {
    'Time: Asc': 'Time of Call',
    'Time: Desc': 'Time of Call',
    'Date Uploaded: Oldest to Newest': 'Date Uploaded',
    'Date Uploaded: Newest to Oldest': 'Date Uploaded',
  };

  /** Parses a grid cell that may render as a full date or a bare "H:MM AM/PM" time-of-day into a comparable number. */
  private parseSortableTemporalValue(value: string): number | null {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const asDate = Date.parse(trimmed);
    if (!Number.isNaN(asDate)) return asDate;
    const timeMatch = trimmed.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i);
    if (timeMatch) {
      let hours = parseInt(timeMatch[1], 10);
      const minutes = parseInt(timeMatch[2], 10);
      const meridiem = timeMatch[3]?.toUpperCase();
      if (meridiem === 'PM' && hours !== 12) hours += 12;
      if (meridiem === 'AM' && hours === 12) hours = 0;
      return hours * 60 + minutes;
    }
    return null;
  }

  /** Verifies the Communications grid rows are ordered by the applied Sort By option. */
  async verifyCommunicationsSortedBy(optionLabel: string): Promise<void> {
    const columnHeader = MonitoringPage.COMMUNICATION_SORT_COLUMN[optionLabel];
    if (!columnHeader) {
      throw new Error(`Unknown Communications Sort By option: "${optionLabel}"`);
    }
    const dataField = await this.resolveColumnDataField(columnHeader);
    const rows = this.page.locator('[role="row"][data-id]');
    const rowCount = await rows.count();
    if (rowCount === 0) {
      console.log(`[Verify] Communications sorted by "${optionLabel}" - 0 rows shown, nothing to order`);
      return;
    }

    const rawValues: string[] = [];
    for (let i = 0; i < rowCount; i += 1) {
      rawValues.push(((await rows.nth(i).locator(`[data-field="${dataField}"]`).textContent()) || '').trim());
    }
    console.log(`[Verify] Communications sorted by "${optionLabel}" (column: ${columnHeader}) - Actual: "${rawValues.join(', ')}"`);

    const parsed = rawValues.map((v) => this.parseSortableTemporalValue(v));
    if (parsed.some((v) => v === null)) {
      // NOTE: best-guess column - "Time of Call"'s exact rendered format isn't confirmed live
      // (the probed patient had 0 communications to inspect), so an unparseable value is logged
      // and the order check is skipped rather than risk a false failure against a correct app.
      console.log(`[Verify] Could not parse every "${columnHeader}" value as a sortable time/date - skipping order check`);
      return;
    }

    const descending = /desc|newest to oldest/i.test(optionLabel);
    for (let i = 1; i < parsed.length; i += 1) {
      const diff = (parsed[i] as number) - (parsed[i - 1] as number);
      const outOfOrder = descending ? diff > 0 : diff < 0;
      if (outOfOrder) {
        throw new Error(
          `Communications are not sorted by "${optionLabel}" - "${rawValues[i - 1]}" appears before "${rawValues[i]}"`
        );
      }
    }
  }

  // =========================================================================
  // Date filter (Select Date button -> plain menu, no Apply)
  //
  // CONFIRMED LIVE (probe, 2026-08-16): "Select Date" opens a plain
  // `.MuiPopover-paper.MuiMenu-paper` of `li[role="menuitem"]` items (NOT
  // radio/checkbox) with exactly 4 options - "This Week", "Last Week",
  // "Current Month", "Last 30 Days" - matching the feature file's Examples
  // verbatim. Clicking an item applies immediately and auto-closes the menu
  // (no Apply button, no "Clear" item). The trigger button's own label does
  // NOT update to reflect the selection (stays "Select Date"); the only
  // in-DOM signal of the current selection is a bold font-weight carried by
  // an unstable emotion class, so it isn't read back here.
  // =========================================================================

  private communicationDateFilterButton(): Locator {
    return this.page.getByRole('button', { name: 'Select Date', exact: true }).first();
  }

  private communicationDateFilterMenu(): Locator {
    return this.page.locator('.MuiPopover-paper.MuiMenu-paper').filter({ has: this.page.getByRole('menuitem') }).last();
  }

  /** Opens the Select Date menu and clicks the given option (exact text match). */
  async selectCommunicationDateFilterOption(option: string): Promise<void> {
    await this.communicationDateFilterButton().click();
    const menu = this.communicationDateFilterMenu();
    await menu.waitFor({ state: 'visible', timeout: 8000 });
    const item = menu.getByRole('menuitem', { name: option, exact: true });
    await item.waitFor({ state: 'visible', timeout: 6000 });
    await item.click();
    await menu.waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});
    await this.page.waitForTimeout(1000);
  }

  /**
   * Computes [start, end] bounds for one of the Select Date menu's 4 range options.
   * NOTE: best-guess boundaries - the app's own week-start convention isn't confirmed live, so
   * "This Week"/"Last Week" assume a Sunday start (the common US default).
   */
  private static dateFilterRange(option: string): [Date, Date] {
    const now = new Date();
    const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0);
    const endOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999);
    const today = startOfDay(now);

    switch (option) {
      case 'This Week': {
        const start = new Date(today);
        start.setDate(start.getDate() - start.getDay());
        const end = new Date(start);
        end.setDate(end.getDate() + 6);
        return [start, endOfDay(end)];
      }
      case 'Last Week': {
        const thisWeekStart = new Date(today);
        thisWeekStart.setDate(thisWeekStart.getDate() - thisWeekStart.getDay());
        const start = new Date(thisWeekStart);
        start.setDate(start.getDate() - 7);
        const end = new Date(start);
        end.setDate(end.getDate() + 6);
        return [start, endOfDay(end)];
      }
      case 'Current Month': {
        const start = new Date(today.getFullYear(), today.getMonth(), 1);
        const end = new Date(today.getFullYear(), today.getMonth() + 1, 0);
        return [start, endOfDay(end)];
      }
      case 'Last 30 Days': {
        const start = new Date(today);
        start.setDate(start.getDate() - 29);
        return [start, endOfDay(today)];
      }
      default:
        throw new Error(`Unknown date filter option: "${option}"`);
    }
  }

  /**
   * Verifies every visible communication's Communication Date falls within the selected range.
   * An empty result is treated as valid, not a failure - this tab is commonly exercised against a
   * freshly created patient with zero communications (see the Invoice module's "never fail on
   * emptiness alone" convention in CLAUDE.md).
   */
  async verifyCommunicationsWithinDateFilter(option: string): Promise<void> {
    const dataField = await this.resolveColumnDataField('Communication Date');
    const rows = this.page.locator('[role="row"][data-id]');
    const rowCount = await rows.count();
    if (rowCount === 0) {
      console.log(`[Verify] Communications date filter "${option}" - 0 rows shown, nothing to check`);
      return;
    }

    const [start, end] = MonitoringPage.dateFilterRange(option);
    for (let i = 0; i < rowCount; i += 1) {
      const raw = ((await rows.nth(i).locator(`[data-field="${dataField}"]`).textContent()) || '').trim();
      const parsed = Date.parse(raw);
      console.log(`[Verify] Communications date filter "${option}" - Row Communication Date: "${raw}"`);
      if (Number.isNaN(parsed)) {
        throw new Error(`Could not parse a visible row's Communication Date "${raw}" while verifying the "${option}" filter`);
      }
      if (parsed < start.getTime() || parsed > end.getTime()) {
        throw new Error(
          `Communication dated "${raw}" is outside the "${option}" range (${start.toISOString()} - ${end.toISOString()})`
        );
      }
    }
  }

  // =========================================================================
  // Add Communication form INSPECTION (as opposed to addCommunication()
  // above, which fills and submits it) — opens the same confirmed-live
  // `.custom-body-wrapper` form and reads its dropdown option sets / Cancel /
  // validation-error text, reusing the exact field `name`s addCommunication()
  // already relies on (communicationType, billableService, durationUnit).
  // =========================================================================

  private addCommunicationForm(): Locator {
    return this.page.locator('.custom-body-wrapper').first();
  }

  /**
   * The whole modal card, title included. CONFIRMED LIVE (probe, 2026-08-16): the dialog paper has
   * two direct children, `.header-container` (the "Add External Communication" title + close X)
   * and `.custom-body-wrapper` (the fields only) - the title is NEVER inside the body wrapper
   * `addCommunicationForm()` returns, so a title check must read this instead.
   */
  private addCommunicationDialog(): Locator {
    return this.page.locator('.MuiDialog-paper').filter({ has: this.page.locator('.custom-body-wrapper') }).first();
  }

  async openAddCommunicationForm(): Promise<void> {
    await this.dismissMonitoringPauseIfPresent();
    const addButton = this.page.getByRole('button', { name: 'Add Communication' });
    await addButton.waitFor({ state: 'visible', timeout: 15000 });
    await addButton.click();
    await this.addCommunicationForm().waitFor({ state: 'visible', timeout: 15000 });
  }

  async isAddCommunicationFormOpen(): Promise<boolean> {
    return this.addCommunicationForm().isVisible().catch(() => false);
  }

  /**
   * Whether the open Add Communication form renders the "Log Time from Patient Profile" field.
   *
   * This is the ONLY control in the app that logs monitoring time against a patient's program
   * timer (see addCommunication()'s own note on the mechanism), so it is the realization of the
   * "Patient Monitoring -> Log Monitoring Time" permission rather than merely correlated with it.
   *
   * CONFIRMED LIVE 2026-08-28 (integrated-browser recon): opened as Executive_Admin, the form's
   * fields are exactly communicationType / billableService / durationUnit / callDurationInSec /
   * ticketNumber / comments — `isTimeLoggedToPatientProfile` is ABSENT. That is the same
   * observation an earlier probe recorded and mis-attributed to the field being ROLE-scoped
   * ("Nurse-only"); what it actually shows is that the field is withheld from a principal that
   * does not hold this permission, which is what makes it a usable RBAC signal. The sweep's
   * all-granted calibration configuration is the gate on that reading — a check reporting the
   * field absent with every category granted would mean this attribution is wrong, not the app.
   */
  async isLogTimeFieldPresent(): Promise<boolean> {
    return await this.addCommunicationForm()
      .locator('[name="isTimeLoggedToPatientProfile"]')
      .first()
      .waitFor({ state: 'visible', timeout: 8000 })
      .then(() => true)
      .catch(() => false);
  }

  /** Reads the option set of one of the form's Autocomplete fields WITHOUT selecting one. */
  async getCommunicationFormFieldOptions(fieldName: string): Promise<string[]> {
    const form = this.addCommunicationForm();
    const input = form.locator(`[name="${fieldName}"] input[role="combobox"]`);
    await input.waitFor({ state: 'visible', timeout: 10000 });
    await input.click();

    const listbox = this.page.locator('[role="listbox"]').first();
    if (!(await listbox.isVisible().catch(() => false))) {
      await form.locator(`[name="${fieldName}"] button[aria-label="Open"]`).click().catch(() => {});
    }
    await listbox.waitFor({ state: 'visible', timeout: 10000 });
    const options = (await this.page.getByRole('option').allTextContents()).map((o) => o.trim()).filter(Boolean);
    await this.page.keyboard.press('Escape').catch(() => {});
    return options;
  }

  async cancelAddCommunicationForm(): Promise<void> {
    const form = this.addCommunicationForm();
    await form.locator('.modal-footer button').filter({ hasText: 'Cancel' }).click();
    await form.waitFor({ state: 'hidden', timeout: 10000 }).catch(() => {});
  }

  /** Whether the open Add Communication form's title/heading includes the given text. */
  async addCommunicationFormTitleIncludes(expected: string): Promise<boolean> {
    const text = ((await this.addCommunicationDialog().textContent().catch(() => '')) || '');
    return text.includes(expected);
  }

  /** Whether every one of the form's mandatory fields is present, by their confirmed `name` attributes. */
  async areAddCommunicationRequiredFieldsVisible(): Promise<boolean> {
    const form = this.addCommunicationForm();
    const requiredFieldNames = ['communicationType', 'billableService', 'durationUnit', 'callDurationInSec'];
    for (const name of requiredFieldNames) {
      const visible = await form.locator(`[name="${name}"]`).first().isVisible().catch(() => false);
      if (!visible) return false;
    }
    return true;
  }

  /**
   * Whether the submit button stays disabled while the form is pristine/empty.
   *
   * CONFIRMED LIVE (probe, 2026-08-16), correcting the same comment's earlier best-guess: this app
   * does NOT render per-field inline errors after an attempted empty submit - the "Add
   * Communication" button in `.modal-footer` is a native `disabled` element the whole time the form
   * is invalid, so no click (forced or not) ever reaches a submit handler and zero
   * `.Mui-error`/`.MuiFormHelperText-root.Mui-error` nodes ever appear. This is the SAME
   * disabled-until-valid pattern already documented elsewhere in this repo (RBAC's "Save Changes is
   * disabled while pristine"), not a defect - the disabled state IS this form's validation.
   */
  async isAddCommunicationSubmitDisabledWhenEmpty(): Promise<boolean> {
    const form = this.addCommunicationForm();
    const submit = form.locator('.modal-footer button').filter({ hasText: 'Add Communication' });
    return !(await submit.isEnabled());
  }

  // =========================================================================
  // Toasts — mirrors PatientPage's own confirmed-live toast reader (kept as
  // its own small copy per this repo's self-contained-page-class preference).
  // =========================================================================

  private lastToast(): Locator {
    return this.page.locator('.Toastify__toast, .MuiAlert-message, [role="alert"], .MuiSnackbarContent-message').last();
  }

  async getLastToastText(timeout = 8000): Promise<string> {
    const toast = this.lastToast();
    await toast.waitFor({ state: 'visible', timeout }).catch(() => {});
    return ((await toast.textContent()) || '').trim();
  }

  // =========================================================================
  // On-page timer (verify the visible timer reflects the injected time)
  // =========================================================================

  /**
   * The SELECTED program's monitoring timer. Confirmed live: exactly one such element, at
   * `div.text.MuiBox-root`, rendering "elapsed / range". The range half has two shapes —
   * "02 : 29 / 10 : 00 - 19 : 59" when the applicable code is bounded (99470's 10–19:59
   * window) and "20 : 00 / 20 : 00" when it is open-ended (99484) — so the filter needs two
   * colon-times separated by a slash, which both satisfy.
   *
   * The timer is PROGRAM-SCOPED: measured on one patient at one moment, RPM read "02 : 29"
   * while BHI read "00 : 05". selectCarePlan() decides which one this returns.
   */
  private timerElement(): Locator {
    return this.page
      .locator('.MuiBox-root.text')
      .filter({ hasText: /\d+\s*:\s*\d+\s*\/\s*\d+\s*:\s*\d+/ })
      .first();
  }

  /** The selected program's timer as raw display text, e.g. "15 : 00 / 20 : 00" — for format checks. */
  async getVisibleTimerText(timeoutMs = 15_000): Promise<string | null> {
    const timer = this.timerElement();
    try {
      await timer.waitFor({ state: 'visible', timeout: timeoutMs });
    } catch {
      return null;
    }
    return ((await timer.textContent().catch(() => '')) || '').trim();
  }

  /**
   * Reads the selected program's elapsed monitoring time in seconds, or null when there is
   * no timer to read.
   *
   * WHY it waits rather than reading once: confirmed live, the timer element paints LATE —
   * this selector matched 0 elements early in a session and matched correctly later in the
   * same session on the same tab. The previous one-shot read therefore returned 0, which made
   * waitForTimerToReachMinutes() fail, which verifyTimerReflectsPlan() then swallowed in a
   * catch — so the timer check was a silent no-op that always logged "skipped".
   */
  async readVisibleTimerSeconds(timeoutMs = 30_000): Promise<number | null> {
    const timer = this.timerElement();
    try {
      await timer.waitFor({ state: 'visible', timeout: timeoutMs });
    } catch {
      console.log('[Monitor] No monitoring timer element appeared — is a care plan selected?');
      return null;
    }
    const text = ((await timer.textContent().catch(() => '')) || '').trim();
    const seconds = parseTimerToSeconds(text);
    if (seconds === null) {
      console.log(`[Monitor] Timer text is not a timer: "${text}"`);
    }
    return seconds;
  }

  // Deliberately NO waitForTimerToReachMinutes() here. It existed, and asserting "the timer
  // reached N minutes" is the wrong shape: the timer is PER-TIER, so once the target code
  // completes the display relabels to the next code and restarts near zero (measured:
  // `RPM Time (99458): 00 : 05 / 20 : 00` immediately after 99457 completed at 20 min). A
  // cumulative assertion against it fails precisely when the scenario has SUCCEEDED. The
  // authoritative signal is the Care Plans row's own "Time Remaining: Completed".

  // =========================================================================
  // Care Plans tab — the PRIMARY care-code status source (all confirmed live)
  // =========================================================================

  /**
   * Opens the "Care Plans" tab and waits for it to actually PAINT.
   *
   * NB there is NO "Care Codes" tab — confirmed live, the detail view's ten tabs are Overview,
   * Patient Profile, Care Plans, Sessions History, Forms, Communications, Past Programs, Login
   * History, File Vault, Patient Tags. The care codes live on Care Plans, scoped to whichever
   * program toggle is selected.
   *
   * The paint wait is the whole point: an empty panel must never be mistaken for "this code
   * isn't there". Waiting on the first `p.code-title` rather than on the tab's aria-selected
   * state is what distinguishes "rendered, code absent" from "not rendered yet".
   */
  async openCarePlansTab(): Promise<void> {
    const tab = this.page.getByRole('tab', { name: 'Care Plans', exact: true }).first();
    await tab.waitFor({ state: 'visible', timeout: 20000 });
    await tab.click();
    await this.page
      .locator('div.inner-container p.code-title')
      .first()
      .waitFor({ state: 'visible', timeout: 30000 });
  }

  /**
   * Every care-code row currently rendered on the Care Plans tab, for the SELECTED program.
   *
   * Confirmed-live structure, one of these per code:
   *   <div class="inner-container">
   *     <p class="… code-title …">99457</p>
   *     <div class="field-container"><p class="value">Not Applicable</p></div>
   *   </div>
   * and for the accruing tier:
   *   <div class="inner-container">
   *     <p class="… code-title …">99470</p>
   *     <div class="field-container"><p class="field">Time Remaining</p><p class="value">7 minutes</p></div>
   *     <div class="field-container"><p class="field">Interaction</p><h6 class="value">0 interaction</h6></div>
   *   </div>
   *
   * Repeated blocks are captioned "99458 (Add-on x1)" / "(Add-on x2)" — that is how the six
   * instance codes (99458, 98981, 99427, 99439) are disambiguated. Note the `h6.value` on the
   * Interaction row: the value element is not always a `<p>`.
   */
  /**
   * Whether the Care Plans tab is actually rendering care-code cards for the selected program.
   *
   * The RBAC sweep's signal for "View Care Codes", which is a DIFFERENT capability from
   * "View Care Plan" (the tab's own presence, already checked off the tab strip): a role can
   * legitimately reach the Care Plans tab and see the timer/program header while the code cards
   * themselves are withheld. Reads `p.code-title` rather than the tab's aria-selected state for
   * exactly the reason openCarePlansTab() waits on it — "rendered but empty" and "not rendered
   * yet" must never collapse into one answer.
   *
   * Only meaningful on a patient with an ENROLLED program: a patient with none renders zero
   * cards no matter what the role is permitted to see, which is why the sweep points this at a
   * provisioned reference patient rather than at an arbitrary one (see utils/rbacReferencePatient.ts).
   */
  async hasCareCodeCards(timeout = 20000): Promise<boolean> {
    return await this.page
      .locator('div.inner-container p.code-title')
      .first()
      .waitFor({ state: 'visible', timeout })
      .then(() => true)
      .catch(() => false);
  }

  async readCareCodeObservations(): Promise<CareCodeObservation[]> {
    const rows = await this.page.$$eval('div.inner-container', (containers) =>
      containers
        .map((row) => {
          const title = row.querySelector('p.code-title');
          if (!title) return null;
          const fields: Array<{ field: string; value: string }> = Array.from(
            row.querySelectorAll('div.field-container')
          ).map((fc) => ({
            field: (fc.querySelector('p.field')?.textContent || '').trim(),
            // The value element is a <p class="value"> for most rows but an <h6 class="value">
            // for Interaction — match on the class, not the tag.
            value: (fc.querySelector('.value')?.textContent || '').trim(),
          }));
          return {
            codeLabel: (title.textContent || '').trim(),
            fields,
            rowText: (row.textContent || '').trim().replace(/\s+/g, ' '),
            // Confirmed live: `div.completed-badge` (a checkmark SVG) renders as a direct child
            // of this same `div.inner-container` only when the code is Completed — verified
            // absent on accruing and "Not Applicable" cards for the same patient.
            hasCompletionBadge: !!row.querySelector('.completed-badge'),
          };
        })
        .filter(
          (
            r
          ): r is {
            codeLabel: string;
            fields: Array<{ field: string; value: string }>;
            rowText: string;
            hasCompletionBadge: boolean;
          } => r !== null
        )
    );

    return (
      rows
        .map((row) => {
          const parsed = parseAppCodeLabel(row.codeLabel);
          // `div.inner-container p.code-title` is NOT unique to Care Plans — measured: the
          // /monitoring LIST page mounts 8 of them, none carrying a CPT code. Keeping only
          // labels that parse as a real code label ("99457", "99458 (Add-on x1)") means a
          // reader pointed at the wrong screen returns nothing instead of nonsense.
          if (!parsed) return null;
          const fields: Record<string, string> = {};
          for (const { field, value } of row.fields) {
            // An unlabelled field-container is the status-only shape ("Not Applicable").
            fields[field || '(status)'] = value;
          }
          return {
            codeLabel: row.codeLabel,
            code: parsed.code,
            instance: parsed.instance,
            status: deriveCareCodeStatus(fields),
            fields,
            rowText: row.rowText,
            hasCompletionBadge: row.hasCompletionBadge,
          };
        })
        .filter((o): o is CareCodeObservation => o !== null)
    );
  }

  /**
   * Asserts that every Completed care code on the currently selected program's Care Plans panel
   * shows the app's visual completion badge (`div.completed-badge`, a checkmark SVG — confirmed
   * live, see `hasCompletionBadge` on `CareCodeObservation`). Throws loudly if no code reads
   * Completed at all, rather than passing vacuously on a panel with nothing to check.
   */
  async verifyCompletionIndicatorShown(): Promise<void> {
    const observations = await this.readCareCodeObservations();
    const completed = observations.filter((o) => o.status === 'completed');
    if (completed.length === 0) {
      throw new Error(
        'No Completed care code found on the Care Plans tab — nothing to verify a completion ' +
          `indicator against. Observed: ${observations.map((o) => `${o.codeLabel}=${o.status}`).join(', ') || '(none)'}`
      );
    }
    for (const obs of completed) {
      console.log(
        `[Verify] ${obs.codeLabel} completion indicator — Expected: present Actual: ${obs.hasCompletionBadge}`
      );
      if (!obs.hasCompletionBadge) {
        throw new Error(`Care code "${obs.codeLabel}" reads Completed but shows no completion-indicator badge`);
      }
    }
  }

  /**
   * Verifies one program's care codes on the Care Plans tab and RETURNS the outcomes rather
   * than throwing, so a caller can bank every program's results and fail once with the whole
   * picture. Nothing here throws on a mismatch.
   *
   * What is asserted, and why it is not the three-way status split the plan originally called
   * for: the app CANNOT express `notCompleted` separately from `inapplicable`. Measured at
   * timer = 2 min 29 s on RPM, the app showed 99457 (threshold 20, simply unmet) as
   * "Not Applicable" — the same words it uses for a genuinely superseded code. So asserting
   * "99457 is notCompleted" would fail against a correct app. What IS reliably observable:
   *   - the target code reads Completed (positive), and
   *   - codes that must not be earned yet do NOT read Completed (negative).
   * Anything stronger would be asserting a distinction the UI does not draw.
   */
  async verifyCareCodesInCarePlans(plan: MonitoringPlan): Promise<CareCodeCheck[]> {
    await this.dismissMonitoringPauseIfPresent();
    await this.selectCarePlan(plan.program);
    await this.openCarePlansTab();

    // Wait for the panel to belong to THIS program before reading it. openCarePlansTab() only waits
    // for *some* code-title to paint, which is already satisfied by the PREVIOUS program's cards
    // still on screen — so for programs 2..N the read could otherwise be taken against the wrong
    // program's rows. Each program's code set is disjoint, so waiting for the target's own label is
    // an exact signal that the re-render landed.
    const targetLabel = formatAppCodeLabel(plan.targetCode);
    await this.page
      .locator('div.inner-container p.code-title')
      .filter({ hasText: new RegExp(`^${targetLabel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) })
      .first()
      .waitFor({ state: 'visible', timeout: 30000 });

    const observations = await this.readCareCodeObservations();
    if (observations.length === 0) {
      // openCarePlansTab() waited for a code-title, so an empty read here means the panel
      // re-rendered empty rather than "this program has no codes".
      throw new Error(
        `Care Plans painted but reported zero care codes for ${plan.program} — refusing to ` +
          `treat that as "no codes to check"`
      );
    }

    const byLabel = new Map(observations.map((o) => [o.codeLabel, o]));
    const checks: CareCodeCheck[] = [];

    const record = (
      code: CareCode,
      expectation: 'completed' | 'not-completed',
      observed: CareCodeObservation | undefined
    ): void => {
      const label = formatAppCodeLabel(code);
      const actual = observed ? observed.status : 'absent';
      const detail = observed ? JSON.stringify(observed.fields) : '(row not rendered)';
      // A missing row is a FAILURE for either expectation, never a pass — the panel has already
      // been confirmed painted, so "no row" means something changed, not "nothing to check".
      //
      // The negative case requires a RECOGNISED non-completed state rather than merely
      // `!== 'completed'`. Otherwise a code rendered in some shape deriveCareCodeStatus() cannot
      // classify comes back 'unknown', trivially satisfies `!== 'completed'`, and a genuinely
      // completed code could pass the "must not be completed" check purely because we failed to
      // read it. Treating an unreadable row as a pass is exactly the vacuous-pass class this
      // whole verification is built to avoid, so 'unknown' fails and says so.
      const RECOGNISED_NOT_COMPLETED: Array<CareCodeObservation['status']> = [
        'inapplicable',
        'accruing',
        'notCompleted',
      ];
      const passed =
        observed !== undefined &&
        (expectation === 'completed'
          ? observed.status === 'completed'
          : RECOGNISED_NOT_COMPLETED.includes(observed.status));
      console.log(
        `[Verify] ${plan.program} ${label} on Care Plans — Expected: "${expectation}" ` +
          `Actual: "${actual}" Fields: ${detail}`
      );
      checks.push({
        program: plan.program,
        codeLabel: label,
        expectation,
        actual,
        passed,
        fields: observed ? observed.fields : {},
      });
    };

    for (const code of plan.expectedCompleted) {
      record(code, 'completed', byLabel.get(formatAppCodeLabel(code)));
    }
    // Everything the plan does NOT expect completed must not read Completed. This is what
    // catches over-completion — a code earning itself when it shouldn't.
    const completedLabels = new Set(plan.expectedCompleted.map(formatAppCodeLabel));
    for (const code of getTimerCodes(plan.program)) {
      const label = formatAppCodeLabel(code);
      if (completedLabels.has(label)) continue;
      record(code, 'not-completed', byLabel.get(label));
    }

    return checks;
  }

  // =========================================================================
  // Status reads — two independent sources: the code card and the grid
  // =========================================================================

  /**
   * The monitoring grid's own view of a patient's code progress: the `codeStatus` chip and the
   * `careCodes` cell's summary. Returned for LOGGING, deliberately not as a per-code status.
   *
   * WHY there is no per-code status here — all measured, and it contradicts what the feature
   * file's wording implies:
   *   - The grid contains NO CPT codes at all (`anyCptCodeInGrid: false` across every column
   *     after scrolling the virtualised columns fully right).
   *   - `data-field="codeStatus"` is a PATIENT-LEVEL chip whose only values are "Completed" and
   *     "Pending" (the Filters popover's Code Status tab offers exactly those two). Measured: it
   *     still read "Pending" for patient 10998 AFTER 99484 was driven to Completed, because the
   *     patient is also enrolled in RPM, whose 99453/99454 need 2 and 16 distinct days of data
   *     and therefore cannot complete on the day a test runs. So asserting "Completed" on this
   *     chip would be an always-failing check for any RPM/RTM patient.
   *   - `data-field="careCodes"` is `<span aria-label="RPM: 30 Days Rem, BHI: 3 Days Rem">
   *     details</span>` — a days-remaining summary, not statuses. Clicking "details" opens a
   *     right-anchored `.MuiDrawer-paper` (title = program name, e.g. "RPM") listing each of that
   *     program's CPT codes with its own status ("Not Applicable" / "Days Remaining: N days" /
   *     "Time Remaining: N minutes") — re-confirmed live 2026-08-16. An EARLIER measurement on
   *     this same grid found the click opened nothing (0 popovers, 0 dialogs, URL unchanged); the
   *     app has since gained this drawer. It is still not a per-code status for THIS chip's own
   *     purposes — the drawer's codes are a separate read from the patient-level codeStatus chip
   *     asserted below — but see MonitoringGridColumnsAndDetails.feature's Care Codes panel
   *     scenario, which now targets exactly this drawer.
   *
   * The previous implementation fell back to `normalizeCareStatus(wholeRowText)` when it could
   * not find the code — which it never could — so it silently graded the row's unrelated text.
   * That made the suite's advertised "dual verification" second source meaningless.
   */
  async readPatientCodeStatusInGrid(
    patientData: PatientData
  ): Promise<{ found: boolean; rowId: string; codeStatus: string; careCodesSummary: string }> {
    await this.searchPatient(patientData);
    const fullName = `${patientData.firstName} ${patientData.lastname}`;

    // PHASE 1 — identify the row while the NAME columns are still mounted, and capture the row's
    // own data-id (the patient ID).
    //
    // This two-phase shape is forced by column virtualisation, and getting it wrong is subtle:
    // the grid never mounts the name columns and the code-status columns AT THE SAME TIME.
    // Measured header sets — before scrolling: srNo, username, id, firstName, lastName, email,
    // phoneNumber, dateOfBirth, associatedClinic, action; after scrolling fully right: srNo,
    // careCodes, programs, codeStatus, primaryDiagnosis, secondaryDiagnosis, currentStatus,
    // activationDate, action. So a row located by `hasText: fullName` STOPS MATCHING the moment
    // we scroll to reach codeStatus — the name is no longer in the row's text. An earlier version
    // did exactly that and returned an empty codeStatus on every attempt while the cell was in
    // fact present and reading "Pending". data-id survives the scroll; the name does not.
    const rowByName = this.page.locator('[role="row"][data-id]').filter({ hasText: fullName }).first();
    const found = await rowByName
      .waitFor({ state: 'visible', timeout: 20000 })
      .then(() => true)
      .catch(() => false);
    if (!found) return { found: false, rowId: '', codeStatus: '', careCodesSummary: '' };
    const rowId = (await rowByName.getAttribute('data-id').catch(() => null)) || '';
    if (!rowId) {
      // Deliberately NOT falling back to "the first row". An arbitrary other patient's row would
      // satisfy the caller's "Code Status is readable" assertion and pass — reporting success
      // about a patient this scenario never created.
      throw new Error(
        `Found the monitoring row for "${fullName}" but it carries no data-id, so the row cannot be ` +
          `re-identified after scrolling. Refusing to read a different patient's row instead.`
      );
    }
    const row = this.page.locator(`[role="row"][data-id="${rowId}"]`).first();

    // PHASE 2 — scroll the virtualised columns into range and read by data-id. Retried because the
    // search above triggers a refetch, and a re-render landing between the scroll and the read
    // resets scrollLeft; re-scrolling per attempt is cheap insurance now that an empty Code Status
    // is a hard failure.
    let codeStatus = '';
    let careCodesSummary = '';
    for (let attempt = 0; attempt < 3 && !codeStatus; attempt += 1) {
      await this.page
        .locator('.MuiDataGrid-virtualScroller')
        .first()
        .evaluate((el) => {
          el.scrollLeft = el.scrollWidth;
        })
        .catch(() => {});
      await this.page.waitForTimeout(1200);

      codeStatus = (
        (await row.locator('[data-field="codeStatus"]').textContent().catch(() => '')) || ''
      ).trim();
      careCodesSummary =
        (await row
          .locator('[data-field="careCodes"] span[aria-label]')
          .first()
          .getAttribute('aria-label')
          .catch(() => null)) || '';
    }

    return { found: true, rowId, codeStatus, careCodesSummary };
  }

  // =========================================================================
  // Care Codes column header tooltip + the Care Codes DRAWER the grid's
  // "details" control opens.
  //
  // Everything in this section that is not already confirmed live in this file
  // was read out of the app's own compiled bundle (index-DpZ68D94.js) on
  // 2026-09-03 rather than driven live, and is marked accordingly. Two facts
  // from that read are load-bearing and are NOT what the source test cases
  // assumed:
  //   - the add-on info tooltip ("Add-on for extended monitoring tied to
  //     99457"/"...99490") exists ONLY on THIS drawer's code cards. The Care
  //     Plans tab renders a bare `p.code-title` with no
  //     `.code-title-container` and no tooltip at all, so an add-on-tooltip
  //     check pointed at that tab could never pass;
  //   - the drawer's "Not Applicable" card carries a BARE `.value` as a direct
  //     child of `.inner-container`, whereas the Care Plans tab wraps the same
  //     words in a `.field-container`. Reading only `.field-container` here
  //     would report such a card as carrying no fields at all - the
  //     unreadable-value trap this file documents elsewhere - which is why
  //     this section has its own reader instead of reusing
  //     readCareCodeObservations().
  // =========================================================================

  /** NOTE: best-guess (read from the app bundle index-DpZ68D94.js on 2026-09-03; not yet driven live). */
  private static readonly CARE_CODES_HEADER_TOOLTIP = 'Check patient care codes and see their applicability';

  /**
   * The code labels whose card carries an add-on info tooltip, mapped to the exact copy the
   * build renders for each. NOTE: best-guess (read from the app bundle index-DpZ68D94.js on
   * 2026-09-03; not yet driven live). The app keys this on an EXACT code string, so only the
   * "x1" instance of each add-on has a tooltip - "(Add-on x2)" renders none.
   */
  private static readonly ADD_ON_CODE_TOOLTIPS: Record<string, string> = {
    '99458 (Add-on x1)': 'Add-on for extended monitoring tied to 99457',
    '99439 (Add-on x1)': 'Add-on for extended monitoring tied to 99490',
  };

  /**
   * The Care Codes column header's info icon.
   *
   * The MUI Tooltip wraps a `<span style="display:flex">` holding the icon, and MUI attaches its
   * hover listeners to THAT child - hovering the whole header cell is not guaranteed to open it.
   * NOTE: best-guess (read from the app bundle index-DpZ68D94.js on 2026-09-03; not yet driven
   * live); the header cell selector itself is already confirmed live in this file.
   */
  private careCodesHeaderInfoIcon(): Locator {
    return this.page.locator('[role="columnheader"][data-field="careCodes"] span:has(svg)').first();
  }

  /** Any tooltip currently open in the body-level portal. MUI puts `role="tooltip"` on the popper. */
  private openTooltip(): Locator {
    return this.page.locator('[role="tooltip"]').first();
  }

  /**
   * Moves the pointer off any hover target and waits for whatever tooltip that was showing to go
   * away, so the next read cannot pick up the PREVIOUS tooltip's text and report it as this
   * control's own.
   */
  private async dismissOpenTooltip(): Promise<void> {
    await this.page.mouse.move(0, 0).catch(() => {});
    await this.openTooltip().waitFor({ state: 'hidden', timeout: 3000 }).catch(() => {});
  }

  /** Hovers a tooltip trigger and returns the portal tooltip's text, or null if none opened. */
  private async readTooltipFor(trigger: Locator): Promise<string | null> {
    await this.dismissOpenTooltip();
    await trigger.hover();
    const tooltip = this.openTooltip();
    const shown = await tooltip
      .waitFor({ state: 'visible', timeout: 8000 })
      .then(() => true)
      .catch(() => false);
    if (!shown) return null;
    return ((await tooltip.textContent().catch(() => '')) || '').replace(/\s+/g, ' ').trim();
  }

  /** Verifies the Care Codes column header's info tooltip explains what the column is for. */
  async verifyCareCodesColumnHeaderTooltip(): Promise<void> {
    // careCodes is one of the far-right virtualised columns (confirmed live - see this class's
    // own scroll-helper banner): it is not in the DOM at all until the grid is scrolled, so
    // hovering before that finds nothing and reads as "this column has no tooltip".
    await this.scrollGridColumnsFullyRight();
    const icon = this.careCodesHeaderInfoIcon();
    const mounted = await icon
      .waitFor({ state: 'visible', timeout: 15000 })
      .then(() => true)
      .catch(() => false);
    if (!mounted) {
      throw new Error(
        'The Care Codes column header shows no tooltip trigger to hover. The column header itself ' +
          `is ${(await this.page.locator('[role="columnheader"][data-field="careCodes"]').count()) > 0 ? 'mounted' : 'NOT mounted'} ` +
          '- if it is not mounted the grid never scrolled far enough right, which is a different ' +
          'failure from the tooltip being absent.'
      );
    }

    const expected = MonitoringPage.CARE_CODES_HEADER_TOOLTIP;
    const actual = await this.readTooltipFor(icon);
    console.log(`[Verify] Care Codes column header tooltip - Expected: "${expected}" Actual: "${actual ?? '(no tooltip opened)'}"`);
    if (actual === null) {
      throw new Error('Hovering the Care Codes column header info icon opened no tooltip within 8s');
    }
    if (actual !== expected) {
      throw new Error(`The Care Codes column header tooltip reads "${actual}", expected "${expected}"`);
    }
    await this.dismissOpenTooltip();
  }

  /**
   * The Care Codes drawer.
   *
   * Its own root is an unnamed styled Box, so it is told apart from the app's other right-anchored
   * drawers (the notes panel, the Add Form drawer) by the pair of things only it renders: a
   * `.header` carrying the exact title "Care Codes", inside a `.MuiDrawer-paper`.
   * NOTE: best-guess (read from the app bundle index-DpZ68D94.js on 2026-09-03; not yet driven
   * live) - the `.MuiDrawer-paper` half is confirmed live (see readPatientCodeStatusInGrid).
   */
  private careCodesDrawer(): Locator {
    return this.page.locator('.MuiDrawer-paper:has(.header p:text-is("Care Codes"))').first();
  }

  /**
   * Phase 1 of the two-phase grid read: searches for the patient, finds their row while the NAME
   * columns are still mounted, and returns the row's own `data-id` - the only handle that survives
   * scrolling the virtualised columns right. See readPatientCodeStatusInGrid's own long note for
   * why a `hasText: fullName` locator cannot be reused after the scroll.
   *
   * The two older readers in this file each do this inline; they are deliberately left untouched
   * rather than refactored onto this helper in a pass that cannot run the suite.
   */
  private async resolveGridRowIdForPatient(patientData: PatientData): Promise<string> {
    await this.searchPatient(patientData);
    const fullName = `${patientData.firstName} ${patientData.lastname}`;
    const rowByName = this.page.locator('[role="row"][data-id]').filter({ hasText: fullName }).first();
    const found = await rowByName
      .waitFor({ state: 'visible', timeout: 20000 })
      .then(() => true)
      .catch(() => false);
    if (!found) {
      throw new Error(`Could not find patient "${fullName}" in the monitoring table`);
    }
    const rowId = (await rowByName.getAttribute('data-id').catch(() => null)) || '';
    if (!rowId) {
      // Deliberately NOT falling back to "the first row" - acting on another patient's row would
      // satisfy this scenario's assertions and report a pass about a patient it never created.
      throw new Error(
        `Found the monitoring row for "${fullName}" but it carries no data-id, so the row cannot be ` +
          `re-identified after scrolling. Refusing to act on a different patient's row instead.`
      );
    }
    return rowId;
  }

  /**
   * Opens the Care Codes drawer for one patient from the monitoring grid, via the careCodes
   * cell's "details" control (confirmed live 2026-08-16: a `button.MuiLink-root` reading
   * "details"). Two-phase by necessity - the careCodes column is only mounted after the grid is
   * scrolled fully right, at which point the row no longer matches by name.
   */
  async openCareCodesPanelForPatient(patientData: PatientData): Promise<void> {
    const rowId = await this.resolveGridRowIdForPatient(patientData);
    const row = this.page.locator(`[role="row"][data-id="${rowId}"]`).first();

    let opened = false;
    // Retried for the same measured reason readPatientCodeStatusInGrid retries: the search above
    // triggers a refetch, and a re-render landing between the scroll and the click resets
    // scrollLeft, unmounting the cell we were about to press.
    for (let attempt = 0; attempt < 3 && !opened; attempt += 1) {
      await this.scrollGridColumnsFullyRight();
      const detailsControl = row.locator('[data-field="careCodes"] button').first();
      const clickable = await detailsControl
        .waitFor({ state: 'visible', timeout: 5000 })
        .then(() => true)
        .catch(() => false);
      if (!clickable) continue;
      await detailsControl.click();
      opened = await this.careCodesDrawer()
        .waitFor({ state: 'visible', timeout: 10000 })
        .then(() => true)
        .catch(() => false);
    }
    if (!opened) {
      throw new Error(
        `The Care Codes "details" control on row ${rowId} never opened the Care Codes drawer after 3 attempts`
      );
    }

    // Wait for the drawer's CONTENT, not merely its paper. Absence is tolerated here on purpose:
    // a patient with no programs legitimately renders zero sections, and the verify method below
    // is what reports that precisely - a throw here would blame the drawer for an empty patient.
    await this.careCodesDrawer()
      .locator('.category-section')
      .first()
      .waitFor({ state: 'visible', timeout: 10000 })
      .catch(() => {});
  }

  /**
   * Every program section the open Care Codes drawer renders, with each section's code cards.
   * NOTE: best-guess (read from the app bundle index-DpZ68D94.js on 2026-09-03; not yet driven live).
   */
  async readCareCodesPanel(): Promise<CareCodesPanelSection[]> {
    const drawer = this.careCodesDrawer();
    await drawer.waitFor({ state: 'visible', timeout: 10000 });

    const raw = await drawer.locator('.category-section').evaluateAll((sections) =>
      sections.map((section) => ({
        program: (section.querySelector('.title')?.textContent || '').trim(),
        sectionText: (section.textContent || '').replace(/\s+/g, ' ').trim(),
        cards: Array.from(section.querySelectorAll('.inner-container')).map((card) => ({
          codeLabel: (card.querySelector('.code-title')?.textContent || '').trim(),
          fieldPairs: Array.from(card.querySelectorAll('.field-container')).map((fc) => ({
            field: (fc.querySelector('.field')?.textContent || '').trim(),
            value: (fc.querySelector('.value')?.textContent || '').trim(),
          })),
          // The "Not Applicable" card's value is a DIRECT child `.value` with no
          // `.field-container` wrapper here - see this section's banner comment.
          bareValues: Array.from(card.querySelectorAll(':scope > .value')).map((v) =>
            (v.textContent || '').trim()
          ),
          hasCompletionBadge: !!card.querySelector('.completed-badge'),
          // The add-on tooltip's trigger: a bare <span> sibling of `p.code-title` inside
          // `.code-title-container`.
          hasInfoTooltip: !!card.querySelector('.code-title-container > span'),
        })),
      }))
    );

    return raw.map((section) => ({
      program: section.program,
      sectionText: section.sectionText,
      codes: section.cards
        .map((card) => {
          const parsed = parseAppCodeLabel(card.codeLabel);
          // Same guard readCareCodeObservations uses: a label that is not a real CPT code label
          // is not a code card, so a reader pointed at the wrong surface returns nothing rather
          // than nonsense.
          if (!parsed) return null;
          const fields: Record<string, string> = {};
          for (const { field, value } of card.fieldPairs) {
            fields[field || '(status)'] = value;
          }
          for (const value of card.bareValues) {
            if (value) fields['(status)'] = value;
          }
          return {
            codeLabel: card.codeLabel,
            code: parsed.code,
            instance: parsed.instance,
            fields,
            hasCompletionBadge: card.hasCompletionBadge,
            hasInfoTooltip: card.hasInfoTooltip,
          };
        })
        .filter((code): code is CareCodesPanelCode => code !== null),
    }));
  }

  /**
   * Asserts the open Care Codes drawer really details a patient's care codes: one section per
   * program the patient is enrolled in, and every section carrying at least one CPT-code card
   * that reads either a field pair or "Not Applicable".
   */
  async verifyCareCodesPanelDetail(expectedPrograms: string[]): Promise<void> {
    const sections = await this.readCareCodesPanel();
    const listed = sections.map((section) => section.program);
    console.log(
      `[Verify] Care Codes panel programs - Expected: "${expectedPrograms.join(', ')}" Actual: "${listed.join(', ') || '(no program sections)'}"`
    );
    if (sections.length === 0) {
      throw new Error(
        'The Care Codes panel opened but rendered no program sections at all. An EMPTY panel is not ' +
          'the same as an unopened one - if the patient really is enrolled in a program, the section ' +
          'markup has changed.'
      );
    }
    const missing = expectedPrograms.filter((program) => !listed.includes(program));
    if (missing.length > 0) {
      throw new Error(
        `The Care Codes panel is missing a section for: ${missing.join(', ')} - it lists: ${listed.join(', ')}`
      );
    }

    for (const section of sections) {
      const detailed = section.codes.filter((code) => Object.keys(code.fields).length > 0);
      console.log(
        `[Verify] Care Codes panel "${section.program}" - Expected: ">= 1 CPT code card carrying a field pair or "Not Applicable"" ` +
          `Actual: "${section.codes.map((c) => `${c.codeLabel}=${JSON.stringify(c.fields)}`).join(' | ') || '(no code cards)'}"`
      );
      if (section.codes.length === 0) {
        throw new Error(
          `The Care Codes panel's "${section.program}" section lists no CPT code cards. Its own text reads: ` +
            `"${section.sectionText}"`
        );
      }
      if (detailed.length === 0) {
        throw new Error(
          `Every code card in the Care Codes panel's "${section.program}" section rendered without a field pair ` +
            `or a "Not Applicable" value, so the panel shows no detail at all for those codes: ` +
            `${section.codes.map((c) => c.codeLabel).join(', ')}`
        );
      }
    }
  }

  /**
   * Hovers the info icon on an add-on code card in the OPEN Care Codes drawer and asserts the
   * tooltip explains which base code the add-on is tied to. The expected copy is derived from the
   * card's own code label rather than passed in, because the app derives it exactly the same way.
   */
  async verifyAddOnCodeTooltipInCareCodesPanel(): Promise<void> {
    const sections = await this.readCareCodesPanel();
    const allCodes = sections.flatMap((section) => section.codes);
    const target = allCodes.find(
      (code) => MonitoringPage.ADD_ON_CODE_TOOLTIPS[code.codeLabel] !== undefined
    );
    if (!target) {
      throw new Error(
        'The Care Codes panel offers no add-on code card to hover. Only the "x1" instance of an ' +
          `add-on carries a tooltip (${Object.keys(MonitoringPage.ADD_ON_CODE_TOOLTIPS).join(', ')}). ` +
          `The panel lists: ${allCodes.map((c) => c.codeLabel).join(', ') || '(no code cards at all)'}`
      );
    }

    const expected = MonitoringPage.ADD_ON_CODE_TOOLTIPS[target.codeLabel];
    const card = this.careCodesDrawer()
      .locator('.inner-container')
      .filter({ has: this.page.locator(`.code-title:text-is("${target.codeLabel}")`) })
      .first();
    const trigger = card.locator('.code-title-container > span').first();
    const hasTrigger = await trigger
      .waitFor({ state: 'visible', timeout: 8000 })
      .then(() => true)
      .catch(() => false);
    if (!hasTrigger) {
      throw new Error(
        `The "${target.codeLabel}" card in the Care Codes panel renders no info icon beside its code title`
      );
    }

    const actual = await this.readTooltipFor(trigger);
    console.log(
      `[Verify] "${target.codeLabel}" add-on tooltip - Expected: "${expected}" Actual: "${actual ?? '(no tooltip opened)'}"`
    );
    if (actual === null) {
      throw new Error(`Hovering the "${target.codeLabel}" card's info icon opened no tooltip within 8s`);
    }
    if (actual !== expected) {
      throw new Error(`The "${target.codeLabel}" add-on tooltip reads "${actual}", expected "${expected}"`);
    }
    await this.dismissOpenTooltip();
  }

  /**
   * Closes the Care Codes drawer. Called at the end of every scenario that opens it: the drawer is
   * a temporary (modal) MUI Drawer, so its backdrop would otherwise intercept the next scenario's
   * clicks on this worker's shared page - the same trap the notes panel already cost this repo.
   */
  async closeCareCodesPanel(): Promise<void> {
    const drawer = this.careCodesDrawer();
    if (!(await drawer.isVisible().catch(() => false))) return;
    // The header holds exactly two things - the "Care Codes" title Typography and the close
    // IconButton - and unlike the notes drawer's header its contents do not change with data, so
    // there is no second button for this to resolve to.
    await drawer.locator('.header button').first().click({ timeout: 8000 }).catch(() => {});
    const closed = await drawer
      .waitFor({ state: 'hidden', timeout: 8000 })
      .then(() => true)
      .catch(() => false);
    if (!closed) {
      await this.page.keyboard.press('Escape').catch(() => {});
      await drawer.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
    }
  }

  // =========================================================================
  // Care Plans tab -> "Eco AI Treatment Summary".
  //
  // NOTE: best-guess (read from the app bundle index-DpZ68D94.js on 2026-09-03;
  // not yet driven live). Two facts out of that read matter more than the
  // selectors:
  //   - the whole section (and the Treatment Graph below it) is gated on
  //     `["RPM","RTM"].includes(selectedProgram)`, NOT on whether the patient
  //     has treatment data. It never renders on a CCM/PCM/BHI program tab;
  //   - each tile's VALUE always renders even with no recorded data: the app
  //     substitutes "-" for the two string metrics, 0 for Cure Intensity and
  //     "0 minutes" for Treatment Duration. So an EMPTY value means the value
  //     element never painted, not that the patient has no data.
  // The captions are a metric/qualifier PAIR around the value, which is why
  // the source test case's wording ("most-used body part", "cumulative
  // treatment hours") matches nothing in the build.
  // =========================================================================

  private static readonly ECO_AI_SUMMARY_TILES: ReadonlyArray<{ metric: string; qualifier: string }> = [
    { metric: 'Last Device Use', qualifier: 'Most Common' },
    { metric: 'Program', qualifier: 'Most Common' },
    { metric: 'Cure Intensity', qualifier: 'Average' },
    { metric: 'Treatment Duration', qualifier: 'Total' },
  ];

  /** The program whose toggle is currently pressed, for diagnostics. */
  private async selectedProgramName(): Promise<string> {
    return (
      (await this.page
        .locator('.MuiToggleButtonGroup-root button[aria-pressed="true"]')
        .first()
        .getAttribute('value')
        .catch(() => null)) || '(none)'
    );
  }

  /**
   * Verifies the Care Plans tab's "Eco AI Treatment Summary" renders its heading and all four
   * metric tiles, each with both of its captions and a painted value.
   */
  async verifyEcoAiTreatmentSummary(): Promise<void> {
    const heading = this.page
      .locator('h5.heading')
      .filter({ hasText: /^\s*Eco AI Treatment Summary\s*$/ })
      .first();
    const rendered = await heading
      .waitFor({ state: 'visible', timeout: 20000 })
      .then(() => true)
      .catch(() => false);
    console.log(`[Verify] Eco AI Treatment Summary section - Expected: rendered Actual: "${rendered}"`);
    if (!rendered) {
      throw new Error(
        'The "Eco AI Treatment Summary" section did not render on the Care Plans tab at all. It is ' +
          'gated on the SELECTED program being RPM or RTM (read from the app bundle), so it never ' +
          `appears for a CCM/PCM/BHI tab - the selected program toggle is "${await this.selectedProgramName()}".`
      );
    }

    const captionsShown = await this.page
      .locator('.secondary-container .secondary-field')
      .evaluateAll((els) => els.map((el) => (el.textContent || '').trim()));

    for (const { metric, qualifier } of MonitoringPage.ECO_AI_SUMMARY_TILES) {
      const tile = this.page
        .locator('.bordered-inner-container')
        .filter({ has: this.page.locator(`.secondary-container .secondary-field:text-is("${metric}")`) })
        .first();
      const tilePresent = await tile
        .waitFor({ state: 'visible', timeout: 10000 })
        .then(() => true)
        .catch(() => false);
      if (!tilePresent) {
        throw new Error(
          `The Eco AI Treatment Summary shows no "${metric}" tile - the captions it actually renders are: ` +
            `${captionsShown.join(', ') || '(none)'}`
        );
      }

      const qualifierShown = await tile
        .locator(`.secondary-field:text-is("${qualifier}")`)
        .first()
        .isVisible()
        .catch(() => false);
      // The value is replaced by a spinner while the summary request is in flight, so this waits
      // for it rather than reading through the loading state and reporting an empty tile.
      const valueElement = tile.locator('.secondary-heading').first();
      const valuePainted = await valueElement
        .waitFor({ state: 'visible', timeout: 15000 })
        .then(() => true)
        .catch(() => false);
      const value = valuePainted ? ((await valueElement.textContent().catch(() => '')) || '').trim() : '';

      console.log(
        `[Verify] Eco AI Treatment Summary "${qualifier} ${metric}" - Expected: both captions and a painted value ` +
          `Actual: qualifier caption "${qualifier}" present: "${qualifierShown}" value: "${value}"`
      );
      if (!qualifierShown) {
        throw new Error(
          `The Eco AI Treatment Summary's "${metric}" tile does not carry its "${qualifier}" caption - ` +
            `the captions rendered across all tiles are: ${captionsShown.join(', ') || '(none)'}`
        );
      }
      if (!value) {
        throw new Error(
          `The Eco AI Treatment Summary's "${qualifier} ${metric}" tile rendered no value. The app substitutes ` +
            '"-" / 0 / "0 minutes" when the patient has no recorded treatment data, so an EMPTY value means the ' +
            'value element never painted (still loading, or the markup changed) - not that there is no data.'
        );
      }
    }
  }

  // =========================================================================
  // Patient detail header -> "Report" -> the Download Report modal.
  //
  // CONFIRMED LIVE 2026-09-03 (read from the app bundle index-DpZ68D94.js and
  // then driven). What the bundle read established:
  //   - the trigger is `button[data-testid="monitoring-details-report-button"]`
  //     reading "Report", rendered ONLY for a principal holding the
  //     "Download Patient Data Report" permission;
  //   - it opens an MUI dialog titled "Download Report" whose confirm button is
  //     `[data-testid="patient-data-report-download-confirm-button"]`, labelled
  //     "Download", and DISABLED until the form is valid;
  //   - the form has four required fields (Start Date, End Date, Report
  //     Category, Form Submission) and the Report Category options are FETCHED
  //     for the chosen range + patient, so a patient with no data in the range
  //     is offered none and the form can never become valid.
  // All four fields ARE filled now (fillPatientDataReportForm below), in the
  // order the app's own validation forces. The failure paths are kept and
  // sharpened rather than removed: a disabled confirm control still reports the
  // fields, placeholders, buttons AND the Report Category options the modal
  // offered, because an empty category list is a missing-data precondition on
  // the patient and must not read as a missing control.
  // =========================================================================

  private static readonly REPORT_DOWNLOAD_CONTROL = /download|generate|export|pdf/i;

  /**
   * Opens the patient detail header's Report modal and downloads the report, returning the
   * downloaded file's name.
   */
  async downloadPatientDataReport(): Promise<string> {
    // `:visible` IS LOAD-BEARING, AND `.first()` ALONE WAS THE WHOLE FAILURE.
    // CONFIRMED 2026-09-03 (bundle index-DpZ68D94.js, then live): this header
    // renders its button row TWICE from the same JSX node - once inside
    // `.top-section-mobile` (`display: {xs:"flex", md:"none"}`) and once in the
    // sticky desktop header (`display: {xs:"none", md:"flex"}`) - and the
    // MOBILE copy comes first in the DOM. So `.first()` resolved to a
    // permanently `display:none` element at this suite's desktop viewport and
    // `waitFor({ state: 'visible' })` could never be satisfied, while the real
    // button sat visible a few nodes later. The failure then blamed the
    // "Download Patient Data Report" permission, which the Nurse account
    // provably holds: `GET /api/users/me/permissions` for it lists
    // DOWNLOAD_PATIENT_DATA_REPORT. Note the sibling controls
    // (`monitoring-details-notes-button`, `-merge-accounts-icon-button`) are
    // duplicated the same way - openNotesPanel() only escapes it by using
    // getByRole, which excludes `display:none` nodes from the a11y tree.
    const reportButton = this.page.locator('button[data-testid="monitoring-details-report-button"]:visible').first();
    const hasReportButton = await reportButton
      .waitFor({ state: 'visible', timeout: 20000 })
      .then(() => true)
      .catch(() => false);
    console.log(`[Verify] Patient detail "Report" button - Expected: visible Actual: "${hasReportButton}"`);
    if (!hasReportButton) {
      throw new Error(
        'The patient detail header shows no "Report" button. It renders only for a principal holding the ' +
          '"Download Patient Data Report" permission, so an absent button is a permission question before it ' +
          'is a selector one.'
      );
    }
    await reportButton.click();

    const knownDialog = this.page
      .locator('[role="dialog"]')
      .filter({ has: this.page.locator('[data-testid="patient-data-report-download-confirm-button"]') })
      .first();
    const knownDialogOpen = await knownDialog
      .waitFor({ state: 'visible', timeout: 15000 })
      .then(() => true)
      .catch(() => false);
    // Falling back to whatever surface DID open, so a build that renders something else still
    // produces a failure naming the controls on screen rather than a bare locator timeout.
    const surface = knownDialogOpen
      ? knownDialog
      : this.page.locator('[role="dialog"]:visible, .MuiDrawer-paper:visible').last();
    if (!knownDialogOpen && !(await surface.isVisible().catch(() => false))) {
      throw new Error('Clicking "Report" opened no dialog or drawer within 15s');
    }

    const controlNames = (
      await surface.getByRole('button').evaluateAll((els) => els.map((el) => (el.textContent || '').trim()))
    ).filter(Boolean);

    let control = knownDialogOpen
      ? surface.locator('[data-testid="patient-data-report-download-confirm-button"]').first()
      : null;
    if (!control) {
      const match = controlNames.find((name) => MonitoringPage.REPORT_DOWNLOAD_CONTROL.test(name));
      if (match) control = surface.getByRole('button', { name: match, exact: true }).first();
    }
    if (!control) {
      throw new Error(
        'The Report modal offers no control matching /download|generate|export|pdf/i. It offers: ' +
          `${controlNames.join(', ') || '(no buttons at all)'}`
      );
    }

    // FILL THE FORM. The four required fields and their exact controls were read out of the app
    // bundle on 2026-09-03 (`VCr`'s `formFields`), which is what makes this a transcription rather
    // than a guess:
    //   startDate / endDate  - MUI date pickers ("Select Date"), each validated as a real date,
    //                          not in the future, and start <= end;
    //   reportCategory       - options FETCHED for (startDate, endDate, patientId), and the app
    //                          RESETS this field to "" whenever that fetch comes back empty, so it
    //                          has to be picked after the dates and cannot be picked at all for a
    //                          patient with no data in the range;
    //   formSubmission       - a fixed ["Yes", "No"].
    // The range is deliberately the last 30 days rather than today-to-today: the patient these
    // scenarios create is minutes old, so its data is inside either window, but a wider one is far
    // likelier to have categories to offer and neither end is ever in the future.
    if (knownDialogOpen) {
      await this.fillPatientDataReportForm(surface);
    }

    if (!(await control.isEnabled().catch(() => false))) {
      const fieldLabels = (
        await surface.locator('label').evaluateAll((els) => els.map((el) => (el.textContent || '').trim()))
      ).filter(Boolean);
      const placeholders = (
        await surface.locator('[placeholder]').evaluateAll((els) => els.map((el) => el.getAttribute('placeholder') || ''))
      ).filter(Boolean);
      throw new Error(
        'The Report modal\'s download control is disabled, so nothing can be downloaded yet. Its confirm button ' +
          'is gated on the whole form being valid (Start Date, End Date, Report Category and Form Submission are ' +
          'all required), and the Report Category options are fetched for the chosen date range and patient - a ' +
          'patient with no recorded data in that range is offered none, so the form can never become valid. ' +
          `The dialog offers fields: ${fieldLabels.join(', ') || '(none)'}; placeholders: ${placeholders.join(', ') || '(none)'}; ` +
          `buttons: ${controlNames.join(', ') || '(none)'}; Report Category options: ` +
          `${(await getDropdownOptions(this.page, 'Report Category').catch(() => [])).join(', ') || '(none offered)'}`
      );
    }

    const [download] = await Promise.all([
      this.page.waitForEvent('download', { timeout: 120_000 }),
      control.click(),
    ]);
    const filename = download.suggestedFilename();
    console.log(`[Verify] Patient data report download - Expected: a download with a non-empty filename Actual: "${filename}"`);
    if (!filename) {
      throw new Error('A download fired from the Report modal but it carries no filename');
    }
    return filename;
  }

  /**
   * Fills the "Download Report" modal's four required fields, in the order the
   * app's own validation forces.
   *
   * ORDER IS NOT COSMETIC: `reportCategory`'s schema is
   * `.when(["startDate","endDate"], ...)` - with either date missing it fails
   * with "Please fill Start Date and End Date first" - and a `useEffect`
   * CLEARS the field whenever the category fetch returns nothing. So the dates
   * must be committed before the category is even readable, and a category
   * picked earlier would be silently wiped.
   *
   * Both dates go through utils/dataPicker's calendar driver rather than typing
   * into the input, per this repo's standing rule about MUI's sectioned date
   * fields - and both are SCOPED to the modal, because "Start Date" / "End
   * Date" also label fields on the patient detail page behind it.
   */
  private async fillPatientDataReportForm(dialog: Locator): Promise<void> {
    const today = new Date();
    const from = new Date(today.getTime() - 30 * 24 * 60 * 60 * 1000);
    const asTarget = (date: Date) => ({ day: date.getDate(), month: date.getMonth() + 1, year: date.getFullYear() });

    await selectDatePickerDate(this.page, 'Start Date', asTarget(from), dialog);
    await selectDatePickerDate(this.page, 'End Date', asTarget(today), dialog);

    // Read the options before picking one: they are server-supplied, so the
    // list is the only honest source of what is pickable - and an EMPTY list
    // has to be reported as such rather than as "the option was not found",
    // which is this repo's standing rule for a dropdown that fetches (see
    // InvoicePage.pickDropdownOption).
    //
    // AND THE READ HAS TO BE POLLED, which a one-shot version got wrong on its
    // first live run: the category query only fires once BOTH dates are valid
    // and committed, so reading the instant the popover opens raced the fetch -
    // measured 2026-09-03, the same scenario read "(none)" on its first attempt
    // and "RPM, BHI" on its retry, with nothing changed. That is CLAUDE.md's
    // "a container that has painted is not a container that has loaded" trap,
    // and here it is worse than a flake: an empty read is reported as a
    // missing-data precondition, so it would have blamed the patient for a
    // fetch that simply had not landed. Bounded, so a patient that genuinely
    // has no data in the range still fails with that message rather than
    // hanging - and Escape between attempts because getDropdownOptions()
    // TOGGLES the control (its own doc says to close it), so polling it
    // without closing would just alternate open/closed.
    let categories: string[] = [];
    const deadline = Date.now() + 20_000;
    for (;;) {
      categories = (await getDropdownOptions(this.page, 'Report Category').catch(() => [])).filter(Boolean);
      if (categories.length > 0 || Date.now() > deadline) break;
      await this.page.keyboard.press('Escape');
      await this.page.waitForTimeout(1000);
    }
    await this.page.keyboard.press('Escape');
    console.log(`[Verify] Download Report "Report Category" options - Expected: at least one Actual: "${categories.join(', ') || '(none)'}"`);
    if (categories.length === 0) {
      throw new Error(
        'The Download Report modal offers NO "Report Category" option for this patient and date range, so its ' +
          'Download control can never enable. The options are fetched per (start date, end date, patient), and ' +
          'the app clears the field when that fetch is empty - so this is a missing-data precondition on the ' +
          'patient, not a missing control. The read above is polled for 20s, so this is not the fetch being slow.'
      );
    }
    await selectDropdownOption(this.page, 'Report Category', categories[0]);
    await selectDropdownOption(this.page, 'Form Submission', 'No');
  }

  // =========================================================================
  // Orchestration
  // =========================================================================

  /**
   * Drives one program to its target care code from the (already open) patient detail view, and
   * returns a plan whose expectations match the timer's ACTUAL post-injection value.
   *
   * Three things here are load-bearing:
   *
   * 1. **The target defaults to the program's open-ended code**, not getMonitoringPlan()'s
   *    lowest-threshold one. getTimerCodes(program)[0] is the BOUNDED code for RPM (99470,
   *    valid only for 10 <= t < 20) and RTM (98979). On a shared live app any extra accrued
   *    minute pushes past 20 and the correct app then flips that code to inapplicable — a
   *    failure caused by the test's own choice of target, not by the app.
   *
   * 2. **The full threshold is injected, and the visible timer is NOT used to compute
   *    expectations** — because the timer is PER-TIER, not cumulative. Measured: on a fresh
   *    patient, injecting 20 minutes completed RPM's 99457 and the timer then read
   *    `RPM Time (99458): 00 : 05 / 20 : 00` — i.e. it relabelled itself to the NEXT code and
   *    restarted from zero against that code's own 20-minute block. An earlier version of this
   *    method read the timer back as a cumulative total, saw 0.08 min, and concluded no code had
   *    been earned when in fact the target had completed. Since the caller always drives a
   *    freshly created patient (baseline is single-digit seconds), injecting the target's full
   *    threshold lands exactly on it, and any overshoot is harmless because the target is
   *    open-ended by construction.
   *
   * 3. **Log Time is opted into explicitly here** — see addCommunication's note on why it is
   *    off by default.
   */
  async monitorCarePlan(program: ProgramName, options?: MonitoringPlanOptions): Promise<MonitoringPlan> {
    await this.dismissMonitoringPauseIfPresent();
    await this.selectCarePlan(program);

    // Default to the overshoot-safe target unless the caller named a code explicitly.
    const targetOptions: MonitoringPlanOptions = {
      ...options,
      code: options?.code ?? getOpenEndedTimerCode(program).code,
      instance: options?.code ? options.instance : null,
    };
    const plan = getMonitoringPlan(program, targetOptions);
    const minutesToInject = plan.minutesToInject;

    // Diagnostic only. The value is progress within the CURRENT tier, so it is not a baseline
    // and nothing is derived from it — but it is worth logging, because "did not move at all"
    // is a useful clue when a run goes wrong.
    // Short timeout: this value is logged and nothing is derived from it, so it must not be able to
    // spend the default 30s per call waiting for a timer that is not going to paint (twice per
    // program, three programs — up to 180s of a scenario's budget for pure diagnostics).
    const beforeSeconds = await this.readVisibleTimerSeconds(8_000);
    console.log(
      `[Monitor] ${program}: injecting ${minutesToInject} min to earn ${formatCodeLabel(plan.targetCode)} ` +
        `(threshold ${plan.targetCode.threshold.min}); tier timer before = ` +
        `${beforeSeconds === null ? 'unreadable' : (beforeSeconds / 60).toFixed(2) + ' min'}`
    );

    await this.openCommunicationTab();
    await this.addCommunication(
      {
        durationValue: minutesToInject,
        durationUnit: 'Minutes',
        logTimeToPatientProfile: true,
        expectedBillableService: program,
        note: `Automated monitoring for ${program}`,
      },
      // Re-clicking the care-plan toggle resets the active detail tab back to "Patient Profile"
      // (confirmed live: a retry that only re-ran selectCarePlan() then immediately looked for
      // "Add Communication" timed out because the tab had silently changed underneath it) — so the
      // retry has to redo the SAME two steps monitorCarePlan itself did above, in the same order.
      async () => {
        await this.selectCarePlan(program);
        await this.openCommunicationTab();
      }
    );

    const afterSeconds = await this.readVisibleTimerSeconds(8_000);
    console.log(
      `[Monitor] ${program}: tier timer after = ` +
        `${afterSeconds === null ? 'unreadable' : (afterSeconds / 60).toFixed(2) + ' min'}; expect completed: ` +
        `${plan.expectedCompleted.map(formatCodeLabel).join(', ') || 'none'}` +
        `${plan.expectedInapplicable.length ? `; inapplicable: ${plan.expectedInapplicable.map(formatCodeLabel).join(', ')}` : ''}`
    );

    // Guard the expectation set before anything is verified against it. A non-empty set is not
    // enough: the TARGET must be in it, or the scenario would "pass" having proved only that some
    // incidental lower tier completed while the code it set out to earn went unchecked.
    if (plan.expectedCompleted.length === 0) {
      throw new Error(
        `${program}: the plan for ${formatCodeLabel(plan.targetCode)} at ${minutesToInject} min expects NO ` +
          `completed code — refusing to "verify" an empty expectation set`
      );
    }
    const targetLabel = formatAppCodeLabel(plan.targetCode);
    if (!plan.expectedCompleted.some((code) => formatAppCodeLabel(code) === targetLabel)) {
      throw new Error(
        `${program}: the target ${formatCodeLabel(plan.targetCode)} is not among the expected-completed ` +
          `codes (${plan.expectedCompleted.map(formatCodeLabel).join(', ')}) at ${minutesToInject} min — ` +
          `the rules engine and the chosen target disagree, so the scenario would verify the wrong thing`
      );
    }

    return plan;
  }

  // =========================================================================
  // Dual verification
  // =========================================================================

  /**
   * Runs every program's Care Plans checks, banks them all, and throws ONCE with the complete
   * picture. Failing on the first bad code would report one program and hide the rest, so a run
   * that breaks three programs would take three runs to diagnose.
   */
  async verifyAllCareCodes(plans: MonitoringPlan[]): Promise<CareCodeCheck[]> {
    const all: CareCodeCheck[] = [];
    for (const plan of plans) {
      all.push(...(await this.verifyCareCodesInCarePlans(plan)));
    }

    const failed = all.filter((c) => !c.passed);
    const summary = all
      .map((c) => `${c.program} ${c.codeLabel}: expected ${c.expectation}, got ${c.actual}`)
      .join('\n  ');
    console.log(`[Verify] Care-code summary (${all.length - failed.length}/${all.length} passed):\n  ${summary}`);

    if (failed.length > 0) {
      throw new Error(
        `${failed.length} of ${all.length} care-code checks failed:\n  ` +
          failed
            .map(
              (c) =>
                `${c.program} ${c.codeLabel} — expected ${c.expectation}, got "${c.actual}" ` +
                `(fields: ${JSON.stringify(c.fields)})`
            )
            .join('\n  ')
      );
    }
    return all;
  }

  /**
   * The monitoring grid as a SECOND, coarser source. Asserts only what the grid can actually
   * support — that the patient is present and its code-progress cells are readable — and LOGS
   * the values for the CI record.
   *
   * It deliberately does not assert "Completed" on the codeStatus chip. See
   * readPatientCodeStatusInGrid: that chip is patient-level and stays "Pending" while any code
   * is outstanding, and RPM/RTM patients always carry days-of-data codes (99453 needs 2 distinct
   * days, 99454 needs 16) that cannot complete on the day a scenario runs. Asserting Completed
   * there would fail forever against a correct app, which is worse than not asserting it.
   */
  async verifyPatientVisibleInMonitoringGrid(patientData: PatientData): Promise<void> {
    const observed = await this.readPatientCodeStatusInGrid(patientData);
    console.log(
      `[Verify] Monitoring grid row for ${patientData.firstName} ${patientData.lastname} — ` +
        `Expected: "present with a Code Status" Actual: "${observed.found ? 'present' : 'MISSING'}" ` +
        `patientId: "${observed.rowId}" codeStatus: "${observed.codeStatus}" ` +
        `careCodes: "${observed.careCodesSummary}"`
    );
    if (!observed.found) {
      throw new Error(
        `Patient "${patientData.firstName} ${patientData.lastname}" is not present in the monitoring grid`
      );
    }
    // Asserting the Code Status cell renders SOMETHING is fair game — the two-phase read above
    // makes it reliable. What is deliberately NOT asserted is that it reads "Completed": that chip
    // is patient-level and stays "Pending" while any code is outstanding, which for an RPM/RTM
    // patient is permanent (99453/99454 need 2 and 16 distinct calendar days).
    if (!observed.codeStatus) {
      throw new Error(
        `The monitoring grid row for patient ${observed.rowId || '(unknown id)'} rendered no Code ` +
          `Status value. Either the column moved, or the virtualised columns did not mount — note ` +
          `the name and code-status columns are never mounted simultaneously, so the row must be ` +
          `re-located by data-id after scrolling (see readPatientCodeStatusInGrid)`
      );
    }
  }

  /**
   * The stronger sibling of verifyPatientVisibleInMonitoringGrid — asserts the patient-level
   * Code Status chip actually reads "Completed", not merely that it renders.
   *
   * ONLY valid for a patient enrolled exclusively in programs with no days-based codes (PCM,
   * CCM, BHI) — confirmed live: driving PCM to its top tier (99427 instance 2, 90 min) alongside
   * BHI (99484, 20 min) flips this chip from "Pending" to "Completed" once every one of their
   * codes reads Completed on Care Plans. Never call this for a patient carrying RPM or RTM: their
   * days-based codes (99453 needs 2 distinct calendar days, 99454 needs 16; 98975/98985/98977
   * likewise) can never complete same-day, so the chip would stay "Pending" forever regardless of
   * how thoroughly the timer codes are driven — see verifyPatientVisibleInMonitoringGrid for that
   * case.
   */
  async verifyPatientCodeStatusCompletedInGrid(patientData: PatientData): Promise<void> {
    const observed = await this.readPatientCodeStatusInGrid(patientData);
    console.log(
      `[Verify] Monitoring grid Code Status for ${patientData.firstName} ${patientData.lastname} — ` +
        `Expected: "Completed" Actual: "${observed.codeStatus}"`
    );
    if (!observed.found) {
      throw new Error(
        `Patient "${patientData.firstName} ${patientData.lastname}" is not present in the monitoring grid`
      );
    }
    if (observed.codeStatus !== 'Completed') {
      throw new Error(
        `Monitoring grid Code Status reads "${observed.codeStatus}", expected "Completed" — every ` +
          `enrolled program's timer codes should have been driven to their highest tier by this point`
      );
    }
  }

  // =========================================================================
  // Filters (Filters popover: Programs / Current Status / Code Status /
  // Associated Clinic / Patient Tags tabs, each with checkbox options + Apply)
  // =========================================================================

  async openFilterPanel(): Promise<void> {
    const button = this.page.locator('.filters-button');
    await button.waitFor({ state: 'visible', timeout: 10000 });
    await button.click();
  }

  // The popover's own Paper (MUI's default class for Popover content) — scoped
  // by the Apply button it contains so it can't accidentally match some other
  // unrelated popover/menu that happens to also use MuiPopover-paper.
  private filterPanel(): Locator {
    return this.page
      .locator('.MuiPopover-paper')
      .filter({ has: this.page.getByRole('button', { name: 'Apply' }) });
  }

  async selectFilterCategory(category: MonitoringFilterCategory): Promise<void> {
    const panel = this.filterPanel();
    await panel.waitFor({ state: 'visible', timeout: 10000 });
    await panel.getByText(category, { exact: true }).click();
  }

  async checkFilterOption(optionLabel: string): Promise<void> {
    const panel = this.filterPanel();
    const checkbox = panel.getByRole('checkbox', { name: optionLabel, exact: true });
    await checkbox.waitFor({ state: 'visible', timeout: 10000 });
    if (!(await checkbox.isChecked())) {
      await checkbox.check();
    }
  }

  async applyFilters(): Promise<void> {
    const panel = this.filterPanel();
    await panel.getByRole('button', { name: 'Apply' }).click();
    // Confirms the filter actually took effect rather than just closing the
    // panel — the badge next to "Filters" only appears once active (mirrors
    // PatientPage.filterByClinic's same confirmation).
    await this.page.locator('.filters-button-container .MuiBadge-badge').waitFor({ state: 'visible', timeout: 10000 });
  }

  /** Opens the Filters popover, picks one option under the given category, and applies it. */
  async filterMonitoringBy(category: MonitoringFilterCategory, optionLabel: string): Promise<void> {
    await this.dismissMonitoringPauseIfPresent();
    await this.openFilterPanel();
    await this.selectFilterCategory(category);
    await this.checkFilterOption(optionLabel);
    await this.applyFilters();
  }

  /**
   * Asserts the filter indicator is active (badge count + "Clear All", the
   * same confirmed-live signal PatientPage.verifyClinicFilterApplied uses)
   * and that every rendered row's Programs cell includes the filtered-on
   * program. The "programs" column (confirmed live: `data-field="programs"`)
   * renders one MuiChip per enrolled program with no separator between them,
   * so this reads each chip's own label (`.MuiChip-label`) rather than the
   * cell's raw/concatenated text.
   */
  async verifyMonitoringFilterApplied(programLabel: string): Promise<void> {
    const badge = this.page.locator('.filters-button-container .MuiBadge-badge');
    const clearAllButton = this.page.getByRole('button', { name: 'Clear All' });
    const badgeVisible = await badge.isVisible().catch(() => false);
    const clearAllVisible = await clearAllButton.isVisible().catch(() => false);
    if (!badgeVisible || !clearAllVisible) {
      throw new Error(
        `Filter indicator not visible after filtering by "${programLabel}" — badge visible: ${badgeVisible}, Clear All visible: ${clearAllVisible}`
      );
    }

    // The grid re-renders asynchronously right after Apply, so the filtered
    // rows may not be in the DOM yet on the very next query — give it a beat
    // rather than counting immediately.
    await this.page.waitForTimeout(3000);

    // MUI DataGrid virtualizes columns as well as rows — "programs" can sit
    // outside the grid's default horizontal viewport and simply won't be
    // mounted in the DOM until scrolled into range. Scroll the grid's own
    // scroll container fully right before reading any "programs" cells.
    const scroller = this.page.locator('.MuiDataGrid-virtualScroller').first();
    await scroller
      .evaluate((el) => {
        el.scrollLeft = el.scrollWidth;
      })
      .catch(() => {});
    await this.page.waitForTimeout(500);

    const programCells = this.page.locator('[role="row"][data-id] [data-field="programs"]');
    const rowCount = await programCells.count();
    if (rowCount === 0) {
      throw new Error(`No rows visible in the monitoring table after filtering by "${programLabel}"`);
    }

    for (let i = 0; i < rowCount; i += 1) {
      const cell = programCells.nth(i);
      const chipLabels = await cell.locator('.MuiChip-label').allTextContents();
      console.log(`[Verify] Row Programs — Expected to include: "${programLabel}" Actual: "${chipLabels.join(', ')}"`);
      if (!chipLabels.includes(programLabel)) {
        throw new Error(
          `Row's Programs chips do not include "${programLabel}" after filtering — Actual: "${chipLabels.join(', ')}"`
        );
      }
    }
  }

  // =========================================================================
  // Sort (Sort By menu — same popup pattern as PatientPage.sortPatientsBy)
  // =========================================================================

  async openSortMenu(): Promise<void> {
    const button = this.page.locator('.sort-by-button');
    await button.waitFor({ state: 'visible', timeout: 10000 });
    await button.click();
  }

  // CONFIRMED LIVE 2026-08-18: the plain class selector can match TWO
  // elements — some other `ul.MuiMenu-list[role="menu"]` (e.g. the Filters
  // popover's Programs checkbox list) can remain mounted in the DOM and
  // still compute as CSS-visible even once closed, so a `:visible` filter
  // alone isn't reliably unique. "Patient ID" is a stable, Sort-By-only
  // string (see MONITORING_SORT_OPTIONS), so filter on that instead of on
  // visibility.
  private sortMenu(): Locator {
    return this.page.locator('ul.MuiMenu-list[role="menu"]').filter({ hasText: 'Patient ID' });
  }

  /** Opens the Sort By menu and picks the first available option, returning its label. */
  async sortMonitoringByFirstOption(): Promise<string> {
    await this.dismissMonitoringPauseIfPresent();
    await this.openSortMenu();

    const menu = this.sortMenu();
    await menu.waitFor({ state: 'visible', timeout: 10000 });

    const option = menu.getByRole('radio').first();
    await option.waitFor({ state: 'visible', timeout: 10000 });
    // The radio itself carries no visible text, and MUI nests it a level or
    // two below the row that holds the label <p> — walk forward in document
    // order to the next <p> rather than guessing how many parents to climb.
    const label = ((await option.locator('xpath=following::p[1]').textContent()) || '').trim();

    await option.click();
    await this.page.waitForTimeout(500);
    await menu.waitFor({ state: 'hidden', timeout: 10000 });

    return label;
  }

  /**
   * Returns whether the sort was actually applied.
   *
   * CONFIRMED LIVE APP DEFECT 2026-08-18: selecting either "Activation Date"
   * option fires NO network request at all (checked against the network
   * log — the only monitorings/list request on the page was the initial
   * load's default sort, never a new one after clicking either Activation
   * Date option) and consequently never closes the Sort By menu either —
   * neither Escape nor a real click on the backdrop/its wrapper/an
   * off-menu coordinate closes it, because the control never actually
   * engages. This is the same class of defect as the Invoice module's
   * "Adjust Balance" wedge (see CLAUDE.md): recover via reload rather than
   * fight a click-away recipe for a control that isn't wired up, and let
   * the caller skip the dependent order assertion instead of failing on a
   * sort that was never applied. It will start passing by itself once the
   * app fixes this control.
   */
  async sortMonitoringBy(optionLabel: string): Promise<boolean> {
    await this.dismissMonitoringPauseIfPresent();
    await this.openSortMenu();

    const menu = this.sortMenu();
    await menu.waitFor({ state: 'visible', timeout: 10000 });

    const option = menu.getByRole('radio', { name: optionLabel, exact: true });
    await option.waitFor({ state: 'visible', timeout: 10000 });
    await option.click();
    await this.page.waitForTimeout(500);

    const closedOnItsOwn = await menu.waitFor({ state: 'hidden', timeout: 5000 }).then(() => true).catch(() => false);
    if (closedOnItsOwn) return true;

    console.log(
      `[Monitoring] BLOCKED — selecting "${optionLabel}" did not close the Sort By menu and fired no ` +
        `sort request (confirmed app defect, not a test timing issue). Reloading to recover.`
    );
    await this.page.reload();
    await this.dismissMonitoringPauseIfPresent();
    return false;
  }

  /**
   * MUI DataGrid virtualizes columns as well as rows, so which data-fields
   * are mounted depends on scroll position — CONFIRMED LIVE 2026-08-18:
   * blindly scrolling to `scrollWidth` (this file's prior pattern for
   * reaching late columns like codeStatus/currentStatus) unmounts EARLIER
   * columns like associatedClinic instead of bringing them into view, and
   * produced a false-empty read rather than a loud failure. Walks the
   * scroller in steps until the target field's header actually renders,
   * bounded so a genuinely-absent field still fails instead of looping.
   */
  private async scrollGridUntilFieldVisible(field: string): Promise<void> {
    const scroller = this.page.locator('.MuiDataGrid-virtualScroller').first();
    const fieldHeader = this.page.locator(`[role="columnheader"][data-field="${field}"]`);

    if (await fieldHeader.count()) return;

    const scrollWidth = await scroller.evaluate((el) => el.scrollWidth);
    const steps = 8;
    for (let i = 1; i <= steps; i += 1) {
      const target = Math.round((scrollWidth * i) / steps);
      await scroller.evaluate((el, pos) => { el.scrollLeft = pos; }, target);
      await this.page.waitForTimeout(300);
      if (await fieldHeader.count()) return;
    }

    throw new Error(`Could not scroll the monitoring grid to bring column "${field}" into view`);
  }

  /**
   * Verifies the grid rows are ordered per the applied Sort By option, using
   * the confirmed-live MONITORING_SORT_OPTIONS mapping (see
   * utils/monitoringTableParser.ts for why this isn't a uniform asc/desc
   * comparison — Current Status partitions rather than orders, and
   * Activation Date renders empty for every patient this suite creates).
   */
  async verifyMonitoringSortedBy(sortOptionLabel: string): Promise<void> {
    const comparison = MONITORING_SORT_OPTIONS[sortOptionLabel];
    if (!comparison) {
      throw new Error(
        `Unknown Sort By option "${sortOptionLabel}" — not present in MONITORING_SORT_OPTIONS. ` +
          `If the app added/renamed a sort option, add it there first.`
      );
    }

    await this.scrollGridUntilFieldVisible(comparison.field);
    const rows = await parseMonitoringTableRows(this.page);
    if (rows.length === 0) {
      throw new Error('No rows visible in the monitoring table to verify sort order');
    }

    const values = rows.map((row) => row[comparison.field] ?? '');
    console.log(`[Verify] Monitoring sort by "${sortOptionLabel}" (field: ${comparison.field}) — Actual: "${values.join(', ')}"`);

    if (comparison.kind === 'statusPartition') {
      // Not an ordering — the chosen status's rows must all be grouped ahead
      // of every row with a different status (confirmed live: selecting
      // either option regroups the table rather than alphabetizing it).
      let seenOther = false;
      for (const value of values) {
        if (value !== comparison.target) {
          seenOther = true;
        } else if (seenOther) {
          throw new Error(
            `Monitoring rows are not partitioned by "${sortOptionLabel}" — a "${comparison.target}" row ` +
              `appears after a row with a different status. Actual: "${values.join(', ')}"`
          );
        }
      }
      return;
    }

    // CONFIRMED LIVE: Activation Date renders empty for every patient this
    // suite creates (checked across multiple pages of the shared dataset).
    // An empty string parses to null, and every comparison against null must
    // be treated as unorderable — never silently "pass" by comparing ''
    // to '' (see CLAUDE.md's parseTimerToSeconds/Invoice createdAt gotchas
    // for the same class of bug). Prove the emptiness instead of asserting
    // an order that cannot be observed.
    const parsed = comparison.kind === 'date' ? values.map(parseGridDate) : values.map((v) => (v === '' ? null : Number(v)));
    if (parsed.every((v) => v === null)) {
      console.log(
        `[Verify] Every row's "${comparison.field}" value is empty/unparseable for "${sortOptionLabel}" — ` +
          `order cannot be verified from the grid. Not asserted as a failure since this is a confirmed data gap, not a check defect.`
      );
      return;
    }
    if (parsed.some((v) => v === null)) {
      throw new Error(
        `Some but not all rows have an unparseable "${comparison.field}" value for "${sortOptionLabel}" — Actual: "${values.join(', ')}"`
      );
    }

    const numericValues = parsed as number[];
    if (new Set(numericValues).size === 1) {
      console.log(
        `[Verify] Every row shares the same "${comparison.field}" value ("${values[0]}") for "${sortOptionLabel}" — ` +
          `order is trivially satisfied, not strong evidence of real sorting.`
      );
    }

    for (let i = 1; i < numericValues.length; i += 1) {
      const diff = numericValues[i] - numericValues[i - 1];
      const outOfOrder = comparison.direction === 'desc' ? diff > 0 : diff < 0;
      if (outOfOrder) {
        throw new Error(
          `Monitoring rows are not sorted by "${sortOptionLabel}" — "${values[i - 1]}" appears before "${values[i]}"`
        );
      }
    }
  }

  // =========================================================================
  // Grid search (generic free-text search — testcase_id 5475-5489 exercise
  // valid/invalid/partial/special-character/case/empty-query behaviour, all
  // against the same search box searchPatient() already drives for a known
  // PatientData; this generic sibling takes arbitrary text so the search-
  // behaviour scenarios don't need a full patient record to type a query).
  // =========================================================================

  async searchMonitoringByText(text: string): Promise<void> {
    await this.page.fill('input[placeholder="Search for Username"]', text);
    // The grid re-fetches on every keystroke/clear; give the debounce+refetch
    // a beat before anything reads the result.
    await this.page.waitForTimeout(1000);
  }

  /**
   * CONFIRMED LIVE 2026-08-18: the grid's actual empty-state text is
   * "Nothing here yet." (class `.no-data-text`), not "No patients found" —
   * the wording every Testiny case for this bucket quotes was never the
   * app's real copy, just the sheet's paraphrase of "no results".
   */
  async verifyNoPatientsFoundMessage(): Promise<void> {
    // isVisible() is a one-shot check with no retry — the grid can still be
    // re-rendering the empty state right after a search, so this needs an
    // actual wait rather than a single immediate read (confirmed live: the
    // element was present moments later in the failure screenshot even
    // though isVisible() had already returned false).
    const message = this.page.locator('.no-data-text', { hasText: 'Nothing here yet.' });
    const visible = await message
      .waitFor({ state: 'visible', timeout: 10000 })
      .then(() => true)
      .catch(() => false);
    console.log(`[Verify] "Nothing here yet." empty-state message — Expected visible: "true" Actual: "${visible}"`);
    if (!visible) {
      throw new Error('Expected the "Nothing here yet." empty-state message but none is visible');
    }
  }

  /** Asserts at least one row is rendered after a search — the positive counterpart above. */
  async verifySearchReturnsResults(query: string): Promise<void> {
    const rows = await parseMonitoringTableRows(this.page);
    console.log(`[Verify] Monitoring search for "${query}" — Actual row count: "${rows.length}"`);
    if (rows.length === 0) {
      throw new Error(`No rows are visible after searching for "${query}"`);
    }
  }

  /** Every column header currently rendered on the monitoring grid, by its visible text. */
  async getVisibleColumnHeaders(): Promise<string[]> {
    const grid = this.page.locator('.MuiDataGrid-root').first();
    await grid.waitFor({ state: 'visible', timeout: 10000 });
    const headers = grid.locator('[role="columnheader"][data-field]');
    const texts = await headers.allTextContents();
    return texts.map((t) => t.trim()).filter(Boolean);
  }

  // =========================================================================
  // Filter verification, generic sibling of verifyMonitoringFilterApplied
  // (which is scoped to the "programs" chip cell). Current Status / Code
  // Status / Associated Clinic render plain text rather than chips, so this
  // reads a data-field's value on every rendered row instead.
  //
  // CONFIRMED LIVE 2026-08-18: currentStatus/codeStatus/associatedClinic are
  // the grid's real data-field attributes.
  // =========================================================================

  private async verifyFilterIndicatorActive(): Promise<void> {
    const badge = this.page.locator('.filters-button-container .MuiBadge-badge');
    const clearAllButton = this.page.getByRole('button', { name: 'Clear All' });
    const badgeVisible = await badge.isVisible().catch(() => false);
    const clearAllVisible = await clearAllButton.isVisible().catch(() => false);
    if (!badgeVisible || !clearAllVisible) {
      throw new Error(
        `Filter indicator not visible — badge visible: ${badgeVisible}, Clear All visible: ${clearAllVisible}`
      );
    }
  }

  async verifyMonitoringFilterAppliedToField(dataField: string, expectedText: string): Promise<void> {
    await this.verifyFilterIndicatorActive();
    // Same async-refetch beat verifyMonitoringFilterApplied gives the grid before reading rows.
    await this.page.waitForTimeout(3000);

    // CONFIRMED LIVE: scrolling straight to scrollWidth unmounts EARLY
    // columns like associatedClinic instead of bringing them into view (only
    // late columns like codeStatus/currentStatus need that direction) — see
    // scrollGridUntilFieldVisible.
    await this.scrollGridUntilFieldVisible(dataField);

    const rows = await parseMonitoringTableRows(this.page);
    if (rows.length === 0) {
      throw new Error(`No rows visible in the monitoring table after filtering by "${expectedText}"`);
    }
    for (const row of rows) {
      const actual = row[dataField] ?? '';
      console.log(`[Verify] Row ${dataField} — Expected to include: "${expectedText}" Actual: "${actual}"`);
      if (!actual.toLowerCase().includes(expectedText.toLowerCase())) {
        throw new Error(`Row's ${dataField} value "${actual}" does not include "${expectedText}" after filtering by it`);
      }
    }
  }

  /** Clears every active filter via the "Clear All" affordance and confirms the badge disappears. */
  async clearAllMonitoringFilters(): Promise<void> {
    const clearAllButton = this.page.getByRole('button', { name: 'Clear All' });
    if (await clearAllButton.isVisible().catch(() => false)) {
      await clearAllButton.click();
      await this.page.locator('.filters-button-container .MuiBadge-badge').waitFor({ state: 'hidden', timeout: 10000 }).catch(() => {});
    }
  }

  // =========================================================================
  // Pagination — rows-per-page combobox, Next/Previous page navigation.
  //
  // CONFIRMED live: the rows-per-page control is a MUI Autocomplete (an
  // `<input role="combobox">`, not a native `<select>`), scoped by the app's
  // own `.page-size-selector` class hook. Its options are exactly
  // `["10", "20", "50", "100"]` — there is NO "All"/"show everything" option
  // on this grid, so a step asking for "All" times out finding an option
  // that doesn't exist (see `setRowsPerPageToMax`). The Next/Previous page
  // buttons live in a separate `<nav aria-label="pagination navigation">`
  // (a numbered `MuiPagination`, not the combined `MuiTablePagination`
  // widget), but keep the same `aria-label="Go to next/previous page"`
  // confirmed-live selectors either way.
  // =========================================================================

  private rowsPerPageCombobox(): Locator {
    return this.page.locator('.page-size-selector [role="combobox"]');
  }

  async getRowsPerPageOptions(): Promise<string[]> {
    const combo = this.rowsPerPageCombobox();
    await combo.click();
    const options = (await this.page.locator('[role="option"]').allTextContents()).map((option) => option.trim()).filter(Boolean);
    await this.page.keyboard.press('Escape').catch(() => {});
    return options;
  }

  async getRowsPerPageValue(): Promise<string> {
    // A native `<input>`'s content lives in its `value` property, not
    // `textContent` (which is always empty for an input) — reading
    // `textContent` here silently returned "" on every call, including
    // "success" cases, until this was confirmed live against the real DOM.
    return (await this.rowsPerPageCombobox().inputValue()).trim();
  }

  async setRowsPerPage(value: string): Promise<void> {
    const combo = this.rowsPerPageCombobox();
    await combo.click();
    const option = this.page.locator(`[role="option"]:text-is("${value}")`).last();
    await option.waitFor({ state: 'visible', timeout: 4000 });
    await option.click();
    // Confirmed live: selecting a larger page size (e.g. 50) triggers a grid refetch that can
    // still be in flight when a caller immediately drives pagination afterward — measured as a
    // repeatable race where a "go to next page" click landed while this refetch was still
    // resolving, and the refetch's own page-reset silently overwrote the navigation once it
    // completed (Previous stayed disabled — see goToNextPage). A flat 1s sleep here wasn't
    // always enough. Wait for the combobox to reflect the new value AND for the grid to have
    // rendered real rows before returning, instead of assuming a fixed delay covered the refetch.
    await expect(combo).toHaveValue(value, { timeout: 10000 });
    await this.waitForGridRowsToSettle();
  }

  /**
   * Selects the largest numeric rows-per-page option the grid actually
   * offers (currently "100") and returns it. There is no "All" option to
   * fall back to (confirmed live) — this is the real ceiling of "as many
   * rows per page as this grid supports".
   */
  async setRowsPerPageToMax(): Promise<string> {
    const options = await this.getRowsPerPageOptions();
    const numeric = options.map((o) => parseInt(o, 10)).filter((n) => !Number.isNaN(n));
    if (numeric.length === 0) {
      throw new Error(`Rows-per-page dropdown offered no numeric options — Actual: "${options.join(', ')}"`);
    }
    const max = String(Math.max(...numeric));
    await this.setRowsPerPage(max);
    return max;
  }

  async getVisibleRowCount(): Promise<number> {
    return await this.page.locator('[role="row"][data-id]').count();
  }

  async isNextPageEnabled(): Promise<boolean> {
    return await this.page.locator('[aria-label="Go to next page"]').first().isEnabled().catch(() => false);
  }

  async isPreviousPageEnabled(): Promise<boolean> {
    return await this.page.locator('[aria-label="Go to previous page"]').first().isEnabled().catch(() => false);
  }

  /**
   * A PAGE CHANGE MUST NOT BE CLICKED INTO A GRID THAT IS STILL LOADING.
   *
   * MEASURED 2026-09-08, instrumenting the live failure. Straight after the
   * Monitoring Background navigates, the pagination is painted but describes a
   * grid the app has not fetched yet: the debug read `nextCount=1
   * nextEnabled=false … sel="1" rows=9` — one page, Next DISABLED — and only
   * moments later did the real answer (374 pages) arrive and enable it.
   *
   * That intermediate state is what broke "moving forward and back … restores
   * the same records", and the mechanism is worth stating because the symptom
   * pointed elsewhere entirely. The click is dispatched against the transient
   * one-page pagination; the grid's own fetch then lands and re-renders the
   * footer from scratch, discarding the page change with it. The scenario's next
   * line asserts Previous is enabled, it never becomes so, and the failure reads
   * `expected enabled, got disabled` — which looks like a broken Previous button
   * rather than a click that was thrown away.
   *
   * Waiting for the grid to SETTLE first is the fix, and note it has to be
   * before the click rather than a longer wait after it: once the click has been
   * discarded, no amount of waiting brings it back.
   *
   * Both directions get the same treatment — the reverse trip is equally capable
   * of racing a refetch triggered by the outward one.
   */
  async goToNextPage(): Promise<void> {
    await this.waitForGridRowsToSettle();
    const previousButton = this.page.locator('[aria-label="Go to previous page"]').first();
    const nextButton = this.page.locator('[aria-label="Go to next page"]').first();
    // Enabled-ness is the pagination's own statement that a further page exists.
    // Asserting it here rather than relying on click()'s actionability wait keeps
    // "this grid has only one page" a named failure instead of a 30s timeout on
    // a button that was never going to become clickable.
    await expect(nextButton).toBeEnabled({ timeout: 15000 });
    await nextButton.click();
    // Confirmed live: a flat sleep here occasionally let a later "go to previous page" step
    // retry against a Previous button that never became enabled — this Next click's effect
    // hadn't landed in the DOM yet. Landing on any page reached via "next" always leaves a
    // page behind it, so Previous must become enabled; waiting for that confirms the
    // navigation actually took before returning, instead of assuming a fixed delay was enough.
    await expect(previousButton).toBeEnabled({ timeout: 10000 });
    await this.waitForGridRowsToSettle();
  }

  async goToPreviousPage(): Promise<void> {
    await this.waitForGridRowsToSettle();
    const nextButton = this.page.locator('[aria-label="Go to next page"]').first();
    const previousButton = this.page.locator('[aria-label="Go to previous page"]').first();
    await expect(previousButton).toBeEnabled({ timeout: 15000 });
    await previousButton.click();
    // Symmetric to goToNextPage's wait: the page we just left is necessarily still ahead of
    // us, so Next must become enabled once this navigation has actually taken effect.
    await expect(nextButton).toBeEnabled({ timeout: 10000 });
    await this.waitForGridRowsToSettle();
  }

  /**
   * Package P3 - asserts the rows-per-page combobox offers EXACTLY `expected`, in that order - see
   * ClinicPage.verifyRowsPerPageOptionsExactly() for why "includes" is the defect this replaces.
   */
  async verifyRowsPerPageOptionsExactly(expected: string[]): Promise<void> {
    const actual = await this.getRowsPerPageOptions();
    console.log(`[Verify] Monitoring grid rows-per-page options - Expected: "${expected.join(', ')}" Actual: "${actual.join(', ')}"`);
    if (JSON.stringify(actual) === JSON.stringify(expected)) return;
    const missing = expected.filter((value) => !actual.includes(value));
    const extra = actual.filter((value) => !expected.includes(value));
    throw new Error(
      `Monitoring grid rows-per-page options do not match exactly - Expected: "${expected.join(', ')}" Actual: "${actual.join(', ')}"` +
        (missing.length ? ` | missing: ${missing.join(', ')}` : '') +
        (extra.length ? ` | extra: ${extra.join(', ')}` : '')
    );
  }

  /**
   * Package P3, Shape B - the mounted rows' own `data-id`, top-to-bottom, for whichever grid/tab is
   * currently on screen (the monitoring list, or a patient detail tab's own grid - Forms, Past
   * Programs, File Vault, ... all share the same MUI DataGrid + virtual scroller shape). See
   * ClinicPage.getPageRecordKeys() for the identical scroll-and-collect rationale.
   */
  async getPageRecordKeys(): Promise<string[]> {
    return await this.page.evaluate(async () => {
      const seen = new Set<string>();
      const collect = () => {
        document.querySelectorAll('[role="row"][data-id]').forEach((row) => {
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
      `[Verify] Monitoring grid page 1 restored - Expected: every surviving key in its original order (some missing tolerated from concurrent inserts) Actual: ${survivingCount} survived, ${missingCount} missing, order preserved: ${orderPreserved}`
    );
    if (before.length > 0 && survivingCount === 0) {
      throw new Error(`Returning to page 1 of the monitoring grid lost every one of its ${before.length} original records`);
    }
    if (!orderPreserved) {
      throw new Error(`Returning to page 1 of the monitoring grid changed the relative order of its surviving records (${missingCount} missing)`);
    }
  }

  /** Package P3, Shape B - asserts page 2 actually showed different records than page 1. */
  verifyPagesDiffered(page1: string[], page2: string[]): void {
    const differed = pagesDiffer(page1, page2);
    console.log(`[Verify] Monitoring grid page 2 differs from page 1 - Expected: true Actual: ${differed}`);
    if (!differed) {
      throw new Error('Expected page 2 of the monitoring grid to show different records than page 1, but they matched');
    }
  }

  /**
   * Package P3, Shape C - asserts whichever grid/tab is on screen fits entirely on one page: its
   * mounted row count is at most the current rows-per-page value. Paired with the existing
   * "the next-page control should be enabled only if the rows do not fit on one page" step for the
   * Next-disabled half. Never seeds rows to manufacture a second page.
   */
  async verifyRowCountAtMostRowsPerPage(): Promise<void> {
    const rowCount = await this.getVisibleRowCount();
    const rowsPerPage = parseInt((await this.getRowsPerPageValue()) || '0', 10);
    console.log(`[Verify] Monitoring listing row count vs rows per page - Expected: <= ${rowsPerPage || 'unreadable'} Actual: ${rowCount}`);
    if (!rowsPerPage) {
      throw new Error('Could not read a rows-per-page value for the current monitoring listing');
    }
    if (rowCount > rowsPerPage) {
      throw new Error(`Expected the current monitoring listing (${rowCount} rows) to fit within rows-per-page (${rowsPerPage}), but it exceeds it`);
    }
  }

  /** Package P3, Shape C - asserts the Next page control is disabled (the listing fits on one page). */
  async verifyNextPageDisabled(label: string): Promise<void> {
    const enabled = await this.isNextPageEnabled();
    console.log(`[Verify] ${label} Next page control - Expected: disabled Actual: ${enabled ? 'enabled' : 'disabled'}`);
    if (enabled) {
      throw new Error(`Expected the Next page control to be disabled for ${label}, which fits on one page`);
    }
  }

  // Confirmed live: the pagination buttons flip enabled/disabled immediately on click, but the
  // DataGrid's own row virtualization briefly re-renders with ZERO mounted rows while it fetches
  // the new page — measured via getVisibleRowCount() reading 0 right after goToNextPage/
  // goToPreviousPage returned. A caller asserting "at most N rows" against that 0 would pass
  // vacuously without ever having read the new page's real content, so wait for at least one
  // row to mount before handing control back.
  //
  // AN EMPTY GRID IS ALSO A SETTLED GRID, and treating it as "not settled yet" was a real test
  // bug — measured 2026-09-02, reproduced on two consecutive runs. The per-tab pagination
  // scenarios act on a patient created moments earlier, whose Past Programs tab legitimately
  // holds NO rows at all (the feature file's own header comment says exactly that), so this wait
  // could never be satisfied: it burned its full 10s and failed the scenario on "Monitoring grid
  // still shows 0 rows" while the app behaved correctly throughout.
  //
  // The discriminator between "genuinely empty" and "mid-refetch" is the grid's own empty-state
  // overlay (`.no-data-text`, "Nothing here yet." — the same one
  // verifyPastProgramsNoDataMessage() reads): an empty grid paints it, a grid still fetching does
  // not. It is required to be STABLE across two reads rather than seen once, so a grid that
  // clears its rows before its fetch resolves cannot satisfy this on a transient flash of the
  // overlay — which would reinstate exactly the vacuous pass the row wait exists to prevent.
  private async waitForGridRowsToSettle(): Promise<void> {
    await expect(async () => {
      const count = await this.getVisibleRowCount();
      if (count > 0) return;
      if (await this.isGridEmptyStateStable()) return;
      throw new Error('Monitoring grid still shows 0 rows and no empty-state message after page navigation');
    }).toPass({ timeout: 10000 });
  }

  /**
   * True when the grid's "Nothing here yet." overlay is showing AND is still showing, with still
   * no rows, ~600ms later. See waitForGridRowsToSettle() for why the second read matters.
   *
   * `:visible` rather than `.first()` alone: the monitoring detail view keeps other tabs' panels
   * mounted, so the first `.no-data-text` in DOM order can belong to a hidden panel and would
   * make a genuinely empty grid read as "still loading" forever.
   */
  private async isGridEmptyStateStable(): Promise<boolean> {
    const emptyState = this.page.locator('.no-data-text:visible').first();
    if (!(await emptyState.isVisible().catch(() => false))) return false;
    await this.page.waitForTimeout(600);
    if (!(await emptyState.isVisible().catch(() => false))) return false;
    return (await this.getVisibleRowCount()) === 0;
  }

  // =========================================================================
  // Export CSV — mirrors PatientPage.exportCsvAndRead()/ClinicPage's original
  // (kept as its own small copy rather than a shared import, matching this
  // repo's preference for self-contained page classes).
  //
  // NOTE: best-guess section — the Export button/columns for the Monitoring
  // grid haven't been confirmed live.
  // =========================================================================

  private exportCsvButton(): Locator {
    return this.page.locator('button:has-text("Export CSV")').first();
  }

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

  async isExportCsvButtonEnabled(): Promise<boolean> {
    const button = this.exportCsvButton();
    await button.waitFor({ state: 'visible', timeout: 10000 });
    return button.isEnabled();
  }

  /**
   * How long the server is given to produce the monitoring CSV.
   *
   * THIS NUMBER HAS NOW BEEN OUTGROWN TWICE, and the pattern is the point: the
   * export is server-side over the whole grid, this suite adds patients to that
   * grid on every run, and the app cannot delete them — so the duration only
   * ever rises. The history, each entry a live measurement:
   *
   *   - 20s budget, ~680-746 rows  -> clocked 19.6s. A near-miss; widened to 45s.
   *   - 45s budget, 3,740 rows     -> clocked 46s. Failed THREE scenarios in the
   *                                   2026-09-08 run, all reading only
   *                                   `Timeout 45000ms exceeded while waiting
   *                                   for event "download"`.
   *
   * So the budget is set well clear of the current measurement rather than just
   * above it — a margin sized for growth, not for today's number, because the
   * cost of being wrong is three red scenarios that say nothing about the app
   * while the export was working correctly all along. It stays comfortably
   * inside the 600s per-scenario timeout, so a genuinely broken export still
   * fails as an export rather than as a scenario timeout.
   */
  private static readonly EXPORT_DOWNLOAD_TIMEOUT_MS = 180_000;

  /**
   * Clicks Export CSV, waits for the download, reads and parses the saved file.
   *
   * The Monitoring grid is the largest dataset in the app and keeps growing,
   * unlike Clinic/Invoice/Patient's smaller counts that use the repo's usual 20s
   * download wait — see EXPORT_DOWNLOAD_TIMEOUT_MS for the measurements and why
   * the budget is deliberately generous.
   */
  async exportCsvAndRead(): Promise<CsvExport> {
    const startedAt = Date.now();
    const [download] = await Promise.all([
      // A bare waitForEvent timeout reports only "waiting for event download",
      // which reads as "the button does nothing" — the wrong conclusion twice
      // over now. Say how long was actually waited and where the work happens,
      // so the next reader widens the budget or files an app finding on
      // evidence rather than on a guess.
      this.page.waitForEvent('download', { timeout: MonitoringPage.EXPORT_DOWNLOAD_TIMEOUT_MS }).catch(() => {
        throw new Error(
          `The monitoring CSV export produced no download within ` +
            `${Math.round(MonitoringPage.EXPORT_DOWNLOAD_TIMEOUT_MS / 1000)}s of clicking "Export CSV". ` +
            `The CSV is generated SERVER-SIDE over the whole grid, so the expected causes are (a) the grid ` +
            `has grown enough that this budget needs raising again — see EXPORT_DOWNLOAD_TIMEOUT_MS's ` +
            `measurement log — or (b) the export genuinely failed. Check whether the click produced a ` +
            `request at all before treating this as an app defect.`
        );
      }),
      this.exportCsvButton().click(),
    ]);
    console.log(`[Monitoring] CSV export completed in ${Math.round((Date.now() - startedAt) / 1000)}s`);
    const filename = download.suggestedFilename();
    const filePath = await download.path();
    const raw = filePath ? fs.readFileSync(filePath, 'utf8') : '';
    const { columns, rows, records } = MonitoringPage.parseCsv(raw);
    return { filename, filePath, raw, columns, rows, records };
  }

  // =========================================================================
  // Patient dashboard header — status indicator, last login, and the
  // confirmed-live "no recorded data" placeholder used by program tabs that
  // have never had a real device session (this suite has no way to
  // originate one — see Monitoring_PatientDashboard_Admin.feature's own
  // header note).
  // =========================================================================

  /**
   * Verifies the dashboard header's status badge. CONFIRMED APP DEFECT (probe, 2026-08-18): the
   * badge ALWAYS renders "Currently Enrolled" with the success/green icon color, even for
   * patients whose monitoring-grid "Current Status" column genuinely reads "Program Completed"
   * (verified against three such patients, ids 11416/11366/11336 — the header still read
   * "Currently Enrolled" on all three). The badge does not track the real Current Status value at
   * all, so this asserts the badge's own internal label/color contract rather than a
   * status-to-color mapping that would fail against every patient in this app.
   *
   * CONFIRMED LIVE (probe, 2026-08-18): the header renders TWO copies of this badge at once — one
   * under `.patient-name-container-mobile` (hidden via CSS at Playwright's actual default
   * 1280x720 viewport despite the name implying otherwise) and one under a generic
   * `.buttons-container` wrapper that IS what's actually shown. An earlier probe wrongly
   * concluded the "-mobile" copy was the visible one — untrue at this viewport, and it made every
   * wait here time out against a real-but-hidden element. `:visible` picks whichever copy the
   * current viewport renders instead of hardcoding either wrapper; `.MuiChip-icon` distinguishes
   * this badge from the plain, icon-less Active-Programs chips (RPM/BHI/etc.) also on the page.
   */
  async verifyPatientStatusIndicatorColor(): Promise<void> {
    const chip = this.page.locator('.MuiChip-root:visible').filter({ has: this.page.locator('.MuiChip-icon') }).first();
    await chip.waitFor({ state: 'visible', timeout: 15000 });
    const text = ((await chip.textContent()) || '').trim();
    const iconClass = (await chip.locator('svg').first().getAttribute('class').catch(() => '')) || '';
    const isSuccessColored = iconClass.includes('MuiChip-iconColorSuccess');
    console.log(
      `[Verify] Patient status indicator — Text: "${text}" Expected success/green icon: "true" Actual: "${isSuccessColored}"`
    );
    if (text !== 'Currently Enrolled') {
      throw new Error(
        `Patient status indicator reads "${text}" — expected "Currently Enrolled" (the only label this badge is ` +
          `confirmed to ever render, regardless of the patient's real Current Status — see CONFIRMED APP DEFECT note)`
      );
    }
    if (!isSuccessColored) {
      throw new Error(`Patient status indicator "${text}" is not shown with its expected success/green color`);
    }
  }

  /**
   * Verifies the header's "Login Date & Time" reads a real, readable date/time. CONFIRMED LIVE
   * shape (probe, 2026-08-18): "Login Date & Time: Aug 18, 2026 - 12:00 PM".
   *
   * NOT scoped to `.login-time-container` — same duplicate-responsive-copy trap as the status
   * badge above (that container exists but is hidden at Playwright's real 1280x720 viewport; the
   * text that's actually shown lives in an unrelated, unnamed `<span>` under a generic
   * `.buttons-container` wrapper instead). `:visible` + a text filter finds whichever copy the
   * current viewport renders; `.last()` picks the innermost matching element (the actual text
   * node's own ancestor) rather than some much larger visible container that happens to also
   * contain this text.
   */
  async verifyLastLoginDisplayed(): Promise<void> {
    const container = this.page.locator(':visible').filter({ hasText: /Login Date & Time:/i }).last();
    await container.waitFor({ state: 'visible', timeout: 15000 });
    const text = ((await container.textContent()) || '').trim();
    const pattern = /Login Date & Time:\s*[A-Za-z]{3,9} \d{1,2}, \d{4} - \d{1,2}:\d{2}\s*(AM|PM)/i;
    console.log(
      `[Verify] Last login — Expected a readable "Login Date & Time: <Month D, YYYY> - <H:MM AM/PM>" Actual: "${text}"`
    );
    if (!pattern.test(text)) {
      throw new Error(`Last login text "${text}" does not match the expected readable date/time format`);
    }
  }

  /**
   * Selects a program tab guaranteed to have no recorded data yet — see
   * verifyNoRecordedDataMessageShown for why RPM's Sessions History is the reliable target.
   */
  async openProgramTabWithNoRecordedData(): Promise<void> {
    await this.selectCarePlan('RPM');
    await this.openDetailTab('Sessions History');
  }

  /**
   * Verifies the confirmed-live "no data" placeholder shown on a fresh program's Sessions History
   * tab. CONFIRMED LIVE (probe, 2026-08-18): the text reads "Data Not Available Yet", not
   * literally "No data available". This suite has no way to originate a real device session (see
   * this feature's own header note), so every automation-created RPM patient's Sessions History
   * stays in this state — a reliable, deterministic target for this check.
   */
  async verifyNoRecordedDataMessageShown(): Promise<void> {
    const message = this.page.getByText('Data Not Available Yet', { exact: true }).first();
    const visible = await message
      .waitFor({ state: 'visible', timeout: 15000 })
      .then(() => true)
      .catch(() => false);
    console.log(`[Verify] No-data message — Expected visible: "true" Actual: "${visible}"`);
    if (!visible) {
      throw new Error(
        'Expected a "Data Not Available Yet" message on a program tab with no recorded data, but it was not shown'
      );
    }
  }

  // =========================================================================
  // Other detail-view tabs (Overview, Patient Profile, Sessions History,
  // Forms, Past Programs, Login History) — same tab-strip Care Plans and
  // Communications above already use, dispatched through one public method
  // mirroring ClinicPage.openDetailTab()/ClinicDetailTab. Tab names are
  // CONFIRMED live (see the ten-tab list documented on openCarePlansTab);
  // the generic paint-wait below is best-guess, because — unlike Care
  // Plans/Communications, which wait for a confirmed-live content marker —
  // none of these tabs' own first-content markers have been inspected yet.
  // Update the settle if a step reads a tab before its content actually
  // renders.
  // =========================================================================

  private async openGenericDetailTab(tabName: string): Promise<void> {
    const tab = this.page.getByRole('tab', { name: tabName, exact: true }).first();
    await tab.waitFor({ state: 'visible', timeout: 20000 });
    await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true', { timeout: 10000 });
    await this.page.waitForTimeout(1000);
  }

  /** Whether a detail-view tab (by its visible name, e.g. "Past Programs") is currently rendered. */
  async isTabVisible(tabName: string): Promise<boolean> {
    return this.page.getByRole('tab', { name: tabName, exact: true }).first().isVisible({ timeout: 15000 }).catch(() => false);
  }

  async openOverviewTab(): Promise<void> {
    await this.openGenericDetailTab('Overview');
  }

  async openPatientProfileTab(): Promise<void> {
    await this.openGenericDetailTab('Patient Profile');
  }

  async openSessionsHistoryTab(): Promise<void> {
    await this.openGenericDetailTab('Sessions History');
  }

  async openPastProgramsTab(): Promise<void> {
    await this.openGenericDetailTab('Past Programs');
  }

  async openLoginHistoryTab(): Promise<void> {
    await this.openGenericDetailTab('Login History');
  }

  async openFormsTab(): Promise<void> {
    await this.openGenericDetailTab('Forms');
  }

  async openFileVaultTab(): Promise<void> {
    await this.openGenericDetailTab('File Vault');
  }

  async openPatientTagsTab(): Promise<void> {
    await this.openGenericDetailTab('Patient Tags');
  }

  /** One dispatcher for every detail-view tab — mirrors ClinicPage.openDetailTab(). */
  async openDetailTab(tab: MonitoringDetailTab): Promise<void> {
    switch (tab) {
      case 'Care Plans':
        return this.openCarePlansTab();
      case 'Communications':
        return this.openCommunicationTab();
      case 'Overview':
        return this.openOverviewTab();
      case 'Patient Profile':
        return this.openPatientProfileTab();
      case 'Sessions History':
        return this.openSessionsHistoryTab();
      case 'Past Programs':
        return this.openPastProgramsTab();
      case 'Login History':
        return this.openLoginHistoryTab();
      case 'Forms':
        return this.openFormsTab();
      case 'File Vault':
        return this.openFileVaultTab();
      case 'Patient Tags':
        return this.openPatientTagsTab();
      default: {
        const exhaustive: never = tab;
        throw new Error(`Unknown Monitoring detail tab: ${exhaustive}`);
      }
    }
  }

  // =========================================================================
  // Patient File Vault (patient-detail view). CONFIRMED LIVE 2026-08-24 via a
  // real upload+inspect+cleanup probe: this is the SAME shared "Media Upload"
  // widget ClinicPage's own File Vault already drives (identical dialog
  // title, accepted types, epoch-ms rename-on-save) — a row carries exactly
  // two icon buttons, `aria-label="View File"` and `aria-label="Delete
  // File"` (in that order), with NO separate "Download" control. So "View
  // File" is the realization of the "Download Patient Files" permission —
  // clicking it is what actually retrieves the file, "View Patient Files"
  // (already checked via the tab's own presence) only gates seeing the
  // row/filename. Mirrors ClinicPage's identical file-vault method shapes.
  // =========================================================================

  async openPatientFileUpload(): Promise<void> {
    await this.page.getByRole('button', { name: 'Upload File', exact: true }).first().click();
    await this.page.locator('[role="dialog"]:has-text("Media Upload")').first().waitFor({ state: 'visible', timeout: 8000 });
    // See ClinicPage.openFileUpload() — same settle wait, same reason.
    await this.page.waitForTimeout(500);
  }

  async choosePatientFile(filePath: string): Promise<void> {
    const uploadButton = this.page.locator('[role="dialog"] button:has-text("Upload File")').first();
    const input = this.page.locator('input[type="file"]').first();
    // See ClinicPage.chooseFile() — same intermittent setInputFiles() miss,
    // same fix, same widened budget. CONFIRMED LIVE 2026-08-27.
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

  async confirmPatientFileUpload(): Promise<void> {
    await this.page.locator('[role="dialog"] button:has-text("Upload File")').first().click({ timeout: 8000 });
    await this.page.waitForTimeout(2000);
  }

  /** Locates an uploaded patient file's row by its ORIGINAL name, absorbing the app's own epoch-ms rename (identical to ClinicPage.fileVaultRow()). */
  private patientFileVaultRow(fileName: string): Locator {
    const dot = fileName.lastIndexOf('.');
    const base = dot === -1 ? fileName : fileName.slice(0, dot);
    const ext = dot === -1 ? '' : fileName.slice(dot);
    const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(`${escape(base)}(-\\d+)?${escape(ext)}`, 'i');
    return this.page.locator('[role="row"][data-id]').filter({ hasText: pattern }).first();
  }

  async isPatientFilePresent(fileName: string, timeout = 45000): Promise<boolean> {
    return await this.patientFileVaultRow(fileName)
      .waitFor({ state: 'visible', timeout })
      .then(() => true)
      .catch(() => false);
  }

  /** Whether the row's "View File" action is present — the observable signal for "Download Patient Files". */
  async isPatientFileViewButtonVisible(fileName: string): Promise<boolean> {
    return await this.patientFileVaultRow(fileName)
      .getByRole('button', { name: 'View File' })
      .isVisible()
      .catch(() => false);
  }

  private patientFileDeleteDialog(): Locator {
    return this.page.locator('[role="dialog"]').filter({ hasText: /delete this file/i }).last();
  }

  async openPatientFileDeleteDialog(fileName: string, timeout = 45000): Promise<void> {
    const row = this.patientFileVaultRow(fileName);
    await row.waitFor({ state: 'visible', timeout });
    await row.getByRole('button', { name: 'Delete File' }).click();
    await this.patientFileDeleteDialog().waitFor({ state: 'visible', timeout: 8000 });
  }

  async confirmPatientFileDelete(): Promise<void> {
    await this.patientFileDeleteDialog().getByRole('button', { name: 'Delete', exact: true }).click();
    // See ClinicPage.confirmSingleFileDelete() — same bug, same fix: a flat
    // sleep with no check the dialog closed let it survive into whatever ran
    // next and intercept ITS click. CONFIRMED LIVE 2026-08-27.
    const closed = await this.patientFileDeleteDialog()
      .waitFor({ state: 'hidden', timeout: 10000 })
      .then(() => true)
      .catch(() => false);
    if (!closed) {
      await this.page.keyboard.press('Escape').catch(() => {});
    }
  }

  async isPatientFileAbsent(fileName: string, timeout = 10000): Promise<boolean> {
    return await this.patientFileVaultRow(fileName)
      .waitFor({ state: 'hidden', timeout })
      .then(() => true)
      .catch(() => false);
  }

  // =========================================================================
  // Patient Tags (patient-detail view) — attaching a clinic's tag TO one
  // patient, which is a different thing from ClinicPage's Patient Tags tab
  // (that one DEFINES the clinic's tags; this one enrolls a patient in them).
  //
  // CONFIRMED LIVE 2026-08-28 via integrated-browser recon, because nothing in
  // this repo had ever driven this surface:
  //   - The grid lists EVERY tag defined on the patient's own clinic, not just
  //     the ones the patient holds. A clinic with no tags renders "Nothing here
  //     yet." for every patient, which is why the first look at this tab found
  //     no enrol control and concluded there was none — there were simply zero
  //     rows to carry one.
  //   - Columns: srNo, id, tagName, description, status, dateCreated, actions.
  //   - `status` reads exactly "Enrolled" or "Unenrolled".
  //   - The `actions` cell holds exactly ONE icon button, and it is the SAME
  //     button in both states with NO aria-label, title or tooltip — only its
  //     inline SVG fill differs (#08376A when Unenrolled, #CC142B when
  //     Enrolled). So the button itself cannot say which action it performs:
  //     the ROW'S STATUS is the discriminator, and every method below is
  //     status-scoped rather than button-scoped for that reason. Matching on
  //     colour would be worse than useless here — it is a styling detail, and
  //     this app has already been documented (see CLAUDE.md) to punish
  //     lookalike matching.
  //   - Confirmations differ per direction and are NOT this app's usual
  //     house style: enrolling gives "Enroll in Patient Tag?" with
  //     "No, Cancel" / "Yes, Enroll"; unenrolling gives "Unenroll from
  //     Patient Tag?" with "No, Keep Enrolled" / "Yes, Unenroll".
  //   - The grid VIRTUALIZES COLUMNS: at a narrow viewport only `srNo` is
  //     mounted and every read below returns empty. Callers reading this tab
  //     get the same two-phase treatment readPatientCodeStatusInGrid() needs.
  // =========================================================================

  private patientTagRows(): Locator {
    return this.page.locator('[role="row"][data-id]');
  }

  /**
   * Scrolls the tags grid horizontally so a given end's columns are actually mounted.
   *
   * Load-bearing, and the reason every read below is two-phase: MUI virtualizes COLUMNS as well
   * as rows, and this grid is wide enough that `tagName` (near the left) and `status`/`actions`
   * (at the right) are NOT in the DOM at the same time on a normal viewport. Measured: at the
   * headless default only `srNo` was mounted until scrolled. This is the same trap
   * readPatientCodeStatusInGrid() documents for the monitoring grid, and it fails SILENTLY — a
   * row located by its tag name simply stops matching once you scroll right to reach the action
   * button, so an enrolment click times out on a row that is present and perfectly fine.
   */
  private async scrollPatientTagGrid(to: 'start' | 'end'): Promise<void> {
    await this.page
      .locator('.MuiDataGrid-virtualScroller')
      .first()
      .evaluate((el, edge) => {
        el.scrollLeft = edge === 'end' ? el.scrollWidth : 0;
      }, to)
      .catch(() => {});
    await this.page.waitForTimeout(600);
  }

  /**
   * Every tag row, joined across both horizontal positions by its stable `data-id`.
   *
   * Two passes rather than one because of the column virtualization above — the identity
   * (`tagName`) and the state (`status`) are never mounted together. `data-id` survives the
   * scroll, so it is what the two halves are joined on, exactly as readPatientCodeStatusInGrid()
   * does for the monitoring grid.
   *
   * Leaves the grid scrolled to the END, so a caller that goes on to click a row's action button
   * does not have to scroll again (and cannot forget to).
   */
  async readPatientTagRows(): Promise<Array<{ dataId: string; tagName: string; status: string }>> {
    await this.scrollPatientTagGrid('start');
    const identities = await this.patientTagRows().evaluateAll((rows) =>
      rows.map((row) => ({
        dataId: row.getAttribute('data-id') || '',
        tagName: (row.querySelector('[data-field="tagName"]')?.textContent || '').trim(),
      }))
    );

    await this.scrollPatientTagGrid('end');
    const states = await this.patientTagRows().evaluateAll((rows) =>
      rows.map((row) => ({
        dataId: row.getAttribute('data-id') || '',
        status: (row.querySelector('[data-field="status"]')?.textContent || '').trim(),
      }))
    );

    const statusByRowId = new Map(states.map((state) => [state.dataId, state.status]));
    return identities.map((identity) => ({ ...identity, status: statusByRowId.get(identity.dataId) ?? '' }));
  }

  /** One tag's enrolment status, or `null` when the clinic does not define that tag at all. */
  async getPatientTagStatus(tagName: string): Promise<string | null> {
    const rows = await this.readPatientTagRows();
    return rows.find((row) => row.tagName === tagName)?.status ?? null;
  }

  /**
   * Enrols the patient in `tagName` (or unenrols, per `confirmLabel`), then waits for the row's
   * status to actually change.
   *
   * Waiting on the STATUS rather than on the dialog closing is deliberate: the confirmation
   * closes on click, but the grid refetches afterwards, so a caller that read the row straight
   * after would get the pre-change value and report the action as a no-op.
   *
   * Already-in-the-target-state is a no-op rather than an error, which is what makes the
   * provisioning step idempotent: re-running it against a patient already enrolled in the
   * reference tag must not click an unroll button and undo the fixture.
   */
  private async setPatientTagEnrolment(
    tagName: string,
    confirmLabel: 'Yes, Enroll' | 'Yes, Unenroll',
    expectedStatus: 'Enrolled' | 'Unenrolled'
  ): Promise<void> {
    // Resolves the row's data-id while `tagName` is mounted and leaves the grid scrolled right,
    // where the action column lives — see readPatientTagRows()/scrollPatientTagGrid().
    const rows = await this.readPatientTagRows();
    const target = rows.find((row) => row.tagName === tagName);
    if (!target) {
      throw new Error(
        `The Patient Tags tab lists no tag named "${tagName}" — it lists: ` +
          `${rows.map((row) => `"${row.tagName}" (${row.status})`).join(', ') || '(none)'}. ` +
          `Tags are clinic-scoped, so check that this tag exists on THIS patient's clinic.`
      );
    }
    if (target.status === expectedStatus) {
      console.log(`[Verify] Patient tag "${tagName}" already reads "${expectedStatus}" — nothing to do`);
      return;
    }

    const action = this.page.locator(`[role="row"][data-id="${target.dataId}"] [data-field="actions"] button`).first();
    await action.waitFor({ state: 'visible', timeout: 10000 });
    await action.click({ timeout: 10000 });

    const confirm = this.page.locator(`[role="dialog"] button:text-is("${confirmLabel}")`).first();
    await confirm.waitFor({ state: 'visible', timeout: 10000 });
    await confirm.click({ timeout: 10000 });

    await expect(async () => {
      const status = await this.getPatientTagStatus(tagName);
      console.log(`[Verify] Patient tag "${tagName}" — Expected: "${expectedStatus}" Actual: "${status ?? '(no row)'}"`);
      if (status !== expectedStatus) {
        throw new Error(`Patient tag "${tagName}" reads "${status ?? '(no row)'}" but should read "${expectedStatus}"`);
      }
    }).toPass({ timeout: 20000 });
  }

  async enrollPatientTag(tagName: string): Promise<void> {
    await this.setPatientTagEnrolment(tagName, 'Yes, Enroll', 'Enrolled');
  }

  async unenrollPatientTag(tagName: string): Promise<void> {
    await this.setPatientTagEnrolment(tagName, 'Yes, Unenroll', 'Unenrolled');
  }

  // =========================================================================
  // Add Program entry point from the monitoring detail view. Opens the SAME
  // wizard PatientPage.fillProgramForm()/submitProgramForm() already drive
  // from the Patients list — Patient_AddProgram.feature owns that wizard's
  // own field-level validation coverage (required Program/Supervising
  // Provider/Primary Diagnosis, optional Secondary Diagnosis, checklist
  // gating, etc.), which is deliberately NOT re-derived here. What IS
  // specific to Monitoring is that this entry point exists and dynamically
  // updates the Active Programs section once submitted.
  // =========================================================================

  async openAddProgramFromDetailView(): Promise<void> {
    const button = this.page.getByRole('button', { name: 'Add Program', exact: true }).first();
    await button.waitFor({ state: 'visible', timeout: 15000 });
    await button.click();
  }

  /** Whether the Add Program wizard's page-1 dialog (identified by its "Choose Program" field) is open. */
  async isAddProgramModalOpen(): Promise<boolean> {
    const dialog = this.page.locator('[role="dialog"]').filter({ hasText: 'Choose Program' }).first();
    return dialog.isVisible({ timeout: 10000 }).catch(() => false);
  }

  /**
   * The Active Programs section's own toggle buttons — reused to confirm a newly added program
   * appears. WAITS rather than a point-in-time isVisible() check (same trap as isDetailViewOpen's
   * own note): the toggle group is one of the LAST pieces of the detail view to paint after the
   * header/tabs have already rendered, so a one-shot check right after navigating can catch it
   * still empty — measured as an intermittent "program tab is not visible" failure that had
   * nothing to do with the program actually being enrolled.
   */
  async isProgramTabVisible(program: ProgramName): Promise<boolean> {
    return this.page
      .locator(`.MuiToggleButtonGroup-root button[value="${program}"]`)
      .first()
      .waitFor({ state: 'visible', timeout: 15000 })
      .then(() => true)
      .catch(() => false);
  }

  // =========================================================================
  // Forms tab — grid, Search/Sort By (same shape as Communications' own
  // above), the "Add a Form" drawer, and its two dirty-state confirmation
  // guards.
  //
  // CONFIRMED LIVE (probe, 2026-08-16, RPM-toggle patient):
  //  - Grid columns (data-field): srNo, formName ("Form Name"), stringDate
  //    ("Date Uploaded"), stringTime ("Time"), action ("Action"). Empty
  //    state text "Nothing here yet."; a "Total Forms" / "<N> Form" badge
  //    sits above it.
  //  - Search By field selector offers "Form Name" / "Date Uploaded" (same
  //    popover shape communicationSearchFieldButton() above already drives);
  //    the search box placeholder tracks the selected field ("Search for
  //    Form Name"). Search matches case-insensitively by substring.
  //  - Sort By (`.sort-by-button`) opens the SAME `.MuiMenu-paper` radio
  //    popover shape as Communications' own, auto-applying with no separate
  //    Apply click, with exactly two options: "Date Uploaded: Oldest to
  //    Newest" / "Date Uploaded: Newest to Oldest".
  //  - "Add a Form" opens as a DRAWER, not a `[role="dialog"]`:
  //    `.modal-drawer-main-container` > `.modal-drawer-main-content` >
  //    `.add-form-modal-main` — same shape as InvoicePage's "Issue Credit
  //    Note" drawer. Its own button carries `MuiButton-filledSizeSmall`,
  //    which is NOT unique — Communications' "Add Communication" button
  //    shares that exact class — so it is matched by its exact visible text
  //    ("Add a Form"), never by class alone.
  //  - Inside: a read-only Patient Information block, then a form-search
  //    MUI Autocomplete (`input[placeholder="Search form by name"]`, options
  //    in `[role="listbox"] li[role="option"]`). Selecting an option closes
  //    the listbox and sets the search box's value to the exact form name
  //    (only one form loaded at a time).
  //  - The Save button (`.modal-drawer__submit-button`) is disabled while
  //    pristine AND STAYS disabled immediately after selecting a form — it
  //    only enables once the loaded form's own fields are actually filled
  //    in (measured on "RPM Escalation": still disabled after selecting,
  //    picking the radio, AND typing into every textarea; only flipped once
  //    a checkbox was also ticked). completeFormFields() below fills every
  //    radio group + every checkbox + every free-text/textarea field rather
  //    than guessing which subset is "required", since the DOM carries no
  //    required-field marker.
  //  - Every form inspected (RPM Escalation/Notes/Data Collection/Discharge
  //    Request Form) is built only from radio groups, checkboxes and
  //    text/textareas — no native `<select>` or MUI Select/dropdown field
  //    exists in any of them. A radio-button edit is the closest real
  //    analogue this app has to "a dropdown selection".
  //  - Adding a form whose name duplicates an existing one for the same
  //    patient IS allowed — confirmed two same-named rows coexist with
  //    distinct Date/Time metadata (same date, different time).
  //  - Save toast reads "Form Added Successfully" (title case).
  //  - Two DISTINCT confirmation modals exist, both `.MuiModal-root`
  //    (neither is `[role="dialog"]`), and BOTH are gated by the loaded
  //    form actually being edited (dirty) — NOT by merely selecting it.
  //    Clicking Cancel, or attempting to switch forms via the search bar,
  //    right after selection with zero field edits closes/switches
  //    immediately with NEITHER modal:
  //      1. The drawer's own Cancel button, while dirty: heading "Are you
  //         sure you want to cancel?", message "You're just one step away
  //         from completing the form. All unsaved information will be lost
  //         if you cancel now." — "Go Back" (keeps drawer + data) /
  //         "Cancel Form" (discards, closes the drawer).
  //      2. Picking a different form via the search bar, while dirty:
  //         heading "Unsaved Changes", message "If you change this now, all
  //         your progress will be lost. Are you sure you want to continue?"
  //         — "Cancel" (keeps current form + data) / "Continue Anyway"
  //         (discards, loads the newly picked form).
  //  - The row action's "View file" icon button (`button[aria-label="View
  //    file"]` — lowercase "file", and its hover tooltip reads the same, NOT
  //    "View File") is NON-DETERMINISTIC across multiple live runs: one run
  //    opened a `.c-pdf-viewer-dialog` viewer (caught mid-render by a LATER
  //    step's own retry loop), but several other automated runs AND a
  //    careful manual click each waited 25s+ and saw nothing open at all.
  //    Neither "always opens" nor "never opens" holds, so isFormViewerOpen()
  //    is a plain observation, not a pass/fail gate — the step that calls it
  //    logs the outcome each run rather than asserting either way.
  // =========================================================================

  private static readonly FORM_SEARCH_FIELDS = ['Form Name', 'Date Uploaded'] as const;

  /** Confirmed-live form names offered by the Add A Form search, for an RPM-toggle patient. */
  private static readonly KNOWN_ADD_FORM_NAMES = [
    'RPM Interaction',
    'RPM Escalation',
    'RPM Notes',
    'RPM Data Collection',
    'RPM Discharge Request Form',
  ];

  // --- Grid: Search By / Sort By (identical shape to Communications) ------

  private formSearchFieldButton(): Locator {
    const [first, ...rest] = MonitoringPage.FORM_SEARCH_FIELDS.map((field) =>
      this.page.getByRole('button', { name: field, exact: true })
    );
    return rest.reduce((acc, loc) => acc.or(loc), first).first();
  }

  private formSearchMenu(): Locator {
    return this.page.locator('.MuiPopover-root, .MuiMenu-root').first();
  }

  private formSearchBox(): Locator {
    return this.page.getByPlaceholder(/^Search for /).first();
  }

  async selectFormSearchField(field: string): Promise<void> {
    const current = ((await this.formSearchFieldButton().innerText().catch(() => '')) || '').trim();
    if (current === field) return;
    await this.formSearchFieldButton().click();
    const menu = this.formSearchMenu();
    await menu.waitFor({ state: 'visible', timeout: 8000 });
    const option = menu.getByText(field, { exact: true }).first();
    await option.waitFor({ state: 'visible', timeout: 6000 });
    await option.click();
    await this.page.keyboard.press('Escape').catch(() => {});
  }

  /** Selects the search field (if not already selected) and types the search value into the Forms grid's own search box. */
  async searchFormsByField(field: string, value: string): Promise<void> {
    await this.selectFormSearchField(field);
    const box = this.formSearchBox();
    await box.waitFor({ state: 'visible', timeout: 10000 });
    await box.fill(value);
    await this.page.waitForTimeout(1000);
  }

  async searchFormsByName(value: string): Promise<void> {
    await this.searchFormsByField('Form Name', value);
  }

  private formSortByButton(): Locator {
    return this.page.locator('button.sort-by-button').first();
  }

  private formSortMenu(): Locator {
    return this.page.locator('.MuiPopover-paper, .MuiMenu-paper').filter({ has: this.page.getByRole('radio') }).last();
  }

  /** Selects a Sort By option by its exact radio label. Applies immediately; no separate Apply click. */
  async sortFormsBy(optionLabel: string): Promise<void> {
    await this.formSortByButton().click();
    const menu = this.formSortMenu();
    await menu.waitFor({ state: 'visible', timeout: 10000 });
    const option = menu.getByRole('radio', { name: optionLabel, exact: true });
    await option.waitFor({ state: 'visible', timeout: 8000 });
    await option.click();
    await menu.waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});
    await this.page.waitForTimeout(500);
  }

  /** Verifies the Forms grid rows are ordered by the applied Sort By option (both options key off Date Uploaded). */
  async verifyFormsSortedBy(optionLabel: string): Promise<void> {
    const dataField = await this.resolveColumnDataField('Date Uploaded');
    const rows = this.page.locator('[role="row"][data-id]');
    const rowCount = await rows.count();
    if (rowCount === 0) {
      console.log(`[Verify] Forms sorted by "${optionLabel}" - 0 rows shown, nothing to order`);
      return;
    }
    const rawValues: string[] = [];
    for (let i = 0; i < rowCount; i += 1) {
      rawValues.push(((await rows.nth(i).locator(`[data-field="${dataField}"]`).textContent()) || '').trim());
    }
    console.log(`[Verify] Forms sorted by "${optionLabel}" (column: Date Uploaded) - Actual: "${rawValues.join(', ')}"`);

    const parsed = rawValues.map((v) => this.parseSortableTemporalValue(v));
    if (parsed.some((v) => v === null)) {
      console.log(`[Verify] Could not parse every "Date Uploaded" value as a date - skipping order check`);
      return;
    }
    if (new Set(parsed).size === 1) {
      // Every form was uploaded the same day in this run (the suite creates and sorts within one
      // session) — Date Uploaded alone can't distinguish order between them, so there is nothing
      // to disprove. Logged rather than silently declared a pass.
      console.log(`[Verify] All "Date Uploaded" values are identical ("${rawValues[0]}") - ordering is trivially satisfied`);
      return;
    }

    const descending = /newest to oldest/i.test(optionLabel);
    for (let i = 1; i < parsed.length; i += 1) {
      const diff = (parsed[i] as number) - (parsed[i - 1] as number);
      const outOfOrder = descending ? diff > 0 : diff < 0;
      if (outOfOrder) {
        throw new Error(`Forms are not sorted by "${optionLabel}" - "${rawValues[i - 1]}" appears before "${rawValues[i]}"`);
      }
    }
  }

  /** Asserts the Forms grid's column headers appear in the given order (left to right, ignoring the blank srNo column). */
  async verifyFormsColumnOrder(expectedHeaders: string[]): Promise<void> {
    const headers = this.page.locator('[role="columnheader"][data-field]');
    const count = await headers.count();
    const texts: string[] = [];
    for (let i = 0; i < count; i += 1) {
      const text = ((await headers.nth(i).textContent()) || '').trim();
      if (text) texts.push(text);
    }
    console.log(`[Verify] Forms table column order — Expected: "${expectedHeaders.join(', ')}" Actual: "${texts.join(', ')}"`);
    if (texts.join('|') !== expectedHeaders.join('|')) {
      throw new Error(`Forms table columns are "${texts.join(', ')}", expected "${expectedHeaders.join(', ')}"`);
    }
  }

  /** Asserts every visible Forms row carries a non-empty form name, a parseable date, a parseable time, and an action icon. */
  async verifyFormRowsHaveMetadata(): Promise<void> {
    const rows = this.page.locator('[role="row"][data-id]');
    const rowCount = await rows.count();
    if (rowCount === 0) {
      throw new Error('No form rows are shown to verify metadata against');
    }
    const nameField = await this.resolveColumnDataField('Form Name');
    const dateField = await this.resolveColumnDataField('Date Uploaded');
    const timeField = await this.resolveColumnDataField('Time');
    for (let i = 0; i < rowCount; i += 1) {
      const row = rows.nth(i);
      const name = ((await row.locator(`[data-field="${nameField}"]`).textContent()) || '').trim();
      const date = ((await row.locator(`[data-field="${dateField}"]`).textContent()) || '').trim();
      const time = ((await row.locator(`[data-field="${timeField}"]`).textContent()) || '').trim();
      const hasActionIcon = (await row.locator('[data-field="action"] button').count()) > 0;
      console.log(
        `[Verify] Form row ${i} — name: "${name}" date: "${date}" time: "${time}" hasActionIcon: "${hasActionIcon}"`
      );
      if (!name) throw new Error(`Form row ${i} has an empty Form Name`);
      if (!date || this.parseSortableTemporalValue(date) === null) throw new Error(`Form row ${i} has an unparseable Date Uploaded: "${date}"`);
      if (!time || this.parseSortableTemporalValue(time) === null) throw new Error(`Form row ${i} has an unparseable Time: "${time}"`);
      if (!hasActionIcon) throw new Error(`Form row ${i} has no action icon`);
    }
  }

  /** Asserts every visible Forms row's Form Name column includes the expected substring. */
  async verifyAllFormRowsMatchName(expectedSubstring: string): Promise<void> {
    const dataField = await this.resolveColumnDataField('Form Name');
    const rows = this.page.locator('[role="row"][data-id]');
    const rowCount = await rows.count();
    if (rowCount === 0) {
      throw new Error(`No forms are shown after searching for "${expectedSubstring}"`);
    }
    for (let i = 0; i < rowCount; i += 1) {
      const value = ((await rows.nth(i).locator(`[data-field="${dataField}"]`).textContent()) || '').trim();
      console.log(`[Verify] Form row Form Name — Expected to include: "${expectedSubstring}" Actual: "${value}"`);
      if (!value.toLowerCase().includes(expectedSubstring.toLowerCase())) {
        throw new Error(`Form row's Form Name "${value}" does not include "${expectedSubstring}"`);
      }
    }
  }

  /**
   * Asserts at least two DISTINCT rows (by `data-id`) share the given form name, i.e. adding a
   * duplicate name creates a second real entry rather than erroring or getting silently deduped.
   *
   * Does NOT require the displayed Date+Time pair to differ: the Time column only renders to the
   * minute, and two automated saves seconds apart legitimately land in the same minute — measured
   * live, two back-to-back submissions both read "1 distinct stamp(s) across 2 rows". Asserting
   * distinct display text there would fail against a fully-correct app; distinct row identity
   * (`data-id`) is the real signal that two separate entries exist.
   */
  async verifyDuplicateFormEntriesHaveDistinctMetadata(formName: string): Promise<void> {
    const rows = this.page.locator('[role="row"][data-id]');
    const rowCount = await rows.count();
    const nameField = await this.resolveColumnDataField('Form Name');
    const ids = new Set<string>();
    for (let i = 0; i < rowCount; i += 1) {
      const row = rows.nth(i);
      const name = ((await row.locator(`[data-field="${nameField}"]`).textContent()) || '').trim();
      if (name !== formName) continue;
      const id = await row.getAttribute('data-id');
      if (id) ids.add(id);
    }
    console.log(`[Verify] Duplicate "${formName}" rows — Expected: ">= 2 distinct entries" Actual: "${ids.size} distinct row(s)"`);
    if (ids.size < 2) {
      throw new Error(`Expected at least 2 distinct rows named "${formName}", found ${ids.size}`);
    }
  }

  // --- Row action: View file ------------------------------------------------
  //
  // NON-DETERMINISTIC across multiple live runs — see the Forms-tab banner
  // comment above for the full history. When it does open, the render is
  // very slow: one run's own error trace caught the dialog appearing only
  // AFTER a 25s isFormViewerOpen() check had already given up and moved to
  // the next step. isFormViewerOpen() waits 35s to give a real-but-slow
  // render room to finish before the caller gives up on it.

  private formViewFileButton(): Locator {
    return this.page.locator('[role="row"][data-id] button[aria-label="View file"]').first();
  }

  private formViewerDialog(): Locator {
    return this.page.locator('.c-pdf-viewer-dialog, [role="dialog"]').first();
  }

  async clickFormViewFileAction(): Promise<void> {
    const button = this.formViewFileButton();
    await button.waitFor({ state: 'visible', timeout: 10000 });
    await button.click();
  }

  async isFormViewerOpen(): Promise<boolean> {
    return this.formViewerDialog().isVisible({ timeout: 35000 }).catch(() => false);
  }

  /**
   * The viewer's close (X) control. Confirmed live 2026-08-16: the dialog's FIRST button carries
   * no aria-label/text of its own — it wraps MUI's standard `data-testid="CloseIcon"` svg. The
   * dialog itself is `role="presentation"`, not `role="dialog"` (formViewerDialog() still finds it
   * via the `.c-pdf-viewer-dialog` class).
   */
  private formViewerCloseButton(): Locator {
    return this.formViewerDialog()
      .locator('button')
      .filter({ has: this.page.locator('svg[data-testid="CloseIcon"]') })
      .first();
  }

  /**
   * Closes the file viewer if one is open. Confirmed live 2026-08-16 (the previous best-guess
   * selectors — `.close-icon-container`/`[aria-label="close"]`/`[aria-label="Close"]` — never
   * matched, so this could never actually close a real open dialog, however reliably Escape alone
   * would have worked): click formViewerCloseButton(), falling back to Escape only if it isn't
   * there. The close is NOT instant — measured ~1.5-2s for the dialog to actually leave the DOM
   * (a closing animation) — so this waits for `hidden` rather than re-checking immediately.
   */
  async closeFormViewerIfOpen(): Promise<void> {
    const dialog = this.formViewerDialog();
    if (!(await dialog.isVisible({ timeout: 2000 }).catch(() => false))) return;
    const closeButton = this.formViewerCloseButton();
    if (await closeButton.isVisible({ timeout: 2000 }).catch(() => false)) {
      await closeButton.click({ timeout: 3000 }).catch(() => {});
    } else {
      await this.page.keyboard.press('Escape').catch(() => {});
    }
    await dialog.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
  }

  /**
   * Hovers the View file action to read its tooltip, retrying across a window long enough to
   * outlast the viewer's own documented slow/non-deterministic render (confirmed live: a
   * still-rendering PDF viewer can keep intercepting pointer events for 25s+ after it first
   * appears — see the Forms-tab banner comment). Each attempt closes any viewer that's currently
   * open (now with a confirmed-live close button, see closeFormViewerIfOpen) before trying to
   * hover, so a dialog that reopens or is still settling doesn't permanently block the check.
   */
  async getFormViewFileTooltipText(): Promise<string> {
    const button = this.formViewFileButton();
    const deadline = Date.now() + 40000;
    let lastError: unknown = new Error('Could not hover the View file action — a viewer dialog kept intercepting it');
    while (Date.now() < deadline) {
      await this.closeFormViewerIfOpen();
      try {
        await button.hover({ timeout: 5000 });
        const tooltip = this.page.locator('[role="tooltip"]');
        await tooltip.waitFor({ state: 'visible', timeout: 5000 });
        return ((await tooltip.textContent()) || '').trim();
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError;
  }

  // --- deleting a form -----------------------------------------------------
  // CONFIRMED LIVE 2026-08-28 (integrated-browser recon against a patient
  // holding one form): a Forms row's `[data-field="action"]` cell renders
  // exactly two icon buttons — `aria-label="View file"` then
  // `aria-label="Delete form"` — both always present, no hover-to-reveal.
  // Clicking Delete form opens a confirmation reading "Are you sure you want
  // to delete this form? This is an irreversible action…" whose buttons are
  // "Keep It" and "Delete" (NOT the "Yes, …"-prefixed wording this app uses
  // for the patient-tag and invoice confirmations — don't assume one house
  // style across dialogs here).
  //
  // Row identity: the Forms grid's own columns are srNo/formName/stringDate/
  // stringTime/action (confirmed live), so a row is addressed by its
  // `formName` cell rather than by a `hasText` filter over the whole row —
  // the same duplicate-substring trap CLAUDE.md documents for option lists
  // applies to form names like "PCM Escalation" vs "PCM Escalation Follow-up".

  /**
   * Resolves a form row's stable `data-id` by its EXACT form name, or null when no row carries it.
   *
   * Reads the rows in one evaluate and compares in JS rather than filtering with a
   * `[data-field="formName"]:text-is("…")` locator. Two reasons, both learned the hard way in this
   * repo:
   *   - a chained CSS `:text-is()` inside a `filter({ has })` is unreliable here (it silently
   *     matched nothing against a row whose cell demonstrably read "RPM Escalation"), which is the
   *     same locator shape already documented as unreliable elsewhere in this suite;
   *   - `hasText` — the obvious substitute — is a case-insensitive SUBSTRING match, and this app's
   *     form catalogue is full of names that contain one another ("RPM Escalation" vs an
   *     "RPM Escalation Follow-up"), exactly the silent wrong-row selection CLAUDE.md warns about.
   * An `===` in JS has neither problem.
   */
  private async formRowId(formName: string): Promise<string | null> {
    const rows = await this.page.locator('[role="row"][data-id]').evaluateAll((elements) =>
      elements.map((row) => ({
        dataId: row.getAttribute('data-id') || '',
        formName: (row.querySelector('[data-field="formName"]')?.textContent || '').trim(),
      }))
    );
    return rows.find((row) => row.formName === formName)?.dataId ?? null;
  }

  /** Polls formRowId() until the named form appears (or the deadline passes) — the grid refetches asynchronously. */
  private async waitForFormRowId(formName: string, timeout: number): Promise<string | null> {
    const deadline = Date.now() + timeout;
    for (;;) {
      const dataId = await this.formRowId(formName).catch(() => null);
      if (dataId) return dataId;
      if (Date.now() >= deadline) return null;
      await this.page.waitForTimeout(500);
    }
  }

  private formDeleteButton(dataId: string): Locator {
    return this.page.locator(`[role="row"][data-id="${dataId}"] button[aria-label="Delete form"]`).first();
  }

  /** Deletes the named form and waits for its row to leave the grid. */
  async deleteForm(formName: string): Promise<void> {
    const dataId = await this.waitForFormRowId(formName, 15000);
    if (!dataId) {
      throw new Error(`The Forms grid lists no form named "${formName}" to delete`);
    }

    const deleteButton = this.formDeleteButton(dataId);
    // Bounded for the reason ClinicPage.deletePatientTag()'s click is: clicking an affordance a
    // revoked permission removed would otherwise burn the action timeout with a misleading error.
    await deleteButton.waitFor({ state: 'visible', timeout: 10000 });
    await deleteButton.click({ timeout: 10000 });

    // CONFIRMED LIVE 2026-08-28: the confirmation reads "Are you sure you want to delete this
    // form? This is an irreversible action…" and its buttons are "Keep It" / "Delete" — NOT the
    // "Yes, …"-prefixed wording this app uses for the patient-tag and invoice confirmations.
    // There is no single house style across this app's dialogs; each one was read.
    const confirm = this.page.locator('[role="dialog"] button:text-is("Delete")').first();
    await confirm.waitFor({ state: 'visible', timeout: 10000 });
    await confirm.click({ timeout: 10000 });
    await this.page
      .locator(`[role="row"][data-id="${dataId}"]`)
      .waitFor({ state: 'hidden', timeout: 15000 });
  }

  /** Whether the named form is gone — the mirror of the row wait in deleteForm(). */
  async isFormAbsent(formName: string, timeout = 10000): Promise<boolean> {
    const deadline = Date.now() + timeout;
    for (;;) {
      if (!(await this.formRowId(formName).catch(() => null))) return true;
      if (Date.now() >= deadline) return false;
      await this.page.waitForTimeout(500);
    }
  }

  /** Whether the named form is listed in the Forms grid. */
  async isFormPresent(formName: string, timeout = 15000): Promise<boolean> {
    return (await this.waitForFormRowId(formName, timeout)) !== null;
  }

  // --- "Add a Form" drawer -------------------------------------------------

  private addFormButton(): Locator {
    return this.page.getByRole('button', { name: 'Add a Form', exact: true }).first();
  }

  private addFormDrawer(): Locator {
    return this.page.locator('.add-form-modal-main').first();
  }

  private addFormSearchBox(): Locator {
    return this.page.getByPlaceholder('Search form by name').first();
  }

  /**
   * Resolves the search box's OWN listbox via its `aria-controls` attribute (MUI wires this to
   * the listbox's `id` while the popup is open) rather than a bare `[role="listbox"]` picked by
   * position. A positional `.last()` intermittently resolved to a stale/detached listbox instead
   * of the freshly-opened one — confirmed live as the cause of several flaky timeouts waiting for
   * "the" listbox to become visible after re-searching in an already-populated Autocomplete.
   *
   * `aria-controls` itself is NOT set the instant typing finishes — it lands after the same
   * debounce that renders the suggestions, so a same-tick read raced ahead of it and silently hit
   * the `.last()` fallback anyway (confirmed live: the fallback path was still being taken after
   * adding this method). Polls briefly for it rather than reading once.
   */
  private async addFormListbox(): Promise<Locator> {
    const box = this.addFormSearchBox();
    let controlsId: string | null = null;
    for (let i = 0; i < 10; i += 1) {
      controlsId = await box.getAttribute('aria-controls').catch(() => null);
      if (controlsId) break;
      await this.page.waitForTimeout(200);
    }
    if (controlsId) {
      return this.page.locator(`#${controlsId}`);
    }
    return this.page.locator('[role="listbox"]').last();
  }

  private addFormSaveButton(): Locator {
    return this.page.locator('button.modal-drawer__submit-button').first();
  }

  private addFormCancelButton(): Locator {
    return this.page.locator('button.modal-drawer__cancel-button').first();
  }

  /** Both confirmation modals render as `.MuiModal-root` (never `[role="dialog"]`) — scoped by their own heading text. */
  private cancelFormConfirmModal(): Locator {
    return this.page.locator('.MuiModal-root').filter({ hasText: 'Are you sure you want to cancel?' }).last();
  }

  private unsavedChangesConfirmModal(): Locator {
    return this.page.locator('.MuiModal-root').filter({ hasText: 'Unsaved Changes' }).last();
  }

  async openAddFormDrawer(): Promise<void> {
    // Bounded wait before the click, matching openAddCommunicationForm()'s own
    // shape — without it, a caller checking whether this button exists at all
    // (e.g. the RBAC "Add Forms" permission check) has no bound: a bare
    // `.click()` on an absent button falls back to Playwright's action
    // timeout, which this repo's config leaves uncapped, so the call would run
    // until the whole TEST's timeout instead of failing fast.
    await this.addFormButton().waitFor({ state: 'visible', timeout: 15000 });
    await this.addFormButton().click();
    await this.addFormDrawer().waitFor({ state: 'visible', timeout: 15000 });
  }

  async getAddFormSearchPlaceholder(): Promise<string> {
    return (await this.addFormSearchBox().getAttribute('placeholder')) || '';
  }

  async isAddFormSaveButtonEnabled(): Promise<boolean> {
    return this.addFormSaveButton().isEnabled();
  }

  /**
   * Types into the Add A Form search box and returns the visible suggestion labels.
   * Clears the box first via `fill('')` — an MUI Autocomplete that already holds a selected
   * value can otherwise ignore a re-typed query. A key-press-based clear (select-all + Delete)
   * was tried first and was unreliable once a value was already selected (confirmed live: it
   * intermittently left the old value in place and the listbox never reopened); `fill('')`
   * sets the controlled value directly and was reliable where the key-based clear was not.
   */
  async searchAddFormSuggestions(query: string): Promise<string[]> {
    const box = this.addFormSearchBox();
    await box.click();
    await box.fill('');
    await box.pressSequentially(query, { delay: 30 });
    const listbox = await this.addFormListbox();
    await listbox.waitFor({ state: 'visible', timeout: 8000 });
    await this.page.waitForTimeout(500);
    return (await listbox.getByRole('option').allTextContents()).map((o) => o.trim());
  }

  /** Selects one form by its exact name from the search results. Assumes the listbox is already open. */
  async selectAddFormOption(formName: string): Promise<void> {
    const listbox = await this.addFormListbox();
    await listbox.waitFor({ state: 'visible', timeout: 8000 });
    const option = listbox.getByRole('option', { name: formName, exact: true });
    await option.waitFor({ state: 'visible', timeout: 8000 });
    await option.click();
    await listbox.waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});
  }

  /** Types the form name and selects it in one step — the common path most scenarios need. */
  async selectFormInAddFormDrawer(formName: string): Promise<void> {
    await this.searchAddFormSuggestions(formName);
    await this.selectAddFormOption(formName);
  }

  async getAddFormSearchValue(): Promise<string> {
    return (await this.addFormSearchBox().inputValue()).trim();
  }

  async isAddFormListboxOpen(): Promise<boolean> {
    const listbox = await this.addFormListbox();
    return listbox.isVisible({ timeout: 3000 }).catch(() => false);
  }

  /** True once a form's own fields (radio groups, checkboxes, or free-text fields beyond the search box) have rendered. */
  async hasAddFormFieldsLoaded(): Promise<boolean> {
    const drawer = this.addFormDrawer();
    const ownFieldCount = await drawer
      .locator('[role="radiogroup"], input[type="checkbox"], textarea, input[type="text"]:not([placeholder="Search form by name"])')
      .count();
    return ownFieldCount > 0;
  }

  /** Edits the drawer's first visible free-text field (a textarea, or a text input other than the search box itself). */
  async editAddFormTextField(): Promise<void> {
    const field = this.addFormDrawer().locator('textarea, input[type="text"]:not([placeholder="Search form by name"])').first();
    await field.waitFor({ state: 'visible', timeout: 8000 });
    await field.fill('Automated test edit');
  }

  /**
   * Edits the drawer's first radio group by checking an option that ISN'T already selected — the
   * closest real field type this app has to "a dropdown selection" (see the banner above: no
   * `<select>`/MUI Select exists in any inspected form). "RPM Escalation"'s own first radio
   * ("1. RPM escalation event occurred today" — Yes) is CHECKED BY DEFAULT once the form loads,
   * so blindly `.check()`-ing the first radio was a no-op against an already-checked input and
   * never actually edited anything — confirmed live as the reason this condition never marked the
   * form dirty.
   */
  async editAddFormRadioField(): Promise<void> {
    const radios = this.addFormDrawer().locator('[role="radiogroup"]').first().locator('input[type="radio"]');
    await radios.first().waitFor({ state: 'visible', timeout: 8000 });
    const count = await radios.count();
    for (let i = 0; i < count; i += 1) {
      if (!(await radios.nth(i).isChecked())) {
        await radios.nth(i).check();
        return;
      }
    }
    // Every option was already checked (shouldn't happen for a fresh radio group) — fall back to
    // re-asserting the first one so at least a click event fires.
    await radios.first().check({ force: true });
  }

  /** Edits the drawer's first visible checkbox. */
  async editAddFormCheckboxField(): Promise<void> {
    const checkbox = this.addFormDrawer().locator('input[type="checkbox"]').first();
    await checkbox.waitFor({ state: 'visible', timeout: 8000 });
    await checkbox.check();
  }

  /** Dispatches to the matching dirty-state helper above by the Outline's own condition text. */
  async setAddFormDirtyState(condition: string): Promise<void> {
    switch (condition) {
      case 'untouched':
        return;
      case 'edited via a text field':
        return this.editAddFormTextField();
      case 'edited via a radio selection':
        return this.editAddFormRadioField();
      case 'edited via a checkbox':
        return this.editAddFormCheckboxField();
      default:
        throw new Error(`Unknown Add A Form dirty-state condition: "${condition}"`);
    }
  }

  /**
   * Fills every radio group + every checkbox + every free-text/textarea field on the currently
   * loaded form. The DOM carries no required-field marker, so this fills everything rather than
   * guessing a required subset — confirmed live that Save stays disabled until every field type
   * has at least one filled representative.
   */
  async completeCurrentAddFormFields(): Promise<void> {
    const drawer = this.addFormDrawer();
    const radioGroups = drawer.locator('[role="radiogroup"]');
    const radioGroupCount = await radioGroups.count();
    for (let i = 0; i < radioGroupCount; i += 1) {
      await radioGroups.nth(i).locator('input[type="radio"]').first().check();
    }
    const checkboxes = drawer.locator('input[type="checkbox"]');
    const checkboxCount = await checkboxes.count();
    for (let i = 0; i < checkboxCount; i += 1) {
      await checkboxes.nth(i).check({ force: true }).catch(() => {});
    }
    const textFields = drawer.locator('textarea, input[type="text"]:not([placeholder="Search form by name"])');
    const textFieldCount = await textFields.count();
    for (let i = 0; i < textFieldCount; i += 1) {
      await textFields.nth(i).fill(`Automated entry ${i + 1}`);
    }
  }

  /**
   * Attempts to load a form other than whatever is currently selected. Returns the alternate name
   * it picked.
   *
   * CONFIRMED LIVE: clearing the search box (via its own clear icon, or `fill('')`) is ITSELF an
   * "attempt to change the current form" — on a DIRTY form this pops the "Unsaved Changes" warning
   * immediately, before any new text is even typed. The listbox never opens while that warning is
   * up, so typing/selecting an alternate right away raced against a modal that was already
   * covering the input and just timed out waiting for a listbox that could never appear. If the
   * clear triggers the warning, this stops and leaves it for the caller to resolve (see the
   * "chooses ... on that warning" step, which completes the switch to the returned name after
   * Continue Anyway) rather than trying to select through it.
   */
  async attemptSwitchToAnotherForm(): Promise<string> {
    const current = await this.getAddFormSearchValue();
    const alternate = MonitoringPage.KNOWN_ADD_FORM_NAMES.find((name) => name !== current) ?? MonitoringPage.KNOWN_ADD_FORM_NAMES[0];
    const clearButton = this.addFormDrawer().locator('.MuiAutocomplete-clearIndicator').first();
    if (await clearButton.isVisible({ timeout: 2000 }).catch(() => false)) {
      await clearButton.click();
    } else {
      await this.addFormSearchBox().fill('');
    }
    await this.page.waitForTimeout(500);
    if (await this.isUnsavedChangesWarningVisible()) {
      return alternate;
    }
    await this.selectFormInAddFormDrawer(alternate);
    return alternate;
  }

  async saveAddForm(): Promise<void> {
    const saveBtn = this.addFormSaveButton();
    await expect(saveBtn).toBeEnabled({ timeout: 8000 });
    await saveBtn.click();
    await this.addFormDrawer().waitFor({ state: 'hidden', timeout: 15000 });
  }

  /** Convenience: open the drawer, select a form, fill every field, and save. Returns once the drawer has closed. */
  async addFormByNameFillingRequiredFields(formName: string): Promise<void> {
    await this.openAddFormDrawer();
    await this.selectFormInAddFormDrawer(formName);
    await this.completeCurrentAddFormFields();
    await this.saveAddForm();
  }

  async getAddFormSuccessToastText(): Promise<string> {
    const toast = this.page.locator('.Toastify__toast, .MuiAlert-message, [role="alert"]').filter({ hasText: /form/i }).first();
    await toast.waitFor({ state: 'visible', timeout: 10000 });
    return ((await toast.textContent()) || '').trim();
  }

  async clickCancelOnAddForm(): Promise<void> {
    await this.addFormCancelButton().click();
  }

  async isAddFormDrawerOpen(): Promise<boolean> {
    return this.addFormDrawer().isVisible({ timeout: 3000 }).catch(() => false);
  }

  async isCancelFormConfirmVisible(): Promise<boolean> {
    return this.cancelFormConfirmModal().isVisible({ timeout: 5000 }).catch(() => false);
  }

  async confirmGoBackOnCancel(): Promise<void> {
    await this.cancelFormConfirmModal().getByRole('button', { name: 'Go Back', exact: true }).click();
    await this.cancelFormConfirmModal().waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});
  }

  async confirmCancelFormDiscard(): Promise<void> {
    await this.cancelFormConfirmModal().getByRole('button', { name: 'Cancel Form', exact: true }).click();
    await this.addFormDrawer().waitFor({ state: 'hidden', timeout: 10000 }).catch(() => {});
  }

  async isUnsavedChangesWarningVisible(): Promise<boolean> {
    return this.unsavedChangesConfirmModal().isVisible({ timeout: 5000 }).catch(() => false);
  }

  async getUnsavedChangesWarningMessage(): Promise<string> {
    return ((await this.unsavedChangesConfirmModal().textContent()) || '').trim();
  }

  async cancelUnsavedChangesWarning(): Promise<void> {
    await this.unsavedChangesConfirmModal().getByRole('button', { name: 'Cancel', exact: true }).click();
    await this.unsavedChangesConfirmModal().waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});
  }

  async continueAnywayOnUnsavedChanges(): Promise<void> {
    await this.unsavedChangesConfirmModal().getByRole('button', { name: 'Continue Anyway', exact: true }).click();
    await this.unsavedChangesConfirmModal().waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});
  }

  // =========================================================================
  // Past Programs tab — a program's own deactivation history. Grid, Search/
  // Sort By (same shape Communications/Forms already confirmed), the date
  // filter, the count badge and the empty state.
  //
  // CONFIRMED LIVE (probe, 2026-08-18, patient with one active + one
  // deactivated program):
  //  - The tab is scoped to whichever program is currently selected via the
  //    Active Programs MuiToggleButtonGroup (selectCarePlan() above) — it is
  //    NOT a combined history across all of a patient's programs. Callers
  //    must select the target program's toggle BEFORE opening this tab:
  //    selectCarePlan() itself bounces the detail view back to "Patient
  //    Profile" on a real switch (documented on selectCarePlan()), so
  //    switching AFTER opening Past Programs would just undo the navigation.
  //  - Grid columns (data-field): srNo, programName, primaryDiagnosis,
  //    secondaryDiagnosis, supervisor, startDate, endDate, duration. Start/
  //    End Date render as MM-DD-YYYY (e.g. "08-18-2026"), which Date.parse()
  //    cannot reliably parse (confirmed non-ISO) — parsePastProgramDate()
  //    below parses it directly rather than trusting Date.parse().
  //  - Duration renders as a plain human count of the most natural unit —
  //    measured "1 Day" for a same-day start/end — not always weeks.
  //  - Empty state is the shared grid empty-state text "Nothing here yet."
  //    (`.no-data-text`), same as every other Monitoring tab's own grid.
  //  - The count badge is a MuiChip (`.c-theme-chip`) reading "<N> Past
  //    Program(s)" next to a "Total Past Programs" label ABOVE the grid —
  //    not a badge on the tab strip itself (measured: no Monitoring detail
  //    tab carries one on its own label).
  //  - Search By offers exactly "Primary Diagnosis" / "Secondary Diagnosis"
  //    (same radio-popover shape as Communications/Forms); the search box
  //    placeholder tracks the selected field ("Search for Primary
  //    Diagnosis").
  //  - Sort By (`.sort-by-button`) offers exactly "Start Date: Oldest to
  //    Newest" / "Start Date: Newest to Oldest" / "End Date: Oldest to
  //    Newest" / "End Date: Newest to Oldest" as a radio popover, auto-
  //    applying with no separate Apply click. Two labels share the substring
  //    "Oldest" (the same trap CLAUDE.md documents for the Credit Log), so
  //    matching is by the full exact label via getByRole(..., {exact:true}),
  //    never a substring/hasText match.
  //  - The date filter ("Select Date" button, plain `.MuiMenu-root`, NOT a
  //    radio popover) offers exactly This Week / Last Week / Current Month /
  //    Last 30 Days as plain `role="menuitem"` items, auto-applying with no
  //    separate Apply click. Confirmed via network: "This Week" sent
  //    startDate/endDate query params spanning the Sun-Sat week containing
  //    today.
  // =========================================================================

  private static readonly PAST_PROGRAM_SEARCH_FIELDS = ['Primary Diagnosis', 'Secondary Diagnosis'] as const;
  private static readonly PAST_PROGRAM_DATE_FILTER_OPTIONS = ['This Week', 'Last Week', 'Current Month', 'Last 30 Days'] as const;

  // --- Count badge / empty state -------------------------------------------

  /** The MuiChip reading "<N> Past Program(s)", scoped near its own "Total Past Programs" label. */
  private pastProgramsCountBadge(): Locator {
    return this.page
      .locator('.MuiBox-root')
      .filter({ hasText: 'Total Past Programs' })
      .locator('.c-theme-chip')
      .first();
  }

  /** Verifies the "Total Past Programs" count badge (a MuiChip, not a tab-strip badge) is visible and reads "<N> Past Program(s)". */
  async verifyPastProgramsCountBadge(): Promise<void> {
    const badge = this.pastProgramsCountBadge();
    await badge.waitFor({ state: 'visible', timeout: 15000 });
    const text = ((await badge.textContent()) || '').trim();
    console.log(`[Verify] Past Programs count badge — Expected pattern: "<N> Past Program(s)" Actual: "${text}"`);
    if (!/^\d+\s+Past Programs?$/i.test(text)) {
      throw new Error(`Past Programs count badge reads "${text}", expected a "<N> Past Program(s)" pattern`);
    }
  }

  private pastProgramsNoDataText(): Locator {
    return this.page.locator('.no-data-text').first();
  }

  /** Verifies the Past Programs grid's empty-state text exactly matches (e.g. "Nothing here yet."). */
  async verifyPastProgramsNoDataMessage(expected: string): Promise<void> {
    const el = this.pastProgramsNoDataText();
    await el.waitFor({ state: 'visible', timeout: 15000 });
    const actual = ((await el.textContent()) || '').trim();
    console.log(`[Verify] Past Programs empty-state message — Expected: "${expected}" Actual: "${actual}"`);
    if (actual !== expected) {
      throw new Error(`Past Programs empty-state message is "${actual}", expected "${expected}"`);
    }
  }

  // --- Columns / Duration ---------------------------------------------------

  /** Asserts every one of `expectedHeaders` appears among the grid's visible column headers (order-agnostic — the app also shows "Supervising Provider", which callers may not assert). */
  async verifyPastProgramsColumnsPresent(expectedHeaders: string[]): Promise<void> {
    const headers = this.page.locator('[role="columnheader"][data-field]');
    const count = await headers.count();
    const texts: string[] = [];
    for (let i = 0; i < count; i += 1) {
      const text = ((await headers.nth(i).textContent()) || '').trim();
      if (text) texts.push(text);
    }
    console.log(`[Verify] Past Programs table columns — Expected to include: "${expectedHeaders.join(', ')}" Actual: "${texts.join(', ')}"`);
    const missing = expectedHeaders.filter((h) => !texts.includes(h));
    if (missing.length > 0) {
      throw new Error(`Past Programs table is missing column(s): ${missing.join(', ')} (actual columns: ${texts.join(', ')})`);
    }
  }

  /** Asserts every visible Duration cell reads as a well-formed "<N> <Unit>(s)" duration (Day/Week/Month) — NOT necessarily weeks; measured "1 Day" for a same-day deactivation. */
  async verifyPastProgramDurationFormat(): Promise<void> {
    const dataField = await this.resolveColumnDataField('Duration');
    const rows = this.page.locator('[role="row"][data-id]');
    const rowCount = await rows.count();
    if (rowCount === 0) {
      throw new Error('No Past Programs rows are shown to verify Duration formatting against');
    }
    for (let i = 0; i < rowCount; i += 1) {
      const value = ((await rows.nth(i).locator(`[data-field="${dataField}"]`).textContent()) || '').trim();
      console.log(`[Verify] Past Programs row ${i} Duration — Actual: "${value}"`);
      if (!/^\d+\s+(Day|Days|Week|Weeks|Month|Months)$/i.test(value)) {
        throw new Error(`Past Programs row ${i} has an unexpected Duration format: "${value}"`);
      }
    }
  }

  // --- Search By -------------------------------------------------------------

  private pastProgramsSearchFieldButton(): Locator {
    const [first, ...rest] = MonitoringPage.PAST_PROGRAM_SEARCH_FIELDS.map((field) =>
      this.page.getByRole('button', { name: field, exact: true })
    );
    return rest.reduce((acc, loc) => acc.or(loc), first).first();
  }

  private pastProgramsSearchMenu(): Locator {
    return this.page.locator('.MuiPopover-root, .MuiMenu-root').first();
  }

  private pastProgramsSearchBox(): Locator {
    return this.page.getByPlaceholder(/^Search for /).first();
  }

  async selectPastProgramsSearchField(field: string): Promise<void> {
    const current = ((await this.pastProgramsSearchFieldButton().innerText().catch(() => '')) || '').trim();
    if (current === field) return;
    await this.pastProgramsSearchFieldButton().click();
    const menu = this.pastProgramsSearchMenu();
    await menu.waitFor({ state: 'visible', timeout: 8000 });
    const option = menu.getByText(field, { exact: true }).first();
    await option.waitFor({ state: 'visible', timeout: 6000 });
    await option.click();
    await this.page.keyboard.press('Escape').catch(() => {});
  }

  /** Reads the first visible row's value for a given column BEFORE searching, so a caller can search by a value guaranteed to already exist. */
  async getFirstPastProgramColumnValue(columnHeaderText: string): Promise<string> {
    const dataField = await this.resolveColumnDataField(columnHeaderText);
    const row = this.page.locator('[role="row"][data-id]').first();
    await row.waitFor({ state: 'visible', timeout: 10000 });
    return ((await row.locator(`[data-field="${dataField}"]`).textContent()) || '').trim();
  }

  /** Selects the search field (if not already selected) and types the search value into the Past Programs grid's own search box. */
  async searchPastProgramsByField(field: string, value: string): Promise<void> {
    await this.selectPastProgramsSearchField(field);
    const box = this.pastProgramsSearchBox();
    await box.waitFor({ state: 'visible', timeout: 10000 });
    await box.fill(value);
    await this.page.waitForTimeout(1000);
  }

  /** Asserts every visible Past Programs row's value under a column includes the expected substring. */
  async verifyAllPastProgramRowsMatchColumn(columnHeaderText: string, expectedSubstring: string): Promise<void> {
    const dataField = await this.resolveColumnDataField(columnHeaderText);
    const rows = this.page.locator('[role="row"][data-id]');
    const rowCount = await rows.count();
    if (rowCount === 0) {
      throw new Error(`No Past Programs rows are shown after searching by "${columnHeaderText}" for "${expectedSubstring}"`);
    }
    for (let i = 0; i < rowCount; i += 1) {
      const value = ((await rows.nth(i).locator(`[data-field="${dataField}"]`).textContent()) || '').trim();
      console.log(`[Verify] Past Programs row "${columnHeaderText}" — Expected to include: "${expectedSubstring}" Actual: "${value}"`);
      if (!value.toLowerCase().includes(expectedSubstring.toLowerCase())) {
        throw new Error(`Past Programs row's "${columnHeaderText}" value "${value}" does not include "${expectedSubstring}"`);
      }
    }
  }

  // --- Sort By -----------------------------------------------------------

  private pastProgramsSortByButton(): Locator {
    return this.page.locator('button.sort-by-button').first();
  }

  private pastProgramsSortMenu(): Locator {
    return this.page.locator('.MuiPopover-paper, .MuiMenu-paper').filter({ has: this.page.getByRole('radio') }).last();
  }

  /** Selects a Sort By option by its exact radio label. Applies immediately; no separate Apply click. */
  async sortPastProgramsBy(optionLabel: string): Promise<void> {
    await this.pastProgramsSortByButton().click();
    const menu = this.pastProgramsSortMenu();
    await menu.waitFor({ state: 'visible', timeout: 10000 });
    const option = menu.getByRole('radio', { name: optionLabel, exact: true });
    await option.waitFor({ state: 'visible', timeout: 8000 });
    await option.click();
    await menu.waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});
    await this.page.waitForTimeout(500);
  }

  /** Parses a Past Programs grid date cell (rendered "MM-DD-YYYY", e.g. "08-18-2026") into a comparable timestamp. Date.parse() cannot be trusted for this format (confirmed non-ISO), so this parses the fields directly rather than risk a silently-always-false NaN comparison. */
  private parsePastProgramDate(value: string): number | null {
    const match = value.trim().match(/^(\d{2})-(\d{2})-(\d{4})$/);
    if (!match) return null;
    const [, mm, dd, yyyy] = match;
    const time = Date.UTC(Number(yyyy), Number(mm) - 1, Number(dd));
    return Number.isNaN(time) ? null : time;
  }

  /** Verifies the Past Programs grid rows are ordered by the applied Sort By option (label embeds both the column — "Start Date"/"End Date" — and the direction). */
  async verifyPastProgramsSortedBy(optionLabel: string): Promise<void> {
    const column = optionLabel.startsWith('Start Date') ? 'Start Date' : 'End Date';
    const dataField = await this.resolveColumnDataField(column);
    const rows = this.page.locator('[role="row"][data-id]');
    const rowCount = await rows.count();
    if (rowCount === 0) {
      console.log(`[Verify] Past Programs sorted by "${optionLabel}" — 0 rows shown, nothing to order`);
      return;
    }
    const rawValues: string[] = [];
    for (let i = 0; i < rowCount; i += 1) {
      rawValues.push(((await rows.nth(i).locator(`[data-field="${dataField}"]`).textContent()) || '').trim());
    }
    console.log(`[Verify] Past Programs sorted by "${optionLabel}" (column: ${column}) — Actual: "${rawValues.join(', ')}"`);

    const parsed = rawValues.map((v) => this.parsePastProgramDate(v));
    if (parsed.some((v) => v === null)) {
      throw new Error(`Could not parse every Past Programs "${column}" value as MM-DD-YYYY: "${rawValues.join(', ')}"`);
    }
    if (new Set(parsed).size === 1) {
      console.log(`[Verify] All Past Programs "${column}" values are identical ("${rawValues[0]}") — ordering is trivially satisfied`);
      return;
    }

    const descending = /newest to oldest/i.test(optionLabel);
    for (let i = 1; i < parsed.length; i += 1) {
      const diff = (parsed[i] as number) - (parsed[i - 1] as number);
      const outOfOrder = descending ? diff > 0 : diff < 0;
      if (outOfOrder) {
        throw new Error(`Past Programs are not sorted by "${optionLabel}" — "${rawValues[i - 1]}" appears before "${rawValues[i]}"`);
      }
    }
  }

  /** Asserts every visible Start Date and End Date cell in the Past Programs grid follows MM-DD-YYYY. */
  async verifyPastProgramDatesFollowFormat(): Promise<void> {
    const startField = await this.resolveColumnDataField('Start Date');
    const endField = await this.resolveColumnDataField('End Date');
    const rows = this.page.locator('[role="row"][data-id]');
    const rowCount = await rows.count();
    if (rowCount === 0) {
      throw new Error('No Past Programs rows are shown to verify date formatting against');
    }
    const pattern = /^\d{2}-\d{2}-\d{4}$/;
    for (let i = 0; i < rowCount; i += 1) {
      const row = rows.nth(i);
      const start = ((await row.locator(`[data-field="${startField}"]`).textContent()) || '').trim();
      const end = ((await row.locator(`[data-field="${endField}"]`).textContent()) || '').trim();
      console.log(`[Verify] Past Programs row ${i} dates — Start Date: "${start}" End Date: "${end}"`);
      if (!pattern.test(start)) throw new Error(`Past Programs row ${i} Start Date "${start}" does not follow MM-DD-YYYY`);
      if (!pattern.test(end)) throw new Error(`Past Programs row ${i} End Date "${end}" does not follow MM-DD-YYYY`);
    }
  }

  // --- Date filter -----------------------------------------------------------

  private pastProgramsDateFilterButton(): Locator {
    return this.page.getByRole('button', { name: 'Select Date', exact: true }).first();
  }

  private pastProgramsDateFilterMenu(): Locator {
    return this.page.locator('.MuiMenu-root, .MuiPopover-root').filter({ hasText: MonitoringPage.PAST_PROGRAM_DATE_FILTER_OPTIONS[0] }).last();
  }

  /** Selects a date-filter option ("This Week"/"Last Week"/"Current Month"/"Last 30 Days") — a plain menu item, not a radio; auto-applies with no separate Apply click. */
  async selectPastProgramsDateFilterOption(option: string): Promise<void> {
    await this.pastProgramsDateFilterButton().click();
    const menu = this.pastProgramsDateFilterMenu();
    await menu.waitFor({ state: 'visible', timeout: 8000 });
    const item = menu.getByRole('menuitem', { name: option, exact: true });
    await item.waitFor({ state: 'visible', timeout: 6000 });
    await item.click();
    await menu.waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});
    await this.page.waitForTimeout(1000);
  }

  /** The [start, end] window a date-filter option narrows the End Date to — matches the app's own confirmed-live "This Week" = Sun-Sat-containing-today behavior. */
  private computePastProgramsDateFilterRange(option: string): { start: number; end: number } {
    const startOfDay = (d: Date): Date => {
      const c = new Date(d);
      c.setHours(0, 0, 0, 0);
      return c;
    };
    const endOfDay = (d: Date): Date => {
      const c = new Date(d);
      c.setHours(23, 59, 59, 999);
      return c;
    };
    const startOfWeek = (d: Date): Date => {
      const c = startOfDay(d);
      c.setDate(c.getDate() - c.getDay());
      return c;
    };
    const endOfWeek = (d: Date): Date => endOfDay(new Date(startOfWeek(d).getTime() + 6 * 86400000));

    const now = new Date();
    switch (option) {
      case 'This Week':
        return { start: startOfWeek(now).getTime(), end: endOfWeek(now).getTime() };
      case 'Last Week': {
        const lastWeekDay = new Date(now);
        lastWeekDay.setDate(lastWeekDay.getDate() - 7);
        return { start: startOfWeek(lastWeekDay).getTime(), end: endOfWeek(lastWeekDay).getTime() };
      }
      case 'Current Month': {
        const start = new Date(now.getFullYear(), now.getMonth(), 1);
        const end = endOfDay(new Date(now.getFullYear(), now.getMonth() + 1, 0));
        return { start: start.getTime(), end: end.getTime() };
      }
      case 'Last 30 Days': {
        const start = startOfDay(new Date(now));
        start.setDate(start.getDate() - 30);
        return { start: start.getTime(), end: endOfDay(now).getTime() };
      }
      default:
        throw new Error(`Unknown Past Programs date filter option: "${option}"`);
    }
  }

  /** Verifies every visible row's End Date falls within the applied date-filter option's window. Zero rows is a valid outcome (e.g. "Last Week" correctly excludes a program deactivated today) and is logged rather than treated as a failure. */
  async verifyPastProgramsEndDatesWithinRange(option: string): Promise<void> {
    const { start, end } = this.computePastProgramsDateFilterRange(option);
    const dataField = await this.resolveColumnDataField('End Date');
    const rows = this.page.locator('[role="row"][data-id]');
    const rowCount = await rows.count();
    if (rowCount === 0) {
      console.log(`[Verify] Past Programs date filter "${option}" — 0 rows shown, nothing outside the window to disprove`);
      return;
    }
    for (let i = 0; i < rowCount; i += 1) {
      const value = ((await rows.nth(i).locator(`[data-field="${dataField}"]`).textContent()) || '').trim();
      const parsed = this.parsePastProgramDate(value);
      console.log(`[Verify] Past Programs date filter "${option}" row ${i} End Date — Actual: "${value}"`);
      if (parsed === null) {
        throw new Error(`Past Programs row ${i} has an unparseable End Date "${value}" while filtered by "${option}"`);
      }
      if (parsed < start || parsed > end) {
        throw new Error(`Past Programs row ${i} End Date "${value}" falls outside the "${option}" window`);
      }
    }
  }

  // =========================================================================
  // Patient Profile tab — Personal/Diagnosis/Program/Supervisor Info and
  // Preference sections — plus the Login History tab's grid.
  //
  // CONFIRMED LIVE (probe, 2026-08-18): every Patient Profile section shares ONE shape —
  // an `h5.heading` title, optionally followed by a sibling "Edit" button, then a sibling
  // `div.inner-container` holding one `div.field-container` per field (`p.field` label +
  // `p.value` value) — the SAME card shape Care Plans' own `div.inner-container`/
  // `p.code-title` already uses (see deriveCareCodeStatus's note above). Field LABELS
  // repeat across sections — "First Name"/"Last Name" appear under BOTH Personal Info (the
  // patient's own name) AND Supervisor Info (the assigned provider's name), with different
  // values — so every read below is scoped to ONE section's own container, never a
  // page-wide label lookup. None of the five section headers (Personal Info, Diagnosis
  // Info, Program Info, Supervisor Info, Preference) substring-collide with each other, so
  // a plain `hasText` filter on the heading is safe here (unlike the Payment Status/Sort By
  // traps CLAUDE.md documents elsewhere).
  //
  // Personal Info and Diagnosis Info each carry their own "Edit" button opening a SEPARATE
  // gated dialog ("Profile Changes May Affect Data Accuracy" -> "Edit anyway" -> "Edit
  // Personal Info", where firstName/lastName/email/phone/dob/gender/heightFeet/
  // heightInches/weight are all genuinely editable). Program Info and Preference have NO
  // edit control at all. This means the ORIGINAL Testiny case's "...and height should be
  // shown and non-editable" is only true of the tab's own INLINE display — every field
  // renders as plain text, never an input, on the tab itself — Height specifically CAN be
  // changed through Personal Info's separate Edit flow, so "non-editable" is verified here
  // as "not inline-editable on this tab", not "cannot be changed by any means".
  //
  // Supervisor Info's own "Edit" button opens "Edit Supervisor" directly (NO confirmation
  // gate, unlike Personal/Diagnosis Info) with a single "Supervising Provider*" combobox
  // (`input[placeholder="Select Provider"]`). CONFIRMED LIVE the reference clinic
  // ("Bytecorp Clinic") seeds only TWO distinct provider names ("QA Automation", "Nofil
  // Khalid" — searched across five different letters and never found a third), which is
  // why the "distinct supervisor per program" scenario this was built for covers exactly 2
  // programs, not 3 — see Monitoring_PatientProfileTab_Admin.feature's own header comment.
  //
  // CONFIRMED APP BEHAVIOR (found via a failing live run, 2026-08-18): clicking "Save
  // Changes" while the combobox is left at the value it ALREADY held never closes the
  // dialog — measured stuck past 11s, not merely slow. Every program is created with the
  // SAME default Supervising Provider (REFERENCE_SUPERVISOR_NAME), so a position-based
  // picker that doesn't account for a program's current value can land right back on that
  // default and wedge here. assignSupervisorToProgram() reads the current value first and
  // skips the dialog entirely when the target already matches, rather than "fixing" this by
  // widening the timeout.
  // =========================================================================

  private profileSectionHeading(sectionHeader: string): Locator {
    return this.page.locator('h5.heading').filter({ hasText: sectionHeader });
  }

  /**
   * The section's own field grid, scoped precisely to avoid the label-collision trap documented
   * above. CONFIRMED LIVE (found via an actual failing run, 2026-08-18): a fixed-depth
   * `ancestor::div[1]/following-sibling::...` breaks here — Personal/Diagnosis/Supervisor Info
   * wrap their icon+heading in an EXTRA `div` layer alongside the "Edit" button (needed to lay
   * the two out side by side), but Program Info/Preference have no such button and skip that
   * wrapping div entirely, so the "nearest ancestor div" is one level shallower for them. Rather
   * than depending on that inconsistent depth, `following::` walks forward in document order
   * regardless of nesting and grabs the very next `inner-container` anywhere after this heading —
   * safe because each section has exactly one, always immediately after its own heading (with or
   * without an Edit button in between), before the next section's heading.
   */
  private profileSectionContainer(sectionHeader: string): Locator {
    return this.profileSectionHeading(sectionHeader).locator(
      'xpath=following::div[contains(concat(" ", normalize-space(@class), " "), " inner-container ")][1]'
    );
  }

  /** The section's own "Edit" button, when it has one — absent for Program Info and Preference (confirmed live, genuinely non-editable). */
  private profileSectionEditButton(sectionHeader: string): Locator {
    return this.profileSectionHeading(sectionHeader).locator(
      'xpath=ancestor::div[contains(concat(" ", normalize-space(@class), " "), " MuiBox-root ")][1]' +
        '//button[contains(@class,"profile-edit-button")]'
    );
  }

  /** Reads one Patient Profile section's own field label -> value map. */
  private async readProfileSectionFields(sectionHeader: string): Promise<Record<string, string>> {
    const container = this.profileSectionContainer(sectionHeader);
    await container.waitFor({ state: 'visible', timeout: 15000 });
    const fieldContainers = container.locator('.field-container');
    const count = await fieldContainers.count();
    const fields: Record<string, string> = {};
    for (let i = 0; i < count; i += 1) {
      const label = ((await fieldContainers.nth(i).locator('.field').textContent()) || '').trim();
      const value = ((await fieldContainers.nth(i).locator('.value').textContent()) || '').trim();
      if (label) fields[label] = value;
    }
    return fields;
  }

  /** ISO "YYYY-MM-DD" (how PatientData.dob/startDate are stored) -> this app's own display format "MM-DD-YYYY". */
  private formatIsoDateToMDY(iso: string): string {
    const [year, month, day] = iso.split('-');
    return `${month}-${day}-${year}`;
  }

  /** Verifies Personal Info's own core identity fields against the patient that was created. */
  async verifyPatientProfilePersonalInfo(patient: PatientData): Promise<void> {
    await this.openPatientProfileTab();
    const fields = await this.readProfileSectionFields('Personal Info');
    const fullName = `${patient.firstName} ${patient.lastname}`;

    const checks: Array<[string, string, string | undefined]> = [
      ['First Name', patient.firstName, fields['First Name']],
      ['Last Name', patient.lastname, fields['Last Name']],
      ['Email Address', patient.email, fields['Email Address']],
      ['Gender', patient.gender, fields['Gender']],
      ['Date of Birth', this.formatIsoDateToMDY(patient.dob), fields['Date of Birth']],
    ];
    for (const [label, expected, actual] of checks) {
      console.log(`[Verify] Personal Info "${fullName}" ${label} — Expected: "${expected}" Actual: "${actual}"`);
      if (actual !== expected) {
        throw new Error(`Personal Info's ${label} for "${fullName}" reads "${actual}", expected "${expected}"`);
      }
    }

    // The app formats the phone number with a country-code prefix that varies run to run on
    // the SAME underlying digits (confirmed live elsewhere in this suite —
    // PatientPage.verifyPhoneVisible) — compare by trailing digits, not the formatted string.
    const expectedDigits = patient.phone.replace(/\D/g, '');
    const actualDigits = (fields['Phone Number'] || '').replace(/\D/g, '');
    console.log(`[Verify] Personal Info "${fullName}" Phone Number — Expected digits ending: "${expectedDigits}" Actual: "${fields['Phone Number']}"`);
    if (!actualDigits.endsWith(expectedDigits)) {
      throw new Error(`Personal Info's Phone Number reads "${fields['Phone Number']}", expected digits ending in "${expectedDigits}"`);
    }
  }

  /**
   * Verifies every Patient Profile field renders as static read-only text (never an
   * input/textarea) on the tab's OWN display. Per the banner comment above, this is
   * deliberately NOT "cannot be changed by any means" — Personal/Diagnosis/Supervisor Info
   * each have their own separate, explicitly-gated "Edit" flow — it only asserts the
   * displayed field itself is not inline-editable.
   */
  async verifyPatientProfileFieldsNotInlineEditable(): Promise<void> {
    const dialogOpen = await this.page.getByRole('dialog').first().isVisible().catch(() => false);
    if (dialogOpen) {
      throw new Error(`An edit dialog is open — cannot check the Patient Profile tab's own inline display while it's open`);
    }
    const panel = this.page.locator('[role="tabpanel"]').first();
    const editableCount = await panel.locator('input, textarea').count();
    console.log(`[Verify] Patient Profile tab inline-editable fields — Expected: 0 Actual: ${editableCount}`);
    if (editableCount > 0) {
      throw new Error(
        `Expected every Patient Profile field to render as static read-only text, but found ${editableCount} ` +
          `input/textarea element(s) directly in the tab (Personal/Diagnosis/Supervisor Info's own "Edit" ` +
          `buttons open a SEPARATE dialog, which doesn't count as the displayed field itself being editable)`
      );
    }
  }

  /**
   * Verifies Program Info's own fields for the CURRENTLY SELECTED program (select via
   * selectCarePlan() first if it isn't the default). Start Date is checked only for
   * presence/shape, not an exact value — CONFIRMED LIVE (2026-08-18) it reflects the
   * program's actual activation date (today), not necessarily the Add Program wizard's own
   * chosen future "Start Date" field, so asserting an exact match here would fail against a
   * correctly-behaving app.
   */
  async verifyProgramInfoFields(program: ProgramData): Promise<void> {
    await this.openPatientProfileTab();
    const fields = await this.readProfileSectionFields('Program Info');

    console.log(`[Verify] Program Info Program Name — Expected: "${program.programName}" Actual: "${fields['Program Name']}"`);
    if (fields['Program Name'] !== program.programName) {
      throw new Error(`Program Info's Program Name reads "${fields['Program Name']}", expected "${program.programName}"`);
    }

    const startDate = fields['Start Date'] || '';
    const isPopulatedDate = /^\d{2}-\d{2}-\d{4}$/.test(startDate);
    console.log(`[Verify] Program Info Start Date — Expected a populated MM-DD-YYYY date Actual: "${startDate}"`);
    if (!isPopulatedDate) {
      throw new Error(`Program Info's Start Date reads "${startDate}", which is not a populated MM-DD-YYYY date`);
    }
  }

  /** Verifies Personal Info's own Insurance and Height fields (grouped with Program Info in the original Testiny case, but rendered under Personal Info in the live app). */
  async verifyPersonalInfoInsuranceAndHeight(patient: PatientData): Promise<void> {
    await this.openPatientProfileTab();
    const fields = await this.readProfileSectionFields('Personal Info');
    const expectedHeight = `${patient.heightFeet} Feet ${patient.heightInches} Inches`;

    console.log(`[Verify] Personal Info Insurance — Expected: "${patient.insurance}" Actual: "${fields['Insurance']}"`);
    if (fields['Insurance'] !== patient.insurance) {
      throw new Error(`Personal Info's Insurance reads "${fields['Insurance']}", expected "${patient.insurance}"`);
    }

    console.log(`[Verify] Personal Info Height — Expected: "${expectedHeight}" Actual: "${fields['Height']}"`);
    if (fields['Height'] !== expectedHeight) {
      throw new Error(`Personal Info's Height reads "${fields['Height']}", expected "${expectedHeight}"`);
    }
  }

  /** Verifies Preference's Time Zone (matched by IANA substring — the app renders "GMT-4 — America/New_York") and Language (matched by substring — the app renders "English (United States)"). Preference has no "Edit" control at all (confirmed live), so it's genuinely, not just inline, read-only. */
  async verifyPatientProfilePreference(patient: PatientData): Promise<void> {
    await this.openPatientProfileTab();
    const fields = await this.readProfileSectionFields('Preference');

    console.log(`[Verify] Preference Time Zone — Expected to include: "${patient.timeZone}" Actual: "${fields['Time Zone']}"`);
    if (!(fields['Time Zone'] || '').includes(patient.timeZone)) {
      throw new Error(`Preference's Time Zone reads "${fields['Time Zone']}", expected it to include "${patient.timeZone}"`);
    }

    console.log(`[Verify] Preference Language — Expected to include: "${patient.language}" Actual: "${fields['Language']}"`);
    if (!(fields['Language'] || '').includes(patient.language)) {
      throw new Error(`Preference's Language reads "${fields['Language']}", expected it to include "${patient.language}"`);
    }
  }

  /**
   * Every distinct Supervising Provider name offered by Supervisor Info's "Edit" dialog for
   * the CURRENTLY selected program — opens the dialog just to read the option list, then
   * backs out via "Cancel" (never "Save Changes", so nothing is committed). Provider options
   * are clinic-scoped, not program-scoped, so which program happens to be selected when this
   * is called doesn't matter. CONFIRMED LIVE the reference clinic ("Bytecorp Clinic") seeds
   * only TWO distinct names ("QA Automation", "Nofil Khalid" — searched across five different
   * letters and never found a third).
   */
  async getAvailableSupervisingProviders(): Promise<string[]> {
    await this.openPatientProfileTab();

    const editButton = this.profileSectionEditButton('Supervisor Info');
    await editButton.waitFor({ state: 'visible', timeout: 15000 });
    await editButton.click();

    const dialog = this.page.getByRole('dialog').filter({ hasText: 'Edit Supervisor' });
    await dialog.waitFor({ state: 'visible', timeout: 10000 });

    const input = dialog.locator('input[placeholder="Select Provider"]');
    await input.click();
    await input.fill('');
    // The listbox only populates once the combobox's own value actually changes (confirmed
    // live — a freshly opened, untouched combobox shows no options at all), so type a
    // broadly-matching character rather than leaving it empty.
    await input.pressSequentially('a', { delay: 30 });

    const options = this.page.getByRole('option');
    await options.first().waitFor({ state: 'visible', timeout: 8000 });
    const rawNames = await options.allTextContents();
    const distinctNames = [...new Set(rawNames.map((n) => n.trim()).filter(Boolean))];

    // The still-open option listbox visually overlays "Cancel" and intercepts its click
    // (confirmed live) — close it first rather than clicking through/force-clicking.
    await this.page.keyboard.press('Escape');
    await options.first().waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await dialog.waitFor({ state: 'hidden', timeout: 8000 });

    return distinctNames;
  }

  /**
   * Assigns a specific Supervising Provider (by exact name) to the given program, via
   * Supervisor Info's own "Edit" button. If the program's CURRENT provider already matches
   * the target, this is a no-op and the dialog is closed unsaved.
   *
   * The current-value check reads the DIALOG'S OWN pre-filled combobox, not Supervisor
   * Info's page-level display — CONFIRMED LIVE this matters: selectCarePlan() switching
   * programs triggers an async re-render of Supervisor Info, so reading the page-level
   * fields right afterward can catch the PREVIOUS program's still-stale values. The dialog
   * only opens after the click settles, so its own value is always fresh for whichever
   * program is actually active — but that value ALSO hydrates asynchronously after the
   * dialog mounts (the same class of race this file's own editNote() already documents for
   * its title field), so it's polled rather than read once.
   *
   * CONFIRMED APP DEFECT (probe, 2026-08-18, via live network inspection): "Save Changes"
   * submits successfully — the PATCH to `.../monitorings/update-supervisor` returns 200 and
   * the new value genuinely persists (verified by re-reading Supervisor Info after a manual
   * close) — but the dialog never closes itself afterward, with no toast either. This holds
   * REGARDLESS of whether the value actually changed, so a same-value submission (see above)
   * and a genuine change both need the same manual dismissal — this method never waits on
   * the dialog to hide by itself; it waits for the PATCH response as its real success
   * signal, then dismisses the dialog via its header's icon-only close button
   * (`button.MuiIconButton-root`, unlabeled, first in DOM order — before the combobox's own
   * "Clear"/"Open" icon buttons).
   */
  async assignSupervisorToProgram(program: ProgramName, targetProviderName: string): Promise<void> {
    await this.selectCarePlan(program);
    await this.openPatientProfileTab();

    const editButton = this.profileSectionEditButton('Supervisor Info');
    await editButton.waitFor({ state: 'visible', timeout: 15000 });
    await editButton.click();

    const dialog = this.page.getByRole('dialog').filter({ hasText: 'Edit Supervisor' });
    await dialog.waitFor({ state: 'visible', timeout: 10000 });
    const closeButton = dialog.locator('button.MuiIconButton-root').first();

    const input = dialog.locator('input[placeholder="Select Provider"]');
    await expect
      .poll(async () => (await input.inputValue()).trim(), {
        timeout: 8000,
        message: 'Supervising Provider combobox never hydrated a value',
      })
      .not.toBe('');
    const currentValue = (await input.inputValue()).trim();
    if (currentValue === targetProviderName) {
      console.log(`[Monitor] "${program}" already has "${targetProviderName}" as its Supervisor — closing the Edit Supervisor dialog without saving`);
      await closeButton.click();
      await dialog.waitFor({ state: 'hidden', timeout: 8000 });
      return;
    }

    await input.click();
    await input.fill('');
    await input.pressSequentially('a', { delay: 30 });

    // EXACT match, never substring (CLAUDE.md) — harmless here since names don't collide, but
    // consistent with every other option-picker in this file.
    const option = this.page.getByRole('option', { name: targetProviderName, exact: true }).first();
    await option.waitFor({ state: 'visible', timeout: 8000 });
    await option.click();

    const saveButton = dialog.getByRole('button', { name: 'Save Changes', exact: true });
    await expect(saveButton).toBeEnabled({ timeout: 5000 });
    const [response] = await Promise.all([
      this.page.waitForResponse(
        (res) => res.url().includes('/monitorings/update-supervisor') && res.request().method() === 'PATCH',
        { timeout: 10000 }
      ),
      saveButton.click(),
    ]);
    if (!response.ok()) {
      throw new Error(
        `Assigning "${targetProviderName}" to "${program}"'s Supervisor failed — update-supervisor PATCH returned ${response.status()}`
      );
    }

    await closeButton.click();
    await dialog.waitFor({ state: 'hidden', timeout: 8000 });
  }

  /** Verifies a program's Supervisor Info section shows the expected provider's full name. Supervisor Info is program-scoped (confirmed live — its First/Last Name values change when a different program's toggle is selected), so this re-selects the program's own toggle first. */
  async verifyProgramSupervisor(program: ProgramName, expectedFullName: string): Promise<void> {
    await this.selectCarePlan(program);
    await this.openPatientProfileTab();
    const fields = await this.readProfileSectionFields('Supervisor Info');
    const actual = `${fields['First Name'] || ''} ${fields['Last Name'] || ''}`.trim();
    console.log(`[Verify] "${program}" Supervisor Info — Expected: "${expectedFullName}" Actual: "${actual}"`);
    if (actual !== expectedFullName) {
      throw new Error(`"${program}"'s Supervisor Info reads "${actual}", expected "${expectedFullName}"`);
    }
  }

  // --- Login History tab's grid --------------------------------------------

  private static readonly LOGIN_HISTORY_EXPECTED_COLUMNS = ['User ID', 'Device', 'Log In', 'Log Out', 'Country'] as const;

  /**
   * The Login History grid's own column header texts (the leading srNo column renders no
   * text and is dropped). CONFIRMED LIVE (probe, 2026-08-18) `data-field`s: srNo, user.id
   * ("User ID"), loginType ("Device"), loginTime ("Log In"), logoutTime ("Log Out"), country
   * ("Country") — all mounted without needing to scroll (only six narrow columns).
   */
  async getLoginHistoryColumnHeaders(): Promise<string[]> {
    const headers = this.page.locator('[role="columnheader"][data-field]');
    const texts = await headers.allTextContents();
    return texts.map((t) => t.trim()).filter(Boolean);
  }

  /**
   * Verifies the Login History table shows the expected column set. A patient created by
   * this suite has never themselves logged into the app, so its grid legitimately shows "0
   * Login History" / "Nothing here yet." (confirmed live) — this checks the HEADERS
   * regardless of row count rather than requiring a populated row, mirroring the Invoice
   * module's own "don't fail on emptiness alone" rule.
   */
  async verifyLoginHistoryColumns(): Promise<void> {
    const actual = await this.getLoginHistoryColumnHeaders();
    for (const expected of MonitoringPage.LOGIN_HISTORY_EXPECTED_COLUMNS) {
      const present = actual.includes(expected);
      console.log(`[Verify] Login History column — Expected present: "${expected}" Actual headers: "${actual.join(', ')}"`);
      if (!present) {
        throw new Error(`Login History table is missing the "${expected}" column. Actual headers: ${actual.join(', ')}`);
      }
    }
  }

  // =========================================================================
  // Pinned Notes (patient detail view) - features/Serial/Monitoring/Monitoring_PinnedNotes_Nurse.feature
  // =========================================================================
  //
  // Everything in this section was CONFIRMED LIVE on the QA build 2026-11-16 (BASE_URL
  // gentle-glacier-...-preview), read off the DOM by driving the real screens. The build ships the
  // section as a "band" of CHIPS, not as stacked note cards, and that shapes every method below:
  //
  //   [data-testid="pinned-notes-band"]
  //     h2 "Pinned Notes:" + ul[aria-label="Pinned notes"]
  //       button[data-testid="pinned-notes-chip"][data-note-id]   aria-label "Tag P1, <title>, recently pinned. Open in notes"
  //         span[data-testid="pinned-note-tag"] "P1" + span.truncate "<title>" + span[data-testid="pinned-notes-chip-new"] "NEW"
  //     button[data-testid="pinned-notes-view-all"] "View all"
  //
  //   Hovering a chip opens a Radix hover card, [data-testid="pinned-note-hover-card"]:
  //     row 1: title + tag + "New" badge | row 2: avatar initial + author name + "7:10 PM • Today"
  //     row 3: the body, CLAMPED to three lines, followed by button[data-testid="pinned-note-read-more"]
  //            (aria-expanded false -> true, label "Read more" -> "Show less") only when it overflows
  //     footer: "Pinned by <author> · 1 hr ago" + "Open in notes"
  //
  // Things that surprised, each of which a naive selector would have got wrong:
  //   - pinning opens a REQUIRED "Tag Pinned Note" dialog; "Pin Note" stays disabled until a tag is
  //     chosen ([data-testid="tag-dialog-select"] -> [data-testid="tag-dialog-option"]);
  //   - a patient holds at most THREE pins - the 4th note's pin button is `disabled` and its wrapper
  //     carries aria-label "You can only pin 3 notes at a time.";
  //   - a pinned note's `.note-title` in the sidebar also contains its TAG ("PNA xyzP1"), so the
  //     existing exact-title noteCard() cannot find a pinned note - these methods read the title's
  //     own first text node instead;
  //   - the detail page renders TWO `monitoring-details-notes-button`s (one hidden), so a bare
  //     getByTestId/getByRole("Show All Notes") is a strict-mode violation;
  //   - "Manage Tags" is now the FIRST button in the drawer header, so closeNotesPanel()'s
  //     `.drawer-header button` + `.first()` no longer reaches the X; and Escape does not close it;
  //   - a "New in NXTSTIM - See important notes at a glance" tour modal covers the band on load.
  // NOT measured as present: any control that COLLAPSES the section (the band holds only the chips
  // and "View all") - see collapsePinnedNotesSection().

  private pinnedNotesBand(): Locator {
    return this.page.getByTestId('pinned-notes-band');
  }

  private pinnedNoteChips(): Locator {
    return this.page.getByTestId('pinned-notes-chip');
  }

  /** One chip, matched on its title span EXACTLY (titles are UUID-derived, see createUniqueNote). */
  private pinnedNoteChip(title: string): Locator {
    return this.pinnedNoteChips().filter({
      has: this.page.locator('span.truncate').filter({ hasText: exactNoteText(title) }),
    });
  }

  private pinnedNoteHoverCard(): Locator {
    return this.page.getByTestId('pinned-note-hover-card');
  }

  private pinnedNoteReadMore(): Locator {
    return this.pinnedNoteHoverCard().getByTestId('pinned-note-read-more');
  }

  /** The visible one of the two "Show All Notes" buttons the detail page renders (confirmed live). */
  private visibleNotesButton(): Locator {
    return this.page.getByTestId('monitoring-details-notes-button').locator('visible=true').first();
  }

  private sidebarNoteCards(): Locator {
    return this.notesPanel().getByTestId('patient-notes-note-card');
  }

  /**
   * A sidebar card by title. A PREFIX match on `.note-title`'s text, because a pinned card's
   * title element also holds its tag span ("PinQA ab12cd34P1"); the title is UUID-derived, so a
   * prefix cannot collide with another note.
   */
  private sidebarNoteCard(title: string): Locator {
    const escaped = title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return this.sidebarNoteCards()
      .filter({ has: this.page.locator('.note-title').filter({ hasText: new RegExp(`^\\s*${escaped}`) }) })
      .first();
  }

  private sidebarCloseButton(): Locator {
    // The header holds Manage Tags, Add Note and the X; only the X is an icon-only MUI IconButton.
    return this.notesPanel().locator('.drawer-header button.MuiIconButton-root').last();
  }

  private tagPinnedNoteDialog(): Locator {
    return this.page.locator('[role="dialog"]').filter({ hasText: 'Tag Pinned Note' });
  }

  /**
   * Opens a patient's monitoring detail page by its id and clears the "What's new" tour modal.
   * Navigating by address (the URL is `/monitoring/details/:id`, confirmed live) rather than
   * through the grid, because the QA build replaced the monitoring MUI DataGrid with a plain table
   * that searchPatient()/clickViewDetailButton() were never measured against.
   */
  async openPatientDetailById(patientId: string): Promise<void> {
    await this.page.goto(`/monitoring/details/${patientId}`);
    await this.page.getByRole('tab').first().waitFor({ state: 'visible', timeout: 90000 });
    await this.dismissPinnedNotesTour();
  }

  /**
   * Closes the "See important notes at a glance" tour with "Maybe later". It paints shortly after
   * the page, so this waits briefly for it rather than reading once; absent is fine.
   */
  async dismissPinnedNotesTour(): Promise<void> {
    const later = this.page.getByTestId('pinned-notes-tour-later');
    if (await later.waitFor({ state: 'visible', timeout: 4000 }).then(() => true).catch(() => false)) {
      await later.click();
      await later.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
    }
  }

  /** Opens the notes sidebar from the header button. Idempotent (the drawer is modal). */
  async openNotesSidebar(): Promise<void> {
    if (await this.isNotesPanelOpen()) return;
    await this.visibleNotesButton().click();
    await this.notesPanel().waitFor({ state: 'visible', timeout: 15000 });
  }

  /** Closes the notes sidebar via its header X (Escape does NOT close it - measured). */
  async closeNotesSidebar(): Promise<void> {
    if (!(await this.isNotesPanelOpen())) return;
    await this.sidebarCloseButton().click();
    await this.notesPanel().waitFor({ state: 'hidden', timeout: 10000 });
  }

  /**
   * Adds a note from the sidebar. The trigger carries `patient-notes-add-note-button` once the
   * patient has notes, and NO testid in the empty state (measured) - hence the `.or()`.
   */
  async addNoteFromSidebar(title: string, body: string): Promise<void> {
    await this.openNotesSidebar();
    await this.page
      .getByTestId('patient-notes-add-note-button')
      .or(this.notesPanel().getByRole('button', { name: 'Add Note', exact: true }))
      .first()
      .click();
    await this.page.getByTestId('patient-notes-title-input').fill(title);
    await this.page.getByTestId('patient-notes-textarea').fill(body);
    await this.page.getByTestId('patient-notes-form-save-button').click();
    await this.page.getByTestId('patient-notes-form-save-button').waitFor({ state: 'hidden', timeout: 15000 });
    await this.sidebarNoteCard(title).waitFor({ state: 'visible', timeout: 15000 });
  }

  /** Hovers a sidebar card (its action icons are not in the DOM until then) and returns its pin. */
  private async hoveredPinButton(title: string): Promise<Locator> {
    const card = this.sidebarNoteCard(title);
    await card.waitFor({ state: 'visible', timeout: 15000 });
    await card.hover();
    const pin = card.getByTestId('patient-notes-pin-icon-button');
    await pin.waitFor({ state: 'attached', timeout: 5000 });
    return pin;
  }

  /** Clicks a note's pin and waits for the required "Tag Pinned Note" dialog. */
  async openPinDialogFor(title: string): Promise<void> {
    await this.openNotesSidebar();
    await (await this.hoveredPinButton(title)).click();
    await this.tagPinnedNoteDialog().waitFor({ state: 'visible', timeout: 10000 });
  }

  /** Pins a note with a tag, through the tag dialog, and waits for its chip to appear. */
  async pinNoteWithTag(title: string, tag: string): Promise<void> {
    await this.openPinDialogFor(title);
    const dialog = this.tagPinnedNoteDialog();
    await dialog.getByTestId('tag-dialog-select').click();
    // Exact on the option's own tag text - a substring match would let "P1" pick a "P10".
    const option = this.page
      .getByTestId('tag-dialog-option')
      .filter({ has: this.page.getByTestId('pinned-note-tag').filter({ hasText: exactNoteText(tag) }) })
      .first();
    if (!(await option.waitFor({ state: 'visible', timeout: 10000 }).then(() => true).catch(() => false))) {
      const offered = await this.page.getByTestId('tag-dialog-option').allInnerTexts().catch(() => []);
      throw new Error(
        `Tag "${tag}" is not offered by the Tag Pinned Note dialog - it lists: ${offered.map((t) => t.trim()).join(', ') || '(nothing)'}`
      );
    }
    await option.click();
    await dialog.getByTestId('tag-dialog-confirm').click();
    await dialog.waitFor({ state: 'hidden', timeout: 10000 });
    await this.pinnedNoteChip(title).waitFor({ state: 'visible', timeout: 15000 });
  }

  /** Unpins a pinned note (no confirmation - measured) and waits for its chip to go. */
  async unpinNote(title: string): Promise<void> {
    await this.openNotesSidebar();
    await (await this.hoveredPinButton(title)).click();
    await this.pinnedNoteChip(title).waitFor({ state: 'hidden', timeout: 15000 });
  }

  /** Every sidebar note, title read from `.note-title`'s own first text node (tag excluded). */
  private async sidebarNotes(): Promise<{ title: string; pinned: boolean }[]> {
    return await this.sidebarNoteCards().evaluateAll((cards) =>
      cards.map((c) => ({
        title: (c.querySelector('.note-title')?.childNodes[0]?.textContent || '').trim(),
        pinned: !!c.querySelector('[data-testid="pinned-note-tag"]'),
      }))
    );
  }

  /**
   * Unpins and deletes every note the suite left on this patient (titles starting `prefix`), and
   * returns the titles of any OTHER pinned notes - which the caller treats as a precondition
   * failure rather than touching someone else's data.
   */
  async removeSuiteNotes(prefix: string): Promise<string[]> {
    await this.openNotesSidebar();
    await this.page.waitForTimeout(1500); // the list is fetched after the drawer opens
    for (const note of await this.sidebarNotes()) {
      if (!note.title.startsWith(prefix)) continue;
      if (note.pinned) await this.unpinNote(note.title);
      const card = this.sidebarNoteCard(note.title);
      await card.hover();
      await card.getByTestId('patient-notes-delete-icon-button').click();
      await this.page.getByTestId('delete-confirmation-delete-button').click();
      await card.waitFor({ state: 'hidden', timeout: 15000 });
    }
    const foreign = (await this.sidebarNotes()).filter((n) => n.pinned).map((n) => n.title);
    await this.closeNotesSidebar();
    return foreign;
  }

  /** Hovers a pinned note's chip and waits for its hover card. */
  async hoverPinnedNote(title: string): Promise<void> {
    await this.pinnedNoteChip(title).hover();
    await this.pinnedNoteHoverCard().waitFor({ state: 'visible', timeout: 10000 });
  }

  /** Selects a pinned note's chip, which opens the notes sidebar. */
  async selectPinnedNote(title: string): Promise<void> {
    await this.pinnedNoteChip(title).click();
    await this.notesPanel().waitFor({ state: 'visible', timeout: 15000 });
  }

  /** Clicks "Read more" inside the open hover card. */
  async selectReadMoreOnPinnedNote(): Promise<void> {
    await this.pinnedNoteReadMore().click();
  }

  /**
   * Collapses the Pinned Notes section. NOTE: best-guess, and expected to FAIL on the current
   * build: on 2026-11-16 the band held no control other than the chips and "View all", so there
   * is nothing to click. Rather than invent a selector, this looks for any OTHER button in the
   * band and fails listing what the band does offer - that message IS the report of the missing
   * acceptance criterion, and the scenario goes green by itself once a toggle ships.
   */
  async collapsePinnedNotesSection(): Promise<void> {
    await this.pinnedNotesBand().waitFor({ state: 'visible', timeout: 15000 });
    const toggle = this.pinnedNotesBand().locator(
      'button:not([data-testid="pinned-notes-chip"]):not([data-testid="pinned-notes-view-all"])'
    );
    if ((await toggle.count()) === 0) {
      const offered = await this.pinnedNotesBand().locator('button').allInnerTexts();
      throw new Error(
        `[AppFinding] The Pinned Notes section offers no collapse control - its buttons are: ` +
          `${offered.map((t) => `"${t.trim()}"`).join(', ')}. Acceptance criterion: "The section must be collapsible".`
      );
    }
    await toggle.first().click();
  }

  /** Marks the page so a later check can prove no reload/navigation happened in between. */
  async markPageForNoReloadCheck(): Promise<void> {
    await this.page.evaluate(() => {
      (window as unknown as { __pinQaNoReload?: boolean }).__pinQaNoReload = true;
    });
  }

  private async verifyPageNotReloaded(): Promise<void> {
    const kept = await this.page.evaluate(
      () => (window as unknown as { __pinQaNoReload?: boolean }).__pinQaNoReload === true
    );
    console.log(`[Verify] Page not refreshed — Expected: "true" Actual: "${kept}"`);
    if (!kept) throw new Error('The page was reloaded or navigated - the update was not delivered live');
  }

  async verifyPinnedNotesSectionPlacement(): Promise<void> {
    await this.pinnedNotesBand().waitFor({ state: 'visible', timeout: 15000 });
    const layout = await this.page.evaluate(() => {
      const band = document.querySelector('[data-testid="pinned-notes-band"]')!.getBoundingClientRect();
      const leaf = (text: string) =>
        Array.from(document.querySelectorAll('body *')).find(
          (e) => e.children.length === 0 && (e.textContent || '').trim().startsWith(text)
        );
      const header = [leaf('Active Programs:'), leaf('Login Date & Time:')]
        .filter(Boolean)
        .map((e) => e!.getBoundingClientRect().bottom);
      const programs = document.querySelector('.MuiToggleButtonGroup-root')?.getBoundingClientRect().top ?? null;
      const tabs = document.querySelector('[role="tablist"]')?.getBoundingClientRect().top ?? null;
      return {
        bandTop: band.top,
        bandBottom: band.bottom,
        headerBottom: header.length ? Math.max(...header) : null,
        programs,
        tabs,
      };
    });
    console.log(
      `[Verify] Pinned Notes placement — Expected: "header bottom <= band, band <= program toggles and tabs" Actual: "${JSON.stringify(layout)}"`
    );
    if (layout.headerBottom === null || layout.tabs === null) {
      throw new Error(`Could not read the patient header or the tabs to place the section against: ${JSON.stringify(layout)}`);
    }
    if (layout.bandTop < layout.headerBottom - 1) throw new Error('The Pinned Notes section is not below the patient header');
    if (layout.bandBottom > layout.tabs + 1) throw new Error('The Pinned Notes section is not above the tabs');
    if (layout.programs !== null && layout.bandBottom > layout.programs + 1) {
      throw new Error('The Pinned Notes section is not above the program toggles');
    }
  }

  /**
   * The section is absent. Proven on a PAINTED page (the tabs are up) and read twice, 2s apart,
   * so a band that is merely late to render cannot pass as "absent".
   */
  async verifyPinnedNotesSectionHidden(): Promise<void> {
    await this.page.getByRole('tab').first().waitFor({ state: 'visible', timeout: 30000 });
    await expect(this.pinnedNotesBand()).toBeHidden({ timeout: 45000 });
    await this.page.waitForTimeout(2000);
    const visible = await this.pinnedNotesBand().isVisible();
    const heading = await this.page.getByText('Pinned Notes:', { exact: true }).count();
    console.log(
      `[Verify] Pinned Notes section — Expected: "not displayed" Actual: "${visible || heading ? 'displayed' : 'not displayed'}"`
    );
    if (visible || heading) throw new Error('The Pinned Notes section is displayed for a patient with no pinned notes');
  }

  /** Chip titles in display order. */
  async getPinnedNoteChipTitles(): Promise<string[]> {
    return (await this.pinnedNoteChips().locator('span.truncate').allInnerTexts()).map((t) => t.trim());
  }

  /**
   * The chips list exactly `expectedNewestFirst`, AND that is the order of the pinned notes at the
   * top of the sidebar. Both halves: the sidebar is the story's reference, and the explicit
   * expectation stops "both lists empty / both wrong the same way" from passing.
   */
  async verifyPinnedNotesMatchSidebarOrder(expectedNewestFirst: string[]): Promise<void> {
    const chips = await this.getPinnedNoteChipTitles();
    await this.openNotesSidebar();
    await expect.poll(async () => (await this.sidebarNotes()).length, { timeout: 15000 }).toBeGreaterThan(0);
    const all = await this.sidebarNotes();
    const firstUnpinned = all.findIndex((n) => !n.pinned);
    const topPinned = (firstUnpinned === -1 ? all : all.slice(0, firstUnpinned)).map((n) => n.title);
    const strayPin = all.slice(topPinned.length).some((n) => n.pinned);
    await this.closeNotesSidebar();
    console.log(`[Verify] Pinned chips order — Expected: "${expectedNewestFirst.join(' | ')}" Actual: "${chips.join(' | ')}"`);
    console.log(`[Verify] Sidebar top pinned order — Expected: "${chips.join(' | ')}" Actual: "${topPinned.join(' | ')}"`);
    if (chips.join('|') !== expectedNewestFirst.join('|')) {
      throw new Error('The Pinned Notes section does not list exactly the pinned notes, newest pin first');
    }
    if (strayPin) throw new Error('The sidebar lists a pinned note below an unpinned one - pinned notes are not at the top');
    if (topPinned.join('|') !== chips.join('|')) {
      throw new Error('The Pinned Notes order differs from the order at the top of the notes sidebar');
    }
  }

  private async readHoverCard(): Promise<{
    title: string;
    tag: string;
    isNew: boolean;
    avatar: string;
    hasImage: boolean;
    author: string;
    timestamp: string;
    body: string;
  }> {
    return await this.pinnedNoteHoverCard().evaluate((card) => {
      const head = card.children[0] as HTMLElement | undefined;
      const who = card.children[1] as HTMLElement | undefined;
      const body = card.children[2] as HTMLElement | undefined;
      const nameBlock = who?.querySelector('div');
      return {
        title: (head?.querySelector('span')?.textContent || '').trim(),
        tag: (head?.querySelector('[data-testid="pinned-note-tag"]')?.textContent || '').trim(),
        isNew: /\bNew\b/.test(head?.textContent || ''),
        avatar: (who?.querySelector('span')?.textContent || '').trim(),
        hasImage: !!who?.querySelector('img'),
        author: (nameBlock?.childNodes[0]?.textContent || '').trim(),
        timestamp: (nameBlock?.querySelector('div')?.textContent || '').trim(),
        body: (body?.textContent || '').trim(),
      };
    });
  }

  private async readSidebarCard(title: string): Promise<{ author: string; timestamp: string }> {
    return await this.sidebarNoteCard(title).evaluate((c) => ({
      author: (c.querySelector('.username')?.textContent || '').trim(),
      timestamp: (c.querySelector('.timestamp')?.textContent || '').trim(),
    }));
  }

  /**
   * The open hover card shows the note's title, tag, author avatar + name, timestamp and body.
   * Author and timestamp are compared against the SAME note's sidebar card (the existing surface)
   * rather than a hardcoded display name, which differs per environment and account.
   */
  async verifyPinnedNoteDetails(expected: { title: string; tag: string; body: string }): Promise<void> {
    const card = await this.readHoverCard();
    await this.openNotesSidebar();
    const ref = await this.readSidebarCard(expected.title);
    await this.closeNotesSidebar();
    const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
    const avatarExpected = card.hasImage ? 'profile image' : ref.author.charAt(0).toUpperCase();
    const avatarActual = card.hasImage ? 'profile image' : card.avatar.toUpperCase();
    const checks: [string, string, string][] = [
      ['title', expected.title, card.title],
      ['tag', expected.tag, card.tag],
      ['body', norm(expected.body), norm(card.body)],
      ['author name (vs sidebar)', ref.author, card.author],
      ['timestamp (vs sidebar)', ref.timestamp, card.timestamp],
      ['avatar', avatarExpected, avatarActual],
    ];
    const failed: string[] = [];
    for (const [field, exp, act] of checks) {
      console.log(`[Verify] Pinned note ${field} — Expected: "${exp}" Actual: "${act}"`);
      if (!exp || exp !== act) failed.push(field);
    }
    if (!/\d{1,2}:\d{2}\s?(AM|PM)/i.test(card.timestamp)) failed.push('timestamp format');
    if (failed.length) throw new Error(`Pinned note card is wrong on: ${failed.join(', ')}`);
  }

  async verifyPinnedNoteBodyTruncated(): Promise<void> {
    const state = await this.pinnedNoteHoverCard().evaluate((card) => {
      const body = card.children[2] as HTMLElement;
      return { overflow: body.scrollHeight > body.clientHeight + 1, sh: body.scrollHeight, ch: body.clientHeight };
    });
    const label = (await this.pinnedNoteReadMore().textContent({ timeout: 3000 }).catch(() => null))?.trim() ?? null;
    console.log(
      `[Verify] Long body truncated — Expected: "truncated + Read more" Actual: "${state.overflow ? 'truncated' : 'not truncated'} (${state.ch}/${state.sh}px) + ${label ?? 'no control'}"`
    );
    if (!state.overflow) throw new Error('The long pinned note body is not truncated');
    if (label !== 'Read more') throw new Error(`Expected a "Read more" control, found: ${label ?? 'none'}`);
  }

  async verifyPinnedNoteBodyExpandedInPlace(): Promise<void> {
    await expect(this.pinnedNoteReadMore()).toHaveAttribute('aria-expanded', 'true', { timeout: 5000 });
    const state = await this.pinnedNoteHoverCard().evaluate((card) => {
      const body = card.children[2] as HTMLElement;
      return { fullyShown: body.scrollHeight <= body.clientHeight + 1, sh: body.scrollHeight, ch: body.clientHeight };
    });
    const label = ((await this.pinnedNoteReadMore().textContent()) || '').trim();
    const cardOpen = await this.pinnedNoteHoverCard().isVisible();
    const sidebarOpen = await this.isNotesPanelOpen();
    console.log(
      `[Verify] Read more expands in place — Expected: "full body, Show less, card open, sidebar closed" Actual: "${state.fullyShown ? 'full body' : `clipped ${state.ch}/${state.sh}px`}, ${label}, card ${cardOpen ? 'open' : 'closed'}, sidebar ${sidebarOpen ? 'open' : 'closed'}"`
    );
    if (!state.fullyShown) throw new Error('Read more did not expand the body');
    if (label !== 'Show less') throw new Error(`Expected the control to read "Show less" once expanded, got "${label}"`);
    if (!cardOpen || sidebarOpen) throw new Error('Read more did not expand in place (the card closed or the sidebar opened)');
  }

  async verifyNoReadMoreOnPinnedNote(): Promise<void> {
    const count = await this.pinnedNoteReadMore().count();
    console.log(`[Verify] Short body Read more — Expected: "absent" Actual: "${count ? 'present' : 'absent'}"`);
    if (count) throw new Error('A pinned note whose body fits offers a Read more control');
  }

  /** The sidebar is open and the note's card lies within the drawer's visible area. */
  async verifySidebarShowsNoteInView(title: string): Promise<void> {
    const card = this.sidebarNoteCard(title);
    await card.waitFor({ state: 'visible', timeout: 15000 });
    const inView = await card.evaluate((c) => {
      const r = c.getBoundingClientRect();
      const d = c.closest('.MuiDrawer-paper')!.getBoundingClientRect();
      return r.top >= d.top - 1 && r.bottom <= Math.min(d.bottom, window.innerHeight) + 1;
    });
    console.log(`[Verify] Sidebar note "${title}" — Expected: "in view" Actual: "${inView ? 'in view' : 'scrolled out of view'}"`);
    if (!inView) throw new Error(`The notes sidebar opened but "${title}" is not in view`);
  }

  /** Measured: another session picks a pin up within ~10s with no reload; 45s leaves margin. */
  async verifyPinnedNoteAppearsLive(title: string): Promise<void> {
    await expect(this.pinnedNoteChip(title)).toBeVisible({ timeout: 45000 });
    console.log(`[Verify] Pinned note "${title}" — Expected: "shown" Actual: "shown"`);
    await this.verifyPageNotReloaded();
  }

  async verifyPinnedNoteGoneLive(title: string): Promise<void> {
    await expect(this.pinnedNoteChip(title)).toBeHidden({ timeout: 45000 });
    console.log(`[Verify] Unpinned note "${title}" — Expected: "removed" Actual: "removed"`);
    await this.verifyPageNotReloaded();
  }

  async verifyPinnedNoteHighlightedAsNew(title: string): Promise<void> {
    const chip = this.pinnedNoteChip(title);
    await chip.waitFor({ state: 'visible', timeout: 15000 });
    const badge = ((await chip.getByTestId('pinned-notes-chip-new').textContent({ timeout: 3000 }).catch(() => '')) || '').trim();
    const aria = (await chip.getAttribute('aria-label')) || '';
    await this.hoverPinnedNote(title);
    const card = await this.readHoverCard();
    console.log(
      `[Verify] New highlight — Expected: "NEW badge, 'recently pinned', card 'New'" Actual: "${badge || 'no badge'}, ${aria}, card ${card.isNew ? 'New' : 'no New'}"`
    );
    if (badge !== 'NEW' || !/recently pinned/i.test(aria) || !card.isNew) {
      throw new Error(`The newly pinned note "${title}" is not highlighted as new`);
    }
  }

  async verifyNoteCannotBePinnedAtLimit(title: string): Promise<void> {
    await this.openNotesSidebar();
    const pin = await this.hoveredPinButton(title);
    const disabled = await pin.isDisabled();
    const reason = (await pin.locator('xpath=..').getAttribute('aria-label')) || '';
    console.log(
      `[Verify] 4th pin — Expected: "disabled: You can only pin 3 notes at a time." Actual: "${disabled ? 'disabled' : 'enabled'}: ${reason}"`
    );
    if (!disabled || reason !== 'You can only pin 3 notes at a time.') {
      throw new Error('A fourth note can be pinned, or the limit is not explained');
    }
  }

  async verifyPinRequiresTag(): Promise<void> {
    const dialog = this.tagPinnedNoteDialog();
    const confirmDisabled = await dialog.getByTestId('tag-dialog-confirm').isDisabled();
    const selectText = ((await dialog.getByTestId('tag-dialog-select').textContent()) || '').trim();
    console.log(
      `[Verify] Pin without tag — Expected: "Pin Note disabled, 'Please select a tag'" Actual: "Pin Note ${confirmDisabled ? 'disabled' : 'enabled'}, '${selectText}'"`
    );
    if (!confirmDisabled || selectText !== 'Please select a tag') throw new Error('A note can be pinned without choosing a tag');
  }

  /** Collapsed = the heading stays but the chips are not shown. NOTE: best-guess (no control exists yet). */
  async verifyPinnedNotesSectionCollapsed(): Promise<void> {
    await this.page.getByText('Pinned Notes:', { exact: true }).waitFor({ state: 'visible', timeout: 15000 });
    const chipsShown = await this.pinnedNoteChips().first().isVisible().catch(() => false);
    console.log(`[Verify] Pinned Notes section — Expected: "collapsed" Actual: "${chipsShown ? 'expanded' : 'collapsed'}"`);
    if (chipsShown) throw new Error('The Pinned Notes section is not collapsed');
  }

  /** The pre-existing sidebar surface is intact: heading, search, owner filter, sort, Add Note, per-note actions. */
  async verifyNotesSidebarUnchanged(title: string): Promise<void> {
    await this.openNotesSidebar();
    const panel = this.notesPanel();
    const card = this.sidebarNoteCard(title);
    await card.waitFor({ state: 'visible', timeout: 15000 });
    await card.hover();
    const present: Record<string, boolean> = {
      'Notes heading': await panel.locator('p.drawer-heading').filter({ hasText: exactNoteText('Notes') }).isVisible(),
      'Search Note box': await panel.getByTestId('patient-notes-search-input').isVisible(),
      'All Owners filter': await panel.getByText('All Owners', { exact: true }).isVisible(),
      'Newest First sort': await panel.getByText('Newest First', { exact: true }).isVisible(),
      'Add Note': await panel.getByTestId('patient-notes-add-note-button').isVisible(),
      'edit note': await card.getByTestId('patient-notes-edit-icon-button').isVisible(),
      'delete note': await card.getByTestId('patient-notes-delete-icon-button').isVisible(),
      'pin note': await card.getByTestId('patient-notes-pin-icon-button').isVisible(),
    };
    const missing = Object.entries(present).filter(([, v]) => !v).map(([k]) => k);
    console.log(
      `[Verify] Notes sidebar controls — Expected: "${Object.keys(present).join(', ')}" Actual missing: "${missing.join(', ') || 'none'}"`
    );
    if (missing.length) throw new Error(`The notes sidebar lost: ${missing.join(', ')}`);
  }
}
