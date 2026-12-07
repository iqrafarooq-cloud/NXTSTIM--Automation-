# NXTSTIM Test Automation Suite (Playwright + playwright-bdd + TypeScript)

End-to-end UI test suite for the NXTSTIM app, built using:

- Playwright (test runner + browser automation)
- playwright-bdd (Cucumber/Gherkin syntax on top of Playwright Test)
- TypeScript
- Page Object Model, one class per feature area (not per screen/modal)

The suite runs against a **real, shared, live staging app**, not an isolated per-test backend.
That shapes several conventions (serial-only scenarios, tolerant count assertions, per-account
locking, etc.) — see [`CLAUDE.md`](CLAUDE.md) for the full set of repo conventions before adding
or porting tests. This README is the quick-start; CLAUDE.md is the deep reference.

---

## Folder Structure

```
.
├── features/
│   ├── Parallel/         # Runs in the `chromium` project (fullyParallel, workers = PARALLEL)
│   │   ├── Clinic/
│   │   ├── Invoice/
│   │   ├── Monitoring/
│   │   ├── Patient_Managemnt/   # folder name typo is intentional — don't "fix" it, see CLAUDE.md
│   │   ├── Reports/
│   │   ├── "Reset Password"/
│   │   ├── Roles/
│   │   └── Users/
│   └── Serial/           # Never fullyParallel — see "Playwright projects" below
│       ├── Invoice/       # e.g. Invoice_Serial.feature — before/mutate/after checks on shared state
│       ├── MFA/           # its own `chromium-mfa` project, one file per worker/account
│       └── RBAC/          # its own `chromium-rbac` project, one QA role+user per worker
├── steps/                # Step definition files (playwright-bdd), one per feature area
├── pages/                # Page Object classes, one class per feature area
├── fixtures/              # Playwright fixtures, one per feature area, merged in fixtures/merge.ts
├── utils/                # Small single-purpose helpers + committed reference data (*.data.ts)
├── auth/                 # Session persistence (sessionStore.ts) + saved session/MFA JSON (gitignored)
├── configs/              # playwright.config.ts, auth.setup.ts, globalSetup.ts, bddgen-mfa.config.ts
├── testData/             # Input/reference files used in tests — ENTIRELY GITIGNORED, see below
├── scripts/              # Ad-hoc one-off recon scripts used while building page objects — gitignored
├── tools/                # Local-only helper scripts (local-files-archive.ts) — gitignored, see below
├── evidence/             # Ad-hoc captured screenshots/output from manual runs — gitignored
├── .features-gen/        # Playwright specs generated from .feature files (auto-created, gitignored)
├── reports/              # Test execution reports (auto-created, gitignored)
├── .env.example          # Authoritative list of every env var the suite reads (committed)
├── .env                  # Your actual environment variables (gitignored, not committed)
└── package.json
```

A folder placement under `features/` is not cosmetic — `configs/playwright.config.ts` matches
projects by folder, not by tag, and a new top-level `features/<Something>/` runs in **no**
project until it's deliberately wired up (see below). That surfaces as "my scenarios didn't run"
rather than as intermittent flake, which is the point.

---

## Playwright projects

