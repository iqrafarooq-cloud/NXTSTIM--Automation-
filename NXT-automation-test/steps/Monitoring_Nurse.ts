import { expect, type Page } from '@playwright/test';
import { randomUUID } from 'crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createBdd } from 'playwright-bdd';
import { test } from '../fixtures/merge';
import { createUniqueProgram, writePatientData } from '../utils/createUniquePatient';
import { getHighestTierTimerCode } from '../utils/careCodeRules';
import { PatientPage, PatientData, ProgramName } from '../pages/PatientPage';
import type { MonitoringPage } from '../pages/MonitoringPage';
import type { NavDrawer } from '../pages/NavDrawer';
import type { PatientContext } from '../fixtures/PatientFixture';

const { Given, When, Then } = createBdd(test);

// Poll ceiling for a code's status flipping to Completed after the duration is
// logged. Short because the time is injected via the communication duration,
// not waited out in real minutes.
const CODE_COMPLETION_TIMEOUT = 60_000;

const KNOWN_PROGRAMS: ProgramName[] = ['RPM', 'RTM', 'CCM', 'PCM', 'BHI'];

// Parses a program list out of a step's free text, e.g. "RPM, PCM, BHI".
function parsePrograms(csv: string): ProgramName[] {
  const programs = csv
    .replace(/\.$/, '')
    .split(/[,]|\band\b/i)
    .map((token) => token.trim().toUpperCase())
    .filter(Boolean);

  const unknown = programs.filter((p) => !KNOWN_PROGRAMS.includes(p as ProgramName));
  if (unknown.length > 0) {
    throw new Error(`Unknown program(s) in step: ${unknown.join(', ')}. Known: ${KNOWN_PROGRAMS.join(', ')}`);
  }
  return programs as ProgramName[];
}

function requirePatient(patientContext: PatientContext): PatientData {
  if (!patientContext.patient) {
    throw new Error('No patient was created in a previous step');
  }
  return patientContext.patient;
}

Given('the Nurse is logged in and navigated to the Monitoring Page', async ({ nursePage, nurseNavDrawer, nurseMonitoringPage }) => {
  // Keep the page "active" so the app's inactivity "Monitoring Paused" modal
  // never appears. Installed via addInitScript, so it MUST be set up before the
  // first navigation.
  await nurseMonitoringPage.installActivityKeepAlive();
  // The nurse context is already authenticated via its saved session (applied
  // before the first navigation), so just land in the app and open Monitoring.
  await nursePage.goto('/');
  await nurseNavDrawer.gotoMonitoringPage();
  // Backstop in case a modal ever slips past the keep-alive.
  await nurseMonitoringPage.installMonitoringPauseHandler();
});

// One step serves both rows of the Outline — the only difference is the program list, captured
// here and driven off the committed care-code rules downstream. Runs in the ADMIN context
// (a separate browser context from the nurse) and hands the patient off via patientData.json.
//
// {string} rather than the previous raw regex: the feature file quotes the Outline placeholder,
// so a single Cucumber-Expression step serves both the Outline and any literal use of the same
// phrase, which is what CLAUDE.md asks for when we control the wording on both sides.
When('the admin adds a patient with {string}', async ({ adminPage, adminNavDrawer, adminPatientPage, patientContext }, programsCsv: string) => {
  await addPatientWithPrograms(adminPage, adminNavDrawer, adminPatientPage, patientContext, programsCsv);
});

When('the admin adds {int} patients with {string}', async ({ adminPage, adminNavDrawer, adminPatientPage, patientContext }, count: number, programsCsv: string) => {
  const patients = [];
  for (let i = 0; i < count; i++) {
    patients.push(await addPatientWithPrograms(adminPage, adminNavDrawer, adminPatientPage, patientContext, programsCsv));
  }
  patientContext.seededPatients = patients;
});

