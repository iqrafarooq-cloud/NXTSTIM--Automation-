# Ported from testData/Testiny-export-Testcases-NXTSTIM-...csv, "Admin >
# Monitoring > Dashboard- monitoring > Communication" folder and its
# "Search & Filters", "Sort By", "Pagination", "Date Filter" and "Add
# Communication Button" sub-folders (testcase_id 5645-5683) — the
# Communications tab's own GRID behaviour (search/filter/sort/pagination/
# date-filter) and its Add Communication modal's field-level rules. Distinct
# from Monitoring_Nurse.feature's existing "nurse adds/deletes a
# communication" scenarios, which exercise addCommunication()/
# deleteCommunication() as plain CRUD rather than the grid's own controls or
# the form's dropdown option sets.
#
# Written from the ADMIN perspective.
#
# Deliberately collapsed as duplicates:
#   - 5680 and 5683 ("valid submission saves the entry" / "success toast
#     shown") are the same happy-path claim — one scenario below.
#   - 5664/5665, "Next disabled on last page" / "Previous disabled [when on]
#     the last page" — the SECOND case's own steps say "navigate to the last
#     page... observe Previous", which is a copy-paste of the first case
#     (Previous is disabled on the FIRST page, not the last — the identical
#     error repeats verbatim in the Forms and Past Program pagination
#     buckets too, so it reads as a copy-paste bug in the source sheet, not
#     a real requirement). Written below as intended: Previous disabled on
#     page 1, Next disabled on the last page.
#
# CONFIRMED LIVE (screenshots, 2026-08-12): the table columns, the "Total
# Communications" count badge, the search-by field selector (a button whose
# own label IS the selected field — Communication Type, Billable Service,
# Ticket Number, Communication Date or Date Uploaded — beside a text input
# whose placeholder tracks it, the same shape UsersPage's own Search By
# control already uses for /users), and the Filters popover (a single
# "Communication Type" category offering 5 checkboxes — External Audio Call,
# In-Person, and the three Support Outreach variants — plus a "Select All"
# convenience checkbox and an Apply button). All of those are implemented for
# real below. Pagination reuses MonitoringPage's already best-guess pagination
# helpers against whichever grid is currently on screen (same shared MUI
# DataGrid footer used throughout this app) - real, not TODO. The Add
# Communication form scenarios are real: they build on
# addCommunication()/openAddCommunicationForm()/getCommunicationFormFieldOptions(),
# all confirmed-live or direct extensions of confirmed-live code.
#
# CONFIRMED LIVE (screenshot + probe, 2026-08-16): Sort By opens a radio
# popover with exactly 4 options - "Time: Asc", "Time: Desc", "Date Uploaded:
# Oldest to Newest", "Date Uploaded: Newest to Oldest" (auto-applies on
# selection, no Apply button). This CORRECTS the Sort By Examples below,
# which previously guessed "Time: Ascending/Descending" and "Date Uploaded:
# Oldest/Newest First" - those exact strings were never confirmed live and
# didn't match. Select Date opens a plain (non-radio) menu with exactly the
# 4 options the Date Filter Examples already guessed - "This Week", "Last
# Week", "Current Month", "Last 30 Days" - so no correction was needed there.
# Both are implemented for real below; the underlying column each Sort By
# option orders by, and the exact week-start convention "This Week"/"Last
# Week" use, are still best-guess (see the NOTE comments on
# verifyCommunicationsSortedBy/dateFilterRange in MonitoringPage.ts).
#
# CORRECTION (live run, 2026-08-16): the modal-title scenario and the
# dropdown-options Outline were both missing the patient/monitoring-detail/
# Communications-tab Given/When steps every other scenario here has, so
# `openAddCommunicationForm()` was looking for the "Add Communication"
# button on the bare Monitoring LIST page, where it never exists - a
# guaranteed permanent failure unrelated to any app behavior. Fixed by
# adding the same Given/When chain the other Add Communication scenarios
# already use.
#
# CORRECTION (live probe + user decision, 2026-08-16): the live Add Communication form no longer
# has an "isTimeLoggedToPatientProfile" / "Log Time from Patient Profile" field at all - confirmed
# via full DOM inspection of the modal, scrolled, every [name]/input element read twice. Per the
# user's explicit call ("assume it's gone for good, update the suite"), removed: the
# isTimeLoggedToPatientProfile dropdown-options Example below, "log-time" from the empty-form
# validation scenario's expected fields, and the field-selection code in
# MonitoringPage.addCommunication()/areAddCommunicationRequiredFieldsVisible(). NOT resolved here,
# and flagged separately: whether a submitted communication now credits the selected program's
# monitoring timer automatically, never does, or via some other path is UNCONFIRMED - the entire
# care-code timer-injection mechanism (CLAUDE.md's "Care-code monitoring" section, `monitorCarePlan()`
# in this same file) rested on that field's "Yes" option and may need a larger redesign once that's
# verified live.
#
# CORRECTION (live probe, 2026-08-16): the modal-title scenario surfaced a second, previously
# masked bug once the missing Given/When steps above were fixed - `addCommunicationFormTitleIncludes()`
# read `.custom-body-wrapper` (the fields-only wrapper), but the dialog's title ("Add External
# Communication") lives in a sibling `.header-container` div, never inside the body wrapper.
# Fixed by adding `addCommunicationDialog()` (the whole `.MuiDialog-paper` card) and reading the
# title off that instead.
#
# CORRECTION (live probe, 2026-08-16): the "search by Ticket Number" search-field Outline example
# read back a newly-created communication's own Ticket Number to search by it, but no communication
# this suite creates ever set one, so the grid always rendered "-" - not a real, searchable value.
# Fixed by adding `AddCommunicationInput.ticketNumber` (filled by addCommunication() when given) and
# having `addUniqueAdminCommunication()` generate a real unique one.
#
# CONFIRMED APP DEFECT (live probe, 2026-08-16): the Ticket Number field's own helper text reads
# "can only contain letters, numbers, spaces, hyphens, and slashes", but a hyphen ANYWHERE in the
# value marks the field invalid and disables the whole form's submit button - tested 6 values,
# every one with a hyphen failed regardless of position, every one without passed. The generated
# ticket number therefore strips the UUID's own hyphens rather than embedding them.
#
# CORRECTION (live probe, 2026-08-16): the empty-form validation scenario assumed this app shows
# per-field inline errors after an attempted submit. It does not - the "Add Communication" button
# is a native `disabled` element the entire time the form is invalid (same disabled-until-valid
# pattern this repo already documents for RBAC's "Save Changes"), so no click - forced or not - ever
# reaches a submit handler, and zero error nodes ever render. Reworked the scenario/step to assert
# the actual mechanism: the submit button stays disabled while the form is empty.
#
# CORRECTION (live probe, 2026-08-16): a run where 10 scenarios failed on "no communications are
# shown" turned out to be TWO test-side defects, not app defects - a probe confirmed every search
# field and the type filter return the right row:
#   1. A REFETCH RACE. Measured on the live grid: after a search or a clear, the Communications grid
#      empties to 0 rows and repopulates 1-5s later, outlasting the page object's own post-action
#      wait ("Communication Type" search read 0 rows immediately, 1 row four seconds later; same for
#      clearing). The one-shot reads were landing inside that empty window and blaming the app.
#      Every affected Then step now retries via expect().toPass() per CLAUDE.md's async-retry rule.
#   2. NO SEEDED DATA. The type-filter scenarios filtered a freshly created patient's EMPTY grid, so
#      "only communications of type X should be shown" could never pass. They now seed a
#      communication of the very type they filter by, via a new
#      `AddCommunicationInput.communicationType` (matched EXACTLY, since the five type labels
#      overlap - "Support Outreach - Answered, Solved" vs "... Answered, Not Solved" - exactly the
#      substring trap CLAUDE.md warns about).
# The pagination scenario failed for the same no-data reason but cannot be fixed by seeding: it
# would need 20+ communications at ~25s each. It now asserts the control's rule (Next is enabled IFF
# the rows do not fit on one page) instead of assuming a second page exists.
Feature: Monitoring Communications Tab

    Background:
        Given the Admin is logged in and navigated to the Monitoring Page

    @Smoke
    Scenario: Verify that the Communications table shows the expected columns and an accurate total count
        Given there exists a patient with care plans
        When the admin opens that patient's monitoring detail view
        And the admin opens the "Communications" monitoring detail tab
        Then the Communications table should show columns for Communication Type, Billable Service, Ticket Number, Communication Date, Time of Call, Date Uploaded, Time & Duration and Comments
        And the total communications count shown above the table should match the number of rows

    @Smoke
    Scenario: Verify that the Communications search field dropdown offers every searchable field
        Given there exists a patient with care plans
        When the admin opens that patient's monitoring detail view
        And the admin opens the "Communications" monitoring detail tab
        Then the Communications search field dropdown should offer "Communication Type; Billable Service; Ticket Number; Communication Date; Date Uploaded"

    # Each row searches by a different field, using that field's OWN value read back off a
    # communication this scenario just created (rather than a hardcoded guess at, say, the exact
    # date format the search expects) — see CLAUDE.md on not asserting against incidental/assumed
    # live data.
    @Smoke
    Scenario Outline: Verify that the Communications tab search finds entries by "<field>"
        Given there exists a patient with care plans
        When the admin opens that patient's monitoring detail view
        And the admin opens the "Communications" monitoring detail tab
        And the admin adds a communication
        And the admin searches the Communications table by "<field>" for that communication's own value
        Then only communications matching that value should be shown
        And the newly added communication should be visible in the Communications table

        Examples:
            | field               |
            | Communication Type  |
            | Billable Service    |
            | Ticket Number       |
            | Communication Date  |
            | Date Uploaded       |

    # Split out of the search Outline above, which used to assert the narrowed result AND then the
    # restored one. Clearing is its own behaviour, so it gets its own scenario - with the same
    # Examples table, because what is being cleared is a search applied on that specific field.
    #
    # "only communications matching that value should be shown" is kept here as an And PRECONDITION
    # (not a second Then): it is the only thing that waits out the measured 1-5s Communications
    # refetch, so without it the clear can be typed while the search request is still in flight and
    # "shown again" would be read against a grid the search had not yet narrowed.
    @Smoke
    Scenario Outline: Verify that clearing a Communications tab search by "<field>" shows every communication again
        Given there exists a patient with care plans
        When the admin opens that patient's monitoring detail view
        And the admin opens the "Communications" monitoring detail tab
        And the admin adds a communication
        And the admin searches the Communications table by "<field>" for that communication's own value
        And only communications matching that value should be shown
        And the admin clears the Communications table search
        Then every communication should be shown again

        Examples:
            | field               |
            | Communication Type  |
            | Billable Service    |
            | Ticket Number       |
            | Communication Date  |
            | Date Uploaded       |

    # Seeds a communication OF THE TYPE it then filters by. Without that the scenario filtered a
    # freshly created patient's empty Communications grid and failed on "no communications shown" -
    # a hole in the test's own setup, not a filter defect (see the header CORRECTION note).
    @Smoke
    Scenario Outline: Verify that the Communications tab's type filter narrows the list to "<type>"
        Given there exists a patient with care plans
        When the admin opens that patient's monitoring detail view
        And the admin opens the "Communications" monitoring detail tab
        And the admin adds a communication of type "<type>"
        And the admin filters the Communications table by communication type "<type>"
        Then only communications of type "<type>" should be shown

        Examples:
            | type                                    |
            | External Audio Call                     |
            | In-Person                               |
            | Support Outreach - Answered, Not Solved |
            | Support Outreach - Answered, Solved     |
            | Support Outreach - No Answer            |

    # Split out of the filter Outline above (which asserted the narrowed list AND then the restored
    # one). "only communications of type ... should be shown" is kept as an And PRECONDITION for the
    # same reason the search-clearing scenario keeps its own: it is the retry that waits out the
    # measured 1-5s Communications refetch, so clearing without it can race the filter request.
    @Smoke
    Scenario Outline: Verify that clearing the Communications tab's "<type>" type filter shows every communication again
        Given there exists a patient with care plans
        When the admin opens that patient's monitoring detail view
        And the admin opens the "Communications" monitoring detail tab
        And the admin adds a communication of type "<type>"
        And the admin filters the Communications table by communication type "<type>"
        And only communications of type "<type>" should be shown
        And the admin clears the Communications table filter
        Then every communication should be shown again

        Examples:
            | type                                    |
            | External Audio Call                     |
            | In-Person                               |
            | Support Outreach - Answered, Not Solved |
            | Support Outreach - Answered, Solved     |
            | Support Outreach - No Answer            |

    # type is semicolon-separated here (not comma) for the same reason the Add Communication
    # dropdown Outline above uses semicolons — several type names contain commas of their own.
    @Smoke
    Scenario: Verify that the Communications tab's type filter supports selecting multiple types at once
        Given there exists a patient with care plans
        When the admin opens that patient's monitoring detail view
        And the admin opens the "Communications" monitoring detail tab
        And the admin adds a communication of type "External Audio Call"
        And the admin adds a communication of type "In-Person"
        And the admin filters the Communications table by communication type "External Audio Call; In-Person"
        Then only communications of type "External Audio Call; In-Person" should be shown

    @Smoke
    Scenario Outline: Verify that the Communications tab Sort By "<option>" orders the rows correctly
        Given there exists a patient with care plans
        When the admin opens that patient's monitoring detail view
        And the admin opens the "Communications" monitoring detail tab
        And the admin sorts the Communications table by "<option>"
        Then the Communications table rows should be sorted by "<option>"

        Examples:
            | option                           |
            | Time: Asc                        |
            | Time: Desc                       |
            | Date Uploaded: Oldest to Newest  |
            | Date Uploaded: Newest to Oldest  |

    # Asserts the pagination controls' RULE rather than assuming a second page exists. This
    # scenario's patient is created moments earlier, so its Communications grid can never fill a
    # 20-row page - the old "go to the next page" step clicked a permanently-disabled control and
    # burned its whole 30s action timeout every run (see the header CORRECTION note).
    @Smoke
    Scenario: Verify that the Communications tab pagination controls work correctly
        Given there exists a patient with care plans
        When the admin opens that patient's monitoring detail view
        And the admin opens the "Communications" monitoring detail tab
        And the admin adds a communication
        And the admin sets the monitoring table rows per page to "20"
        Then the monitoring table should display at most "20" rows
        And the previous-page control should be disabled on the first page
        And the next-page control should be enabled only if the rows do not fit on one page

    @Smoke
    Scenario Outline: Verify that the Communications tab date filter "<option>" narrows the list correctly
        Given there exists a patient with care plans
        When the admin opens that patient's monitoring detail view
        And the admin opens the "Communications" monitoring detail tab
        And the admin selects the "<option>" date filter option
        Then only communications from "<option>" should be shown

        Examples:
            | option        |
            | This Week     |
            | Last Week     |
            | Current Month |
            | Last 30 Days  |

    @Smoke
    Scenario: Verify that Add Communication opens a modal titled "Add External Communication" showing every required field
        Given there exists a patient with care plans
        When the admin opens that patient's monitoring detail view
        And the admin opens the "Communications" monitoring detail tab
        And the admin opens the Add Communication form
        Then the Add Communication form should be titled "Add External Communication"
        And the Add Communication form should show every required field

    @Smoke
    Scenario Outline: Verify that the Add Communication form's "<field>" dropdown offers the expected options
        Given there exists a patient with care plans
        When the admin opens that patient's monitoring detail view
        And the admin opens the "Communications" monitoring detail tab
        And the admin opens the Add Communication form
        Then the "<field>" dropdown should offer "<expectedOptions>"

        # expectedOptions is semicolon-separated (not comma) because the Communication
        # Type options themselves contain commas ("Support Outreach - Answered, Not Solved").
        Examples:
            | field             | expectedOptions                                                                                              |
            | communicationType | External Audio Call; In-Person; Support Outreach - Answered, Not Solved; Support Outreach - Answered, Solved; Support Outreach - No Answer |
            | billableService   | RPM; None                                                                                                    |
            | durationUnit      | Minutes; Seconds                                                                                             |

    @Smoke
    Scenario: Verify that clicking Cancel on the Add Communication form discards it without saving
        Given there exists a patient with care plans
        When the admin opens that patient's monitoring detail view
        And the admin opens the "Communications" monitoring detail tab
        And the admin opens the Add Communication form
        And the admin cancels the Add Communication form
        Then the Add Communication form should be closed
        And no new communication should have been added

    @Smoke
    Scenario: Verify that the Add Communication form's submit button stays disabled while every field is blank
        Given there exists a patient with care plans
        When the admin opens that patient's monitoring detail view
        And the admin opens the "Communications" monitoring detail tab
        And the admin opens the Add Communication form
        Then the Add Communication form's submit button should be disabled

    @Smoke
    Scenario: Verify that a valid Add Communication submission saves the entry and shows a success toast
        Given there exists a patient with care plans
        When the admin opens that patient's monitoring detail view
        And the admin opens the "Communications" monitoring detail tab
        And the admin adds a communication
        Then the newly added communication should be visible in the Communications table
        And a "Communication added successfully" toast should be shown
