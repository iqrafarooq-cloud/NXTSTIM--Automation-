import { createBdd, DataTable } from 'playwright-bdd';
import { test } from '../fixtures/merge';
import type { PatientContext, ResetPasswordScenarioState } from '../fixtures/PatientFixture';
import { ResetPasswordPage } from '../pages/ResetPasswordPage';
import {
  provisionResetPasswordAccount,
  provisionPendingResetAccount,
  unregisteredEmailAddress,
  type PendingResetAccount,
} from '../utils/resetPasswordAccount';
import { getActivationFromEmail, waitForMailSubject } from '../utils/MFA_util';
import { resolveResetKey, decodeResetKey } from '../utils/resetLink';

const { Given, When, Then, Before, After } = createBdd(test, { tags: '@ResetPassword' });

/**
 * The self-service password-reset area: /forgot-password, /check-email,
 * /link-expired, /reset-password?key=…, /reset-success, and the first-login
 * forced reset.
 *
 * READ pages/ResetPasswordPage.ts's header before changing anything here. The
 * one fact that governs the whole file: `POST /api/auth/forgot-password` serves
 * three requests per account and the FOURTH permanently suspends it, so every
 * scenario provisions and spends its own throwaway account and none of them may
 * ever touch a role account.
 *
 * Assertions live on the page object as verifyX() methods, per this repo's
 * conventions - the steps below are thin and mostly exist to move data between
 * the page object and `patientContext.resetPassword`.
 */

/**
 * Accounts provisioned this scenario, released in the After hook.
 *
 * Module-level for the same reason steps/MFA.ts's `activeThrowaway` is: release()
 * must run even when the scenario threw before its state was usable. Safe because
 * Playwright never interleaves two scenarios' steps in one worker process, and
 * both are reset at the start of every scenario.
 */
let activeAccount: { release: () => Promise<void> } | null = null;
let activePendingAccount: PendingResetAccount | null = null;

/**
 * What the server answered each of the enumeration scenario's two
 * forgot-password requests with.
 *
 * Module-level rather than on `patientContext` because
 * `ResetPasswordScenarioState` (fixtures/PatientFixture.ts) is shared with every
 * other feature area and this is a single-scenario handoff between a `When` and
 * its own `Then` - the case CLAUDE.md explicitly sanctions a module-level `let`
 * for. Safe for the same reason it is safe in steps/Clinic.ts and
 * steps/Monitoring_Nurse.ts: Playwright never interleaves two scenarios' steps
 * in one worker process, and both are cleared at the start of every scenario.
 */
let registeredResetResponse: { status: number | null; serverMessage: string | null } | null = null;
let unregisteredResetResponse: { status: number | null; serverMessage: string | null } | null = null;

Before({ tags: '@ResetPassword' }, async ({ patientContext }) => {
  activeAccount = null;
  activePendingAccount = null;
  registeredResetResponse = null;
  unregisteredResetResponse = null;
  // Created empty rather than lazily, so a step that reads it gets a clear
  // "nothing has provisioned an account yet" instead of an undefined deref.
  patientContext.resetPassword = { resetKeys: [], attemptsSpent: 0 };
});

After({ tags: '@ResetPassword' }, async () => {
  // Best-effort and never rethrowing: this app cannot DELETE a user, so the most
  // cleanup can do is deactivate. An account the cap scenario suspended cannot be
  // logged into by anyone again, which is inherent to what that scenario tests.
  const pending = activePendingAccount;
  const account = activeAccount;
  activePendingAccount = null;
  activeAccount = null;
  if (pending) await pending.release();
  if (account) await account.release();
});

/** The scenario's reset state, or a message naming the only way it can be missing. */
function resetState(patientContext: PatientContext): ResetPasswordScenarioState {
  if (!patientContext.resetPassword) {
    throw new Error(
      'No password-reset scenario state - the `@ResetPassword` Before hook did not run. Every feature file in ' +
        'features/Parallel/ResetPassword/ must carry the @ResetPassword tag at feature level (it provisions the ' +
        'throwaway account and registers its cleanup).'
    );
  }
  return patientContext.resetPassword;
}

/** The account this scenario provisioned, or a message saying which Given was missed. */
function account(patientContext: PatientContext): { email: string; password: string } {
  const state = resetState(patientContext);
  if (!state.account) {
    throw new Error(
      'This scenario has no throwaway account - it needs the Given "a throwaway account for password reset ' +
        'scenarios exists" before any step that acts on one.'
    );
  }
  return state.account;
}

/**
 * Reads the newest reset link out of the mailbox and banks its `key`.
 *
 * Anchored to `since` - the moment the request was submitted - for the reason
 * CLAUDE.md records against LoginPage: with the default 5-minutes-ago lookback,
 * a mailbox that also holds this scenario's PREVIOUS reset mail hands back the
 * older one, and the app then correctly rejects a superseded token while the
 * failure blames the reset screen. The revocation scenario deliberately holds two
 * live links at once, so this is not a theoretical risk here.
 */
