import { defineConfig, devices } from '@playwright/test';
import { defineBddConfig } from 'playwright-bdd';
import * as os from 'os';
import * as dotenv from 'dotenv';
import { MAX_RBAC_SLOTS } from '../utils/rbacSlot';
dotenv.config();

const testDir = defineBddConfig({
  featuresRoot: '..',
  features: '../features/**/*.feature',
  steps: ['../steps/**/*.ts', '../fixtures/**/*.ts'],
  outputDir: '../.features-gen'
});

const baseURL = process.env.BASE_URL || 'https://example.com';

const parsePositiveInteger = (value: string | undefined): number | undefined => {
  if (value === undefined || value.trim() === '') {
    return undefined;
  }

  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
};

const parseNonNegativeInteger = (value: string | undefined): number | undefined => {
  if (value === undefined || value.trim() === '') {
    return undefined;
  }

  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : undefined;
};

const getWorkers = () => {
  const workers = parseNonNegativeInteger(process.env.PARALLEL);
  return workers === undefined ? undefined : (workers === 0 ? 1 : workers);
};

/**
 * How many MFA feature files may run at once, by default.
 *
 * Six, because that is the number of DISTINCT MFA accounts (MFA_EMAIL, the four
 * pool accounts, and the throwaway the rate-limit scenarios provision). A
 * seventh concurrent scenario would necessarily share an account with one
 * already running and simply block on its lock, so more buys nothing.
 */
const DEFAULT_MFA_WORKERS = 6;

const configuredWorkers = getWorkers();
const explicitMfaWorkers = parsePositiveInteger(process.env.MFA_WORKERS);

/**
 * Playwright's OWN default worker count, reproduced so the RBAC project can be
 * clamped against it.
 *
 * Needed because `workers: undefined` is not a number this config can compare -
 * and the RBAC project is the one project that MUST know its own width up front
 * (see rbacWorkers below).
 */
const defaultWorkers = Math.max(1, Math.floor(os.cpus().length / 2));

const explicitRbacWorkers = parsePositiveInteger(process.env.RBAC_WORKERS);

/**
 * How wide the RBAC project goes WITHOUT being told - and the number is small on
 * purpose.
 *
 * MEASURED 2026-09-02, and this is the correction to a default that followed the
 * CPU count: a run that came out at eight workers failed with refused logins
 * (`the login form is still on screen, so the credential was refused`) and 60s
 * `Timed out ... waiting for MFA code email` timeouts. Neither is a CPU problem.
 * Every worker's QA session costs ONE login, and that login answers an EMAIL MFA
 * challenge over IMAP; a cold slot costs several more logins while its account is
 * provisioned and activated. The team's own documented cap on `POST /auth/login`
 * is 5 per 15 minutes, and the mailbox is this suite's most failure-prone
 * dependency.
 *
 * So the binding constraint is the AUTH BUDGET, not the machine, and a
 * twenty-core laptop must not read as permission to open ten sessions. Three is
 * comfortably inside the cap while still cutting the area's wall clock to about
 * a third.
 *
 * `RBAC_WORKERS` overrides this deliberately and is clamped only by
 * MAX_RBAC_SLOTS - raise it once the slots it needs are already provisioned,
 * because a COLD run at that width is what spends the budget.
 */
const DEFAULT_MAX_RBAC_WORKERS = 3;

/**
 * Workers for the `chromium-rbac` project - i.e. how many QA identities the RBAC
 * area will use.
 *
 * Still DERIVED FROM THE THREAD COUNT rather than pinned, because each worker
 * provisions its own QA role + user LAZILY (utils/rbacSlot.ts): a `PARALLEL=2`
 * run creates two, and raising the count later creates the extra ones on demand.
 * That laziness is what makes following the machine safe at all - the accounts
 * are permanent (this app cannot delete a user), so they must be created on
 * proof of need rather than up front. It is now additionally capped by the auth
 * budget above.
 *
 * Clamped to MAX_RBAC_SLOTS, and that clamp is load-bearing rather than tidy: a
 * slot beyond it would have no per-slot note seeded on the shared reference
 * patient, so "Special Notes -> Edit Notes" would fail on that worker alone and
 * read as an app defect. fixtures/RbacFixture.ts throws if a worker ever escapes
 * this clamp, so the two cannot drift apart silently.
 */
