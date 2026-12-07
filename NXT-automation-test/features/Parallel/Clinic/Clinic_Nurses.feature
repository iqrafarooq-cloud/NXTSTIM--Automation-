# Package P3 (pagination on every table) — the rows-per-page assertion below is now EXACT, not
# "should include", checked against utils/gridContracts.data.ts (GRID_CONTRACTS.clinicNurses),
# confirmed live 2026-09-05: exactly ["10","20","50","100"], loading at "10". Source case 5328
# predicts "40" and "All" as additional options — this app does not offer either. The reference
# clinic's Nurses listing holds exactly 2 rows (measured the same day), so it fits on one page —
# see the "Next page control is disabled" scenario at the end of this file (Shape C).
#
# Package P4 (every sorting option, both directions) — the Sort By label-set assertion below is
# now EXACT (not "offers options mentioning X and Y"), checked against utils/gridContracts.data.ts
# (GRID_CONTRACTS.clinicNurses.sortOptions), confirmed live 2026-09-05. The new Outline at the end
# of this file actually applies each option and verifies the underlying "id"/"created_at" column is
# ordered, harvested across the first two pages (CLAUDE.md's standing sort/filter sampling rule) —
# but the reference clinic's Nurses listing holds only 2 rows, which can prove an order exists but
# cannot strongly demonstrate one; verifyDetailListingSortedBy()'s [Verify] line states the row
# count for exactly this reason.
Feature: Clinic Nurses Listing

    Background:
        Given that the admin is logged in and navigated to the Clinics Page

    @Smoke
    Scenario: Verify that the Nurses tab shows its total count and expected columns
        When the admin opens the details of the reference clinic
        And the admin opens the "Nurses" detail tab
        Then the "Nurses" listing should show a "Nurses" count
        And the "Nurses" listing should show columns "ID, First Name, Last Name, Email, Phone No., Associated Clinic, Onboarding Date"

    @Smoke
    Scenario: Verify that phone numbers and onboarding dates in the Nurses listing follow the expected format
        When the admin opens the details of the reference clinic
        And the admin opens the "Nurses" detail tab
        Then every Nurses row should show a phone number formatted like "+1 (xxx) xxx-xxxx"
        And every Nurses row should show a date formatted like "MM-DD-YYYY"

    @Smoke
    Scenario: Verify that admin can search the Nurses listing by ID
        When the admin opens the details of the reference clinic
        And the admin opens the "Nurses" detail tab
        And the admin searches the detail listing by a reference row ID
        Then only that reference row should be listed

    @Smoke
    Scenario: Verify that the Nurses listing offers Sort By ID and Onboarding Date
        When the admin opens the details of the reference clinic
        And the admin opens the "Nurses" detail tab
        Then the "Nurses" listing Sort By menu should offer exactly "ID: Asc, ID: Desc, Onboarding Date: Oldest to Newest, Onboarding Date: Newest to Oldest"

    @Smoke
    Scenario: Verify that admin can export the Nurses listing as CSV
        When the admin opens the details of the reference clinic
        And the admin opens the "Nurses" detail tab
        And the admin exports the detail listing as CSV
        Then the exported detail CSV should contain data records

    @Smoke
    Scenario: Verify that the Nurses listing offers the expected rows-per-page options
        When the admin opens the details of the reference clinic
        And the admin opens the "Nurses" detail tab
        Then the clinics rows-per-page options should be exactly "10, 20, 50, 100"

    @Smoke
    Scenario: Verify that a Nurse row's three-dot menu offers View Details and Mark as Inactive
        When the admin opens the details of the reference clinic
        And the admin opens the "Nurses" detail tab
        And the admin picks a reference row from the detail listing
        Then the reference row's action menu should offer "View Details" and "Mark as Inactive"

    @Smoke
    Scenario: Verify that clicking View Details on a Nurse row navigates away from the clinic detail page
        When the admin opens the details of the reference clinic
        And the admin opens the "Nurses" detail tab
        And the admin picks a reference row from the detail listing
        And the admin clicks View Details for the reference nurse row
        Then the browser should have navigated away from the clinic detail page

    @Smoke
    Scenario: Verify that the nurse Mark as Inactive dialog mentions inactivating
        When the admin opens the details of the reference clinic
        And the admin opens the "Nurses" detail tab
        And the admin picks a reference row from the detail listing
        And the admin opens the Mark as Inactive dialog for the reference nurse row
        Then the nurse inactivate dialog should mention "inactivate"

    @Smoke
    Scenario: Verify that cancelling the nurse Mark as Inactive dialog leaves the row listed
        When the admin opens the details of the reference clinic
        And the admin opens the "Nurses" detail tab
        And the admin picks a reference row from the detail listing
        And the admin opens the Mark as Inactive dialog for the reference nurse row
        And the admin cancels the nurse inactivate dialog
        Then that reference row should still be listed

    # Package P3, Shape C. The reference clinic's Nurses listing holds exactly 2 rows (measured
    # 2026-09-05) — too few to ever paginate on its own, so this asserts the rule directly rather
    # than seeding rows to manufacture a second page (which the plan forbids).
    @Smoke
    Scenario: Verify that the Nurses listing Next page control is disabled when every row fits on one page
        When the admin opens the details of the reference clinic
        And the admin opens the "Nurses" detail tab
        Then the "Nurses" listing total should be at most the current rows per page
        And the Next page control should be disabled for the "Nurses" listing

    # Package P4 (every sorting option, both directions). Read-only (selecting a sort option
    # mutates nothing), so this runs against the shared reference clinic rather than a throwaway
    # one — same as the "Next page control" scenario above. Only 2 rows exist (measured
    # 2026-09-05), so this proves an order but cannot strongly demonstrate one.
    @Smoke
    Scenario Outline: Verify that the Nurses listing can be sorted by "<option>"
        When the admin opens the details of the reference clinic
        And the admin opens the "Nurses" detail tab
        And the admin selects the detail Sort By option "<option>"
        Then the "Nurses" listing should be sorted by "<option>"

        Examples:
            | option                             |
            | ID: Asc                            |
            | ID: Desc                           |
            | Onboarding Date: Oldest to Newest   |
            | Onboarding Date: Newest to Oldest   |
