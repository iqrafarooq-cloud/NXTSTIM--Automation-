Feature: Patient Data Report

    # Covers /reports/patient-data-report end to end: the search (by Username and by Patient ID),
    # the results grid, Filters, Sort By, pagination, and the per-patient "Download Report" dialog
    # through to the PDF it produces. Every option set and every piece of copy asserted here was
    # measured live (2026-10-09, re-measured 2026-10-21) and lives in utils/gridContracts.data.ts
    # (PATIENT_DATA_REPORT), so the app cannot pass a check by agreeing with itself.
    #
    # STRUCTURE (2026-10-21, at the owner's request): behaviours that share a setup are covered by ONE
    # scenario, so the suite stays small without losing any check. Two techniques do it:
    #   - a scenario walks a journey, with intermediate checks written as "And ..." lines between
    #     its actions (each check still names exactly what it compared, so a failure is specific);
    #   - an input set (search terms, search variants) runs in ONE step that banks every misbehaving
    #     input and fails once at the end listing ALL of them, so one bad input hides nothing.
    # Known-failing checks are kept OUT of otherwise-green journeys (their own scenario, or the last
    # line of a Then block), so a red scenario always means a finding and never hides working ones.
    #
    # Moved here from Reports.feature, and corrected on the way:
    #   - the old download scenario clicked the row's Download icon, waited for a file, logged
    #     "BLOCKED (confirmed live defect)" when none came and PASSED. The icon opens a Download
    #     Report dialog (date range, Report Category, Form Submission) and a real PDF follows.
    #   - the pre-search empty-state copy changed from "Nothing here yet. Search to generate
    #     results" to "Nothing here yet. Select the above options to generate report."
    #
    # Test data: only three scenarios create a patient (the ones that need known row and PDF values).
    # Grid-wide checks search existing data and create nothing - Patient IDs are a contains match, so
    # "4" returns thousands of patients.
    #
    # EXPECTED TO FAIL until the app is fixed - each asserts the correct behaviour, by decision, and
    # goes green by itself once fixed. Do NOT relax them:
    #   - "%" and "_" list EVERY patient: the term reaches the database as an unescaped LIKE wildcard.
    #   - a whitespace-only term lists every patient (5,019) instead of acting as an empty search.
    #   - a Username search is trimmed but a Patient ID search is not: " 4 " finds nothing, "4" 1,928.
    #   Fixed in the build by 2026-10-21 (kept as a passing check): a future range was misreported as
    #   "Start Date must be less than End Date".
    #
    # OWNER'S RULINGS 2026-10-21 (they replace earlier expectations):
    #   - S.No is numbered PER PAGE - every page starts again at 1.
    #   - neither date may be in the future (inline "Start/End Date cannot be in the future"), and End
    #     must be after Start ("End Date must be greater than Start Date"). The calendar may offer
    #     future days; the inline error is the guard. Start = End shows no error and is NOT asserted
    #     either way until confirmed.
    #   - Report Category offers nothing when the patient has no program, or none in the range.
    #   - 2026-10-22: Start moved past End is refused with "Start Date must be less than End Date",
    #     and that is correct. The error sits on Start and only a change to Start clears it: fixing the
    #     range through End leaves the error (and the empty Report Category) in place. Scenarios fix
    #     the field in error, and move a range later End-first so it never passes through Start > End.
    #   Observed, not asserted: each keystroke fires a request with a half-typed year (endDate=0202-01-31).
    #   Pending a product decision:
    #   - the Programs filter matches PAST programs too: "RPM" returned 10049, 10404, 10420 and 10534,
    #     whose RPM (programId 10001) was deactivated - their Programs cell shows BHI/CCM/RTM/none.
    #     Asserted as "every row carries the program" until told otherwise.
    #
    # PDF checks read the file with pdfjs-dist 3.11 (utils/pdfText.ts). pdf-parse's bundled pdf.js 1.10
    # rejected ~8 in 10 of these valid PDFs with "Invalid PDF structure" - a tooling defect, now gone.
    #
    # Corrected 2026-10-21: "a lone apostrophe shows no results" was data-dependent - staging now
    # holds usernames containing one ("new nAme'"), which "'" correctly finds. The apostrophe term
    # now sits inside a name nobody has, which still proves the quote cannot break the query.
    #
    # Observed, deliberately NOT asserted:
    #   - every row renders an Expand (detail panel) toggle and every one measured (100 rows) was
    #     disabled, so whether it should ever enable is unknown;
    #   - the Download Report dialog's close X has no accessible name (no aria-label), unlike its
    #     other icon buttons - an accessibility gap for screen-reader users;
    #   - the search POST answers with far more than the grid shows (gender, height, weight,
    #     insurance, timezone per patient) - over-fetching of patient data;
    #   - the request carries a painProgram filter the panel offers no control for.
    #
    # The nurse's view of this report is covered in PatientDataReport_Nurse.feature, and custom-role
    # View/Download gating by the RBAC sweep (utils/permissionToggleChecks.ts, Reports category).

    Background:
        Given that the admin is logged in and navigated to the Reports Page

    # ==========================================================================
    # Opening and navigating
    # ==========================================================================

    # Card entry, initial state, the search-field choices, reload, breadcrumb and direct URL.
    @Smoke
    Scenario: Verify that the admin can open and navigate the Patient Data Report, which starts empty with Filters and Sort By disabled
        When the admin opens the "Patient Data Report"
        And the Patient Data Report page should be shown
        And the "Patient Data Report" should show its pre-search empty state
        And the Patient Data Report Filters and Sort By controls should be disabled
        And the Patient Data Report search-field selector should offer exactly the measured fields
        And the admin reloads the Patient Data Report
        And the Patient Data Report page should be shown
        And the admin follows the "Reports" breadcrumb
        And the Reports landing page should be shown
        And the admin opens the Patient Data Report by its URL
        Then the Patient Data Report page should be shown

    # ==========================================================================
    # Search
    # ==========================================================================

    # Every way back to an empty search: emptying the box, its X button, and switching the field
    # (which also retitles the box). A search in between proves Filters and Sort By enable.
    @Smoke
    Scenario: Verify that a Patient Data Report search enables Filters and Sort By, and every way of resetting it returns to the empty state
        When the admin opens the "Patient Data Report"
        And the admin searches the Patient Data Report by "Patient ID" for "4"
        And the Patient Data Report Filters and Sort By controls should be enabled
        And the admin clears the Patient Data Report search
        And the "Patient Data Report" should show its pre-search empty state
        And the Patient Data Report Filters and Sort By controls should be disabled
        And the admin searches the Patient Data Report by "Patient ID" for "4"
        And the admin clears the Patient Data Report search with its X button
        And the Patient Data Report search box should be empty
        And the "Patient Data Report" should show its pre-search empty state
        And the admin searches the Patient Data Report by "Patient ID" for "4"
        And the admin sets the Patient Data Report search field to "Username"
        And the Patient Data Report search box should read "Search for Username"
        And the Patient Data Report search box should be empty
        And the "Patient Data Report" should show its pre-search empty state
        And the admin searches the Patient Data Report by "Username" for "a"
        And the admin sets the Patient Data Report search field to "Patient ID"
        Then the Patient Data Report search box should read "Search for Patient ID"
        And the Patient Data Report search box should be empty
        And the "Patient Data Report" should show its pre-search empty state
        And the Patient Data Report Filters and Sort By controls should be disabled

    @Smoke
    Scenario: Verify that the Patient Data Report search suggests only matching usernames and picking one searches for it
        When the admin opens the "Patient Data Report"
        And the admin types "iqra" into the Patient Data Report "Username" search
        And every Patient Data Report suggestion should contain "iqra"
        And the admin picks the first Patient Data Report suggestion
        Then the Patient Data Report should list only patients with the picked username

    # One new patient, found every way the search supports; its row is checked column by column,
    # and a program it lacks filters it out. The padded Patient ID variant is an app finding, so
    # the variant check is the LAST line.
    @Smoke
    Scenario: Verify that the admin can find a new patient by every search variant and its row shows the patient's details
        When the admin adds a patient with "RPM, BHI"
        And the admin searches the Patient Data Report for that patient by "Username"
        And the Patient Data Report should list only that patient
        And the Patient Data Report should show the measured columns
        And the Patient Data Report row should match the patient's Username, Patient ID, DOB, clinic and programs
        And the Patient Data Report count should read in the "<n> Reports" format
        And the admin searches the Patient Data Report for that patient by every search variant
        And the admin filters the Patient Data Report by the "CCM" programs
        Then the Patient Data Report should show no results
        And every search variant should have found that patient

    # Terms that must find nothing and stay inert - including script and SQL probes.
    @Smoke
    Scenario: Verify that Patient Data Report searches for invalid, special-character and injection terms show no results
        When the admin opens the "Patient Data Report"
        And the admin runs these Patient Data Report searches:
            | field      | term                          | expected   |
            | Username   | Zzqx Nobody-qqzzxxwwvvuu      | no results |
            | Username   | Zz'qx O'Nobody                | no results |
            | Username   | ' OR 1=1--                    | no results |
            | Username   | <script>alert(1)</script>     | no results |
            | Username   | \\                            | no results |
            | Username   | 😀                            | no results |
            | Patient ID | abc                           | no results |
            | Patient ID | -1                            | no results |
            | Patient ID | 4.5                           | no results |
            | Patient ID | 999999999                     | no results |
            | Patient ID | 99999999999999999999          | no results |
        Then every one of those Patient Data Report searches should have behaved as expected

    # EXPECTED TO FAIL (app findings, see header): wildcards and a blank term list every patient.
    @Smoke
    Scenario: Verify that wildcard characters and a whitespace-only term do not list every patient
        When the admin opens the "Patient Data Report"
        And the admin runs these Patient Data Report searches:
            | field    | term     | expected   |
            | Username | %        | no results |
            | Username | _        | no results |
            | Username | <spaces> | no search  |
        Then every one of those Patient Data Report searches should have behaved as expected

    # ==========================================================================
    # Filters
    # ==========================================================================

    @Smoke
    Scenario: Verify that the Patient Data Report Filters panel offers the measured tabs and programs, and its clinic search narrows or reports no match
        When the admin opens the "Patient Data Report"
        And the admin searches the Patient Data Report by "Patient ID" for "4"
        And the admin opens the Patient Data Report Filters panel
        And the Patient Data Report Filters panel should offer the measured tabs and programs
        And the admin searches the Clinic Name filter for "the reference clinic"
        And the Clinic Name filter should offer only matching clinics, including "the reference clinic"
        And the admin searches the Clinic Name filter for "Zzqx No Such Clinic"
        Then the Clinic Name filter should say no clinic matches

    # Clinic filter alone, then combined with a program (filters AND across tabs), then Clear All.
    @Smoke
    Scenario: Verify that the admin can filter by clinic, combine it with a program filter, and Clear All removes both
        When the admin opens the "Patient Data Report"
        And the admin searches the Patient Data Report by "Patient ID" for "4"
        And the admin filters the Patient Data Report by the clinic "the reference clinic"
        And every Patient Data Report row should belong to "the reference clinic"
        And the Patient Data Report filter badge should read "1"
        And the admin filters the Patient Data Report by the "BHI" programs
        And every Patient Data Report row should belong to "the reference clinic"
        And the Patient Data Report filter badge should read "2"
        And the admin clears all Patient Data Report filters
        Then the Patient Data Report should show no active filter
        And the Patient Data Report count should be back to at least the unfiltered count

    # Programs is a UNION filter (CLAUDE.md), so the two-program row asserts "carries RPM OR CCM".
    # The filter must also survive a change of sort order.
    # FAILING PENDING A PRODUCT DECISION (see header): past programs match too - hence that check is
    # the LAST line, after everything that does work.
    @Smoke
    Scenario Outline: Verify that the admin can filter the Patient Data Report by the "<programs>" programs and keep it through a sort
        When the admin opens the "Patient Data Report"
        And the admin searches the Patient Data Report by "Patient ID" for "4"
        And the admin filters the Patient Data Report by the "<programs>" programs
        And the admin sorts the Patient Data Report by "Patient ID: Desc"
        Then the Patient Data Report rows should be ordered by "Patient ID: Desc"
        And the Patient Data Report filter badge should read "<badge>"
        And the Patient Data Report count should not exceed the unfiltered count
        And every Patient Data Report row should carry one of the "<programs>" programs

        Examples:
            | programs | badge |
            | BHI      | 1     |
            | RPM, CCM | 2     |

    # ==========================================================================
    # Sort and pagination
    # ==========================================================================

    @Smoke
    Scenario: Verify that the Patient Data Report offers the measured sort orders and sorts by each of them
        When the admin opens the "Patient Data Report"
        And the admin searches the Patient Data Report by "Patient ID" for "4"
        And the Patient Data Report Sort By should offer exactly the measured orders
        And the admin sorts the Patient Data Report by "Patient ID: Desc"
        And the Patient Data Report rows should be ordered by "Patient ID: Desc"
        And the admin sorts the Patient Data Report by "Clinic Name: A-Z"
        And the Patient Data Report rows should be ordered by "Clinic Name: A-Z"
        And the admin sorts the Patient Data Report by "Clinic Name: Z-A"
        And the Patient Data Report rows should be ordered by "Clinic Name: Z-A"
        And the admin sorts the Patient Data Report by "Patient ID: Asc"
        Then the Patient Data Report rows should be ordered by "Patient ID: Asc"

    @Smoke
    Scenario: Verify that the Patient Data Report offers the standard page sizes, shows that many rows, and starts on page 1
        When the admin opens the "Patient Data Report"
        And the admin searches the Patient Data Report by "Patient ID" for "4"
        And the Patient Data Report rows-per-page control should offer exactly the measured sizes
        And the admin sets the Patient Data Report to 50 rows per page
        And the first Patient Data Report page should hold 50 rows
        And the admin sets the Patient Data Report to 20 rows per page
        And the first Patient Data Report page should hold 20 rows
        And the admin sets the Patient Data Report to 10 rows per page
        Then the first Patient Data Report page should hold 10 rows
        And the Patient Data Report Previous page control should be disabled and Next enabled

    # Numbering is PER PAGE (owner's ruling 2026-10-21): page 2 starts again at S.No 1.
    # "iqra" matches 13 patients, so page 2 at 10 per page is also the LAST page; suite-created
    # patients cannot join it (their UUID-derived names use only the letters a-p).
    @Smoke
    Scenario: Verify that the next Patient Data Report page lists new patients, numbered from 1, up to the last page
        When the admin opens the "Patient Data Report"
        And the admin searches the Patient Data Report by "Username" for "iqra"
        And the admin sets the Patient Data Report to 10 rows per page
        And the admin moves to the next Patient Data Report page
        Then the Patient Data Report page should continue from the previous page
        And this Patient Data Report page should be the last one, holding the remaining numbered rows with Next disabled

    # ==========================================================================
    # Download Report dialog and the PDF
    # ==========================================================================

    # Every date rule, on an existing patient (creates nothing). Owner's ruling 2026-10-21: neither
    # date may be in the future and End must be after Start; a future day CAN be picked from the
    # calendar, and the dialog answers with the inline error - typed or picked, the result is the same.
    @Smoke
    Scenario: Verify that the Download Report dialog refuses a future Start or End Date and an End Date before the Start Date, typed or picked
        When the admin opens the "Patient Data Report"
        And the admin searches the Patient Data Report by "Patient ID" for "4"
        And the admin opens the Download Report dialog for the first listed patient
        And the admin enters a Download Report Start Date 5 days from today
        And the Download Report dialog should show the error "Start Date cannot be in the future"
        And the Download Report dialog's Download button should be disabled
        And the admin enters a Download Report range from -5 to 5 days from today
        And the Download Report dialog should show the error "End Date cannot be in the future"
        And the Download Report dialog should not show the error "Start Date cannot be in the future"
        And the admin enters a Download Report range from 5 to 10 days from today
        And the Download Report dialog should show the error "Start Date cannot be in the future"
        And the Download Report dialog should show the error "End Date cannot be in the future"
        And the Download Report dialog should not show the error "Start Date must be less than End Date"
        And the admin enters a Download Report range from -3 to -5 days from today
        And the Download Report dialog should show the error "End Date must be greater than Start Date"
        And the Download Report dialog's Download button should be disabled
        And the admin cancels the Download Report dialog
        And the admin opens the Download Report dialog for the first listed patient
        And the admin picks a future day from the "Start Date" calendar
        And the Download Report dialog should show the error "Start Date cannot be in the future"
        And the admin enters a Download Report Start Date -5 days from today
        And the admin picks a future day from the "End Date" calendar
        Then the Download Report dialog should show the error "End Date cannot be in the future"
        And the Download Report dialog should not show the error "Start Date cannot be in the future"
        And the Download Report dialog's Download button should be disabled

    # Required fields, Download gating, X and Cancel (both download nothing, and a reopened dialog
    # starts empty), ending in a real PDF with Form Submission "No" - on one new RPM patient.
    @Smoke
    Scenario: Verify that the Download Report dialog requires every field, closes without downloading, and produces the patient's PDF
        When the admin adds a patient with "RPM"
        And the admin searches the Patient Data Report for that patient by "Username"
        And the admin opens the Download Report dialog for that patient
        And the Download Report dialog should show its title, four required fields, Cancel and a disabled Download
        And the Form Submission dropdown should offer exactly "Yes, No"
        And the admin opens and closes "Report Category" without choosing
        And the admin opens and closes "Form Submission" without choosing
        And the Download Report dialog should show the error "Please fill Start Date and End Date first"
        And the Download Report dialog should show the error "This field is required"
        And the Download Report dialog's Download button should be disabled
        And the admin enters a Download Report range from 30 days ago to today
        And the admin opens and closes "Report Category" without choosing
        And the Download Report dialog should show the error "Report Category is required"
        And the admin selects the Report Category "RPM"
        And the Download Report dialog's Download button should be disabled
        And the admin closes the Download Report dialog with its X button
        And the Download Report dialog should be closed with nothing downloaded
        And the admin opens the Download Report dialog for that patient
        And the Download Report dialog should show its title, four required fields, Cancel and a disabled Download
        And the admin enters a Download Report range from 30 days ago to today
        And the admin selects the Report Category "RPM"
        And the admin selects the Form Submission "Yes"
        And the admin cancels the Download Report dialog
        And the Download Report dialog should be closed with nothing downloaded
        And the admin opens the Download Report dialog for that patient
        And the admin enters a Download Report range from 30 days ago to today
        And the admin selects the Report Category "RPM"
        And the admin selects the Form Submission "No"
        And the admin downloads the Patient Data Report PDF
        Then the downloaded PDF should be the "RPM" Patient Clinical Report for that patient and range

    # The PDF is checked end to end: a real PDF file (signature, pages) named for the patient and
    # range, the title and Dates of Service, every section heading, the patient's identity, contact and
    # clinic, and the chosen program's care plan (type, Active status, activation date, supervising
    # provider, both diagnoses) - here for the SECOND program of a two-program patient.
    @Smoke
    Scenario: Verify that Report Category lists a multi-program patient's programs and the generated PDF covers the chosen one
        When the admin adds a patient with "RPM, BHI"
        And the admin searches the Patient Data Report for that patient by "Username"
        And the admin opens the Download Report dialog for that patient
        And the admin enters a Download Report range from 30 days ago to today
        And the Report Category dropdown should offer exactly "RPM, BHI"
        And the admin selects the Report Category "BHI"
        And the admin selects the Form Submission "Yes"
        And the admin downloads the Patient Data Report PDF
        Then the downloaded PDF should be the "BHI" Patient Clinical Report for that patient and range

    # Owner's ruling 2026-10-21: with no program for the patient, or none in the chosen range,
    # Report Category offers nothing.
    @Smoke
    Scenario: Verify that Report Category offers nothing for a range with no program or for a patient with no program
        When the admin opens the "Patient Data Report"
        And the admin searches the Patient Data Report by "Username" for "a"
        And the admin opens the Download Report dialog for the first listed patient
        And the admin enters a Download Report range from "01/01/2020" to "01/31/2020"
        And the Report Category dropdown should offer nothing
        And the admin cancels the Download Report dialog
        And the admin opens the Download Report dialog for a listed patient with no program
        And the admin enters a Download Report range from 30 days ago to today
        Then the Report Category dropdown should offer nothing

    # Follows the dialog's date validation (owner's direction 2026-10-22): moving Start past End is
    # refused with "Start Date must be less than End Date", which is CORRECT. The error belongs to
    # Start, so it is cleared by fixing Start; the range is then moved later End-first, so it never
    # passes through Start > End again, and Report Category must refresh for the new range.
    @Smoke
    Scenario: Verify that Report Category refreshes when the date range is changed on an open dialog
        When the admin opens the "Patient Data Report"
        And the admin searches the Patient Data Report by "Patient ID" for "4"
        And the admin opens the Download Report dialog for the first listed patient
        And the admin enters a Download Report range from "01/01/2020" to "01/31/2020"
        And the Report Category dropdown should offer nothing
        And the admin enters a Download Report Start Date -30 days from today
        And the Download Report dialog should show the error "Start Date must be less than End Date"
        And the Download Report dialog's Download button should be disabled
        And the admin enters a Download Report Start Date of "01/01/2020"
        And the Download Report dialog should not show the error "Start Date must be less than End Date"
        And the admin enters a Download Report End Date 0 days from today
        And the admin enters a Download Report Start Date -30 days from today
        Then the Download Report dialog should not show the error "Start Date must be less than End Date"
        And the Download Report dialog should not show the error "End Date must be greater than Start Date"
        And the Report Category dropdown should offer every program in that patient's row
