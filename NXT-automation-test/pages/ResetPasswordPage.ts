import { Page, Locator } from '@playwright/test';
import { decodeResetKey } from '../utils/resetLink';
import { SetPasswordPage } from './SetPasswordPage';

/**
 * ResetPasswordPage - the whole self-service password-reset feature area:
 * the login page's entry point, `/forgot-password`, `/check-email` (including
 * the resend cooldown and the attempt cap), `/link-expired`, the
 * `/reset-password?key=…` form, and `/reset-success`.
 *
 * EVERY selector and every string below was captured live on 2026-09-01 -
 * partly by reading the app's own bundle (which is the authority on the
 * client-side rules) and partly by driving the real screens. Where a caption
 * differs from what the source test cases predicted, the app's wording is what
 * is recorded here and the feature file was corrected to match; the surprising
 * ones are called out at their locator.
 *
 * WHY THIS COEXISTS WITH pages/SetPasswordPage.ts. SetPasswordPage models the
 * same `/reset-password` FORM but for a different caller: it is the provisioning
 * helper that `utils/throwawayMfaAccount.ts` and `steps/RBAC.ts` use to get a
 * newly created user past their forced first-login reset, and its `setPassword()`
 * is proven by many runs. This class reuses that behaviour for the fill+submit
 * mechanics rather than duplicating it (see `setPasswordAndExpectSuccess`), and
 * adds what a *verification* suite needs and provisioning never did: the
 * strength meter, the requirement checklist, the paste block, the submit-disabled
 * contract, and the three sibling screens. Deliberately NOT merged into
 * SetPasswordPage - that would rewrite a load-bearing provisioning path for two
 * unrelated feature areas to serve a new one.
 *
 * THE ONE THING TO KNOW BEFORE CHANGING ANY RESEND SCENARIO: the attempt cap is
 * SERVER-side and it is not a cooldown. Measured directly against the API on a
 * freshly activated account - requests 1/2/3 answer
 * `201 {"forgotPasswordAttemptCount":n}`, the 4th answers
 * `400 "Too many attempts. Your account has been blocked. please contact
 * administration"`, every request after that answers
 * `400 "Your account is suspended, please contact support@nxtstim.com"`, and the
 * account then CANNOT LOG IN AT ALL. The client's own "Try again in 30 minutes"
 * copy is misleading: nothing expires, the account is gone. That is why every
 * scenario that spends reset requests runs against a throwaway account it
 * provisions itself (`utils/resetPasswordAccount.ts`) and never against a role
 * account.
 */
export class ResetPasswordPage {
    constructor(private readonly page: Page) {}

    // The app's own route table, read out of the bundle (`Jr.AUTH_ROUTES`), so
    // these are the real routes rather than inferred ones. Matched on path only:
    // `/reset-password` carries a per-request `key`.
    private static readonly FORGOT_PATH = /\/forgot-password/i;
    private static readonly CHECK_EMAIL_PATH = /\/check-email/i;
    private static readonly RESET_PATH = /\/reset-password/i;
    private static readonly SUCCESS_PATH = /\/reset-success/i;
    private static readonly LINK_EXPIRED_PATH = /\/link-expired/i;

    /**
     * The app's resend cooldown, in seconds (`wle` in the bundle), and the number
     * of reset requests the server serves before it blocks AND SUSPENDS the
     * account (`age`, exclusive - so 3 are served and the 4th is fatal).
     *
     * Recorded as named constants rather than inline numbers because both are the
     * app's own configuration read out of its bundle, and a scenario asserting
     * either should be traceable to that rather than to a guess.
     */
    static readonly RESEND_COOLDOWN_SECONDS = 60;
    static readonly MAX_RESET_ATTEMPTS = 3;

    // For the record, since a reader will look for them: the /check-email screen
    // drives its countdown from localStorage keys `resendTimerExpiresAt`,
    // `resendAttempts` and `cooldownExpiresAt` (JSON-stringified values), seeded
    // from the server's `forgotPasswordAttemptCount`. Nothing here touches them -
    // see the note above verifyResendBlocked() for why the one helper that did was
    // removed.

    // ===========================================================================
    // Login page entry point
    // ===========================================================================

