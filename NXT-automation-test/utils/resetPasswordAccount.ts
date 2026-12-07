import { Browser, BrowserContext, Page } from '@playwright/test';
import { randomUUID } from 'crypto';
import * as dotenv from 'dotenv';
import { LoginPage } from '../pages/LoginPage';
import { UsersPage } from '../pages/UsersPage';
import { createUniqueUser } from './createUniqueUser';
import { provisionThrowawayMfaAccount, type ThrowawayAccount } from './throwawayMfaAccount';
import { ResetPasswordPage } from '../pages/ResetPasswordPage';
import { getActivationFromEmail } from './MFA_util';
import { decodeResetKey, resolveResetKey } from './resetLink';

dotenv.config();

/**
 * A fully ACTIVATED throwaway account for the password-reset scenarios.
 *
 * WHY THESE SCENARIOS CANNOT SHARE AN ACCOUNT, measured 2026-09-01 against the
 * live API. `POST /api/auth/forgot-password` serves 3 requests per account
 * (answering `201 {"forgotPasswordAttemptCount":1|2|3}`) and then:
 *
 *   4th request  -> 400 "Too many attempts. Your account has been blocked.
 *                        please contact administration"
 *   5th onwards  -> 400 "Your account is suspended, please contact
 *                        support@nxtstim.com"
 *   and the account can no longer LOG IN AT ALL.
 *
 * So the resend-cap scenario does not merely consume a budget that refills - it
 * destroys the account it runs against, permanently, with no UI to undo it. The
 * app's own client-side copy ("Try again in 30 minutes") is misleading on this
 * point. Pointing any of this at ADMIN_EMAIL / SUPERVISOR_EMAIL / NURSE_EMAIL
 * would therefore break every other scenario in the suite for the rest of the
 * day, which is the same hazard utils/mfaAccounts.ts guards with
 * assertNotARoleAccount() - and the reason this area provisions instead of
 * configuring a durable `.env` account: even a dedicated one would survive
 * exactly one run of the cap scenario.
 *
 * WHY IT MUST BE ACTIVATED, also measured: a PENDING account (created but never
 * through its first forced reset) is refused by the same endpoint with
 * `400 "Your account is in pending state, please use the link provided in your
 * email to reset your password"`. A test that skipped activation would read that
 * refusal as the cap engaging, and would "pass" having proved nothing.
 * provisionThrowawayMfaAccount() already completes activation and verifies the
 * account authenticates, which is exactly the precondition needed here, so it is
 * reused rather than reimplemented.
 *
 * THE COST, stated plainly because it is permanent and shared: this app has no
 * way to delete a user, so every run leaves its accounts behind on the shared
 * tenant. They are named `<mailbox>+pw<hex>@…` with first name "PwReset" so a
 * human can filter for them, and release() deactivates them where it can - but
 * an account the cap scenario suspended cannot be logged into again by anyone.
 */
const RESET_ACCOUNT_NAMING = {
  emailTag: 'pw',
  firstName: 'PwReset',
  lastName: 'Throwaway',
  purpose: 'The password-reset scenarios',
} as const;

export type ResetPasswordAccount = ThrowawayAccount;

/**
 * Provisions and activates a throwaway account this scenario may spend freely.
 *
 * Returns the same `{ account, release }` shape as the MFA throwaway, so a
 * scenario's cleanup is identical.
 */
export async function provisionResetPasswordAccount(page: Page): Promise<ResetPasswordAccount> {
  return await provisionThrowawayMfaAccount(page, RESET_ACCOUNT_NAMING);
}

/**
 * An address that is definitely NOT registered, for the "unregistered email gets
 * the same generic response" half of the enumeration check.
 *
 * Deliberately NOT a "+"-alias of the shared mailbox: an alias would be
 * deliverable, and if some earlier run had ever registered that exact alias the
 * scenario would silently be testing the registered path instead. A per-call
 * UUID on a domain the app has no account on cannot collide.
 *
 * Measured, and it is what makes this half assertable at all: for an address with
 * no account the endpoint still answers `201 {"message":"Email sent
 * successfully","forgotPasswordAttemptCount":1}` and the count never advances -
 * the app deliberately does not distinguish, which is the anti-enumeration
 * behaviour under test.
 */
export function unregisteredEmailAddress(): string {
  const unique = Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  return `nxt-no-such-account-${unique}@example.com`;
}

