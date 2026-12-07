import type { BrowserContext } from '@playwright/test';

type StorageState = Awaited<ReturnType<BrowserContext['storageState']>>;

/**
 * How long a saved session (auth/*.session.json) may be trusted.
 *
 * Shared by auth/sessionStore.ts and auth/customUserSessionStore.ts, which keep
 * their own save/load/clear because their KEYS differ (UserType vs email) — but
 * "when does this session die" is one server-side fact, and two copies of it
 * drift the moment the app changes its token policy.
 *
 * THE NUMBERS THIS ANSWERS, measured live 2026-08-31 by decoding a real saved
 * session and probing the refresh endpoint (see auth/tokenRefresh.ts for the
 * probes and for the mechanism that acts on them):
 *
 *   accessToken   exp = iat + 15 minutes   <- what the devs mean by "15 minutes"
 *   refreshToken  exp = iat + 12 hours     <- the session's real ceiling
 *   both cookies' own `Expires` attribute = 24 hours (i.e. a LIE, twice over)
 *
 * WHY THE DEADLINE FOLLOWS THE REFRESH TOKEN AND NOT THE 15 MINUTES. Both facts
 * are true and they are not in conflict: the accessToken really does die after
 * 15 minutes, and `POST /api/auth/refresh-token` really does mint a new one from
 * the refreshToken without credentials and without MFA (measured 200, twice, by
 * two different transports). So 15 minutes is the interval at which a session
 * must be REFRESHED, not the age at which it must be THROWN AWAY. Treating it as
 * the latter — which is what this file's own SESSION_TTL_MINUTES cap used to do —
 * deleted a session the server would have honoured for another 11 hours and 45
 * minutes, and charged every scenario that started afterwards a full credentials
 * + email-MFA login. That was the single largest source of mid-run failures in
 * this suite: the mailbox those logins poll is its most failure-prone
 * dependency, and a long run was leaning on it dozens of times instead of twice.
 *
 * The 15 minutes is honoured by MECHANISM instead of by pessimism, in two
 * layers, so a scenario can never be handed a dead token:
 *   - auth/sessionRefresher.ts re-refreshes every session FILE every 10 minutes
 *     for the whole run, so a restore is always of a recent snapshot;
 *   - auth/tokenRefresh.ts's ensureContextRunway() refreshes on the restore path
 *     when a snapshot has under 5 minutes left, and
 *     startContextTokenKeepAlive() keeps a long scenario's own context alive.
 *
 * The refreshToken is the ceiling, and it is ABSOLUTE, not sliding: refreshing
 * re-issues it with the SAME expiry it already had (confirmed live — a refresh
 * moved accessToken 13:56 -> 14:09 and left refreshToken's exp untouched at
 * 01:41 the next morning), so a session dies 12 hours after LOGIN no matter how
 * busy it stays. It is also not single-use — restoring the same snapshot a
 * second time after another context had already refreshed it worked, which is
 * what makes one session file safe to share across fullyParallel workers.
 *
 * Reading it off the token rather than off .env means the suite tracks whatever
 * the server actually issues: if the refresh window moves to 1 hour, sessions
 * start expiring in an hour with nothing to edit and nothing to re-measure.
 */

/** The cookie carrying the credential that revives an expired session. */
const REFRESH_COOKIE_NAME = 'refreshToken';

/**
 * Safety margin held back from the refreshToken's own expiry.
 *
 * Sized to exceed the longest a single scenario may run (`timeout: 600_000` in
 * configs/playwright.config.ts), because the deadline is checked when a scenario
 * STARTS: without a margin wider than one scenario, a session could pass the
 * check with two minutes left and die halfway through the very scenario it was
 * handed to, which is the exact failure this whole rework exists to remove.
 */
const EXPIRY_SAFETY_MARGIN_MS = (Number(process.env.SESSION_EXPIRY_MARGIN_MINUTES) || 15) * 60_000;

/**
 * OPTIONAL local cap on a session's age, in minutes.
 *
 * Unset by default, and it should stay unset: it exists only so a future
 * environment that revokes sessions earlier than its own refreshToken claims can
 * be accommodated without a code change. Setting it re-introduces exactly the
 * cost documented above, in proportion to how low it is set.
 *
 * NB the old `SESSION_TTL_MINUTES` is deliberately NOT read here — see
 * warnIfLegacyTtlSet() in auth/sessionStore.ts.
 */
const MAX_AGE_MS = Number(process.env.SESSION_MAX_AGE_MINUTES) > 0
  ? Number(process.env.SESSION_MAX_AGE_MINUTES) * 60_000
  : null;

/**
 * The `exp` claim of a JWT, in ms, or null for anything that isn't one.
 *
 * Deliberately signature-blind: this reads a claim to decide when to stop
 * trusting a token locally, it does not authenticate anything.
 */
export function jwtExpiryMs(value: string): number | null {
  const parts = value.split('.');
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(
      Buffer.from(parts[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf-8')
    );
    return typeof payload.exp === 'number' && payload.exp > 0 ? payload.exp * 1000 : null;
  } catch {
    return null;
  }
}

/**
 * When a session snapshot taken at `savedAt` stops being usable.
 *
 * Order of authority: the refresh token's own `exp` (the server's word, less the
 * safety margin), then the earliest real cookie expiry (for an app that stops
 * issuing one), then the optional SESSION_MAX_AGE_MINUTES cap.
 *
 * A snapshot with no refresh token is treated as ALREADY EXPIRED rather than as
 * "valid for the default TTL". That inverts the old behaviour deliberately: the
 * old rule handed a cookie-less snapshot a full TTL of apparent validity, which
 * is how `auth/Nurse.session.json` came to be trusted while containing no
 * authentication material at all (see auth/sessionStore.ts).
 */
export function computeSessionExpiry(state: StorageState, savedAt: number): number {
  const cookies = state.cookies || [];

  const refreshExpiry = cookies
    .filter((cookie) => cookie.name === REFRESH_COOKIE_NAME)
    .map((cookie) => jwtExpiryMs(cookie.value))
    .find((expiry): expiry is number => expiry !== null);

  const cap = MAX_AGE_MS === null ? Infinity : savedAt + MAX_AGE_MS;

  if (refreshExpiry !== undefined) {
    return Math.min(cap, refreshExpiry - EXPIRY_SAFETY_MARGIN_MS);
  }

  // No refresh token to read. If the app still sets a dated cookie, take the
  // earliest; otherwise this snapshot cannot be revived and is worthless.
  const cookieExpiries = cookies
    .map((cookie) => cookie.expires)
    .filter((expires): expires is number => typeof expires === 'number' && expires > 0)
    .map((expires) => expires * 1000);
  if (!cookieExpiries.length) return savedAt;

  return Math.min(cap, Math.min(...cookieExpiries) - EXPIRY_SAFETY_MARGIN_MS);
}