async function readNewestResetKey(
  patientContext: PatientContext,
  email: string,
  since: Date
): Promise<string> {
  const state = resetState(patientContext);
  const activation = await getActivationFromEmail(email, {
    timeoutMs: 240_000,
    // Small buffer for clock skew between this machine and the mail server.
    since: new Date(since.getTime() - 20_000),
  });

  let key: string;
  if (activation.link) {
    key = await resolveResetKey(activation.link);
  } else if (activation.otp) {
    // The inline-OTP shape carries no link. That is a legitimate mail shape for
    // an ACTIVATION, but a forgot-password reset must produce a link - say so
    // rather than failing later on an empty key.
    throw new Error(
      `The reset mail for "${email}" carried an inline OTP but no link, so there is no reset "key" to open. ` +
        `That is the activation mail's shape, not a password-reset mail's.`
    );
  } else {
    throw new Error(`Found a mail for "${email}" but it carried neither a reset link nor an OTP`);
  }

  const decoded = decodeResetKey(key);
  console.log(
    `[ResetPassword] Reset key for "${email}" - subject account: ${decoded.email ?? 'unreadable'}, ` +
      `expires: ${decoded.expiresAt?.toISOString() ?? 'unreadable'}`
  );
  state.resetKeys = [...(state.resetKeys ?? []), key];
  return key;
}

// ===========================================================================
// Account provisioning
// ===========================================================================

Given('a throwaway account for password reset scenarios exists', async ({ page, patientContext }) => {
  const provisioned = await provisionResetPasswordAccount(page);
  activeAccount = provisioned;
  const state = resetState(patientContext);
  state.account = { email: provisioned.account.email, password: provisioned.account.password };
  state.oldPassword = provisioned.account.password;
  console.log(`[ResetPassword] Scenario account: "${provisioned.account.email}"`);
});

Given('the admin has just created a new user account', async ({ page, patientContext }) => {
  const pending = await provisionPendingResetAccount(page);
  activePendingAccount = pending;
  const state = resetState(patientContext);
  state.account = { email: pending.email, password: '' };
  state.lastRequestAt = pending.createdAt;
});

// ===========================================================================
// Forgot Password screen
// ===========================================================================

Given('the user opens the Forgot Password screen from the login page', async ({ resetPasswordPage }) => {
  await resetPasswordPage.openForgotPasswordFromLogin();
});

/**
 * Walks every malformed address in the table against one loaded screen.
 *
 * Banks each row's outcome and fails ONCE at the end, so a run reports all four
 * rows rather than stopping at the first - the same "bank every observation,
 * report together" shape the RBAC sweep and the care-code checks use, and the
 * reason a table is worth more here than four sibling scenarios.
 */
Then(
  'each of these malformed email addresses is rejected and cannot be submitted:',
  async ({ resetPasswordPage }, table: DataTable) => {
    const failures: string[] = [];
    for (const row of table.hashes()) {
      const email = row.email;
      const expected = row.expected_error;
      await resetPasswordPage.enterEmail(email);
      try {
        await resetPasswordPage.verifyEmailValidationError(expected);
        await resetPasswordPage.verifyRequestNotSubmitted();
      } catch (error) {
        failures.push(`"${email}": ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`);
      }
    }
    if (failures.length) {
      throw new Error(
        `${failures.length} of ${table.hashes().length} malformed addresses did not behave as expected:\n  - ` +
          failures.join('\n  - ')
      );
    }
  }
);

When('the user requests a password reset for the throwaway account', async ({ resetPasswordPage, patientContext }) => {
  const state = resetState(patientContext);
  const submittedAt = new Date();
  const answer = await resetPasswordPage.requestResetCapturingResponse(account(patientContext).email);
  state.lastRequestAt = submittedAt;
  state.attemptsSpent = (state.attemptsSpent ?? 0) + 1;
  // Banked so the enumeration scenario's Then has a REGISTERED response to hold
  // the unregistered one against. It has to be captured by this action step
  // rather than by the "a password reset email is received" Then that used to
  // follow it: that assertion is now its own scenario, so in the enumeration
  // scenario it no longer runs at all.
  registeredResetResponse = { status: answer.status, serverMessage: answer.serverMessage };
  console.log(
    `[ResetPassword] Request ${state.attemptsSpent} - status=${answer.status}, ` +
      `server=${JSON.stringify(answer.serverMessage)}`
  );
});

When('the user requests a password reset for an unregistered email address', async ({ resetPasswordPage }) => {
  const address = unregisteredEmailAddress();
  const answer = await resetPasswordPage.requestResetCapturingResponse(address);
  // Banked so the comparison step can relate the two responses to each other.
  // NOT on `state.capServerMessage`, which it used to also write: that field
  // means "the server's answer to the request that hit the CAP" and is read by a
  // different scenario entirely, so writing an unregistered-address response
  // into it only ever risked a confusing read.
  unregisteredResetResponse = { status: answer.status, serverMessage: answer.serverMessage };
  console.log(
    `[ResetPassword] Unregistered "${address}" - status=${answer.status}, ` +
      `server=${JSON.stringify(answer.serverMessage)}`
  );
});

