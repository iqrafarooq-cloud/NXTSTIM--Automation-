import type { BrowserContext, Page } from '@playwright/test';
import { createBdd } from 'playwright-bdd';
import { test } from '../fixtures/merge';
import type { PatientContext } from '../fixtures/PatientFixture';
import { createRoleContext } from '../auth/roleContext';
import { MonitoringPage } from '../pages/MonitoringPage';
import { PINNED_NOTE_TITLE_PREFIX, createUniqueNote, pinnedNotesPatientId } from '../utils/createUniqueNote';

const { Given, When, Then } = createBdd(test);

// Steps for features/Serial/Monitoring/Monitoring_PinnedNotes_Nurse.feature. The ADMIN pins (in
// its own browser context) and the NURSE views, which is the story's "another nurse has flagged"
// with the accounts .env provides - a decision taken with the user on 2026-11-16.

// Pages whose keep-alive is already installed. installActivityKeepAlive() is an addInitScript, so
// it must run before the page's first navigation and must not stack a second interval on reuse.
const keptAlive = new WeakSet<object>();
async function ready(monitoringPage: MonitoringPage): Promise<MonitoringPage> {
  if (!keptAlive.has(monitoringPage)) {
    await monitoringPage.installActivityKeepAlive();
    keptAlive.add(monitoringPage);
  }
  return monitoringPage;
}

function lastPinned(patientContext: PatientContext): { title: string; body: string; tag: string } {
  const last = patientContext.pinnedNotes?.at(-1);
  if (!last) throw new Error('No note was pinned in an earlier step of this scenario');
  return last;
}

/** Creates a note on the reference patient as the admin and pins it with `tag`. */
async function adminPinsNewNote(
  adminMonitoringPage: MonitoringPage,
  patientContext: PatientContext,
  tag: string,
  long = false
): Promise<void> {
  const admin = await ready(adminMonitoringPage);
  await admin.openPatientDetailById(pinnedNotesPatientId());
  const note = createUniqueNote({ long });
  await admin.addNoteFromSidebar(note.title, note.body);
  await admin.pinNoteWithTag(note.title, tag);
  await admin.closeNotesSidebar();
  patientContext.pinnedNotes = [...(patientContext.pinnedNotes ?? []), { ...note, tag }];
}

// A second, independent nurse session for the collapse-persistence scenario. Module-level is safe
// here for the reason CLAUDE.md gives: one worker runs one scenario's steps at a time, and the
// variable is always overwritten before it is read.
let secondNurseSession: { context: BrowserContext; page: Page; monitoringPage: MonitoringPage } | undefined;

// ---------------------------------------------------------------------------------------------
// Preconditions
// ---------------------------------------------------------------------------------------------

Given('the reference patient has no pinned notes', async ({ adminMonitoringPage, patientContext }) => {
  patientContext.pinnedNotes = [];
  const admin = await ready(adminMonitoringPage);
  await admin.openPatientDetailById(pinnedNotesPatientId());
  const foreign = await admin.removeSuiteNotes(PINNED_NOTE_TITLE_PREFIX);
  if (foreign.length) {
    throw new Error(
      `Reference patient ${pinnedNotesPatientId()} carries pinned notes this suite did not create: ` +
        `${foreign.join(', ')}. Point PINNED_NOTES_PATIENT_ID at a patient without them - the suite will not unpin someone else's notes.`
    );
  }
});

Given('the admin has pinned new notes tagged {string}', async ({ adminMonitoringPage, patientContext }, tagsCsv: string) => {
  for (const tag of tagsCsv.split(',').map((t) => t.trim()).filter(Boolean)) {
    await adminPinsNewNote(adminMonitoringPage, patientContext, tag);
  }
});

Given('the admin has pinned a new long note tagged {string}', async ({ adminMonitoringPage, patientContext }, tag: string) => {
  await adminPinsNewNote(adminMonitoringPage, patientContext, tag, true);
});

// ---------------------------------------------------------------------------------------------
// Admin actions
// ---------------------------------------------------------------------------------------------

When('the admin pins a new note tagged {string}', async ({ adminMonitoringPage, patientContext }, tag: string) => {
  await adminPinsNewNote(adminMonitoringPage, patientContext, tag);
});

When('the admin unpins the pinned note', async ({ adminMonitoringPage, patientContext }) => {
  const admin = await ready(adminMonitoringPage);
  await admin.openPatientDetailById(pinnedNotesPatientId());
  await admin.unpinNote(lastPinned(patientContext).title);
  await admin.closeNotesSidebar();
});

When('the admin adds a new unpinned note', async ({ adminMonitoringPage, patientContext }) => {
  const admin = await ready(adminMonitoringPage);
  await admin.openPatientDetailById(pinnedNotesPatientId());
  const note = createUniqueNote();
  await admin.addNoteFromSidebar(note.title, note.body);
  patientContext.lastNote = { title: note.title, note: note.body };
});

When('the admin starts pinning the new note without choosing a tag', async ({ adminMonitoringPage, patientContext }) => {
  if (!patientContext.lastNote) throw new Error('No unpinned note was added in an earlier step');
  await adminMonitoringPage.openPinDialogFor(patientContext.lastNote.title);
});

// ---------------------------------------------------------------------------------------------
// Nurse actions
// ---------------------------------------------------------------------------------------------

When("the nurse opens the reference patient's monitoring page", async ({ nurseMonitoringPage }) => {
  await nurseMonitoringPage.openPatientDetailById(pinnedNotesPatientId());
  // Every later "without a page refresh" check reads this marker back.
  await nurseMonitoringPage.markPageForNoReloadCheck();
});

