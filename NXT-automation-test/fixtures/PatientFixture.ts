import { test as base } from 'playwright-bdd';
import { LoginPage } from '../pages/LoginPage';
import { PatientPage, PatientData, ProgramName, ProgramData } from '../pages/PatientPage';
import { NavDrawer } from '../pages/NavDrawer';
import { MonitoringPlan } from '../utils/careCodeRules';
import { CsvExport } from '../pages/ClinicPage';
import { UserData } from '../utils/createUniqueUser';
import { CheckResult } from '../utils/permissionToggleChecks';
import { CreatedInvoiceData } from '../pages/InvoicePage';
import type { MfaScenarioState } from '../pages/MfaPage';

// Scenario-scoped bag for passing data between step definitions (e.g. the
// patient a When-step created, that a later Then-step needs to assert on).
// A module-level variable would leak across scenarios running concurrently
// in the same worker; this fixture is fresh per test.
export type PatientContext = {
  patient?: PatientData;
  mergePatients?: [PatientData, PatientData];
  // Programs the nurse is monitoring this scenario, and the JSON-derived plan
  // (target code + expected statuses) produced for each while monitoring.
  monitoredPrograms?: ProgramName[];
  monitoringPlans?: MonitoringPlan[];
  // Wall-clock bounds (epoch ms) of the nurse's "monitors each enrolled program's care codes"
  // step, so a Time Tracking check can hold the session's displayed Start to the real moment.
  monitoringWindow?: { startedAt: number; endedAt: number };
  // Several patients created by "the admin adds <n> patients with ...", for steps acting on each.
  // `patient` is left pointing at the last one, so single-patient steps keep working.
  seededPatients?: PatientData[];
  // Time Tracking "Total Reports" counts noted one clinic at a time, keyed by clinic name, for the
  // several-clinics check. Per scenario, so a count can never leak into the next scenario.
  reportClinicTotals?: Record<string, number>;
  // Every communication a Time Tracking "logs a ... with Log Time" step logged against the seeded
  // patient this scenario, in order, so one report generation can verify each entry's Code.
  // Each carries a distinct duration, which is how its report entry is told apart.
  loggedCommunications?: { who: string; logTime: string; durationSeconds: number; timeLogged: boolean }[];
  // The note a "the nurse adds a note" step just created, so a later
  // verification/edit/delete step can act on the same title/content.
  lastNote?: { title: string; note: string };
  // Notes the Pinned Notes area's "the admin has pinned ..." / "the admin pins ..." steps
  // pinned this scenario, IN PIN ORDER (oldest first). The chip row lists them newest first, so
  // the ordering check reverses this; the hover/select/unpin steps act on the LAST entry.
  pinnedNotes?: { title: string; body: string; tag: string }[];
  // The communication a "the nurse adds/deletes a communication" step just
  // created, so a later verification step can act on the same note/comment.
  lastCommunication?: { note: string; ticketNumber?: string };
  // The role a "the admin submit new role details" step just created, so a
  // later verification/edit/delete step can act on the same name.
  // `clinicScope` is only set when the role was created WITH clinic assignment
  // enabled — the Add New User wizard's step count depends on it.
  lastRole?: { name: string; description: string; clinicScope?: string };
  // The user an "adds a new user through the Add New User wizard" step just
  // created, so later steps can find them on the Pending sub-tab and check
  // their Roles / Associated Clinic columns. `clinics` stays empty for a
  // 2-step (non clinic-scoped) role, which renders no Permissions step at all.
  lastUser?: { data: UserData; roles: string[]; clinics: string[] };
  // The clinic the "admin creates a new clinic through the wizard" step just
  // created, so a later verification/inactivate step can act on the same name.
  // `secondaryEmails` is only set by the CC Recipients scenarios (the clinic's
  // "Secondary Email"/"CC recipient" field) — see Clinic_CCRecipients.feature.
  lastClinic?: { name: string; contactEmail: string; secondaryEmails?: string[] };
  // The New Invoice wizard's own live preview (Total Patients Breakdown +
  // bank transfer details), read by Invoice_PatientBreakdownAndBankDetails.feature's
  // "the admin has reviewed an invoice ..." step BEFORE sending, so the
  // "Then" after Send can assert the sent invoice still shows the SAME
  // values rather than a hardcoded expectation.
  lastInvoicePreview?: { breakdown: Record<string, string>; bank: Record<string, string> };
  // The patient tag a "the admin adds a patient tag" step just created, so a
  // later verification/delete step can act on the same name.
  lastPatientTag?: { name: string; description: string };
  // The form a "the nurse adds a form" step just added to the patient record,
  // so the sibling verify/delete steps act on that exact row rather than on
  // whichever form the record happened to already carry.
  lastForm?: { name: string };
  // The file a "the nurse adds a Files" step just uploaded to the patient's File
  // Vault, so the verifying step asserts THAT file rather than whichever the
  // record already carried. The name is unique per upload (see the factory in
  // steps/Monitoring_Nurse.ts) because the File Vault row is found by a text
  // match on the name and this app cannot delete a row a failed run left behind.
  lastUploadedFile?: { name: string };
  // The CSV a "the admin exports the clinics list as CSV" step just
  // downloaded and parsed, so a later verification step can inspect it.
  lastExportedCsv?: CsvExport;
  // Every check the RBAC sweep has run THIS SCENARIO, banked so the scenario's
  // final Then reports all mismatches at once (as one soft assertion each,
  // naming the permission) rather than stopping at the first. `todo` entries are
  // the toggles with no automatable signal yet — counted, never passed.
  //
  // Scenario-scoped is now the whole story: the sweep used to bank across ~39
  // configurations inside one scenario, which is why the report could only ever
  // name a tier. Each configuration is its own scenario now, so this holds one
  // configuration's observations and is written and read by adjacent steps.
  toggleSweepResults?: CheckResult[];
  // The invoice a "there exists a draft invoice"/"there exists a sent
  // invoice" step just created through the New Invoice wizard, so a later
  // editing/voiding/verification step can act on the same clinic/type/dates.
  lastInvoice?: CreatedInvoiceData;
  // That same invoice's DataGrid row data-id (InvoicePage.findInvoiceRowId()),
  // captured once right after creation so a later Edit/Void row-action step
  // targets the exact same row rather than re-searching and risking a
  // different match under `fullyParallel`.
  lastInvoiceRowId?: string;
  // The label->value map a "the admin views monitoring metrics for clinic"
  // step just read from the Monitoring Metrics drawer, so a later Then step
  // can assert on it without re-opening the drawer.
  lastMonitoringMetrics?: Record<string, string>;
  // The ProgramData a "the admin fills Page 1 of the Add Program form" step
  // just entered, so a later "clicking Back retains the data" Then step can
  // compare against the same values without re-deriving them.
  lastProgramFormData?: ProgramData;
  // Everything one MFA scenario carries between its own steps: which account it
  // drives, the TOTP secret captured from that scenario's activation, the backup
  // codes read off the Recovery Codes modal, the emailed-code freshness cutoffs,
  // and the banked rate-limit outcomes. Populated by the `@MFA` Before hook in
  // steps/MFA.ts and read by nearly every MFA step. It lives here, on the one
  // shared context type, rather than in a parallel per-feature context — and NOT
  // in module-level state, because the TOTP secret is account-scoped
  // authentication material that must never leak between concurrent scenarios.
  mfa?: MfaScenarioState;
  // Set by a "the admin fills the Add Patient form with ... field"/"...a Date
  // of Birth/Start Date ... days ..." step once it has already run
  // fillPatientForm() itself (with one field deliberately overridden) — tells
  // the shared "the admin submit the form with correct data" step to just
  // click Submit instead of re-filling the whole form (which would silently
  // overwrite the deliberately invalid field with fresh valid data).
  addPatientFormPrefilled?: boolean;
  // Everything one password-reset scenario carries between its own steps: the
  // throwaway account it provisioned (and how to deactivate it afterwards), the
  // passwords before and after the reset, the `key` tokens off each reset mail,
  // and the server's answer to the request that tripped the attempt cap.
  //
  // It lives here on the ONE shared context type rather than in a module-level
  // `let`, unlike some of this repo's lighter step-to-step handoffs, for the same
  // reason `mfa` does: `account` is live credential material for an account that
  // exists on the shared tenant, and `fullyParallel` runs sibling scenarios in
  // the same worker process one after another. A module-level variable would
  // survive a scenario boundary and could hand one scenario's step the account
  // another scenario had already suspended.
  resetPassword?: ResetPasswordScenarioState;
  // Package P3 (pagination) - the mounted rows' own `data-id` keys read off page 1 and page 2 of
  // whichever multi-page grid the current scenario is driving, banked so the "forward and back
  // restores the same records" Then block can compare both without re-reading a page it has
  // already navigated away from. One shared field rather than a parallel context type, per this
  // file's own rule - every "Shape B" scenario across Clinic/Users/Roles/Patient/Monitoring/
  // Invoice writes and reads this same field, never interleaved (one scenario per worker at a
  // time), and always overwritten fresh before being read within its own scenario.
  pageKeys?: { page1: string[]; page2: string[] };
};

