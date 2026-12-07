import { expect } from '@playwright/test';
import { randomUUID } from 'crypto';
import { createBdd } from 'playwright-bdd';
import { test } from '../fixtures/merge';
import { createUniqueProgram, writePatientData } from '../utils/createUniquePatient';
import { resolveClinicName } from '../utils/referenceClinic';
import type { InvalidPatientFormField, OptionalFieldToggles, PatientFilterDimension, ProgramData, ProgramName } from '../pages/PatientPage';
import type { CsvExport } from '../pages/ClinicPage';

const { Given, When, Then } = createBdd(test);

Given('the Admin is logged in and navigated to the Patients Page', async ({ loginPage, navDrawer }) => {
  await loginPage.goToLoginPage();
  // login() already submits and clears the MFA challenge internally.
  await loginPage.login();
  await navDrawer.gotoPatientsPage();
});

When('the admin starts Add Patient Flow', async ({ patientPage }) => {
  await patientPage.clickAddPatientButton();
});

When('the admin submit the form with correct data', async ({ patientPage, patientContext }) => {
  // A prior "the admin fills the Add Patient form with ... field"/"... Date of
  // Birth/Start Date ..." step already ran fillPatientForm() itself and then
  // deliberately overrode one field — re-filling here would silently
  // overwrite that override with fresh valid data before submission, which
  // is exactly the bug that would make every Patient_AddPatientForm.feature
  // validation scenario pass vacuously. Just attempt the click instead.
  if (patientContext.addPatientFormPrefilled) {
    await patientPage.attemptSubmitPatientForm();
    return;
  }
  patientContext.patient = await patientPage.fillPatientForm();
  await patientPage.submitPatientForm();
});

Then('a New patient should be visible in the table', async ({ patientPage, patientContext }) => {
  if (!patientContext.patient) {
    throw new Error('No patient was submitted in a previous step');
  }
  const patient = patientContext.patient;
  // The table may take a moment to reflect the newly submitted patient.
  await expect(async () => {
    await patientPage.verifyPatientInTable(patient);
  }).toPass({ timeout: 10000 });
});

// Runs in the dedicated ADMIN context (not the default `page`/`patientPage`)
// so it's self-sufficient regardless of which feature's Background ran first —
// Patient_lifecycle_Admin.feature's Background already logs the default page
// in as admin, but Monitoring_Nurse.feature's Background only authenticates
// the nurse context, leaving the default page unauthenticated. The created
// patient is server-side data, so it's still visible from any admin-authenticated
// page (including the default one used by the Admin feature's later steps).
// Also persisted via writePatientData so nurse-side scenarios can pick it up
// the same way the care-code scenarios already hand off from admin to nurse.
Given('there exists a patient with care plans', async ({ adminPage, adminNavDrawer, adminPatientPage, patientContext }) => {
  await adminPage.goto('/');
  await adminNavDrawer.gotoPatientsPage();
  await adminPatientPage.clickAddPatientButton();
  const patient = await adminPatientPage.fillPatientForm();
  await adminPatientPage.submitPatientForm();
  patientContext.patient = patient;

  const secondProgram = createUniqueProgram(`${patient.firstName} ${patient.lastname}`, { programName: 'BHI' });
  patient.activeProgram.push(secondProgram);

  for (const program of patient.activeProgram) {
    await adminPatientPage.clickRecordActionButton(patient);
    await adminPatientPage.clickActionMenuItem('Add Program');
    await adminPatientPage.fillProgramForm(program);
    await adminPatientPage.submitProgramForm();
  }

  writePatientData(patient);
});

// Mirrors "there exists a patient with care plans" but additionally deactivates the FIRST
// program (via the already-confirmed-live deactivateProgram() flow), leaving one program in
// patient.inactiveProgram (a real Past Programs entry) and one still in patient.activeProgram
// (so the patient stays listed on the Monitoring grid — deactivating a patient's ONLY program
// makes it disappear from Monitoring entirely, confirmed live 2026-08-18). Built for the Past
// Programs tab's search/sort/date-filter scenarios, which need an actual past-program row to
// filter/sort against — "with care plans" alone leaves every program active, so its Past
// Programs tab is always empty and those checks would be vacuous.
Given('there exists a patient with a past program', async ({ adminPage, adminNavDrawer, adminPatientPage, patientContext }) => {
  await adminPage.goto('/');
  await adminNavDrawer.gotoPatientsPage();
  await adminPatientPage.clickAddPatientButton();
  const patient = await adminPatientPage.fillPatientForm();
  await adminPatientPage.submitPatientForm();
  patientContext.patient = patient;

  const secondProgram = createUniqueProgram(`${patient.firstName} ${patient.lastname}`, { programName: 'BHI' });
  patient.activeProgram.push(secondProgram);

  for (const program of patient.activeProgram) {
    await adminPatientPage.clickRecordActionButton(patient);
    await adminPatientPage.clickActionMenuItem('Add Program');
    await adminPatientPage.fillProgramForm(program);
    await adminPatientPage.submitProgramForm();
  }

  await adminPatientPage.deactivateProgram(patient);

  writePatientData(patient);
});

// Confirmed live (2026-08-16): the Add Program dialog's "Secondary Diagnosis" label carries no
// "*", unlike "Primary Diagnosis*" — it's the only diagnosis field that can legitimately be left
// blank. Mirrors "there exists a patient with care plans" but adds only ONE program, with
// secondaryDiagnosis overridden to '', so the monitoring grid's default-placeholder scenario has
// a patient guaranteed to show it (every existing live patient's secondaryDiagnosis is already
// populated, so scanning the existing 605-patient grid could never find one).
Given('there exists a patient with no secondary diagnosis', async ({ adminPage, adminNavDrawer, adminPatientPage, patientContext }) => {
  await adminPage.goto('/');
  await adminNavDrawer.gotoPatientsPage();
  await adminPatientPage.clickAddPatientButton();
  const patient = await adminPatientPage.fillPatientForm();
  await adminPatientPage.submitPatientForm();
  patientContext.patient = patient;

  const program = createUniqueProgram(`${patient.firstName} ${patient.lastname}`, { secondaryDiagnosis: '' });
  patient.activeProgram = [program];

  await adminPatientPage.clickRecordActionButton(patient);
  await adminPatientPage.clickActionMenuItem('Add Program');
  await adminPatientPage.fillProgramForm(program);
  await adminPatientPage.submitProgramForm();
});

