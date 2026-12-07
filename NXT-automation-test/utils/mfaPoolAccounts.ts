import * as fs from 'fs';
import * as path from 'path';
import type { Page } from '@playwright/test';
import * as dotenv from 'dotenv';
import { generateTotp } from './totp';
import * as mfaSecretStore from './mfaSecretStore';
import { provisionThrowawayMfaAccount } from './throwawayMfaAccount';
import { acquireMfaAccountLock, releaseMfaAccountLock } from './mfaAccountLock';
import type { MfaAccount } from './mfaAccounts';

dotenv.config();

/**
 * DURABLE, SELF-PROVISIONING ACCOUNTS FOR THE MFA FEATURE AREA.
 *
 * WHY THIS EXISTS — the failure it prevents, measured 2026-09-08.
 *
 * The MFA scenarios turn an account's multi-factor authentication on and off for
 * a living, and the Authenticator method is only usable by this suite because it
 * CAPTURES the TOTP secret from the one screen that ever shows it and writes it
 * to utils/mfaSecretStore.ts. Those two facts have a sharp edge: an account that
 * gets enrolled on Authenticator while its secret is NOT captured — an
 * interrupted run, a deleted `auth/*.mfa.json`, a secret rotated by a
 * re-activation after the env seed was written — is locked out permanently.
 * Nobody can generate its codes, so nobody can log in, so nobody can disable it
 * through the UI either.
 *
 * That is not hypothetical. On 2026-09-08 THREE of the six configured pool
 * accounts were in exactly that state, and they took 32 scenarios down with
 * them. The app's only escape hatch is `POST /auth/mfa/admin-disable/{userId}`,
 * which ships in the client bundle but is wired to no UI at all — so recovery
 * needed a hand-written API call against the shared tenant.
 *
 * THE FIX IS TO STOP DEPENDING ON LONG-LIVED HAND-CONFIGURED ACCOUNTS. A slot's
 * account is provisioned BY THE SUITE on first use and its credentials are
 * written here; its TOTP secret lands in mfaSecretStore the first time the
 * forced-setup wall enrols it (see steps/MFA.ts's loginToPortal). From then on
 * both halves are on disk and the account runs indefinitely. If one is ever
 * bricked again the recovery needs no API and no admin: DELETE THAT SLOT'S FILE
 * and the next run provisions a replacement and records it.
 *
 * WHAT THIS COSTS, stated plainly because it is permanent: this app cannot
 * delete a user, so each provisioned slot is a permanent account on the shared
 * tenant. That is why a slot is provisioned only on PROOF that the configured
 * one is unusable (see probeAccountUsable) rather than routinely — the same
 * laziness utils/rbacSlot.ts applies for the same reason. A healthy
 * env-configured account is ADOPTED, not replaced.
 */

/** One slot per MFA feature file that needs its own account — see mfaAccounts.getAccountForTags. */
export type MfaSlot = 'main' | 'emailmfa' | 'login' | 'switch' | 'recovery';

const STORE_DIR = path.join(__dirname, '..', 'auth');

/**
 * Records live next to the session and secret stores, and are GITIGNORED
 * (`auth/*.account.json`) — they carry a working password.
 */
function recordPath(slot: MfaSlot): string {
  return path.join(STORE_DIR, `mfa-pool-${slot}.account.json`);
}

interface StoredPoolAccount {
  slot: MfaSlot;
  email: string;
  password: string;
  /** 'adopted' = an address from .env that probed healthy; 'provisioned' = created by this suite. */
  origin: 'adopted' | 'provisioned';
  recordedAt: number;
}

function readRecord(slot: MfaSlot): StoredPoolAccount | null {
  const file = recordPath(slot);
  if (!fs.existsSync(file)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf-8')) as StoredPoolAccount;
    return parsed?.email && parsed?.password ? parsed : null;
  } catch {
    // Same reasoning as mfaSecretStore's: a half-written record is worse than
    // none, because it would throw on every later read. Treat it as absent and
    // let the caller re-establish the slot.
    console.log(`[MFA pool] Unreadable record for slot "${slot}" — treating it as unset`);
    return null;
  }
}

function writeRecord(record: StoredPoolAccount): void {
  fs.mkdirSync(STORE_DIR, { recursive: true });
  fs.writeFileSync(recordPath(record.slot), JSON.stringify(record, null, 2));
}

