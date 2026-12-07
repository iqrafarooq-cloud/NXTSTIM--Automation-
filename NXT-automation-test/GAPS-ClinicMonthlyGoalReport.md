# Clinic Monthly Goal Report - open findings

Measured live on staging 2026-11-04 (Executive_Admin, `/reports/clinic-monthly-goal`) by driving the app,
reading its requests (`POST /api/reports/clinic-monthly-report`, `GET /api/clinic/:id/metrics`) and its own
`ClinicMonthlyGoal-*.js` chunk. Scenarios: `features/Parallel/Reports/ClinicMonthlyGoalReport*.feature`.
No user story or Testiny cases exist for this report, so the measured behaviour below is the spec.

## App findings (asserted, failing by design - do not relax)

| # | Finding | Scenario |
|---|---|---|
| 1 | **Removing every clinic after generating sends a request the server refuses.** The build keeps its query enabled once Generate was pressed, so clearing the last chip fires `POST .../clinic-monthly-report` with `clinicIds: []`, answered `400 {"message":["clinicIds should not be empty"]}` (a console error). The page is left with a "Total Reports 0 Reports" chip, "No columns", and search + Export CSV still shown. Expected: no request, and the report back in its pre-generation state. | "removing every clinic from a generated report leaves it cleanly ungenerated" |
| 2 | **The CSV's file name and title end the month on the next month's 1st, east of UTC.** The month picker sends a UTC month (`2026-10-01T00:00:00.000Z` .. `2026-10-31T23:59:59.999Z`), and the export formats those bounds in the browser's local time zone (dayjs, no UTC). In Asia/Karachi (UTC+5) October exports as `clinic-monthly-goal-report__01 Oct 2026-01 Nov 2026.csv` titled `Clinic Monthly Goal Report: Oct 01, 2026 - Nov 01, 2026`. The data itself is right; only the labels are wrong. Passes on a UTC machine, fails in any zone east of UTC. | "...CSV is named for the report month", "...CSV title names the report month" |

## Candidates to confirm (seen in recon, deliberately not asserted)

- **Every code of a program shows the same figure for a closed month.** Nurse-Clinic, October 2026:
  99470 = 99457 = 99458 (1) = 99458 (2) = 483; 98979..98981 (2) all 5; 99490/99439 all 23; 99426/99427
  all 13. Per the care-code rules 99470 (10-20 min) and 99457 (20+ min) are mutually exclusive for one
  patient in one month, so 483 of each means 966 patient-months out of 972 unique patients - possible
  only if nearly every patient completed both. The current month (November) shows realistic, unequal
  figures that match View Metrics exactly. Looks like the month-close process writes every code as
  completed; worth asking the team. Not asserted because the rule checks (add-on <= base, code <=
  patients) still hold for these numbers.
- **Unique Patients does not depend on the month.** Nurse-Clinic read 972 for October, November and
  December 2026 alike, and Bytecorp Clinic 4256 with every code 0 in October. It looks like the clinic's
  total patient count, not the patients active in the month. Confirm what the column is meant to count.
- **A future month can be generated.** The picker disables no month and the server answers a future
  month with zeros. The Patient Monitoring Report disables Generate for months that have not closed;
  this one does not. Only the zeros are asserted.
- **Rows come back in no stable order** (12 clinics were neither in id nor in name order), and nothing
  sorts them. Pages measured so far did not overlap, which is asserted; a server without ORDER BY can
  still repeat or skip a clinic across pages.
- **The column-group collapse arrow has no accessible name** (an `IconButton` with no `aria-label`).
- **The endpoint is slow:** 22-95s for one busy clinic uncached, up to 150s with several requests in
  flight, under a second for a repeat. Select All (873 clinics) answered in 1-7s, probably cached.

## Observed, deliberately not asserted

- After Generate, changing the clinics or the month re-runs the report by itself (asserted as working
  for removing one clinic and for picking another month). Ticking clinics one by one on a generated
  report fires one request per tick.
- A whitespace-only search is trimmed to no search (the build's `trim()`), and lists every clinic.
- The report's state (clinics, month, search field and term, page size, "Generate was pressed") persists
  in `localStorage["clinic-monthly-goal-report-store"]`; the suite clears it on every full load.

## Met (green), for the record

Live runs 2026-11-04 (47 tests; every one green except the three findings above): opening from the
dashboard and from the URL; the pre-generation state ("No columns", no search/export); the month picker
(hint + January..December); Generate gated on clinic + month (6 combinations); the request covering the
UTC month and the picked clinics; grid equal to the server cell for cell with the count chip; columns and
program groups (aria-colindex/colspan); exact clinic membership for one and two clinics; care-code rules
(Total = sum, add-on <= base, code <= unique patients) on non-zero data; the current month equal to View
Metrics on all 15 codes; zeros for next month; collapsing each of the five groups and expanding again;
search fields, eight search variants and five no-match terms (incl. `%`, `_`); rows-per-page options,
Select All (873 clinics), next page, 20 rows per page; CSV layout, figures and request (incl. a searched
export); removing one clinic and changing the month refreshing by themselves; the report surviving a
switch to Clinics and Patients; the Reports breadcrumb; a nurse-completed 99484 raising 99484 and the BHI
Total (20 -> 21); a new patient raising Unique Patients (973 -> 974); a new clinic reported with 0 patients
and all zeros; the nurse limited to their own clinic and able to generate it.

Timing note: the search-variant scenario took 7.8 min on a cold cache when run alone (the 600s budget
holds, narrowly); in a full run the shared requests are usually cached by sibling scenarios.
