import { Locator, Page, expect } from '@playwright/test';
import * as dotenv from 'dotenv';
import { getMfaCodeFromEmail, getMfaCodeForEmail, UserType } from '../utils/MFA_util';
import { loadValidSession, saveSession, clearSession, saveRefreshedSessionState } from '../auth/sessionStore';
import {
  loadValidUserSession,
  saveUserSession,
  clearUserSession,
  saveRefreshedUserSessionState,
} from '../auth/customUserSessionStore';
import { roleCredentials } from '../auth/roleCredentials';
import { withRoleLoginLock } from '../auth/loginLock';
import { generateTotp } from '../utils/totp';
import { attachTokenKeepAlive, ensureContextRunway, refreshStoredState, hasAuthCookies } from '../auth/tokenRefresh';

dotenv.config();

/**
 * What loginAsUser() ended up at. `password-reset-required` is a normal branch,
 * not a failure: a user who has never logged in is redirected to the forced
 * "Create a New Password" screen and cannot reach the app until it is completed
 * (see pages/SetPasswordPage.ts), so the caller — not this class — decides
 * whether to set one.
 */
export type CustomLoginResult = 'authenticated' | 'password-reset-required';

export class LoginPage {
  constructor(private readonly page: Page) {}

  /**
   * "The app is signed in and rendered." Used to be the Patients sidebar link
   * alone, which is a PERMISSION, not a login signal: a role without patient
   * access (seeded Billing Admin / Billing Officer) signs in fine and never
   * shows it, and every such login was reported as failed. The top bar's menu
   * toggle (data-testid confirmed live 2026-09-29) renders for every signed-in
   * role and never on the login form; the Patients link stays as an
   * alternative so nothing that passed before can stop passing.
   */
  private appShell(): Locator {
    return this.page.locator('a[href="/patients"], [data-testid="topbar-menu-toggle-button"]').first();
  }

  async goToLoginPage() {
    await this.page.goto(process.env.BASE_URL || 'https://example.com');
  }

  // Complete login flow: reuses a saved session for USER_TYPE if one is still
  // valid, otherwise fills credentials, submits, and clears the MFA challenge
  // if one appears — then saves the resulting session for next time.
  // userType defaults to the USER_TYPE env var, but can be passed explicitly so
  // one run can provision/log in multiple roles (admin + nurse) independently —
  // e.g. from auth.setup.ts or a per-role browser context.
  async login(userType: UserType = (process.env.USER_TYPE || 'Executive_Admin') as UserType) {
    if (await this.restoreSession(userType)) {
      console.log(`[Auth] Reused saved session for "${userType}" — skipped MFA`);
      return;
    }

    // A fresh login runs under a cross-process lock, ONE worker per role at a
    // time, with a double-checked restore on entry. Measured need (2026-09-01):
    // when a session genuinely dies mid-run, every scenario in flight discovers
    // it within seconds of each other, and unserialized they each perform their
    // own credentials + MFA login — a stampede that runs at the app's
    // `POST /auth/login` cap of 5 per 15 minutes and turns one dead session into
    // minutes of refused logins. Under the lock the first worker logs in (~10s
    // on TOTP) and rewrites auth/<role>.session.json; every waiter finds that
    // file in the re-check below and never logs in at all.
    await withRoleLoginLock(userType, async () => {
      if (await this.restoreSession(userType)) {
        console.log(`[Auth] Reused session for "${userType}" written by another worker while queueing — skipped MFA`);
        return;
      }
      await this.freshLogin(userType);
    });
  }

