import * as fs from 'fs';
import * as path from 'path';
import type { BrowserContext } from '@playwright/test';
import { UserType } from '../utils/MFA_util';
import { computeSessionExpiry } from './sessionExpiry';
import { hasAuthCookies } from './tokenRefresh';
import { SESSION_DIR, readSessionFile, writeSessionFile, type StoredSessionFile } from './sessionFile';

// Mirrors whatever shape BrowserContext.storageState() actually returns
// (cookies + per-origin localStorage) instead of hand-rolling one that could
// drift from Playwright's own type.
type StorageState = Awaited<ReturnType<BrowserContext['storageState']>>;

interface StoredSession extends StoredSessionFile {
  userType: UserType;
  state: StorageState;
}

function sessionFilePath(userType: UserType): string {
  return path.join(SESSION_DIR, `${userType}.session.json`);
}

/**
 * One-time notice that SESSION_TTL_MINUTES no longer does anything.
 *
 * It used to be the binding constraint on every session in the suite, so an
 * .env that still sets it is describing behaviour the code no longer has — and
 * silently ignoring a knob someone deliberately set is how a reader concludes
 * the fix did not work. See auth/sessionExpiry.ts for what replaced it
 * (SESSION_MAX_AGE_MINUTES, unset by default) and why.
 */
let legacyTtlWarned = false;
function warnIfLegacyTtlSet(): void {
  if (legacyTtlWarned || !process.env.SESSION_TTL_MINUTES) return;
  legacyTtlWarned = true;
  console.log(
    `[Auth] Ignoring SESSION_TTL_MINUTES=${process.env.SESSION_TTL_MINUTES} — superseded. ` +
      `A session is now trusted until its own refreshToken expires (12h from login) and is kept ` +
      `alive by auth/sessionRefresher.ts. Set SESSION_MAX_AGE_MINUTES only to cap that deliberately.`
  );
}

/**
 * Snapshots the browser context's cookies/localStorage for `userType` to disk so
 * the next run can skip credentials + MFA entirely.
 *
 * REFUSES TO WRITE A SNAPSHOT THAT CARRIES NO AUTH COOKIES, and that guard is
 * the fix for a measured, silent, expensive bug. This app keeps its entire
 * session in cookies on the API domain; a snapshot's localStorage holds only the
 * app's zustand UI-preference stores (see auth/tokenRefresh.ts). LoginPage.login()
 * called this unconditionally at the end of its flow, without ever confirming the
 * login had actually succeeded — so a login that failed for any reason (a stale
 * password, an MFA code that did not land, a "trust this device" prompt that ate
 * the click) persisted a file with 19 localStorage keys and ZERO cookies.
 *
 * That file then passed every validity check there was, because validity was
 * savedAt + TTL and had nothing to do with whether the session authenticated
 * anything. Every scenario restored it, failed to reach the app, cleared it, and
 * paid a full credentials + MFA login — and the next one did it again. Found
 * live 2026-08-31: auth/Nurse.session.json was in exactly this state, so every
 * Nurse scenario in the suite was doing a full mailbox-polling login while the
 * logs said a session was available.
 *
 * Returns whether it persisted anything, so a caller that cares (auth.setup.ts)
 * can report a failed login as a failure instead of as a successful save.
 */
export async function saveSession(userType: UserType, context: BrowserContext): Promise<boolean> {
  warnIfLegacyTtlSet();
  const state = await context.storageState();

  if (!hasAuthCookies(state)) {
    console.log(
      `[Auth] REFUSING to save a session for "${userType}" — the context holds no auth cookies, ` +
        `so the login did not actually succeed. Not writing a file that would fail every restore.`
    );
    return false;
  }

  const savedAt = Date.now();
  const stored: StoredSession = {
    userType,
    savedAt,
    expiresAt: computeSessionExpiry(state, savedAt),
    state,
  };
  writeSessionFile(sessionFilePath(userType), stored);
  return true;
}

/**
 * Replaces a role's saved state with an already-refreshed one, keeping the
 * ORIGINAL savedAt.
 *
 * Used by auth/sessionRefresher.ts. savedAt is preserved on purpose: it records
 * when the session was LOGGED IN, which is what the refreshToken's absolute 12h
 * ceiling is measured from, so stamping it forward on each refresh would make a
 * session look younger than the server considers it.
 */
export function saveRefreshedSessionState(userType: UserType, state: StorageState, savedAt: number): void {
  const stored: StoredSession = {
    userType,
    savedAt,
    expiresAt: computeSessionExpiry(state, savedAt),
    state,
  };
  writeSessionFile(sessionFilePath(userType), stored);
}

/**
 * Returns the saved session for `userType`, or null if there isn't one, it
 * failed to parse, or it's past its expiry.
 *
 * A snapshot with no auth cookies is rejected AND deleted even if it looks
 * unexpired — see saveSession() for the file that made this necessary. Guarding
 * on read as well as on write matters because such a file may already be on
 * disk from before that guard existed.
 */
export function loadValidSession(userType: UserType): StoredSession | null {
  warnIfLegacyTtlSet();
  const file = sessionFilePath(userType);
  const stored = readSessionFile(file) as StoredSession | null;
  if (!stored) return null;

  if (!hasAuthCookies(stored.state)) {
    console.log(`[Auth] Discarding "${userType}" session — it carries no auth cookies`);
    clearSession(userType);
    return null;
  }

  if (Date.now() >= stored.expiresAt) {
    clearSession(userType);
    return null;
  }
  // The app authenticates on the accessToken/refreshToken cookies (confirmed live 2026-09-29).
  // A snapshot without them is not a session at all - one was saved after a failed login and every
  // scenario reusing it landed on the login form - so it is discarded, forcing a real login.
  const names = new Set((stored.state?.cookies ?? []).map((cookie) => cookie.name));
  if (!names.has('accessToken') && !names.has('refreshToken')) {
    console.log(`[Auth] Discarding the saved "${userType}" session: it holds no accessToken/refreshToken cookie`);
    clearSession(userType);
    return null;
  }
  return stored;
}

export function clearSession(userType: UserType): void {
  fs.rmSync(sessionFilePath(userType), { force: true });
}

/**
 * Milliseconds of life left in `userType`'s saved session, or null when there is
 * no valid saved session at all.
 *
 * With the deadline now following the refreshToken (auth/sessionExpiry.ts) this
 * reads ~11.75h for a session minted moments ago, rather than the 15 minutes it
 * used to. That is the fix, not a bug in the reading: the number it reports is
 * how long the SERVER will keep honouring the session, and the refresher
 * (auth/sessionRefresher.ts) is what keeps the tokens inside it fresh enough to
 * use for that whole window.
 */
export function sessionRemainingMs(userType: UserType): number | null {
  const stored = loadValidSession(userType);
  return stored ? stored.expiresAt - Date.now() : null;
}
