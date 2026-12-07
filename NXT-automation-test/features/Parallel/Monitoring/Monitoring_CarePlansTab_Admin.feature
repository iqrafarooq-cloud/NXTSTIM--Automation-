# Ported from testData/Testiny-export-Testcases-NXTSTIM-...csv, "Admin >
# Monitoring > Dashboard- monitoring > Care Plans" folder (testcase_id
# 5592-5615) — the Care Plans tab's own STATIC display (program selector,
# per-code fields, Treatment Summary, the treatment graph, and empty/error
# states). Distinct from Monitoring_Nurse.feature's care-code scenarios,
# which DRIVE a code to completion; this file verifies what the tab shows
# along the way, reusing the same confirmed-live
# MonitoringPage.readCareCodeObservations() those scenarios already rely on.
#
# Written from the ADMIN perspective.
#
# Deliberately collapsed as duplicates:
#   - 5601 ("checkmark shown for completed plans") restates 5598's own
#     completion-indicator claim — one scenario below.
#   - 5602-5605 (last body part used, most common program type, average
#     intensity, cumulative hours) are all "Treatment Summary" fields —
#     bundled into one scenario.
#   - 5606-5611 (graph trend lines, default month, month navigation, preset
#     dropdown, custom range, no-data message) are all the same treatment
#     graph widget, and 5612-5615 (no program selected / no care plans / no
#     treatment history / fetch-failure messages) are all empty/error states
#     for the same panel. DROPPED BY DECISION 2026-09-03: their scenarios had
#     already gone in an earlier reorganisation, the sheet's copy for them does
#     not exist in the build, and their orphaned step definitions were deleted.
#
# The program-switch, per-code field, completion-indicator and Eco AI Treatment Summary
# scenarios below ARE real: they reuse
# readCareCodeObservations() and verifyCompletionIndicatorShown(), both already confirmed live and
# exercised by Monitoring_Nurse.feature / Monitoring_AddProgramEntryPoint_Admin.feature.
#
# CORRECTIONS made 2026-09-03 while implementing the stubs below. Live DOM recon was not available,
# so these were read out of the app's own compiled bundle (index-DpZ68D94.js) - the selectors they
# imply are marked "NOTE: best-guess" in the page object, but the CONTRADICTIONS below are facts
# about what the build renders, not guesses:
#   1. THE TREATMENT SUMMARY'S REAL CAPTIONS ARE NOT THE SHEET'S. The build renders a section
#      headed "Eco AI Treatment Summary" holding four tiles, each a caption PAIR around one value:
#      "Last Device Use"/"Most Common", "Program"/"Most Common", "Cure Intensity"/"Average",
#      "Treatment Duration"/"Total". The sheet's wording (most-used body part, most common program
#      type, average intensity, cumulative treatment hours) matches none of them, so the Then step
#      was reworded to the captions the app actually paints. Note the values are never blank: the
#      app substitutes "-" / 0 / "0 minutes" when a patient has no recorded treatment data, so a
#      freshly created patient still renders all four tiles.
#   2. THE ADD-ON TOOLTIP IS NOT ON THIS TAB, and the scenario that asserted it here could never
#      have passed. The "Add-on for extended monitoring tied to 99457"/"...99490" tooltip is
#      rendered only by the monitoring GRID's Care Codes drawer, whose card wraps the code title in
#      a `.code-title-container` beside the tooltip; this tab's card renders a bare `p.code-title`
#      and no tooltip at all. The assertion moved to its own scenario in
#      Monitoring_GridColumnsAndDetails_Admin.feature, next to that drawer's other scenarios, and
#      this file's completion-indicator scenario was renamed to drop it.
#   3. THE ECO AI SUMMARY AND THE TREATMENT GRAPH ARE RPM/RTM-ONLY. Both live inside one
#      `["RPM","RTM"].includes(selectedProgram)` branch, so neither renders on a CCM/PCM/BHI
#      program tab - it is not a "no data" state, there is nothing there to assert.
Feature: Monitoring Care Plans Tab

    Background:
        Given the Admin is logged in and navigated to the Monitoring Page

    # One behaviour per scenario: the former single "switching the program selector updates the
    # Care Plans list" scenario asserted RPM's codes and then BHI's, so it is an Outline over the
    # program now. The patient is still created with BOTH programs in every row, because the
    # detail view defaults to the FIRST enrolled program (RPM - confirmed live), which is what
    # makes the "BHI" row a real switch away from that default. The "RPM" row's own toggle click
    # is the already-tolerated no-op selectCarePlan() documents.
    @Smoke
    Scenario Outline: Verify that selecting the "<program>" program tab lists only that program's own care codes
        Given the admin adds a patient with "RPM, BHI"
        When the admin opens the newly added patient's monitoring detail view
        And the admin opens the "Care Plans" monitoring detail tab
        And the admin selects the "<program>" program tab
        Then the Care Plans tab should list only "<program>"'s own billing codes

        Examples:
            | program |
            | RPM     |
            | BHI     |

    @Smoke
    Scenario: Verify that each care code row shows its CPT code, Days Remaining and Interaction fields
        Given the admin adds a patient with "RPM"
        When the admin opens the newly added patient's monitoring detail view
        And the admin opens the "Care Plans" monitoring detail tab
        And the admin selects the "RPM" program tab
        Then every accruing care code row should show a CPT code and either a Days Remaining or Time Remaining field

    # Confirmed live via the same dual-role (admin adds BHI, nurse monitors it to completion) flow
    # Monitoring_AddProgramEntryPoint_Admin.feature already proves out - BHI's single open-ended
    # code (99484) completes from one monitorCarePlan() injection, and
    # MonitoringPage.verifyCompletionIndicatorShown() reads the confirmed-live div.completed-badge.
    #
    # The add-on-tooltip assertion that used to hang off this scenario as a second `And` is GONE
    # from this file - see CORRECTION 2 in the header.
    @Smoke
    Scenario: Verify that a completed care code shows a visual completion indicator
        Given the admin adds a patient with "BHI"
        And the Nurse is logged in and navigated to the Monitoring Page
        And the nurse monitors each enrolled program's care codes
        When the admin opens that patient's monitoring detail view
        And the admin opens the "Care Plans" monitoring detail tab
        Then a completed care code should show a visual completion indicator, such as a checkmark or progress bar

    # The RPM/RTM gating in CORRECTION 3 is why this scenario enrols RPM: on a CCM/PCM/BHI tab the
    # section does not render at all, and the check would be asserting the app is broken when it is
    # behaving exactly as built.
    @Smoke
    Scenario: Verify that the Care Plans tab shows the Eco AI Treatment Summary metrics
        Given the admin adds a patient with "RPM"
        When the admin opens the newly added patient's monitoring detail view
        And the admin opens the "Care Plans" monitoring detail tab
        And the admin selects the "RPM" program tab
        Then the Eco AI Treatment Summary should show Last Device Use, Most Common Program, Average Cure Intensity and Total Treatment Duration
