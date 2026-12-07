# Ported from testData/Testiny-export-Testcases-NXTSTIM-...csv, "Admin >
# Monitoring > Export CSV" (testcase_id 5498-5507) and "Admin > Monitoring >
# Pagination" (testcase_id 5508-5515) folders — both about the Monitoring
# LIST/grid page's own footer controls, mirroring the shape of
# Patient_ExportCSV.feature/Patient_Pagination.feature for the Patients grid.
#
# Written from the ADMIN perspective (grid/UI verification, not the actual
# monitoring workflow).
#
# Deliberately NOT ported (agreed scope cuts):
#   - testcase 5506, "special characters (accents) are correctly handled in
#     the CSV" — cannot be guaranteed against a shared live app without
#     seeding a patient with an accented name ourselves, and this port did
#     not add a createUniquePatient() override for that; flagged for a later
#     pass rather than asserted against incidental data (CLAUDE.md: "Don't
#     assert leftover data").
#   - testcase 5507, "users can export the patient list in CSV format" —
#     verbatim duplicate of 5499/5500 (successful export + correct format),
#     already covered below.
#   - testcase 5514, "'All' does not cause performance issues... observe
#     loading time" — a performance assertion; this suite has no
#     performance-testing harness anywhere else to build it on.
#   - testcase 5510, "pagination updates correctly... note the number of
#     total pages" — no page-count control has been confirmed live anywhere
#     in this app's grids (PatientPage's own best-guess pagination helpers
#     don't expose one either); folded into the rows-per-page Outlines below,
#     which assert the OBSERVABLE effect (row count on screen) instead.
#
# NOTE: best-guess section throughout — mirrors PatientPage's own best-guess
# pagination/export helpers (the shared MUI DataGrid footer widget used
# across this app's list screens), not yet confirmed live specifically
# against the Monitoring grid.
#
# Package P3 (pagination on every table) — the rows-per-page contract below is now a real,
# EXACT assertion (utils/gridContracts.data.ts, GRID_CONTRACTS.monitoring, confirmed live
# 2026-09-05: exactly ["10","20","50","100"], loading at "10" — matching the "no All option" note
# above) rather than left as a comment, and the file gains a "forward and back restores the same
# records" Shape B scenario at the end.
Feature: Monitoring Grid Export CSV and Pagination

    Background:
        Given the Admin is logged in and navigated to the Monitoring Page

    @Smoke
    Scenario: Verify that the Export CSV button is visible and enabled on the monitoring page
        Then the Export CSV button should be visible and enabled

    @Smoke
    Scenario: Verify that exporting the monitoring table downloads a correctly formatted CSV matching the grid
        When the admin exports the monitoring table to CSV
        Then the downloaded file should have a ".csv" extension
        And the CSV column headers should match the monitoring table's visible columns
        And every exported record should match a row visible in the monitoring table

    @Smoke
    Scenario: Verify that exporting the monitoring table after a filter is applied only includes matching rows
        When the admin filters the monitoring table by "Programs" "RPM"
        And the admin exports the monitoring table to CSV
        Then every exported record's Programs column should include "RPM"

    @Smoke
    Scenario: Verify that exporting an unmatched search still downloads a header-only CSV
        When the admin searches the monitoring table for "zzz-no-match-99"
        And the admin exports the monitoring table to CSV
        Then the CSV column headers should match the monitoring table's visible columns
        And the CSV should contain no data rows

    @Smoke
    Scenario: Verify that exporting the monitoring table includes the full dataset, not just the current page
        When the admin sets the monitoring table rows per page to "10"
        And the admin exports the monitoring table to CSV
        Then the exported record count should be at least the number of rows visible on the current page

    # One behaviour per scenario. The former single Outline set the page size, then paged forward,
    # then paged back, asserting the row cap after each - three action->assertion cycles. Nothing
    # was lost by dropping the intermediate assertions: setRowsPerPage(), goToNextPage() and
    # goToPreviousPage() each already wait for the grid to settle before returning, so the
    # navigation steps still start from a landed grid.
    @Smoke
    Scenario Outline: Verify that the admin can set the monitoring table's rows per page to "<rowCount>"
        When the admin sets the monitoring table rows per page to "<rowCount>"
        Then the monitoring table should display at most "<rowCount>" rows

        Examples:
            | rowCount |
            | 20       |
            | 50       |

    @Smoke
    Scenario Outline: Verify that the next monitoring table page still honours a rows-per-page of "<rowCount>"
        When the admin sets the monitoring table rows per page to "<rowCount>"
        And the admin goes to the next monitoring table page
        Then the monitoring table should still display at most "<rowCount>" rows

        Examples:
            | rowCount |
            | 20       |
            | 50       |

    @Smoke
    Scenario Outline: Verify that returning to the previous monitoring table page still honours a rows-per-page of "<rowCount>"
        When the admin sets the monitoring table rows per page to "<rowCount>"
        And the admin goes to the next monitoring table page
        And the admin goes to the previous monitoring table page
        Then the monitoring table should still display at most "<rowCount>" rows

        Examples:
            | rowCount |
            | 20       |
            | 50       |

    # CONFIRMED live: this grid's rows-per-page dropdown offers only 10/20/50/100 —
    # there is no "All"/"show everything" option, so the original testcase's premise
    # ("select All, pagination disables") does not hold here. Even the largest option
    # (100) does not disable pagination while the shared live Monitoring grid holds
    # more than 100 patients (~680 at time of writing), so this asserts the real,
    # provable capability instead: the largest offered option is accepted and reflected.
    @Smoke
    Scenario: Verify that selecting the largest available rows-per-page option is applied
        When the admin sets the monitoring table rows per page to the largest available option
        Then the monitoring table rows per page should read that largest available option

    @Smoke
    Scenario: Verify that the selected rows-per-page setting persists after refreshing the page
        When the admin sets the monitoring table rows per page to "20"
        And the admin refreshes the page
        Then the monitoring table rows per page should still read "20"

    @Smoke
    Scenario: Verify that the monitoring grid rows-per-page options are exactly 10, 20, 50 and 100
        Then the monitoring grid rows-per-page options should be exactly "10, 20, 50, 100"

    # Package P3, Shape B. The monitoring grid holds ~680+ patients (per this file's own note
    # above) and this suite creates patients constantly under fullyParallel, so a sibling scenario
    # inserting a patient between the two reads can legitimately push the tail of page 1 onto page
    # 2 — the comparison tolerates that (see utils/pageRecordKeys.ts) rather than requiring exact
    # equality.
    @Smoke
    Scenario: Verify that moving forward and back through the monitoring grid pages restores the same records
        Given the admin has noted the record keys on page 1 of the monitoring grid
        When the admin goes to the next monitoring table page
        And the admin notes the record keys on page 2 of the monitoring grid
        And the admin goes to the previous monitoring table page
        Then page 1's monitoring grid record keys should be shown again
        And page 2's monitoring grid record keys should have differed from page 1's