/** Which env vars, if any, name a hand-configured account for this slot. */
const ENV_VARS_BY_SLOT: Record<MfaSlot, { email: string; password: string; secret: string }> = {
  main: { email: 'MFA_EMAIL', password: 'MFA_PASSWORD', secret: 'MFA_TOTP_SECRET' },
  emailmfa: { email: 'MFA_EMAIL_EMAILMFA', password: 'MFA_POOL_PASSWORD', secret: 'MFA_TOTP_SECRET_EMAILMFA' },
  login: { email: 'MFA_EMAIL_LOGIN', password: 'MFA_POOL_PASSWORD', secret: 'MFA_TOTP_SECRET_LOGIN' },
  switch: { email: 'MFA_EMAIL_SWITCH', password: 'MFA_POOL_PASSWORD', secret: 'MFA_TOTP_SECRET_SWITCH' },
  recovery: { email: 'MFA_EMAIL_RECOVERY', password: 'MFA_POOL_PASSWORD', secret: 'MFA_TOTP_SECRET_RECOVERY' },
};

const API_KEY = process.env.NXT_API_KEY || 'api_sk_Lc92xYfNpRAwZmKvQXvT8rMdUNbE3qv7';
const API_BASE_URL = process.env.API_BASE_URL || 'https://qa-nxtstim-api.azurewebsites.net';

/**
 * Can this suite actually get INTO this account? Answered against the server,
 * once per slot in the life of a machine.
 *
 * The three states `POST /api/auth/login` can report, all measured live:
 *
 *   - `{requireMfaSetup:true, accessToken, …}` — MFA is OFF. USABLE: the login
 *     is parked on /mfa-setup-required and steps/MFA.ts enrols it from there,
 *     capturing the secret on the way through.
 *   - `{requiresMfa:true, method:"email"}` — USABLE: the code is read over IMAP.
 *   - `{requiresMfa:true, method:"totp"}` — usable ONLY IF a secret we hold
 *     actually satisfies it. THE PRESENCE OF A SECRET IS NOT ENOUGH and that
 *     distinction is the entire point of this probe: `MFA_TOTP_SECRET` was set,
 *     looked perfectly valid, and had been rotated server-side by a later
 *     re-activation, so every scenario on that account failed with the app's
 *     generic "Incorrect Code". So the secret is SPENT against
 *     /auth/mfa/verify-login and believed only on a 2xx.
 *
 * Cost: one login, and for the totp case one verify, out of the documented
 * 5-per-15-minutes budgets — paid once per slot ever, because the verdict is
 * then written to the slot's record. Deliberately done over HTTP rather than
 * through a browser: it needs no page, no session and no MFA round trip.
 */