/** A newly created account that has NOT been through its first forced reset. */
export interface PendingResetAccount {
  email: string;
  /** When creation was submitted, so a mailbox search can be anchored to THIS account's mail. */
  createdAt: Date;
  release: () => Promise<void>;
}

/**
 * Creates a user and stops there, deliberately leaving it in the Pending state.
 *
 * This is what the first-time-login scenarios need and what
 * provisionResetPasswordAccount() cannot give them: that one ACTIVATES the
 * account (completing the forced reset and verifying a login), which is exactly
 * the flow those scenarios are supposed to be exercising. Handing them an
 * already-activated account would make them assert an outcome the fixture had
 * already produced.
 *
 * ITS CLEANUP IS BEST-EFFORT AND USUALLY CANNOT SUCCEED, which is worth knowing
 * up front rather than discovering from a log line: a Pending row's menu offers
 * "Resend Email" where an Active row offers "Mark as Inactive", so an account
 * that was never activated cannot be deactivated through any UI path. These
 * accounts therefore accumulate on the shared tenant as Pending users. They are
 * named `<mailbox>+pw<hex>@…` / "PwReset Pending" so they can be filtered, and
 * that is the most that can be done about them.
 *
 * The creation + deactivation mechanics are a deliberate small duplication of
 * provisionThrowawayMfaAccount()'s, rather than a shared internal helper - the
 * same trade-off this repo already makes for the `toLetters()` copy in each
 * createUniqueX factory. The two differ in the one thing that matters (whether
 * activation happens), so a shared version would need a flag that changes its
 * whole meaning.
 */
export async function provisionPendingResetAccount(page: Page): Promise<PendingResetAccount> {
  const base = process.env.MAILBOX_EMAIL || process.env.ADMIN_EMAIL || '';
  const [local, domain] = base.split('@');
  if (!local || !domain) {
    throw new Error(
      'Cannot build a throwaway account address: MAILBOX_EMAIL (or ADMIN_EMAIL) is not set. ' +
        'The first-time-login scenarios create their own account and need its activation mail to be readable.'
    );
  }
  const email = `${local.split('+')[0]}+pw${randomUUID().replace(/-/g, '').slice(0, 10)}@${domain}`;

  const loginPage = new LoginPage(page);
  const usersPage = new UsersPage(page);

  /** Best-effort deactivation. Never throws - cleanup must not fail a green scenario. */
  const release = async (): Promise<void> => {
    try {
      await page.context().clearCookies().catch(() => undefined);
      await loginPage.login('Executive_Admin');
      await page.goto(`${process.env.BASE_URL}/users`, { waitUntil: 'domcontentloaded' });
      // 'Pending' FIRST, and the tab is not optional: this account is never
      // activated by design, so it sits on the Pending sub-tab - and the Users
      // list only searches within the selected tab, defaulting to Active. A
      // tab-blind search found nothing for every account and left them all
      // behind (measured 2026-09-01; the same trap
      // utils/permissionToggleChecks.ts documents for its own Pending fixture).
      let row: { id?: string; email?: string } | undefined;
      for (const tab of ['Pending', 'Active', 'Suspended'] as const) {
        await usersPage.openTab(tab).catch(() => undefined);
        await usersPage.searchInField('Email', email);
        const rows = await usersPage.collectAllRowsSettled();
        row = rows.find((candidate) => (candidate.email || '').toLowerCase() === email.toLowerCase());
        if (row?.id) break;
      }
      if (!row?.id) {
        console.log(`[ResetPassword] Could not find "${email}" on any status tab - it stays as it is`);
        return;
      }
      // A PENDING ROW CANNOT BE DEACTIVATED AT ALL, and that is the app, not a
      // failure here: its kebab menu offers "Resend Email" where an Active row
      // offers "Mark as Inactive" (confirmed live - see the row-menu comment in
      // pages/UsersPage.ts). So for an account this function deliberately never
      // activated, markUserInactive() correctly finds nothing to click. Logged as
      // the app limitation it is, rather than as "could not deactivate", which
      // reads like a broken cleanup and sent one reader looking for a bug.
      const done = await usersPage.markUserInactive(row.id);
      console.log(
        done
          ? `[ResetPassword] Deactivated "${email}"`
          : `[ResetPassword] "${email}" is still Pending, which offers no "Mark as Inactive" action - ` +
              `it stays on the tenant as a Pending user`
      );
    } catch (error) {
      console.log(
        `[ResetPassword] Cleanup of "${email}" failed (it stays as it is): ` +
          `${error instanceof Error ? error.message.split('\n')[0] : String(error)}`
      );
    }
  };

  console.log(`[ResetPassword] Creating a pending account "${email}" for the first-time-login scenarios`);
  const createdAt = new Date();
  await loginPage.login('Executive_Admin');
  await page.goto(`${process.env.BASE_URL}/users`, { waitUntil: 'domcontentloaded' });
  await usersPage.createUser({
    roles: 'Executive Admin',
    user: createUniqueUser({ email, firstName: 'PwReset', lastName: 'Pending' }),
  });

  return { email, createdAt, release };
}

