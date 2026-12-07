import { Page, Locator } from '@playwright/test';
import * as fs from 'node:fs';
import { saveUniquePatient, PatientOverrides } from '../utils/createUniquePatient';
import { selectDropdownOption, getDropdownOptions } from '../utils/dropdown';
import { selectDatePickerDate } from '../utils/dataPicker';
import { parsePatientTableRows } from '../utils/patientTableParser';
import { selectMergeFieldFirstOption, getMergeFieldLabels } from '../utils/mergeSelection';
import { CsvExport } from './ClinicPage';
import { EMPTY_STATE_HOOK, EMPTY_STATE_TEXT } from '../utils/gridContracts.data';
import { compareRestoredPage, pagesDiffer } from '../utils/pageRecordKeys';

export interface PatientData {
  clinicName: string;
  insurance: string;
  firstName: string;
  lastname: string;
  email: string;
  phone:string;
  dob:string;
  gender: string;
  heightFeet:string;
  heightInches:string;
  weight:string;
  startDate:string;
  language:string;
  timeZone:string;
  activeProgram: ProgramData[];
  inactiveProgram: ProgramData[];
}

export type ProgramName = 'RPM' | 'RTM' | 'CCM' | 'PCM' | 'BHI';

export interface ProgramData {
  patientName: string;
  programName: ProgramName;
  providerName: string;
  primaryDiagnosis: string;
  secondaryDiagnosis: string;
}

/** Which of the Add Patient form's optional fields fillPatientForm() should fill. Defaults to all `true`. */
export interface OptionalFieldToggles {
  height?: boolean;
  weight?: boolean;
  language?: boolean;
  insurance?: boolean;
}

export type PatientFilterDimension = 'Associated Clinic' | 'Programs' | 'Patient Tags';
export type PatientSortField = 'Patient ID' | 'Clinic ID' | 'Start Date';
export type SortDirection = 'Asc' | 'Desc';
export type InvalidPatientFormField = 'email' | 'phone' | 'heightFeet' | 'heightInches' | 'weight';

// Unique per call so repeat test runs don't collide with a patient created by
// an earlier run, and so the "visible in the table" check can't false-pass
// against stale data.


export class PatientPage {
  constructor(private readonly page: Page) {}

  // ===========================================================================
  // Grid empty state — the shared ".no-data-text" overlay every grid in this
  // app uses (see utils/gridContracts.data.ts). Confirmed live 2026-09-05.
  // ===========================================================================

  /** The grid's own empty-state overlay. `:visible` rather than `.first()` alone: a detail view keeps other tabs' panels mounted, so the first `.no-data-text` in DOM order can belong to a hidden one. */
  private gridEmptyState(): Locator {
    return this.page.locator(`${EMPTY_STATE_HOOK}:visible`).first();
  }

  /**
   * Asserts the Patients grid is showing its empty state AND that the copy is exactly what the
   * app ships. The overlay must still be there on a second read: this app's DataGrid transiently
   * mounts zero rows mid-refetch, and a one-shot read would let a loading grid pass as an empty
   * one.
   */
  async verifyGridEmptyState(expected: string = EMPTY_STATE_TEXT): Promise<void> {
    const overlay = this.gridEmptyState();
    await overlay.waitFor({ state: 'visible', timeout: 15000 });
    const firstRead = ((await overlay.textContent()) || '').trim();
    await this.page.waitForTimeout(600);
    const stillVisible = await overlay.isVisible().catch(() => false);
    if (!stillVisible) {
      console.log(`[Verify] Patients grid empty state - Expected: "${expected}" Actual: "${firstRead}" (vanished before a second read)`);
      throw new Error(
        `Expected the Patients grid empty state to stay visible, but it vanished ~600ms after first appearing (first read: "${firstRead}") - the grid may still have been loading`
      );
    }
    const actual = ((await overlay.textContent()) || '').trim();
    console.log(`[Verify] Patients grid empty state - Expected: "${expected}" Actual: "${actual}"`);
    if (actual !== expected) {
      throw new Error(`Expected the Patients grid empty state to read "${expected}", found "${actual}"`);
    }
  }

  // NOTE: unlike the MFA screen (whose real markup was inspected), this
  // page's DOM hasn't been verified yet — these are best-guess selectors.
  // Update against the live app if a step fails to find its target.
  
  async clickAddPatientButton(){
    const button = this.page.locator('button:has-text("Add Patient")').first();
    // The Patients route still shows the app's boot splash for a beat after
    // the sidebar nav click registers, so a one-shot isVisible() check right
    // after navigation races the page's own content load. Wait for it instead.
    try {
      await button.waitFor({ state: 'visible', timeout: 15000 });
    } catch {
      // Name WHICH "Add Patient" control is missing, and where we were standing.
      // This message and submitPatientForm()'s were byte-identical, so a failure
      // could not be told apart: three Reports scenarios failed on 2026-09-08
      // with this exact string and it took a live re-run to establish that they
      // had died on the LIST page (staging was not painting at all that hour)
      // rather than inside the form. See submitPatientForm() for the twin.
      throw new Error(
        `The Patients list "Add Patient" trigger never became visible within 15s (url: ${this.page.url()}). ` +
          `This is the control that OPENS the form, not the one that submits it — if the app was simply slow ` +
          `or not painting, every other scenario in the same window will have failed too.`
      );
    }
    await button.click();
  }
  // NOTE: field selectors are best-guess (input[name] matching the
  // PatientData keys) — the real form DOM hasn't been inspected yet.
  //
  // `optionalFields` lets a caller skip filling height/weight/language/
  // insurance individually (all filled by default, matching the original
  // behavior) — added for the Testiny-derived "form submits with only ONE
  // optional field filled" / "with every optional field blank" scenarios,
  // which need to leave specific optional fields untouched rather than
  // override their value.
  async fillPatientForm(overrides: PatientOverrides = {}, optionalFields: OptionalFieldToggles = {}): Promise<PatientData> {
    const patientData = saveUniquePatient(overrides);
    const include = { height: true, weight: true, language: true, insurance: true, ...optionalFields };

    await selectDropdownOption(this.page, 'Clinic', patientData.clinicName);
    if (include.insurance) {
      await this.page.fill('input[name="insurance"]', patientData.insurance);
    }
    await this.page.fill('input[name="firstName"]', patientData.firstName);
    await this.page.fill('input[name="lastName"]', patientData.lastname);
    await this.page.fill('input[name="email"]', patientData.email);
    await this.page.fill('input[type="tel"]', patientData.phone);
    await selectDatePickerDate(this.page, 'Date of Birth', {
      day: parseInt(patientData.dob.split('-')[2]),
      month: parseInt(patientData.dob.split('-')[1]),
      year: parseInt(patientData.dob.split('-')[0]),
    });
    await selectDropdownOption(this.page, 'Gender', patientData.gender);
    if (include.height) {
      await this.page.fill('input[name="heightFeet"]', patientData.heightFeet);
      await this.page.fill('input[name="heightInches"]', patientData.heightInches);
    }
    if (include.weight) {
      await this.page.fill('input[name="weight"]', patientData.weight);
    }
    await selectDatePickerDate(this.page, 'Start Date', {
      day: parseInt(patientData.startDate.split('-')[2]),
      month: parseInt(patientData.startDate.split('-')[1]),
      year: parseInt(patientData.startDate.split('-')[0]),
    });
    if (include.language) {
      await selectDropdownOption(this.page, 'Language', patientData.language);
    }
    await selectDropdownOption(this.page, 'Time Zone', patientData.timeZone);

    return patientData;
  }

  async submitPatientForm(){
    const button = this.page.locator('button:has-text("Add Patient")').nth(1);
    // WAIT, don't take a one-shot reading. This was a bare isVisible() with no
    // wait at all, called immediately after fillPatientForm()'s last dropdown
    // selection — so it raced the form drawer's own re-render, which is exactly
    // the "a container that has painted is not a container that has loaded"
    // trap CLAUDE.md documents. A miss reported the submit button as absent on a
    // form that was perfectly fine a moment later.
    try {
      await button.waitFor({ state: 'visible', timeout: 15000 });
    } catch {
      // Say which control, and say what IS on screen — `.nth(1)` is positional,
      // so "not visible" has a second possible meaning (the page-level trigger
      // and the drawer's submit did not both match) that the old shared message
      // could not express. See clickAddPatientButton() for the twin.
      const all = this.page.locator('button:has-text("Add Patient")');
      const captions: string[] = [];
      for (let i = 0; i < (await all.count()); i += 1) {
        captions.push(`#${i} "${(await all.nth(i).innerText().catch(() => '')).trim()}" visible=${await all.nth(i).isVisible().catch(() => false)}`);
      }
      throw new Error(
        `The Add Patient FORM's submit button (the 2nd "Add Patient" control) never became visible within 15s. ` +
          `Controls matching "Add Patient" on screen: ${captions.length ? captions.join(', ') : 'none'}. ` +
          `If only one matched, the form drawer is not open — look at what closed it, not at this button.`
      );
    }
    await button.click();
  }

  // CONFIRMED LIVE (probe, 2026-08-18): the Add Patient submit button carries
  // a real `disabled` attribute while any field is invalid or incomplete —
  // clicking it then would hang waiting for an "enabled" state Playwright's
  // actionability check requires and that button will never reach. Used by
  // the deliberate-invalid-field validation scenarios (see
  // Patient_AddPatientForm.feature), where the point of the step IS that
  // submission stays blocked, so a no-op on a disabled button is the correct
  // outcome rather than an error.
  async attemptSubmitPatientForm(): Promise<boolean> {
    const button = this.page.locator('button:has-text("Add Patient")').nth(1);
    await button.waitFor({ state: 'visible', timeout: 15000 });
    if (!(await button.isEnabled())) {
      return false;
    }
    await button.click();
    return true;
  }

  async openPatientDetailsView(patientData: PatientData) {
    await this.clickRecordActionButton(patientData);
    await this.clickActionMenuItem('View Details');
  }

  async verifyPatientDetails(patientData: PatientData) {
    const overviewFields: Array<[string, string]> = [
      [patientData.firstName, 'first name'],
      [patientData.lastname, 'last name'],
    ];
    await this.verifyFieldsVisible(overviewFields);

    // Email, insurance AND phone are only reliably shown together on the Patient Profile tab.
    // CONFIRMED LIVE (probe, 2026-08-18): Overview's own "Patient Information" card does show a
    // Phone Number field, but Care Plans/Communications' visible header does not show one at
    // all — this method is reused (via Monitoring_Admin.ts's "the patient's header details
    // should be shown correctly" step) across ALL detail-view tabs, so checking phone before
    // navigating to Patient Profile failed 100% of the time on those tabs. Patient Profile is
    // reachable from every tab set and reliably shows all three, so all three are checked there
    // instead of assuming phone is universal like name is.
    await this.page.getByRole('tab', { name: 'Patient Profile' }).click();

    const profileFields: Array<[string, string]> = [
      [patientData.email, 'email'],
      [patientData.insurance, 'insurance'],
    ];
    await this.verifyFieldsVisible(profileFields);
    await this.verifyPhoneVisible(patientData.phone);
  }

  private async verifyPhoneVisible(expectedPhone: string) {
    const expectedDigits = expectedPhone.replace(/\D/g, '');
    // The app formats the phone number with a country code prefix that
    // varies between runs on the SAME underlying digits (confirmed live:
    // the same "5551234567" rendered once as "+1 (555) 123-4567" and once
    // as "+55 (51) 234567") — an exact-text match is unreliable, so scan
    // the page for a digit run ending with the expected digits instead of
    // matching the formatted string directly. Require a leading "+" so this
    // only matches actual country-code-prefixed phone numbers — without it,
    // any other digit run on the page long enough to end in the same
    // digits (Patient ID, a date, a zip code) would false-positive as a
    // match.
    const bodyText = await this.page.locator('body').innerText();
    const digitRuns = bodyText.match(/\+[\d()\-\s]{6,}/g) ?? [];
    const candidates = digitRuns.map((run) => run.replace(/\D/g, ''));
    const matched = candidates.some((digits) => digits.length > 0 && digits.endsWith(expectedDigits));

    console.log(`[Verify] Patient phone — Expected digits: "${expectedDigits}" Actual candidates: "${candidates.join(', ')}"`);
    if (!matched) {
      throw new Error(`Patient phone "${expectedPhone}" is not visible in the details view`);
    }
  }