async function addPatientWithPrograms(
  adminPage: Page,
  adminNavDrawer: NavDrawer,
  adminPatientPage: PatientPage,
  patientContext: PatientContext,
  programsCsv: string
): Promise<PatientData> {
  const programs = parsePrograms(programsCsv);

  await adminPage.goto('/');
  await adminNavDrawer.gotoPatientsPage();
  await adminPatientPage.clickAddPatientButton();
  const patient = await adminPatientPage.fillPatientForm();
  await adminPatientPage.submitPatientForm();

  // Replace the fixture's default single program with exactly the requested
  // set, tied to this patient's generated name, then enrol each.
  patient.activeProgram = programs.map((programName) =>
    createUniqueProgram(`${patient.firstName} ${patient.lastname}`, { programName })
  );
  await adminPatientPage.addMultipleProgramsToPatient(patient, patient.activeProgram);

  // patientContext is what this scenario's own nurse steps read (see the note there on why the
  // JSON file is unsafe for that under fullyParallel). writePatientData is kept because OTHER
  // feature files' steps still pick a patient up from that file.
  writePatientData(patient);
  patientContext.patient = patient;
  patientContext.monitoredPrograms = programs;
  return patient;
}

When("the nurse monitors each enrolled program's care codes", async ({ nurseMonitoringPage, patientContext }) => {
  // Takes the patient and the program list from the scenario-scoped fixture, NOT from
  // testData/patientData.json.
  //
  // WHY, and this is a correctness fix rather than a tidy-up: that file is a single global path
  // (utils/createUniquePatient.ts OUTPUT_PATH), and `PatientPage.fillPatientForm()` itself calls
  // saveUniquePatient() -> writePatientData(), so EVERY patient creation anywhere in the suite
  // overwrites it. The suite is fullyParallel, so a sibling scenario creating a patient between
  // the admin step's write and a readSavedPatient() here would hand the nurse a DIFFERENT
  // patient — and the scenario would go on to report every care code as passing for that other
  // patient, never touching the one this Examples row set up. A wrong-patient pass is invisible.
  //
  // CLAUDE.md's note that this handoff needs a file is about the two BROWSER contexts, which
  // genuinely share no memory. The step bodies do not: admin and nurse steps of one scenario run
  // sequentially in the same Node worker, and `patientContext` is a per-test fixture, so it is
  // both a correct and a collision-proof channel.
  const patient = requirePatient(patientContext);
  // Set by the admin step from the Outline's <programs>. selectCarePlan() below fails loudly if
  // the app does not actually offer a program's toggle, so driving this list is itself the check
  // that the patient really was enrolled in what the Examples row asked for.
  const programs = patientContext.monitoredPrograms ?? patient.activeProgram.map((p) => p.programName);
  if (programs.length === 0) {
    throw new Error('No programs to monitor — the admin step did not record any on patientContext');
  }

  // Already on the Monitoring page (Background) — searching re-queries the grid,
  // so the just-created patient shows up despite the page loading earlier.
  const startedAt = Date.now();
  await nurseMonitoringPage.openPatientMonitoringDetail(patient);

  // Each program's timer only accrues while THAT program's toggle is selected (measured: one
  // patient showed RPM at 02:29 while BHI showed 00:05 at the same moment), so the programs are
  // necessarily driven one at a time rather than concurrently.
  const plans = [];
  for (const program of programs) {
    plans.push(await nurseMonitoringPage.monitorCarePlan(program));
  }
  patientContext.monitoringPlans = plans;
  patientContext.monitoringWindow = { startedAt, endedAt: Date.now() };
});