  /** The full credentials + MFA flow. Only ever entered via login()'s lock. */
  private async freshLogin(userType: UserType): Promise<void> {
    // Fresh-login path: confirm the login form actually rendered before filling
    // it. Otherwise a stuck/redirecting page (e.g. bad leftover cookies from a
    // failed session restore) makes page.fill() hang until the whole test times
    // out — fail fast and explain instead.
    // A failed restore leaves the cookies it injected ON the context. If the app
    // still honours them, no login form ever renders and the wait below burns 45s
    // and then blames the app for being slow — which is what four Roles scenarios
    // reported. So start the fresh attempt from a genuinely clean slate.
    await this.page.context().clearCookies().catch(() => {});
    await this.goToLoginPage();

    const emailField = this.page.locator('input[name="email"]').first();
    try {
      await emailField.waitFor({ state: 'visible', timeout: 45000 });
    } catch {
      // Still no form: if the app is showing its authenticated shell anyway, this
      // IS a logged-in session — record it and carry on rather than failing a
      // scenario over a login that turned out to be unnecessary.
      if (await this.isLoggedIn()) {
        console.log(`[Auth] No login form appeared but the app is authenticated for "${userType}" — saving session`);
        await saveSession(userType, this.page.context());
        return;
      }
      throw new Error(
        `Login form did not appear for "${userType}" within 45s — the app may be slow, ` +
          `or a stale session left the page mid-redirect. Delete auth/${userType}.session.json and retry.`
      );
    }

    const credentials = roleCredentials(userType);
    await this.page.fill('input[name="email"]', credentials.email);
    await this.page.fill('input[name="password"]', credentials.password);

    // Anchors the mailbox search to THIS submission, for the email path only. A
    // small buffer absorbs clock skew between this machine and the mail server.
    const submittedAt = new Date(Date.now() - 10000);

    // Start listening BEFORE the click, or a fast response is missed. The login
    // response is the AUTHORITATIVE statement of which MFA method the server will
    // challenge with — see readDeclaredMfaMethod().
    const loginResponse = this.page
      .waitForResponse((response) => /\/api\/auth\/login\b/i.test(response.url()), { timeout: 30000 })
      .catch(() => null);

    await this.clickLoginButton();

    // Wait for the challenge to actually render rather than sleeping a fixed 5s.
    // The old fixed wait was sized for the emailed code to ARRIVE, which the TOTP
    // path does not need at all — waiting on the signal makes an authenticator
    // login as fast as the app is, and still covers a slow email challenge.
    await Promise.race([
      this.page.locator('input[aria-label*="Digit" i]').first().waitFor({ state: 'visible', timeout: 30000 }),
      this.page.locator('a[href="/patients"]').first().waitFor({ state: 'visible', timeout: 30000 }),
    ]).catch(() => {});

    let answeredWith = 'no challenge appeared';
    if (await this.isMfaChallengeVisible()) {
      const declaredMethod = await this.readDeclaredMfaMethod(loginResponse);
      answeredWith = await this.answerMfaChallenge(
        userType,
        credentials.totpSecret,
        submittedAt,
        declaredMethod
      );
    }

    // New/untrusted devices get a "trust this device?" prompt after MFA;
    // dismiss it by keeping the device untrusted. No-op if it doesn't appear.
    await this.page.waitForTimeout(1000);
    await this.page
      .locator('button:has-text("No, Don")')
      .first()
      .click({ timeout: 5000 })
      .catch(() => {});

    // VERIFY BEFORE SAVING, and fail loudly if it did not work.
    //
    // This used to save unconditionally, and that single missing check was
    // expensive in a way nothing in the logs revealed. This app keeps its whole
    // session in cookies on the API domain, so a login that failed for any
    // reason left a context holding only the app's localStorage UI-preference
    // stores — and saveSession() happily persisted that as a session. The file
    // then passed every validity test (validity was savedAt + TTL, which knows
    // nothing about whether a session authenticates), so every later scenario
    // restored it, failed, cleared it, and paid a full credentials + MFA login.
    // Found live 2026-08-31: auth/Nurse.session.json was in exactly that state,
    // meaning every Nurse scenario in the suite was doing a mailbox login while
    // the logs reported a session was available.
    if (!(await this.isLoggedIn())) {
      // Report what was actually SENT, not what .env implies. An earlier version
      // of this message derived the method from whether a TOTP secret existed, so
      // a login that had answered with an emailed code still blamed
      // "authenticator/TOTP" — pointing the reader at the one thing that was not
      // involved.
      throw new Error(
        `Login as "${userType}" did not reach the app — still at "${this.page.url()}". ` +
          `This suite answered the MFA challenge with: ${answeredWith}. ` +
          `The app renders no error for a rejected login, so check ${userType}'s password is current ` +
          `and that its enrolled MFA method matches the above.`
      );
    }

    if (!(await saveSession(userType, this.page.context()))) {
      throw new Error(
        `Login as "${userType}" reached the app but the context holds no auth cookies, ` +
          `so nothing could be persisted. This is the state that used to be saved silently.`
      );
    }
    attachTokenKeepAlive(this.page.context(), userType);
  }

