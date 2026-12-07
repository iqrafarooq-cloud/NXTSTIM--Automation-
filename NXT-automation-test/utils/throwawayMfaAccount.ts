import { Page } from '@playwright/test';
import { randomUUID } from 'crypto';
import * as dotenv from 'dotenv';
import { LoginPage } from '../pages/LoginPage';
import { UsersPage } from '../pages/UsersPage';
import { SetPasswordPage } from '../pages/SetPasswordPage';
import { createUniqueUser } from './createUniqueUser';
import { getActivationFromEmail } from './MFA_util';
// Shared with the password-reset area. Was a private copy here until its
// un-retried fetch turned a click-tracker connection reset into a failed
// provisioning step - see utils/resetLink.ts.
import { resolveResetKey } from './resetLink';
import type { MfaAccount } from './mfaAccounts';

dotenv.config();

/**
 * A brand-new app account, provisioned mid-run, for the rate-limit scenarios.
 *
 * Those scenarios exist to EXHAUST an account's hourly verify budget, so they
 * can only produce a meaningful result against an account whose budget is
 * untouched. Measured 2026-08-31: with a shared account they report
 * `0/5 requests served before the cap engaged` on every run inside the hour
 * following the previous one - the suite failing its own premise, saying nothing
 * about the app, and unfixable by any timeout because the budget is simply gone.
 *
 * A fresh account per scenario removes the constraint entirely: the cap is per
 * ACCOUNT (confirmed - a newly created account measured a clean 10/10 while
 * another was fully throttled), so a new one always starts cold.
 *
 * THE COST, stated plainly because it is permanent: this app has no way to
 * DELETE a user - the row menu offers only "Mark as Inactive" - so every run
 * leaves its throwaway accounts behind on the shared tenant, deactivated but
 * present. They are named so they are obvious and filterable
 * (`<mailbox>+rl<hex>@…`, first name "RateLimit"), and release() deactivates
 * them, but nothing here can remove them.
 *
 * SINCE 2026-09-01 this also serves the password-reset area, which needs the same
 * thing for a different reason: its scenarios spend an account's forgot-password
 * budget, and the 4th request SUSPENDS the account permanently (measured - see
 * pages/ResetPasswordPage.ts). Only the NAMING is parameterised
 * (ThrowawayAccountNaming); the provisioning sequence is identical and is left as
 * the single implementation rather than copied, because it encodes half a dozen
 * hard-won facts about the activation mail's two shapes, the forced reset, and
 * the fact that a reset does not authenticate. See utils/resetPasswordAccount.ts
 * for that caller.
 */

/** Every throwaway account gets this, so a human can identify them in the list. */
const THROWAWAY_FIRST_NAME = 'RateLimit';
const THROWAWAY_LAST_NAME = 'Throwaway';

/**
 * Password for every throwaway account. Not a secret worth configuring: the
 * account lives for one scenario, holds no data, and is deactivated afterwards.
 */
const THROWAWAY_PASSWORD = 'StrongPass1234!';

/**
 * How a caller other than the rate-limit scenarios labels the account it asks
 * for.
 *
 * Every field defaults to the rate-limit naming, so the original single-purpose
 * call is unchanged. The reason to override them is NOT cosmetic: the accounts
 * this provisions can never be deleted (this app offers no delete for a user),
 * so the only thing that lets a human find and audit the ones a given feature
 * area left behind is that they are named for it. Reusing the "rl…"/"RateLimit"
 * naming from a different area would quietly destroy that.
 */
export interface ThrowawayAccountNaming {
  /** Short tag embedded in the "+"-alias, e.g. `rl` -> `mailbox+rl<hex>@…`. */
  emailTag?: string;
  firstName?: string;
  lastName?: string;
  /** Overrides the durable password the account ends up with. */
  password?: string;
  /**
   * Role(s) to create the account with. Defaults to 'Executive Admin', which is
   * what the rate-limit and password-reset callers want - they only need an
   * account that can log in, and the widest role is the one least likely to be
   * refused by a wizard step.
   *
   * Overridden by the RBAC sweep, whose QA user must hold the ONE custom role
   * whose permissions that sweep flips (see utils/rbacQaIdentity.ts). That is
   * also why this is a parameter rather than a second copy of this function: the
   * activation sequence below encodes half a dozen measured facts about the
   * mail's two shapes and the forced reset, and the role is the only thing the
   * RBAC caller actually needed to change.
   */
  roles?: string | string[];
  /** Named in the error when MAILBOX_EMAIL is missing, so it says who needed it. */
  purpose?: string;
}

/** A "+"-alias of the shared mailbox, so the activation mail is readable over IMAP. */
function throwawayAddress(tag: string, purpose: string): string {
  const base = process.env.MAILBOX_EMAIL || process.env.ADMIN_EMAIL || '';
  const [local, domain] = base.split('@');
  if (!local || !domain) {
    throw new Error(
      'Cannot build a throwaway account address: MAILBOX_EMAIL (or ADMIN_EMAIL) is not set. ' +
        `${purpose} provisions its own account and needs its activation mail to be readable.`
    );
  }
  // Short hex rather than a full UUID: it only has to be unique, and the Users
  // grid truncates long addresses.
  const unique = randomUUID().replace(/-/g, '').slice(0, 10);
  return `${local.split('+')[0]}+${tag}${unique}@${domain}`;
}