When("the user requests a password reset using the throwaway account's email in upper case", async ({ resetPasswordPage, patientContext }) => {
  const state = resetState(patientContext);
  const submittedAt = new Date();
  // Only the LOCAL part is upper-cased. The domain is left alone deliberately:
  // domains are case-insensitive by RFC and the app lower-cases them anyway, so
  // upper-casing it would test nothing, while the local part is where a
  // case-sensitive lookup bug would actually live.
  const email = account(patientContext).email;
  const [local, domain] = email.split('@');
  const address = `${local.toUpperCase()}@${domain}`;
  const answer = await resetPasswordPage.requestResetCapturingResponse(address);
  state.lastRequestAt = submittedAt;
  state.attemptsSpent = (state.attemptsSpent ?? 0) + 1;
  // Logged for the same reason the lower-case twin's sibling steps log theirs: the app answers
  // an unmatched address with the SAME account-neutral 201 as a matched one (that is the
  // anti-enumeration behaviour this area documents), so if the mail never arrives, the server's
  // own answer is the only evidence separating "case-insensitive lookup is broken" from "the
  // mail was slow". Without it the failure names only the mailbox.
  console.log(
    `[ResetPassword] Request ${state.attemptsSpent} (UPPER-CASED local part "${address}") - ` +
      `status=${answer.status}, server=${JSON.stringify(answer.serverMessage)}`
  );
});

When("the user requests a password reset using the throwaway account's email in lower case", async ({ resetPasswordPage, patientContext }) => {
  const state = resetState(patientContext);
  const submittedAt = new Date();
  const address = account(patientContext).email.toLowerCase();
  const answer = await resetPasswordPage.requestResetCapturingResponse(address);
  state.lastRequestAt = submittedAt;
  state.attemptsSpent = (state.attemptsSpent ?? 0) + 1;
  console.log(
    `[ResetPassword] Request ${state.attemptsSpent} (lower-cased "${address}") - ` +
      `status=${answer.status}, server=${JSON.stringify(answer.serverMessage)}`
  );
});

Then('the generic reset confirmation screen is shown', async ({ resetPasswordPage }) => {
  await resetPasswordPage.verifyGenericResetConfirmation();
});

Then('the response for the unregistered email is indistinguishable from the registered one', async ({ resetPasswordPage }) => {
  // The screen half plus the SERVER half. What the anti-enumeration requirement
  // actually turns on is that the endpoint did not answer differently either -
  // measured, an address with no account still gets a 201 - so the two captured
  // responses are compared rather than merely re-reading the screen. See
  // verifyResetResponsesIndistinguishable() for exactly what is asserted and
  // what is only logged.
  await resetPasswordPage.verifyResetResponsesIndistinguishable(registeredResetResponse, unregisteredResetResponse);
});

Then('a password reset email is received by the throwaway account', async ({ patientContext }) => {
  const state = resetState(patientContext);
  const key = await readNewestResetKey(patientContext, account(patientContext).email, state.lastRequestAt ?? new Date());
  console.log(`[Verify] Reset email received - Expected: "a mail carrying a reset key" Actual: "key length ${key.length}"`);
});

Then('a second password reset email is received by the throwaway account', async ({ patientContext }) => {
  const state = resetState(patientContext);
  const before = (state.resetKeys ?? []).length;
  const key = await readNewestResetKey(patientContext, account(patientContext).email, state.lastRequestAt ?? new Date());
  const after = (state.resetKeys ?? []).length;
  const previous = (state.resetKeys ?? [])[before - 1];
  console.log(
    `[Verify] Second reset email - Expected: "a NEW key, distinct from the first" ` +
      `Actual: "keys banked ${before} -> ${after}, distinct=${previous !== key}"`
  );
  if (after <= before) {
    throw new Error('No second reset email was banked');
  }
  if (previous === key) {
    throw new Error(
      'The second reset email carried the SAME key as the first, so the mailbox read returned the earlier mail ' +
        'rather than a freshly issued one'
    );
  }
});

Then('another password reset email is received by the throwaway account', async ({ patientContext }) => {
  const state = resetState(patientContext);
  const before = (state.resetKeys ?? []).length;
  await readNewestResetKey(patientContext, account(patientContext).email, state.lastRequestAt ?? new Date());
  const after = (state.resetKeys ?? []).length;
  console.log(`[Verify] Resent reset email - Expected: "one more key banked" Actual: "${before} -> ${after}"`);
  if (after <= before) throw new Error('No further reset email arrived after the resend');
});

// ===========================================================================
// Check Your Email - resend cooldown and the attempt cap
// ===========================================================================

Given('the user has requested a password reset for the throwaway account', async ({ resetPasswordPage, patientContext }) => {
  const state = resetState(patientContext);
  await resetPasswordPage.openForgotPasswordFromLogin();
  const submittedAt = new Date();
  const answer = await resetPasswordPage.requestResetCapturingResponse(account(patientContext).email);
  state.lastRequestAt = submittedAt;
  state.attemptsSpent = (state.attemptsSpent ?? 0) + 1;
  if (!answer.reachedCheckEmail) {
    throw new Error(
      `The initial reset request for "${account(patientContext).email}" did not reach /check-email ` +
        `(status=${answer.status}, server=${JSON.stringify(answer.serverMessage)})`
    );
  }
});