const rbacWorkers =
  Number.isFinite(explicitRbacWorkers as number) && (explicitRbacWorkers as number) > 0
    ? Math.min(MAX_RBAC_SLOTS, explicitRbacWorkers as number)
    : Math.min(MAX_RBAC_SLOTS, DEFAULT_MAX_RBAC_WORKERS, configuredWorkers ?? defaultWorkers);

/**
 * Workers for the `chromium-mfa` project.
 *
 * PARALLEL WINS WHEN IT IS SET. An earlier version raised the global ceiling to
 * max(PARALLEL, 6) so this project could always have six - which meant
 * `PARALLEL=1` silently still produced six MFA workers. A knob that quietly
 * ignores the value it is given is worse than no knob, so PARALLEL now caps this
 * project like every other.
 *
 * Set `MFA_WORKERS` to override that cap deliberately - e.g. `PARALLEL=1
 * MFA_WORKERS=6` to keep the rest of the suite serial while MFA still runs a
 * file per worker.
 */
const mfaWorkers =
  Number.isFinite(explicitMfaWorkers as number) && (explicitMfaWorkers as number) > 0
    ? (explicitMfaWorkers as number)
    : configuredWorkers === undefined
      ? DEFAULT_MFA_WORKERS
      : Math.min(configuredWorkers, DEFAULT_MFA_WORKERS);

/**
 * The GLOBAL cap is a ceiling every project sits under - a project's own
 * `workers` can only narrow it, never exceed it - so it has to admit the widest
 * project, which is MFA.
 */
const globalWorkers =
  configuredWorkers === undefined ? undefined : Math.max(configuredWorkers, mfaWorkers, rbacWorkers);

/**
 * How many times a failed test is retried before it is reported as failed.
 *
 * THREE, and it covers EVERY failure Playwright sees, not only timeouts. The
 * suite runs against one shared live staging app, so a slice of any full run's
 * failures is environment weather rather than defects - measured 2026-08-29: of
 * 35 failures, ~13 were staging being slow or unreachable for a stretch
 * (net::ERR navigations, downloads that never started, option lists outliving
 * their waits). Those recover on a re-run, and three attempts covers a blip
 * that outlasts one.
 *
 * The numbers stay honest at any count. Playwright reports a test that passed
 * on a retry as "flaky", counted SEPARATELY from "passed" - both custom
 * reporters key on `test.outcome()`, so they inherit that distinction for free
 * (see configs/verifyLogReporter.ts and configs/pdfReportReporter.ts) - and a
 * deterministic failure fails all four attempts and is still reported failed.
 *
 * Know what an attempt COSTS before raising this, because the cost is not
 * uniform. A retry starts a fresh context, so a scenario whose session has
 * lapsed pays a full credentials + MFA login; where that account answers with
 * Email Verification rather than Authenticator, that is a 20-60s IMAP poll
 * against this suite's most failure-prone dependency. So a retry can fail on
 * the mailbox for reasons unrelated to what it was retrying, and a "flaky"
 * verdict deserves a look at WHICH step failed on the retry before it is
 * written off as weather. Wall clock scales too: a genuinely broken scenario
 * now runs four times, at up to the per-project `timeout` each.
 *
 * Applies to `setup` and `chromium`, which inherit this top-level value. The
 * other three projects are each capped at 1 for their own reasons - see
 * MUTATING_PROJECT_RETRIES and RBAC_RETRIES.
 */
const DEFAULT_RETRIES = 3;

