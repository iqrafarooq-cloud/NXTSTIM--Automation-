import { randomUUID } from 'crypto';
import type { Page } from '@playwright/test';
import { ClinicPage } from '../pages/ClinicPage';
import { NavDrawer } from '../pages/NavDrawer';
import { UsersPage } from '../pages/UsersPage';
import { createUniqueUser } from './createUniqueUser';
import { lockPath, withLock } from './rbacRoleLock';
import { REFERENCE_CLINIC_NAME } from './referenceClinic';

/**
 * Seeds the reference clinic's Supervisor / Nurses / Patient Tags listings ON
 * DEMAND, so a scenario that acts on one of those rows is never asserting
 * against data somebody happened to leave behind.
 *
 * ## Why this exists
 *
 * STAGING IS NOT QA. It carries a fraction of QA's data and it gets reset, so
 * "the reference clinic has nurses" was never a property of the environment -
 * it was a property of one particular afternoon. `Clinic_Nurses.feature`'s own
 * header comment records "the reference clinic's Nurses listing holds exactly 2
 * rows (measured 2026-09-05)"; on 2026-09-29 the same clinic read
 *
 *     Total Nurses       0 Nurse        Nothing here yet.
 *     Total Supervisors  0 Supervisor   Nothing here yet.
 *     Total Tags         0 Patient Tag  Nothing here yet.
 *
 * and 18 scenarios failed across three feature files, every one of them
 * reporting something like "No row is currently listed to pick a reference
 * from". None of those failures says anything about the application.
 *
 * The suite already answers this exact problem for the RBAC area - the
 * reference patient, the role identities and the target users are all created
 * by whoever needs them first, under a lock, rather than by a "run the
 * provisioning scenario first" instruction that nothing can enforce in a
 * fullyParallel project. This is the same shape for the clinic detail tabs.
 *
 * ## Three rules it follows, each one paid for elsewhere in this repo
 *
 * 1. **Seed only when the listing is genuinely empty.** The gate is the live row
 *    count, not a record file, so there is nothing to go stale and no way to
 *    create a second nurse on a clinic that already has one. This app cannot
 *    delete a user, so every account seeded here is permanent - that is the
 *    whole reason the gate reads the app rather than trusting a cache.
 * 2. **Never report success on an unverified seed.** Each helper re-reads the
 *    listing afterwards and throws naming what it created if the row still is
 *    not there. A seeder that silently did nothing would hand the scenario the
 *    same empty grid and let it fail one step later, pointing at the wrong
 *    thing - the vacuous-pass shape CLAUDE.md documents throughout.
 * 3. **One worker seeds; the rest wait and re-check.** `fullyParallel` means
 *    several scenarios open these tabs at once, and without the lock each would
 *    create its own nurse. The double-check after acquiring is load-bearing: the
 *    holder before you has usually just created the very record you were about
 *    to duplicate.
 */

/** Detail tabs this module knows how to seed. Others are left alone. */
export type SeedableDetailTab = 'Supervisor' | 'Nurses' | 'Patient Tags';

/**
 * Whether the clinic currently open is the REFERENCE clinic.
 *
 * This gate is not defensive, it is required. `Clinic.feature` and most of
 * `Clinic_PatientTags_Extras.feature` open "a reusable test clinic" - a
 * suite-created clinic - and seed their own tags onto it; only the sort Outline
 * and the pagination scenario read the shared reference clinic. Seeding
 * unconditionally would navigate those scenarios away from the clinic they just
 * created, breaking tests that pass today in order to fix ones that do not.
 *
 * Matched on a whole LINE rather than a substring, because `hasText`-style
 * substring matching on clinic names is the trap that made this suite open the
 * wrong clinic in the first place: "Bytecorp Clinic 2" contains "Bytecorp
 * Clinic". A gate that answers "no" wrongly merely skips seeding; one that
 * answers "yes" wrongly would mutate a clinic the scenario did not mean.
 */
async function isReferenceClinicOpen(page: Page): Promise<boolean> {
  const text = await page.locator('main').innerText().catch(() => '');
  return text
    .split('\n')
    .map((line) => line.trim())
    .includes(REFERENCE_CLINIC_NAME);
}

