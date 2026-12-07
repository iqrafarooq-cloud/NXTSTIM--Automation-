import { test as base } from 'playwright-bdd';
import { MfaPage } from '../pages/MfaPage';
import { installActivityKeepAlive } from '../utils/activityKeepAlive';

type MfaFixtures = {
  mfaPage: MfaPage;
};

export const test = base.extend<MfaFixtures>({
  mfaPage: async ({ page, context }, use) => {
    // The "user copies recovery codes to clipboard" scenario reads the clipboard
    // back through navigator.clipboard, which Chromium blocks without an
    // explicit grant — and it fails as an EMPTY clipboard rather than as a
    // permission error, so without this the assertion would look like an app
    // defect. Granted here rather than in the step so the permission is in place
    // before the first navigation. Best-effort: a browser that does not know
    // these permission names must not fail every MFA scenario.
    await context.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {});

    // MFA scenarios are the longest-idling in the suite: reading a code means
    // polling IMAP for up to two minutes with no interaction at all, which is
    // ~24× the app's ~5.1s mouse-inactivity budget. Measured consequence, not a
    // precaution — the session died mid-scenario and a "Session Ended — Your
    // session has expired. Please log in again." MuiDialog was left sitting over
    // the login page, intercepting the Log In click until it timed out. The
    // failure named the submit button, so it read as a broken selector rather
    // than an expired session. Installed before the first navigation, as
    // addInitScript requires (same placement as RbacFixture's).
    await installActivityKeepAlive(page);

    await use(new MfaPage(page));
  },
});