Then('the care codes should be completed on the Care Plans tab of the patient details', async ({ nurseMonitoringPage, patientContext }) => {
  const plans = patientContext.monitoringPlans ?? [];
  if (plans.length === 0) {
    throw new Error('No monitoring plans were produced in a previous step');
  }

  // The Care Plans tab is the primary source — there is no "Care Codes" tab (confirmed live:
  // the ten tabs are Overview, Patient Profile, Care Plans, Sessions History, Forms,
  // Communications, Past Programs, Login History, File Vault, Patient Tags).
  //
  // toPass wraps the whole banked verification so the app's async refetch has time to land,
  // while verifyAllCareCodes still reports EVERY program's codes on the final attempt rather
  // than stopping at the first mismatch.
  await expect(async () => {
    await nurseMonitoringPage.verifyAllCareCodes(plans);
  }).toPass({ timeout: CODE_COMPLETION_TIMEOUT });
});

// The grid is the second source, and a deliberately weaker one than the Care Plans tab: it holds
// no CPT codes at all, and its Code Status column is a patient-level Completed/Pending chip that
// stays "Pending" while ANY code is outstanding — which for an RPM/RTM patient is always, since
// 99453/99454 need 2 and 16 distinct calendar days. So this asserts the monitored patient is
// findable here and logs the grid's own progress cells; it cannot assert per-code completion.
Then('the monitored patient should be listed in the monitoring table', async ({ nurseMonitoringPage, nurseNavDrawer, patientContext }) => {
  const patient = requirePatient(patientContext);
  await nurseNavDrawer.gotoMonitoringPage();
  await nurseMonitoringPage.verifyPatientVisibleInMonitoringGrid(patient);
});

// Drives every enrolled program to its HIGHEST tier, not the cheapest open-ended target — the
// point being that every code should end up Completed, which then lets the grid's patient-level
// Code Status chip (see verifyPatientCodeStatusCompletedInGrid) be asserted as "Completed" rather
// than just "present". getHighestTierTimerCode() refuses RPM/RTM outright: their days-based codes
// (99453/99445/99454, 98975/98985/98977) need 2/16 distinct calendar days and can never complete
// same-day, so this step — and the feature scenario that uses it — is only ever run against
// programs that don't have one (PCM, CCM, BHI).
When("the nurse fully monitors each enrolled program's care codes", async ({ nurseMonitoringPage, patientContext }) => {
  const patient = requirePatient(patientContext);
  const programs = patientContext.monitoredPrograms ?? patient.activeProgram.map((p) => p.programName);
  if (programs.length === 0) {
    throw new Error('No programs to monitor — the admin step did not record any on patientContext');
  }

  await nurseMonitoringPage.openPatientMonitoringDetail(patient);

  const plans = [];
  for (const program of programs) {
    const topTier = getHighestTierTimerCode(program);
    plans.push(await nurseMonitoringPage.monitorCarePlan(program, { code: topTier.code, instance: topTier.instance }));
  }
  patientContext.monitoringPlans = plans;
});

Then("the monitoring table should show the patient's code status as completed", async ({ nurseMonitoringPage, nurseNavDrawer, patientContext }) => {
  const patient = requirePatient(patientContext);
  await nurseNavDrawer.gotoMonitoringPage();
  await nurseMonitoringPage.verifyPatientCodeStatusCompletedInGrid(patient);
});

// -----------------------------------------------------------------------------
// Remaining scenarios — stubs only, not yet implemented. Left for a later pass
// (per plan: finish the other feature files first, then come back to these).
//
// NOTE: the Background above runs entirely in the NURSE context
// (nursePage/nurseNavDrawer/nurseMonitoringPage). These stubs use those same
// nurse-scoped fixtures rather than the default `page`/`monitoringPage`, which
// belong to an unrelated, never-navigated browser context and would be blank.
// The `Given('there exists a patient with care plans', ...)` step used by
// several of these (defined in steps/Patient_lifecycle(Admin).ts) still runs in
// the DEFAULT context, not admin/nurse — that mismatch will need reconciling
// (e.g. rewrite it in the admin context + writePatientData(), the same handoff
// pattern the two care-code scenarios above already use) before these can pass.
// -----------------------------------------------------------------------------

