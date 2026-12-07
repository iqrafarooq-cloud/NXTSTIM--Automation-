# NXT-automation-test — repo conventions
**CRITICAL TOOL BOUNDARY:** Do NOT use the Playwright/Browser MCP for routine data creation tasks. Always use the pre-built internal automation scripts. Only use the browser MCP for QA testing or if a script explicitly fails and you want to know the cause of it OR you are trying to write new automation function of the POM and you need to know the selectors. Rather than wasting time and tokens on the tasks which are automated use the mcp for new things.

For browser automation, use the integrated-browser-mcp MCP tools (browser_navigate, browser_screenshot, etc.).

Playwright + TypeScript + `playwright-bdd` (Cucumber/Gherkin) end-to-end suite for the NXTSTIM
app. This file exists so a future session can extend or port automation into this repo without
re-reading every existing file first. Read this fully before adding a new feature area; it
captures conventions that are NOT obvious from any single file in isolation.

## RULE ZERO: use THIS repo's patterns, never your own defaults

**Everything below is mandatory, not advisory.** When writing or editing anything in `pages/`,
`fixtures/`, `steps/`, `features/` or `utils/`, follow the shape the existing files already use —
do NOT substitute a "standard"/textbook Playwright-POM idiom you'd otherwise reach for, even when
it is objectively defensible in the abstract. If a generic convention and this repo's convention
disagree, this repo's convention wins. If a genuinely new situation isn't covered here, copy the
closest existing file (`ClinicPage.ts` / `UsersPage.ts` for a list-heavy page object,
`MonitoringPage.ts` for cross-role work) rather than inventing a shape, and say in your response
which file you mirrored so the choice is reviewable.

**The pattern, in brief** (each point is expanded in the section named after it):

1. **Locators are private zero-arg methods, never class fields.**
   `private rows(): Locator { return this.page.locator('.MuiDataGrid-row') }` — NOT
   `private readonly rows = this.page.locator(...)`. Field-initialized locators are the single
   most common default-idiom slip; `ClinicPage.ts:55-60` is pre-existing legacy, not a model to
   copy (`InvoicePage.ts` was written that way from it and had to be converted).
2. **One class per FEATURE AREA**, containing list + form + modals + detail tabs, split by
   `// ===...===` banner sections. Never one class per screen/modal, never a `BasePage`.
   Constructor is always `constructor(private readonly page: Page) {}`.
3. **Assertions live on the page object as `verifyX()` methods**, each logging
   `[Verify] <field> — Expected: "…" Actual: "…"` BEFORE it throws — not as bare
   `if (!x) throw` inside the step file, and not as `expect()` chains in the step file.
4. **Steps are thin**: they call page-object methods, pass Cucumber-Expression params through, and
   at most wrap a `verifyX()` in `await expect(async () => …).toPass()`. No selectors in `steps/`.
5. **Selector priority is fixed**: role/aria/name → the app's own class hooks → MUI structural
   classes last. Every non-obvious choice carries a WHY comment marked `// confirmed live` or
   `// NOTE: best-guess`.
6. **One fixture file per feature area**, wired into `fixtures/merge.ts` via `mergeTests(...)` —
   never `.extend()` chaining. Cross-step scenario state goes on the ONE shared `PatientContext`
   type in `PatientFixture.ts`, never a new parallel context type.
7. **Feature files**: no user-story preamble, one `Background:` Given, every scenario tagged
   exactly `@Smoke`, named `Verify that <role> can <behavior>`, and near-duplicates collapsed into
   `Scenario Outline` + `Examples` rather than listed separately.
8. **Unique data comes from a `utils/createUniqueX.ts` factory**, never hardcoded literals.
9. **Load-bearing reference data goes in a committed `utils/*.data.ts`**, never `testData/`
   (that whole folder is gitignored — see Known repo quirks).
10. **Verify mechanically before saying it's done**: `npx tsc --noEmit` clean AND
    `npx bddgen --config configs/playwright.config.ts` exiting 0 for the WHOLE suite.

## Delegation: what goes to a Sonnet subagent, what stays on Opus

Work in this repo is routinely split across subagents to keep the lead's context small. The split
is by RISK, not by size: a wrong selector or a wrong assertion here costs a full live run to find,
so anything that has to be measured against the live app stays on the model doing the measuring.

- **Sonnet subagents (delegate freely):** writing `.feature` files to the conventions above,
  wiring step definitions over page-object methods that ALREADY exist, building `Examples` tables,
  writing header comments, mechanical renames, running `npx tsc --noEmit` / `npx bddgen` and
  reporting the output, harvesting a folder of the Testiny CSV into a digest, and reading an
  existing file to answer one specific question.
- **Opus (the lead, or an Opus subagent):** live DOM recon, any NEW page-object method whose
  selectors have not been confirmed live, anything touching the mailbox / provisioning / auth,
  triaging a live failure as test bug vs app finding, and every decision about what an assertion
  should say.
- **Never delegate the judgement, only the typing.** A subagent is given the measured facts it
  needs (the exact selector, the exact expected copy, the sheet's own `expected_results`) as part
  of its prompt. A subagent that has to GUESS a selector or an expected value will produce a
  confidently wrong assertion that passes review by eye, which is the failure mode this whole file
  exists to prevent.
- **Give a subagent the conventions it must follow, in its prompt.** It does not inherit this
  file's Rule Zero by osmosis: name the reference file it should mirror (`ClinicPage.ts`,
  `UsersPage.ts`, `MonitoringPage.ts`) and restate the non-negotiables it will otherwise get wrong
  (locators as private zero-arg methods, `verifyX()` with `[Verify]` logging, one Then block per
  scenario, `@Smoke` only).
- **The subagent's report is not the verification.** A subagent saying "tsc is clean" is a claim;
  the lead re-runs `npx tsc --noEmit` and `npx bddgen --config configs/playwright.config.ts` over
  the WHOLE suite before a package is called done, and re-runs the touched feature files live.
- **Sheet fidelity is the lead's job.** Every assertion must match what the source test case in
  `testData/Testiny-export-Testcases-NXTSTIM-*.csv` actually says. Use
  `node scripts/dump-testcases.js <id> [<id> ...]` (a real RFC4180 parse - the file has embedded
  newlines inside quoted fields, so a line-oriented read splits one case across several "rows")
  and paste the sheet's own `expected_results` into the subagent's prompt rather than paraphrasing
  it. Where the sheet's expected copy disagrees with the live app, the LIVE copy is asserted and
  the disagreement is recorded in the feature file's header comment.
  **Both halves of that workflow live in gitignored folders** - `.gitignore` excludes `scripts/`
  and `tools/` wholesale exactly as it does `testData/`, so a fresh clone has neither the dumper
  nor the CSV and must be given the Testiny export before any of this is reproducible. That is the
  same pre-existing gap quirk #2 records, not a new one; it is why the FINDINGS from the sheet and
  from recon are repeated in this file and in a committed `utils/*.data.ts`, and never left living
  only in an untracked script's output.

## Stack & how to run

- `@playwright/test` + `playwright-bdd` (Cucumber Expressions / Gherkin `.feature` files compiled
  to specs under `.features-gen/`, gitignored).
- `npm test` = `bddgen`, then FOUR separate `playwright test` invocations in order -
  `--project=chromium`, `chromium-serial`, `chromium-rbac`, `chromium-mfa` - exiting with the worst
  of the four. Separate invocations rather than Playwright `dependencies`, deliberately: a dependent
  project is skipped when ANY test in its dependency failed, so one unrelated failure in `chromium`
  would silently skip everything after it. Single-project shortcuts: `npm run test:parallel-only`,
  `test:serial-only`, `test:rbac-only`, `test:mfa-only`.
- `npm run gen` = just `bddgen` (regenerate specs after changing any step file — **required**,
  see Gotcha #1 below).
- **`.env.example` (committed) is the authoritative list of every variable the suite reads**, with
  each one's default spelled out - add a new variable there in the same commit that introduces it,
  or a fresh clone gets a silent default instead of a configuration error.
- Env vars via `.env` (gitignored): `BASE_URL`, `ADMIN_EMAIL`/`ADMIN_PASSWORD`,
  `SUPERVISOR_EMAIL`/`SUPERVISOR_PASSWORD`, `NURSE_EMAIL`/`NURSE_PASSWORD`, `MAILBOX_EMAIL`,
  `MAILBOX_PASSWORD`, `IMAP_HOST`/`IMAP_PORT`/`IMAP_SECURE`, `SESSION_REFRESH_MINUTES`,
  `SESSION_MIN_ACCESS_RUNWAY_MINUTES`, `ADMIN_TOTP_SECRET`/`NXT_NURSE_TOTP_SECRET`, `PARALLEL`,
  `MFA_WORKERS`, `RBAC_WORKERS` (per-project worker counts; `RBAC_WORKERS` is also the number of QA
  identities the RBAC area provisions - see that section),
  `RETRIES` (default 3, applied to every failure rather than only timeouts; it can LOWER the cap of 1
  on `chromium-mfa`/`chromium-serial`/`chromium-rbac` but never raise it - see
  `MUTATING_PROJECT_RETRIES` and `RBAC_RETRIES` in `configs/playwright.config.ts` for why the first
  two mutate something a retry cannot take back, and why an RBAC mismatch is deterministic so
  re-running its ~76-check configuration reproduces an identical list),
  `HEADLESS`, `PWDEBUG`, `FORCE_FRESH_LOGIN`, `REFERENCE_CLINIC_NAME`, `REFERENCE_SUPERVISOR_NAME`
  (see below), and for the MFA feature `MFA_EMAIL`/`MFA_PASSWORD`, `RATE_LIMIT_EMAIL`/
  `RATE_LIMIT_PASSWORD` plus optional `MFA_TOTP_SECRET`/`RATE_LIMIT_TOTP_SECRET` - the base32
  authenticator key for an account whose Authenticator MFA was enrolled by hand (the suite
  otherwise captures it from the setup screen and persists it in `auth/*.mfa.json`; a stored
  secret always wins over the env seed, so delete the store file after a manual re-enrol).
- **NO ADDRESS IS EVER HARDCODED - `MAILBOX_EMAIL` is the one knob that makes the suite run on
  somebody else's machine, and it is REQUIRED as of 2026-09-02.** Every account the suite CREATES
  is a "+"-alias derived from it at call time: `createUniqueUser()`, `createUniqueClinic()` (both
  its contact and billing addresses) and `throwawayAddress()` in `utils/throwawayMfaAccount.ts` -
  which is what the MFA, password-reset and RBAC areas all provision through. An existing `+tag`
  on the configured address is stripped first, so a `MAILBOX_EMAIL` of `base+admin@…` yields
  `base+<uuid>@…` rather than `base+admin+<uuid>@…`. Verified by probing all four cases.
  Two things were wrong before and both are fixed:
  - **`MAILBOX_EMAIL` was not in `utils/envCheck.ts`'s required list** while `IMAP_HOST` and
    `MAILBOX_PASSWORD` both were. Unset, it silently falls back to `ADMIN_EMAIL` in TWO places -
    the IMAP login (so it authenticates as the admin using `MAILBOX_PASSWORD`, usually a
    credential mismatch) and every generated alias (so activation and reset mail goes to an inbox
    the suite is not reading). Neither says so; both surface as a mailbox timeout that reads as
    "the app never sent it".
  - **`createUniqueUser` and `createUniqueClinic` fell back to `@bytecorp.io`** when nothing was
    configured - this repo's own real, deliverable domain, which another team's run would have
    quietly posted test users and clinics at. `createUniqueClinic`'s own comment already called
    pinning that domain "a portability trap" while its fallback did exactly that. Both are
    `@example.com` (reserved by RFC 2606) now, matching what the patient factory and
    `unregisteredEmailAddress()` already used. **A fallback address must never name a mailbox
    somebody could actually own.**
- `configs/playwright.config.ts`: `fullyParallel: true`, `baseURL` from `BASE_URL`, a `setup`
  project (`configs/auth.setup.ts`) that runs before the `chromium` project. Global `timeout`
  is generous (600s) because MFA email polling + heavy scenarios need it.
- **The suite runs against a real, shared, live staging app** — not a sandboxed per-test
  backend. Data created by one scenario is visible to every other scenario/worker. This has
  concrete design consequences (see "Shared live environment" below).
- **`REFERENCE_CLINIC_NAME`** (`utils/referenceClinic.ts`) names the ONE clinic several scenarios
  treat as "the" clinic — not because any clinic would do, but because a chunk of the Invoice/
  Billing scenarios need pre-existing accumulated data (a nonzero Credit Balance, existing Sent
  invoices) that a freshly created clinic doesn't have (see the Invoice module section). Defaults
  to `'Bytecorp Clinic'` if unset, which is this repo's own long-lived reference clinic — a
  different environment/tenant should set this to their own equivalent instead of creating a
  clinic literally named "Bytecorp Clinic". `createUniquePatient.ts`'s `CLINIC_NAME` and
  `InvoicePage`'s clinic-picking defaults both read from this same constant, so they move
  together. **`.feature` files never hardcode the clinic name directly** — Gherkin text can't read
  an env var, so scenarios that need this specific clinic say the fixed phrase `"the reference
  clinic"` instead of a literal name, and the consuming step definition resolves it via
  `resolveClinicName()` before using it. A scenario naming some OTHER specific real clinic (not the
  shared reference one) still passes its literal straight through unchanged.
- **`REFERENCE_SUPERVISOR_NAME`** (`utils/referenceClinic.ts`) names the Supervising Provider the
  Add Program wizard's `createUniqueProgram()` defaults to. The Supervising Provider dropdown is
  scoped to the selected clinic, so this moves together with `REFERENCE_CLINIC_NAME` — pointing at
  a different reference clinic means this needs to name a provider that actually exists on THAT
  clinic. Defaults to `'QA Automation'` (confirmed live on this repo's own "Bytecorp Clinic"); a
  different environment/tenant (or a different `REFERENCE_CLINIC_NAME`) should set this to whatever
  provider actually exists there instead of hitting a "no such option" timeout on the dropdown.

## Directory layout

```
pages/        Page Object classes (one class per feature area)
fixtures/     Playwright fixture files, one per feature area, merged in fixtures/merge.ts
steps/        Step definitions (createBdd), one file per feature area, imports test from fixtures/merge
features/     .feature Gherkin files, split FIRST by execution mode, then by feature area:
              features/Parallel/<Area>/ and features/Serial/<Area-or-file>. The mode folder is not
              cosmetic — configs/playwright.config.ts matches the `chromium` project on
              features/Parallel/** and `chromium-serial` on features/Serial/**, so a .feature file
              outside both runs in NO project (it will generate a spec and then silently never
              execute). TWO SUB-FOLDERS OF Serial/ ARE CARVED OUT into projects of their own,
              because each is isolated by something finer than "nothing else is running":
              Serial/MFA/ -> `chromium-mfa` (an account lock) and Serial/RBAC/ -> `chromium-rbac`
              (a per-worker QA role). Both are fullyParallel within their own project; they stay
              under Serial/ only because that folder means "not part of the shared parallel pool".
              Areas under Parallel/: Patient_Managemnt/, Clinic/, Invoice/, Reports/,
              Roles/, Users/, Monitoring/, MFA/, "Reset Password"/. Patient_Managemnt/ holds ONLY
              patient-management scenarios (note the folder name typo — "Managemnt", keep it, don't
              "fix" it); other feature areas that used to live inside it were split out into their
              own folders. See "Serial vs Parallel" in the config's own comments for what earns a
              scenario a place in Serial/.
utils/        Small single-purpose helpers (dropdown, date picker, table parsers, unique-data factories)
auth/         Session persistence (auth/sessionStore.ts) + per-role session JSON (gitignored) + roleContext.ts
configs/      playwright.config.ts, auth.setup.ts
testData/     JSON/text fixtures + generated handoff files — SEE GOTCHA #2, this whole folder is gitignored
```

## Page Object conventions (`pages/*.ts`)

- **One class per feature area**, not one class per modal/widget. `PatientPage` covers the
  patient list AND the add-patient form AND program add/deactivate AND merge. `MonitoringPage`
  covers the monitoring grid AND notes AND communications AND filters/sort. `RolePage` covers
  the roles list AND the create/edit form. **When porting external automation that split one
  feature into several page-object files (e.g. a list page + a detail page + a modal class),
  merge them into ONE class here.** (`ClinicPage` is the reference example: it merged three
  source files — a list page, a detail page, and a wizard modal — into one class with
  `// ===...===` banner comments separating sections.)
- Constructor is always `constructor(private readonly page: Page) {}` (or `private page: Page`
  in the two oldest files). Don't extend a `BasePage` — there isn't one in this repo.
- **Locators are private zero-arg methods returning `Locator`, NEVER class fields initialized in
  the class body.** This is the rule most often broken by reflex, because field-initialized
  locators are the common Playwright-POM idiom everywhere else — it is not the idiom here.

  ```ts
  // ✅ this repo
  private rows(): Locator { return this.page.locator('.MuiDataGrid-row'); }
  private searchBox(): Locator { return this.page.locator('input[placeholder^="Search for"]').first(); }
  // parameterised variants are the same shape, which is half the reason for it
  private roleRow(name: string): Locator { return this.rows().filter({ hasText: name }); }

  // ❌ never
  private readonly rows = this.page.locator('.MuiDataGrid-row');
  ```

  Why: a method can be parameterised and is re-resolved on every call, so it survives the grid
  re-rendering after a search/filter/sort refetch; a field captures one locator at construction
  time and can't do either. Reference implementations: `UsersPage.rows()/searchBox()/
  filtersButton()`, `RolePage.roleRow()`, `MonitoringPage.filterPanel()/communicationRow()`.
  `ClinicPage.ts:55-60` still has six field-initialized locators — that is **pre-existing legacy,
  not a template**; `InvoicePage.ts` was originally written by copying it and had to be converted
  to methods. Don't propagate it into a new file, and don't "fix" `ClinicPage` unprompted either.
- **Locating a KNOWN record is SEARCH-FIRST, never a pagination/scroll walk.** Every grid in
  this app paginates (10 rows/page default) and virtualises (~9 rows mounted), and every list
  keeps growing under this suite's own runs - so "walk the pages until the row shows up" both
  gets slower every week and times out outright once a list crosses a few hundred rows. Any
  method that acts on or asserts ONE specific record (created with a unique UUID-derived name,
  so the search term is exact by construction) narrows the grid through the page's own search
  bar first: `PatientPage`/`MonitoringPage` fill "Search for Username", `ClinicPage` goes
  through `revealClinic()`/`verifyClinicListed()`, `RolePage` through `revealRole()` (and
  `verifyRoleNotInTable()` proves ABSENCE by search too - an exact-name search that stays empty
  IS the full-list answer, at none of the walk's cost), `UsersPage` through
  `searchInField('User ID'/'Email', ...)` - remembering the Users list only searches within the
  currently selected status sub-tab. A method that searches must leave the grid in a state its
  caller can use: verify-style methods clear the search when done, reveal-style methods leave it
  applied so the row stays mounted for the action that follows.
- **Sort/filter CRITERIA checks measure the FIRST TWO PAGES, not the whole list.** Sorting and
  filtering are server-side, so a list whose first two pages satisfy the criterion - including
  across the page-1 -> page-2 boundary - satisfies it everywhere, and the old every-page
  harvests grew with the live data on every run. Reference implementations:
  `ClinicPage.getSortedClinicIds()`, `UsersPage.collectSortedIds()/verifyUsersOrderedBy()/
  verifyRowsCarry*()`; the "descending reverses ascending" steps relate the two opposite-end
  samples by reversed intersection when they overlap and by the max(asc) < min(desc) boundary
  invariant when they don't. Full pagination/scroll harvesting remains correct ONLY where the
  check is about the complete SET rather than a criterion - export-matches-grid,
  `UsersPage.verifyFilteredIds()` (its expected ids are a full-list prediction, so a truncated
  read would report false "missing"), count proofs, and the "pick an arbitrary populated
  reference row" helpers whose guarantees (a populated value, a disjoint pair, an empty value)
  a sample cannot give - or where the grid has no search that covers the field (the Codes
  Progress report has no username search - confirmed live).
- **Selector strategy**: role/aria/name first (`getByRole`, `getByLabel`, `getByPlaceholder`),
  then stable app-specific class hooks if the app exposes any (e.g. `.add-clinic-button`,
  `.edit-button`, `.filters-button`), then structural MUI classes as a last resort
  (`.MuiDataGrid-root`, `.MuiPopover-paper`) — MUI class names are the least stable of the three.
- **NEVER pick one option out of a list with `filter({ hasText })` / `:has-text()`.** A string
  `hasText` is a **case-insensitive SUBSTRING** match, and this app is full of option lists whose
  labels contain one another. It does not fail loudly — it silently selects the wrong option and
  the resulting assertion then blames the app. Two confirmed instances, both of which cost a full
  live run to find:
  - the Payment Status filter lists `Open | Unpaid | Paid | Paid Externally | Partially Paid`;
    asking for `"Paid"` ticked **`"Unpaid"`** (listed first, contains "paid"), and the check
    reported the Unpaid rows it got back as a filter defect;
  - the Credit Log's Sort By offers only `"Date: Newest to Oldest"` and `"Date: Oldest to Newest"`
    — **both** contain "Oldest", so matching on `"Oldest"` re-selected the *default* newest-first
    order and the step then failed with "entries are not sorted oldest-first".

  Use `:text-is("…")` (exact, case-sensitive) on the label's own text node — e.g.
  `.option-control-label:has(.option-text:text-is("Paid"))`. Where practical, read the control's
  state back and assert what actually got selected before acting on it (see
  `InvoicePage.applyFilter()`/`getCheckedFilterOptions()`).
- **An unreadable value must fail, never silently pass.** `Date.parse('')` and `Number('')` give
  `NaN`, and **every** comparison against `NaN` is `false` — so an ordering loop written as
  `if (values[i] < values[i-1]) throw` can never fire when the column was not read at all. That is
  exactly how the clinic Invoices "Created On" sort check passed while logging
  `Actual: ", , , , , , , , "`: the field key was the dashboard's `createdOn`, but that grid calls
  the column **`createdAt`**, so all nine values were empty and nothing was ever compared. Always
  parse to `number | null`, throw on any `null` before comparing, and say in the log when every
  row shares one value so a trivially-satisfied ordering doesn't read as proof. Beware that grids
  in different parts of this app name the same column differently — verify `data-field` per grid
  rather than assuming the dashboard's names carry over.
- **A CONTAINER THAT HAS PAINTED IS NOT A CONTAINER THAT HAS LOADED - and an EMPTY container is
  not a loading one.** The twin of the unreadable-value rule above, and the single most common
  cause of this suite's flakes. Three were closed on 2026-09-02, all the same shape: something
  waited on the WRAPPER (a popover being visible, a grid existing) and then read its CONTENTS
  before they arrived, or refused to accept contents that were legitimately empty.
  - **Wait for the content, not the box.** `.c-multi-select-dropdown` popovers fetch their
    options when they open, so `popover.waitFor('visible')` resolves well before there is
    anything to click. Wait for the first option to paint, THEN for the one you want.
  - **Say which of the two failed.** A bare `option.waitFor({ timeout: 6000 })` reports only its
    own locator, which reads as "this record no longer exists" and sends the next reader hunting
    for a rename. Report the labels the control actually offered - and if it offered NONE, say
    that instead, because an empty list says nothing about whether the option exists.
    `InvoicePage.pickDropdownOption()` and `UsersPage.selectRoles()` are the two reference
    implementations.
  - **Never read a diagnostic through a filter you applied yourself.** `UsersPage.selectRoles()`
    types the role name into the popover's Search Roles box before looking for it, and its
    failure message read that STILL-FILTERED list - so `Role "Executive Admin" is not offered by
    the Role dropdown - it lists: ` (empty) only ever meant "the filter matched nothing", which
    is what happens when the box is typed into before the list lands. It now clears the box,
    looks again (which also recovers the run), and only then reports.
  - **An empty grid is a SETTLED grid.** `MonitoringPage.waitForGridRowsToSettle()` waited for at
    least one row, because the DataGrid transiently mounts zero rows mid-refetch and a caller
    asserting "at most N rows" against that 0 would pass vacuously. But the per-tab pagination
    scenarios act on a patient created moments earlier whose Past Programs tab holds NO rows at
    all, so the wait could never be satisfied: it burned its 10s and failed the scenario while
    the app behaved exactly as that feature file's own header comment says it does. The
    discriminator is the grid's own `.no-data-text` empty-state overlay, required STABLE across
    two reads so a transient flash cannot reinstate the vacuous pass.

- **A PAGE CHANGE MUST NOT BE CLICKED INTO A GRID THAT IS STILL LOADING - measured 2026-09-08.**
  The twin of the empty-container rule, and it fails in a way that accuses the wrong control.
  Straight after the Monitoring Background navigates, the pagination is PAINTED but describes a
  grid the app has not fetched yet: instrumenting the live failure read `nextCount=1
  nextEnabled=false … sel="1" rows=9` - one page - and only moments later did the real answer (374
  pages) arrive. A click dispatched in that window is discarded when the fetch lands and re-renders
  the footer, so `MonitoringPage.goToNextPage()` returned having changed nothing and the next line
  failed as `expect(previousButton).toBeEnabled() … got disabled` - which reads as a broken
  Previous button. **Settle the grid BEFORE the click, not after**: once a click has been thrown
  away, no amount of waiting brings it back. Both directions need it.
- **A GROWTH-DRIVEN TIMEOUT WILL BE OUTGROWN AGAIN - size it for the trend, not for today.** The
  Monitoring CSV export is generated server-side over the WHOLE grid, and this suite adds patients
  to that grid on every run against an app that cannot delete them. Its download budget has now
  been outgrown twice: 20s against ~700 rows clocked 19.6s (widened to 45s), and 45s against 3,740
  rows clocked **46s** - failing three scenarios on 2026-09-08 with nothing but `Timeout 45000ms
  exceeded while waiting for event "download"`, which reads as "the button does nothing". Set well
  clear of the current measurement, keep the measurement log next to the constant, and make the
  timeout message say where the work happens so the next reader widens it or files a finding on
  evidence. See `MonitoringPage.EXPORT_DOWNLOAD_TIMEOUT_MS`.
- **A read must not move the user's page.** `getAllGridRecords()`-style full scans that page
  forward have to return to page 1 when done, or every later row-scoped action hunts for a row
  that is no longer mounted. This stayed invisible for as long as the whole list fitted on one
  100-row page and became a hard failure the moment the invoice count crossed 100 mid-run.
- **Size a `toPass()` window to fit at least one full iteration of what it wraps.** A predicate
  that cannot complete once times out reporting *nothing* — a bare "Timeout 10000ms exceeded while
  waiting on the predicate" naming no mismatch, which reads like a flaky app and isn't. Measured
  offenders: `getFirstPageGridRecords()` at 18.5s inside a 10s window (it did a full vertical
  sweep despite the name), and `getRowFieldValue()`'s scroll-and-reread fallback at ~13s. Prefer
  making the read cheap over widening the window.
- **Comment style**: WHY not WHAT. Every non-obvious selector choice or wait gets a comment
  explaining the constraint that forced it — usually because someone inspected the live DOM and
  found something surprising (a portal, a virtualized grid, a masked input, two elements sharing
  one accessible name). Look for `// confirmed live` (behavior verified against the real app) vs
  `// NOTE: best-guess` (not yet verified — update if a step fails to find its target). When
  porting a selector from an external/foreign codebase, mark it best-guess even if the source
  claimed "confirmed live" — that verification doesn't carry over to a different app instance/DOM.
- **Return-data pattern**: a `fillXForm()`/`createX()` method that submits a form usually
  **returns the generated data** (e.g. `PatientPage.fillPatientForm()` returns `PatientData`,
  `ClinicPage.createClinicThroughWizard()` returns `ClinicData`) so the calling step can store it
  on `patientContext` for later verification steps.
- **Verification methods live in the page object**, not in the step file: `verifyPatientInTable`,
  `verifyRoleInTable`, `verifyCareCodesInCarePlans`, `verifyClinicsOrderedById`, etc. Each
  logs a diagnostic line BEFORE throwing:
  `console.log(\`[Verify] <field> — Expected: "${expected}" Actual: "${actual}"\`)`, pass or fail,
  so a CI failure log always shows what was actually compared. **This convention was under-applied
  in the first Clinic port** (assertions ended up as bare `if (!x) throw` in the steps file
  instead of `verifyX()` page-object methods with `[Verify]` logging) — don't repeat that; when
  time allows, prefer a dedicated `verifyX()` method on the page object over an inline check in
  the step.
- **Async retry safety**: after any action that triggers a server refetch (search, sort, filter,
  page change), don't assert immediately — either call a `waitForXSettle()`/`waitForGridSettle()`
  helper (poll a `total|count|firstRowId` signature until it stops changing) or wrap the
  assertion itself in `await expect(async () => { ... }).toPass({ timeout: 10000 })` from the
  step file. Nearly every `Then` step in this repo that reads freshly-mutated state does this.
- **MUI-specific gotchas** (the app is MUI-based throughout):
  - **Dialogs/popovers/menus render in a body-level portal**, not inside the triggering
    component. Query them via `page.locator(...)`, not scoped to a parent container, UNLESS two
    dialogs could be open/closing at once (then scope to the specific one, e.g. by a filter on
    text it contains).
  - **MUI DataGrid virtualizes rows AND columns.** Only ~9 rows and only on-screen columns are
    ever in the DOM. To read the FULL list you must scroll the `.MuiDataGrid-virtualScroller`
    programmatically (see `harvestVisibleIds`/`harvestVisibleRecords`/`getGridColumnHeaders` in
    `ClinicPage.ts` for the pattern: scroll to 0, collect, scroll in steps to the end, collect,
    dedupe by a stable key). Bump "rows per page" to its max first (`showAllRows()`-style helper)
    so a whole dataset fits on one page when the dataset is small enough.
  - **Column virtualisation means a row's IDENTITY and its DATA may never be mounted at the same
    time.** Measured on the monitoring grid: before scrolling the mounted columns are `srNo,
    username, id, firstName, lastName, email, phoneNumber, dateOfBirth, associatedClinic, action`;
    after scrolling fully right they are `srNo, careCodes, programs, codeStatus, primaryDiagnosis,
    secondaryDiagnosis, currentStatus, activationDate, action`. So a row located by
    `.filter({ hasText: patientName })` **stops matching the moment you scroll right to reach
    `codeStatus`** — the name is no longer in the row's text. This fails silently: the cell reads
    empty while it is actually present and populated. The fix is a **two-phase read** — locate the
    row by name first and capture its `data-id` (which survives the scroll), then scroll and
    re-locate by `[role="row"][data-id="…"]`. See `MonitoringPage.readPatientCodeStatusInGrid`.
  - **Any "pick/find a reference value from the grid" helper MUST use the full-list-scan path**
    (e.g. `getAllGridRecords()`), never a page-only reader like a bare `this.rows.evaluateAll(...)`
    — this bit `ClinicPage` three times over: `pickReferenceClinic()`, `findPopulatedFilterValue()`
    and `findUnionPair()` all originally read only the ~9 virtualized rows mounted without
    scrolling, so on a ~70-row tab they'd intermittently fail to find a qualifying row/pair purely
    because it happened to be further down the list — not a real app defect. Bumping "rows per
    page" to its max (`showAllRows()`) is NOT sufficient by itself; the grid still only mounts
    ~9-13 rows near the current scroll position within that page, so a full scan also needs the
    scroll-and-collect loop, not just a larger page size. If a "no populated/empty/discriminating
    value found" error shows up intermittently, suspect a page-only reader first.
  - **CSV export vs. grid display can legitimately differ by whitespace.** A grid cell's display
    trims surrounding whitespace via rendering, but the raw stored value (and therefore an
    unmodified CSV export) can carry a stray leading/trailing space from how the record was
    originally entered. Trim both sides before comparing exported values against grid values
    (see `ClinicPage.verifyExportRecordsMatchGrid`) rather than treating it as a mismatch.
  - **Masked/react-hook-form inputs** (phone numbers, Tax ID) don't validate correctly with
    `.fill()` — use `.click()` → `.press('ControlOrMeta+a')` → `.press('Delete'/'Backspace')` →
    `.pressSequentially(value, { delay: ~25-30 })` → `Tab` to blur and commit.
  - **Date pickers**: drive the actual calendar UI (year view → month paging → day click), don't
    type into the input — see `utils/dataPicker.ts`.
  - **Autocomplete/Select popups**: click the trigger, then `page.getByRole('option', {...})` —
    the listbox is a portal too.
  - A stale modal-footer overlay can intercept a click even though the real target is visible —
    when a step's own actionability check already confirmed the element is fine, `{ force: true }`
    is used rather than fighting Playwright's own interceptor detection (see
    `PatientPage.submitProgramForm`).

## Fixtures conventions (`fixtures/*.ts`)

- **One fixture file per feature area** (`PatientFixture.ts`, `RoleFixture.ts`,
  `MonitoringFixture.ts`, `ClinicFixture.ts`), each doing `base.extend<...>({...})` on
  `import { test as base } from 'playwright-bdd'`.
- **All of them are combined in `fixtures/merge.ts`** via `mergeTests(...)` — add a new fixture
  file as an extra argument there, don't chain `.extend()` by hand.
- **`PatientFixture.ts` owns the single shared `PatientContext` type** — a scenario-scoped bag
  for passing data between step definitions within one scenario (the patient a `When` created
  that a later `Then` needs). This is used by EVERY feature area's steps, not just Patient's —
  when adding a new feature area, add its own `lastX?: {...}` field to this same type rather than
  inventing a parallel per-feature context type. Each field's comment explains which step
  produces it and which step consumes it.
- **Role-scoped dual browser contexts**: `MonitoringFixture.ts` shows the pattern for a scenario
  that needs to act as two roles at once (admin creates something, nurse acts on it) —
  `adminContext`/`adminPage`/`adminXPage` and `nurseContext`/`nursePage`/`nurseXPage`, each backed
  by `createRoleContext()` (`auth/roleContext.ts`), requested lazily so a scenario that only needs
  one role never spins up the other context.
- Ephemeral single-scenario handoff between a `When` and its own `Then` (not needing to survive
  a `Background`/`Given` boundary) is sometimes done via a **module-level `let` in the steps
  file** instead of a `PatientContext` field (e.g. `appliedSortLabel` in `Monitoring_Nurse.ts`,
  `sortedIdsByDirection`/`unionFilterPair`/etc. in `Clinic.ts`). This is safe ONLY because
  Playwright runs scenarios within one worker sequentially (never two scenarios' steps
  interleaved in the same process) and because the variable is always freshly overwritten before
  being read within its own scenario. Don't rely on it surviving across scenario boundaries.

## Steps conventions (`steps/*.ts`)

```ts
import { expect } from '@playwright/test';        // only if used
import { randomUUID } from 'crypto';               // for unique test data
import { createBdd } from 'playwright-bdd';
import { test } from '../fixtures/merge';
import type { PatientContext } from '../fixtures/PatientFixture'; // only if a helper fn needs the type

const { Given, When, Then } = createBdd(test);
```

- Step text style: prefer **Cucumber Expressions** — `{string}` for any quoted literal parameter,
  `{int}` for a bare integer. Reserve a raw regex (`/^…$/`) only for an **unquoted** Scenario
  Outline placeholder embedded directly in prose (see `Reports.ts`'s
  `/^the admin searches for (.+) in (.+)$/`). When you control the feature file's wording (i.e.
  you're writing both), prefer **wrapping Outline placeholders in quotes**
  (`the admin filters by a "<dimension>"`) so the substituted text is a real quoted string and a
  single `{string}`-based step definition can serve both the Outline and any literal
  (non-Outline) usage of the same phrase — this avoids registering two near-duplicate step defs.
- **The step function's parameter count must exactly match the pattern's placeholder count** —
  `bddgen` errors with "Function has N arguments, but expected M" otherwise. If you don't need a
  captured value, still accept it (prefix `_` by convention), don't just drop it.
- Data uniqueness: call a `createUniqueX()`/`saveUniqueX()` factory from `utils/` (see
  `createUniquePatient.ts`, `createUniqueClinic.ts`) rather than hardcoding literal test values —
  every entity name embeds a `randomUUID()` so repeat runs never collide with data an earlier run
  left behind. If a text field rejects digits, hex nibbles get mapped to letters (`a`-`p`) rather
  than using a plain UUID substring — see `toLetters()` in either factory file.
- **Stub convention** for a feature whose page object doesn't exist yet (`Reports.ts` as of this
  writing — `Invoice.ts` is no longer a stub, see the Invoice module section below; the
  `User_Management_Admin.feature`/`.ts` stub pair was deleted once `Users.feature`/`UsersPage.ts`
  shipped full, real coverage of the same ground): still wire up the `Background`'s
  Given (login + navigate) so the feature can at least run, and leave every scenario step as a
  `// TODO: implement...` comment describing what's needed — don't leave the step undefined
  (that breaks `bddgen`), and don't fake-pass it either.
