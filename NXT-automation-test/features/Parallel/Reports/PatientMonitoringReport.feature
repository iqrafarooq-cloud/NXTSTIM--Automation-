Feature: Patient Monitoring Report

    # Covers /reports/patient-monitoring end to end: Select Clinic, Select Month and Generate Report,
    # the generated grid, its expandable care-code rows, Detail and Main Columns, search, the
    # Programs filter, Sort By, pagination and Export CSV - plus the month-end check that a program
    # the nurse completes is reported once its month has closed. Measured live 2026-10-27; every
    # option set and piece of copy lives in utils/gridContracts.data.ts (PATIENT_MONITORING_REPORT).
    #
    # WHAT THE REPORT IS: one row per patient with at least one care code CLAIMED in the month. A
    # month-end job writes the claims (requester, 2026-10-27), so a completed program appears only
    # after its month closes - the current month and every later one cannot be generated (Generate
    # Report stays disabled; the calendar still lets them be picked, and by the requester's ruling
    # the disabled button IS the check).
    #
    # TEST DATA: data checks read months that already hold claims, chosen by env var so another
    # environment can repoint them (.env.example):
    #   "the monitoring report clinic" / "the monitoring report month" - healthcare, June 2026
    #     (6 patients, several on more than one program; requester's choice);
    #   "the second monitoring report clinic" - QAclinic (1 patient that month, a higher Clinic ID);
    #   "the paging monitoring report month" - February 2026, 12 patients over every clinic, the only
    #     month holding more than one page of 10;
    #   "the empty monitoring report month" - March 2026, when no clinic held a claim and the
    #     reference clinic did not exist yet, so its report stays empty for good.
    # Every grid check compares the grid with the server's own answer captured off the wire, so it
    # passes only when the page shows what the API returned - never by the page agreeing with itself.
    #
    # STRUCTURE: as PatientDataReport.feature - one scenario per journey with checks as "And" lines
    # between actions, and input sets (search variants, junk terms) banked in ONE step that fails once
    # listing every bad input. Known-failing checks sit in their own scenario.
    #
    # EXPECTED TO FAIL until the app is fixed (see GAPS-PatientMonitoringReport.md) - do NOT relax:
    #   - the page is titled "Patients Monitoring Report"; its card says "Patient Monitoring Report".
    #   - the CSV of June is named "patient-monitoring-report__01 Jun 2026-01 Jul 2026.csv": the end of
    #     the month is printed in the browser's zone, so east of UTC it rolls into the next month.
    #   - the month-end check: on 2026-10-27 no clinic held a claim for July, August, September or
    #     October although this suite completed programs in September and October - the job has not
    #     run on staging since June. That scenario goes red from the first run in a month after one
    #     that recorded a completion, and green when the job claims it.
    #
    # Observed, deliberately NOT asserted:
    #   - Total Days of Data prints "-" for 0 on screen and "0" in the CSV; dates print MM-DD-YYYY on
    #     screen and YYYY-MM-DD in the CSV's Main Columns (claim dates are MM-DD-YYYY in both).
    #   - the card's description talks about "claims made within the selected timeframe".
    #   - "Clinic ID" is the clinic's id, not the patient's; no column identifies the patient until
    #     First/Last Name are turned on.
    #
    # The nurse's view is in PatientMonitoringReport_Nurse.feature.

    Background:
        Given that the admin is logged in and navigated to the Reports Page

    # ==========================================================================
    # Opening, navigating and the controls before a report exists
    # ==========================================================================

    @Smoke
    Scenario: Verify that the admin can open and navigate the Patient Monitoring Report, which starts empty with Generate Report disabled
        Then the "Patient Monitoring Report" should be available on the Reports Page
        When the admin opens the Patient Monitoring Report
        And the Patient Monitoring Report page should be shown
        And the "Patient Monitoring Report" should show its pre-search empty state
        And the Patient Monitoring Report Generate Report button should be "disabled"
        And the admin reloads the Patient Monitoring Report
        And the Patient Monitoring Report page should be shown
        And the admin follows the "Reports" breadcrumb of the Patient Monitoring Report
        And the Reports landing page should be shown
        And the admin opens the Patient Monitoring Report by its URL
        Then the Patient Monitoring Report page should be shown
        And the "Patient Monitoring Report" should show its pre-search empty state

    # Known finding - its own scenario so it never hides the journey above.
    @Smoke
    Scenario: Verify that the Patient Monitoring Report page is titled like its card
        When the admin opens the Patient Monitoring Report
        Then the Patient Monitoring Report page should be titled like its card

    # Generate needs BOTH a clinic and a month, and is refused for any month that has not closed.
    @Smoke
    Scenario: Verify that Generate Report enables only once a clinic and a closed month are both selected
        When the admin opens the Patient Monitoring Report
        And the admin picks the month "last month" on the Patient Monitoring Report
        And the Patient Monitoring Report month should read "last month"
        And the Patient Monitoring Report Generate Report button should be "disabled"
        And the admin selects "the monitoring report clinic" on the Patient Monitoring Report
        And the Patient Monitoring Report Generate Report button should be "enabled"
        And the admin removes "the monitoring report clinic" from the Patient Monitoring Report clinics
        And the Patient Monitoring Report Generate Report button should be "disabled"
        And the admin selects "the monitoring report clinic" on the Patient Monitoring Report
        And the Patient Monitoring Report Generate Report button should be "enabled"
        And the admin picks the month "the current month" on the Patient Monitoring Report
        And the Patient Monitoring Report month should read "the current month"
        And the Patient Monitoring Report Generate Report button should be "disabled"
        And the admin picks the month "next month" on the Patient Monitoring Report
        And the Patient Monitoring Report Generate Report button should be "disabled"
        And the admin picks the month "the same month next year" on the Patient Monitoring Report
        And the Patient Monitoring Report Generate Report button should be "disabled"
        And the admin picks the month "the monitoring report month" on the Patient Monitoring Report
        And the Patient Monitoring Report month should read "the monitoring report month"
        Then the Patient Monitoring Report Generate Report button should be "enabled"

    # ==========================================================================
    # The generated report
    # ==========================================================================

    @Smoke
    Scenario: Verify that the generated Patient Monitoring Report lists exactly the clinic's patients with claims in the month
        When the admin generates the Patient Monitoring Report for "the monitoring report clinic" for "the monitoring report month"
        And the Patient Monitoring Report request should cover "the monitoring report month" for 1 clinic
        And the Patient Monitoring Report should list claimed patients
        And the Patient Monitoring Report should show the default columns
        And the Patient Monitoring Report should show exactly what the server returned
        And the Patient Monitoring Report should list only patients of "the monitoring report clinic"
        Then the Patient Monitoring Report should hold only claims dated in the generated month

    @Smoke
    Scenario: Verify that the Patient Monitoring Report covers several clinics at once and sorts them by Clinic ID both ways
        When the admin generates the Patient Monitoring Report for "the monitoring report clinic, the second monitoring report clinic" for "the monitoring report month"
        And the Patient Monitoring Report request should cover "the monitoring report month" for 2 clinics
        And the Patient Monitoring Report should list only patients of "the monitoring report clinic, the second monitoring report clinic"
        And the Patient Monitoring Report should show exactly what the server returned
        And the Patient Monitoring Report Sort By should offer exactly the measured orders
        And the Patient Monitoring Report rows should be ordered by "Clinic ID: Asc"
        And the admin sorts the Patient Monitoring Report by "Clinic ID: Desc"
        And the Patient Monitoring Report rows should be ordered by "Clinic ID: Desc"
        And the Patient Monitoring Report should show exactly what the server returned
        And the admin sorts the Patient Monitoring Report by "Clinic ID: Asc"
        Then the Patient Monitoring Report rows should be ordered by "Clinic ID: Asc"

    # A selection change after Generate must not quietly re-run or blank the report.
    @Smoke
    Scenario: Verify that the generated Patient Monitoring Report stays as it is until Generate Report is pressed again
        When the admin generates the Patient Monitoring Report for "the monitoring report clinic" for "the monitoring report month"
        And the admin notes the generated Patient Monitoring Report
        And the admin picks the month "the empty monitoring report month" on the Patient Monitoring Report
        And the Patient Monitoring Report should not have been run again
        And the admin generates the Patient Monitoring Report
        And the Patient Monitoring Report request should cover "the empty monitoring report month" for 1 clinic
        Then the Patient Monitoring Report should show no results

    @Smoke
    Scenario: Verify that the Patient Monitoring Report shows "Nothing here yet." for a month without claims
        When the admin generates the Patient Monitoring Report for "the reference clinic" for "the empty monitoring report month"
        And the Patient Monitoring Report request should cover "the empty monitoring report month" for 1 clinic
        Then the Patient Monitoring Report should show no results

    # ==========================================================================
    # Expanded rows, Detail Columns and Main Columns
    # ==========================================================================

    @Smoke
    Scenario: Verify that expanding a Patient Monitoring Report row lists its claimed care codes, with their claim dates on demand
        When the admin generates the Patient Monitoring Report for "the monitoring report clinic" for "the monitoring report month"
        And the Patient Monitoring Report "Detail Columns" menu should offer the measured columns, all off
        And the admin expands the first Patient Monitoring Report row
        And that Patient Monitoring Report row should be "expanded"
        And that row's care codes should match the server's claims for the generated month
        And the admin turns on the Patient Monitoring Report "Detail Columns" option "Claim Date"
        And that row's care codes should match the server's claims for the generated month
        And the admin turns off the Patient Monitoring Report "Detail Columns" option "Claim Date"
        And that row's care codes should match the server's claims for the generated month
        And the admin collapses that Patient Monitoring Report row
        Then that Patient Monitoring Report row should be "collapsed"

    @Smoke
    Scenario: Verify that each Main Column can be turned on and off and shows the server's values
        When the admin generates the Patient Monitoring Report for "the monitoring report clinic" for "the monitoring report month"
        And the Patient Monitoring Report "Main Columns" menu should offer the measured columns, all off
        And the admin turns on the Patient Monitoring Report "Main Columns" option "First Name"
        And the admin turns on the Patient Monitoring Report "Main Columns" option "Last Name"
        And the Patient Monitoring Report should show the default columns plus the Main Columns turned on
        And the Main Columns turned on should show the server's values
        And the admin turns on the Patient Monitoring Report "Main Columns" option "Select All"
        And the Patient Monitoring Report should show the default columns plus the Main Columns turned on
        And the Main Columns turned on should show the server's values
        And the admin turns off the Patient Monitoring Report "Main Columns" option "Select All"
        Then the Patient Monitoring Report should show the default columns

    # ==========================================================================
    # Search
    # ==========================================================================

    @Smoke
    Scenario: Verify that the Patient Monitoring Report search finds rows by Clinic ID, Phone Number and Clinic Name in every form
        When the admin generates the Patient Monitoring Report for "the monitoring report clinic" for "the monitoring report month"
        And the Patient Monitoring Report search-field selector should offer exactly the measured fields
        And the Patient Monitoring Report search box should read "Clinic ID"
        And the admin sets the Patient Monitoring Report search field to "Phone Number"
        And the Patient Monitoring Report search box should read "Phone Number"
        And the admin sets the Patient Monitoring Report search field to "Clinic Name"
        And the Patient Monitoring Report search box should read "Clinic Name"
        Then the Patient Monitoring Report search should find the first row's values by every variant

    # Terms nothing in the report contains - including wildcards, quotes and markup, which must be
    # searched for literally and can neither widen the result nor break the query.
    @Smoke
    Scenario: Verify that a Patient Monitoring Report search matching nothing shows "Nothing here yet." and clearing it restores the report
        When the admin generates the Patient Monitoring Report for "the monitoring report clinic" for "the monitoring report month"
        Then these Patient Monitoring Report searches should find nothing:
            | field        | term                          |
            | Clinic ID    | 99999999                      |
            | Clinic ID    | abc                           |
            | Phone Number | 000-000-0000                  |
            | Clinic Name  | zz no such clinic zz          |
            | Clinic Name  | %                             |
            | Clinic Name  | _                             |
            | Clinic Name  | '                             |
            | Clinic Name  | <script>alert(1)</script>     |
            | Clinic Name  | healthcare' OR '1'='1         |

    # ==========================================================================
    # Filters and pagination
    # ==========================================================================

    @Smoke
    Scenario: Verify that the Patient Monitoring Report Programs filter keeps only patients on that program and clearing it restores the report
        When the admin generates the Patient Monitoring Report for "the monitoring report clinic" for "the monitoring report month"
        And the Patient Monitoring Report Filters panel should offer the measured programs
        And the admin filters the Patient Monitoring Report by one of its rows' programs
        And every Patient Monitoring Report row should carry that program
        And the admin clears the Patient Monitoring Report Programs filter
        And the Patient Monitoring Report should be back to its unfiltered total
        Then the Patient Monitoring Report should show exactly what the server returned

    @Smoke
    Scenario: Verify that the Patient Monitoring Report pages through every patient once and honours each page size
        When the admin generates the Patient Monitoring Report for every clinic for "the paging monitoring report month"
        And the Patient Monitoring Report rows-per-page control should offer exactly the measured sizes
        And the Patient Monitoring Report should show exactly what the server returned
        And the Patient Monitoring Report pager should have Previous "disabled" and Next "enabled"
        And the admin notes the Patient Monitoring Report page
        And the admin moves to the next Patient Monitoring Report page
        And the Patient Monitoring Report should show exactly what the server returned
        And the admin notes the Patient Monitoring Report page
        And the Patient Monitoring Report pager should have Previous "enabled" and Next "disabled"
        And the noted Patient Monitoring Report pages should hold every reported patient once
        And the admin moves to the previous Patient Monitoring Report page
        And the Patient Monitoring Report pager should have Previous "disabled" and Next "enabled"
        And the admin sets the Patient Monitoring Report to 20 rows per page
        Then the Patient Monitoring Report should show exactly what the server returned

    # ==========================================================================
    # Export CSV
    # ==========================================================================

    @Smoke
    Scenario: Verify that Export CSV exports the whole report, with the default columns and every claim-date column
        When the admin generates the Patient Monitoring Report for every clinic for "the paging monitoring report month"
        And the admin sets the Patient Monitoring Report to 20 rows per page
        And the admin exports the Patient Monitoring Report CSV
        And the Patient Monitoring Report CSV should export the report on screen
        And the Patient Monitoring Report CSV should carry the columns on screen and every claim-date column
        Then the Patient Monitoring Report CSV should match the whole report

    @Smoke
    Scenario: Verify that Export CSV follows the Main Columns turned on and the Programs filter applied
        When the admin generates the Patient Monitoring Report for "the monitoring report clinic" for "the monitoring report month"
        And the admin turns on the Patient Monitoring Report "Main Columns" option "Select All"
        And the admin filters the Patient Monitoring Report by one of its rows' programs
        And the admin exports the Patient Monitoring Report CSV
        And the Patient Monitoring Report CSV should export the report on screen
        And the Patient Monitoring Report CSV should carry the columns on screen and every claim-date column
        Then the Patient Monitoring Report CSV should match the whole report

    # Known finding - its own scenario.
    @Smoke
    Scenario: Verify that the Patient Monitoring Report CSV is named after the first and last day of its month
        When the admin generates the Patient Monitoring Report for "the monitoring report clinic" for "the monitoring report month"
        And the admin exports the Patient Monitoring Report CSV
        Then the Patient Monitoring Report CSV should be named after the first and last day of the generated month

    # ==========================================================================
    # Month-end, end to end
    # ==========================================================================

    # Phase 1 (every run): the nurse completes a program now. It cannot be reported yet - its month
    # is open, so Generate Report is refused - and it must not leak into the month before. The
    # completion is recorded for phase 2. BHI because its 99484 completes same-day (RPM/RTM carry
    # days-of-data codes that cannot - see Monitoring_Nurse.feature).
    @Smoke
    Scenario: Verify that a program the nurse completes this month is not reported before the month closes
        When the admin adds a patient with "BHI"
        Given the Nurse is logged in and navigated to the Monitoring Page
        When the nurse fully monitors each enrolled program's care codes
        And the admin records the completed programs for the month-end Patient Monitoring Report check
        And the admin opens the Patient Monitoring Report
        And the admin selects "the reference clinic" on the Patient Monitoring Report
        And the admin picks the month "the current month" on the Patient Monitoring Report
        And the Patient Monitoring Report Generate Report button should be "disabled"
        And the admin generates the Patient Monitoring Report for "the reference clinic" for "last month"
        Then that patient should not be listed in the generated Patient Monitoring Report

    # Phase 2 (a run in a later month): everything phase 1 recorded last month must now be reported
    # for that month - the patient listed with the program, each completed code claimed in it. With
    # nothing recorded last month on this machine it logs SKIPPED (a data condition, not a defect).
    @Smoke
    Scenario: Verify that the programs completed last month are reported in the Patient Monitoring Report once the month has closed
        Then every program recorded as completed last month should be reported in that month once it closed