Then('the resend action is counting down and cannot be used', async ({ resetPasswordPage }) => {
  await resetPasswordPage.verifyResendCooldownActive(1);
});

When('the resend cooldown elapses', async ({ resetPasswordPage }) => {
  // Waits out the REAL countdown, which is the point of this scenario: the
  // cooldown is the thing under test, so shortcutting it would make a broken one
  // pass. The cap scenario does not go through this control at all - see its own
  // step below for why it does not need to.
  await resetPasswordPage.waitForResendReady(120_000);
});

Then('the resend action becomes available', async ({ resetPasswordPage }) => {
  await resetPasswordPage.verifyResendEnabled();
});

When('the user resends the password reset email', async ({ resetPasswordPage, patientContext }) => {
  const state = resetState(patientContext);
  const submittedAt = new Date();
  const answer = await resetPasswordPage.clickResendCapturingResponse();
  state.lastRequestAt = submittedAt;
  state.attemptsSpent = (state.attemptsSpent ?? 0) + 1;
  console.log(
    `[ResetPassword] Resend ${state.attemptsSpent} - status=${answer.status}, ` +
      `server=${JSON.stringify(answer.serverMessage)}`
  );
});

When('the user requests a password reset until the attempt limit is reached', async ({ resetPasswordPage, patientContext }) => {
  const state = resetState(patientContext);
  const served: number[] = [];
  const cap = ResetPasswordPage.MAX_RESET_ATTEMPTS;
  const total = cap + 1;

  // SUBMITS AGAIN FROM /forgot-password RATHER THAN CLICKING "Resend Email", and
  // that choice is what makes this scenario both honest and fast. The 60-second
  // resend cooldown is CLIENT-side; the attempt cap is enforced by the SERVER per
  // account. So re-submitting the form is the same request to the same endpoint,
  // ungated by the countdown - no localStorage seam, no page reload, and no three
  // minutes of dead wall clock spent re-measuring a cooldown that already has its
  // own scenario. An earlier version did fast-forward the client timer instead and
  // failed for an unrelated reason: the reload it needed re-raised the app's
  // "Session Ended" dialog, whose backdrop swallowed the resend click.
  for (let attempt = (state.attemptsSpent ?? 1) + 1; attempt <= total; attempt++) {
    await resetPasswordPage.openForgotPasswordFromLogin();
    const answer = await resetPasswordPage.requestResetCapturingResponse(account(patientContext).email);
    state.attemptsSpent = attempt;
    console.log(
      `[ResetPassword] Attempt ${attempt}/${total} - status=${answer.status}, ` +
        `server=${JSON.stringify(answer.serverMessage)}`
    );
    if (attempt <= cap) {
      if (answer.status !== null && answer.status < 400) {
        served.push(attempt);
      } else {
        // Banked rather than thrown mid-loop, so one run reports BOTH halves of
        // the control - whether the allowance held AND whether the cap engaged -
        // instead of stopping at the first surprise.
        state.inLimitRefusal = answer.serverMessage;
      }
    } else {
      state.capServerMessage = answer.serverMessage;
    }
  }
  console.log(`[ResetPassword] In-limit requests served beyond the first: [${served.join(', ')}] (cap is ${cap})`);
});

Then('every request within the limit was served', async ({ patientContext }) => {
  const state = resetState(patientContext);
  const cap = ResetPasswordPage.MAX_RESET_ATTEMPTS;
  const prematureRefusal = state.inLimitRefusal !== undefined && state.inLimitRefusal !== null;
  console.log(
    `[Verify] In-limit requests served - Expected: "all ${cap} served, none throttled early" ` +
      `Actual: "attemptsSpent=${state.attemptsSpent}, earlyRefusal=${prematureRefusal}, ` +
      `earlyMessage=${JSON.stringify(state.inLimitRefusal ?? null)}"`
  );
  if (prematureRefusal) {
    throw new Error(
      `The cap engaged EARLY - a request at or below the documented allowance of ${cap} was refused with ` +
        `${JSON.stringify(state.inLimitRefusal)}. The allowance itself is not being honoured.`
    );
  }
});

Then('the fourth password reset request is refused', async ({ resetPasswordPage, patientContext }) => {
  const state = resetState(patientContext);
  await resetPasswordPage.verifyResendBlocked(state.capServerMessage ?? null);
});

Then('the throwaway account can no longer log in with its password', async ({ resetPasswordPage, patientContext }) => {
  const credentials = account(patientContext);
  const attempt = await resetPasswordPage.attemptLogin(credentials.email, credentials.password);
  console.log(
    `[Verify] Suspended account cannot log in - Expected: "not authenticated" ` +
      `Actual: "outcome=${attempt.outcome}, status=${attempt.status}, ` +
      `server=${JSON.stringify(attempt.serverMessage)}"`
  );
  if (attempt.outcome === 'authenticated') {
    throw new Error(
      `The account still authenticates after the reset-attempt cap engaged, so the suspension is not enforced ` +
        `(status=${attempt.status}, url="${attempt.url}")`
    );
  }
});

