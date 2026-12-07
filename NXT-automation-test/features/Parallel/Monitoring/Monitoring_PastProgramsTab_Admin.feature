
Feature: Monitoring Past Programs Tab

    Background:
        Given the Admin is logged in and navigated to the Monitoring Page


    @Smoke
    Scenario: Verify that the Past Programs tab is visible for a patient with a past program
        Given there exists a patient with a past program
        When the admin opens that patient's monitoring detail view
        Then the "Past Programs" tab should be visible

    @Smoke
    Scenario: Verify that the Past Programs tab shows a count badge, the expected columns and a valid duration
        Given there exists a patient with a past program
        When the admin opens that patient's monitoring detail view
        And the admin opens the "Past Programs" monitoring detail tab
        Then the Past Programs count badge should show the total
        And the Past Programs table should show columns for Program Name, Primary Diagnosis, Secondary Diagnosis, Start Date, End Date and Duration
        And the Duration column should show a valid duration value

    @Smoke
    Scenario: Verify that a patient with no past programs shows a "Nothing here yet." message
        Given there exists a patient with care plans
        When the admin opens that patient's monitoring detail view
        And the admin opens the "Past Programs" monitoring detail tab
        Then a "Nothing here yet." message should be shown

    @Smoke
    Scenario Outline: Verify that the Past Programs search filters by "<field>"
        Given there exists a patient with a past program
        When the admin opens that patient's monitoring detail view
        And the admin opens the "Past Programs" monitoring detail tab
        And the admin searches the Past Programs table by "<field>"
        Then only past programs matching that "<field>" should be shown

        Examples:
            | field               |
            | primary diagnosis   |
            | secondary diagnosis |


    @Smoke
    Scenario Outline: Verify that sorting the Past Programs table by "<column>" orders rows oldest to newest and keeps MM-DD-YYYY dates
        Given there exists a patient with a past program
        When the admin opens that patient's monitoring detail view
        And the admin opens the "Past Programs" monitoring detail tab
        And the admin sorts the Past Programs table by "<column>"
        Then the Past Programs table rows should be sorted by "<column>" oldest to newest
        And every date in the Past Programs table should follow MM-DD-YYYY format

        Examples:
            | column     |
            | Start Date |
            | End Date   |

    @Smoke
    Scenario Outline: Verify that re-sorting the Past Programs table by "<column>" orders rows newest to oldest
        Given there exists a patient with a past program
        When the admin opens that patient's monitoring detail view
        And the admin opens the "Past Programs" monitoring detail tab
        And the admin sorts the Past Programs table by "<column>"
        And the admin sorts the Past Programs table by "<column>" again
        Then the Past Programs table rows should be sorted by "<column>" newest to oldest

        Examples:
            | column     |
            | Start Date |
            | End Date   |

    @Smoke
    Scenario Outline: Verify that the Past Programs date filter "<option>" narrows the list correctly
        Given there exists a patient with a past program
        When the admin opens that patient's monitoring detail view
        And the admin opens the "Past Programs" monitoring detail tab
        And the admin selects the "<option>" date filter option
        Then only past programs ending within "<option>" should be shown

        Examples:
            | option        |
            | This Week     |
            | Last Week     |
            | Current Month |
            | Last 30 Days  |

    @Smoke
    Scenario: Verify that the Past Programs tab pagination controls work correctly
        Given there exists a patient with care plans
        When the admin opens that patient's monitoring detail view
        And the admin opens the "Past Programs" monitoring detail tab
        And the admin sets the monitoring table rows per page to "20"
        Then the monitoring table should display at most "20" rows
        And the previous-page control should be disabled on the first page
        And the next-page control should be enabled only if the rows do not fit on one page