// Package P4 (every sorting option, both directions) - the generic "Monitoring Filters/Sort are
// working" scenarios that used to live here (one fixed Programs=RPM filter; one "sort by whatever
// the first option is") were removed from Monitoring_Nurse.feature: both are a strict subset of
// Monitoring_SearchFilterSort_Admin.feature's per-category filter Outline and per-option (all 8,
// both directions) sort Outline. Their step defs (filterMonitoringBy/verifyMonitoringFilterApplied/
// sortMonitoringByFirstOption/verifyMonitoringSortedBy wrappers) were dead code after the removal -
// nothing else in this file referenced them - and were deleted with it; the underlying
// MonitoringPage methods stay, since Monitoring_Admin.ts still calls them for the Admin-role
// Outline.

Then('the nurse should view the patient detail from the monitoring Page', async ({ nurseMonitoringPage, nursePage, patientContext }) => {
  const patient = requirePatient(patientContext);
  await nurseMonitoringPage.openPatientMonitoringDetail(patient);

  // The detail view opened from Monitoring is the same shared patient-detail
  // component the Admin's Patients page opens, so reuse its verification
  // logic directly against the nurse's own page rather than re-implementing it.
  const nursePatientDetailPage = new PatientPage(nursePage);
  await nursePatientDetailPage.verifyPatientDetails(patient);
});

When('the nurse view the patient details', async ({ nurseMonitoringPage, patientContext }) => {
  const patient = requirePatient(patientContext);
  await nurseMonitoringPage.openPatientMonitoringDetail(patient);
});

// The Report button and its "Download Report" modal are described in full on
// MonitoringPage.downloadPatientDataReport(), which now drives all four of the modal's required
// fields. Two things that first live run settled, and both retract what this comment used to say:
//   - the button's absence was NOT a permission question. The Nurse account provably holds
//     DOWNLOAD_PATIENT_DATA_REPORT (`GET /api/users/me/permissions`); the header renders its
//     button row twice, mobile copy first and `display:none` at this suite's viewport, so a
//     `.first()` was waiting forever on a hidden element.
//   - the Report Category options really are fetched per (date range, patient), so a patient with
//     no data in the range is offered none and the form can never validate. That now fails saying
//     exactly that, rather than reading as a missing control.
Then('the nurse should be able to download reports', async ({ nurseMonitoringPage }) => {
  await nurseMonitoringPage.downloadPatientDataReport();
});

// Shared by both "the nurse adds a note" and the edit/delete scenarios' setup
// step below — unique per call so it can't false-pass against a note left by
// an earlier run.
async function addUniqueNote(nurseMonitoringPage: MonitoringPage, patientContext: PatientContext): Promise<void> {
  const patient = requirePatient(patientContext);
  await nurseMonitoringPage.openPatientMonitoringDetail(patient);

  const unique = randomUUID();
  const title = `Test Note ${unique.slice(0, 8)}`;
  const note = `Automated note content ${unique}`;
  await nurseMonitoringPage.addNote(title, note);
  patientContext.lastNote = { title, note };
}

When('the nurse adds a note', async ({ nurseMonitoringPage, patientContext }) => {
  await addUniqueNote(nurseMonitoringPage, patientContext);
});

Then('the note should be visible in the patient record', async ({ nurseMonitoringPage, patientContext }) => {
  if (!patientContext.lastNote) {
    throw new Error('No note was added in a previous step');
  }
  const { title, note } = patientContext.lastNote;
  await nurseMonitoringPage.verifyNoteVisible(title, note);
});

When('the nurse has previously added a note to the patient', async ({ nurseMonitoringPage, patientContext }) => {
  await addUniqueNote(nurseMonitoringPage, patientContext);
});

When('the nurse edits the note with updated details', async ({ nurseMonitoringPage, patientContext }) => {
  if (!patientContext.lastNote) {
    throw new Error('No note was added in a previous step');
  }
  const { title: currentTitle } = patientContext.lastNote;

  const unique = randomUUID();
  const newTitle = `Edited Note ${unique.slice(0, 8)}`;
  const newNote = `Edited note content ${unique}`;
  await nurseMonitoringPage.editNote(currentTitle, newTitle, newNote);
  patientContext.lastNote = { title: newTitle, note: newNote };
});