Then('the throwaway account can still log in with its password', async ({ resetPasswordPage, patientContext }) => {
  const credentials = account(patientContext);
  const attempt = await resetPasswordPage.attemptLogin(credentials.email, credentials.password);
  console.log(
    `[Verify] Password unchanged - Expected: "the original password still authenticates" ` +
      `Actual: "outcome=${attempt.outcome}, status=${attempt.status}"`
  );
  if (attempt.outcome !== 'authenticated') {
    throw new Error(
      `The account's original password no longer works (outcome="${attempt.outcome}", status=${attempt.status}, ` +
        `server=${JSON.stringify(attempt.serverMessage)}), so something changed it when nothing should have`
    );
  }
});

// ===========================================================================
// Reset link validity and revocation
// ===========================================================================

When('the user requests another password reset without using the first link', async ({ resetPasswordPage, patientContext }) => {
  const state = resetState(patientContext);
  // Bank the FIRST link before asking for a second, so the revocation check has
  // something to open. Reading it after the second request would race the
  // mailbox and could pick up either mail.
  if ((state.resetKeys ?? []).length === 0) {
    await readNewestResetKey(patientContext, account(patientContext).email, state.lastRequestAt ?? new Date());
  }
  await resetPasswordPage.openForgotPasswordFromLogin();
  const submittedAt = new Date();
  await resetPasswordPage.requestResetCapturingResponse(account(patientContext).email);
  state.lastRequestAt = submittedAt;
  state.attemptsSpent = (state.attemptsSpent ?? 0) + 1;
  await readNewestResetKey(patientContext, account(patientContext).email, submittedAt);
});

When('the user opens the first password reset link', async ({ resetPasswordPage, patientContext }) => {
  const keys = resetState(patientContext).resetKeys ?? [];
  if (keys.length < 2) {
    throw new Error(
      `Expected two reset keys banked before opening the first one, but have ${keys.length} - ` +
        `the second request or its mail did not land`
    );
  }
  await resetPasswordPage.gotoResetForm(keys[0]);
});

When('the user opens the newest password reset link', async ({ resetPasswordPage, patientContext }) => {
  const keys = resetState(patientContext).resetKeys ?? [];
  if (!keys.length) throw new Error('No reset key has been banked for this scenario');
  await resetPasswordPage.gotoResetForm(keys[keys.length - 1]);
});

Then('the reset link is rejected as expired', async ({ resetPasswordPage }) => {
  await resetPasswordPage.verifyLinkRejected();
});

Then('the user can complete the password reset from that link', async ({ resetPasswordPage, patientContext }) => {
  const state = resetState(patientContext);
  const newPassword = 'ResetLinkPass123!';
  await resetPasswordPage.setPasswordAndExpectSuccess(newPassword);
  await resetPasswordPage.verifyResetSuccessConfirmation();
  state.oldPassword = state.account?.password;
  state.newPassword = newPassword;
  if (state.account) state.account.password = newPassword;
  // Proves the reset actually took effect rather than merely painting a success
  // screen - the screen alone would pass if the submission had been a no-op.
  const attempt = await resetPasswordPage.attemptLogin(account(patientContext).email, newPassword);
  await resetPasswordPage.verifyLoginAccepted(attempt);
});

// ===========================================================================
// Create a New Password screen
// ===========================================================================

Given('the user has opened a password reset link for the throwaway account', async ({ resetPasswordPage, patientContext }) => {
  const state = resetState(patientContext);
  await resetPasswordPage.openForgotPasswordFromLogin();
  const submittedAt = new Date();
  const answer = await resetPasswordPage.requestResetCapturingResponse(account(patientContext).email);
  state.lastRequestAt = submittedAt;
  state.attemptsSpent = (state.attemptsSpent ?? 0) + 1;
  if (!answer.reachedCheckEmail) {
    throw new Error(
      `The reset request for "${account(patientContext).email}" did not reach /check-email ` +
        `(status=${answer.status}, server=${JSON.stringify(answer.serverMessage)})`
    );
  }
  const key = await readNewestResetKey(patientContext, account(patientContext).email, submittedAt);
  await resetPasswordPage.gotoResetForm(key);
  await resetPasswordPage.verifyOnResetForm();
});

/**
 * The same screen as the Given above, reached WITHOUT spending an account.
 *
 * For the scenarios that only ever READ this form - the submit-disabled
 * contract's three states, and "the screen is shown" itself. None of them
 * submits anything, so none of them changes the account, so none of them needs
 * an account of its own: they need a `key` that is still inside its 15-minute
 * life, and one key serves all of them.
 *
 * WHY THAT MATTERS HERE SPECIFICALLY: reaching this form costs one of an
 * account's THREE forgot-password requests, the fourth of which suspends the
 * account permanently and cannot be undone (see this file's header). Splitting
 * the merged scenarios one-assertion-each turned two read-only scenarios into
 * four, and this app cannot delete a user - so without sharing, the split alone
 * would have added two more permanent accounts to the shared tenant per run for
 * checks that change nothing.
 *
 * A scenario that SUBMITS still uses the Given above and gets its own account:
 * submitting moves the password, and a shared account whose password moved
 * under a sibling scenario would fail that sibling for reasons that have
 * nothing to do with the app.
 */