Then('care plan should be reflected in the patient record', async ({ patientPage, patientContext }) => {
  if (!patientContext.patient) {
    throw new Error('No patient was submitted in a previous step');
  }
  const patient = patientContext.patient;
  // Search + scroll once, outside the retry — repeating it on every retry
  // would re-trigger the grid's filter/refetch and undo the scroll each
  // time, making already-instant data look slow. The earlier row lookup
  // bug (filtering by username text after that same column was scrolled
  // out of view) is what actually needed a long timeout to paper over —
  // now fixed, so this stays tight: a real regression should fail fast.
  await patientPage.scrollToEnrolledProgramsColumn(patient);
  await expect(async () => {
    await patientPage.verifyProgramInRecord(patient);
  }).toPass({ timeout: 5000 });
});

When('the admin opens the patient details view', async ({ patientPage, patientContext }) => {
  if (!patientContext.patient) {
    throw new Error('No patient was submitted in a previous step');
  }
  await patientPage.openPatientDetailsView(patientContext.patient);
});

Then('the patient details should match the submitted information', async ({ patientPage, patientContext }) => {
  if (!patientContext.patient) {
    throw new Error('No patient was submitted in a previous step');
  }
  await patientPage.verifyPatientDetails(patientContext.patient);
});
When('views the patient record in detail',async({patientPage,patientContext})=>{
  if(!patientContext.patient){
    throw new Error('No patient was submitted in a previous step');
  }
  await patientPage.openPatientDetailsView(patientContext.patient);
});
Then("the complete patient information should be visible",async({patientPage,patientContext})=>{
  if(!patientContext.patient){
    throw new Error('No patient was submitted in a previous step');
  }
  await patientPage.verifyPatientDetails(patientContext.patient);
});
Then("deactivates a care program",async({patientPage,patientContext})=>{
  if(!patientContext.patient){
    throw new Error('No patient was submitted in a previous step');
  }
  await patientPage.deactivateProgram(patientContext.patient);
});
Then("that care program should move from enrolled programs to past programs",async({patientPage,patientContext})=>{
  if(!patientContext.patient){
    throw new Error('No patient was submitted in a previous step');
  }
  const patient = patientContext.patient;
  await patientPage.scrollToEnrolledProgramsColumn(patient);
  await expect(async () => {
    await patientPage.verifyPastProgramInRecord(patient);
  }).toPass({ timeout: 5000 });
});

When('the admin sorts the data in the patient table', async ({ patientPage }) => {
  await patientPage.sortPatientsBy('Patient ID: Asc');
});

Then('the patient table should display sorted results', async ({ patientPage }) => {
  // The grid re-fetches asynchronously after a sort option is picked, same
  // as after applying a filter — retry rather than assume the first render
  // already reflects the new order.
  await expect(async () => {
    await patientPage.verifyPatientsSortedByIdAscending();
  }).toPass({ timeout: 10000 });
});

When('the admin adds two patient for merging', async ({ patientPage, patientContext }) => {
  await patientPage.clickAddPatientButton();
  const primaryPatient = await patientPage.fillPatientForm();
  await patientPage.submitPatientForm();

  await patientPage.clickAddPatientButton();
  const secondaryPatient = await patientPage.fillPatientForm();
  await patientPage.submitPatientForm();

  patientContext.mergePatients = [primaryPatient, secondaryPatient];
});

When('admin merge both accounts', async ({ patientPage, patientContext }) => {
  if (!patientContext.mergePatients) {
    throw new Error('No patients were created for merging in a previous step');
  }
  const [primaryPatient, secondaryPatient] = patientContext.mergePatients;
  await patientPage.mergePatients(primaryPatient, secondaryPatient);
});

Then('only the merged account is visible in the table', async ({ patientPage, patientContext }) => {
  if (!patientContext.mergePatients) {
    throw new Error('No patients were created for merging in a previous step');
  }
  const [primaryPatient, secondaryPatient] = patientContext.mergePatients;

  // The grid re-fetches asynchronously after the merge completes, same as
  // after a filter/sort — retry rather than assume the first render already
  // reflects the merged state.
  await expect(async () => {
    await patientPage.verifyPatientInTable(primaryPatient);
    await patientPage.verifyPatientNotInTable(secondaryPatient);
  }).toPass({ timeout: 10000 });
});

// === Steps for the ported Patient Management extras =========================
// features/Parallel/Patient_Managemnt/{Patient_AddPatientForm, Patient_AddProgram,
// Patient_ExportCSV, Patient_NewBadge, Patient_Pagination,
// Patient_ProgramTooltip, Patient_SearchAndFilters, Patient_Sorting,
// Patient_Table, Patient_Tags, Patient_ViewDetails}.feature all reuse the
// real Background Given above (already logs in and navigates for real) and
// exercise PatientPage behaviors (form-field validation, Add Program
// dropdown/checklist rules, CSV export, badges, pagination, hover tooltips,
// filter tabs, sort menu, row action menu, view-details navigation, patient
// tags, deactivate-program gating) through real PatientPage methods.
// CURRENT STATE: none of the steps below are TODO-bodied stubs - that was
// true when this banner was first written, mirroring the stub convention
// steps/Reports.ts (and the since-deleted steps/Admin.ts) once used. Every step
// below now delegates to a real page-object method and is exercised by its
// feature file's scenarios.
// A step's text is registered ONCE even when it's reused by more than one of
// these files, or reused under a different Gherkin keyword (Given/When/Then
// don't affect step-text matching - see CLAUDE.md's Feature file conventions).

// --- Patient_AddPatientForm -------------------------------------------------
// CONFIRMED LIVE (probe, 2026-08-18): validation on this form fires on
// CHANGE, not on blur, for every plain MUI-backed field (email/weight/height/
// date) — no explicit blur is needed for their error text to appear. The
// Phone field is the one exception: it's a `react-tel-input` widget, not a
// MUI TextField, whose own error paragraph only renders after the field is
// blurred (fillPatientFormWithOverriddenField's phone branch already does
// this via a trailing Tab). The Add Patient submit button carries a real
// `disabled` attribute while any field is invalid/incomplete, so a plain
// `.click()` on it would hang waiting for an "enabled" state it can never
// reach — attemptSubmitPatientForm() (used via the shared "admin submit the
// form with correct data" step above) guards against that.

const INVALID_PATIENT_FORM_FIELDS: InvalidPatientFormField[] = ['email', 'phone', 'heightFeet', 'heightInches', 'weight'];

When('the admin fills the Add Patient form with {string} in the {string} field', async ({ patientPage, patientContext }, value: string, field: string) => {
  if (!INVALID_PATIENT_FORM_FIELDS.includes(field as InvalidPatientFormField)) {
    throw new Error(`Unknown Add Patient form field "${field}" — expected one of: ${INVALID_PATIENT_FORM_FIELDS.join(', ')}`);
  }
  await patientPage.fillPatientFormWithOverriddenField(field as InvalidPatientFormField, value);
  patientContext.addPatientFormPrefilled = true;
});