  /**
   * Answers whichever MFA challenge the app presented, and RETURNS what it sent
   * so a later failure can name the method actually used rather than inferring
   * one from configuration.
   *
   * An account enrolled on Authenticator is never SENT a code email, so polling
   * the mailbox for one burns the reader's full 60s timeout and then reports "no
   * mail" — which reads as a mailbox fault and is nothing of the kind. Conversely
   * an account on email MFA cannot be satisfied by a TOTP code. So the method has
   * to come from the app, not from .env; see the comment on the `kind` assignment
   * below for which source is authoritative and why.
   *
   * The email fallback after a rejected TOTP code covers exactly one real case: a
   * role whose enrolment was removed or whose secret rotated, where .env still
   * carries the stale secret. It is bounded at 30s rather than the default 60s
   * because if the account really is on TOTP no email will ever arrive, and the
   * message that follows should be about the secret, not about the wait.
   */
  private async answerMfaChallenge(
    userType: UserType,
    totpSecret: string | null,
    submittedAt: Date,
    declaredMethod: 'email' | 'totp' | null
  ): Promise<string> {
    // Answer what the SERVER said it is asking for, not what .env implies.
    //
    // Selecting on "does this role have a secret configured" is wrong in both
    // directions, and the wrong direction was measured to be expensive: with
    // ADMIN_TOTP_SECRET/NXT_NURSE_TOTP_SECRET set while both accounts were still
    // on Email Verification, every login sent a TOTP, waited out the 20s "did the
    // challenge clear" window, and only then read the mailbox — so a
    // configured-but-unenrolled secret made logins SLOWER than no secret at all.
    //
    // The DOM is the WEAKER discriminator and must not be the primary one:
    // measured 2026-08-31 on a genuine email challenge, neither signal was
    // visible (no "Resend" control yet, no "use a backup code"), so
    // challengeKind() answered 'unknown' — which would have guessed TOTP and paid
    // exactly the cost described above. The login response carries the answer
    // outright, so it leads and the DOM is only the fallback.
    const kind: 'email' | 'authenticator' | 'unknown' =
      declaredMethod === 'email'
        ? 'email'
        : declaredMethod === 'totp'
          ? 'authenticator'
          : await this.challengeKind();

    if (kind === 'authenticator' && !totpSecret) {
      throw new Error(
        `"${userType}" was challenged for an AUTHENTICATOR code but has no TOTP secret configured. ` +
          `Set its secret in .env (see auth/roleCredentials.ts for the variable name) — the account is ` +
          `enrolled on Authenticator, so no code email will ever arrive and polling the mailbox would ` +
          `just time out.`
      );
    }

    if (kind === 'email' || !totpSecret) {
      // ANCHOR THE SEARCH TO THIS SUBMISSION. Leaving `since` at its 5-minutes-ago
      // default reads whichever matching mail is found FIRST, which need not be
      // ours: a mailbox holding a code from any other recent login attempt hands
      // back that older code, the app answers "Incorrect Code" because it belongs
      // to a different challenge, and the failure names the MFA screen rather than
      // the mailbox. loginAsUser() has always anchored its search; this path never
      // did, and it failed exactly that way on a verification run 2026-08-31 where
      // a probe login seconds earlier had left a fresher-looking sibling code in
      // the same window.
      const code = await getMfaCodeFromEmail(userType, { since: submittedAt });
      console.log(`[MFA] Read emailed code "${code}" for "${userType}"`);
      await this.fillMfaDigits(code);
      await this.clickLoginButton();
      return `an emailed code (server declared "${declaredMethod ?? 'unknown'}")`;
    }

    // 'authenticator' with a secret, or 'unknown' with one — TOTP either way.
    // For 'unknown' that is the right guess to take: a wrong code is merely
    // rejected, and the email fallback below covers it.
    const totp = generateTotp(totpSecret);
    console.log(`[MFA] Generated TOTP "${totp}" for "${userType}" — no mailbox involved`);
    await this.fillMfaDigits(totp);
    await this.clickLoginButton();

    // Cleared the challenge: done, and the whole login cost no email at all.
    if (await this.waitForChallengeToClear()) return 'a locally generated TOTP code';

    console.log(
      `[MFA] TOTP was not accepted for "${userType}" — falling back to an emailed code. ` +
        `If this recurs, that role's authenticator secret in .env is stale.`
    );
    const code = await getMfaCodeFromEmail(userType, { since: submittedAt, timeoutMs: 30000 });
    await this.clearMfaDigits();
    await this.fillMfaDigits(code);
    await this.clickLoginButton();
    return 'an emailed code, after a TOTP was rejected (the .env secret is stale)';
  }