Given('the user has opened a password reset link for the shared read-only account', async ({ page, resetPasswordPage, patientContext, sharedReadOnlyResetLink }) => {
  const state = resetState(patientContext);
  const link = await sharedReadOnlyResetLink.acquire();
  state.account = { ...link.account };
  state.oldPassword = link.account.password;
  state.resetKeys = [...(state.resetKeys ?? []), link.key];
  await resetPasswordPage.gotoResetForm(link.key);
  // A PRECONDITION, not the assertion - deliberately not verifyOnResetForm().
  // "the Create a New Password screen is shown" is a scenario of its own now,
  // and it must be free to fail; what this needs to distinguish is a broken
  // SHARED FIXTURE (an expired or superseded key, which lands on /link-expired)
  // from the app failing to render a form it was handed a good key for. The
  // message names the fixture, because that is the far likelier cause and the
  // one a reader would otherwise chase in the wrong place.
  if (!(await resetPasswordPage.isOnResetForm(30000))) {
    throw new Error(
      `The shared read-only reset link for "${link.account.email}" did not open the Create a New Password ` +
        `form - the app is at "${page.url()}". A key lives 15 minutes; suspect the shared link before the app.`
    );
  }
});

Then('the Create a New Password screen is shown', async ({ resetPasswordPage }) => {
  await resetPasswordPage.verifyOnResetForm();
});

Then('the Create a New Password screen is not shown', async ({ resetPasswordPage }) => {
  const shown = await resetPasswordPage.isOnResetForm(5000);
  console.log(
    `[Verify] Reset screen withheld - Expected: "the Create a New Password form is NOT shown" ` +
      `Actual: "shown=${shown}"`
  );
  if (shown) {
    throw new Error('The Create a New Password screen was reached despite the credential being refused');
  }
});

When('the user enters {string} as the new password', async ({ resetPasswordPage }, password: string) => {
  await resetPasswordPage.enterNewPassword(password);
});

Then(
  'the strength indicator classifies each of these passwords:',
  async ({ resetPasswordPage }, table: DataTable) => {
    const failures: string[] = [];
    for (const row of table.hashes()) {
      try {
        await resetPasswordPage.verifyStrengthAndChecklistFor(
          row.password,
          row.expected_colour,
          Number(row.expected_score)
        );
      } catch (error) {
        failures.push(`"${row.password}": ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`);
      }
    }
    if (failures.length) {
      throw new Error(
        `${failures.length} of ${table.hashes().length} passwords were classified wrongly:\n  - ` +
          failures.join('\n  - ')
      );
    }
  }
);

When('the user enters {string} in the Confirm Password field', async ({ resetPasswordPage }, password: string) => {
  await resetPasswordPage.enterConfirmPassword(password);
});

When('the user leaves the New Password and Confirm Password fields blank', async ({ resetPasswordPage }) => {
  await resetPasswordPage.clearPasswordFields();
});

Then('a {string} validation error is shown', async ({ resetPasswordPage }, message: string) => {
  await resetPasswordPage.verifyPasswordMismatchRejected(message);
});

Then('the reset cannot be submitted', async ({ resetPasswordPage }) => {
  const enabled = await resetPasswordPage.isResetSubmitEnabled();
  console.log(`[Verify] Reset Password disabled - Expected: "disabled" Actual: "enabled=${enabled}"`);
  if (enabled) {
    throw new Error('Reset Password is enabled when the form should not be submittable');
  }
});

Then('the reset can be submitted', async ({ resetPasswordPage }) => {
  const enabled = await resetPasswordPage.isResetSubmitEnabled();
  console.log(`[Verify] Reset Password enabled - Expected: "enabled" Actual: "enabled=${enabled}"`);
  if (!enabled) {
    throw new Error(
      'Reset Password is still disabled with a valid, matching password in both fields - the form cannot be completed'
    );
  }
});

Then(
  'each of these passwords is rejected as too weak and cannot be submitted:',
  async ({ resetPasswordPage }, table: DataTable) => {
    const failures: string[] = [];
    for (const row of table.hashes()) {
      await resetPasswordPage.enterNewPassword(row.password);
      try {
        await resetPasswordPage.verifyWeakPasswordRejected(row.password, row.fails_rule);
      } catch (error) {
        failures.push(`"${row.password}": ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`);
      }
    }
    if (failures.length) {
      throw new Error(
        `${failures.length} of ${table.hashes().length} weak passwords were not rejected as expected:\n  - ` +
          failures.join('\n  - ')
      );
    }
  }
);

When('the user attempts to paste a password into the Confirm Password field', async ({ resetPasswordPage, patientContext }) => {
  const value = 'PastedPass123!';
  resetState(patientContext).typedPassword = value;
  await resetPasswordPage.enterNewPassword(value);
});

