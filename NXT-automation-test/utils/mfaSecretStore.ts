import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';

/**
 * On-disk store for the two secrets an MFA scenario cannot re-read from the UI.
 *
 * The app shows each of these EXACTLY ONCE, at activation time:
 *   - the Authenticator App's TOTP secret (the QR / manual-entry string);
 *   - the ten backup recovery codes.
 *
 * Both are then needed later — a scenario that has to DISABLE Authenticator MFA
 * must present a valid TOTP for it, and the backup-code scenarios must present a
 * real issued code. A scenario that starts against an account already carrying
 * Authenticator MFA from an earlier run therefore has no way back in unless the
 * previous run wrote the secret down. That is what this file is for; it is not a
 * cache.
 *
 * Keyed by EMAIL, and stored next to the session files in `auth/` for the same
 * reason those live there: it is per-account authentication material, it is
 * gitignored (`auth/*.mfa.json`), and a human debugging a wedged account looks
 * in one place. Deliberately NOT `testData/` — that folder is entirely
 * untracked, which is right for generated data but it is also where this repo's
 * one silent fresh-clone breakage came from (see CLAUDE.md's Known repo quirks),
 * so anything path-sensitive stays out of it.
 */

export interface StoredMfaSecrets {
  email: string;
  updatedAt: number;
  /** Base32 TOTP secret captured from the Authenticator App setup screen. */
  totpSecret?: string;
  /** Backup recovery codes still believed unused — takeRecoveryCode() pops from here. */
  recoveryCodes?: string[];
  /** Codes this suite has already spent, kept only so a failure can say so. */
  usedRecoveryCodes?: string[];
}

const STORE_DIR = path.join(__dirname, '..', 'auth');

/**
 * Same readable-prefix + hash-suffix scheme as auth/customUserSessionStore.ts:
 * the prefix is for a human scanning the folder, the hash is what guarantees
 * `qa+one@x.io` and `qa-one@x.io` cannot collapse onto one file and hand one
 * account's TOTP secret to the other.
 */
function storeFilePath(email: string): string {
  const normalised = email.trim().toLowerCase();
  const readable = normalised.replace(/[^a-z0-9]+/g, '-').slice(0, 48).replace(/^-+|-+$/g, '');
  const digest = createHash('sha1').update(normalised).digest('hex').slice(0, 8);
  return path.join(STORE_DIR, `mfa-${readable}-${digest}.mfa.json`);
}

function read(email: string): StoredMfaSecrets {
  const file = storeFilePath(email);
  if (!fs.existsSync(file)) return { email, updatedAt: 0 };
  try {
    return JSON.parse(fs.readFileSync(file, 'utf-8')) as StoredMfaSecrets;
  } catch {
    // A truncated/half-written file is worse than no file: it would make every
    // later read throw. Treat it as empty and let the caller re-capture.
    console.log(`[MFA store] Unreadable store for "${email}" — treating it as empty`);
    return { email, updatedAt: 0 };
  }
}

function write(stored: StoredMfaSecrets): void {
  fs.mkdirSync(STORE_DIR, { recursive: true });
  fs.writeFileSync(storeFilePath(stored.email), JSON.stringify({ ...stored, updatedAt: Date.now() }, null, 2));
}

export function saveSecret(email: string, secret: string): void {
  const stored = read(email);
  if (stored.totpSecret === secret) return;
  // A NEW secret means a new activation, which invalidates the previous
  // activation's recovery codes server-side. Dropping them here keeps
  // takeRecoveryCode() from handing out a code the app has already forgotten —
  // which would fail as "invalid backup code" and read as an app defect.
  write({ email, updatedAt: 0, totpSecret: secret, recoveryCodes: [], usedRecoveryCodes: [] });
}

export function loadSecret(email: string): string | null {
  return read(email).totpSecret ?? null;
}

export function saveRecoveryCodes(email: string, codes: string[]): void {
  if (!codes.length) return;
  const stored = read(email);
  write({ ...stored, email, recoveryCodes: [...codes], usedRecoveryCodes: [] });
}

export function loadRecoveryCodes(email: string): string[] {
  return read(email).recoveryCodes ?? [];
}

/**
 * Pops one unused recovery code, moving it to `usedRecoveryCodes`.
 *
 * Recovery codes are strictly single-use, so handing the same one out twice
 * would fail the SECOND scenario against a completely correct app. Returns null
 * when the set is exhausted so the caller can say "regenerate first" rather than
 * submitting an empty string.
 */
export function takeRecoveryCode(email: string): string | null {
  const stored = read(email);
  const remaining = [...(stored.recoveryCodes ?? [])];
  const code = remaining.shift();
  if (!code) return null;
  write({
    ...stored,
    email,
    recoveryCodes: remaining,
    usedRecoveryCodes: [...(stored.usedRecoveryCodes ?? []), code],
  });
  return code;
}

export function clearMfaSecrets(email: string): void {
  fs.rmSync(storeFilePath(email), { force: true });
}
