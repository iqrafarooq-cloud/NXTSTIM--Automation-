 Feature: Patient Data Report - Nurse

    # The Nurse role's view of /reports/patient-data-report. Measured live 2026-10-21:
    #   - the nurse reaches the report through the sidebar; its Reports landing page shows four cards
    #     (Patient Monitoring, Patient Data, Clinic Monthly Goal, Code Summary);
    #   - the nurse account belongs to exactly ONE clinic (GET /api/users/me -> clinics
    #     [Nurse-Clinic]), which is REFERENCE_CLINIC_NAME, so "the reference clinic" below IS the
    #     nurse's clinic;
    #   - the report is SCOPED to that clinic: every row it returns, and every option of its Clinic
    #     Name filter, is Nurse-Clinic, and a patient of another clinic is not found by ID or name.
    #
    # Nurse access to Reports has flip-flopped between builds before (see the Time Tracking area).
    # Same structure as PatientDataReport.feature: one scenario per journey, checks between actions.
    #
    # Patients the nurse reads back are created by the admin on the reference clinic in the same
    # scenario. The "outside" patient is an EXISTING one the admin finds, so nothing is created for it.
    #
    # Not covered: whether the SERVER refuses a nurse's direct API request for a patient outside the
    # clinic. The UI hides such patients; proving the API does too needs a request outside the UI.

    Background:
        Given that the nurse is logged in and navigated to the Reports Page

    # The canary goes first: if the nurse cannot open the report, every scenario here fails for it.
    @Smoke
    Scenario: Verify that the nurse can open the Patient Data Report and sees only the nurse's clinic, in the rows and in the Clinic Name filter
        When the nurse opens the Patient Data Report
        And the nurse's Patient Data Report page should be shown
        And the nurse searches the Patient Data Report by "Username" for "a"
        And every Patient Data Report row the nurse sees should belong to "the reference clinic"
        Then the nurse's Patient Data Report Clinic Name filter should offer only "the reference clinic"

    # End to end across roles: the admin enrols the patient, the nurse finds them both ways and
    # downloads their PDF.
    @Smoke
    Scenario: Verify that the nurse can find a new patient of the nurse's clinic by Username and Patient ID and download their PDF
        When the admin adds a patient with "RPM"
        And the nurse searches the Patient Data Report for that patient by "Username"
        And the nurse's Patient Data Report should list only that patient
        And the nurse searches the Patient Data Report for that patient by "Patient ID"
        And the nurse's Patient Data Report should list only that patient
        And the nurse downloads that patient's "RPM" Patient Data Report PDF for the last 30 days with Form Submission "Yes"
        Then the downloaded PDF should be the "RPM" Patient Clinical Report for that patient and range

    @Smoke
    Scenario: Verify that the nurse cannot find a patient of another clinic by Username or Patient ID
        When the admin notes an existing patient outside "the reference clinic"
        And the nurse searches the Patient Data Report for that outside patient's "Username"
        And the nurse's Patient Data Report should show no results
        And the nurse searches the Patient Data Report for that outside patient's "Patient ID"
        Then the nurse's Patient Data Report should show no results