  /**
   * The MFA method the SERVER said it will challenge with, or null if unreadable.
   *
   * `POST /api/auth/login` answers `200 {"requiresMfa":true,"challengeToken":"…",
   * "method":"email","maskedEmail":"a***"}` — confirmed live 2026-08-31, and
   * `"method"` is `"email"` or `"totp"`. This is the only non-guessing source:
   * `.env` says what an operator INTENDED, the DOM says what has painted so far,
   * and neither is the account's actual enrolment.
   *
   * The body read is BOUNDED and failure-tolerant on purpose. CLAUDE.md's MFA
   * section records the measurement: inside a running test a `Response.text()`
   * can fail to settle in time even though the identical call settles in ~400ms
   * in a standalone script. So a slow body degrades to the DOM fallback rather
   * than stalling a login or, worse, being awaited forever.
   */
  private async readDeclaredMfaMethod(
    pending: Promise<import('@playwright/test').Response | null>
  ): Promise<'email' | 'totp' | null> {
    const response = await pending;
    if (!response) return null;

    const body = await Promise.race([
      response.text().catch(() => null),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 3000)),
    ]);
    if (!body) return null;

    try {
      const method = (JSON.parse(body) as { method?: unknown }).method;
      if (method === 'email' || method === 'totp') {
        console.log(`[MFA] Server will challenge with "${method}"`);
        return method;
      }
    } catch {
      // Not JSON — fall through to the DOM fallback.
    }
    return null;
  }

  /**
   * Which MFA challenge is on screen, read off the app's own discriminators.
   *
   * FALLBACK ONLY — readDeclaredMfaMethod() leads. Kept because it costs nothing
   * and covers the case where the login response was missed or unparseable, but
   * do not promote it: measured on a real email challenge it answered 'unknown',
   * because at that moment the Resend control had not appeared yet.
   *
   * Three-valued for the reason MfaPage.challengeKind() documents at length: only
   * POSITIVE signals count, so a half-painted screen answers 'unknown' rather
   * than confidently naming the wrong challenge. Both discriminators are
   * confirmed live — the emailed challenge carries a "Resend" control and its
   * countdown, which the authenticator challenge does not; the authenticator
   * challenge carries "Use a backup code instead", which the emailed one does
   * not.
   *
   * A deliberate near-duplicate of MfaPage's reader rather than a call into it:
   * MfaPage is the MFA FEATURE's page object (it drives enable/disable/switch
   * flows and carries scenario state), and having every login in the suite
   * construct one to ask a two-locator question would couple the auth path to
   * the feature area that deliberately breaks MFA for a living.
   */
  private async challengeKind(): Promise<'email' | 'authenticator' | 'unknown'> {
    const visible = (locator: ReturnType<Page['locator']>) => locator.isVisible().catch(() => false);

    if (await visible(this.page.getByRole('button', { name: /resend/i }).first())) return 'email';
    if (await visible(this.page.getByText(/resend code in|resend in/i).first())) return 'email';
    if (await visible(this.page.getByText(/use a backup code instead|use backup code/i).first())) {
      return 'authenticator';
    }
    return 'unknown';
  }

  /**
   * True once the 6-digit challenge is gone, i.e. the code was accepted.
   *
   * Races the challenge disappearing against the app's own rejection message
   * rather than just waiting out the timeout. A refused code comes back as
   * `401 {"message":"Incorrect Code"}` and paints "Incorrect Code" within about a
   * second (measured), so watching only for the boxes to hide meant every wrong
   * code cost the full window before the fallback even started. This turns that
   * 20s into ~1s in exactly the case the fallback exists for.
   */
  private async waitForChallengeToClear(timeoutMs = 20000): Promise<boolean> {
    const cleared = this.page
      .locator('input[aria-label*="Digit" i]')
      .first()
      .waitFor({ state: 'hidden', timeout: timeoutMs })
      .then(() => true)
      .catch(() => false);

    const rejected = this.page
      .getByText(/incorrect code|invalid code|too many requests/i)
      .first()
      .waitFor({ state: 'visible', timeout: timeoutMs })
      .then(() => false)
      .catch(() => false);

    return await Promise.race([cleared, rejected]);
  }

  /** Types a code across the 6 separate digit boxes. */
  private async fillMfaDigits(code: string): Promise<void> {
    const digits = String(code).trim();
    const boxes = this.page.locator('input[aria-label*="Digit" i]');
    const count = await boxes.count();
    for (let i = 0; i < count && i < digits.length; i += 1) {
      await boxes.nth(i).fill(digits[i]);
    }
  }

  /** Empties the digit boxes so a second code can be typed over a rejected one. */
  private async clearMfaDigits(): Promise<void> {
    const boxes = this.page.locator('input[aria-label*="Digit" i]');
    const count = await boxes.count();
    for (let i = 0; i < count; i += 1) {
      await boxes.nth(i).fill('').catch(() => undefined);
    }
  }

  // CONFIRMED live 2026-09-29: an account without MFA gets a "Set-up Multifactor
  // Authentication" dialog over the app ("You have N day remaining... your account
  // will be locked"). It intercepts every click behind it, so take "Remind Me Later".
  // No-op if it doesn't appear.
  async dismissMfaSetupReminder() {
    const remindLater = this.page.getByRole('button', { name: 'Remind Me Later' });
    const shown = await remindLater
      .waitFor({ state: 'visible', timeout: 5000 })
      .then(() => true)
      .catch(() => false);
    if (shown) {
      console.log('[Auth] Dismissed the "Set-up Multifactor Authentication" reminder');
      await remindLater.click({ timeout: 10000 });
      await remindLater.waitFor({ state: 'hidden', timeout: 10000 }).catch(() => {});
    }
  }

  // Applies a previously saved session (cookies + localStorage) to the
  // current context and confirms the app actually accepts it before telling
  // login() to skip credentials + MFA. Set FORCE_FRESH_LOGIN=true to bypass
  // this entirely (e.g. for tests that specifically exercise the MFA flow).
  private async restoreSession(userType: UserType): Promise<boolean> {
    if (process.env.FORCE_FRESH_LOGIN === 'true') return false;

    const session = loadValidSession(userType);
    if (!session) return false;

    const context = this.page.context();
    if (session.state.cookies?.length) {
      await context.addCookies(session.state.cookies);
    }

    // Bring the restored tokens up to runway BEFORE the app is loaded.
    //
    // This is the step that makes "the session expired midway through the test"
    // structurally impossible rather than unlikely. The accessToken lives 15
    // minutes; a snapshot restored with two of those left used to be handed
    // straight to a scenario, and the app would hit its own refresh partway
    // through — which transiently blanks its content region (FAILING-SCENARIOS.md
    // R-14) and fails whatever assertion was in flight, for reasons that look
    // nothing like auth. One ~300ms POST here removes that entirely, and it is
    // skipped when the token already has runway, so the common case pays nothing.
    await ensureContextRunway(context, userType);

    // localStorage is per-origin and only settable while a page on that
    // origin is loaded, so visit each stored origin before injecting it.
    for (const origin of session.state.origins ?? []) {
      if (!origin.localStorage?.length) continue;
      await this.page.goto(origin.origin);
      await this.page.evaluate((entries) => {
        for (const { name, value } of entries) window.localStorage.setItem(name, value);
      }, origin.localStorage);
    }

    await this.goToLoginPage();

    if (await this.isLoggedIn()) {
      attachTokenKeepAlive(context, userType);
      return true;
    }

    // One reload before writing the session off. isLoggedIn() only gives the app
    // shell a few seconds to appear, and a slow staging load loses that race
    // routinely — while clearSession() below is destructive FAR beyond this
    // scenario: the file is shared by every scenario left in the worker, and each
    // one then needs a full credentials + MFA login. Measured on the 19-minute
    // Roles run: a single miss mid-run cost four consecutive scenarios, all
    // reporting "Login form did not appear" rather than anything about sessions.
    await this.page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
    if (await this.isLoggedIn()) {
      attachTokenKeepAlive(context, userType);
      return true;
    }

    // The restored session did not get us into the app. THE FILE MAY ONLY BE
    // DISCARDED ON PROOF, so before touching it, ask the API directly whether
    // this session is still honoured — one refresh POST is a complete answer.
    //
    // Measured need (2026-09-01, run of 06:12 UTC): staging hung for ~6 minutes
    // and the app painted nothing, login form included. "The app did not accept
    // the session" and "the app did not paint at all" are indistinguishable from
    // the DOM, and the old unconditional clearSession() here read the second as
    // the first — deleting a session the server still honoured (it refreshed
    // fine the moment staging recovered) and sending ~18 scenarios into doomed
    // fresh logins against an app with no login form. The refresh verdict splits
    // the cases:
    const verdict = await refreshStoredState(session.state);

    if (verdict.state) {
      // The server just renewed this session, so auth is fine and the APP is
      // what failed. Keep the file — fresher than ever now — and fail only THIS
      // scenario, with a message that points at the app instead of at auth.
      // A retry recovers it as soon as the app paints again; a fresh login
      // could not (no app, no login form) and would only burn the login cap.
      saveRefreshedSessionState(userType, verdict.state, session.savedAt);
      throw new Error(
        `The app did not paint for "${userType}" but the session is VERIFIED ALIVE ` +
          `(refresh answered ${verdict.detail}) — the app/staging is the problem, not auth. ` +
          `Keeping auth/${userType}.session.json; a retry will reuse it.`
      );
    }

    if (/HTTP 40[13]/.test(verdict.detail)) {
      // Proof: the server refuses to renew it. Only now is deleting correct.
      console.log(
        `[Auth] DISCARDING "${userType}" session — the server has revoked it (${verdict.detail}). ` +
          `The next login for this role re-provisions it (once, under the login lock).`
      );
      clearSession(userType);
      return false;
    }

    // No proof either way — the refresh endpoint itself was unreachable or
    // erroring, i.e. the API is down. Deleting the file would help nobody and
    // cost every later scenario a login the moment the API returns.
    throw new Error(
      `Neither the app nor the API is answering for "${userType}" (session restore failed, and the ` +
        `refresh probe got: ${verdict.detail}). Keeping auth/${userType}.session.json — this is an ` +
        `environment outage, not an auth failure, and a retry will reuse the session once staging recovers.`
    );
  }

  /**
   * "Did this credential + MFA actually reach the app?" — for loginAsUser() only.
   *
   * DELIBERATELY NOT isLoggedIn(), and that difference is a bug fix measured
   * 2026-09-02. isLoggedIn() decides on `a[href="/patients"]` being visible in
   * the sidebar. That is right for the three env ROLES — all of them hold Patient
   * Management — and WRONG for every account loginAsUser() exists to serve, because
   * those are permission-restricted on purpose: the RBAC sweep's QA user, with
   * Patient Management revoked, is landed by the app on `/settings` with no
   * `/patients` link anywhere. Measured symptom: the emailed code was read in 5s
   * and ACCEPTED, the browser sat at an authenticated in-app route, and the login
   * still failed with `did not reach the app ... Check the password is current` —
   * which sent the reader to the mailbox and the credential, neither of which was
   * involved. That is this repo's own vacuous-signal trap in reverse: a control
   * absent because the principal may not see it, read as absent because nothing
   * authenticated.
   *
   * The honest test is the one saveUserSession() applies on the very next line —
   * auth cookies on the API origin (CLAUDE.md: "THE AUTH IS ENTIRELY IN COOKIES ON
   * THE API DOMAIN, and a session snapshot's localStorage is NOT auth"). A refused
   * credential leaves the browser on the login form and mints none, and a refused
   * CODE leaves the digit boxes up, so both are still reported distinctly rather
   * than collapsed into one "did not reach the app".
   *
   * Returns a reason rather than a bare boolean so the thrown error can say which
   * of the three things happened instead of guessing at the password.
   */
  private async reachedAppAsUser(): Promise<{ ok: boolean; detail: string }> {
    const emailInput = this.page.locator('input[name="email"]').first();
    const mfaInput = this.page.locator('input[aria-label*="Digit" i]').first();

    if (await emailInput.isVisible().catch(() => false)) {
      return { ok: false, detail: `the login form is still on screen at "${this.page.url()}", so the credential was refused` };
    }
    if (await mfaInput.isVisible().catch(() => false)) {
      return { ok: false, detail: `the MFA challenge is still on screen at "${this.page.url()}", so the code was not accepted` };
    }

    const state = await this.page.context().storageState().catch(() => undefined);
    if (!hasAuthCookies(state)) {
      return {
        ok: false,
        detail: `no auth cookies were minted (still at "${this.page.url()}"), so nothing authenticated`,
      };
    }
    // Deliberately says nothing about which modules are reachable: for a
    // permission-restricted user that is the thing under test, not a precondition.
    return { ok: true, detail: `authenticated at "${this.page.url()}"` };
  }

  // Waits for either the login form, the MFA challenge, or the logged-in sidebar
  // to become visible, avoiding race conditions during redirects or initial page load.
  private async isLoggedIn(): Promise<boolean> {
    const emailInput = this.page.locator('input[name="email"]').first();
    const patientsLink = this.appShell();
    const mfaInput = this.page.locator('input[aria-label*="Digit" i]').first();

    // 15s, not 5s. This race decides whether a SAVED SESSION gets thrown away, and
    // losing it costs every later scenario in the worker a full credentials + MFA
    // login. Staging routinely takes longer than 5s to paint its shell under load, so
    // the short budget was discarding good sessions.
    try {
      await Promise.race([
        emailInput.waitFor({ state: 'visible', timeout: 15000 }),
        patientsLink.waitFor({ state: 'visible', timeout: 15000 }),
        mfaInput.waitFor({ state: 'visible', timeout: 15000 })
      ]);
    } catch (e) {
      console.log('[Auth Check] Timeout waiting for login form, MFA, or patients link to appear.');
    }

    const onLoginForm = await emailInput.isVisible().catch(() => false);
    if (onLoginForm) return false;

    const mfaVisible = await mfaInput.isVisible().catch(() => false);
    if (mfaVisible) return false;

    const loggedIn = await patientsLink.isVisible().catch(() => false);
    return loggedIn;
  }

  /**
   * Closes the "Session Ended" dialog if one is sitting over the login form.
   *
   * A normal MuiDialog, so its backdrop swallows the submit click and the error
   * names only the button - "MuiDialog-container ... subtree intercepts pointer
   * events" - which reads as a broken selector rather than an expired session.
   * Measured live 2026-08-31 provisioning a throwaway account: the reset flow
   * clears the context's cookies, the app raises this dialog, and the very next
   * login could not be clicked. Same trap and same fix as
   * MfaPage.dismissSessionEndedDialogIfPresent() and SetPasswordPage's.
   *
   * Instant check, no wait: if the dialog is up it is already painted by the
   * time the submit button is visible, and a fixed wait would be paid on every
   * login in the suite for something that is usually absent.
   */
  private async dismissSessionEndedDialogIfPresent(): Promise<void> {
    const dialog = this.page.locator('[role="dialog"]').filter({ hasText: /session (ended|expired)/i }).first();
    if (!(await dialog.isVisible().catch(() => false))) return;
    console.log('[Auth] Dismissing the "Session Ended" dialog left over the login page');
    await dialog
      .getByRole('button', { name: /^\s*close\s*$/i })
      .first()
      .click({ timeout: 5000 })
      .catch(() => undefined);
    await dialog.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => undefined);
  }

  async clickLoginButton() {
    // The submit control is a `loading-button`: it stays mounted and merely goes busy
    // while a request is in flight, so a plain click can spend the whole action
    // timeout waiting for it to become stable/enabled and then fail without ever
    // having been pressed (observed live: 30s on an element Playwright had already
    // resolved). Wait for it to be ready, then click it explicitly.
    const button = this.page.locator('button[type="submit"]').first();
    await button.waitFor({ state: 'visible', timeout: 30000 });
    await expect(button).toBeEnabled({ timeout: 30000 });
    await this.dismissSessionEndedDialogIfPresent();
    await button.click({ timeout: 20000 });
  }

  // Not every role/environment necessarily challenges for MFA on each login, and
  // a trusted device skips it outright — callers check this before answering
  // rather than assuming a challenge is there. (The former public getMFA()/
  // enterMFA() pair was removed with the TOTP rework: both hardcoded the mailbox
  // as the only source of a code, and nothing outside this class called them.
  // fillMfaDigits() now owns the digit-box mechanics for both code sources.)
  async isMfaChallengeVisible(): Promise<boolean> {
    return await this.page
      .locator('input[aria-label*="Digit" i]')
      .first()
      .isVisible()
      .catch(() => false);
  }

  /**
   * Logs in as an ARBITRARY email/password pair rather than one of the three
   * env-configured `UserType` roles.
   *
   * Needed by the RBAC permission-toggle sweep, which provisions its own QA user
   * (a mailbox "+"-alias generated at creation time) and flips that user's role
   * permissions between logins. The three-way `switch` in login() can only reach
   * credentials that exist as `*_EMAIL`/`*_PASSWORD` env vars, so it cannot serve
   * this at all.
   *
   * `forceFresh` is the option that matters for the sweep: measuring whether a
   * permission change has taken effect requires a genuinely new session, and a
   * reused one would report the PREVIOUS permission set as though nothing had
   * changed — a false pass in exactly the case the sweep exists to catch.
   */
  async loginAsUser(
    email: string,
    password: string,
    options: { forceFresh?: boolean } = {}
  ): Promise<CustomLoginResult> {
    const { forceFresh = false } = options;

    if (!forceFresh && (await this.restoreUserSession(email))) {
      console.log(`[Auth] Reused saved session for "${email}" — skipped MFA`);
      return 'authenticated';
    }

    // Same clean slate as login()'s fresh path: cookies left over from a failed
    // restore can keep the app from ever rendering a login form, which then
    // reads as "the app is slow" instead of "the session was stale".
    await this.page.context().clearCookies().catch(() => {});
    await this.goToLoginPage();

    const emailField = this.page.locator('input[name="email"]').first();
    try {
      await emailField.waitFor({ state: 'visible', timeout: 45000 });
    } catch {
      if (await this.isLoggedIn()) {
        await saveUserSession(email, this.page.context());
        return 'authenticated';
      }
      throw new Error(`Login form did not appear for "${email}" within 45s`);
    }

    await this.page.fill('input[name="email"]', email);
    await this.page.fill('input[name="password"]', password);
    // Anchors the mailbox search below to THIS submission. A small buffer
    // absorbs clock skew between this machine and the mail server.
    const submittedAt = new Date(Date.now() - 10000);
    await this.clickLoginButton();

    // Wait for the app to settle on ONE of its three possible post-submit
    // states — MFA challenge, forced reset-password redirect, or an already-
    // authenticated shell — rather than a fixed timeout followed by a single
    // one-shot isMfaChallengeVisible() check, which could in principle check
    // before the MFA screen (at /mfa-verify) has rendered on a slow load.
    // Racing on the actual signals removes that guesswork without slowing
    // down the common case, since Promise.race resolves as soon as any one
    // of them appears.
    await Promise.race([
      this.page.locator('input[aria-label*="Digit" i]').first().waitFor({ state: 'visible', timeout: 20000 }),
      this.appShell().waitFor({ state: 'visible', timeout: 20000 }),
      this.page.waitForURL(/\/reset-password/i, { timeout: 20000 }),
    ]).catch(() => {});

    // CONFIRMED live: a user who has never logged in is redirected to
    // `/reset-password?key=<token>` and the MFA challenge never appears. Checked
    // BEFORE the MFA branch, because polling the inbox for a 6-digit code that
    // was never sent would otherwise burn the full 60s timeout and then blame
    // the mailbox.
    if (/\/reset-password/i.test(this.page.url())) {
      return 'password-reset-required';
    }

    if (await this.isMfaChallengeVisible()) {
      // CONFIRMED live: with `since` left at its 5-minutes-ago default, a
      // mailbox that also holds a code from a DIFFERENT recent login attempt
      // (routine when re-running this suite repeatedly in a short window)
      // can have that older-but-still-in-window email be the newest one
      // AVAILABLE at search time if this attempt's own email hasn't landed
      // yet — findInMailbox returns the first match it finds rather than
      // waiting to see if a fresher one is still in flight. The app then
      // rejects that code as "Incorrect Code", since it belongs to a
      // different challenge. Anchoring `since` to this submission (not the
      // default lookback) makes the search wait for OUR email specifically.
      const code = await getMfaCodeForEmail(email, { since: submittedAt });
      console.log(`[MFA] Read code "${code}" for "${email}"`);
      await this.fillMfaDigits(code);
      await this.clickLoginButton();
      await this.page.waitForTimeout(2000);
    }

    // New/untrusted devices get a "trust this device?" prompt after MFA; keeping
    // the device untrusted matches what login() does for the env roles.
    await this.page
      .locator('button:has-text("No, Don")')
      .first()
      .click({ timeout: 5000 })
      .catch(() => {});
    await this.page.waitForTimeout(2000);

    if (/\/reset-password/i.test(this.page.url())) {
      return 'password-reset-required';
    }

    const reached = await this.reachedAppAsUser();
    if (!reached.ok) {
      throw new Error(
        `Login as "${email}" did not reach the app — ${reached.detail}. ` +
          `Check the password is current (an activation OTP expires 2 days after the account is created).`
      );
    }

    if (!(await saveUserSession(email, this.page.context()))) {
      throw new Error(
        `Login as "${email}" reached the app but the context holds no auth cookies, ` +
          `so nothing could be persisted.`
      );
    }
    attachTokenKeepAlive(this.page.context(), email);
    return 'authenticated';
  }

  /**
   * Submits `email` + `password` on a clean slate and asserts the app REFUSED
   * it: still on the login form, no MFA challenge, no reset redirect, no app
   * shell. Used for an account that should have lost access (marked inactive,
   * or reactivated with its old password revoked).
   *
   * Confirmed live 2026-09-29: after a reactivation the pre-deactivation
   * password leaves the browser on /login. The page's alert text is logged, not
   * asserted — no scenario depends on its wording, and pinning it would turn a
   * copy edit into a red run.
   */
  async verifyLoginRejected(email: string, password: string): Promise<void> {
    await this.page.context().clearCookies().catch(() => {});
    await this.goToLoginPage();
    const emailField = this.page.locator('input[name="email"]').first();
    await emailField.waitFor({ state: 'visible', timeout: 45000 });
    await this.page.fill('input[name="email"]', email);
    await this.page.fill('input[name="password"]', password);
    await this.clickLoginButton();

    const reached = await Promise.race([
      this.page.locator('input[aria-label*="Digit" i]').first().waitFor({ state: 'visible', timeout: 15000 }).then(() => 'an MFA challenge'),
      this.appShell().waitFor({ state: 'visible', timeout: 15000 }).then(() => 'the app'),
      this.page.waitForURL(/\/reset-password/i, { timeout: 15000 }).then(() => 'the password reset screen'),
    ]).catch(() => null);
    const alerts = (await this.page.locator('[role="alert"], .MuiAlert-message, .Toastify__toast, .MuiFormHelperText-root').allInnerTexts().catch(() => []))
      .map((text) => text.trim())
      .filter(Boolean);
    const onLogin = await emailField.isVisible().catch(() => false);
    console.log(
      `[Verify] Login refused for "${email}" — Expected: stays on the login form Actual: ` +
        `"${reached ? `reached ${reached}` : onLogin ? 'stayed on the login form' : this.page.url()}"` +
        (alerts.length ? ` (page says: ${alerts.map((text) => `"${text}"`).join(', ')})` : '')
    );
    if (reached || !onLogin) {
      throw new Error(`Login as "${email}" was expected to be refused but ${reached ? `reached ${reached}` : `left the login form for ${this.page.url()}`}`);
    }
  }

  /** The per-email twin of restoreSession(), against customUserSessionStore. */
  private async restoreUserSession(email: string): Promise<boolean> {
    if (process.env.FORCE_FRESH_LOGIN === 'true') return false;

    const session = loadValidUserSession(email);
    if (!session) return false;

    const context = this.page.context();
    if (session.state.cookies?.length) {
      await context.addCookies(session.state.cookies);
    }
    // Same pre-load refresh as restoreSession() — see the comment there.
    await ensureContextRunway(context, email);

    for (const origin of session.state.origins ?? []) {
      if (!origin.localStorage?.length) continue;
      await this.page.goto(origin.origin);
      await this.page.evaluate((entries) => {
        for (const { name, value } of entries) window.localStorage.setItem(name, value);
      }, origin.localStorage);
    }

    await this.goToLoginPage();
    if (await this.isLoggedIn()) {
      attachTokenKeepAlive(context, email);
      return true;
    }

    await this.page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
    if (await this.isLoggedIn()) {
      attachTokenKeepAlive(context, email);
      return true;
    }

    // Same proof-before-discard rule as restoreSession() — see the comment there.
    const verdict = await refreshStoredState(session.state);
    if (verdict.state) {
      saveRefreshedUserSessionState(email, verdict.state, session.savedAt);
      throw new Error(
        `The app did not paint for "${email}" but the session is VERIFIED ALIVE ` +
          `(refresh answered ${verdict.detail}) — the app/staging is the problem, not auth.`
      );
    }
    if (/HTTP 40[13]/.test(verdict.detail)) {
      console.log(`[Auth] DISCARDING "${email}" session — the server has revoked it (${verdict.detail})`);
      clearUserSession(email);
      return false;
    }
    throw new Error(
      `Neither the app nor the API is answering for "${email}" (restore failed; refresh probe got: ` +
        `${verdict.detail}). Keeping the session file — a retry will reuse it once staging recovers.`
    );
  }
}