/**
 * Seeding a user drives the Add New User wizard (~30s) and then re-reads the
 * listing. It never waits on a mailbox - the account only has to EXIST to be
 * listed, so no activation is involved and the suite's most failure-prone
 * dependency stays out of the clinic area entirely.
 */
const SEED_LOCK_STALE_AFTER_MS = 10 * 60 * 1000;

/**
 * The role each listing is populated from.
 *
 * Both captions are CONFIRMED LIVE 2026-09-29, read off this suite's own Users
 * grid in that run's failure snapshots: the Roles column carries "Nurse" and
 * "Elevated Supervisor", both SINGULAR. That settles the open question CLAUDE.md
 * records under "Role-name captions" for the supervisors, where `Role.feature`
 * writes them plural and the wizard specs write them singular - the grid agrees
 * with the wizard.
 *
 * Still overridable per tenant, and a wrong value is cheap to correct either
 * way: `UsersPage.selectRoles()` throws with the full list of roles the dropdown
 * actually offers, so the answer arrives in the failure message.
 */
const SEED_ROLE: Record<'Supervisor' | 'Nurses', string> = {
  Nurses: process.env.REFERENCE_CLINIC_NURSE_ROLE || 'Nurse',
  Supervisor: process.env.REFERENCE_CLINIC_SUPERVISOR_ROLE || 'Elevated Supervisor',
};

/**
 * The listing's row count once it has stopped being empty, or 0 if it never
 * does within `timeout`.
 *
 * Bounded so an app that genuinely does not list the record still yields a real
 * answer rather than a timeout: the caller needs to distinguish "not there" from
 * "not loaded yet", and only a wait that ENDS can do that.
 */
