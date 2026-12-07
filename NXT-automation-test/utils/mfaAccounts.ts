import * as dotenv from 'dotenv';
import { normaliseSecret } from './totp';
import type { MfaSlot } from './mfaPoolAccounts';

dotenv.config();

/**
 * Which login the MFA scenarios drive.
 *
 * These scenarios do something no other feature area does: they turn the
 * account's OWN multi-factor authentication on and off. That makes the three
 * env roles unusable here — `auth/<role>.session.json` is shared by every
 * scenario in the suite, and a scenario that disabled Executive_Admin's MFA
 * mid-run would change how every other scenario authenticates. So MFA runs
 * against a dedicated account and never touches the role sessions.
 *
 * The address must be delivered to the shared IMAP mailbox (a "+"-alias of
 * MAILBOX_EMAIL is the intended shape, exactly as the three roles are), because
 * the Email Verification scenarios read their codes out of it via
 * utils/MFA_util.ts's getMfaCodeForEmail().
 */
export interface MfaAccount {
  email: string;
  password: string;
  /** Shown in logs and in the account lock, so a wait says which account it is queued behind. */
  label: string;
  /**
   * Base32 TOTP secret from the env, for an account whose Authenticator App MFA
   * was enrolled OUTSIDE this suite (a human scanned the QR into a phone app).
   *
   * The suite normally captures the secret itself, from the setup screen at
   * activation, and persists it in auth/*.mfa.json (utils/mfaSecretStore.ts).
   * But the app shows that screen exactly once, so an account enrolled by hand
   * has nothing on disk and every Authenticator scenario dies with "No TOTP
   * secret available" before it submits a code. This is the way in: the same
   * base32 string the authenticator app was given (spaces/dashes tolerated).
   * It is a SEED, not an override - a stored secret from the suite's own later
   * re-activation always wins, because re-activation rotates the secret
   * server-side and the env value goes stale the moment that happens.
   */
  totpSecret?: string;
}

function reservedRoleAddresses(): string[] {
  return [process.env.ADMIN_EMAIL, process.env.SUPERVISOR_EMAIL, process.env.NURSE_EMAIL]
    .filter((value): value is string => Boolean(value))
    .map((value) => value.trim().toLowerCase());
}

export function assertNotARoleAccount(account: MfaAccount, envVar: string): void {
  if (reservedRoleAddresses().includes(account.email.trim().toLowerCase())) {
    throw new Error(
      `${envVar} is set to "${account.email}", which is one of the ADMIN/SUPERVISOR/NURSE role accounts. ` +
        `The MFA scenarios enable and disable MFA on whatever account they run as, so pointing them at a role ` +
        `account would change how the whole suite authenticates (auth/<role>.session.json is shared). ` +
        `Use a separate account — a "+"-alias of MAILBOX_EMAIL so its codes still land in the shared inbox.`
    );
  }
}

/**
 * First env var in the list that holds a non-empty value.
 *
 * Each account accepts more than one name because the shorter `MFA_EMAIL` /
 * `RATE_LIMIT_EMAIL` spelling is what the local `.env` files actually carry,
 * while `*_USER_*` is what .env.example documents. Resolving both here beats
 * making every machine rename its variables, and the error below names every
 * accepted spelling so a genuinely missing credential still says what to set.
 */
function firstSetVar(names: string[]): { name: string; value: string } | undefined {
  for (const name of names) {
    const value = process.env[name];
    if (value) return { name, value };
  }
  return undefined;
}

/**
 * A base32 TOTP secret, or a failure naming the variable that carried it.
 *
 * A value that normalises to fewer than 16 base32 characters is not one an
 * authenticator app would have accepted - failing here beats failing later with
 * the app's generic "Incorrect Code", which says nothing about where to look.
 */
function requireBase32Secret(value: string, variableName: string): string {
  const normalised = normaliseSecret(value);
  if (normalised.length < 16) {
    throw new Error(
      `${variableName} does not look like a base32 TOTP secret (got ${normalised.length} usable characters, need at least 16). ` +
        `Paste the manual-entry key the Authenticator App setup screen showed, not a 6-digit code.`
    );
  }
  return normalised;
}

function requireAccount(
  emailVars: string[],
  passwordVars: string[],
  totpSecretVars: string[],
  purpose: string
): MfaAccount {
  const email = firstSetVar(emailVars);
  const password = firstSetVar(passwordVars);
  const totpSecret = firstSetVar(totpSecretVars);
  if (!email || !password) {
    throw new Error(
      `Missing MFA test credentials: set ${emailVars.join(' or ')} and ${passwordVars.join(' or ')} ` +
        `in .env (${purpose}). The address must be delivered to MAILBOX_EMAIL's inbox — a "+"-alias is ` +
        `the intended shape — so the Email Verification scenarios can read their codes over IMAP.`
    );
  }
  const account: MfaAccount = { email: email.value, password: password.value, label: email.value };
  if (totpSecret) account.totpSecret = requireBase32Secret(totpSecret.value, totpSecret.name);
  assertNotARoleAccount(account, email.name);
  return account;
}