- Prefer delegating assertions to a page-object `verifyX()` method (see Page Object conventions
  above) over an inline `if (!x) throw` directly in the step — the latter is acceptable for
  trivial one-liners but loses the `[Verify] Expected/Actual` log line convention when overused.

## Feature file / Gherkin conventions (`features/Parallel/<FeatureArea>/*.feature`, e.g. `features/Parallel/Patient_Managemnt/*.feature`)

- `Feature: <Short Name>` — **no** "As a ... I want ... So that ..." user-story preamble (every
  existing feature file omits it; if porting one that has it, drop it).
- **One `Background:`** with a single `Given` that logs in and navigates to the feature's page
  (phrasing varies slightly per file but always "`[that] the <role> is/has logged in and
  navigated to the <X> Page`").
- **Every scenario carries exactly one tag: `@Smoke`.** This repo does NOT use the elaborate
  `@positive @negative @list @filter @e2e @destructive`-style tag taxonomy some source
  automation may use — flatten all of that to `@Smoke` when porting.
- **Scenario naming**: `Scenario: Verify that <role> can <behavior>` (or `Verify that <behavior>`
  when there's no natural role subject). Keep this phrasing when writing new scenarios.
- **Scenario density is intentionally low relative to a from-scratch/exhaustive suite** — this
  repo favors ~1 scenario per distinct capability, not one scenario per input permutation.
  `Scenario Outline` + `Examples` is the tool for collapsing repetitive near-duplicates (same
  steps, different data) into one scenario block — use it for: per-field/per-dimension variants,
  ascending/descending pairs, positive/negative example tables (see `Reports.feature`'s existing
  Outline and `Clinic.feature`'s malformed-email Outline, search-field Outline, sort-direction
  Outline, filter-dimension Outline, export-scope Outline, and detail-tab-controls Outline).
  **When converting a foreign/external `.feature` file into this repo, this is the single biggest
  structural change to make**: a source suite with ~50 granular, heavily-tagged scenarios should
  come down to a much smaller, `@Smoke`-tagged, Outline-heavy set covering the same functional
  ground — see the git history around `Clinic.feature` for a concrete before/after.
- **ONE ACTION->ASSERTION CYCLE PER SCENARIO (rework of 2026-09-03).** A scenario is any number of
  `Given`/`When`/`And` setup steps followed by exactly ONE `Then` block (a `Then` plus its
  `And`/`But` lines) at the end. A `When` or `Given` appearing AFTER a `Then` makes the scenario
  "merged", and merged scenarios are not allowed: each Then block becomes its own scenario whose
  setup is every action step that preceded it in the original (the earlier Then blocks are dropped,
  because each is covered by its own scenario). The older lever this replaced - "chain several
  Given/When/Then blocks covering related sub-cases in one scenario" - is RETIRED; 74 such
  scenarios were split on branch `seperating-merged-cases`. Why: a merged scenario reports one
  pass/fail for several behaviours, so a failing report cannot name the behaviour that broke, and a
  failure in the first sub-case hides the result of every later one. Two consequences to design for:
  - a dropped intermediate `Then` may have been the only WAIT between two actions (a screen or
    dialog it asserted had painted). The following action's page-object method must wait for that
    state itself; if that is impractical, keep the checkpoint step but phrase it as an `And` under
    the preceding When block (a precondition), never as a second `Then`.
  - a dropped intermediate `Then` may have BANKED state (a module-level `let` or a
    `patientContext` field) that a later step reads. Move the banking into the preceding action
    step. `node` scan for regressions: a scenario with a When/Given after a Then is merged.
  Setup cost is accepted as the price: split pieces re-run their shared setup (a fresh patient, a
  fresh invoice, a fresh throwaway account). Read-only pieces in the password-reset area share one
  reset link, as that feature file's header already prescribes.
  A single `Then` block with many `And` lines asserting one screen state (a "core UI elements"
  scenario) is NOT merged and is left alone.
- Gherkin keyword (`Given`/`When`/`Then`) in the `.feature` file does **not** have to match the
  keyword used in the step definition (`Given(...)` vs `Then(...)`) — `playwright-bdd`/Cucumber
  match on the step TEXT across a shared registry, not per-keyword. Existing files already mix
  this (e.g. a feature's `And` under a `Given` implemented as a `Then(...)` in the steps file).
  Don't treat keyword mismatches you notice as bugs to "fix."

## Grid contracts - the measured option sets every check asserts against

**`utils/gridContracts.data.ts` is the single source of truth for what a grid OFFERS**, and no step
may derive its expectation from the page it is asserting. A check that reads the live rows-per-page
list and then asserts "the list I just read is the list" cannot fail, which makes it worth nothing;
the same vacuous-pass shape this file documents for `Date.parse('')` and for unpainted screens,
applied to a dropdown. Every value in that file was measured once against live staging (2026-09-05,
20 grids) and is now a literal, so an app that gains, loses or renames an option fails the scenario
naming the difference. The read-only recon scripts that produced it are rerunnable and named in its
header (`scripts/recon-grid-contracts.ts`, `-detail-`, `-patient-detail-`, `-reports-`), writing
JSON to `scripts/recon-output/` - but `scripts/` is gitignored wholesale, so those scripts are NOT
in a fresh clone. That is why the data file is committed under `utils/` and why the load-bearing
findings are repeated below: the measurement has to survive without the tool that took it.

What it holds and the traps it encodes:

- **The empty state is ONE component across the whole app**: a `.no-data-text` box reading
  **"Nothing here yet."** - measured identically on all 20 grids, list screens and detail listings
  alike. Two sheet cases disagree and the app wins: **5036** predicts "No available data" and
  **5726** predicts "No past programs exist", and neither string exists anywhere in the build.
  The Reports screens are the exception, and their copy carries an INSTRUCTION rather than the
  shared line: Codes Progress reads "Nothing here yet. Select the above options to generate report",
  Patient Data reads "Nothing here yet. Select the above options to generate report." (re-measured
  2026-10-09; it read "...Search to generate results" until then), and Clinic Monthly Goal shows
  MUI's own **"No columns"** overlay, which is not a `.no-data-text` node at all and needs its own
  reader.
- **Rows per page is `10 / 20 / 50 / 100`, defaulting to 10, on every paginated grid** - but
  **the control is NOT reliably a screen's first `[role="combobox"]`.** On the Reports screens the
  first one is the report's own Username autocomplete, and reading it returns ~200 patient names as
  though they were page sizes. Identify it by its VALUE being one of the page-size numbers.
  `ClinicPage.getRowsPerPageOptions()` takes `.first()`; that is safe on a list screen and would be
  wrong on a report screen.
- **Three surfaces have no such control at all, and a pagination scenario written against them
  asserts something the app does not ship**: the Billing **Credit Log** tab (renders its own list,
  no `.MuiDataGrid-root`, yet still offers a Sort By), the `/reports` **landing page** (a card
  chooser with no grid, no search box, no pagination), and the **Code Summary Report** (a Select
  Clinic / Select Month / Download Report form only).
- **The Roles list has NO Sort By control** - not an empty menu, no trigger. Every other measured
  grid has one, and its labels are recorded per grid.
- **THE SAME COLUMN IS NAMED DIFFERENTLY ACROSS GRIDS, and reading the wrong key fails silently.**
  The Patients grid calls its programs columns **`enrolledPrograms` / `pastPrograms`** (plus
  `startDate`); the Monitoring grid calls its own **`programs`**. A first pass of the P0 recon read
  `programs` on the Patients grid and got nine empty strings back, which is exactly the input an
  ordering or membership check passes vacuously on. `GRID_COLUMNS` records both ends of every
  grid - unscrolled and scrolled fully right - because column virtualisation means a row's identity
  and its data are never mounted at once.
- **The Patients "Programs" filter is a UNION, not an intersection** - measured on live totals:
  3766 unfiltered, RPM alone 2772, CCM alone 222, RPM+CCM **2888**, which is above max(2772, 222)
  and is exactly 2772 + 222 less the 106 carrying both. So the assertion is "every row carries RPM
  OR CCM", never "carries both". Sheet case 5302 lists the same six options the panel offers
  (RPM, CCM, PCM, BHI, RTM, Unassigned) and its expected result agrees.
- **ID search is a CONTAINS match, not merely a prefix one** - measured on the Users list against
  id `14637`: the prefix `146` listed it and so did the interior fragment `463`. A partial-term
  scenario may therefore take a fragment from anywhere in the value.
- **The clinic detail listings' search narrows WHILE TYPING** - no Enter needed (Supervisor went
  3 rows to 2 on typing an ID prefix alone).
- **The reference clinic's File Vault holds ZERO files**, so any File Vault scenario must upload
  its own fixture rather than assume one is there; an assertion about "the uploaded file's row"
  would otherwise pass by finding nothing.
- **The Reports landing page ships SIX cards** - Patient Monitoring, Codes Progress, Patient Data,
  Clinic Monthly Goal, Code Summary, Mass Data (plus Time Tracking) - `ReportsPage`'s `ReportName`
  type models all but "Mass Data Report", which is shipped and unmodelled.
- **A patient detail view showed SEVEN tabs and no "Login History"** (nor "Overview" nor "Sessions
  History", both of which `MonitoringPage`'s `MonitoringDetailTab` type names), measured on one
  suite-created patient. Recorded as an observation, NOT hardened into an assertion: whether those
  tabs are gated on enrolment, on history, or simply gone is not established, and an absence check
  written off a single reading could not tell the three apart.

### Form validation copy - measured per form, never shared

`FORM_VALIDATION` in the same file records what each form says when a required field is emptied and
blurred, and when a malformed value is typed. Three traps, all measured 2026-09-05:

- **THE EMAIL ERROR IS NOT ONE STRING.** The Add Clinic wizard, Edit Clinic Profile and Add Patient
  all say **"Please enter a valid email address."**; the Add New User wizard says **"Enter a valid
  email"**. A single shared literal would fail one of these against a perfectly correct app. The
  required-field copy differs in CASE too - Add Patient says "First Name is required", the Add New
  User wizard says "First name is required" - so an exact assertion must use the form's own string.
- **THE PHONE ERROR IS NOT A `MuiFormHelperText`.** The field is a `react-tel-input` and its message
  renders as the component's NEXT SIBLING, so the hook is **`.react-tel-input + p`**. A sweep that
  read each field's error from inside its own `.MuiFormControl-root` found nothing on any form and
  would have recorded "no phone validation" - a fact about where it was looking, not about the app.
  A second probe pointed at the sibling found "Phone number must contain at least 7 digits" (Add
  Patient) and "Phone number is required" (Add New User) immediately. The field also refuses letters
  outright, leaving the previous value in place, so a "letters are rejected" check must assert the
  unchanged VALUE rather than an error.
- **WHETHER THE SUBMIT IS GATED VARIES.** Add Clinic, Add New User and Add Patient disable their
  action button while invalid; **Edit Clinic Profile leaves "Save" enabled** and reports only through
  inline text. A scenario asserting a disabled control on that form would fail correct behaviour.

Two things are recorded as UNMEASURED rather than assumed, and must not be turned into assertions
until somebody measures them: **Create A Role** (its role-name field carries no `name` attribute, so
a named-field sweep touches nothing and reports no validation) and **Edit Clinic Profile's phone
field** (it could not be emptied at all - click, select-all and Delete left the value in place,
while the same recipe cleared the other two forms' phone fields).

## Shared live environment — design implications

The suite runs `fullyParallel` against one shared, live staging app (not an isolated backend per
test). Concrete implications for anything new you write:

- **Don't assert exact global counts/snapshots taken at two different points in time** without
  tolerance — a sibling scenario running concurrently can create/delete data in between. Prefer
  "at least" over "exactly equal" where the check's real intent is "an increase happened" rather
  than "the count is precisely N" (see `Clinic.ts`'s "total clinics count should increase by 1",
  which asserts `>= baseline + 1`, not `=== baseline + 1`).
- When comparing two full-list harvests taken at different times (e.g. an ascending vs
  descending ID snapshot), compare only the **intersection** of the two snapshots' IDs in their
  relative order, so an incidental insert from a concurrent scenario doesn't fail an otherwise-
  correct comparison (see `Clinic.ts`'s ascending/descending reverse-order check).
- When picking two filter values expected to be non-overlapping (e.g. for a City∪State union-
  count test), verify there's no THIRD row combining one value with the other — merely picking
  two values that differ from each other is not sufficient to guarantee zero overlap in the
  union count (see `ClinicPage.findUnionPair()`).
- Cross-role/cross-context scenarios have historically handed data off via a JSON file in
  `testData/` (`writePatientData`/`readSavedPatient`). **Prefer the `patientContext` fixture for a
  handoff between two steps of the SAME scenario.** The two BROWSER contexts genuinely share no
  memory, but the step bodies do — admin and nurse steps of one scenario run sequentially in the
  same Node worker, and `patientContext` is per-test. The JSON file is a single global path, and
  `PatientPage.fillPatientForm()` itself calls `saveUniquePatient()` → `writePatientData()`, so
  **every** patient creation anywhere in the suite clobbers it. Under `fullyParallel` a sibling
  scenario can therefore overwrite the file between one scenario's write and its own read, handing
  the second step a DIFFERENT patient — which then verifies fine against the wrong patient and
  reports a pass. That is invisible in a log. The monitoring care-code steps were changed to read
  `patientContext.patient`; they still `writePatientData()` because other feature files' steps
  pick a patient up from the file.

- **The staging HOST is itself unreliable, and a blank page is not a locator failure** (measured
  2026-09-25). The SPA's single 8 MB entry bundle failed with `ERR_HTTP2_PROTOCOL_ERROR` on half of
  cold boots and took 48-97s on the rest, while the same machine pulled 9 MB from a CDN in 5.5s.
  `utils/appAssetCache.ts` (installed by `createRoleContext()`) serves content-hashed `/assets/*`
  files from `tmp/asset-cache/` and reloads a page left blank by a failed bundle;
  `NavDrawer.waitForAppBoot()` throws an `[Env]` error when the app never mounts. Two rules it
  learned the hard way: cache only on `requestfinished` with a byte count matching Content-Length
  (capturing on `response` once cached a truncated bundle and failed an entire run), and delete
  `tmp/asset-cache/` if a run ever reports "never booted" with a warm cache.
- **The admin's Select Clinic list is one UNPAGED request** (`GET /api/clinic/list?pageSize=0`,
  820 clinics, 13-22s measured 2026-09-25), and it grows with every clinic this suite creates. A
  short wait on its options fails as if `.list-option` were broken. `ReportsPage.waitForClinicOptions()`
  waits 90s and logs the load time on every call.

## Auth (`auth/`, `configs/auth.setup.ts`, `pages/LoginPage.ts`)

- Three roles: `Executive_Admin`, `Elevated_Supervisor`, `Nurse` (`UserType` in
  `utils/MFA_util.ts`). All three are "+"-alias inboxes of one real mailbox — IMAP always
  authenticates as the base `MAILBOX_EMAIL`; the role is resolved by which alias a message was
  addressed to.
- `LoginPage.login(userType?)` first tries to **reuse a saved session**
  (`auth/<role>.session.json`, gitignored, TTL-bounded — `auth/sessionStore.ts`) before falling
  back to a full credentials + MFA flow. The login response determines whether the challenge is
  answered with an emailed code or local TOTP, and a fresh session is saved for next time.
- `configs/auth.setup.ts` is a Playwright `setup` project (runs before `chromium`) that
  provisions every role's session up front so scenario-time logins are normally instant reuses.
- **SESSIONS ARE NOW KEPT ALIVE, NOT REPLACED - and the 15-minute cap that used to govern this is
  gone.** `SESSION_TTL_MINUTES` and `SESSION_MIN_RUNWAY_MINUTES` are **superseded and no longer
  read** (`sessionStore.ts` logs a notice if the first is still set). Between them they capped every
  session at 15 minutes and then discarded any with under 10 left, so a scenario starting past
  ~minute 5 of a run paid a full credentials + email-MFA login of its own. That was the single
  largest source of mid-run failures in this suite: the mailbox those logins poll is its most
  failure-prone dependency, so a long run leaned on it dozens of times instead of twice. Replaced
  by, all in `auth/`:
  - `tokenRefresh.ts` - the primitives, plus `ensureContextRunway()` (refreshes a restored session
    that has under `SESSION_MIN_ACCESS_RUNWAY_MINUTES`, default 5, of accessToken left, BEFORE a
    scenario starts on it) and `startContextTokenKeepAlive()` (keeps a long scenario's own context
    alive; a Node-side timer, deliberately NOT an `addInitScript` interval, because a navigation
    destroys the latter and a scenario that navigates often would never once refresh);
  - `sessionRefresher.ts` - started once by `configs/globalSetup.ts`, refreshes EVERY session file
    every `SESSION_REFRESH_MINUTES` (default 10) for the whole run. It lives in the runner process
    on purpose: workers are separate processes and there can be six of them, so a per-worker
    refresher would make every tick a write race on one shared file;
  - `sessionFile.ts` - the on-disk format, with ATOMIC writes (temp + rename). Needed because the
    refresher now rewrites files while workers read them, and a torn read used to be answered by
    DELETING the file - taking out every scenario left in that worker.
  Measured effect: `--project=setup` against existing sessions went from **1m 15s to 2.2s** (no
  browser, no mailbox - a refresh is one POST), and a session's reported runway from 15 min to 705.
- **THE REFRESHER IS SCOPED TO THIS RUN, AND LOGS ONE LINE PER PASS (2026-09-08).** It used to
  refresh EVERY session file in `auth/` and print a line for each, every ten minutes. `auth/`
  accumulates one file per throwaway account the suite has ever provisioned - the password-reset
  area alone creates ~15 a run (`pw…`), plus `rl…`, `tab…` and `rbac…` - and this app cannot delete
  a user, so the pile only grows: **measured 122 session files, of which 3 were role sessions**.
  That was 122 POSTs and 122 log lines per tick, which drowned the output a live run is read for
  and made the one line that matters (a refresh FAILING) invisible. Now: role sessions always, plus
  per-user sessions whose `savedAt` falls inside this run, and a single
  `N refreshed, N failed, N skipped` summary; failures still print individually.
  **Skipping is safe rather than merely cheap, and that is the load-bearing part** - every restore
  path (`createRoleContext()`, `createCustomUserContext()`) calls `ensureContextRunway()` before a
  scenario starts on a session, so a skipped file is refreshed on demand at a cost of one POST. The
  background pass is an optimisation, never the thing correctness rests on.
- **What the tokens actually do, measured live 2026-08-31.** `accessToken` expires 15 minutes after
  login - this IS the "session expires after 15 minutes" the devs quote, and it is real. But
  `POST /api/auth/refresh-token` mints a new one from the refreshToken with **no credentials and no
  MFA**, confirmed 200 by two independent transports (an in-page `fetch` and Playwright's `request`
  API), and the new cookie lands in the calling context's jar. So 15 minutes is the interval at
  which a session must be REFRESHED, not the age at which it must be thrown away - the two facts
  are not in conflict, and reading the first as the second is what the old cap did.
  `refreshToken` runs 12h, **absolute from login and not sliding** (confirmed: a refresh moved
  accessToken 13:56 -> 14:09 and left refreshToken's `exp` untouched), and **not single-use** - a
  second context restoring the same snapshot after another had refreshed it still authenticates,
  which is what makes one session file safe to share across `fullyParallel` workers. Both cookies'
  `Expires` ATTRIBUTE claims 24h and is wrong twice over, so `auth/sessionExpiry.ts` reads the
  refresh token's own `exp` claim, less a `SESSION_EXPIRY_MARGIN_MINUTES` (default 15) safety
  margin sized to exceed the 600s per-scenario timeout.
- **THE AUTH IS ENTIRELY IN COOKIES ON THE API DOMAIN, and a session snapshot's localStorage is
  NOT auth.** Decoded from live session files: the only authentication material is `accessToken` /
  `refreshToken` cookies on the API host (`qa-nxtstim-api.azurewebsites.net` - a DIFFERENT origin
  from `BASE_URL`, which serves the static SPA). A snapshot's ~20 `origins` localStorage keys are
  the app's persisted zustand UI stores (`patient-store`, `invoice-store`, `nxtstim:ROLES`, ...) and
  hold no token at all. `auth/tokenRefresh.ts`'s `hasAuthCookies()` is the only honest test of
  whether a snapshot is a session. Two consequences worth keeping in mind: the API origin is
  DERIVED from the refreshToken cookie's own domain (so retargeting environments needs no env var),
  and a refresh must preserve the original `origins` - an `APIRequestContext` reports none of its
  own, so swapping wholesale would silently wipe every saved grid filter and sort order.
- **`POST /api/auth/refresh-token` requires the `x-api-key` header.** Cookies alone answer
  `401 {"message":"API key is required"}`, which reads exactly like an expired session and is
  nothing of the kind. The default in `tokenRefresh.ts` is the key the app ships in its own client
  bundle (captured from its `GET /api/users/me` traffic) - a public routing header rather than a
  credential; override with `NXT_API_KEY`.
- **FIXED BUG - a failed login used to persist a SESSION FILE WITH NO COOKIES, and every later
  scenario paid for it.** `LoginPage.login()` called `saveSession()` unconditionally at the end of
  its flow, never checking that the login had reached the app. Because validity was `savedAt + TTL`
  - which knows nothing about whether a session authenticates anything - the resulting file passed
  every check, so each scenario restored it, failed to load the app, cleared it, and did a full
  mailbox login; then the next one repeated the whole cycle. Found live 2026-08-31:
  `auth/Nurse.session.json` was in exactly this state (19 localStorage keys, **zero cookies**),
  meaning every Nurse scenario in the suite was doing a mailbox-polling login while the logs
  reported a session was available. Now: `login()` verifies `isLoggedIn()` and **throws** if not,
  and both stores REFUSE to write a cookie-less snapshot and discard one found on disk. A broken
  role now fails once, in setup, naming the role.
- **MFA can be answered by local TOTP instead of the mailbox, and the ROLE accounts support it.**
  `auth/roleCredentials.ts` resolves a role's authenticator secret - a captured secret in
  `auth/mfa-*.mfa.json` WINS over the env seed (`ADMIN_TOTP_SECRET`, `NXT_NURSE_TOTP_SECRET`,
  `SUPERVISOR_TOTP_SECRET`), matching the rule the MFA area already follows, because an activation
  rotates the secret server-side. Safe for role accounts specifically: the MFA feature scenarios
  are the only thing that re-enrols an account, and `assertNotARoleAccount()` bars them from these.
- **THE MFA METHOD COMES FROM THE LOGIN RESPONSE, not from `.env` and not from the DOM.**
  `POST /api/auth/login` answers `200 {"requiresMfa":true,"challengeToken":"...","method":"email"|"totp",
  "maskedEmail":"a***"}` - confirmed live, and `"method"` is the authoritative statement of what the
  server will challenge with. `LoginPage.readDeclaredMfaMethod()` reads it (body read BOUNDED at 3s
  and failure-tolerant, per this file's own rule about `Response.text()` not settling inside a running
  test) and `answerMfaChallenge()` routes on it. This is not over-engineering; each of the three
  candidate sources was measured wrong in turn:
  - **`.env` is what an operator INTENDED.** `ADMIN_TOTP_SECRET`/`NXT_NURSE_TOTP_SECRET` were both set
    while both accounts were still on Email Verification. Choosing on the secret's presence sent a
    TOTP, waited out the 20s "did the challenge clear" window and only then read the mailbox - so a
    set-but-unenrolled secret made logins SLOWER than no secret at all.
  - **The DOM is only what has PAINTED so far.** On a genuine email challenge,
    `challengeKind()` answered `'unknown'` - the "Resend" control had not appeared yet and there is no
    "Use a backup code instead" on that screen - so it would have guessed TOTP and paid the same cost.
    It is kept strictly as a fallback for an unreadable login response; do not promote it.
  - **The enrolment itself CHANGES UNDER A RUN.** Measured the same hour: the server declared
    `"method":"email"` at 14:31:26 (timestamped in its own 401 body) and `"method":"totp"` a few minutes
    later, because the accounts were enrolled on Authenticator in between. Any check or code path pinned to one method is wrong the moment somebody
    switches it, which is why the routing asks per login and the verification asserts the INVARIANT
    ("answer with whatever was declared") rather than a fixed method.
  **Current state, measured 2026-08-31 ~14:40:** both `Executive_Admin` and `Nurse` read
  `enrolled=Authenticator App`, their `.env` secrets are live, and a full cold credentials + MFA login
  takes **10s with zero mailbox involvement** (it was ~38s on email). An authenticator challenge with
  no secret throws immediately rather than polling for an email that will never be sent.
- **FIXED BUG - `login()` never anchored its mailbox search to its own submission.** It called
  `getMfaCodeFromEmail(userType)` with `since` left at the 5-minutes-ago default, which returns
  whichever matching mail is found FIRST - not necessarily this attempt's. A mailbox holding a code
  from any other recent login hands back the older one, the app answers `401 "Incorrect Code"` because
  it belongs to a different challenge, and the failure names the MFA screen rather than the mailbox.
  Reproduced exactly that way on a verification run where a probe login seconds earlier had left a
  sibling code in the window. `loginAsUser()` had always anchored its search (`since: submittedAt`);
  the role path now does too. Relevant to any change that increases login volume - a Playwright retry
  is the obvious one.
- **`waitForChallengeToClear()` races the rejection message, not just the timeout.** A refused code
  comes back `401 {"message":"Incorrect Code"}` and paints "Incorrect Code" in about a second, so
  waiting only for the digit boxes to hide spent the full 20s window before the fallback even started.
- **A SESSION FILE MAY ONLY BE DISCARDED ON PROOF OF REVOCATION - measured 2026-09-01.** Staging hung
  for ~6 minutes mid-run (06:36-06:42 UTC; the SPA painted nothing, login form included) and the old
  rule - "restore failed, so clear the file" - deleted a session the server still honoured, sending ~18
  scenario results into doomed fresh logins against an app with no login form. "The app did not accept
  the session" and "the app did not paint at all" are indistinguishable from the DOM, so
  `restoreSession()` now asks the API directly (one refresh POST) and splits three ways: **200** =
  session alive, the APP is broken - keep the file (refreshed, even), fail only that scenario with
  "VERIFIED ALIVE ... the app/staging is the problem, not auth"; **401/403** = provably revoked -
  discard and re-login; **network error/5xx** = API down - keep the file, fail naming the environment.
  Both non-401 outcomes convert to green on retry the moment staging recovers, with zero logins spent.
- **Fresh logins are serialized by a cross-process LOGIN LOCK** (`auth/loginLock.ts`, same O_EXCL
  file-lock shape as `utils/mfaAccountLock.ts`), double-checked: on acquiring the lock, `login()`
  re-checks the session file before logging in, because the previous holder usually just rewrote it.
  When a session genuinely dies, every scenario in flight discovers it within seconds of each other,
  and unserialized they stampede `POST /auth/login` - documented cap **5 per 15 minutes** - so one dead
  session became minutes of refused logins that the app shows NO error for. Under the lock: one death =
  one ~10s TOTP login, total, and every waiter reuses the file the winner wrote. Verified live with two
  workers racing a deliberately poisoned (signature-corrupted) session: both detected `HTTP 401`, both
  discarded on proof, exactly one logged in, the other queued and reused.
- If auth misbehaves in a run, delete the stale `auth/<role>.session.json` and re-run
  `--project=setup`.
- **Beyond the three env roles**, a suite-provisioned user (an arbitrary email/password, not a
  `UserType`) authenticates through `LoginPage.loginAsUser(email, password, { forceFresh })`,
  backed by `auth/customUserSessionStore.ts` (keyed by email) and `auth/customUserContext.ts`.
  Built for the RBAC toggle sweep; reusable by anything needing a fourth account.
  It returns `'authenticated' | 'password-reset-required'` rather than throwing, because a
  never-logged-in user is legitimately redirected to a forced password reset.
- **A newly created user's activation flow — the mail carries an INLINE OTP (re-confirmed live
  2026-09-29), and `getInitialPasswordFromEmail()` reads it.** Two OTP mails exist, and a user
  who has been reactivated has BOTH in their inbox:

  ```
  on creation:     "Get Started with Your NXTSTIM Account"   One-Time Password (OTP): *…*
  on reactivation: "Account Reactivation"                    One-Time Password (OTP): *…*
  ```

  The default subject matcher catches "get started" but NOT "Reactivation", so pass an explicit
  `subjectMatch` plus a `since` stamped before the triggering action — `utils/activateUserAccount.ts`
  (`ACTIVATION_MAIL_SUBJECTS`) does both. Logging in with the OTP lands on `/reset-password?key=…`
  (`pages/SetPasswordPage.ts`); submitting a new password lands on `/reset-success`, which does
  **not** authenticate, so a second login with the new password is required. The mail's CTA points
  at PRODUCTION via a click-tracker — never follow it as navigation.
  `getMfaCodeForEmail(email)` is the arbitrary-recipient twin of `getMfaCodeFromEmail(userType)`;
  both share one IMAP poll/search/parse helper.

  Superseded claim, kept only so a reader recognises it: a 2026-08-18 capture recorded the
  activation mail as a "NXTSTIM Password Reset Request" LINK with no inline password. On
  2026-09-29 the creation mail was the inline-OTP "Get Started" one again; if the link form
  reappears, that capture's recipe (resolve the tracker only to read `key`, reset against
  `BASE_URL`) is the way back.
- **Deactivate / reactivate** (`features/Parallel/Users/ReactivateAccount.feature`, the row-action
  banner in `UsersPage.ts`): the Users row menu is per sub-tab — Active: View Details + Mark as
  Inactive; Pending: Resend Email; Suspended: Reactivate Account; Inactive: View Details +
  Reactivate. Mark as Inactive / Reactivate are HIDDEN for Executive Admin users and for the
  admin's own row, so drive them on a suite-created custom-role user. Reactivating switches the
  list to Pending by itself and REVOKES the old password; the user re-activates via the
  "Account Reactivation" OTP.
  Seeded roles (measured 2026-09-29): Billing Admin / Monitoring Admin / Billing Officer are
  onboarded AND reactivated by a set-password LINK, not an OTP — `activateUserAccount()` handles
  both. Which of the ACTOR's toggles gate the menu depends on the TARGET: seeded Billing /
  Monitoring / Reporting Admin need Admin Management > Admins "Make Admins Inactive" /
  "Reactivate Inactive Admins"; custom roles and Billing Officer need User Management > Users
  "Mark User as Inactive" / "Reactivate Inactive User". A seeded Billing Officer is only LISTED
  for a role with "View Admins". Supervisors / Nurses / Support Staff each have their own
  "Make … Inactive" + "Reactivate Inactive …" toggles under their own category. **Seeded Billing Officer / Security Privacy
  Officer need BOTH sets:** the row MENU checks the User Management toggles, but the SERVER
  treats them as admins — `PATCH /api/users/:id/active` answers 403 "You do not have permission
  to change the status of a \"billing_officer\" user" until the actor also holds "Make Admins
  Inactive" (measured). Showing an item the server will refuse is a UX bug worth reporting. The app can SEND a creation mail minutes late (4.5 min measured), which is
  why each activation step extends the test budget by `ACTIVATION_MAIL_TIMEOUT_MS`.

- **UPDATE 2026-08-29 — the activation mail has TWO shapes, and only one of them is broken.**
  Provisioning four new users this day produced both, hours apart, on the same app:
  - **"Get Started with Your NXTSTIM Account"** — carries the credentials INLINE as
    `Email: *…*` / `One-Time Password (OTP): *…*`. `extractInitialPassword()` reads this
    correctly (verified against a live message) and the subject matches
    `DEFAULT_SET_PASSWORD_SUBJECT_MATCH` via its `get started` branch. So
    `getInitialPasswordFromEmail()` is NOT broken for this shape — the blanket claim above is
    too strong.
  - **"NXTSTIM Password Reset Request"** — link only, no password anywhere. This is the shape
    the note above describes, and it fails twice over: the subject does not match the filter
    (it reads `Password Reset`, the regex wants `reset password`), so the reader times out
    saying "no mail" rather than failing on the parse.
  Which shape arrives is not yet understood — same admin, same role, same wizard, both seen
  within hours. So a provisioning path must handle BOTH: read the OTP if present, else take
  the link.
- **The reset link is a SendGrid click-tracker pointing at PRODUCTION.** Never navigate a
  browser to it. Resolve it with a plain HTTP fetch ONLY to read the `key` token out of the
  final URL, then perform the reset against `BASE_URL/reset-password?key=…` — the token is
  minted by the staging backend that created the user, so staging stays the only host acted on.
- **The app bounces an AUTHENTICATED visitor off `/reset-password` to the dashboard.** Creating
  the user leaves the context logged in as Executive_Admin, so the reset form never renders and
  the wait dies on `input[name="password"]` while the app shell is on screen. Clear the
  context's cookies before opening the reset URL.
- **A duplicate email is refused SILENTLY — and sends no second mail.** Re-running a
  provisioning step for an address that already exists therefore hangs waiting for an
  activation mail that will never arrive, which reads as a mail-delivery fault. Check for an
  existing activation mail (or a working login) before creating.

## MFA feature area (`pages/MfaPage.ts`, `steps/MFA.ts`, `features/Serial/MFA/`)

Runs Serial (one worker) against its OWN account - never a role account, because these scenarios
turn the acting account's MFA on and off and `auth/<role>.session.json` is shared by the whole
suite. `utils/mfaAccounts.ts` enforces that with `assertNotARoleAccount()`.

- **THE ACCOUNTS ARE POOL SLOTS THE SUITE PROVISIONS AND OWNS, not `.env` addresses it trusts
  (`utils/mfaPoolAccounts.ts`, added 2026-09-08).** This closes the one failure mode that has now
  taken the whole area down TWICE - 33 of 49 failures on 2026-09-04 and 32 of 55 on 2026-09-08 -
  and the recurrence is the point: a manual repair script existed after the first occurrence
  (`scripts/mfa-account-doctor.ts`) and the deadlock came back anyway, because nothing PREVENTED
  it. The deadlock: an account enrolled on Authenticator while this machine holds no working
  secret cannot be logged into, so it cannot reach Settings, so it can never be re-enrolled. A
  gitignored `auth/*.mfa.json`, an interrupted run, an enrolment on another machine, or a rotation
  after the env seed was written all produce it.
  - Each feature file maps to a SLOT (`main`, `emailmfa`, `login`, `switch`, `recovery`) via
    `poolSlotForTags()`, recorded in gitignored `auth/mfa-pool-<slot>.account.json` (email +
    password; the TOTP secret stays in `mfaSecretStore`).
  - On a slot's first use the configured `.env` account is PROBED over HTTP and adopted only if it
    proves loggable. **Holding a secret is not the test - the secret is spent against
    `/auth/mfa/verify-login` and believed only on a 2xx**, because a stale-but-valid-looking
    `MFA_TOTP_SECRET` is exactly what produced the app's generic "Incorrect Code" on eleven
    scenarios. An unusable account is REPLACED by a freshly provisioned one, recorded, and used
    from then on.
  - **Recovery needs no admin API and no script: delete `auth/mfa-pool-<slot>.account.json`** and
    the next run provisions and records a replacement.
  - Provisioning is serialised per slot with `acquireMfaAccountLock('mfa-pool-slot:<slot>')` plus a
    re-read after acquiring. `chromium-mfa` is fullyParallel, so without it six workers on a cold
    slot would each create an account - and this app cannot delete a user.
  - Cost, stated plainly: a replaced slot leaves the old account on the tenant forever. That is why
    adoption is tried first and provisioning happens only on proof.
- **`/mfa-setup-required` IS A RECOVERABLE STATE, NOT A FAILED LOGIN - confirmed live 2026-09-08.**
  An account with MFA off authenticates normally (`POST /api/auth/login` answers
  `200 {accessToken, refreshToken, roles, requireMfaSetup:true}` - real tokens) and the SPA parks
  it on a forced-setup wall: "Your grace period to enable multifactor authentication has expired
  ... You won't be able to use other features until MFA is enabled." It offers the SAME
  `input[name="mfa-method"][value="totp"|"email"]` radios and "Enable MFA" button as the Settings
  panel, which is what lets `activateAuthenticator()` drive it unchanged. Two consequences:
  Settings is unreachable from here by design, so the usual `login -> openSettings -> enable`
  recovery cannot run and the enrolment must happen ON the wall; and before `loginToPortal()`
  handled it, this threw `did not reach the dashboard ... App said: "no error message on screen"`,
  which reads as a rejected credential and is nothing of the kind. It now enrols Authenticator
  (not Email - it wants a locally derivable code) and captures the secret.
- **`POST /api/auth/mfa/admin-disable/{userId}` exists and is wired to NO UI.** Read out of the app
  bundle 2026-09-08: the endpoint and its mutation hook ship in the client, but nothing renders a
  control for it, so it is API-only. It is the only way to clear MFA on an account nobody can log
  into - which is why the pool above provisions a replacement instead of depending on it.
  `GET /api/users/list?searchTerm=<email>&searchAttribute=email` resolves an address to its `id`
  and also reports `mfaEnabled`/`mfaMethod`, which is the cheapest way to read an account's real
  MFA state without driving the UI. (`search=` is ignored by that endpoint - it silently returns
  everyone, so a client-side "did I get a match" check is mandatory.)
- **`.env` needs four MFA values, and two of them are easy to miss**: `MFA_EMAIL`/`MFA_PASSWORD`
  for the main account, plus `RATE_LIMIT_EMAIL`/`RATE_LIMIT_PASSWORD` for the two `@RateLimit`
  scenarios. The rate-limit account is deliberately SEPARATE and is not defaulted to the main one:
  those scenarios exhaust the verify budget for the whole window, so sharing the account would
  fail every MFA scenario that ran afterwards with "Too many requests" - a cascade that says
  nothing about the app.
- **A failed login renders NO error anywhere in the UI - confirmed live 2026-08-29.** `POST
  /api/auth/login` answers `400 {"message":"Login failed, Invalid Credentials"}` and the app shows
  no toast, no inline message and no `[role="alert"]`; the form just sits there still filled in.
  So the UI cannot be asked why a login failed. `MfaPage.captureLoginRejection()` reads the
  response instead and `submitCredentials()` fails immediately quoting the server's own message.
  Before that, a stale password in `.env` surfaced ~45s later as "did not reach the dashboard
  after the MFA challenge. App said: no error message on screen" - which points the next reader at
  a selector bug in the challenge screen that was never involved. `getErrorText()` does not cover
  this either: it matches only the invalid-code and rate-limit phrasings.
- **Read a `Response`'s STATUS synchronously; never gate a failure on its body.** Measured: inside
  a running test `response.text()` did not settle in time, so a handler that only recorded the
  refusal after parsing the body recorded NOTHING - the outcome race fell through to its 30s
  timeout and the caller reported the old blank message as though the listener had never fired.
  The identical handler settles in ~400ms in a bare Playwright script, so this is not reproducible
  outside a test run. `captureLoginRejection()` therefore records `response.status()` in the event
  handler itself and treats the body as a bounded (3s) enrichment.
- **The TOTP secret rotates on every activation, and the suite activates constantly.** The app
  shows it exactly once, on the QR/manual-entry screen; `utils/mfaSecretStore.ts` persists it to
  gitignored `auth/mfa-*.mfa.json`. `MFA_TOTP_SECRET` (see the env-var list above) only SEEDS an
  account enrolled by hand - the store always wins, because a suite run re-activating the
  authenticator rotates the secret server-side and both the env value and any phone authenticator
  holding the old one immediately stop working. **Running these scenarios will therefore desync a
  human's authenticator app for the MFA account.** That is inherent to what they test, not a bug -
  but it is why the MFA account must never be one a person needs to log in with.
- **The mailbox connection DROPS mid-wait, and it used to read as "no mail".** Measured
  2026-08-29: a long-lived `ImapFlow` connection polling every 3s was dead after ~2 minutes -
  `search()` answered falsy and the next `getMailboxLock()` threw `NoConnection`. One scenario in
  that run failed with a bare `Error: Connection not available`; the rest of the email failures
  were the same drop wearing a disguise, because `findInMailbox()` coerced the falsy search with
  `|| []` and reported an unread mailbox as an empty one. `findInMailbox()` now re-opens the
  connection on any failed poll, treats a non-array SEARCH result as a failed READ, and says so in
  the timeout message. Things this was NOT, each ruled out by measurement before the fix: delivery
  lag (0-3s from send to IMAP arrival), post-connect visibility (a persistent connection sees new
  mail within 5s), the server-side `TO:` search (19 hits for the plus-alias), subject matching, and
  code extraction (both mail templates carry the 6 digits in the plain-text part).
- **`isOnLoginPage()` must WAIT.** `goToLoginPage()` resolves on `domcontentloaded` and this SPA
  paints the login form after that, so an instant `isVisible()` races the render. Observed both in
  a failing scenario ("Expected the primary login page to be displayed") and by hand - the same
  `input[name="email"]` query answered "not found" immediately after the navigation and found it
  moments later.
- **The two MFA methods fail for completely different reasons - do not debug them together.**
  Authenticator App is local TOTP (`utils/totp.ts` + the secret store); Email Verification is an
  IMAP read (`utils/MFA_util.ts`). A broken TOTP secret and an unread mailbox both surface as
  "Incorrect Code" or a timeout on the same 6-digit input, so always establish WHICH method the
  account is actually on first - the login response says so (`"method":"totp"` vs `"email"`).
- **Trusted devices: the copy and the element type are both confirmed live now.** The notice reads
  "We noticed you haven't marked this device as trusted. To make your future logins quicker, you
  can mark this device as trusted." (typographic apostrophe - match it with `haven.t`), and
  **"Mark As Trusted" is a clickable `generic`, NOT a `<button>`**, so `getByRole('button')` never
  matches it. Both were best-guess before and both were wrong, which cost three scenarios - and
  worse, produced a VACUOUS PASS on the fourth: the scenario asserting the control is ABSENT read
  the same broken locator, so it "passed" by failing to find something it could never have found.
  Fixing the locator made all four real (4/4 green). This is the calibration rule from the RBAC
  sweep in another guise: an absence check is only meaningful once some other check has proved the
  same locator can find the control when it IS there.
- **THE TRUSTED DEVICES LIST AND THE TRUST MODAL BOTH EXIST - two `@fixme` reasons were wrong, read
  out of the app bundle 2026-09-03.** The older claim that the list is "a screen no page object has
  ever driven, and inventing selectors would produce a check that cannot distinguish 'control
  absent' from 'screen not painted'" was a statement about this repo, not about the app, and it was
  taken as if the screen might not exist. It does, on **`/settings`** below the MFA panel (the same
  page `MfaPage.openSettings()` already reaches):
  - section heading `Trusted Devices`, then "Manage the devices you have marked as trusted. These
    devices don't require a Multifactor Authentication code when signing in.";
  - one row per device carrying the device LABEL (fontWeight 600), then either `Currently active`
    (with a green dot) or a `MMM DD, YYYY hh:mm A` last-active timestamp, then the location when
    the device has one - i.e. exactly the name / last active / location trio the source test case
    asks for;
  - the delete control is an IconButton with **`data-testid="trusted-devices-delete-icon-button"`**
    under a `Remove device` tooltip, and it opens a `Remove trusted device` confirmation whose
    success toast is `Device removed` (the dialog component passes `Trusted device removed`, so
    accept either);
  - **the empty state is gated on MFA being DISABLED** ("You haven't marked any devices as trusted
    yet...") - an MFA-enabled account with no devices renders neither it nor a row, which is a
    vacuous-pass trap for any "the list is empty" check;
  - endpoints, for orientation only: `GET {auth}/devices`, `DELETE {auth}/devices/{id}`,
    `POST {auth}/devices/trust`, `POST {auth}/devices/prompt/dismiss`.
  **And the "7-day recurring trust modal" is really a NEW-DEVICE prompt**, so it is displayable on
  demand from a fresh browser context rather than needing 7 days to pass: title `Do you want to
  trust this device?`, body opening "We noticed you're logging in from a new device", buttons
  `[data-testid="trust-device-yes-button"]` (`Yes, Trust This Device`, label flips to `Trusting…`
  while pending) and `[data-testid="trust-device-no-button"]` (`No, Don't`, which POSTs
  `/devices/prompt/dismiss`). `untrusted_prompt_days` 7 is the RE-prompt interval. Do not confuse
  this modal with the `Set-up Multifactor Authentication` modal, which shares its shell.
  What genuinely remains untestable here is only elapsed real time: the 1-month expiry and the
  "prompts again after another 7 days" half.
- **THE AUTHORITATIVE RATE-LIMIT CONFIG, supplied by the team 2026-08-31.** Every earlier number
  in this file and in `mfa-rate-limit.feature` was inferred from test-case prose; these are the
  real settings, and `mfa-rate-limit.feature`'s header carries the same table. MFA-relevant rows:

  | Endpoint | Allowance | Window |
  |---|---|---|
  | `POST /auth/login` | 5 | 15 min |
  | `POST /auth/mfa/verify-login` (the login challenge) | 5 | 15 min |
  | `POST /auth/mfa/resend-email` | 1 | 1 min |
  | `POST /auth/resend-otp` | 3 | 10 min |
  | `POST /auth/mfa/setup/totp/verify` (first-time Authenticator) | 5 | 1 hour |
  | `POST /auth/mfa/setup/totp/verify-code` | 10 | 1 hour |
  | MFA verify totp/email/disable/switch | 5 | 1 hour |
  | `POST /auth/devices/trust` | 5 | 1 hour |
  | Global (all routes) | 100 | 1 min |

  Non-endpoint MFA config from the same sheet: `trusted_device_days` 30, `untrusted_prompt_days` 7,
  `backup_codes_count` 10, `max_verify_attempts` 5. The first three are already asserted
  (`trusted-devices.feature`'s 1-month and 7-day scenarios, both `@fixme` for want of elapsed real
  time; `recovery-codes.feature`'s "exactly 10 unique codes"). **`max_verify_attempts` 5 is not
  covered by anything** — it is a per-challenge attempt counter, distinct from the hourly verify
  budget, and no scenario exercises it.
- **CORRECTION 2026-08-31 — the login-challenge scenario asserted a limit belonging to a different
  endpoint.** It burst 10 requests expecting the 11th to be blocked, on the strength of the
  "10 per hour" row — which is `/auth/mfa/setup/totp/verify-code`, an endpoint it never touches.
  The login challenge posts to `/auth/mfa/verify-login`: **5 per 15 minutes**. Both scenarios now
  burst 5, collapsed into one `Scenario Outline` since the allowance is 5 on both endpoints.

  Be precise about what the wrong number did and did not cause, because the obvious inference is
  wrong: it did NOT make the throttle fire early mid-burst. Measured before the fix, the app served
  all 10 and did not block the 11th; measured after, it serves all 5 and does not block the 6th
  (2026-08-31, cold throwaway account, both runs). The limiter simply does not engage, so the wrong
  allowance changed nothing about the failure — it only meant the scenario was probing a boundary
  the endpoint never had. What the fix buys is a measurement of the RIGHT boundary, which is what
  makes the app finding below reportable to the team.

  Note the residual ambiguity, and why it is
  harmless: the login challenge could arguably fall under "MFA verify totp/email/disable/switch"
  (5 per hour) instead, but **both readings allow 5**, so only the retry-after wording differs and
  `verifyRateLimitMessage()` wildcards digit runs.
- **A full run makes far more login and verify requests per account than these caps allow, and
  the caps do not appear to bite.** `mfa-login.feature` alone drives ~9 scenarios against one
  pool account at 2+ logins each — well past `/auth/login`'s 5 per 15 minutes — and the file
  passes. Do NOT read that as the caps being wrong; read it as "not measured". Nobody has
  established whether these limiters key on account, IP, or both, and the rate-limit scenarios
  found that a freshly created account is not throttled at its documented allowance at all (see
  the app finding below). Worth measuring before any change that increases login volume.
- **APP FINDING (open, both `@RateLimit` scenarios fail on it) — neither MFA verify endpoint
  enforces its cap.** Measured 2026-08-31 against the corrected allowances, each on its own
  brand-new throwaway account with a provably cold budget. Both endpoints behave identically:

  | Endpoint | Config | In-limit served | Request past the cap |
  |---|---|---|---|
  | `POST /auth/mfa/setup/totp/verify` (first-time Authenticator) | 5 / 1 hour | 5/5, no throttle | `rejected`, not blocked |
  | `POST /auth/mfa/verify-login` (login challenge) | 5 / 15 min | 5/5, no throttle | `rejected`, not blocked |

  The 6th request comes back as an ORDINARY invalid-code rejection — no throttle banner, no
  "Too many requests" copy. So the allowance itself is honoured (all five in-limit requests are
  served, and none is throttled early, which is the half the scenarios assert green) and only the
  cap is missing. The same shape was measured before the allowance was corrected: 10/10 served,
  11th not blocked. **Leave these two failing** — they are the report, and they will go green by
  themselves once the limiter is enabled. Do not soften the assertion to make the suite green.
- **The MFA suite makes heavy use of one alias's mailbox.** Measured 2026-08-29: a single full MFA
  run sent **39 code emails to one alias in 75 minutes, peaking at 32 in a rolling hour**. Recorded
  as a volume fact only — the conclusion originally drawn from it (that the app stops SENDING past
  a cap) was measured and retracted, see the next bullet. What the VERIFY budget does explain is a
  rate-limit scenario reporting `0/5 requests served before the cap engaged`, which means a sibling
  scenario or an earlier run inside the same window had already spent it. That is why the
  `@RateLimit` scenarios now provision a brand-new account each.
- **RETRACTION 2026-08-29 — there is no ~10/hour cap on SENDING codes.** An earlier note here
  (and several failure diagnoses) blamed the email scenarios' timeouts on the app refusing to
  send once an account passed 10 code requests in an hour. Measured directly: the app delivered
  **92 code emails to a single alias inside one hour**, and 47/30/11 to three others in the same
  window. The documented 10/hour cap is on **VERIFYING** a code (the endpoint
  `mfa-rate-limit.feature` exercises), not on requesting one. So a "no new code email arrived"
  timeout is NOT evidence of a send cap - check the mailbox for that alias before reaching for
  that explanation, because it will usually show plenty of mail. What the cap does explain is
  the rate-limit scenarios' own `0/5 requests served before the cap engaged`, which is the
  verify budget, spent by a sibling scenario or a previous run.
- **COMPLETING AN EMAIL-VERIFICATION ACTIVATION NAVIGATES AWAY FROM SETTINGS - measured 2026-09-08,
  and the two wrong diagnoses on the way are the useful part.** "Verify that the user can verify the
  Email MFA code successfully" asserts an "Enabled" chip right after the success modal, and read
  `Expected: "enabled" Actual: "not enabled"`. Two plausible theories were tried and BOTH were
  wrong: (1) "the chip paints late" - polling changed nothing, and the improved message then said
  `no method enabled at all` after a full 10s, which is not what a slow chip looks like; (2) "the
  panel is stale behind the modal" - the server seemed to confirm it, since
  `GET /api/users/list?searchTerm=<email>&searchAttribute=email` reported `mfaEnabled=true
  mfaMethod=email` for the very account whose panel claimed nothing was enabled, so the enrolment
  HAD succeeded. A reload still failed, and `reloadSettingsPanel()`'s own guard printed the actual
  cause: **the page was at `/monitoring`**. The activation leaves the user on the dashboard, so the
  step was reading a screen with no MFA panel at all. `verifyMethodEnabled()` now re-opens Settings
  (or reloads, when it is already there) before deciding. Two lessons: **the server's own state is
  the cheapest way to tell "the app did not do it" from "the test cannot see it"**, and the
  unreadable-panel GUARD is what made this findable - it refused to report "no method enabled" for
  a page it could not read, which is exactly the vacuous answer that would otherwise have been
  believed. Only the PRESENCE direction may retry or re-navigate; `verifyNoMethodEnabledFresh()`
  asserts absence and must never poll, or it would wait out the window and pass for the wrong reason.
- **A TRUSTED-DEVICE LABEL IS NOT AN IDENTIFIER - measured 2026-09-08.** Every browser context this
  suite trusts reports itself as **"Windows · Chrome"**, so an account accumulates one
  identically-labelled row per trusting scenario (three, on the run that caught this). "Verify that
  the user can revoke a trusted device" asserted the LABEL was gone afterwards, which a correct app
  can only satisfy by deleting devices the scenario never touched - so it failed permanently and
  got worse every run. It now asserts the COUNT of rows carrying that label dropped by exactly one
  (`verifyTrustedDeviceCountDropped`), which is what "revoke a device" actually means; the old
  label-based `verifyTrustedDeviceListed()` was DELETED rather than left unused, so the wrong
  premise cannot be picked up again. `verifyCurrentDeviceTrusted()` remains the way to ask about
  THIS device - it keys off the "Currently active" marker, which really is unique.
- **A logged-OUT settings page reads as "this account has no MFA enabled", and that lie
  re-provisions the account mid-scenario.** Measured 2026-08-31. `isAnyMethodEnabledFresh()` /
  `isMethodEnabledFresh()` infer the enabled method from the presence of the panel's radios, so a
  page with no radios *because nothing could be read* answered `false` just as confidently as an
  account with MFA genuinely off. `the user is on the MFA verification screen` consulted it
  directly after `the user's MFA method is "Authenticator App"` — a Given that deliberately ends
  logged out — and duly "healed" the account onto **Email Verification**. The login then
  presented the emailed-code challenge, the `When` typed a TOTP into it, the app correctly
  refused, and the scenario failed as `Expected NOT to be on the MFA verification screen`: a
  phantom failure naming the symptom and nothing about the cause, plus a 20s dead wait and a full
  disable+enable round trip on every one of the nine scenarios that pair those two steps. Three
  things closed it, and the second is the general lesson — this is the unreadable-value rule the
  page objects already follow, applied to a page rather than a grid cell:
  - both `*Fresh()` readers now go through `reloadSettingsPanel()`, which **throws** when the
    panel never paints instead of reporting an empty account;
  - the self-heal is gated on `state.method` (set by every method-naming Given) rather than on
    reading the panel, because reading it needs a session those Givens have deliberately dropped.
    The rate-limit scenario is the only consumer that arrives with no method named, and the only
    one that needs the heal;
  - `MfaPage.challengeKind()` is a **three-valued** reader (`email`/`authenticator`/`unknown`) used
    to refuse typing a TOTP into an emailed challenge. `isEmailChallenge()` stays two-valued and
    is still right for *choosing* a code — a wrong guess merely gets rejected — but a caller that
    reads its `false` as "definitely authenticator" would invent failures on a half-painted screen.
- **The MFA code mail's subject is "Your NXTSTIM verification code"**, which
  `DEFAULT_SUBJECT_MATCH` matches on its `verification code` branch, and no caller overrides
  `subjectMatch`. Recorded because "the reader is filtering the mail out" is the first theory
  everyone reaches for when a code-entry scenario fails, and it has never once been the cause here.

## Password reset feature area (`pages/ResetPasswordPage.ts`, `steps/ResetPassword.ts`, `features/Parallel/ResetPassword/`)

The self-service reset flow plus a new user's forced first-login reset. Runs Parallel. Everything
below was measured live 2026-09-01 - by driving the real screens AND by reading the app's own
bundle, which is the authority on the client-side rules.

- **The routes, read out of the bundle's own `Jr.AUTH_ROUTES`** rather than inferred: `/login`,
  `/forgot-password`, `/check-email`, `/reset-password`, `/reset-success`, `/link-expired`,
  `/mfa-verify`. The flow moves BETWEEN screens rather than updating one - a confirmation is a
  navigation to `/check-email`, and a bad token is a redirect to `/link-expired` (NOT an inline
  error, which is what the source test cases predicted).
- **THE 3-REQUEST CAP IS SERVER-SIDE AND IT PERMANENTLY SUSPENDS THE ACCOUNT.** This is the single
  fact that governs the whole area. `POST /api/auth/forgot-password` answers
  `201 {"forgotPasswordAttemptCount":1|2|3}`, then:

  | Request | Answer |
  |---|---|
  | 4th | `400 "Too many attempts. Your account has been blocked. please contact administration"` |
  | 5th+ | `400 "Your account is suspended, please contact support@nxtstim.com"` |

  and **the account then cannot log in at all** (verified: a login that had just succeeded with the
  same password came back refused). Nothing expires - the app's own on-screen "Try again in 30
  minutes" copy is misleading, and the source's "Maximum resend attempts reached. Please try again
  later." does not exist anywhere. This confirms, precisely, the "more than three reset requests
  suspends an account" hazard Deferred item 1 had recorded.
  **Consequence:** every scenario here provisions its OWN throwaway account
  (`utils/resetPasswordAccount.ts`) and none may ever touch a role account - the same hazard
  `utils/mfaAccounts.ts` guards with `assertNotARoleAccount()`, except worse, because one run of the
  cap scenario would end that role's day. Even a dedicated `.env` account would survive exactly one
  run, which is why this area provisions rather than configures.
- **An UNREGISTERED address gets an identical `201` and its count never advances** - the
  anti-enumeration behaviour, and what makes that scenario assertable at all. It also means the cap
  can only be measured against a registered account.
- **A PENDING account is refused by forgot-password entirely**:
  `400 "Your account is in pending state, please use the link provided in your email to reset your
  password"`. A test that skipped activation would read that refusal as the cap engaging and "pass"
  having proved nothing - hence the throwaway is fully activated first.
- **A PENDING account's LOGIN is refused on account STATE, before the credential is looked at** -
  the same "pending state" message for a right OR a wrong password, identically. So "an incorrect
  OTP shows an explicit error" is not testable on such an account: there is nothing to distinguish
  it from. `verifyLoginRefused()` therefore takes a LIST of acceptable messages, and credential
  checking proper is asserted against an ACTIVE account ("the old password is refused").
- **Two controls in this flow are bare `<p>` elements, not links or buttons** - `getByRole` never
  matches either, the same trap the MFA area's "Mark As Trusted" cost three scenarios:
  - the login page's **"Forgot Your Password?"** (TITLE case; the source writes it lower-cased);
  - the **resend control** on `/check-email`, whose three states are told apart ONLY by its text:
    `"Resend Email in MM:SS"` (cooling down), `"Resend Email"` (clickable, `cursor: pointer`), and
    `"Max attempts reached. Try again in MM:SS"` (capped). `resendState()` is three-valued with an
    explicit `unknown` for exactly the reason `MfaPage.challengeKind()` is - an unpainted screen has
    no text and would otherwise read as "clickable".
- **The resend cooldown (60s) is CLIENT-side**, driven by `localStorage` keys `resendTimerExpiresAt`
  / `resendAttempts` / `cooldownExpiresAt` (JSON-stringified values). The cap is not. That split is
  what makes `fastForwardResendCooldown()` legitimate for the cap scenario - the server refuses the
  4th request whatever the client believes - while the cooldown's own scenario waits out the real 60
  seconds, because fast-forwarding there would make a broken cooldown pass.
- **`/reset-password` and the Settings "Change Password" modal are DIFFERENT SURFACES** with
  different field names and different copy. Mixing them up produces a failure that reads like an app
  defect:

  | | reset screen | Settings modal |
  |---|---|---|
  | fields | `password` / `confirmPassword` | `newPassword` / `confirmNewPassword` |
  | mismatch | **"Passwords must match."** | "Password does not match." |
  | checklist captions | "8 characters minimum", "One uppercase letter", ... | same words, lower-cased |

  The source test cases quoted the MODAL's mismatch wording for the reset screen. Note also that
  `SetPasswordPage.passwordRules()`'s docstring lists the capitalised captions as confirmed - that
  is right for the reset screen; the lower-cased variants belong to the modal.
- **The strength meter has NO "Weak"/"Medium"/"Strong" label anywhere** - it is a
  `.MuiLinearProgress-determinate` whose `aria-valuenow` is `satisfiedRules / 5 * 100`, painted
  `rgb(255,0,0)` below 50, `rgb(255,165,0)` below 80, `rgb(0,128,0)` at 80+. Checklist ticks are
  carried by the ICON (`svg[data-testid="CheckCircleIcon"]` vs `CancelIcon`), not by any class or
  aria state on the row. Both blocks only render while the New Password field is non-empty.
- **A HARDCODED STRENGTH TABLE WOULD HAVE BLAMED A CORRECT APP.** The source called `Abcdef123` an
  orange/"Medium" password; it satisfies 4 of 5 rules, so the app scores it 80 and paints it GREEN,
  correctly by its own formula. `verifyStrengthAndChecklistFor()` therefore DERIVES the expectation
  from the app's own rules (length >= 8, `/[A-Z]/`, `/[a-z]/`, `/\d/`, a Unicode
  punctuation-or-symbol test) and cross-checks the feature file's claimed score against that
  derivation BEFORE either is compared to the app - so a wrong expectation fails saying "fix the
  expectation, not the app". `abcdef12` is the genuine 3/5 orange case.
- **Nothing in this area can be submitted until it is valid** - "Reset Password" stays disabled
  until both fields are filled, matching, and all five rules pass; "Send Reset Link" stays disabled
  for every malformed address. So the source's "the user submits, then an error appears" is not a
  reachable sequence anywhere here, and the scenarios assert the live error AND the disabled
  control. Malformed emails have TWO messages: `"Please enter a valid email address."` (most shapes)
  and `"Invalid email domain format"` (a bare `missing@domain`).
- **The email field renders a zero-width-space SPACER helper text.** A naive helper read returns
  `["​", "the real error"]`, so "the first helper text is the error" logic reports an empty
  expected value - the unreadable-value trap this file documents for grid cells, in a new guise.
  `helperTexts()` strips it.
- **Paste IS genuinely blocked on the reset screen's Confirm Password field** (`onPaste`, `onCopy`,
  `onCut` and `onContextMenu` all `preventDefault()`). Asserted by whether a dispatched `paste`
  event is cancelled plus Ctrl+V leaving the field empty - NOT by driving a real clipboard, because
  a paste that yields nothing because the CLIPBOARD was empty is indistinguishable from one the app
  blocked, which is a vacuous pass. The check also asserts typing still WORKS, without which "paste
  is blocked" could not be told apart from "the field is read-only".
- **THE TWO TOKEN LIFETIMES DIFFER.** The `key` is a JWT carrying `{ email, iat, exp }`: a
  forgot-password reset link lives **900s (15 min)**, while a new user's ACTIVATION link lives
  **43200s (12h)**. `decodeResetKey()` reads both without waiting them out. The 15-minute one is a
  real budget - a scenario that requests a reset and then polls the mailbox for minutes must not sit
  on the key.
- **THE ACTIVATION MAIL'S TWO SHAPES ARE REAL, AND THE LINK SHAPE IS WHAT ARRIVES NOW.** The Auth
  section above already records both shapes; this area's first live run got the LINK shape on **all
  three** accounts. A step that handled only the inline-OTP path failed on that run - the test being
  wrong about the app, not the app misbehaving. Any first-login path must handle both.
- **Clearing cookies makes the app raise its "Session Ended" MuiDialog, whose backdrop swallows the
  next click.** Every entry point here clears cookies first (an authenticated visitor is bounced off
  these unauthenticated routes), and the scenarios' own provisioning logs in as Executive_Admin, so
  there is always a session to lose and this is reached reliably. Measured: the click on "Forgot
  Your Password?" retried for the full 30s action timeout reporting only "subtree intercepts pointer
  events", which reads like a bad selector and is nothing of the kind. Same fix as `LoginPage`'s and
  `SetPasswordPage`'s.
- **FIXED A PRE-EXISTING CLEANUP BUG IN `utils/throwawayMfaAccount.ts` - IT AFFECTED MFA TOO.** Its
  `deactivate()` searched the Users list tab-blind, and that list only searches within the selected
  status sub-tab, defaulting to Active - so it reported "Could not find ... to deactivate" for EVERY
  account and silently left them all active. It now searches each candidate tab in turn. Note the
  residual, which is the app and not a cleanup fault: a **Pending** row's kebab offers "Resend
  Email" where an Active row offers "Mark as Inactive", so an account that was never activated
  cannot be deactivated through any UI path and stays on the tenant as a Pending user.
- **THE RESET LINK IS A THIRD-PARTY REDIRECT, AND FOLLOWING IT WAS A REAL FLAKE SOURCE.** The mail
  never links straight to the app: it carries a SendGrid CLICK-TRACKER
  (`url*.nxtstim.com/ls/click?...`) whose final destination is PRODUCTION, so the token is read by
  resolving that redirect with a plain HTTP request and the reset is then performed against
  BASE_URL. Never navigate a browser to it. The resolver lived as an un-timed, un-retried
  `fetch(link)` copy-pasted into TWO files, and a dropped connection from the tracker host failed
  whichever scenario happened to be resolving a link - observed on two separate runs, in two
  different steps, surfacing only as `TypeError: fetch failed / read ECONNRESET`. Both copies are
  now one shared `utils/resetLink.ts` with a per-attempt timeout, backoff retries for transient
  conditions ONLY (a link that resolves and simply carries no `key` must fail at once, not three
  times), and a message naming the tracker host so a third party's outage is not mistaken for an
  app or token defect.
  Two traps worth keeping if that file is ever touched:
  - **a failed Node `fetch` hides its reason.** The thrown `TypeError`'s message is only ever
    "fetch failed"; the real cause is on `cause.code` (`ECONNRESET`/`ECONNREFUSED`, NOT present in
    any message), sometimes on `cause.message`, and for an AggregateError inside `cause.errors[]`.
    A first version read only `cause.message`, classified a textbook transient failure as
    permanent, and skipped every retry - caught by exercising the branches directly rather than by
    review.
  - **port 9 is not a usable "closed port" for testing this.** Node rejects it before any network
    attempt with `cause.message: "bad port"` and no code, which is correctly non-transient - so a
    probe pointed there proves nothing about retry behaviour. Use a high closed port (e.g. 59999)
    for a genuine `ECONNREFUSED`.
- **THE PASSWORD-CHANGE CONFIRMATION MAIL CARRIES NO LINK AND NO OTP, and reading it with an
  ACTIVATION reader reports the app as silent.** Measured 2026-09-02 by dumping the live message:
  "Your NXTSTIM Password Has Been Successfully Changed" is pure prose - its only address is a
  plain `support@` mailto and it contains not one http link. `getActivationFromEmail()` answers
  `null` for a body with neither an OTP nor a link, so `findInMailbox()` walked straight past the
  very mail it was waiting for; the scenario failed after 120s saying none had arrived and its
  own message then invited the reader to file an app finding. The mail is in the inbox within
  ~30s of every reset. A notification's ARRIVAL is the whole assertion, so match on its SUBJECT
  and nothing else - `waitForMailSubject()` in `utils/MFA_util.ts` exists for exactly that, and
  is the reader to reach for the next time a scenario asserts a mail rather than reads one.
- **CASE-INSENSITIVE MATCHING WORKS - the scenario that "found" otherwise was a mailbox miss.**
  Re-measured 2026-09-02: an UPPER-CASED local part answers `201 "Email sent successfully"` and a
  reset mail whose key decodes to the LOWER-cased account arrives normally. Recorded because the
  earlier failure looked exactly like the bug that scenario is designed to catch, and the app's
  anti-enumeration behaviour means the response body cannot tell the two apart - both casing
  steps now log the server's own answer alongside the mailbox result so a future failure says
  which half broke.
- **DELIBERATELY NOT COVERED, with reasons** (do not add these without changing the assertion):
  - **TC-4746, the audit-logging scenario** - the whole `PasswordResetSecurity.feature` was dropped.
    It asserts that each login/reset event is recorded with timestamp, email, IP and status, and
    that logs never contain plaintext passwords or tokens. Both halves need backend log access the
    suite has no route to; a UI-only version could only assert something it had not established.
  - **TC-4756, the expired-OTP scenario** - the activation credential expires two days after
    creation and there is no way to age one, mint a pre-expired one, or move the server's clock.
    Dropped rather than left as a `@fixme` that can never run. The sibling fact that IS measurable,
    the reset key's own `exp`, is covered above.
  - **the 30-minute lockout EXPIRING** - it does not expire (see the cap, above). Nothing to wait for.
- **Cost of a full run of this area, stated plainly:** 16 scenarios provisioning ~15 accounts, each
  costing ~1 minute (create + activate + IMAP poll), and this app cannot DELETE a user. Accounts are
  named `<mailbox>+pw<hex>@…` / "PwReset" so they are filterable, and one scenario deliberately
  SUSPENDS its account. Input-permutation scenarios were collapsed into table-driven ones
  (`DataTable`, as `steps/Clinic.ts` already does) specifically to cut that account count - as
  `Scenario Outline`s, each Examples row provisioned its own.

## RBAC permission-toggle sweep (`steps/RBAC.ts`, `utils/permissionToggleChecks.ts`)

Verifies that the Roles permission panel's toggles actually gate the UI — distinct from the
"do the 11 seeded roles hold the right permissions" matrix sweep, which is still deferred (see
Deferred item 1). Full as-built write-up is in `RBAC-PERMISSION-TOGGLE-PLAN.md`, which is
**gitignored** (`.gitignore:21`), so the load-bearing facts are repeated here.

- **REWORKED 2026-09-02 — ONE SCENARIO PER CATEGORY, RUNNING IN PARALLEL, ON ONE QA IDENTITY PER
  WORKER.** The area used to be TWO Playwright tests (one per sweep tier), each looping over every
  configuration against ONE shared QA role, pinned to the single-worker `chromium-serial` project.
  Both halves of that were wrong in ways that compounded, and both are fixed at the source rather
  than worked around:
  - **The report could not name a failing permission.** A tier-sized test failed once, at the end,
    with a truncated blob of ~83 mismatches; the only per-permission record was an attachment.
    Now: `features/Serial/RBAC/` holds four files — `RBAC_Provisioning.feature` (6),
    `RBAC_Baseline.feature` (2), `RBAC_Category_Permissions.feature` (a 13-row `Scenario Outline`,
    one per category) and `RBAC_Permission_Granularity.feature` (8 rows, the categories holding a
    high-risk permission with a check) = **31 tests**. The scenario title names the configuration,
    `runChecks()` opens a named report STEP per observation, and `utils/rbacSweepReport.ts` raises
    one **`expect.soft()` per mismatch** whose message names the permission and the direction. Soft
    is what lets a scenario keep going and still report every mismatch — the one thing the old
    bank-and-throw design got right, now without collapsing to a single row.
  - **The shared QA role was the only reason serial execution was needed.** Each worker now owns
    its own role + user, keyed by Playwright's **`parallelIndex`** (`utils/rbacSlot.ts`) — the
    right key because Playwright never runs two workers on one index at a time, and replaces a
    crashed worker with one carrying the same index. That IS the "nobody else is editing my role"
    invariant the global lock was buying, obtained from the scheduler for free. New project
    `chromium-rbac`, `fullyParallel: true`, `workers` = `RBAC_WORKERS` ?? min(`PARALLEL` ?? half the
    cores, **3**), clamped to `MAX_RBAC_SLOTS` (8).
  - **Identities are provisioned LAZILY, one per slot on first use** — a `PARALLEL=2` run creates
    two. That laziness is load-bearing, not thrift: this app cannot delete a user, so every slot is
    a permanent account on the shared tenant. **Slot 0 deliberately keeps the ORIGINAL role name
    and record path** (`QA Permission Toggle Role`, `testData/rbacToggleTestUser.json`) so existing
    environments reuse what they already have instead of orphaning it; slots 1+ are
    `QA Permission Toggle Role <n+1>` in `testData/rbacIdentity.<slot>.json`.
- **TWO SUBSTRING LOOKUPS HAD TO BECOME EXACT, and both would have failed silently.** Slot 0's
  names are PREFIXES of every other slot's, and this app's grids are matched with
  `filter({ hasText })` — a case-insensitive substring match (this file's own standing rule about
  it). Neither would have thrown; each would have quietly acted on another worker's fixture:
  - `RolePage.openRoleForEditByName()` now matches the roles grid's NAME CELL with `:text-is`
    (`roleRowExact()`), so slot 0 cannot open slot 3's role. `roleRow()` itself is untouched — the
    rest of `Roles.feature` relies on its substring behaviour.
  - `MonitoringPage.noteCard()` likewise, because the reference patient now carries **one note per
    slot**. That is needed because "Special Notes → Edit Notes" PERFORMS the edit — it writes a
    probe into the body and reads it back — so two workers on one note read each other's value and
    each reports a false mismatch. Notes are seeded for all 8 slots at provisioning time (not on
    demand) because a note must be authored by an ADMIN: with "Add Notes" revoked the QA user
    provably cannot create one, which is the whole reason the fixture exists. That is also the only
    reason `MAX_RBAC_SLOTS` is a cap at all.
  - **...and `noteCard()` was not the only note locator that needed it.** `editNote()`,
    `deleteNote()`, `verifyNoteVisible()` and `verifyNoteDeleted()` each carried their OWN
    unscoped `.note-title` + `hasText` + `.first()`, and fixing only `noteCard()` left them
    matching all eight cards. MEASURED 2026-09-02: `editNote()` opened the wrong card, the dialog
    pre-filled a different note's title, its `toHaveValue(currentTitle)` gate timed out, and the
    all-granted calibration reported "Edit Notes" as ABSENT — a check failure wearing a revoked
    permission's clothes, and the last mismatch in a 76-observation run. `deleteNote()` was the
    dangerous one: under the substring match it could have destroyed another slot's note, which
    the sweep cannot recreate. All four now route through `noteCard()`. **When you make one
    locator exact, grep for its siblings — a page object that finds the same record four
    different ways only needs one of them to be wrong.**
- **THE WORKER DEFAULT IS BOUNDED BY THE AUTH BUDGET, NOT THE CPU — corrected 2026-09-02.** The
  first default followed the machine (half the cores). On a twenty-core laptop that came out at
  eight, and the run failed with refused logins (`the login form is still on screen, so the
  credential was refused`) and 60s `Timed out … waiting for MFA code email`. Neither is a CPU
  problem: every worker's QA session costs ONE login that answers an **email MFA challenge over
  IMAP**, and a cold slot costs several more while its account is provisioned and activated —
  against a documented `POST /auth/login` cap of **5 per 15 minutes** and this suite's most
  failure-prone dependency. The default is now `min(threads, 3)`; `RBAC_WORKERS` overrides it and
  is clamped only by `MAX_RBAC_SLOTS`. Raise it only once the slots it needs are already
  provisioned — a COLD run at that width is what spends the budget.
- **THE REFERENCE COMMUNICATION EXPIRES EVERY CALENDAR MONTH, and its failure wears a permission
  bug's clothes.** CONFIRMED LIVE 2026-09-02: the app allows a communication to be deleted only
  within the calendar month it was uploaded, and says so on the row itself — the action cell swaps
  its delete control for a disabled one labelled `"Communications can only be deleted within the
  calendar month they were uploaded"`. The fixture was seeded 31 August, so from 1 September
  `"Delete Communications"` read `false` in EVERY configuration — the all-granted calibration
  included, which is precisely the signature this area treats as "the CHECK is wrong, not the app".
  It produced nine of one run's seventeen failures. The communication is now month-scoped
  (`referenceCommunicationNote()`) and re-seeded once per month, with the month recorded on the
  record so the on-demand gate stays a file read in between. The old rows are left alone —
  nothing can delete them. **Any future fixture whose eligibility depends on the clock needs the
  same treatment; a durable-looking fixture that silently ages out is worse than an absent one.**
- **A SLOT-TAGGED LAST NAME BROKE PROVISIONING, and the symptom named the wrong thing.** Tagging
  the new accounts' names with the slot NUMBER (`lastName: "QaUser1"`) trips a field validation
  this repo already knows about from the other direction: CONFIRMED LIVE 2026-09-02, the Add User
  wizard answers `"Last name may only contain letters, spaces, hyphens and apostrophes"` and leaves
  "Add User" `disabled`, so the click retried for its whole 30s action timeout and the failure
  pointed at the BUTTON. It was invisible on every existing environment, because slot 0's account
  predates the tagging and only a NEW slot provisions. `slotLastName()` suffixes a LETTER instead —
  the email keeps the digit, which is fine. This is the same trap `createUniqueUser()`'s own
  `toLetters()` mapping exists to avoid, so treat a disabled submit in ANY wizard as a
  field-validation question before a selector one.
- **EVERYTHING SHARED IS PROVISIONED ON DEMAND — "run the provisioning scenario first" is no longer
  expressible.** Nothing orders one scenario before another in a fullyParallel project, so the
  reference patient (`utils/rbacReferencePatientSetup.ts`), the two reference target users
  (`utils/rbacSharedFixtureSetup.ts`) and each slot's identity (`utils/rbacQaIdentity.ts`) are all
  created by whoever needs them, under `withSharedFixtureLock()` with a double-check after
  acquiring. The provisioning SCENARIOS still exist, and are not redundant: the fixtures only ask
  "does a record exist", while the scenarios re-assert every seeded fixture and then prove it is
  usable **by the QA user**, which is the only principal whose permissions are under test.
  The two shared TARGET users moved off the (now per-slot) identity record into
  `testData/rbacSharedFixtures.json`, and are MIGRATED out of a pre-slot record on first read —
  they name permanent users, so re-creating them would have been strictly worse.
- **The QA session is WORKER-scoped and logs in ONCE.** 31 scenarios paying a
  `loginAsUser(forceFresh)` each would be the most expensive and most failure-prone thing in the
  suite. The measured "a permission change reaches an open session on a plain RELOAD" is what makes
  one session per worker correct; `attachTokenKeepAlive()` refreshes the 15-minute accessToken
  underneath it. The reload doubles as the reset that makes a shared tab safe between scenarios —
  it destroys any MUI dialog or backdrop a previous check left open.
- **...and that login REUSES A SAVED SESSION — corrected 2026-09-02.** It first passed
  `forceFresh: true`, reasoning that a stored snapshot carries the app's persisted permission
  stores from whenever it was saved and this context exists to observe permission changes. The
  concern was real; the price was not. The QA account answers an **email MFA challenge**, so a
  fresh login is an IMAP round trip against this suite's most failure-prone dependency, once per
  worker per run — and it sank three runs in one day: two `Timed out after 60000ms waiting for MFA
  code email` and a bare `read ECONNRESET` mid-read, none of which say anything about a permission
  and all of which land as red rows in a permission report. `loginAsUser()` restores when a stored
  session is valid and falls back to the full credential + MFA flow when it is not, so the mailbox
  is still there when genuinely needed. The stale-store concern is closed outright by **one reload
  in the fixture before any scenario sees the page** — the app re-reads permissions on load, so
  every scenario starts from server truth whichever path authenticated it. `chromium-rbac` also
  runs `retries: 1` (unlike the other mutating projects) for the same class of transient: a real
  MISMATCH is deterministic and fails its retry too, so nothing is papered over.
- **`withRoleLock()` is now PER SLOT and `withSharedFixtureLock()` is the global one.** The slot
  lock is uncontended within a run by construction; it still earns its place across runs (two
  `playwright test` invocations on one machine both start at parallel index 0). Stale windows are
  sized per lock: 20 min for a slot (one configuration), 90 min for the shared one (a cold
  reference-patient provisioning legitimately runs ~15).
- **`chromium-rbac`'s `timeout` is 2,400,000ms and that is sized for the COLD path, not the warm
  one.** A warm scenario is ~2-6 minutes. On an environment that has never run this area, the first
  worker provisions the reference patient (~15 min) while every other worker waits on the shared
  lock *inside its own fixture setup*, which counts against the test timeout. A smaller ceiling
  would fail every waiting scenario on a cold run and blame the app. If cold runs become routine,
  the cleaner fix is a dedicated setup project, not a bigger ceiling — the on-demand path must stay
  regardless, since `testData/` is gitignored.
- **The Examples tables duplicate the category list, and a scenario fails on drift.** Gherkin cannot
  read a TypeScript array and the report's per-category rows come from Gherkin, so the duplication
  is unavoidable; `utils/rbacScenarioCoverage.ts` reads both feature files' `Examples` and compares
  them against `SWEEPABLE_CATEGORIES` and the high-risk registry, exactly as `diffCatalogue()` does
  for the permission catalogue against the live panel. Generating the `.feature` files was rejected:
  a generated feature file stops being readable as the specification.
- **A category with NO automatable signal of its own still gets a scenario** (the four
  `*-Management` ones and Security & Audit). Its own toggles report as `todo` — counted, loud, never
  a pass — while the "nothing else went with them" half is a real assertion about a real
  revocation. The old design skipped those configurations entirely, so over-broad revocation from
  those five categories was never measured at all.

- **The panel**: 13 categories → 51 feature groups → **112 toggles**, plus 13 category
  `.grant-all` switches. Committed as code in `utils/rolePermissionCatalogue.ts` — NOT in
  `testData/`, because that whole folder is untracked (quirk #2 above) and the sweep cannot run
  without it. `RolePage.getPermissionCatalogue()` reads the live panel and `diffCatalogue()` fails
  a scenario on drift, so a new/renamed toggle can't go silently unswept.
- **There is no per-feature-group master toggle** — the "feature" tier is a caption column. So the
  sweep batches by CATEGORY (`toggleGrantAllPermissions`) and isolates single toggles only where
  it must (`togglePermissionScoped(category, feature, permission, enabled)`, needed because 14
  rows share a label — "View Patient Tags", "View Communications", and Reports' six
  "View Report"/"Download Report" pairs).
- **"Full System Access" is a server-side override and does NOT cascade in the UI.** It is excluded
  from the all-ON baseline (`SWEEPABLE_CATEGORIES` = 12 of 13) because with it on, per-category
  differences cannot be observed at all.
- **"Save Changes" is disabled while the edit form is pristine.** Re-asserting a baseline the role
  already holds is a normal no-op — use `RolePage.saveRoleEditIfChanged()`, never a bare submit, or
  the click burns the whole action timeout.
- **A permission change reaches an open session on a plain RELOAD** (measured) — no re-login, no
  MFA round trip. That is what makes the whole design affordable, and it is what lets the QA
  session be worker-scoped rather than per-scenario. If it ever stops holding, every scenario
  reports the PREVIOUS configuration's capabilities; the fix is a forced fresh login in
  `refreshUserSession()`.
- **...but it says nothing about HOW SOON AFTER THE SAVE, and that gap is a real race — measured
  2026-09-02.** The "Billing" configuration saved successfully (the step logs `saved: true`) and the
  QA session, reloaded immediately afterwards, still offered every Invoices control: six mismatches
  reading *"should have been REVOKED but is still available"*. The identical scenario was clean on
  retry, so the save had landed and the session simply had not caught up.
  `waitForRevocationToSettle()` now reloads until the revocation is observable, bounded to 40s.
  **The way it avoids becoming a vacuous wait is the part worth copying:** it polls the MODULE-level
  sidebar signal (cheap, no navigation) and does NOT bank that reading — every check still runs
  afterwards against the live page — and the wait is BOUNDED, so an app that never gates the
  category yields a clean mismatch rather than a timeout. It is skipped where it could not work: a
  category with no module check, or one whose module is CO-GRANTED (User Management's `/users`
  correctly never disappears, so polling it would always burn the full budget). The general trap:
  **polling until the very thing you are about to assert is true guarantees your own assertion** —
  wait on a proxy, keep it bounded, and let the assertion read live state.
  **`refreshUserSession()` also mints a fresh accessToken before reloading, and that is labelled a
  HYPOTHESIS rather than a measurement.** Two explanations fit the stale reads: the app lags, or the
  permissions ride in the accessToken's own claims — in which case no number of reloads helps until
  that token is reissued, and the bounded waits would be papering over a window as long as the
  token's 15 minutes. `POST /api/auth/refresh-token` costs one request with no credentials and no
  MFA, so closing the second explanation is cheaper than distinguishing them. Non-fatal by design:
  if it fails, the reload is still the documented mechanism and the sidebar waits plus `retries: 1`
  remain the backstop. **If stale reads ever recur, this is the first thing to measure properly** —
  compare a role change's visibility with and without the refresh, rather than widening a wait.
- **Design is leave-one-OUT, not one-in**: all 12 categories ON, then ON *except* the one under
  test, asserting its capabilities are gone AND every other category's remain (that second half
  catches over-broad revocation). Plus a curated leave-one-TOGGLE-out pass over the destructive/
  export permissions, asserting siblings in the same feature group survive.
- **An all-granted calibration configuration is its own scenario** (`RBAC_Baseline.feature`); it
  no longer "runs first", because nothing orders scenarios in a parallel project — it is a
  standing check on the registry rather than a gate. If a check reports "absent" with everything
  granted, the CHECK is wrong, not the app. This caught both false-mismatch classes
  found so far: unpainted screens, and permission unions.
- **Never let "control absent" mean "screen not painted yet."** For a revoked permission that is a
  vacuous PASS, which is worse than a false failure. `gotoScreen()` waits for the screen to paint
  (the clinic-detail tab strip is empty for ~2s after the URL changes), and `runChecks()` retries
  only when it expects PRESENCE — an absent control can never appear.
- **SUPERSEDED — the "one shared QA role mutated by every sweeping scenario" model.** That was the
  old design and the reason the area was serial; see the rework note at the top of this section.
  Each worker now owns its own role, `withRoleLock()` is per slot, and any scenario ending in a
  revoked state still restores the all-granted baseline — now for the sake of the NEXT scenario
  that worker runs, not for other workers.
- **Coverage is reported honestly, never approximated**: **69 of 113** toggles have a real check
  today; the other 44 carry a stated reason and are reported as `todo` — counted, loud, and never
  a pass. The sweep banks every observation and fails once at the end, so one run reports
  everything rather than stopping at the first mismatch. (`coverageSummary()` prints the live
  numbers at the start of a sweep — prefer it over this line if the two disagree.)
- **THE QA IDENTITY PROVISIONS ITSELF, and a fixture that merely CHECKED for it was a
  fresh-machine deadlock.** Measured 2026-09-02 on a second PC: the whole area failed on
  `No provisioned RBAC QA identity at .../testData/rbacToggleTestUser.json. Run the "provision"
  scenario ... first` - thrown by the very scenario whose job is to run that provisioning. The
  mechanism is worth knowing because it applies to ANY fixture in this repo that guards a
  precondition a step is supposed to create: **playwright-bdd declares every fixture that ANY
  step of a scenario touches on the generated test's parameter list, and Playwright sets all of
  them up BEFORE the first step (and before `beforeEach`) runs.** The provision scenario's `Then`
  uses `rbacIdentity` and `qaUserPage`, so both were resolved - and `rbacIdentity` threw - before
  the `When` that writes the file ever executed. It was invisible on any machine that had
  completed provisioning once, and guaranteed on every machine that had not, because `testData/`
  is entirely gitignored (quirk #2 below). Two consequences:
  - `rbacIdentity` now PROVISIONS on demand (`utils/rbacQaIdentity.ts`), so the area is portable:
    a fresh clone runs it with no files and no manual step. It is a single file read once the
    record exists, which is what makes it safe as a dependency of every scenario in the area.
    Verified both ways 2026-09-02 - bootstrap from an absent file took 1.1 min, the reuse path 28s.
  - A guard belongs where it can be SATISFIED. If a fixture's precondition is something a step
    creates, either the fixture creates it too or the check has to move into the step - throwing
    from the fixture makes the bootstrap scenario unrunnable, and the error message then blames
    the reader for not having run it.
- **That provisioning had a SECOND fresh-machine blocker queued behind the first.** The inline
  version read the activation mail with `getInitialPasswordFromEmail()`, which only understands
  the inline-OTP shape - and this app sends the LINK shape (see the Auth section's two-shapes
  note; the password-reset area got the link on all three of its accounts). On any machine that
  actually had to provision it would have timed out reporting "no mail" for a mail that had
  arrived. It now goes through `provisionThrowawayMfaAccount()`, which already handles both
  shapes plus the forced reset and the fact that a reset does not authenticate;
  `ThrowawayAccountNaming` gained a `roles` field so that helper can create the QA user on the
  custom sweep role instead of "Executive Admin". Do NOT re-inline an activation flow anywhere -
  that helper is the single implementation on purpose.
- **A REFERENCE PATIENT backs every patient-scoped check** (`utils/rbacReferencePatient.ts`,
  persisted to gitignored `testData/rbacReferencePatient.json`, provisioned by its own scenario in
  `RBAC_Provisioning.feature`). It is created once and reused forever, and it guarantees the
  preconditions those capabilities act on: an enrolled program, one clinic tag it IS enrolled in
  and one it is not, a form, a communication. Before it, seven toggles were gapped purely because
  the sweep addressed "any patient named Jane" — and a check whose target may not exist cannot
  tell a revoked permission from an absent fixture, which is a VACUOUS PASS in the revoked
  direction. Provisioning is resumable (the record is persisted as soon as the patient exists, and
  every later seeding step is a no-op when its fixture is already there), because a failure
  part-way used to strand an unfindable patient on the shared app.
- **Special Notes' fixture is seeded by a DIFFERENT PRINCIPAL, and that is the point.** Add/Edit/
  Delete Notes can only be observed against a patient that already has a note, and the QA user
  cannot create it — with "Add Notes" revoked it provably cannot, so a self-seeding check would be
  asserting the wrong permission. An Executive_Admin seeds one note on the reference patient
  (`REFERENCE_NOTE_TITLE`, persisted as the record's `noteTitle`) and the QA user's checks act on
  it. Confirmed live that this handoff is sound: a note's Edit/Delete affordances ARE offered to a
  user who did not author it, and that user's edit lands (the card keeps the original author as
  owner and gains an "Edited" timestamp prefix). All four toggles verified in both directions —
  each revoked control disappeared and all three of its siblings survived, 12/12.
  Two traps this closed, both live-measured:
  - the "Add Note" trigger is **not** an empty-state-only control (the old gap's premise). It
    exists in both states and merely MOVES, from `.drawer-content` to `.drawer-header`.
  - the notes panel is a **modal** drawer, so once open its own backdrop covers the "Show All
    Notes" button that opened it. A second `openNotesPanel()` clicked the backdrop and burned the
    action timeout; the method is now idempotent. This — not panel state — was the real cause of
    the long-standing Special Notes flake.
  - **THOSE TWO FACTS COLLIDE, and closing the drawer was the casualty — measured 2026-09-02.**
    `closeNotesPanel()` clicked `.drawer-header button` + `.first()`, which was correct only while
    the header held nothing but the X. Once the panel HAS notes the "Add Note" trigger moves in
    beside it (the fact directly above), so `.first()` could resolve to **"Add Note"** and "close
    the drawer" quietly OPENED THE NOTE FORM instead — leaving the modal drawer up with its
    backdrop over the whole detail view. Note how far the symptom travelled from the cause: the
    next read's `openDetailTab('Care Plans')` was intercepted and timed out, its caller swallowed
    the error with `.catch(() => {})`, and the run reported *"the Care Plans tab renders no
    care-code cards (is a program still enrolled?)"* — pointing at the patient's programs, which
    were fine (7 cards render when the tab is reached directly). Two fixes, and the second is the
    general one: `notesPanelCloseButton()` excludes "Add Note" by name, and the caller now
    distinguishes "could not reach the screen" from "the screen is empty" instead of collapsing
    both into the latter. **`.first()` inside a container whose contents change with data is the
    same duplicate-affordance trap this file documents for option lists.**
  And one that the calibration caught: `tryEditNoteBody()` must POLL for the new body. The note
  list re-renders asynchronously after Save, so a one-shot read-back returns the PREVIOUS body
  essentially every time — three successive edits each read back what the edit before them wrote,
  reporting false while every edit had actually landed.
- **An all-granted calibration PASS only proves a check can SEE its control** — it says nothing
  about whether the permission gates it. The revoked-direction run is the other half of the gate,
  and it is where most bad checks actually die: of seven presence checks written against the new
  reference patient, all seven passed all-granted and **five failed on revocation**.
- **CANDIDATE APP FINDING (2026-09-02) — "Add Role" survives revoking Role Management, and a
  VACUOUS PASS is why nobody saw it.** With the category revoked, the roles screen is normally
  UNREACHABLE, so `Add Role`, `Edit Role` and `Delete Role` all pass as
  `screen: roles-list — UNREACHABLE` — a legitimate pass by `runChecks()`'s own rule (the module is
  gone, so the capability is provably unavailable) but not evidence about the controls. On the one
  run out of several where that screen WAS reachable, the same moment showed **Edit Role and Delete
  Role correctly gone and Add Role still present**. That internal consistency is what makes it
  credible rather than weather: same page, same instant, two siblings gated and one not.
  `reportSweepResults()` now prints `pass: N (M on an unreachable screen)` so "category X passed"
  stops hiding how much of it was actually looked at.
  **To confirm before filing:** revoke Role Management on a slot's role, navigate to `/roles`
  directly (the sidebar link is gone, the route may not be), and read the Add Role control. If it
  renders, check whether the POST is refused server-side — the same distinction that turned
  "View Care Codes" from an app defect into a wrong-surface check.
- **PENDING (2026-08-28) — three toggles whose control survived revoking their own permission.**
  Measured per-toggle against the reference patient: the Patient Tags row action button, the Forms
  row's "Delete form" icon, and the Patients row menu's "Deactivate Program" item all stayed
  rendered. That single observation has **two different causes**, and conflating them is the
  mistake to avoid — the first draft of this note called all three an app defect, which was wrong:
  - **Patient Tags Enroll/Unroll — NOT a defect.** The two permissions share ONE unlabelled
    button, so its presence is CO-GRANTED. Revoking Enroll alone leaves Unroll still granting it,
    and clicking it on an Unenrolled row attempts an enrol the server refuses (`403 POST
    /api/patient-tags/enroll-patient`). Revoking BOTH does hide it. The faulty part was the
    leave-one-toggle-out *expectation*, not the app — the same co-grant this file documents for
    the Users module, which `coGrantedBy` exists to model. **Pending:** re-add both as presence
    checks with `coGrantedBy` naming each other.
  - **Deactivate Programs — a real app defect.** The menu item stays with the permission revoked
    and no sibling permission plausibly co-grants it. **Pending:** add the check once it's fixed.
  - **Delete Forms — unresolved.** Never retested against the co-grant explanation. Reasoning
    points at the defect case (a delete icon has no obvious sibling), but that is not a
    measurement. **Pending:** settle it before writing anything.
  Full write-up, including the four-way probe to run first, is in
  `GAPS.controlNotHiddenWhenRevoked`. Until each case is settled, do NOT add a bare presence
  check — it passes calibration and then fails forever in the leave-one-toggle-out pass, reading
  as an app regression rather than as a check that was never valid.
- **"Mark User as Inactive" is gated PER TARGET, and a closed row menu stays mounted.** Two
  findings, both from closing this toggle (2026-08-28), both of which retract earlier claims in
  this file and in `permissionToggleChecks.ts`:
  - The Users row kebab **does** offer "Mark as Inactive" — the earlier "it offers only View
    Details, no such control exists anywhere" was a MEASUREMENT ARTEFACT. A closed MUI row menu is
    not unmounted; only `aria-hidden="true"` on its `.MuiModal-root` marks it closed, so a global
    `[role="menuitem"]` read returns the previous row's items alongside this row's. Measured:
    opening five rows in turn returned four-label lists for rows whose own menu held two. Scope
    every menu read through `UsersPage.liveRowMenu()`. This is a vacuous-pass shape, not a cosmetic
    bug — an item a row does NOT offer is still "found", on the stale menu next door.
  - The item is gated by the **target's role tier**, not by one global permission. Measured across
    four configurations: User Management's own "Mark User as Inactive" gates it for a user on a
    CUSTOM role, while each `*-Management` category's "Make X Inactive" gates it for that tier's
    users — orthogonally, so there is no co-grant once the target is pinned. Separately, the
    acting user's **own row never offers it** at all (self-protection, permission-independent), so
    a check pointed at the QA user reads "absent" on a fully granted role. The check therefore
    needs a **reference target user** on a custom role, discovered and persisted by its own
    provisioning scenario (`deactivationTargetUserId` in the identity record). The discriminator is
    free: the Roles list marks a seeded role `span[aria-label="System roles cannot be deleted"]`
    and a custom one with an enabled `span[aria-label="Delete role"]`, and that correspondence held
    on all six roles measured. **This is also the first observable handle on the role→tier mapping
    that Deferred item 1 says the 26 `*-Management` toggles are blocked on** — the same probe
    closes "Make Nurses Inactive" and its three siblings against a seeded-role target.
  - **SHARPENED 2026-09-05 — an EXECUTIVE ADMIN target never offers it, and that is the tier a
    throwaway account lands on by default.** Measured side by side, same acting admin, same Active
    tab, same minute: an Executive Admin target's row menu reads `["View Details"]` while a
    custom-role target's reads `["View Details", "Mark as Inactive"]`. `provisionThrowawayMfaAccount()`
    defaults to `roles: 'Executive Admin'` (deliberately, since the widest role is least likely to
    be refused by a wizard step), so ANY scenario that provisions a throwaway and then expects to
    deactivate it must pass a different role - the Users status-tab-move scenario passes `'Nurse'`.
    Getting this wrong does not merely fail: it fails on a control the app is RIGHT to hide, and
    each retry provisions another permanent account, so it cost three accounts before the cause was
    read. **A "the action was not offered" error must print the labels the row actually offered** -
    that one line is the difference between a three-run diagnosis and a one-run one.
- **"Manage User Roles" is real, and closing it (2026-08-31) RETRACTS another stale claim in this
  file and in `UsersPage.ts`/`permissionToggleChecks.ts`: the Edit User dialog's Role field is NOT
  read-only text.** It's the IDENTICAL `.c-multi-select-dropdown` component the Add User wizard's
  Step 1 role picker uses (`p.option-label` options, a `.footer-action` "Create a new role", a
  `Search Roles` placeholder) — clicking it opens a real listbox of every role in the system. The
  earlier "no Role field" conclusion traced back to the SAME 2026-08-24 recon pass that missed
  "Mark as Inactive"'s row action, so it should have been suspect from the start (this file already
  said as much in the older version of this note). Confirmed both ways:
  - A never-activated (Pending) target user's Edit dialog behaves identically to an Active one's —
    no activation dance is needed for a target that only ever gets EDITED, never logged into.
  - Self-editing IS blocked, CONFIRMED live by the user directly (their own account's Edit dialog
    shows the Role dropdown disabled) — the same self-row rule "Mark as Inactive" needed a
    dedicated fixture to avoid applies here too, not merely by analogy. The check therefore uses a
    THIRD dedicated fixture (`roleManagementTargetUserId`) instead of reusing the QA user's own row
    or the deactivation target — see that field's comment in `utils/rbacTestIdentity.ts`.
  `UsersPage.canOpenEditUserRoleDropdown()` is bounded and non-throwing by design: a revoked
  permission is expected to leave the field inert (click does nothing, no popover opens), not to
  error.
  - **The FIRST live sweep run mismatched anyway — and the cause was neither of the above.** The
    target sits permanently on the "Pending" status sub-tab (never activated, by design), but the
    Users list only searches within whichever sub-tab is currently selected, defaulting to
    "Active". A tab-blind User ID search for the target therefore found NOTHING, and that single
    miss cascaded cleanly through every downstream step (open detail view, open Edit, open Role
    dropdown) to "false" — reading exactly like a revoked permission, not like a wrong tab. It
    stayed invisible under manual recon because navigating straight to `/users/details/:id`
    bypasses the list+tab+search path entirely, so the control looked perfectly fine by hand. Fixed
    by selecting the Pending tab explicitly before searching — see `openUserDetailById`'s comment
    in `utils/permissionToggleChecks.ts`. Same shape of lesson as this file's other "absence can
    mean 'wrong precondition', not 'app defect'" findings, just one level removed: here it was the
    CHECK's own navigation precondition, not the app's.
- **`dependsOnCategories` IS THE MIRROR OF `coGrantedBy`, and the leave-one-category-out sweep needs
  both — added 2026-09-02.** `coGrantedBy` answers the OWN half: "another category also grants
  this, so do not expect it to disappear when only mine is revoked". The new field answers the
  OTHERS half: "revoking one of THESE legitimately takes my capability away, so do not expect it to
  survive". Without it, a capability the app correctly removes reads as over-broad revocation.
  MEASURED (and reproduced on retry, so not weather): **"Manage User Roles" reads absent when
  *Nurse Management* is revoked**, because its target user is on the Nurse role and reaching a
  Nurse-tier user's detail view needs that category's own view/edit permissions. That is the same
  "gated by the TARGET's role tier" rule already documented for "Mark User as Inactive", arriving
  from the other direction — and the old code carried a comment asserting the opposite ("this
  target's own role never matters"), now corrected in place. The deactivation target sidesteps the
  whole problem by being on a CUSTOM role; moving the role-management target to one would make it
  observable in all 13 configurations, and is the better fix whenever a fresh environment is
  provisioned. It was not done retroactively because this app cannot delete a user.
  **`buildRegistry()` copies registry fields EXPLICITLY** — a new optional field added to
  `EXPLICIT_CHECKS` but forgotten in that spread type-checks fine and is silently dropped, so the
  behaviour it was meant to change never happens. That is precisely what nearly shipped here; add
  the field in BOTH places and assert it takes effect before trusting a run.
- **TWO MORE CO-GRANTS, measured 2026-09-02:** the user-detail **Communication** and **Login
  History** tabs survive revoking only "User Management", because the catalogue gives each tier its
  own "View \<tier\> Communications"/"Login History" and the tab is one shared component. Both were
  confirmed to be gated by *something* in the same run — the all-revoked baseline showed them
  correctly ABSENT — which is the observation that distinguishes a co-grant from an ungated
  control, and the one worth making before reaching for either explanation.
- **THE USERS SUB-TAB BUG HAS NOW BITTEN THREE TIMES, in three different places.** The Users list
  searches only within the selected status sub-tab, and the RBAC area's QA page is WORKER-scoped —
  so one scenario leaving "Pending" selected breaks the next one that wants an Active row.
  Instances: `openUserDetailById()` (2026-08-31), `focusRecordedUserRow()` and the deactivation
  CALIBRATION step (both 2026-09-02, the latter presenting as flake because it is
  order-dependent). Every one of them read as a revoked permission. **Any search of the Users list
  must pin its tab explicitly — never inherit whatever tab is selected.**
- **A co-grant is the FIRST thing to suspect when one control serves two permissions.** Before
  concluding an app defect from "the control didn't disappear", ask what else grants it and revoke
  that too. Two of this repo's own findings turned on it (the Users module across five categories;
  the patient-tag button across Enroll+Unroll), and in the second case the defect conclusion was
  published before the check was made.
- **When a control survives its own toggle's revocation, read the NETWORK before blaming the
  app.** It distinguishes "not enforced" from "gates a different surface than assumed". That is
  what "View Care Codes" turned out to be: the Care Plans CODE CARDS are fed by
  `GET /api/monitorings/care-plans` (200 with the toggle revoked — they belong to "View Care
  Plan"), while `GET /api/monitorings/currently-monitoring-care-codes` answers 403 and feeds the
  on-page monitoring TIMER. The check reads the timer; a card-based one would have been a
  permanent false mismatch.
- **"Log Monitoring Time" is permission-scoped, not role-scoped.** The Add Communication form's
  "Log Time from Patient Profile" field (`[name="isTimeLoggedToPatientProfile"]`) was long
  documented here as Nurse-only UI, on the evidence that Executive_Admin does not see it. Measured
  both ways now: the QA sweep user, holding Patient Management but no Full System Access, DOES see
  it, and it disappears when only that one toggle is revoked. Admin simply does not hold the
  permission — "this principal does not see it" never established WHY.

## Care-code monitoring (`pages/MonitoringPage.ts`, `utils/careCodeRules*.ts`)

How a care code is driven to **Completed** without waiting out 20–90 real minutes. Everything
here is measured against the live app; the full write-up with raw captures is in
`MONITORING-CARE-CODE-PLAN.md` (gitignored, so the load-bearing facts are repeated here).

- **The timer accrues at 1:1 real time** — measured 90s of accrual over 90.1s of wall clock. Real
  waiting cannot be sped up, so **injection is the only viable mechanism**, not an optimisation.
- **Injection: a Communication whose Call Duration is logged with "Log Time from Patient Profile
  = Yes" credits that duration to the SELECTED program's timer.** Confirmed end to end: a 20-min
  injection took BHI from `00 : 35` to `20 : 00` and flipped `99484` to Completed **within ~1.5s,
  with zero waiting**, persisting across a reload. `durationUnit` also offers `Seconds`, so
  sub-minute precision is available if ever needed.
- **`logTimeToPatientProfile` defaults to FALSE** on `addCommunication`. It used to be hardcoded
  "Yes", so every communication-CRUD scenario silently added a minute to a real program timer on a
  patient the care-code scenarios may share (both read `testData/patientData.json`, and the suite
  is `fullyParallel`). Only `monitorCarePlan()` opts in.
- **Each program's timer only accrues while THAT program's toggle is selected** — measured, one
  patient showed RPM at `02 : 29` while BHI showed `00 : 05` simultaneously. Programs are
  necessarily driven serially. Billable Service auto-populates from the selected toggle, so
  `addCommunication({ expectedBillableService })` asserts it rather than trusting it — a stale
  selection would credit the wrong timer and fail later with a misleading message.
- **Target the OPEN-ENDED code, never the lowest-threshold one.** `getOpenEndedTimerCode()` picks
  the cheapest minutes code with `threshold.max === null`: RPM `99457` (20m), RTM `98980` (20m),
  PCM `99426` (30m), CCM `99490` (20m), BHI `99484` (20m). `getTimerCodes()[0]` — the old default —
  is *bounded* for RPM (`99470`, valid only for `10 <= t < 20`) and RTM (`98979`), so one extra
  accrued minute makes a **correct** app mark them inapplicable and the scenario fails on the
  test's own choice of target. Expectations come from the target code's threshold, injected in
  full — NOT from reading the timer back (see the per-tier note below for why that cannot work).
- **There is NO "Care Codes" tab.** The ten tabs are Overview, Patient Profile, Care Plans,
  Sessions History, Forms, Communications, Past Programs, Login History, File Vault, Patient Tags.
  Codes live on **Care Plans**, program-scoped, one `div.inner-container` per code holding a
  `p.code-title` plus `div.field-container` (`p.field` + `p.value`, sometimes `h6.value`).
  Instances are captioned **`"99458 (Add-on x1)"`** — hence `formatAppCodeLabel()`, which is
  deliberately different from `formatCodeLabel()`'s `"99458 x1"` log format.
- **A completed code has NO status chip — its `Time Remaining` value becomes the word
  "Completed".** Read that field, not the row text. `Days Remaining` is the billing-period
  countdown, NOT a requirement (`99484` completed while it read `3 days`).
- **The app cannot distinguish `notCompleted` from `inapplicable`** — both render as
  "Not Applicable" (measured: `99457` read that at timer 2m29s with threshold 20m, where the rules
  engine says `notCompleted`). So assert only *target reads Completed* and *others do NOT read
  Completed*; a three-way status assertion would fail against a correct app.
- **The monitoring GRID cannot assert per-code status.** No CPT codes appear anywhere in it;
  `data-field="codeStatus"` is a patient-level chip (`Completed`/`Pending` only) that stays
  "Pending" while any code is outstanding — and RPM/RTM patients always carry days-of-data codes
  (`99453` needs 2 days, `99454` needs 16) that cannot complete same-day, so asserting "Completed"
  there fails forever. `data-field="careCodes"` is a days-remaining `aria-label`, and clicking its
  "details" text opens nothing. The grid check therefore asserts presence + a readable Code Status
  and logs the values. Note the grid **virtualises COLUMNS**: `codeStatus`/`careCodes`/`programs`
  are not in the DOM until the scroller is scrolled fully right.
- **The inactivity modal fires after 5.1 seconds** of no mouse movement ("It looks like you
  haven't moved your mouse for a while… you will be automatically logged out"). Measured, not
  guessed. `installActivityKeepAlive()` dispatches synthetic mousemove/pointermove every 2s via
  `addInitScript` (so it MUST be installed before the first navigation) — that's a 2.5× margin,
  and it keeps the timer **accruing**, not merely the modal away.
- **The keep-alive must be PAUSED around the MUI analog time picker.** Its synthetic mousemoves
  jitter the clock hand so Playwright's stability check never settles and the click burns its whole
  timeout without pressing anything. `setTimeOfCall()` pauses, clicks AM → first hour → first
  minute → OK with every click bounded, and resumes in a `finally`. The picker is analog-only —
  no digital/typeable variant exists (0 `[role="spinbutton"]` sections), hours are `"1 hours"`…
  `"12 hours"` and minutes are zero-padded 5-minute steps (`"05 minutes"`).
- **The visible timer is PER-TIER, not cumulative — never assert a cumulative total against it.**
  Measured: injecting 20 min into a fresh patient's RPM completed `99457`, and the timer then read
  `RPM Time (99458): 00 : 05 / 20 : 00` — it relabelled to the NEXT code and restarted near zero
  against that code's own block. BHI looks cumulative only because `99484` is its only code, so
  there is no next tier. This is a live trap: a `waitForTimerToReachMinutes()`-style check fails
  precisely when the scenario has SUCCEEDED. It cost one full live run to find, and the only reason
  it surfaced instead of shipping is `monitorCarePlan()`'s refusal to verify an empty expectation
  set. Expectations come from the target's threshold (injected in full, on a freshly created
  patient); the timer is a diagnostic. **`Time Remaining: Completed` on Care Plans is the
  authoritative signal.**
- **Toasts are threshold-crossing events, not final state.** Injecting 20 min into RPM fires
  *"Monitoring for care code 99470 completed"* on the way past 10 minutes, but `99470`'s final Care
  Plans state is `Not Applicable` (superseded by `99457`). An assertion written off the toast would
  be wrong; the rules engine's supersession model is right.
- **`parseTimerToSeconds` returns `number | null` and validates shape.** It previously stripped
  non-digits and summed, so the sibling text `"Login Date & Time: Jul 29, 2026 - 05:12 PM"` parsed
  to **1,752,156,312** seconds — enough to satisfy any timer threshold instantly and vacuously.
  Relatedly, the timer element **paints late**, so `readVisibleTimerSeconds()` waits for it; the old
  one-shot read returned 0 and the caller swallowed the resulting failure in a `catch`, making the
  timer check a permanent no-op.
- **`addCommunication` now fails if the form does not close.** That wait used to be
  `.catch(() => {})`, so a submission rejected by validation was reported as success and only
  surfaced later as an inexplicable "the care code never completed".
- **Care-code checks are banked and reported together** (`verifyAllCareCodes`), so one run reports
  every program's codes instead of stopping at the first mismatch.

## Data generation (`utils/createUnique*.ts`)

- One small, self-contained file per entity (`createUniquePatient.ts`, `createUniqueClinic.ts`).
  Each exports the entity's TS interface(s), a `createUniqueX(overrides?)` factory, and — only
  when the entity needs cross-context handoff — `writeXData`/`readSavedX` JSON persistence
  (patients need this for the admin→nurse handoff; clinics don't, since clinic scenarios stay in
  one Executive_Admin context).
- Don't factor the `toLetters()`/hex-nibble-to-letter helper into a shared util — each factory
  file keeps its own tiny copy, matching this repo's preference for small single-purpose files
  over a shared grab-bag helpers module.

## Known repo quirks (don't "fix" these unprompted — they're either intentional or a
pre-existing, out-of-scope gap; flag them to the user instead)

- `features/Parallel/Patient_Managemnt/` — yes, "Managemnt" is misspelled. It's the real, existing folder
  name; don't rename it as a drive-by fix.
- `.gitignore` lists **both** `testData/` and `test-data/`, which means the ENTIRE `testData/`
  folder is untracked — including hand-authored reference data that looks like it should be
  committed, and any new fixture asset you add there (e.g. a sample upload file for a File Vault
  test). If a fresh clone needs that file to exist, either mention this gap to the user or write
  the fixture asset with a runtime-generated equivalent instead of relying on a checked-in file.
  **This already bit once, silently**: `utils/careCodeRules.ts` is tracked but imported
  `testData/careCodeRules.json`, so a fresh clone failed `tsc`/`bddgen` with TS2307 before running
  anything. The data now lives in a committed `utils/careCodeRules.data.ts` (same fix, same shape
  as `utils/rolePermissionCatalogue.ts`); the JSON remains only as the historical source and is
  read by nothing. **Any new load-bearing reference data belongs in `utils/*.data.ts`, not
  `testData/`.**
  **It bit a second time on 2026-09-02, in the other direction:** `testData/` also holds records
  the suite GENERATES and then depends on (`rbacToggleTestUser.json`,
  `rbacReferencePatient.json`, `patientData.json`). Those correctly do not belong in git - the
  first holds a working password - but it means every fresh clone starts with none of them, so
  anything that reads one must be able to CREATE it rather than instruct the reader to run
  something else first. See the RBAC section's QA-identity note for the deadlock the other
  approach produced.
- `Reports.ts` is no longer a stub - `pages/ReportsPage.ts` exists and every Reports step is real.
  Older notes in this file calling it "the stub step file" are stale. (The former
  `User_Management_Admin.feature`/`.ts` stub pair was deleted once `Users.feature` shipped full
  real coverage of the same ground.)
- **The Time Tracking Report's scenarios are EXPECTED TO FAIL in part, by design.** They assert
  the user story's acceptance criteria rather than what the build renders, so an unimplemented
  criterion shows up as a red scenario naming the criterion and the actual rendered value. See
  `GAPS-TimeTrackingReport.md` for the criterion-by-criterion list, and do NOT relax an assertion
  there to make the suite green - each goes green by itself when the app catches up. That document
  is dated and states how it was measured, because "the build renders no X" goes stale fast: two
  features it recorded as absent on 2026-09-22 had shipped by 2026-09-23.
- **`steps/Admin.ts` was DELETED on 2026-09-03, together with `NavDrawer.gotoAdminAccountsPage()`.**
  It held ~80 TODO-bodied steps for the Testiny folder "Admin > Accounts > Admin" (82 cases: an
  Admins list, a profile page with Contact Info / Communication / Login History / Permissions tabs)
  and no `Admin.feature` ever existed for it. The screen is not in the build: the app bundle's
  `ACCOUNTS_SUB_ROUTES` still carries `ADMIN: "/admin"` / `ADMIN_DETAILS: "/admin/details"`, but the
  only reference to either constant is the sidebar's active-link highlighter - no nav item, no route,
  and none of the folder's copy ("Total Admins", "Admin Permission", "Allow Program Creation",
  "Search by ID and email") appears anywhere in the bundle, while the sibling per-tier screens'
  headings ("Total Nurses", "Total Supervisors") do. Those test cases describe the pre-`/users` per-
  tier accounts UI; `Users.feature` covers what replaced it. If an Admin screen ever ships, start
  from the Testiny rows, not from the deleted stubs (git history has them).
- **`features/Parallel/Reports/Reports.feature` had NEVER been committed until 2026-09-03.**
  `.gitignore` had a bare `reports/` (meant for the Playwright HTML report output) and this
  checkout has `core.ignorecase=true`, so the pattern also swallowed the feature-area folder
  `features/Parallel/Reports/` - `steps/Reports.ts` and `pages/ReportsPage.ts` were tracked, the
  feature they serve was not, and a fresh clone ran zero Reports scenarios without saying so. The
  pattern is now anchored (`/reports/` and `/configs/reports/`). Before naming a feature-area
  folder, check it against `.gitignore` with `git check-ignore -v`.
- **DROPPED BY DECISION on 2026-09-03 - do not re-add without a new decision.** After the
  one-cycle rework every remaining TODO-bodied step was inventoried and the owner resolved each
  one; these were deleted together with any scenario that used them: Invoice's monthly
  auto-generation / overdue / clinic-notification steps (orphaned since their `@Review` scenarios
  went), the Charge Clinic submit scenario (no clinic has a saved payment method), the Refund
  Payment permission Outline (no such toggle in the catalogue), the memo read-back of the
  credit-note scenario in `Invoice_Serial.feature` (the scenario itself was kept without it),
  Monitoring's diagnosis-ellipsis Outline (the "..." is hardcoded text, not a control), the
  orphaned treatment-graph and Care Plans empty-state steps (their copy does not exist in the
  build), and trusted-devices' "recurring trust modal appears every 7 days" scenario. The other
  seven `@fixme` trusted-devices scenarios were judged valid and stay `@fixme` for want of elapsed
  real time. Zero TODO-bodied steps remain in `steps/`.

## Patient Data Report (`features/Parallel/Reports/PatientDataReport.feature`, `ReportsPage` "Patient Data Report" section)

Measured live 2026-10-09; the option sets and copy are in `utils/gridContracts.data.ts`
(`PATIENT_DATA_REPORT`). Traps:

- **Nothing loads until the search box holds text.** Typing fires `POST /api/reports/patient-data-report`
  (`searchTerm` + `searchAttribute` `username`|`patientId`); no autocomplete pick is needed. Filters
  and Sort By stay DISABLED until then. The search is a server-side contains match, case-insensitive
  and trimmed.
- **The search field, sort order and page size PERSISTED across navigation on 2026-10-09 (the field no
  longer does - see below).** Pin each one; never
  inherit a default. Switching the field clears the search.
- **"Download Report" is NOT a dead button any more.** It opens a dialog (Start/End Date, Report
  Category = the patient's programs active in the range, Form Submission Yes/No) and produces
  `patient-data-report__<username>__<DD Mon YYYY>-<DD Mon YYYY>.pdf`. The old scenario that called it
  dead logged "BLOCKED" and passed vacuously.
- **Open app findings, asserted as correct behaviour and left failing by decision:** a "%" username
  search lists every patient (unescaped LIKE wildcard); Start = End date is accepted despite "End Date
  must be greater than Start Date"; a valid future range is told "Start Date must be less than End
  Date"; the End Date calendar never disables future days.
- **Re-measured 2026-10-21 (and added to the same failing list):** "_" is a wildcard too; a
  whitespace-only term lists every patient; a Patient ID term is NOT trimmed (" 4 " -> 0 rows) while a
  Username term is.
- **RECON TRAP: `BASE_URL` ends in `/login`.** A throwaway script that builds `${BASE_URL}/users`
  requests `/login/users`, which the app correctly redirects to `/monitoring` - on 2026-10-21 that
  read as "every deep link in the app is broken" and "the nurse cannot open Reports", and both were
  retracted the same day. Pass `baseURL: process.env.BASE_URL` to `newContext()` and `goto` a
  RELATIVE route, as the suite does (Playwright resolves `/users` against the origin). Deep links
  work: `the admin can open the Patient Data Report from its URL` passes.
- **CONSOLIDATED 2026-10-21 at the owner's request: 85 tests -> 21 (18 admin, 3 nurse), no check
  dropped.** This area deliberately departs from the one-Then-block rule: a scenario walks a journey
  with "And <check>" lines between its actions, and an input set runs in ONE batching step
  (`the admin runs these Patient Data Report searches:` DataTable, `...by every search variant`)
  that banks every bad input and fails once listing all of them. Rules that keep it honest: a
  known-failing check never sits inside an otherwise-green journey (own scenario, or the LAST line);
  every check still logs its own `[Verify]` line. Only 3 scenarios create a patient.
- **OWNER'S RULINGS 2026-10-21 (replace earlier expectations):** S.No is numbered PER PAGE (every page
  restarts at 1); neither Download date may be in the future and End must be after Start - the
  calendar MAY offer future days, the inline "Start/End Date cannot be in the future" error is the
  guard; Report Category offers nothing for a patient, or a range, with no program. Start = End is
  accepted by the app and not asserted until confirmed.
- **PDFs are read with pdfjs-dist 3.11 (`utils/pdfText.ts`), not pdf-parse** (Patient Data Report
  only; Code Summary still uses pdf-parse). The PDF check covers file signature, filename, every
  section (the device page "Patient Data" / "Recorded Measurement Data Points" only for RPM/RTM - BHI
  has none), identity, contact, clinic and the program's care plan. The PDF wraps long values with a
  hyphen at each break, so identity fields compare with hyphens dropped on both sides.
- **The Download dialog's date picker must be scoped to `.MuiPickersPopper-root:visible`**: a closed
  picker leaves a calendar mounted, the month caption fades and the day grid slides (two "10"s).
- **Report Category goes stale (app finding, 2026-10-21):** once the range passes through Start > End,
  correcting it sends no `programs-by-date-range` request; a range that stays valid refreshes.
- **Live run 2026-10-21 (87 tests, 70 green):** S.No restarts at 1 on every page (by design, ruled later the same day); the Programs filter also matches PAST programs (pending product decision); Clinic
  Name sort uses a space-ignoring collation, so the order check uses `ignorePunctuation`.
- **pdf-parse is the PDF scenarios' weak link, not the app.** Its bundled pdf.js 1.10 (and its
  v2.0.550 option) rejects ~8 in 10 Patient Clinical Report PDFs as "Invalid PDF structure"; PyMuPDF
  and pdfjs-dist 3.11 read every one and the xref entries all check out. Fix = parse with
  pdfjs-dist (pending the owner's OK to change dependencies).
- **Anchor URL checks on the pathname.** `waitForURL(/\/reports\/patient-data-report/)` also matches
  `/login/reports/patient-data-report`; `verifyPatientDataReportPageShown()` now tests `url.pathname`.
- **`textContent()`/`innerText()` AUTO-WAIT for their element - never use them in a polling
  signature.** `waitForPatientDataSettled()` read the empty-state node that way; with rows on screen
  that node never mounts, each read blocked for the action timeout, and 14 scenarios failed on a grid
  that had settled. Polling reads go through `evaluateAll`, which returns at once.
- **Retracted:** the search FIELD no longer persists across leaving the report (it came back as
  Username after a Patient ID search, twice). Sort and page size were not re-measured.
- **Nurse role (`PatientDataReport_Nurse.feature`):** four report cards; the account's only clinic is
  Nurse-Clinic (= REFERENCE_CLINIC_NAME) and the report is scoped to it - rows, Clinic Name filter
  options, and a foreign patient is not found. Whether the API also refuses a foreign patient is
  untested (it needs a request outside the UI).
- **Custom roles:** "Download Report" has an RBAC sweep check (`isPatientDataDownloadActionAvailable()`),
  so the Reports rows of the category and granularity sweeps now cover it.

## Patient Monitoring Report (`features/Parallel/Reports/PatientMonitoringReport*.feature`, `ReportsPage` "Patient Monitoring Report" section)

Measured live 2026-10-27; option sets and copy are in `utils/gridContracts.data.ts`
(`PATIENT_MONITORING_REPORT`), open findings in `GAPS-PatientMonitoringReport.md`. Traps:

- **Rows are CLAIMS, not completions.** A month-end job writes `claimDates`; a program completed this
  month is reported only after the month closes, and Generate Report is disabled for the current and
  later months. So data checks read months that already hold claims (env-configurable:
  `MONITORING_REPORT_*` in `.env.example`, resolved by `utils/patientMonitoringReport.ts` and
  `utils/referenceClinic.ts`), and the end-to-end check is split: phase 1 completes a BHI program and
  appends it to `testData/patientMonitoringLedger.jsonl`; phase 2, in a LATER month, checks last
  month's records and logs SKIPPED when there are none. The ledger is per machine (gitignored).
- **Every grid check compares against the server's own answer**, captured by
  `startPatientMonitoringExchangeLog()` - never against the page's own rendering.
- **Never close this report's popovers with `closeOpenPopover()`.** Its fallback force-clicks the
  backdrop's centre, which on the month and column popovers lands on a live control while the paper
  fades out: June and February both came back as March, and Claim Date switched itself on.
  `closePatientMonitoringPopovers()` uses Escape and waits. Clicks inside a just-opened popover wait
  for `waitForPopoverSettled()` (the paper grows in from scale 0.93, ~54px higher).
- **Persisted UI state**: the month, columns, sort, page size and filters live in
  `localStorage["patient-monitoring-report-store"]`, and session files are re-saved mid-run, so
  `resetPatientMonitoringStateOnLoad()` clears it before each scenario's first navigation.
- The grid virtualises rows AND columns (the 10 optional Main Columns push it wide); `srNo` is pinned,
  so it is the top-level-row discriminator. Activation Date's value is only in an icon's `aria-label`.
- An empty report shows "Nothing here yet." and NO count chip. S.No restarts at 1 per page.
- Nurse: Select Clinic offers only Nurse-Clinic; four report cards (Patient Monitoring among them).

## Mass Data Report (`features/Parallel/Reports/MassDataReport.feature`, `steps/MassDataReport.ts`, `ReportsPage` "Mass Data Report" section)

Measured live 2026-11-04 and read out of the build's `MassDataReport-*.js` chunk; option sets and copy
in `utils/gridContracts.data.ts` (`MASS_DATA_REPORT`), test data in `utils/massDataReport.ts`, open
findings in `GAPS-MassDataReport.md`. Admin only: the Nurse role has no Mass Data card. Traps:

- **EcoAI and Track data cannot be created from the web UI** (they come from the device and the Track
  app), so every data check reads existing staging data, env-configurable (`MASS_DATA_REPORT_*` in
  `.env.example`). The reference patient is "Seed RTM History" on `MASS_DATA_REPORT_CLINIC` ("Bytecorp
  Clinic") - NOT `REFERENCE_CLINIC_NAME`, which is "Nurse-Clinic" on some machines. Patients for the
  RPM / RTM / PCM-CCM-BHI CSV rules are DISCOVERED per run through the same API with the context's own
  session (`discoverMassDataPatient()`, read-only).
- **The story says "date range"; the build ships a MONTH picker.** It has no OK button and does NOT close
  when a month is clicked - the open popover then swallows the Generate click. Close it with Escape.
- **The CSV is built in the BROWSER** from `POST .../mass-data-report/export` (already one row per data
  point): row 1 is a source caption row, row 2 the columns, and both Date/Time columns are written as
  `="..."`. Row grouping is therefore the server's; the client only formats.
- **A program instance is (patient, program, start date, end date)**: a patient can hold several RPM
  programs with the same name, so grouping CSV rows by `Program(s)` alone merges them.
- **The PORTAL is the spec where it differs from the user stories** (owner's ruling 2026-11-04): search
  is by Clinic Name / Username / Patient ID / Phone Number (no "Clinic ID"), and Track shows Pain
  Intensity / Pain Description / Therapies Used plus five more columns (not "Pain Score (0-10)" / "Pain
  Type" / "Management Methods"), in the drawer and the CSV alike. Assert `MASS_DATA_REPORT`'s build
  values; do not re-add story-literal column or search-field checks.
- Persisted UI state lives in `localStorage["mass-data-report-store"]`; `resetMassDataStateOnLoad()`
  clears it on every full load. SPA navigation (the sidebar) keeps it, which is what the tab-state
  scenarios measure - so switch modules with `clickSidebarLink()`, never `page.goto()`.

## Clinic Monthly Goal Report (`features/Parallel/Reports/ClinicMonthlyGoalReport*.feature`, `steps/ClinicMonthlyGoalReport.ts`, `ReportsPage` "Clinic Monthly Goal Report" section)

Measured live 2026-11-04 and read out of the build's `ClinicMonthlyGoal-*.js` chunk; contract in
`utils/gridContracts.data.ts` (`CLINIC_MONTHLY_GOAL_REPORT`), test data in `utils/clinicMonthlyGoalReport.ts`
(`CLINIC_MONTHLY_GOAL_*` in `.env.example`), open findings in `GAPS-ClinicMonthlyGoalReport.md`. No user
story or Testiny cases exist, so measurement is the spec. Traps:

- **A figure is a COMPLETED code count.** For the current month every code equals the clinic's View
  Metrics "<code> Completed" (`GET /api/clinic/:id/metrics`, all 15 codes equal), and a program's Total is
  the sum of its codes. The old `Reports.feature` scenarios that compared the two were moved here.
- **The endpoint is slow** (22-150s uncached, under 1s repeated). Every wait uses
  `ReportsPage.CMG_REPORT_TIMEOUT_MS` (240s) and a timeout names the endpoint. Its cost grows with the
  clinics on the page, so keep the second clinic SMALL ("healthcare", 18 patients): with "Bytecorp Clinic"
  (4256) a two-clinic request stayed unanswered past 240s under four workers and failed 8 scenarios, and a
  100-row page of every clinic did the same - the paging scenario uses 20 rows.
- **The server lists clinics in NO stable order** - assert membership, never order.
- **Once Generate is pressed, changing clinics or month re-runs the report by itself**, and that state
  persists in `localStorage["clinic-monthly-goal-report-store"]` (including "Generate was pressed") - so
  `resetClinicMonthlyGoalStateOnLoad()` runs before every scenario's first load, or a scenario opens on
  the previous one's report and auto-fetches it.
- **Before Generate the grid shows MUI's own "No columns"** (`.MuiDataGrid-overlay`), not `.no-data-text`;
  a search matching nothing shows the shared "Nothing here yet." and no count chip.
- **The grid does not virtualise** (`disableVirtualization`), so one `evaluateAll` reads every cell; Clinic
  Name is pinned left and renders before Clinic ID. Group headers carry `aria-colindex`/`aria-colspan`.
- **The Export CSV request is the same endpoint with `pageSize: 0`** - the exchange log skips it when
  reading "the grid's last answer".
- **Two app findings are asserted and fail by design:** removing every clinic sends `clinicIds: []`
  (HTTP 400), and the CSV name/title end the month on the next month's 1st east of UTC.
- Business-rule checks refuse an all-zero report (`requireActivity`), which would satisfy them vacuously.

## Portal search (`features/Parallel/PortalSearch/PortalSearch.feature`, `pages/PortalSearchPage.ts`, `steps/PortalSearch.ts`)

EVERY search box in the portal - 24 surfaces: the 6 sidebar lists, 6 generated reports, 5 clinic
detail tabs, 5 patient detail tabs, 2 user detail tabs - for every Search By field, special
characters, and spaces. Measured live 2026-11-05 by crawling every module, report and detail tab;
contracts (and the list of screens that have NO search box) in `utils/portalSearch.data.ts`,
reference records in `utils/portalSearchReferences.ts` (`PORTAL_SEARCH_*` in `.env.example`), open
findings in `GAPS-PortalSearch.md`. Traps:

- **The Search By button has a data-testid almost nowhere.** It is reached from the search box:
  `main input[placeholder^="Search"]:visible` -> `xpath=ancestor::div[button][1]/button[1]`. On Roles
  the same walk lands on "Create a new role" - Roles has NO dropdown, so `hasFieldDropdown` gates it.
  Time Tracking's box reads "Search by Patient ID or Patient Name" whatever field is chosen.
- **23 surfaces search SERVER-SIDE**, sending `searchTerm`/`searchAttribute` as GET query parameters
  (lists, detail tabs) or in a POST body (reports); every check reads the request and the answer,
  then requires the grid to agree. **Roles filters CLIENT-SIDE** on name OR description.
- **Patient Data Report lists NOTHING for an empty search** ("...Select the above options to
  generate report."), so its spaces-only check expects that state and its reference records come
  from a seed search (`referenceSeed`).
- Detail views are reached by ADDRESS (`/clinics/:id`, `/monitoring/details/:id`, `/users/details/:id`)
  after looking the record's id up through the list search, which is then restored.
- **The admin's OWN user Communication tab answers 403** (`GET /api/users/:id/communications`), so
  that tab is searched on the Nurse's record. The reference clinic's File Vault is EMPTY, so the
  clinic File Vault is searched on "Test Customer - CCQA".
- **The selected field and term PERSIST per account across reloads.** The fixture restores the
  defaults after every scenario; leaving Monitoring on "Email" breaks every step that types into
  `input[placeholder="Search for Username"]`.
- **Re-typing a term that trims to the current one sends NO request.** A "with vs without spaces"
  comparison must clear the box in between, or it reads the first answer twice.
- Phone Number matches on DIGITS on Patients/Monitoring but only on the FORMATTED text on Users
  (an open finding). DOB and Onboarding Date match the displayed `MM-DD-YYYY`, not the API's
  `YYYY-MM-DD` (0 rows). Users' request carries `timezone=`, used to format Onboarding Date.
- **Eleven scenarios fail by design** on open app findings (untrimmed terms on Invoices, Patient Tags and Login
  History; phone digits on Users/Supervisor/Nurses; Roles "_"; Communications "-" and ",") - see
  `GAPS-PortalSearch.md`; do not relax them.
- Several screens also call `/api/clinic/list?pageSize=0` (a dropdown source) - never take it for
  the Clinics search's answer.

## Invoice module (`pages/InvoicePage.ts`, `steps/Invoice.ts`, `Invoice.feature`)

Confirmed live against the staging app; the whole feature file runs green. The traps below are
the ones that cost a full run each to find — check here before "fixing" a failing Invoice test.

- **There is no Draft invoice reachable through the UI.** The New Invoice wizard has no
  save-as-draft path: "Send Invoice" -> "Yes, Confirm & Send" creates the invoice as **Sent**
  immediately. Both `Given('there exists a draft invoice')` and `Given('there exists a sent
  invoice')` therefore produce the same thing. Filtering the dashboard by Invoice Status = Draft
  legitimately returns **zero** rows, as does Overdue, as does Payment Status = Open/Paid — so
  `verifyFilterResults()` treats an empty result as a valid outcome and PROVES it, by clearing the
  filter and confirming no invoice anywhere carries that status. Never fail on emptiness alone,
  and never pass on it silently either.
- **An offline/external payment settles an invoice to "Paid Externally", never "Paid".** "Paid" is
  reserved for an online charge. An underpayment gives "Partially Paid". `Invoice.feature`'s
  Examples were corrected to match.
- **Multi-step confirmations are the norm, and skipping the second step fails silently.** Sending
  an invoice needs "Yes, Confirm & Send"; issuing a credit note needs **"Yes, Issue Credit Note"**
  in a follow-up `[role="dialog"]`. Miss it and the action never happens *and* the abandoned
  dialog intercepts the next scenario's clicks for a full action timeout.
- **"Issue Credit Note" opens a DRAWER, not a dialog** — `.modal-drawer-main-container` (no role
  attribute), the same container the creation wizard uses; scope it by the memo caption "Appears
  on the Credit Note". Afterwards the invoice's row-menu "Edit Invoice" goes `aria-disabled` **by
  design** ("cannot be edited, reversed, or deleted"), so verify the credit note's effect via the
  row's **Outstanding Amount** dropping. Measured: the Invoice Status stayed plain "Sent" for 30s
  while Outstanding went $15.00 -> $0.00, so the "Credit Issued" badge is NOT a reliable signal.
- **CONFIRMED APP DEFECT — Balance Adjustment.** "Adjust Balance" (from an invoice row's menu or
  the clinic's Credit Log tab) fires **zero** network requests, never closes, and then **wedges the
  page**: neither Escape nor a `{force:true}` Cancel closes it, and it intercepts every later
  click. Only a reload recovers. `submitCreditAdjustment()` returns whether it committed; the
  steps log a loud `[Invoice] BLOCKED — …`, recover by reload, and skip the dependent assertion
  rather than fail misleadingly. It will start passing by itself when the app is fixed.
- **FINDING — downloaded PDF naming.** Real downloads come back as `Invoice-7XXKZLMU-0200.pdf`,
  carrying neither clinic name, invoice type, nor month of service, unlike the documented
  `[Clinic Name]-[Invoice Type]-[Month of Service].pdf`. The feature asserts the confirmed-live
  shape and records the documented one alongside it.
- **Don't assert leftover data.** Bytecorp Clinic has accumulated a real credit balance from this
  suite's own overpayment scenarios, so "Issue Credit Note is greyed out" is now false — the check
  asserts the RULE (disabled iff balance is $0.00) instead. Likewise no unlinked payment can exist
  (the "New Payment" dialog has no selectable payment method), so the Payments check verifies the
  column's contract rather than demanding a "-" row.
- **Bytecorp Clinic is not on page 1 of /clinics** (14 pages, ID-descending, it is id 11646).
  Search by Clinic Name before opening its details, or the row simply is not in the DOM.
- **Creating an invoice returns the dashboard to page 1**; merely opening or cancelling the wizard
  does not. Capture that state immediately after sending — any grid read that bumps rows-per-page
  resets the page by itself and makes the assertion vacuous.
- **THE SERVICE PICKER'S OPTION LIST IS THE MODULE'S FLAKE, and it is not a selector problem.**
  Measured 2026-09-01: EIGHT scenarios failed in one Invoice run on the same line - a 6-second
  `waitFor` for `"BHI 20 Minute Increments - 1 Price"` inside `addExistingService()` - and all
  ten passed when re-run on their own the next day with nothing changed. The label is intact and
  the service exists; what ran out was the wait, because the option list is fetched when the
  popover opens and staging can take longer than 6s to answer. Every `.c-multi-select-dropdown`
  pick in this file (clinic, service, payment method) now goes through
  `pickDropdownOption()` - see the general rule in Page Object conventions for what it does and
  why the old failure message pointed at the wrong thing.
- **Charge Clinic is unreachable**: the row-menu item is `aria-disabled` for every invoice because
  the clinic has no saved payment method and there is no UI path to add one.

## Deferred / not yet ported (agreed scope cuts — pick these up in a later session)

The User Management + Roles port (`UsersPage.ts`, `Users.feature`, the expanded `RolePage.ts` /
`Roles.feature`, `RBAC_Verification.feature`) was deliberately scoped to **CRUD, sort and
filter/search** for its first pass. Everything below was cut with the user's agreement — it is
NOT an oversight, and it is NOT to be "completed" as a drive-by. Each entry says what was
removed and what it needs.

1. **RBAC permission verification — the whole matrix sweep.**
   Source: `RBAC-verification.feature` at the repo root (kept — it's the fastest path back).
   The reference data now exists: **`testData/RBAC sheet - For Automation.xlsx`** (plus
   `testData/Notes- RBAC.xlsx`). Beware quirk #2 above — `testData/` is entirely gitignored, so
   those workbooks are untracked and a fresh clone will not have them; agree with the user how
   the sheet should be checked in (a committed `utils/rbacMatrix.ts` derived from the xlsx,
   mirroring `utils/careCodeRules.ts`, is the shape that fits this repo) before writing steps
   against it.

   **Most of this item's plumbing now EXISTS** — built for the permission-toggle sweep (see
   `RBAC-PERMISSION-TOGGLE-PLAN.md` for the as-built write-up) and written generically so the
   matrix sweep can reuse it unchanged, pointed at the 11 seeded roles instead of one custom role:
   - ✅ mailbox reader — `getInitialPasswordFromEmail()` / `getMfaCodeForEmail()` in
     `utils/MFA_util.ts`. NB the earlier note here was wrong: these mails carry a **temporary
     password inline**, not a link (see the Auth section above);
   - ✅ set-password page object — `pages/SetPasswordPage.ts`;
   - ✅ per-user authenticated context — `auth/customUserContext.ts` +
     `auth/customUserSessionStore.ts` + `LoginPage.loginAsUser()`;
   - ✅ the committed reference-data shape this file recommended — `utils/rolePermissionCatalogue.ts`
     (all 112 toggles as code, with a `diffCatalogue()` drift check that runs as its own scenario).
     `utils/rbacMatrix.ts` derived from the xlsx is still to be written; mirror that file.

   Still needed:
   - the forgot-password flow page object (more than three reset requests is what suspends an
     account);
   - a reactivate row-action on `UsersPage` (deliberately not ported — see #3);
   - **the check registry's 92 gaps** — `utils/permissionToggleChecks.ts` covers only 20 of 112
     toggles because `ReportsPage`/`InvoicePage`/user-detail/patient-detail page objects don't
     exist. Closing those is page-object work; each one lights up by adding a single entry to
     `EXPLICIT_CHECKS`.
   - **watch for permission unions.** Measured: `/users` is granted by the UNION of User
     Management + all four `*-Management` categories, so revoking any one of them alone does NOT
     remove it. Asserting a capability's absence without checking which OTHER categories grant it
     produces mismatches against a correct app. `ToggleCheck.coGrantedBy` models this.
   The sweep must bank every mismatch and fail at the end, so one run reports all nine sections
   rather than stopping at the first.
   `RBAC_Verification.feature` currently holds only the per-role user-creation outline, which is
   plain CRUD; its former all-stub steps file was removed rather than left passing vacuously.

2. **System-seeded roles cannot be deleted.**
   Removed from `Roles.feature`. `RolePage` had an `isDeleteBlockedForSeededRole()` helper for it
   (row-scoped, keyed off the `span[aria-label="System roles cannot be deleted"]` tooltip the
   list already uses); it was deleted with the scenario rather than left unexercised, so
   re-derive it from git history or from `Role.feature` at the repo root.

3. **The Roles-tab RBAC scenario** ("a non-admin user cannot access the Roles tab").
   Removed from `Roles.feature`. It was implemented against the `nursePage` fixture from
   `MonitoringFixture.ts` and asserted the absence of `a[href="/roles"]` in the nurse's sidebar —
   cheap to restore. The source's companion scenario (a view-only user sees no Delete/Edit) needs
   a fourth role account that `.env`/`UserType` does not currently have.

4. **Role-name captions — two confirmed, the supervisors still not.** CONFIRMED against the
   build: **"Nurse"** (singular) and **"Security Privacy Officer"**. That makes `Role.feature`'s
   seeded list wrong on both counts (it writes "Nurses" and "Security Officer") — prefer
   `RBAC-verification.feature`'s wording wherever the two disagree. Still unconfirmed: the
   supervisor captions, which `Role.feature` writes plural ("Elevated Supervisors", "Regular
   Supervisors") and the wizard specs write singular. `UsersPage.selectRoles()` throws with the
   full list of roles the dropdown actually offers, so a mismatch is a one-line Examples-table
   fix, not an app defect.

5. **Dropped from `Role.feature` as untestable, not as scope** (don't re-add without changing the
   assertion): the empty-state scenario (needs every role deleted from a shared live app), the
   500-character-description layout check, the two-admins-editing-concurrently scenario (its
   stated outcome — "a conflict error OR last-write-wins" — cannot fail), and the
   no-permissions-role scenario whose source comment already flags it as self-contradictory
   (warns AND creates).

## Checklist: porting external/foreign Playwright automation into this repo

When asked to convert automation from a different repo/codebase into this one (as with the
Clinic Management port), do this in order:

1. **Read the source files fully first** — page object(s), any modal/wizard classes, and the
   feature file. Note every capability the source page object(s) expose, even ones the source
   feature file doesn't exercise (they may be worth porting anyway, or worth flagging as
   intentionally dropped scope).
2. **Merge multiple source page-object files into ONE class** in `pages/`, organized with
   `// ===...===` banner-comment sections, following the Page Object conventions above.
3. **Add a `utils/createUniqueX.ts`** factory if the entity needs unique test data, mirroring
   `createUniquePatient.ts`.
4. **Add `fixtures/XFixture.ts`** exposing the page object as a fixture, and wire it into
   `fixtures/merge.ts`. Add any cross-step scenario fields the new steps will need to
   `PatientFixture.ts`'s `PatientContext` type (don't create a parallel context type).
5. **Rewrite the feature file** to this repo's conventions: drop the story preamble, flatten
   tags to `@Smoke`, rename scenarios to "Verify that ... can ...", and **generalize scenario
   count down using `Scenario Outline`** wherever the source has repetitive near-duplicates.
   Decide explicitly (and tell the user) whether to also port source scenarios/methods that
   weren't wired into any feature scenario in the source — dead-code discipline in this repo
   means an unexercised page-object method should either get a scenario or get removed, not
   linger silently.
6. **Write `steps/X.ts`** implementing every step, importing `test` from `fixtures/merge`, using
   `{string}`/`{int}` Cucumber Expressions, matching the step function's parameter count to the
   pattern's placeholder count exactly.
7. **Verify mechanically before considering it done**: `npx tsc --noEmit` (repo tsconfig has no
   `noUnusedLocals`, so unused-import cleanup is a manual discipline, not a compiler backstop —
   grep for leftover unused imports/methods yourself) and
   `npx bddgen --config configs/playwright.config.ts` (must exit 0 with zero missing/ambiguous
   steps and zero argument-count mismatches across the WHOLE suite, not just the new file).
8. **Re-derive from the original source files if you deleted them** — this repo doesn't delete
   ported source material by default (e.g. the original `*.js` files may be left at the repo
   root after a port); check with the user before removing them, since they're the fastest path
   back to any capability trimmed out in step 5.
9. Consider a review pass (independent read-through or an adversarial-verification pass) before
   declaring the port done — a large mechanical port is exactly the kind of change where a
   confidently-wrong assertion (e.g. an always-failing check, or a check that can fail against a
   fully-correct app due to a test-design flaw) is easy to introduce and easy to miss by eye.

## Checklist: turning a Testiny CSV test-case range into Gherkin scenarios for a feature area

When asked to cover a numbered range of test cases from
`testData/Testiny-export-Testcases-NXTSTIM-...csv` (e.g. "test cases 951 to 1218") for a feature
area that already has some coverage in this repo, do this in order. This was first done for the
Monitoring feature area's rows 951-1218 (`features/Parallel/Monitoring/Monitoring_*_Admin.feature`) —
consult those files and `steps/Monitoring_Admin.ts` as the reference example. Feature files in
this folder follow `Monitoring_{Feature}_{Role}.feature` (role last), e.g.
`Monitoring_CarePlansTab_Admin.feature`.

1. **Resolve the range to actual rows before reading anything.** "Test case NNN" refers to the
   row's 1-indexed position in the sheet as Testiny exports it (row 1 = the first data row, after
   the header) — **not** the `testcase_id` column, which is an unrelated internal ID assigned in
   creation order and is not contiguous with the sheet's row order. The CSV has embedded newlines
   inside quoted `steps`/`expected_results` fields, so line-count tools (`wc -l`, a plain
   line-offset `Read`) do not correspond to row count — use a real CSV parser (PowerShell's
   `Import-Csv` handles embedded newlines/quotes correctly; Node's `csv-parse` or Python's `csv`
   module work too) and index into the parsed array, e.g. `$csv[950..1217]` for "951 to 1218".
2. **Group the slice by `parent_folder_name`** before reading full content — this is what tells
   you which existing page/tab/feature-area each test case belongs to, and lets you plan the
   bundling in step 4 before wading through prose. Export each folder (or logical group of small
   folders) to its own scratch text file rather than reading the whole slice as one blob — a
   268-row slice is easily 5,000+ lines once `steps`/`expected_results` are unpacked, well past
   one Read call's comfortable window, and per-folder files let you (or a delegated agent) digest
   one page's worth at a time without losing fidelity to noise from unrelated folders.
3. **Cross-reference every folder against what's already covered** — an existing `.feature` file
   in the same area, a page object's existing methods, and specifically any header comment in a
   sibling file that says a folder/testcase was deliberately deferred (e.g.
   `Patient_AddProgram.feature`'s own "Add Program modal opens from Monitoring... kept out of this
   pass" note, which is exactly the folder a later Monitoring pass needs to pick up). Don't
   re-derive coverage that already exists from a different entry point unless the NEW entry point
   itself is the thing under test.
4. **Bundle aggressively, one file per page/tab, `Scenario Outline` for near-duplicates** — this
   sheet is machine/AI-generated test-case sprawl even more than a typical exported suite: expect
   the SAME scenario filed under two folders verbatim (e.g. "supervisor Info" and "Supervisor info
   - CCM" holding the identical five cases), expect copy-paste bugs where one case's steps were
   cloned from a sibling bucket and only half-edited (a "Previous button disabled" case whose own
   steps say "navigate to the LAST page" — Previous is disabled on the FIRST page; the identical
   error repeating verbatim across three unrelated buckets is the signal it's a sheet bug, not a
   real requirement), and expect a case whose own expected-result is a non-falsifiable either/or
   (same shape as the reasons already documented for dropping Role.feature scenarios). Fix/drop
   these with a short header-comment explaining the correction, the same way this repo already
   documents test-design corrections elsewhere — don't silently encode a sheet bug as the spec.
5. **Apply the role split** stated in CLAUDE.md generally: a test case that drives the actual
   patient-monitoring workflow (adding/completing care codes, the nurse's own CRUD on notes/
   communications/forms as monitoring activity) belongs on the role that really performs it in
   this app (Nurse, for Monitoring); a test case that is UI/grid/display verification with no
   real monitoring semantics belongs on the Admin role, matching the source sheet's own "Log in as
   Super Admin" framing for the vast majority of rows. Give the new files their own
   `Given the Admin is logged in and navigated to the X Page` Background rather than overloading
   an existing role-specific feature file — a dual-role area ends up with sibling
   `X_Admin_*.feature` / `X_Nurse.feature` files, each with their own steps file, which is a
   deliberate exception to "one steps file per feature area" for areas where the area is
   genuinely split by WHO performs the action.
6. **Every scenario starts `Verify that ...`**, carries exactly `@Smoke`, and the file's own header
   comment lists: which source `testcase_id` range/folder(s) it covers, which cases were
   deliberately dropped/collapsed as duplicates and why, and any source-sheet correction made —
   mirroring `Patient_AddProgram.feature`'s and this file's own header comments.
7. **Extend the page object for real only where it's cheap and safe**: reusing an
   already-confirmed-live method under a new name, or porting an existing "NOTE: best-guess"
   pattern already tolerated elsewhere in this repo for the identical underlying MUI component
   (e.g. the rows-per-page/Export CSV footer widget is the same component on every grid in this
   app, so porting `PatientPage`'s own best-guess pagination/export helpers onto a different
   page's grid is a safe bet, not a new guess). For a page-object surface that is wholly new
   (a tab/panel/modal nothing in this repo has ever driven), do **not** invent selectors —
   this violates the "don't do unprompted browser recon" default: wire the `Given`/navigation
   steps for real, and leave the assertion steps as `// TODO: implement...` stubs per the
   existing Stub Convention (Reports.ts, and the tail of `Monitoring_Nurse.ts`). A step must
   never be left undefined (breaks `bddgen`) and must never fake-pass.
8. **Verify mechanically exactly as the porting checklist above says** — `npx tsc --noEmit`, then
   `npx bddgen --config configs/playwright.config.ts` against the WHOLE suite. If the whole-suite
   run reports pre-existing missing steps unrelated to your new files (this repo had 141 at the
   time this checklist was written, entirely from other in-progress feature areas), don't chase
   them down — instead point `bddgen` at a **temporary, scoped config** that globs only your new
   folder (`features: '../features/<Area>/**/*.feature'`, its own throwaway `outputDir`) to get a
   clean exit-0 signal isolated to your own work, delete the temporary config afterward, and tell
   the user about the pre-existing gap rather than silently fixing or silently ignoring it.
