# Package P4 (every sorting option, both directions) - two generic smoke checks were removed from
# this file, both fully superseded by more specific, exact-assertion coverage elsewhere:
#   - "Verify that sorting is functional on the patient table" only ever sorted by "Patient ID:
#     Asc" and checked ascending order - a strict subset of Patient_Sorting.feature's Outline,
#     which covers all six field/direction pairs (Patient ID/Clinic ID/Start Date x Asc/Desc)
#     plus the exact Sort By label set.
#   - "Verify that patient filters are working properly" filtered by Associated Clinic (a fixed
#     CLINIC_NAME) and checked the filter-applied indicator - the identical postcondition
#     (verifyClinicFilterApplied-equivalent) is still asserted by Patient_SearchAndFilters.feature's
#     "applied filters remain active after navigating away and back" and "sorting and filtering can
#     be applied together" scenarios, both of which filter by Associated Clinic ("the reference
#     clinic") as their own setup and assert the same matching-rows postcondition. The orphaned
#     "the admin applies filter on the patient table"/"the filtered results should be displayed"
#     step definitions and PatientPage.filterByClinic() were removed with it (dead code - nothing
#     else referenced them); the sort step/verify pair stayed, since Patient_NewBadge.feature and
#     Patient_SearchAndFilters.feature both still call them.
Feature: Patient Management

    Background:
        Given the Admin is logged in and navigated to the Patients Page

    @Smoke
    Scenario: Verify that admin can create new patient record
        When the admin starts Add Patient Flow
        And the admin submit the form with correct data
        Then a New patient should be visible in the table

    @Smoke
    Scenario: Verify that admin can assign care plan to the new patient
        Given there exists a patient with care plans
        Then care plan should be reflected in the patient record


    @Smoke
    Scenario: Verify that admin can view details of patient
        Given there exists a patient with care plans
        And views the patient record in detail
        Then the complete patient information should be visible

    @Smoke
    Scenario: Verify that admin can deactivate program for a patient
        Given there exists a patient with care plans
        And deactivates a care program
        Then that care program should move from enrolled programs to past programs
    
    @Smoke
    Scenario: Verify that admin can merge patient record
        When the admin adds two patient for merging
        And admin merge both accounts
        Then only the merged account is visible in the table