    /**
     * Closes the "Session Ended" dialog if the app left one over the screen.
     *
     * MEASURED FAILURE, not a precaution. Every entry point in this class clears
     * the context's cookies first (an authenticated visitor is bounced off these
     * unauthenticated routes), and the app reacts to the vanished session by
     * raising "Session Ended - Your session has expired. Please log in again." as
     * an ordinary MuiDialog over the login page. Its backdrop
     * (`.MuiDialog-container` inside `.MuiModal-root`) then swallows the click on
     * "Forgot Your Password?" - Playwright retried for the full 30s action
     * timeout, reporting only "subtree intercepts pointer events", which reads
     * like a bad selector and is nothing of the kind.
     *
     * The scenarios reach this reliably because their own provisioning step logs
     * in as Executive_Admin to create the account, so there is always a session to
     * lose. Same trap, same wording and same fix as
     * LoginPage.dismissSessionEndedDialogIfPresent() and SetPasswordPage's.
     */
    private async dismissSessionEndedDialogIfPresent(): Promise<void> {
        const dialog = this.page
            .locator('[role="dialog"]')
            .filter({ hasText: /session (ended|expired)/i })
            .first();
        if (!(await dialog.isVisible().catch(() => false))) return;
        console.log('[ResetPassword] Dismissing the "Session Ended" dialog left over the screen');
        await dialog
            .getByRole('button', { name: /^\s*close\s*$/i })
            .first()
            .click({ timeout: 5000 })
            .catch(() => undefined);
        // Gone, not merely clicked: the interception outlives a click that missed.
        await dialog.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => undefined);
    }

    /**
     * "Forgot Your Password?" on the login page.
     *
     * CONFIRMED LIVE, and it is the same trap as the MFA area's "Mark As
     * Trusted": this is a bare `<p class="MuiTypography-root">` with
     * `cursor: pointer` and an onClick - NOT an `<a>` and NOT a `<button>`, so
     * `getByRole('link'|'button')` never matches it. Matched on its exact text
     * node instead. Note the app's casing is TITLE case ("Forgot Your
     * Password?"); the source test cases write it "Forgot your password?".
     */
    private forgotPasswordTrigger(): Locator {
        return this.page.locator('p:text-is("Forgot Your Password?")').first();
    }

    // ===========================================================================
    // Forgot Password screen  (/forgot-password)
    // ===========================================================================

    private emailField(): Locator {
        // name="email", placeholder "Enter Email". The <label> "Email Address"
        // has for=null (the common case in this app), so getByLabel cannot be
        // used here.
        return this.page.locator('input[name="email"]').first();
    }

    private sendResetLinkButton(): Locator {
        // The only button on the screen; a `loading-button` like the login
        // submit, so it stays mounted and merely goes busy/disabled.
        return this.page.locator('button[type="submit"]').first();
    }

    /**
     * Inline validation text, with the app's SPACER helper stripped.
     *
     * Confirmed live and load-bearing: the field renders TWO
     * `.MuiFormHelperText-root` nodes and the first contains only a zero-width
     * space (U+200B) as a layout spacer. A naive read returns
     * `["​", "Please enter a valid email address."]`, so any "the first helper
     * text is the error" logic reads the spacer and reports an empty expected
     * value - the unreadable-value trap CLAUDE.md documents for grid cells, in a
     * different guise.
     */
    private async helperTexts(): Promise<string[]> {
        return await this.page.evaluate(() =>
            Array.from(document.querySelectorAll('.MuiFormHelperText-root, .Mui-error, .error-text'))
                .map((node) => (node.textContent || '').replace(/​/g, '').trim())
                .filter(Boolean)
        );
    }

    /**
     * Reaches the Forgot Password screen the way a user does - from the login
     * page's own control - rather than by typing the URL, so the entry point
     * itself is covered.
     *
     * Clears cookies first: an authenticated visitor is bounced off these
     * unauthenticated routes to the dashboard (the same rule
     * utils/throwawayMfaAccount.ts documents for `/reset-password`), and the
     * suite's role sessions are restored aggressively.
     */
    async openForgotPasswordFromLogin(): Promise<void> {
        await this.page.context().clearCookies().catch(() => undefined);
        await this.page.goto(`${process.env.BASE_URL}/login`, { waitUntil: 'domcontentloaded' });
        const trigger = this.forgotPasswordTrigger();
        await trigger.waitFor({ state: 'visible', timeout: 30000 });
        await this.dismissSessionEndedDialogIfPresent();
        await trigger.click();
        await this.page.waitForURL(ResetPasswordPage.FORGOT_PATH, { timeout: 20000 });
        await this.emailField().waitFor({ state: 'visible', timeout: 30000 });
    }

    async enterEmail(email: string): Promise<void> {
        const field = this.emailField();
        await field.waitFor({ state: 'visible', timeout: 20000 });
        await field.fill(email);
        // Validation is live (react-hook-form `mode: onChange`), but the helper
        // text paints a tick after the keystroke - blur commits it deterministically.
        await field.blur().catch(() => undefined);
    }

    async clickSendResetLink(): Promise<void> {
        const button = this.sendResetLinkButton();
        await button.waitFor({ state: 'visible', timeout: 20000 });
        await button.click({ timeout: 20000 });
    }

    async isSendResetLinkEnabled(): Promise<boolean> {
        return await this.sendResetLinkButton().isEnabled().catch(() => false);
    }

    /**
     * Submits a reset request and waits for the app to settle on /check-email.
     *
     * Returns whether it got there, rather than throwing, so a caller testing a
     * REFUSAL (a suspended account, a pending one) can assert on the screen it
     * was left on.
     */
    async requestReset(email: string): Promise<boolean> {
        await this.enterEmail(email);
        if (!(await this.isSendResetLinkEnabled())) return false;
        await this.clickSendResetLink();
        return await this.page
            .waitForURL(ResetPasswordPage.CHECK_EMAIL_PATH, { timeout: 30000 })
            .then(() => true)
            .catch(() => false);
    }

    /**
     * The malformed-email validation error, and the fact that the request could
     * never have been sent.
     *
     * Both halves matter. Confirmed live: the app does not merely warn - it
     * keeps `Send Reset Link` DISABLED for every invalid address, so "the user
     * clicks the button and then sees an error" is not a reachable sequence and
     * the feature file was corrected to assert the disabled control instead.
     *
     * The expected message is a parameter because the app has TWO, and which one
     * appears depends on HOW the address is malformed: `"Please enter a valid
     * email address."` (note the trailing period) for most shapes, but
     * `"Invalid email domain format"` for a bare `missing@domain`.
     */
    async verifyEmailValidationError(expectedMessage: string): Promise<void> {
        const helpers = await this.helperTexts();
        const actual = helpers.join(' | ');
        const matched = helpers.some((text) => text.toLowerCase().includes(expectedMessage.toLowerCase()));
        console.log(`[Verify] Forgot Password validation - Expected: "${expectedMessage}" Actual: "${actual}"`);
        if (!matched) {
            throw new Error(
                `Expected the Forgot Password screen to show "${expectedMessage}" but it showed [${actual}]`
            );
        }
    }

    async verifyRequestNotSubmitted(): Promise<void> {
        const enabled = await this.isSendResetLinkEnabled();
        const url = this.page.url();
        console.log(
            `[Verify] Reset request suppressed - Expected: "Send Reset Link disabled, still on /forgot-password" ` +
                `Actual: "enabled=${enabled}, url=${url}"`
        );
        if (enabled) {
            throw new Error('Send Reset Link is enabled for a malformed email, so the request could be submitted');
        }
        if (!ResetPasswordPage.FORGOT_PATH.test(url)) {
            throw new Error(`Expected to still be on /forgot-password but the app moved to "${url}"`);
        }
    }

    // ===========================================================================
    // Check Your Email screen  (/check-email)
    // ===========================================================================

    /**
     * The resend control. A `<p>` in all three of its states - never a button or
     * a link, so it is matched structurally within its own MuiBox wrapper and
     * read by TEXT to tell the states apart (see resendState()).
     */
    private resendControl(): Locator {
        return this.page.locator('p').filter({ hasText: /resend email|attempts reached/i }).first();
    }

    /**
     * The generic "we won't tell you whether that address exists" confirmation.
     *
     * Confirmed live, and asserted as the app words it: heading "Check Your
     * Email", body "If an account is linked to your email, we'll send a password
     * reset email. If you don't see it, please check your spam folder or try
     * again." The apostrophes are matched with `.` rather than a literal,
     * because this app mixes typographic and ASCII apostrophes across screens
     * (`we’ll` on /forgot-password's own copy, `we'll` here) and a literal match
     * fails on whichever one it was not written against.
     */
    async verifyGenericResetConfirmation(): Promise<void> {
        const text = (await this.page.locator('body').innerText().catch(() => '')) || '';
        const heading = /Check Your Email/i.test(text);
        const generic = /If an account is linked to your email, we.ll send a password reset email/i.test(text);
        console.log(
            `[Verify] Generic reset confirmation - Expected: "Check Your Email + account-neutral wording" ` +
                `Actual: "heading=${heading}, genericCopy=${generic}, url=${this.page.url()}"`
        );
        if (!heading || !generic) {
            throw new Error(
                `Expected the generic confirmation screen. heading=${heading}, genericCopy=${generic}, ` +
                    `url="${this.page.url()}", body starts: "${text.slice(0, 200).replace(/\n/g, ' ')}"`
            );
        }
    }

    /**
     * Asserts the app answered an UNREGISTERED address the way it answered a
     * registered one, i.e. that the endpoint leaks no membership signal.
     *
     * WHAT IS ASSERTED, AND WHAT IS ONLY LOGGED - the split matters, because
     * over-asserting here would report a correct app as leaking:
     *  - the generic /check-email confirmation is on screen (the screen half);
     *  - BOTH responses were actually observed. A comparison against a response
     *    that was never read is not a comparison, and reporting it as a pass is
     *    the vacuous-pass shape this repo refuses everywhere else;
     *  - both landed in the same OUTCOME CLASS (both served, or both refused).
     *    That is the enumeration contract: a 404/400 for "no such account" next
     *    to a 201 for a real one is exactly what an attacker enumerates on;
     *  - the two message BODIES are logged side by side but NOT compared. They
     *    are recorded at different fidelity in this repo's own captures (the
     *    registered answer is written up as `201 {"forgotPasswordAttemptCount":n}`
     *    and the unregistered one as `201 {"message":"Email sent
     *    successfully",...}`), so a strict text comparison could fail on an app
     *    that is behaving correctly. The log is what a future reader needs to
     *    settle that and tighten this.
     */
    async verifyResetResponsesIndistinguishable(
        registered: { status: number | null; serverMessage: string | null } | null,
        unregistered: { status: number | null; serverMessage: string | null } | null
    ): Promise<void> {
        await this.verifyGenericResetConfirmation();

        const missing: string[] = [];
        if (!registered) missing.push('the registered address');
        if (!unregistered) missing.push('the unregistered address');
        if (missing.length) {
            throw new Error(
                `No forgot-password response was captured for ${missing.join(' and ')}, so the two cannot be ` +
                    `compared. This is a read failure, not evidence that the app distinguishes them.`
            );
        }

        const outcome = (status: number | null): string =>
            status === null ? 'unreadable' : status >= 400 ? 'refused' : 'served';
        const registeredOutcome = outcome((registered as { status: number | null }).status);
        const unregisteredOutcome = outcome((unregistered as { status: number | null }).status);

        console.log(
            `[Verify] Enumeration resistance - Expected: "the same outcome for both addresses" ` +
                `Actual: "registered=${registeredOutcome} (status=${registered?.status}, ` +
                `server=${JSON.stringify(registered?.serverMessage ?? null)}), ` +
                `unregistered=${unregisteredOutcome} (status=${unregistered?.status}, ` +
                `server=${JSON.stringify(unregistered?.serverMessage ?? null)})"`
        );

        if (registeredOutcome === 'unreadable' || unregisteredOutcome === 'unreadable') {
            throw new Error(
                `A forgot-password response carried no readable status (registered=${registered?.status}, ` +
                    `unregistered=${unregistered?.status}), so the two cannot be compared.`
            );
        }
        if (registeredOutcome !== unregisteredOutcome) {
            throw new Error(
                `The app distinguishes a registered address from an unregistered one: the registered request was ` +
                    `${registeredOutcome} (status=${registered?.status}) and the unregistered request was ` +
                    `${unregisteredOutcome} (status=${unregistered?.status}). That is an account-enumeration signal.`
            );
        }
    }

    /**
     * Which of the resend control's three states is on screen, plus the seconds
     * its countdown shows.
     *
     * THREE-VALUED ON PURPOSE, with an explicit `unknown`. The states are told
     * apart only by the control's own text, so a screen that has not painted yet
     * has no text and would otherwise answer "ready" - and a caller asserting
     * "the control is inert" would then pass vacuously against a blank page.
     * Same rule as MfaPage.challengeKind(), for the same reason.
     *
     *   cooldown : "Resend Email in 00:58"            - the 60s wait between sends
     *   ready    : "Resend Email"                     - clickable (cursor: pointer)
     *   blocked  : "Max attempts reached. Try again in MM:SS" - the cap was hit
     */
    async resendState(): Promise<{ state: 'cooldown' | 'ready' | 'blocked' | 'unknown'; seconds: number | null; text: string }> {
        const text = (await this.resendControl().innerText().catch(() => '')) || '';
        const trimmed = text.replace(/\s+/g, ' ').trim();
        const countdown = trimmed.match(/(\d{2}):(\d{2})/);
        const seconds = countdown ? Number(countdown[1]) * 60 + Number(countdown[2]) : null;

        if (/attempts reached/i.test(trimmed)) return { state: 'blocked', seconds, text: trimmed };
        if (/resend email\s+in\s+\d{2}:\d{2}/i.test(trimmed)) return { state: 'cooldown', seconds, text: trimmed };
        if (/^resend email$/i.test(trimmed)) return { state: 'ready', seconds: null, text: trimmed };
        return { state: 'unknown', seconds, text: trimmed };
    }

    /**
     * Asserts the resend control is counting down, and that the countdown is
     * consistent with the app's 60-second cooldown.
     *
     * Deliberately a RANGE, not an equality: the countdown starts at 00:58-00:59
     * by the time the screen paints (the timer is seeded from a timestamp
     * written before the navigation), so asserting exactly 60 fails against a
     * correct app.
     */
    async verifyResendCooldownActive(expectedMinutes = 1): Promise<void> {
        const { state, seconds, text } = await this.resendState();
        // Sized from the app's OWN configured cooldown rather than from the
        // feature file's rounded "1 minute", and the two are cross-checked first
        // so they cannot drift apart silently - the same guard
        // verifyStrengthAndChecklistFor() applies to a claimed score.
        const ceiling = ResetPasswordPage.RESEND_COOLDOWN_SECONDS;
        if (expectedMinutes * 60 !== ceiling) {
            throw new Error(
                `The scenario expects a ${expectedMinutes}-minute resend cooldown but the app is configured for ` +
                    `${ceiling}s. Fix whichever is stale before reading this result.`
            );
        }
        const ok = state === 'cooldown' && seconds !== null && seconds > 0 && seconds <= ceiling;
        console.log(
            `[Verify] Resend cooldown - Expected: "counting down, 1..${ceiling}s remaining" ` +
                `Actual: "state=${state}, seconds=${seconds}, text=${text}"`
        );
        if (!ok) {
            throw new Error(
                `Expected the Resend Email control to be counting down within ${ceiling}s, ` +
                    `but read state="${state}" seconds=${seconds} text="${text}"`
            );
        }
    }

    /**
     * Waits for the resend control to paint into a state that can be READ at
     * all, and answers which one it settled into.
     *
     * A CONTAINER THAT HAS NOT PAINTED IS NOT A CONTROL THAT IS READY. The three
     * resend states are told apart only by the control's own text, so an
     * unpainted /check-email screen reads as `unknown` - and a caller that
     * treated `unknown` as "not ready yet" would poll straight past a screen
     * that never rendered, then report a cooldown that never elapsed. Failing
     * here says which of the two actually happened.
     *
     * It exists because the "the resend cooldown elapses" step no longer has a
     * preceding "the resend action is counting down" checkpoint in front of it:
     * that assertion is now its own scenario, so the synchronisation it used to
     * provide incidentally has to live in the action itself.
     */
    private async waitForResendControlToPaint(timeoutMs = 30000): Promise<'cooldown' | 'ready' | 'blocked'> {
        const deadline = Date.now() + timeoutMs;
        let last = await this.resendState();
        while (Date.now() < deadline) {
            if (last.state !== 'unknown') return last.state;
            await this.page.waitForTimeout(500);
            last = await this.resendState();
        }
        throw new Error(
            `The Resend Email control never painted into a readable state within ${timeoutMs}ms at ` +
                `"${this.page.url()}" (last text read: "${last.text}"). Nothing can be concluded about the ` +
                `cooldown from a screen that did not render - check the environment before reading this as a ` +
                `resend defect.`
        );
    }

    /** Waits out the real cooldown and asserts the control became clickable. */
    async waitForResendReady(timeoutMs = 90000): Promise<void> {
        // Paint first, then wait. The first readable state is logged rather than
        // asserted: a control already 'ready' when this is called means the 60s
        // window had elapsed before the step ran, which makes the wait itself
        // vacuous - and that is worth saying out loud in a log without failing a
        // scenario whose own claim ("it becomes available") is still true. The
        // countdown's existence is asserted by its own scenario.
        const first = await this.waitForResendControlToPaint();
        console.log(`[ResetPassword] Resend control first read as "${first}" before waiting for it to become ready`);

        const deadline = Date.now() + timeoutMs;
        let last = await this.resendState();
        while (Date.now() < deadline) {
            if (last.state === 'ready') return;
            if (last.state === 'blocked') {
                throw new Error(`The resend control is blocked, not merely cooling down: "${last.text}"`);
            }
            await this.page.waitForTimeout(2000);
            last = await this.resendState();
        }
        throw new Error(
            `The Resend Email control did not become clickable within ${timeoutMs}ms ` +
                `(last state="${last.state}", text="${last.text}")`
        );
    }

    async verifyResendEnabled(): Promise<void> {
        const { state, text } = await this.resendState();
        console.log(`[Verify] Resend enabled - Expected: "ready" Actual: "state=${state}, text=${text}"`);
        if (state !== 'ready') {
            throw new Error(`Expected the Resend Email control to be clickable but read state="${state}" text="${text}"`);
        }
    }

    async clickResend(): Promise<void> {
        const control = this.resendControl();
        await control.waitFor({ state: 'visible', timeout: 20000 });
        await this.dismissSessionEndedDialogIfPresent();
        await control.click({ timeout: 20000 });
    }

    /**
     * NOTE for anyone tempted to add a "skip the resend cooldown" helper here: one
     * existed and was removed, and the reason is worth knowing before writing it
     * again. The 60-second wait IS client-side (a `localStorage` timestamp the
     * screen counts down from), so it can be skipped by expiring that key and
     * reloading - but the reload re-triggers the app's session check, which raises
     * the "Session Ended" dialog whose backdrop then swallows the resend click
     * (measured: the click burned its whole 20s timeout). And it was never needed:
     * the attempt CAP is enforced SERVER-side per account, so the cap scenario
     * simply submits again from /forgot-password, which the client cooldown does
     * not gate at all and which needs no seam into the app's internals. The
     * cooldown itself is covered by waitForResendReady() against real elapsed time.
     */

    /**
     * Asserts the cap has engaged - on BOTH the server's answer and the screen.
     *
     * `serverMessage` is what `POST /api/auth/forgot-password` replied with, which
     * the steps capture from the network because it is the authoritative signal
     * and the only one that names what actually happened. Confirmed live, the
     * server's own wording on the 4th request is "Too many attempts. Your account
     * has been blocked. please contact administration" (the lowercase "please" is
     * the app's, not a typo here); the screen's inline copy is the much softer
     * "Max attempts reached. Try again in MM:SS", which is misleading - the
     * account is suspended, not waiting.
     */
    async verifyResendBlocked(serverMessage: string | null): Promise<void> {
        const { state, text } = await this.resendState();
        const serverBlocked = serverMessage !== null && /too many attempts|blocked|suspended/i.test(serverMessage);
        const uiBlocked = state === 'blocked';
        // The SERVER's answer is the assertion; the control's state is recorded
        // alongside it but is not required, and the log says so rather than
        // implying both are demanded. Two reasons it cannot be required:
        //   - the cap scenario re-submits from /forgot-password rather than
        //     clicking Resend, so after the refusal there is no resend control on
        //     screen at all and `state` is legitimately 'unknown';
        //   - even on /check-email the control's own copy ("Max attempts reached.
        //     Try again in MM:SS") describes a wait that does not exist - the
        //     account is suspended - so it is the weaker and more misleading of
        //     the two signals.
        console.log(
            `[Verify] Resend cap engaged - Expected: "the server refuses the request past the cap" ` +
                `Actual: "server=${JSON.stringify(serverMessage)}" (resend control, for information only: ` +
                `state=${state}, text="${text}")`
        );
        if (!serverBlocked && !uiBlocked) {
            throw new Error(
                `Expected the 4th reset request to be blocked. The server said ${JSON.stringify(serverMessage)} ` +
                    `and the control reads state="${state}" text="${text}".`
            );
        }
        if (!serverBlocked) {
            throw new Error(
                `The screen shows the blocked state ("${text}") but the server did not refuse the request ` +
                    `(${JSON.stringify(serverMessage)}) - the cap is not actually enforced.`
            );
        }
    }

    // ===========================================================================
    // Link Expired screen  (/link-expired)
    // ===========================================================================

    /**
     * Asserts a reset link was rejected.
     *
     * CONFIRMED LIVE, and it is not what the source test case predicted: an
     * invalid or superseded `key` does NOT render an inline "This reset link is
     * no longer valid" error on the reset form. The app validates the token on
     * load and REDIRECTS to `/link-expired`, whose heading reads "Link Expired".
     * The feature file was corrected to this.
     */
    async verifyLinkRejected(): Promise<void> {
        const reachedRoute = await this.page
            .waitForURL(ResetPasswordPage.LINK_EXPIRED_PATH, { timeout: 30000 })
            .then(() => true)
            .catch(() => false);
        const text = (await this.page.locator('body').innerText().catch(() => '')) || '';
        const heading = /Link Expired/i.test(text);
        console.log(
            `[Verify] Reset link rejected - Expected: "redirect to /link-expired showing \\"Link Expired\\"" ` +
                `Actual: "url=${this.page.url()}, headingPresent=${heading}"`
        );
        if (reachedRoute || heading) return;

        // AN UNPAINTED PAGE IS NOT A VERDICT. Measured 2026-09-01: this check
        // failed reporting that the app had not rejected a superseded link, while
        // the body was EMPTY and the very next attempt got HTTP 502 from the API -
        // staging was down and the app had rendered nothing at all. Reporting that
        // as "the previous link is still valid" would have published a security
        // finding about an app that was merely unreachable. Same rule this repo
        // applies to unreadable grid cells and to the MFA settings panel: a read
        // that could not happen must fail AS a read failure, naming the
        // environment, never as the absence of the thing being looked for.
        if (!text.trim()) {
            throw new Error(
                `The reset screen rendered NOTHING at "${this.page.url()}" - the app did not paint, so whether the ` +
                    `link was rejected could not be observed. This is an environment failure, not a finding about ` +
                    `link revocation; check staging before reading anything into it.`
            );
        }

        // The page DID paint and is not the rejection screen. That is a real
        // observation, so it is reported as one.
        const onResetForm = await this.confirmPasswordField().isVisible().catch(() => false);
        throw new Error(
            `The superseded reset link was NOT rejected: the app is at "${this.page.url()}" ` +
                `(reset form rendered=${onResetForm}) and the page reads: ` +
                `"${text.slice(0, 200).replace(/\n/g, ' ')}". Expected a redirect to /link-expired.`
        );
    }

    // ===========================================================================
    // Create a New Password screen  (/reset-password?key=…)
    // ===========================================================================

    private newPasswordField(): Locator {
        // name="password", label "New Password" (for=null). Same field
        // SetPasswordPage drives; see this class's header for why both exist.
        return this.page.locator('input[name="password"]').first();
    }

    private confirmPasswordField(): Locator {
        // name="confirmPassword", label "Confirm New Password" (for=null).
        return this.page.locator('input[name="confirmPassword"]').first();
    }

    private resetPasswordButton(): Locator {
        // Text "Reset Password". Matched by type rather than name because the
        // screen also mounts two unlabelled MuiIconButton visibility toggles,
        // which come FIRST in DOM order - the same trap the login page has.
        return this.page.locator('button[type="submit"]').first();
    }

    private strengthBar(): Locator {
        // The MUI determinate LinearProgress under the New Password field. Only
        // rendered once the field is non-empty (`x?.length ? <bar/> : null`).
        return this.page.locator('.MuiLinearProgress-determinate').first();
    }

    /**
     * The key most recently opened, with its own `exp` claim - banked purely so
     * a rejection can say WHY.
     *
     * A reset key lives 900s, and a redirect to /link-expired looks IDENTICAL
     * whether the token had aged out or the app refused a live one - which are a
     * test-timing problem and an app defect respectively. The 2026-09-04 run
     * failed here reporting nothing but `url=".../link-expired"`, leaving no way
     * to tell the two apart from the report, and this area's mailbox polls can
     * legitimately run for minutes against a slow staging.
     */
    private lastOpenedKey?: { expiresAt?: Date; issuedAt?: Date; openedAt: Date };

    /** How the last-opened key's lifetime stood at the moment it was opened, as a phrase for a log or an error. */
    private lastKeyAgeSummary(): string {
        const info = this.lastOpenedKey;
        if (!info) return 'no key was opened through gotoResetForm, so its lifetime is unknown';
        if (!info.expiresAt) return 'the key carried no readable "exp" claim';
        const secondsLeft = Math.round((info.expiresAt.getTime() - info.openedAt.getTime()) / 1000);
        const lifetime = info.issuedAt
            ? `${Math.round((info.expiresAt.getTime() - info.issuedAt.getTime()) / 1000)}s total lifetime`
            : 'unknown lifetime';
        return secondsLeft >= 0
            ? `the key was still valid for ${secondsLeft}s when it was opened (${lifetime}), so a rejection is the APP refusing a live token`
            : `the key had ALREADY EXPIRED ${Math.abs(secondsLeft)}s before it was opened (${lifetime}) - a test-timing problem, not an app defect`;
    }

    async gotoResetForm(key: string): Promise<void> {
        const decoded = decodeResetKey(key);
        this.lastOpenedKey = { expiresAt: decoded.expiresAt, issuedAt: decoded.issuedAt, openedAt: new Date() };
        // The app bounces an AUTHENTICATED visitor off this route to the
        // dashboard, so the session has to go first or the form never renders -
        // the same rule utils/throwawayMfaAccount.ts documents.
        await this.page.context().clearCookies().catch(() => undefined);
        await this.page.goto(`${process.env.BASE_URL}/reset-password?key=${encodeURIComponent(key)}`, {
            waitUntil: 'domcontentloaded',
        });
        // The reset form's own fields are not clickable underneath this dialog
        // either, and a read of the strength bar/checklist would race it.
        await this.dismissSessionEndedDialogIfPresent();
    }

    async isOnResetForm(timeout = 30000): Promise<boolean> {
        return await this.confirmPasswordField()
            .waitFor({ state: 'visible', timeout })
            .then(() => true)
            .catch(() => false);
    }

    async verifyOnResetForm(): Promise<void> {
        const visible = await this.isOnResetForm();
        const text = (await this.page.locator('body').innerText().catch(() => '')) || '';
        const heading = /Create a New Password/i.test(text);
        console.log(
            `[Verify] Create a New Password screen - Expected: "form visible with its heading" ` +
                `Actual: "fieldsVisible=${visible}, heading=${heading}, url=${this.page.url()}"`
        );
        if (!visible) {
            throw new Error(
                `The Create a New Password form did not render - url="${this.page.url()}", ` +
                    `page reads: "${text.slice(0, 200).replace(/\n/g, ' ')}". ` +
                    `Key lifetime: ${this.lastKeyAgeSummary()}.`
            );
        }
    }

    async enterNewPassword(password: string): Promise<void> {
        const field = this.newPasswordField();
        await field.waitFor({ state: 'visible', timeout: 20000 });
        await field.fill(password);
    }

    async enterConfirmPassword(password: string): Promise<void> {
        const field = this.confirmPasswordField();
        await field.waitFor({ state: 'visible', timeout: 20000 });
        await field.fill(password);
    }

    async clearPasswordFields(): Promise<void> {
        await this.newPasswordField().fill('');
        await this.confirmPasswordField().fill('');
    }

    async isResetSubmitEnabled(): Promise<boolean> {
        return await this.resetPasswordButton().isEnabled().catch(() => false);
    }

    /**
     * The requirement checklist, each caption paired with whether its tick is
     * satisfied.
     *
     * CONFIRMED LIVE. The captions are capitalised - "8 characters minimum",
     * "One uppercase letter", "One lowercase letter", "A number", "A special
     * character" - and satisfaction is carried by the ICON, not by any class or
     * aria state on the row: `svg[data-testid="CheckCircleIcon"]` when met,
     * `svg[data-testid="CancelIcon"]` when not. The whole block is only rendered
     * while the New Password field is non-empty.
     *
     * Note the app's own rule regexes, read from the bundle, so an expectation
     * can be derived rather than guessed: length >= 8, /[A-Z]/, /[a-z]/, /\d/,
     * and a Unicode punctuation-or-symbol test for the special character.
     */
    async readRequirementChecklist(): Promise<{ caption: string; satisfied: boolean }[]> {
        return await this.page.evaluate(() => {
            const captions = [
                '8 characters minimum',
                'One uppercase letter',
                'One lowercase letter',
                'A number',
                'A special character',
            ];
            const rows: { caption: string; satisfied: boolean }[] = [];
            for (const caption of captions) {
                // The row is the smallest element whose own text is exactly this
                // caption; its tick icon is a sibling svg inside that row.
                const row = Array.from(document.querySelectorAll('div, p, span')).find(
                    (node) => (node.textContent || '').trim() === caption && node.querySelector('svg')
                );
                if (!row) continue;
                const icon = row.querySelector('svg[data-testid]');
                rows.push({ caption, satisfied: icon?.getAttribute('data-testid') === 'CheckCircleIcon' });
            }
            return rows;
        });
    }

    /**
     * The strength meter as the app computes it: `aria-valuenow` is
     * satisfiedRules / 5 * 100, and the bar is painted red below 50, orange below
     * 80, green at 80 and above.
     *
     * Returns the colour NAME resolved from the bar's own computed
     * backgroundColor, because that is what the scenarios talk about. The three
     * rgb values are the literal ones the app sets (`red`, `orange`, `green` CSS
     * keywords resolve to these), confirmed live at 0, 60 and 100.
     */
    async readPasswordStrength(): Promise<{ percent: number | null; colour: string; rgb: string }> {
        const bar = this.strengthBar();
        if (!(await bar.isVisible().catch(() => false))) {
            return { percent: null, colour: 'absent', rgb: '' };
        }
        const raw = await bar.getAttribute('aria-valuenow');
        const rgb = await bar.evaluate((node) => {
            const inner = node.querySelector('.MuiLinearProgress-bar') || node;
            return getComputedStyle(inner as Element).backgroundColor;
        });
        const NAMED: Record<string, string> = {
            'rgb(255, 0, 0)': 'red',
            'rgb(255, 165, 0)': 'orange',
            'rgb(0, 128, 0)': 'green',
        };
        // Parse to number|null and never coerce: an unread attribute must fail
        // loudly rather than compare as NaN, which is false against everything.
        const percent = raw === null || raw.trim() === '' ? null : Number(raw);
        return { percent: Number.isFinite(percent as number) ? (percent as number) : null, colour: NAMED[rgb] || rgb, rgb };
    }

    /**
     * Types a password and asserts the live checklist and the strength colour
     * together, against an expectation DERIVED from the app's own documented
     * rules rather than from a hardcoded table.
     *
     * Deriving matters: the source test cases claimed `Abcdef123` is an "orange /
     * Medium" password, but it satisfies four of the five rules, so the app
     * scores it 80 and paints it GREEN - correctly, by its own stated formula.
     * A hardcoded table would have reported a correct app as broken.
     */
    async verifyStrengthAndChecklistFor(
        password: string,
        expectedColour: string,
        claimedScore?: number
    ): Promise<void> {
        await this.enterNewPassword(password);
        // The bar and checklist are re-derived on each keystroke via useMemo, so
        // a short settle is enough; there is no server round trip.
        await this.page.waitForTimeout(600);

        const expected = {
            '8 characters minimum': password.length >= 8,
            'One uppercase letter': /[A-Z]/.test(password),
            'One lowercase letter': /[a-z]/.test(password),
            'A number': /\d/.test(password),
            'A special character': /[\p{P}\p{S}]/u.test(password),
        };
        const satisfiedCount = Object.values(expected).filter(Boolean).length;
        const expectedPercent = (satisfiedCount / 5) * 100;

        // Cross-check the feature file's own claimed score against the score
        // derived from the app's rules, BEFORE either is compared to the app.
        // This is what stops a wrong expectation in the table from being read as
        // an app defect - it was exactly such a wrong expectation (the source
        // test case calling `Abcdef123` an orange/"Medium" password) that made
        // this worth checking rather than trusting.
        if (claimedScore !== undefined && claimedScore !== expectedPercent) {
            throw new Error(
                `The feature file claims "${password}" scores ${claimedScore}%, but the app's own rules give ` +
                    `${expectedPercent}% (${satisfiedCount} of 5 satisfied). Fix the expectation, not the app.`
            );
        }

        const checklist = await this.readRequirementChecklist();
        const strength = await this.readPasswordStrength();

        const checklistActual = checklist.map((row) => `${row.caption}=${row.satisfied}`).join(', ');
        const checklistExpected = Object.entries(expected)
            .map(([caption, value]) => `${caption}=${value}`)
            .join(', ');

        console.log(`[Verify] Requirement checklist for "${password}" - Expected: "${checklistExpected}" Actual: "${checklistActual}"`);
        console.log(
            `[Verify] Strength meter for "${password}" - Expected: "${expectedPercent}% / ${expectedColour}" ` +
                `Actual: "${strength.percent}% / ${strength.colour} (${strength.rgb})"`
        );

        if (checklist.length !== 5) {
            throw new Error(
                `Expected 5 requirement rows for "${password}" but read ${checklist.length}: [${checklistActual}]`
            );
        }
        for (const row of checklist) {
            const want = expected[row.caption as keyof typeof expected];
            if (row.satisfied !== want) {
                throw new Error(
                    `Requirement "${row.caption}" reads ${row.satisfied} for "${password}" but the app's own rule says ${want}`
                );
            }
        }
        if (strength.percent === null) {
            throw new Error(`The strength meter was unreadable for "${password}" - it must not be treated as a pass`);
        }
        if (strength.percent !== expectedPercent) {
            throw new Error(
                `The strength meter reads ${strength.percent}% for "${password}" but its own formula ` +
                    `(${satisfiedCount}/5 rules) gives ${expectedPercent}%`
            );
        }
        if (strength.colour !== expectedColour) {
            throw new Error(
                `The strength bar is "${strength.colour}" (${strength.rgb}) for "${password}", expected "${expectedColour}"`
            );
        }
    }

    /**
     * Asserts the Confirm Password field refuses a paste.
     *
     * CONFIRMED LIVE: the field's `onPaste`, `onCopy`, `onCut` and
     * `onContextMenu` all call `preventDefault()`, so the honest test is whether
     * a dispatched `paste` event is cancelled - checked via the return of
     * `dispatchEvent`, which is `false` exactly when the default was prevented.
     *
     * Deliberately NOT tested by driving a real OS clipboard: Chromium's
     * clipboard write needs a permission grant, and a paste that produces no text
     * because the CLIPBOARD was empty is indistinguishable from one blocked by
     * the app. That would be a vacuous pass - the same shape of trap as the MFA
     * area's "Mark As Trusted" absence check. The keyboard path is asserted too,
     * as the user-visible consequence: the field's value must be unchanged.
     */
    async verifyPasteBlockedOnConfirmField(value: string): Promise<void> {
        await this.enterNewPassword(value);
        const field = this.confirmPasswordField();
        await field.waitFor({ state: 'visible', timeout: 20000 });
        await field.fill('');

        const blocked = await field.evaluate((node) => {
            const event = new Event('paste', { bubbles: true, cancelable: true });
            // dispatchEvent returns false iff preventDefault() was called.
            return !node.dispatchEvent(event);
        });

        // The consequence a user actually experiences: Ctrl+V leaves the field empty.
        await field.focus();
        await this.page.keyboard.press('ControlOrMeta+V').catch(() => undefined);
        await this.page.waitForTimeout(400);
        const afterPaste = await field.inputValue();

        console.log(
            `[Verify] Confirm Password paste block - Expected: "paste event cancelled and field left empty" ` +
                `Actual: "defaultPrevented=${blocked}, valueAfterCtrlV=\\"${afterPaste}\\""`
        );
        if (!blocked) {
            throw new Error('The Confirm Password field did not cancel a paste event, so pasting is allowed');
        }
        if (afterPaste !== '') {
            throw new Error(`Ctrl+V put "${afterPaste}" into the Confirm Password field; it should stay empty`);
        }

        // Typing manually must still work - otherwise "paste is blocked" would be
        // indistinguishable from "the field is read-only", and the scenario's
        // real claim is that manual entry is REQUIRED, not that entry is impossible.
        await field.fill(value);
        const afterTyping = await field.inputValue();
        console.log(
            `[Verify] Confirm Password manual entry - Expected: "${value}" Actual: "${afterTyping}"`
        );
        if (afterTyping !== value) {
            throw new Error(`Manual entry into the Confirm Password field produced "${afterTyping}", expected "${value}"`);
        }
    }

    /**
     * Asserts the mismatch validation, and that the reset cannot be submitted.
     *
     * CONFIRMED LIVE the message is "Passwords must match." - NOT the source test
     * cases' "Password does not match". That other wording is real but belongs to
     * a DIFFERENT surface: the in-app Settings > Change Password modal, whose
     * fields are `newPassword`/`confirmNewPassword`. Getting these two mixed up
     * is easy and the error would look like an app defect.
     */
    async verifyPasswordMismatchRejected(expectedMessage = 'Passwords must match.'): Promise<void> {
        const helpers = await this.helperTexts();
        const actual = helpers.join(' | ');
        // Compared case-insensitively on the caller's own expected text, and
        // NOT on a regex hardcoded here - so a feature file claiming the wrong
        // wording fails naming what it claimed, instead of silently passing on a
        // message this method happened to know about.
        const matched = helpers.some((text) => text.toLowerCase().includes(expectedMessage.toLowerCase()));
        const submitEnabled = await this.isResetSubmitEnabled();
        console.log(
            `[Verify] Password mismatch - Expected: "\\"${expectedMessage}\\" and Reset Password disabled" ` +
                `Actual: "helpers=[${actual}], submitEnabled=${submitEnabled}"`
        );
        if (!matched) {
            throw new Error(`Expected a "${expectedMessage}" validation error but the screen showed [${actual}]`);
        }
        if (submitEnabled) {
            throw new Error('Reset Password is enabled while the two passwords differ, so a mismatch could be submitted');
        }
    }

    /**
     * Asserts a complexity-failing password is rejected: an error is shown, the
     * field is flagged, and the reset cannot be submitted.
     *
     * The "field is highlighted" half is read from `aria-invalid` / MUI's
     * `Mui-error` rather than from a colour, because a computed colour assertion
     * would break on any theme change without the behaviour changing.
     */
    async verifyWeakPasswordRejected(password: string, expectedUnmetRule?: string): Promise<void> {
        const helpers = await this.helperTexts();
        const actual = helpers.join(' | ');
        const field = this.newPasswordField();
        const ariaInvalid = await field.getAttribute('aria-invalid');
        const flagged =
            ariaInvalid === 'true' ||
            (await field.evaluate((node) => {
                const wrapper = node.closest('.MuiInputBase-root');
                return (node.className + ' ' + (wrapper?.className || '')).includes('Mui-error');
            }));
        const submitEnabled = await this.isResetSubmitEnabled();
        const checklist = await this.readRequirementChecklist();
        const unmet = checklist.filter((row) => !row.satisfied).map((row) => row.caption);

        console.log(
            `[Verify] Weak password "${password}" rejected - Expected: "error shown, field flagged, submit disabled" ` +
                `Actual: "helpers=[${actual}], fieldFlagged=${flagged}, submitEnabled=${submitEnabled}, unmet=[${unmet.join(', ')}]"`
        );

        if (submitEnabled) {
            throw new Error(
                `Reset Password is enabled for "${password}", which fails [${unmet.join(', ')}] - it should be rejected`
            );
        }
        // A rejection must be VISIBLE, not merely a dead button: either inline
        // helper text or an unmet requirement row has to say why.
        if (!helpers.length && !unmet.length) {
            throw new Error(
                `"${password}" was refused but the screen gives no reason - no helper text and no unmet requirement row`
            );
        }
        // When the caller says WHICH rule this password is supposed to fail, hold
        // it to that. Without this the check would pass on any rejection at all,
        // so a password that fails for a different reason than intended (a typo in
        // the table, or a rule the app applies differently) would still look
        // correct - and the scenario's claim that each row is attributable to one
        // rule would be untested.
        if (expectedUnmetRule) {
            const matched = unmet.some((caption) => caption.toLowerCase() === expectedUnmetRule.toLowerCase());
            console.log(
                `[Verify] Weak password "${password}" fails the intended rule - Expected: "${expectedUnmetRule}" ` +
                    `Actual unmet: "[${unmet.join(', ')}]"`
            );
            if (!matched) {
                throw new Error(
                    `"${password}" was rejected, but not for "${expectedUnmetRule}" - the app reports these rules ` +
                        `unmet: [${unmet.join(', ')}]`
                );
            }
        }
    }

    /**
     * Fills both fields, submits, and confirms /reset-success.
     *
     * Delegates the mechanics to the proven provisioning path rather than
     * re-implementing them: SetPasswordPage.setPassword() already handles the
     * "Session Ended" dialog the app raises over this screen (whose backdrop
     * otherwise swallows the Reset Password click) and reports a rejected
     * password with the screen's own validation text.
     */
    async setPasswordAndExpectSuccess(password: string): Promise<void> {
        // WAITS FOR THE FORM ITSELF rather than trusting a caller to have
        // asserted it first. Every scenario that submits a reset used to be
        // preceded by a "Then the Create a New Password screen is shown"
        // checkpoint, which incidentally waited up to 30s for the form; that
        // assertion is now a scenario of its own, so the wait has to live here.
        // Without it the shortfall would surface as SetPasswordPage's 20s field
        // wait timing out on `input[name="password"]` - a failure that names a
        // password box when the real answer is that the screen had not painted.
        if (!(await this.isOnResetForm(30000))) {
            const text = (await this.page.locator('body').innerText().catch(() => '')) || '';
            throw new Error(
                `The Create a New Password form did not render at "${this.page.url()}", so there is nothing to ` +
                    `submit a new password into. The page reads: "${text.slice(0, 200).replace(/\n/g, ' ')}"`
            );
        }
        await new SetPasswordPage(this.page).setPassword(password);
    }

    async isOnResetSuccessScreen(): Promise<boolean> {
        if (ResetPasswordPage.SUCCESS_PATH.test(this.page.url())) return true;
        const text = (await this.page.locator('body').innerText().catch(() => '')) || '';
        return /password has been successfully reset|reset successful/i.test(text);
    }

    /**
     * Asserts the reset-complete confirmation.
     *
     * Worth remembering, and the reason this is not a login assertion: reaching
     * `/reset-success` does NOT authenticate the user. The screen offers a "Go to
     * Login" button and the caller has to log in again with the password it just
     * set - treating the reset as a login is what made an earlier recon pass
     * report a vacuous "not authenticated".
     */
    async verifyResetSuccessConfirmation(): Promise<void> {
        const onSuccess = await this.isOnResetSuccessScreen();
        const text = (await this.page.locator('body').innerText().catch(() => '')) || '';
        console.log(
            `[Verify] Password reset confirmation - Expected: "/reset-success confirmation screen" ` +
                `Actual: "url=${this.page.url()}, body starts=\\"${text.slice(0, 120).replace(/\n/g, ' ')}\\""`
        );
        if (!onSuccess) {
            throw new Error(
                `Expected the password-reset success confirmation but the app is at "${this.page.url()}" ` +
                    `reading: "${text.slice(0, 200).replace(/\n/g, ' ')}"`
            );
        }
    }

    // ===========================================================================
    // Network capture
    // ===========================================================================

    /**
     * Records what the server answered a matching POST with, for the duration of
     * one action.
     *
     * Two rules from this repo's own hard-won experience are baked in, and both
     * matter:
     *
     *  - the STATUS is read synchronously inside the handler and the body is
     *    treated as a bounded enrichment. Measured elsewhere in this suite: inside
     *    a running test `response.text()` did not settle in time, so a handler that
     *    only recorded a refusal AFTER parsing the body recorded nothing at all and
     *    the caller reported no refusal had happened;
     *  - only the FIRST matching response is kept, so an in-app retry cannot
     *    overwrite the answer that actually decided the outcome.
     */
    private captureResponse(urlPattern: RegExp): {
        stop: () => void;
        result: () => Promise<{ status: number; message: string | null } | null>;
    } {
        let captured: { status: number; body: Promise<string> } | null = null;

        const handler = (response: { url: () => string; status: () => number; text: () => Promise<string>; request: () => { method: () => string } }) => {
            if (captured !== null) return;
            if (response.request().method() !== 'POST') return;
            if (!urlPattern.test(response.url())) return;
            captured = {
                status: response.status(),
                // Started here, awaited later, and never allowed to reject - a
                // body that never settles must not take the assertion with it.
                body: response.text().catch(() => ''),
            };
        };

        this.page.on('response', handler as never);

        return {
            stop: () => this.page.off('response', handler as never),
            result: async () => {
                if (captured === null) return null;
                const raw = await Promise.race([
                    (captured as { body: Promise<string> }).body,
                    new Promise<string>((resolve) => setTimeout(() => resolve(''), 3000)),
                ]);
                let message: string | null = null;
                try {
                    const parsed = JSON.parse(raw) as { message?: string | string[] };
                    message = Array.isArray(parsed.message) ? parsed.message.join('; ') : parsed.message ?? null;
                } catch {
                    message = raw ? raw.slice(0, 300) : null;
                }
                return { status: (captured as { status: number }).status, message };
            },
        };
    }

    /**
     * Submits a reset request and returns the server's own answer alongside it.
     *
     * Needed by the attempt-cap scenario because the SCREEN cannot be asked what
     * happened: on a refusal the app toasts the server's message and flips the
     * resend control to a soft "Max attempts reached. Try again in MM:SS", which
     * reads like a wait rather than the permanent suspension it is. The endpoint's
     * own reply is the only honest signal.
     */
    async requestResetCapturingResponse(
        email: string
    ): Promise<{ reachedCheckEmail: boolean; status: number | null; serverMessage: string | null }> {
        const capture = this.captureResponse(/\/auth\/forgot-password/i);
        try {
            const reachedCheckEmail = await this.requestReset(email);
            // The refusal can land marginally after the navigation race resolves.
            await this.page.waitForTimeout(1500);
            const answer = await capture.result();
            return {
                reachedCheckEmail,
                status: answer?.status ?? null,
                serverMessage: answer?.message ?? null,
            };
        } finally {
            capture.stop();
        }
    }

    /** The resend click's twin of requestResetCapturingResponse(). */
    async clickResendCapturingResponse(): Promise<{ status: number | null; serverMessage: string | null }> {
        const capture = this.captureResponse(/\/auth\/forgot-password/i);
        try {
            await this.clickResend();
            await this.page.waitForTimeout(3000);
            const answer = await capture.result();
            return { status: answer?.status ?? null, serverMessage: answer?.message ?? null };
        } finally {
            capture.stop();
        }
    }

    /**
     * Attempts a login and reports which of its three real outcomes happened,
     * with the server's message when it was refused.
     *
     * Exists because `LoginPage.loginAsUser()` deliberately THROWS on a refusal
     * and answers `'password-reset-required' | 'authenticated'` otherwise - which
     * is right for its callers (they want a session) and wrong for scenarios whose
     * whole point is that a credential must NOT work. Confirmed live and the
     * reason this reads the network rather than the DOM: a rejected login renders
     * NO error anywhere in this app's UI - `POST /api/auth/login` answers
     * `400 {"message":"Login failed, Invalid Credentials"}` and the form simply
     * sits there still filled in.
     *
     * Clears cookies first so a restored role session cannot make a bad
     * credential look accepted.
     */
    async attemptLogin(
        email: string,
        password: string
    ): Promise<{ outcome: 'authenticated' | 'password-reset-required' | 'refused' | 'unknown'; status: number | null; serverMessage: string | null; url: string }> {
        await this.page.context().clearCookies().catch(() => undefined);
        await this.page.goto(`${process.env.BASE_URL}/login`, { waitUntil: 'domcontentloaded' });

        const emailField = this.page.locator('input[name="email"]').first();
        await emailField.waitFor({ state: 'visible', timeout: 45000 });
        await emailField.fill(email);
        await this.page.locator('input[name="password"]').first().fill(password);

        const capture = this.captureResponse(/\/auth\/login/i);
        try {
            // `button[type="submit"]` specifically: the login form's FIRST button
            // in DOM order is the unlabelled password-visibility icon button, so a
            // looser selector silently toggles the field instead of submitting.
            const submit = this.page.locator('button[type="submit"]').first();
            await submit.waitFor({ state: 'visible', timeout: 30000 });
            await this.dismissSessionEndedDialogIfPresent();
            await submit.click({ timeout: 20000 });

            // Race the real outcomes rather than sleeping a fixed time.
            await Promise.race([
                this.page.locator('input[aria-label*="Digit" i]').first().waitFor({ state: 'visible', timeout: 25000 }),
                this.page.locator('a[href="/patients"]').first().waitFor({ state: 'visible', timeout: 25000 }),
                this.page.waitForURL(ResetPasswordPage.RESET_PATH, { timeout: 25000 }),
                this.page.waitForTimeout(12000),
            ]).catch(() => undefined);

            const answer = await capture.result();
            const url = this.page.url();
            const status = answer?.status ?? null;
            const serverMessage = answer?.message ?? null;

            if (status !== null && status >= 400) {
                return { outcome: 'refused', status, serverMessage, url };
            }
            if (ResetPasswordPage.RESET_PATH.test(url)) {
                return { outcome: 'password-reset-required', status, serverMessage, url };
            }
            const authenticated = await this.page
                .locator('a[href="/patients"]')
                .first()
                .isVisible()
                .catch(() => false);
            if (authenticated) return { outcome: 'authenticated', status, serverMessage, url };

            // An MFA challenge means the credential was ACCEPTED, which for these
            // scenarios is the outcome that matters.
            const challenged = await this.page
                .locator('input[aria-label*="Digit" i]')
                .first()
                .isVisible()
                .catch(() => false);
            if (challenged) return { outcome: 'authenticated', status, serverMessage, url };

            return { outcome: 'unknown', status, serverMessage, url };
        } finally {
            capture.stop();
        }
    }

    /**
     * Asserts a credential is refused.
     *
     * The expected message is the SERVER's, not the screen's, because the screen
     * shows nothing. Confirmed live: "Login failed, Invalid Credentials".
     */
    async verifyLoginRefused(
        attempt: { outcome: string; status: number | null; serverMessage: string | null; url: string },
        acceptableMessages: string | string[] = 'Invalid Credentials'
    ): Promise<void> {
        // A LIST, not one string, because WHICH refusal the app gives depends on
        // the account's STATE rather than on the credential - measured 2026-09-01
        // and it is the finding that made this parameter necessary:
        //
        //   an ACTIVE account with a wrong password -> "Login failed, Invalid Credentials"
        //   a PENDING account with ANY password     -> "Your account is in pending state,
        //                                              please use the link provided in your
        //                                              email to reset your password"
        //   a SUSPENDED account                     -> "Your account is suspended, ..."
        //
        // The pending case short-circuits BEFORE the credential is evaluated, so a
        // right and a wrong OTP are refused identically. A caller that pinned
        // "Invalid Credentials" on a pending account therefore failed against an
        // app doing the right thing - which is exactly what happened.
        const expected = Array.isArray(acceptableMessages) ? acceptableMessages : [acceptableMessages];
        const messageMatches =
            attempt.serverMessage !== null &&
            expected.some((fragment) => attempt.serverMessage!.toLowerCase().includes(fragment.toLowerCase()));
        console.log(
            `[Verify] Login refused - Expected: "refused with one of [${expected.join(' | ')}]" ` +
                `Actual: "outcome=${attempt.outcome}, status=${attempt.status}, ` +
                `serverMessage=${JSON.stringify(attempt.serverMessage)}, url=${attempt.url}"`
        );
        if (attempt.outcome !== 'refused') {
            throw new Error(
                `Expected the login to be refused but it came back "${attempt.outcome}" ` +
                    `(status=${attempt.status}, url="${attempt.url}"). ` +
                    `NB this app shows no on-screen error for a refused login, so the API answer above is the signal.`
            );
        }
        if (!messageMatches) {
            throw new Error(
                `The login was refused but the server said ${JSON.stringify(attempt.serverMessage)}, ` +
                    `which matches none of [${expected.join(' | ')}]`
            );
        }
    }

    async verifyLoginAccepted(attempt: { outcome: string; status: number | null; serverMessage: string | null; url: string }): Promise<void> {
        console.log(
            `[Verify] Login accepted - Expected: "authenticated" ` +
                `Actual: "outcome=${attempt.outcome}, status=${attempt.status}, url=${attempt.url}"`
        );
        if (attempt.outcome !== 'authenticated') {
            throw new Error(
                `Expected the new password to authenticate but the attempt came back "${attempt.outcome}" ` +
                    `(status=${attempt.status}, serverMessage=${JSON.stringify(attempt.serverMessage)}, url="${attempt.url}")`
            );
        }
    }

}