Then('the updated note should be visible in the patient record', async ({ nurseMonitoringPage, patientContext }) => {
  if (!patientContext.lastNote) {
    throw new Error('No note was added in a previous step');
  }
  const { title, note } = patientContext.lastNote;
  await nurseMonitoringPage.verifyNoteVisible(title, note);
});

When('the nurse deletes the note', async ({ nurseMonitoringPage, patientContext }) => {
  if (!patientContext.lastNote) {
    throw new Error('No note was added in a previous step');
  }
  await nurseMonitoringPage.deleteNote(patientContext.lastNote.title);
});

Then('the note should be deleted from the patient record', async ({ nurseMonitoringPage, patientContext }) => {
  if (!patientContext.lastNote) {
    throw new Error('No note was added in a previous step');
  }
  await nurseMonitoringPage.verifyNoteDeleted(patientContext.lastNote.title);
});

// Shared by "the nurse adds a form" and "the nurse delets a form" (which needs one to exist
// before it can delete it) — the same shape addUniqueNote/addUniqueCommunication use for their
// own scenarios.
//
// 'RPM Escalation' is the same form the Admin-side Forms-tab scenarios already add live, and the
// patient this Given creates is enrolled in RPM, so it is known to be in the drawer's suggestions
// rather than a guess. Unlike a note or a communication the name cannot be made unique per call
// (the drawer only offers the app's own catalogue of forms), which is safe here for a specific
// reason: "there exists a patient with care plans" creates a FRESH patient every scenario, so the
// record starts with zero forms and this add leaves exactly one row carrying that name.
async function addFormToPatientRecord(
  nurseMonitoringPage: MonitoringPage,
  patientContext: PatientContext
): Promise<string> {
  const patient = requirePatient(patientContext);
  await nurseMonitoringPage.openPatientMonitoringDetail(patient);
  await nurseMonitoringPage.dismissMonitoringPauseIfPresent();
  await nurseMonitoringPage.openDetailTab('Forms');

  const formName = 'RPM Escalation';
  await nurseMonitoringPage.addFormByNameFillingRequiredFields(formName);
  patientContext.lastForm = { name: formName };
  return formName;
}

function requireForm(patientContext: PatientContext): string {
  if (!patientContext.lastForm) {
    throw new Error('No form was added in a previous step');
  }
  return patientContext.lastForm.name;
}

When('the nurse adds a form', async ({ nurseMonitoringPage, patientContext }) => {
  await addFormToPatientRecord(nurseMonitoringPage, patientContext);
});

Then('the form should be visible in the patient record', async ({ nurseMonitoringPage, patientContext }) => {
  const formName = requireForm(patientContext);
  // The drawer closing (saveAddForm()'s own signal) can resolve slightly before the grid's list
  // refetch lands, so a read immediately after can still see the pre-save row set — the same
  // race the Admin-side duplicate-forms check already wraps in toPass().
  await expect(async () => {
    const present = await nurseMonitoringPage.isFormPresent(formName);
    console.log(`[Verify] Form in patient record — Expected: "${formName}" present Actual: "${present}"`);
    if (!present) {
      throw new Error(`Form "${formName}" is not listed in the patient record`);
    }
  }).toPass({ timeout: 20000 });
});

When('the nurse delets a form', async ({ nurseMonitoringPage, patientContext }) => {
  const formName = await addFormToPatientRecord(nurseMonitoringPage, patientContext);
  // Confirmed live 2026-08-28: the row's `aria-label="Delete form"` icon button opens a
  // confirmation whose buttons are "Keep It" / "Delete" — deleteForm() drives both halves and
  // waits for the row to actually leave the grid, so a confirmation left unanswered fails here
  // rather than silently reporting a delete that never happened.
  await nurseMonitoringPage.deleteForm(formName);
});

