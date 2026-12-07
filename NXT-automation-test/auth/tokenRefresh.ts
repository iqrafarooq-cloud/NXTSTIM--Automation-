import { request } from '@playwright/test';
import type { APIRequestContext, BrowserContext } from '@playwright/test';
import { jwtExpiryMs } from './sessionExpiry';

/**
 * Keeping an authenticated session ALIVE, rather than replacing it once it dies.
 *
 * ALL of this was measured live 2026-08-31 against the staging app, because the
 * previous model of this app's auth (documented in CLAUDE.md and encoded in
 * auth/sessionStore.ts's 15-minute policy cap) was wrong in ways that cost the
 * suite a full credentials + MFA login per scenario for most of a run:
 *
 *   1. THE AUTH IS ENTIRELY IN COOKIES ON THE API DOMAIN. A saved session's
 *      `origins` localStorage holds only the app's zustand UI-preference stores
 *      (`patient-store`, `invoice-store`, …) plus `nxtstim:ROLES` — NOT a single
 *      token. Decoded from a live session file: the only auth material is three
 *      cookies on `qa-nxtstim-api.azurewebsites.net` (`accessToken`,
 *      `refreshToken`, `nxt_seen`). A session snapshot with no cookies is
 *      therefore not a session at all, however many localStorage keys it has —
 *      see hasAuthCookies(), and see auth/sessionStore.ts for the poison-pill
 *      file that fact explains.
 *
 *   2. `accessToken` lives 15 MINUTES (`exp = iat + 15m`). This is the "session
 *      expires after 15 minutes" the devs quote, and it is real.
 *
 *   3. `refreshToken` lives 12 HOURS, absolute from login and NOT sliding: a
 *      refresh re-issues it with the SAME `exp` it already had. So 12h after
 *      login the session is genuinely, unrecoverably dead — but until then a
 *      15-minute-dead accessToken is a bookkeeping detail, not an expiry.
 *
 *   4. `POST /api/auth/refresh-token` mints a new 15-minute accessToken. Probed
 *      both ways: from inside a page (fetch, credentials:'include') and from
 *      Playwright's own request API. Both answer 200, and the new cookie lands
 *      in the calling context's cookie jar, so refreshing is a single cheap POST
 *      with no browser interaction and nothing for a test to wait on.
 *
 * The consequence, and the whole point of this file: a session only ever needs
 * ONE login per 12 hours. Everything between is a POST on a timer.
 */

/** The two cookies that ARE the session. `nxt_seen` is a UI flag, not auth. */
const ACCESS_COOKIE_NAME = 'accessToken';
const REFRESH_COOKIE_NAME = 'refreshToken';

type StorageState = Awaited<ReturnType<BrowserContext['storageState']>>;

/**
 * The app's API key, sent as `x-api-key` on every request the SPA makes.
 *
 * Captured live from the app's own traffic (`GET /api/users/me` carried it), and
 * it is a PUBLIC key: it ships inside the client bundle that any visitor
 * downloads, so it is a routing/identification header rather than a credential.
 * Recorded here because `POST /api/auth/refresh-token` refuses without it —
 * measured: cookies alone answer `401 {"message":"API key is required"}`, which
 * reads as an expired session and is nothing of the kind.
 *
 * Env-overridable so a different environment/tenant needs no code change.
 */
const API_KEY = process.env.NXT_API_KEY || 'api_sk_Lc92xYfNpRAwZmKvQXvT8rMdUNbE3qv7';

/** Fallback API origin, used only when a state carries no cookie to read it off. */
const FALLBACK_API_BASE_URL = process.env.API_BASE_URL || 'https://qa-nxtstim-api.azurewebsites.net';

/**
 * How often a session is refreshed while it is in use.
 *
 * 10 minutes against a 15-minute accessToken leaves 5 minutes of margin, so a
 * single failed refresh (a staging blip) does not cost the session — and a
 * failure is retried on REFRESH_RETRY_MS rather than waiting out the full
 * interval, because at 10 minutes a second consecutive miss WOULD pass 15.
 */