Then('a validation message should be shown', async ({ patientPage }) => {
  await expect(async () => {
    await patientPage.verifyAnyValidationMessageShown();
  }).toPass({ timeout: 8000 });
});

When('the admin fills the Add Patient form with a Date of Birth {int} days in the future', async ({ patientPage, patientContext }, days: number) => {
  await patientPage.fillPatientFormWithOutOfPolicyDate('dob', days);
  patientContext.addPatientFormPrefilled = true;
});

When('the admin fills the Add Patient form with a Start Date {int} days in the past', async ({ patientPage, patientContext }, days: number) => {
  await patientPage.fillPatientFormWithOutOfPolicyDate('startDate', -days);
  patientContext.addPatientFormPrefilled = true;
});

Then('the Add Patient form\'s {string} dropdown should offer options including {string}', async ({ patientPage }, dropdown: string, option: string) => {
  await expect(async () => {
    await patientPage.verifyDropdownOffersOption(dropdown, option);
  }).toPass({ timeout: 8000 });
});

const OPTIONAL_PATIENT_FORM_FIELDS: (keyof OptionalFieldToggles)[] = ['height', 'weight', 'language', 'insurance'];

When('the admin submits the Add Patient form with only {string} filled among the optional fields', async ({ patientPage, patientContext }, field: string) => {
  if (!OPTIONAL_PATIENT_FORM_FIELDS.includes(field as keyof OptionalFieldToggles)) {
    throw new Error(`Unknown optional Add Patient form field "${field}" — expected one of: ${OPTIONAL_PATIENT_FORM_FIELDS.join(', ')}`);
  }
  const toggles: OptionalFieldToggles = { height: false, weight: false, language: false, insurance: false };
  toggles[field as keyof OptionalFieldToggles] = true;
  patientContext.patient = await patientPage.fillPatientForm({}, toggles);
  await patientPage.submitPatientForm();
});

When('the admin submits the Add Patient form with no optional fields filled', async ({ patientPage, patientContext }) => {
  patientContext.patient = await patientPage.fillPatientForm({}, { height: false, weight: false, language: false, insurance: false });
  await patientPage.submitPatientForm();
});

// --- Patient_AddProgram ------------------------------------------------------
// CONFIRMED LIVE (probe, 2026-08-18, via integrated-browser-mcp against an existing patient):
// the Add Program dialog's "Choose Program" dropdown genuinely filters, not just cosmetically —
// a patient with only RPM active offered exactly "CCM, PCM, BHI", i.e. it hid BOTH RPM itself
// (already enrolled) AND RTM (its conflict partner), confirming PatientPage.PROGRAM_CONFLICTS'
// RPM<->RTM pair is real, not just the Testiny sheet's stated rule. The CCM<->PCM pair could NOT
// be independently re-confirmed the same way — every patient in this live environment currently
// has 0 enrollments in CCM/PCM/RTM (checked via the Programs filter), so there was no existing
// patient to observe, and creating one via ad hoc MCP scripting is exactly the "routine data
// creation" CLAUDE.md reserves for the real automation (fillProgramForm/submitProgramForm below,
// already confirmed reliable via the existing "patient with care plans" background). If the
// CCM/PCM Examples row below ever fails against a correct app, suspect that pair specifically
// before anything else in this file.

// Ephemeral handoff from "fills the Add Program form and advances to the checklist page" to its
// own scenario's later "should still show the previously entered Page 1 data" check — safe as a
// module-level `let` per CLAUDE.md (one worker runs one scenario's steps at a time, and this is
// always overwritten before being read within the same scenario).
let lastProgramFormData: ProgramData | undefined;

// Accepts a comma-separated list so this one step definition serves both the single-program
// Outline rows above (e.g. "RPM") and a multi-program combination (e.g. "RPM, CCM, BHI") per
// CLAUDE.md's guidance to reuse one {string}-based step rather than register a near-duplicate.
Given('there exists a patient enrolled in {string}', async ({ patientPage, patientContext }, programsCsv: string) => {
  await patientPage.clickAddPatientButton();
  const patient = await patientPage.fillPatientForm();
  await patientPage.submitPatientForm();
  patientContext.patient = patient;

  const programNames = programsCsv.split(',').map((name) => name.trim()) as ProgramName[];
  patient.activeProgram = programNames.map((programName) =>
    createUniqueProgram(`${patient.firstName} ${patient.lastname}`, { programName }),
  );

  for (const programData of patient.activeProgram) {
    await patientPage.clickRecordActionButton(patient);
    await patientPage.clickActionMenuItem('Add Program');
    await patientPage.fillProgramForm(programData);
    await patientPage.submitProgramForm();
  }
});

When('the admin opens the Add Program dropdown for that patient', async ({ patientPage, patientContext }) => {
  if (!patientContext.patient) {
    throw new Error('No patient was submitted in a previous step');
  }
  await patientPage.openAddProgramDialog(patientContext.patient);
});

Then('the {string} option should not be offered', async ({ patientPage }, option: string) => {
  const options = await patientPage.getAvailableProgramOptions();
  console.log(`[Verify] Add Program dropdown — Expected absent: "${option}" Actual options: "${options.join(', ')}"`);
  if (options.includes(option)) {
    throw new Error(`Expected "${option}" to be hidden from the Add Program dropdown, but it was offered: ${options.join(', ')}`);
  }
});

Then('the program dropdown should offer {string}', async ({ patientPage }, optionsCsv: string) => {
  const expected = optionsCsv.split(',').map((option) => option.trim());
  const actual = await patientPage.getAvailableProgramOptions();
  console.log(`[Verify] Add Program dropdown — Expected: "${expected.join(', ')}" Actual: "${actual.join(', ')}"`);
  const missing = expected.filter((option) => !actual.includes(option));
  if (missing.length > 0) {
    throw new Error(`Add Program dropdown is missing expected option(s): ${missing.join(', ')} — actual: ${actual.join(', ')}`);
  }
});

Then('the Add Program dropdown should offer no programs', async ({ patientPage }) => {
  const actual = await patientPage.getAvailableProgramOptions();
  console.log(`[Verify] Add Program dropdown — Expected: no options offered Actual: "${actual.join(', ')}"`);
  if (actual.length > 0) {
    throw new Error(`Expected the Add Program dropdown to offer no options, but it offered: ${actual.join(', ')}`);
  }
});