When('the nurse hovers over the pinned note', async ({ nurseMonitoringPage, patientContext }) => {
  await nurseMonitoringPage.hoverPinnedNote(lastPinned(patientContext).title);
});

When('the nurse selects Read more on the pinned note', async ({ nurseMonitoringPage }) => {
  await nurseMonitoringPage.selectReadMoreOnPinnedNote();
});

When('the nurse selects the pinned note', async ({ nurseMonitoringPage, patientContext }) => {
  await nurseMonitoringPage.selectPinnedNote(lastPinned(patientContext).title);
});

When('the nurse opens the notes sidebar', async ({ nurseMonitoringPage }) => {
  await nurseMonitoringPage.openNotesSidebar();
});

When('the nurse collapses the Pinned Notes section', async ({ nurseMonitoringPage }) => {
  await nurseMonitoringPage.collapsePinnedNotesSection();
});

When(
  "the nurse opens the reference patient's monitoring page in a new browser session",
  async ({ browser, baseURL }) => {
    const context = await createRoleContext(browser, 'Nurse', baseURL);
    const page = await context.newPage();
    const monitoringPage = new MonitoringPage(page);
    await monitoringPage.installActivityKeepAlive();
    await monitoringPage.openPatientDetailById(pinnedNotesPatientId());
    secondNurseSession = { context, page, monitoringPage };
  }
);

// ---------------------------------------------------------------------------------------------
// Assertions
// ---------------------------------------------------------------------------------------------

Then('the Pinned Notes section should be displayed below the patient header and above the program tabs', async ({ nurseMonitoringPage }) => {
  await nurseMonitoringPage.verifyPinnedNotesSectionPlacement();
});

Then('the Pinned Notes section should list every pinned note in the same order as the notes sidebar', async ({ nurseMonitoringPage, patientContext }) => {
  // Newest pin first - measured on the chips and the sidebar alike.
  const expected = [...(patientContext.pinnedNotes ?? [])].reverse().map((n) => n.title);
  await nurseMonitoringPage.verifyPinnedNotesMatchSidebarOrder(expected);
});

Then("the pinned note should show its title, tag, the author's avatar and name, the timestamp and the body", async ({ nurseMonitoringPage, patientContext }) => {
  const note = lastPinned(patientContext);
  await nurseMonitoringPage.verifyPinnedNoteDetails({ title: note.title, tag: note.tag, body: note.body });
});

Then('the pinned note body should be truncated with a Read more control', async ({ nurseMonitoringPage }) => {
  await nurseMonitoringPage.verifyPinnedNoteBodyTruncated();
});

Then('the pinned note body should expand in place', async ({ nurseMonitoringPage }) => {
  await nurseMonitoringPage.verifyPinnedNoteBodyExpandedInPlace();
});

Then('the pinned note should not offer a Read more control', async ({ nurseMonitoringPage }) => {
  await nurseMonitoringPage.verifyNoReadMoreOnPinnedNote();
});

Then('the Pinned Notes section should not be displayed', async ({ nurseMonitoringPage }) => {
  await nurseMonitoringPage.verifyPinnedNotesSectionHidden();
});

Then('the notes sidebar should open with the pinned note in view', async ({ nurseMonitoringPage, patientContext }) => {
  await nurseMonitoringPage.verifySidebarShowsNoteInView(lastPinned(patientContext).title);
});

Then('the pinned note should appear in the Pinned Notes section without a page refresh', async ({ nurseMonitoringPage, patientContext }) => {
  await nurseMonitoringPage.verifyPinnedNoteAppearsLive(lastPinned(patientContext).title);
});

Then('the unpinned note should disappear from the Pinned Notes section without a page refresh', async ({ nurseMonitoringPage, patientContext }) => {
  await nurseMonitoringPage.verifyPinnedNoteGoneLive(lastPinned(patientContext).title);
});

Then('the pinned note should be highlighted as new', async ({ nurseMonitoringPage, patientContext }) => {
  await nurseMonitoringPage.verifyPinnedNoteHighlightedAsNew(lastPinned(patientContext).title);
});

Then('the new note should not be pinnable because 3 notes are already pinned', async ({ adminMonitoringPage, patientContext }) => {
  if (!patientContext.lastNote) throw new Error('No unpinned note was added in an earlier step');
  await adminMonitoringPage.verifyNoteCannotBePinnedAtLimit(patientContext.lastNote.title);
});

Then('the note should not be pinnable until a tag is chosen', async ({ adminMonitoringPage }) => {
  await adminMonitoringPage.verifyPinRequiresTag();
});

Then('the Pinned Notes section should be collapsed', async ({ nurseMonitoringPage }) => {
  await nurseMonitoringPage.verifyPinnedNotesSectionCollapsed();
});

Then('the Pinned Notes section should still be collapsed in the new session', async () => {
  if (!secondNurseSession) throw new Error('No second nurse session was opened in an earlier step');
  const session = secondNurseSession;
  try {
    await session.monitoringPage.verifyPinnedNotesSectionCollapsed();
  } finally {
    await session.context.close().catch(() => undefined);
    secondNurseSession = undefined;
  }
});

Then('the notes sidebar should keep its existing controls', async ({ nurseMonitoringPage, patientContext }) => {
  await nurseMonitoringPage.verifyNotesSidebarUnchanged(lastPinned(patientContext).title);
});