export const REFRESH_INTERVAL_MS = (Number(process.env.SESSION_REFRESH_MINUTES) || 10) * 60_000;

/** Fast retry after a failed refresh — see REFRESH_INTERVAL_MS. */
export const REFRESH_RETRY_MS = 60_000;

/**
 * Runway below which a session is refreshed BEFORE being handed to a scenario.
 *
 * This is the guard that makes the devs' 15 minutes a non-issue rather than a
 * bet: a restored snapshot is never allowed to start a scenario with less than
 * this much accessToken life left, so "the session expired mid-test" cannot
 * happen for want of a refresh that was already due. 5 minutes is comfortably
 * more than the longest single action in the suite (30s actionTimeout).
 */
export const MIN_ACCESS_RUNWAY_MS = (Number(process.env.SESSION_MIN_ACCESS_RUNWAY_MINUTES) || 5) * 60_000;

function findCookie(state: StorageState, name: string) {
  return (state.cookies || []).find((cookie) => cookie.name === name);
}

/**
 * Does this snapshot actually carry authentication material?
 *
 * The load-bearing question, because a cookie-less snapshot is indistinguishable
 * from a real one by every other measure (it has localStorage, a savedAt, an
 * expiresAt) and yet authenticates nothing. See auth/sessionStore.ts.
 */
export function hasAuthCookies(state: StorageState | undefined | null): boolean {
  if (!state) return false;
  return Boolean(findCookie(state, ACCESS_COOKIE_NAME) || findCookie(state, REFRESH_COOKIE_NAME));
}

/** When this snapshot's accessToken dies, or null if it carries none. */
export function accessTokenExpiryMs(state: StorageState): number | null {
  const cookie = findCookie(state, ACCESS_COOKIE_NAME);
  return cookie ? jwtExpiryMs(cookie.value) : null;
}

/** When this snapshot's refreshToken dies — the session's real, absolute ceiling. */
export function refreshTokenExpiryMs(state: StorageState): number | null {
  const cookie = findCookie(state, REFRESH_COOKIE_NAME);
  return cookie ? jwtExpiryMs(cookie.value) : null;
}

/** Milliseconds of accessToken life left, or null when there is no readable one. */
export function accessTokenRemainingMs(state: StorageState): number | null {
  const expiry = accessTokenExpiryMs(state);
  return expiry === null ? null : expiry - Date.now();
}

/**
 * True when this snapshot can still be revived by a refresh.
 *
 * Keyed on the refreshToken, deliberately NOT on the accessToken: an expired
 * accessToken is the normal state of any session older than 15 minutes and says
 * nothing about whether the session is usable.
 */
export function isRefreshable(state: StorageState): boolean {
  const expiry = refreshTokenExpiryMs(state);
  if (expiry === null) return false;
  return Date.now() < expiry;
}

/**
 * The API origin to send the refresh to, read off the session's own cookie.
 *
 * Derived rather than configured: the refreshToken cookie's `domain` IS the API
 * host (the app is served from a different origin entirely — BASE_URL is the
 * static site), so a session file always knows where it came from and pointing
 * the suite at another environment needs no new env var.
 */
export function apiBaseUrl(state?: StorageState): string {
  const cookie = state && (findCookie(state, REFRESH_COOKIE_NAME) || findCookie(state, ACCESS_COOKIE_NAME));
  if (cookie?.domain) {
    return `https://${cookie.domain.replace(/^\./, '')}`;
  }
  return FALLBACK_API_BASE_URL;
}

const REFRESH_PATH = '/api/auth/refresh-token';