Then('the form should be deleted from the patient record', async ({ nurseMonitoringPage, patientContext }) => {
  const formName = requireForm(patientContext);
  const absent = await nurseMonitoringPage.isFormAbsent(formName);
  console.log(`[Verify] Form in patient record — Expected: "${formName}" absent Actual absent: "${absent}"`);
  if (!absent) {
    throw new Error(`Form "${formName}" is still listed in the patient record after deletion`);
  }
});

// Shared by both "adds a communication" and "deletes a communication" (which
// needs one to exist before it can delete it) — unique per call so it can't
// false-pass against a communication left by an earlier run.
async function addUniqueCommunication(nurseMonitoringPage: MonitoringPage, patientContext: PatientContext): Promise<void> {
  const patient = requirePatient(patientContext);
  await nurseMonitoringPage.openPatientMonitoringDetail(patient);
  await nurseMonitoringPage.dismissMonitoringPauseIfPresent();
  await nurseMonitoringPage.openCommunicationTab();

  const unique = randomUUID();
  const note = `Automated communication ${unique}`;
  // logTimeToPatientProfile is left at its default (false) ON PURPOSE. This communication exists
  // only so there is a row to assert on; crediting its minute to a program timer would shift the
  // cumulative total that the care-code scenarios assert against on a patient this scenario may
  // well share with them (both read testData/patientData.json, and the suite is fullyParallel).
  await nurseMonitoringPage.addCommunication({ durationValue: 1, durationUnit: 'Minutes', note });
  patientContext.lastCommunication = { note };
}

When('the nurse adds a communication', async ({ nurseMonitoringPage, patientContext }) => {
  await addUniqueCommunication(nurseMonitoringPage, patientContext);
});

Then('the communication should be visible in the patient record', async ({ nurseMonitoringPage, patientContext }) => {
  if (!patientContext.lastCommunication) {
    throw new Error('No communication was added in a previous step');
  }
  await nurseMonitoringPage.verifyCommunicationVisible(patientContext.lastCommunication.note);
});

When('the nurse deletes a communication', async ({ nurseMonitoringPage, patientContext }) => {
  await addUniqueCommunication(nurseMonitoringPage, patientContext);
  if (!patientContext.lastCommunication) {
    throw new Error('Adding the communication to delete did not record it on patientContext');
  }
  await nurseMonitoringPage.deleteCommunication(patientContext.lastCommunication.note);
});

Then('the communication should be deleted from the patient record', async ({ nurseMonitoringPage, patientContext }) => {
  if (!patientContext.lastCommunication) {
    throw new Error('No communication was added in a previous step');
  }
  await nurseMonitoringPage.verifyCommunicationDeleted(patientContext.lastCommunication.note);
});

/**
 * A per-call upload file with a UNIQUE base name, copied from the repo's sample PDF when it is
 * present and generated as a minimal valid PDF when it is not.
 *
 * Both halves are deliberate:
 *   - UNIQUE, because MonitoringPage.patientFileVaultRow() finds a row by a `hasText` match on the
 *     name (absorbing the app's own epoch-ms rename), so a shared literal name matches whichever
 *     of several same-named rows happens to be first - and this app cannot delete a File Vault
 *     row it failed to clean up. Same reasoning as utils/permissionToggleChecks.ts's own
 *     uniqueSampleUploadFile().
 *   - NO SEMANTIC WORDS IN THE NAME. CONFIRMED LIVE 2026-08-27 (recorded in that same file): the
 *     app silently refuses a filename containing "download", "dl", "clinic" or "patient" - the
 *     Upload button just never enables. The full flagged set is unknown, so the name carries no
 *     words at all.
 *   - a FALLBACK, because testData/ is entirely gitignored (CLAUDE.md's quirk #2), so a fresh
 *     clone has no samplePDF.pdf and this step would otherwise fail on a missing fixture rather
 *     than on anything about the app.
 */
