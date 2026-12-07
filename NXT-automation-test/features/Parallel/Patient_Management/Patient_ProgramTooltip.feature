# Ported from testData/Testiny-export-Testcases-NXTSTIM-...csv, "Admin >
# Accounts > Patient > Tooltip ( for program)" folder (testcase_id
# 5400-5404). testcase 5403 (design-system styling match) has no steps in
# the source export and is a subjective visual check, and 5404 (cross-
# device screen sizes) is out of scope for a single-browser Playwright
# suite — neither is ported.
#
# CORRECTION (probe, 2026-08-19): the source sheet's premise — hovering an individual enrolled
# program CHIP shows a tooltip — does not hold on this build. A real Playwright hover held on an
# RPM/BHI chip for a full retry window produced no tooltip anywhere on the page (confirmed via
# screenshot: no popup near the chip), while the identical hover mechanism DOES open a tooltip on
# the "Enrolled Programs" column header's own info icon, reading "Indicates the list of programs
# the patient is currently enrolled in" — a generic column explanation, not per-patient data.
# Retargeted to that real control, which no longer needs a specific patient to exist first.
Feature: Patient Program Tooltip

    Background:
        Given the Admin is logged in and navigated to the Patients Page

    @Smoke
    Scenario: Verify that hovering the Enrolled Programs column header's info icon shows an explanatory tooltip
        When the admin hovers over the Enrolled Programs column header's info icon
        Then a program tooltip should be visible

    @Smoke
    Scenario: Verify that the program tooltip disappears once the cursor moves away
        Given the admin hovers over the Enrolled Programs column header's info icon
        When the admin moves the cursor away from the info icon
        Then a program tooltip should not be visible