/**
 * The outcome of one refresh attempt, WITH THE REASON IT FAILED.
 *
 * The reason is not a nicety. A refresher that logs only "refresh FAILED"
 * cannot distinguish a staging blip (retry and forget) from a REVOKED session
 * (every scenario is about to fail and the file should be dropped now) — and
 * those need opposite responses. Measured the hard way 2026-08-31: mid-run, six
 * session files began failing to refresh at once while scenarios started going
 * red, and the log said nothing beyond "FAILED", so the cause had to be inferred
 * from unrelated symptoms instead of read off the line that saw the status code.
 * Same rule as this repo's "an unreadable value must fail, never silently pass".
 */
interface RefreshOutcome {
  ok: boolean;
  detail: string;
}

async function postRefresh(api: APIRequestContext, baseUrl: string): Promise<RefreshOutcome> {
  try {
    const response = await api.post(`${baseUrl}${REFRESH_PATH}`, {
      headers: { 'x-api-key': API_KEY },
      // Bounded so a hung staging API cannot stall the refresher's whole timer
      // (or, for the per-context keep-alive, sit in the same event loop as a
      // running scenario) for the default two minutes.
      timeout: 20_000,
      failOnStatusCode: false,
    });
    if (response.ok()) return { ok: true, detail: `HTTP ${response.status()}` };

    // 401/403 here means the server has stopped honouring this refreshToken —
    // revoked, or the account's credentials/MFA enrolment changed under the run.
    // That is terminal for this session, not transient, and worth saying so.
    const terminal = response.status() === 401 || response.status() === 403;
    return {
      ok: false,
      detail:
        `HTTP ${response.status()}${terminal ? ' — the server has REVOKED this session (not transient; ' +
          'an MFA-method change or a password change does this), so it needs a fresh login' : ''}`,
    };
  } catch (error) {
    return { ok: false, detail: `request threw: ${(error as Error).message}` };
  }
}

/**
 * Refreshes a SNAPSHOT — no browser involved — returning the renewed state.
 *
 * Returns null when the snapshot cannot be revived (no cookies, refreshToken
 * past its 12h, or the server refused), which the caller must read as "this
 * session is finished, log in again" rather than retrying.
 *
 * The returned state keeps the ORIGINAL `origins` and takes only the refreshed
 * cookies. An APIRequestContext has no pages, so its own storageState() reports
 * no origins at all — swapping wholesale would silently wipe the app's persisted
 * zustand stores (saved grid filters and sort orders), changing app behaviour
 * for every later scenario as a side effect of a token refresh.
 */
export async function refreshStoredState(
  state: StorageState
): Promise<{ state: StorageState | null; detail: string }> {
  if (!hasAuthCookies(state)) return { state: null, detail: 'snapshot carries no auth cookies' };
  if (!isRefreshable(state)) {
    return { state: null, detail: "refreshToken is past its 12h ceiling — only a new login can fix this" };
  }

  const api = await request.newContext({ storageState: state });
  try {
    const outcome = await postRefresh(api, apiBaseUrl(state));
    if (!outcome.ok) return { state: null, detail: outcome.detail };

    const refreshed = await api.storageState();
    if (!hasAuthCookies(refreshed)) {
      return { state: null, detail: 'server answered OK but returned no auth cookies' };
    }
    return { state: { cookies: refreshed.cookies, origins: state.origins ?? [] }, detail: outcome.detail };
  } catch (error) {
    return { state: null, detail: `threw: ${(error as Error).message}` };
  } finally {
    await api.dispose().catch(() => undefined);
  }
}

/**
 * Refreshes a LIVE browser context in place.
 *
 * `context.request` shares the context's cookie jar, so the renewed accessToken
 * lands on the context itself and the pages already open on it simply keep
 * working — nothing navigates, nothing reloads, and no test is waiting on it.
 */
export async function refreshContextTokens(context: BrowserContext): Promise<boolean> {
  try {
    const state = await context.storageState();
    if (!hasAuthCookies(state) || !isRefreshable(state)) return false;
    const outcome = await postRefresh(context.request, apiBaseUrl(state));
    if (!outcome.ok) console.log(`[Auth] Context refresh failed: ${outcome.detail}`);
    return outcome.ok;
  } catch {
    return false;
  }
}