When('the admin opens the Add Program dialog for that patient and leaves the required fields empty', async ({ patientPage, patientContext }) => {
  if (!patientContext.patient) {
    throw new Error('No patient was submitted in a previous step');
  }
  await patientPage.openAddProgramDialog(patientContext.patient);
  await patientPage.touchAddProgramFormWithoutFilling();
});

When('the admin fills the Add Program form and advances to the checklist page', async ({ patientPage, patientContext }) => {
  if (!patientContext.patient) {
    throw new Error('No patient was submitted in a previous step');
  }
  await patientPage.openAddProgramDialog(patientContext.patient);
  // "there exists a patient with care plans" already enrolls this patient in its default program
  // (RPM) plus BHI — CCM is picked here so this new program never collides with either of those
  // (which would hide it from the dropdown, per the confirmed-live conflict/already-enrolled
  // filtering above) regardless of whether the CCM<->PCM conflict pair itself is real.
  const programData = createUniqueProgram(`${patientContext.patient.firstName} ${patientContext.patient.lastname}`, { programName: 'CCM' });
  await patientPage.fillProgramForm(programData);
  await patientPage.advanceProgramFormToChecklist();
  lastProgramFormData = programData;
});

When('the admin checks {int} checklist item\\(s)', async ({ patientPage }, count: number) => {
  await patientPage.checkChecklistItems(count);
});

Then('the {string} submit button should be disabled', async ({ patientPage }, _button: string) => {
  await expect(async () => {
    const enabled = await patientPage.isFinalAddProgramButtonEnabled();
    console.log(`[Verify] Add Program submit button — Expected: disabled Actual: ${enabled ? 'enabled' : 'disabled'}`);
    if (enabled) {
      throw new Error('Expected the Add Program submit button to be disabled, but it is enabled');
    }
  }).toPass({ timeout: 5000 });
});

Then('the {string} submit button should be enabled', async ({ patientPage }, _button: string) => {
  await expect(async () => {
    const enabled = await patientPage.isFinalAddProgramButtonEnabled();
    console.log(`[Verify] Add Program submit button — Expected: enabled Actual: ${enabled ? 'enabled' : 'disabled'}`);
    if (!enabled) {
      throw new Error('Expected the Add Program submit button to be enabled, but it is disabled');
    }
  }).toPass({ timeout: 5000 });
});

When('the admin clicks Back on the Add Program checklist page', async ({ patientPage }) => {
  await patientPage.clickChecklistBackButton();
});

Then('the Add Program form should still show the previously entered Page 1 data', async ({ patientPage }) => {
  if (!lastProgramFormData) {
    throw new Error('No Add Program form data was filled in a previous step');
  }
  await patientPage.verifyProgramPage1DataRetained(lastProgramFormData);
});

When('the admin adds a program to that patient', async ({ patientPage, patientContext }) => {
  if (!patientContext.patient) {
    throw new Error('No patient was submitted in a previous step');
  }
  const patient = patientContext.patient;
  const programData = createUniqueProgram(`${patient.firstName} ${patient.lastname}`);
  await patientPage.clickRecordActionButton(patient);
  await patientPage.clickActionMenuItem('Add Program');
  await patientPage.fillProgramForm(programData);
  await patientPage.submitProgramForm();
  patient.activeProgram.push(programData);
});

Then('a success toast confirming the program was added should be shown', async ({ patientPage }) => {
  // Exact text "Program added successfully" is confirmed live elsewhere in this repo
  // (steps/Monitoring_Admin.ts, same underlying Add Program wizard/toast) for the identical
  // action from a different entry point — not re-confirmed from the Patients-page 3-dot menu
  // specifically (submitting the wizard is a real write, out of scope for read-only MCP recon),
  // so this asserts the shared "success" wording rather than the literal string.
  const text = await patientPage.getLastToastText();
  console.log(`[Verify] Add Program success toast — Expected: a success confirmation Actual: "${text}"`);
  if (!/success/i.test(text)) {
    throw new Error(`Expected a success toast confirming the program was added, got: "${text}"`);
  }
});

When('the admin dismisses the toast', async ({ patientPage }) => {
  await patientPage.dismissLastToast();
});

Then('the toast should no longer be visible', async ({ patientPage }) => {
  await expect(async () => {
    const visible = await patientPage.isToastVisible();
    console.log(`[Verify] Toast dismissed — Expected: not visible Actual visible: ${visible}`);
    if (visible) {
      throw new Error('Expected the toast to no longer be visible after dismissing it');
    }
  }).toPass({ timeout: 5000 });
});

// CONFIRMED LIVE (probe, 2026-08-18): the Overview tab's patient-info card shows the literal text
// "Active Programs:" followed by the program name (e.g. "RPM") as its own text node — a separate
// "RPM / CCM / PCM / BHI" strip lower on the page is a program-view SELECTOR (always shows all
// program tabs regardless of enrollment, confirmed via the same probe), not an enrollment list,
// so this deliberately reads the first (DOM-order) match, which lands on the info card.
Then('the {string} program should be visible on the Overview tab', async ({ patientPage }, program: string) => {
  await patientPage.verifyProgramVisibleInOverview(program as ProgramName);
});

// --- Patient_ExportCSV -------------------------------------------------------

// Ephemeral handoff from "exports the patient list as CSV" to its own scenario's later
// column/row assertions — safe as a module-level `let` per CLAUDE.md (one worker runs one
// scenario's steps at a time, and this is always overwritten before being read within the same
// scenario). Same pattern as lastProgramFormData above.
let lastPatientCsvExport: CsvExport | undefined;

// Ephemeral handoff from "goes to the next patients page" to its own scenario's later "should be
// able to go back to the previous patients page" check — same safe module-level `let` pattern as
// lastProgramFormData/lastPatientCsvExport above.
let lastPaginationFirstRowId: string | null = null;

When('the admin exports the patient list as CSV', async ({ patientPage }) => {
  lastPatientCsvExport = await patientPage.exportCsvAndRead();
});

Then('the exported patient CSV should contain columns {string}', async ({ patientPage }, columns: string) => {
  if (!lastPatientCsvExport) {
    throw new Error('No CSV was exported in a previous step');
  }
  await patientPage.verifyCsvContainsColumns(lastPatientCsvExport.columns, columns);
});

Then('the exported patient CSV should contain that patient\'s Username and Clinic', async ({ patientPage, patientContext }) => {
  if (!lastPatientCsvExport) {
    throw new Error('No CSV was exported in a previous step');
  }
  if (!patientContext.patient) {
    throw new Error('No patient was submitted in a previous step');
  }
  await patientPage.verifyCsvContainsPatientUsernameAndClinic(lastPatientCsvExport.records, patientContext.patient);
});

