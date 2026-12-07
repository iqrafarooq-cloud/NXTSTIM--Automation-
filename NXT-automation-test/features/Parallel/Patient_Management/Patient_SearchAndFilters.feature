# Ported from testData/Testiny-export-Testcases-NXTSTIM-...csv, "Admin >
# Accounts > Patient > Search & Filters" folder (testcase_id 5296-5306).
# The existing "Verify that patient filters are working properly" scenario in
# Patient_lifecycle_Admin.feature already covers the Associated Clinic
# dimension end to end — this file adds the Programs dimension, Select All,
# persistence, and the filter+sort interplay.
# CORRECTION (live probe, 2026-08-18): the source sheet's "Current Status"
# filter dimension does not exist on this page — the Patients grid's Filters
# popover offers exactly three tabs (Associated Clinic, Programs, Patient
# Tags), confirmed via PatientPage's own Filters-section header comment.
# Current Status filtering is a real, confirmed capability of the Monitoring
# grid, not this one, so it was dropped here rather than encoded as a
# perpetually-failing scenario.
Feature: Patient Search and Filters

    Background:
        Given the Admin is logged in and navigated to the Patients Page

    @Smoke
    Scenario: Verify that admin can search for a patient by username
        When the admin starts Add Patient Flow
        And the admin submit the form with correct data
        Then only that patient should be shown in the table

    @Smoke
    Scenario: Verify that admin can filter patients by Programs selecting "RPM"
        When the admin filters the patient table by "Programs" selecting "RPM"
        Then the patient table should only show rows matching "Programs" "RPM"

    # The Programs filter is a UNION, measured live 2026-09-05: 3766 patients unfiltered, RPM
    # alone 2772, CCM alone 222, RPM and CCM together 2888 - above the larger of the two, and
    # exactly their sum less the 106 patients carrying both. Source case 5302 agrees ("only
    # patients enrolled in the selected programs") and lists the same six options the panel
    # offers. An "every row carries BOTH" assertion would fail against this correct behaviour.
    # The union is proved by the COUNT, not by page 1's composition. A first draft also required
    # each named program to appear on a visible row, and it failed live on 2026-09-05 against an
    # app behaving correctly: the grid is newest-first, RPM has 2772 patients to CCM's 222, and
    # page 1 of the union came back entirely RPM. Which rows land on page 1 is not something a
    # scenario can control, so that clause was unsatisfiable rather than strict.
    @Smoke
    Scenario: Verify that adding a second program to the filter widens the patient list to the union of both
        When the admin filters patients by the Program "RPM"
        And the admin adds "CCM" to the Programs filter
        Then every listed patient should carry "RPM" or "CCM"
        And the total patient count should be at least the count before the last program was added

    @Smoke
    Scenario: Verify that adding a third program to the filter widens the patient list further
        When the admin filters patients by the Programs "RPM" and "CCM"
        And the admin adds "RTM" to the Programs filter
        Then the total patient count should be at least the count before the last program was added

    @Smoke
    Scenario: Verify that selecting "Unassigned" in the Programs filter shows only patients without an active program
        When the admin filters the patient table by "Programs" selecting "Unassigned"
        Then the patient table should only show patients with no enrolled program

    @Smoke
    Scenario: Verify that the "Select All" checkbox selects every option in a filter dimension
        When the admin opens the "Programs" filter tab
        And the admin selects "Select All" in the filter tab
        Then every option in the "Programs" filter tab should be selected

    @Smoke
    Scenario: Verify that applied filters remain active after navigating away and back to the Patients page
        Given the admin filters the patient table by "Associated Clinic" selecting "the reference clinic"
        When the admin navigates away and back to the Patients page
        Then the patient table should only show rows matching "Associated Clinic" "the reference clinic"

    @Smoke
    Scenario: Verify that sorting and filtering can be applied together without conflicts
        Given the admin filters the patient table by "Associated Clinic" selecting "the reference clinic"
        When the admin sorts the data in the patient table
        Then the patient table should only show rows matching "Associated Clinic" "the reference clinic"
        And the patient table should display sorted results
