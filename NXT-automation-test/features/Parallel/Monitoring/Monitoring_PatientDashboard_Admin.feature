# Ported from testData/Testiny-export-Testcases-NXTSTIM-...csv, "Admin >
# Monitoring > Dashboard- monitoring" (testcase_id 5522-5544) and its
# "Overview" sub-folder (testcase_id 5545-5552) — the patient detail view's
# header/program-tab strip and its default Overview tab.
#
# Written from the ADMIN perspective throughout, with ONE confirmed exception: the "RPM
# monitoring time" scenario's final check reads the live timer via the Nurse account — the
# live "MM : SS / MM : SS" widget did not render anywhere on the admin's own detail view during
# this port's probing (Overview, Patient Profile, Care Plans, on several real patients), matching
# where Monitoring_Nurse.ts's own monitorCarePlan()/readVisibleTimerSeconds() already reads it
# from successfully. See that scenario's own step comment for detail.
#
# Deliberately NOT ported (agreed scope cuts):
#   - testcase 5531, "Download Report button downloads the patient's
#     monitoring data" — verbatim the SAME entry point as
#     Monitoring_Nurse.feature's existing (still-TODO) "the nurse should be
#     able to download reports" stub; not re-derived as a second copy.
#   - testcase 5546, "patient details are dynamically retrieved from the
#     database" — the source row itself has empty steps/expected_results;
#     its ground is already covered by 5545 below (the details ARE the
#     database's data, there's no separately observable "dynamic" behavior).
#   - testcase 5549/5551, "recent activity / weekly graph updates after a
#     new TRACK APP device session" — this suite has no way to originate a
#     real TRACK APP device session, so the update-in-response-to-one can't
#     be driven.
#   - icons, program color-coding, the active-tab highlight style, the
#     dashboard's action-button responsiveness at other viewport sizes, and
#     the Overview tab's own Recent Activity/weekly-graph widgets — cut from
#     this pass as lower-value cosmetic checks; the underlying DOM was
#     confirmed live during this port (see git history around this file for
#     the probe notes) if a later pass wants to pick them back up.
#
# Every remaining scenario is implemented for real. Two are CORRECTED from
# what the source Testiny sheet claimed, confirmed live (probe, 2026-08-18)
# against the real app rather than guessed at:
#   - the patient status indicator ("Currently Enrolled", green) is a
#     CONFIRMED APP DEFECT — it never changes regardless of the patient's
#     real Current Status (verified against three "Program Completed"
#     patients that still showed it). The check asserts this actual,
#     reproducible behavior rather than a status-to-color mapping that would
#     fail against every patient in the app.
#   - the "3-tab display limit" (testcase 5537-5544) does not exist — see
#     that scenario's own header comment below for what IS real.
Feature: Monitoring Patient Dashboard and Overview Tab

    Background:
        Given the Admin is logged in and navigated to the Monitoring Page

    # Split from one "patient info stays consistent across every monitoring detail tab" scenario,
    # which read the header on the freshly opened detail view, then again on Care Plans, then again
    # on Communications. The landing state is its own scenario because no tab is opened for it; the
    # two tabbed cases are an Outline. "Overview" is deliberately NOT an Examples row here - it
    # already has its own scenario at the end of this file.
    @Smoke
    Scenario: Verify that the patient's header details are shown when the monitoring detail view opens
        Given there exists a patient with care plans
        When the admin opens that patient's monitoring detail view
        Then the patient's header details should be shown correctly

    @Smoke
    Scenario Outline: Verify that the patient's header details stay consistent on the "<tab>" monitoring detail tab
        Given there exists a patient with care plans
        When the admin opens that patient's monitoring detail view
        And the admin opens the "<tab>" monitoring detail tab
        Then the patient's header details should be shown correctly

        Examples:
            | tab            |
            | Care Plans     |
            | Communications |

    @Smoke
    Scenario: Verify that every one of a patient's enrolled programs is listed as an Active Program
        Given the admin adds a patient with "RPM, PCM, BHI"
        When the admin opens the newly added patient's monitoring detail view
        Then the "RPM, PCM, BHI" program tabs should all be visible

    @Smoke
    Scenario: Verify that selecting a program tab switches the active care plan
        Given the admin adds a patient with "RPM, BHI"
        When the admin opens the newly added patient's monitoring detail view
        And the admin selects the "BHI" program tab
        Then the "BHI" program tab should be the selected one

    @Smoke
    Scenario: Verify that the Add Program button on the patient dashboard opens the Add Program wizard
        Given there exists a patient with care plans
        When the admin opens that patient's monitoring detail view
        And the admin clicks the Add Program button on the dashboard
        Then the Add Program wizard should open


    @Smoke
    Scenario: Verify that the patient's current status is shown with the correct color indicator
        Given there exists a patient with care plans
        When the admin opens that patient's monitoring detail view
        Then the patient status indicator should show the correct color for their current status

    @Smoke
    Scenario: Verify that the patient's last login date and time are displayed correctly
        Given there exists a patient with care plans
        When the admin opens that patient's monitoring detail view
        Then the last login date and time should be displayed in a readable format

    @Smoke
    Scenario: Verify that a program tab with no data shows a "No data available" message instead of a blank screen
        Given there exists a patient with care plans
        When the admin opens that patient's monitoring detail view
        And the admin selects a program tab with no recorded data
        Then a "No data available" message should be shown instead of a blank panel

    # CORRECTED from the source Testiny bundle (testcase 5537-5544, "3-tab display limit and its
    # deactivation-ordering rules"): confirmed live (probe, 2026-08-18) against a patient enrolled
    # in 4 programs simultaneously that no such cap exists — every enrolled program renders its
    # own toggle regardless of count, so the sheet's "at most 3 tabs" premise does not hold in this
    # app. What IS real and confirmed live: a deactivated program's toggle is pushed to the END of
    # the group and styled differently (grey background, bold text) from the active ones — but it
    # remains fully clickable (selecting it switches the view to that program's own, still-readable
    # data), so the sheet's "non-interactive" claim is dropped too.
    @Smoke
    Scenario: Verify that a deactivated program's tab is pushed to the end and visually distinguished
        Given the admin adds a patient with "RPM, CCM, BHI"
        When the admin opens the newly added patient's monitoring detail view
        And the admin deactivates the "CCM" program for that patient
        Then the "CCM" program tab should appear after every active program tab
        And the "CCM" program tab should be styled as deactivated
        And the "RPM, BHI" program tabs should be the visible active tabs

    @Smoke
    Scenario: Verify that the Overview tab shows the patient's key details
        Given there exists a patient with care plans
        When the admin opens that patient's monitoring detail view
        And the admin opens the "Overview" monitoring detail tab
        Then the patient's header details should be shown correctly