// Shared by Patient_ExportCSV and Patient_SearchAndFilters (same step text, reused across
// keywords — see CLAUDE.md on Gherkin keyword matching being by text, not Given/When/Then).
// CONFIRMED LIVE (probe, 2026-08-18) for the "Associated Clinic" dimension specifically — see
// PatientPage's own generalized-Filters-section header comment for the full finding.
Given('the admin filters the patient table by {string} selecting {string}', async ({ patientPage }, field: string, value: string) => {
  const dimension = field as PatientFilterDimension;
  const resolvedValue = dimension === 'Associated Clinic' ? resolveClinicName(value) : value;
  await patientPage.applyFilter(dimension, resolvedValue);
});

Then('every row in the exported patient CSV should have Associated Clinic {string}', async ({ patientPage }, clinic: string) => {
  if (!lastPatientCsvExport) {
    throw new Error('No CSV was exported in a previous step');
  }
  await patientPage.verifyExportedRowsHaveAssociatedClinic(lastPatientCsvExport.records, resolveClinicName(clinic));
});

// --- Patient_NewBadge --------------------------------------------------------

Then('a {string} badge should be visible next to that patient\'s name', async ({ patientPage, patientContext }, badge: string) => {
  if (!patientContext.patient) {
    throw new Error('No patient was submitted in a previous step');
  }
  if (badge !== 'New') {
    throw new Error(`Unknown patient badge "${badge}" — only "New" is confirmed live on this grid`);
  }
  // The grid can still be mid-refetch right after creation/sort/refresh — retry like every other
  // post-mutation verification in this file.
  await expect(async () => {
    await patientPage.verifyNewBadgeVisible(patientContext.patient!);
  }).toPass({ timeout: 10000 });
});

When('the admin refreshes the Patients page', async ({ patientPage }) => {
  await patientPage.reloadPatientsPage();
});

// --- Patient_Pagination ------------------------------------------------------
// CONFIRMED LIVE (probe, 2026-08-19): the "Rows per page" control genuinely offers only
// "10"/"20"/"50"/"100" — there is NO "All" option on this grid (mirrors ClinicPage's own
// confirmed showAllRows(), which likewise maxes out at "100", never "All"). It's a MUI
// Autocomplete `<input role="combobox">`, so its current VALUE lives in `.inputValue()`, not
// `.textContent()` (fixed in PatientPage.getRowsPerPageValue() — the original read always
// returned ""). Confirmed the chosen value persists across a reload (20 stayed 20 after
// navigating away and back). Pagination itself is a MUI `Pagination` component with numbered
// page buttons plus prev/next arrows carrying `aria-label="Go to previous/next page"` — matches
// PatientPage's existing arePaginationControlsVisible()/isNextPageEnabled() checks.

// Package P3 - replaces the old "should include" step (passed even with a spurious extra option).
// One literal to split, compared EXACTLY and order-sensitively against
// utils/gridContracts.data.ts's STANDARD_ROWS_PER_PAGE, confirmed live 2026-09-05.
Then('the patients rows-per-page options should be exactly {string}', async ({ patientPage }, expectedCsv: string) => {
  const expected = expectedCsv.split(',').map((value) => value.trim()).filter(Boolean);
  await expect(async () => {
    await patientPage.verifyRowsPerPageOptionsExactly(expected);
  }).toPass({ timeout: 8000 });
});

Then('the default patients rows-per-page value should be {string}', async ({ patientPage }, value: string) => {
  const actual = await patientPage.getRowsPerPageValue();
  console.log(`[Verify] Default patients rows-per-page value — Expected: "${value}" Actual: "${actual}"`);
  if (actual !== value) {
    throw new Error(`Expected the default patients rows-per-page value to be "${value}", but found "${actual}"`);
  }
});

When('the admin sets patients rows-per-page to {string}', async ({ patientPage }, value: string) => {
  await patientPage.setRowsPerPage(value);
});

Then('the number of visible patient rows should not exceed {int}', async ({ patientPage }, max: number) => {
  // The grid virtualizes rows — only ~9-13 mount at once regardless of the rows-per-page setting
  // — so this can only ever verify the stated UPPER BOUND, never that rows-per-page is what
  // actually caused it. That's what the scenario itself asks for; a true "exactly N rows loaded"
  // check would need a non-virtualized read this grid doesn't offer.
  const count = await patientPage.getVisibleRowCount();
  console.log(`[Verify] Visible patient rows — Expected: <= ${max} Actual: ${count}`);
  if (count > max) {
    throw new Error(`Expected no more than ${max} visible patient rows, found ${count}`);
  }
});

Then('the patients pagination controls should not be visible', async ({ patientPage }) => {
  await expect(async () => {
    const visible = await patientPage.arePaginationControlsVisible();
    console.log(`[Verify] Patients pagination controls — Expected: not visible Actual visible: ${visible}`);
    if (visible) {
      throw new Error('Expected the patients pagination controls to be hidden');
    }
  }).toPass({ timeout: 8000 });
});

When('the admin goes to the next patients page', async ({ patientPage }) => {
  lastPaginationFirstRowId = await patientPage.getFirstVisibleRowId();
  await patientPage.goToNextPage();
});

Then('the admin should be able to go back to the previous patients page', async ({ patientPage }) => {
  const onNextPageRowId = await patientPage.getFirstVisibleRowId();
  await patientPage.goToPreviousPage();
  const afterBackRowId = await patientPage.getFirstVisibleRowId();
  console.log(`[Verify] Previous-page navigation — first row before Next: "${lastPaginationFirstRowId}", on next page: "${onNextPageRowId}", after Previous: "${afterBackRowId}"`);
  if (!lastPaginationFirstRowId || afterBackRowId !== lastPaginationFirstRowId) {
    throw new Error(`Expected Previous to return to the original first row "${lastPaginationFirstRowId}", but found "${afterBackRowId}"`);
  }
});

Then('the patients rows-per-page value should be {string}', async ({ patientPage }, value: string) => {
  const actual = await patientPage.getRowsPerPageValue();
  console.log(`[Verify] Patients rows-per-page value — Expected: "${value}" Actual: "${actual}"`);
  if (actual !== value) {
    throw new Error(`Expected the patients rows-per-page value to be "${value}", but found "${actual}"`);
  }
});

// ---------------------------------------------------------------------------
// Package P3, Shape B — "forward and back restores the same records", patients list.
// ---------------------------------------------------------------------------

Given('the admin has noted the record keys on page 1 of the patients list', async ({ patientPage, patientContext }) => {
  patientContext.pageKeys = { page1: await patientPage.getPageRecordKeys(), page2: [] };
});