async function waitForListingRows(clinicPage: ClinicPage, page: Page, timeout = 15000): Promise<number> {
  const deadline = Date.now() + timeout;
  let rows = 0;
  while (Date.now() < deadline) {
    rows = await clinicPage.getDetailListingRowCount();
    if (rows > 0) return rows;
    // THE DISCRIMINATOR IS THE APP'S OWN EMPTY STATE, not the clock. "Zero rows
    // because the grid has not fetched yet" and "zero rows because there are
    // none" are indistinguishable from a row count, and getting that wrong here
    // is expensive in both directions: believing a still-loading grid is empty
    // seeds a DUPLICATE permanent account on every run, and believing an empty
    // one is still loading burns the whole wait before seeding. `.no-data-text`
    // ("Nothing here yet.") is the one empty-state component this app uses on
    // every grid - measured across 20 of them, see utils/gridContracts.data.ts.
    if (await page.locator('.no-data-text:visible').first().isVisible().catch(() => false)) return 0;
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  return rows;
}

/** Navigates to the reference clinic's detail page and opens `tab`. */
async function openReferenceClinicTab(page: Page, tab: SeedableDetailTab): Promise<ClinicPage> {
  const clinicPage = new ClinicPage(page);
  await new NavDrawer(page).gotoClinicsPage();
  await clinicPage.resetListState();
  // Search-first for the same reason steps/Invoice.ts's openClinicBillingTab
  // does it: the clinics list is many pages sorted ID-descending and the
  // reference clinic is an old record, so it is simply not in the DOM otherwise.
  await clinicPage.searchInField('Clinic Name', REFERENCE_CLINIC_NAME);
  await clinicPage.openDetailsFor(REFERENCE_CLINIC_NAME);
  await clinicPage.openDetailTab(tab);
  return clinicPage;
}

/**
 * Creates one user on `role`, associated with the reference clinic.
 *
 * Deliberately NOT routed through `provisionThrowawayMfaAccount()`: that helper
 * activates the account over IMAP because its callers need to log in as it.
 * Nothing here ever logs in as the seeded user - the clinic listing shows it the
 * moment it exists - so borrowing that helper would add a mailbox round trip to
 * an area that currently needs none.
 */
async function createUserOnReferenceClinic(page: Page, tab: 'Supervisor' | 'Nurses'): Promise<string> {
  const role = SEED_ROLE[tab];
  const user = createUniqueUser({ firstName: 'QA', lastName: 'RefClinic' });
  console.log(`[RefClinic] "${tab}" is empty - creating one "${role}" on "${REFERENCE_CLINIC_NAME}" (${user.email})`);
  await new NavDrawer(page).gotoUsersPage();
  await new UsersPage(page).createUser({ roles: role, user, clinics: REFERENCE_CLINIC_NAME });
  return user.email;
}

/** Creates one patient tag through the tab's own Add control. */
async function createPatientTagOnReferenceClinic(clinicPage: ClinicPage): Promise<string> {
  // EXACTLY THE SHAPE `the admin adds a new patient tag` USES, deliberately.
  // A first version invented its own ("QA Ref Tag <base36>" with a description
  // ending in a full stop) and the dialog's "Save Tag" button stayed DISABLED
  // through the whole 30s action timeout on all five scenarios - the form's
  // validation rejected it, and a disabled submit is this repo's standing
  // signal to treat the FIELDS as the question rather than the button. Which
  // character it objects to was never established and does not need to be: the
  // step that creates tags for the rest of this feature area has a known-good
  // shape, and a seeder has no reason to differ from it.
  const unique = randomUUID();
  const name = `QA Tag ${unique.slice(0, 8)}`;
  const description = `Automated patient tag ${unique}`;
  console.log(`[RefClinic] "Patient Tags" is empty - creating "${name}" on "${REFERENCE_CLINIC_NAME}"`);
  await clinicPage.openAddPatientTag();
  await clinicPage.fillPatientTag({ name, description });
  await clinicPage.savePatientTag();
  return name;
}

/**
 * Guarantees the reference clinic's `tab` listing holds at least one row, and
 * leaves the browser on that tab with the listing loaded.
 *
 * A no-op (one row count, no navigation beyond opening the tab) whenever the
 * listing is already populated, which is the normal case on any environment
 * that has run this once.
 */
export async function ensureReferenceClinicListingPopulated(page: Page, tab: SeedableDetailTab): Promise<void> {
  const clinicPage = new ClinicPage(page);
  // Clinic check FIRST: it is one innerText read, and it keeps every scenario
  // working on its own reusable clinic out of the wait below entirely.
  if (!(await isReferenceClinicOpen(page))) return;
  if ((await waitForListingRows(clinicPage, page)) > 0) return;

  await withLock(lockPath(`referenceClinic.${tab.replace(/\s+/g, '')}.lock`), `seed ${tab}`, SEED_LOCK_STALE_AFTER_MS, async () => {
    // Re-check after acquiring: on a cold environment every worker arrives here
    // at once and the holder before us has usually already seeded this listing.
    await openReferenceClinicTab(page, tab);
    if ((await waitForListingRows(clinicPage, page)) > 0) {
      console.log(`[RefClinic] "${tab}" was seeded by another worker while we waited - nothing to do`);
      return;
    }

    const created =
      tab === 'Patient Tags'
        ? await createPatientTagOnReferenceClinic(clinicPage)
        : await createUserOnReferenceClinic(page, tab);

    // Proof, not assumption. If the record does not surface in the listing the
    // scenario is about to read, say exactly that - the alternative is handing
    // it the same empty grid and letting it fail a step later on a message that
    // blames the app.
    //
    // POLLED, because a one-shot read here reported 0 on a listing that really
    // had the row: the tab re-mounts and refetches, and the count was taken
    // while the grid was still empty (measured on the first live run of this
    // helper - the nurse HAD been created, the very next run saw it, and this
    // throw fired anyway). That is this repo's standing "a container that has
    // painted is not a container that has loaded" rule, and a seeder is exactly
    // the wrong place to get it wrong: a false failure here leaves a permanent
    // account behind and still fails the scenario.
    await openReferenceClinicTab(page, tab);
    const rows = await waitForListingRows(clinicPage, page);
    console.log(`[RefClinic] Seeded "${tab}" with "${created}" — listing now holds ${rows} row(s)`);
    if (rows === 0) {
      throw new Error(
        `Seeded "${created}" for the "${tab}" listing on "${REFERENCE_CLINIC_NAME}", but the listing is still empty. ` +
          `The record was created and is NOT shown here - check whether this tab lists only ACTIVE records ` +
          `(a newly created user starts Pending), or whether the clinic association did not take.`
      );
    }
  });
}