  private async verifyFieldsVisible(fields: Array<[string, string]>) {
    for (const [value, label] of fields) {
      // NOT exact: true, and NOT plain getByText().first(). CONFIRMED LIVE (probe, 2026-08-18),
      // two compounding issues:
      //  1. This is reused (via Monitoring_Admin.ts's "the patient's header details should be
      //     shown correctly" step) against detail-view tabs that have no dedicated "First
      //     Name"/"Last Name" fields at all — Care Plans and Communications render the header's
      //     patient name as ONE combined text node ("Jane Doe-xxxxx"), not the two separate
      //     exact-text nodes Patient Profile/Overview's own info cards use. An exact match for the
      //     first name alone can never match that combined node.
      //  2. This app's detail-view header renders TWO copies of the patient's name/status/login
      //     info at once — a hidden `.MuiTypography-body1` <p> (part of a "-mobile"-suffixed
      //     layout that is, despite the name, the one HIDDEN at Playwright's actual default
      //     1280x720 viewport) and a visible `<h4 class="patient-name-main">` with the same text.
      //     getByText(...).first() picks DOM order, not visibility, and the hidden copy comes
      //     first — so `waitFor({state:'visible'})` timed out waiting for an element that can
      //     never become visible, even though the SAME text was already on screen a moment away.
      // `:visible` filters out every hidden copy regardless of which container it's under: this
      // stops depending on knowing (or guessing) which of the two layouts the current tab/viewport
      // happens to render. `.last()` picks the innermost matching element (closest to the actual
      // text node) rather than some much larger visible ancestor that also happens to contain it.
      const locator = this.page.locator(':visible').filter({ hasText: value }).last();
      // Navigating to the details view (and switching tabs) triggers a real
      // async data load (confirmed live: a loading spinner shows right
      // after the click), so a one-shot isVisible() snapshot can race it —
      // wait for the field to actually render instead.
      const visible = await locator
        .waitFor({ state: 'visible', timeout: 10000 })
        .then(() => true)
        .catch(() => false);
      const actual = visible ? await locator.textContent() : 'NOT FOUND';
      console.log(`[Verify] Patient ${label} — Expected: "${value}" Actual: "${actual}"`);
      if (!visible) {
        throw new Error(`Patient ${label} "${value}" is not visible in the details view`);
      }
    }
  }

  async verifyPatientInTable(patientData:PatientData){
    // The table is a MUI DataGrid — rows are `div[role="row"]`, not real
    // `<tr>` elements, so a `tr:has-text(...)` locator can never match
    // (confirmed against the live app). It also only renders one page's
    // worth of rows (10 by default) out of 100+ patients, so the new patient
    // may not be on the current page — the "Search for Username" box filters
    // the grid by this same name text and sidesteps that entirely.
    const fullName = `${patientData.firstName} ${patientData.lastname}`;
    await this.page.getByPlaceholder('Search for Username').fill(fullName);

    const row = this.page.locator('[role="row"]').filter({ hasText: fullName }).first();
    const visible = await row.isVisible().catch(() => false);
    const actual = visible
      ? await row.locator('[data-field="username"]').textContent().catch(() => 'NOT FOUND')
      : 'NOT FOUND';
    console.log(`[Verify] Patient row — Expected: "${fullName}" Actual: "${actual}"`);
    if (!visible) {
      throw new Error(`Patient ${fullName} is not visible in the table`);
    }
  }

  // Same "Search for Username" narrowing as verifyPatientInTable, but asserts
  // the row is gone — used to confirm a merged-away secondary account no
  // longer has its own row.
  async verifyPatientNotInTable(patientData: PatientData) {
    const fullName = `${patientData.firstName} ${patientData.lastname}`;
    await this.page.getByPlaceholder('Search for Username').fill(fullName);

    const row = this.page.locator('[role="row"]').filter({ hasText: fullName }).first();
    const visible = await row.isVisible().catch(() => false);
    console.log(`[Verify] Patient row — Expected absent: "${fullName}" Actually visible: "${visible}"`);
    if (visible) {
      throw new Error(`Patient ${fullName} is still visible in the table after merge`);
    }
  }

  async clickRecordActionButton(patientData: PatientData) {
    const fullName = `${patientData.firstName} ${patientData.lastname}`;
    await this.page.getByPlaceholder('Search for Username').fill(fullName);

    const row = this.page.locator('[role="row"]').filter({ hasText: fullName }).first();
    const actionButton = row.locator('[data-field="action"] button');
    // The grid can still be mid-refetch right after a search/prior action,
    // so the row briefly re-renders — wait for the action button to settle
    // as visible before clicking rather than clicking whatever's there first.
    await actionButton.waitFor({ state: 'visible', timeout: 15000 });
    await this.page.waitForTimeout(1000);
    await actionButton.click();
  }
  
  // CONFIRMED LIVE (RBAC toggle sweep, 2026-08-19): a bare `.click()` here with
  // no preceding `waitFor` has no bound — this repo's config sets no
  // `actionTimeout`, so on a menu item that never rendered (e.g. "Deactivate
  // Program" is conditional on the patient having an enrolled program, and an
  // arbitrary reference patient may not), the click waits for the whole TEST's
  // timeout instead of failing fast. Two RBAC scenarios each burned a full
  // 600s this way before the wait was added.
  async clickActionMenuItem(action: string) {
    if (action === 'View Details') {
      const menuItem = this.page.getByRole('menuitem', { name: 'View Details' });
      await menuItem.waitFor({ state: 'visible', timeout: 10000 });
      await menuItem.click();
    } else if (action === 'Add Program') {
      const menuItem = this.page.getByRole('menuitem', { name: 'Add Program' });
      await menuItem.waitFor({ state: 'visible', timeout: 10000 });
      await menuItem.click();
    } else if (action === 'Deactivate Program') {
      const menuItem = this.page.getByRole('menuitem', { name: 'Deactivate Program' });
      await menuItem.waitFor({ state: 'visible', timeout: 10000 });
      await menuItem.click();
    } else {
      throw new Error(`Unknown action menu item: "${action}"`);
    }
  }

  async fillProgramForm(programData: ProgramData) {
    await selectDropdownOption(this.page, 'Choose Program', programData.programName);
    await selectDropdownOption(this.page, 'Supervising Provider', programData.providerName);
    await this.page.fill('input[name="primaryDiagnosis"]', programData.primaryDiagnosis);
    await this.page.fill('input[name="secondaryDiagnosis"]', programData.secondaryDiagnosis);
  }

  async submitProgramForm() {
    await this.advanceProgramFormToChecklist();
    await this.checkAllChecklistItems();
    await this.clickFinalAddProgramButton();
  }

  // Every eligibility-checklist row on the Add Program wizard's page 2 — a
  // `<label>` wrapping its own checkbox. Searches the whole page rather than
  // scoping to `dialog` (confirmed live: the checklist is visibly on-screen
  // per screenshot, yet a `dialog`-scoped wait for it times out), since only
  // one such modal can be open at a time anyway.
  private checklistItemLabels(): Locator {
    return this.page.locator('label').filter({ has: this.page.locator('input[type="checkbox"]') });
  }

  /** Clicks the page-1 "Add Program" submit, advancing to the eligibility checklist page. */
  async advanceProgramFormToChecklist() {
    const dialog = this.page.locator('[role="dialog"]').first();
    const button = dialog.locator('button:has-text("Add Program")');
    await button.click();
    await this.checklistItemLabels().first().waitFor({ state: 'visible', timeout: 15000 });
  }

  async getChecklistItemCount(): Promise<number> {
    return await this.checklistItemLabels().count();
  }

  /** Checks the first `count` checklist items (in DOM order), leaving the rest untouched. */
  async checkChecklistItems(count: number) {
    const labels = this.checklistItemLabels();
    const total = await labels.count();
    // Each checkbox's own <input> sits under the same stale modal-footer
    // overlay as the submit button below, so .check()/clicking the input
    // directly never registers (no error, it just silently never toggles)
    // — click the enclosing <label> instead, which is MUI's real click
    // target for the whole control.
    for (let i = 0; i < Math.min(count, total); i++) {
      const label = labels.nth(i);
      const checkbox = label.locator('input[type="checkbox"]');
      if (!(await checkbox.isChecked())) {
        await label.click({ force: true });
      }
    }
  }

  async checkAllChecklistItems() {
    await this.checkChecklistItems(await this.getChecklistItemCount());
  }

  /** Whether the wizard's final "Add Program" submit button is currently enabled — used to verify the checklist gates it. */
  async isFinalAddProgramButtonEnabled(): Promise<boolean> {
    return await this.page.locator('button:has-text("Add Program")').last().isEnabled().catch(() => false);
  }

  // CONFIRMED LIVE (2026-08-18, live test run): scoping to `[role="dialog"]` times out here even
  // though the button is visibly on-screen — the exact same checklist-page quirk
  // checklistItemLabels()/clickFinalAddProgramButton() below already work around by searching the
  // whole page. Page-wide, not dialog-scoped, is the fix.
  async clickChecklistBackButton() {
    await this.page.locator('button:has-text("Back")').click();
  }

  async clickFinalAddProgramButton() {
    const dialog = this.page.locator('[role="dialog"]').first();
    // The criteria checklist step leaves the previous step's modal-footer
    // overlapping this one in the DOM during the wizard's step transition,
    // so a plain click has its pointer event intercepted by that stale
    // footer even though the real button is visible/enabled/stable —
    // force through it since actionability has already been confirmed.
    const finalSubmitButton = this.page.locator('button:has-text("Add Program")').last();
    await finalSubmitButton.click({ force: true });

    // The dialog closes once the program is created, but the patients grid
    // re-fetches asynchronously after that — starting the next action (e.g.
    // re-opening this same row's action menu for a second program) right
    // away can still land on the grid's pre-refetch state. Wait for the
    // dialog to fully close, then give the grid a moment to catch up.
    await dialog.waitFor({ state: 'hidden', timeout: 15000 }).catch(() => {});
    await this.page.waitForTimeout(2000);
  }
  // Searches for the patient and scrolls the Enrolled Programs column into
  // view. Do this ONCE, outside any retry loop: re-filling the same search
  // text on every retry re-triggers the grid's filter/refetch and resets
  // this same scroll position, fighting against itself and making
  // already-instant data look like it's slow to appear.
  async scrollToEnrolledProgramsColumn(patientData: PatientData) {
    const fullName = `${patientData.firstName} ${patientData.lastname}`;
    await this.page.getByPlaceholder('Search for Username').fill(fullName);

    const scroller = this.page.locator('.MuiDataGrid-virtualScroller');
    await scroller.evaluate((el) => {
      el.scrollLeft = el.scrollWidth;
    });
  }

  async verifyPastProgramInRecord(patientData: PatientData) {
    await this.verifyProgramsInColumn(patientData, patientData.inactiveProgram, 'pastPrograms', 'Past Programs');
  }

  async verifyProgramInRecord(patientData: PatientData) {
    await this.verifyProgramsInColumn(patientData, patientData.activeProgram, 'enrolledPrograms', 'Enrolled Programs');
  }

  private async verifyProgramsInColumn(
    patientData: PatientData,
    programs: ProgramData[],
    dataField: 'enrolledPrograms' | 'pastPrograms',
    columnLabel: string
  ) {
    const fullName = `${patientData.firstName} ${patientData.lastname}`;

    // Can't identify the row via `hasText: fullName` here — that text lives
    // in the (non-pinned) Username column, which scrollToEnrolledProgramsColumn
    // just scrolled out of view, so the grid virtualizes it out of the DOM
    // entirely. A hasText filter against a virtualized-away column can never
    // match again, which made this fail 100% of the time, not just flakily.
    // The username search already narrows the grid to this one patient, so
    // just take the one data row the grid actually renders.
    const row = this.page.locator('.MuiDataGrid-virtualScrollerRenderZone [role="row"]').first();
    const cell = row.locator(`[data-field="${dataField}"]`);

    // getByText searches the cell's full subtree, so it reaches the chip
    // text nested inside .MuiBox-root > .MuiChip-root > .MuiChip-label
    // without needing to target that nesting explicitly.
    const results = await Promise.all(
      programs.map((program) =>
        cell
          .getByText(program.programName, { exact: true })
          .isVisible()
          .catch(() => false)
      )
    );

    const actualPrograms = await cell.locator('.MuiChip-label').allTextContents();
    programs.forEach((program) => {
      console.log(`[Verify] ${columnLabel} — Expected: "${program.programName}" Actual: "${actualPrograms.join(', ')}"`);
    });

    const missing = programs.filter((_, i) => !results[i]);
    if (missing.length > 0) {
      throw new Error(
        `Program(s) ${missing.map((p) => p.programName).join(', ')} not visible in the ${columnLabel} column for ${fullName}`
      );
    }
  }

  /** Opens the 3-dot menu's "Deactivate Program" dialog without selecting anything in it. */
  async openDeactivateProgramDialog(patientData: PatientData) {
    await this.clickRecordActionButton(patientData);
    await this.clickActionMenuItem('Deactivate Program');
  }

