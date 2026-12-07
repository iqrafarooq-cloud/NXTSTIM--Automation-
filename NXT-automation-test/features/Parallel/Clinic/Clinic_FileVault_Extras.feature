# Package P3 (pagination on every table) — the rows-per-page assertion below is now EXACT, not
# "should include", checked against utils/gridContracts.data.ts (GRID_CONTRACTS.clinicFileVault),
# confirmed live 2026-09-05: exactly ["10","20","50","100"], loading at "10". Source case 5328
# predicts "40" and "All" as additional options — this app does not offer either. The reference
# clinic's File Vault listing holds 0 rows (measured the same day), so it fits on one page — see
# the "Next page control is disabled" scenario at the end of this file (Shape C).
#
# Package P4 (every sorting option, both directions) — the Sort By label-set assertion below is
# now EXACT (not "offers options mentioning Newest and Oldest"), checked against
# utils/gridContracts.data.ts (GRID_CONTRACTS.clinicFileVault.sortOptions), confirmed live
# 2026-09-05. NO new per-option sort Outline was added to this file: the reference clinic's File
# Vault listing holds ZERO rows, and the plan's "upload two files as setup" would mutate a shared
# reference record that other scenarios/runs depend on staying empty — so per-option ordering is
# deliberately left unexercised here.
Feature: Clinic File Vault Listing Extras

    Background:
        Given that the admin is logged in and navigated to the Clinics Page

    @Smoke
    Scenario: Verify that admin can search the File Vault listing by file name
        Given the admin has a reusable test clinic open
        When the admin opens the "File Vault" detail tab
        And the admin uploads a file
        And the admin searches the File Vault listing for the uploaded file's name
        Then the uploaded file should still be listed

    @Smoke
    Scenario: Verify that the File Vault listing offers Sort By Date Uploaded and the expected rows-per-page options
        When the admin opens the details of the reference clinic
        And the admin opens the "File Vault" detail tab
        Then the "File Vault" listing Sort By menu should offer exactly "Date Uploaded: Newest to Oldest, Date Uploaded: Oldest to Newest"
        And the clinics rows-per-page options should be exactly "10, 20, 50, 100"

    @Smoke
    Scenario: Verify that the file delete dialog mentions deleting the file
        Given the admin has a reusable test clinic open
        When the admin opens the "File Vault" detail tab
        And the admin uploads a file
        And the admin opens the delete dialog for the uploaded file
        Then the file delete dialog should mention "delete this file"

    @Smoke
    Scenario: Verify that cancelling a single file delete keeps the file
        Given the admin has a reusable test clinic open
        When the admin opens the "File Vault" detail tab
        And the admin uploads a file
        And the admin opens the delete dialog for the uploaded file
        And the admin keeps the file
        Then the uploaded file should still be listed

    @Smoke
    Scenario: Verify that confirming a single file delete removes the file
        Given the admin has a reusable test clinic open
        When the admin opens the "File Vault" detail tab
        And the admin uploads a file
        And the admin opens the delete dialog for the uploaded file
        And the admin confirms the single file delete
        Then the uploaded file should no longer be listed

    @Smoke
    Scenario: Verify that selecting all files shows the correct bulk selection count
        Given the admin has a reusable test clinic open
        When the admin opens the "File Vault" detail tab
        And the admin uploads a file
        And the admin uploads a second file
        And the admin selects all files
        Then the bulk selection count should be 2

    @Smoke
    Scenario: Verify that the bulk file delete dialog mentions deleting all files
        Given the admin has a reusable test clinic open
        When the admin opens the "File Vault" detail tab
        And the admin uploads a file
        And the admin uploads a second file
        And the admin selects all files
        And the admin opens the bulk delete dialog
        Then the bulk file delete dialog should mention "delete all files"

    @Smoke
    Scenario: Verify that confirming a bulk file delete removes all files
        Given the admin has a reusable test clinic open
        When the admin opens the "File Vault" detail tab
        And the admin uploads a file
        And the admin uploads a second file
        And the admin selects all files
        And the admin opens the bulk delete dialog
        And the admin confirms the bulk file delete
        Then no files should remain listed

    # Package P3, Shape C. The reference clinic's File Vault listing holds 0 rows (measured
    # 2026-09-05) — nothing to ever paginate, so this asserts the rule directly rather than
    # uploading files to manufacture a second page (which the plan forbids).
    @Smoke
    Scenario: Verify that the File Vault listing Next page control is disabled when every row fits on one page
        When the admin opens the details of the reference clinic
        And the admin opens the "File Vault" detail tab
        Then the "File Vault" listing total should be at most the current rows per page
        And the Next page control should be disabled for the "File Vault" listing
