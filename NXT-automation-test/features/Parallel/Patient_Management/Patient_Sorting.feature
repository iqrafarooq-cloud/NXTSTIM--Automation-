# Ported from testData/Testiny-export-Testcases-NXTSTIM-...csv, "Admin >
# Accounts > Patient > Sort by" folder (testcase_id 5307-5319). The existing
# "Verify that sorting is functional on the patient table" scenario in
# Patient_lifecycle_Admin.feature already covers Patient ID ascending — this
# file generalizes to every field/direction pair plus the menu contents and
# refresh persistence.
#
# Package P4 (every sorting option, both directions) — the "Sort By menu offers the expected
# sorting options" scenario below is now EXACT (not "offers options for X, Y and Z", which only
# checked a field name was mentioned somewhere via startsWith), checked against
# utils/gridContracts.data.ts (GRID_CONTRACTS.patients.sortOptions), confirmed live 2026-09-05.
Feature: Patient Sorting

    Background:
        Given the Admin is logged in and navigated to the Patients Page

    @Smoke
    Scenario Outline: Verify that admin can sort patients by <field> in <direction> order
        When the admin sorts the patient table by "<field>" "<direction>"
        Then the patient table should be sorted by "<field>" "<direction>"

        Examples:
            | field       | direction |
            | Patient ID  | Asc       |
            | Patient ID  | Desc      |
            | Clinic ID   | Asc       |
            | Clinic ID   | Desc      |
            | Start Date  | Asc       |
            | Start Date  | Desc      |

    @Smoke
    Scenario: Verify that the Sort By menu offers the expected sorting options
        Then the Sort By menu should offer exactly "Clinic ID: Asc, Clinic ID: Desc, Patient ID: Asc, Patient ID: Desc, Start Date: Asc, Start Date: Desc"

    # testcase 5317 ("verify whether the sorting preference persists after a
    # page refresh") is dropped here rather than ported as-is — its own
    # expected result is "Sorting resets or persists based on defined system
    # behavior," an either/or outcome that cannot fail regardless of what the
    # app does (the same reason CLAUDE.md documents for dropping Role.feature's
    # two-admins-editing-concurrently scenario). Unlike the Search & Filters
    # file's persistence scenario — whose source wording is unambiguous
    # ("filters... remain active until manually cleared") — there is no
    # confirmed intended behavior here to assert one way or the other.
