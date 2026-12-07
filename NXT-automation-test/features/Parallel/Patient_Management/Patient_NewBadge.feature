# Ported from testData/Testiny-export-Testcases-NXTSTIM-...csv, "Admin >
# Accounts > Patient" folder (testcase_id 5289-5295).
#
# Deliberately NOT covered here (agreed scope cut, see CLAUDE.md's
# "keep monitoring out of it" guidance for this pass):
#   - "New" badge is removed after the first communication is logged
#     (testcase 5291) — logging a communication is Communications-tab/
#     Monitoring-page territory, picked up when that area is ported.
#   - Cross-browser/cross-device badge styling consistency (5293, 5294) —
#     out of scope for a single-browser Playwright suite; not automatable
#     the way this suite exercises functionality.
Feature: Patient New Badge

    Background:
        Given the Admin is logged in and navigated to the Patients Page

    @Smoke
    Scenario: Verify that admin sees a "New" badge next to a newly added patient's name
        When the admin starts Add Patient Flow
        And the admin submit the form with correct data
        Then a "New" badge should be visible next to that patient's name

    @Smoke
    Scenario: Verify that the "New" badge persists after refreshing the page
        Given the admin starts Add Patient Flow
        And the admin submit the form with correct data
        When the admin refreshes the Patients page
        Then a "New" badge should be visible next to that patient's name

    @Smoke
    Scenario: Verify that the "New" badge persists after sorting the patient table
        Given the admin starts Add Patient Flow
        And the admin submit the form with correct data
        When the admin sorts the data in the patient table
        Then a "New" badge should be visible next to that patient's name
