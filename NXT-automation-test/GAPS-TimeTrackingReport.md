# Time Tracking Report - acceptance criteria not met by the deployed build

`features/Parallel/Reports/TimeTracking.feature` is written against the **acceptance criteria** of
the "generate a time tracking report of patient monitoring sessions" user story, not against what
the app currently renders. That was a deliberate choice: the criteria the build does not implement
must surface as failures, so they are tracked, rather than being quietly written out of the suite.

**Every gap below is an expected failure.** Do not "fix" the scenario or relax the assertion to
make the suite green - each one goes green by itself once the app implements the criterion.

## Update 2026-09-25 - full live run: 34 passed, 13 failed, every failure a criterion

Measured by running the whole feature against staging (after the environment fixes below), each
failure re-checked on a Playwright retry with an identical message - none is flaky.

What moved in the build since 2026-09-24:

| Area | Now |
| --- | --- |
| Filter by Program | **Fixed** - `...can filter the Time Tracking Report by Program` passes |
| Nurse access | **Granted again** - the nurse sees all seven report cards and generates the report for Nurse-Clinic (passes). Fourth change in three days; treat it as a permission-config question |
| Start / End | Still `MM/DD/YYYY, HH:mm UTC`: the UTC half is met, only **seconds** are missing. The failure message now says exactly that ("20 lack seconds, 0 lack a UTC indicator") - it used to claim the UTC indicator was missing |

