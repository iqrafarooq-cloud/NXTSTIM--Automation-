# Package P3 (pagination on every table) — the rows-per-page assertion below is now EXACT, not
# "should include", checked against utils/gridContracts.data.ts (GRID_CONTRACTS.clinicPatientTags),
# confirmed live 2026-09-05: exactly ["10","20","50","100"], loading at "10". Source case 5328
# predicts "40" and "All" as additional options — this app does not offer either. The reference
# clinic's Patient Tags listing holds exactly 4 rows (measured the same day), so it fits on one
# page — see the "Next page control is disabled" scenario at the end of this file (Shape C), which
# reads the reference clinic directly rather than the reusable test clinic the other scenarios in
# this file seed tags onto.
#
# Package P4 (every sorting option, both directions) — the Sort By label-set assertion below is
# now EXACT (not "offers options mentioning X and Y"), checked against utils/gridContracts.data.ts
# (GRID_CONTRACTS.clinicPatientTags.sortOptions), confirmed live 2026-09-05. The new Outline near
# the end of this file actually applies each option and verifies the underlying "id"/"createdAt"
# column is ordered (note: "createdAt", camelCase — NOT the Nurses/Supervisor listings' own
# "created_at" — GRID_COLUMNS.clinicPatientTags names it differently, the same per-grid column-
# naming trap CLAUDE.md documents for the Invoice module), harvested across the first two pages
# (CLAUDE.md's standing sort/filter sampling rule). Selecting a sort option mutates nothing, so —
# like the "Next page control" scenario below — it reads the shared reference clinic directly
# (4 rows) rather than the reusable test clinic the search/count scenarios above seed tags onto.
Feature: Clinic Patient Tags Listing Extras

    # "Total Tags" is the header caption, but the count row itself is confirmed live
    # (dom-recon, 2026-08-16) to read "N Patient Tag"/"N Patient Tags", not "N Tags" —
    # unlike Nurses/Supervisor, whose caption and count noun match ("Total Nurses" /
    # "N Nurses"). getDetailListingHeaderCount() looks for "<count> <label>", so the
    # label here must be "Patient Tag", not the tab's own "Tags" caption text.
    #
    # The Patient Tags search box is confirmed live to have its OWN field-select
    # dropdown (ID / Tag Name / Date Created), the same radiogroup-popover pattern
    # as the top-level Clinics list's own Search By control — unlike Nurses/
    # Supervisor, whose search box is a fixed, unswitchable "Search for ID". The
    # search scenario below exercises both a searchable-by-name field and the ID
    # field against three tags, to confirm the listing narrows to only the match.

    Background:
        Given that the admin is logged in and navigated to the Clinics Page

    @Smoke
    Scenario: Verify that the Patient Tags listing shows its total count and expected columns
        Given the admin has a reusable test clinic open
        When the admin opens the "Patient Tags" detail tab
        And the admin adds a new patient tag
        Then the "Patient Tags" listing should show a "Patient Tag" count
        And the "Patient Tags" listing should show columns "ID, Tag Name, Description, Date Created, Actions"

    @Smoke
    Scenario Outline: Verify that admin can search the Patient Tags listing by "<field>"
        Given the admin has a reusable test clinic open
        When the admin opens the "Patient Tags" detail tab
        And the admin adds a new patient tag
        And the admin picks the first patient tag's ID as a reference
        And the admin adds a second new patient tag
        And the admin adds a third new patient tag
        And the admin searches the Patient Tags listing by "<field>" for the first tag
        Then only the first patient tag should be listed among the three

        Examples:
            | field    |
            | ID       |
            | Tag Name |

    @Smoke
    Scenario: Verify that the Patient Tags listing offers Sort By ID and Date Created
        Given the admin has a reusable test clinic open
        When the admin opens the "Patient Tags" detail tab
        And the admin adds a new patient tag
        Then the "Patient Tags" listing Sort By menu should offer exactly "ID: Asc, ID: Desc, Date Created: Oldest to Newest, Date Created: Newest to Oldest"

    @Smoke
    Scenario: Verify that the Patient Tags listing offers the expected rows-per-page options
        Given the admin has a reusable test clinic open
        When the admin opens the "Patient Tags" detail tab
        And the admin adds a new patient tag
        Then the clinics rows-per-page options should be exactly "10, 20, 50, 100"

    # Package P3, Shape C. The reference clinic's Patient Tags listing holds exactly 4 rows
    # (measured 2026-09-05) — too few to ever paginate on its own, so this asserts the rule
    # directly rather than seeding rows to manufacture a second page (which the plan forbids).
    @Smoke
    Scenario: Verify that the Patient Tags listing Next page control is disabled when every row fits on one page
        When the admin opens the details of the reference clinic
        And the admin opens the "Patient Tags" detail tab
        Then the "Patient Tags" listing total should be at most the current rows per page
        And the Next page control should be disabled for the "Patient Tags" listing

    # Package P4 (every sorting option, both directions). Read-only (selecting a sort option
    # mutates nothing), so this reads the shared reference clinic directly (4 rows, measured
    # 2026-09-05) rather than the reusable test clinic the search/count scenarios above seed tags
    # onto — a stronger sample than the 1 row a fresh reusable clinic would start with, though still
    # too few to strongly demonstrate an order; verifyDetailListingSortedBy()'s [Verify] line states
    # the row count for exactly this reason.
    @Smoke
    Scenario Outline: Verify that the Patient Tags listing can be sorted by "<option>"
        When the admin opens the details of the reference clinic
        And the admin opens the "Patient Tags" detail tab
        And the admin selects the detail Sort By option "<option>"
        Then the "Patient Tags" listing should be sorted by "<option>"

        Examples:
            | option                          |
            | ID: Asc                         |
            | ID: Desc                        |
            | Date Created: Oldest to Newest   |
            | Date Created: Newest to Oldest   |
