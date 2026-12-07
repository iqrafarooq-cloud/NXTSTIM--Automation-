import * as dotenv from 'dotenv';

dotenv.config();

/**
 * Every entry here is load-bearing for LoginPage.ts's fresh-login path, which
 * falls back to a literal placeholder ("fallback@email.com", etc.) when the
 * real env var is unset instead of failing immediately. A placeholder either
 * gets rejected by the app or sits waiting on an MFA email that was never
 * sent to that (wrong) address — either way the failure only surfaces later
 * as a generic Playwright test/action timeout, with no mention of the env
 * var that actually caused it. Checking here, before any project/worker
 * starts, turns that into one clear console message instead.
 */
interface RequiredVar {
  key: string;
  describedFor: string;
}

// Always required: configs/auth.setup.ts unconditionally provisions both
// Executive_Admin and Nurse on every run (see its ROLES array), and both
// logins need the mailbox to read their MFA code.
const ALWAYS_REQUIRED: RequiredVar[] = [
  { key: 'BASE_URL', describedFor: 'the app URL every scenario navigates to' },
  { key: 'ADMIN_EMAIL', describedFor: 'Executive_Admin login — provisioned by configs/auth.setup.ts on every run' },
  { key: 'ADMIN_PASSWORD', describedFor: 'Executive_Admin login' },
  { key: 'NURSE_EMAIL', describedFor: 'Nurse login — provisioned by configs/auth.setup.ts on every run' },
  { key: 'NURSE_PASSWORD', describedFor: 'Nurse login' },
  { key: 'IMAP_HOST', describedFor: 'reading MFA codes / activation mail from the shared mailbox (utils/MFA_util.ts)' },
  { key: 'MAILBOX_PASSWORD', describedFor: 'reading MFA codes / activation mail from the shared mailbox' },
  // The third member of the mailbox triple, and it was the one missing - added
  // 2026-09-02 after a second machine's setup raised the question. Two distinct
  // things break when it is unset, and NEITHER says so:
  //  - IMAP authenticates as ADMIN_EMAIL (getMailboxConnection's fallback) using
  //    MAILBOX_PASSWORD. Those are usually a different account and a different
  //    password, so every mailbox read fails on a credential mismatch.
  //  - EVERY generated address becomes a "+"-alias of ADMIN_EMAIL instead of the
  //    mailbox: createUniqueUser, createUniqueClinic, throwawayMfaAccount (which
  //    the MFA, password-reset and RBAC areas all provision through) share that
  //    same MAILBOX_EMAIL -> ADMIN_EMAIL fallback. Activation and reset mail then
  //    goes somewhere the suite is not reading, and the failure reads as "the app
  //    never sent it".
  {
    key: 'MAILBOX_EMAIL',
    describedFor:
      'the inbox every generated "+"-alias derives from (created users, clinics, throwaway accounts) AND the IMAP login',
  },
];

// Only required when USER_TYPE actually selects that role — no fixture/step
// in this repo provisions Elevated_Supervisor automatically the way
// auth.setup.ts does for the other two roles.
const SUPERVISOR_REQUIRED_IF: RequiredVar[] = [
  { key: 'SUPERVISOR_EMAIL', describedFor: 'Elevated_Supervisor login (USER_TYPE=Elevated_Supervisor)' },
  { key: 'SUPERVISOR_PASSWORD', describedFor: 'Elevated_Supervisor login (USER_TYPE=Elevated_Supervisor)' },
];

function isBlank(value: string | undefined): boolean {
  return value === undefined || value.trim() === '';
}

/**
 * Fails the whole run up front, with one itemised console message, when a
 * required .env var is missing or blank — instead of letting each scenario
 * discover it independently and time out. Called once from
 * configs/globalSetup.ts, before Playwright starts any project/worker.
 *
 * Deliberately banks every missing var and reports them together (same
 * philosophy as the RBAC sweep's verifyAllCareCodes-style checks elsewhere
 * in this repo) rather than throwing on the first one, so a fresh/incomplete
 * .env gets fixed in one pass instead of one var at a time.
 */
export function validateRequiredEnv(): void {
  const required = [...ALWAYS_REQUIRED];
  if (process.env.USER_TYPE === 'Elevated_Supervisor') {
    required.push(...SUPERVISOR_REQUIRED_IF);
  }

  const missing = required.filter((v) => isBlank(process.env[v.key]));
  if (missing.length === 0) return;

  const lines = [
    '',
    '[Env] Missing required environment variable(s) — set these in .env before running the suite:',
    ...missing.map((v) => `  - ${v.key}  (needed for: ${v.describedFor})`),
    '',
    'Without these the suite does not fail fast: pages/LoginPage.ts falls back to placeholder',
    'credentials, which the app either rejects or which never receive a matching MFA email — and',
    'the real cause only surfaces later as a generic test/action timeout.',
    '',
  ];
  console.error(lines.join('\n'));
  throw new Error(`Missing required .env variable(s): ${missing.map((v) => v.key).join(', ')}`);
}