**Re-baselined later the same day (requester's decisions)** - these now assert the portal's
behaviour, so the gaps below are **retired** or **changed**:

| Gap | Decision | Result |
| --- | --- | --- |
| 11(a) search | The box searches only the field chosen in its dropdown. Each field must find its own values, and a term for the other field must return no records | passes |
| 8 Duration | Portal formats: `2h 05m 09s`, `20m 05s`, `20 minutes`, `25 seconds`; seeded 125s communication must read `2m 05s` | passes |
| 12 Nurse credential | Name + id only, no credential | passes |
| 6 Start/End seconds | `MM/DD/YYYY, HH:mm UTC`, no seconds | passes |
| 13 ongoing sessions | "In progress" (no End) is correct while the nurse is still on the session; navigating away / timing out replaces it with a closing status and an End. Measured live: `In progress / End -` became `Navigated away` with an End | passes |
| 10 no-match message | Must read **"Nothing here yet. Search to generate results"**, not the pre-generation "Nothing here yet. Select the above options to generate report" | **still fails** - the build shows the pre-generation text, and the new string is not in the deployed bundle |

Two suite fixes found while running them: the seeded patient lookup now narrows by a Patient Name
search (the clinic passed 100 patients, so the seeded one fell onto page 2), and `utils/dataPicker.ts`
waits for the month slide to settle and reads the committed date back - under 6x CPU load it had
silently lost 3 of 8 selections, failing patient creation on a disabled "Add Patient" button.

Resolved finding (re-measured 2026-09-28):

- **A deactivated programme is no longer shown - now PASSES.** Earlier, seeded patients 15563 and
  15564 (RPM + CCM, RPM then deactivated) still showed `RPM` in the Programs column. Re-run
  2026-09-28 on patient 15604: the Programs cell reads `CCM` only, and the sessions logged on RPM
  drop out while the CCM session stays. This is the requester's rule (2026-09-28) - a deactivated
  programme is no longer shown in the report - so the old "a session keeps its Program after
  unenrolment" scenario was replaced by `...a deactivated program is no longer shown in the Time
  Tracking Report`. A patient whose ONLY activity was on the deactivated programme is no longer
  listed at all (`...only activity is on a deactivated program is no longer listed`), consistent
  with the rule that a patient is listed only once they have a monitoring session or
  communication (`...only once a communication is logged` / `...only once they are monitored`,
  both passing).

The 9 failures and the gap each one reports: auto-refresh on period change (5), search needs the
field selector (11a), empty-search message (10), Duration format (8), Status sub-types outside the
defined set (9), Nurse credential (12), Start/End seconds (6), and ongoing sessions not excluded
(13). (One entry per care code, 15, was since ruled not a defect.)

**Re-run 2026-09-28, whole feature: 47 passed, 4 failed** - the empty-search message (10), one
entry per care code (15, two scenarios - since ruled not a defect, both now pass), and the CSV's Start/End headers carrying no UTC indicator
(since changed: the headers are to be plain, and the timestamps PST - see gaps 6 and 7). Every other
gap listed above passed on this run; re-measure before relying on this list.

**Not the app - environment, fixed in the suite.** The previous run (2 passed, 42 failed) was almost
entirely two environment problems that read as locator failures:

- the preview host fails or crawls on the 8 MB entry bundle (`ERR_HTTP2_PROTOCOL_ERROR` on half of
  cold boots, 48-97s on the rest) - a blank page reported as "report card not visible". Now served
  from a disk cache of content-hashed assets (`utils/appAssetCache.ts`);
- the admin's Select Clinic list is one unpaged `GET /api/clinic/list?pageSize=0` returning 820
  clinics in 13-22s, against a 15s wait - reported as a `.list-option` timeout although the locator
  is correct. The wait is now 90s and names the API. **Worth raising with the backend team as a
  performance issue in its own right**: a 13-22s dropdown is what every admin sees.

## Update 2026-09-24 - re-measured live, and Sort By / Filters re-baselined

**Sort By and Filters now follow the portal, not the story (requester's decision).** The suite
asserts exactly "Patient ID: Asc" (default) and "Patient ID: Desc", and a single "Programs" filter
(Select All + RPM, CCM, PCM, BHI, RTM) with Apply. Gaps 1 and 2 below are therefore **retired**;
the Status/Nurse filters, Clear All and the Patient Name sort options are no longer asserted.

What moved in the build since 2026-09-23:

| Area | Now |
| --- | --- |
| Start / End | Carry an explicit `UTC` suffix (`09/24/2026, 07:54 UTC`) - gap 6's on-screen half is fixed |
| Communication status | Renders the real type (External Audio Call, In-Person, `Support Outreach - No Answer` / `- Answered, Solved` / `- Answered, Not Solved`) - gap 9 is partly fixed; the Support Outreach sub-types still fall outside the defined value "Support Outreach" |
| Search | Works, but only on the field chosen in the selector next to the box (Patient ID by default, Patient Name by hand) - gap 11(b) is fixed, 11(a) stands |
| Duration | Changed format and is now INCONSISTENT: `25 seconds`, `20 minutes`, `1 minute`, `3m 54s`, `2h 40m 00s` all appear in one nested grid - gap 8 stands |
| Nurse access | Withdrawn again: `/reports/time-tracking-report` redirects the nurse to `/monitoring` |

New findings:

- **Filtering by Program is broken.** Apply sends `POST /api/reports/time-tracking-report` and the
  API answers `400 "each value in programIds must be a number conforming to the specified
  constraints"`. The page shows no error: it falls back to the generic "Nothing here yet" overlay,
  indistinguishable from "no sessions in this programme". **Fails:** `...can filter the Time
  Tracking Report by Program`.
- **Sort By persists on Generate Report - by design.** Pressing Generate Report again keeps
  "Patient ID: Desc" rather than returning to "Patient ID: Asc"; the requester confirmed this is
  the intended behaviour (2026-09-28). `...sort persists through search, expansion and Generate
  Report` now asserts it and **passes**.

Nested column sorting is now covered and **passes**: only Start, End and Duration are sortable
(`MuiDataGrid-columnHeader--sortable`), Start opens sorted newest first, and each of the three
sorts ascending and descending client-side.

## How this was established

**Re-measured 2026-09-23 by DRIVING THE LIVE APP**, using the repo's own saved admin and nurse
sessions against
`https://gentle-glacier-00956ce0f-preview.eastus2.6.azurestaticapps.net`, on the clinic named by
`REFERENCE_CLINIC_NAME` (**Nurse-Clinic**). The previous revision of this document was written by
reading the deployed JS bundle; where the two disagree, this one wins.

The Figma file referenced in the user story is not readable from this workspace (the automation
account has no access to it), so the design was **not** used as a source.

### The build moved between 2026-09-22 and 2026-09-23

Two features the previous revision recorded as entirely absent now ship. Both are **partial**:

| Previously recorded | Actually, on 2026-09-23 |
| --- | --- |
| "No Sort By control exists; every column is `sortable: false`" | A **Sort By** control ships. It offers two options, not four. |
| "No filter control exists at all" | A **Filters** control ships. Its panel holds one dimension, not three. |

That is the reason this document is dated and says how it was measured: "the build renders no X"
is exactly the class of claim that goes stale.

## The period control: "Select Dates" is the baseline

It changed twice on 2026-09-23, both measured the same day:

1. The build shipped a **month selector** - "Select Month", `time-tracking-report-month-select`,
   a MUI `MonthCalendar`. This was briefly accepted in place of the story's wording.
2. Hours later the build shipped **the date-range picker the criteria asked for**: "Select Date",
   `time-tracking-report-date-range-select`, a MUI `DateRangeCalendar` with shortcuts (Today,
   Yesterday, This Week, Last Week, Current Month, Last 30 Days, Custom) plus **Reset** and
   **Apply**. The trigger re-labels to the shortcut name ("Current Month") or to an explicit range
   ("Sep 01, 2026 - Sep 28, 2026").

**The requester's decision is that "Select Dates" is the baseline.** The criterion is asserted as
originally written, and a month selector is reported as a FAILURE rather than accepted - it cannot
express an arbitrary period, which is the point of the criterion. The suite's *driving* methods
still operate either control, so a rollback turns one scenario red rather than the whole feature.

## Nurse access changed during the day - no longer treated as a boundary

Earlier on 2026-09-23 the Nurse role was offered **zero** report cards and
`/reports/time-tracking-report` redirected it to `/monitoring`. Re-checked the same evening, the
nurse is offered **all seven** report cards including this one, and the route renders the report's
own controls.

So the access boundary moved. The suite no longer asserts that the report is withheld from the
nurse - that was a snapshot of a permission state, not a criterion. It asserts the user story's own
framing instead: "a NXTSTIM portal user **with access to Reports**" can generate the report, which
the nurse now can.

## What the build gets right

| Criterion | Status |
| --- | --- |
| Reachable from the Reports landing page, route `/reports/time-tracking-report` | Implemented |
| First-load empty state "Nothing here yet. Select the above options to generate report" + folder icon | Implemented |
| Select Clinic multi-select with an in-dropdown search ("Search Clinics") and Select All | Implemented |
| "Select Date" custom date picker, rendering the selected period in its button | Implemented (arrived 2026-09-23; closes the old gap 3) |
| Generate Report disabled until a clinic **and** a period are selected | Implemented |
| "Total Reports" heading with a count badge counting **patients** ("1 Report" / "10 Reports") | Implemented |
| Search placeholder "Search by Patient ID or Patient Name" | Implemented |
| Parent columns: Patient ID, Patient Name, Programs, Phone Number, Clinic Name | Implemented, in order |
| Programs render as pills | Implemented (MUI Chip per programme) |
| Nested columns: Start, End, Duration, Status, Program, Code, Nurse | Implemented, in order |
| Rows collapsed by default, several expandable at once | Implemented |
| Session rows sorted by Start, newest first | Implemented |
| Export CSV above the table on the right | Implemented |
| A Sort By control exists | Implemented (but see gap 1) |
| A Filters control exists | Implemented (but see gap 2) |

## Gaps

### 1. Sort By offers two of four options, and the wrong default
**Criterion:** Patient Name: A-Z, Patient Name: Z-A, Patient ID: Ascending, Patient ID:
Descending, defaulting to **Patient Name: A-Z**.
**Build:** the menu offers exactly **"Patient ID: Asc"** and **"Patient ID: Desc"** (MUI radio
labels), with **"Patient ID: Asc"** checked by default. Neither Patient Name option exists, and
the two that do are worded Asc/Desc rather than Ascending/Descending. The generate request carries
`sortDirection=ASC` with no sort field, i.e. the server sorts by ID only.
**Fails:** `...offers the defined sort options and default`, `...can sort the Time Tracking Report
by "<option>"` (4 examples), `...sort persists while searching and resets on regeneration`.

### 2. The Filters panel offers one dimension of three, and has no Clear All
**Criterion:** a panel with multi-select **Status**, **Program** and **Nurse** filters, plus an
Apply **and** a Clear All action.
**Build:** the panel is a vertical tab strip with a single tab, **"Programs"** (RPM, CCM, PCM, BHI,
RTM, plus Select All). There is no Status filter and no Nurse filter. Its only button is **Apply** -
there is no Clear All. Options are **not** all-selected on open.
**Fails:** `...can filter the Time Tracking Report by "<dimension>"` (3 examples),
`...filter panel offers the defined options and can be cleared`.

### 3. Filtering hides nothing and does not update the count
**Criterion:** "A patient whose sessions are entirely excluded by the active filters must be
hidden from the parent table, and the Total Reports count must update to reflect the visible
patients."
**Build:** filtering Nurse-Clinic (whose only patient is enrolled in RPM only) down to **CCM**
left the patient row on screen and the badge reading **"1 Report"**.
**Fails:** the `patients whose sessions are entirely excluded...` step of the filter Outline.

### 4. No badge on the Filters control
**Criterion:** "Where filters are active, the Filters control must display a badge showing the
filter applied."
**Build:** the control's caption stays exactly "Filters" with a filter applied. The only count
badge is *inside* the panel, on the dimension's own tab ("Programs 1"), which is invisible while
the panel is shut - so the report gives no indication that filters are narrowing what is shown.
**Fails:** the `Filters control should show a badge...` step of the filter Outline.

### 5. Changing the period after the first generation does not refresh the report
**Criterion (REVISED 2026-09-25, supersedes the one quoted below):** the first generation is
manual - Generate Report must be pressed. After that, changing the period refreshes the report
automatically, without pressing Generate Report again.

**Build (measured 2026-09-25, Nurse-Clinic):** selecting clinic + "Current Month" fires no request
(correct). Generate fires one request to `/api/reports/time-tracking-report` - now a bare URL with
the period in its body (`startDate 2026-09-01T00:00:00.000Z`, `endDate 2026-09-30T23:59:59.999Z`),
no longer the query string quoted below. Changing the period to "Last 30 Days" then fires **no
request at all** within 15s, so the table keeps the September result.
**Fails:** `the Time Tracking Report should refresh automatically for the new period`.

History below describes the SUPERSEDED criterion ("changing a control must not alter the results").

**Superseded criterion:** "Changing any control after a report has been generated must not alter the
displayed results. The results must update only when Generate Report is pressed again."

**Was broken with the month selector.** Measured with the network log that morning: generating for
September returned one patient row, then **changing the month to January, pressing nothing**, fired
`GET .../time-tracking-report?...startDate=2026-01-01...` on its own and emptied the table; adding
a second clinic likewise fired a request and took the table from 1 row to 10.

**Now passes with the date-range picker** (verified over repeated runs): changing the period leaves
the displayed results untouched until Generate Report is pressed. Recorded here rather than
deleted, because it is the clearest evidence that this area regressed once and could again.

### 6. ~~Start / End are shown in UTC, not Pacific time (PST)~~ - RESOLVED, now passes
**Rule, final (requester's decision 2026-09-28):** PST is a FIXED UTC-8 with no daylight saving -
e.g. a time entered in PKT (UTC+5) shows 13 hours earlier. That supersedes the DST-aware reading
recorded below, so the build's fixed UTC-8 is CORRECT: re-run 2026-09-28, a session the nurse began
at 14:17 UTC (19:17 PKT) shows `09/28/2026, 06:17 PST` - `...shows a monitoring session's time
converted to PST` passes. History below, kept for the record.

**Criterion (requester's decision 2026-09-28, replacing the earlier UTC criterion):** Start and
End display the full date and time **converted to Pacific time** (America/Los_Angeles, daylight
saving applied) and are **always labelled "PST"**, as `MM/DD/YYYY, HH:mm PST` - on screen and in
the CSV alike.
**Build CHANGED later on 2026-09-28 (~12:45 UTC):** values are now labelled `PST` but converted
with a FIXED UTC-8 offset, ignoring daylight saving - the API's `2026-09-28T08:02:41Z` renders
`09/28/2026, 00:02 PST`, where Pacific time that day (PDT, UTC-7) is **01:02**. So every time is
one hour early while daylight saving is in force. The format scenario is satisfied by the label;
`...shows a monitoring session's time converted to PST` catches the hour (it expected 05:46 for a
session the build showed as 04:46 PST). Period boundaries (gap 18) were unchanged by that build. The CSV
followed: all 1075 exported Start/End values read `MM/DD/YYYY HH:mm PST`, and the table and CSV
still agree field by field - so the CSV carries the same one-hour error.
**Earlier the same day:** every value was UTC - `09/28/2026, 10:19 UTC` on screen,
`09/28/2026 10:19 UTC` in the CSV. The seeded check proves the digits are UTC, not merely the
label: the nurse began monitoring at 03:19 Pacific and the report shows 10:19, that moment in UTC.
(The earlier finding here - the table and the CSV disagreeing by five hours - is fixed: the two
surfaces now agree field by field, see gap 17.)
**Fails:** `...Start and End show the full date and time in PST`, `...shows a monitoring session's
time converted to PST`, and the PST-values step of `...CSV heads its timestamp columns Start and
End and shows them in PST`.

### 7. ~~No UTC indicator in the CSV headers~~ - criterion changed, headers are plain
**Criterion (requester's decision 2026-09-28):** the CSV's timestamp columns are headed plainly
`Start` and `End`, with **no** timezone in the header; the zone is carried by each value.
**Build:** the header reads `Start`, `End` - **passes**. The same scenario then fails on the
values being UTC rather than PST (gap 6).

### 8. Sub-minute durations drop the minutes component
**Criterion:** Duration as minutes and seconds, `"17m 08s"`; a duration under one minute as
`"0m 42s"`.
**Build:** the formatter is `h > 0 ? "Xh MMm SSs" : m > 0 ? "Xm SSs" : "Ss"`. Confirmed with live
data on Nurse-Clinic: sessions render **`16s`** and **`1s`**. Durations of a minute or more are
correct (`1m 00s`).
**Fails:** `...Duration displays as minutes and seconds`.

### 9. Communication statuses collapse to one generic "Communication"
**Criterion:** Status is one of Completed, Navigated Away, Timed Out, External Audio Call,
In-Person, Support Outreach - and the Business Rules say "Every entry created from a single
communication must carry **that communication's type** as its status."
**Build:** every communication-sourced entry renders a single generic **`Communication`** pill,
whatever type was logged. Live rows on Nurse-Clinic:

| Row id | Status rendered |
| --- | --- |
| `communication-11375` | `Communication` |
| `session-1045` | `Navigated away` |
| `communication-11374` | `Communication` |

So External Audio Call, In-Person and the three Support Outreach types are **indistinguishable in
this report** - which defeats the story's own purpose of reviewing timestamps "against the care
codes being claimed". Portal statuses also differ in case (`Navigated away` vs `Navigated Away`),
and there is no `Timed Out`.
**Fails:** `...Status renders as a pill carrying one of the defined status values`, and the
seeded scenario `...a communication the nurse logs appears in the Time Tracking Report`.
**Needs a product decision**, not just a code change - the two vocabularies have to be reconciled.

### 10. Three required empty-state messages are missing
| Criterion | Build |
| --- | --- |
| "No monitoring sessions found for the selected clinics and period." | Re-uses the generic first-load overlay, "Nothing here yet. Select the above options to generate report" |
| "No patients match your search." | Re-uses the same generic overlay |
| "No monitoring sessions recorded for this patient in the selected period." | Renders **"No Data"** |

Both re-uses were reproduced live (generating January on Nurse-Clinic; searching
`zzz-no-match-99`). The generated result set is correctly **not** cleared by a non-matching search -
clearing the box restores the rows.
**Re-measured 2026-09-28:** a Custom range in January lists 0 patients (server total 0) - correct -
and still shows the generic overlay. **Fails:** `...a period with no monitoring sessions lists no
patients and says so`, `...a selection returning no monitoring sessions shows the no-sessions empty state`,
`...a search matching nothing reports it without clearing the results` (2 examples),
`...a patient with no monitoring sessions in the period reports it in the expanded area`.

### 11. Search matches NOTHING - not even an exact Patient ID
**Criterion:** "A search field must be displayed above the table ... filtering the parent rows in
real time as the user types. Search must match on partial values in **either** Patient ID or
Patient Name and must be case-insensitive."

**Build - two separate faults, the second severe:**

**(a)** A radio selector sits next to the search box offering **Patient ID** (default) and
**Patient Name**, so one search covers one field, not either.

**(b) No search term returns anything at all.** Measured against the one patient on Nurse-Clinic
(Patient ID `15454`, Patient Name `new report`), whose row the unfiltered report returns correctly:

| Typed | Request the app sent | Rows returned |
| --- | --- | --- |
| `15454` (exact Patient ID) | `…&searchTerm=15454&searchAttribute=patientId&…` | **0** |
| `5454` (partial) | `…&searchTerm=5454&searchAttribute=patientId&…` | **0** |
| `new report` (exact name) | `…&searchTerm=new%20report&searchAttribute=patientId&…` | **0** |
| `new` (partial name), selector switched to **Patient Name** | - | **0** |

Row counts were sampled once a second for eight seconds after each keystroke, so this is not a
debounce that the check out-raced: the request is well-formed, the server answers, and the answer
is empty. Every search lands on the generic "Nothing here yet…" overlay.

The search box is therefore unusable, and gap 10's "No patients match your search." is moot while
*every* search matches nothing.
**Fails:** `...can find a patient using "<variant>" search` (all 6 examples). Note the two
`...search matching nothing reports it without clearing the results` examples still fail on the
missing message (gap 10), not on this - but they currently pass their "no match" precondition for
the wrong reason.

### 12. Nurse column has no credential
**Criterion:** the Nurse column shows the nurse's full name **with their credential and id** on a
second line.
**Build:** renders the name and the id on a second line (`ADMIN USER` / `10743`) but **no
credential** (no RN/LPN/etc. anywhere in the cell).
**Fails:** `...the Nurse column shows the nurse's full name with their credential and id`.

### 13. Ongoing sessions are NOT excluded - now proven
**Criterion:** "Ongoing Sessions are excluded from the report. Only closed sessions appear, since
an open session has no end time or final status."
**Build:** open sessions are rendered. The seeded portal-monitoring scenario demonstrates it on
demand: the nurse begins monitoring a freshly enrolled patient, the admin generates the report
while that monitoring is still open, and the report shows the entry anyway -

| Status | End | Duration |
| --- | --- | --- |
| `In progress` | `-` | `-` |

An entry with no End and no final status is exactly what the criterion says must not appear. This
was "unproven either way" while the suite was read-only, because whether staging happened to hold
an open session was luck; seeding makes it reproducible.
**Fails:** `...portal monitoring the nurse performs appears in the Time Tracking Report`, and
`...ongoing monitoring sessions are excluded from the report` whenever an open session is in the
selected period.

### 14. The CSV filename's date range overshoots by a day
**Criterion:** none directly - recorded because it is visible to the user and contradicts the
button.
**Build:** the button reads `01 Sep - 30 Sep` and the request ends `2026-09-30T23:59:59.999Z`, but
the downloaded file is named `time-tracking-report__01 Sep 2026-01 Oct 2026.csv`. The data is
correct; the filename is not.
**Not asserted** by any scenario - reported here only.

### 15. ~~One entry per care code~~ - NOT A DEFECT, rule changed and now passes
**Rule (requester's decision 2026-09-28, replacing "one entry per care code"):** a communication
appears as ONE entry, and when it completes several care codes they are all listed on that row,
each with the time credited to it, e.g.
`99457 : 19m 38s` / `99458 : 40 minutes` / `Extra : 24h 00m 22s`.
**Build, measured 2026-09-28 - passes:** a seeded 120s RPM communication shows `99470 : 2 minutes`
(single code), a seeded 1500s one shows `99457 : 19m 57s` / `99458 : 5m 03s` (multi code) on one
row, and in both the credits add up to the communication's duration. The whole-report check holds
every row to: codes of its Program, each listed once, credits adding up to its Duration, a nurse.

### 18. Period days run on UTC midnights, not Pacific ones
**Rule (requester's decision 2026-09-28):** the report follows PST - a period's days run midnight
to midnight Pacific (America/Los_Angeles).
**Build, measured 2026-09-28 from the report's own request** (`POST
/api/reports/time-tracking-report`, `startDate`/`endDate`): every shortcut and a Custom range pick
the RIGHT calendar days but send them as UTC midnights - "Today" on 28 Sep sends
`2026-09-28T00:00:00.000Z - 2026-09-28T23:59:59.999Z` where PST (fixed UTC-8) is `08:00Z -
07:59:59.999Z next day`. Activity in the evening Pacific therefore lands in the wrong day. Shortcuts offered: Today,
Yesterday, This Week, Last Week, Current Month, Last 30 Days, Custom; weeks run Sunday-Saturday.
**Fails:** `...every period shortcut runs the Time Tracking Report for the right Pacific-time dates`
(one scenario walking all six shortcuts, naming each that is wrong) and `...a custom date range runs the Time Tracking Report for exactly the chosen
dates` (in each, the sessions listed DO start inside the dates actually sent - the server's filter
is consistent; only the boundaries are wrong).

### 19. "Last 30 Days" covers 31 days
**Rule (requester's decision 2026-09-28):** 30 days including today.
**Build:** on 28 Sep it sends 29 Aug - 28 Sep, 31 days. **Fails:** the "Last 30 Days" part of the shortcut scenario above
(its message names the day count as well as the UTC boundaries).

### 20. Re-picking Rows per page loses the whole report
**Build, measured 2026-09-28 from the report's own requests:** every Rows per page pick first sends
`pageSize` as a STRING (`"pageSize":"50"`), which the API refuses: `400 "pageSize must be a number
conforming to the specified constraints"`. When the size CHANGES on page 1, a second, numeric
request follows and the table recovers, so it looks fine. When the size already applied is picked
again - or any pick after moving off page 1 - only string requests go out, both are refused, and the
report is replaced by the pre-generation overlay ("Nothing here yet. Select the above options to
generate report") with its search, Filters, Sort By, Export CSV, count badge and pager all gone,
until Generate Report is pressed again.
**Fails:** `...re-picking the current Rows per page keeps the Time Tracking Report on screen`.
(The page-size scenarios log the refused requests as a NOTE rather than failing on them.) It also
broke the suite's own patient lookups, which re-picked 100 each time - they now skip a size already
applied.

### 16. Per-care-code chaining - NOT VERIFIABLE from the UI, so NOT reported as a defect
**Business Rule:** "a new entry opens immediately against the next care code, **with its Start set
to the moment the previous entry closed**."
**Status: undecidable, deliberately not failed.** Start/End render as `MM/DD/YYYY, HH:mm` with no
seconds (gap 6), so two instants one second apart either render identically or straddle a minute
boundary and render a minute apart. An observed "17:58 -> 17:59" is therefore equally consistent
with a correctly chained pair whose rendering rounded across the boundary and with a real gap of up
to 59 seconds - the UI cannot distinguish them. Failing on it would report a display-precision
artefact as a data defect.
The suite logs `[Reports] UNDECIDABLE - ...` with the observed pair and passes.
**Becomes checkable the moment Start/End carry seconds**, i.e. when gap 6 is fixed.

### 17. ~~The CSV omits session rows that are visible on screen~~ - RESOLVED, it was the suite
**Re-measured 2026-09-28: the CSV carries the same data as the table.** The "missing row" failures
came from the suite, not the export:
- the Code cell was compared as raw text. One communication crediting several codes renders
  `99457 : 19m 38s` / `99458 : 40 minutes` / `Extra : 24h 00m 22s` in the table and
  `99457:1178;99458:2400;Extra:86422` (seconds) in the CSV - the same credits, written two ways;
- the nested grid is virtualised (aria-rowcount 17, 9 rows mounted), so a patient with more than
  ~9 sessions was read short and the export looked like it had extra rows;
- the timestamp check paired rows with `Number()` on a Duration that is now text ("3 seconds"),
  so it never compared a single row.
Both CSV scenarios now compare field by field (11 columns, per-patient row counts, and the CSV's
patient count against Total Reports) and pass: 41 of 41 sampled sessions matched, 127 of 127
patients exported. Values are compared, not text: the table's `09/27/2026, 22:15 UTC` and the
CSV's `09/27/2026 22:15 UTC` agree, a different minute would not.

## Scenarios that report a skip rather than a failure

These verify business rules whose qualifying data may simply not exist on the configured clinic
and period. Absence of such data is a property of shared staging, not a defect, so they log
`[Reports] SKIPPED - ...` and pass rather than going red:

- a session whose End falls outside the selected period (`verifyStraddlingSessionShowsTrueEnd`)
- an unbroken portal sitting spanning more than one care code (`verifyPortalSessionsChain`)
- a communication affecting more than one care code (`verifyCommunicationEntriesShareTimings`,
  and the seeded `verifySeededCommunicationEntriesShareTimings`)

Each of these still hard-fails on the part of its rule that **is** always checkable - for example
"every session names a nurse", "every session's Program is a valid programme", "every entry
carries exactly one care code".

## Seeded coverage - and why it exists

Three scenarios now CREATE the data they assert on, rather than reading whatever staging holds:
the admin enrols a fresh patient on `REFERENCE_CLINIC_NAME`, the nurse logs a communication and/or
monitors its care codes in their own browser context, and the admin then generates the report and
looks for exactly that work.

This is what makes the Business Rules checkable at all. Read-only, "a communication's type is its
status", "duration is the one recorded on the communication" and "one entry per care code" have no
guaranteed data and can only be skipped. Seeded, gap 9 above is provable rather than inferred: we
log a communication of a known type and a known duration and can state exactly what the report
does with it.

The report's row ids make the source directly observable, which is what these scenarios key on:
a portal entry's row is `session-<id>` and a communication's is `communication-<id>`.

**Measured result of the seeded communication run (2026-09-23).** The nurse logged an
**External Audio Call** of **2 minutes** against a freshly enrolled RPM patient on Nurse-Clinic.
The admin's report then showed:

| Checked | Result |
| --- | --- |
| The patient is listed | pass |
| An entry exists with Duration exactly `2m 00s` (= the 120s logged on the communication) | pass |
| The entry is attributed to the nurse who logged it | pass |
| The entry's Status is the communication's own type | **fail - renders `Communication`** |

So the whole pipeline (enrol → nurse logs a communication → it surfaces in the report with the
right duration and the right nurse) works, and gap 9 is now **demonstrated with data we chose**
rather than inferred from a palette in the bundle.

### Two traps for anyone extending the seeded scenarios

1. **The Comments field rejects typographic punctuation.** Its rule, rendered under the field, is
   *"Comments can only contain letters, numbers, spaces, and basic punctuation (.,!?:;()-_)"*. An
   **em dash** in the note leaves the field `aria-invalid` and the Add Communication submit button
   permanently disabled - which surfaces only as "the button never became enabled". This cost a
   debugging cycle; `MonitoringPage.addCommunication()` now reads the invalid field and the rule
   out of the form and puts both in its failure message. (The same over-strict validation already
   bites Ticket Number, which rejects hyphens despite its own helper text allowing them.)
2. **`the nurse monitors each enrolled program's care codes` needs the nurse on the Monitoring
   page.** It is the Monitoring feature's step and relies on that feature's Background having put
   the nurse context there; used from another feature it must be preceded by
   `Given the Nurse is logged in and navigated to the Monitoring Page`, or it fails on the
   monitoring grid's search box and reads as a selector fault.

## Not covered

- **Deactivated nurses** ("historical attribution must not be lost"). Needs a nurse to be
  deactivated, which no scenario should do to a shared account. The weaker invariant that every
  session names *some* nurse is asserted.

Covered since 2026-09-28 (previously listed here): deleted communications (`...a communication
deleted after being logged is removed`), multi-clinic selection (`...several clinics at once`:
Nurse-Clinic 175 + Bytecorp Clinic 307 = 482, export limited to those two), pagination
(`...shows <size> patients per page` for 10/20/50/100 and `...paging ... shows every patient exactly
once in order`), every period shortcut and a custom range, per-period membership of seeded activity,
exact per-patient counts, and the nurse generating the report for their own monitoring.
