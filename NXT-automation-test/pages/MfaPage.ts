import { Page, Locator, Response } from '@playwright/test';
import * as fs from 'fs';
import * as dotenv from 'dotenv';
import { generateTotp, extractTotpSecret, totpCounter, TOTP_STEP_SECONDS } from '../utils/totp';
import type { MfaAccount } from '../utils/mfaAccounts';

dotenv.config();

export type MfaMethod = 'Authenticator App' | 'Email Verification';

/** What one verification submission did. Drives the rate-limit scenarios. */
export type SubmitOutcome = 'rate-limited' | 'rejected' | 'accepted' | 'unknown';

/** Which code a flow should present when the app asks to verify identity. */
export type CodeProvider = (method: MfaMethod) => Promise<string>;

/** One row of the Settings > Trusted Devices list. `location` is '' when the app renders none - it is conditional. */
export interface TrustedDeviceRow {
  label: string;
  lastActive: string;
  location: string;
  isCurrent: boolean;
  hasDeleteControl: boolean;
}

/**
 * Everything one MFA scenario needs to carry between its own steps.
 *
 * Lives on the shared `patientContext` fixture (see fixtures/PatientFixture.ts)
 * rather than in module-level state, because several values here — the TOTP
 * secret above all — are account-scoped secrets that must never leak from one
 * scenario into another running concurrently in the same worker.
 */
export interface MfaScenarioState {
  /** The account this scenario drives. Set by the Before hook in steps/MFA.ts. */
  account: MfaAccount;
  /** The method the scenario has established, so a later "enter a valid code" step knows which kind to present. */
  method?: MfaMethod;
  /** Base32 secret captured from this scenario's own activation, preferred over the persisted one. */
  totpSecret?: string;
  /** Guards against submitting the same TOTP twice inside one 30s step, which the server rejects as a replay. */
  lastTotpCounter?: Record<string, number>;
  /** Codes read off the Recovery Codes modal while it was open. */
  recoveryCodes?: string[];
  /**
   * The issued set as it stood immediately BEFORE a regeneration.
   *
   * In memory only, and snapshotted by the step that clicks "Regenerate Backup
   * Codes": capturing the new set overwrites both `recoveryCodes` and the on-disk
   * store, so this is the only copy left to compare the replacement against.
   */
  previousRecoveryCodes?: string[];
  /** The single-use backup code a step just spent, kept for the failure message. */
  usedBackupCode?: string;
  /** A code from BEFORE a regeneration, which the app must now reject. */
  oldRecoveryCode?: string;
  /** When an emailed code was last requested per address — the freshness cutoff for the IMAP read. */
  emailTriggeredAt?: Record<string, number>;
  /** Contents + name of the downloaded recovery-codes file. */
  downloadedRecoveryFile?: { filename: string; content: string };
  /** The method being switched AWAY from, which is the one whose code satisfies the switch gate. */
  switchFromMethod?: MfaMethod;
  /** Banked rate-limit observations, so the block/allow assertions read what the loop actually saw. */
  rateLimit?: {
    requested: number;
    processed: number;
    blockedEarly: boolean;
    outcomes: SubmitOutcome[];
    message?: string;
    lastOutcome?: SubmitOutcome;
  };
}

function escapeRe(value: string): string {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Folds copy down to something a substring check can survive.
 *
 * Confirmed against this app in the reference suite: the Recovery Codes copy is
 * rendered across ADJACENT elements, so innerText concatenates sentences with no
 * space between them ("...codes.Each code..."), and apostrophes are curly
 * ("won't", not "won't"). A literal comparison against the feature file's text
 * therefore fails on correct copy. Stripping all whitespace and folding smart
 * quotes removes both differences without weakening the check — every word still
 * has to be present, in order.
 */
export function squashText(value: string | null | undefined): string {
  return String(value || '')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, '')
    .toLowerCase();
}

/** A recovery code as this app issues them: two short alphanumeric groups, e.g. "wu95-2577". */
const RECOVERY_CODE_PATTERN = /\b[a-z0-9]{3,6}-[a-z0-9]{3,6}\b/gi;

const RATE_LIMIT_PATTERN = /too many requests|rate limit|try again in/i;
const INVALID_CODE_PATTERN = /invalid code|incorrect code|code is invalid|wrong code|code (has )?expired|does not match|invalid backup|invalid recovery/i;

/**
 * How this app spells it: **"Multifactor"**, one word, no hyphen.
 *
 * CONFIRMED live — "Switch Multifactor Authentication method",
 * "Turn off Multifactor Authentication?", "Set-up Multifactor Authentication".
 * It cost a full live run to find, because a hyphenated `/switch multi-factor
 * authentication method/i` matched NOTHING while the modal was plainly on screen:
 * `openSwitchMethodModal()` clicked the real "Switch MFA" button, the real modal
 * opened, and the check then reported "no Switch MFA control appeared" — blaming a
 * control that had worked. Five of the eleven disable/switch scenarios failed on
 * this one missing hyphen.
 *
 * Kept as a fragment interpolated into every app-facing pattern (rather than
 * fixed inline once) so a build that reworded it to the hyphenated form still
 * matches, and so no future pattern reintroduces the same near-miss. NB the
 * `multi-factor` spellings in steps/MFA.ts are matched against the FEATURE FILE's
 * own wording, not the app's, and are correct as written.
 */
const MULTIFACTOR = 'multi[-\\s]?factor';

/**
 * MfaPage — the whole Multi-Factor Authentication feature area in one class:
 *
 *   - the login screen and the standalone MFA challenge that follows it;
 *   - Settings' MFA panel (method radios, Enable/Switch/Disable, "Enabled" chip);
 *   - the Authenticator App setup modal (QR + manual entry + code handshake);
 *   - the Email Verification code modal, with its Resend countdown;
 *   - the Recovery Codes modal (grid, Download, Copy, Continue, Regenerate);
 *   - the disable / switch-method confirmation dialogs and their identity gates;
 *   - the untrusted-device banner and "Mark As Trusted";
 *   - the verify endpoint's rate limiting.
 *
 * One class for all of it, per this repo's "one class per FEATURE AREA" rule —
 * mirroring how ClinicPage covers list + detail + wizard. The `// ===` banners
 * below separate the sections.
 *
 * ## Selector confidence — read this before "fixing" a failing MFA step
 *
 * This module was written from a reference Cucumber/JS suite that drove the SAME
 * NXTSTIM app, so the FLOWS below are confirmed live (the disable path really
 * does have a confirmation step before its code prompt; "Proceed" on the switch
 * modal really does open a second identity gate; the visible-timer/aria-label
 * quirks called out in comments were measured there). The SELECTORS are not: per
 * this repo's porting rule, verification against a different codebase's DOM
 * snapshot does not carry over, so anything not independently confirmed here is
 * marked `NOTE: best-guess`.
 *
 * Confirmed live IN THIS REPO and reused deliberately: the six MFA digit boxes
 * (`input[aria-label*="Digit"]`), the login form's `input[name="email"]` /
 * `input[name="password"]` / `button[type="submit"]`, the authenticated-shell
 * signal `a[href="/patients"]`, and the post-login trust prompt's
 * `button:has-text("No, Don")` — all four already load-bearing in
 * pages/LoginPage.ts.
 *
 * Where a control's markup could not be predicted (the profile icon, the method
 * rows, the modals' own containers) the locator is expressed as an ORDERED LIST
 * of candidates resolved at call time by firstVisible()/clickFirstVisible(),
 * which throws naming every candidate it tried. That is deliberate: it makes a
 * selector miss report "none of these five matched" instead of a bare 30s
 * timeout, so hardening this file is a matter of reading one error message.
 */
export class MfaPage {
  constructor(private readonly page: Page) {}

  // ===========================================================================
  // Generic resolution helpers
  // ===========================================================================

  /**
   * First candidate that is actually visible, polled so a late-painting portal
   * is not mistaken for an absent one.
   *
   * Candidates are tried in confidence order on every pass rather than budgeting
   * each one separately — waiting 5s on a hopeful first guess before trying a
   * good second one would spend the whole action timeout on the wrong element.
   */
  private async firstVisible(candidates: Locator[], timeoutMs = 5000): Promise<Locator | null> {
    const deadline = Date.now() + timeoutMs;
    do {
      for (const candidate of candidates) {
        if (await candidate.isVisible().catch(() => false)) return candidate;
      }
      await this.page.waitForTimeout(250);
    } while (Date.now() < deadline);
    return null;
  }

  private async clickFirstVisible(label: string, candidates: Locator[], timeoutMs = 8000): Promise<void> {
    const target = await this.firstVisible(candidates, timeoutMs);
    if (!target) {
      throw new Error(
        `Could not find the ${label} control. None of the ${candidates.length} candidate selectors became visible ` +
          `within ${timeoutMs}ms on "${this.page.url()}". Update MfaPage's candidates for ${label} ` +
          `(they are marked best-guess) — see the class comment.`
      );
    }
    // force:true is NOT used here: an MFA dialog that reports itself visible but
    // cannot be clicked is exactly the "a stale overlay is on top" case that
    // should fail loudly rather than be punched through.
    await target.click({ timeout: timeoutMs });
  }

  /** Visible text of the whole page — the fallback read for copy assertions that have no stable container. */
  private async bodyText(): Promise<string> {
    return await this.page.locator('body').innerText().catch(() => '');
  }

  // ===========================================================================
  // Login + session
  // ===========================================================================

  async goToLoginPage(): Promise<void> {
    // Same entry point pages/LoginPage.ts uses: the app redirects an
    // unauthenticated visit to its login screen, so the route itself is never
    // hardcoded here.
    await this.page.goto(process.env.BASE_URL || '/', { waitUntil: 'domcontentloaded' });
  }

  /**
   * Navigates to the app root for an ALREADY-AUTHENTICATED context.
   *
   * Same URL as goToLoginPage() and deliberately a separate method, because the
   * two mean opposite things: that one expects the app to bounce it to /login,
   * this one expects the session to land it on the dashboard. Used after the
   * forced-setup wall has been satisfied, where the app leaves the Recovery
   * Codes modal on screen rather than routing off /mfa-setup-required itself.
   */
  async goToDashboard(): Promise<void> {
    await this.page.goto(process.env.BASE_URL || '/', { waitUntil: 'domcontentloaded' });
  }

  private emailInput(): Locator {
    return this.page.locator('input[name="email"]').first();
  }

  private passwordInput(): Locator {
    return this.page.locator('input[name="password"]').first();
  }

  private submitButton(): Locator {
    return this.page.locator('button[type="submit"]').first();
  }

  /**
   * Bounded wait, not an instant read.
   *
   * goToLoginPage() resolves on `domcontentloaded`, and this SPA paints its
   * login form after that, so a plain isVisible() here races the render and
   * usually - but not always - wins. Measured live 2026-08-29: querying
   * `input[name="email"]` immediately after that navigation reported "element
   * not found", and the identical query moments later found it. The lost race
   * surfaced as "Expected the primary login page to be displayed", which reads
   * as a routing/redirect bug rather than the timing one it is.
   */
  async isOnLoginPage(timeoutMs = 15000): Promise<boolean> {
    const email = this.emailInput();
    // `() => undefined` rather than this file's usual `() => {}`: behaviourally
    // identical, but no-empty-function flags the empty form and this file
    // already carries 20 of those.
    await email.waitFor({ state: 'visible', timeout: timeoutMs }).catch(() => undefined);
    return await email.isVisible().catch(() => false);
  }

  /** The URL, for failure messages that need to say where the flow actually stalled. */
  currentUrl(): string {
    return this.page.url();
  }

  /**
   * Closes the "Session Ended" modal if the app left one over the login page.
   *
   * confirmed live: heading "Session Ended", body "Your session has expired.
   * Please log in again.", single "Close" button. It is a normal MuiDialog, so
   * it keeps its backdrop and intercepts every click on the form underneath —
   * the Log In button then burns its whole timeout reporting only that a
   * `MuiDialog-container ... subtree intercepts pointer events`, which reads as
   * a bad selector rather than an expired session.
   *
   * The keep-alive in MfaFixture is what should stop this appearing at all;
   * this is the recovery for when it appears anyway (a server-side session TTL
   * expiring is not something mouse movement can prevent), so that a scenario
   * re-authenticates instead of dying on an intercepted click.
   */
  async dismissSessionEndedDialogIfPresent(timeoutMs = 3000): Promise<boolean> {
    const dialog = this.page.locator('[role="dialog"]').filter({ hasText: /session (ended|expired)/i }).first();
    const present = await dialog.isVisible().catch(() => false);
    if (!present) {
      // `timeout: 0` means "no timeout" to Playwright, i.e. wait forever - so a
      // caller asking for an instant check must skip the wait entirely.
      if (timeoutMs <= 0) return false;
      await dialog.waitFor({ state: 'visible', timeout: timeoutMs }).catch(() => {});
      if (!(await dialog.isVisible().catch(() => false))) return false;
    }
    console.log('[MFA] Dismissing the "Session Ended" dialog left over the login page');
    await dialog.getByRole('button', { name: /^\s*close\s*$/i }).first().click({ timeout: 5000 }).catch(() => {});
    // Gone, not merely clicked: the interception outlives a click that missed.
    await dialog.waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
    return true;
  }

  async enterEmail(email: string): Promise<void> {
    await this.emailInput().fill(email);
  }

  async enterPassword(password: string): Promise<void> {
    await this.passwordInput().fill(password);
  }

  /**
   * Presses the login form's submit control.
   *
   * Waits for enabled before clicking for the reason documented in
   * LoginPage.clickLoginButton(): the button stays mounted and merely goes busy
   * during the request, so a plain click can burn its whole timeout waiting for
   * stability and then fail without ever having pressed anything.
   */
  async clickLogin(): Promise<void> {
    const button = this.submitButton();
    await button.waitFor({ state: 'visible', timeout: 30000 });
    // The "Session Ended" dialog's backdrop sits over this button, and NOT every
    // login path runs submitCredentials() - mfa-login.feature drives the form
    // step by step (enterEmail / enterPassword / clickLogin), so it never
    // reached that method's dismissal. Measured live 2026-08-29: the click
    // retried for its full 20s reporting only
    // "MuiDialog-container ... subtree intercepts pointer events" while the
    // dialog sat there reading "Session Ended / Your session has expired".
    // Instant check, no wait: if the dialog is up it is already painted by the
    // time the submit button is visible, and a fixed wait per login is dead
    // time this serial suite pays on every scenario.
    await this.dismissSessionEndedDialogIfPresent(0);
    await button.click({ timeout: 20000 });
  }