// ===========================================================================
// A reset link the read-only scenarios can share
// ===========================================================================

/**
 * One live reset `key`, plus the account it was issued for.
 *
 * WHY THIS EXISTS. Reaching the "Create a New Password" form costs a
 * forgot-password request, and an account only has three of those before the
 * server suspends it permanently (see the header above). Splitting this area's
 * merged scenarios into one assertion each multiplied the number of scenarios
 * that need that form and never submit it - the submit-disabled contract alone
 * is three of them - and an account per scenario would leave three more
 * undeletable users on the shared tenant every run, for three checks that
 * change nothing about the account.
 *
 * A scenario that never SUBMITS leaves the account exactly as it found it, so
 * it does not need one of its own: what it needs is a key that is still inside
 * its 15-minute life. This hands out one, minting a fresh key only when the
 * banked one is running out and provisioning a fresh account only when the
 * previous one's three requests are spent.
 *
 * A scenario that DOES submit still gets its own account, and that is not
 * thrift being abandoned: submitting changes the account's password, and a
 * shared account whose password moved under a sibling scenario would fail that
 * sibling for reasons that have nothing to do with the app.
 */
export interface SharedReadOnlyResetLink {
  /** The account the key belongs to, in the shape ResetPasswordScenarioState wants. */
  account: { email: string; password: string };
  /** A reset `key` with runway left on it. */
  key: string;
}

export interface SharedReadOnlyResetLinkSource {
  /** A still-valid key, minting or re-provisioning as needed. */
  acquire(): Promise<SharedReadOnlyResetLink>;
  /** Deactivates whatever account is held and closes the context. Never throws. */
  release(): Promise<void>;
}

/**
 * How much life a banked key must still have before it is handed to a scenario.
 *
 * The key is validated ON LOAD and these scenarios only ever load the form, so
 * strictly they need it alive for one navigation. Five minutes is the margin
 * over that: the check happens at the START of a scenario whose remaining setup
 * (a page load against shared staging, the app's own redirects) can
 * legitimately take a minute, and a key that dies between the check and the
 * navigation lands on /link-expired - which reads as a revocation defect rather
 * than as a stale fixture.
 */
const SHARED_KEY_MIN_RUNWAY_MS = 5 * 60 * 1000;

/**
 * The documented life of a forgot-password `key`, used ONLY when the token's
 * own `exp` claim cannot be read.
 *
 * Not a silent default: an unreadable expiry is logged where it happens.
 * Assuming the documented 15 minutes is safer than assuming the key is already
 * dead (which would spend a request from a budget of three on every acquire)
 * and safer than assuming it is immortal.
 */
const ASSUMED_KEY_LIFETIME_MS = 15 * 60 * 1000;

