import { randomUUID } from 'crypto';

/**
 * Unique patient notes for the Pinned Notes area (features/Serial/Monitoring/).
 *
 * Every title starts with PINNED_NOTE_TITLE_PREFIX so the area's own cleanup step can find, unpin
 * and delete what an earlier (possibly crashed) run left on the reference patient - and touch
 * nothing else. That matters because a patient holds at most THREE pinned notes (measured live
 * 2026-11-16: the 4th pin button is disabled with "You can only pin 3 notes at a time."), so a
 * leftover pin is not cosmetic, it blocks the next run's pins.
 */
export const PINNED_NOTE_TITLE_PREFIX = 'PinQA';

export interface UniqueNote {
  title: string;
  body: string;
}

/**
 * A note with a unique title. `long` gives a body far past the hover card's three-line clamp
 * (measured: a ~60-word body renders 260px tall inside a 60px box), which is what makes the
 * card offer "Read more"; the short body fits on one line and must NOT offer it.
 */
export function createUniqueNote(options: { long?: boolean } = {}): UniqueNote {
  const id = randomUUID().slice(0, 8);
  const body = options.long
    ? `Long pinned note ${id}. ` +
      Array.from({ length: 60 }, (_, i) => `Observation ${i + 1} recorded for follow-up.`).join(' ')
    : `Short pinned note ${id}.`;
  return { title: `${PINNED_NOTE_TITLE_PREFIX} ${id}`, body };
}

/**
 * The monitoring patient every Pinned Notes scenario works on, by its `/monitoring/details/:id` id.
 *
 * ONE fixed patient rather than a fresh one per scenario because the area runs Serial (the 3-pin
 * cap is per patient, so parallel scenarios on one patient would steal each other's pins) and the
 * Add Patient wizard is a separate, slower dependency this story does not test. The patient must
 * be visible to the NURSE account (i.e. on the Nurse's clinic) and must carry no pinned notes the
 * suite did not create - the cleanup step fails naming any foreign pin rather than unpinning it.
 * Default 497398 is a Nurse-Clinic patient on QA with no pins (measured 2026-11-16).
 */
export function pinnedNotesPatientId(): string {
  return (process.env.PINNED_NOTES_PATIENT_ID || '497398').trim();
}