Four `chromium*` projects, each depending on the `setup` project (`configs/auth.setup.ts`,
which provisions every role's session up front) and matched by folder:

| Project | Matches | Workers | Why |
|---|---|---|---|
| `chromium` | `features/Parallel/**` | `PARALLEL` env (unset = Playwright's own default) | Normal `fullyParallel` suite — the bulk of the scenarios |
| `chromium-serial` | `features/Serial/**` except `Serial/MFA/**` and `Serial/RBAC/**` | 1 | Scenarios that read a "before" value on one shared live resource (a clinic's Credit Balance), mutate it, then read an "after" value — running that alongside anything else touching the same state can flip the observed result |
| `chromium-rbac` | `features/Serial/RBAC/**` | `RBAC_WORKERS` ?? `PARALLEL` ?? half the cores, capped at 8 | One scenario per permission category, run in parallel. Each worker owns its OWN QA role + user, keyed by Playwright's `parallelIndex` and provisioned lazily (`utils/rbacSlot.ts`), so there is no shared role to serialise on. Its `timeout` is 40 min because a cold environment's first worker provisions the shared reference patient inside fixture setup while the others wait on the lock |
| `chromium-mfa` | `features/Serial/MFA/**` | 6 (one per distinct MFA account) | Each feature file owns its own MFA-enabled account, locked cross-process (`utils/mfaAccountLock.ts`), so files run concurrently even though a shared account still serialises through the lock |

`chromium-serial`, `chromium-rbac` and `chromium-mfa` all run with `retries: 0` — retrying a scenario that just
spent a shared account's rate-limit budget or mailbox window only re-measures the exhaustion, not
the app. `chromium` inherits the suite-wide default (`retries: 1`, `2` on CI) — the shared
staging app has a measured background rate of transient failures (slow/unreachable navigations,
etc.) that one retry converts from "failed" into an honestly-reported "flaky".

---

## Requirements

| Dependency | Version / Notes |
|-----------|----------------|
| Node.js   | v18+ recommended |
| npm       | included with Node |
| Playwright browsers | installed via command below |

---

## Installation & Setup

**Clone the repository:**

```bash
git clone <repo-url>
cd <repo-folder>
```

**Install dependencies (this also installs Playwright browsers via the `prepare` script):**

```bash
npm install
```

If browsers ever need reinstalling on their own (e.g. after a Playwright version bump):

```bash
npx playwright install
```

On Linux CI or a fresh build agent, prefer this instead — it also installs missing OS-level
Playwright dependencies:

```bash
npm run playwright:install
```

### Environment Variables

**[`.env.example`](.env.example) is the authoritative, committed list of every variable the
suite reads** — copy it to `.env` and fill in real values; `.env` itself is gitignored. Each
variable's default (if any) is documented inline there, so treat that file as the source of
truth rather than this section if the two ever disagree. Roughly, you'll need:

- **Target**: `BASE_URL`.
- **Runner behavior** (all optional): `HEADLESS`, `PWDEBUG`, `PARALLEL`, `USER_TYPE`.
- **Role accounts**: `ADMIN_EMAIL`/`ADMIN_PASSWORD`, `SUPERVISOR_EMAIL`/`SUPERVISOR_PASSWORD`,
  `NURSE_EMAIL`/`NURSE_PASSWORD` — each a "+"-alias of one real inbox.
- **Mailbox (IMAP)**: `IMAP_HOST`/`IMAP_PORT`/`IMAP_SECURE`, `MAILBOX_EMAIL`/`MAILBOX_PASSWORD` —
  IMAP always authenticates as the base mailbox; the role is resolved by which alias a message
  was addressed to.
- **Sessions** (optional): a saved session is trusted until its own refresh token expires (12h
  from login) and is KEPT ALIVE for the whole run rather than replaced as it ages, so a run
  normally performs one login per role no matter how long it takes.
  `SESSION_REFRESH_MINUTES` (default 10) is how often every session file's token is renewed —
  one `POST /api/auth/refresh-token` per session, owned by the runner process, invisible to test
  execution. `SESSION_MIN_ACCESS_RUNWAY_MINUTES` (default 5) is how much accessToken life a
  RESTORED session must have before a scenario may start on it; under that it is refreshed first.
  `SESSION_MAX_AGE_MINUTES` (unset — an optional hard cap) and
  `SESSION_EXPIRY_MARGIN_MINUTES` (default 15) round it out, plus `FORCE_FRESH_LOGIN`.
  `SESSION_TTL_MINUTES` and `SESSION_MIN_RUNWAY_MINUTES` are **superseded and no longer read**:
  they capped sessions at 15 minutes, which is the ACCESS token's life and not the session's, so
  every scenario starting later paid a full mailbox-polling MFA login. See CLAUDE.md's Auth
  section for the measurements.
- **Role MFA via TOTP** (optional, recommended): `ADMIN_TOTP_SECRET`,
  `NXT_NURSE_TOTP_SECRET`, `SUPERVISOR_TOTP_SECRET`. Where a role account is enrolled on
  Authenticator, its login generates the code locally instead of polling the mailbox. Enrol the
  account in the app's own Settings first — a secret set for an account still on Email
  Verification is detected and ignored, not an error.
- **MFA feature area** (`features/Serial/MFA/`): `MFA_EMAIL`/`MFA_PASSWORD`,
  `RATE_LIMIT_EMAIL`/`RATE_LIMIT_PASSWORD` (a deliberately separate throwaway account — see
  CLAUDE.md's MFA section for why), plus optional `MFA_TOTP_SECRET`/`RATE_LIMIT_TOTP_SECRET` for
  an Authenticator App enrolled by hand. **These must never be a role account** —
  `utils/mfaAccounts.ts` enforces that, because these scenarios toggle the acting account's MFA
  on and off and would corrupt the shared role session.
- **Tenant reference data**: `REFERENCE_CLINIC_NAME` (default `"Bytecorp Clinic"`) and
  `REFERENCE_SUPERVISOR_NAME` (default `"QA Automation"`) — the one long-lived clinic/provider
  several Invoice/Billing/Add-Program scenarios need pre-existing accumulated data on. A different
  environment/tenant should point these at its own equivalents.

> Login sessions are cached per role in `auth/<role>.session.json` (gitignored) so repeat runs
> reuse a valid session instead of repeating the full MFA email round trip. If auth ever misbehaves,
> delete the stale session file and re-run `npx playwright test --config configs/playwright.config.ts --project=setup`.

### Test Data

`testData/` holds reference/input files used by the suite (sample uploads, exported reference
sheets, generated cross-step handoff JSON). **The entire folder is gitignored** — a fresh clone
will not have any of these files. Load-bearing reference data that needs to be committed lives
in `utils/*.data.ts` instead (e.g. `utils/careCodeRules.data.ts`,
`utils/rolePermissionCatalogue.ts`); anything still only in `testData/` should be treated as
local-only until it's migrated.

### Handing off local-only state between machines

A fresh clone is missing everything gitignored, and several things in this repo genuinely need
to move with the code — `.env`, `testData/`'s reference workbooks, saved `auth/*.session.json`
logins, and a few root-level working notes CLAUDE.md points at. `tools/local-files-archive.ts`
packs exactly that set (everything `git status` reports as ignored or untracked, minus
`node_modules`/`.git`) into one zip:

```bash
npm run local:pack      # writes local-files.zip
npm run local:unpack    # restores it into a fresh clone
```

The archive contains live credentials and session tokens — move it over a private channel only,
never attach it to a PR/issue/public chat.

---

## Running Tests

Tests run in two steps: `bddgen` compiles the `.feature` files under `features/` (plus the step
definitions in `steps/`/`fixtures/`) into Playwright spec files under `.features-gen/`, then
`playwright test` executes them against the four projects described above.

**Full suite** — generates specs, then runs `chromium`, `chromium-serial`, `chromium-rbac`,
`chromium-mfa` in that order, exiting non-zero if any of the four fails:

```bash
npm test
```

**Just the parallel project** (`features/Parallel/**`):

```bash
npm run test:parallel-only
```

**Serial + RBAC + MFA only** (everything under `features/Serial/**`, i.e. `chromium-serial`,
then `chromium-rbac`, then `chromium-mfa`):

```bash
npm run test:serial-only
```

**Just the RBAC permission sweep** (`features/Serial/RBAC/**`):

```bash
npm run test:rbac-only
```

**MFA only** (`features/Serial/MFA/**`, six workers, one distinct account each):

```bash
npm run test:mfa-only
```

**Headed / debug variants** (still the full three-project run underneath):

```bash
npm run test:headed   # HEADLESS=0
npm run test:debug    # PWDEBUG=1, HEADLESS=0 — opens the Playwright Inspector
```

**Regenerate specs without running tests** (also reports any missing/ambiguous step
definitions, across the WHOLE suite):

```bash
npm run gen
```

**View the last HTML report:**

```bash
npm run test:report
```

Reports are saved to `reports/playwright-report/`. A custom reporter
(`configs/verifyLogReporter.ts`) also reprints every failed scenario's `[Verify] Expected/Actual`
log lines under a bannered heading at the end of the run.

**Run a single feature file** (generate first, then point Playwright at its generated spec):

```bash
npx bddgen --config configs/playwright.config.ts
npx playwright test --config configs/playwright.config.ts .features-gen/<path-to-generated-spec>
```

**Lint:**

```bash
npm run lint
```

### CI Execution

```bash
npm run test:ci
```

This is currently equivalent to `npm test`.

---

## Adding New Tests

**Read [`CLAUDE.md`](CLAUDE.md) first.** It captures this repo's page-object, fixture, step, and
feature-file conventions in detail — including several places where this suite deliberately
diverges from the "default" Playwright-BDD idiom (e.g. locators as zero-arg methods, not class
fields; one page-object class per feature area, not per screen). Following an existing feature
area's shape (e.g. `pages/ClinicPage.ts` + `steps/Clinic.ts` + `features/Parallel/Clinic/`) is
strongly preferred over inventing a new shape.

In short:

1. Create or extend a `.feature` file under `features/Parallel/<FeatureArea>/` — or
   `features/Serial/<FeatureArea>/` if the scenario reads a before/after value on shared live
   state (see "Playwright projects" above for the test). A file outside both trees generates a
   spec but never runs.
2. Add or extend step definitions in `steps/<FeatureArea>.ts` using `createBdd(test)` from
   `playwright-bdd`, where `test` comes from `fixtures/merge.ts`.
3. Add/reuse Page Object methods in `pages/<FeatureArea>Page.ts`. Keep locators and UI
   interaction logic there, not in steps.
4. If the feature area needs its own fixture, add `fixtures/<FeatureArea>Fixture.ts` and wire it
   into `fixtures/merge.ts`. Add any cross-step scenario state to the shared `PatientContext`
   type in `PatientFixture.ts` rather than inventing a parallel context type.
5. Run `npm run gen` to confirm `bddgen` exits 0 (no missing/ambiguous steps) for the **whole**
   suite, then `npx tsc --noEmit`, then run the new scenarios.

---

## Troubleshooting

| Issue | Solution |
|-------|----------|
| Browsers missing | `npx playwright install` |
| Report not generated | `npm run test:report` |
| Missing/ambiguous step definitions | `npm run gen` to see which steps are undefined or ambiguous |
| Environment variables missing | Check `.env` exists and matches `.env.example` |
| Auth/session errors, unexpected role/permissions | Delete the stale `auth/<role>.session.json` and re-run `npx playwright test --config configs/playwright.config.ts --project=setup` |
| An MFA scenario fails with "Too many requests" | The account's hourly verify budget is spent — see CLAUDE.md's MFA section; not necessarily an app defect |
| A fresh clone is missing `testData/` files or a working `.env` | See "Handing off local-only state between machines" above |

---

## Notes

- Each scenario runs in its own Playwright test, but role sessions (cookies/storage state) are
  cached and reused across runs via `auth/sessionStore.ts` — see Environment Variables above.
- Screenshots are captured on failure; traces are captured on first retry; video is retained on
  failure.
- `reports/` is auto-created before test execution.
- The suite is `fullyParallel` and runs against one shared, live staging app — data one scenario
  creates is visible to every other scenario/worker. See CLAUDE.md's "Shared live environment"
  section before writing any assertion that compares exact counts/snapshots across time.
