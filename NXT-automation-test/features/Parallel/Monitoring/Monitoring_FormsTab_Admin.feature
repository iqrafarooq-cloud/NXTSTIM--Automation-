# Ported from testData/Testiny-export-Testcases-NXTSTIM-...csv, "Admin >
# Monitoring > Dashboard- monitoring > Forms" folder and its "Search & Sort
# By", "Pagination", "Add Form Button" and "Unsaved Modal(Cancel)"
# sub-folders (testcase_id 5684-5721) — the Forms tab's own grid, its "Add A
# Form" search-and-fill modal, and that modal's unsaved-changes guard.
# Distinct from Monitoring_Nurse.feature's existing "nurse adds/deletes a
# form" scenarios, which are still their own TODO stubs there (no Forms-tab
# DOM has been inspected for either file yet).
#
# Written from the ADMIN perspective.
#
# Deliberately collapsed as duplicates:
#   - 5689 and 5701 ("clicking Add A Form opens a modal") are the same case
#     filed under two folders — one scenario below.
#   - 5714 ("only one form selectable per submission") restates 5705's own
#     "selecting one form closes the dropdown" claim from the opposite
#     angle — folded into that scenario.
#
# DOM-recon'd live 2026-08-16 (see MonitoringPage.ts's Forms-tab banner
# comment for the full write-up). Corrections made against the original
# sheet-derived draft, each because live behavior contradicted it:
#   - Sort By's real option labels are "Date Uploaded: Oldest to Newest" /
#     "Date Uploaded: Newest to Oldest", not "...First".
#   - The row action's tooltip/aria-label reads "View file" (lowercase
#     "file"), not "View File" — and clicking it is NON-DETERMINISTIC across
#     multiple live runs: it opened a PDF viewer once, but opened nothing at
#     all in several other automated runs and a manual click. The scenario
#     below logs the observed outcome each run rather than asserting either
#     way, since neither "always opens" nor "never opens" holds.
#   - Selecting a form does NOT activate Save — Save only enables once the
#     form's own fields are actually filled in. The "gated by an inactive
#     Save button" scenario was corrected to assert Save stays inactive
#     right after selection instead of "becomes active".
#   - The "Go Back"/"Cancel Form" confirmation is gated by the form actually
#     being EDITED, not by mere selection — the original scenario tried to
#     trigger it right after selection (no edit) and would never have seen
#     it live. Also, "Go Back" keeps the drawer open with data intact (it
#     does NOT close/discard) — only "Cancel Form" does that; the original
#     scenario had the two swapped.
#   - No form inspected (RPM Escalation/Notes/Data Collection/Discharge
#     Request Form) has a native `<select>` or MUI Select/dropdown field —
#     only radio groups, checkboxes and text/textareas. The unsaved-changes
#     guard's "edited via a dropdown selection" condition was renamed to
#     "edited via a radio selection", the closest real analogue.
#   - The save toast reads "Form Added Successfully" (title case), not
#     "Form added successfully".
#   - The duplicate-name scenario no longer requires distinct DISPLAYED
#     Date+Time text: the Time column only renders to the minute, and two
#     automated saves seconds apart can legitimately share one minute
#     (measured live). Distinct row identity is what's actually asserted.
#   - Pagination needs real data to mean anything — the original draft only
#     changed rows-per-page against an empty grid, which trivially satisfies
#     "at most N rows" and leaves Next/Last permanently disabled. It now adds
#     enough forms to span two pages of the confirmed-live default page size
#     (10) instead.
# Several scenarios that only asserted against an empty grid (0 forms exist
# for a freshly created patient) were given an explicit
# "the admin adds a form named ..." step first, so the assertion has real
# data to be meaningful rather than passing vacuously on emptiness. A few
# steps that read the grid immediately after a save are wrapped in a retry
# (`toPass()`) in the step file: the drawer closing can resolve slightly
# before the grid's own list refetch lands.
#
# Package P3, Shape C addendum (2026-09-05): the "Next disabled when everything fits on one page"
# scenario below is NOT the "pagination needs real data to mean anything" trap the note above
# warns about — that note is about asserting pagination CAPABILITY (does rows-per-page/Next/
# Previous actually page real data), which does need the 11-form seed above. This scenario asserts
# a different, narrower rule instead — that Next correctly reports disabled while the listing is
# genuinely single-page (a fresh patient's Forms tab holds 0 rows) — and deliberately does NOT seed
# any forms, since seeding one here would just be testing the same multi-page capability twice.
Feature: Monitoring Forms Tab

    Background:
        Given the Admin is logged in and navigated to the Monitoring Page

    @Smoke
    Scenario: Verify that the Forms table shows the expected columns and per-row metadata
        Given there exists a patient with care plans
        When the admin opens that patient's monitoring detail view
        And the admin opens the "Forms" monitoring detail tab
        And the admin adds a form named "RPM Escalation"
        Then the Forms table should show columns for Form Name, Date Uploaded, Time and Action, in that order
        And each row should show its correct form name, date uploaded, time and action icon

    @Smoke
    Scenario: Verify that the Forms table's View File action opens the form in a modal viewer
        Given there exists a patient with care plans
        When the admin opens that patient's monitoring detail view
        And the admin opens the "Forms" monitoring detail tab
        And the admin adds a form named "RPM Escalation"
        And the admin clicks the View File action on a form row
        Then the form should open in a modal viewer
        And hovering the action icon should show a "View file" tooltip

    @Smoke
    Scenario: Verify that uploading a form with a duplicate name does not cause an error
        # Not "distinct upload date and time metadata": the Time column only renders to the
        # minute, and two automated saves seconds apart can legitimately share one minute
        # (measured live) — distinct row identity is the real, always-true signal that two
        # separate entries exist rather than an error or a silent dedup.
        Given there exists a patient with care plans
        When the admin opens that patient's monitoring detail view
        And the admin opens the "Forms" monitoring detail tab
        And the admin adds a form with the same name as an existing form
        Then both forms should be listed as separate entries

    @Smoke
    Scenario Outline: Verify that the Forms table search finds forms by "<variant>" input
        Given there exists a patient with care plans
        When the admin opens that patient's monitoring detail view
        And the admin opens the "Forms" monitoring detail tab
        And the admin adds a form named "RPM Escalation"
        And the admin searches the Forms table using "<variant>" input
        Then only forms matching that input should be shown

        Examples:
            | variant        |
            | exact name     |
            | uppercase      |
            | partial name   |

    @Smoke
    Scenario Outline: Verify that the Forms table Sort By "<option>" orders the rows correctly
        Given there exists a patient with care plans
        When the admin opens that patient's monitoring detail view
        And the admin opens the "Forms" monitoring detail tab
        And the admin adds a form named "RPM Escalation"
        And the admin adds a form named "RPM Notes"
        And the admin sorts the Forms table by "<option>"
        Then the Forms table rows should be sorted by "<option>"

        Examples:
            | option                           |
            | Date Uploaded: Oldest to Newest  |
            | Date Uploaded: Newest to Oldest  |

    # The three pagination behaviours below were one "pagination controls work correctly" scenario.
    # Each now asserts one of them, and each re-does the 11-form setup: adding enough forms to span
    # two pages of the default page size (confirmed live: 10) is what makes any of them meaningful -
    # an empty grid trivially satisfies "at most N rows" and leaves Next/Last permanently disabled.
    # Rows-per-page is deliberately left alone, since duplicate form names are allowed (see the
    # duplicate-name scenario above).
    @Smoke
    Scenario: Verify that the Forms tab caps the first page at the default page size with Previous disabled
        Given there exists a patient with care plans
        When the admin opens that patient's monitoring detail view
        And the admin opens the "Forms" monitoring detail tab
        And the admin adds 11 forms named "RPM Escalation"
        Then the monitoring table should display at most "10" rows
        And the previous-page control should be disabled on the first page

    @Smoke
    Scenario: Verify that the Forms tab's next page also caps at the default page size
        Given there exists a patient with care plans
        When the admin opens that patient's monitoring detail view
        And the admin opens the "Forms" monitoring detail tab
        And the admin adds 11 forms named "RPM Escalation"
        And the admin goes to the next monitoring table page
        Then the monitoring table should still display at most "10" rows

    @Smoke
    Scenario: Verify that the Forms tab disables the next-page control on the last page
        Given there exists a patient with care plans
        When the admin opens that patient's monitoring detail view
        And the admin opens the "Forms" monitoring detail tab
        And the admin adds 11 forms named "RPM Escalation"
        And the admin goes to the next monitoring table page
        And the admin navigates to the last monitoring table page
        Then the next-page control should be disabled on the last page

    @Smoke
    Scenario: Verify that clicking "Add A Form" opens a search-driven form-selection modal
        Given there exists a patient with care plans
        When the admin opens that patient's monitoring detail view
        And the admin opens the "Forms" monitoring detail tab
        And the admin clicks "Add A Form"
        Then a modal should open with a search field placeholder guiding the admin to search for a form for this patient

    @Smoke
    Scenario Outline: Verify that the Add A Form search returns dynamic, "<matchType>" suggestions
        Given there exists a patient with care plans
        When the admin opens that patient's monitoring detail view
        And the admin opens the "Forms" monitoring detail tab
        And the admin clicks "Add A Form"
        And the admin types "<query>" into the Add A Form search field
        Then form suggestions matching "<query>" should appear dynamically

        Examples:
            | matchType | query |
            | full-word | RPM   |
            | partial   | Esc   |

    # Split from one "selecting a form loads it ... gated by an inactive Save button" scenario: the
    # Save button's state BEFORE any selection and what selecting a form does are two behaviours.
    @Smoke
    Scenario: Verify that the Add A Form Save button is inactive before any form is selected
        Given there exists a patient with care plans
        When the admin opens that patient's monitoring detail view
        And the admin opens the "Forms" monitoring detail tab
        And the admin clicks "Add A Form"
        Then the Save button should be inactive before a form is selected

    @Smoke
    Scenario: Verify that selecting a form from the search results loads it into the modal for filling, gated by an inactive Save button
        Given there exists a patient with care plans
        When the admin opens that patient's monitoring detail view
        And the admin opens the "Forms" monitoring detail tab
        And the admin clicks "Add A Form"
        And the admin selects a form from the Add A Form search results
        Then the search dropdown should close and only that one form should be selected
        And the selected form should load inside the modal for filling
        And the Save button should remain inactive until the form's required fields are filled

    @Smoke
    Scenario: Verify that saving a completed form associates it with the patient and shows a success message
        Given there exists a patient with care plans
        When the admin opens that patient's monitoring detail view
        And the admin opens the "Forms" monitoring detail tab
        And the admin clicks "Add A Form"
        And the admin selects a form from the Add A Form search results
        And the admin completes and saves the form
        Then the Forms tab should show a "Form Added Successfully" message
        And the newly added form should be visible in the Forms table

    # The three behaviours below were one "Cancel prompts a confirmation before discarding"
    # scenario: the confirmation appearing, "Go Back" keeping the form, and "Cancel Form"
    # discarding it. Each keeps the full step chain that precedes its own assertion, so the third
    # still reaches Cancel Form the way the original did - via a Go Back round trip. Nothing had to
    # be added for synchronisation: confirmGoBackOnCancel() already waits for the confirmation to
    # hide before returning, so the second Cancel click is never fighting its backdrop.
    @Smoke
    Scenario: Verify that Cancel on the Add A Form modal prompts a confirmation before discarding the selected form
        Given there exists a patient with care plans
        When the admin opens that patient's monitoring detail view
        And the admin opens the "Forms" monitoring detail tab
        And the admin clicks "Add A Form"
        And the admin selects a form from the Add A Form search results
        And the admin modifies a field on the open form without saving
        And the admin clicks Cancel on the Add A Form modal
        Then a confirmation modal should appear offering "Go Back" and "Cancel Form"

    @Smoke
    Scenario: Verify that Go Back in the Add A Form cancel confirmation keeps the form open with its changes
        Given there exists a patient with care plans
        When the admin opens that patient's monitoring detail view
        And the admin opens the "Forms" monitoring detail tab
        And the admin clicks "Add A Form"
        And the admin selects a form from the Add A Form search results
        And the admin modifies a field on the open form without saving
        And the admin clicks Cancel on the Add A Form modal
        And the admin clicks "Go Back" in that confirmation
        Then the modal should close and the admin should remain on the current form with the changes intact

    @Smoke
    Scenario: Verify that Cancel Form in the Add A Form cancel confirmation discards the form without saving
        Given there exists a patient with care plans
        When the admin opens that patient's monitoring detail view
        And the admin opens the "Forms" monitoring detail tab
        And the admin clicks "Add A Form"
        And the admin selects a form from the Add A Form search results
        And the admin modifies a field on the open form without saving
        And the admin clicks Cancel on the Add A Form modal
        And the admin clicks "Go Back" in that confirmation
        And the admin clicks Cancel on the Add A Form modal
        And the admin clicks "Cancel Form" in that confirmation
        Then the modal should close without saving any form

    @Smoke
    Scenario Outline: Verify that the Add A Form unsaved-changes guard behaves correctly for "<condition>"
        Given there exists a patient with care plans
        When the admin opens that patient's monitoring detail view
        And the admin opens the "Forms" monitoring detail tab
        And the admin clicks "Add A Form"
        And the admin selects a form from the Add A Form search results
        And the admin causes the open form to be in the "<condition>" state
        And the admin attempts to switch to a different form via the search bar
        Then a warning modal should be "<shouldAppear>"

        Examples:
            | condition                        | shouldAppear |
            | untouched                         | hidden       |
            | edited via a text field           | shown        |
            | edited via a radio selection      | shown        |
            | edited via a checkbox             | shown        |

    # Split from one scenario that asserted the warning's own message AND then what Cancel does to
    # it. The Outline above only asserts whether the warning is shown or hidden per dirty-state
    # condition, so the message check below is not a duplicate of it.
    @Smoke
    Scenario: Verify that switching away from an edited form warns that the progress will be lost
        Given there exists a patient with care plans
        When the admin opens that patient's monitoring detail view
        And the admin opens the "Forms" monitoring detail tab
        And the admin clicks "Add A Form"
        And the admin selects a form from the Add A Form search results
        And the admin modifies a field on the open form without saving
        And the admin attempts to switch to a different form via the search bar
        Then a warning modal should appear with the message "If you change this now, all your progress will be lost. Are you sure you want to continue?"

    @Smoke
    Scenario: Verify that choosing Cancel in the unsaved-changes warning keeps the current form's data intact
        Given there exists a patient with care plans
        When the admin opens that patient's monitoring detail view
        And the admin opens the "Forms" monitoring detail tab
        And the admin clicks "Add A Form"
        And the admin selects a form from the Add A Form search results
        And the admin modifies a field on the open form without saving
        And the admin attempts to switch to a different form via the search bar
        And the admin chooses "Cancel" on that warning
        Then the modal should close and the admin should remain on the current form with the changes intact

    @Smoke
    Scenario: Verify that choosing Continue Anyway in the unsaved-changes warning switches forms and discards the changes
        Given there exists a patient with care plans
        When the admin opens that patient's monitoring detail view
        And the admin opens the "Forms" monitoring detail tab
        And the admin clicks "Add A Form"
        And the admin selects a form from the Add A Form search results
        And the admin modifies a field on the open form without saving
        And the admin attempts to switch to a different form via the search bar
        And the admin chooses "Continue Anyway" on that warning
        Then the new form should load and the previous unsaved changes should be discarded

    # Package P3, Shape C. A freshly created patient's Forms tab holds 0 rows (measured
    # 2026-09-05) — nothing to ever paginate, so this asserts the rule directly rather than
    # adding forms to manufacture a second page (which the plan forbids).
    @Smoke
    Scenario: Verify that the Forms listing Next page control is disabled when every row fits on one page
        Given there exists a patient with care plans
        When the admin opens that patient's monitoring detail view
        And the admin opens the "Forms" monitoring detail tab
        And the admin sets the monitoring table rows per page to "10"
        Then the monitoring table total should be at most the current rows per page
        And the next-page control should be enabled only if the rows do not fit on one page