When('the admin notes the record keys on page 2 of the patients list', async ({ patientPage, patientContext }) => {
  if (!patientContext.pageKeys) throw new Error('Page 1 record keys were not captured in a previous step');
  patientContext.pageKeys.page2 = await patientPage.getPageRecordKeys();
});

When('the admin goes back to the previous patients page', async ({ patientPage }) => {
  await patientPage.goToPreviousPage();
});

Then('page 1\'s patients record keys should be shown again', async ({ patientPage, patientContext }) => {
  if (!patientContext.pageKeys) throw new Error('Page 1 record keys were not captured in a previous step');
  const after = await patientPage.getPageRecordKeys();
  patientPage.verifyPageRestored(patientContext.pageKeys.page1, after);
});

Then('page 2\'s patients record keys should have differed from page 1\'s', async ({ patientPage, patientContext }) => {
  if (!patientContext.pageKeys) throw new Error('Page 1/2 record keys were not captured in previous steps');
  patientPage.verifyPagesDiffered(patientContext.pageKeys.page1, patientContext.pageKeys.page2);
});

// --- Patient_ProgramTooltip --------------------------------------------------
// CORRECTION (probe, 2026-08-19): a real hover on an enrolled program chip never produced a
// tooltip (8s of retrying against a trusted CDP hover found nothing) — the real tooltip lives on
// the "Enrolled Programs" column header's own info icon instead (see
// PatientPage.hoverEnrolledProgramsColumnHeaderInfo()'s header comment for the confirmed text).
// Patient_ProgramTooltip.feature was corrected to hover that control.

When('the admin hovers over the Enrolled Programs column header\'s info icon', async ({ patientPage }) => {
  // A single scroll-and-hover attempt can still land before the DataGrid finishes computing this
  // far-right column's layout on the plain, unfiltered ~1700-patient grid (confirmed live: even an
  // internal incremental-scroll loop inside ONE evaluate() call sometimes isn't enough) — retrying
  // the whole thing gives the grid more real elapsed time between attempts to finish settling.
  await expect(async () => {
    await patientPage.hoverEnrolledProgramsColumnHeaderInfo();
  }).toPass({ timeout: 20000 });
});

// Shared by Patient_ProgramTooltip (hovering the Enrolled Programs header's info icon) and
// Patient_ViewDetails (hovering a disabled "View Details" action-menu item) — both are MUI
// `[role="tooltip"]` popups.
Then('a program tooltip should be visible', async ({ patientPage }) => {
  await expect(async () => {
    const visible = await patientPage.isProgramTooltipVisible();
    console.log(`[Verify] Program tooltip — Expected: visible Actual: ${visible}`);
    if (!visible) {
      throw new Error('Expected a program tooltip to be visible');
    }
  }).toPass({ timeout: 8000 });
});

When('the admin moves the cursor away from the info icon', async ({ patientPage }) => {
  await patientPage.moveMouseAwayFromGrid();
});

Then('a program tooltip should not be visible', async ({ patientPage }) => {
  await expect(async () => {
    const visible = await patientPage.isProgramTooltipVisible();
    console.log(`[Verify] Program tooltip — Expected: not visible Actual: ${visible}`);
    if (visible) {
      throw new Error('Expected the program tooltip to no longer be visible');
    }
  }).toPass({ timeout: 8000 });
});

// --- Patient_SearchAndFilters -------------------------------------------------

Then('only that patient should be shown in the table', async ({ patientPage, patientContext }) => {
  if (!patientContext.patient) {
    throw new Error('No patient was submitted in a previous step');
  }
  await expect(async () => {
    await patientPage.verifyOnlyPatientVisibleAfterSearch(patientContext.patient!);
  }).toPass({ timeout: 10000 });
});

// "Associated Clinic"/"the reference clinic" resolves the same literal-phrase convention the
// Export CSV steps above already use; "Programs" dispatches to the confirmed-live
// verifyProgramFilterApplied() (CONFIRMED LIVE, probe 2026-08-19: the Programs filter tab lists
// RPM/CCM/PCM/BHI/RTM/Unassigned).
Then('the patient table should only show rows matching {string} {string}', async ({ patientPage }, field: string, value: string) => {
  const dimension = field as PatientFilterDimension;
  await expect(async () => {
    if (dimension === 'Associated Clinic') {
      await patientPage.verifyClinicFilterApplied(resolveClinicName(value));
    } else if (dimension === 'Programs') {
      await patientPage.verifyProgramFilterApplied(value as ProgramName);
    } else {
      throw new Error(`Unknown patient filter dimension "${field}" for a rows-matching check`);
    }
  }).toPass({ timeout: 10000 });
});

// ---------------------------------------------------------------------------
// Multi-value Programs filter
//
// The filter is a UNION, measured on live totals 2026-09-05 (3766 patients unfiltered, RPM alone
// 2772, CCM alone 222, RPM+CCM together 2888 - above max of the two and exactly their sum less the
// 106 carrying both). So the assertion is "each row carries one OF them", and the widening check
// below reads the footer total rather than counting rows, because a page only ever shows ten.
// ---------------------------------------------------------------------------

/** Banked by the two-value filter step and read by the widening check in the same scenario. */
let programFilterBaselineTotal: number | null = null;

When('the admin filters patients by the Program {string}', async ({ patientPage }, program: string) => {
  await patientPage.applyFilterValues('Programs', [program]);
  // Banked HERE rather than in a Then of its own: the one-cycle rule puts a single Then block at
  // the end of a scenario, so any state a later step needs has to be captured by an action step.
  programFilterBaselineTotal = await patientPage.getTotalPatientCount();
  console.log(`[Patient] Total with "${program}" applied: ${programFilterBaselineTotal}`);
});

When('the admin filters patients by the Programs {string} and {string}', async ({ patientPage }, first: string, second: string) => {
  await patientPage.applyFilterValues('Programs', [first, second]);
  programFilterBaselineTotal = await patientPage.getTotalPatientCount();
  console.log(`[Patient] Total with "${first}" + "${second}" applied: ${programFilterBaselineTotal}`);
});

When('the admin adds {string} to the Programs filter', async ({ patientPage }, value: string) => {
  await patientPage.addFilterValue('Programs', value);
});

Then('every listed patient should carry {string} or {string}', async ({ patientPage }, first: string, second: string) => {
  await expect(async () => {
    await patientPage.verifyProgramFilterAnyOf([first, second]);
  }).toPass({ timeout: 15000 });
});