  /**
   * Fills credentials and submits, then waits for whichever of the three
   * post-submit states the app settles on.
   *
   * Deliberately does NOT reuse auth/sessionStore.ts: an MFA scenario has to
   * exercise the real challenge, and a restored session is precisely what skips
   * it. It also must not WRITE a session — these scenarios leave the account's
   * MFA configuration different from how they found it, and a cached session
   * would hand that half-changed state to a later run.
   */
  async submitCredentials(account: MfaAccount): Promise<void> {
    await this.page.context().clearCookies().catch(() => {});
    await this.goToLoginPage();
    try {
      await this.emailInput().waitFor({ state: 'visible', timeout: 45000 });
    } catch {
      if (await this.isLoggedIn(5000)) return; // already authenticated in this context
      throw new Error(
        `Login form did not appear for "${account.email}" within 45s at "${this.page.url()}" — ` +
          `the app may be slow, or a stale redirect left the page mid-flight.`
      );
    }
    // Before typing, not after: this dialog's backdrop swallows the click on the
    // submit button, and the resulting error names only the button.
    await this.dismissSessionEndedDialogIfPresent(0);
    await this.enterEmail(account.email);
    await this.enterPassword(account.password);

    // Listen to the login call itself, because the app renders NOTHING when it
    // refuses one. Measured live: POST /api/auth/login answering
    // 400 {"message":"Login failed, Invalid Credentials"} leaves the form
    // filled in with no toast, no inline error and no [role="alert"] anywhere
    // on the page. Without this the flow just sat on /login until
    // waitForDashboard's 45s elapsed and then blamed "the MFA challenge",
    // quoting the app as saying "no error message on screen" - which sends the
    // next reader hunting for a selector bug when the real cause was a stale
    // password in .env. getErrorText() cannot cover it either: it matches only
    // the invalid-code and rate-limit phrasings.
    const rejection = this.captureLoginRejection();
    await this.clickLogin();

    // Race the real outcomes instead of sleeping: MFA challenge, the
    // authenticated shell, a forced password reset, or an outright refusal.
    // Resolves as soon as one appears, so the common case is not slowed by the timeout.
    await Promise.race([
      this.digitBoxes().first().waitFor({ state: 'visible', timeout: 30000 }),
      this.page.locator('a[href="/patients"]').first().waitFor({ state: 'visible', timeout: 30000 }),
      this.page.waitForURL(/\/reset-password/i, { timeout: 30000 }),
      rejection.settled,
    ]).catch(() => {});

    const refused = await rejection.describe();
    if (refused) {
      throw new Error(
        `Login for "${account.email}" was REFUSED by the API: ${refused}. The app displays no error text for ` +
          `this, so the page simply stays on the login form. Check the account's credentials in .env ` +
          `(MFA_EMAIL/MFA_PASSWORD, or RATE_LIMIT_EMAIL/RATE_LIMIT_PASSWORD for an @RateLimit scenario) ` +
          `against the password the account actually has now.`
      );
    }

    if (/\/reset-password/i.test(this.page.url())) {
      throw new Error(
        `Login as "${account.email}" was redirected to a forced password reset (${this.page.url()}). ` +
          `Set a durable password for the MFA test account and update MFA_USER_PASSWORD in .env — ` +
          `an activation OTP expires 2 days after the account is created.`
      );
    }
  }

  /**
   * Starts watching for a REFUSED login POST so submitCredentials() can quote
   * the server's own reason instead of the blank page the app leaves behind.
   *
   * Returns the listener's promise - which settles only on a refusal, so it can
   * shorten the outcome race rather than waiting out the full 30s - plus a
   * describe() that detaches the listener and renders the message. Detaching is
   * not optional: these scenarios log in many times per run against one page
   * object, and a listener per login would accumulate on the same page.
   */
  private captureLoginRejection(): { settled: Promise<void>; describe: () => Promise<string | null> } {
    let refusal: { status: number; body: Promise<string> } | null = null;
    // Replaced synchronously by the Promise executor below; the initial value
    // only exists to keep the binding definitely-assigned.
    let markSettled: () => void = () => undefined;
    const settled = new Promise<void>((resolve) => {
      markSettled = resolve;
    });

    const handler = (response: Response): void => {
      // First refusal only: a later retry inside the app would otherwise
      // overwrite the reason that actually stopped this attempt.
      if (refusal !== null) return;
      if (response.request().method() !== 'POST') return;
      if (!/[/]auth[/]login/i.test(response.url())) return;
      if (response.status() < 400) return;
      // Record the status SYNCHRONOUSLY and release the race right here.
      // Reading the body is a separate CDP round trip, and it was measured NOT
      // to settle inside a running test (it settles fine in a bare script), so
      // an earlier version that only recorded the refusal once the body had
      // been parsed lost every refusal: the race fell through to its 30s
      // timeout with nothing recorded, and the caller reported the old blank
      // "no error message on screen" as though the listener had never fired.
      refusal = { status: response.status(), body: response.text().catch(() => '') };
      markSettled();
    };

    this.page.on('response', handler);
    return {
      settled,
      describe: async () => {
        this.page.off('response', handler);
        if (refusal === null) return null;
        // Bounded: the status alone is enough to fail on, the body only
        // sharpens the message, so it must never hold the failure up.
        const body = await Promise.race([
          refusal.body,
          new Promise<string>((resolve) => setTimeout(() => resolve(''), 3000)),
        ]);
        let detail = '';
        try {
          detail = String((JSON.parse(body) as { message?: unknown })?.message ?? '');
        } catch {
          // Not JSON - keep a bounded slice of whatever it was rather than
          // discarding the only evidence there is.
          detail = body.trim().slice(0, 200);
        }
        return `HTTP ${refusal.status} - ${detail || 'no message in the response body'}`;
      },
    };
  }

  /** True once the authenticated app shell is on screen. `a[href="/patients"]` is confirmed live in this repo. */
  async isLoggedIn(timeoutMs = 15000): Promise<boolean> {
    const shell = this.page.locator('a[href="/patients"]').first();
    await shell.waitFor({ state: 'visible', timeout: timeoutMs }).catch(() => {});
    return await shell.isVisible().catch(() => false);
  }

  /**
   * "Are we already in?" answered NOW, with no wait.
   *
   * isLoggedIn() waits out its whole timeout whenever the shell is absent,
   * which is the common case at these call sites - a scenario that has just
   * logged out, or one starting on about:blank. That is 3-5s of dead time per
   * call, paid on every scenario of a suite that runs one at a time.
   *
   * Only safe where no navigation is in flight, so it is deliberately NOT used
   * by waitForDashboard(): there the URL legitimately still reads /mfa-verify
   * for a moment after the code is accepted, and answering "false" instantly
   * would turn a successful login into a failure.
   */
  async isLoggedInNow(): Promise<boolean> {
    const UNAUTHENTICATED = ['/login', '/mfa-verify', '/reset-password', '/reset-success', '/forgot-password'];
    const path = new URL(this.page.url(), 'http://placeholder').pathname.toLowerCase();
    if (UNAUTHENTICATED.some((route) => path.startsWith(route))) return false;
    return await this.page.locator('a[href="/patients"]').first().isVisible().catch(() => false);
  }

  async waitForDashboard(timeoutMs = 45000): Promise<boolean> {
    return await this.isLoggedIn(timeoutMs);
  }

  /**
   * Dismisses the post-login "Do you want to trust this device?" prompt by
   * declining it.
   *
   * Declining, not accepting: trusting the device would let the NEXT login skip
   * the MFA challenge entirely, which is the one thing several of these scenarios
   * exist to observe. `button:has-text("No, Don")` is confirmed live (it is what
   * LoginPage already uses) and is matched on the prefix because the caption
   * carries a typographic apostrophe.
   */
  async dismissTrustDevicePromptIfPresent(timeoutMs = 5000): Promise<boolean> {
    const decline = this.page.locator('button:has-text("No, Don")').first();
    const found = await decline.isVisible().catch(() => false);
    if (!found) {
      // Give a late-painting modal one short chance before concluding it is absent.
      await decline.waitFor({ state: 'visible', timeout: timeoutMs }).catch(() => {});
    }
    if (!(await decline.isVisible().catch(() => false))) return false;
    await decline.click({ timeout: timeoutMs }).catch(() => {});
    await this.page.waitForTimeout(500);
    return true;
  }

  /**
   * Dismisses the "Set-up Multifactor Authentication" nag with "Remind Me Later".
   *
   * CONFIRMED live, and load-bearing rather than defensive: whenever the account
   * has NO method enabled, the app greets the authenticated shell with a modal
   * dialog — "Multifactor authentication is required for your account… You have 3
   * days remaining to set up MFA." over Remind Me Later | Set Up MFA Now — and its
   * MuiDialog container COVERS THE HEADER. Every scenario that follows one which
   * left MFA off therefore could not reach the profile icon: the click retried for
   * its full 15s against an intercepting overlay and the failure named the profile
   * selector, which had nothing wrong with it.
   *
   * "Remind Me Later" on purpose: "Set Up MFA Now" would open the setup flow and
   * leave the scenario somewhere its own Given never asked for.
   */
  async dismissMfaSetupReminderIfPresent(timeoutMs = 3000): Promise<boolean> {
    const remindLater = this.page.getByRole('button', { name: /^\s*remind me later\s*$/i }).first();
    if (!(await remindLater.isVisible().catch(() => false))) {
      await remindLater.waitFor({ state: 'visible', timeout: timeoutMs }).catch(() => {});
    }
    if (!(await remindLater.isVisible().catch(() => false))) return false;
    console.log('[MFA] Dismissing the "Set-up Multifactor Authentication" reminder covering the app header');
    await remindLater.click({ timeout: timeoutMs }).catch(() => {});
    // Wait for the backdrop to go, not just the button: MUI keeps the container
    // mounted through its 225ms fade and it still intercepts clicks while there.
    await this.page.locator('.MuiBackdrop-root').first().waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
    return true;
  }

  private profileButtonCandidates(): Locator[] {
    // confirmed live: the header is `header.app-header` and the profile cluster is
    // `div.settings-container` inside its toolbar. Two measured surprises explain
    // why the earlier name/role-based guesses all found nothing:
    //   1. there is no MuiAvatar and no aria-label in the cluster at all — the
    //      picture is a plain `img[alt="profile"]` inside a MuiBadge;
    //   2. that img is NOT inside the button. The clickable control is a separate
    //      sibling IconButton containing only a chevron `<svg>`, so even
    //      `button:has(img[alt="profile"])` does not match it.
    // The header holds exactly two buttons — `aria-label="open drawer"` and this
    // one — hence the :not() rather than a brittle nth() index.
    return [
      this.page.locator('.settings-container button:not([aria-label="open drawer"])').first(),
      this.page.locator('header.app-header button:not([aria-label="open drawer"])').first(),
      // Last resort: the picture itself, in case a build wires the click onto it.
      this.page.locator('img[alt="profile"]').first(),
    ];
  }

  async isProfileButtonVisible(): Promise<boolean> {
    // The sidebar link is the authoritative "we are inside the app" signal
    // (confirmed live); the avatar is only a secondary hint.
    if (await this.page.locator('a[href="/patients"]').first().isVisible().catch(() => false)) return true;
    return (await this.firstVisible(this.profileButtonCandidates(), 2000)) !== null;
  }

  async openProfileMenu(): Promise<void> {
    // Both blocking modals are cleared HERE rather than in openSettings() alone,
    // because this is the single choke point every consumer of the profile menu
    // goes through — Settings and Logout both — and either overlay intercepts the
    // icon while it is up.
    await this.dismissMfaSetupReminderIfPresent(1500);
    await this.dismissTrustDevicePromptIfPresent(1000);
    await this.clickFirstVisible('profile icon', this.profileButtonCandidates(), 15000);
    await this.page.waitForTimeout(500);
  }

  /**
   * Profile icon -> Settings.
   *
   * The post-login screen is slow to settle in this app, and a menu click issued
   * against a half-hydrated shell silently does nothing — hence the shell wait and
   * the two modal dismissals first. Both of those modals sit over the header and
   * intercept the profile click: the trust-device prompt, and (whenever no MFA
   * method is enabled) the "Set-up Multifactor Authentication" reminder. They are
   * given a longer window here than inside openProfileMenu() because this is the
   * call that runs straight off a fresh login, when they are still painting.
   */
  async openSettings(): Promise<void> {
    await this.isLoggedIn(45000);
    await this.dismissMfaSetupReminderIfPresent(4000);
    await this.dismissTrustDevicePromptIfPresent(2000);
    await this.openProfileMenu();
    // confirmed live: the menu is a body-level MUI portal (`.MuiMenu-paper`)
    // holding exactly two `li[role="menuitem"]` entries, "Settings" and "Logout",
    // so it is queried from the page rather than scoped to the header. Landing
    // URL is /settings.
    await this.clickFirstVisible('Settings menu item', [
      this.page.getByRole('menuitem', { name: /^\s*settings\s*$/i }).first(),
      this.page.getByRole('link', { name: /^\s*settings\s*$/i }).first(),
      this.page.locator('.MuiMenu-paper, .MuiPopover-paper').getByText(/^\s*settings\s*$/i).first(),
      this.page.locator('li:has-text("Settings"), a[href*="settings" i]').first(),
    ], 15000);
    await this.waitForSettingsPanel();
  }

  /**
   * Waits for the MFA panel itself, not merely for a URL change.
   *
   * "The screen is painted" and "the route changed" are different events in this
   * app by a couple of seconds, and an is-it-enabled read taken in that gap
   * reports "no method enabled" for a fully configured account — a vacuous pass
   * in exactly the scenarios that assert absence.
   */
  async waitForSettingsPanel(timeoutMs = 30000): Promise<boolean> {
    const panel = await this.firstVisible(
      [
        this.page.getByText(new RegExp(`${MULTIFACTOR} authentication|two[- ]factor authentication`, 'i')).first(),
        this.page.getByRole('radio', { name: /authenticator app|email verification/i }).first(),
        this.page.getByRole('button', { name: /enable mfa|switch mfa/i }).first(),
      ],
      timeoutMs
    );
    return panel !== null;
  }

  async isOnSettingsPage(): Promise<boolean> {
    if (/settings/i.test(this.page.url())) return true;
    return await this.waitForSettingsPanel(5000);
  }

