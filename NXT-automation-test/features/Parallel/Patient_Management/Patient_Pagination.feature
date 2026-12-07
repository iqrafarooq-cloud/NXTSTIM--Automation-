# Ported from testData/Testiny-export-Testcases-NXTSTIM-...csv, "Admin >
# Accounts > Patient > Pagination" folder (testcase_id 5326-5334). Mirrors
# the shape of features/Clinic/Clinic_ListAndProfile_Extras.feature's
# pagination scenarios, applied to the Patients grid.
#
# CORRECTION (probe, 2026-08-19): the source sheet's "selecting All" scenario does not describe a
# real option on this grid — the "Rows per page" control offers exactly "10"/"20"/"50"/"100", with
# no "All" value at all (confirmed live: opening its dropdown lists only those four). This mirrors
# ClinicPage's own already-confirmed rows-per-page control, whose showAllRows() helper likewise
# maxes out at "100", never "All" — the same shared MUI widget across this app's grids. Dropped
# rather than encoded as a scenario that can only fail against a correct app.
#
# Package P3 (pagination on every table) — the rows-per-page assertion below is now EXACT, not
# "should include", checked against utils/gridContracts.data.ts (GRID_CONTRACTS.patients), confirmed
# live 2026-09-05: exactly ["10","20","50","100"], loading at "10" — matching the 2026-08-19 probe
# above. Source case 5328 predicts "40" and "All" as additional options — this app does not offer
# either.
Feature: Patient Pagination

    Background:
        Given the Admin is logged in and navigated to the Patients Page

    @Smoke
    Scenario: Verify that the patients list pagination offers the expected rows-per-page options
        Then the patients rows-per-page options should be exactly "10, 20, 50, 100"
        And the default patients rows-per-page value should be "10"

    @Smoke
    Scenario: Verify that changing rows-per-page updates the displayed patient rows
        When the admin sets patients rows-per-page to "20"
        Then the number of visible patient rows should not exceed 20

    @Smoke
    Scenario: Verify that admin can navigate between patient pages using Next and Previous controls
        Given the admin sets patients rows-per-page to "10"
        When the admin goes to the next patients page
        Then the admin should be able to go back to the previous patients page

    @Smoke
    Scenario: Verify that the selected patients rows-per-page persists after refreshing the page
        Given the admin sets patients rows-per-page to "20"
        When the admin refreshes the Patients page
        Then the patients rows-per-page value should be "20"

    # Package P3, Shape B. The patients grid is sorted newest-first by default and this suite
    # creates patients constantly under fullyParallel, so a sibling scenario inserting a patient
    # between the two reads can legitimately push the tail of page 1 onto page 2 — the comparison
    # tolerates that (see utils/pageRecordKeys.ts) rather than requiring exact equality.
    @Smoke
    Scenario: Verify that moving forward and back through the patients list pages restores the same records
        Given the admin has noted the record keys on page 1 of the patients list
        When the admin goes to the next patients page
        And the admin notes the record keys on page 2 of the patients list
        And the admin goes back to the previous patients page
        Then page 1's patients record keys should be shown again
        And page 2's patients record keys should have differed from page 1's
