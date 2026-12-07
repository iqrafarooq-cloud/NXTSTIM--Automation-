
Feature: Patient Monitoring

    Background:
        Given the Nurse is logged in and navigated to the Monitoring Page

    @Smoke
    Scenario Outline: Verify that the nurse can complete care code monitoring for "<programs>"
        When the admin adds a patient with "<programs>"
        And the nurse monitors each enrolled program's care codes
        Then the care codes should be completed on the Care Plans tab of the patient details
        And the monitored patient should be listed in the monitoring table

        Examples:
            | programs      |
            | RPM, PCM, BHI |
            | RTM, CCM, BHI |

    @Smoke
    Scenario Outline: Verify that the nurse can drive every care code to completion for "<programs>"
        When the admin adds a patient with "<programs>"
        And the nurse fully monitors each enrolled program's care codes
        Then the care codes should be completed on the Care Plans tab of the patient details
        And the monitoring table should show the patient's code status as completed

        Examples:
            | programs |
            | PCM, BHI |
            | CCM, BHI |


    @Smoke
    Scenario: Verify that Nurse can view the patient details from Monitoring Page
        Given there exists a patient with care plans
        Then the nurse should view the patient detail from the monitoring Page

    @Smoke
    Scenario: Verify that Nurse can download the Patient Report from patient view detail page
        Given there exists a patient with care plans
        And the nurse view the patient details
        Then the nurse should be able to download reports

    @Smoke
    Scenario: Verify that Nurse can add notes
        Given there exists a patient with care plans
        And the nurse adds a note
        Then the note should be visible in the patient record

    @Smoke
    Scenario: Verify that Nurse can edit notes
        Given there exists a patient with care plans
        And the nurse has previously added a note to the patient
        And the nurse edits the note with updated details
        Then the updated note should be visible in the patient record


    @Smoke
    Scenario: Verify that Nurse can delete notes
        Given there exists a patient with care plans
        And the nurse has previously added a note to the patient
        And the nurse deletes the note
        Then the note should be deleted from the patient record

    @Smoke
    Scenario: Verify that Nurse can add forms to the patient record
        Given there exists a patient with care plans
        And the nurse adds a form
        Then the form should be visible in the patient record
    @Smoke
    Scenario: Verify that Nurse can delete forms from the patient record
        Given there exists a patient with care plans
        And the nurse delets a form
        Then the form should be deleted from the patient record


    @Smoke
    Scenario: Verify that Nurses can add communication
        Given there exists a patient with care plans
        And the nurse adds a communication
        Then the communication should be visible in the patient record

    @Smoke
    Scenario: Verify that Nurses can delete communication
        Given there exists a patient with care plans
        And the nurse deletes a communication
        Then the communication should be deleted from the patient record

    @Smoke
    Scenario: Verify that Nurses can upload Files
        Given there exists a patient with care plans
        And the nurse adds a Files
        Then the file should be visible in the patient record

 
    @Smoke
    Scenario: Verify that the patient File Vault Next page control is disabled when every row fits on one page
        Given there exists a patient with care plans
        When the nurse opens that patient's File Vault tab
        Then the patient File Vault total should be at most the current rows per page
        And the Next page control should be disabled
