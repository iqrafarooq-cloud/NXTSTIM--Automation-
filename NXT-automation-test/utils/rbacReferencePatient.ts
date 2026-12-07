import * as fs from 'fs';
import * as path from 'path';
import type { PatientData } from '../pages/PatientPage';
import { currentSlotIndex } from './rbacSlot';

/**
 * The single patient the RBAC permission-toggle sweep observes patient-scoped
 * capabilities against, and the fixture data seeded onto it.
 *
 * ## Why this exists
 *
 * Seven Patient Management toggles could not be checked at all before it, and
 * every one of them for the SAME reason: the sweep addressed "any patient named
 * Jane" (see REFERENCE_PATIENT_SEARCH in utils/permissionToggleChecks.ts), and
 * an arbitrary such patient is not guaranteed to hold the thing the capability
 * acts on. That is not a hypothetical — "Deactivate Programs" was CONFIRMED
 * LIVE 2026-08-19 as a real false mismatch (expected true, actual false) with
 * the permission genuinely granted, purely because the matched patient had no
 * enrolled program for the row menu to offer a deactivation of.
 *
 * A capability check whose target may or may not exist cannot distinguish "the
 * permission is revoked" from "this patient had nothing to act on", and the
 * second reading is the dangerous one: it is a VACUOUS PASS in the revoked
 * direction. So the sweep provisions a patient that provably holds every
 * precondition, records it here, and reuses it forever.
 *
 * ## What the record guarantees, and which toggle needs it
 *
 *   - an ENROLLED program        -> Care Codes' code cards render at all;
 *                                   the Patients row menu offers "Deactivate Program"
 *   - a tag it IS enrolled in    -> the Patient Tags tab has an "Enrolled" row,
 *                                   whose action button is the Unroll control
 *   - a tag it is NOT enrolled in-> ...and an "Unenrolled" row, whose action
 *                                   button is the Enroll control (same button,
 *                                   different row state — see MonitoringPage's
 *                                   Patient Tags section for why status is the
 *                                   only discriminator)
 *   - a form                     -> the Forms grid has a "Delete form" affordance to read
 *   - a communication            -> the Communications grid has a "Delete communication" one
 *
 * ## Why the fixtures are read, never consumed
 *
 * The sweep re-runs every check once per permission configuration (~39 of them),
 * so a check that deleted the form it observes would work exactly once and then
 * report the capability missing forever after. Every check against this patient
 * is therefore presence-only, and this record's fixtures are durable rather than
 * per-call — the opposite of the File Vault checks, which seed and delete their
 * own upload each time precisely because an upload is cheap and a row is not
 * required to pre-exist.
 *
 * Lives in testData/ (gitignored) rather than in a committed module because it
 * names live records on one specific environment — a different tenant's sweep
 * provisions its own. Mirrors utils/rbacTestIdentity.ts, which does the same for
 * the QA role/user; the two are read by the same fixtures and steps.
 */
