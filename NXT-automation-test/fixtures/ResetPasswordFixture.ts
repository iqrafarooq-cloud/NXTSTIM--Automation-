import { test as base } from 'playwright-bdd';
import { ResetPasswordPage } from '../pages/ResetPasswordPage';
import {
  createSharedReadOnlyResetLinkSource,
  type SharedReadOnlyResetLinkSource,
} from '../utils/resetPasswordAccount';

type ResetPasswordFixtures = {
  resetPasswordPage: ResetPasswordPage;
};

type ResetPasswordWorkerFixtures = {
  /**
   * One reset link, shared by every scenario in this area that needs the
   * "Create a New Password" form but never submits it.
   *
   * WORKER-SCOPED, and lazy: constructing the source costs nothing, and the
   * account behind it is provisioned by the first `acquire()` that actually
   * needs a key. That laziness is load-bearing rather than thrifty - this app
   * cannot delete a user, so an account must only ever be created on proof of
   * need, the same rule utils/rbacSlot.ts follows for its QA identities.
   *
   * Teardown deactivates the account, which is why the source owns a context of
   * its own: an account that outlives every scenario that borrowed it cannot be
   * cleaned up through a test-scoped page, because that page is closed by then.
   */
  sharedReadOnlyResetLink: SharedReadOnlyResetLinkSource;
};

export const test = base.extend<ResetPasswordFixtures, ResetPasswordWorkerFixtures>({
  resetPasswordPage: async ({ page }, use) => {
    // Deliberately no installActivityKeepAlive() here, unlike MfaFixture and
    // RbacFixture. The app's 5.1-second mouse-inactivity logout is a feature of
    // the AUTHENTICATED shell, and every screen this area drives
    // (/login, /forgot-password, /check-email, /reset-password, /link-expired,
    // /reset-success) is unauthenticated - there is no session for it to end.
    // The scenarios that DO log in (verifying the new password works, and the old
    // one does not) go through LoginPage, which does its own waiting.
    //
    // One consequence worth knowing: the resend-cooldown scenario idles for a
    // real 60 seconds on /check-email with no interaction, which would be well
    // past that budget if the timer applied here. It does not, and it was
    // measured not to - the countdown ran to zero and the control became
    // clickable with no session dialog appearing.
    await use(new ResetPasswordPage(page));
  },

  sharedReadOnlyResetLink: [
    async ({ browser }, use) => {
      // BASE_URL read from the environment rather than from Playwright's own
      // `baseURL` fixture, for the reason RbacFixture records: `baseURL` is a
      // test-scoped option and a worker-scoped fixture may not depend on one.
      const source = createSharedReadOnlyResetLinkSource({
        browser,
        baseURL: process.env.BASE_URL || undefined,
      });
      await use(source);
      await source.release();
    },
    { scope: 'worker' },
  ],
});
