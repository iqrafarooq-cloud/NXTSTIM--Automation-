import { validateRequiredEnv } from '../utils/envCheck';
import { startSessionRefresher } from '../auth/sessionRefresher';

// Runs once, before Playwright starts any project/worker — including the
// `setup` project itself. Deliberately wired in via the `globalSetup` config
// field rather than at playwright.config.ts's top level: `npx bddgen` also
// loads that same config file to discover features/steps, and bddgen needs
// none of these runtime credentials, so the check must not run just because
// the config module was imported — only when Playwright actually executes a
// run.
//
// It is also the one place in the suite that runs exactly once, in the process
// that outlives every worker, which is what makes it the right owner of the
// session refresher (auth/sessionRefresher.ts): a single writer keeping every
// saved session's tokens fresh for the whole run, so no scenario ever pays a
// credentials + MFA login just because it started late.
//
// The returned function is Playwright's global TEARDOWN hook (verified against
// playwright 1.61.1: the runner calls a function returned from globalSetup once
// the run finishes), so the refresher is stopped cleanly rather than left to be
// killed with the process.
export default function globalSetup(): () => void {
  validateRequiredEnv();
  return startSessionRefresher();
}
