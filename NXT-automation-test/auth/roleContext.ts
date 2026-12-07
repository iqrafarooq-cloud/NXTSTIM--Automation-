import type { Browser, BrowserContext } from '@playwright/test';
import { UserType } from '../utils/MFA_util';
import { loadValidSession } from './sessionStore';
import { attachTokenKeepAlive, ensureContextRunway } from './tokenRefresh';
import { LoginPage } from '../pages/LoginPage';
import { installAppAssetCache } from '../utils/appAssetCache';

/**
 * Returns a browser context already authenticated as `userType`, each role in
 * its OWN context so admin and nurse can act in the same scenario without
 * sharing cookies.
 *
 * Reuses a saved session (cookies + localStorage) when one is still valid —
 * that's the fast path and what the `setup` project warms up ahead of the run.
 * If no valid session exists it self-heals: opens a throwaway page, performs a
 * full credentials + MFA login (which persists the session for next time), then
 * hands back the now-authenticated context.
 *
 * TWO THINGS HAPPEN HERE THAT DID NOT BEFORE, and together they are what makes
 * "the session expired mid-test" impossible rather than unlikely:
 *
 *   - the restored context is brought UP TO RUNWAY before the scenario touches
 *     it (ensureContextRunway), so a snapshot whose 15-minute accessToken is
 *     nearly spent is renewed here — one ~300ms POST — instead of expiring three
 *     steps into the scenario and taking it down;
 *   - a keep-alive is attached for the context's lifetime, so a scenario that
 *     runs longer than the token does (the care-code and RBAC sweeps routinely
 *     do) keeps working. It is an HTTP POST on a timer, so nothing pauses.
 */
export async function createRoleContext(
  browser: Browser,
  userType: UserType,
  baseURL?: string
): Promise<BrowserContext> {
  const stored = loadValidSession(userType);
  if (stored) {
    // storageState accepts the cookies+origins object directly, so the session
    // is applied before the first navigation — no login page ever renders.
    const context = await browser.newContext({ baseURL, storageState: stored.state });
    await installAppAssetCache(context, baseURL);

    if (await ensureContextRunway(context, userType)) {
      attachTokenKeepAlive(context, userType);
      return context;
    }

    // The snapshot could not be renewed (refreshToken past its 12h, or the
    // server refused it). Fall through to a real login rather than hand back a
    // context that will fail on its first assertion — and discard this one, or
    // its stale cookies keep the login form from ever rendering.
    console.log(`[Auth] "${userType}" saved session could not be renewed — logging in fresh`);
    await context.close().catch(() => undefined);
  }

  const context = await browser.newContext({ baseURL });
  await installAppAssetCache(context, baseURL);
  const page = await context.newPage();
  const loginPage = new LoginPage(page);
  await loginPage.goToLoginPage();
  await loginPage.login(userType);
  await page.close();
  attachTokenKeepAlive(context, userType);
  return context;
}
