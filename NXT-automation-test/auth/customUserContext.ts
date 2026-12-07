import type { Browser, BrowserContext } from '@playwright/test';
import { loadValidUserSession } from './customUserSessionStore';
import { attachTokenKeepAlive, ensureContextRunway } from './tokenRefresh';
import { LoginPage } from '../pages/LoginPage';

export interface CustomUserCredentials {
  email: string;
  password: string;
}

/**
 * A browser context authenticated as an arbitrary email/password pair — the
 * per-user twin of auth/roleContext.ts's createRoleContext().
 *
 * `forceFresh` is why this exists as more than a convenience wrapper. The RBAC
 * toggle sweep changes a role's permissions between logins, and a reused session
 * still carries the PREVIOUS permission set: reusing one would report the old
 * capabilities as though the change had never happened, which is a false pass in
 * exactly the case the sweep is built to detect. So the sweep asks for a fresh
 * context per configuration, and only the initial provisioning run benefits from
 * the saved-session fast path.
 *
 * Throws rather than returning a half-usable context when the user still needs
 * to set a password — that is a provisioning step (pages/SetPasswordPage.ts),
 * not something to paper over here.
 */
export async function createUserContext(
  browser: Browser,
  credentials: CustomUserCredentials,
  baseURL?: string,
  options: { forceFresh?: boolean } = {}
): Promise<BrowserContext> {
  const { forceFresh = false } = options;
  const { email, password } = credentials;

  if (!forceFresh) {
    const stored = loadValidUserSession(email);
    if (stored) {
      const restored = await browser.newContext({ baseURL, storageState: stored.state });
      // Safe for the RBAC sweep despite its whole premise being "a reused
      // session reports stale permissions": the accessToken's payload is only
      // {email, sub, iat, exp, aud, iss} (decoded live) — it carries no roles or
      // permissions, so the server re-evaluates them per request and a refresh
      // cannot resurrect a permission set. `forceFresh` remains the knob that
      // governs session REUSE; this only governs token freshness.
      if (await ensureContextRunway(restored, email)) {
        attachTokenKeepAlive(restored, email);
        return restored;
      }
      console.log(`[Auth] "${email}" saved session could not be renewed — logging in fresh`);
      await restored.close().catch(() => undefined);
    }
  }

  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  const loginPage = new LoginPage(page);
  const result = await loginPage.loginAsUser(email, password, { forceFresh });
  if (result === 'password-reset-required') {
    await context.close();
    throw new Error(
      `"${email}" is still on the forced password-reset screen — its stored password is not usable yet. ` +
        `Provision it through SetPasswordPage first (the activation OTP expires 2 days after creation).`
    );
  }
  await page.close();
  attachTokenKeepAlive(context, email);
  return context;
}