Then('the paste is blocked and the value must be typed manually', async ({ resetPasswordPage, patientContext }) => {
  const value = resetState(patientContext).typedPassword ?? 'PastedPass123!';
  await resetPasswordPage.verifyPasteBlockedOnConfirmField(value);
});

When('the user sets a new password that meets all complexity requirements', async ({ resetPasswordPage, patientContext }) => {
  const state = resetState(patientContext);
  const newPassword = 'FreshPass123!';
  state.oldPassword = state.account?.password || state.oldPassword;
  await resetPasswordPage.setPasswordAndExpectSuccess(newPassword);
  state.newPassword = newPassword;
  if (state.account) state.account.password = newPassword;
});

Then('the password reset confirmation is shown', async ({ resetPasswordPage }) => {
  await resetPasswordPage.verifyResetSuccessConfirmation();
});

Then('the throwaway account receives a password change confirmation email', async ({ patientContext }) => {
  const state = resetState(patientContext);
  const email = account(patientContext).email;
  // waitForMailSubject(), NOT getActivationFromEmail(). This step used the latter and failed
  // for a reason that had nothing to do with the app: MEASURED 2026-09-02, the confirmation mail
  // ("Your NXTSTIM Password Has Been Successfully Changed") carries no OTP and no http link at
  // all, so getActivationFromEmail's extractor returned null for the very mail it was waiting
  // for and the reader walked straight past it. The mail was in the inbox within ~30s of the
  // reset on every account checked; the scenario still failed after 120s reporting that none had
  // arrived, and its own message then invited the reader to file an app finding. A notification
  // mail's ARRIVAL is the whole assertion, so its subject is the only thing to match on.
  const since = state.lastRequestAt ?? new Date(Date.now() - 5 * 60 * 1000);
  try {
    const subject = await waitForMailSubject(email, /password (changed|reset|updated)|password has been/i, {
      timeoutMs: 120_000,
      since,
    });
    console.log(
      `[Verify] Password change confirmation email - Expected: "a mail confirming the change" ` +
        `Actual: "received - '${subject}'"`
    );
  } catch (error) {
    const detail = error instanceof Error ? error.message.split('\n')[0] : String(error);
    console.log(
      `[Verify] Password change confirmation email - Expected: "a mail confirming the change" ` +
        `Actual: "none found within 120s - ${detail}"`
    );
    throw new Error(
      `No password-change confirmation email arrived for "${email}" within 120s of a successful reset. ` +
        `If this build genuinely does not send one, that is an app finding to report rather than a check to soften.`
    );
  }
});

// ===========================================================================
// Logging in with the old and new passwords
// ===========================================================================

When('the user logs in with the new password', async ({ resetPasswordPage, patientContext }) => {
  const state = resetState(patientContext);
  if (!state.newPassword) throw new Error('No new password has been set by this scenario');
  const attempt = await resetPasswordPage.attemptLogin(account(patientContext).email, state.newPassword);
  // Banked on the state so the sibling Then can assert without re-attempting -
  // a second login would spend another attempt against the app's login limiter.
  state.lastAttempt = attempt;
});

When('the user attempts to log in with the old password', async ({ resetPasswordPage, patientContext }) => {
  const state = resetState(patientContext);
  if (!state.oldPassword) throw new Error('No previous password was recorded for this scenario');
  if (state.oldPassword === state.newPassword) {
    throw new Error(
      'The recorded old and new passwords are identical, so this check could never fail - the reset step did not ' +
        'update the scenario state'
    );
  }
  const attempt = await resetPasswordPage.attemptLogin(account(patientContext).email, state.oldPassword);
  state.lastAttempt = attempt;
});

When('the new user logs in with the activation credential', async ({ resetPasswordPage, patientContext }) => {
  const state = resetState(patientContext);
  const credential = state.oldPassword;
  if (!credential) {
    throw new Error(
      'No activation credential was read for this account - the Given "the activation credential for that account ' +
        'has been received" must run first'
    );
  }
  const attempt = await resetPasswordPage.attemptLogin(account(patientContext).email, credential);
  state.lastAttempt = attempt;
});

When('the new user attempts to log in with an incorrect one-time password', async ({ resetPasswordPage, patientContext }) => {
  const state = resetState(patientContext);
  // Deliberately well-formed but wrong: a value the app would accept as a
  // password shape, so the refusal is about the CREDENTIAL and not about
  // client-side validation refusing to submit at all.
  const attempt = await resetPasswordPage.attemptLogin(account(patientContext).email, 'WrongOtp123!');
  state.lastAttempt = attempt;
});

Then('the login is accepted', async ({ resetPasswordPage, patientContext }) => {
  const attempt = resetState(patientContext).lastAttempt;
  if (!attempt) throw new Error('No login attempt has been made by this scenario');
  await resetPasswordPage.verifyLoginAccepted(attempt);
});