/** See PatientContext.resetPassword. Produced/consumed by steps/ResetPassword.ts. */
export type ResetPasswordScenarioState = {
  /** The throwaway account this scenario drives, once provisioned. */
  account?: { email: string; password: string };
  /** Deactivates that account. Registered by the provisioning step, run by the After hook. */
  release?: () => Promise<void>;
  /** The password the account had BEFORE the scenario's reset - asserted to stop working. */
  oldPassword?: string;
  /** The password the scenario's reset set - asserted to work. */
  newPassword?: string;
  /**
   * A password merely TYPED into the New Password field and never submitted, by
   * the strength-meter and paste-block scenarios.
   *
   * Deliberately separate from `newPassword`: that one means "the password this
   * account now has", and conflating the two would let a read-only scenario
   * report a credential change that never happened.
   */
  typedPassword?: string;
  /**
   * The server's message from an in-limit reset request that was refused, i.e.
   * the cap firing EARLY. Stays undefined on a correct app, which is what makes
   * "every request within the limit was served" falsifiable.
   */
  inLimitRefusal?: string | null;
  /** The outcome of the most recent login attempt, for the sibling Then to assert on. */
  lastAttempt?: { outcome: string; status: number | null; serverMessage: string | null; url: string };
  /**
   * Every reset `key` this scenario has been issued, oldest first, so the
   * "a new link revokes the previous one" scenario can open the earlier token
   * after requesting a second.
   */
  resetKeys?: string[];
  /** When the most recent reset request was submitted, anchoring the mailbox search to it. */
  lastRequestAt?: Date;
  /**
   * The server's own message from the forgot-password request that was refused,
   * captured off the network because it is the only signal that names what
   * actually happened (the screen's inline copy is much softer and misleading).
   */
  capServerMessage?: string | null;
  /** How many forgot-password requests this scenario has spent. Diagnostic. */
  attemptsSpent?: number;
};

type PageFixtures = {
  loginPage: LoginPage;
  patientPage: PatientPage;
  patientContext: PatientContext;
  navDrawer: NavDrawer;
};

export const test = base.extend<PageFixtures>({
  loginPage: async ({ page }, use) => {
    await use(new LoginPage(page));
  },
  patientPage: async ({ page }, use) => {
    await use(new PatientPage(page));
  },
  patientContext: async ({}, use) => {
    await use({});
  },

  navDrawer: async ({ page }, use) => {
    await use(new NavDrawer(page));
  },
});
