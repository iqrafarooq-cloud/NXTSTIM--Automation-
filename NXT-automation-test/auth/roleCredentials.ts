import { UserType } from '../utils/MFA_util';
import { loadSecret } from '../utils/mfaSecretStore';

/**
 * One place that answers "what are this role's credentials, and can it do TOTP".
 *
 * WHY TOTP MATTERS HERE. A role login's cost is almost entirely its MFA step.
 * The email path polls the shared IMAP mailbox and takes 20-60s when it works;
 * it is also the single most failure-prone dependency in the suite (measured
 * 2026-08-29: the connection dies after ~2 minutes of polling, and every "no
 * mail" timeout that follows reads as an app fault). A TOTP code is local
 * arithmetic over a shared secret — no network, nothing to time out, and it
 * cannot flake. Where a role is enrolled on Authenticator, its login stops
 * touching the mailbox at all.
 *
 * Executive_Admin and Nurse are enrolled (ADMIN_TOTP_SECRET,
 * NXT_NURSE_TOTP_SECRET). Elevated_Supervisor deliberately is not — it is barely
 * used, so it stays on email rather than earning an enrolment nobody maintains.
 * That asymmetry is the reason this resolver returns `null` rather than throwing:
 * no secret is a supported state, and LoginPage falls back to the mailbox for it.
 *
 * ORDER OF AUTHORITY: the STORE wins over env, matching the rule the rest of the
 * repo already follows for MFA_TOTP_SECRET (see utils/mfaSecretStore.ts and
 * CLAUDE.md's MFA section). Env is a SEED for an account somebody enrolled by
 * hand; a secret the suite captured from the app's own setup screen is the live
 * one, because an activation rotates the secret server-side and instantly
 * invalidates whatever the previous one was. Preferring env would mean a
 * re-enrolment silently kept using a dead secret.
 *
 * A CONFIGURED SECRET IS NOT EVIDENCE OF ENROLMENT, and that cost real time
 * before it was measured: ADMIN_TOTP_SECRET and NXT_NURSE_TOTP_SECRET were both
 * set while both accounts were still on Email Verification (read live off the
 * Settings panel 2026-08-31). So this resolver answers only "is a secret
 * available"; LoginPage.challengeKind() decides what the app is actually asking
 * for, and the two disagreeing is a normal, handled state.
 */

export interface RoleCredentials {
  email: string;
  password: string;
  /** Base32 authenticator secret, or null when this role logs in via emailed codes. */
  totpSecret: string | null;
}

/** The env var holding each role's authenticator secret, where one exists. */
const TOTP_ENV_VAR: Record<UserType, string> = {
  // Named as they already are in .env rather than normalised to one prefix —
  // renaming them would silently drop MFA back to the mailbox on any machine
  // whose .env still uses these spellings, which is every machine today.
  Executive_Admin: 'ADMIN_TOTP_SECRET',
  Nurse: 'NXT_NURSE_TOTP_SECRET',
  Elevated_Supervisor: 'SUPERVISOR_TOTP_SECRET',
};

const EMAIL_ENV_VAR: Record<UserType, string> = {
  Executive_Admin: 'ADMIN_EMAIL',
  Nurse: 'NURSE_EMAIL',
  Elevated_Supervisor: 'SUPERVISOR_EMAIL',
};

const PASSWORD_ENV_VAR: Record<UserType, string> = {
  Executive_Admin: 'ADMIN_PASSWORD',
  Nurse: 'NURSE_PASSWORD',
  Elevated_Supervisor: 'SUPERVISOR_PASSWORD',
};

export function roleCredentials(userType: UserType): RoleCredentials {
  const emailVar = EMAIL_ENV_VAR[userType];
  const passwordVar = PASSWORD_ENV_VAR[userType];
  if (!emailVar) {
    throw new Error(
      `Unknown userType "${userType}" — set USER_TYPE in .env to one of ` +
        `Executive_Admin, Elevated_Supervisor, Nurse`
    );
  }

  const email = (process.env[emailVar] || '').trim();
  const password = process.env[passwordVar] || '';
  if (!email || !password) {
    // Fail here rather than filling the form with a placeholder. The app renders
    // NO error for a rejected login (confirmed live 2026-08-29 — see the MFA
    // section of CLAUDE.md), so a bad credential surfaces ~45s later as a
    // timeout on the MFA screen and points the reader at the wrong thing.
    throw new Error(
      `"${userType}" is missing credentials — set ${emailVar} and ${passwordVar} in .env ` +
        `(see .env.example for the full list).`
    );
  }

  return { email, password, totpSecret: roleTotpSecret(userType, email) };
}

/**
 * This role's authenticator secret, or null if it has none and must use email.
 *
 * A blank/whitespace env value counts as absent: an .env line left as
 * `ADMIN_TOTP_SECRET=` is someone intending to disable it, and treating it as a
 * secret would throw from generateTotp() on an undecodable value instead.
 */
export function roleTotpSecret(userType: UserType, email?: string): string | null {
  const address = (email || process.env[EMAIL_ENV_VAR[userType]] || '').trim();
  const fromStore = address ? loadSecret(address) : null;
  if (fromStore) return fromStore;

  return (process.env[TOTP_ENV_VAR[userType]] || '').trim() || null;
}