export interface ThrowawayAccount {
  account: MfaAccount;
  /** Deactivates the account. Best-effort: never throws, because cleanup must not fail a green scenario. */
  release: () => Promise<void>;
}

export async function provisionThrowawayMfaAccount(
  page: Page,
  naming: ThrowawayAccountNaming = {}
): Promise<ThrowawayAccount> {
  const {
    emailTag = 'rl',
    firstName = THROWAWAY_FIRST_NAME,
    lastName = THROWAWAY_LAST_NAME,
    password: durablePassword = THROWAWAY_PASSWORD,
    roles = 'Executive Admin',
    purpose = 'The rate-limit scenarios',
  } = naming;
  const email = throwawayAddress(emailTag, purpose);
  const loginPage = new LoginPage(page);
  const usersPage = new UsersPage(page);

  /** Best-effort deactivation. Never throws - cleanup must not fail a scenario. */
  const deactivate = async (): Promise<void> => {
    try {
      await page.context().clearCookies().catch(() => undefined);
      await loginPage.login('Executive_Admin');
      await page.goto(`${process.env.BASE_URL}/users`, { waitUntil: 'domcontentloaded' });
      // TAB-BLIND SEARCH WAS A BUG, measured 2026-09-01: this reported
      // "Could not find ... to deactivate" for EVERY account and silently left
      // them all active. The Users list only searches within whichever status
      // sub-tab is selected and lands on "Active" by default (the same trap
      // utils/permissionToggleChecks.ts documents for its Pending fixture), so an
      // account that finished provisioning on a different tab - and any account
      // whose provisioning failed part-way, which is exactly when cleanup matters
      // most - was invisible to it. Each candidate tab is searched in turn.
      let row: { id?: string; email?: string } | undefined;
      for (const tab of ['Active', 'Pending', 'Suspended'] as const) {
        await usersPage.openTab(tab).catch(() => undefined);
        await usersPage.searchInField('Email', email);
        const rows = await usersPage.collectAllRowsSettled();
        row = rows.find((candidate) => (candidate.email || '').toLowerCase() === email.toLowerCase());
        if (row?.id) break;
      }
      if (!row?.id) {
        console.log(`[Throwaway] Could not find "${email}" on any status tab to deactivate - it stays active`);
        return;
      }
      const done = await usersPage.markUserInactive(row.id);
      console.log(`[Throwaway] ${done ? 'Deactivated' : 'Could not deactivate'} "${email}"`);
    } catch (error) {
      console.log(
        `[Throwaway] Cleanup of "${email}" failed (it stays active): ` +
          `${error instanceof Error ? error.message.split('\n')[0] : String(error)}`
      );
    }
  };

  console.log(`[Throwaway] Creating a fresh account "${email}" for ${purpose.toLowerCase()}`);
  const createdAt = Date.now();
  await loginPage.login('Executive_Admin');
  await page.goto(`${process.env.BASE_URL}/users`, { waitUntil: 'domcontentloaded' });
  await usersPage.createUser({
    roles,
    user: createUniqueUser({ email, firstName, lastName }),
  });

  // PAST THIS POINT THE USER EXISTS, and everything below can still fail - the
  // activation mail, the reset form, the verifying login. Each of those failures
  // used to strand an account that can never be used and can never be deleted,
  // so from here the work is wrapped and a failure deactivates before rethrowing.
  try {
    const activation = await getActivationFromEmail(email, {
      timeoutMs: 180_000,
      since: new Date(createdAt - 60_000),
    });

    if (activation.otp) {
      // Inline-OTP shape: logging in with it lands on the forced reset, which
      // does NOT authenticate - a second login with the new password follows.
      const first = await loginPage.loginAsUser(email, activation.otp, { forceFresh: true });
      if (first !== 'password-reset-required') {
        throw new Error(`Expected "${email}" to be sent to a forced password reset, got "${first}"`);
      }
      await new SetPasswordPage(page).setPassword(durablePassword);
    } else {
      // The app bounces an AUTHENTICATED visitor off /reset-password to the
      // dashboard, and creating the user left this context logged in as
      // Executive_Admin - so the session has to go before the reset URL opens or
      // the form never renders. (Clearing it is also what makes the app raise
      // its "Session Ended" dialog over the reset screen; SetPasswordPage
      // dismisses that itself.)
      await page.context().clearCookies().catch(() => undefined);
      const key = await resolveResetKey(activation.link as string);
      await page.goto(`${process.env.BASE_URL}/reset-password?key=${encodeURIComponent(key)}`, {
        waitUntil: 'domcontentloaded',
      });
      await new SetPasswordPage(page).setPassword(durablePassword);
    }

    const authenticated = await loginPage.loginAsUser(email, durablePassword, { forceFresh: true });
    if (authenticated !== 'authenticated') {
      throw new Error(`Provisioned "${email}" but it does not authenticate with its new password ("${authenticated}")`);
    }
  } catch (error) {
    await deactivate();
    throw error;
  }

  console.log(`[Throwaway] Ready: "${email}" (cold verify budget)`);
  return {
    account: { email, password: durablePassword, label: email },
    release: deactivate,
  };
}
