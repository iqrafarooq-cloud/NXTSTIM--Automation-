import type { Browser, Page } from '@playwright/test';
import { PatientPage } from '../pages/PatientPage';
import { ClinicPage } from '../pages/ClinicPage';
import { MonitoringPage } from '../pages/MonitoringPage';
import { createRoleContext } from '../auth/roleContext';
import { installActivityKeepAlive } from './activityKeepAlive';
import { withSharedFixtureLock } from './rbacRoleLock';
import { CLINIC_NAME } from './createUniquePatient';
import {
  readReferencePatient,
  writeReferencePatient,
  referencePatientPath,
  referenceNoteTitle,
  referenceCommunicationNote,
  hasCurrentCommunication,
  monthKey,
  seededNoteSlots,
  REFERENCE_TAG_NAMES,
  REFERENCE_TAG_DESCRIPTION,
  REFERENCE_NOTE_TITLE,
  REFERENCE_NOTE_BODY,
  type RbacReferencePatient,
} from './rbacReferencePatient';
import { MAX_RBAC_SLOTS, slotLabel } from './rbacSlot';

/**
 * Creates and seeds the ONE patient the sweep's patient-scoped checks observe.
 *
 * The routine itself used to live inline in steps/RBAC.ts. It moved here for the
 * same reason `ensureRbacQaIdentity()` did: the record lives under `testData/`,
 * which is entirely gitignored, so a fresh clone has none of it — and now that
 * the RBAC scenarios run in PARALLEL across workers, "run the provisioning
 * scenario first" is no longer even expressible. Nothing orders one scenario
 * before another in a fullyParallel project, so any precondition a scenario
 * depends on has to be creatable by whoever needs it.
 *
 * WHY a provisioned patient at all — the long version is in
 * utils/rbacReferencePatient.ts. The short one: seven Patient Management toggles
 * act on things an arbitrary patient is not guaranteed to hold, and a check whose
 * target may not exist cannot tell "the permission is revoked" from "there was
 * nothing to act on". That reading is a vacuous PASS in the revoked direction,
 * which is the failure this whole area is built to avoid.
 */

export interface ReferencePatientPages {
  adminPage: Page;
  patientPage: PatientPage;
  clinicPage: ClinicPage;
  monitoringPage: MonitoringPage;
}

/**
 * Guarantees a reference patient record exists, provisioning one if not.
 *
 * Cheap and browserless when the record is already there, which is what makes it
 * safe as a dependency of every scenario in the area. On a cold environment
 * exactly ONE worker does the work — the rest queue on the shared-fixture lock
 * and then find the record the winner wrote. Without that double-check, N
 * workers would create N reference patients on an app that cannot delete them.
 */