/** The account every MFA scenario uses, except the rate-limit ones. */
export function getMfaAccount(): MfaAccount {
  return requireAccount(
    ['MFA_USER_EMAIL', 'MFA_EMAIL'],
    ['MFA_USER_PASSWORD', 'MFA_PASSWORD'],
    ['MFA_USER_TOTP_SECRET', 'MFA_TOTP_SECRET'],
    'the account whose MFA the suite toggles'
  );
}

/**
 * The rate-limit scenarios' own account.
 *
 * Separate on purpose, and NOT defaulted to the main MFA account: the verify
 * endpoint is throttled per account, and one rate-limit scenario deliberately
 * exhausts that budget for the whole window. Sharing the account would make
 * every MFA scenario that ran afterwards fail with "Too many requests" — a
 * cascade of failures that says nothing about the app.
 */
export function getRateLimitAccount(): MfaAccount {
  return requireAccount(
    ['RATE_LIMIT_USER_EMAIL', 'RATE_LIMIT_EMAIL'],
    ['RATE_LIMIT_USER_PASSWORD', 'RATE_LIMIT_PASSWORD'],
    ['RATE_LIMIT_USER_TOTP_SECRET', 'RATE_LIMIT_TOTP_SECRET'],
    'a throwaway account for the MFA rate-limit scenarios, which deliberately exhaust its verify budget'
  );
}

/**
 * Which account a scenario runs as, chosen by its feature-level tag.
 *
 * The app throttles verification-code requests per ACCOUNT per hour (~10, and 5
 * for the first-time Authenticator handshake), and one full MFA run asks for
 * many times that. Measured 2026-08-29: 39 code emails to a single alias in 75
 * minutes, peaking at 32 in a rolling hour. The damage is POSITIONAL, not
 * logical - email scenarios that ran early passed and ones that ran late timed
 * out waiting for a code the app had declined to send, then passed on a later
 * run once the window had rolled. No timeout or retry fixes that; only spending
 * less of one account's budget does. So each email-hungry feature file gets its
 * own account and stays inside its own allowance.
 *
 * Not every file needs one: Authenticator App and Trusted Devices generate their
 * codes locally from the TOTP secret and send no mail at all, so they stay on
 * MFA_EMAIL.
 *
 * Falls back to MFA_EMAIL whenever a pool variable is unset, so a clone that has
 * not provisioned the pool still runs - just back inside one shared budget.
 */
const POOL_EMAIL_VAR_BY_TAG: Record<string, string> = {
  '@EmailMFA': 'MFA_EMAIL_EMAILMFA',
  '@Login': 'MFA_EMAIL_LOGIN',
  '@DisableSwitch': 'MFA_EMAIL_SWITCH',
  '@RecoveryCodes': 'MFA_EMAIL_RECOVERY',
};

/**
 * Which durable pool SLOT a scenario's tags select.
 *
 * The slot is what utils/mfaPoolAccounts.ts keys its on-disk record by, so that
 * a locked-out account can be replaced by deleting one file. Tags that name no
 * pool fall through to 'main', which is the account the Authenticator and
 * Trusted Devices files run on.
 */
const POOL_SLOT_BY_TAG: Record<string, MfaSlot> = {
  '@EmailMFA': 'emailmfa',
  '@Login': 'login',
  '@DisableSwitch': 'switch',
  '@RecoveryCodes': 'recovery',
};

export function poolSlotForTags(tags: string[]): MfaSlot {
  for (const tag of tags) {
    const slot = POOL_SLOT_BY_TAG[tag];
    if (slot) return slot;
  }
  return 'main';
}

/**
 * SUPERSEDED by utils/mfaPoolAccounts.ts's resolvePoolAccount(), which the @MFA
 * Before hook calls instead.
 *
 * Kept because it is still the honest answer to "what does .env configure?" and
 * resolvePoolAccount uses the same variables when it ADOPTS a configured
 * account. What it cannot do, and why it is no longer the entry point, is tell a
 * healthy account from one enrolled on an authenticator whose secret nobody
 * holds — it returns both with equal confidence, which is how 32 scenarios spent
 * a whole run failing on "Incorrect Code".
 */
export function getAccountForTags(tags: string[]): MfaAccount {
  // The rate-limit account is separate for a different reason - see
  // getRateLimitAccount() - and takes precedence over any pool entry.
  if (tags.includes('@RateLimit')) return getRateLimitAccount();

  for (const tag of tags) {
    const emailVar = POOL_EMAIL_VAR_BY_TAG[tag];
    if (!emailVar) continue;
    const email = process.env[emailVar];
    // A per-account password wins over the shared one, so a single account can
    // be rotated without touching the others.
    const password = process.env[emailVar.replace('MFA_EMAIL_', 'MFA_PASSWORD_')] || process.env.MFA_POOL_PASSWORD;
    if (!email || !password) continue;

    const account: MfaAccount = { email, password, label: email };
    const secret = process.env[emailVar.replace('MFA_EMAIL_', 'MFA_TOTP_SECRET_')];
    if (secret) account.totpSecret = requireBase32Secret(secret, emailVar.replace('MFA_EMAIL_', 'MFA_TOTP_SECRET_'));
    assertNotARoleAccount(account, emailVar);
    return account;
  }

  return getMfaAccount();
}
