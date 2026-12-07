Feature: Time Tracking Report

  Background:
    Given that the admin is logged in and navigated to the Reports Page
    # --- Accessing the report ---------------------------------------------------------------

  @Smoke
  Scenario: Verify that the Time Tracking Report is available on the Reports Page
    Then the "Time Tracking Report" should be available on the Reports Page
    When the admin opens the "Time Tracking Report"
    Then the Time Tracking Report page should be shown

  @Smoke
  Scenario: Verify that the Time Tracking Report shows its empty state before a report is generated
    When the admin opens the "Time Tracking Report"
    Then the Time Tracking Report should show no data
    And the Time Tracking Report should show the "Nothing here yet. Select the above options to generate report" empty state beneath a folder icon
    # --- Controls ------------------------------------------------------------------------------

  @Smoke
  Scenario: Verify that the Select Clinic control is a searchable multi-select listing the admin's clinics
    When the admin opens the "Time Tracking Report"
    Then the Select Clinic control should be a multi-select dropdown with a search field
    And the Select Clinic dropdown should list the clinics the admin has access to

  @Smoke
  Scenario: Verify that the period control is a custom date picker that shows the selected period
    When the admin opens the "Time Tracking Report"
    Then the period control should be a custom date picker
    When the admin selects the current period on the Time Tracking Report
    Then the selected time period should be rendered inside the period control button

  @Smoke
  Scenario: Verify that Generate Report is enabled only once a clinic and a period are selected
    When the admin opens the "Time Tracking Report"
    Then the Generate Report button should be disabled
    When the admin selects "the reference clinic" on the Time Tracking Report
    Then the Generate Report button should be disabled
    When the admin selects the current period on the Time Tracking Report
    Then the Generate Report button should be enabled

  @Smoke
  Scenario: Verify that the report is generated manually the first time and refreshes automatically when the period changes
    When the admin opens the "Time Tracking Report"
    And the admin selects "the reference clinic" and the current period without pressing Generate Report
    Then the Time Tracking Report should not be generated yet
    When the admin presses Generate Report
    And the admin changes the selected period without pressing Generate Report
    Then the Time Tracking Report should refresh automatically for the new period

  @Smoke
  Scenario: Verify that a communication shows its Code in the Time Tracking Report only when its time is logged
    Given the admin adds a patient with "RPM"
    When the admin logs a "External Audio Call" communication of 1 minutes against the patient with Log Time "Not offered"
    And the nurse logs a "External Audio Call" communication of 2 minutes against the patient with Log Time "No"
    And the nurse logs a "External Audio Call" communication of 3 minutes against the patient with Log Time "Yes"
    And the admin generates the Time Tracking Report for "the reference clinic"
    Then the seeded patient should be listed in the Time Tracking Report
    And each logged communication's entry should show the Code only when its time was logged
    # --- Results header ------------------------------------------------------------------------

  @Smoke
  Scenario: Verify that the Time Tracking Report header shows Total Reports with a count badge matching the rows
    When the admin generates the Time Tracking Report for "the reference clinic"
    Then the Time Tracking Report should show a "Total Reports" heading with a count badge
    And the count badge should equal the number of patient rows returned
    # --- Search --------------------------------------------------------------------------------

  @Smoke
  Scenario: Verify that the Time Tracking Report search field is shown above the table
    When the admin generates the Time Tracking Report for "the reference clinic"
    Then the Time Tracking Report search field should be shown above the table with the placeholder "Search by Patient ID or Patient Name"

  @Smoke
  Scenario: Verify that the admin can search the Time Tracking Report by Patient ID or Patient Name
    When the admin generates the Time Tracking Report for "the reference clinic"
    Then the admin should be able to find the first patient by every supported search variant

  @Smoke
  Scenario: Verify that a Time Tracking Report search matching nothing shows only "Nothing here Yet" without clearing the results
    When the admin generates the Time Tracking Report for "the reference clinic"
    Then a Time Tracking Report search matching nothing should show only the "Nothing here Yet" empty state, and clearing it should restore the results
    # --- Patient rows ------------------------------------------------------------------------

  @Smoke
  Scenario: Verify that the Time Tracking Report shows the expected patient columns in order
    When the admin generates the Time Tracking Report for "the reference clinic"
    Then the Time Tracking Report columns should be "Patient ID, Patient Name, Programs, Phone Number, Clinic Name" in that order

  @Smoke
  Scenario: Verify that the Time Tracking Report lists one row per patient of the selected clinic
    When the admin generates the Time Tracking Report for "the reference clinic"
    Then the Time Tracking Report should show one row per patient
    And every Time Tracking Report row should belong to the selected clinic

  @Smoke
  Scenario: Verify that each Time Tracking Report row renders its programmes as pills
    When the admin generates the Time Tracking Report for "the reference clinic"
    Then every Time Tracking Report row's Programs cell should render one programme pill per enrolled programme

  @Smoke
  Scenario: Verify that Time Tracking Report rows start collapsed and several can stay expanded at once
    When the admin generates the Time Tracking Report for "the reference clinic"
    Then every Time Tracking Report row should be collapsed
    When the admin expands the first two Time Tracking Report patient rows
    Then both Time Tracking Report rows should stay expanded
    # --- Monitoring session rows ---------------------------------------------------------------

  @Smoke
  Scenario: Verify that the nested monitoring session columns are shown in the expected order
    When the admin generates the Time Tracking Report for "the reference clinic"
    And the admin expands the first Time Tracking Report patient row that has monitoring sessions
    Then the nested monitoring session columns should be "Start, End, Duration, Status, Program, Code, Nurse" in that order

  @Smoke
  Scenario: Verify that every monitoring session row shows a Code and a Program pill
    When the admin generates the Time Tracking Report for "the reference clinic"
    And the admin expands the first Time Tracking Report patient row that has monitoring sessions
    Then every monitoring session row should show a Code and a Program pill

  @Smoke
  Scenario: Verify that monitoring session rows are sorted by Start with the newest first
    When the admin generates the Time Tracking Report for "the reference clinic"
    And the admin expands the first Time Tracking Report patient row that has monitoring sessions
    Then the monitoring session rows should be sorted by Start with the newest first

  @Smoke
  Scenario: Verify that only the nested Start, End and Duration columns are sortable
    When the admin generates the Time Tracking Report for "the reference clinic"
    And the admin expands the first Time Tracking Report patient row that has monitoring sessions
    Then only the nested Start, End and Duration columns should be sortable, with Start sorted newest first

  @Smoke
  Scenario Outline: Verify that the admin can sort the nested monitoring sessions by "<column>"
    When the admin generates the Time Tracking Report for "the reference clinic"
    And the admin expands the first Time Tracking Report patient row that has monitoring sessions
    Then the nested "<column>" column should sort the monitoring session rows ascending and descending

    Examples:
      | column   |
      | Start    |
      | End      |
      | Duration |

  @Smoke
  Scenario: Verify that every monitoring session's Duration is formatted as minutes and seconds
    Given the admin adds a patient with "RPM"
    When the nurse logs a "External Audio Call" communication of 125 seconds against the patient
    And the admin generates the Time Tracking Report for "the reference clinic"
    Then the seeded patient should be listed in the Time Tracking Report
    And the seeded communication's Duration should be shown in minutes and seconds
    When the admin generates the Time Tracking Report for "the reference clinic"
    And the admin expands the first Time Tracking Report patient row that has monitoring sessions
    Then every monitoring session's Duration should be formatted as minutes and seconds

  @Smoke
  Scenario: Verify that every monitoring session's Status renders as a pill with a defined value
    When the admin generates the Time Tracking Report for "the reference clinic"
    And the admin expands the first Time Tracking Report patient row that has monitoring sessions
    Then every monitoring session's Status should render as a pill using a defined status value

  @Smoke
  Scenario: Verify that every monitoring session is attributed to a nurse with their id
    When the admin generates the Time Tracking Report for "the reference clinic"
    And the admin expands the first Time Tracking Report patient row that has monitoring sessions
    Then every monitoring session should be attributed to a nurse showing their id on a second line

  @Smoke
  Scenario: Verify that every monitoring session's Start and End show the full date and time in PST
    When the admin generates the Time Tracking Report for "the reference clinic"
    And the admin expands the first Time Tracking Report patient row that has monitoring sessions
    Then every monitoring session's Start and End should show the full date and time in PST

  @Smoke
  Scenario: Verify that the Time Tracking Report shows a monitoring session's time converted to PST
    Given the admin adds a patient with "RPM"
    And the Nurse is logged in and navigated to the Monitoring Page
    When the nurse monitors each enrolled program's care codes
    And the nurse navigates away from the patient's monitoring page
    And the admin generates the Time Tracking Report for "the reference clinic"
    Then the seeded patient should be listed in the Time Tracking Report
    And the nurse's portal monitoring Start should be shown converted to Pacific time labelled PST

  @Smoke
  Scenario: Verify that a patient with no monitoring sessions in the period reports it in the expanded area
    When the admin generates the Time Tracking Report for "the reference clinic"
    And the admin expands a Time Tracking Report patient row that has no monitoring sessions
    Then the expanded area should show the "No monitoring sessions recorded for this patient in the selected period." message
    # --- Sort By -------------------------------------------------------------------------------

  @Smoke
  Scenario: Verify that the Sort By control offers Patient ID Asc and Desc and defaults to Patient ID Asc
    When the admin generates the Time Tracking Report for "the reference clinic"
    Then a Sort By control should be shown alongside the Time Tracking Report search field
    And the Sort By control should offer the Patient ID Asc and Desc sort options
    And the Time Tracking Report sort should default to "Patient ID: Asc"

  @Smoke
  Scenario: Verify that the admin can sort the Time Tracking Report by both Sort By options
    When the admin generates the Time Tracking Report for "the reference clinic"
    Then the admin should be able to sort the Time Tracking Report by both Sort By options

  @Smoke
  Scenario: Verify that the Time Tracking Report sort persists through search, expansion and Generate Report
    When the admin generates the Time Tracking Report for "the reference clinic"
    And the admin sorts the Time Tracking Report by "Patient ID: Desc"
    And the admin searches the Time Tracking Report by the first patient's "full Patient ID"
    And the admin clears the Time Tracking Report search
    And the admin expands the first two Time Tracking Report patient rows
    Then the Time Tracking Report patient rows should be sorted by "Patient ID: Desc"
    When the admin presses Generate Report again
    Then the Time Tracking Report patient rows should be sorted by "Patient ID: Desc"
    # --- Filters -------------------------------------------------------------------------------

  @Smoke
  Scenario: Verify that the Time Tracking Report filter panel offers the Programs filter
    When the admin generates the Time Tracking Report for "the reference clinic"
    Then a Filters control should be shown alongside the Time Tracking Report search field
    When the admin opens the Time Tracking Report filter panel
    Then the filter panel should offer only the Programs filter
    And the Programs filter should offer "RPM, CCM, PCM, BHI, RTM"
    And the filter panel should show a Select All option and an Apply action

  @Smoke
  Scenario: Verify that the Time Tracking Report filter panel's Select All selects every programme
    When the admin generates the Time Tracking Report for "the reference clinic"
    And the admin opens the Time Tracking Report filter panel
    And the admin selects all Time Tracking Report filter options
    Then every Time Tracking Report filter option should be selected

  @Smoke
  Scenario: Verify that the admin can filter the Time Tracking Report by Program
    When the admin generates the Time Tracking Report for "the reference clinic"
    Then the admin should be able to filter the Time Tracking Report by Program
    # --- Export ----------------------------------------------------------------------------------

  @Smoke
  Scenario: Verify that the admin can export the Time Tracking Report as CSV matching the table
    When the admin generates the Time Tracking Report for "the reference clinic"
    Then an Export CSV button should be shown above the table on the right
    When the admin exports the Time Tracking Report as CSV
    Then the exported CSV should carry the Time Tracking Report columns
    And every visible monitoring session should match its exported CSV row field by field
    And the exported CSV should cover exactly the patients the report returned

  @Smoke
  Scenario: Verify that the Time Tracking Report CSV export respects the active search
    When the admin generates the Time Tracking Report for "the reference clinic"
    And the admin searches the Time Tracking Report by the first patient's "full Patient ID"
    And the admin exports the Time Tracking Report as CSV
    Then every visible monitoring session should match its exported CSV row field by field
    And the exported CSV should cover exactly the patients the report returned
    And the exported CSV should not contain the patients excluded by the search

  @Smoke
  Scenario: Verify that the exported Time Tracking Report CSV heads its timestamp columns Start and End and shows them in PST
    When the admin generates the Time Tracking Report for "the reference clinic"
    And the admin exports the Time Tracking Report as CSV
    Then the exported CSV timestamp columns should be headed Start and End with no timezone
    And every exported CSV Start and End should show the date and time in PST
    # --- Periods ---------------------------------------------------------------------------------

  @Smoke
  Scenario: Verify that every period shortcut runs the Time Tracking Report for exactly its own dates
    When the admin generates the Time Tracking Report for "the reference clinic"
    Then every period shortcut should show only the data for its own dates, or "Nothing here yet" when it has none

  @Smoke
  Scenario: Verify that a custom date range runs the Time Tracking Report for exactly the chosen dates
    When the admin generates the Time Tracking Report for "the reference clinic"
    And the admin selects a custom period from the 1st of the current month to today
    Then the period control should read the custom range
    And every monitoring session shown should start inside the dates the report was run for
    And the Time Tracking Report should be run for the custom range in Pacific time

  @Smoke
  Scenario: Verify that a period with no monitoring sessions lists no patients and says so
    When the admin generates the Time Tracking Report for "the reference clinic"
    And the admin changes the Time Tracking Report period to "January"
    Then the Time Tracking Report should list no patients
    And the Time Tracking Report should show the "Nothing here yet" empty state beneath a folder icon

  @Smoke
  Scenario: Verify that the nurse's monitoring is reported under exactly the periods that contain it
    Given the admin adds a patient with "RPM"
    And the Nurse is logged in and navigated to the Monitoring Page
    When the nurse monitors each enrolled program's care codes
    And the nurse navigates away from the patient's monitoring page
    And the admin generates the Time Tracking Report for "the reference clinic"
    Then the seeded patient should be listed only under the period shortcuts that include its sessions

  @Smoke
  Scenario Outline: Verify that a communication dated <days> day(s) ago at <time> is reported on that Date and Time of Call in PST, not on the day it was added
    Given the admin adds a patient with "RPM"
    When the nurse logs a "External Audio Call" communication of 4 minutes against the patient dated <days> days ago at "<time>"
    And the admin generates the Time Tracking Report for "the reference clinic"
    And the admin changes the Time Tracking Report period to the "Last 30 Days" shortcut
    Then the seeded patient should be listed in the Time Tracking Report
    And the seeded communication's Start should show its chosen Date and Time of Call converted to PST
    When the admin changes the Time Tracking Report period to the "Today" shortcut
    Then the seeded communication should not be reported under "Today"

    # The Time of Call is entered on the user's own clock and shown in PST (fixed UTC-8), so a
    # morning time can land on the PREVIOUS date in PST while an evening one stays on the same date.
    Examples:
      | days | time     |
      |    1 | 11:45 PM |
      |    3 | 10:30 AM |
      |    7 | 06:00 PM |
      |   12 | 01:15 AM |
      |   20 | 12:00 PM |
    # --- Counts and clinics ----------------------------------------------------------------------

  @Smoke
  Scenario: Verify that the Time Tracking Report counts exactly the patients the nurse worked on
    When the admin generates the Time Tracking Report for "the reference clinic"
    And the admin notes the Time Tracking Report's Total Reports count
    Given the admin adds 2 patients with "RPM"
    When the nurse logs a "External Audio Call" communication of 30 seconds against each of those patients
    Given the admin adds a patient with "RPM"
    When the admin generates the Time Tracking Report for "the reference clinic"
    Then each of those patients should be listed with exactly 1 communication
    And the seeded patient should not be listed in the Time Tracking Report
    When the admin generates the Time Tracking Report for "the reference clinic"
    Then the Total Reports count should have grown by at least 2

    # Select Clinic is a multi-select: two clinics report the patients of both (a patient belongs to
    # one clinic, so the counts add up - measured 175 + 307 = 482), and the export holds those two
    # clinics only.
    @Smoke
    Scenario: Verify that the admin can generate the Time Tracking Report for several clinics at once
        When the admin finds a month with Time Tracking Report data for "the reference clinic" and "the second reference clinic"
        And the admin generates the Time Tracking Report for "the reference clinic" and "the second reference clinic"
        And the admin exports the Time Tracking Report as CSV
        Then the Time Tracking Report and its export should cover the patients of both clinics

    # --- Pagination ------------------------------------------------------------------------------

  @Smoke
  Scenario Outline: Verify that the Time Tracking Report shows <size> patients per page
    When the admin generates the Time Tracking Report for "the reference clinic"
    And the admin shows <size> rows per page in the Time Tracking Report
    Then the Time Tracking Report should show <size> patients per page across the right number of pages

    Examples:
      | size |
      |   10 |
      |   20 |
      |   50 |
      |  100 |

  @Smoke
  Scenario: Verify that re-picking the current Rows per page keeps the Time Tracking Report on screen
    When the admin generates the Time Tracking Report for "the reference clinic"
    Then re-picking 50 rows per page on a later page should keep the Time Tracking Report on screen

  @Smoke
  Scenario: Verify that paging through the Time Tracking Report shows every patient exactly once in order
    When the admin generates the Time Tracking Report for "the reference clinic"
    Then paging through the Time Tracking Report at 50 rows per page should show every patient exactly once

  @Smoke
  Scenario: Verify that a communication deleted after being logged is removed from the Time Tracking Report
    Given the admin adds a patient with "RPM"
    When the nurse logs a "External Audio Call" communication of 45 seconds against the patient
    And the admin generates the Time Tracking Report for "the reference clinic"
    Then the seeded patient should be listed in the Time Tracking Report
    And the logged communication should appear as a monitoring session carrying its type duration and nurse
    When the nurse deletes the logged communication
    And the admin generates the Time Tracking Report for "the reference clinic"
    Then the deleted communication should no longer appear in the Time Tracking Report
    # --- Nurse's own report ----------------------------------------------------------------------

  @Smoke
  Scenario: Verify that the nurse sees their own portal monitoring in the Time Tracking Report they generate
    Given the admin adds a patient with "RPM"
    And the Nurse is logged in and navigated to the Monitoring Page
    When the nurse monitors each enrolled program's care codes
    And the nurse navigates away from the patient's monitoring page
    And the nurse generates the Time Tracking Report for "the reference clinic"
    Then the seeded patient should be listed in the nurse's Time Tracking Report
    And the nurse's portal monitoring should appear as a closed monitoring session attributed to the nurse
    # --- Nurse activity end to end -----------------------------------------------------------

  @Smoke
  Scenario: Verify that a communication the nurse logs appears in the Time Tracking Report
    Given the admin adds a patient with "RPM"
    When the nurse logs a "External Audio Call" communication of 25 minutes against the patient
    And the admin generates the Time Tracking Report for "the reference clinic"
    Then the seeded patient should be listed in the Time Tracking Report
    And the logged communication should appear as a monitoring session carrying its type duration and nurse
    And the communication's entry should list 2 care codes with the time credited to each

  @Smoke
  Scenario Outline: Verify that a communication's entry lists the <breakdown> care code breakdown it credited
    Given the admin adds a patient with "RPM"
    When the nurse logs a "External Audio Call" communication of <seconds> seconds against the patient
    And the admin generates the Time Tracking Report for "the reference clinic"
    Then the seeded patient should be listed in the Time Tracking Report
    And the communication's entry should list <codes> care codes with the time credited to each

    Examples:
      | breakdown | seconds | codes |
      | single    |     120 |     1 |
      | multi     |    1500 |     2 |

  @Smoke
  Scenario: Verify that portal monitoring the nurse performs appears in the Time Tracking Report
    Given the admin adds a patient with "RPM"
    And the Nurse is logged in and navigated to the Monitoring Page
    When the nurse monitors each enrolled program's care codes
    And the admin generates the Time Tracking Report for "the reference clinic"
    Then the seeded patient should be listed in the Time Tracking Report
    And the nurse's ongoing portal monitoring should appear as an In progress session attributed to the nurse
    When the nurse navigates away from the patient's monitoring page
    And the admin generates the Time Tracking Report for "the reference clinic"
    Then the seeded patient should be listed in the Time Tracking Report
    And the nurse's portal monitoring should appear as a closed monitoring session attributed to the nurse

  Scenario: Verify that the nurse can generate the Time Tracking Report for their clinic
    When the nurse opens the Reports page
    Then the nurse should be able to generate the Time Tracking Report for "the reference clinic"
    # --- Business rules and edge cases ------------------------------------------------------

  @Smoke
  Scenario: Verify that every monitoring session's Start falls inside the selected period
    When the admin generates the Time Tracking Report for "the reference clinic"
    Then every monitoring session's Start should fall inside the selected period

  @Smoke
  Scenario: Verify that a monitoring session ending outside the selected period still shows its true End
    When the admin generates the Time Tracking Report for "the reference clinic"
    Then a monitoring session whose End falls outside the selected period should still show its true End

  @Smoke
  Scenario: Verify that every monitoring session is closed with an End and a final status
    When the admin generates the Time Tracking Report for "the reference clinic"
    Then every monitoring session should be closed with an End and a final status

  @Smoke
  Scenario: Verify that every monitoring session row shows the care codes it credited and one nurse
    When the admin generates the Time Tracking Report for "the reference clinic"
    Then every monitoring session row should show the care codes it credited and one nurse

  @Smoke
  Scenario: Verify that consecutive portal monitoring sessions chain each Start to the previous End
    When the admin generates the Time Tracking Report for "the reference clinic"
    Then consecutive portal monitoring sessions should chain each Start to the previous End

  @Smoke
  Scenario: Verify that monitoring sessions created from a single communication share identical Start, End and Duration
    When the admin generates the Time Tracking Report for "the reference clinic"
    Then monitoring sessions created from a single communication should share identical Start End and Duration

  @Smoke
  Scenario: Verify that a deactivated program is no longer shown in the Time Tracking Report
    Given the admin adds a patient with "RPM, CCM"
    When the nurse logs a "External Audio Call" communication of 2 minutes on "RPM" against the patient
    And the nurse logs a "External Audio Call" communication of 3 minutes on "CCM" against the patient
    And the admin generates the Time Tracking Report for "the reference clinic"
    Then the seeded patient should be listed in the Time Tracking Report
    And the seeded patient's sessions should show the "RPM" and "CCM" Programs
    When the admin deactivates the "RPM" program for that patient
    And the admin generates the Time Tracking Report for "the reference clinic"
    Then the seeded patient should be listed in the Time Tracking Report
    And the seeded patient's Programs should no longer show "RPM" but still show "CCM"
    And the seeded patient's sessions should no longer show the "RPM" Program but still show "CCM"

  @Smoke
  Scenario: Verify that a patient whose only activity is on a deactivated program is no longer listed in the Time Tracking Report
    Given the admin adds a patient with "RPM, CCM"
    When the nurse logs a "External Audio Call" communication of 2 minutes on "RPM" against the patient
    And the admin generates the Time Tracking Report for "the reference clinic"
    Then the seeded patient should be listed in the Time Tracking Report
    When the admin deactivates the "RPM" program for that patient
    And the admin generates the Time Tracking Report for "the reference clinic"
    Then the seeded patient should not be listed in the Time Tracking Report

  @Smoke
  Scenario: Verify that a patient appears in the Time Tracking Report only once a communication is logged for them
    Given the admin adds a patient with "RPM"
    When the admin generates the Time Tracking Report for "the reference clinic"
    Then the seeded patient should not be listed in the Time Tracking Report
    When the nurse logs a "External Audio Call" communication of 5 seconds against the patient
    And the admin generates the Time Tracking Report for "the reference clinic"
    Then the seeded patient should be listed in the Time Tracking Report

  @Smoke
  Scenario: Verify that a patient appears in the Time Tracking Report only once they are monitored
    Given the admin adds a patient with "RPM"
    And the Nurse is logged in and navigated to the Monitoring Page
    When the admin generates the Time Tracking Report for "the reference clinic"
    Then the seeded patient should not be listed in the Time Tracking Report
    When the nurse monitors each enrolled program's care codes
    And the nurse navigates away from the patient's monitoring page
    And the admin generates the Time Tracking Report for "the reference clinic"
    Then the seeded patient should be listed in the Time Tracking Report