  /**
   * The FORCED-SETUP WALL: `/mfa-setup-required`.
   *
   * CONFIRMED LIVE 2026-09-08. An account whose MFA is OFF is not simply logged
   * in without a challenge — `POST /api/auth/login` answers
   * `200 {accessToken, refreshToken, roles, requireMfaSetup:true}` (real tokens,
   * so the principal IS authenticated) and the SPA parks it on this route:
   *
   *   "Your grace period to enable multifactor authentication has expired. To
   *    regain access to the portal, set up MFA using one of the methods below.
   *    You won't be able to use other features until MFA is enabled."
   *
   * Two consequences that shape every caller:
   *
   *   1. THE ACCOUNT IS NOT BROKEN AND THE LOGIN DID NOT FAIL. Before this
   *      existed, `loginToPortal()` saw "not on the dashboard", read the screen
   *      for an error, found none, and threw `did not reach the dashboard …
   *      App said: "no error message on screen"` — which reads as a rejected
   *      credential and is nothing of the kind. Three MFA accounts sat in this
   *      state on 2026-09-08 and took 20 scenarios down with that message.
   *   2. SETTINGS IS UNREACHABLE FROM HERE, by the app's own design ("you won't
   *      be able to use other features"). So the usual
   *      `loginToPortal() -> openSettings() -> enable a method` recovery cannot
   *      run: the setup has to be completed ON this screen. It offers the same
   *      `input[name="mfa-method"]` radios and the same "Enable MFA" button the
   *      settings panel does, which is what lets steps/MFA.ts's
   *      `activateAuthenticator()` drive it unchanged.
   *
   * Matched on the ROUTE rather than the copy: the prose is a grace-period
   * message that reads like something product will reword, while the route is
   * one of the app's own `AUTH_ROUTES` constants.
   */
  async isOnForcedMfaSetupScreen(): Promise<boolean> {
    if (!/\/mfa-setup-required/i.test(this.page.url())) return false;
    // The route alone is not the screen — this app paints seconds after the URL
    // changes, and a caller that acts on an unpainted wall clicks nothing. Wait
    // for a control that only exists here, and report honestly if it never came.
    return await this.page
      .locator('input[name="mfa-method"]')
      .first()
      .waitFor({ state: 'visible', timeout: 20000 })
      .then(() => true)
      .catch(() => false);
  }

  /** Best-effort logout; a scenario that is already logged out is not a failure. */
  async logoutIfLoggedIn(): Promise<boolean> {
    if (!(await this.isLoggedInNow())) return false;
    try {
      await this.dismissTrustDevicePromptIfPresent(1500);
      await this.openProfileMenu();
      // NOTE: best-guess captions.
      await this.clickFirstVisible('Logout menu item', [
        this.page.getByRole('menuitem', { name: /log ?out|sign ?out/i }).first(),
        this.page.getByRole('button', { name: /log ?out|sign ?out/i }).first(),
        this.page.locator('.MuiMenu-paper, .MuiPopover-paper').getByText(/log ?out|sign ?out/i).first(),
      ], 8000);
      await this.page.waitForTimeout(1500);
      // Some builds confirm the logout in a dialog.
      const confirm = await this.firstVisible(
        [this.page.getByRole('button', { name: /^(yes|log ?out|sign ?out|confirm)/i }).first()],
        2000
      );
      if (confirm) await confirm.click({ timeout: 5000 }).catch(() => {});
      await this.page.waitForTimeout(1000);
      return true;
    } catch {
      // A logout we could not drive through the UI must still leave the next
      // login starting clean, or it would silently reuse this session and skip
      // the very MFA challenge the scenario is about.
      console.log('[MFA] Could not log out through the profile menu — clearing the context instead');
      await this.page.context().clearCookies().catch(() => {});
      await this.goToLoginPage();
      return false;
    }
  }

  // ===========================================================================
  // Settings: the MFA method panel
  // ===========================================================================

  /** confirmed live: both radios share `name="mfa-method"`; values are `totp` and `email`. */
  private static readonly METHOD_RADIO_VALUE: Record<MfaMethod, string> = {
    'Authenticator App': 'totp',
    'Email Verification': 'email',
  };

  private methodRadio(method: MfaMethod): Locator {
    // confirmed live: `input[name="mfa-method"][value="totp"|"email"]`. Keyed off
    // the value rather than the accessible name because the name is the whole
    // FormControlLabel — "Authenticator App : Use an app to generate a
    // verification code when signing in. Recommended" — which carries prose that
    // can be reworded, and to which the enabled state is appended (see
    // isMethodEnabled). The value attribute is the stable half.
    const value = MfaPage.METHOD_RADIO_VALUE[method];
    return this.page.locator(`input[name="mfa-method"][value="${value}"]`).first();
  }

  /**
   * The method's own row, so a chip/Disable read cannot pick up its sibling's.
   *
   * MUI renders a radio + caption as a <label> (FormControlLabel), so the row is
   * the radio's nearest label/li/row ancestor. NOTE: best-guess ancestry.
   */
  private methodRow(method: MfaMethod): Locator {
    return this.methodRadio(method)
      .locator('xpath=ancestor::*[self::label or self::li or self::tr][1]')
      .first();
  }

  /**
   * The aria-label of the radio whose accessible name mentions `method`.
   *
   * Read by scanning every radio rather than by asserting one exact label
   * string: the enabled state is embedded in that label ("... enabled"), so the
   * full text cannot be predicted, and a getByRole name match on the exact
   * caption would stop matching the moment the state changes.
   */
  private async methodAriaLabel(method: MfaMethod): Promise<string> {
    const radios = this.page.locator('input[type="radio"], [role="radio"]');
    const count = await radios.count().catch(() => 0);
    for (let i = 0; i < count; i += 1) {
      const radio = radios.nth(i);
      const label =
        (await radio.getAttribute('aria-label').catch(() => null)) ||
        (await radio.getAttribute('aria-labelledby').catch(() => null)) ||
        '';
      if (label && new RegExp(escapeRe(method), 'i').test(label)) return label;
    }
    return '';
  }

  private enabledChip(method: MfaMethod): Locator {
    // :text-is, not hasText: "Enabled" is a substring of nothing here, but
    // "Disabled" contains it — a substring match would read a Disabled chip as
    // Enabled. Exact text is the only safe form (see CLAUDE.md's filter/hasText rule).
    return this.methodRow(method).locator(':text-is("Enabled")').first();
  }

  /**
   * Is `method` currently the active MFA method?
   *
   * Measured in the reference suite against this app: the state is carried on
   * the method radio's own aria-label AND that label does NOT re-render in
   * place — a just-disabled method keeps its "enabled" label until the page
   * reloads. Every assertion that a disable really took effect therefore goes
   * through isMethodEnabledFresh() below, not this method.
   */
  async isMethodEnabled(method: MfaMethod): Promise<boolean> {
    const label = await this.methodAriaLabel(method);
    if (label && /\benabled\b/i.test(label) && !/\bdisabled\b/i.test(label)) return true;
    return await this.enabledChip(method).isVisible().catch(() => false);
  }

  /**
   * Reloads and waits for the MFA settings panel, THROWING if it never paints.
   *
   * The throw is the whole point, and it is the "unreadable value must fail"
   * rule in its most expensive form. Every *Fresh() reader below infers "no
   * method is enabled" from the ABSENCE of the panel's radios — so on a page
   * that has no radios because it could not be read at all (a logged-OUT
   * session being the everyday case) they answer, confidently and wrongly,
   * "this account has MFA switched off".
   *
   * Measured 2026-08-31: `the user is on the MFA verification screen` consulted
   * isAnyMethodEnabledFresh() immediately after a Given that deliberately ends
   * logged out, got `false`, and "self-healed" the account onto Email
   * Verification. The Authenticator login scenario then met an EMAILED-code
   * challenge, typed a TOTP into it, and failed with "Expected NOT to be on the
   * MFA verification screen" — against an app that was behaving correctly.
   */
  private async reloadSettingsPanel(): Promise<void> {
    await this.page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
    if (await this.waitForSettingsPanel(20000)) return;
    throw new Error(
      `The MFA settings panel never painted at "${this.currentUrl()}", so this account's enabled method cannot ` +
        'be read. Usually the session is logged out — log in and open Settings first. An unread panel must ' +
        'never pass for "no MFA method is enabled".'
    );
  }

  /**
   * isMethodEnabled() against SERVER state rather than the stale in-place label.
   *
   * The reload is the whole point: without it a disable that silently failed
   * server-side still reads as disabled locally, and the scenario passes on a
   * broken app.
   */
  async isMethodEnabledFresh(method: MfaMethod): Promise<boolean> {
    await this.reloadSettingsPanel();
    return await this.isMethodEnabled(method);
  }

  async getEnabledMethod(): Promise<MfaMethod | null> {
    for (const method of ['Authenticator App', 'Email Verification'] as MfaMethod[]) {
      if (await this.isMethodEnabled(method)) return method;
    }
    return null;
  }

  async isAnyMethodEnabled(): Promise<boolean> {
    return (await this.getEnabledMethod()) !== null;
  }

  async isAnyMethodEnabledFresh(): Promise<boolean> {
    await this.reloadSettingsPanel();
    return await this.isAnyMethodEnabled();
  }

  async selectMfaMethod(method: MfaMethod): Promise<void> {
    const radio = this.methodRadio(method);
    await radio.waitFor({ state: 'visible', timeout: 20000 });
    await radio.click({ timeout: 15000 });
    await this.page.waitForTimeout(500);
  }

  async clickEnableMfa(): Promise<void> {
    await this.clickFirstVisible('Enable MFA button', [
      this.page.getByRole('button', { name: /^\s*enable mfa\s*$/i }).first(),
      this.page.getByRole('button', { name: new RegExp(`enable (${MULTIFACTOR}|2fa|mfa)`, 'i') }).first(),
    ], 15000);
  }

  async isDisableButtonVisible(method: MfaMethod): Promise<boolean> {
    const scoped = this.methodRow(method).getByRole('button', { name: /^\s*disable\s*$/i }).first();
    if (await scoped.isVisible().catch(() => false)) return true;
    // A build that renders one shared Disable control for the active method:
    // only report it for the method that is actually enabled, or every method
    // would look disable-able.
    if (!(await this.isMethodEnabled(method))) return false;
    return await this.page.getByRole('button', { name: /^\s*disable\s*$/i }).first().isVisible().catch(() => false);
  }

  async clickDisableButton(method?: MfaMethod): Promise<void> {
    const candidates: Locator[] = [];
    if (method) candidates.push(this.methodRow(method).getByRole('button', { name: /^\s*disable\s*$/i }).first());
    candidates.push(this.page.getByRole('button', { name: /^\s*disable\s*$/i }).first());
    candidates.push(this.page.getByRole('button', { name: new RegExp(`disable (mfa|2fa|${MULTIFACTOR})`, 'i') }).first());
    await this.clickFirstVisible('Disable button', candidates, 15000);
    await this.page.waitForTimeout(500);
  }

  /**
   * The disable flow's first dialog — CONFIRMED live as "Turn off Multifactor
   * Authentication?" over Cancel | Disable.
   */
  private disableConfirmDialog(): Locator {
    return this.namedDialog(new RegExp(`turn off ${MULTIFACTOR} authentication|disable (2fa|mfa)\\?`, 'i'));
  }

  /**
   * Is EITHER half of the disable confirmation showing — the "Turn off…?" dialog
   * or the code prompt it leads to?
   *
   * Both count because different entry points land on different halves, but the
   * check is on the DIALOGS: the previous version fell back to "is any method
   * enabled", which is true throughout the whole disable flow and so could never
   * fail — a vacuous pass in the one scenario whose entire job is to prove the
   * confirmation appears.
   */
  async isDisableConfirmationVisible(): Promise<boolean> {
    if (await this.disableConfirmDialog().isVisible().catch(() => false)) return true;
    return await this.isCodeInputScreenVisible();
  }

  /**
   * The FIRST confirmation in the disable flow ("Turn off Multifactor
   * Authentication?" / "Disable 2FA"), which precedes the code prompt.
   *
   * Confirmed in the reference suite: skipping this step leaves the dialog open,
   * the disable never happens, AND the abandoned dialog intercepts the next
   * scenario's clicks — so it is driven explicitly rather than hoped for.
   * Returns false when no confirmation is present (some entry points go straight
   * to the code prompt), which is why callers may ignore the result.
   */
  async clickDisableConfirm(): Promise<boolean> {
    const target = await this.firstVisible(
      [
        this.dialog().getByRole('button', { name: /^\s*(yes[, ].*|disable( 2fa| mfa)?|turn off|confirm|proceed|continue)\s*$/i }).first(),
        this.page.getByRole('button', { name: /^\s*(yes[, ].*|disable( 2fa| mfa)?|turn off|confirm)\s*$/i }).first(),
      ],
      4000
    );
    if (!target) return false;
    await target.click({ timeout: 10000 }).catch(() => {});
    await this.page.waitForTimeout(500);
    return true;
  }

  /** The final "Disable" inside the code dialog — the click that actually turns MFA off. */
  async clickFinalDisable(): Promise<void> {
    await this.clickFirstVisible('final Disable button', [
      this.dialog().getByRole('button', { name: /^\s*(disable|turn off|confirm|verify|submit)\s*$/i }).first(),
      this.page.getByRole('button', { name: /^\s*(disable|turn off|confirm)\s*$/i }).first(),
      this.submitButton(),
    ], 15000);
    await this.page.waitForTimeout(1000);
  }

