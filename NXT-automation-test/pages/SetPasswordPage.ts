import { Page, Locator } from '@playwright/test';

/**
 * SetPasswordPage — the forced "Create a New Password" screen a newly created
 * user is dropped onto, plus the success screen that follows it.
 *
 * Every selector and every string below is CONFIRMED LIVE against the real
 * first-login flow (captured end to end while provisioning the RBAC sweep's QA
 * user), because the flow turned out to be nothing like the "emailed
 * set-password link" it was originally planned as:
 *
 *   1. the activation mail carries a TEMPORARY PASSWORD inline, not a link
 *      (see utils/MFA_util.ts getInitialPasswordFromEmail);
 *   2. logging in with it does not reach the app — the app redirects to
 *      `/reset-password?key=<token>` and refuses to go further;
 *   3. submitting a new password lands on `/reset-success`, which does NOT
 *      auto-authenticate: it offers a "Go to Login" button and the caller has to
 *      log in again with the password it just set.
 *
 * Step 3 is the one worth remembering — treating the reset as a login is what
 * made the first recon run report a vacuous "not authenticated" result.
 */
export class SetPasswordPage {
    constructor(private readonly page: Page) {}

    /** The reset route, matched on path only — `key` is a per-invite token. */
    private static readonly RESET_PATH = /\/reset-password/i;
    private static readonly SUCCESS_PATH = /\/reset-success/i;

    private newPasswordField(): Locator {
        // name="password" with placeholder "Enter Password" — the SAME shape the
        // login form uses, so this is deliberately never matched page-wide by
        // placeholder alone; the caller only gets here on the reset route.
        return this.page.locator('input[name="password"]').first();
    }

    private confirmPasswordField(): Locator {
        return this.page.locator('input[name="confirmPassword"]').first();
    }

    private submitButton(): Locator {
        return this.page.locator('button[type="submit"]').first();
    }

    /** True when the app is sitting on the forced password-reset screen. */
    async isOnResetScreen(timeout = 15000): Promise<boolean> {
        if (SetPasswordPage.RESET_PATH.test(this.page.url())) return true;
        return await this.confirmPasswordField()
            .waitFor({ state: 'visible', timeout })
            .then(() => true)
            .catch(() => false);
    }

    async isOnSuccessScreen(): Promise<boolean> {
        if (SetPasswordPage.SUCCESS_PATH.test(this.page.url())) return true;
        const text = (await this.page.locator('body').innerText().catch(() => '')) || '';
        return /password has been successfully reset/i.test(text);
    }

    /**
     * The rule captions the screen lists. Read rather than hardcoded so a
     * password that fails validation can be reported against what the app
     * actually asked for.
     *
     * Confirmed live: "8 characters minimum", "One uppercase letter", "One
     * lowercase letter", "A number", "A special character".
     */
    async passwordRules(): Promise<string[]> {
        const text = (await this.page.locator('body').innerText().catch(() => '')) || '';
        return text
            .split('\n')
            .map((line) => line.trim())
            .filter((line) => /characters minimum|uppercase|lowercase|a number|special character/i.test(line));
    }

    async enterNewPassword(password: string): Promise<void> {
        const field = this.newPasswordField();
        await field.waitFor({ state: 'visible', timeout: 20000 });
        await field.fill(password);
    }

    async confirmPassword(password: string): Promise<void> {
        const field = this.confirmPasswordField();
        await field.waitFor({ state: 'visible', timeout: 20000 });
        await field.fill(password);
    }

    async submit(): Promise<void> {
        const button = this.submitButton();
        await button.waitFor({ state: 'visible', timeout: 20000 });
        await button.click();
    }

    /** Inline validation messages, if the submitted password was rejected. */
    async validationMessages(): Promise<string[]> {
        return await this.page.evaluate(() =>
            Array.from(document.querySelectorAll('.MuiFormHelperText-root, .Mui-error, .error-text'))
                .map((node) => (node.textContent || '').trim())
                .filter(Boolean)
        );
    }

    /**
     * Fills both fields, submits, and confirms the success screen appeared.
     *
     * Does NOT click "Go to Login" or attempt to authenticate: the reset does not
     * establish a session, so the caller must log in separately with `password`.
     * Throws with the screen's own validation text rather than a bare timeout,
     * since a rejected password is the likely failure and its reason is on screen.
     */
    /**
     * Closes the "Session Ended" dialog if the app left one over this screen.
     *
     * It is a normal MuiDialog, so its backdrop swallows the "Reset Password"
     * click and the failure names only that button - measured live 2026-08-31
     * during throwaway-account provisioning, where the reset arrives straight
     * after the context's cookies are cleared and the app reacts to the vanished
     * session by raising exactly this dialog. Same trap, same wording and same
     * fix as MfaPage.dismissSessionEndedDialogIfPresent().
     */
    private async dismissSessionEndedDialogIfPresent(): Promise<void> {
        const dialog = this.page.locator('[role="dialog"]').filter({ hasText: /session (ended|expired)/i }).first();
        if (!(await dialog.isVisible().catch(() => false))) return;
        await dialog
            .getByRole('button', { name: /^\s*close\s*$/i })
            .first()
            .click({ timeout: 5000 })
            .catch(() => undefined);
        // Gone, not merely clicked: the interception outlives a click that missed.
        await dialog.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => undefined);
    }

    async setPassword(password: string): Promise<void> {
        await this.enterNewPassword(password);
        await this.confirmPassword(password);
        await this.dismissSessionEndedDialogIfPresent();
        await this.submit();
        await this.page.waitForTimeout(4000);
        if (await this.isOnSuccessScreen()) return;
        const messages = await this.validationMessages();
        const rules = await this.passwordRules();
        throw new Error(
            `Password reset did not reach the success screen (still at "${this.page.url()}"). ` +
                `Validation: [${messages.join(' | ')}]. The screen requires: [${rules.join(' | ')}]`
        );
    }
}
