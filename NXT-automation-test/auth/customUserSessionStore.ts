import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import type { BrowserContext } from '@playwright/test';
import { computeSessionExpiry } from './sessionExpiry';
import { hasAuthCookies } from './tokenRefresh';
import { SESSION_DIR, readSessionFile, writeSessionFile, type StoredSessionFile } from './sessionFile';

/**
 * The same save/load/reuse-session mechanism as auth/sessionStore.ts, but keyed
 * by EMAIL ADDRESS instead of the fixed three-value `UserType` union.
 *
 * Kept as a separate module rather than generalising sessionStore.ts: that file
 * is on the hot path of every scenario in the suite and its `UserType` key is
 * what makes `auth/<role>.session.json` predictable enough for
 * configs/auth.setup.ts to pre-warm and for a human to delete when auth
 * misbehaves. Widening its key to `string` would quietly allow a typo'd role
 * name to create a brand-new session file instead of failing.
 *
 * Used by the RBAC permission-toggle sweep, which logs in as a QA user it
 * provisioned itself — an address generated at creation time, so never one of
 * the three `*_EMAIL` env roles.
 */

type StorageState = Awaited<ReturnType<BrowserContext['storageState']>>;

interface StoredUserSession extends StoredSessionFile {
  email: string;
  state: StorageState;
}

/**
 * A filesystem-safe, collision-free file name for an address.
 *
 * The readable prefix is for a human scanning `auth/`; the hash suffix is what
 * guarantees uniqueness, since sanitising punctuation alone would map
 * `qa+one@x.io` and `qa-one@x.io` onto the same file and silently hand one
 * user's cookies to the other.
 */
function sessionFilePath(email: string): string {
  const normalised = email.trim().toLowerCase();
  const readable = normalised.replace(/[^a-z0-9]+/g, '-').slice(0, 48).replace(/^-+|-+$/g, '');
  const digest = createHash('sha1').update(normalised).digest('hex').slice(0, 8);
  return path.join(SESSION_DIR, `user-${readable}-${digest}.session.json`);
}

/**
 * Persists a per-user session, refusing a snapshot that carries no auth cookies
 * — the same guard, for the same measured reason, as auth/sessionStore.ts's
 * saveSession(). Returns whether anything was written.
 */
export async function saveUserSession(email: string, context: BrowserContext): Promise<boolean> {
  const state = await context.storageState();

  if (!hasAuthCookies(state)) {
    console.log(
      `[Auth] REFUSING to save a session for "${email}" — the context holds no auth cookies, ` +
        `so the login did not actually succeed.`
    );
    return false;
  }

  const savedAt = Date.now();
  const stored: StoredUserSession = {
    email,
    savedAt,
    expiresAt: computeSessionExpiry(state, savedAt),
    state,
  };
  writeSessionFile(sessionFilePath(email), stored);
  return true;
}

/**
 * The per-email twin of saveRefreshedSessionState() — see that function in
 * auth/sessionStore.ts for why `savedAt` is carried through unchanged.
 */
export function saveRefreshedUserSessionState(email: string, state: StorageState, savedAt: number): void {
  const stored: StoredUserSession = {
    email,
    savedAt,
    expiresAt: computeSessionExpiry(state, savedAt),
    state,
  };
  writeSessionFile(sessionFilePath(email), stored);
}

export function loadValidUserSession(email: string): StoredUserSession | null {
  const stored = readSessionFile(sessionFilePath(email)) as StoredUserSession | null;
  if (!stored) return null;

  if (!hasAuthCookies(stored.state)) {
    console.log(`[Auth] Discarding "${email}" session — it carries no auth cookies`);
    clearUserSession(email);
    return null;
  }

  if (Date.now() >= stored.expiresAt) {
    clearUserSession(email);
    return null;
  }
  return stored;
}

export function clearUserSession(email: string): void {
  fs.rmSync(sessionFilePath(email), { force: true });
}
