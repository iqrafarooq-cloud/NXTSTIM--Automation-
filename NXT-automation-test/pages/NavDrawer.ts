import { Page } from '@playwright/test';

export class NavDrawer{
     constructor(private readonly page: Page) {}

    /**
     * Navigates to a sidebar destination, falling back to the URL when the
     * sidebar link never paints.
     *
     * THE FALLBACK IS THE WHOLE POINT, AND FOUR OF THESE SEVEN METHODS WERE
     * MISSING IT. The app blanks its shell briefly around
     * `POST /api/auth/refresh-token` and the ENTIRE sidebar unmounts - confirmed
     * live, repeatedly, and independently for Roles, Monitoring and Reports.
     * A bare wait-and-throw therefore fails a scenario in its BACKGROUND,
     * before it has tested anything, and the message ("<X> nav link is not
     * visible") reads like a missing screen rather than a transient shell.
     * Going straight to the URL reaches the same screen.
     *
     * Measured again on the 2026-09-04 full run: the two Reports scenarios that
     * create a patient failed exactly this way on both attempts, via
     * gotoPatientsPage() - the one method that had never been given the
     * fallback its three siblings already had. Rather than patch a fourth copy,
     * all seven now share this helper: the sibling-drift trap this repo already
     * documents for MonitoringPage's four note locators, where fixing one of
     * four left the other three wrong.
     *
     * The 1s settle before the wait is kept from the original: right after login
     * the app is still showing its boot splash with no sidebar at all, so an
     * immediate check races hydration.
     */
    private async gotoViaSidebar(href: string, label: string): Promise<void> {
        await this.waitForAppBoot();
        const link = () => this.page.locator(`a[href="${href}"]`).first();
        await this.page.waitForTimeout(1000);
        try {
            await link().waitFor({ state: 'visible', timeout: 15000 });
            await link().click();
            return;
        } catch {
            console.log(`[Nav] ${label} sidebar link never became visible — navigating to ${href} directly`);
        }
        await this.page.goto(href, { waitUntil: 'domcontentloaded' });
        // Best-effort: the sidebar reappearing confirms the shell has rebuilt,
        // but a caller's own first assertion is the real gate, so a still-blank
        // shell must not fail here with a second misleading nav message.
        await link().waitFor({ state: 'visible', timeout: 20000 }).catch(() => undefined);
    }

    /**
     * Waits for React to have mounted ANYTHING into #root, i.e. for the entry bundle to have
     * arrived and run. Throws an [Env] error naming the environment when it never does.
     *
     * Measured 2026-09-25: the preview host took 48-97s to serve the 8 MB entry bundle on a cold
     * context and failed it outright half the time (see utils/appAssetCache.ts, which caches it
     * and reloads a blank page). The sidebar waits below are 15s, and their fallback is a full
     * page.goto() - which on a slow bundle RESTARTS the very download being waited on. So the
     * shell's arrival is waited for first, with a budget sized past the measured worst case, and
     * the sidebar logic only runs against an app that has booted.
     */
    async waitForAppBoot(timeout = 150000){
        const booted = await this.page
            .waitForFunction(() => (document.getElementById('root')?.childElementCount ?? 0) > 0, undefined, { timeout })
            .then(() => true)
            .catch(() => false);
        if (!booted) {
            throw new Error(
                `[Env] The app never booted: #root is still empty ${Math.round(timeout / 1000)}s after navigating to ` +
                `${this.page.url()}. Staging did not serve its JS bundle - an environment failure, not a test or product defect.`
            );
        }
    }

    // The sidebar isn't a <nav> element, and its labels are <span>s nested
    // inside the <a> rather than the anchor's own direct text — inspected
    // against the live app, since the old `nav//a[contains(text(), ...)]` xpath
    // could never match either condition. href is the stable identifier.
    async gotoPatientsPage(){
        await this.gotoViaSidebar('/patients', 'Patients');
    }

    async gotoMonitoringPage(){
        await this.gotoViaSidebar('/monitoring', 'Monitoring');
    }

    async gotoRolesPage(){
        await this.gotoViaSidebar('/roles', 'Roles');
    }

    async gotoInvoicePage(){
        await this.gotoViaSidebar('/invoices', 'Invoice');
    }

    async gotoReportsPage(){
        await this.gotoViaSidebar('/reports', 'Reports');
    }

    async gotoUsersPage(){
        await this.gotoViaSidebar('/users', 'Users');
    }

    async gotoClinicsPage(){
        await this.gotoViaSidebar('/clinics', 'Clinics');
    }

    /**
     * The signed-in user's display NAME, with the profile trigger's avatar glyph stripped.
     *
     * CONFIRMED LIVE 2026-09-23: the trigger's innerText is not always just the name - it also
     * carries the avatar's own content, which for an account with no profile photo renders as a
     * placeholder character. The Nurse account reads `"! Time Tracking"` where the name is
     * `Time Tracking`, while the admin's reads a clean `"john doe"`. That leading glyph broke a
     * caller comparing this name against the one the Time Tracking Report attributes sessions to:
     * "time tracking\n15452".includes("! time tracking") is false, so a correctly attributed
     * session read as unattributed.
     *
     * Leading whitespace-separated tokens containing no letters are dropped, which removes the
     * glyph without touching a real name.
     *
     * Used by TimeTracking.feature to learn WHICH nurse is driving a nurse-role scenario without
     * hardcoding a display name or adding another .env variable - the Time Tracking Report
     * attributes sessions by full name, while the credentials in .env only carry an email alias.
     */
    async getSignedInUserName(): Promise<string> {
        const trigger = this.page.locator('[data-testid="topbar-profile-trigger"]');
        await trigger.waitFor({ state: 'visible', timeout: 20000 }).catch(() => {});
        const raw = (await trigger.innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
        const tokens = raw.split(' ');
        while (tokens.length > 1 && !/\p{L}/u.test(tokens[0])) {
            tokens.shift();
        }
        const name = tokens.join(' ').trim();
        console.log(`[Nav] Signed-in user name read from the topbar: "${name}"${name === raw ? '' : ` (raw: "${raw}")`}`);
        return name;
    }
}