async function probeAccountUsable(
  email: string,
  password: string,
  envSecret: string | undefined
): Promise<{ usable: boolean; detail: string }> {
  let login: Response;
  try {
    login = await fetch(`${API_BASE_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': API_KEY },
      body: JSON.stringify({ email, password }),
    });
  } catch (error) {
    // An unreachable API says nothing about the ACCOUNT, so it must not be read
    // as "unusable" — that would provision a permanent replacement over a
    // network blip. Treated as usable so the scenario proceeds and fails (or
    // passes) on its own terms.
    return { usable: true, detail: `could not reach the API (${(error as Error).message}) — assuming usable` };
  }

  if (!login.ok) return { usable: false, detail: `login answered HTTP ${login.status}` };

  const body = (await login.json().catch(() => ({}))) as {
    requireMfaSetup?: boolean;
    requiresMfa?: boolean;
    method?: string;
    challengeToken?: string;
  };

  if (body.requireMfaSetup) return { usable: true, detail: 'MFA is off — the forced-setup wall will enrol it' };
  if (!body.requiresMfa) return { usable: true, detail: 'login completed with no MFA challenge' };
  if (body.method !== 'totp') return { usable: true, detail: `challenges with "${body.method}" — readable over IMAP` };

  const secret = mfaSecretStore.loadSecret(email) ?? envSecret;
  if (!secret) return { usable: false, detail: 'enrolled on Authenticator and no TOTP secret is on record' };
  if (!body.challengeToken) return { usable: false, detail: 'enrolled on Authenticator but the login returned no challengeToken' };

  const verify = await fetch(`${API_BASE_URL}/api/auth/mfa/verify-login`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': API_KEY,
      authorization: `Bearer ${body.challengeToken}`,
    },
    body: JSON.stringify({ challengeToken: body.challengeToken, code: generateTotp(secret), method: 'totp' }),
  }).catch(() => null);

  if (!verify) return { usable: true, detail: 'could not reach the verify endpoint — assuming usable' };
  return verify.ok
    ? { usable: true, detail: 'enrolled on Authenticator and the stored secret satisfies it' }
    : { usable: false, detail: `enrolled on Authenticator but the stored secret is STALE (verify answered HTTP ${verify.status})` };
}

/** Letters only — the Add User wizard refuses digits in a name (see utils/rbacSlot.ts's slotLastName). */
const SLOT_LAST_NAME: Record<MfaSlot, string> = {
  main: 'PoolMain',
  emailmfa: 'PoolEmail',
  login: 'PoolLogin',
  switch: 'PoolSwitch',
  recovery: 'PoolRecovery',
};

/**
 * The account for `slot`: whatever is already on record, else a healthy
 * env-configured one, else a freshly provisioned one.
 *
 * Never returns a locked-out account, which is the guarantee the whole file
 * exists to provide.
 */
export async function resolvePoolAccount(page: Page, slot: MfaSlot): Promise<MfaAccount> {
  const existing = readRecord(slot);
  if (existing) {
    return { email: existing.email, password: existing.password, label: existing.email };
  }

  // ESTABLISHING A SLOT IS SERIALISED ACROSS PROCESSES, and this is not a
  // tidiness measure. `chromium-mfa` is fullyParallel with up to six workers, so
  // several scenarios of a cold slot start within moments of each other, all
  // read no record, and all provision — leaving duplicate accounts that this app
  // can NEVER delete. The same lock the scenarios use for accounts is reused
  // with a slot-scoped key (it takes an arbitrary string), and the record is
  // re-read after acquiring because the previous holder has almost certainly
  // just written it. Identical shape to the RBAC area's withSharedFixtureLock
  // double-check, for identical reasons.
  const lockKey = `mfa-pool-slot:${slot}`;
  await acquireMfaAccountLock(lockKey, `establishing MFA pool slot "${slot}"`);
  try {
    return await establishSlot(page, slot);
  } finally {
    releaseMfaAccountLock(lockKey);
  }
}

async function establishSlot(page: Page, slot: MfaSlot): Promise<MfaAccount> {
  const alreadyEstablished = readRecord(slot);
  if (alreadyEstablished) {
    console.log(`[MFA pool] slot "${slot}": established by another worker while waiting — reusing "${alreadyEstablished.email}"`);
    return {
      email: alreadyEstablished.email,
      password: alreadyEstablished.password,
      label: alreadyEstablished.email,
    };
  }

  const vars = ENV_VARS_BY_SLOT[slot];
  const envEmail = process.env[vars.email];
  const envPassword = process.env[vars.password];

  if (envEmail && envPassword) {
    const { usable, detail } = await probeAccountUsable(envEmail, envPassword, process.env[vars.secret]);
    if (usable) {
      console.log(`[MFA pool] slot "${slot}": adopting the configured account "${envEmail}" — ${detail}`);
      writeRecord({ slot, email: envEmail, password: envPassword, origin: 'adopted', recordedAt: Date.now() });
      return { email: envEmail, password: envPassword, label: envEmail };
    }
    console.log(
      `[MFA pool] slot "${slot}": the configured account "${envEmail}" is UNUSABLE — ${detail}. ` +
        `Provisioning a replacement. The old account stays on the tenant (this app cannot delete a user); ` +
        `clear ${vars.email} from .env once you are happy with the replacement.`
    );
  } else {
    console.log(`[MFA pool] slot "${slot}": no account configured (${vars.email}/${vars.password}) — provisioning one`);
  }

  const { account } = await provisionThrowawayMfaAccount(page, {
    // Short, greppable, and distinct from the rate-limit area's "rl" tag so a
    // human scanning the Users list can tell a durable pool account from a
    // single-scenario throwaway.
    emailTag: `mfap${slot}`,
    firstName: 'MfaPool',
    lastName: SLOT_LAST_NAME[slot],
    purpose: `The MFA "${slot}" pool slot`,
  });

  // Recorded IMMEDIATELY, before the account is handed to a scenario: it exists
  // on the tenant from this point and cannot be deleted, so losing the record
  // would strand it and provision another on the next run.
  writeRecord({ slot, email: account.email, password: account.password, origin: 'provisioned', recordedAt: Date.now() });
  console.log(`[MFA pool] slot "${slot}": provisioned and recorded "${account.email}"`);
  return account;
}

/**
 * Forgets a slot's account so the next run provisions a fresh one.
 *
 * The manual recovery lever this file promises — and the reason the record is a
 * plain file per slot rather than one combined store: recovering a single
 * bricked account is `rm auth/mfa-pool-<slot>.account.json`, with no risk of
 * taking the healthy ones with it.
 */
export function forgetPoolAccount(slot: MfaSlot): void {
  fs.rmSync(recordPath(slot), { force: true });
}
