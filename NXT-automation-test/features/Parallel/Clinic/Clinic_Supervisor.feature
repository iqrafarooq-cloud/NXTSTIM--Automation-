# Package P3 (pagination on every table) — the rows-per-page assertion below is now EXACT, not
# "should include", checked against utils/gridContracts.data.ts (GRID_CONTRACTS.clinicSupervisor),
# confirmed live 2026-09-05: exactly ["10","20","50","100"], loading at "10". Source case 5328
# predicts "40" and "All" as additional options — this app does not offer either. The reference
# clinic's Supervisor listing holds exactly 3 rows (measured the same day), so it fits on one page
# — see the "Next page control is disabled" scenario at the end of this file (Shape C).
#
# Package P4 (every sorting option, both directions) — the Sort By label-set assertion below is
# now EXACT (not "offers options mentioning X and Y"), checked against utils/gridContracts.data.ts
# (GRID_CONTRACTS.clinicSupervisor.sortOptions), confirmed live 2026-09-05. The new Outline at the
# end of this file actually applies each option and verifies the underlying "id"/"created_at"
# column is ordered, harvested across the first two pages (CLAUDE.md's standing sort/filter
# sampling rule) — but the reference clinic's Supervisor listing holds only 3 rows, which can prove
# an order exists but cannot strongly demonstrate one; verifyDetailListingSortedBy()'s [Verify]
# line states the row count for exactly this reason.
Feature: Clinic Supervisor Listing

    Background:
        Given that the admin is logged in and navigated to the Clinics Page

    @Smoke
    Scenario: Verify that the Supervisor tab shows its total count and expected columns
        When the admin opens the details of the reference clinic
        And the admin opens the "Supervisor" detail tab
        Then the "Supervisor" listing should show a "Supervisors" count
        And the "Supervisor" listing should show columns "ID, First Name, Last Name, Email, Phone No., Associated Clinic, Onboarding Date"

    @Smoke
    Scenario: Verify that admin can search the Supervisor listing by ID
        When the admin opens the details of the reference clinic
        And the admin opens the "Supervisor" detail tab
        And the admin searches the detail listing by a reference row ID
        Then only that reference row should be listed

    @Smoke
    Scenario: Verify that the Supervisor listing offers Sort By ID and Onboarding Date
        When the admin opens the details of the reference clinic
        And the admin opens the "Supervisor" detail tab
        Then the "Supervisor" listing Sort By menu should offer exactly "ID: Asc, ID: Desc, Onboarding Date: Oldest to Newest, Onboarding Date: Newest to Oldest"

    @Smoke
    Scenario: Verify that admin can export the Supervisor listing as CSV
        When the admin opens the details of the reference clinic
        And the admin opens the "Supervisor" detail tab
        And the admin exports the detail listing as CSV
        Then the exported detail CSV should contain data records

    @Smoke
    Scenario: Verify that the Supervisor listing offers the expected rows-per-page options
        When the admin opens the details of the reference clinic
        And the admin opens the "Supervisor" detail tab
        Then the clinics rows-per-page options should be exactly "10, 20, 50, 100"

    @Smoke
    Scenario: Verify that a Supervisor row's action navigates away from the clinic detail page
        When the admin opens the details of the reference clinic
        And the admin opens the "Supervisor" detail tab
        And the admin picks a reference row from the detail listing
        And the admin clicks the reference row's action control
        Then the browser should have navigated away from the clinic detail page

    # Package P3, Shape C. The reference clinic's Supervisor listing holds exactly 3 rows (measured
    # 2026-09-05) — too few to ever paginate on its own, so this asserts the rule directly rather
    # than seeding rows to manufacture a second page (which the plan forbids).
    @Smoke
    Scenario: Verify that the Supervisor listing Next page control is disabled when every row fits on one page
        When the admin opens the details of the reference clinic
        And the admin opens the "Supervisor" detail tab
        Then the "Supervisor" listing total should be at most the current rows per page
        And the Next page control should be disabled for the "Supervisor" listing

    # Package P4 (every sorting option, both directions). Read-only (selecting a sort option
    # mutates nothing), so this runs against the shared reference clinic rather than a throwaway
    # one — same as the "Next page control" scenario above. Only 3 rows exist (measured
    # 2026-09-05), so this proves an order but cannot strongly demonstrate one.
    @Smoke
    Scenario Outline: Verify that the Supervisor listing can be sorted by "<option>"
        When the admin opens the details of the reference clinic
        And the admin opens the "Supervisor" detail tab
        And the admin selects the detail Sort By option "<option>"
        Then the "Supervisor" listing should be sorted by "<option>"

        Examples:
            | option                             |
            | ID: Asc                            |
            | ID: Desc                           |
            | Onboarding Date: Oldest to Newest   |
            | Onboarding Date: Newest to Oldest   |
