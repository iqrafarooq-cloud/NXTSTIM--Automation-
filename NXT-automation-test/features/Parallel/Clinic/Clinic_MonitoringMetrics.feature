Feature: Clinic Monitoring Metrics

    Background:
        Given that the admin is logged in and navigated to the Clinics Page

    @Smoke
    Scenario: Verify that admin can view a clinic's monitoring metrics
        When the admin views monitoring metrics for clinic "the reference clinic"
        Then the monitoring metrics panel should show populated metric cards
