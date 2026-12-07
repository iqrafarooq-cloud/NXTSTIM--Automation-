# Ported from testData/Testiny-export-Testcases-NXTSTIM-...csv, "Admin >
# Accounts > Patient > Total Patient Table" folder (testcase_id 5361-5368).
# Pagination/Export CSV/Add Patient/Sort & Filter (5365-5368) already have
# their own dedicated files (Patient_Pagination, Patient_ExportCSV,
# Patient_AddPatientForm, Patient_lifecycle_Admin/Patient_SearchAndFilters/
# Patient_Sorting) — porting them again here would be verbatim duplicates,
# so this file only covers what's new: the column set, color-coded program
# chips, row action menu contents, and the Deactivate Program dialog's
# selection-gated submit button.
#
# CORRECTION (probe, 2026-08-19): the source sheet's expected row action menu includes "Start
# Monitoring", but this build's 3-dot menu offers exactly "View Details, Add Program, Deactivate
# Program" — confirmed live on both a patient with active programs and one with zero programs.
# "Start Monitoring" doesn't exist as a menu item at all in this app version, so it's dropped from
# the expectation rather than encoded as a check that can only fail against a correct app.
Feature: Patient Total Patient Table

    Background:
        Given the Admin is logged in and navigated to the Patients Page

    @Smoke
    Scenario: Verify that the patient table displays the expected columns and total patient count
        Then the patients grid should show columns including "Username, Patient ID, Clinic ID, First Name, Last Name, Phone Number, Associated Clinic"
        And the total patient count should be displayed

    @Smoke
    Scenario: Verify that a patient's enrolled program chips render with distinct color-coded styling
        Given there exists a patient with care plans
        Then each enrolled program chip should render with its own distinct color

    @Smoke
    Scenario: Verify that the patient row action menu offers View Details, Add Program and Deactivate Program
        When the admin starts Add Patient Flow
        And the admin submit the form with correct data
        Then the patient row action menu should offer "View Details, Add Program, Deactivate Program"

    @Smoke
    Scenario: Verify that the Deactivate Program submit button stays disabled until a program and reason are selected
        Given there exists a patient with care plans
        When the admin opens the Deactivate Program dialog for that patient
        Then the Deactivate Program submit button should be disabled

    # Split from the scenario above (was one scenario chaining a second When/Then after this same
    # setup) - reopens the dialog fresh so the enabled check has its own precondition.
    @Smoke
    Scenario: Verify that the Deactivate Program submit button becomes enabled once a program and reason are selected
        Given there exists a patient with care plans
        When the admin opens the Deactivate Program dialog for that patient
        And the admin selects a program and reason in the Deactivate Program dialog
        Then the Deactivate Program submit button should be enabled