export interface RbacReferencePatient {
  /** As the Patients grid's Username search matches it: `${firstName} ${lastname}`. */
  fullName: string;
  /** The full record, so a later step can recover the program/clinic without re-deriving it. */
  patient: PatientData;
  clinicName: string;
  /** A clinic tag the patient IS enrolled in — supplies the "Unroll Patient Tags" signal's row. */
  enrolledTagName: string;
  /** A clinic tag the patient is NOT enrolled in — supplies the "Enroll Patient Tags" signal's row. */
  unenrolledTagName: string;
  /** A form seeded on the patient, so the Forms grid always carries a Delete affordance. */
  formName: string;
  /**
   * The BASE note of the communication seeded on the patient, so the
   * Communications grid always carries a Delete affordance.
   *
   * Read through `referenceCommunicationNote()`, never directly — the note the
   * grid actually holds is this plus a month key. See `communicationMonth`.
   */
  communicationNote: string;
  /**
   * The month (`YYYY-MM`) the current communication was seeded in.
   *
   * THE COMMUNICATION FIXTURE EXPIRES, and nothing else here does. CONFIRMED
   * LIVE 2026-09-02: the app allows a communication to be deleted only inside
   * the calendar month it was uploaded in, and it says so on the row itself —
   * the action cell swaps its delete control for a disabled one labelled
   * `"Communications can only be deleted within the calendar month they were
   * uploaded"`. So a communication seeded on 31 August offers no delete
   * affordance from 1 September onward, permanently.
   *
   * That is a TIME BOMB in a fixture the sweep treats as durable, and it went
   * off exactly as a month rolled over: "Delete Communications" then read
   * `false` in every configuration INCLUDING the all-granted calibration, which
   * is the signature of a broken check rather than a revoked permission. It
   * produced nine of one run's seventeen failures.
   *
   * Recording the month is what lets the ensure path stay a cheap file read all
   * month and re-seed exactly once when the month changes.
   */
  communicationMonth?: string;
  /**
   * A note seeded on the patient BY THE ADMIN, so Special Notes' Add/Edit/Delete
   * checks have a card to read affordances off.
   *
   * Optional because it was added after the first records were written: a
   * persisted patient that predates it is still a valid reference, and the
   * provisioning step fills the field in on its next run rather than forcing a
   * whole new patient to be provisioned. Read through referenceNoteTitle().
   */
  noteTitle?: string;
  /**
   * Which worker slots already have a note seeded on this patient.
   *
   * Recorded so the on-demand path is a FILE READ rather than a browser round
   * trip: `ensureRbacReferencePatient()` runs in every worker's fixture setup,
   * and re-checking the live notes panel there would cost each worker ~30s to
   * learn something that does not change.
   *
   * ABSENT means `[0]`, not "none" — every record written before per-slot notes
   * existed has exactly the one unsuffixed note, and treating that as unseeded
   * would make slot 0 re-seed a note that is already there on every existing
   * environment.
   */
  seededNoteSlots?: number[];
  createdAt: string;
}

/** `YYYY-MM` for a date — the key the communication fixture is scoped by. */
export function monthKey(date: Date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
}

/**
 * The note of the communication the sweep should be observing THIS MONTH.
 *
 * Month-scoped rather than fixed, which inverts the rule the tags and notes
 * follow (see REFERENCE_TAG_NAMES: a collision there is the desired outcome).
 * Here a collision is exactly wrong — last month's communication still exists
 * on the patient and is permanently undeletable, so the fixture has to be a NEW
 * row each month and must be findable as such. See `communicationMonth`.
 */
export function referenceCommunicationNote(
  reference: Pick<RbacReferencePatient, 'communicationNote'>,
  date: Date = new Date()
): string {
  return `${reference.communicationNote} ${monthKey(date)}`;
}

/** Whether the patient's communication fixture is current for `date`. */
export function hasCurrentCommunication(
  reference: RbacReferencePatient | null,
  date: Date = new Date()
): boolean {
  return !!reference && reference.communicationMonth === monthKey(date);
}

/** The slots whose notes are already on the patient. See the field's comment. */
export function seededNoteSlots(reference: RbacReferencePatient | null): number[] {
  return reference?.seededNoteSlots ?? [0];
}

const REFERENCE_FILE = path.join(__dirname, '..', 'testData', 'rbacReferencePatient.json');

