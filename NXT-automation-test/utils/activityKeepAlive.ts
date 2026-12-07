import type { Page } from '@playwright/test';

/**
 * Prevents the app's mouse-inactivity auto-logout from firing during a long
 * scenario. Confirmed live elsewhere in this suite (see
 * `MonitoringPage.installActivityKeepAlive`): the app shows an "you haven't
 * moved your mouse" modal and logs out after ~5.1s with no REAL mouse
 * movement — Playwright's own actions (`goto`, locator reads, `waitForTimeout`)
 * don't count as movement, so any scenario that spends more than a few seconds
 * without a genuine mouse event is at risk, not just ones with visible idle
 * waits.
 *
 * Installed via `addInitScript` so it re-arms on every document load and
 * survives navigation — it MUST be called before the page's first navigation.
 */
export async function installActivityKeepAlive(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { __activityKeepAlive?: number; __keepAlivePaused?: boolean };
    if (w.__activityKeepAlive) return;
    w.__keepAlivePaused = false;
    w.__activityKeepAlive = window.setInterval(() => {
      // Honours the SAME `__keepAlivePaused` flag MonitoringPage's own copy of
      // this keep-alive defines, so MonitoringPage.pauseActivityKeepAlive()
      // works on a page installed from here too. Without it that pause was a
      // silent no-op: a page set up by RbacFixture would keep dispatching
      // synthetic mousemoves through the MUI analog time picker, whose clock
      // hand then never settles for Playwright's stability check — so
      // setTimeOfCall() burns its whole timeout without ever clicking. Same
      // failure MonitoringPage's own comment documents; the two implementations
      // had simply drifted apart.
      if (w.__keepAlivePaused) return;
      const opts: MouseEventInit = {
        bubbles: true,
        cancelable: true,
        clientX: 5 + Math.floor(Math.random() * 40),
        clientY: 5 + Math.floor(Math.random() * 40),
      };
      document.dispatchEvent(new MouseEvent('mousemove', opts));
      window.dispatchEvent(new MouseEvent('mousemove', opts));
      document.dispatchEvent(new PointerEvent('pointermove', opts));
    }, 2000);
  });
}