function uniquePatientUploadFile(): { path: string; fileName: string } {
  const fileName = `samplePDF-${randomUUID().replace(/-/g, '').slice(0, 16)}.pdf`;
  const scratchDir = path.join(__dirname, '..', 'testData', 'tmp-uploads');
  fs.mkdirSync(scratchDir, { recursive: true });
  const tempPath = path.join(scratchDir, fileName);
  const sourceFixture = path.join(__dirname, '..', 'testData', 'samplePDF.pdf');
  if (fs.existsSync(sourceFixture)) {
    fs.copyFileSync(sourceFixture, tempPath);
  } else {
    console.log(
      `[Monitor] testData/samplePDF.pdf is absent (testData/ is gitignored) - generating a minimal PDF at ${tempPath}`
    );
    fs.writeFileSync(
      tempPath,
      '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n' +
        '2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n' +
        '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\n' +
        'trailer<</Root 1 0 R>>\n%%EOF\n',
      'latin1'
    );
  }
  return { path: tempPath, fileName };
}

When('the nurse adds a Files', async ({ nurseMonitoringPage, patientContext }) => {
  const patient = requirePatient(patientContext);
  await nurseMonitoringPage.openPatientMonitoringDetail(patient);
  await nurseMonitoringPage.dismissMonitoringPauseIfPresent();
  await nurseMonitoringPage.openDetailTab('File Vault');

  const { path: uploadPath, fileName } = uniquePatientUploadFile();
  try {
    await nurseMonitoringPage.openPatientFileUpload();
    await nurseMonitoringPage.choosePatientFile(uploadPath);
    await nurseMonitoringPage.confirmPatientFileUpload();
  } finally {
    // The local copy has served its purpose the moment the browser has read it; the app keeps its
    // own. Left behind, testData/tmp-uploads/ grows by a multi-MB PDF on every run.
    fs.unlink(uploadPath, () => {});
  }
  // Recorded on patientContext for the same reason lastNote/lastForm/lastCommunication are: the
  // verifying Then must assert the exact file THIS scenario uploaded, not whichever file the
  // record happened to already carry.
  patientContext.lastUploadedFile = { name: fileName };
});

Then('the file should be visible in the patient record', async ({ nurseMonitoringPage, patientContext }) => {
  if (!patientContext.lastUploadedFile) {
    throw new Error('No file was uploaded in a previous step');
  }
  const { name } = patientContext.lastUploadedFile;
  // 45s, matching the budget the RBAC sweep's own File Vault probe measured as necessary: the row
  // appears only after the app has finished storing and re-listing the file.
  const present = await nurseMonitoringPage.isPatientFilePresent(name, 45000);
  console.log(`[Verify] Uploaded file in patient record - Expected: "${name}" present Actual: "${present}"`);
  if (!present) {
    throw new Error(`Uploaded file "${name}" is not listed in the patient's File Vault`);
  }
});

// ---------------------------------------------------------------------------
// Package P3, Shape C — patient File Vault, single-page (a fresh patient starts with 0 files).
// ---------------------------------------------------------------------------

When('the nurse opens that patient\'s File Vault tab', async ({ nurseMonitoringPage, patientContext }) => {
  const patient = requirePatient(patientContext);
  await nurseMonitoringPage.openPatientMonitoringDetail(patient);
  await nurseMonitoringPage.dismissMonitoringPauseIfPresent();
  await nurseMonitoringPage.openDetailTab('File Vault');
});

Then('the patient File Vault total should be at most the current rows per page', async ({ nurseMonitoringPage }) => {
  await nurseMonitoringPage.verifyRowCountAtMostRowsPerPage();
});

Then('the Next page control should be disabled', async ({ nurseMonitoringPage }) => {
  await nurseMonitoringPage.verifyNextPageDisabled('the patient File Vault listing');
});
