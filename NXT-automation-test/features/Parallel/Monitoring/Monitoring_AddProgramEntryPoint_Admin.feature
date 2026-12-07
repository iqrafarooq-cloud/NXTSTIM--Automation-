
Feature: Monitoring Add Program Entry Point

    Background:
        Given the Admin is logged in and navigated to the Monitoring Page

    @Smoke
    Scenario: Verify that a program added from the monitoring dashboard appears in Active Programs
        Given there exists a patient with care plans
        When the admin opens that patient's monitoring detail view
        And the admin adds a new program to that patient from the dashboard
        Then a "Program added successfully" confirmation should be shown
        And the newly added program should appear in the Active Programs section

    @Smoke
    Scenario: Verify that clicking Cancel on the Add Program wizard from the monitoring entry point discards the form
        Given there exists a patient with care plans
        When the admin opens that patient's monitoring detail view
        And the admin clicks the Add Program button on the dashboard
        And the admin enters data into the Add Program form
        And the admin cancels the Add Program wizard
        Then the Add Program wizard should be closed
        And no new program should have been added to that patient

    @Smoke
    Scenario Outline: Verify that "<program>"'s billing codes appear on the Care Plans tab
        Given the admin adds a patient with "<program>"
        When the admin opens the newly added patient's monitoring detail view
        And the admin selects the "<program>" program tab
        And the admin opens the "Care Plans" monitoring detail tab
        Then the Care Plans tab should list the "<codes>" billing codes for "<program>"

        Examples:
            | program | codes                              |
            | RPM     | 99453, 99454, 99457, 99458          |
            | RTM     | 98975, 98977, 98980, 98981          |
            | PCM     | 99426, 99427                        |
            | CCM     | 99490, 99439                        |
            | BHI     | 99484                               |

    # BHI (not "there exists a patient with care plans"'s RPM+BHI default) because BHI's only
    # code, 99484, is a single open-ended timer with no days-of-data prerequisite — one
    # monitorCarePlan() injection completes it outright, mirroring Reports.feature's identical
    # choice for the same reason. Dual-role setup (admin creates, nurse monitors) is the same
    # pattern MonitoringFixture.ts/Reports.feature already establish for producing a genuinely
    # completed code rather than asserting against a freshly created, never-monitored patient.
    @Smoke
    Scenario: Verify that completed monitoring for a care code is displayed with a visual completion indicator
        Given the admin adds a patient with "BHI"
        And the Nurse is logged in and navigated to the Monitoring Page
        And the nurse monitors each enrolled program's care codes
        When the admin opens that patient's monitoring detail view
        And the admin opens the "Care Plans" monitoring detail tab
        Then a completed care code should show a visual completion indicator, such as a checkmark or progress bar