Then('the login is refused as invalid credentials', async ({ resetPasswordPage, patientContext }) => {
  const attempt = resetState(patientContext).lastAttempt;
  if (!attempt) throw new Error('No login attempt has been made by this scenario');
  await resetPasswordPage.verifyLoginRefused(attempt, 'Invalid Credentials');
});

/**
 * A weaker claim than "invalid credentials", and deliberately so.
 *
 * MEASURED 2026-09-01: a PENDING account's login is refused on account STATE
 * before the credential is looked at - "Your account is in pending state, please
 * use the link provided in your email to reset your password" - so a right and a
 * wrong OTP are refused identically and no assertion on this account can isolate
 * credential checking. What IS verifiable, and what the source test case actually
 * cares about, is that a wrong value does not get the user in. Credential
 * checking proper is covered against an ACTIVE account by SetNewPassword.feature's
 * "the old password is refused" step.
 */
Then('the login is refused', async ({ resetPasswordPage, patientContext }) => {
  const attempt = resetState(patientContext).lastAttempt;
  if (!attempt) throw new Error('No login attempt has been made by this scenario');
  await resetPasswordPage.verifyLoginRefused(attempt, [
    'Invalid Credentials',
    'pending state',
    'suspended',
  ]);
});

// ===========================================================================
// First-time login - the activation mail
// ===========================================================================

Then('an activation email carrying a usable credential is received by that account', async ({ patientContext }) => {
  const state = resetState(patientContext);
  const email = account(patientContext).email;
  const activation = await getActivationFromEmail(email, {
    timeoutMs: 240_000,
    since: new Date((state.lastRequestAt ?? new Date()).getTime() - 60_000),
  });
  const shape = activation.otp ? 'inline OTP' : activation.link ? 'reset link' : 'neither';
  console.log(
    `[Verify] Activation email - Expected: "a mail carrying a usable credential (inline OTP or reset link)" ` +
      `Actual: "shape=${shape}"`
  );
  if (!activation.otp && !activation.link) {
    throw new Error(`The activation mail for "${email}" carried neither an inline OTP nor a reset link`);
  }
  if (activation.otp) state.oldPassword = activation.otp;
});

Given('the activation credential for that account has been received', async ({ patientContext }) => {
  const state = resetState(patientContext);
  const email = account(patientContext).email;
  const activation = await getActivationFromEmail(email, {
    timeoutMs: 240_000,
    since: new Date((state.lastRequestAt ?? new Date()).getTime() - 60_000),
  });
  // BOTH shapes are banked rather than one being treated as a failure. An earlier
  // version threw on the link shape, which violated this feature file's own
  // correction 1 ("a provisioning path must handle BOTH") and duly failed on the
  // first live run - the mail arrived as a link on all three accounts that run.
  if (activation.otp) {
    state.oldPassword = activation.otp;
    if (state.account) state.account.password = activation.otp;
    console.log(`[ResetPassword] Activation mail carried an inline OTP for "${email}"`);
    return;
  }
  if (!activation.link) {
    throw new Error(`The activation mail for "${email}" carried neither an inline OTP nor a reset link`);
  }
  const key = await resolveResetKey(activation.link);
  state.resetKeys = [...(state.resetKeys ?? []), key];
  console.log(`[ResetPassword] Activation mail carried a reset LINK for "${email}" (no inline OTP)`);
});

/**
 * Uses whichever activation credential arrived, and asserts the app puts the new
 * user on the Create a New Password screen either way.
 *
 * The two shapes are genuinely different flows, and BOTH are the app's real
 * first-login behaviour, so the step covers both rather than pinning one:
 *   - inline OTP: it is a real password typed into the login form, which the app
 *     accepts and then refuses to go further with, redirecting to the forced
 *     reset. That redirect is the assertion - the credential worked AND the gate
 *     held.
 *   - reset link: there is nothing to log in with; the link itself is the
 *     credential and opening it renders the same screen.
 */
When('the new user uses the activation credential', async ({ resetPasswordPage, patientContext }) => {
  const state = resetState(patientContext);
  const keys = state.resetKeys ?? [];

  if (state.oldPassword) {
    const attempt = await resetPasswordPage.attemptLogin(account(patientContext).email, state.oldPassword);
    state.lastAttempt = attempt;
    console.log(
      `[Verify] Activation OTP login - Expected: "accepted, then forced to reset" ` +
        `Actual: "outcome=${attempt.outcome}, status=${attempt.status}, url=${attempt.url}"`
    );
    if (attempt.outcome !== 'password-reset-required') {
      throw new Error(
        `Expected the activation OTP to be accepted and force a password reset, but the attempt came back ` +
          `"${attempt.outcome}" (status=${attempt.status}, server=${JSON.stringify(attempt.serverMessage)}, ` +
          `url="${attempt.url}")`
      );
    }
    return;
  }

  if (!keys.length) {
    throw new Error(
      'Neither an inline OTP nor a reset link was banked for this account - the Given "the activation credential ' +
        'for that account has been received" must run first'
    );
  }
  console.log('[ResetPassword] No inline OTP for this account; opening the activation reset link instead');
  await resetPasswordPage.gotoResetForm(keys[keys.length - 1]);
});
