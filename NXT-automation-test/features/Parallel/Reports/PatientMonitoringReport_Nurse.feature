Feature: Patient Monitoring Report - Nurse

    # The Nurse role's view of /reports/patient-monitoring. Measured live 2026-10-27:
    #   - the nurse's Reports landing page shows four cards, Patient Monitoring among them;
    #   - Select Clinic offers the nurse's own clinic only (Nurse-Clinic = REFERENCE_CLINIC_NAME, so
    #     "the reference clinic" below IS the nurse's clinic) - a clinic of another tenant such as
    #     "the monitoring report clinic" cannot even be found;
    #   - the report generates for that clinic; it holds no claims in "the empty monitoring report
    #     month" (March 2026, before the clinic existed), so the generated report is empty.
    # The month rule is the admin's: Generate Report stays disabled for months that have not closed.
    #
    # Nurse access to Reports has flip-flopped between builds before (see the Time Tracking area).
    # Not covered: whether the SERVER refuses a nurse's request naming another clinic's id - the UI
    # never offers one, so proving the API refuses it needs a request outside the UI.

    Background:
        Given that the nurse is logged in and navigated to the Reports Page

    @Smoke
    Scenario: Verify that the nurse can open the Patient Monitoring Report and can select only the nurse's own clinic
        Then the "Patient Monitoring Report" should be available on the nurse's Reports Page
        When the nurse opens the Patient Monitoring Report
        And the nurse's Patient Monitoring Report page should be shown
        And the nurse's Patient Monitoring Report should offer only "the reference clinic" to select
        Then the nurse's Patient Monitoring Report should offer no clinic when searching for "the monitoring report clinic"

    @Smoke
    Scenario: Verify that the nurse can generate the Patient Monitoring Report only for a closed month
        When the nurse opens the Patient Monitoring Report
        And the nurse selects "the reference clinic" on the Patient Monitoring Report
        And the nurse picks the month "the current month" on the Patient Monitoring Report
        And the nurse's Patient Monitoring Report Generate Report button should be "disabled"
        And the nurse picks the month "next month" on the Patient Monitoring Report
        And the nurse's Patient Monitoring Report Generate Report button should be "disabled"
        And the nurse picks the month "the empty monitoring report month" on the Patient Monitoring Report
        And the nurse's Patient Monitoring Report Generate Report button should be "enabled"
        And the nurse generates the Patient Monitoring Report
        And the nurse's Patient Monitoring Report request should cover the picked month for 1 clinic
        Then the nurse's Patient Monitoring Report should show no results