export async function ensureRbacReferencePatient(options: {
  browser: Browser;
  baseURL?: string;
  /** The calling worker's slot — it needs a note of its OWN. See below. */
  slot: number;
}): Promise<RbacReferencePatient> {
  // THREE conditions, not one, and each closes a failure that looked like an app
  // defect until it was traced:
  //   1. a record exists at all;
  //   2. it has a note for THIS slot — notes are per-slot (see
  //      referenceNoteTitle), so a missing one lets "Special Notes -> Edit
  //      Notes" fail on this worker and nowhere else;
  //   3. its communication is from the CURRENT calendar month — the app refuses
  //      to delete an older one (see `communicationMonth`), so a stale fixture
  //      makes "Delete Communications" read false everywhere, calibration
  //      included.
  // None of them can be left to the provisioning scenario: nothing orders that
  // scenario before this one in a parallel project.
  const isUsable = (record: RbacReferencePatient | null): record is RbacReferencePatient =>
    !!record && seededNoteSlots(record).includes(options.slot) && hasCurrentCommunication(record);

  const existing = readReferencePatient();
  if (isUsable(existing)) return existing;

  await withSharedFixtureLock('provision the RBAC reference patient', async () => {
    if (isUsable(readReferencePatient())) return;

    const context = await createRoleContext(options.browser, 'Executive_Admin', options.baseURL);
    try {
      const adminPage = await context.newPage();
      // Must be installed before the first navigation — the app logs an idle
      // session out after a measured ~5.1s of no mouse movement, and this
      // routine drives dialogs and pickers for minutes on end.
      await installActivityKeepAlive(adminPage);
      await provisionRbacReferencePatient({
        adminPage,
        patientPage: new PatientPage(adminPage),
        clinicPage: new ClinicPage(adminPage),
        monitoringPage: new MonitoringPage(adminPage),
      });
    } finally {
      await context.close();
    }
  });

  // Re-read rather than carry a value out of the closure: on the raced path the
  // record was written by ANOTHER process.
  const provisioned = readReferencePatient();
  if (!provisioned) {
    throw new Error(`Provisioning the RBAC reference patient produced no record at ${referencePatientPath()}`);
  }
  if (!seededNoteSlots(provisioned).includes(options.slot)) {
    throw new Error(
      `The reference patient has no note for ${slotLabel(options.slot)} even after provisioning ` +
        `(seeded slots: ${seededNoteSlots(provisioned).join(', ')}). "Special Notes -> Edit Notes" ` +
        `writes to its own slot's note, so it cannot run on this worker.`
    );
  }
  if (!hasCurrentCommunication(provisioned)) {
    throw new Error(
      `The reference patient's communication is from ${provisioned.communicationMonth ?? 'an unrecorded month'}, ` +
        `not ${monthKey()}. The app only allows a communication to be deleted within the calendar month it was ` +
        `uploaded, so "Delete Communications" would read false in every configuration — calibration included.`
    );
  }
  return provisioned;
}

/**
 * The real seeding routine — idempotent and RESUMABLE.
 *
 * Resumability matters because the expensive, NON-idempotent half is the patient
 * itself: a failure in any later seeding step used to strand a freshly created
 * patient that no subsequent run could find or reuse (it happened twice while
 * this was first written, leaving orphans on a shared live app). So the record is
 * persisted as soon as the patient exists, and every step after it is a no-op
 * when its fixture is already in place — re-running picks up exactly where it
 * stopped.
 *
 * Exported separately from `ensureRbacReferencePatient()` so the provisioning
 * SCENARIO can run it against its own admin page and thereby also REPAIR an
 * existing record's fixtures, which the ensure path (a pure "does a record
 * exist" gate) deliberately does not do on every scenario.
 */