Then('the total patient count should be at least the count before the last program was added', async ({ patientPage }) => {
  if (programFilterBaselineTotal === null) {
    throw new Error('No baseline patient total was banked by an earlier Programs filter step');
  }
  await expect(async () => {
    const total = await patientPage.getTotalPatientCount();
    console.log(`[Verify] Total patients after widening the Programs filter - Expected: at least "${programFilterBaselineTotal}" Actual: "${total}"`);
    if (total === null) {
      throw new Error('The total patient count could not be read after widening the Programs filter');
    }
    // "At least", never "exactly": this suite runs fullyParallel against a shared live app, so a
    // sibling scenario creating a patient between the two reads would break an equality check
    // that is really asking "did the set get no smaller".
    if (total < programFilterBaselineTotal!) {
      throw new Error(
        `Adding a third program NARROWED the result set: ${programFilterBaselineTotal} before, ${total} after - a union filter can only widen`
      );
    }
  }).toPass({ timeout: 15000 });
});

Then('the patient table should only show patients with no enrolled program', async ({ patientPage }) => {
  await expect(async () => {
    await patientPage.verifyUnassignedProgramsFilterApplied();
  }).toPass({ timeout: 10000 });
});

When('the admin opens the {string} filter tab', async ({ patientPage }, tab: string) => {
  // CONFIRMED LIVE (probe, 2026-08-19): reopening the popover right after a PRIOR filter was just
  // applied (Patient_Tags.feature's own Given applies Associated Clinic immediately before this
  // step runs) can catch the panel mid-close/mid-reopen — "element is not stable"/"element was
  // detached from the DOM" on the tab click — because the grid's own post-filter refetch is still
  // settling. Retrying the whole open-tab action gives it a moment to finish.
  await expect(async () => {
    await patientPage.selectFilterDimension(tab as PatientFilterDimension);
  }).toPass({ timeout: 15000 });
});

When('the admin selects {string} in the filter tab', async ({ patientPage }, option: string) => {
  if (option === 'Select All') {
    await patientPage.checkSelectAllFilterOption();
  } else {
    await patientPage.checkFilterOption(option);
  }
});

Then('every option in the {string} filter tab should be selected', async ({ patientPage }, tab: string) => {
  await expect(async () => {
    await patientPage.verifyAllFilterOptionsSelected(tab);
  }).toPass({ timeout: 8000 });
});

When('the admin navigates away and back to the Patients page', async ({ patientPage, navDrawer }) => {
  await navDrawer.gotoMonitoringPage();
  await navDrawer.gotoPatientsPage();
});

// --- Patient_Table --------------------------------------------------------------

Then('the patients grid should show columns including {string}', async ({ patientPage }, columns: string) => {
  // The grid is still finishing its own load right after the Background's login+navigate — a
  // one-shot scroll-and-collect sweep can catch it mid-mount (confirmed live: a real failure's own
  // DOM snapshot showed columns the sweep's result had missed moments earlier).
  await expect(async () => {
    await patientPage.verifyColumnsIncluded(columns);
  }).toPass({ timeout: 15000 });
});

Then('the total patient count should be displayed', async ({ patientPage }) => {
  await patientPage.verifyTotalPatientCountDisplayed();
});

Then('each enrolled program chip should render with its own distinct color', async ({ patientPage, patientContext }) => {
  if (!patientContext.patient) {
    throw new Error('No patient was submitted in a previous step');
  }
  // Same post-mutation refetch race as every other freshly-created-patient grid read in this
  // file — the just-added programs may not have landed in the grid's search result yet.
  await expect(async () => {
    await patientPage.verifyEnrolledProgramChipsDistinctColors(patientContext.patient!);
  }).toPass({ timeout: 10000 });
});

// CORRECTION (probe, 2026-08-19): the Testiny sheet's expected option list includes "Start
// Monitoring", but the row action menu on this build offers EXACTLY "View Details, Add Program,
// Deactivate Program" for both a patient with active programs and one with zero programs (checked
// both live) — "Start Monitoring" doesn't exist as a menu item at all. verifyActionMenuOffers()
// only asserts the expected options are a SUBSET of the actual menu, so the caller (feature file)
// is corrected to the three real options rather than asserting one that can never appear.
Then('the patient row action menu should offer {string}', async ({ patientPage, patientContext }, options: string) => {
  if (!patientContext.patient) {
    throw new Error('No patient was submitted in a previous step');
  }
  const expected = options.split(',').map((option) => option.trim());
  await patientPage.verifyActionMenuOffers(patientContext.patient, expected);
});

When('the admin opens the Deactivate Program dialog for that patient', async ({ patientPage, patientContext }) => {
  if (!patientContext.patient) {
    throw new Error('No patient was submitted in a previous step');
  }
  await patientPage.openDeactivateProgramDialog(patientContext.patient);
});

Then('the Deactivate Program submit button should be disabled', async ({ patientPage }) => {
  await expect(async () => {
    const enabled = await patientPage.isDeactivateProgramSubmitEnabled();
    console.log(`[Verify] Deactivate Program submit button — Expected: disabled Actual: ${enabled ? 'enabled' : 'disabled'}`);
    if (enabled) {
      throw new Error('Expected the Deactivate Program submit button to be disabled');
    }
  }).toPass({ timeout: 5000 });
});

When('the admin selects a program and reason in the Deactivate Program dialog', async ({ patientPage, patientContext }) => {
  if (!patientContext.patient) {
    throw new Error('No patient was submitted in a previous step');
  }
  const [program] = patientContext.patient.activeProgram;
  if (!program) {
    throw new Error('The current patient has no active program to select in the Deactivate Program dialog');
  }
  await patientPage.selectProgramInDeactivateDialog(program.programName);
  await patientPage.selectReasonInDeactivateDialog('Duplicate Account');
});

Then('the Deactivate Program submit button should be enabled', async ({ patientPage }) => {
  await expect(async () => {
    const enabled = await patientPage.isDeactivateProgramSubmitEnabled();
    console.log(`[Verify] Deactivate Program submit button — Expected: enabled Actual: ${enabled ? 'enabled' : 'disabled'}`);
    if (!enabled) {
      throw new Error('Expected the Deactivate Program submit button to be enabled');
    }
  }).toPass({ timeout: 5000 });
});

// --- Patient_Tags -----------------------------------------------------------

