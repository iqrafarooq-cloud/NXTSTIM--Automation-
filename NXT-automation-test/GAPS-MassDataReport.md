# Mass Data Report - open findings

Measured live on staging 2026-11-04 (Executive_Admin, `/reports/mass-data-report`) by driving the app,
reading its requests (`POST /api/reports/mass-data-report`, `.../export`, `GET .../patient-details`)
and its own `MassDataReport-*.js` chunk. Scenarios: `features/Parallel/Reports/MassDataReport.feature`.

## Story differences resolved in the portal's favour (owner's ruling 2026-11-04)

The portal is correct where it differs from the user stories, so the scenarios assert the portal and
these are NOT failures. Recorded so the stories can be updated to match:

| User story says | Portal ships (asserted) |
|---|---|
| Search by Username and **Clinic ID** | Search by Clinic Name (default), Username, Patient ID and Phone Number. No Clinic ID. |
| Drawer **Track**: Date, Pain Location, **Pain Score (0-10)**, **Pain Type**, Activity Impact, **Management Methods** | Date/Time, Pain Location, Pain Intensity, Pain Description, Pain Pattern, Activity Impact, Mood Impact, Sleep Impact, Effect On Pain, Overall Condition, Therapies Used |
| CSV **Track Data**: Date/Time, Pain Location, **0-10 Pain Score**, **Pain Type**, Activity Impact, **Management Methods** | Same columns as the drawer |

## Candidates to confirm (not asserted - other teams' data, seen in recon only)

- **A data point repeated under every program of the same type.** "Contextual Rows: only data points
  logged specifically against a program should appear in that program's rows." Patient 10557 (Testing
  Clinic, Jun 2026) holds 7 RPM program instances and 38 EcoAI sessions, and its export has 267 rows,
  266 of them carrying an EcoAI point - every session under every RPM program. Patient 10543
  (NXTSTIM, Jun 2026) shows 4 EcoAI sessions in the drawer and 16 EcoAI rows across 4 RTM programs.
  The scenario "puts a data point only under the program it was logged against" checks this rule on
  whichever patient discovery picks. It passed on the single-program patients picked this run, so it
  has not been tested on these two.
- **Drawer and export disagree on programs.** Patient 10176 (Medical care, Jun 2026): the drawer's
  Web Application section lists only RTM, while the export also has BHI, RPM and CCM rows.
- **EcoAI sessions with no program are dropped from the export.** Patient 10039 (NXTSTIM, Jan 2025):
  9 EcoAI sessions in the drawer, while the export has one row with Program "-" and no EcoAI data.
  That may be the intended "contextual rows" behaviour; worth confirming.

## Observed, deliberately not asserted

- The story says "date range"; the build has a **month picker**. Generate needs a clinic and a month
  (asserted). The picker has no OK button and stays open after a month is clicked.
- Multi-select values are listed in a **different order** in the drawer and the CSV (13 of 20 Track
  entries, e.g. "Tingling, Throbbing, Shooting" versus "Tingling, Shooting, Throbbing"). The CSV-vs-drawer
  check compares them as sets.
- The CSV is named for the **download date** (`mass-data-report-YYYY-MM-DD.csv`), not the report month.
- A month after the current one lists every patient with an open program.
- A whitespace-only search is trimmed to no search and lists everyone (the build's own code).
  `%` and `_` are not wildcards here (asserted as finding nothing).

## Met (green), for the record

Access from the dashboard; Generate gated on clinic + month (5 combinations); default columns; only
the selected clinics' patients; Source shows Web App / Eco AI / Track; Clinic Name and Source filters;
search by Username, Patient ID and Clinic Name (exact, partial, case, padded) and nine no-match terms;
pagination; drawer header (name, gender, clinic, email, phone, onboarding date, source pills); three
collapsible sections matching the server, capped at 6 rows with internal scroll, "No data available"
when empty; CSV layout, export matching the report and its Source filter, CSV matching the drawer
data point for data point; RTM / RPM / PCM-CCM-BHI row grouping; the mapping fix (Session Duration
in minutes, Profile Type filled, Service by name); the report and its filter surviving a switch to
Monitoring, Invoices, Clinics, Patients and Users; clicking Reports returning to the dashboard.
