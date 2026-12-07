# Package P3 (pagination on every table) — the rows-per-page assertion below is now EXACT, not
# "should include", checked against utils/gridContracts.data.ts (GRID_CONTRACTS.clinics), confirmed
# live 2026-09-05: this grid offers exactly ["10","20","50","100"], loading at "10". Source case
# 5328 predicts "40" and "All" as additional options — this app does not offer either.
Feature: Clinic List and Profile Extras

    Background:
        Given that the admin is logged in and navigated to the Clinics Page

    @Smoke
    Scenario: Verify that the clinics list shows its rows-per-page options, columns and row action menus
        Then the clinics rows-per-page options should be exactly "10, 20, 50, 100"
        And the default rows-per-page value should be "10"
        And the clinics grid should show all expected columns
            | ID                  |
            | Name                 |
            | Street Address       |
            | City                  |
            | State                 |
            | Zip Code              |
            | Monitoring Metrics    |
            | Contact Info          |
            | Current Status        |
        And every visible clinic row should offer an action menu

    @Smoke
    Scenario: Verify that the clinic edit form shows Save and Cancel buttons
        Given the admin has a reusable test clinic open
        When the admin opens the clinic edit form
        Then the Save and Cancel buttons should be visible in edit mode

    @Smoke
    Scenario: Verify that changing rows-per-page updates the displayed clinic rows
        When the admin sets rows-per-page to "20"
        Then the number of visible clinic rows should not exceed 20

    @Smoke
    Scenario: Verify that required field validation messages appear when Add Clinic Step 1 fields are left empty
        When the admin opens the Add Clinic wizard
        And the admin leaves Step 1 required fields empty and blurs them
        Then a validation message containing "required" should be shown for each empty required field

    @Smoke
    Scenario: Verify that creating a clinic shows a success confirmation and the new clinic appears first in the row
        When the admin creates a new clinic through the wizard
        Then a success message containing "Clinic added successfully" should be shown
        And the new clinic should be the first row in the default clinics view

    # Confirmed live: the Save button is never disabled here (no `disabled`
    # attribute/aria-disabled/Mui-disabled class) — clicking it while the
    # Clinic Name is empty is a silent no-op blocked by validation instead.
    # Corrected from "the Save button should be disabled" to match.
    @Smoke
    Scenario: Verify that clearing the required Clinic Name field blocks Save and shows a validation error
        Given the admin has a reusable test clinic open
        When the admin opens the clinic edit form
        And the admin clears the Clinic Name field
        Then attempting to save should be blocked by validation
        And a validation message containing "required" should be shown

    @Smoke
    Scenario: Verify that cancelling a clinic edit discards the change
        Given the admin has a reusable test clinic open
        When the admin opens the clinic edit form
        And the admin edits the clinic name to a new unique name without saving
        And the admin cancels the clinic edit
        Then the clinic profile should not show the discarded name

    @Smoke
    Scenario: Verify that saving a clinic edit shows a success confirmation
        Given the admin has a reusable test clinic open
        When the admin edits the clinic name to a new unique name
        Then a success message containing "Clinic details updated successfully" should be shown

    # Package P3, Shape B. The clinics list is 14+ pages sorted ID-descending (CLAUDE.md's own
    # note), so a sibling scenario creating a clinic between the two reads can legitimately push
    # the tail of page 1 onto page 2 — the comparison below tolerates that (see
    # utils/pageRecordKeys.ts) rather than requiring exact equality.
    @Smoke
    Scenario: Verify that moving forward and back through the clinics list pages restores the same records
        Given the admin has noted the record keys on page 1 of the clinics list
        When the admin goes to the next clinics page
        And the admin notes the record keys on page 2 of the clinics list
        And the admin goes back to the previous clinics page
        Then page 1's clinics record keys should be shown again
        And page 2's clinics record keys should have differed from page 1's