// Patient Tags are created from a clinic's own "Patient Tags" detail tab (steps/Clinic.ts already
// confirms this whole flow live), not from the Patients page — so this detours through Clinics on
// a fresh, isolated clinic (matching Clinic.ts's own createReusableClinic() convention, rather than
// touching the shared REFERENCE_CLINIC_NAME other scenarios depend on), creates one tag there, then
// returns to the Patients page where the rest of this scenario runs.
//
// CONFIRMED LIVE (probe, 2026-08-19): the Patient Tags filter tab is CLINIC-SCOPED, not global —
// with no Associated Clinic filter applied it shows the literal message "Please apply an
// 'Associated Clinic' filter first." and lists nothing at all, even for a tag that genuinely
// exists. So "available to filter by" requires pre-applying the Associated Clinic filter to the
// SAME clinic the tag was just created on — done here so the scenario's own later "opens the
// Patient Tags filter tab" step finds it already satisfied (applyFilter() closes the popover on
// success, but the clinic filter itself stays active until "Clear All", matching the
// "filters remain active after navigating away and back" behavior this file already relies on).
Given('the admin has a clinic patient tag available', async ({ clinicPage, navDrawer, patientPage, patientContext }) => {
  await navDrawer.gotoClinicsPage();
  const clinic = await clinicPage.createClinicThroughWizard();
  await clinicPage.openDetailsFor(clinic.name);
  await clinicPage.openDetailTab('Patient Tags');

  const unique = randomUUID();
  const name = `QA Tag ${unique.slice(0, 8)}`;
  const description = `Automated patient tag ${unique}`;
  await clinicPage.openAddPatientTag();
  await clinicPage.fillPatientTag({ name, description });
  await clinicPage.savePatientTag();
  patientContext.lastPatientTag = { name, description };

  await navDrawer.gotoPatientsPage();
  await patientPage.applyFilter('Associated Clinic', clinic.name);
  // CONFIRMED LIVE (probe, 2026-08-19): under real parallel load (PARALLEL=3+), the popover can
  // still be mid-close/mid-reopen when the very next step reopens it — the retry wrapper on the
  // "opens filter tab" step already absorbs that once, but this scenario reopens the SAME popover
  // a second time inside verifyPatientTagListedInFilter(), and under load a single 10s retry
  // budget isn't always enough to outlast the instability. A short settle wait right after
  // applyFilter() here (never needed in an isolated single-worker run, only under real
  // concurrency) reduces how often the very next popover interaction lands mid-transition.
  await patientPage.waitForFiltersPopoverToSettle();
});

Then('the {string} filter tab should list that tag', async ({ patientPage, patientContext }, tab: string) => {
  if (!patientContext.lastPatientTag) {
    throw new Error('No patient tag was made available in a previous step');
  }
  if (tab !== 'Patient Tags') {
    throw new Error(`Unknown filter tab "${tab}" for a tag-listing check`);
  }
  await expect(async () => {
    await patientPage.verifyPatientTagListedInFilter(patientContext.lastPatientTag!.name);
  }).toPass({ timeout: 20000 });
});

// --- Patient_ViewDetails ------------------------------------------------------
// CONFIRMED LIVE (probe, 2026-08-19): "View Details" carries `aria-disabled="true"` plus a
// `Mui-disabled` class for a patient with zero enrolled/past programs, and neither for a patient
// with at least one — matching PatientPage's own best-guess isViewDetailsEnabled() exactly. Only
// "View Details" is exercised by this feature's scenarios (the other row-action items don't have
// a disabled state to check), so that's the only option name these steps handle.

function requireViewDetails(option: string): void {
  if (option !== 'View Details') {
    throw new Error(`Unknown patient action-menu option "${option}" — only "View Details" is confirmed to have a disabled state`);
  }
}

Then('the {string} option should be visible in that patient\'s action menu', async ({ patientPage, patientContext }, option: string) => {
  requireViewDetails(option);
  if (!patientContext.patient) {
    throw new Error('No patient was submitted in a previous step');
  }
  const visible = await patientPage.isViewDetailsVisible(patientContext.patient);
  console.log(`[Verify] "${option}" action-menu option — Expected: visible Actual: ${visible}`);
  if (!visible) {
    throw new Error(`Expected "${option}" to be visible in the patient's action menu`);
  }
});

// A patient created via just the Add Patient form (no Add Program step) has zero real enrolled
// programs in the app, even though fillPatientForm()'s returned PatientData carries one default
// ProgramData entry for bookkeeping (createUniquePatient() always seeds patient.activeProgram —
// see utils/createUniquePatient.ts) — that entry was never actually submitted through the Add
// Program wizard, so it's cleared here to keep the in-memory patient in sync with the real app
// state, mirroring how deactivateProgram() elsewhere in this file keeps activeProgram/
// inactiveProgram truthful after a real mutation.
Given('there exists a patient with no enrolled program', async ({ patientPage, patientContext }) => {
  await patientPage.clickAddPatientButton();
  const patient = await patientPage.fillPatientForm();
  await patientPage.submitPatientForm();
  patient.activeProgram = [];
  patientContext.patient = patient;
});

Then('the {string} option should be enabled in that patient\'s action menu', async ({ patientPage, patientContext }, option: string) => {
  requireViewDetails(option);
  if (!patientContext.patient) {
    throw new Error('No patient was submitted in a previous step');
  }
  await expect(async () => {
    const enabled = await patientPage.isViewDetailsEnabled(patientContext.patient!);
    console.log(`[Verify] "${option}" action-menu option — Expected: enabled Actual: ${enabled ? 'enabled' : 'disabled'}`);
    if (!enabled) {
      throw new Error(`Expected "${option}" to be enabled in the patient's action menu`);
    }
  }).toPass({ timeout: 8000 });
});

Then('the {string} option should be disabled in that patient\'s action menu', async ({ patientPage, patientContext }, option: string) => {
  requireViewDetails(option);
  if (!patientContext.patient) {
    throw new Error('No patient was submitted in a previous step');
  }
  await expect(async () => {
    const enabled = await patientPage.isViewDetailsEnabled(patientContext.patient!);
    console.log(`[Verify] "${option}" action-menu option — Expected: disabled Actual: ${enabled ? 'enabled' : 'disabled'}`);
    if (enabled) {
      throw new Error(`Expected "${option}" to be disabled in the patient's action menu`);
    }
  }).toPass({ timeout: 8000 });
});

When('the admin clicks the {string} option in that patient\'s action menu', async ({ patientPage, patientContext }, option: string) => {
  requireViewDetails(option);
  if (!patientContext.patient) {
    throw new Error('No patient was submitted in a previous step');
  }
  await patientPage.clickViewDetailsIfEnabled(patientContext.patient);
});

Then('the admin should still be on the Patients page', async ({ patientPage }) => {
  await patientPage.verifyOnPatientsPage();
});

When('the admin navigates back using the browser\'s back button', async ({ page }) => {
  await page.goBack();
});

Then('the admin should be on the Patients page', async ({ patientPage }) => {
  await expect(async () => {
    await patientPage.verifyOnPatientsPage();
  }).toPass({ timeout: 8000 });
});