Feature: Reports Management

  
    Background:
        Given that the admin is logged in and navigated to the Reports Page

 
    @Smoke
    Scenario: Verify that the admin can open each in-scope report
        Then the "Codes Progress Report" should be available on the Reports Page
        And the "Patient Data Report" should be available on the Reports Page
        And the "Clinic Monthly Goal Report" should be available on the Reports Page
        And the "Code Summary Report" should be available on the Reports Page

    # ==========================================================================
    # Codes Progress Report
    # ==========================================================================

    @Smoke
    Scenario: Verify that the Codes Progress Report lists patients with their active programs
        When the admin opens the "Codes Progress Report" for "the reference clinic"
        Then the Codes Progress table should list patients
        And every visible Codes Progress row should show at least one active program
        And every visible Codes Progress row should be expandable


    @Smoke
    Scenario: Verify that the Codes Progress Report shows Time Remaining in minutes before a patient's care code is monitored
        When the admin adds a patient with "BHI"
        And the admin finds that patient in the "Codes Progress Report" for "the reference clinic"
        Then the patient's Codes Progress row should show "BHI" as an active program
        And expanding the patient's Codes Progress row should list its "BHI" care codes
        And every care code's Time Remaining should show minutes remaining before monitoring

    @Smoke
    Scenario: Verify that the Codes Progress Report's Time Remaining reads "-" once the nurse completes monitoring
        When the admin adds a patient with "BHI"
        Given the Nurse is logged in and navigated to the Monitoring Page
        When the nurse monitors each enrolled program's care codes
        And the admin finds that patient in the "Codes Progress Report" for "the reference clinic"
        Then expanding the patient's Codes Progress row should list its "BHI" care codes
        And every care code's Time Remaining should read "-" after monitoring completes it


    @Smoke
    Scenario: Verify that the Codes Progress Report lists every care code of a fully monitored, multi-program patient
        When the admin adds a patient with "PCM, BHI"
        Given the Nurse is logged in and navigated to the Monitoring Page
        And the nurse fully monitors each enrolled program's care codes
        And the admin finds that patient in the "Codes Progress Report" for "the reference clinic"
        Then expanding the patient's Codes Progress row should list its care codes
        And every care code's Time Remaining should read "-" after monitoring completes it
        And the expanded care codes should cover both "PCM" and "BHI"


    @Smoke
    Scenario: Verify that the Code Summary Report PDF lists the care codes of a newly monitored patient's programs
        When the admin adds a patient with "PCM, BHI"
        Given the Nurse is logged in and navigated to the Monitoring Page
        And the nurse fully monitors each enrolled program's care codes
        And the admin downloads the "Code Summary Report" for "the reference clinic"
        Then the downloaded Code Summary Report should be a readable PDF
        And the downloaded Code Summary Report should list that patient's PCM and BHI care codes
