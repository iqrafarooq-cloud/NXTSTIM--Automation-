# Ported from testData/Testiny-export-Testcases-NXTSTIM-...csv, "Admin >
# Accounts > Patient > Export CSV" folder (testcase_id 5320-5325).
Feature: Patient Export CSV

    Background:
        Given the Admin is logged in and navigated to the Patients Page

    @Smoke
    Scenario: Verify that exporting the patient list downloads a CSV containing the expected columns
        When the admin exports the patient list as CSV
        Then the exported patient CSV should contain columns "Username, Patient ID, Clinic ID, First Name, Last Name, Phone Number, Associated Clinic"

    @Smoke
    Scenario: Verify that the exported CSV data matches a known patient's row in the grid
        Given the admin starts Add Patient Flow
        And the admin submit the form with correct data
        When the admin exports the patient list as CSV
        Then the exported patient CSV should contain that patient's Username and Clinic

    @Smoke
    Scenario: Verify that the exported CSV reflects an applied filter
        Given the admin filters the patient table by "Associated Clinic" selecting "the reference clinic"
        When the admin exports the patient list as CSV
        Then every row in the exported patient CSV should have Associated Clinic "the reference clinic"
