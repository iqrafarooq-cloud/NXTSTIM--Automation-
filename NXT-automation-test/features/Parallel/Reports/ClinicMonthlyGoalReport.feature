Feature: Clinic Monthly Goal Report

    # /reports/clinic-monthly-goal - completed care codes per clinic for one month. No Testiny cases or
    # user story exist for this report, so every expectation below was measured live on staging
    # 2026-11-04 (Executive_Admin) and read out of the build's ClinicMonthlyGoal chunk; the contract is
    # CLINIC_MONTHLY_GOAL_REPORT in utils/gridContracts.data.ts, the data choices are in
    # utils/clinicMonthlyGoalReport.ts, open findings in GAPS-ClinicMonthlyGoalReport.md.
    #
    # What a figure MEANS was established by measurement, not assumed: for the current month every
    # code's figure equals the clinic's View Metrics "<code> Completed" (all 15 codes equal), and a
    # program's Total is the sum of its codes. The server returns clinics in no stable order, so no
    # scenario asserts row order.
    #
    # Clinics and months are phrases resolved in utils/clinicMonthlyGoalReport.ts:
    #   "the clinic monthly goal clinic"        - holds completed codes in every program in
    #   "the clinic monthly goal month"           (Nurse-Clinic, Oct 2026 by default);
    #   "the second clinic monthly goal clinic" - a second, small clinic (healthcare by default);
    #   "the reference clinic"                  - REFERENCE_CLINIC_NAME, where createUniquePatient() puts
    #                                             the patients the end-to-end scenarios create.
    #
    # KNOWN FAILING BY DESIGN (app findings, see the GAPS file - do not relax them):
    #   - removing every clinic after generating sends a request the server refuses (HTTP 400);
    #   - the CSV title and file name end the month on the NEXT month's first day in any browser time
    #     zone east of UTC (the build formats the UTC month end in local time).
    #
    # The report's endpoint is slow (22-150s uncached, measured), so the page object waits up to 240s
    # for it and says so when it gives up.

    Background:
        Given that the admin is logged in and navigated to the Reports Page

    # ==========================================================================
    # Access, and the controls before a report exists
    # ==========================================================================

    @Smoke
    Scenario: Verify that the admin can open the Clinic Monthly Goal Report from the Reports dashboard
        When the admin opens the Clinic Monthly Goal Report
        Then the Clinic Monthly Goal Report page should be shown
        And the Clinic Monthly Goal Report should not be generated yet
        And the Clinic Monthly Goal Report search and Export CSV should be "hidden"

    @Smoke
    Scenario: Verify that the admin can open the Clinic Monthly Goal Report from its URL
        When the admin opens the Clinic Monthly Goal Report from its URL
        Then the Clinic Monthly Goal Report page should be shown
        And the Clinic Monthly Goal Report should not be generated yet

    @Smoke
    Scenario: Verify that the Select Month picker offers every month of the year
        When the admin opens the Clinic Monthly Goal Report
        Then the Clinic Monthly Goal Report Select Month picker should offer January to December with its hint

    @Smoke
    Scenario Outline: Verify that Generate Report is <state> with <selection> selected
        When the admin opens the Clinic Monthly Goal Report
        And the admin makes the Clinic Monthly Goal Report selection "<selection>"
        Then the Clinic Monthly Goal Report Generate Report button should be "<state>"

        Examples:
            | selection                                     | state    |
            | nothing                                       | disabled |
            | a clinic only                                 | disabled |
            | a month only                                  | disabled |
            | a clinic and a month                          | enabled  |
            | two clinics and a month                       | enabled  |
            | a clinic and a month, then the clinic removed | disabled |

    @Smoke
    Scenario: Verify that the Select Clinic search finds clinics by part of their name
        When the admin opens the Clinic Monthly Goal Report
        Then searching Select Clinic for part of "the clinic monthly goal clinic" should offer it and only clinics containing that part

    @Smoke
    Scenario: Verify that the Select Clinic search says No results for a clinic that does not exist
        When the admin opens the Clinic Monthly Goal Report
        Then searching Select Clinic for "zz-no-such-clinic-qq" should offer no clinic and say No results

    # ==========================================================================
    # The generated report
    # ==========================================================================

    @Smoke
    Scenario: Verify that the admin can generate the Clinic Monthly Goal Report for a clinic and a month
        When the admin generates the Clinic Monthly Goal Report for "the clinic monthly goal clinic" for "the clinic monthly goal month"
        Then the Clinic Monthly Goal Report request should cover "the clinic monthly goal month" for 1 clinic(s)
        And the Clinic Monthly Goal Report should show exactly what the server returned
        And the Clinic Monthly Goal Report should list exactly "the clinic monthly goal clinic"
        And the Clinic Monthly Goal Report search and Export CSV should be "shown"

    @Smoke
    Scenario: Verify that the Clinic Monthly Goal Report shows each program's Total and care codes under the program
        When the admin generates the Clinic Monthly Goal Report for "the clinic monthly goal clinic" for "the clinic monthly goal month"
        Then the Clinic Monthly Goal Report should show its columns grouped by program

    @Smoke
    Scenario: Verify that the Clinic Monthly Goal Report lists every selected clinic and no other
        When the admin generates the Clinic Monthly Goal Report for "the clinic monthly goal clinic, the second clinic monthly goal clinic" for "the clinic monthly goal month"
        Then the Clinic Monthly Goal Report request should cover "the clinic monthly goal month" for 2 clinic(s)
        And the Clinic Monthly Goal Report should list exactly "the clinic monthly goal clinic, the second clinic monthly goal clinic"

    # Business rules over figures that are not all zero (the step refuses an all-zero report, on which
    # every rule holds vacuously): Total = sum of the program's codes; an add-on (99458, 98981, 99439,
    # 99427) never outnumbers its base code nor a second instance the first; no code is completed by
    # more patients than the clinic has.
    @Smoke
    Scenario: Verify that the Clinic Monthly Goal Report figures follow the care-code rules
        When the admin generates the Clinic Monthly Goal Report for "the clinic monthly goal clinic, the second clinic monthly goal clinic" for "the clinic monthly goal month"
        Then the Clinic Monthly Goal Report figures should follow the care-code rules

    @Smoke
    Scenario: Verify that the Clinic Monthly Goal Report for the current month matches the clinic's View Metrics
        When the admin generates the Clinic Monthly Goal Report for "the clinic monthly goal clinic" for "the current month"
        And the admin opens View Metrics for "the clinic monthly goal clinic" on the Clinics Page
        Then the Clinic Monthly Goal Report should match the View Metrics completed counts of "the clinic monthly goal clinic"

    # Measured: the build lets any month be picked and the server answers a future month with zeros.
    # Nothing can have been completed in a month that has not started, so anything else is a defect.
    @Smoke
    Scenario: Verify that the Clinic Monthly Goal Report shows no completed codes for next month
        When the admin generates the Clinic Monthly Goal Report for "the clinic monthly goal clinic" for "next month"
        Then the Clinic Monthly Goal Report should show exactly what the server returned
        And every Clinic Monthly Goal Report figure of "the clinic monthly goal clinic" should be 0

    # ==========================================================================
    # Program column groups
    # ==========================================================================

    @Smoke
    Scenario Outline: Verify that the admin can collapse the <program> column group to its Total
        When the admin generates the Clinic Monthly Goal Report for "the clinic monthly goal clinic" for "the clinic monthly goal month"
        And the admin toggles the "<program>" column group of the Clinic Monthly Goal Report
        Then the "<program>" column group of the Clinic Monthly Goal Report should be "collapsed"

        Examples:
            | program |
            | RPM     |
            | RTM     |
            | CCM     |
            | PCM     |
            | BHI     |

    @Smoke
    Scenario: Verify that the admin can expand a collapsed column group again
        When the admin generates the Clinic Monthly Goal Report for "the clinic monthly goal clinic" for "the clinic monthly goal month"
        And the admin toggles the "RPM" column group of the Clinic Monthly Goal Report
        And the admin toggles the "RPM" column group of the Clinic Monthly Goal Report
        Then the "RPM" column group of the Clinic Monthly Goal Report should be "expanded"
        And the Clinic Monthly Goal Report should show its columns grouped by program

    # ==========================================================================
    # Search
    # ==========================================================================

    @Smoke
    Scenario: Verify that the Clinic Monthly Goal Report search offers Clinic ID and Clinic Name
        When the admin generates the Clinic Monthly Goal Report for "the clinic monthly goal clinic" for "the clinic monthly goal month"
        Then the Clinic Monthly Goal Report search should offer Clinic ID and Clinic Name, Clinic ID selected

    # Exact, interior fragment and padded Clinic ID; exact, partial, upper case, lower case and padded
    # Clinic Name - each must list the clinic and nothing that does not contain the term. The target is
    # the SMALL second clinic: every distinct term is a fresh, uncached request, and eight of them against
    # the busy clinic overran the 600s test budget (measured 2026-11-04).
    @Smoke
    Scenario: Verify that searching the Clinic Monthly Goal Report finds a clinic by every form of its ID and name
        When the admin generates the Clinic Monthly Goal Report for "the clinic monthly goal clinic, the second clinic monthly goal clinic" for "the clinic monthly goal month"
        Then searching the Clinic Monthly Goal Report should find "the second clinic monthly goal clinic" by every form of its ID and name

    # "%" and "_" must be literal: as SQL LIKE wildcards they would list every clinic.
    @Smoke
    Scenario: Verify that Clinic Monthly Goal Report searches matching nothing show the no-data state
        When the admin generates the Clinic Monthly Goal Report for "the clinic monthly goal clinic, the second clinic monthly goal clinic" for "the clinic monthly goal month"
        Then these Clinic Monthly Goal Report searches should find nothing:
            | field       | term                 |
            | Clinic ID   | 999999999            |
            | Clinic ID   | abc                  |
            | Clinic Name | zz-no-such-clinic-qq |
            | Clinic Name | %                    |
            | Clinic Name | _                    |

    # ==========================================================================
    # Select All and pagination
    # ==========================================================================

    @Smoke
    Scenario: Verify that the Clinic Monthly Goal Report offers the standard page sizes
        When the admin generates the Clinic Monthly Goal Report for "the clinic monthly goal clinic" for "the clinic monthly goal month"
        Then the Clinic Monthly Goal Report should offer the standard rows per page, 10 selected

    @Smoke
    Scenario: Verify that Select All reports every clinic the list offers
        When the admin selects every clinic and generates the Clinic Monthly Goal Report for "the clinic monthly goal month"
        Then the Clinic Monthly Goal Report should cover every clinic Select Clinic offered
        And the Clinic Monthly Goal Report should show exactly what the server returned

    @Smoke
    Scenario: Verify that the admin can page through the Clinic Monthly Goal Report
        When the admin selects every clinic and generates the Clinic Monthly Goal Report for "the clinic monthly goal month"
        And the admin moves to the next page of the Clinic Monthly Goal Report
        Then the Clinic Monthly Goal Report pages should hold distinct clinics, each page numbered from 1

    # 20, not 100: a 100-clinic page of every clinic did not answer within 240s (measured 2026-11-04) -
    # the endpoint computes each listed clinic, and the big ones cost minutes.
    @Smoke
    Scenario: Verify that the admin can show 20 rows per page of the Clinic Monthly Goal Report
        When the admin selects every clinic and generates the Clinic Monthly Goal Report for "the clinic monthly goal month"
        And the admin shows 20 rows per page of the Clinic Monthly Goal Report
        Then the Clinic Monthly Goal Report pages should hold distinct clinics, each page numbered from 1
        And the Clinic Monthly Goal Report should show exactly what the server returned

    # ==========================================================================
    # Export CSV
    # ==========================================================================

    @Smoke
    Scenario: Verify that the Clinic Monthly Goal CSV holds the report's clinics and figures
        When the admin generates the Clinic Monthly Goal Report for "the clinic monthly goal clinic, the second clinic monthly goal clinic" for "the clinic monthly goal month"
        And the admin exports the Clinic Monthly Goal Report as a CSV
        Then the Clinic Monthly Goal export should request the report on screen
        And the Clinic Monthly Goal CSV should have the report's layout
        And the Clinic Monthly Goal CSV should hold exactly the report's clinics and figures

    @Smoke
    Scenario: Verify that the Clinic Monthly Goal CSV exports only the clinics a search leaves
        When the admin generates the Clinic Monthly Goal Report for "the clinic monthly goal clinic, the second clinic monthly goal clinic" for "the clinic monthly goal month"
        And the admin searches the Clinic Monthly Goal Report by "Clinic Name" for "the second clinic monthly goal clinic"
        And the admin exports the Clinic Monthly Goal Report as a CSV
        Then the Clinic Monthly Goal export should request the report on screen
        And the Clinic Monthly Goal CSV should hold exactly the report's clinics and figures

    # KNOWN FAILING east of UTC (app finding): the build names the file after its UTC month bounds
    # formatted in the browser's time zone, so October reads "01 Oct 2026-01 Nov 2026".
    @Smoke
    Scenario: Verify that the Clinic Monthly Goal CSV is named for the report month
        When the admin generates the Clinic Monthly Goal Report for "the clinic monthly goal clinic" for "the clinic monthly goal month"
        And the admin exports the Clinic Monthly Goal Report as a CSV
        Then the Clinic Monthly Goal CSV should be named for "the clinic monthly goal month"

    # KNOWN FAILING east of UTC (app finding): same cause - the title ends on the next month's 1st.
    @Smoke
    Scenario: Verify that the Clinic Monthly Goal CSV title names the report month
        When the admin generates the Clinic Monthly Goal Report for "the clinic monthly goal clinic" for "the clinic monthly goal month"
        And the admin exports the Clinic Monthly Goal Report as a CSV
        Then the Clinic Monthly Goal CSV title should name "the clinic monthly goal month"

    # ==========================================================================
    # Changing the selection after generating
    # ==========================================================================

    # Measured: once Generate has been pressed the build re-runs the report by itself whenever the
    # clinics or the month change - no second press is needed.
    @Smoke
    Scenario: Verify that removing a clinic from a generated report refreshes it to the remaining clinic
        When the admin generates the Clinic Monthly Goal Report for "the clinic monthly goal clinic, the second clinic monthly goal clinic" for "the clinic monthly goal month"
        And the admin removes "the second clinic monthly goal clinic" from the generated Clinic Monthly Goal Report
        Then the Clinic Monthly Goal Report should list exactly "the clinic monthly goal clinic"

    @Smoke
    Scenario: Verify that picking another month on a generated report refreshes it for that month
        When the admin generates the Clinic Monthly Goal Report for "the clinic monthly goal clinic" for "the clinic monthly goal month"
        And the admin picks the month "next month" on the generated Clinic Monthly Goal Report
        Then the Clinic Monthly Goal Report request should cover "next month" for 1 clinic(s)
        And the Clinic Monthly Goal Report should show exactly what the server returned

    # KNOWN FAILING (app finding): the build sends clinicIds [] and the server answers 400
    # "clinicIds should not be empty"; the page is left with a "0 Reports" chip, search and Export CSV.
    @Smoke
    Scenario: Verify that removing every clinic from a generated report leaves it cleanly ungenerated
        When the admin generates the Clinic Monthly Goal Report for "the clinic monthly goal clinic" for "the clinic monthly goal month"
        And the admin removes every clinic from the generated Clinic Monthly Goal Report
        Then the Clinic Monthly Goal Report should be left cleanly with no clinic selected

    # ==========================================================================
    # Leaving the report
    # ==========================================================================

    @Smoke
    Scenario Outline: Verify that the generated Clinic Monthly Goal Report survives switching to <module>
        When the admin generates the Clinic Monthly Goal Report for "the clinic monthly goal clinic, the second clinic monthly goal clinic" for "the clinic monthly goal month"
        And the admin switches to "<href>" in the side navigation and back to the Clinic Monthly Goal Report
        Then the generated Clinic Monthly Goal Report should still be shown

        Examples:
            | module   | href      |
            | Clinics  | /clinics  |
            | Patients | /patients |

    @Smoke
    Scenario: Verify that the Reports breadcrumb returns from the Clinic Monthly Goal Report to the Reports dashboard
        When the admin generates the Clinic Monthly Goal Report for "the clinic monthly goal clinic" for "the clinic monthly goal month"
        And the admin follows the "Reports" breadcrumb of the Clinic Monthly Goal Report
        Then the Reports dashboard should be shown

    # ==========================================================================
    # End to end: activity in the app reaches the report
    # ==========================================================================

    # Counts on a shared clinic only grow during a month and sibling scenarios add to them in
    # parallel, so each figure is asserted as "at least one more than before", never an exact number.
    @Smoke
    Scenario: Verify that a care code the nurse completes is counted in the current month's Clinic Monthly Goal Report
        When the admin notes the Clinic Monthly Goal Report figures of "the reference clinic" for "the current month"
        And the admin adds a patient with "BHI"
        Given the Nurse is logged in and navigated to the Monitoring Page
        When the nurse monitors each enrolled program's care codes
        And the admin generates the Clinic Monthly Goal Report for "the reference clinic" for "the current month"
        Then the Clinic Monthly Goal Report should count at least 1 more "99484" for "the reference clinic" than noted
        And the Clinic Monthly Goal Report should count at least 1 more "BHI" Total for "the reference clinic" than noted

    @Smoke
    Scenario: Verify that a newly added patient is counted in the clinic's Unique Patients
        When the admin notes the Clinic Monthly Goal Report figures of "the reference clinic" for "the current month"
        And the admin adds a patient with "BHI"
        And the admin generates the Clinic Monthly Goal Report for "the reference clinic" for "the current month"
        Then the Clinic Monthly Goal Report should count at least 1 more Unique Patients for "the reference clinic" than noted

    @Smoke
    Scenario: Verify that a newly created clinic is reported with no patients and no completed codes
        When the admin creates a new clinic for the Clinic Monthly Goal Report
        And the admin generates the Clinic Monthly Goal Report for "the new clinic" for "the current month"
        Then the Clinic Monthly Goal Report should list exactly "the new clinic"
        And every Clinic Monthly Goal Report figure of "the new clinic" should be 0, with 0 unique patients
