import type { Browser } from '@playwright/test';
import { LoginPage } from '../pages/LoginPage';
import { SetPasswordPage } from '../pages/SetPasswordPage';
import { getActivationSecretFromEmail, resolveResetKey } from './MFA_util';
import { generateTestCredentials } from './rbacTestIdentity';
import { installAppAssetCache } from './appAssetCache';

/**
 * The mails that let a suite-created user in. Confirmed live 2026-09-29: for
 * custom roles and seeded Billing Officer they carry the OTP INLINE, in the
 * "One-Time Password (OTP): *…*" shape extractInitialPassword() reads; seeded
 * admin roles get a set-password LINK instead (handled below):
 *
 *   "Get Started"          -> "Get Started with Your NXTSTIM Account", sent when the user is created
 *   "Account Reactivation" -> "Account Reactivation", sent when an Inactive user is reactivated
 *
 * Matched on the subject rather than left to the default set-password matcher
 * because a reactivated user's inbox holds BOTH: the default matches "get
 * started" but not "Reactivation", so it would hand back the ORIGINAL — by then
 * revoked — OTP.
 */
/** The longest an activation step waits for its mail; see activateUserAccount(). */
export const ACTIVATION_MAIL_TIMEOUT_MS = 480000;

export const ACTIVATION_MAIL_SUBJECTS: Record<string, RegExp> = {
  // The link form (seeded admin roles) is the "Password Reset Request" mail
  // recorded 2026-08-18, so both kinds also accept that subject; `since` keeps
  // an older mail of either shape from being picked.
  'Get Started': /get started with your nxtstim account|password reset request|set (up )?your password/i,
  'Account Reactivation': /account reactivation|password reset request|set (up )?your password/i,
};

/**
 * Drives a user's first-time activation end to end, in a context of its own
 * so the admin's session is never touched:
 *
 *   OTP from the mail -> login -> forced /reset-password -> new password
 *     (or, for a set-password LINK: its key -> /reset-password on BASE_URL)
 *   -> /reset-success (does NOT authenticate) -> login with the new password.
 *
 * Returns the new password (and the OTP it was reached with, if any). `since` must be taken BEFORE the action that sent
 * the mail (creation / reactivation): it is what stops a re-activation from
 * picking up an older OTP to the same address.
 */
export async function activateUserAccount(
  browser: Browser,
  baseURL: string | undefined,
  email: string,
  options: { mail: string; since: Date }
): Promise<{ password: string; otp?: string }> {
  const subjectMatch = ACTIVATION_MAIL_SUBJECTS[options.mail];
  if (!subjectMatch) {
    throw new Error(`Unknown activation mail "${options.mail}" — expected one of: ${Object.keys(ACTIVATION_MAIL_SUBJECTS).join(', ')}`);
  }
  // 480s: measured 2026-09-29, the app SENT a seeded Monitoring Supervisor's
  // creation mail ~4.5 min after the user was created (twice in a row), and
  // one other mail took over 180s to arrive. Callers extend the test budget by
  // ACTIVATION_MAIL_TIMEOUT_MS so this ceiling cannot trip the 600s test timeout.
  const secret = await getActivationSecretFromEmail(email, { timeoutMs: ACTIVATION_MAIL_TIMEOUT_MS, since: options.since, subjectMatch });
  const { password } = generateTestCredentials();

  const context = await browser.newContext({ baseURL });
  await installAppAssetCache(context, baseURL);
  try {
    const page = await context.newPage();
    const loginPage = new LoginPage(page);
    if (secret.kind === 'otp') {
      const first = await loginPage.loginAsUser(email, secret.otp, { forceFresh: true });
      console.log(`[Verify] OTP login from the "${options.mail}" mail — Expected: "password-reset-required" Actual: "${first}"`);
      if (first !== 'password-reset-required') {
        throw new Error(`Logging in with the "${options.mail}" OTP gave "${first}" instead of forcing a password reset`);
      }
    } else {
      // The link's own destination is production; only its key is used, on
      // staging, which minted it.
      const key = await resolveResetKey(secret.trackerUrls);
      console.log(`[Reactivate] "${options.mail}" mail carried a set-password LINK — opening its key on ${baseURL}`);
      await page.goto(`/reset-password?key=${encodeURIComponent(key)}`, { waitUntil: 'domcontentloaded' });
      // Wait for the real form, not the URL: an expired or used key is first
      // served AT /reset-password and only then redirected to /link-expired,
      // so a URL check passes on a page that has no form.
      const onReset = await Promise.race([
        page.locator('input[name="confirmPassword"]').first().waitFor({ state: 'visible', timeout: 60000 }).then(() => true),
        page.waitForURL(/\/link-expired/i, { timeout: 60000 }).then(() => false),
      ]).catch(() => false);
      console.log(`[Verify] Set-password link — Expected: the reset screen Actual: "${onReset ? 'reset screen' : page.url()}"`);
      if (!onReset) throw new Error(`The "${options.mail}" set-password link did not open the reset screen (at ${page.url()})`);
    }
    await new SetPasswordPage(page).setPassword(password);
    const after = await loginPage.loginAsUser(email, password, { forceFresh: true });
    console.log(`[Verify] Login with the newly set password — Expected: "authenticated" Actual: "${after}"`);
    if (after !== 'authenticated') {
      throw new Error(`"${email}" could not log in with the password it just set (${after})`);
    }
  } finally {
    await context.close();
  }
  // The OTP is returned so a caller can prove it stops working once used or
  // superseded (it is undefined for a link-based activation).
  return { password, otp: secret.kind === 'otp' ? secret.otp : undefined };
}