/**
 * Refreshes a context's tokens only if they are close to expiring.
 *
 * Used on the restore path, where the cost of a needless refresh is a wasted
 * round trip on every scenario and the cost of skipping a needed one is a
 * scenario that dies mid-flight.
 */
export async function ensureContextRunway(
  context: BrowserContext,
  label: string,
  minRunwayMs: number = MIN_ACCESS_RUNWAY_MS
): Promise<boolean> {
  let state: StorageState;
  try {
    state = await context.storageState();
  } catch {
    return false;
  }
  if (!hasAuthCookies(state)) return false;

  const remaining = accessTokenRemainingMs(state);
  if (remaining !== null && remaining > minRunwayMs) return true;

  const refreshed = await refreshContextTokens(context);
  console.log(
    refreshed
      ? `[Auth] Refreshed "${label}" before use (accessToken had ${remaining === null ? 'no readable' : Math.round(remaining / 1000) + 's'} runway)`
      : `[Auth] Could NOT refresh "${label}" before use — it will need a fresh login`
  );
  return refreshed;
}

/**
 * Keeps a live context's accessToken alive for as long as the context exists.
 *
 * A Node-side timer rather than an in-page `setInterval` (the shape
 * MonitoringPage.installActivityKeepAlive() uses for synthetic mouse moves) for
 * one decisive reason: an init script's interval is destroyed by every
 * navigation, so a scenario that navigates every few minutes would reset the
 * timer forever and never once refresh. This timer is bound to the CONTEXT's
 * lifetime, which is the thing whose cookies need to stay fresh.
 *
 * It does not pause test execution. The callback is one HTTP POST that touches
 * no page and holds no lock; it interleaves with the test's own awaits the same
 * way any concurrent promise does.
 *
 * Returns a stop function. Callers must call it before closing the context, or
 * the timer keeps firing against a dead context — harmless (every path catches)
 * but noisy, and it keeps the worker's event loop alive.
 */
export function startContextTokenKeepAlive(
  context: BrowserContext,
  label: string,
  intervalMs: number = REFRESH_INTERVAL_MS
): () => void {
  let stopped = false;
  let timer: NodeJS.Timeout;

  const schedule = (delayMs: number) => {
    timer = setTimeout(run, delayMs);
    // Never hold the worker process open just for a keep-alive.
    timer.unref?.();
  };

  const run = async () => {
    if (stopped) return;
    const ok = await refreshContextTokens(context);
    if (stopped) return;
    if (!ok) {
      // Distinguish "the context is gone" (normal, at scenario end) from "the
      // refresh failed" (worth retrying fast) without probing the context: a
      // closed context throws on storageState(), which refreshContextTokens
      // already swallowed, so simply retry — the next failure is equally cheap.
      schedule(REFRESH_RETRY_MS);
      return;
    }
    console.log(`[Auth] Keep-alive refreshed "${label}"`);
    schedule(intervalMs);
  };

  schedule(intervalMs);

  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

/**
 * startContextTokenKeepAlive() bound to the context's own lifetime.
 *
 * The convenience that matters: every caller would otherwise have to thread a
 * stop function through to wherever the context is closed (fixtures, steps, the
 * RBAC sweep's per-configuration contexts), and one forgotten call leaves a
 * timer firing at a dead context for the rest of the run.
 */
const keptAlive = new WeakSet<BrowserContext>();

export function attachTokenKeepAlive(context: BrowserContext, label: string): void {
  // Idempotent, because more than one layer legitimately wants to guarantee a
  // context is kept alive: createRoleContext() attaches on the way out, and
  // LoginPage attaches when it authenticates a context handed to it from
  // somewhere else. Two timers on one context would double the refresh traffic
  // and interleave writes for no benefit.
  if (keptAlive.has(context)) return;
  keptAlive.add(context);
  const stop = startContextTokenKeepAlive(context, label);
  context.once('close', stop);
}
