# Patient Monitoring Report - open findings

Measured live on staging, 2026-10-27 (admin and nurse sessions, `/reports/patient-monitoring`), by
driving the app and reading the report's own requests (`POST /api/reports/patient-monitoring-report`).
Each finding below is asserted as the CORRECT behaviour in
`features/Parallel/Reports/PatientMonitoringReport.feature`, so its scenario is red until the app is
fixed and goes green by itself afterwards. Do not relax these assertions to make the suite green.

The written requirement / user story had not been shared when this was written (it will follow the
automation); re-map the scenarios against it when it arrives, and re-date anything below that it
changes. "The build does X" goes stale fast - re-measure before trusting a line here.

## Findings asserted as failing

| # | Finding | Scenario | Measured |
|---|---------|----------|----------|
| 1 | The page is titled **"Patients Monitoring Report"** (breadcrumb); its card on `/reports` says "Patient Monitoring Report". | Verify that the Patient Monitoring Report page is titled like its card | 2026-10-27 |
| 2 | The CSV of June is named `patient-monitoring-report__01 Jun 2026-01 Jul 2026.csv`. The request's end is `2026-06-30T23:59:59.999Z` and the filename prints it in the browser's zone, so anywhere east of UTC (here PKT, UTC+5) the month "ends" on the 1st of the next month. Expected `...__01 Jun 2026-30 Jun 2026.csv`. | Verify that the Patient Monitoring Report CSV is named after the first and last day of its month | 2026-10-27 |
| 3 | **No claims after June 2026 on staging.** Across all 872 clinics the report holds data only for Dec 2025 - Jun 2026; July, August, September and October 2026 return 0 rows, although this suite completed programs in September and October. Per the requester the rows come from a month-end job, so that job appears not to have run since June. | Verify that the programs completed last month are reported ... once the month has closed (red from the first run in a month after one that recorded a completion; SKIPPED until then) | 2026-10-27 |

## Requester rulings (2026-10-27)

- A record appears only once its month has closed - a month-end job writes the claims.
- The current month and later ones: **Generate Report disabled** is the check. The calendar still
  lets them be picked (not asserted either way).
- Populated data: clinic "healthcare", June 2026. Empty state: the reference clinic (Nurse-Clinic).
  The empty month is March 2026 rather than September: Nurse-Clinic did not exist in March, so that
  report stays empty for good, whereas September holds completions the month-end job may yet claim.

## Observed, deliberately not asserted

- Total Days of Data prints "-" for 0 on screen and "0" in the CSV.
- Dates print MM-DD-YYYY on screen; the CSV's Main Columns keep the API's YYYY-MM-DD (its claim-date
  columns use MM-DD-YYYY).
- Activation Date renders only a calendar icon - the value is in its `aria-label` / tooltip.
- "Clinic ID" is the clinic's id, not the patient's; no column identifies the patient until the
  optional First/Last Name Main Columns are turned on.
- The card's description reads "Gain a clear and complete view of claims made within the selected
  timeframe."
- The report's UI state (month, columns, sort, page size, filters) persists in
  `localStorage["patient-monitoring-report-store"]`; the suite clears it before each scenario.
- Not covered: whether the API refuses a nurse's request naming another clinic's id - the UI never
  offers one.
