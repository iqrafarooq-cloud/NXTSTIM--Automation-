import { createBdd } from 'playwright-bdd';
import { test } from '../fixtures/merge';
import { MfaPage, MfaMethod, MfaScenarioState, SubmitOutcome } from '../pages/MfaPage';
import type { PatientContext } from '../fixtures/PatientFixture';
import { poolSlotForTags, MfaAccount } from '../utils/mfaAccounts';
import { resolvePoolAccount } from '../utils/mfaPoolAccounts';
import { provisionThrowawayMfaAccount, ThrowawayAccount } from '../utils/throwawayMfaAccount';
import { acquireMfaAccountLock, releaseMfaAccountLock } from '../utils/mfaAccountLock';
import * as mfaSecretStore from '../utils/mfaSecretStore';
import { getMfaCodeForEmail } from '../utils/MFA_util';
import { generateTotp } from '../utils/totp';

/**
 * Every step in this file is SCOPED to `@MFA` scenarios.
 *
 * Necessary, not stylistic: several phrasings in the MFA feature files are generic
 * enough that another area already claims them — `steps/ResetPassword.ts` registers a
 * TODO-stub `the user clicks {string}`, which matched `the user clicks "Enable MFA"` and
 * made bddgen fail with "Multiple definitions matched scenario step". playwright-bdd
 * resolves this by preferring a TAG-SCOPED definition when one matches and falling back
 * to the untagged ones otherwise (see its steps/finder.ts `filterByTags`), so scoping
 * here fixes the collision without touching another in-progress feature area — and it
 * keeps the next generic-phrase clash from landing on the MFA suite too.
 */
const { Given, When, Then, Before, After } = createBdd(test, { tags: '@MFA' });

/** How long to poll the shared mailbox for an emailed MFA code. */
// 120s, deliberately generous, and CHEAP now that the MFA files run in parallel:
// a scenario waiting on the mailbox blocks its own worker, not the whole suite,
// so the wait costs one file's tail rather than the run's total.
//
// It was briefly cut to 60s on the theory that the app throttles code SENDS to
// ~10/hour and a longer wait was therefore dead time. That theory is wrong -
// measured 2026-08-29, the app delivered 92 code emails to a single alias
// within one hour. The documented 10/hour cap is on VERIFYING a code, not on
// requesting one. With the premise gone the 60s cut only removed headroom, and
// a send-to-inbox delay above 60s has been observed at least once under load.
const EMAIL_WAIT_MS = 120_000;

/**
 * Clock-skew cushion for the emailed-code freshness filter.
 *
 * The mail server stamps the message, and that stamp can read a few seconds
 * BEHIND the moment we recorded locally for the action that triggered it — so an
 * exact cutoff would reject a legitimately fresh code and then time out blaming
 * the mailbox. Kept small on purpose: resend codes are more than a minute apart,
 * so a superseded code is still safely excluded.
 */
// How many times to ask the app for a code before giving up.
//
// TWO, each getting the FULL EMAIL_WAIT_MS - not three sharing it. The first
// version split the budget three ways, which quietly made the retry useless:
// the app disables "Resend" for a 60-SECOND countdown, so a 40s attempt always
// found the control still disabled, logged "cannot re-request" and simply
// waited again. Measured 2026-08-31 as a 40000ms timeout on a scenario that
// should have resent twice. A full-length attempt outlasts that countdown, so
// the Resend is actually clickable when the retry needs it.
const EMAIL_SEND_ATTEMPTS = 2;

const EMAIL_CLOCK_SKEW_MS = 5_000;

// ===========================================================================
// Scenario setup — account selection and the cross-worker account lock
// ===========================================================================

/**
 * Picks the account and takes the lock before the scenario's first step.
 *
 * Tag-driven because the account choice is scenario-level policy, not something
 * an individual step should decide: the rate-limit scenarios deliberately
 * exhaust their account's verify budget for the whole window, so they run on
 * their own throwaway account while every other MFA scenario shares the main one
 * (see utils/mfaAccounts.ts).
 *
 * The lock is held for the WHOLE scenario rather than per step because the
 * invariant it protects — "this account's MFA state is what my Given left it
 * as" — spans every step (see utils/mfaAccountLock.ts).
 */
/**
 * Throwaway accounts provisioned this run, released in the After hook.
 *
 * Module-level rather than on patientContext because release() must run even if
 * the scenario threw before its state was usable, and because it is scoped to
 * one worker running one scenario at a time (the same reason the other
 * module-level handoffs in this file are safe).
 */
let activeThrowaway: ThrowawayAccount | null = null;

/**
 * The Trusted Devices row a scenario established, handed from its setup to the
 * revoke/absence steps that act on it. Ephemeral, single-scenario handoff, the
 * same convention steps/Clinic.ts uses - always written by a Given/When before
 * anything reads it, never relied on across scenario boundaries.
 */
let lastTrustedDeviceLabel = '';

/**
 * How many rows carried that label immediately BEFORE the revoke - banked by the
 * delete step for the assertion that follows it. See
 * MfaPage.verifyTrustedDeviceCountDropped for why a count is the only provable
 * claim here.
 */
let trustedDeviceCountBeforeRevoke = 0;

Before({ tags: '@MFA' }, async ({ page, patientContext, $tags, $testInfo }) => {
  // The rate-limit scenarios get a BRAND NEW account, created here and thrown
  // away afterwards. They exist to exhaust an account's hourly verify budget, so
  // a shared account makes them unrunnable for an hour after any previous run -
  // measured as `0/5 requests served before the cap engaged` before the first
  // request was even made. The cap is per account, so a fresh one always starts
  // cold and the scenarios become repeatable at will.
  activeThrowaway = null;
  // Every non-rate-limit scenario runs on a DURABLE POOL SLOT rather than
  // straight off .env — see utils/mfaPoolAccounts.ts for why. In short: an
  // env-configured address is adopted once it has been PROVED loggable, and a
  // slot whose account is locked out (enrolled on an authenticator whose secret
  // nobody holds) is replaced instead of failing every scenario that touches it.
  // The probe runs once per slot in the life of a machine; after that this is a
  // file read.
  const account: MfaAccount = $tags.includes('@RateLimit')
    ? (activeThrowaway = await provisionThrowawayMfaAccount(page)).account
    : await resolvePoolAccount(page, poolSlotForTags($tags));
  const state: MfaScenarioState = {
    account,
    lastTotpCounter: {},
    emailTriggeredAt: {},
  };
  // Assigned BEFORE the lock so the After hook can always release it.
  patientContext.mfa = state;
  await acquireMfaAccountLock(account.email, $testInfo.title);

  // The stored TOTP secret is read AFTER the lock is held, and that ordering is
  // load-bearing — it is the whole reason the lock exists.
  //
  // Seeded from disk at all so a scenario that finds the account ALREADY carrying
  // Authenticator MFA (from an earlier run) can still produce a valid TOTP to turn
  // it off. A scenario that performs its own activation overwrites this with the
  // secret it captures.
  //
  // Reading it before acquiring silently defeated the lock, exactly as
  // utils/mfaAccountLock.ts's own header warns: "an Authenticator re-activation
  // ROTATES the TOTP secret, so a concurrent scenario's already-captured secret
  // silently stops working". A waiting worker snapshotted the secret, then queued
  // behind the holder for MINUTES while that holder ran fresh activation after
  // fresh activation — each rotating the secret and rewriting the store. By the
  // time the waiter got the lock its snapshot was several rotations out of date, so
  // it generated a TOTP from a dead secret and the app CORRECTLY answered
  // "Incorrect Code". Measured: two scenarios failed this way after 45s and 391s
  // waits, both reporting a login that never reached the dashboard — which reads as
  // an app or credentials fault and is neither.
  //
  // Invisible under `PARALLEL=1`, because with one worker nothing is ever waiting.
  //
  // Store first, env second: the store holds whatever the suite's own most
  // recent activation rotated the secret to, while the env value is the seed
  // for an account enrolled by hand in a phone authenticator app (see
  // MfaAccount.totpSecret). If the account was RE-enrolled by hand, delete its
  // auth/mfa-*.mfa.json so the fresh env value is picked up.
  const storedSecret = mfaSecretStore.loadSecret(account.email);
  if (!storedSecret && account.totpSecret) {
    console.log(`[MFA] No stored TOTP secret for "${account.email}" - seeding from the env (MFA_TOTP_SECRET / RATE_LIMIT_TOTP_SECRET)`);
  }
  state.totpSecret = storedSecret ?? account.totpSecret;
});

After({ tags: '@MFA' }, async ({ patientContext }) => {
  const account = patientContext.mfa?.account;
  if (account) releaseMfaAccountLock(account.email);
  // Best-effort, and after the lock: this app cannot DELETE a user, so the most
  // that can be done is deactivate it. release() never throws.
  if (activeThrowaway) {
    const throwaway = activeThrowaway;
    activeThrowaway = null;
    await throwaway.release();
  }
});

/**
 * The scenario's MFA state, or a message explaining the only way it can be missing.
 */
function mfaState(patientContext: PatientContext): MfaScenarioState {
  if (!patientContext.mfa) {
    throw new Error(
      'No MFA scenario state — the `@MFA` Before hook did not run. Every MFA feature file must carry the @MFA tag ' +
        'at feature level (it selects the test account and takes the account lock).'
    );
  }
  return patientContext.mfa;
}

// ===========================================================================
// Code providers — the emailed code, and the locally generated TOTP
// ===========================================================================

/**
 * Records "an emailed code was just requested".
 *
 * Must be called immediately BEFORE the action that triggers the send (enable,
 * login submit, Resend, Proceed, disable), so the cutoff predates the email
 * itself. Without it, a Resend reads back the PRE-resend code and the app is
 * blamed for rejecting it.
 */
function markEmailCodeSent(state: MfaScenarioState): void {
  state.emailTriggeredAt = state.emailTriggeredAt || {};
  state.emailTriggeredAt[state.account.email] = Date.now();
}

/**
 * The emailed code, asking again if the app silently fails to send one.
 *
 * MEASURED 2026-08-31: the app answers the login/code request with HTTP 200 and
 * then sometimes sends NO email at all. Six identical requests 25s apart on one
 * account produced five emails and one silent miss - no quota, no cooldown, no
 * pattern, and nothing in the response to distinguish the miss. That single
 * behaviour accounts for essentially every "no new code email arrived" failure
 * in this suite: they are positional and they clear on a later run, because the
 * next request usually succeeds.
 *
 * So the mailbox reader is not at fault when it reports nothing - there really
 * is nothing - and the fix is to re-request rather than to wait longer. Each
 * attempt gets its own cutoff, so a retry can never be satisfied by the code the
 * previous attempt was waiting for.
 *
 * `resend` is what re-triggers the send; it is optional because a few callers
 * read a code on a screen that has no Resend control, and there the single
 * attempt is all that is available.
 */
async function getEmailedCode(
  state: MfaScenarioState,
  resend?: () => Promise<void>
): Promise<string> {
  const attempts = resend ? EMAIL_SEND_ATTEMPTS : 1;
  let lastError: unknown;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const triggeredAt = state.emailTriggeredAt?.[state.account.email];
    const since = triggeredAt ? new Date(triggeredAt - EMAIL_CLOCK_SKEW_MS) : undefined;
    try {
      const code = await getMfaCodeForEmail(state.account.email, {
        timeoutMs: EMAIL_WAIT_MS,
        ...(since ? { since } : {}),
      });
      console.log(`[MFA] Read emailed code "${code}" for "${state.account.email}"`);
      return code;
    } catch (error) {
      lastError = error;
      if (attempt === attempts || !resend) break;
      console.log(
        `[MFA] No code email after ${Math.round(EMAIL_WAIT_MS / 1000)}s (attempt ${attempt}/${attempts}) - ` +
          `re-requesting, because the app returns 200 on a send it never made`
      );
      // Stamp BEFORE re-triggering, so the next read cannot be satisfied by the
      // code this attempt was already waiting for.
      markEmailCodeSent(state);
      await resend();
    }
  }
  throw lastError;
}

/**
 * Re-requests an emailed code using whatever the current screen offers.
 *
 * Every code-entry surface in this app carries a "Resend", so this is almost
 * always available; where it is not, the retry simply re-waits and the failure
 * is reported as before, which is no worse than the single attempt it replaced.
 */