export function readReferencePatient(): RbacReferencePatient | null {
  if (!fs.existsSync(REFERENCE_FILE)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(REFERENCE_FILE, 'utf-8')) as RbacReferencePatient;
    // A half-written record is worse than none: the sweep would search for
    // `undefined`, find no rows, and report every patient-scoped capability
    // missing — blaming the app for a bad file. Require every field a check
    // actually reads, not merely that the file parses.
    if (
      !parsed.fullName ||
      !parsed.clinicName ||
      !parsed.enrolledTagName ||
      !parsed.unenrolledTagName ||
      !parsed.formName ||
      !parsed.communicationNote
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function writeReferencePatient(reference: RbacReferencePatient): void {
  fs.mkdirSync(path.dirname(REFERENCE_FILE), { recursive: true });
  fs.writeFileSync(REFERENCE_FILE, JSON.stringify(reference, null, 2));
}

/** Where the record lives — surfaced so a failure message can name the file. */
export function referencePatientPath(): string {
  return REFERENCE_FILE;
}

/**
 * The two clinic tags the sweep owns, named so a re-run reuses them.
 *
 * Deliberately FIXED rather than carrying a per-run random suffix — the opposite
 * of this repo's usual createUniqueX() convention, and for a reason that
 * inverts the usual one. Uniqueness exists to stop a repeat run colliding with
 * data an earlier run left behind; here a collision IS the desired outcome,
 * because these tags are meant to be created once on a clinic and reused
 * forever. A suffixed name would instead pile up a fresh pair of untouchable
 * tags on a shared live clinic every time the JSON record was deleted, and the
 * provisioning step's own "already present?" guard could never match.
 *
 * The tags are clinic-scoped while ENROLMENT is per-patient, so the same pair
 * would still serve correctly if a second reference patient were ever
 * provisioned on the same clinic.
 */
export const REFERENCE_TAG_NAMES = {
  enrolled: 'QA RBAC Enrolled',
  unenrolled: 'QA RBAC Unenrolled',
} as const;

/**
 * CONFIRMED LIVE 2026-08-28: the Add Patient Tag dialog's Description field
 * rejects periods and commas — "Only letters, numbers, hyphens, apostrophes or
 * spaces allowed" — and an invalid value leaves "Save Tag" `disabled` with no
 * other symptom, so a caller that passed ordinary prose saw only a click that
 * retried until it timed out. This value is deliberately punctuation-free.
 */
export const REFERENCE_TAG_DESCRIPTION = 'RBAC permission toggle sweep reference tag';

/**
 * The note the sweep owns on the reference patient, and the reason it is seeded
 * by an ADMIN rather than by the QA user whose permissions are under test.
 *
 * Special Notes' Add/Edit/Delete toggles can only be observed against a patient
 * that already HAS a note - there is nothing to hover otherwise. The QA user
 * cannot be the one to create it: with "Add Notes" revoked it provably cannot,
 * and a check that had to create its own target would be asserting the wrong
 * permission. CONFIRMED LIVE 2026-08-28 that the cross-user handoff this relies
 * on works: a note authored by the admin shows its Edit and Delete affordances
 * to a different user, and that user's edit lands (the card keeps the admin as
 * owner and its timestamp gains an "Edited" prefix).
 *
 * FIXED rather than suffixed, for the same reason REFERENCE_TAG_NAMES is: a
 * collision IS the desired outcome, so the provisioning step's "already
 * present?" guard matches and a re-run reuses the one note instead of stacking
 * up a fresh one each time.
 */
export const REFERENCE_NOTE_TITLE = 'QA RBAC Reference Note';

/**
 * The note's INITIAL body only - the "Edit Notes" check rewrites it on every
 * configuration it runs in, by design (a title-preserving edit keeps the card
 * findable while proving the capability). So never assert on this value; it is
 * what the note says before any sweep has touched it.
 */
export const REFERENCE_NOTE_BODY =
  'Seeded by the RBAC permission toggle sweep as its Add/Edit/Delete Notes target. Do not delete.';

/**
 * The note title THIS WORKER SLOT should look for.
 *
 * ## Why the note is per-slot when nothing else on this patient is
 *
 * Every other fixture here is read-only to the sweep, so one of each serves
 * every worker. The note is the exception: "Special Notes → Notes → Edit Notes"
 * PERFORMS the edit (see its entry in utils/permissionToggleChecks.ts for why a
 * landed edit is the better signal) — it writes a unique probe into the body and
 * reads it back. Two workers doing that to ONE note interleave: worker A saves
 * probe A, worker B saves probe B, and A's read-back then finds B's value and
 * reports `false`. That is a false mismatch on a correct app, in the check that
 * runs in more configurations than almost any other, and it would have been the
 * headline flake of the parallel rework.
 *
 * So each slot edits its own note. They differ only by title, which is what
 * keeps them individually findable; they all live on the one shared reference
 * patient, so this costs a note per slot rather than a patient per slot.
 *
 * Slot 0 keeps the ORIGINAL title (or whatever an older record persisted), so
 * the note already seeded on every existing environment is reused rather than
 * orphaned — the same reasoning slotRoleName() applies to the roles.
 *
 * Slots are seeded up to MAX_RBAC_SLOTS during provisioning rather than on
 * demand, because a note has to be authored by an ADMIN: with "Add Notes"
 * revoked the QA user provably cannot create one, so a check that seeded its own
 * would be asserting the wrong permission.
 */
export function referenceNoteTitle(
  reference: RbacReferencePatient | null,
  slot: number = currentSlotIndex()
): string {
  const base = reference?.noteTitle || REFERENCE_NOTE_TITLE;
  return slot === 0 ? base : `${base} ${slot + 1}`;
}