/**
 * The retry ceiling for the two projects whose scenarios MUTATE something a
 * retry cannot take back: `chromium-serial` and `chromium-mfa`.
 *
 * Both sat at 0 before this. ONE is a deliberate middle ground rather than an
 * oversight - it still converts genuine staging weather into green, at twice
 * the cost below instead of four times.
 *
 * What an extra attempt re-spends in each:
 *   - chromium-mfa: every scenario logs in and answers an MFA challenge, and
 *     the seven files share a pool of six accounts. The team's documented
 *     per-account caps are 5 logins / 15 min, 5 `verify-login` / 15 min and 5
 *     MFA verifies / hour; attempts come straight out of that budget. An
 *     account drained by one scenario's retries then fails EVERY LATER scenario
 *     holding the same account with "Too many requests" - red rows that say
 *     nothing about the app. That cascade is why the rate-limit scenarios were
 *     given a dedicated account in the first place (see utils/mfaAccounts.ts).
 *   - chromium-serial: Invoice_Serial's scenarios read a shared live number
 *     (the reference clinic's aggregate Credit Balance), mutate it, then assert
 *     the DIRECTION of change. A retry re-runs the mutation, and this app has no
 *     cleanup path - so each extra attempt permanently drifts the baseline every
 *     other Invoice scenario reads.
 */
const MUTATING_PROJECT_RETRIES = 1;

/**
 * `chromium-rbac`'s ceiling, and the reason is what a SECOND attempt BUYS here
 * rather than what it costs elsewhere.
 *
 * A scenario in that project is one whole permission CONFIGURATION: revoke a
 * category, wait for the revocation to reach the QA session, then run ~76 checks
 * across most of the app. Warm, that is 2-6 minutes; cold, the project's own
 * 40-minute `timeout` applies PER ATTEMPT.
 *
 * Its characteristic failure is a permission MISMATCH, raised with
 * `expect.soft()` so the sweep keeps going and reports every observation
 * (utils/rbacSweepReport.ts). That mismatch is the area's OUTPUT, not an
 * accident, and it is deterministic: re-running the configuration reproduces an
 * identical list. MEASURED 2026-09-04 - a single soft-assertion failure makes
 * Playwright re-run the ENTIRE scenario body, so at DEFAULT_RETRIES a tier that
 * legitimately reports findings spends four times its wall clock re-deriving
 * what attempt 0 already knew.
 *
 * One retry still covers the class that says nothing about a permission: auth
 * and environment weather during the QA session's own login, measured
 * 2026-09-02 as `read ECONNRESET` from the IMAP connection, `Timed out ...
 * waiting for MFA code email`, and staging refusing a login. Those land as red
 * rows in a PERMISSION report - the one thing this area must not do - and they
 * clear on a single retry.
 *
 * If the re-run of a deterministic finding ever needs to go away entirely, the
 * fix is to gate the retry on the failure CLASS (soft-assertion mismatch vs
 * thrown transient), not to lower this to 0 - that would put the auth weather
 * back into the permission report.
 */
const RBAC_RETRIES = 1;

const explicitRetries = parseNonNegativeInteger(process.env.RETRIES);

/**
 * `RETRIES` overrides the standard count, and it can LOWER the mutating
 * projects without being able to raise them.
 *
 * That asymmetry is the point rather than an accident. `RETRIES=0` is the
 * normal way to debug a real failure without waiting out three re-runs, and it
 * has to reach every project to be useful. Raising it must NOT reach them,
 * because their ceiling is a property of the app's own rate limits and of live
 * data nothing can clean up - not a preference. If that ceiling genuinely needs
 * to move, edit MUTATING_PROJECT_RETRIES above, where the reasoning sits.
 */
const retries =
  Number.isFinite(explicitRetries as number) && (explicitRetries as number) >= 0
    ? (explicitRetries as number)
    : DEFAULT_RETRIES;
const mutatingRetries = Math.min(retries, MUTATING_PROJECT_RETRIES);
const rbacRetries = Math.min(retries, RBAC_RETRIES);