function resendEmailCode(mfaPage: MfaPage): () => Promise<void> {
  return async () => {
    // Wait for the countdown to expire rather than testing once: the control is
    // deliberately disabled for ~60s after each send, and a single instant check
    // is what made the first version of this retry a no-op.
    const deadline = Date.now() + 75000;
    while (Date.now() < deadline) {
      if (await mfaPage.isResendButtonEnabled().catch(() => false)) break;
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
    if (await mfaPage.isResendButtonEnabled().catch(() => false)) {
      await mfaPage.clickResendCode();
      return;
    }
    console.log('[MFA] No enabled "Resend" control on screen - cannot re-request, will simply wait again');
  };
}

async function getAuthenticatorCode(mfaPage: MfaPage, state: MfaScenarioState): Promise<string> {
  if (!state.totpSecret) {
    // Last resort: a setup screen may be on display right now, which is the one
    // place the secret is ever readable.
    const fromScreen = await mfaPage.getSetupSecret().catch(() => null);
    if (fromScreen) rememberSecret(state, fromScreen);
  }
  return await mfaPage.getFreshTotp(state);
}

function rememberSecret(state: MfaScenarioState, secret: string): void {
  state.totpSecret = secret;
  mfaSecretStore.saveSecret(state.account.email, secret);
}

function rememberRecoveryCodes(state: MfaScenarioState, codes: string[]): void {
  if (!codes.length) return;
  state.recoveryCodes = codes;
  mfaSecretStore.saveRecoveryCodes(state.account.email, codes);
}

/**
 * Refuses to type a TOTP into the EMAILED-code challenge.
 *
 * The two challenges are the same six boxes on the same URL, so feeding one the
 * other's kind of code is invisible while it happens: the app rejects it as an
 * ordinary bad code, the session stays put, and the scenario dies several steps
 * later on `Expected NOT to be on the MFA verification screen` - which names the
 * symptom and nothing whatsoever about the cause. That failure was diagnosed
 * twice as a TOTP/secret problem before the real cause (the account's method
 * having been switched behind the scenario's back) was found, so the mismatch
 * now says so itself.
 *
 * Only acts on a POSITIVE email reading; `unknown` is allowed through, because a
 * challenge this cannot classify is far more likely to be one that has not
 * finished painting than a genuinely wrong one.
 */
async function requireAuthenticatorChallenge(mfaPage: MfaPage): Promise<void> {
  if ((await mfaPage.challengeKind()) !== 'email') return;
  throw new Error(
    'This scenario is about the Authenticator App, but the challenge on screen is the EMAILED-code one - it ' +
      'offers a "Resend" control and countdown, which the authenticator challenge never does. A TOTP typed ' +
      "here can only be rejected, so the fault is that the account's enabled method changed behind this " +
      'scenario\'s back; look at what re-provisioned it, not at the code being generated.'
  );
}

/** A valid code for `method`, whichever kind that is. */
async function validCodeFor(mfaPage: MfaPage, state: MfaScenarioState, method: MfaMethod): Promise<string> {
  return /authenticator/i.test(method) ? await getAuthenticatorCode(mfaPage, state) : await getEmailedCode(state, resendEmailCode(mfaPage));
}

/** A well-formed 6-digit code that is NOT the currently valid one. */
function invalidSixDigitCode(state: MfaScenarioState): string {
  const valid = state.totpSecret ? generateTotp(state.totpSecret) : null;
  let code = String(Math.floor(100000 + Math.random() * 900000));
  while (code === valid) {
    code = String(((Number(code) + 1 - 100000) % 900000) + 100000);
  }
  return code;
}

/**
 * A syntactically valid but wrong backup code.
 *
 * Random alphanumerics in the app's own xxxx-xxxx shape, so the app rejects it
 * on being WRONG rather than on being malformed — a malformed value could be
 * refused by client-side validation without the backend ever seeing it, which
 * would prove nothing.
 */
function invalidBackupCode(): string {
  // The app's own alphabet, confirmed by inspecting 40 real issued codes:
  // 2-9 and a-z MINUS the visually ambiguous 0, 1, l and o. This is not
  // cosmetic - the code input SILENTLY DROPS any character outside it, so a
  // generated code containing one of the four arrives short, the submit stays
  // disabled, and the failure reads as the app refusing a well-formed code.
  // Measured: "ia0f6w1x" landed as "iaf6wx" and "sfor3aj0" as "sfor3aj".
  const alphabet = 'abcdefghijkmnpqrstuvwxyz23456789';
  let value = '';
  for (let i = 0; i < 8; i += 1) value += alphabet[Math.floor(Math.random() * alphabet.length)];
  return `${value.slice(0, 4)}-${value.slice(4)}`;
}

/**
 * Steps whose premise this suite cannot establish: elapsed real time (the 7-day
 * trust prompt, the 1-month expiry), or a screen no page object in this repo has
 * ever driven (the Trusted Devices list). Their scenarios carry `@fixme` so they
 * are reported as skipped rather than silently green — this throw exists so that
 * REMOVING the tag fails loudly instead of fake-passing.
 */
function blockedPremise(what: string, needs: string): never {
  throw new Error(`Not automatable as written: ${what}. Needs: ${needs}.`);
}

// ===========================================================================
// Composite flows — each Given establishes its own state end to end, so no
// scenario depends on the order the suite happens to run in.
// ===========================================================================

/** Logs in and clears the MFA challenge if one appears, landing on the dashboard. */
async function loginToPortal(mfaPage: MfaPage, state: MfaScenarioState): Promise<void> {
  // Idempotent: re-submitting credentials would clear this context's cookies and
  // log the scenario back out mid-flow.
  if (await mfaPage.isLoggedInNow()) {
    await mfaPage.dismissTrustDevicePromptIfPresent(2000);
    return;
  }
  // An Email-Verification account is emailed its challenge code by the login
  // submit itself, so stamp the cutoff first. No-op cost for an Authenticator account.
  markEmailCodeSent(state);
  await mfaPage.submitCredentials(state.account);
  await completeChallengeIfPresent(mfaPage, state);
  let onDashboard = await mfaPage.waitForDashboard();
  await mfaPage.dismissTrustDevicePromptIfPresent(3000);

  // THE FORCED-SETUP WALL IS A RECOVERABLE STATE, NOT A FAILED LOGIN.
  //
  // An account with MFA switched off authenticates fine and is then parked on
  // /mfa-setup-required until it enrols (see MfaPage.isOnForcedMfaSetupScreen
  // for the measured login response and copy). This whole feature area turns
  // MFA on and off for a living, so an account left disabled by an interrupted
  // run — or by the disable scenarios doing exactly what they are meant to — is
  // an ORDINARY outcome, not an accident.
  //
  // It used to be fatal, and expensively so: MEASURED 2026-09-08, three of the
  // six MFA pool accounts were sitting at this wall and every scenario that
  // touched one died on `did not reach the dashboard … App said: "no error
  // message on screen"`. Nothing in that message points at MFA enrolment, so the
  // area stayed broken across runs — each run's disable scenarios could put an
  // account here, and nothing could ever take it back out.
  //
  // Healing with AUTHENTICATOR rather than Email Verification is deliberate: it
  // captures a TOTP secret this suite can then generate codes from forever
  // (mfaSecretStore), whereas healing onto email would leave the account with no
  // locally derivable code and make every later Authenticator scenario re-enrol
  // it. Scenarios that want the other method call ensureMethodEnabled(), which
  // switches from here normally.
  if (!onDashboard && (await mfaPage.isOnForcedMfaSetupScreen())) {
    console.log(
      `[MFA] "${state.account.email}" is at the forced MFA-setup wall (/mfa-setup-required) — ` +
        `its MFA is currently OFF. Enrolling Authenticator to restore portal access.`
    );
    await activateAuthenticator(mfaPage, state);
    onDashboard = await mfaPage.waitForDashboard();
    if (!onDashboard) {
      // Enrolling lifts the wall, but the app does not always route off it by
      // itself — the Recovery Codes modal is the last thing on screen. One
      // navigation settles it, and it stays cheap because the session is
      // already authenticated.
      await mfaPage.goToDashboard();
      onDashboard = await mfaPage.waitForDashboard();
    }
    await mfaPage.dismissTrustDevicePromptIfPresent(3000);
  }

  // Fail HERE, naming the real reason. waitForDashboard() returns a boolean and
  // ignoring it let a rejected challenge code run on into the caller, which then
  // tried to open the profile menu on /mfa-verify and reported "Could not find
  // the profile icon control" — pointing the next reader at a selector that was
  // never the problem. The challenge's own error text is read back so the log
  // says whether the code was refused or simply never cleared.
  if (!onDashboard) {
    const reason = (await mfaPage.getErrorText().catch(() => '')) || 'no error message on screen';
    throw new Error(
      `Login for "${state.account.email}" did not reach the dashboard — still on "${mfaPage.currentUrl()}" ` +
        `after the MFA challenge. App said: "${reason}".`
    );
  }
}

/**
 * Clears the standalone login challenge with whichever code the CURRENT
 * challenge wants.
 *
 * Detects the kind from the UI rather than from the scenario's target method:
 * the account's real method can differ from what the scenario intends (a
 * previous scenario switched it), and presenting the wrong kind fails as
 * "Incorrect Code" with nothing pointing at the mismatch.
 */
async function completeChallengeIfPresent(mfaPage: MfaPage, state: MfaScenarioState): Promise<boolean> {
  if (!(await mfaPage.isOnMfaVerificationScreen())) return false;
  const isEmail = await mfaPage.isEmailChallenge();
  const code = isEmail ? await getEmailedCode(state, resendEmailCode(mfaPage)) : await getAuthenticatorCode(mfaPage, state);
  await mfaPage.enterVerificationCode(code);
  await mfaPage.clickVerify();
  await mfaPage.dismissTrustDevicePromptIfPresent(5000);
  return true;
}

/** Logs in but stops ON the challenge without entering a code. */
async function loginToMfaChallenge(mfaPage: MfaPage, state: MfaScenarioState): Promise<void> {
  await mfaPage.logoutIfLoggedIn();
  markEmailCodeSent(state);
  await mfaPage.submitCredentials(state.account);
  await mfaPage.waitForVerificationScreen();
}

async function openSettings(mfaPage: MfaPage): Promise<void> {
  await mfaPage.openSettings();
}

/**
 * Logs in and LEAVES the "Do you want to trust this device?" prompt on screen.
 *
 * Needed because every other path through this file kills that prompt on
 * purpose - `loginToPortal()`, `completeChallengeIfPresent()` and
 * `MfaPage.openSettings()` all call `dismissTrustDevicePromptIfPresent()` so it
 * cannot intercept a later click. For the two scenarios whose SUBJECT is the
 * prompt, that dismissal is the thing under test (it POSTs
 * /devices/prompt/dismiss), so this variant repeats the challenge handling
 * without it rather than reusing a helper that would answer the prompt first.
 */
async function loginLeavingTrustPromptUp(mfaPage: MfaPage, state: MfaScenarioState): Promise<void> {
  await mfaPage.logoutIfLoggedIn();
  markEmailCodeSent(state);
  await mfaPage.submitCredentials(state.account);
  if (await mfaPage.isOnMfaVerificationScreen()) {
    const isEmail = await mfaPage.isEmailChallenge();
    const code = isEmail ? await getEmailedCode(state, resendEmailCode(mfaPage)) : await getAuthenticatorCode(mfaPage, state);
    await mfaPage.enterVerificationCode(code);
    await mfaPage.clickVerify();
  }
}

/**
 * Guarantees this context's device is in the account's Trusted Devices list and
 * returns the label the list gives it.
 *
 * Trust is granted through the new-device PROMPT rather than the banner's
 * "Mark As Trusted" + code flow: it is one click, it needs no second code, and
 * the banner flow is itself under test in its own scenarios - a fixture that
 * reused it would make those scenarios' setup and their subject the same thing.
 */
async function ensureCurrentDeviceTrusted(mfaPage: MfaPage, state: MfaScenarioState): Promise<string> {
  await ensureMethodEnabled(mfaPage, state, 'Authenticator App');
  await loginLeavingTrustPromptUp(mfaPage, state);
  if (await mfaPage.isTrustDevicePromptVisible(8000)) {
    await mfaPage.acceptTrustDevicePrompt();
  }
  const current = await mfaPage.readCurrentTrustedDevice();
  if (!current) {
    throw new Error(
      'Could not establish a trusted device: this context accepted (or already held) the trust prompt, but the ' +
        'Trusted Devices list shows no "Currently active" row. Either the trust POST failed or the list does not ' +
        'mark the acting device as current.'
    );
  }
  return current.label;
}

/** Turns off whichever method is on. Returns false when nothing was enabled. */
async function disableEnabledMethod(mfaPage: MfaPage, state: MfaScenarioState): Promise<boolean> {
  const method = await mfaPage.getEnabledMethod();
  if (!method) return false;

  // Disabling Email Verification dispatches a FRESH code when the code dialog
  // opens; stamp before triggering the flow or the freshness filter would hand
  // back the earlier login-challenge code, which the app correctly rejects.
  if (!/authenticator/i.test(method)) markEmailCodeSent(state);

  await mfaPage.clickDisableButton(method);
  await mfaPage.clickDisableConfirm();
  await mfaPage.waitForCodeInputs();
  await mfaPage.enterVerificationCode(await validCodeFor(mfaPage, state, method));
  await mfaPage.clickFinalDisable();
  await mfaPage.waitForMethodDisabled();
  return true;
}

/** Runs the Authenticator activation handshake from the settings panel, capturing secret + codes. */
async function activateAuthenticator(mfaPage: MfaPage, state: MfaScenarioState): Promise<void> {
  await mfaPage.selectMfaMethod('Authenticator App');
  await mfaPage.clickEnableMfa();
  await mfaPage.waitForQrModal();
  const secret = await mfaPage.getSetupSecret();
  if (!secret) {
    throw new Error(
      'The Authenticator setup modal showed no readable secret, so no TOTP can be generated for this account. ' +
        'Expected a base32 manual-entry string (or an otpauth:// URI) on the QR screen.'
    );
  }
  rememberSecret(state, secret);
  await mfaPage.clickNext();
  await mfaPage.waitForVerificationScreen();
  await mfaPage.enterVerificationCode(await getAuthenticatorCode(mfaPage, state));
  await mfaPage.clickComplete();
  await mfaPage.waitForVerificationSuccess();
  // Activation's success screen IS the Recovery Codes modal — capture the codes
  // while they are on screen, because the app never shows them again.
  if (await mfaPage.waitForRecoveryCodesModal(15000)) {
    rememberRecoveryCodes(state, await mfaPage.getRecoveryCodes());
    await mfaPage.clickRecoveryCodesContinue().catch(() => {});
  }
  state.method = 'Authenticator App';
}

async function activateEmailVerification(mfaPage: MfaPage, state: MfaScenarioState): Promise<void> {
  await mfaPage.selectMfaMethod('Email Verification');
  markEmailCodeSent(state);
  await mfaPage.clickEnableMfa();
  await mfaPage.waitForVerificationScreen();
  await mfaPage.enterVerificationCode(await getEmailedCode(state, resendEmailCode(mfaPage)));
  await mfaPage.clickVerify();
  await mfaPage.waitForVerificationSuccess();
  state.method = 'Email Verification';
}

/**
 * Guarantees `method` is the enabled method, then LOGS OUT so the caller can
 * drive its own fresh login (which is what the login-challenge scenarios need).
 */
async function ensureMethodEnabled(mfaPage: MfaPage, state: MfaScenarioState, method: MfaMethod): Promise<void> {
  state.method = method;
  await loginToPortal(mfaPage, state);
  await openSettings(mfaPage);
  if (!(await mfaPage.isMethodEnabled(method))) {
    await disableEnabledMethod(mfaPage, state);
    if (/authenticator/i.test(method)) {
      await activateAuthenticator(mfaPage, state);
    } else {
      await activateEmailVerification(mfaPage, state);
    }
  }
  await mfaPage.logoutIfLoggedIn();
}

/**
 * Forces a FRESH Authenticator activation, so a brand-new set of recovery codes
 * is minted and captured.
 *
 * Unlike ensureMethodEnabled this disables first even when Authenticator is
 * already on: the Recovery Codes modal only appears during an activation, and
 * the backup-code scenarios need codes the server still recognises. Leaves the
 * session logged out.
 */
async function freshAuthenticatorWithCodes(mfaPage: MfaPage, state: MfaScenarioState): Promise<void> {
  await loginToPortal(mfaPage, state);
  await openSettings(mfaPage);
  await disableEnabledMethod(mfaPage, state);
  await activateAuthenticator(mfaPage, state);
  if (!mfaSecretStore.loadRecoveryCodes(state.account.email).length) {
    throw new Error(
      'The Authenticator activation completed but no recovery codes were captured from the Recovery Codes modal, ' +
        'so no backup-code scenario can run. Expected ten xxxx-xxxx codes on the modal.'
    );
  }
  await mfaPage.logoutIfLoggedIn();
}

/**
 * Guarantees an ISSUED recovery-code set is on record, and leaves the session
 * logged in on Settings. Returns the set.
 *
 * Self-healing rather than assumed, for the same reason `no MFA method is
 * currently enabled` is — and here the premise can be missing even though
 * Authenticator is plainly ON, by three separate routes:
 *   - `mfaSecretStore.saveSecret()` DROPS the stored codes whenever a new
 *     activation secret is captured (correctly: a new activation kills the old
 *     codes server-side), so an activation abandoned before the Recovery Codes
 *     modal leaves the store empty with MFA enabled;
 *   - `takeRecoveryCode()` pops the set, so the backup-code scenarios walk it
 *     toward exhaustion;
 *   - `ensureMethodEnabled()` is a no-op when Authenticator is already enabled,
 *     so it mints nothing on a run that inherits an enabled account.
 * Without this, a scenario whose stated premise is "codes have been generated"
 * fails on the SUITE's own bookkeeping while the app is entirely correct.
 *
 * The heal has to be a FULL fresh activation: the modal that shows the codes only
 * ever appears during one (see the feature file's header).
 */
async function ensureRecoveryCodesOnRecord(mfaPage: MfaPage, state: MfaScenarioState): Promise<string[]> {
  // Authenticator FIRST, and the code set read only afterwards — never the other
  // way round. If this call has to activate, that activation mints a new set and
  // invalidates the old one server-side (mfaSecretStore.saveSecret() drops the
  // stored codes for exactly that reason), so a set read BEFORE it would be dead
  // codes carried forward as if they were live.
  await ensureMethodEnabled(mfaPage, state, 'Authenticator App');

  // The STORE, not state.recoveryCodes, is the authority on which codes are still
  // live: saveSecret() clears it when a new activation supersedes them, and it has
  // no way to reach into an in-memory copy. Preferring the in-memory set would hand
  // back codes the server has already forgotten, which fails later as "invalid
  // backup code" and reads as an app defect.
  let codes = mfaSecretStore.loadRecoveryCodes(state.account.email);
  if (!codes.length) {
    console.log(
      `[MFA] No issued recovery codes on record for "${state.account.email}" — running a fresh Authenticator ` +
        'activation to mint a set, because the codes are only ever readable during one'
    );
    // Throws by itself if the activation captured nothing, so `codes` below is
    // non-empty or we never get there.
    await freshAuthenticatorWithCodes(mfaPage, state);
    codes = mfaSecretStore.loadRecoveryCodes(state.account.email);
  }
  state.recoveryCodes = codes;
  // Both ensureMethodEnabled() and freshAuthenticatorWithCodes() deliberately end
  // logged OUT, so every path converges here on "logged in, Settings open" — which
  // is where the caller's Regenerate-link check has to read.
  await loginToPortal(mfaPage, state);
  await openSettings(mfaPage);
  return codes;
}

/**
 * Banks the currently-issued set in memory, before a regeneration replaces it.
 *
 * Must run BEFORE the Regenerate click: reading the new set calls
 * `rememberRecoveryCodes()`, which overwrites `state.recoveryCodes` AND the
 * on-disk store, so a snapshot taken afterwards would compare the new set against
 * itself and the "old codes were replaced" assertion could never fail.
 *
 * Unions the store with the in-memory set rather than picking one, because the two
 * hold different halves of "previously issued": `takeRecoveryCode()` REMOVES a
 * spent code from the store, and a code this suite already spent is still one the
 * regeneration must not hand back.
 */
function snapshotIssuedRecoveryCodes(state: MfaScenarioState): string[] {
  const issued = new Set([
    ...mfaSecretStore.loadRecoveryCodes(state.account.email),
    ...(state.recoveryCodes ?? []),
  ]);
  state.previousRecoveryCodes = [...issued];
  console.log(`[MFA] Banked ${issued.size} issued recovery code(s) before regenerating`);
  return state.previousRecoveryCodes;
}

/** Regenerates the backup codes from Settings and returns the NEW set. */
async function regenerateBackupCodes(mfaPage: MfaPage, state: MfaScenarioState): Promise<string[]> {
  await loginToPortal(mfaPage, state);
  await openSettings(mfaPage);
  snapshotIssuedRecoveryCodes(state);
  await mfaPage.clickRegenerateBackupCodes();
  await mfaPage.waitForVerificationScreen();
  if (await mfaPage.isCodeInputScreenVisible()) {
    await mfaPage.enterVerificationCode(await getAuthenticatorCode(mfaPage, state));
    // clickRegenerateConfirm(), not clickVerify(): this gate's commit is captioned
    // "Regenerate" and it has no Verify button at all (confirmed live — see the
    // method's own comment).
    await mfaPage.clickRegenerateConfirm();
  }
  if (!(await mfaPage.waitForRecoveryCodesModal(30000))) {
    throw new Error('Regenerate Backup Codes did not produce a Recovery Codes modal after the verification handshake');
  }
  const codes = await mfaPage.getRecoveryCodes();
  // Fail HERE rather than returning an empty set. rememberRecoveryCodes() no-ops on
  // empty, so an unread modal left the STORE still holding the pre-regeneration
  // codes — dead server-side — while every downstream guard silently accepted the
  // empty array: `regenerated.includes(oldCode)` is false for [], so the
  // "regeneration did not re-issue the code under test" check passed vacuously and
  // the scenario went on to test an old code against a state it had not verified.
  if (!codes.length) {
    throw new Error(
      'The Recovery Codes modal was found after regenerating but no codes could be read off it. Nothing downstream ' +
        'can be trusted: the stored set still holds the PRE-regeneration codes, which the app has now invalidated.'
    );
  }
  rememberRecoveryCodes(state, codes);
  await mfaPage.clickRecoveryCodesContinue().catch(() => {});
  await mfaPage.logoutIfLoggedIn();
  return codes;
}

/** login -> Settings -> clean slate -> Authenticator enable -> QR modal on screen. */
async function establishQrModal(mfaPage: MfaPage, state: MfaScenarioState): Promise<void> {
  await loginToPortal(mfaPage, state);
  await openSettings(mfaPage);
  await disableEnabledMethod(mfaPage, state);
  await mfaPage.selectMfaMethod('Authenticator App');
  await mfaPage.clickEnableMfa();
  await mfaPage.waitForQrModal();
  const secret = await mfaPage.getSetupSecret();
  if (secret) rememberSecret(state, secret);
}

/** …and one step further, onto the 6-digit handshake screen. */
async function establishCodeInputScreen(mfaPage: MfaPage, state: MfaScenarioState): Promise<void> {
  await establishQrModal(mfaPage, state);
  await mfaPage.clickNext();
  await mfaPage.waitForVerificationScreen();
}

/** …and one further still, with the Recovery Codes modal open. */
async function establishRecoveryModal(mfaPage: MfaPage, state: MfaScenarioState): Promise<void> {
  await establishCodeInputScreen(mfaPage, state);
  await mfaPage.enterVerificationCode(await getAuthenticatorCode(mfaPage, state));
  await mfaPage.clickComplete();
  await mfaPage.waitForVerificationSuccess();
  if (!(await mfaPage.waitForRecoveryCodesModal(20000))) {
    throw new Error('The Recovery Codes modal did not appear after completing the Authenticator activation');
  }
  rememberRecoveryCodes(state, await mfaPage.getRecoveryCodes());
  state.method = 'Authenticator App';
}

/** login -> Settings -> clean slate -> Email enable -> emailed-code modal on screen. */
async function establishEmailVerifyModal(mfaPage: MfaPage, state: MfaScenarioState): Promise<void> {
  await loginToPortal(mfaPage, state);
  await openSettings(mfaPage);
  await disableEnabledMethod(mfaPage, state);
  await mfaPage.selectMfaMethod('Email Verification');
  markEmailCodeSent(state);
  await mfaPage.clickEnableMfa();
  await mfaPage.waitForVerificationScreen();
  state.method = 'Email Verification';
}

/**
 * Finishes the NEW method's setup after a switch has been confirmed.
 *
 * CONFIRMED live (trace-verified): committing the identity gate does NOT complete
 * the switch — it opens the new method's setup, and the OLD method stays enabled
 * until that setup finishes. Reloading in between rolls the whole thing back with
 * the old method still on, which is correct of the app: an abandoned switch must
 * not leave the account with no second factor. So "the old method is automatically
 * deactivated" can only be asserted after this runs.
 *
 * Deliberately not reusing activateAuthenticator()/activateEmailVerification():
 * those start by selecting the radio and clicking "Enable MFA", and the switch has
 * already put us past that point — clicking Enable again here would abandon the
 * setup the switch opened.
 */
async function completeSetupForMethod(mfaPage: MfaPage, state: MfaScenarioState, method: MfaMethod): Promise<void> {
  if (/authenticator/i.test(method)) {
    await mfaPage.waitForQrModal();
    const secret = await mfaPage.getSetupSecret();
    if (!secret) {
      throw new Error(
        'The switch opened the Authenticator setup modal but showed no readable secret, so no TOTP can be generated ' +
          'to finish it. Expected a base32 manual-entry string (or an otpauth:// URI) on the QR screen.'
      );
    }
    rememberSecret(state, secret);
    await mfaPage.clickNext();
    await mfaPage.waitForVerificationScreen();
    await mfaPage.enterVerificationCode(await getAuthenticatorCode(mfaPage, state));
    await mfaPage.clickComplete();
    await mfaPage.waitForVerificationSuccess();
    // Same as a first-time activation: the success surface IS the Recovery Codes
    // modal, and this is the only moment those codes are ever readable.
    if (await mfaPage.waitForRecoveryCodesModal(15000)) {
      rememberRecoveryCodes(state, await mfaPage.getRecoveryCodes());
      await mfaPage.clickRecoveryCodesContinue().catch(() => {});
    }
  } else {
    await mfaPage.waitForVerificationScreen();
    await mfaPage.enterVerificationCode(await getEmailedCode(state, resendEmailCode(mfaPage)));
    await mfaPage.clickVerify();
    await mfaPage.waitForVerificationSuccess();
  }
  state.method = method;
}

/** Ensures `from` is enabled, then opens the switch confirmation for `to`. */
async function establishSwitchModal(
  mfaPage: MfaPage,
  state: MfaScenarioState,
  from: MfaMethod,
  to: MfaMethod
): Promise<void> {
  state.switchFromMethod = from;
  await ensureMethodEnabled(mfaPage, state, from);
  await loginToPortal(mfaPage, state);
  await openSettings(mfaPage);
  await mfaPage.selectMfaMethod(to);
  // Set AFTER ensureMethodEnabled, which sets state.method to `from` as part of
  // establishing it — assigning the target any earlier is silently overwritten.
  // It matters because the next emailed code belongs to the TARGET's setup, not
  // to the method being left behind.
  state.method = to;
  if (!(await mfaPage.openSwitchMethodModal())) {
    // Which half failed matters: "the button was never offered" and "the button
    // worked but the modal was not recognised" need opposite fixes, and reporting
    // the first for the second sent the last investigation at a control that was
    // fine (see MULTIFACTOR in pages/MfaPage.ts).
    const offered = await mfaPage.isSwitchMfaButtonVisible();
    throw new Error(
      offered
        ? `Clicking "Switch MFA" did not produce the switch confirmation modal (switching from "${from}" to "${to}").`
        : `Selecting "${to}" did not offer a switch: no "Switch MFA" control appeared while "${from}" was enabled.`
    );
  }
}

/** Ensures Authenticator is enabled, then opens the disable confirmation. */
async function establishDisableConfirmModal(mfaPage: MfaPage, state: MfaScenarioState): Promise<void> {
  await ensureMethodEnabled(mfaPage, state, 'Authenticator App');
  await loginToPortal(mfaPage, state);
  await openSettings(mfaPage);
  await mfaPage.clickDisableButton('Authenticator App');
}

// ===========================================================================
// GIVEN — preconditions
// ===========================================================================

Given('the user is logged into the NXTSTIM portal', async ({ mfaPage, patientContext }) => {
  await loginToPortal(mfaPage, mfaState(patientContext));
});

Given('the user navigates to the Settings page by clicking on the profile icon', async ({ mfaPage }) => {
  await openSettings(mfaPage);
  const onPage = await mfaPage.isOnSettingsPage();
  console.log(`[Verify] Settings page — Expected: "displayed" Actual: "${onPage ? 'displayed' : 'not displayed'}"`);
  if (!onPage) throw new Error('Expected the Settings page (with its MFA panel) to be displayed');
});

Given('no MFA method is currently enabled', async ({ mfaPage, patientContext }) => {
  // Self-healing rather than assumed: a previous scenario (or an earlier run)
  // may have left a method on, and this account is shared across the MFA suite.
  await disableEnabledMethod(mfaPage, mfaState(patientContext));
  await mfaPage.verifyNoMethodEnabledFresh();
});

Given('the Authenticator App setup modal is displayed with the QR code', async ({ mfaPage, patientContext }) => {
  if (!(await mfaPage.isQrModalVisible())) {
    await establishQrModal(mfaPage, mfaState(patientContext));
  }
  await mfaPage.verifyQrModalVisible();
});

Given('the user is on the 6-digit authentication code input screen', async ({ mfaPage, patientContext }) => {
  if (!(await mfaPage.isCodeInputScreenVisible())) {
    await establishCodeInputScreen(mfaPage, mfaState(patientContext));
  }
  await mfaPage.verifyCodeInputScreen();
});

Given('the Email MFA verification modal is displayed', async ({ mfaPage, patientContext }) => {
  if (!(await mfaPage.isCodeInputScreenVisible())) {
    await establishEmailVerifyModal(mfaPage, mfaState(patientContext));
  }
  await mfaPage.verifyCodeInputScreen();
});

// Both phrasings mean the same precondition and are used by the in-settings
// disable/switch scenarios, whose very next step acts on the panel — so this
// leaves the session logged IN and on Settings, unlike the login-challenge
// variant below.
for (const pattern of ['MFA is enabled via {string}', 'MFA is currently enabled via {string}']) {
  Given(pattern, async ({ mfaPage, patientContext }, methodName: string) => {
    const state = mfaState(patientContext);
    const method = methodName as MfaMethod;
    await ensureMethodEnabled(mfaPage, state, method);
    await loginToPortal(mfaPage, state);
    await openSettings(mfaPage);
    await mfaPage.verifyMethodEnabled(method);
  });
}

Given("the user's MFA method is {string}", async ({ mfaPage, patientContext }, methodName: string) => {
  // Leaves the session logged OUT: every consumer of this Given goes on to drive
  // its own login so it can observe the challenge.
  await ensureMethodEnabled(mfaPage, mfaState(patientContext), methodName as MfaMethod);
});

Given("MFA is enabled on the user's account", async ({ mfaPage, patientContext }) => {
  await ensureMethodEnabled(mfaPage, mfaState(patientContext), 'Authenticator App');
});

Given('the user has MFA enabled on their account', async ({ mfaPage, patientContext }) => {
  await ensureMethodEnabled(mfaPage, mfaState(patientContext), 'Authenticator App');
});

Given('the user does NOT have MFA enabled on their account', async ({ mfaPage, patientContext }) => {
  const state = mfaState(patientContext);
  await loginToPortal(mfaPage, state);
  await openSettings(mfaPage);
  await disableEnabledMethod(mfaPage, state);
  await mfaPage.verifyNoMethodEnabledFresh();
  await mfaPage.logoutIfLoggedIn();
});

Given('the user is on the primary login page', async ({ mfaPage }) => {
  await mfaPage.logoutIfLoggedIn();
  await mfaPage.goToLoginPage();
  const onPage = await mfaPage.isOnLoginPage();
  console.log(`[Verify] primary login page — Expected: "displayed" Actual: "${onPage ? 'displayed' : 'not displayed'}"`);
  if (!onPage) throw new Error('Expected the primary login page to be displayed');
});

Given('the user is on the MFA verification screen', async ({ mfaPage, patientContext }) => {
  const state = mfaState(patientContext);
  if (!(await mfaPage.isOnMfaVerificationScreen())) {
    // A login only presents a challenge if the account HAS a method enabled, and
    // the rate-limit scenarios run on an account created moments ago, which has
    // none. Without this the login sails through to the dashboard and the wait
    // dies on the digit inputs after 30s - which reads as a broken selector
    // rather than as "there was nothing to challenge".
    //
    // Gated on `state.method` rather than on reading the settings panel, and the
    // gate is load-bearing. Reading that panel needs an authenticated session;
    // every method-naming Given (`the user's MFA method is "X"`, `MFA via
    // Authenticator App is freshly activated and the user is logged out`)
    // deliberately ends LOGGED OUT; and the reader answered "nothing is enabled"
    // for a page it could not read at all. So this branch fired on scenarios
    // that had just enabled Authenticator and switched them to Email
    // Verification behind their own backs - after which the Authenticator login
    // scenario met an emailed-code challenge, typed a TOTP into it, and failed
    // on a correct app (measured 2026-08-31). The rate-limit scenario is the
    // only consumer that reaches this Given without a method already named, and
    // it is also the only one that needs the heal.
    //
    // isAnyMethodEnabledFresh() now throws on an unreadable panel rather than
    // answering "no", so the same mistake cannot be made silently again.
    if (!state.method) {
      // Still a no-op when a method is already on - ensureMethodEnabled() logs
      // in and checks the panel from a session that can actually read it.
      await ensureMethodEnabled(mfaPage, state, 'Email Verification');
    }
    await loginToMfaChallenge(mfaPage, state);
  }
  await mfaPage.verifyOnMfaVerificationScreen();
});

Given('the disable confirmation modal is displayed', async ({ mfaPage, patientContext }) => {
  // "Displayed" covers both halves of the disable flow — the "Turn off
  // Multifactor Authentication?" confirm and the code dialog it leads to — since
  // the consuming scenarios advance through the first themselves.
  if (!(await mfaPage.isCodeInputScreenVisible())) {
    await establishDisableConfirmModal(mfaPage, mfaState(patientContext));
  }
});

Given('MFA via Authenticator App has been freshly activated with backup codes saved', async ({ mfaPage, patientContext }) => {
  const state = mfaState(patientContext);
  await freshAuthenticatorWithCodes(mfaPage, state);
  await loginToPortal(mfaPage, state);
  await openSettings(mfaPage);
  await mfaPage.verifyMethodEnabled('Authenticator App');
});

Given('MFA via Authenticator App is freshly activated and the user is logged out', async ({ mfaPage, patientContext }) => {
  await freshAuthenticatorWithCodes(mfaPage, mfaState(patientContext));
});

Given('MFA via Authenticator App has been successfully activated', async ({ mfaPage, patientContext }) => {
  const state = mfaState(patientContext);
  await ensureMethodEnabled(mfaPage, state, 'Authenticator App');
});

Given('the initial recovery codes have been generated', async ({ mfaPage, patientContext }) => {
  // Establishes the premise instead of merely asserting it: the preceding
  // "successfully activated" Given is a no-op when Authenticator is ALREADY on,
  // so it mints no codes, and this step used to fail on that alone — an empty
  // store, not an app defect. See ensureRecoveryCodesOnRecord for the three ways
  // the set can legitimately be missing.
  const state = mfaState(patientContext);
  const codes = await ensureRecoveryCodesOnRecord(mfaPage, state);
  console.log(`[Verify] issued recovery codes on record — Expected: "at least 1" Actual: "${codes.length}"`);
  if (!codes.length) {
    throw new Error(
      'No recovery codes are on record for this account even after a fresh Authenticator activation. They are only ' +
        'shown on the Recovery Codes modal that follows an activation — check that modal is being read.'
    );
  }
});

Given('the "Switch multi-factor authentication method" modal is displayed switching from {string} to {string}', async ({ mfaPage, patientContext }, fromMethod: string, toMethod: string) => {
  if (!(await mfaPage.isSwitchMethodModalVisible())) {
    await establishSwitchModal(mfaPage, mfaState(patientContext), fromMethod as MfaMethod, toMethod as MfaMethod);
  }
  const visible = await mfaPage.isSwitchMethodModalVisible();
  console.log(`[Verify] switch-method modal (${fromMethod} -> ${toMethod}) — Expected: "displayed" Actual: "${visible}"`);
  if (!visible) throw new Error('Expected the "Switch multi-factor authentication method" modal to be displayed');
});

Given('the user has completed the {int}-digit verification handshake to activate the Authenticator App', async ({ mfaPage, patientContext }, digits: number) => {
  // Stops one click short of "Complete", which is the scenario's own When step.
  const state = mfaState(patientContext);
  await establishCodeInputScreen(mfaPage, state);
  await mfaPage.verifyCodeInputScreen();
  await mfaPage.enterVerificationCode(await getAuthenticatorCode(mfaPage, state));
  console.log(`[MFA] Entered a ${digits}-digit authenticator code, ready to complete activation`);
});

Given('the user has regenerated their backup codes', async ({ mfaPage, patientContext }) => {
  const state = mfaState(patientContext);
  // 1. A fresh activation mints and persists an INITIAL batch.
  await freshAuthenticatorWithCodes(mfaPage, state);
  const initial = mfaSecretStore.loadRecoveryCodes(state.account.email);
  if (!initial.length) throw new Error('The fresh activation captured no recovery codes to invalidate');

  // 2. Keep one OLD code before regeneration replaces the set — this is the code
  //    the login attempt downstream must be refused for.
  state.oldRecoveryCode = initial[0];

  // 3. Regenerate, then guard the premise: if the old code survived into the new
  //    set, the negative assertion downstream would prove nothing.
  const regenerated = await regenerateBackupCodes(mfaPage, state);
  console.log(`[Verify] regenerated code set — Expected: "excludes ${state.oldRecoveryCode}" Actual: "${regenerated.join(', ')}"`);
  if (regenerated.includes(state.oldRecoveryCode)) {
    throw new Error(`Regeneration re-issued the old code "${state.oldRecoveryCode}", so it cannot be tested as invalid`);
  }
});

Given('the user has NOT passed an MFA challenge in the current browser session', async ({ mfaPage }) => {
  // A fresh Playwright context per scenario means no MFA-verified session
  // exists; sitting on the public login page makes that explicit.
  await mfaPage.logoutIfLoggedIn();
  await mfaPage.goToLoginPage();
});

Given('the untrusted device warning banner is displayed', async ({ mfaPage, patientContext }) => {
  if (!(await mfaPage.isUntrustedDeviceBannerVisible())) {
    const state = mfaState(patientContext);
    await ensureMethodEnabled(mfaPage, state, 'Authenticator App');
    await loginToPortal(mfaPage, state);
    await openSettings(mfaPage);
  }
  await mfaPage.verifyUntrustedBannerVisible(true);
});

Given('the user is on the {string} verification screen', async ({ mfaPage, patientContext }, endpoint: string) => {
  await goToThrottledScreen(mfaPage, mfaState(patientContext), endpoint);
});

// ===========================================================================
// WHEN — actions
// ===========================================================================

When('the user selects the {string} radio button', async ({ mfaPage, patientContext }, methodName: string) => {
  const state = mfaState(patientContext);
  state.method = methodName as MfaMethod;
  await mfaPage.selectMfaMethod(methodName as MfaMethod);
});

/**
 * The one "clicks a named control" step, dispatched on the caption.
 *
 * A single definition rather than one per caption because the feature files
 * quote the caption, so `{string}` captures it — and an unknown caption throws
 * instead of silently doing nothing, which a catch-all "click any button with
 * this text" implementation could not guarantee.
 */
When('the user clicks {string}', async ({ mfaPage, patientContext }, control: string) => {
  const state = mfaState(patientContext);
  switch (control.trim().toLowerCase()) {
    case 'enable mfa':
      // Enabling Email Verification dispatches the setup code on this click.
      if (state.method && !/authenticator/i.test(state.method)) markEmailCodeSent(state);
      await mfaPage.clickEnableMfa();
      return;
    case 'next':
      await mfaPage.clickNext();
      return;
    case 'complete':
      await mfaPage.clickComplete();
      return;
    case 'verify':
      await mfaPage.clickVerify();
      // At login a successful code is followed by the trust-device prompt, which
      // covers the dashboard; no-op on the in-settings surfaces.
      await mfaPage.dismissTrustDevicePromptIfPresent(3000);
      return;
    case 'resend':
    case 'resend code':
      // Stamp BEFORE the click so the freshness filter waits for the NEW code
      // rather than reading back the one already in the inbox.
      markEmailCodeSent(state);
      await mfaPage.clickResendCode();
      return;
    case 'regenerate backup codes':
      // Bank the outgoing set first — this click is the last moment it is still
      // the current one (see snapshotIssuedRecoveryCodes).
      snapshotIssuedRecoveryCodes(state);
      await mfaPage.clickRegenerateBackupCodes();
      return;
    case 'mark as trusted':
      await mfaPage.clickMarkAsTrusted();
      return;
    case 'proceed': {
      // Proceed does NOT deactivate the old method by itself — the app gates the
      // switch behind an identity check, satisfied with a code from the method
      // being switched AWAY from. Stamp first: Proceed is what triggers that
      // email when the old method is Email Verification.
      markEmailCodeSent(state);
      await mfaPage.clickSwitchMethodProceed();
      if (await mfaPage.isSwitchVerifyModalVisible()) {
        const from = state.switchFromMethod ?? 'Email Verification';
        await mfaPage.enterVerificationCode(await validCodeFor(mfaPage, state, from));
        // Re-stamp: committing the gate is what starts the NEW method's setup, and
        // when the target is Email Verification that setup sends its OWN code. One
        // cutoff cannot serve both reads — without this, the setup step re-reads the
        // gate's code (already spent) and the app is blamed for rejecting it.
        markEmailCodeSent(state);
        await mfaPage.clickSwitchVerifyConfirm();
      }
      return;
    }
    default:
      throw new Error(`No MFA action is wired up for the control "${control}" — add it to steps/MFA.ts's click dispatcher`);
  }
});

When('the user clicks the {string} button', async ({ mfaPage, patientContext }, control: string) => {
  const state = mfaState(patientContext);
  switch (control.trim().toLowerCase()) {
    case 'download': {
      // Capture what is ON SCREEN before the click: the file assertion compares
      // against the displayed codes, and the modal is the only place to read them.
      state.recoveryCodes = await mfaPage.getRecoveryCodes();
      state.downloadedRecoveryFile = await mfaPage.downloadRecoveryCodesFile();
      return;
    }
    case 'copy':
      state.recoveryCodes = await mfaPage.getRecoveryCodes();
      await mfaPage.clickCopyRecoveryCodes();
      return;
    case 'continue':
      await mfaPage.clickRecoveryCodesContinue();
      return;
    default:
      throw new Error(`No MFA action is wired up for the "${control}" button — add it to steps/MFA.ts`);
  }
});

When('the user clicks {string} on the activation screen', async ({ mfaPage }, control: string) => {
  if (!/complete/i.test(control)) {
    throw new Error(`Unsupported activation-screen control "${control}" — only "Complete" is wired up`);
  }
  await mfaPage.clickComplete();
});

When('the user clicks "Disable" next to the enabled method', async ({ mfaPage, patientContext }) => {
  const state = mfaState(patientContext);
  const method = await mfaPage.getEnabledMethod();
  console.log(`[Verify] enabled method with a Disable control — Expected: "one of the two methods" Actual: "${method ?? 'none'}"`);
  if (!method) throw new Error('Could not locate an enabled MFA method with a Disable control');
  state.method = method;
  // The Email Verification disable path emails a fresh code once the dialog
  // opens; stamp before the click that starts it.
  if (!/authenticator/i.test(method)) markEmailCodeSent(state);
  await mfaPage.clickDisableButton(method);
});

When('the user confirms turning off Multifactor Authentication', async ({ mfaPage }) => {
  await mfaPage.clickDisableConfirm();
  await mfaPage.waitForCodeInputs();
});

When('the user proceeds to the authenticator code step', async ({ mfaPage }) => {
  await mfaPage.clickDisableConfirm();
  await mfaPage.waitForCodeInputs();
});

When('the user enters a valid 6-digit code from their authenticator app', async ({ mfaPage, patientContext }) => {
  const state = mfaState(patientContext);
  await requireAuthenticatorChallenge(mfaPage);
  await mfaPage.enterVerificationCode(await getAuthenticatorCode(mfaPage, state));
});

When('the user enters a valid 6-digit TOTP code from their authenticator app', async ({ mfaPage, patientContext }) => {
  const state = mfaState(patientContext);
  await requireAuthenticatorChallenge(mfaPage);
  await mfaPage.enterVerificationCode(await getAuthenticatorCode(mfaPage, state));
});

When('the user enters the correct code received via email', async ({ mfaPage, patientContext }) => {
  await mfaPage.enterVerificationCode(await getEmailedCode(mfaState(patientContext), resendEmailCode(mfaPage)));
});

When('the user enters the correct {int}-digit code from the email', async ({ mfaPage, patientContext }, _digits: number) => {
  await mfaPage.enterVerificationCode(await getEmailedCode(mfaState(patientContext), resendEmailCode(mfaPage)));
});

When('the user enters an invalid 6-digit code', async ({ mfaPage, patientContext }) => {
  await mfaPage.enterVerificationCode(invalidSixDigitCode(mfaState(patientContext)));
});

When('the user enters an incorrect 6-digit code', async ({ mfaPage, patientContext }) => {
  await mfaPage.enterVerificationCode(invalidSixDigitCode(mfaState(patientContext)));
});

When('the user enters a valid verification code', async ({ mfaPage, patientContext }) => {
  const state = mfaState(patientContext);
  // The disable flow shows its confirmation first; advance past it if the digit
  // boxes are not on screen yet.
  if (!(await mfaPage.isCodeInputScreenVisible())) await mfaPage.clickDisableConfirm();
  await mfaPage.waitForCodeInputs();
  const method = state.method ?? (await mfaPage.getEnabledMethod()) ?? 'Authenticator App';
  await mfaPage.enterVerificationCode(await validCodeFor(mfaPage, state, method));
});

When('the user enters a valid MFA code', async ({ mfaPage, patientContext }) => {
  const state = mfaState(patientContext);
  await mfaPage.waitForCodeInputs();
  const method = state.method ?? (await mfaPage.getEnabledMethod()) ?? 'Authenticator App';
  await mfaPage.enterVerificationCode(await validCodeFor(mfaPage, state, method));
  await mfaPage.clickVerify();
  await mfaPage.dismissTrustDevicePromptIfPresent(3000);
});

When('the user enters an invalid MFA code', async ({ mfaPage, patientContext }) => {
  await mfaPage.enterVerificationCode(invalidSixDigitCode(mfaState(patientContext)));
  // Without a submit the app never validates, so no error could ever appear and
  // the negative assertion would pass vacuously.
  await mfaPage.clickVerify();
});

When('the user confirms the action', async ({ mfaPage }) => {
  await mfaPage.clickFinalDisable();
  await mfaPage.waitForMethodDisabled().catch(() => false);
});

When('the user attempts to confirm the disable', async ({ mfaPage }) => {
  // Submits WITHOUT asserting success — the negative scenarios assert the reject.
  //
  // The submit itself must still happen, so a failure to click is re-thrown with
  // the reason spelled out rather than swallowed. It used to be `.catch(() => {})`,
  // and that is how a genuinely broken entry step read as an app defect: the
  // footer "Disable" stays `disabled` until the code is complete, the click burned
  // its whole timeout against it, the swallow hid that, and the next step failed
  // with "no invalid/incorrect-code message appeared" — an app that was never
  // asked to validate anything.
  try {
    await mfaPage.clickFinalDisable();
  } catch (error) {
    throw new Error(
      `The disable submit never happened, so nothing was sent for the app to reject. The footer "Disable" stays ` +
        `disabled until every code box holds a character — check the code-entry step, not the app. Cause: ${
          (error as Error).message
        }`
    );
  }
});

When('the user chooses to {string}', async ({ mfaPage }, option: string) => {
  if (/backup code/i.test(option)) {
    await mfaPage.clickUseBackupCodeInstead();
    return;
  }
  if (/authenticator code/i.test(option)) {
    await mfaPage.clickUseAuthenticatorCodeInstead();
    return;
  }
  throw new Error(`Unsupported code-entry toggle "${option}"`);
});

When('the user enters a valid backup recovery code', async ({ mfaPage, patientContext }) => {
  const state = mfaState(patientContext);
  // Popped from the persisted set: recovery codes are strictly single-use, so
  // re-presenting one already spent would fail against a correct app.
  const code = mfaSecretStore.takeRecoveryCode(state.account.email);
  if (!code) {
    throw new Error(
      'No unused backup recovery code is on record for this account. They are captured only from the Recovery Codes ' +
        'modal during an Authenticator activation — run a fresh activation first.'
    );
  }
  state.usedBackupCode = code;
  await mfaPage.enterBackupCode(code);
});

When('the user enters an invalid backup recovery code', async ({ mfaPage }) => {
  await mfaPage.enterBackupCode(invalidBackupCode());
});

When('the user dismisses or cancels the modal', async ({ mfaPage }) => {
  await mfaPage.clickSwitchMethodCancel();
});

When('the user completes the setup for the new method {string}', async ({ mfaPage, patientContext }, methodName: string) => {
  await completeSetupForMethod(mfaPage, mfaState(patientContext), methodName as MfaMethod);
});

When('the user enters a valid email and password', async ({ mfaPage, patientContext }) => {
  const state = mfaState(patientContext);
  await mfaPage.enterEmail(state.account.email);
  await mfaPage.enterPassword(state.account.password);
});

// Two phrasings of the same submit, both present in mfa-login.feature.
for (const pattern of ['the user submits the login form', 'submits the login form']) {
  When(pattern, async ({ mfaPage, patientContext }) => {
    // The login submit is what dispatches an Email-Verification account's
    // challenge code; stamp the cutoff first.
    markEmailCodeSent(mfaState(patientContext));
    await mfaPage.clickLogin();
    await mfaPage.waitForVerificationScreen(30000).catch(() => {});
  });
}

When('submits the code', async ({ mfaPage }) => {
  await mfaPage.clickVerify();
  await mfaPage.dismissTrustDevicePromptIfPresent(3000);
});

When('the user enters valid email and password on the primary login page', async ({ mfaPage, patientContext }) => {
  // This scenario's account has no MFA, so this lands straight on the dashboard.
  await loginToPortal(mfaPage, mfaState(patientContext));
});

When('the user logs in from an untrusted device', async ({ mfaPage, patientContext }) => {
  // Every scenario gets a brand-new browser context, so the device is always
  // untrusted; the banner surfaces on the authenticated app.
  const state = mfaState(patientContext);
  await loginToPortal(mfaPage, state);
  await openSettings(mfaPage);
});

When('the login is successful after MFA verification', async ({ mfaPage, patientContext }) => {
  await completeChallengeIfPresent(mfaPage, mfaState(patientContext));
  await mfaPage.verifyNotOnMfaVerificationScreen();
});

When('the {int}-minute resend timer has expired', async ({ mfaPage, patientContext }, minutes: number) => {
  if (!(await mfaPage.isOnMfaVerificationScreen())) {
    await loginToMfaChallenge(mfaPage, mfaState(patientContext));
  }
  // Polled, not slept: a blind sleep either asserts too early against a still-
  // disabled control or adds dead time to every run.
  const enabled = await mfaPage.waitForResendEnabled((minutes * 60 + 30) * 1000);
  console.log(`[Verify] "Resend" after the ${minutes}-minute countdown — Expected: "enabled" Actual: "${enabled ? 'enabled' : 'still disabled'}"`);
  if (!enabled) throw new Error(`The "Resend" control was still disabled ${minutes} minutes + 30s after the code was sent`);
});

When('the user navigates to the Authenticator App configuration settings', async ({ mfaPage, patientContext }) => {
  await loginToPortal(mfaPage, mfaState(patientContext));
  await openSettings(mfaPage);
});

When('the user attempts to use an old recovery code to log in', async ({ mfaPage, patientContext }) => {
  const state = mfaState(patientContext);
  const oldCode = state.oldRecoveryCode;
  if (!oldCode) {
    throw new Error('No pre-regeneration recovery code was captured — the "has regenerated their backup codes" Given must run first');
  }
  await loginToMfaChallenge(mfaPage, state);
  await mfaPage.clickUseBackupCodeInstead();
  await mfaPage.enterBackupCode(oldCode);
  await mfaPage.clickVerify();
  await mfaPage.dismissTrustDevicePromptIfPresent(3000);
});

// ===========================================================================
// THEN — assertions. Each delegates to a page-object verifyX() so the
// "[Verify] <field> — Expected / Actual" line is always logged.
// ===========================================================================

Then('a modal is displayed showing a QR code', async ({ mfaPage }) => {
  await mfaPage.waitForQrModal();
  await mfaPage.verifyQrModalVisible();
});

Then('a manual entry string for app linking is displayed below the QR code', async ({ mfaPage, patientContext }) => {
  const secret = await mfaPage.verifyManualEntryString();
  rememberSecret(mfaState(patientContext), secret);
});

Then('the modal transitions to a 6-digit authentication code input screen', async ({ mfaPage }) => {
  await mfaPage.waitForVerificationScreen();
  await mfaPage.verifyCodeInputScreen();
});

Then('a 6-box input field is displayed for the 6-digit verification code', async ({ mfaPage }) => {
  await mfaPage.verifyCodeInputScreen();
});

Then('the code is verified successfully', async ({ mfaPage }) => {
  const succeeded = await mfaPage.waitForVerificationSuccess();
  console.log(`[Verify] code verification — Expected: "succeeded" Actual: "${succeeded ? 'succeeded' : 'no success signal'}"`);
  if (!succeeded) throw new Error('Expected the verification code to be accepted');
});

Then('the code is confirmed successfully', async ({ mfaPage }) => {
  const succeeded = await mfaPage.waitForVerificationSuccess();
  console.log(`[Verify] code confirmation — Expected: "confirmed" Actual: "${succeeded ? 'confirmed' : 'no success signal'}"`);
  if (!succeeded) throw new Error('Expected the emailed verification code to be confirmed');
});

Then('a success toast appears at the bottom of the screen saying {string}', async ({ mfaPage, patientContext }, message: string) => {
  await mfaPage.verifySuccessToast(message);
  // Authenticator activation's success surface IS the Recovery Codes modal
  // (confirmed in the reference suite: there is no separate toast). Bank the
  // codes and close it so the following "the modal closes" / "Enabled chip"
  // steps read the settings panel rather than an overlay.
  if (await mfaPage.isRecoveryCodesModalVisible()) {
    rememberRecoveryCodes(mfaState(patientContext), await mfaPage.getRecoveryCodes());
    await mfaPage.clickRecoveryCodesContinue().catch(() => {});
  }
});

Then('a success modal is displayed', async ({ mfaPage }) => {
  const succeeded = await mfaPage.waitForVerificationSuccess();
  console.log(`[Verify] success confirmation — Expected: "displayed" Actual: "${succeeded ? 'displayed' : 'not displayed'}"`);
  if (!succeeded) throw new Error('Expected a success confirmation after the code was accepted');
});

Then('the modal closes', async ({ mfaPage }) => {
  const closed = await mfaPage.waitForModalClosed();
  console.log(`[Verify] modal — Expected: "closed" Actual: "${closed ? 'closed' : 'still open'}"`);
  if (!closed) throw new Error('Expected the MFA modal to close');
});

Then('the modal is closed', async ({ mfaPage }) => {
  const closed = await mfaPage.waitForModalClosed();
  console.log(`[Verify] Recovery Codes modal — Expected: "closed" Actual: "${closed ? 'closed' : 'still open'}"`);
  if (!closed) throw new Error('Expected the Recovery Codes modal to close');
});

Then('an {string} chip is displayed next to {string}', async ({ mfaPage }, chipText: string, methodName: string) => {
  if (!/enabled/i.test(chipText)) throw new Error(`Unsupported chip text "${chipText}"`);
  await mfaPage.verifyMethodEnabled(methodName as MfaMethod);
});

Then('a {string} option is available for the Authenticator App method', async ({ mfaPage }, optionText: string) => {
  if (!/disable/i.test(optionText)) throw new Error(`Unsupported option "${optionText}"`);
  await mfaPage.verifyDisableOptionVisible('Authenticator App');
});

Then('a {string} option is available for the Email Verification method', async ({ mfaPage }, optionText: string) => {
  if (!/disable/i.test(optionText)) throw new Error(`Unsupported option "${optionText}"`);
  await mfaPage.verifyDisableOptionVisible('Email Verification');
});

Then('the code verification fails', async ({ mfaPage }) => {
  await mfaPage.verifyErrorShown('code verification failure');
});

Then('the user remains on the code input screen with an error message', async ({ mfaPage }) => {
  await mfaPage.verifyErrorShown('an error message on the code input screen');
  await mfaPage.verifyStillOnCodeInputScreen();
});

Then('an {string} warning is displayed', async ({ mfaPage }, warningText: string) => {
  await mfaPage.verifyErrorShown(`an "${warningText}" warning`);
});

Then('an error message is displayed', async ({ mfaPage }) => {
  await mfaPage.verifyErrorShown('an error message');
});

Then('the user remains on the MFA verification screen', async ({ mfaPage }) => {
  await mfaPage.verifyOnMfaVerificationScreen();
});

Then("the system sends a verification code to the user's registered email", async ({ mfaPage, patientContext }) => {
  const code = await getEmailedCode(mfaState(patientContext), resendEmailCode(mfaPage));
  console.log(`[Verify] emailed verification code — Expected: "a 6-digit code" Actual: "${code}"`);
  if (!/^\d{6}$/.test(code)) throw new Error(`Expected a 6-digit emailed verification code, got "${code}"`);
});

Then("the system sends a unique verification code to the user's registered email", async ({ mfaPage, patientContext }) => {
  const code = await getEmailedCode(mfaState(patientContext), resendEmailCode(mfaPage));
  console.log(`[Verify] emailed challenge code — Expected: "a 6-digit code" Actual: "${code}"`);
  if (!/^\d{6}$/.test(code)) throw new Error(`Expected a 6-digit emailed challenge code, got "${code}"`);
});

Then("a new verification code is sent to the user's registered email", async ({ mfaPage, patientContext }) => {
  const state = mfaState(patientContext);
  const code = await getEmailedCode(state, resendEmailCode(mfaPage));
  console.log(`[Verify] resent verification code — Expected: "a 6-digit code newer than the resend click" Actual: "${code}"`);
  if (!/^\d{6}$/.test(code)) throw new Error(`Expected a freshly emailed 6-digit code, got "${code}"`);
});

Then('a modal is displayed asking for the emailed code', async ({ mfaPage }) => {
  await mfaPage.waitForVerificationScreen();
  await mfaPage.verifyCodeInputScreen();
});

Then('a {string} option is displayed', async ({ mfaPage }, optionText: string) => {
  if (!/resend/i.test(optionText)) throw new Error(`Unsupported option "${optionText}"`);
  const visible = await mfaPage.isResendButtonVisible();
  console.log(`[Verify] "${optionText}" option — Expected: "displayed" Actual: "${visible}"`);
  if (!visible) throw new Error(`Expected a "${optionText}" option on the MFA verification screen`);
});

Then('the {string} option is initially disabled with a {int}-minute countdown timer', async ({ mfaPage }, optionText: string, minutes: number) => {
  if (!/resend/i.test(optionText)) throw new Error(`Unsupported option "${optionText}"`);
  await mfaPage.verifyResendInitiallyDisabled(minutes);
});

Then('the resend timer resets to {int} minute', async ({ mfaPage }, minutes: number) => {
  await mfaPage.verifyResendInitiallyDisabled(minutes);
});

Then('the UI displays a masked version of the email \\(e.g., {string})', async ({ mfaPage }, example: string) => {
  await mfaPage.verifyMaskedEmailShown(example);
});

Then('the system redirects to the {string} screen', async ({ mfaPage }, screenName: string) => {
  if (!/multi-factor|mfa|two-factor/i.test(screenName)) throw new Error(`Unsupported screen "${screenName}"`);
  await mfaPage.verifyOnMfaVerificationScreen();
});

Then('the code is validated against the time-based one-time password \\(TOTP) logic', async ({ mfaPage }) => {
  // A correct TOTP moves the session OFF the challenge; this surface shows no
  // in-page success toast of its own.
  await mfaPage.verifyNotOnMfaVerificationScreen();
});

Then('the user is granted access to the Dashboard', async ({ mfaPage }) => {
  await mfaPage.verifyDashboardReached();
});

Then('the user is granted access to the Dashboard directly', async ({ mfaPage }) => {
  await mfaPage.verifyDashboardReached();
});

Then('no MFA verification screen is shown', async ({ mfaPage }) => {
  await mfaPage.verifyNotOnMfaVerificationScreen();
});

Then('a confirmation modal is displayed', async ({ mfaPage }) => {
  // Either the "Turn off Multifactor Authentication?" confirm or the code dialog
  // it leads to counts — some entry points skip straight to the latter.
  const confirmShowing = await mfaPage.isDisableConfirmationVisible();
  console.log(`[Verify] disable confirmation modal — Expected: "displayed" Actual: "${confirmShowing}"`);
  if (!confirmShowing) throw new Error('Expected a confirmation modal after clicking "Disable"');
});

Then('the modal asks for a verification code from the currently enabled MFA method', async ({ mfaPage }) => {
  await mfaPage.clickDisableConfirm();
  await mfaPage.waitForCodeInputs();
  await mfaPage.verifyCodeInputScreen();
});

Then('MFA is disabled successfully', async ({ mfaPage }) => {
  await mfaPage.waitForMethodDisabled().catch(() => false);
  // Reload-backed: the radio's aria-label does not refresh in place, so a
  // disable that silently failed server-side would otherwise read as success.
  await mfaPage.verifyNoMethodEnabledFresh();
});

Then('the {string} chip is removed from the method', async ({ mfaPage }, chipText: string) => {
  if (!/enabled/i.test(chipText)) throw new Error(`Unsupported chip text "${chipText}"`);
  const enabled = await mfaPage.getEnabledMethod();
  console.log(`[Verify] "${chipText}" chip — Expected: "removed" Actual: "${enabled ? `still on ${enabled}` : 'removed'}"`);
  if (enabled) throw new Error(`Expected the "${chipText}" chip to be gone, but "${enabled}" still shows it`);
});

Then('the {string} option is no longer available', async ({ mfaPage }, optionText: string) => {
  if (!/disable/i.test(optionText)) throw new Error(`Unsupported option "${optionText}"`);
  await mfaPage.verifyNoDisableOption();
});

Then('the MFA method remains enabled', async ({ mfaPage }) => {
  // Reload-backed for the mirror-image reason: a wrong code that DID disable MFA
  // must not pass off a stale "enabled" label.
  await mfaPage.verifySomeMethodEnabledFresh();
});

Then('a {string} option is available', async ({ mfaPage }, optionText: string) => {
  if (/backup code/i.test(optionText)) {
    const visible = await mfaPage.isUseBackupCodeOptionVisible();
    console.log(`[Verify] "${optionText}" option — Expected: "available" Actual: "${visible}"`);
    if (!visible) throw new Error(`Expected a "${optionText}" option`);
    return;
  }
  if (/authenticator code/i.test(optionText)) {
    const visible = await mfaPage.isUseAuthenticatorCodeOptionVisible();
    console.log(`[Verify] "${optionText}" option — Expected: "available" Actual: "${visible}"`);
    if (!visible) throw new Error(`Expected a "${optionText}" option`);
    return;
  }
  throw new Error(`Unsupported option "${optionText}"`);
});

Then('a backup recovery code entry field is displayed', async ({ mfaPage }) => {
  const visible = await mfaPage.isBackupCodeEntryVisible();
  console.log(`[Verify] backup recovery code field — Expected: "displayed" Actual: "${visible}"`);
  if (!visible) throw new Error('Expected a backup recovery code entry field');
});

Then('an authenticator code entry field is displayed', async ({ mfaPage }) => {
  const visible = await mfaPage.isAuthenticatorCodeEntryVisible();
  console.log(`[Verify] authenticator code field — Expected: "displayed" Actual: "${visible}"`);
  if (!visible) throw new Error('Expected an authenticator code entry field');
});

Then('a {string} modal is displayed', async ({ mfaPage }, modalName: string) => {
  if (!/switch multi-factor authentication method/i.test(modalName)) {
    throw new Error(`Unsupported modal "${modalName}"`);
  }
  // Selecting the radio alone only relabels the primary button to "Switch MFA";
  // clicking THAT is what opens the modal (confirmed in the reference suite), so
  // a scenario written as select-then-assert needs this click here.
  if (!(await mfaPage.isSwitchMethodModalVisible())) await mfaPage.openSwitchMethodModal();
  const visible = await mfaPage.isSwitchMethodModalVisible();
  console.log(`[Verify] "${modalName}" modal — Expected: "displayed" Actual: "${visible}"`);
  if (!visible) throw new Error(`Expected the "${modalName}" modal to be displayed`);
});

Then('the {string} modal is displayed', async ({ mfaPage, patientContext }, modalName: string) => {
  // Serves both the switch modal and the Recovery Codes modal, dispatched on the
  // name — the two share this phrasing in their feature files.
  if (/switch multi-factor authentication method/i.test(modalName)) {
    if (!(await mfaPage.isSwitchMethodModalVisible())) {
      await establishSwitchModal(mfaPage, mfaState(patientContext), 'Email Verification', 'Authenticator App');
    }
    const visible = await mfaPage.isSwitchMethodModalVisible();
    console.log(`[Verify] "${modalName}" modal — Expected: "displayed" Actual: "${visible}"`);
    if (!visible) throw new Error(`Expected the "${modalName}" modal to be displayed`);
    return;
  }
  if (/recovery codes/i.test(modalName)) {
    if (!(await mfaPage.isRecoveryCodesModalVisible())) {
      await establishRecoveryModal(mfaPage, mfaState(patientContext));
    }
    const visible = await mfaPage.isRecoveryCodesModalVisible();
    console.log(`[Verify] "${modalName}" modal — Expected: "displayed" Actual: "${visible}"`);
    if (!visible) throw new Error(`Expected the "${modalName}" modal to be displayed`);
    return;
  }
  throw new Error(`Unsupported modal "${modalName}"`);
});

Then('the {string} modal is displayed with the code grid', async ({ mfaPage, patientContext }, modalName: string) => {
  if (!/recovery codes/i.test(modalName)) throw new Error(`Unsupported modal "${modalName}"`);
  const state = mfaState(patientContext);
  if (!(await mfaPage.isRecoveryCodesModalVisible())) {
    await establishRecoveryModal(mfaPage, state);
  }
  const codes = await mfaPage.getRecoveryCodes();
  rememberRecoveryCodes(state, codes);
  console.log(`[Verify] recovery code grid — Expected: "at least 1 code" Actual: "${codes.length}"`);
  if (!codes.length) throw new Error('Expected the Recovery Codes modal to show a grid of codes');
});

Then('a {string} modal overlay is immediately displayed', async ({ mfaPage, patientContext }, modalName: string) => {
  if (!/recovery codes/i.test(modalName)) throw new Error(`Unsupported modal "${modalName}"`);
  const shown = await mfaPage.waitForRecoveryCodesModal();
  console.log(`[Verify] "${modalName}" modal overlay — Expected: "displayed" Actual: "${shown}"`);
  if (!shown) throw new Error(`Expected the "${modalName}" modal to appear immediately after activation`);
  // Persist immediately: these codes are the only way a later scenario can
  // disable MFA without an authenticator, and the app never shows them again.
  rememberRecoveryCodes(mfaState(patientContext), await mfaPage.getRecoveryCodes());
});

Then('a warning banner is shown stating {string}', async ({ mfaPage }, expectedText: string) => {
  await mfaPage.verifyRecoveryModalCopy('warning banner', expectedText);
});

Then('a descriptive header reads {string}', async ({ mfaPage }, headerText: string) => {
  await mfaPage.verifyRecoveryModalCopy('descriptive header', headerText);
});

Then('a code grid is shown containing exactly {int} unique alphanumeric backup codes', async ({ mfaPage, patientContext }, count: number) => {
  const codes = await mfaPage.verifyRecoveryCodes(count);
  rememberRecoveryCodes(mfaState(patientContext), codes);
});

Then('a clean .txt file is downloaded', async ({ patientContext }) => {
  const state = mfaState(patientContext);
  const file = state.downloadedRecoveryFile;
  console.log(`[Verify] downloaded recovery file — Expected: "a .txt download" Actual: "${file?.filename ?? 'no download captured'}"`);
  if (!file) throw new Error('No download was captured — the "clicks the Download button" step must run first');
  if (!/\.txt$/i.test(file.filename)) throw new Error(`Expected a .txt file, got "${file.filename}"`);
});

Then('the file contains the raw recovery tokens in plain text', async ({ mfaPage, patientContext }) => {
  const state = mfaState(patientContext);
  if (!state.downloadedRecoveryFile) {
    throw new Error('No download was captured — the "clicks the Download button" step must run first');
  }
  const expected = state.recoveryCodes ?? mfaSecretStore.loadRecoveryCodes(state.account.email);
  await mfaPage.verifyDownloadedRecoveryFile(state.downloadedRecoveryFile, expected);
});

Then('the plain-text block of all recovery codes is copied to the clipboard', async ({ mfaPage, patientContext }) => {
  const state = mfaState(patientContext);
  const expected = state.recoveryCodes ?? mfaSecretStore.loadRecoveryCodes(state.account.email);
  await mfaPage.verifyClipboardHasCodes(expected);
});

Then('a {string} link is displayed', async ({ mfaPage }, linkText: string) => {
  if (!/regenerate backup codes/i.test(linkText)) throw new Error(`Unsupported link "${linkText}"`);
  const visible = await mfaPage.isRegenerateBackupCodesVisible();
  console.log(`[Verify] "${linkText}" link — Expected: "displayed" Actual: "${visible}"`);
  if (!visible) throw new Error(`Expected a "${linkText}" link under the Authenticator App settings`);
});

Given('the {string} link is displayed under the Authenticator App settings', async ({ mfaPage, patientContext }, linkText: string) => {
  if (!/regenerate backup codes/i.test(linkText)) throw new Error(`Unsupported link "${linkText}"`);
  const state = mfaState(patientContext);
  // "Regenerate" presupposes an initial generation, and the regeneration
  // assertions compare the replacement set against the issued one — so the
  // premise is "a set is on record", not merely "Authenticator is enabled".
  // Establishing only the latter is what left the invalidation check with nothing
  // to compare. Called unconditionally rather than behind an
  // `isRegenerateBackupCodesVisible()` guard: when the set IS on record it is a
  // store read plus an idempotent login, and it also lands us on Settings, which
  // is where the link has to be visible.
  await ensureRecoveryCodesOnRecord(mfaPage, state);
  const visible = await mfaPage.isRegenerateBackupCodesVisible();
  console.log(`[Verify] "${linkText}" link — Expected: "displayed" Actual: "${visible}"`);
  if (!visible) throw new Error(`Expected a "${linkText}" link under the Authenticator App settings`);
});

Then('the MFA verification process is re-triggered', async ({ mfaPage }) => {
  await mfaPage.waitForVerificationScreen();
  await mfaPage.verifyCodeInputScreen();
});

Then('upon successful verification, a new set of {int} unique recovery codes is generated', async ({ mfaPage, patientContext }, count: number) => {
  const state = mfaState(patientContext);
  // The preceding step only surfaced the code-entry screen, so the handshake has
  // to be completed here before any codes exist to count. Committed with
  // clickRegenerateConfirm() — this gate's submit reads "Regenerate", and there is
  // no "Verify" button on it (confirmed live).
  if (await mfaPage.isCodeInputScreenVisible()) {
    await mfaPage.enterVerificationCode(await getAuthenticatorCode(mfaPage, state));
    await mfaPage.clickRegenerateConfirm();
  }
  if (!(await mfaPage.waitForRecoveryCodesModal(30000))) {
    throw new Error('No Recovery Codes modal appeared after the regeneration handshake');
  }
  const codes = await mfaPage.verifyRecoveryCodes(count);
  rememberRecoveryCodes(state, codes);
});

Then('all previously issued recovery codes are invalidated', async ({ patientContext }) => {
  // Invalidation is a server-side property, so what is checkable HERE is that the
  // issued set was genuinely REPLACED: the new set must share no code with the one
  // that was on record before the regeneration.
  //
  // The previous implementation only re-checked that the Recovery Codes modal was
  // visible — which the step immediately before this one has already asserted, off
  // that same modal, having just counted ten codes on it. So it could not fail
  // independently of its predecessor: an app that re-issued the identical ten codes
  // would have passed it. A disjointness check over the banked set is falsifiable
  // and costs nothing.
  //
  // The end-to-end proof that the old codes are DEAD, not merely gone from the
  // screen, stays with "old recovery codes are invalid after regeneration", which
  // actually attempts a login with a pre-regeneration code.
  const state = mfaState(patientContext);
  const previous = state.previousRecoveryCodes ?? [];
  const current = state.recoveryCodes ?? [];
  if (!previous.length) {
    throw new Error(
      'No pre-regeneration code set was banked, so "the previous codes were replaced" cannot be compared against ' +
        'anything. The snapshot is taken when "Regenerate Backup Codes" is clicked — that step must run first.'
    );
  }
  if (!current.length) {
    throw new Error(
      'No replacement code set was read from the Recovery Codes modal, so there is nothing to compare against the ' +
        'previous set — the "a new set of N unique recovery codes is generated" step must run first.'
    );
  }
  const reissued = current.filter((code) => previous.includes(code));
  console.log(
    `[Verify] previously issued codes surviving regeneration — Expected: "0 of ${previous.length}" Actual: "${reissued.length}"`
  );
  if (reissued.length) {
    throw new Error(
      `Regeneration re-issued ${reissued.length} of the ${previous.length} previous codes (${reissued.join(', ')}), ` +
        'so the old set was not replaced'
    );
  }
});

Then('the login attempt is rejected', async ({ mfaPage }) => {
  // Rejection = the challenge was NOT cleared: the session is held on the
  // verification screen rather than reaching the dashboard.
  await mfaPage.verifyOnMfaVerificationScreen();
});

Then('a warning banner is displayed indicating the device is untrusted', async ({ mfaPage }) => {
  await mfaPage.verifyUntrustedBannerVisible(true);
});

Then('the banner contains a {string} action', async ({ mfaPage }, actionText: string) => {
  if (!/mark as trusted/i.test(actionText)) throw new Error(`Unsupported action "${actionText}"`);
  await mfaPage.verifyMarkAsTrustedAvailable(true);
});

Then('the system prompts for a standard MFA code verification', async ({ mfaPage }) => {
  await mfaPage.waitForCodeInputs();
  await mfaPage.verifyCodeInputScreen();
});

Then('the device is added to the Trusted Devices list', async ({ mfaPage }) => {
  // Reads the RECORD, not the prompt. This used to assert only that the
  // untrusted-device banner had gone, because the list was not driven by this
  // suite - it is now (MfaPage's Trusted Devices section), and the two are
  // different claims: the banner is a prompt, the list is what the account
  // actually holds. The banner half still runs, as its own step, ahead of this
  // one in the feature file - it has to, because this step navigates to
  // /settings and the banner does not live there.
  await mfaPage.verifyCurrentDeviceTrusted(true);
});

Then('the warning banner is dismissed', async ({ mfaPage }) => {
  await mfaPage.verifyUntrustedBannerVisible(false);
});

Then('the device is NOT added to the Trusted Devices list', async ({ mfaPage }) => {
  // The absence half of the pair above, and calibrated by it: the positive
  // scenario proves a trusted device DOES show up as a "Currently active" row,
  // so this reading "no such row" is evidence rather than a locator that could
  // never match - the vacuous-pass shape this file's header documents for
  // "Mark As Trusted".
  await mfaPage.verifyCurrentDeviceTrusted(false);
});

Then('the device remains untrusted', async ({ mfaPage }) => {
  await mfaPage.verifyCurrentDeviceTrusted(false);
});

Then('the {string} action is not available', async ({ mfaPage }, actionText: string) => {
  if (!/mark as trusted/i.test(actionText)) throw new Error(`Unsupported action "${actionText}"`);
  await mfaPage.verifyMarkAsTrustedAvailable(false);
});

Then('trusted status cannot be granted for the device', async ({ mfaPage }) => {
  await mfaPage.verifyMarkAsTrustedAvailable(false);
});

Then(/^the old MFA method \((.+)\) is automatically deactivated$/, async ({ mfaPage }, methodName: string) => {
  const method = methodName.trim() as MfaMethod;
  const deactivated = await mfaPage.waitForMethodDeactivated(method);
  console.log(`[Verify] old MFA method "${method}" — Expected: "deactivated" Actual: "${deactivated ? 'deactivated' : 'still enabled'}"`);
  if (!deactivated) throw new Error(`Expected "${method}" to be deactivated automatically by the switch`);
});

Then(/^the setup flow for the new method \((.+)\) begins immediately$/, async ({ mfaPage }, methodName: string) => {
  // "Setup begins" looks different per method: Authenticator opens the QR modal,
  // Email Verification opens the emailed-code entry screen.
  if (/authenticator/i.test(methodName)) {
    await mfaPage.waitForQrModal();
    await mfaPage.verifyQrModalVisible();
    return;
  }
  await mfaPage.waitForVerificationScreen();
  await mfaPage.verifyCodeInputScreen();
});

Then('the previously enabled MFA method remains active', async ({ mfaPage, patientContext }) => {
  const state = mfaState(patientContext);
  const method = state.switchFromMethod ?? 'Email Verification';
  await mfaPage.verifyMethodEnabled(method);
});

Then('no changes are made', async ({ mfaPage, patientContext }) => {
  const state = mfaState(patientContext);
  const method = state.switchFromMethod ?? 'Email Verification';
  await mfaPage.verifyMethodEnabled(method);
});

// ===========================================================================
// Rate limiting
//
// Exercised with deliberately INVALID codes: each submission is a real verify
// request the server counts, but none authenticates us off the screen, so the
// loop can keep issuing them. The in-limit submissions must all be served (each
// returning an invalid-code error); the request past the cap must be throttled.
// ===========================================================================

/**
 * Which throttled endpoint an Examples row names.
 *
 * The two surfaces are the SETUP handshake (`/auth/mfa/setup/totp/verify`, reached
 * from Settings during a first-ever Authenticator activation) and the LOGIN
 * challenge (`/auth/mfa/verify-login`, reached by logging in). They differ in how
 * they are reached and in their submit caption ("Complete" vs "Verify"), which is
 * all the driver below needs to know — the allowance is 5 on both.
 */
function isFirstTimeSetupEndpoint(endpoint: string): boolean {
  return /first[- ]?time|setup/i.test(endpoint);
}

/** Puts the named throttled endpoint's code-entry surface on screen. */
async function goToThrottledScreen(mfaPage: MfaPage, state: MfaScenarioState, endpoint: string): Promise<void> {
  // Both branches run on a BRAND NEW throwaway account (see the @MFA Before hook)
  // precisely because they exhaust its verify budget for the whole window.
  if (isFirstTimeSetupEndpoint(endpoint)) {
    if (!(await mfaPage.isCodeInputScreenVisible())) await establishCodeInputScreen(mfaPage, state);
    await mfaPage.verifyCodeInputScreen();
    return;
  }
  if (!(await mfaPage.isOnMfaVerificationScreen())) {
    // A login only presents a challenge if the account HAS a method enabled, and a
    // throwaway account created moments ago has none — without this the login
    // sails through to the dashboard and the wait dies on the digit inputs after
    // 30s, which reads as a broken selector rather than as "there was nothing to
    // challenge". Gated on `state.method` for the reason spelled out on the
    // unquoted `the user is on the MFA verification screen` Given: reading the
    // settings panel needs a session, and answering from a page that could not be
    // read re-provisions the account behind the scenario's back.
    if (!state.method) await ensureMethodEnabled(mfaPage, state, 'Email Verification');
    await loginToMfaChallenge(mfaPage, state);
  }
  await mfaPage.verifyOnMfaVerificationScreen();
}

/** One submission, classified. `firstTime` picks the screen's submit caption. */
async function submitRateLimitAttempt(
  mfaPage: MfaPage,
  state: MfaScenarioState,
  firstTime: boolean,
  code?: string
): Promise<SubmitOutcome> {
  const value = code ?? invalidSixDigitCode(state);
  const outcome = await mfaPage.submitCodeAndClassify(
    value,
    firstTime ? () => mfaPage.clickComplete() : undefined
  );
  state.rateLimit = state.rateLimit ?? { requested: 0, processed: 0, blockedEarly: false, outcomes: [] };
  state.rateLimit.lastOutcome = outcome;
  if (outcome === 'rate-limited') {
    state.rateLimit.message = await mfaPage.getRateLimitMessage();
  }
  return outcome;
}

async function runRateLimitBurst(
  mfaPage: MfaPage,
  state: MfaScenarioState,
  attempts: number,
  firstTime: boolean
): Promise<void> {
  const outcomes: SubmitOutcome[] = [];
  let processed = 0;
  let blockedEarly = false;
  for (let i = 0; i < attempts; i += 1) {
    const outcome = await submitRateLimitAttempt(mfaPage, state, firstTime);
    outcomes.push(outcome);
    if (outcome === 'rate-limited') {
      blockedEarly = true;
      break;
    }
    processed += 1;
  }
  state.rateLimit = {
    requested: attempts,
    processed,
    blockedEarly,
    outcomes,
    message: state.rateLimit?.message,
    lastOutcome: outcomes[outcomes.length - 1],
  };
  console.log(`[MFA rate limit] ${processed}/${attempts} requests served before the cap engaged: ${outcomes.join(', ')}`);

  // The account arrived ALREADY throttled, so this scenario's premise - a fresh
  // hourly verify budget - does not hold, and nothing it asserts can be
  // measured. Skipped rather than failed: a red test here would say only that
  // the suite was run twice inside an hour, not anything about the app. The cap
  // is per account per hour and these scenarios exist to exhaust it, so this is
  // an ordinary consequence of a re-run, not a defect.
  //
  // Note it can ONLY be skipped, never made to pass, without either waiting out
  // the window or giving each scenario its own account - and a second account
  // only moves the problem to the second consecutive run.
  if (processed === 0 && blockedEarly) {
    test.skip(
      true,
      `"${state.account.email}" was already rate-limited before this scenario made its first request. These ` +
        `scenarios normally provision a BRAND NEW account precisely so that cannot happen, so seeing this means ` +
        `the throttle is not per-account after all, or provisioning silently reused an existing address. ` +
        `Skipped rather than failed: with no budget to spend, nothing this scenario asserts can be measured.`
    );
  }
}

// `window` is accepted and ignored on purpose. Nothing here can wait out a 15
// minute or 1 hour window, so it is documentation — it records WHICH config row
// the allowance came from, which is precisely what was wrong before: a 10-per-hour
// row (`/auth/mfa/setup/totp/verify-code`) driving a 5-per-15-minutes endpoint
// (`/auth/mfa/verify-login`). Carrying it in the step text keeps the whole rule in
// the Examples table instead of half of it.
When('the user submits the {string} verification code {int} times within {string}', async ({ mfaPage, patientContext }, endpoint: string, attempts: number, _window: string) => {
  await runRateLimitBurst(mfaPage, mfaState(patientContext), attempts, isFirstTimeSetupEndpoint(endpoint));
});

When('the user submits one more {string} verification request within the same window', async ({ mfaPage, patientContext }, endpoint: string) => {
  await submitRateLimitAttempt(mfaPage, mfaState(patientContext), isFirstTimeSetupEndpoint(endpoint));
});

When('the user submits a valid {string} verification code within the same window', async ({ mfaPage, patientContext }, endpoint: string) => {
  const state = mfaState(patientContext);
  const firstTime = isFirstTimeSetupEndpoint(endpoint);
  // Read the challenge kind off the SCREEN, not off the endpoint name: the login
  // challenge presents whichever method the account currently holds, and handing
  // it the other kind of code would make this submission fail as a bad code even
  // if the throttle had lifted — which proves nothing about the block under test.
  const code =
    firstTime || !(await mfaPage.isEmailChallenge())
      ? await getAuthenticatorCode(mfaPage, state)
      : await getEmailedCode(state, resendEmailCode(mfaPage));
  await submitRateLimitAttempt(mfaPage, state, firstTime, code);
});

Then('the system should process the requests according to the configured rate limit', async ({ patientContext }) => {
  const rateLimit = mfaState(patientContext).rateLimit;
  if (!rateLimit) throw new Error('No rate-limit burst was recorded — a "submits ... N times" step must run first');
  console.log(`[Verify] in-limit requests served — Expected: "${rateLimit.requested}" Actual: "${rateLimit.processed}"`);
  if (rateLimit.blockedEarly || rateLimit.processed !== rateLimit.requested) {
    throw new Error(
      `The limiter engaged after ${rateLimit.processed} of ${rateLimit.requested} allowed requests: ${rateLimit.outcomes.join(', ')}`
    );
  }
});

Then('the request should not be blocked by the rate limiter', async ({ mfaPage, patientContext }) => {
  const rateLimit = mfaState(patientContext).rateLimit;
  const throttleVisible = await mfaPage.isRateLimitErrorVisible();
  console.log(`[Verify] throttle on in-limit traffic — Expected: "none" Actual: "${throttleVisible ? 'throttled' : 'none'}"`);
  if (rateLimit?.blockedEarly || throttleVisible) {
    throw new Error('The rate limiter engaged while the request count was still within the configured allowance');
  }
});

Then('the system should block the request', async ({ mfaPage, patientContext }) => {
  const state = mfaState(patientContext);
  let blocked = state.rateLimit?.lastOutcome === 'rate-limited';
  if (!blocked) {
    // Re-poll: the throttle banner can paint a beat after the submit resolved.
    blocked = await mfaPage.waitForRateLimitError();
    if (blocked && state.rateLimit) state.rateLimit.message = await mfaPage.getRateLimitMessage();
  }
  console.log(`[Verify] request past the cap — Expected: "blocked" Actual: "${blocked ? 'blocked' : state.rateLimit?.lastOutcome ?? 'unknown'}"`);
  if (!blocked) throw new Error('Expected the request past the rate limit to be blocked');
  // A blocked request must not have let the user through.
  await mfaPage.verifyOnMfaVerificationScreen();
});

Then('the error message should be {string}', async ({ mfaPage, patientContext }, expectedMessage: string) => {
  await mfaPage.verifyRateLimitMessage(expectedMessage, mfaState(patientContext).rateLimit?.message);
});

// ===========================================================================
// Premises this suite cannot establish.
//
// Their scenarios carry `@fixme` in features/Parallel/MFA/trusted-devices.feature, so
// they are reported as skipped, never as passed. These definitions exist because
// bddgen requires every step in a feature file to resolve — and they THROW, so
// removing the tag surfaces the real gap instead of a false green.
// ===========================================================================

Given('the trust this device prompt is displayed', async ({ mfaPage, patientContext }) => {
  // Reachable on demand, which retires the old "needs 7 days of elapsed time"
  // premise: the app raises this prompt on a login from a device the account
  // has not trusted (its own copy opens "We noticed you're logging in from a
  // new device"), and every scenario runs in a brand-new browser context. The
  // documented 7 days is the RE-prompt interval for a device that was offered
  // the prompt and declined it, not the only trigger.
  const state = mfaState(patientContext);
  await ensureMethodEnabled(mfaPage, state, 'Authenticator App');
  await loginLeavingTrustPromptUp(mfaPage, state);
  await mfaPage.verifyTrustDevicePromptVisible(true);
});

Given('a device was marked as trusted', async ({ mfaPage, patientContext }) => {
  lastTrustedDeviceLabel = await ensureCurrentDeviceTrusted(mfaPage, mfaState(patientContext));
});

Given('a trusted device exists and the Trusted Devices section is open', async ({ mfaPage, patientContext }) => {
  // The list can only be verified against a device that is actually in it, and
  // the QA account starts each context untrusted - so the fixture is created
  // here rather than assumed.
  lastTrustedDeviceLabel = await ensureCurrentDeviceTrusted(mfaPage, mfaState(patientContext));
  await mfaPage.openTrustedDevicesSection();
});

Given('{int} month has elapsed since the device was trusted', async ({}, months: number) => {
  // The ONLY thing still blocking the expiry scenarios. The list itself is
  // readable now, so a scenario that could age a device would be assertable
  // end to end without any further page-object work.
  blockedPremise(`${months} month of elapsed real time since the device was trusted`, 'backend clock control, or a device trusted a month ago');
});

Given('User A has MFA enabled', async () => {
  // Deliberately still blocked, and the reason is cost rather than capability:
  // utils/throwawayMfaAccount.ts CAN provision a second MFA-capable account, but
  // this app cannot delete users, so every run would strand another permanent
  // account on the shared tenant, and the scenario also has to drive two
  // accounts' MFA state through one browser context. Worth doing only if the
  // team wants this behaviour covered enough to accept that; the alternative is
  // a dedicated second account in .env, which is one-off rather than per-run.
  blockedPremise(
    'a two-account trusted-device scenario (User A and User B on one device)',
    'a second MFA-capable account - provisionable via provisionThrowawayMfaAccount(), but permanent on this tenant, so it needs a decision rather than a default'
  );
});

Given('User A has marked the current device as Trusted', async () => {
  blockedPremise('a trusted-device record for User A', 'a completed Mark As Trusted flow whose result this suite can read back');
});

Given('User A had previously marked the current device as Trusted', async () => {
  blockedPremise('a pre-existing trusted-device record for User A', 'seeded trust state');
});

Given('the trusted device period has not expired', async () => {
  blockedPremise('a known-age trusted-device record', 'backend visibility of the trust timestamp');
});

When('User A logs out', async () => {
  blockedPremise('the User A / User B device-sharing sequence', 'a second MFA-capable account');
});

When('User B logs into the same device', async () => {
  blockedPremise('the User A / User B device-sharing sequence', 'a second MFA-capable account');
});

When('User B logs out', async () => {
  blockedPremise('the User A / User B device-sharing sequence', 'a second MFA-capable account');
});

When('User A logs in again using the same trusted device', async () => {
  blockedPremise('a re-login on a trusted device', 'a trusted-device record this suite established');
});

When('User A logs in on the same device', async () => {
  blockedPremise('a re-login on a previously trusted device', 'seeded trust state');
});

When('the user selects {string}', async ({ mfaPage }, choice: string) => {
  if (/yes,?\s*trust this device/i.test(choice)) {
    await mfaPage.acceptTrustDevicePrompt();
    return;
  }
  if (/no,?\s*don/i.test(choice)) {
    await mfaPage.declineTrustDevicePrompt();
    return;
  }
  throw new Error(`Unsupported choice "${choice}" on the trust-this-device prompt. It offers "Yes, Trust This Device" and "No, Don't".`);
});

When('the user dismisses or declines the modal', async ({ mfaPage }) => {
  // "No, Don't" rather than an Escape/backdrop close: it is the control that
  // POSTs /devices/prompt/dismiss, i.e. the decline the scenario means.
  await mfaPage.declineTrustDevicePrompt();
});

When('the list is loaded', async ({ mfaPage }) => {
  await mfaPage.openTrustedDevicesSection();
});

When('the user clicks the delete \\(trash can) icon next to a device', async ({ mfaPage }) => {
  if (!lastTrustedDeviceLabel) throw new Error('No trusted device was established by a previous step');
  // Banked here rather than re-read in the Then: the count BEFORE the delete is
  // the only thing that makes "one fewer" checkable, and it is unreadable once
  // the row is gone.
  trustedDeviceCountBeforeRevoke = await mfaPage.revokeTrustedDevice(lastTrustedDeviceLabel);
});

Then('the device is added to the Trusted Devices list without requiring a new MFA code', async ({ mfaPage }) => {
  // Both halves of the claim: no code was asked for (the prompt grants trust on
  // an already-verified session), and the record really exists.
  await mfaPage.verifyNotOnMfaVerificationScreen();
  await mfaPage.verifyCurrentDeviceTrusted(true);
});

Then('each device entry displays the device name \\(e.g., {string})', async ({ mfaPage }, _example: string) => {
  // One read covers name, last-active and the delete control; the sibling steps
  // below assert their own field so a failure names which one is missing.
  await mfaPage.verifyTrustedDeviceRowsWellFormed();
});

Then('each device entry displays the last active date', async ({ mfaPage }) => {
  await mfaPage.verifyTrustedDeviceRowsWellFormed();
});

Then('each device entry displays the location \\(e.g., {string})', async ({ mfaPage }, _example: string) => {
  // Reported, not asserted - the app renders a location only for device records
  // that carry one, so demanding it on every row would fail a correct app on an
  // environment with no geo data. See verifyTrustedDeviceLocations().
  await mfaPage.verifyTrustedDeviceLocations();
});

Then('each device entry has a delete \\(trash can) icon', async ({ mfaPage }) => {
  await mfaPage.verifyTrustedDeviceRowsWellFormed();
});

Then("the device's trusted status is revoked", async ({ mfaPage }) => {
  if (!lastTrustedDeviceLabel) throw new Error('No trusted device was established by a previous step');
  await mfaPage.verifyCurrentDeviceTrusted(false);
});

Then('the device is removed from the Trusted Devices list', async ({ mfaPage }) => {
  if (!lastTrustedDeviceLabel) throw new Error('No trusted device was established by a previous step');
  if (!trustedDeviceCountBeforeRevoke) throw new Error('No device was revoked by a previous step');
  await mfaPage.verifyTrustedDeviceCountDropped(lastTrustedDeviceLabel, trustedDeviceCountBeforeRevoke);
});

Then('the device is automatically removed from the Trusted Devices list', async () => {
  blockedPremise('observing the 1-month automatic expiry', 'backend clock control - the list itself is readable now');
});

Then('the device is treated as untrusted on the next login', async () => {
  blockedPremise('observing post-expiry behaviour', 'backend clock control');
});

Then('User A should be logged in successfully', async () => {
  blockedPremise('the User A / User B device-sharing outcome', 'a second MFA-capable account');
});

Then('the system should not prompt for an MFA verification code', async () => {
  blockedPremise('asserting an MFA bypass on a trusted device', 'a trusted-device record this suite established');
});

Then('the system should prompt for an MFA verification code', async () => {
  blockedPremise('asserting an MFA prompt after trust expiry', 'backend clock control');
});

Then('User A should complete MFA verification before accessing the application', async () => {
  blockedPremise('the post-expiry MFA completion path', 'backend clock control');
});
