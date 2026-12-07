
Feature: Monitoring Grid Search, Filter and Sort

    Background:
        Given the Admin is logged in and navigated to the Monitoring Page

    @Smoke
    Scenario Outline: Verify that the admin can find a patient in the monitoring table using "<variant>" search
        Given there exists a patient with care plans
        When the admin searches the monitoring table for the patient's name in "<variant>" form
        Then the monitoring table should return that patient as a match

        Examples:
            | variant       |
            | full name     |
            | partial name  |
            | uppercase     |
            | lowercase     |

    @Smoke
    Scenario Outline: Verify that searching the monitoring table with unmatched or unusual input shows no results
        When the admin searches the monitoring table for "<query>"
        Then a "No patients found" message should be shown

        Examples:
            | query           |
            | zzz-no-match-99 |
            | @#$%^&*()       |

    @Smoke
    Scenario Outline: Verify that the admin can filter the monitoring table by "<category>"
        When the admin filters the monitoring table by "<category>" "<option>"
        Then only monitoring rows matching "<option>" should be shown

        Examples:
            | category         | option           |
            | Programs         | RPM              |
            | Associated Clinic| the reference clinic  |


    @Smoke
    Scenario Outline: Verify that the admin can sort the monitoring table by "<column>" using "<optionA>"
        When the admin sorts the monitoring table by "<optionA>"
        Then the monitoring table rows should be sorted by "<optionA>"

        Examples:
            | column          | optionA                            | optionB                             |
            | Patient ID      | Patient ID: Asc                    | Patient ID: Desc                    |
            | DOB             | DOB: Oldest First                  | DOB: Newest First                   |
            | Current Status  | Current Status: Currently Enrolled | Current Status: Program Completed   |
            | Activation Date | Activation Date: Oldest to Newest  | Activation Date: Newest to Oldest   |

    @Smoke
    Scenario Outline: Verify that the admin can then re-sort the monitoring table by "<column>" using "<optionB>"
        When the admin sorts the monitoring table by "<optionA>"
        And the admin sorts the monitoring table by "<optionB>"
        Then the monitoring table rows should be sorted by "<optionB>"

        Examples:
            | column          | optionA                            | optionB                             |
            | Patient ID      | Patient ID: Asc                    | Patient ID: Desc                    |
            | DOB             | DOB: Oldest First                  | DOB: Newest First                   |
            | Current Status  | Current Status: Currently Enrolled | Current Status: Program Completed   |
            | Activation Date | Activation Date: Oldest to Newest  | Activation Date: Newest to Oldest   |

    @Smoke
    Scenario: Verify that filtering the monitoring table preserves the applied sort order
        When the admin sorts the monitoring table by the first available option
        And the admin filters the monitoring table by "Programs" "RPM"
        Then the monitoring table rows should still be sorted by that option
        And only monitoring rows matching "RPM" should be shown

    @Smoke
    Scenario: Verify that clearing the monitoring filters preserves the applied sort order
        When the admin sorts the monitoring table by the first available option
        And the admin filters the monitoring table by "Programs" "RPM"
        And the admin clears all monitoring filters
        Then the monitoring table rows should still be sorted by that option