  /** Polls for the panel to stop reporting any enabled method. Reloads, because the label is stale in place. */
  async waitForMethodDisabled(timeoutMs = 20000): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    do {
      if (!(await this.isAnyMethodEnabled())) return true;
      await this.page.waitForTimeout(1000);
    } while (Date.now() < deadline);
    return !(await this.isAnyMethodEnabledFresh());
  }

  /** Polls for ONE method to stop being enabled — used after a method switch. */
  async waitForMethodDeactivated(method: MfaMethod, timeoutMs = 30000): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    do {
      if (!(await this.isMethodEnabled(method))) return true;
      await this.page.waitForTimeout(1000);
    } while (Date.now() < deadline);
    return !(await this.isMethodEnabledFresh(method));
  }

  // ===========================================================================
  // Switch-method modal
  // ===========================================================================

  private dialog(): Locator {
    // MUI renders dialogs/drawers in a body-level portal, so this is page-scoped
    // by design (see CLAUDE.md's MUI gotchas).
    return this.page.locator('[role="dialog"], .MuiDialog-paper, .modal-drawer-main-container').last();
  }

  private namedDialog(pattern: RegExp): Locator {
    return this.page
      .locator('[role="dialog"], .MuiDialog-paper, .modal-drawer-main-container')
      .filter({ hasText: pattern })
      .last();
  }

  private switchModal(): Locator {
    // CONFIRMED live: title "Switch Multifactor Authentication method", body copy
    // "You currently have Multifactor Authentication enabled using email. If you
    // continue, email verification will be turned off and an authenticator app
    // will be used instead.", footer Cancel | Proceed.
    return this.namedDialog(new RegExp(`switch ${MULTIFACTOR} authentication method|switch mfa method`, 'i'));
  }

  async isSwitchMethodModalVisible(): Promise<boolean> {
    return await this.switchModal().isVisible().catch(() => false);
  }

  /** confirmed live: the primary button relabels itself to "Switch MFA" once another method's radio is selected. */
  private switchMfaButtonCandidates(): Locator[] {
    return [
      this.page.getByRole('button', { name: /^\s*switch mfa\s*$/i }).first(),
      this.page.getByRole('button', { name: new RegExp(`switch (${MULTIFACTOR}|method|mfa)`, 'i') }).first(),
    ];
  }

  /**
   * Is a switch even on offer — i.e. is the "Switch MFA" control on screen?
   *
   * Read separately from openSwitchMethodModal() so a failure can say WHICH half
   * broke. Without it, "the modal never appeared" and "the button was never there"
   * collapse into one message, and the first live run reported the wrong one of the
   * two for five scenarios (see MULTIFACTOR above).
   */
  async isSwitchMfaButtonVisible(): Promise<boolean> {
    return (await this.firstVisible(this.switchMfaButtonCandidates(), 3000)) !== null;
  }

  /**
   * Opens the switch confirmation.
   *
   * CONFIRMED live: selecting a different method's radio while one is enabled does
   * NOT open the modal on its own — it relabels the primary button to "Switch MFA",
   * and clicking THAT is what opens it. A scenario written as "select the radio,
   * then assert the modal" fails on a correct app.
   * Returns false if no such button is present (nothing was enabled to switch away from).
   */
  async openSwitchMethodModal(): Promise<boolean> {
    if (await this.isSwitchMethodModalVisible()) return true;
    const button = await this.firstVisible(this.switchMfaButtonCandidates(), 6000);
    if (!button) return false;
    await button.click({ timeout: 15000 });
    await this.switchModal().waitFor({ state: 'visible', timeout: 15000 }).catch(() => {});
    return await this.isSwitchMethodModalVisible();
  }

  async clickSwitchMethodProceed(): Promise<void> {
    await this.clickFirstVisible('switch-modal Proceed button', [
      this.switchModal().getByRole('button', { name: /^\s*(proceed|continue|yes[, ].*|switch)\s*$/i }).first(),
      this.page.getByRole('button', { name: /^\s*proceed\s*$/i }).first(),
    ], 15000);
    await this.page.waitForTimeout(1000);
  }

  /** Cancels via the switch dialog's OWN control, so a stray Cancel elsewhere on the page can never be hit. */
  async clickSwitchMethodCancel(): Promise<void> {
    await this.clickFirstVisible('switch-modal Cancel button', [
      this.switchModal().getByRole('button', { name: /^\s*(cancel|no[, ].*|dismiss|close)\s*$/i }).first(),
      this.switchModal().locator('button[aria-label*="close" i], .close-btn').first(),
    ], 10000);
    await this.page.waitForTimeout(1000);
  }

  /**
   * The identity gate that follows "Proceed".
   *
   * Confirmed in the reference suite: Proceed alone does not deactivate the old
   * method — the app asks for a code from the method being switched AWAY from
   * first. A scenario that asserts deactivation without clearing this gate fails
   * against a correct app.
   */
  async isSwitchVerifyModalVisible(): Promise<boolean> {
    // CONFIRMED live: "Verify your identity to switch method" / "A 6-digit code has
    // been sent to your email. Enter it below to confirm." — six `Digit N` boxes, a
    // "Resend in 00:mm" countdown, and a Cancel | Switch footer.
    if (await this.namedDialog(/verify your identity/i).isVisible().catch(() => false)) return true;
    // Falling back to "digit boxes are on screen and the switch modal is gone"
    // keeps this working if the gate's copy differs.
    return (await this.isCodeInputScreenVisible()) && !(await this.isSwitchMethodModalVisible());
  }

  /**
   * Commits the identity gate — CONFIRMED live: the button is captioned **"Switch"**.
   *
   * Not "Verify", "Confirm", "Proceed", "Continue" or "Submit", all of which the
   * first live run tried and none of which exist on this dialog; and not
   * `button[type="submit"]` either, since every MUI button here is `type="button"`.
   * `^switch$` is anchored so it cannot pick up the panel's own "Switch MFA" button
   * sitting behind the dialog — which would reopen the confirmation instead of
   * committing the gate, and look like the gate had silently done nothing.
   */
  async clickSwitchVerifyConfirm(): Promise<void> {
    await this.clickFirstVisible('switch identity-gate confirm button', [
      this.dialog().getByRole('button', { name: /^\s*(switch|verify|confirm|proceed|continue|submit)\s*$/i }).first(),
      this.page.getByRole('button', { name: /^\s*(switch|verify|confirm)\s*$/i }).first(),
      this.submitButton(),
    ], 15000);
    await this.page.waitForTimeout(1500);
  }

  // ===========================================================================
  // Authenticator App setup (QR + manual entry)
  // ===========================================================================

  private qrModal(): Locator {
    return this.namedDialog(/scan|qr|authenticator/i);
  }

  async isQrModalVisible(): Promise<boolean> {
    if (!(await this.qrModal().isVisible().catch(() => false))) return false;
    // A dialog merely mentioning "authenticator" is not the QR screen. Require
    // the code itself: an <img>/<svg>/<canvas> rendering, or a manual-entry
    // secret in the text. Without this the "a modal showing a QR code is
    // displayed" assertion would pass on the confirmation dialog too.
    const hasGraphic = await this.qrModal()
      .locator('img, svg, canvas')
      .first()
      .isVisible()
      .catch(() => false);
    if (hasGraphic) return true;
    return extractTotpSecret(await this.qrModal().innerText().catch(() => '')) !== null;
  }

  async waitForQrModal(timeoutMs = 30000): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    do {
      if (await this.isQrModalVisible()) return true;
      await this.page.waitForTimeout(500);
    } while (Date.now() < deadline);
    throw new Error(`The Authenticator App QR modal did not appear within ${timeoutMs}ms (url: ${this.page.url()})`);
  }

  /**
   * The setup dialog's full text, from which extractTotpSecret() lifts the secret.
   *
   * Returning the whole dialog rather than a locator for "the manual entry
   * string" is deliberate: the secret's own element could not be predicted, but
   * a base32 run of 16+ characters is unmistakable in the surrounding copy — so
   * this needs no guessed selector at all. Falls back to the page text (and to
   * any otpauth:// URI in an attribute) if the dialog container itself is missed.
   */
  async getManualEntryString(): Promise<string> {
    const fromDialog = await this.qrModal().innerText().catch(() => '');
    if (extractTotpSecret(fromDialog)) return fromDialog;

    // The QR image often encodes the otpauth:// URI in an alt/src/data attribute
    // even when no manual string is rendered as text.
    const attributes = await this.page
      .locator('[alt*="otpauth" i], [src*="otpauth" i], [data-secret], [href*="otpauth" i]')
      .first()
      .evaluate((element) => Array.from(element.attributes).map((attribute) => attribute.value).join(' '))
      .catch(() => '');
    if (extractTotpSecret(attributes)) return attributes;

    return fromDialog || (await this.bodyText());
  }

  /** The captured base32 secret, or null when the screen shows none. */
  async getSetupSecret(): Promise<string | null> {
    return extractTotpSecret(await this.getManualEntryString());
  }

  async clickNext(): Promise<void> {
    await this.clickFirstVisible('setup Next button', [
      this.dialog().getByRole('button', { name: /^\s*(next|continue)\s*$/i }).first(),
      this.page.getByRole('button', { name: /^\s*next\s*$/i }).first(),
    ], 15000);
    await this.page.waitForTimeout(500);
  }

  // ===========================================================================
  // Verification code entry (setup handshake, login challenge, identity gates)
  // ===========================================================================

  /** CONFIRMED live in this repo (pages/LoginPage.ts): six boxes, each aria-label="Digit N". */
  private digitBoxes(): Locator {
    return this.page.locator('input[aria-label*="Digit" i]');
  }

  async isCodeInputScreenVisible(): Promise<boolean> {
    return await this.digitBoxes().first().isVisible().catch(() => false);
  }

  async waitForCodeInputs(timeoutMs = 30000): Promise<boolean> {
    await this.digitBoxes().first().waitFor({ state: 'visible', timeout: timeoutMs });
    return true;
  }

  /** Alias used by the setup/switch flows, where the same screen is described as "the verification screen". */
  async waitForVerificationScreen(timeoutMs = 30000): Promise<boolean> {
    return await this.waitForCodeInputs(timeoutMs);
  }

  async clearVerificationCode(): Promise<void> {
    const boxes = this.digitBoxes();
    const count = await boxes.count().catch(() => 0);
    for (let i = 0; i < count; i += 1) {
      await boxes.nth(i).fill('').catch(() => {});
    }
  }

  /**
   * Types a code into the six digit boxes.
   *
   * Clears first: the rate-limit scenarios submit repeatedly on one screen, and
   * the app leaves the previous attempt's digits in place — appending to them
   * would submit a 12-character value the endpoint rejects for the wrong reason.
   */
  async enterVerificationCode(code: string): Promise<void> {
    const digits = String(code).trim();
    await this.waitForCodeInputs();
    await this.clearVerificationCode();
    const boxes = this.digitBoxes();
    const count = await boxes.count();
    if (count === 0) {
      throw new Error('No MFA digit inputs found on screen — expected inputs with aria-label "Digit N"');
    }
    for (let i = 0; i < count && i < digits.length; i += 1) {
      await boxes.nth(i).fill(digits[i]);
    }
  }

  async clickVerify(): Promise<void> {
    await this.clickFirstVisible('Verify button', [
      this.page.getByRole('button', { name: /^\s*(verify|verify code|log ?in|submit|continue|trust device)\s*$/i }).first(),
      this.dialog().getByRole('button', { name: /^\s*(verify|confirm|submit)\s*$/i }).first(),
      this.submitButton(),
    ], 15000);
    await this.page.waitForTimeout(1000);
  }

  async clickComplete(): Promise<void> {
    await this.clickFirstVisible('Complete button', [
      this.page.getByRole('button', { name: /^\s*(complete|finish|done|verify|submit)\s*$/i }).first(),
      this.dialog().getByRole('button', { name: /^\s*(complete|verify|submit)\s*$/i }).first(),
      this.submitButton(),
    ], 15000);
    await this.page.waitForTimeout(1000);
  }

  /** True while the standalone login MFA challenge is showing (URL and/or the digit boxes). */
  isOnVerifyUrl(): boolean {
    return /mfa|two-factor|2fa|verify/i.test(new URL(this.page.url()).pathname);
  }

  /**
   * Is the login MFA challenge still on screen (i.e. NOT cleared)?
   *
   * Accepts the backup-code boxes as evidence too, not just the six digit boxes.
   * Choosing "Use a backup code instead" REPLACES the six `Digit N` inputs with
   * eight `Backup code character N` inputs, so a digit-boxes-only check reports
   * "no challenge on screen" for a challenge that is plainly on screen.
   *
   * Measured consequence: the "old recovery codes are invalid after regeneration"
   * scenario submitted a pre-regeneration code, the app CORRECTLY refused it and
   * held the session on the challenge, and `verifyOnMfaVerificationScreen()` then
   * failed with `Actual: "not displayed (url: .../mfa-verify)"` — the URL in its own
   * failure message being the challenge URL. It read as an app defect (a rejected
   * code that let the user through) when the app was right and the check was wrong,
   * and it is the WORST direction for this predicate to be wrong in: every
   * "rejected / remains on the challenge" assertion in this suite is a negative one,
   * so a false "not on the challenge" turns a real pass into a phantom failure while
   * a genuine MFA bypass would still be caught by the URL half.
   */
  async isOnMfaVerificationScreen(): Promise<boolean> {
    const codeEntryShowing =
      (await this.isCodeInputScreenVisible()) || (await this.isBackupCodeEntryVisible());
    if (!codeEntryShowing) return false;
    // Those inputs also appear in Settings' setup/disable dialogs, so the login
    // challenge is distinguished by NOT being inside the app shell.
    const insideApp = await this.page.locator('a[href="/patients"]').first().isVisible().catch(() => false);
    return this.isOnVerifyUrl() || !insideApp;
  }

  /**
   * Is the CURRENT challenge the emailed-code one?
   *
   * Detected from the UI rather than from what the scenario believes: the
   * account's real method can differ from the scenario's target (a previous
   * scenario left it switched), and presenting a TOTP to an email challenge just
   * fails as "Incorrect Code" with no hint about why. The Resend control /
   * countdown is the discriminator — the authenticator challenge has neither.
   */
  async isEmailChallenge(): Promise<boolean> {
    if (await this.resendButton().isVisible().catch(() => false)) return true;
    if (await this.isResendTimerVisible()) return true;
    const text = await this.bodyText();
    return /sent (a )?(verification )?code to|check your (email|inbox)|resend/i.test(text);
  }

  /**
   * Which challenge is on screen, read off the UI's own discriminators.
   *
   * Deliberately THREE-valued, and that is the difference from
   * isEmailChallenge(). Collapsing "definitely the authenticator one" and
   * "cannot tell yet" into a single `false` is right for CHOOSING a code — a
   * wrong guess merely gets rejected — but wrong for REFUSING to act on one: a
   * caller that reads "cannot tell" as "wrong challenge" invents failures
   * against a correct app. So only the positive signals count here, and the
   * body-text sniff isEmailChallenge() falls back on is deliberately left out.
   *
   * Both discriminators are confirmed live: the emailed challenge carries a
   * "Resend" control and its countdown, neither of which the authenticator
   * challenge has; the authenticator challenge carries "Use a backup code
   * instead", which the emailed one does not.
   */
  async challengeKind(): Promise<'email' | 'authenticator' | 'unknown'> {
    if (await this.resendButton().isVisible().catch(() => false)) return 'email';
    if (await this.isResendTimerVisible()) return 'email';
    if (await this.isUseBackupCodeOptionVisible()) return 'authenticator';
    return 'unknown';
  }

  // ---- backup recovery code entry ----
  //
  // CONFIRMED live — the disable flow's three dialogs, in order:
  //   1. "Turn off Multifactor Authentication?"  (Cancel | Disable)
  //   2. "Enter authenticator code"              six `Digit N` boxes,
  //                                              + "Use a backup code instead"
  //   3. "Enter backup code"                     eight `Backup code character N` boxes,
  //                                              + "Use authenticator code instead"
  // The footer submit is "Disable" in both (2) and (3), and stays `disabled` until
  // every box holds a character.

  /** confirmed live: both toggles are a bare `<span>` with an underline style — no button/link role, hence the text match. */
  private useBackupCodeControl(): Locator {
    return this.page.getByText(/use a backup code instead|use backup code/i).first();
  }

  private useAuthenticatorControl(): Locator {
    return this.page.getByText(/use authenticator code instead|use an authenticator code/i).first();
  }

  async isUseBackupCodeOptionVisible(): Promise<boolean> {
    return await this.useBackupCodeControl().isVisible().catch(() => false);
  }

  async isUseAuthenticatorCodeOptionVisible(): Promise<boolean> {
    return await this.useAuthenticatorControl().isVisible().catch(() => false);
  }

  async clickUseBackupCodeInstead(): Promise<void> {
    await this.clickFirstVisible('"Use a backup code instead" control', [
      this.page.getByRole('button', { name: /use a backup code instead/i }).first(),
      this.page.getByRole('link', { name: /use a backup code instead/i }).first(),
      this.useBackupCodeControl(),
    ], 10000);
    await this.waitForCodeEntrySwap('backup');
  }

  async clickUseAuthenticatorCodeInstead(): Promise<void> {
    await this.clickFirstVisible('"Use authenticator code instead" control', [
      this.page.getByRole('button', { name: /use authenticator code instead/i }).first(),
      this.page.getByRole('link', { name: /use authenticator code instead/i }).first(),
      this.useAuthenticatorControl(),
    ], 10000);
    await this.waitForCodeEntrySwap('authenticator');
  }

  /**
   * Waits for the code-entry view to finish swapping after a toggle click.
   *
   * Replaces a blind 500ms sleep, and it became load-bearing when the "toggle
   * back and forth" scenario was split into one behaviour each: the original had
   * a Then between every two toggle clicks, and the split ones chain the clicks
   * directly. Those Thens were never a wait in the first place (both are one-shot
   * isVisible() reads that answer instantly), so the sleep was the only thing
   * standing between a click and the next read of a view that had not swapped.
   *
   * Keyed on the BOXES each view owns rather than on its toggle link: the boxes
   * are what the caller goes on to type into, and enterBackupCode()'s own history
   * shows how a half-swapped view fails (it filled one input, the footer submit
   * stayed disabled, and the failure named the button).
   */
  private async waitForCodeEntrySwap(target: 'backup' | 'authenticator', timeoutMs = 10000): Promise<void> {
    const boxes = target === 'backup' ? this.backupCodeBoxes() : this.digitBoxes();
    try {
      await boxes.first().waitFor({ state: 'visible', timeout: timeoutMs });
    } catch {
      const wanted = target === 'backup' ? 'backup recovery code' : 'authenticator code';
      throw new Error(
        `The code-entry view did not swap to the ${wanted} boxes within ${timeoutMs}ms of the toggle being clicked ` +
          `(on "${this.page.url()}"). The toggle control itself was found and clicked, so the fault is the swap, ` +
          'not the selector for the link.'
      );
    }
  }

  /**
   * The backup-code view's EIGHT segmented character boxes.
   *
   * CONFIRMED live from a failure trace's DOM snapshot: the "Enter backup code"
   * dialog does NOT swap in one free-text field. It renders eight
   * `input[aria-label="Backup code character N"]` boxes (N = 1…8) split 4 + 4
   * around a literal "—", each `maxlength="2"` and CSS `text-transform: lowercase`
   * — the same widget shape as the six `Digit N` boxes, with its own label prefix.
   *
   * Getting this wrong failed silently in the worst way: the old code filled ONE
   * input with the whole `wu95-2577`, only its first character landed, the footer
   * "Disable" stayed `disabled` for want of eight characters, and the click then
   * burned its full timeout against a button that was never going to enable. The
   * scenario reported a stuck Disable button; the cause was the fill.
   */
  private backupCodeBoxes(): Locator {
    return this.page.locator('input[aria-label^="Backup code character" i]');
  }

  /**
   * Is the backup-code entry showing?
   *
   * Keyed on the boxes themselves. Deliberately NOT the old "the digit boxes are
   * gone and SOME text input is present" fallback: every one of those eight boxes
   * is an `input[type="text"]`, so that test also passed for the authenticator
   * view and for any dialog with a stray field — an assertion that cannot fail is
   * worse here than one that is occasionally too strict.
   */
  async isBackupCodeEntryVisible(): Promise<boolean> {
    return await this.backupCodeBoxes().first().isVisible().catch(() => false);
  }

  async isAuthenticatorCodeEntryVisible(): Promise<boolean> {
    return await this.isCodeInputScreenVisible();
  }

  /**
   * Types a recovery code into the eight boxes.
   *
   * The stored form carries the group separator (`wu95-2577`) and the widget does
   * not — the "—" between the groups is a `<p>`, not an input — so the separator is
   * stripped and the remaining eight characters are placed one per box. Lowercased
   * to match what the app itself renders, so a failure log shows the same string
   * the user would see.
   */
  async enterBackupCode(code: string): Promise<void> {
    const characters = String(code).trim().toLowerCase().replace(/[^a-z0-9]/g, '');
    const boxes = this.backupCodeBoxes();
    await boxes.first().waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
    const count = await boxes.count().catch(() => 0);
    if (count === 0) {
      throw new Error(
        'No backup recovery code boxes on screen (expected inputs labelled "Backup code character N") — ' +
          '"Use a backup code instead" may not have been clicked'
      );
    }
    // Fail loudly on a length mismatch rather than filling what fits: a short code
    // leaves the submit disabled, which downstream reads as "the app refused a
    // valid code" and points the next reader at the wrong half of the flow.
    if (characters.length !== count) {
      throw new Error(
        `Backup code "${code}" has ${characters.length} characters after stripping the separator, but the dialog ` +
          `shows ${count} boxes — the app's code format has changed.`
      );
    }
    // These boxes are ONE widget, not eight independent fields: it takes each
    // character, drops it in the focused box and advances focus ITSELF. Filling
    // them box-by-box fights that and loses characters - measured live
    // 2026-08-29, "513aoy6i" landed as "53aoy6i" and "0kghj4wn" as "kghj4wn".
    // Note the shape of that corruption: a character is dropped and every later
    // one SHIFTS LEFT, which is the widget redistributing input, not one box
    // refusing a value. (An earlier fix read this as "one box came out empty"
    // and repaired per box, which only shuffled them further.) So type it the
    // way a person does - focus the first box and let the widget place them.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      for (let i = 0; i < count; i += 1) {
        await boxes.nth(i).fill('');
      }
      await boxes.first().click();
      await this.page.keyboard.type(characters, { delay: 60 });

      // Read back: the whole point above is that the write cannot be trusted.
      const values = await boxes.evaluateAll((elements) =>
        elements.map((element) => (element as HTMLInputElement).value.trim().toLowerCase())
      );
      if (values.join('') === characters) return;
      console.log(`[MFA] Backup code landed as "${values.join('')}" instead of "${characters}" - retyping`);
    }

    const finalValues = await boxes.evaluateAll((elements) =>
      elements.map((element) => (element as HTMLInputElement).value)
    );
    throw new Error(
      `Could not enter the backup code reliably - the boxes read "${finalValues.join('')}" but "${characters}" ` +
        `was requested. The inputs redistribute typed characters between boxes.`
    );
  }

  // ---- resend (email challenge) ----

  private resendButton(): Locator {
    return this.page.getByRole('button', { name: /resend/i }).first();
  }

  async isResendButtonVisible(): Promise<boolean> {
    if (await this.resendButton().isVisible().catch(() => false)) return true;
    return await this.page.getByText(/resend/i).first().isVisible().catch(() => false);
  }

  async isResendButtonEnabled(): Promise<boolean> {
    const button = this.resendButton();
    const textControl = this.page.getByText(/^\s*resend( code)?\s*$/i).first();

    const buttonVisible = await button.isVisible().catch(() => false);
    const textVisible = await textControl.isVisible().catch(() => false);
    if (!buttonVisible && !textVisible) return false;

    if (buttonVisible && (await button.isDisabled().catch(() => false))) return false;
    // A countdown still on screen means the control is not yet actionable even
    // when it is not markup-disabled. Some builds render the resend action as a
    // plain text paragraph instead of a button, so the visible text itself must
    // count as the active control.
    return !(await this.isResendTimerVisible());
  }

  /** The `mm:ss`/"in Ns" countdown next to Resend. */
  async isResendTimerVisible(): Promise<boolean> {
    const text = await this.bodyText();
    return /\b\d{1,2}\s*:\s*\d{2}\b/.test(text) || /resend[^.\n]{0,40}\b\d+\s*(s|sec|second|minute)/i.test(text);
  }

  /**
   * Polls until Resend becomes actionable.
   *
   * Polling rather than sleeping the countdown out: the wait is a minute long,
   * and a blind sleep would either finish early (and assert against a still-
   * disabled control) or add dead time to every run.
   */
  async waitForResendEnabled(timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    do {
      if (await this.isResendButtonEnabled()) return true;
      await this.page.waitForTimeout(2000);
    } while (Date.now() < deadline);
    return false;
  }

  async clickResendCode(): Promise<void> {
    await this.clickFirstVisible('Resend control', [
      this.resendButton(),
      this.page.getByText(/^\s*resend( code)?\s*$/i).first(),
    ], 10000);
    await this.page.waitForTimeout(1000);
  }

  /** The masked address the email challenge shows, e.g. "m****r@bytecorp.io". */
  async getMaskedEmailText(): Promise<string> {
    const text = await this.bodyText();
    const match = text.match(/[^\s]*\*{2,}[^\s@]*@[^\s]+/);
    return match ? match[0] : '';
  }

  // ---- outcome reads ----

  /**
   * Waits for a code-rejection message.
   *
   * Deliberately does NOT accept the rate-limit copy: "Too many requests" is a
   * different outcome, and letting it satisfy an invalid-code assertion would
   * turn an exhausted account into a passing negative test.
   */
  async waitForError(timeoutMs = 15000): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    do {
      if (await this.isErrorVisible()) return true;
      await this.page.waitForTimeout(500);
    } while (Date.now() < deadline);
    return false;
  }

  async isErrorVisible(): Promise<boolean> {
    const alerts = this.page.locator('[role="alert"], .MuiAlert-root, .Mui-error, .error-message, .Toastify__toast--error');
    const count = await alerts.count().catch(() => 0);
    for (let i = 0; i < count; i += 1) {
      const alert = alerts.nth(i);
      if (!(await alert.isVisible().catch(() => false))) continue;
      const text = (await alert.innerText().catch(() => '')) || '';
      if (INVALID_CODE_PATTERN.test(text)) return true;
    }
    return INVALID_CODE_PATTERN.test(await this.bodyText());
  }

  async getErrorText(): Promise<string> {
    const alerts = this.page.locator('[role="alert"], .MuiAlert-root, .error-message, .Toastify__toast');
    const count = await alerts.count().catch(() => 0);
    for (let i = 0; i < count; i += 1) {
      const text = (await alerts.nth(i).innerText().catch(() => '')) || '';
      if (INVALID_CODE_PATTERN.test(text) || RATE_LIMIT_PATTERN.test(text)) return text.trim();
    }
    const body = await this.bodyText();
    const line = body.split('\n').find((candidate) => INVALID_CODE_PATTERN.test(candidate) || RATE_LIMIT_PATTERN.test(candidate));
    return (line || '').trim();
  }

  /**
   * Any success signal for a code submission.
   *
   * Three shapes, because the app uses different ones per surface: a toast, the
   * Recovery Codes modal (the Authenticator activation's own success screen —
   * confirmed in the reference suite, which found NO separate toast there), or
   * the panel simply reporting the method as enabled.
   */
  async hasSuccessToast(message?: string): Promise<boolean> {
    const toasts = this.page.locator(
      '.MuiSnackbar-root, .MuiAlert-root, .Toastify__toast, [role="alert"], .toast, .notification'
    );
    const count = await toasts.count().catch(() => 0);
    for (let i = 0; i < count; i += 1) {
      const toast = toasts.nth(i);
      if (!(await toast.isVisible().catch(() => false))) continue;
      const text = (await toast.innerText().catch(() => '')) || '';
      if (message) {
        if (squashText(text).includes(squashText(message))) return true;
      } else if (/success|enabled|verified|completed|disabled/i.test(text) && !INVALID_CODE_PATTERN.test(text)) {
        return true;
      }
    }
    if (message) return squashText(await this.bodyText()).includes(squashText(message));
    return false;
  }

  async waitForVerificationSuccess(timeoutMs = 30000): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    do {
      if (await this.hasSuccessToast()) return true;
      if (await this.isRecoveryCodesModalVisible()) return true;
      if (await this.isAnyMethodEnabled()) return true;
      // A login-surface success leaves the challenge entirely.
      if (!(await this.isCodeInputScreenVisible()) && (await this.isLoggedIn(1000))) return true;
      if (await this.isErrorVisible()) return false;
      await this.page.waitForTimeout(500);
    } while (Date.now() < deadline);
    return false;
  }

  /** Waits for every dialog/portal to be gone. */
  async waitForModalClosed(timeoutMs = 20000): Promise<boolean> {
    const dialogs = this.page.locator('[role="dialog"], .MuiDialog-paper, .modal-drawer-main-container');
    const deadline = Date.now() + timeoutMs;
    do {
      const count = await dialogs.count().catch(() => 0);
      let anyVisible = false;
      for (let i = 0; i < count; i += 1) {
        if (await dialogs.nth(i).isVisible().catch(() => false)) {
          anyVisible = true;
          break;
        }
      }
      if (!anyVisible) return true;
      await this.page.waitForTimeout(500);
    } while (Date.now() < deadline);
    return false;
  }

  // ===========================================================================
  // Recovery codes
  // ===========================================================================

  /**
   * The modal that DISPLAYS the codes — never the gate that guards regenerating them.
   *
   * The `hasNotText` half is load-bearing, and this is exactly the silent
   * wrong-element selection CLAUDE.md warns about for substring `hasText`. The
   * regeneration gate's own body copy reads "Your existing **backup codes** will be
   * permanently invalidated", so it satisfies `/backup codes/i` while holding no
   * codes at all. `.last()` then handed it back as the codes modal and
   * `getRecoveryCodes()` read ZERO codes off it — failing as "Expected exactly 10
   * recovery codes, read 0" and pointing at a code grid that was never on screen.
   *
   * It only bit the regeneration path: a first-time activation has no gate, so the
   * same pattern matched the real modal there and those scenarios passed, which is
   * what kept it hidden.
   */
  private recoveryCodesModal(): Locator {
    return this.page
      .locator('[role="dialog"], .MuiDialog-paper, .modal-drawer-main-container')
      .filter({ hasText: /recovery codes|backup codes/i })
      .filter({ hasNotText: /permanently invalidated|enter authenticator code|enter backup code/i })
      .last();
  }

  async isRecoveryCodesModalVisible(): Promise<boolean> {
    return await this.recoveryCodesModal().isVisible().catch(() => false);
  }

  async waitForRecoveryCodesModal(timeoutMs = 30000): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    do {
      if (await this.isRecoveryCodesModalVisible()) return true;
      await this.page.waitForTimeout(500);
    } while (Date.now() < deadline);
    return false;
  }

  async getRecoveryCodesModalText(): Promise<string> {
    return (await this.recoveryCodesModal().innerText().catch(() => '')) || '';
  }

  /**
   * The codes on screen, read out of the modal's text by SHAPE.
   *
   * Pattern-matching the `xxxx-xxxx` codes rather than locating a grid cell:
   * the grid's markup is unknown, but the code shape is not, and this cannot
   * silently return a partial row the way an unverified cell selector could.
   * Deduped in order, because some builds render each code twice (visible cell +
   * a copy target).
   */
  async getRecoveryCodes(): Promise<string[]> {
    const text = await this.getRecoveryCodesModalText();
    const matches = text.match(RECOVERY_CODE_PATTERN) || [];
    const unique: string[] = [];
    for (const raw of matches) {
      const code = raw.trim().toLowerCase();
      if (!unique.includes(code)) unique.push(code);
    }
    return unique;
  }

  /** The modal's warning banner ("Copy or save this now, these won't be shown again."). */
  async getRecoveryWarningText(): Promise<string> {
    const banner = await this.firstVisible(
      [
        this.recoveryCodesModal().locator('[role="alert"], .MuiAlert-root, .alert, .warning, .banner').first(),
        this.recoveryCodesModal().getByText(/won.?t be shown again|copy or save/i).first(),
      ],
      5000
    );
    if (banner) return (await banner.innerText().catch(() => '')) || '';
    return await this.getRecoveryCodesModalText();
  }

  async clickCopyRecoveryCodes(): Promise<void> {
    await this.clickFirstVisible('Copy button', [
      this.recoveryCodesModal().getByRole('button', { name: /^\s*copy( codes)?\s*$/i }).first(),
      this.page.getByRole('button', { name: /^\s*copy( codes)?\s*$/i }).first(),
      this.recoveryCodesModal().locator('button[aria-label*="copy" i]').first(),
    ], 10000);
    await this.page.waitForTimeout(500);
  }

  async clickDownloadRecoveryCodes(): Promise<void> {
    await this.clickFirstVisible('Download button', [
      this.recoveryCodesModal().getByRole('button', { name: /^\s*download( codes)?\s*$/i }).first(),
      this.page.getByRole('button', { name: /^\s*download( codes)?\s*$/i }).first(),
      this.recoveryCodesModal().locator('button[aria-label*="download" i], a[download]').first(),
    ], 10000);
  }

  /**
   * Clicks Download and returns the file's name and contents.
   *
   * Reads the payload rather than only asserting the event fired: "a .txt was
   * downloaded" is satisfied by an empty file, and the scenario's real claim is
   * that the file carries the codes.
   */
  async downloadRecoveryCodesFile(): Promise<{ filename: string; content: string }> {
    const [download] = await Promise.all([
      this.page.waitForEvent('download', { timeout: 30000 }),
      this.clickDownloadRecoveryCodes(),
    ]);
    const filename = download.suggestedFilename() || '';
    let content = '';
    const stream = await download.createReadStream().catch(() => null);
    if (stream) {
      for await (const chunk of stream) content += chunk.toString();
    } else {
      const filePath = await download.path();
      if (filePath) content = fs.readFileSync(filePath, 'utf8');
    }
    return { filename, content };
  }

  async clickRecoveryCodesContinue(): Promise<void> {
    await this.clickFirstVisible('Recovery Codes Continue button', [
      this.recoveryCodesModal().getByRole('button', { name: /^\s*(continue|done|close|i have saved.*)\s*$/i }).first(),
      this.page.getByRole('button', { name: /^\s*continue\s*$/i }).first(),
    ], 10000);
    await this.page.waitForTimeout(500);
  }

  /** Reads the clipboard through the page, so the assertion sees what the app actually wrote. */
  async readClipboardText(): Promise<string> {
    return await this.page.evaluate(async () => {
      try {
        return await navigator.clipboard.readText();
      } catch {
        return '';
      }
    });
  }

  private regenerateControl(): Locator {
    return this.page.getByText(/regenerate backup codes/i).first();
  }

  async isRegenerateBackupCodesVisible(): Promise<boolean> {
    if (await this.regenerateControl().isVisible().catch(() => false)) return true;
    return await this.page.getByRole('button', { name: /regenerate backup codes/i }).first().isVisible().catch(() => false);
  }

  async clickRegenerateBackupCodes(): Promise<void> {
    await this.clickFirstVisible('Regenerate Backup Codes control', [
      this.page.getByRole('button', { name: /regenerate backup codes/i }).first(),
      this.page.getByRole('link', { name: /regenerate backup codes/i }).first(),
      this.regenerateControl(),
    ], 15000);
    await this.page.waitForTimeout(1000);
  }

  /** The gate that guards regeneration: title "Enter authenticator code". */
  private regenerateGate(): Locator {
    return this.namedDialog(/backup codes will be permanently invalidated|enter authenticator code/i);
  }

  /**
   * The regeneration gate's OWN submit, which reads "Regenerate".
   *
   * CONFIRMED live (2026-08-19 run, page snapshot): clicking "Regenerate Backup
   * Codes" opens a dialog captioned "Enter authenticator code" — "To confirm, enter
   * the 6-digit code from your authenticator app. Your existing backup codes will be
   * permanently invalidated." — whose footer is `Cancel | Regenerate`. There is no
   * "Verify" button anywhere on it, so the flow's `clickVerify()` burned its whole
   * 15s window and failed naming a control this surface never had; the six digits
   * were already correctly entered at that point.
   *
   * A dedicated method rather than another alternative folded into `clickVerify()`,
   * matching `clickFinalDisable()` and `clickSwitchVerifyConfirm()`: every identity
   * gate in this app spells its commit differently, and widening the generic Verify
   * candidates to include /regenerate/ would let a mis-routed step commit the wrong
   * gate on a screen showing more than one.
   *
   * Scoped to the gate and matched EXACTLY: the settings panel behind it also reads
   * "Regenerate Backup Codes" (a `generic`, not a button — but an in-dialog exact
   * match cannot reach it either way), and a substring match on "Regenerate" would
   * pick whichever of the two the DOM happened to order first.
   */
  async clickRegenerateConfirm(): Promise<void> {
    await this.clickFirstVisible('Regenerate confirm button', [
      this.regenerateGate().getByRole('button', { name: /^\s*regenerate\s*$/i }).first(),
      this.dialog().getByRole('button', { name: /^\s*regenerate\s*$/i }).first(),
    ], 15000);
    await this.page.waitForTimeout(1000);
  }

  // ===========================================================================
  // Trusted devices
  // ===========================================================================

  async isUntrustedDeviceBannerVisible(): Promise<boolean> {
    const banner = await this.firstVisible(
      [
        // confirmed live 2026-08-29 - the app's actual wording is:
        //   "We noticed you haven't marked this device as trusted. To make your
        //    future logins quicker, you can mark this device as trusted."
        // The best-guess patterns kept below matched NONE of that, so three
        // scenarios reported the notice missing while it was plainly on screen.
        // `haven.t` rather than a literal apostrophe: the copy renders a
        // typographic one, and matching the ASCII form alone silently fails.
        this.page.getByText(/haven.t marked this device as trusted/i).first(),
        this.page.getByText(/mark this device as trusted/i).first(),
        this.page.getByText(/not (a )?trusted device|untrusted device|device is not trusted|this device is not/i).first(),
        this.page
          .locator('[role="alert"], .MuiAlert-root, .banner, .warning-banner')
          .filter({ hasText: /trust/i })
          .first(),
      ],
      3000
    );
    return banner !== null;
  }

  async isMarkAsTrustedVisible(): Promise<boolean> {
    return await this.markAsTrustedControl().isVisible().catch(() => false);
  }

  private markAsTrustedControl(): Locator {
    // NOT getByRole('button'): confirmed live, the control renders as
    // `generic [cursor=pointer]: Mark As Trusted` - a clickable div with no
    // button role. The role-based locator therefore never matched it, and
    // because the one scenario that asserts this control is ABSENT reads the
    // same locator, that scenario passed VACUOUSLY - it was "not finding" a
    // control that was never findable. Matched on the label's own text node so
    // it works whichever element the app wraps it in.
    return this.page
      .getByRole('button', { name: /mark as trusted|trust this device/i })
      .or(this.page.getByText(/^s*mark as trusteds*$/i))
      .first();
  }

  async clickMarkAsTrusted(): Promise<void> {
    await this.clickFirstVisible('"Mark As Trusted" control', [
      this.markAsTrustedControl(),
      this.page.getByText(/mark as trusted/i).first(),
    ], 10000);
    await this.page.waitForTimeout(1000);
  }

  // ---------------------------------------------------------------------------
  // The Trusted Devices list, on /settings below the MFA panel.
  //
  // NOTE: best-guess (read from the app bundle index-DpZ68D94.js on 2026-09-03;
  // not yet driven live). Everything below comes from that read, and it retires
  // the older claim that this screen could not be automated because "inventing
  // selectors would produce a check that cannot distinguish 'control absent'
  // from 'screen not painted'" - that was a statement about this repo, not the
  // app. The section renders:
  //   heading "Trusted Devices" -> description -> one row per device, each row
  //   holding a device-type <img alt="">, the device LABEL, then either
  //   "Currently active" or a `MMM DD, YYYY hh:mm A` timestamp, then a LOCATION
  //   when the record carries one, then a delete IconButton carrying
  //   data-testid="trusted-devices-delete-icon-button" under a "Remove device"
  //   tooltip.
  // Two traps this shape creates, both handled below:
  //   1. rows are located by their <img alt="">, NOT by the delete button - a
  //      row found BY its delete button would make "every entry has a delete
  //      icon" true by construction, which is the vacuous-pass shape this file's
  //      header already documents for "Mark As Trusted";
  //   2. the "You haven't marked any devices as trusted yet" empty state is
  //      gated on MFA being DISABLED, so an MFA-enabled account with no devices
  //      renders NEITHER that copy nor any row. "No rows" therefore cannot be
  //      read as "the screen failed to load" - hence the explicit heading wait.
  // ---------------------------------------------------------------------------

  private trustedDevicesHeading(): Locator {
    return this.page.getByText(/^\s*Trusted Devices\s*$/).first();
  }

  private trustedDeviceDeleteButtons(): Locator {
    return this.page.locator('[data-testid="trusted-devices-delete-icon-button"]');
  }

  /** "Delete" on the shared confirmation dialog; its sibling is "Keep It". Default testids - the trusted-devices caller does not override them. */
  private removeDeviceConfirmButton(): Locator {
    return this.page.locator('[data-testid="delete-confirmation-delete-button"]').first();
  }

  /**
   * Puts the page on /settings and waits for the Trusted Devices SECTION, not
   * merely for the route. Throws naming the URL when it never paints, so a
   * caller can tell "this account has no trusted devices" from "the screen was
   * never there to read".
   */
  async openTrustedDevicesSection(timeoutMs = 20000): Promise<void> {
    if (!(await this.isOnSettingsPage())) {
      await this.openSettings();
    }
    try {
      await this.trustedDevicesHeading().waitFor({ state: 'visible', timeout: timeoutMs });
    } catch {
      throw new Error(
        `The "Trusted Devices" section never painted within ${timeoutMs}ms on "${this.page.url()}". ` +
          'This is a screen/navigation failure, not an empty list - do not read it as "no devices are trusted".'
      );
    }
  }

  /**
   * Every row the section is currently showing.
   *
   * Read from the heading's own section (heading -> its Box -> the section Box
   * that also holds the rows) rather than from the whole page, so an unrelated
   * image elsewhere on Settings cannot be mistaken for a device row.
   */
  async readTrustedDevices(): Promise<TrustedDeviceRow[]> {
    await this.openTrustedDevicesSection();
    return await this.trustedDevicesHeading().evaluate((headingEl) => {
      const section = headingEl.parentElement?.parentElement;
      if (!section) return [] as TrustedDeviceRow[];
      const rows = Array.from(section.querySelectorAll('img[alt=""]'))
        .map((img) => img.parentElement)
        .filter((row): row is HTMLElement => row !== null);
      return rows.map((row) => {
        // Leaf elements only: the row's own Typographies, in DOM order, with the
        // icon <img>, the status dots and the delete <svg>'s paths all dropping
        // out because they carry no text of their own.
        const texts = Array.from(row.querySelectorAll('*'))
          .filter((el) => el.children.length === 0 && (el.textContent || '').trim().length > 0)
          .map((el) => (el.textContent || '').trim());
        const lastActive = texts[1] ?? '';
        return {
          label: texts[0] ?? '',
          lastActive,
          location: texts[2] ?? '',
          isCurrent: /^currently active$/i.test(lastActive),
          hasDeleteControl: row.querySelector('[data-testid="trusted-devices-delete-icon-button"]') !== null,
        };
      });
    });
  }

  /** The device this browser context IS, as the list reports it - the row marked "Currently active". */
  async readCurrentTrustedDevice(): Promise<TrustedDeviceRow | null> {
    const rows = await this.readTrustedDevices();
    return rows.find((row) => row.isCurrent) ?? null;
  }

  /**
   * Revokes one row by its exact label and returns the label acted on.
   *
   * Exact, never `filter({ hasText })`: that is a case-insensitive SUBSTRING
   * match (see CLAUDE.md), and device labels like "Chrome" are substrings of
   * one another, so a substring match could delete a device the scenario never
   * chose - and nothing here can recreate it.
   */
  async revokeTrustedDevice(label: string): Promise<number> {
    const rows = await this.readTrustedDevices();
    const index = rows.findIndex((row) => row.label === label);
    if (index === -1) {
      throw new Error(
        `No trusted device labelled "${label}" is listed. The section offers: ${rows.map((r) => `"${r.label}"`).join(', ') || '<no devices>'}`
      );
    }
    // Returned so the caller can assert the COUNT dropped — see
    // verifyTrustedDeviceCountDropped() for why the label alone cannot prove it.
    const countBefore = rows.filter((row) => row.label === label).length;
    const deleteButtons = this.trustedDeviceDeleteButtons();
    const buttonCount = await deleteButtons.count();
    if (buttonCount !== rows.length) {
      throw new Error(
        `Read ${rows.length} trusted-device row(s) but found ${buttonCount} delete control(s), so a row cannot be matched to its own control by position.`
      );
    }
    await deleteButtons.nth(index).click({ timeout: 10000 });
    // Confirmation dialog: "Remove trusted device" / Keep It | Delete.
    await this.removeDeviceConfirmButton().waitFor({ state: 'visible', timeout: 10000 });
    await this.removeDeviceConfirmButton().click({ timeout: 10000 });
    await this.page.waitForTimeout(1000);
    return countBefore;
  }

  /**
   * Asserts that revoking removed exactly one row carrying `label`.
   *
   * WHY NOT "the label is gone" — measured 2026-09-08. A DEVICE LABEL IS NOT AN
   * IDENTIFIER. Every browser context this suite creates reports itself as
   * "Windows · Chrome", so an account accumulates one identically-labelled row
   * per trusting scenario, and the list read back after a successful revoke was
   * `"Windows · Chrome", "Windows · Chrome", "Windows · Chrome"`. The old
   * assertion demanded that NO row carry the label, which the app can only
   * satisfy by deleting devices the scenario never touched — so it failed
   * permanently against correct behaviour, and got worse every run.
   *
   * Counting is the honest claim: "revoke a trusted device" means one fewer of
   * them, not none of them. It also still fails if the delete silently did
   * nothing, which is the defect the scenario exists to catch.
   */
  async verifyTrustedDeviceCountDropped(label: string, countBefore: number): Promise<void> {
    const after = (await this.readTrustedDevices()).filter((row) => row.label === label).length;
    MfaPage.log(`trusted devices labelled "${label}"`, String(countBefore - 1), String(after));
    if (after !== countBefore - 1) {
      throw new Error(
        `Revoking a trusted device labelled "${label}" should have left ${countBefore - 1} of them, but ${after} remain. ` +
          `(This label is shared by every context this suite trusts, so the check counts rows rather than ` +
          `demanding the label disappear entirely.)`
      );
    }
  }

  // REMOVED 2026-09-08: verifyTrustedDeviceListed(label, expected).
  //
  // It asserted presence/absence by LABEL, and a device label is not an
  // identifier here — every context this suite trusts reports itself as
  // "Windows · Chrome". The absence direction was therefore unsatisfiable by a
  // correct app and failed permanently. Deleted rather than left unused so the
  // wrong premise cannot be picked up again; verifyTrustedDeviceCountDropped()
  // above is the replacement, and verifyCurrentDeviceTrusted() remains the way
  // to ask about THIS device specifically (it keys off the "Currently active"
  // marker, which really is unique).

  /**
   * Whether THIS device is trusted, read from the list rather than inferred from
   * the banner. The two are different claims: the banner is a prompt, the list
   * is the record.
   */
  async verifyCurrentDeviceTrusted(expected: boolean): Promise<void> {
    const rows = await this.readTrustedDevices();
    const current = rows.find((row) => row.isCurrent) ?? null;
    MfaPage.log(
      'this device in the Trusted Devices list',
      expected ? 'listed as "Currently active"' : 'not listed',
      current ? `listed as "${current.label}"` : `not listed (${rows.length} other device(s) listed)`
    );
    if (Boolean(current) !== expected) {
      throw new Error(
        expected
          ? `Expected this device to appear in the Trusted Devices list marked "Currently active". Listed instead: ${rows.map((r) => `"${r.label}" (${r.lastActive})`).join(', ') || '<no devices>'}`
          : `Expected this device NOT to be in the Trusted Devices list, but it is listed as "${current?.label}".`
      );
    }
  }

  /** Every row carries a device name, a last-active value and its own delete control. */
  async verifyTrustedDeviceRowsWellFormed(): Promise<void> {
    const rows = await this.readTrustedDevices();
    MfaPage.log('trusted-device rows', 'at least 1', rows.length);
    if (rows.length === 0) {
      throw new Error('The Trusted Devices section painted but lists no device, so its row contents cannot be verified.');
    }
    for (const row of rows) {
      MfaPage.log(
        `trusted-device row "${row.label || '<unnamed>'}"`,
        'name + last active + delete control',
        `name="${row.label}" lastActive="${row.lastActive}" location="${row.location || '<none>'}" delete=${row.hasDeleteControl}`
      );
      if (!row.label) throw new Error('A Trusted Devices row renders no device name.');
      if (!row.lastActive) throw new Error(`The Trusted Devices row "${row.label}" renders no last-active value.`);
      if (!row.hasDeleteControl) throw new Error(`The Trusted Devices row "${row.label}" offers no delete control.`);
    }
  }

  /**
   * Locations are reported, NOT asserted, and that is deliberate: the app renders
   * the location only when the device record carries one, so demanding it on
   * every row would fail a correct app whenever staging has no geo data. The
   * values are logged so a live run can settle whether this environment
   * populates them at all.
   */
  async verifyTrustedDeviceLocations(): Promise<void> {
    const rows = await this.readTrustedDevices();
    if (rows.length === 0) {
      throw new Error('The Trusted Devices section painted but lists no device, so its locations cannot be read.');
    }
    const withLocation = rows.filter((row) => row.location.length > 0);
    MfaPage.log(
      'trusted-device locations',
      'a location per row where the app has one',
      withLocation.length === 0
        ? `no device carries a location (the app renders it conditionally, so this is reported, not failed)`
        : withLocation.map((r) => `"${r.label}" -> "${r.location}"`).join(', ')
    );
  }

  // --- The "Do you want to trust this device?" prompt ------------------------
  //
  // NOTE: best-guess (same bundle read). This is the modal the source test cases
  // call "the 7-day recurring trust modal", and the 7 days are the RE-prompt
  // interval, not its only trigger: the copy opens "We noticed you're logging in
  // from a new device", so a fresh browser context raises it on the next login.
  // Buttons carry testids - "Yes, Trust This Device" POSTs /devices/trust, "No,
  // Don't" POSTs /devices/prompt/dismiss. Not to be confused with the
  // "Set-up Multifactor Authentication" nag, which shares the same dialog shell.

  private trustDeviceModal(): Locator {
    return this.page
      .locator('[role="dialog"], .MuiDialog-paper')
      .filter({ hasText: /do you want to trust this device/i })
      .first();
  }

  private trustDeviceAcceptButton(): Locator {
    return this.page
      .locator('[data-testid="trust-device-yes-button"]')
      .or(this.page.locator('button:has-text("Yes, Trust This Device")'))
      .first();
  }

  private trustDeviceDeclineButton(): Locator {
    return this.page
      .locator('[data-testid="trust-device-no-button"]')
      .or(this.page.locator('button:has-text("No, Don")'))
      .first();
  }

  async isTrustDevicePromptVisible(timeoutMs = 3000): Promise<boolean> {
    const found = await this.firstVisible([this.trustDeviceModal(), this.trustDeviceAcceptButton()], timeoutMs);
    return found !== null;
  }

  async waitForTrustDevicePrompt(timeoutMs = 20000): Promise<void> {
    if (await this.isTrustDevicePromptVisible(timeoutMs)) return;
    throw new Error(
      `The "Do you want to trust this device?" prompt never appeared within ${timeoutMs}ms on "${this.page.url()}". ` +
        'It is raised on a login from a device the account has not trusted, so a context that has already trusted ' +
        'this device (or already dismissed the prompt) will not show it.'
    );
  }

  async acceptTrustDevicePrompt(): Promise<void> {
    await this.waitForTrustDevicePrompt();
    await this.trustDeviceAcceptButton().click({ timeout: 10000 });
    await this.trustDeviceModal().waitFor({ state: 'hidden', timeout: 15000 }).catch(() => {});
    await this.page.waitForTimeout(500);
  }

  async declineTrustDevicePrompt(): Promise<void> {
    await this.waitForTrustDevicePrompt();
    await this.trustDeviceDeclineButton().click({ timeout: 10000 });
    await this.trustDeviceModal().waitFor({ state: 'hidden', timeout: 15000 }).catch(() => {});
    await this.page.waitForTimeout(500);
  }

  async verifyTrustDevicePromptVisible(expected: boolean): Promise<void> {
    const visible = await this.isTrustDevicePromptVisible(expected ? 15000 : 3000);
    MfaPage.log('"Do you want to trust this device?" prompt', expected ? 'displayed' : 'not displayed', visible ? 'displayed' : 'not displayed');
    if (visible !== expected) {
      throw new Error(`Expected the trust-this-device prompt to be ${expected ? 'displayed' : 'gone'}`);
    }
  }

  // ===========================================================================
  // Rate limiting
  // ===========================================================================

  async isRateLimitErrorVisible(): Promise<boolean> {
    return RATE_LIMIT_PATTERN.test(await this.bodyText());
  }

  async waitForRateLimitError(timeoutMs = 10000): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    do {
      if (await this.isRateLimitErrorVisible()) return true;
      await this.page.waitForTimeout(500);
    } while (Date.now() < deadline);
    return false;
  }

  async getRateLimitMessage(): Promise<string> {
    const alerts = this.page.locator('[role="alert"], .MuiAlert-root, .error-message, .Toastify__toast');
    const count = await alerts.count().catch(() => 0);
    for (let i = 0; i < count; i += 1) {
      const text = (await alerts.nth(i).innerText().catch(() => '')) || '';
      if (RATE_LIMIT_PATTERN.test(text)) return text.trim();
    }
    const body = await this.bodyText();
    const line = body.split('\n').find((candidate) => RATE_LIMIT_PATTERN.test(candidate));
    return (line || '').trim();
  }

  /**
   * Submits one code and classifies what the server did with it.
   *
   * Classification order matters: rate-limited is checked FIRST, because a
   * throttled request also fails to authenticate and would otherwise be recorded
   * as a plain rejection — which is exactly the distinction the rate-limit
   * scenarios are measuring.
   *
   * `submit` is a parameter because the two throttled endpoints are reached from
   * screens whose submit control differs: the login challenge says "Verify", the
   * first-time Authenticator handshake says "Complete". Guessing one caption for
   * both would send zero requests on the other screen and report a rate limit
   * that never engaged.
   */
  async submitCodeAndClassify(code: string, submit?: () => Promise<void>): Promise<SubmitOutcome> {
    await this.enterVerificationCode(code);
    await (submit ? submit() : this.clickVerify());

    const deadline = Date.now() + 20000;
    do {
      if (await this.isRateLimitErrorVisible()) return 'rate-limited';
      if (await this.isErrorVisible()) return 'rejected';
      if (!(await this.isCodeInputScreenVisible())) {
        await this.dismissTrustDevicePromptIfPresent(2000);
        if (await this.isLoggedIn(3000)) return 'accepted';
      }
      await this.page.waitForTimeout(400);
    } while (Date.now() < deadline);
    return 'unknown';
  }

  // ===========================================================================
  // TOTP
  // ===========================================================================

  /**
   * A TOTP for this scenario's secret that the server has not seen yet.
   *
   * The wait is not defensive: one scenario legitimately submits a code twice
   * (clear the login challenge, then confirm a disable), and a code reused
   * inside its own 30s window is rejected as a replay by any correct server. So
   * if the previous code came from the current step, this waits for the next one
   * — turning a mystifying "Incorrect Code" into a few seconds of delay.
   */
  async getFreshTotp(state: MfaScenarioState): Promise<string> {
    const secret = state.totpSecret;
    if (!secret) {
      throw new Error(
        'No TOTP secret available for this scenario. It is captured from the Authenticator App setup screen ' +
          'and persisted per account by utils/mfaSecretStore.ts. If the account already has Authenticator MFA ' +
          'enabled (enrolled by hand in a phone app, or from a run whose store file is gone), either set ' +
          'MFA_TOTP_SECRET / RATE_LIMIT_TOTP_SECRET in .env to the base32 key that authenticator was given, ' +
          "or reset the account's MFA manually first."
      );
    }
    state.lastTotpCounter = state.lastTotpCounter || {};
    let counter = totpCounter();
    if (state.lastTotpCounter[secret] === counter) {
      const secondsIntoStep = (Date.now() / 1000) % TOTP_STEP_SECONDS;
      const waitMs = Math.ceil((TOTP_STEP_SECONDS - secondsIntoStep + 1) * 1000);
      console.log(`[MFA] Waiting ${Math.round(waitMs / 1000)}s for the next TOTP window to avoid a replay rejection`);
      await this.page.waitForTimeout(waitMs);
      counter = totpCounter();
    }
    state.lastTotpCounter[secret] = counter;
    return generateTotp(secret);
  }

  // ===========================================================================
  // Verifications — each logs "[Verify] <field> — Expected / Actual" BEFORE it
  // throws, so a CI failure log always shows what was actually compared.
  // ===========================================================================

  private static log(field: string, expected: unknown, actual: unknown): void {
    console.log(`[Verify] ${field} — Expected: "${expected}" Actual: "${actual}"`);
  }

  /**
   * POLLS for the chip rather than reading once — presence only.
   *
   * Same trap verifySomeMethodEnabledFresh() already documents, which this
   * method was missing: the settings panel repaints its per-method "Enabled"
   * chip asynchronously, so a single read taken right after an activation
   * reports "not enabled" for a method that IS enabled.
   *
   * MEASURED 2026-09-08 on "Verify that the user can verify the Email MFA code
   * successfully". The scenario asserts the chip in the same Then block as the
   * success modal, so the read lands while that modal is still on screen and the
   * panel underneath has not re-rendered: the step logged `Expected: "enabled"
   * Actual: "not enabled"` immediately after logging `success confirmation —
   * displayed`. Reading the app as having dropped the user's MFA one instant
   * after confirming it was set is not a claim worth making on one sample.
   *
   * Bounded, and PRESENCE ONLY — an absence check must never retry, or it just
   * waits out the window and passes for the wrong reason. The absence direction
   * lives in verifyNoMethodEnabledFresh(), which deliberately does not poll.
   */
  async verifyMethodEnabled(method: MfaMethod): Promise<void> {
    let enabled = await this.isMethodEnabled(method);
    const deadline = Date.now() + 10000;
    while (!enabled && Date.now() < deadline) {
      await this.page.waitForTimeout(500);
      enabled = await this.isMethodEnabled(method);
    }

    // COMPLETING AN ACTIVATION NAVIGATES AWAY FROM SETTINGS — so re-open it
    // before concluding anything about the chip.
    //
    // MEASURED 2026-09-08, and it took two wrong answers to get here, both worth
    // recording because each looked convincing:
    //
    //   1. "The chip paints late." Polling was added on that theory and changed
    //      nothing — the improved message then said "no method enabled at all"
    //      after a full 10s, which is not what a slow chip looks like.
    //   2. "The panel is stale behind the success modal." Asking the server
    //      seemed to confirm it: `GET /api/users/list` reported
    //      `mfaEnabled=true mfaMethod=email` for the account whose panel claimed
    //      nothing was enabled. So the enrolment HAD succeeded — but a reload
    //      still failed, and reloadSettingsPanel()'s own guard printed the
    //      actual cause: the page was at **/monitoring**.
    //
    // The Email Verification activation leaves the user on the dashboard, so the
    // step was reading a screen that has no MFA panel at all. Nothing was stale
    // and nothing was slow; the panel was simply not there. Note the guard is
    // what made this findable — it refuses to report "no method enabled" for a
    // page it could not read, which is exactly the vacuous answer that would
    // otherwise have been believed.
    //
    // Safe to navigate here: the sibling step asserting the success modal runs
    // BEFORE this one, so its subject is not being destroyed.
    if (!enabled) {
      if (await this.isOnSettingsPage()) {
        await this.reloadSettingsPanel();
      } else {
        await this.openSettings();
      }
      const secondDeadline = Date.now() + 10000;
      enabled = await this.isMethodEnabled(method);
      while (!enabled && Date.now() < secondDeadline) {
        await this.page.waitForTimeout(500);
        enabled = await this.isMethodEnabled(method);
      }
    }

    MfaPage.log(`"Enabled" state for ${method}`, 'enabled', enabled ? 'enabled' : 'not enabled');
    if (!enabled) {
      const which = await this.getEnabledMethod();
      throw new Error(
        `Expected "${method}" to be the enabled MFA method, including after a reload. The panel reports: ` +
          `${which ? `"${which}" is enabled instead` : 'no method enabled at all'}. ` +
          `Before filing this as an app defect, check the account's server-side state — ` +
          `GET /api/users/list?searchTerm=<email>&searchAttribute=email reports mfaEnabled/mfaMethod, ` +
          `and a mismatch between that and this panel is a UI refresh bug, not a failed enrolment.`
      );
    }
  }

  /** Reload-backed, for the assertions where a stale label would hide a real failure. */
  async verifyNoMethodEnabledFresh(): Promise<void> {
    const enabled = await this.isAnyMethodEnabledFresh();
    const which = enabled ? await this.getEnabledMethod() : null;
    MfaPage.log('enabled MFA method after reload', 'none', which ?? 'none');
    if (enabled) throw new Error(`Expected no MFA method to be enabled, but "${which}" still is`);
  }

  async verifySomeMethodEnabledFresh(): Promise<void> {
    await this.page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
    await this.waitForSettingsPanel(20000);
    // Poll, don't read once: waitForSettingsPanel() resolves before the
    // per-method "Enabled" chip paints, so a single read after the reload
    // reports "none" for a method that IS enabled. Measured live 2026-08-29 -
    // the failure snapshot showed `radio "Authenticator App ... Enabled"
    // [checked]` and a "Disable" button on the very page this check had just
    // called empty, which reads as the app having dropped the user's MFA.
    // Only the PRESENCE direction may retry; verifyNoMethodEnabledFresh()
    // asserts absence and must not, or it would simply wait out the window.
    let which = await this.getEnabledMethod();
    const deadline = Date.now() + 10000;
    while (!which && Date.now() < deadline) {
      await this.page.waitForTimeout(500);
      which = await this.getEnabledMethod();
    }
    MfaPage.log('enabled MFA method after reload', 'still enabled', which ?? 'none');
    if (!which) throw new Error('Expected the MFA method to remain enabled, but no method is enabled');
  }

  async verifyDisableOptionVisible(method: MfaMethod): Promise<void> {
    const visible = await this.isDisableButtonVisible(method);
    MfaPage.log(`"Disable" option for ${method}`, 'visible', visible);
    if (!visible) throw new Error(`Expected a "Disable" option for "${method}"`);
  }

  async verifyNoDisableOption(): Promise<void> {
    const authenticator = await this.isDisableButtonVisible('Authenticator App');
    const email = await this.isDisableButtonVisible('Email Verification');
    MfaPage.log('"Disable" option', 'absent for both methods', `Authenticator App: ${authenticator}, Email Verification: ${email}`);
    if (authenticator || email) throw new Error('Expected the "Disable" option to be gone once MFA is off');
  }

  async verifyQrModalVisible(): Promise<void> {
    const visible = await this.isQrModalVisible();
    MfaPage.log('Authenticator QR modal', 'visible', visible);
    if (!visible) throw new Error('Expected a modal showing a QR code');
  }

  async verifyManualEntryString(): Promise<string> {
    const raw = await this.getManualEntryString();
    const secret = extractTotpSecret(raw);
    MfaPage.log('manual entry string (base32 secret)', 'a base32 secret of 16+ chars', secret ?? '<none found>');
    if (!secret) {
      throw new Error(
        'No manual-entry secret found on the QR modal. Expected a base32 run of 16+ characters (or an otpauth:// URI) ' +
          'alongside the QR code.'
      );
    }
    return secret;
  }

  async verifyCodeInputScreen(): Promise<void> {
    const boxes = await this.digitBoxes().count().catch(() => 0);
    MfaPage.log('6-digit code inputs', '6', boxes);
    if (boxes < 6) throw new Error(`Expected a 6-box verification code input, found ${boxes} digit inputs`);
  }

  async verifySuccessToast(message: string): Promise<void> {
    // Any of the app's three success signals satisfies this (see hasSuccessToast);
    // the exact-message check is tried first so the log records the real copy.
    const deadline = Date.now() + 20000;
    let matched = false;
    let sawGenericSuccess = false;
    do {
      if (await this.hasSuccessToast(message)) {
        matched = true;
        break;
      }
      if (await this.hasSuccessToast()) sawGenericSuccess = true;
      if (await this.isRecoveryCodesModalVisible()) sawGenericSuccess = true;
      if (sawGenericSuccess) break;
      await this.page.waitForTimeout(500);
    } while (Date.now() < deadline);

    MfaPage.log(
      'MFA success confirmation',
      message,
      matched ? message : sawGenericSuccess ? 'a success state without that exact copy' : 'no success signal'
    );
    if (!matched && !sawGenericSuccess) {
      throw new Error(`Expected a success confirmation saying "${message}"`);
    }
  }

  async verifyErrorShown(label: string): Promise<void> {
    const shown = await this.waitForError();
    const text = shown ? await this.getErrorText() : '';
    MfaPage.log(label, 'a code-rejection message', shown ? text : 'no error message');
    if (!shown) throw new Error(`Expected ${label} — no invalid/incorrect-code message appeared`);
  }

  async verifyStillOnCodeInputScreen(): Promise<void> {
    const onScreen = await this.isCodeInputScreenVisible();
    MfaPage.log('code input screen after a rejected code', 'still displayed', onScreen);
    if (!onScreen) throw new Error('Expected to remain on the code input screen after a rejected code');
  }

  async verifyRecoveryCodes(expectedCount: number): Promise<string[]> {
    const codes = await this.getRecoveryCodes();
    const unique = Array.from(new Set(codes));
    MfaPage.log('recovery codes on the modal', `${expectedCount} unique`, `${codes.length} read, ${unique.length} unique`);
    if (codes.length !== expectedCount) {
      throw new Error(`Expected exactly ${expectedCount} recovery codes, read ${codes.length}: ${codes.join(', ')}`);
    }
    if (unique.length !== expectedCount) {
      throw new Error(`Expected ${expectedCount} UNIQUE recovery codes, but only ${unique.length} are distinct`);
    }
    for (const code of codes) {
      // The live app issues 8-character alphanumeric codes in xxxx-xxxx form.
      // The class also covers digits-only, so this stays correct if the backend
      // ever narrows to numeric codes.
      if (!/^[a-z0-9]{3,6}-[a-z0-9]{3,6}$/i.test(code)) {
        MfaPage.log('recovery code shape', 'xxxx-xxxx alphanumeric', code);
        throw new Error(`Recovery code "${code}" is not the expected alphanumeric xxxx-xxxx shape`);
      }
    }
    return codes;
  }

  async verifyRecoveryModalCopy(field: string, expected: string): Promise<void> {
    const text = field === 'warning banner' ? await this.getRecoveryWarningText() : await this.getRecoveryCodesModalText();
    const found = squashText(text).includes(squashText(expected));
    MfaPage.log(`Recovery Codes ${field}`, expected, found ? expected : text.replace(/\s+/g, ' ').slice(0, 200));
    if (!found) throw new Error(`Expected the Recovery Codes ${field} to contain "${expected}"`);
  }

  async verifyDownloadedRecoveryFile(
    file: { filename: string; content: string },
    expectedCodes: string[]
  ): Promise<void> {
    MfaPage.log('downloaded recovery file name', 'a .txt file', file.filename);
    if (!/\.txt$/i.test(file.filename)) {
      throw new Error(`Expected the recovery codes to download as a .txt file, got "${file.filename}"`);
    }
    MfaPage.log('downloaded recovery file size', 'non-empty', `${file.content.trim().length} characters`);
    if (!file.content.trim().length) throw new Error('The downloaded recovery codes file is empty');

    if (!expectedCodes.length) {
      throw new Error(
        'No codes were captured from the modal to compare the downloaded file against — the download step must run ' +
          'while the Recovery Codes modal is still open.'
      );
    }
    const haystack = file.content.toLowerCase();
    const missing = expectedCodes.filter((code) => !haystack.includes(code.toLowerCase()));
    MfaPage.log('recovery codes present in the downloaded file', `all ${expectedCodes.length}`, `${expectedCodes.length - missing.length}`);
    if (missing.length) {
      throw new Error(`The downloaded file is missing ${missing.length} of the displayed codes: ${missing.join(', ')}`);
    }
  }

  async verifyClipboardHasCodes(expectedCodes: string[]): Promise<void> {
    const clipboard = await this.readClipboardText();
    MfaPage.log('clipboard contents', `${expectedCodes.length} recovery codes`, `${clipboard.trim().length} characters`);
    if (!clipboard.trim().length) {
      throw new Error(
        'The clipboard is empty after clicking Copy. Note the browser context must be granted clipboard-read ' +
          'permission (see fixtures/MfaFixture.ts) for this read to work at all.'
      );
    }
    const haystack = clipboard.toLowerCase();
    const missing = expectedCodes.filter((code) => !haystack.includes(code.toLowerCase()));
    MfaPage.log('recovery codes present on the clipboard', `all ${expectedCodes.length}`, `${expectedCodes.length - missing.length}`);
    if (missing.length) throw new Error(`The clipboard is missing ${missing.length} displayed codes: ${missing.join(', ')}`);
  }

  async verifyMaskedEmailShown(example: string): Promise<void> {
    const masked = await this.getMaskedEmailText();
    MfaPage.log('masked email on the MFA challenge', `a masked address like ${example}`, masked || '<none found>');
    if (!masked) throw new Error(`Expected a masked email address (e.g. "${example}") on the MFA verification screen`);
  }

  async verifyResendInitiallyDisabled(minutes: number): Promise<void> {
    const enabled = await this.isResendButtonEnabled();
    const timerVisible = await this.isResendTimerVisible();
    MfaPage.log('"Resend" control', 'disabled', enabled ? 'enabled' : 'disabled');
    if (enabled) throw new Error('Expected the "Resend" option to start out disabled');
    MfaPage.log(`"Resend" ${minutes}-minute countdown`, 'visible', timerVisible);
    if (!timerVisible) throw new Error(`Expected a ${minutes}-minute countdown next to "Resend"`);
  }

  async verifyDashboardReached(): Promise<void> {
    const reached = await this.waitForDashboard();
    MfaPage.log('access to the Dashboard', 'granted', reached ? 'granted' : `still at ${this.page.url()}`);
    if (!reached) throw new Error(`Expected to reach the Dashboard, but the app shell never appeared (url: ${this.page.url()})`);
  }

  async verifyOnMfaVerificationScreen(): Promise<void> {
    const onScreen = await this.isOnMfaVerificationScreen();
    MfaPage.log('MFA verification screen', 'displayed', onScreen ? 'displayed' : `not displayed (url: ${this.page.url()})`);
    if (!onScreen) throw new Error('Expected the Multi-Factor Authentication screen to be displayed');
  }

  async verifyNotOnMfaVerificationScreen(): Promise<void> {
    const onScreen = await this.isOnMfaVerificationScreen();
    MfaPage.log('MFA verification screen', 'not displayed', onScreen ? 'displayed' : 'not displayed');
    if (onScreen) throw new Error('Expected NOT to be on the MFA verification screen');
  }

  async verifyUntrustedBannerVisible(expected: boolean): Promise<void> {
    const visible = await this.isUntrustedDeviceBannerVisible();
    MfaPage.log('untrusted-device banner', expected ? 'visible' : 'not visible', visible);
    if (visible !== expected) {
      throw new Error(`Expected the untrusted-device banner to be ${expected ? 'visible' : 'gone'}`);
    }
  }

  async verifyMarkAsTrustedAvailable(expected: boolean): Promise<void> {
    const visible = await this.isMarkAsTrustedVisible();
    MfaPage.log('"Mark As Trusted" action', expected ? 'available' : 'not available', visible);
    if (visible !== expected) {
      throw new Error(`Expected the "Mark As Trusted" action to be ${expected ? 'available' : 'unavailable'}`);
    }
  }

  /**
   * Compares a throttle message on its SKELETON, digits wildcarded.
   *
   * The copy is fixed but the remaining-seconds value ticks down between the
   * request and the read, so pinning the exact number would fail on correct
   * behaviour.
   */
  async verifyRateLimitMessage(expected: string, actualFromStep?: string): Promise<void> {
    const actual = actualFromStep || (await this.getRateLimitMessage());
    const skeleton = (value: string) => squashText(value).replace(/\d+/g, '#');
    const matched = Boolean(actual) && skeleton(actual).includes(skeleton(expected));
    MfaPage.log('rate-limit message', expected, actual || '<no message found>');
    if (!actual) throw new Error(`Expected a rate-limit message saying "${expected}", found none`);
    if (!matched) {
      throw new Error(
        `Rate-limit message mismatch. Expected (digits wildcarded): "${expected}" Actual: "${actual}"`
      );
    }
  }
}