const config = defineConfig({
  // Generous enough to cover a full login (including the MFA email poll,
  // which alone can take up to 60s) plus form-filling with dropdowns/date
  // pickers. The monitoring care-code scenarios are the heaviest: admin
  // creates a patient + THREE programs in one context, then the nurse monitors
  // each program (open form, date/time pickers, submit) and dual-verifies —
  // well beyond the earlier 240s budget. This is a ceiling, not a fixed wait,
  // so lighter scenarios still finish fast.
  timeout: 600_000,
  // Validates required .env vars before any project/worker starts — see
  // configs/globalSetup.ts for why this isn't just top-level code in this
  // file (bddgen loads this same config and must not trip it).
  globalSetup: require.resolve('./globalSetup'),
  testDir,
  // Three attempts after the first failure - see DEFAULT_RETRIES above for what
  // that buys and what each attempt costs. Overridable with `RETRIES`.
  //
  // This is the value `setup` and `chromium` use, since neither pins its own;
  // the other three projects set `retries` explicitly further down. It is also
  // what makes `trace: 'on-first-retry'` below produce traces at all.
  //
  // NOT split by CI any more. It used to read `process.env.CI ? 2 : 1`, on the
  // reasoning that CI tolerates more re-runs than a laptop does; but the failure
  // class being retried here is the shared staging app's weather, which does not
  // care where the runner is. One number, one behaviour to reason about, and
  // `RETRIES` covers a run that wants fewer.
  //
  // One retry hazard worth knowing, and the count does not change it: the app
  // blanks its content region around `POST /api/auth/refresh-token` (see
  // FAILING-SCENARIOS.md R-14). That is exactly the transient this converts into
  // "flaky" rather than "failed".
  retries,
  // playwright-bdd compiles an entire .feature file into one generated spec
  // file, so its scenarios are sibling tests in a single describe block —
  // Playwright's default only parallelizes across separate files, so
  // without this they'd all run serially in one worker regardless of the
  // `workers` setting below.
  fullyParallel: true,
  workers: globalWorkers,
  use: {
    headless: (process.env.PWDEBUG && process.env.PWDEBUG !== '0' && process.env.PWDEBUG !== 'false') ? false : (process.env.HEADLESS === '0' || process.env.HEADLESS === 'false' ? false : true),
    baseURL,
    // Bounds a SINGLE action (click/fill/press/…). Without it Playwright leaves
    // actions unlimited and they inherit the 600s test timeout above —
    // measured: a click on a disabled button retried for 44.8s of a 45s test
    // budget and then failed as "Test timeout exceeded", naming the scenario
    // rather than the element. That is the worst possible failure mode here,
    // because this app is full of MUI portals whose invisible backdrops cover
    // the control underneath: the real cause is "something is layered over
    // this button", and a test-level timeout hides it AND burns ten minutes
    // per occurrence.
    //
    // 30s is Playwright's own conventional per-action default and is far more
    // than any real interaction in this suite needs. It shortens nothing that
    // already exists: every waitFor() in the repo passes an explicit timeout,
    // and an explicit per-call timeout always wins over this default.
    //
    // Deliberately NOT paired with `navigationTimeout` — page loads against the
    // shared staging app are legitimately slow and are already bounded by the
    // test timeout.
    actionTimeout: 30_000,
    screenshot: 'only-on-failure',
    trace: 'on-first-retry',
    video: 'retain-on-failure'
  },
  projects: [
    {
      name: 'setup',
      testDir: './',
      testMatch: 'auth.setup.ts',
    },
    {
      // Matches features/Parallel/** POSITIVELY rather than excluding
      // features/Serial/**. Both express the same split today, but an
      // exclude-list defaults to opting new work IN: add a top-level
      // features/<Something>/ and every scenario under it silently joins this
      // fullyParallel project, which is the wrong default for a suite running
      // against one shared live backend — a scenario that needed serial
      // isolation would run concurrently and fail intermittently, blaming the
      // app. Matching on Parallel/ makes the placement decision explicit: a
      // new folder runs nowhere until it is deliberately wired to a project,
      // which surfaces as "my scenarios didn't run" rather than as flake.
      // See the `chromium-serial` project below for what Serial/ is for.
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
      dependencies: ['setup'],
      testMatch: '**/features/Parallel/**',
      // Pinned rather than inherited: the global cap above is now raised to let
      // chromium-mfa have its workers, and this project must keep honouring
      // PARALLEL exactly as it did before that.
      workers: configuredWorkers,
    },
    {
      // Scenarios that read a "before" value on some SHARED live resource
      // (e.g. Bytecorp Clinic's aggregate Credit Balance — see
      // features/Serial/Invoice_Serial.feature), mutate it, then read an
      // "after" value to assert a DIRECTION of change. Running that
      // before/mutate/after sequence among the rest of the fullyParallel
      // suite lets a sibling scenario's own mutation of the SAME shared
      // number land in the window between the two reads and flip the
      // observed result — measured live 2026-08-03. Move a scenario into
      // features/Serial/ to run it here instead of trying to fix this with
      // ad-hoc locking or tag-based `--grep` filtering (both tried first;
      // a plain folder gives the same isolation with a much more visible
      // "this scenario is special" signal than a tag buried in the file).
      //
      // The RBAC area USED to live here, for what looked like the same reason:
      // every scenario mutated the ONE shared QA role's permissions and then
      // read back what the QA user could reach, so serial execution removed
      // the need to reason about lock contention. It has moved to
      // `chromium-rbac` below - the shared role was the actual problem and it
      // is gone, so serialising the whole area was paying an hour of wall
      // clock to work around a fixture design rather than a real constraint.
      //
      // `fullyParallel: false` + `workers: 1` means every scenario in this
      // project runs alone, one at a time, with nothing else in this
      // project touching the same live app state concurrently.
      //
      // Deliberately NOT wired up via `dependencies: ['chromium']` to force
      // "runs after chromium" — Playwright only runs a dependent project if
      // EVERY test in its dependencies passed (see
      // node_modules/playwright/lib/runner/index.js's `hasFailedDeps`
      // check), so a single unrelated failure anywhere in the large
      // `chromium` project would silently skip this entire project instead
      // of running it. See the `test` npm script instead: it invokes this
      // project in a SEPARATE `playwright test` call, after `chromium`,
      // regardless of `chromium`'s outcome.
      name: 'chromium-serial',
      use: { ...devices['Desktop Chrome'] },
      dependencies: ['setup'],
      testMatch: '**/features/Serial/**',
      // MFA moved out to its own project (below): it is the one area under
      // Serial/ whose scenarios are isolated by an ACCOUNT lock rather than by
      // being the only thing running, so it no longer needs a whole-project
      // serialisation. Everything else here still does.
      // MFA and RBAC both moved out to projects of their own: each is isolated
      // by something finer than "nothing else is running" (an account lock for
      // MFA, a per-worker QA role for RBAC), so neither needs a whole-project
      // serialisation any more. Everything left here still does.
      testIgnore: ['**/features/Serial/MFA/**', '**/features/Serial/RBAC/**'],
      fullyParallel: false,
      workers: 1,
      // ONE retry (MUTATING_PROJECT_RETRIES), where the rest of the suite takes
      // three - and where this project took NONE until 2026-09-04.
      //
      // The old reasoning was sound and is only half-retired. Invoice_Serial's
      // three scenarios read a shared live number (the reference clinic's
      // aggregate Credit Balance), mutate it, then assert the DIRECTION of
      // change; a retry re-runs the mutation, and this app has no cleanup path,
      // so every extra attempt permanently drifts the baseline the other Invoice
      // scenarios read. That is a real cost and it is why the count is capped
      // here rather than following DEFAULT_RETRIES.
      //
      // What zero got wrong is the other side of the ledger: it also meant a
      // transient that says nothing about invoices - a slow grid, the token
      // refresh blanking the app shell - landed as a hard failure on a
      // before/mutate/after assertion that would have passed on a second run.
      // One attempt buys that back at 2x the drift instead of 4x.
      //
      // `RETRIES` can lower this (RETRIES=0 restores the old behaviour for a
      // debugging run) but not raise it - see the constant's own comment.
      retries: mutatingRetries,
    },
    {
      // The RBAC permission sweep - ONE SCENARIO PER PERMISSION CATEGORY,
      // running in parallel, each worker on its own QA role and user.
      //
      // ## What this project replaced
      //
      // The area used to be two enormous scenarios in `chromium-serial`, each
      // looping over every configuration and banking every observation to
      // throw ONCE at the end. That was right about not stopping at the first
      // mismatch and wrong about everything else:
      //
      //   - the Playwright report had one red row per TIER whose error text was
      //     a truncated blob, so "which permission is failing?" could not be
      //     answered from the report at all;
      //   - every configuration queued behind every other one, because they all
      //     reconfigured a single shared QA role, so the area was a ~1-2 hour
      //     serial tail on any full run.
      //
      // Both are fixed at the source. Each worker owns its own QA role + user,
      // keyed by Playwright's `parallelIndex` (utils/rbacSlot.ts) and
      // provisioned lazily, so there is no shared role to serialise on; and
      // each configuration is its own scenario, with a named report node and a
      // soft assertion per individual permission (utils/rbacSweepReport.ts).
      //
      // `fullyParallel: true` is required, not incidental: playwright-bdd
      // compiles a whole .feature file into sibling tests in ONE spec, so
      // without it a 13-row Scenario Outline would run on a single worker and
      // the breakdown would buy nothing.
      //
      // The feature files stay under features/Serial/ purely to keep the
      // execution-mode folders meaning what they already mean - "not part of
      // the shared fullyParallel pool" - exactly as features/Serial/MFA/ does
      // for `chromium-mfa`. This project's own `workers` is what governs its
      // width.
      name: 'chromium-rbac',
      use: { ...devices['Desktop Chrome'] },
      dependencies: ['setup'],
      testMatch: '**/features/Serial/RBAC/**',
      fullyParallel: true,
      workers: rbacWorkers,
      // Sized for the COLD path, not the warm one. A warm scenario takes ~2-6
      // minutes; but on an environment that has never run this area, the first
      // worker to arrive provisions the shared reference patient (patient + Add
      // Program wizard + two clinic tags + a form + the analog time picker + a
      // note per slot, ~15 minutes) while every other worker waits on the
      // shared-fixture lock inside its own fixture setup - and fixture setup
      // counts against the test timeout. A smaller ceiling would fail every
      // waiting scenario on a cold run and blame the app.
      //
      // If cold runs ever become routine, the cleaner fix is a dedicated setup
      // project that provisions before this one rather than a bigger ceiling
      // here; the on-demand path has to stay regardless, since testData/ is
      // gitignored and no fresh clone has any of these records.
      timeout: 2_400_000,
      // ONE retry (RBAC_RETRIES), not the suite's three - and unlike the other
      // two capped projects the reason is what a second attempt BUYS, not what
      // it costs. See the constant for the measurement; the short version is
      // that a scenario here is one whole permission configuration (~76 checks,
      // 2-6 minutes warm) whose characteristic failure - a soft-assertion
      // permission MISMATCH - is this area's output and is deterministic, so
      // re-running it reproduces an identical list.
      //
      // The one retry is for the failure class that says nothing about a
      // permission: auth and environment weather during the QA session's own
      // login (`read ECONNRESET`, `Timed out ... waiting for MFA code email`,
      // staging refusing a login, all measured 2026-09-02). Left at 0 those land
      // as red rows in a PERMISSION report, which is the one thing this area
      // must not do. Playwright reports a passed retry as "flaky", separately
      // from "passed", so the numbers stay honest either way.
      //
      // Worth pairing with the `timeout` above when reading a stalled run: that
      // ceiling is per ATTEMPT, so a scenario hanging on the cold path can hold
      // a worker for two times 40 minutes before it is reported.
      retries: rbacRetries,
    },
    {
      // MFA runs here instead of in `chromium-serial`, ONE FILE PER WORKER.
      //
      // It was only ever serial because every scenario drove the SAME account,
      // and these scenarios turn that account's MFA on and off — two of them at
      // once corrupt each other's state. That is no longer true: each
      // email-hungry feature file now owns its own account (see
      // getAccountForTags() in utils/mfaAccounts.ts), so the files are
      // genuinely independent and only the two that still share MFA_EMAIL
      // (authenticator-app and trusted-devices) ever contend.
      //
      // What makes this safe rather than hopeful is that the invariant is
      // enforced at runtime, not by scheduling: every @MFA scenario takes a
      // cross-process file lock on its ACCOUNT (utils/mfaAccountLock.ts) before
      // touching anything, so two scenarios sharing an account still serialise
      // exactly as they did before — they just wait on the lock instead of on
      // the whole rest of the suite. Adding a feature file that reuses an
      // existing account therefore costs correctness nothing; it only costs
      // that pair their parallelism.
      //
      // `fullyParallel: false` keeps each FILE's scenarios in order on one
      // worker — they share an account, so running them concurrently would only
      // queue them on the lock — while distributing the files themselves across
      // workers. Measured 2026-08-29: run time is dominated by the single
      // slowest file (recovery-codes, ~10.5m) rather than by their sum (48.6m).
      //
      // `workers: 6` is the number of distinct MFA accounts, not a guess: more
      // workers cannot help, because a 7th concurrent scenario would necessarily
      // share an account with one already running and block on its lock.
      name: 'chromium-mfa',
      use: { ...devices['Desktop Chrome'] },
      dependencies: ['setup'],
      testMatch: '**/features/Serial/MFA/**',
      fullyParallel: false,
      workers: mfaWorkers,
      // ONE retry (MUTATING_PROJECT_RETRIES), where the rest of the suite takes
      // three - and where this project took NONE until 2026-09-04.
      //
      // This is the project the cap exists for. Every scenario here logs in and
      // answers an MFA challenge, and the seven files share a pool of six
      // accounts; the documented per-account caps are 5 logins / 15 min, 5
      // `verify-login` / 15 min and 5 MFA verifies / hour, so each attempt comes
      // straight out of a budget the app enforces. An account drained by one
      // scenario's retries fails EVERY LATER scenario holding that same account
      // with "Too many requests" - a cascade of red rows that say nothing about
      // the app, and the reason the @RateLimit scenarios were given a dedicated
      // account of their own (utils/mfaAccounts.ts).
      //
      // Zero was over-corrected all the same: it meant a mailbox drop mid-poll
      // (measured 2026-08-29 - the ImapFlow connection dies after ~2 minutes)
      // failed the scenario outright, which is the most common failure in this
      // area and the one least likely to be about MFA. One attempt covers that
      // while keeping the budget spend bounded.
      //
      // So when an MFA scenario reports "Too many requests", check whether an
      // earlier scenario on the same account retried before reading it as an app
      // finding. `RETRIES=0` restores the old no-retry behaviour.
      retries: mutatingRetries,
    }
  ],
  reporter: [
    ['list'],
    ['html', { outputFolder: 'reports/playwright-report', open: 'never' }],
    // After the run, reprints each failed scenario's `[Verify]` assertion log
    // lines under a bannered heading - see configs/verifyLogReporter.ts.
    ['./verifyLogReporter.ts'],
    // Renders a client/PM-facing PDF summary (pass/fail charts, per-area
    // breakdown, plain-English failure reasons) to reports/Test-Summary-Report.pdf
    // - see configs/pdfReportReporter.ts for how it merges across the four
    // separate `playwright test` invocations `npm test` runs.
    ['./pdfReportReporter.ts']
  ]
});

export default config;