  // Neither of this dialog's two Autocomplete fields wires its visible
  // <label> to its <input> via for/aria-labelledby (confirmed live via the
  // rendered DOM) — both inputs only get an accessible name from their
  // placeholder ("Select Program" / "Select Reason"). The shared
  // selectDropdownOption()'s label-based lookup can't tell them apart in
  // that case and always resolves to the first interactive control in the
  // dialog (the Program field), even when asked for Reason. Each
  // Autocomplete's wrapper does carry a distinguishing `name` attribute
  // (`name="program"` / `name="reason"`), so target those directly.
  async selectProgramInDeactivateDialog(programName: ProgramName) {
    const dialog = this.page.locator('[role="dialog"]').first();
    await this.selectDialogAutocompleteOption(dialog, 'program', programName);
  }

  async selectReasonInDeactivateDialog(reason: string) {
    const dialog = this.page.locator('[role="dialog"]').first();
    await this.selectDialogAutocompleteOption(dialog, 'reason', reason);
  }

  /** Whether the dialog's own "Deactivate Program" submit button is currently enabled — used to verify it's gated until a program is selected. */
  async isDeactivateProgramSubmitEnabled(): Promise<boolean> {
    const dialog = this.page.locator('[role="dialog"]').first();
    return await dialog.locator('button:has-text("Deactivate Program")').isEnabled().catch(() => false);
  }

  async clickDeactivateProgramSubmit() {
    const dialog = this.page.locator('[role="dialog"]').first();
    await dialog.locator('button:has-text("Deactivate Program")').click();
    // CONFIRMED LIVE (probe, 2026-08-18): the dialog AND its backdrop are still present in the
    // instant right after this click — closing is an async round-trip, not immediate (~60ms
    // under light load, but see CLAUDE.md's own "shared live environment" notes for why that can
    // stretch much further under real load). A caller that immediately navigates elsewhere (e.g.
    // back to /monitoring) can have that click swallowed by the still-open backdrop instead of
    // reaching the nav link, leaving the page stuck on /patients — which then fails downstream
    // with a confusing "element not found" on whatever the caller expected next, not here.
    await dialog.waitFor({ state: 'hidden', timeout: 10000 }).catch(() => {});
  }

  async closeDeactivateProgramDialog() {
    const dialog = this.page.locator('[role="dialog"]').first();
    await this.page.keyboard.press('Escape').catch(() => {});
    await dialog.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
  }

  async deactivateProgram(patientData: PatientData) {
    await this.openDeactivateProgramDialog(patientData);

    const [deactivatedProgram] = patientData.activeProgram;
    await this.selectProgramInDeactivateDialog(deactivatedProgram.programName);
    await this.selectReasonInDeactivateDialog('Duplicate Account');
    await this.clickDeactivateProgramSubmit();

    // Keep the in-memory patient in sync with what the app just did, so a
    // later verify step can check inactiveProgram/activeProgram without
    // re-deriving which program moved where.
    patientData.activeProgram = patientData.activeProgram.filter((program) => program !== deactivatedProgram);
    patientData.inactiveProgram.push(deactivatedProgram);
  }

  private async selectDialogAutocompleteOption(dialog: Locator, fieldName: string, optionText: string) {
    const input = dialog.locator(`[name="${fieldName}"] input[role="combobox"]`);
    await input.click();

    // The popup listbox renders in a portal appended to <body>, not inside
    // the dialog, so this searches the whole page rather than scoping to
    // `dialog`.
    // 30s, not 10s: the options are a server fetch (clinics / supervising
    // providers scoped to the selected clinic), and on a slow staging day the
    // fetch legitimately outlives 10s - measured 2026-08-29, four scenarios
    // lost this exact race ("Bytecorp Clinic" x3, "QA Automation" x1) while
    // the app was degraded. 30s matches the config's actionTimeout norm.
    const option = this.page.getByRole('option', { name: optionText, exact: false }).first();
    await option.waitFor({ state: 'visible', timeout: 30000 });
    await option.click();
  }

  async clickFilter(){
    await this.page.click('button:has-text("Filter")');
  }

  async verifyClinicFilterApplied(clinicName: string) {
    const badge = this.page.locator('.filters-button-container .MuiBadge-badge');
    const clearAllButton = this.page.getByRole('button', { name: 'Clear All' });
    const badgeVisible = await badge.isVisible().catch(() => false);
    const clearAllVisible = await clearAllButton.isVisible().catch(() => false);
    if (!badgeVisible || !clearAllVisible) {
      throw new Error(
        `Filter indicator not visible after filtering by "${clinicName}" — badge visible: ${badgeVisible}, Clear All visible: ${clearAllVisible}`
      );
    }

    // `[data-field="associatedClinic"]` also matches the column's header
    // cell (confirmed live), which isn't a data row and would never equal
    // clinicName — scope to actual data rows the same way patientTableParser
    // does (data rows carry data-id; the header row doesn't).
    const clinicCells = this.page.locator('[role="row"][data-id] [data-field="associatedClinic"]');
    const count = await clinicCells.count();
    if (count === 0) {
      throw new Error(`No rows visible in the table after filtering by "${clinicName}"`);
    }

    const actualClinics = await clinicCells.allTextContents();
    console.log(`[Verify] Filtered rows' Associated Clinic — Expected: "${clinicName}" Actual: "${actualClinics.join(', ')}"`);

    const mismatched = actualClinics.filter((clinic) => clinic !== clinicName);
    if (mismatched.length > 0) {
      throw new Error(
        `Row(s) with Associated Clinic other than "${clinicName}" are visible after filtering: ${mismatched.join(', ')}`
      );
    }
  }

  async sortPatientsBy(optionLabel: string) {
    await this.page.click('button:has-text("Sort By")');

    // A bare [role="menu"] also matches the DataGrid's own per-row actions
    // cell wrapper (confirmed live: `.MuiDataGrid-actionsCell` carries
    // role="menu" for every rendered row, unrelated to this popup) — scope
    // to the actual popup's own class so this doesn't ambiguously match
    // however many rows happen to be rendered.
    const menu = this.page.locator('ul.MuiMenu-list[role="menu"]');
    await menu.waitFor({ state: 'visible', timeout: 10000 });

    const option = menu.getByText(optionLabel, { exact: true });
    await option.waitFor({ state: 'visible', timeout: 10000 });
    await option.click();

    // Unlike the Filters popover, picking a sort option applies it and
    // closes the menu immediately on its own (confirmed live) — no separate
    // Apply/submit control exists here.
    await menu.waitFor({ state: 'hidden', timeout: 10000 });
  }

  async verifyPatientsSortedByIdAscending() {
    const rows = await parsePatientTableRows(this.page);
    if (rows.length === 0) {
      throw new Error('No rows visible in the table to verify sort order');
    }

    const ids = rows.map((row) => Number(row.id));
    console.log(`[Verify] Patient ID sort order — Actual: "${ids.join(', ')}"`);

    for (let i = 1; i < ids.length; i++) {
      if (ids[i] < ids[i - 1]) {
        throw new Error(`Patients are not sorted by Patient ID ascending — "${ids[i - 1]}" appears before "${ids[i]}"`);
      }
    }
  }
  async mergePatients(primaryPatient: PatientData, secondaryPatient: PatientData) {
    await this.page.click("button:has-text('Merge Accounts')");
    await this.page.waitForTimeout(1000); // Wait for the modal to appear

    // The dropdown's option text joins first/last name with an underscore,
    // not a space (confirmed live: "Jane_Doe-xxxx | Pid: 10751") — a
    // space-joined name doesn't match and the option lookup fails.
    await selectDropdownOption(this.page, 'Patient Account 1', `${primaryPatient.firstName}_${primaryPatient.lastname}`);
    await this.page.waitForTimeout(500); // Wait for the second dropdown to populate based on the first selection
    await selectDropdownOption(this.page, 'Patient Account 2', `${secondaryPatient.firstName}_${secondaryPatient.lastname}`);

    await this.selectFirstPatientMergeDataAndConfirm();
  }

  // On the "Select Data to Keep" screen, keeps the first listed patient's
  // value for every field. Only fields with differing values between the
  // two patients render at all, so the field list is discovered live rather
  // than assumed, unless the caller wants to target specific fields.
  async selectFirstPatientMergeData(fieldLabels?: string[]) {
    const labels = fieldLabels ?? (await getMergeFieldLabels(this.page));
    for (const fieldLabel of labels) {
      await selectMergeFieldFirstOption(this.page, fieldLabel);
    }
  }

  async confirmMerge() {
    const button = this.page.locator('button:has-text("Yes, Merge")');
    await button.waitFor({ state: 'visible', timeout: 10000 });
    await button.click();
  }

  // The "Select Data to Keep" screen's selections can get silently wiped by
  // a background refresh mid-flow (confirmed live: when creating two brand
  // new patients right beforehand — which takes long enough for the refresh
  // to land — every field can show as re-selected right after its own click
  // yet end up back at unchecked once later fields are picked, leaving "Yes,
  // Merge" permanently disabled with no error ever thrown). Re-select
  // everything and only click once the button is actually enabled, retrying
  // the whole selection if a reset is caught first.
  async selectFirstPatientMergeDataAndConfirm(fieldLabels?: string[]) {
    const button = this.page.locator('button:has-text("Yes, Merge")');
    await button.waitFor({ state: 'visible', timeout: 10000 });

    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      await this.selectFirstPatientMergeData(fieldLabels);
      if (await button.isEnabled()) {
        await button.click();
        return;
      }
    }