export async function provisionRbacReferencePatient(
  pages: ReferencePatientPages
): Promise<RbacReferencePatient> {
  const { adminPage, patientPage, clinicPage, monitoringPage } = pages;
  const existing = readReferencePatient();

  // --- two tags on the reference clinic ----------------------------------
  // Tags are CLINIC-scoped and the patient-detail Patient Tags tab lists every tag ITS clinic
  // defines, so these go on the clinic the patient belongs to (createUniquePatient hardcodes
  // that to CLINIC_NAME), not on whichever clinic happens to be first in the list.
  await adminPage.goto('/clinics', { waitUntil: 'domcontentloaded' });
  await adminPage.waitForTimeout(3000);
  await clinicPage.waitForRows();
  await clinicPage.selectSearchField('Clinic Name');
  await clinicPage.setSearchText(CLINIC_NAME);
  await clinicPage.openFirstClinicDetails();
  await clinicPage.openDetailTab('Patient Tags');
  for (const tagName of [REFERENCE_TAG_NAMES.enrolled, REFERENCE_TAG_NAMES.unenrolled]) {
    if (await clinicPage.isPatientTagPresent(tagName, 4000)) {
      console.log(`[RBAC] Clinic tag "${tagName}" already exists on ${CLINIC_NAME} — reusing it`);
      continue;
    }
    await clinicPage.openAddPatientTag();
    // REFERENCE_TAG_DESCRIPTION is punctuation-free on purpose — see its own comment for the
    // confirmed-live validation rule that silently disables "Save Tag" otherwise.
    await clinicPage.fillPatientTag({ name: tagName, description: REFERENCE_TAG_DESCRIPTION });
    await clinicPage.savePatientTag();
  }
  console.log(
    `[RBAC] Clinic tags "${REFERENCE_TAG_NAMES.enrolled}" and "${REFERENCE_TAG_NAMES.unenrolled}" ready on ${CLINIC_NAME}`
  );

  // --- the patient, with its default (RPM) program -----------------------
  const formName = 'RPM Escalation';
  let record = existing;
  if (record) {
    console.log(`[RBAC] Reusing the persisted reference patient "${record.fullName}"`);
  } else {
    await adminPage.goto('/patients', { waitUntil: 'domcontentloaded' });
    await adminPage.waitForTimeout(3000);
    await patientPage.clickAddPatientButton();
    const patient = await patientPage.fillPatientForm();
    await patientPage.submitPatientForm();

    for (const program of patient.activeProgram) {
      await patientPage.clickRecordActionButton(patient);
      await patientPage.clickActionMenuItem('Add Program');
      await patientPage.fillProgramForm(program);
      await patientPage.submitProgramForm();
    }

    record = {
      fullName: `${patient.firstName} ${patient.lastname}`,
      patient,
      clinicName: patient.clinicName,
      enrolledTagName: REFERENCE_TAG_NAMES.enrolled,
      unenrolledTagName: REFERENCE_TAG_NAMES.unenrolled,
      formName,
      // Deterministic, not a fresh UUID: it has to be re-derivable on a resumed run so the
      // "is it already there?" guard below can recognise a communication an earlier attempt
      // already added, instead of adding a second one every time.
      communicationNote: `RBAC reference ${patient.lastname.slice(-8)}`,
      createdAt: new Date().toISOString(),
    };
    // Persisted BEFORE the remaining fixtures are seeded — see the resumability note above.
    writeReferencePatient(record);
    console.log(
      `[RBAC] Created reference patient "${record.fullName}" on ${patient.clinicName} with ` +
        `program(s): ${patient.activeProgram.map((program) => program.programName).join(', ')}; ` +
        `persisted to ${referencePatientPath()}`
    );
  }

  await adminPage.goto('/patients', { waitUntil: 'domcontentloaded' });
  await adminPage.waitForTimeout(3000);
  await patientPage.openPatientDetailsView(record.patient);
  await monitoringPage.isDetailViewOpen();

  // --- enrol the patient in exactly ONE of the two tags -------------------
  // One row in each state is the whole point: "Enroll Patient Tags" and "Unroll Patient Tags"
  // share one unlabelled action button, so the only way to observe them separately is a row in
  // the state each acts FROM (see MonitoringPage's Patient Tags section). Both calls are no-ops
  // when the row already reads the target state, so this is idempotent — and asserting BOTH
  // directions makes it self-healing rather than merely repeatable: if anything (a probe, a
  // stray click, a half-finished earlier run) left the pair in the wrong states, provisioning
  // repairs the invariant instead of leaving the verification step to fail.
  await monitoringPage.openPatientTagsTab();
  await monitoringPage.enrollPatientTag(record.enrolledTagName);
  await monitoringPage.unenrollPatientTag(record.unenrolledTagName);

  // --- a form -------------------------------------------------------------
  // 'RPM Escalation' matches the patient's RPM program and is the same form the Forms-tab
  // scenarios already add live, so it is known to be in the drawer's suggestions rather than a
  // guess. The app permits duplicate form names (Monitoring_FormsTab_Admin.feature asserts
  // exactly that), so the presence guard is what stops a resumed run stacking up copies.
  await monitoringPage.openDetailTab('Forms');
  if (await monitoringPage.isFormPresent(record.formName, 8000)) {
    console.log(`[RBAC] Reference form "${record.formName}" already present — reusing it`);
  } else {
    await monitoringPage.addFormByNameFillingRequiredFields(record.formName);
  }

  // --- a communication, RE-SEEDED EVERY CALENDAR MONTH --------------------
  // The only fixture here that expires. CONFIRMED LIVE 2026-09-02: the app allows a
  // communication to be deleted only within the calendar month it was uploaded, and says so on
  // the row (`aria-label="Communications can only be deleted within the calendar month they were
  // uploaded"`). So last month's row is permanently undeletable and "Delete Communications" has
  // nothing to read — which surfaced as that check failing in EVERY configuration including the
  // all-granted calibration, i.e. wearing the disguise of a broken check rather than a stale
  // fixture. Seeding one per month is the whole fix; the old rows are left alone because nothing
  // can remove them.
  const monthlyNote = referenceCommunicationNote(record);
  await monitoringPage.openDetailTab('Communications');
  if (await monitoringPage.isCommunicationPresent(monthlyNote, 8000)) {
    console.log(`[RBAC] Reference communication "${monthlyNote}" already present — reusing it`);
  } else {
    // logTimeToPatientProfile stays at its default (false) ON PURPOSE: this communication
    // exists only so the grid has a row whose Delete affordance can be read, and crediting its
    // minute to a real program timer would move state the care-code scenarios assert against.
    await monitoringPage.addCommunication({ durationValue: 1, note: monthlyNote });
    console.log(`[RBAC] Seeded this month's reference communication "${monthlyNote}"`);
  }
  if (record.communicationMonth !== monthKey()) {
    record = { ...record, communicationMonth: monthKey() };
    writeReferencePatient(record);
  }

  // --- ONE NOTE PER WORKER SLOT, seeded as the ADMIN ---------------------
  // The only fixtures here whose AUTHOR matters. Special Notes' Add/Edit/Delete checks read
  // affordances off an existing note card, and the QA user cannot be the one to create it —
  // with "Add Notes" revoked it provably cannot, so a self-seeding check would be asserting the
  // wrong permission. Confirmed live that a different user can edit and delete a note the admin
  // authored, which is what makes the handoff sound.
  //
  // One PER SLOT rather than one shared, because the "Edit Notes" check WRITES a probe into the
  // body and reads it back: two workers doing that to one note read each other's value and each
  // reports a false mismatch. See referenceNoteTitle() for the full reasoning. Seeded for every
  // slot up to MAX_RBAC_SLOTS here rather than on demand precisely because the author has to be
  // an admin, and the sweep's workers are not.
  await monitoringPage.openNotesPanel();
  const seeded = new Set(seededNoteSlots(record));
  for (let slot = 0; slot < MAX_RBAC_SLOTS; slot += 1) {
    const title = referenceNoteTitle(record, slot);
    if (await monitoringPage.isNoteVisible(title, 8000)) {
      console.log(`[RBAC] Reference note "${title}" already present — reusing it`);
      seeded.add(slot);
      continue;
    }
    await monitoringPage.addNote(title, REFERENCE_NOTE_BODY);
    seeded.add(slot);
  }
  // The panel is a MODAL drawer — left open, its backdrop intercepts every later click on the
  // detail view underneath, including this routine's own verification pass.
  await monitoringPage.closeNotesPanel();
  const seededList = [...seeded].sort((a, b) => a - b);
  if (
    record.noteTitle !== REFERENCE_NOTE_TITLE ||
    seededList.join(',') !== seededNoteSlots(record).join(',')
  ) {
    // Back-fills both fields on a record persisted before they existed, rather than treating that
    // record as unusable — see each field's own comment. Recording the seeded slots is what lets
    // every later worker's gate be a file read instead of a browser round trip.
    record = { ...record, noteTitle: REFERENCE_NOTE_TITLE, seededNoteSlots: seededList };
    writeReferencePatient(record);
  }

  console.log(
    `[RBAC] Reference patient "${record.fullName}" is fully seeded (slot-0 note: "${referenceNoteTitle(record, 0)}")`
  );
  return record;
}
