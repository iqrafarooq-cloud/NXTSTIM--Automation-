import { test as setup } from '@playwright/test';
import { LoginPage } from '../pages/LoginPage';
import { UserType } from '../utils/MFA_util';
import { clearSession, loadValidSession, saveRefreshedSessionState, sessionRemainingMs } from '../auth/sessionStore';
import { roleTotpSecret } from '../auth/roleCredentials';
import { accessTokenRemainingMs, refreshStoredState } from '../auth/tokenRefresh';

// Roles that scenarios authenticate as. Each is provisioned into its own saved
// session file (auth/<role>.session.json) in a fresh context so that admin and
// nurse can later run side-by-side in separate contexts within one scenario.
const ROLES: UserType[] = ['Executive_Admin', 'Nurse'];

const minutes = (ms: number) => Math.round(ms / 60_000);

/**
 * WHAT THIS DOES NOW, AND WHY THE OLD RUNWAY CHECK IS GONE.
 *
 * It used to DISCARD any session with under 10 minutes left, on the reasoning
 * that a session dying mid-run costs every scenario in flight a full
 * credentials + MFA login. The reasoning was right; the remedy was aimed at the
 * wrong thing. A session was only ever short of runway because the store
 * capped its life at 15 minutes by policy — and the server honours it for 12
 * hours and will renew its 15-minute accessToken on request, without
 * credentials and without MFA (measured; see auth/tokenRefresh.ts).
 *
 * So setup no longer throws sessions away to avoid an expiry. It REFRESHES
 * them, which is the same one POST the run-long refresher
 * (auth/sessionRefresher.ts) then repeats every 10 minutes. A session with two
 * minutes left and a session minted a second ago are now equally good, and
 * neither costs a mailbox read.
 *
 * The refresh also doubles as the validity check, and a stricter one than
 * loading the app was: a 200 from the API means the server still honours this
 * refreshToken right now. That is why the fast path here launches no browser at
 * all — a reused session is a single HTTP round trip instead of a page load.
 */
for (const role of ROLES) {
  setup(`authenticate ${role}`, async ({ browser }) => {
    const stored = loadValidSession(role);

    if (stored) {
      const { state: refreshed, detail } = await refreshStoredState(stored.state);
      if (refreshed) {
        saveRefreshedSessionState(role, refreshed, stored.savedAt);
        const accessMs = accessTokenRemainingMs(refreshed);
        const sessionMs = sessionRemainingMs(role);
        console.log(
          `[Auth setup] "${role}" session refreshed without logging in — ` +
            `accessToken good for ${accessMs === null ? '?' : minutes(accessMs)} min, ` +
            `session until ${sessionMs === null ? '?' : new Date(Date.now() + sessionMs).toISOString()}`
        );
        return;
      }
      // The server refused it (revoked, or past the refreshToken's absolute 12h
      // ceiling). Drop it so the fresh login below starts from a clean slate
      // rather than fighting cookies the app has already stopped honouring.
      console.log(`[Auth setup] "${role}" saved session could not be refreshed (${detail}) — logging in fresh`);
      clearSession(role);
    }

    console.log(
      `[Auth setup] "${role}" needs a full login — MFA via ` +
        `${roleTotpSecret(role) ? 'authenticator/TOTP (no mailbox)' : 'an emailed code (mailbox poll)'}`
    );

    const context = await browser.newContext();
    const page = await context.newPage();
    const loginPage = new LoginPage(page);
    await loginPage.goToLoginPage();
    // Throws if the login did not actually reach the app, so a broken role fails
    // HERE — one scenario-free failure naming the role — instead of being
    // persisted as a session that every later scenario restores, fails on and
    // clears. See LoginPage.login()'s verify-before-save comment.
    await loginPage.login(role);
    await context.close();

    // State the deadline this run is working against. A run that DOES die on
    // session expiry is then diagnosable from the setup output alone.
    const runwayMs = sessionRemainingMs(role);
    console.log(
      runwayMs === null
        ? `[Auth setup] "${role}" authenticated but no session was persisted — every scenario will log in for itself`
        : `[Auth setup] "${role}" session valid until ${new Date(Date.now() + runwayMs).toISOString()} ` +
            `(${minutes(runwayMs)} min of runway)`
    );
  });
}