export function createSharedReadOnlyResetLinkSource(options: {
  browser: Browser;
  baseURL?: string;
}): SharedReadOnlyResetLinkSource {
  // WORKER-SCOPED STATE, held in memory and never persisted - the same shape
  // the RBAC area's QA session uses, for the same reasons. Playwright never
  // runs two scenarios at once in one worker, so this needs no lock; and
  // nothing survives the process, so a crashed run can never hand the next one
  // a key it cannot validate or an attempt count it cannot trust. The price is
  // that the sharing is per WORKER rather than per run: N workers that run one
  // of these scenarios provision N accounts, not one.
  let context: BrowserContext | null = null;
  let workerPage: Page | null = null;
  let held: ResetPasswordAccount | null = null;
  let key: string | null = null;
  let keyExpiresAt: Date | null = null;
  let requestsSpent = 0;

  const ownPage = async (): Promise<Page> => {
    if (workerPage) return workerPage;
    // Its own context rather than the scenario's `page`: this account outlives
    // every scenario that borrows it, and release() has to be able to
    // deactivate it at worker teardown, by which time a test-scoped page is
    // closed and its captured release() would only ever log a failure.
    context = await options.browser.newContext({ baseURL: options.baseURL });
    workerPage = await context.newPage();
    return workerPage;
  };

  const retireAccount = async (): Promise<void> => {
    const account = held;
    held = null;
    key = null;
    keyExpiresAt = null;
    requestsSpent = 0;
    if (!account) return;
    await account.release().catch(() => undefined);
  };

  const mintKey = async (): Promise<void> => {
    const page = await ownPage();
    const email = (held as ResetPasswordAccount).account.email;
    const resetPage = new ResetPasswordPage(page);
    await resetPage.openForgotPasswordFromLogin();
    const submittedAt = new Date();
    const answer = await resetPage.requestResetCapturingResponse(email);
    // Counted BEFORE the outcome is judged. A refused request still counts
    // against the server's budget as far as this code can know, and
    // over-counting costs one extra account while under-counting costs the
    // account itself - the fourth request suspends it permanently.
    requestsSpent += 1;
    if (!answer.reachedCheckEmail) {
      throw new Error(
        `The shared read-only reset request for "${email}" did not reach /check-email ` +
          `(status=${answer.status}, server=${JSON.stringify(answer.serverMessage)}). That account has now ` +
          `spent ${requestsSpent} of ${ResetPasswordPage.MAX_RESET_ATTEMPTS} requests.`
      );
    }
    const activation = await getActivationFromEmail(email, {
      timeoutMs: 240_000,
      // The same small clock-skew buffer readNewestResetKey() uses.
      since: new Date(submittedAt.getTime() - 20_000),
    });
    if (!activation.link) {
      throw new Error(
        `The reset mail for the shared read-only account "${email}" carried no link, so there is no key to ` +
          `share (shape=${activation.otp ? 'inline OTP' : 'neither an OTP nor a link'}).`
      );
    }
    key = await resolveResetKey(activation.link);
    const decoded = decodeResetKey(key);
    if (decoded.expiresAt) {
      keyExpiresAt = decoded.expiresAt;
    } else {
      keyExpiresAt = new Date(submittedAt.getTime() + ASSUMED_KEY_LIFETIME_MS);
      console.log(
        `[ResetPassword] The shared reset key for "${email}" has an unreadable "exp" claim - assuming the ` +
          `documented ${ASSUMED_KEY_LIFETIME_MS / 60000}-minute life from ${submittedAt.toISOString()}`
      );
    }
    console.log(
      `[ResetPassword] Shared read-only reset key minted for "${email}" ` +
        `(request ${requestsSpent}/${ResetPasswordPage.MAX_RESET_ATTEMPTS}, expires ${keyExpiresAt.toISOString()})`
    );
  };

  return {
    async acquire(): Promise<SharedReadOnlyResetLink> {
      const banked = held;
      if (banked && key && keyExpiresAt && keyExpiresAt.getTime() - Date.now() > SHARED_KEY_MIN_RUNWAY_MS) {
        return { account: { email: banked.account.email, password: banked.account.password }, key };
      }
      // The budget is exclusive: three requests are served and the FOURTH
      // suspends the account for good, so this must never be allowed to reach
      // it. A spent account is retired (deactivated) and replaced instead.
      if (held && requestsSpent >= ResetPasswordPage.MAX_RESET_ATTEMPTS) {
        console.log(
          `[ResetPassword] The shared read-only account has spent all ` +
            `${ResetPasswordPage.MAX_RESET_ATTEMPTS} of its reset requests - retiring it and provisioning another`
        );
        await retireAccount();
      }
      if (!held) {
        held = await provisionResetPasswordAccount(await ownPage());
        requestsSpent = 0;
        key = null;
        keyExpiresAt = null;
        console.log(`[ResetPassword] Shared read-only account: "${held.account.email}"`);
      }
      await mintKey();
      const ready = held as ResetPasswordAccount;
      return {
        account: { email: ready.account.email, password: ready.account.password },
        key: key as string,
      };
    },

    async release(): Promise<void> {
      // Best-effort, exactly like every other cleanup in this area: this app
      // cannot delete a user, so the most that can be done is deactivate, and a
      // failure here must never turn a green worker red.
      try {
        await retireAccount();
      } catch (error) {
        console.log(
          `[ResetPassword] Cleanup of the shared read-only account failed (it stays as it is): ` +
            `${error instanceof Error ? error.message.split('\n')[0] : String(error)}`
        );
      }
      await context?.close().catch(() => undefined);
      context = null;
      workerPage = null;
    },
  };
}