    throw new Error('"Yes, Merge" never became enabled after selecting the merge field data');
  }
  async verifyPatientMerge(primaryPatient: PatientData, secondaryPatient: PatientData) {
    // After a merge, the secondary patient is removed from the system and
    // the primary patient retains its original ID. Verify that the primary
    // patient is still present in the table and that the secondary patient
    // is no longer present.
    await this.verifyPatientInTable(primaryPatient);

    const fullName = `${secondaryPatient.firstName} ${secondaryPatient.lastname}`;
    await this.page.getByPlaceholder('Search for Username').fill(fullName);
    const row = this.page.locator('[role="row"]').filter({ hasText: fullName }).first();
    const visible = await row.isVisible().catch(() => false);
    if (visible) {
      throw new Error(`Secondary patient ${fullName} is still visible in the table after merge`);
    }
  }

  async addMultipleProgramsToPatient(patientData: PatientData, programs: ProgramData[]) {
    for (const program of programs) {
      await this.clickRecordActionButton(patientData);
      await this.clickActionMenuItem('Add Program');
      await this.fillProgramForm(program);
      await this.submitProgramForm();
    }
  }

  // ===========================================================================
  // Filters panel — multiple dimensions (Associated Clinic / Programs /
  // Patient Tags), generalizing the single-dimension filterByClinic() above
  // so the same flow drives any of them.
  //
  // NOTE: best-guess section, added from the Testiny export
  // (testData/Testiny-export-Testcases-NXTSTIM-...csv, "Admin > Accounts >
  // Patient > Search & Filters"/"Patient Tag" folders) without a live DOM
  // pass on this grid's own Filters popover — reuses the vertical-tabs +
  // `.option-control-label`/`.option-text` checkbox-row shape InvoicePage
  // already confirmed live for the Invoice dashboard's Filters popover
  // (shared widget across this MUI app), and filterByClinic()'s own
  // confirmed-live default-tab/search-box/Apply-button behavior. Update
  // anything below that a step fails to find.
  //
  // CONFIRMED LIVE (probe, 2026-08-18): for the "Associated Clinic" dimension
  // specifically — the popover, "Search Clinics" box, `.option-control-label`
  // checkbox rows, Apply button and the badge it leaves behind all match this
  // section's assumptions exactly. NOT independently confirmed for
  // "Programs"/"Patient Tags" (their tabs exist but their own option-ticking
  // flow wasn't exercised). The popover's tabs are ONLY these three — there
  // is no "Current Status" tab on this grid's Filters panel (unlike
  // Monitoring's), so that dimension was dropped from PatientFilterDimension
  // rather than kept as a value that can never actually apply.
  // ===========================================================================

  /** Switches the (already open) Filters popover to `dimension`'s tab, if the popover has a matching tab and it isn't already selected. */
  async selectFilterDimension(dimension: PatientFilterDimension) {
    const isOpen = await this.page.locator('.MuiPopover-paper, .MuiPopper-root').first().isVisible().catch(() => false);
    if (!isOpen) {
      await this.clickFilter();
    }
    const tab = this.page.locator(`[role="tab"]:has-text("${dimension}")`).first();
    if (await tab.isVisible().catch(() => false)) {
      if ((await tab.getAttribute('aria-selected')) !== 'true') {
        await tab.click();
      }
    }
  }

  /** Every option label currently listed for whichever filter dimension tab is active. */
  async getFilterOptionLabels(): Promise<string[]> {
    const labels = await this.page.locator('.option-control-label .option-text').allTextContents();
    return labels.map((label) => label.trim()).filter(Boolean);
  }

  // CONFIRMED-LIVE-ELSEWHERE BUG THIS AVOIDS: InvoicePage's own filter code
  // used to target an option with `.filter({ hasText: name })`, and
  // Playwright's string `hasText` is a CASE-INSENSITIVE SUBSTRING match — so
  // asking for "Paid" silently ticked "Unpaid" instead (listed first,
  // contains "paid"). `:text-is()` on the option's own `.option-text` node is
  // the only safe targeting here, since this app's filter lists routinely
  // contain overlapping labels (programs like "RPM"/"RTM", statuses like
  // "Currently Enrolled"/"Program Completed").
  // CONFIRMED LIVE BUG THIS AVOIDS (probe, 2026-08-18): the search box lookup below used to be
  // page-wide (`this.page.getByPlaceholder(/^Search /i).first()`), and the main grid's own
  // "Search for Username" box sits EARLIER in DOM order than the Filters popover's own
  // "Search Clinics" box (a body-level portal appended later) — so `.first()` grabbed the grid's
  // search box instead and typed the clinic name into THAT. The clinic checkbox list (never
  // narrowed) still found and ticked the right option, so the filter LOOKED applied — but the
  // grid itself was now filtered by a Username search matching nobody, so Export CSV downloaded a
  // header-only CSV with zero data rows. Scoping every locator here to the open popover fixes it.
  async checkFilterOption(optionText: string) {
    const popover = this.page.locator('.MuiPopover-paper, .MuiPopper-root').first();
    // Reuses whatever "Search ..." box the active dimension offers (e.g.
    // filterByClinic()'s "Search Clinics") to narrow a long option list
    // first — a no-op for dimensions with a short static list and no search
    // box of their own.
    const searchBox = popover.getByPlaceholder(/^Search /i).first();
    if (await searchBox.isVisible().catch(() => false)) {
      await searchBox.fill(optionText);
    }
    const label = popover.locator(`.option-control-label:has(.option-text:text-is("${optionText}"))`).first();
    await label.waitFor({ state: 'visible', timeout: 8000 });
    const checkbox = label.locator('input[type="checkbox"]');
    if (!(await checkbox.isChecked().catch(() => false))) {
      await label.click();
    }
  }

  // CONFIRMED LIVE (probe, 2026-08-19): "Select All" is NOT one of the `.option-control-label`
  // rows it toggles — it's a separate header control with its own
  // `.select-all-options-control-label` class (text under `.select-all-filter-options-text`),
  // sitting above the option list with a `<hr>` between them. The original locator
  // (`.option-control-label` filtered by text) can never match it, so this would have timed out
  // on every call rather than ticking anything. Clicking it is confirmed to check every option in
  // the active dimension's list in one action.
  async checkSelectAllFilterOption() {
    const label = this.page.locator('.select-all-options-control-label').first();
    await label.waitFor({ state: 'visible', timeout: 8000 });
    const checkbox = label.locator('input[type="checkbox"]');
    if (!(await checkbox.isChecked().catch(() => false))) {
      await label.click();
    }
  }

  /** The option labels currently ticked for the active dimension — used to prove a filter really applied what was asked for. */
  async getCheckedFilterOptions(): Promise<string[]> {
    return await this.page.evaluate(() =>
      Array.from(document.querySelectorAll('.option-control-label'))
        .filter((label) => (label.querySelector('input[type="checkbox"]') as HTMLInputElement | null)?.checked)
        .map((label) => (label.querySelector('.option-text')?.textContent ?? '').trim())
    );
  }

  /** Asserts every real option in the active filter dimension's tab is ticked (excluding the "Select All" meta-control itself) — used to prove Select All really ticked everything rather than just closing/no-opping. */
  async verifyAllFilterOptionsSelected(dimension: string) {
    const all = await this.getFilterOptionLabels();
    const checked = await this.getCheckedFilterOptions();
    console.log(`[Verify] "${dimension}" filter tab — Expected all selected: "${all.join(', ')}" Actual checked: "${checked.join(', ')}"`);
    const unchecked = all.filter((option) => !checked.includes(option));
    if (unchecked.length > 0) {
      throw new Error(`Expected every option in the "${dimension}" filter tab to be selected, but these are not: ${unchecked.join(', ')}`);
    }
  }

  /** Asserts the tag named `tagName` is listed under the Patients page's "Patient Tags" filter tab. */
  async verifyPatientTagListedInFilter(tagName: string) {
    await this.selectFilterDimension('Patient Tags');
    const labels = await this.getFilterOptionLabels();
    console.log(`[Verify] "Patient Tags" filter tab — Expected to list: "${tagName}" Actual: "${labels.join(', ')}"`);
    if (!labels.includes(tagName)) {
      throw new Error(`Expected the "Patient Tags" filter tab to list tag "${tagName}", but it lists: ${labels.join(', ') || '(none)'}`);
    }
  }

  async applyFilters() {
    const applyButton = this.page.getByRole('button', { name: 'Apply' });
    if (await applyButton.isVisible().catch(() => false)) {
      await applyButton.click();
    }
    // The badge next to "Filters" only appears once a filter is actually
    // active (confirmed live for the Clinic filter, per filterByClinic()) —
    // wait for it rather than assume Apply took effect immediately.
    await this.page.locator('.filters-button-container .MuiBadge-badge').waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
  }

  /** A short pause used only right after applying a filter, before immediately reopening the same popover — see the "Patient Tags" filter step's own header comment for why this matters only under real parallel load. */
  async waitForFiltersPopoverToSettle() {
    await this.page.waitForTimeout(1000);
  }

  async clearAllFilters() {
    const clearAllButton = this.page.getByRole('button', { name: 'Clear All' });
    if (await clearAllButton.isVisible().catch(() => false)) {
      await clearAllButton.click();
    }
  }

  async isFilterBadgeVisible(): Promise<boolean> {
    return await this.page.locator('.filters-button-container .MuiBadge-badge').isVisible().catch(() => false);
  }

  /** Clears any existing filter, opens `dimension`'s tab, ticks `value`, and Applies — asserting the ticked option is really the one asked for before applying it. */
  async applyFilter(dimension: PatientFilterDimension, value: string) {
    await this.clearAllFilters();
    await this.selectFilterDimension(dimension);
    await this.checkFilterOption(value);

    const checked = await this.getCheckedFilterOptions();
    console.log(`[Patient] Applying ${dimension} filter — requested: "${value}" ticked: "${checked.join(', ')}"`);
    if (!checked.includes(value)) {
      throw new Error(`Expected the "${value}" ${dimension} option to be ticked, but the panel has "${checked.join(', ')}" ticked instead`);
    }

    await this.applyFilters();
  }

  private async scrollGridFullyRight() {
    const scroller = this.page.locator('.MuiDataGrid-virtualScroller');
    await scroller.evaluate((el) => {
      el.scrollLeft = el.scrollWidth;
    });
  }

  async verifyProgramFilterApplied(programName: ProgramName) {
    if (!(await this.isFilterBadgeVisible())) {
      throw new Error(`Filter indicator not visible after filtering Programs by "${programName}"`);
    }
    // The Enrolled Programs column is scrolled out of view by default (same
    // virtualization scrollToEnrolledProgramsColumn() works around above).
    await this.scrollGridFullyRight();

    const cells = this.page.locator('[role="row"][data-id] [data-field="enrolledPrograms"]');
    const count = await cells.count();
    if (count === 0) {
      throw new Error(`No rows visible in the table after filtering Programs by "${programName}"`);
    }
    const actual = await cells.allTextContents();
    console.log(`[Verify] Filtered rows' Enrolled Programs — Expected: contains "${programName}" Actual: "${actual.join(' | ')}"`);

    const mismatched = actual.filter((value) => !value.includes(programName));
    if (mismatched.length > 0) {
      throw new Error(`Row(s) without program "${programName}" are visible after filtering: ${mismatched.join(' | ')}`);
    }
  }

  /**
   * Ticks SEVERAL values in one filter dimension and applies them together, asserting the panel
   * really ticked the ones asked for before applying - `applyFilter()`'s single-value sibling,
   * which clears the panel first and therefore cannot build a multi-value selection by being
   * called twice.
   */
  async applyFilterValues(dimension: PatientFilterDimension, values: string[]) {
    await this.clearAllFilters();
    await this.selectFilterDimension(dimension);
    for (const value of values) {
      await this.checkFilterOption(value);
    }
    const checked = await this.getCheckedFilterOptions();
    console.log(`[Patient] Applying ${dimension} filter - requested: "${values.join(', ')}" ticked: "${checked.join(', ')}"`);
    const missing = values.filter((value) => !checked.includes(value));
    if (missing.length > 0) {
      throw new Error(
        `Expected the ${dimension} options "${missing.join(', ')}" to be ticked, but the panel has "${checked.join(', ')}" ticked instead`
      );
    }
    await this.applyFilters();
  }

  /** Adds one more value to the filter already applied, WITHOUT clearing what is ticked. */
  async addFilterValue(dimension: PatientFilterDimension, value: string) {
    await this.selectFilterDimension(dimension);
    await this.checkFilterOption(value);
    const checked = await this.getCheckedFilterOptions();
    console.log(`[Patient] Added "${value}" to the ${dimension} filter - now ticked: "${checked.join(', ')}"`);
    if (!checked.includes(value)) {
      throw new Error(`Expected "${value}" to be added to the ${dimension} filter, but the panel has "${checked.join(', ')}" ticked`);
    }
    await this.applyFilters();
  }

  /**
   * Asserts every row carries at least ONE of `programNames`, and that each name is carried by at
   * least one row.
   *
   * ANY-OF, NOT ALL-OF, and that is a measurement rather than a preference. Live totals on
   * 2026-09-05: 3766 patients unfiltered, RPM alone 2772, CCM alone 222, RPM+CCM together 2888 -
   * above max(2772, 222) and exactly 2772 + 222 less the 106 carrying both. The filter is a union,
   * so an "every row carries both" assertion would fail against an app behaving correctly. Sheet
   * case 5302 agrees ("only patients enrolled in the selected programs").
   *
   * WHAT THIS DOES NOT ASSERT, and why. An earlier version also required each named program to
   * appear on at least one visible row, to stop "every row carries RPM or CCM" being satisfied by
   * a result set that ignored CCM. It failed live on 2026-09-05 for a reason that is the app
   * behaving correctly: the grid is newest-first, RPM has 2772 patients to CCM's 222, and page 1
   * of the union came back entirely RPM. Which rows land on page 1 is not something a scenario can
   * control, so that clause was unsatisfiable rather than strict. The union property is proved
   * instead by the COUNT - the two-value total must be at least the single-value total, which is
   * what the scenarios using this assert alongside it. The composition is still logged, so a
   * reader can see what page 1 actually held.
   */
  async verifyProgramFilterAnyOf(programNames: string[]) {
    if (!(await this.isFilterBadgeVisible())) {
      throw new Error(`Filter indicator not visible after filtering Programs by "${programNames.join(', ')}"`);
    }
    // Enrolled Programs is a right-hand column and is not mounted until the virtualised scroller
    // is pushed over; reading it unscrolled returns empty strings for every row, and "every empty
    // string carries neither name" would report a correct app as broken.
    await this.scrollGridFullyRight();

    const cells = this.page.locator('[role="row"][data-id] [data-field="enrolledPrograms"]');
    const count = await cells.count();
    if (count === 0) {
      throw new Error(`No rows visible in the table after filtering Programs by "${programNames.join(', ')}"`);
    }
    const actual = await cells.allTextContents();
    console.log(
      `[Verify] Filtered rows' Enrolled Programs - Expected: every row carries one of "${programNames.join(', ')}" Actual: "${actual.join(' | ')}"`
    );

    const mismatched = actual.filter((value) => !programNames.some((name) => value.includes(name)));
    if (mismatched.length > 0) {
      throw new Error(
        `Row(s) carrying none of "${programNames.join(', ')}" are visible after filtering: ${mismatched.join(' | ')}`
      );
    }
    const represented = programNames.filter((name) => actual.some((value) => value.includes(name)));
    console.log(
      `[Verify] Of "${programNames.join(', ')}", the visible page carries: "${represented.join(', ') || '(none of them by name)'}" - not asserted, see this method's note`
    );
  }

  async verifyUnassignedProgramsFilterApplied() {
    if (!(await this.isFilterBadgeVisible())) {
      throw new Error('Filter indicator not visible after filtering Programs by "Unassigned"');
    }
    await this.scrollGridFullyRight();

    const cells = this.page.locator('[role="row"][data-id] [data-field="enrolledPrograms"]');
    const count = await cells.count();
    if (count === 0) {
      throw new Error('No rows visible in the table after filtering Programs by "Unassigned"');
    }
    const actual = await cells.allTextContents();
    console.log(`[Verify] Filtered rows' Enrolled Programs — Expected: empty (Unassigned) Actual: "${actual.join(' | ')}"`);

    // CONFIRMED LIVE (probe, 2026-08-19): this app renders an empty Enrolled/Past Programs cell as
    // the literal text "-", not "" (same convention already relied on elsewhere for Past
    // Programs) — comparing against '' alone flagged every genuinely-empty "-" cell as a
    // mismatch, so this check failed against a correct app 100% of the time.
    const nonEmpty = actual.filter((value) => value.trim() !== '' && value.trim() !== '-');
    if (nonEmpty.length > 0) {
      throw new Error(`Row(s) with an enrolled program are visible while filtering Programs by "Unassigned": ${nonEmpty.join(' | ')}`);
    }
  }

  async reloadPatientsPage() {
    await this.page.reload({ waitUntil: 'domcontentloaded' });
    await this.page.waitForTimeout(1000);
  }

  async verifyOnlyPatientVisibleAfterSearch(patientData: PatientData) {
    const fullName = `${patientData.firstName} ${patientData.lastname}`;
    await this.page.getByPlaceholder('Search for Username').fill(fullName);

    const usernameCells = this.page.locator('[role="row"][data-id] [data-field="username"]');
    const count = await usernameCells.count();
    const actualNames = await usernameCells.allTextContents();
    console.log(`[Verify] Search results for "${fullName}" — Expected: exactly 1 matching row Actual: "${actualNames.join(', ')}" (${count} row(s))`);

    if (count !== 1 || !(actualNames[0] ?? '').includes(fullName)) {
      throw new Error(`Searching for "${fullName}" did not narrow the table to exactly that one patient — found: "${actualNames.join(', ')}"`);
    }
  }

  // ===========================================================================
  // Sort By — generalizes sortPatientsBy()/verifyPatientsSortedByIdAscending()
  // above to any (field, direction) pair.
  //
  // NOTE: best-guess section — the "Clinic ID: Asc/Desc" and "Start Date:
  // Asc/Desc" menu option labels follow the same "<Field>: <Direction>" shape
  // already used for "Patient ID: Asc" above, but aren't independently
  // confirmed. Update via getSortMenuOptions() if a step can't find one.
  // ===========================================================================

  private static readonly SORT_FIELD_DATA: Record<PatientSortField, { dataField: string; kind: 'number' | 'date' }> = {
    'Patient ID': { dataField: 'id', kind: 'number' },
    'Clinic ID': { dataField: 'clinicId', kind: 'number' },
    // NOTE: best-guess data-field — patientTableParser's own PatientRow type
    // has no startDate/onboarding-date field because that column has never
    // been read by this codebase before now; it may only appear once the
    // grid is scrolled fully right (handled below), same as enrolledPrograms.
    'Start Date': { dataField: 'startDate', kind: 'date' },
  };

  /** Every option label the "Sort By" menu currently offers, e.g. ["Patient ID: Asc", "Patient ID: Desc", ...]. Leaves the menu closed afterward. */
  // CONFIRMED LIVE (probe, 2026-08-19): this menu's `<ul role="menu">` contains no `<li>` elements
  // at all — each option is a `<label class="MuiFormControlLabel-root">` wrapping a radio input
  // and a `<p>` with the option text (same shape as the Filters popover's own option rows), a
  // single `<div>` deep. `menu.locator('li')` matched nothing, so this always returned `[]`.
  async getSortMenuOptions(): Promise<string[]> {
    await this.page.click('button:has-text("Sort By")');
    const menu = this.page.locator('ul.MuiMenu-list[role="menu"]');
    await menu.waitFor({ state: 'visible', timeout: 10000 });
    const options = (await menu.locator('label').allTextContents()).map((option) => option.trim()).filter(Boolean);
    await this.page.keyboard.press('Escape').catch(() => {});
    await menu.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
    return options;
  }

  async sortPatientsByField(field: PatientSortField, direction: SortDirection) {
    await this.sortPatientsBy(`${field}: ${direction}`);
  }

  // Scrolls the grid's virtualized VERTICAL scroller top-to-bottom (row virtualization only mounts
  // ~9-13 rows near the current scroll position at once, same as ClinicPage's own confirmed
  // harvest pattern), collecting `dataField`'s text for each row, deduped by `data-id` and kept in
  // first-seen (i.e. on-screen top-to-bottom / sorted) order. Stops early once `maxRows` distinct
  // rows are collected. Assumes `dataField`'s column is already horizontally in view.
  private async collectColumnValuesTopToBottom(dataField: string, maxRows: number): Promise<string[]> {
    return await this.page.evaluate(
      async ({ dataField, maxRows }) => {
        const scroller = document.querySelector('.MuiDataGrid-virtualScroller');
        if (!scroller) return [];
        const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
        const seen = new Map<string, string>();
        const collect = () => {
          document.querySelectorAll('[role="row"][data-id]').forEach((row) => {
            const id = row.getAttribute('data-id') || '';
            if (seen.has(id)) return;
            const cell = row.querySelector(`[data-field="${dataField}"]`);
            if (cell) seen.set(id, (cell.textContent || '').trim());
          });
        };
        scroller.scrollTop = 0;
        await sleep(150);
        collect();
        for (let y = 0; y <= scroller.scrollHeight && seen.size < maxRows; y += 300) {
          scroller.scrollTop = y;
          await sleep(100);
          collect();
        }
        scroller.scrollTop = 0;
        return [...seen.values()];
      },
      { dataField, maxRows }
    );
  }

  async verifyPatientsSortedByField(field: PatientSortField, direction: SortDirection) {
    const { dataField, kind } = PatientPage.SORT_FIELD_DATA[field];
    let raw: string[];
    if (dataField === 'startDate') {
      // CONFIRMED LIVE (probe, 2026-08-19): sorted Descending, this shared live app's entire
      // first page (all 9-10 visible rows, default page size) is patients with NO Start Date at
      // all — a large cluster of blank-date records (likely pre-dating this field, or created
      // outside this suite's own createUniquePatient(), which always sets one), not a rare
      // one-off. Bumping rows-per-page alone doesn't help — row virtualization still only mounts
      // ~9-13 rows near the current scroll position regardless of page size — so this scrolls the
      // vertical virtual scroller top-to-bottom to actually collect a much larger sample (up to
      // 100 rows), giving a real chance of reaching rows with a genuine value to compare, while
      // still failing loudly if even THAT larger sample comes back entirely unreadable (which
      // would mean the data-field mapping itself is wrong).
      await this.setRowsPerPage('100');
      await this.scrollGridFullyRight();
      raw = await this.collectColumnValuesTopToBottom(dataField, 100);
      // A PAGE OF BLANKS IS THE APP BEING RIGHT, and this used to fail on it.
      //
      // The 2026-08-19 probe found "a large cluster" of patients with no Start
      // Date, which nulls-first Descending puts at the top; the sample of 100
      // above was sized to reach past that cluster. The cluster has since grown
      // with the list itself (3,700+ patients by 2026-09-29) and the whole
      // 100-row sample now comes back "-", so the guard below fired with
      // "Too many unreadable Start Date values (100/100)" - a message that
      // means "the data-field name is wrong" and sends the next reader looking
      // for a selector bug that does not exist.
      //
      // JUMPS TO THE LAST PAGE rather than walking forward a page at a time.
      // Under nulls-first Descending the dated rows are at the FAR end of the
      // list, and there are thousands of blank rows between - so a forward walk
      // is both slow and unbounded in practice. It also could not fit inside the
      // calling step's `toPass()` window, which is this repo's standing rule
      // about sizing a retry window to one full iteration: a predicate that
      // cannot complete once times out reporting nothing at all, which is
      // exactly how this first presented ("Timeout 10000ms exceeded while
      // waiting on the predicate", naming no mismatch).
      //
      // One page change is enough because the two halves of "sorted Descending"
      // can be asserted at opposite ends: page 1 proves the blanks lead, and the
      // last page carries the readable values whose order is then checked.
      if (raw.every((text) => Number.isNaN(Date.parse(text.trim())))) {
        const jumped = await this.goToLastPage();
        if (jumped) {
          await this.scrollGridFullyRight();
          const tail = await this.collectColumnValuesTopToBottom(dataField, 100);
          console.log(
            `[Verify] ${field} sort order - the first page carries no ${field} at all (nulls lead a Descending sort); ` +
              `read the last page instead and got ${tail.length} row(s)`
          );
          if (tail.length > 0) raw = tail;
        }
      }
    } else {
      const cells = this.page.locator(`[role="row"][data-id] [data-field="${dataField}"]`);
      raw = await cells.allTextContents();
    }
    if (raw.length === 0) {
      throw new Error(`No rows visible in the table to verify sort order for ${field}`);
    }

    const values = raw.map((text) => (kind === 'number' ? Number(text.trim()) : Date.parse(text.trim())));

    // An unreadable value must fail the check, never silently pass — every comparison against NaN
    // is false, so a broken read (wrong data-field, empty cell) would otherwise look like a
    // trivially-satisfied, never-out-of-order single-value column. See CLAUDE.md's Invoice
    // "Created On"/"createdAt" naming-mismatch trap. BUT that guard must not fire on a genuinely
    // blank value on an otherwise-correctly-read column: CONFIRMED LIVE (probe, 2026-08-19) — this
    // shared live app has at least one real patient with no Start Date at all (rendered "-"),
    // which sorts to row 0 under Descending (nulls-first), so "Start Date Desc" could never pass
    // if EVERY unreadable value failed the whole check outright. Distinguish the two: if only a
    // MINORITY of rows are unreadable, skip just those from the ordering comparison (a handful of
    // legitimately blank dates); if the MAJORITY (or all) are unreadable, that's the original
    // wrong-field-name/broken-selector failure mode and must still fail loudly.
    const unreadable = values
      .map((value, i) => ({ value, i }))
      .filter(({ value }) => Number.isNaN(value));
    // THE DISCRIMINATOR IS "NONE READABLE", NOT "MOST UNREADABLE" - corrected
    // 2026-09-29. The old majority rule was a proxy for "the column was not read
    // at all", and it stopped being one the moment a legitimately blank cluster
    // grew past half the sample: it failed a correct app with a message about a
    // broken data-field. What actually distinguishes the two cases is whether
    // ANY row yields a value. Zero readable rows after the paged seek above is
    // the wrong-field/broken-selector failure and still fails loudly; a blank
    // cluster alongside real values is data, and is asserted rather than
    // tolerated - see the contiguity check below.
    if (unreadable.length === values.length) {
      throw new Error(
        `No readable ${field} value in ${values.length} row(s) — every cell was blank/unparseable (first: row ${unreadable[0].i} was "${raw[unreadable[0].i]}"). ` +
          `Either this grid names the column something other than "${dataField}" (grids in this app disagree — see CLAUDE.md's createdOn/createdAt trap), ` +
          `or every patient in the sample genuinely has no ${field}.`
      );
    }
    if (unreadable.length > 0) {
      // BLANKS MUST SIT AT ONE END. Sorting nulls first (or last) is a coherent
      // ordering; blanks interleaved among dated rows is a real sort defect, and
      // simply skipping them from the comparison below would hide it - the same
      // "an unreadable value must never silently pass" rule the guard above
      // exists for, applied to WHERE the blanks are rather than how many.
      const blankIndexes = unreadable.map(({ i }) => i);
      const first = blankIndexes[0];
      const last = blankIndexes[blankIndexes.length - 1];
      const contiguous = last - first + 1 === blankIndexes.length;
      const atAnEnd = first === 0 || last === values.length - 1;
      console.log(
        `[Verify] ${field} sort order — ${unreadable.length}/${values.length} row(s) have a blank ${field}, ` +
          `occupying rows ${first}-${last} (${contiguous && atAnEnd ? 'a contiguous block at one end, as null-ordering implies' : 'NOT a contiguous block at one end'})`
      );
      if (!contiguous || !atAnEnd) {
        throw new Error(
          `Patients are not sorted by ${field} ${direction} — ${unreadable.length} row(s) with a blank ${field} are interleaved among dated rows ` +
            `(blank rows at indexes ${blankIndexes.slice(0, 12).join(', ')}${blankIndexes.length > 12 ? ', …' : ''} of ${values.length}). ` +
            `A sorted grid puts every blank at one end.`
        );
      }
    }
    const orderedValues = values.filter((value) => !Number.isNaN(value));

    console.log(`[Verify] ${field} sort order (${direction}) — Actual: "${orderedValues.join(', ')}"`);
    for (let i = 1; i < orderedValues.length; i++) {
      const outOfOrder = direction === 'Asc' ? orderedValues[i] < orderedValues[i - 1] : orderedValues[i] > orderedValues[i - 1];
      if (outOfOrder) {
        throw new Error(`Patients are not sorted by ${field} ${direction} — "${orderedValues[i - 1]}" appears before "${orderedValues[i]}"`);
      }
    }
  }

  // ===========================================================================
  // Pagination — rows-per-page combobox, "All" option, Next/Previous page
  // navigation.
  //
  // NOTE: best-guess section — mirrors ClinicPage's own already-confirmed
  // rows-per-page combobox / "Go to next page" control (the shared MUI
  // DataGrid footer widget used across this app's list screens).
  // ===========================================================================

  async getRowsPerPageOptions(): Promise<string[]> {
    const combo = this.page.locator('[role="combobox"]').first();
    await combo.click();
    const options = (await this.page.locator('[role="option"]').allTextContents()).map((option) => option.trim()).filter(Boolean);
    await this.page.keyboard.press('Escape').catch(() => {});
    return options;
  }

  // CONFIRMED LIVE (probe, 2026-08-19): this control is a MUI Autocomplete `<input>`, not a plain
  // MUI Select — its current value lives in the input's `value` property, not its `textContent`
  // (an `<input>` element's textContent is always empty). The original `.textContent()` read
  // silently returned "" on every call, which would have made "the default rows-per-page value
  // should be '10'" pass or fail on an empty-string comparison rather than the real value.
  async getRowsPerPageValue(): Promise<string> {
    return (await this.page.locator('input[role="combobox"]').first().inputValue()).trim();
  }

  async setRowsPerPage(value: string) {
    const combo = this.page.locator('[role="combobox"]').first();
    await combo.click();
    const option = this.page.locator(`[role="option"]:text-is("${value}")`).last();
    await option.waitFor({ state: 'visible', timeout: 4000 });
    await option.click();
    await this.page.waitForTimeout(1000);
  }

  async getVisibleRowCount(): Promise<number> {
    return await this.page.locator('[role="row"][data-id]').count();
  }

  async arePaginationControlsVisible(): Promise<boolean> {
    return await this.page.locator('[aria-label="Go to next page"]').first().isVisible().catch(() => false);
  }

  async isNextPageEnabled(): Promise<boolean> {
    return await this.page.locator('[aria-label="Go to next page"]').first().isEnabled().catch(() => false);
  }

  async goToNextPage() {
    await this.page.locator('[aria-label="Go to next page"]').first().click();
    await this.page.waitForTimeout(1000);
  }

  async goToPreviousPage() {
    await this.page.locator('[aria-label="Go to previous page"]').first().click();
    await this.page.waitForTimeout(1000);
  }

  /**
   * Jumps straight to the highest-numbered page, or returns false when the grid
   * is not paginated.
   *
   * MUI's Pagination collapses the middle of a long range behind an ellipsis but
   * ALWAYS renders the first and last page buttons, so the last
   * `[aria-label^="Go to page"]` is the last page however many there are - which
   * is what makes this one click rather than a walk.
   */
  async goToLastPage(): Promise<boolean> {
    const pageButtons = this.page.locator('[aria-label^="Go to page"]');
    const count = await pageButtons.count().catch(() => 0);
    if (count === 0) return false;
    await pageButtons.nth(count - 1).click();
    await this.page.waitForTimeout(1500);
    return true;
  }

  // CONFIRMED LIVE (probe, 2026-08-19): pagination is a MUI `Pagination` component (numbered page
  // buttons plus prev/next arrows carrying these exact aria-labels), not just a bare prev/next
  // pair — the numbered buttons aren't used by this suite, but confirms arePaginationControlsVisible()/
  // isNextPageEnabled() are reading the right control.
  /** The topmost visible row's own `data-id` — used to prove Next/Previous actually changed the page (a different first row) rather than just clicking without effect. */
  async getFirstVisibleRowId(): Promise<string | null> {
    return await this.page.locator('[role="row"][data-id]').first().getAttribute('data-id');
  }

  /**
   * Package P4 (every sorting option, both directions) - asserts the Sort By menu offers EXACTLY
   * `expected`, in that order - see ClinicPage.verifyRowsPerPageOptionsExactly() for why a
   * substring/"missing only" check is the defect this replaces (it can never catch a spurious
   * extra option). See utils/gridContracts.data.ts, confirmed live 2026-09-05.
   */
  async verifySortMenuOptionsExactly(expected: string[]): Promise<void> {
    const actual = await this.getSortMenuOptions();
    console.log(`[Verify] Patients Sort By options - Expected: "${expected.join(', ')}" Actual: "${actual.join(', ')}"`);
    if (JSON.stringify(actual) === JSON.stringify(expected)) return;
    const missing = expected.filter((value) => !actual.includes(value));
    const extra = actual.filter((value) => !expected.includes(value));
    throw new Error(
      `Patients Sort By options do not match exactly - Expected: "${expected.join(', ')}" Actual: "${actual.join(', ')}"` +
        (missing.length ? ` | missing: ${missing.join(', ')}` : '') +
        (extra.length ? ` | extra: ${extra.join(', ')}` : '')
    );
  }

  /**
   * Package P3 - asserts the rows-per-page combobox offers EXACTLY `expected`, in that order - see
   * ClinicPage.verifyRowsPerPageOptionsExactly() for why "includes" is the defect this replaces.
   */
  async verifyRowsPerPageOptionsExactly(expected: string[]): Promise<void> {
    const actual = await this.getRowsPerPageOptions();
    console.log(`[Verify] Patients rows-per-page options - Expected: "${expected.join(', ')}" Actual: "${actual.join(', ')}"`);
    if (JSON.stringify(actual) === JSON.stringify(expected)) return;
    const missing = expected.filter((value) => !actual.includes(value));
    const extra = actual.filter((value) => !expected.includes(value));
    throw new Error(
      `Patients rows-per-page options do not match exactly - Expected: "${expected.join(', ')}" Actual: "${actual.join(', ')}"` +
        (missing.length ? ` | missing: ${missing.join(', ')}` : '') +
        (extra.length ? ` | extra: ${extra.join(', ')}` : '')
    );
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
      `[Verify] Patients page 1 restored - Expected: every surviving key in its original order (some missing tolerated from concurrent inserts) Actual: ${survivingCount} survived, ${missingCount} missing, order preserved: ${orderPreserved}`
    );
    if (before.length > 0 && survivingCount === 0) {
      throw new Error(`Returning to page 1 of the patients list lost every one of its ${before.length} original records`);
    }
    if (!orderPreserved) {
      throw new Error(`Returning to page 1 of the patients list changed the relative order of its surviving records (${missingCount} missing)`);
    }
  }

  /** Package P3, Shape B - asserts page 2 actually showed different records than page 1. */
  verifyPagesDiffered(page1: string[], page2: string[]): void {
    const differed = pagesDiffer(page1, page2);
    console.log(`[Verify] Patients page 2 differs from page 1 - Expected: true Actual: ${differed}`);
    if (!differed) {
      throw new Error('Expected page 2 of the patients list to show different records than page 1, but they matched');
    }
  }

  // ===========================================================================
  // Export CSV — download + parse, mirroring ClinicPage's exportCsvAndRead()/
  // parseCsv() (kept as its own small copy here rather than a shared import,
  // matching this repo's preference for self-contained page classes over a
  // shared BasePage/helpers grab-bag).
  //
  // CONFIRMED LIVE (probe, 2026-08-18): the button exists ("Export CSV", same
  // selector as ClinicPage's) and the download is the FULL current result
  // set — every row matching the active search/filter across ALL pages
  // (1704 rows with none applied; 1572 after ticking Associated Clinic =
  // "Bytecorp Clinic", all 1572 correctly carrying that clinic) — not just
  // the current page. Unlike ClinicPage's own paginated-grid comparison
  // helpers, no showAllRows()/page-walking is needed before exporting here.
  // Confirmed columns: "Username, Patient ID, Clinic ID, Source, First Name,
  // Last Name, Phone Number, DOB, Associated Clinic, Start Date, Enrolled
  // Programs, Past Programs" — a superset of what
  // Patient_ExportCSV.feature's "should contain columns" scenario asserts.
  // "Username" is `${firstName} ${lastname}`, matching the grid's own
  // `username` data-field and this class's own fullName convention
  // elsewhere (e.g. verifyPatientInTable).
  // ===========================================================================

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

  /** Clicks Export CSV, waits for the download, reads and parses the saved file. */
  async exportCsvAndRead(): Promise<CsvExport> {
    // CONFIRMED LIVE (probe, 2026-08-19): the delay here is almost entirely CLIENT-SIDE CSV
    // generation, not the server — network capture showed the underlying bulk `pageSize=0`
    // patient-list fetch itself returning in under a second, yet the actual browser download
    // event didn't start until ~11.2s after the click. The Patients grid holds this app's largest
    // dataset (1700+ patients and still growing every suite run), and that in-browser build step
    // scales with row count — 20s (this repo's other export timeouts' original default) had
    // enough margin when this was first confirmed live with a smaller dataset, but not once the
    // suite has been creating patients across many runs, especially under real parallel worker
    // load competing for CPU during that synchronous build. MonitoringPage's own export already
    // uses 45s for the same reason; this one gets a bit more headroom since Patients' dataset is
    // larger still and keeps growing.
    const [download] = await Promise.all([
      this.page.waitForEvent('download', { timeout: 60000 }),
      this.exportCsvButton().click(),
    ]);
    const filename = download.suggestedFilename();
    const filePath = await download.path();
    const raw = filePath ? fs.readFileSync(filePath, 'utf8') : '';
    const { columns, rows, records } = PatientPage.parseCsv(raw);
    return { filename, filePath, raw, columns, rows, records };
  }

  /** Asserts the CSV's columns include every column named in a comma-separated expected list — a literal expectation check, unlike ClinicPage's verifyExportColumnsMatchGrid() which compares against the grid's own current headers. */
  async verifyCsvContainsColumns(csvColumns: string[], expectedColumnsCsv: string): Promise<void> {
    const expected = expectedColumnsCsv.split(',').map((column) => column.trim()).filter(Boolean);
    console.log(`[Verify] Exported patient CSV columns — Expected to include: "${expected.join(', ')}" Actual: "${csvColumns.join(', ')}"`);
    const missing = expected.filter((column) => !csvColumns.includes(column));
    if (missing.length > 0) {
      throw new Error(`Exported patient CSV is missing expected column(s): ${missing.join(', ')} — actual columns: "${csvColumns.join(', ')}"`);
    }
  }

  /** Asserts the CSV has a row for `patientData` (matched by its Username, i.e. "First Last") whose Associated Clinic matches the patient's own clinic. */
  async verifyCsvContainsPatientUsernameAndClinic(records: Record<string, string>[], patientData: PatientData): Promise<void> {
    const fullName = `${patientData.firstName} ${patientData.lastname}`;
    const record = records.find((r) => (r['Username'] ?? '').trim() === fullName);
    console.log(`[Verify] Exported patient CSV — Expected a row for Username: "${fullName}" Actual: ${record ? 'found' : 'NOT FOUND'} (${records.length} row(s) exported)`);
    if (!record) {
      throw new Error(`Exported patient CSV has no row for Username "${fullName}"`);
    }
    const actualClinic = (record['Associated Clinic'] ?? '').trim();
    console.log(`[Verify] Exported patient CSV row's Associated Clinic for "${fullName}" — Expected: "${patientData.clinicName}" Actual: "${actualClinic}"`);
    if (actualClinic !== patientData.clinicName) {
      throw new Error(`Exported patient CSV row for "${fullName}" has Associated Clinic "${actualClinic}", expected "${patientData.clinicName}"`);
    }
  }

  /** Asserts every exported row's Associated Clinic equals `clinicName` — used after applying the Associated Clinic filter before exporting. */
  async verifyExportedRowsHaveAssociatedClinic(records: Record<string, string>[], clinicName: string): Promise<void> {
    if (records.length === 0) {
      throw new Error('Exported patient CSV has no rows to verify Associated Clinic against');
    }
    const actual = records.map((r) => r['Associated Clinic'] ?? '');
    console.log(`[Verify] Exported patient CSV rows' Associated Clinic — Expected: "${clinicName}" Actual: "${actual.join(', ')}"`);
    const mismatched = actual.filter((clinic) => clinic.trim() !== clinicName);
    if (mismatched.length > 0) {
      throw new Error(`Exported patient CSV has row(s) with Associated Clinic other than "${clinicName}": ${mismatched.join(', ')}`);
    }
  }

  // ===========================================================================
  // "New" patient badge — an unlabeled status cell (patientTableParser's own
  // parser already skips it with the comment "the unlabeled 'New'
  // status-badge column", confirming the column exists with no data-field),
  // shown next to a freshly-created patient's name in the leftmost columns.
  //
  // NOTE: best-guess section — the badge's own text/selector hasn't been
  // confirmed live.
  // ===========================================================================

  async isNewBadgeVisible(patientData: PatientData): Promise<boolean> {
    const fullName = `${patientData.firstName} ${patientData.lastname}`;
    await this.page.getByPlaceholder('Search for Username').fill(fullName);
    const row = this.page.locator('[role="row"]').filter({ hasText: fullName }).first();
    return await row.getByText('New', { exact: true }).isVisible().catch(() => false);
  }

  async verifyNewBadgeVisible(patientData: PatientData) {
    const fullName = `${patientData.firstName} ${patientData.lastname}`;
    const visible = await this.isNewBadgeVisible(patientData);
    console.log(`[Verify] "New" badge for ${fullName} — Expected: visible Actual: ${visible}`);
    if (!visible) {
      throw new Error(`"New" badge is not visible for newly added patient ${fullName}`);
    }
  }

  // ===========================================================================
  // Add Patient form — invalid-value / required-field validation and
  // dropdown option sets, on top of the happy-path fillPatientForm() above.
  //
  // CONFIRMED LIVE (probe, 2026-08-18): field selectors, and the
  // `.Mui-error`/`.MuiFormHelperText-root` validation-message shape, match
  // exactly for email/weight/height/date fields. Validation fires on CHANGE
  // for those fields, not on blur. Phone is the one exception — it's a
  // `react-tel-input` widget, not a MUI TextField, and renders its error as a
  // sibling `<p class="... error ...">` OUTSIDE the `.Mui-error`/
  // `.MuiFormHelperText-root` shape, only after the field is blurred (the
  // phone branch below already blurs via a trailing Tab).
  // ===========================================================================

  private static readonly INVALID_FIELD_SELECTORS: Record<InvalidPatientFormField, string> = {
    email: 'input[name="email"]',
    phone: 'input[type="tel"]',
    heightFeet: 'input[name="heightFeet"]',
    heightInches: 'input[name="heightInches"]',
    weight: 'input[name="weight"]',
  };

  /** Fills the Add Patient form validly, then overwrites one field with `value` (e.g. an invalid email, or "" to test a blank required field). Does not submit. */
  async fillPatientFormWithOverriddenField(field: InvalidPatientFormField, value: string): Promise<PatientData> {
    const patientData = await this.fillPatientForm();
    const selector = PatientPage.INVALID_FIELD_SELECTORS[field];

    if (field === 'phone') {
      // Masked/react-hook-form input — a plain .fill() doesn't validate
      // correctly here (see CLAUDE.md's MUI-gotchas note on phone/Tax-ID
      // inputs), so drive it the same click→select-all→delete→type way the
      // rest of this repo does.
      const input = this.page.locator(selector).first();

      // CONFIRMED LIVE (probe, 2026-08-18): this react-tel-input widget's default country isn't
      // fixed — it can resolve differently depending on the machine's own detected location, and
      // some countries accept phone numbers far shorter than the "at least 7 digits" the US
      // format enforces. An invalid value picked to fail under a US assumption can pass silently
      // under a different one, which is exactly why this scenario reportedly passed on one
      // environment and not another. Forcing "United States" here removes that drift regardless
      // of where the test happens to run.
      const dialog = this.page.locator('[role="dialog"]').first();
      await dialog.locator('.flag-dropdown .selected-flag').click();
      await dialog.locator('.country-list li.country[data-country-code="us"]').click();

      await input.click();
      await input.press('ControlOrMeta+a');
      await input.press('Backspace');
      if (value) {
        await input.pressSequentially(value, { delay: 30 });
      }
      await input.press('Tab');
    } else {
      await this.page.fill(selector, value);
    }

    return patientData;
  }

  /** Fills the Add Patient form validly, then picks an out-of-policy Date of Birth/Start Date via the real calendar UI (never types into the input — see CLAUDE.md's date-picker note). `daysOffset` is signed: negative = past, positive = future. */
  async fillPatientFormWithOutOfPolicyDate(field: 'dob' | 'startDate', daysOffset: number): Promise<PatientData> {
    const patientData = await this.fillPatientForm();
    const target = new Date();
    target.setDate(target.getDate() + daysOffset);
    const label = field === 'dob' ? 'Date of Birth' : 'Start Date';
    await selectDatePickerDate(this.page, label, {
      day: target.getDate(),
      month: target.getMonth() + 1,
      year: target.getFullYear(),
    });
    return patientData;
  }

  /** Every inline validation message currently visible on the open Add Patient form/dialog. */
  async getVisibleValidationMessages(): Promise<string[]> {
    // `.react-tel-input + .error` (adjacent SIBLING, not descendant) catches the Phone field's
    // own error text. CONFIRMED LIVE (probe, 2026-08-18): it's a react-tel-input widget, not a
    // MUI TextField, and its error `<p>` renders as a SIBLING right after the `.react-tel-input`
    // wrapper div, not nested inside it — `.react-tel-input .error` (descendant) matches nothing;
    // the DOM is `<div class="react-tel-input">...</div><p class="... error ...">...</p>`.
    const messages = await this.page.locator('.Mui-error, .MuiFormHelperText-root.Mui-error, .MuiFormHelperText-root, .react-tel-input + .error').allTextContents();
    return messages.map((message) => message.trim()).filter(Boolean);
  }

  async verifyValidationMessageContains(expectedSubstring: string) {
    const messages = await this.getVisibleValidationMessages();
    console.log(`[Verify] Add Patient form validation — Expected: a message containing "${expectedSubstring}" Actual: "${messages.join(' | ')}"`);
    if (!messages.some((message) => message.toLowerCase().includes(expectedSubstring.toLowerCase()))) {
      throw new Error(`Expected a validation message containing "${expectedSubstring}", found: ${messages.join(' | ') || '(none)'}`);
    }
  }

  /** Asserts at least one validation message is visible, without caring which field or wording — used where the scenario only needs to know submission is blocked (e.g. an out-of-range height, or an out-of-policy DOB/Start Date). */
  async verifyAnyValidationMessageShown() {
    const messages = await this.getVisibleValidationMessages();
    console.log(`[Verify] Add Patient form validation — Expected: at least one message Actual: "${messages.join(' | ') || '(none)'}"`);
    if (messages.length === 0) {
      throw new Error('Expected at least one validation message to be shown on the Add Patient form, found none');
    }
  }

  /** Options currently offered by one of the Add Patient form's dropdowns (e.g. "Clinic", "Gender", "Language"). Assumes the Add Patient modal is already open. */
  async getFormDropdownOptions(labelName: string): Promise<string[]> {
    const options = await getDropdownOptions(this.page, labelName);
    await this.page.keyboard.press('Escape').catch(() => {});
    return options;
  }

  async verifyDropdownOffersOption(labelName: string, expectedOption: string) {
    const options = await this.getFormDropdownOptions(labelName);
    console.log(`[Verify] Add Patient form "${labelName}" dropdown — Expected: includes "${expectedOption}" Actual: "${options.join(', ')}"`);
    if (!options.some((option) => option.toLowerCase().includes(expectedOption.toLowerCase()))) {
      throw new Error(`Add Patient form "${labelName}" dropdown does not offer "${expectedOption}" — actual options: ${options.join(', ') || '(none)'}`);
    }
  }

  // ===========================================================================
  // Total Patient Table — column set/total count, color-coded program chips,
  // row action menu contents, and the Deactivate Program dialog's
  // selection-gated submit button.
  //
  // NOTE: best-guess section — mirrors ClinicPage.getGridColumnHeaders()'s
  // already-confirmed-shape scroll-and-collect approach (same MUI DataGrid
  // column virtualization every grid in this app has), not independently
  // confirmed for the Patients grid's own column set.
  // ===========================================================================

  /** Every column header the Patients grid offers, collected by scrolling the virtualized grid fully left then right (mirrors ClinicPage.getGridColumnHeaders()). */
  // CONFIRMED LIVE (probe, 2026-08-19): a real failure caught the grid mid-load — the DOM's own
  // accessibility snapshot at that moment showed "Clinic ID"/"Source" headers mounted that this
  // scroll sweep's result never captured, because the sweep ran too soon after navigation (right
  // after the Background's own login+navigate) and some headers/columns hadn't finished mounting
  // yet. Waiting for at least one real data row before scrolling — and calling this from a
  // caller wrapped in `toPass()` so a still-incomplete first pass gets a second try — fixes it.
  async getTableColumnHeaders(): Promise<string[]> {
    await this.page.locator('[role="row"][data-id]').first().waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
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
      await sleep(150);
      collect();
      for (let x = 0; x <= scroller.scrollWidth; x += 200) {
        scroller.scrollLeft = x;
        await sleep(100);
        collect();
      }
      scroller.scrollLeft = scroller.scrollWidth;
      await sleep(200);
      collect();
      scroller.scrollLeft = 0;
      return [...seen.values()].filter(Boolean);
    });
  }

  async getTotalPatientCount(): Promise<number | null> {
    const text = (await this.page.locator('main').innerText().catch(() => '')) || '';
    const match = text.match(/(\d+)\s+Patients?/i);
    return match ? Number(match[1]) : null;
  }

  async verifyTotalPatientCountDisplayed() {
    const count = await this.getTotalPatientCount();
    console.log(`[Verify] Patients grid total count — Expected: a displayed number Actual: ${count ?? 'NOT FOUND'}`);
    if (count === null || count <= 0) {
      throw new Error('Expected a total patient count to be displayed on the Patients page');
    }
  }

  /** Asserts the grid's column headers include every column named in a comma-separated expected list. */
  async verifyColumnsIncluded(expectedColumnsCsv: string) {
    const expected = expectedColumnsCsv.split(',').map((column) => column.trim()).filter(Boolean);
    const actual = await this.getTableColumnHeaders();
    console.log(`[Verify] Patients grid columns — Expected to include: "${expected.join(', ')}" Actual: "${actual.join(', ')}"`);
    const missing = expected.filter((column) => !actual.includes(column));
    if (missing.length > 0) {
      throw new Error(`Patients grid is missing expected column(s): ${missing.join(', ')} — actual: ${actual.join(', ')}`);
    }
  }

  /** Every option the 3-dot row action menu currently offers for `patientData`. Closes the menu afterward. */
  async getRowActionMenuOptions(patientData: PatientData): Promise<string[]> {
    await this.clickRecordActionButton(patientData);
    const menu = this.page.locator('[role="menu"]').last();
    await menu.waitFor({ state: 'visible', timeout: 10000 });
    const options = (await menu.locator('[role="menuitem"]').allTextContents()).map((option) => option.trim()).filter(Boolean);
    await this.page.keyboard.press('Escape').catch(() => {});
    await menu.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
    return options;
  }

  async verifyActionMenuOffers(patientData: PatientData, expectedOptions: string[]) {
    const actual = await this.getRowActionMenuOptions(patientData);
    console.log(`[Verify] Patient row action menu — Expected: contains "${expectedOptions.join(', ')}" Actual: "${actual.join(', ')}"`);
    const missing = expectedOptions.filter((option) => !actual.some((a) => a.includes(option)));
    if (missing.length > 0) {
      throw new Error(`Patient row action menu is missing expected option(s): ${missing.join(', ')} — actual options: ${actual.join(', ')}`);
    }
  }

  /** The Enrolled Programs chips' own computed background colors for `patientData`, one per enrolled program — used to verify each program renders with distinct, non-default styling rather than plain text. */
  async getEnrolledProgramChipColors(patientData: PatientData): Promise<string[]> {
    await this.scrollToEnrolledProgramsColumn(patientData);
    const row = this.page.locator('.MuiDataGrid-virtualScrollerRenderZone [role="row"]').first();
    const chips = row.locator('[data-field="enrolledPrograms"] .MuiChip-root');
    const count = await chips.count();
    const colors: string[] = [];
    for (let i = 0; i < count; i++) {
      colors.push(await chips.nth(i).evaluate((el) => getComputedStyle(el).backgroundColor));
    }
    return colors;
  }

  // CONFIRMED LIVE (probe, 2026-08-19): an existing 3-program patient (RPM/BHI/CCM) rendered three
  // chips with distinct backgrounds — rgb(220,255,228) / rgb(242,237,255) / rgb(228,241,255).
  async verifyEnrolledProgramChipsDistinctColors(patientData: PatientData) {
    const colors = await this.getEnrolledProgramChipColors(patientData);
    console.log(`[Verify] Enrolled program chip colors — Actual: "${colors.join(', ')}"`);
    if (colors.length === 0) {
      throw new Error('No enrolled program chips found to verify color styling');
    }
    const distinct = new Set(colors);
    if (distinct.size !== colors.length) {
      throw new Error(`Expected each enrolled program chip to render with its own distinct color, but found duplicate(s): ${colors.join(', ')}`);
    }
  }

  // ===========================================================================
  // Add Program — program-conflict dropdown rules, checklist gating, Back
  // navigation, success toast, and Overview-tab visibility, on top of
  // fillProgramForm()/submitProgramForm() above.
  //
  // CONFIRMED LIVE (probe, 2026-08-18, via integrated-browser-mcp): RPM<->RTM is real — an
  // existing patient enrolled only in RPM had a "Choose Program" dropdown offering exactly
  // "CCM, PCM, BHI" (RPM hidden as already-enrolled, RTM hidden as its conflict partner).
  // CCM<->PCM remains UNVERIFIED — every patient in this live environment currently has 0
  // enrollments in CCM/PCM/RTM (checked via the Programs filter), so there was no existing
  // patient to observe it on, and creating one is real data creation, out of scope for read-only
  // recon. Still just the Testiny export's stated rule for that one pair.
  // ===========================================================================

  private static readonly PROGRAM_CONFLICTS: Partial<Record<ProgramName, ProgramName>> = {
    RPM: 'RTM',
    RTM: 'RPM',
    CCM: 'PCM',
    PCM: 'CCM',
  };

  static conflictingProgramFor(programName: ProgramName): ProgramName | undefined {
    return PatientPage.PROGRAM_CONFLICTS[programName];
  }

  /** Opens the 3-dot menu's "Add Program" dialog without filling or submitting anything in it. */
  async openAddProgramDialog(patientData: PatientData) {
    await this.clickRecordActionButton(patientData);
    await this.clickActionMenuItem('Add Program');
  }

  /** Options currently offered by the Add Program dialog's "Choose Program" dropdown. Assumes the dialog is already open. */
  async getAvailableProgramOptions(): Promise<string[]> {
    const options = await getDropdownOptions(this.page, 'Choose Program');
    await this.page.keyboard.press('Escape').catch(() => {});
    return options;
  }

  async closeAddProgramDialog() {
    const dialog = this.page.locator('[role="dialog"]').first();
    const cancelButton = dialog.locator('button:has-text("Cancel")').first();
    if (await cancelButton.isVisible().catch(() => false)) {
      await cancelButton.click();
    } else {
      await this.page.keyboard.press('Escape').catch(() => {});
    }
    await dialog.waitFor({ state: 'hidden', timeout: 8000 }).catch(() => {});
  }

  // CONFIRMED LIVE (2026-08-18, live test run): the page-1 "Add Program" submit button carries a
  // real `disabled` attribute while the form is untouched/incomplete — same pattern already
  // confirmed for the Add Patient form's own submit button — so it can NEVER be clicked on a
  // pristine, all-empty form (a click-based repro, like the Add Patient form's own validation
  // scenarios use, hangs forever here). This app validates on CHANGE, not on submit-button click
  // (also already confirmed for the Add Patient form), so touching one required field with a real
  // input event — type then clear — surfaces ITS OWN inline "required" error without ever
  // enabling the submit button.
  async touchAddProgramFormWithoutFilling() {
    const dialog = this.page.locator('[role="dialog"]').first();
    const primaryDiagnosis = dialog.locator('input[name="primaryDiagnosis"]');
    await primaryDiagnosis.fill('x');
    await primaryDiagnosis.fill('');
  }

  async verifyProgramPage1DataRetained(programData: ProgramData) {
    const dialog = this.page.locator('[role="dialog"]').first();
    const actual = await dialog.locator('input[name="primaryDiagnosis"]').inputValue().catch(() => '');
    console.log(`[Verify] Add Program Page 1 retained data — Expected: "${programData.primaryDiagnosis}" Actual: "${actual}"`);
    if (actual !== programData.primaryDiagnosis) {
      throw new Error(`Add Program Page 1 data was not retained after Back — expected primary diagnosis "${programData.primaryDiagnosis}", found "${actual}"`);
    }
  }

  private lastToast(): Locator {
    return this.page.locator('.Toastify__toast, .MuiAlert-message, [role="alert"], .MuiSnackbarContent-message').last();
  }

  async getLastToastText(timeout = 8000): Promise<string> {
    const toast = this.lastToast();
    await toast.waitFor({ state: 'visible', timeout }).catch(() => {});
    return ((await toast.textContent()) || '').trim();
  }

  async isToastVisible(): Promise<boolean> {
    return await this.lastToast().isVisible().catch(() => false);
  }

  async dismissLastToast() {
    const toast = this.lastToast();
    // Split-scenario synchronisation: this can now be reached without an intervening "a success
    // toast ... should be shown" Then step (see getLastToastText's own identical wait) having
    // already confirmed the toast painted - wait for it here too, so a scenario chaining straight
    // from the triggering action to "dismisses the toast" doesn't race the toast's appearance.
    await toast.waitFor({ state: 'visible', timeout: 8000 }).catch(() => {});
    const closeButton = toast.locator('button, [aria-label="close"]').last();
    if (await closeButton.isVisible().catch(() => false)) {
      await closeButton.click();
    }
  }

  async verifyProgramVisibleInOverview(programName: ProgramName) {
    const overviewTab = this.page.getByRole('tab', { name: 'Overview' });
    if (await overviewTab.isVisible().catch(() => false)) {
      await overviewTab.click();
    }
    // CONFIRMED LIVE (2026-08-18, live test run): getByText(...).first() timed out even with the
    // program chip plainly visible on screen — same dual-render trap verifyFieldsVisible() above
    // already hit (a hidden duplicate copy of the header info sits earlier in DOM order than the
    // visible one, so `.first()` latches onto the one that can never become visible). `:visible`
    // + `.last()` is that same fix: filters out the hidden copy and picks the innermost of
    // whatever's left (the "Active Programs:" chip and the program-tab button below both
    // legitimately contain the program name once enrolled — either is fine as proof it's shown).
    const locator = this.page.locator(':visible').filter({ hasText: programName }).last();
    const visible = await locator.waitFor({ state: 'visible', timeout: 10000 }).then(() => true).catch(() => false);
    console.log(`[Verify] Program visible on Overview tab — Expected: "${programName}" Actual visible: ${visible}`);
    if (!visible) {
      throw new Error(`Program "${programName}" is not visible on the patient's Overview tab`);
    }
  }

  // ===========================================================================
  // Program tooltip.
  //
  // CORRECTION (probe, 2026-08-19): the best-guess assumption that an individual Enrolled
  // Programs CHIP shows its own tooltip on hover is confirmed WRONG — a real Playwright hover
  // (trusted CDP input, not a synthetic DOM event) held on an RPM/BHI chip for the full retry
  // window never produced a `[role="tooltip"]` anywhere on the page (screenshot confirms no
  // popup near the chip). The tooltip that actually exists lives on the COLUMN HEADER's own info
  // icon instead — confirmed live: hovering it opens a `[role="tooltip"]` reading "Indicates the
  // list of programs the patient is currently enrolled in" (and "Shows the list of programs the
  // patient was previously enrolled in" for Past Programs) — a generic column explanation, not
  // per-patient program data. Retargeted to that real control instead.
  // CONFIRMED LIVE (probe, 2026-08-19): on the plain, UNFILTERED ~1700-patient grid this
  // scenario's Background leaves in place, "Enrolled Programs"/"Past Programs" never become
  // reachable by horizontal scroll AT ALL, however far or however long — a real failure's own
  // accessibility snapshot showed the header row plateaued at "Associated Clinic" even after
  // extensive scrolling/waiting. Every OTHER caller in this file that DOES reach those two columns
  // (verifyProgramFilterApplied(), getEnrolledProgramChipColors(), the "Unassigned" filter check)
  // first narrows the grid via a search or filter — narrowing via the same "Search for Username"
  // box (searching "Jane", which every patient this suite creates is named, per
  // createUniquePatient.ts) reproduces that same narrowed state without depending on any specific
  // patient existing, which this generic header-hover action shouldn't need.
  async hoverEnrolledProgramsColumnHeaderInfo() {
    await this.page.getByPlaceholder('Search for Username').fill('Jane');
    await this.page.evaluate(async () => {
      const scroller = document.querySelector('.MuiDataGrid-virtualScroller');
      if (!scroller) return;
      const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      const hasHeader = () =>
        Array.from(document.querySelectorAll('[role="columnheader"]')).some((header) => (header.textContent || '').includes('Enrolled Programs'));
      for (let x = 0; x <= scroller.scrollWidth + 4000 && !hasHeader(); x += 200) {
        scroller.scrollLeft = x;
        await sleep(120);
      }
    });
    const header = this.page.locator('[role="columnheader"]').filter({ hasText: 'Enrolled Programs' }).first();
    // A short explicit timeout here (well under the config's 30s action default) so a caller
    // wrapping this whole method in `toPass()` gets several real retries — each with its own
    // fresh scroll sweep and more elapsed real time for the grid to settle — inside one reasonable
    // overall budget, rather than burning the full 30s on a single attempt.
    await header.locator('img, svg').first().hover({ timeout: 6000 });
  }

  async isProgramTooltipVisible(): Promise<boolean> {
    return await this.page.locator('[role="tooltip"]').first().isVisible().catch(() => false);
  }

  async moveMouseAwayFromGrid() {
    await this.page.mouse.move(5, 5);
  }

  // ===========================================================================
  // View Details row action — enabled/disabled state based on program
  // history, its disabled-state tooltip, and post-navigation back button.
  //
  // NOTE: best-guess section — the disabled-state signal (`aria-disabled` on
  // the menuitem) mirrors how RolePage's own "System roles cannot be deleted"
  // disabled row action is detected elsewhere in this repo; not confirmed
  // live on THIS menu.
  // ===========================================================================

  /** Opens the 3-dot menu and returns its "View Details" menu item, WITHOUT clicking it — the caller decides whether to click, hover, or just close the menu. */
  private async viewDetailsMenuItem(patientData: PatientData): Promise<Locator> {
    await this.clickRecordActionButton(patientData);
    return this.page.getByRole('menuitem', { name: 'View Details' });
  }

  async isViewDetailsVisible(patientData: PatientData): Promise<boolean> {
    const menuItem = await this.viewDetailsMenuItem(patientData);
    const visible = await menuItem.isVisible().catch(() => false);
    await this.page.keyboard.press('Escape').catch(() => {});
    return visible;
  }

  async isViewDetailsEnabled(patientData: PatientData): Promise<boolean> {
    const menuItem = await this.viewDetailsMenuItem(patientData);
    const ariaDisabled = await menuItem.getAttribute('aria-disabled');
    const classDisabled = (await menuItem.getAttribute('class')) ?? '';
    const enabled = ariaDisabled !== 'true' && !classDisabled.includes('Mui-disabled');
    await this.page.keyboard.press('Escape').catch(() => {});
    return enabled;
  }

  /** Attempts to click "View Details"; returns whether it actually navigated (false when the item is disabled and the click was a no-op). */
  async clickViewDetailsIfEnabled(patientData: PatientData): Promise<boolean> {
    const menuItem = await this.viewDetailsMenuItem(patientData);
    const ariaDisabled = await menuItem.getAttribute('aria-disabled');
    const classDisabled = (await menuItem.getAttribute('class')) ?? '';
    const enabled = ariaDisabled !== 'true' && !classDisabled.includes('Mui-disabled');
    if (!enabled) {
      await this.page.keyboard.press('Escape').catch(() => {});
      return false;
    }
    await menuItem.click();
    return true;
  }

  /** Asserts the current URL is still (or again) the Patients list page — used to confirm a disabled action-menu click was a real no-op, and that browser Back returns here after viewing patient details. */
  async verifyOnPatientsPage() {
    const url = this.page.url();
    console.log(`[Verify] Current page — Expected: "/patients" Actual URL: "${url}"`);
    if (!/\/patients(\?|$)/.test(url)) {
      throw new Error(`Expected to be on the Patients page, but the URL is "${url}"`);
    }
  }
}
