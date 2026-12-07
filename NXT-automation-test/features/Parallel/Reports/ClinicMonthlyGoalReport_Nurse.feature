Feature: Clinic Monthly Goal Report - Nurse

    # The Nurse role's view of /reports/clinic-monthly-goal. The nurse's Reports landing page shows
    # four cards, Clinic Monthly Goal among them (PatientDataReport_Nurse.feature's header). The nurse's
    # only clinic is REFERENCE_CLINIC_NAME, so "the reference clinic" below IS the nurse's clinic, and a
    # clinic of another tenant ("the second clinic monthly goal clinic") cannot even be found.
    #
    # Not covered: whether the SERVER refuses a nurse's request naming another clinic's id - the UI never
    # offers one, so proving the API refuses it needs a request outside the UI.

    Background:
        Given that the nurse is logged in and navigated to the Reports Page

    @Smoke
    Scenario: Verify that the nurse can open the Clinic Monthly Goal Report and can select only the nurse's own clinic
        When the nurse opens the Clinic Monthly Goal Report
        And the nurse's Clinic Monthly Goal Report page should be shown
        And the nurse's Clinic Monthly Goal Report should offer only "the reference clinic" to select
        Then the nurse's Clinic Monthly Goal Report should offer no clinic when searching for "the second clinic monthly goal clinic"

    @Smoke
    Scenario: Verify that the nurse can generate the Clinic Monthly Goal Report for the nurse's own clinic
        When the nurse generates the Clinic Monthly Goal Report for "the reference clinic" for "the current month"
        Then the nurse's Clinic Monthly Goal Report request should cover "the current month" for 1 clinic(s)
        And the nurse's Clinic Monthly Goal Report should list exactly "the reference clinic"
        And the nurse's Clinic Monthly Goal Report figures should follow the care-code rules
