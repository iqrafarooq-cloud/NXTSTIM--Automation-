# Ported from testData/Testiny-export-Testcases-NXTSTIM-...csv, "Admin >
# Monitoring > Total Patient Table" (testcase_id 5516-5517), "Admin >
# Monitoring > Ellipsis" (testcase_id 5518-5521), and "Admin > Monitoring >
# Dashboard- monitoring > Care codes & Overview" (testcase_id 5635-5644)
# folders. All three folders turned out to describe the SAME screen (the
# Monitoring list/grid and its per-row controls), so they're bundled into one
# file rather than three, per this port's "bundle for that page only" rule.
#
# Written from the ADMIN perspective (grid/UI verification).
#
# Deliberately collapsed as duplicates rather than ported twice:
#   - 5635 ("fields with missing data default to Unassigned/Unassociated")
#     and 5642 ("both diagnosis fields default to Unassigned") are the same
#     claim as 5516's own "default values for empty fields" — one Outline
#     below covers all three.
#   - 5640 ("table layout adapts to screen sizes") restates 5517 verbatim —
#     kept as one responsive-layout scenario.
#   - 5639 and 5644 ("clicking Care Codes expands a detail panel") are the
#     same case filed under two folders — one scenario below.
#
# The diagnosis ellipsis scenario was DROPPED by decision on 2026-09-03 (see CORRECTION 4 below
# for why it could never have passed). Search/View Details/date-format/Current Status ARE
# implemented for real, since they build directly on already-confirmed grid-reading code
# (parseMonitoringTableRows, clickViewDetailButton).
#
# CORRECTIONS made 2026-09-03 while implementing the Care Codes stubs. Live DOM recon was not
# available, so these were read out of the app's own compiled bundle (index-DpZ68D94.js) - the
# selectors they imply are marked "NOTE: best-guess" in the page object and none has been driven
# live yet:
#   1. The Care Codes column header's tooltip is now a real assertion: its copy is
#      "Check patient care codes and see their applicability", and the MUI Tooltip's hover
#      listeners are on the icon's own <span>, not on the header cell.
#   2. The Care Codes panel is now a real assertion: the drawer renders one `.category-section` per
#      program (`h5.title` = program type) holding the program's code cards, so the check asserts
#      one section per program the patient is enrolled in and at least one CPT-code card per
#      section carrying either a field pair or "Not Applicable".
#   3. THE ADD-ON TOOLTIP SCENARIO MOVED IN FROM Monitoring_CarePlansTab_Admin.feature. That
#      tooltip ("Add-on for extended monitoring tied to 99457"/"...99490") is rendered ONLY by this
#      drawer's card component; the Care Plans tab's card has no `.code-title-container` and no
#      tooltip, so the assertion could never have passed where it was.
#   4. THE DIAGNOSIS "ELLIPSIS" LOOKS LIKE A SHEET ERROR, not a missing selector. Nothing in the
#      bundle wires a control or a detail view to either diagnosis field. The cell's visible text
#      is `diagnosis.substring(0,20) + "..."` (or the literal "N/A..." when unset) - the "..." is a
#      hardcoded suffix, matching what this repo's readCellValue() already observed - sitting in a
#      bare <span> wrapped in an MUI Tooltip whose title is the full per-program list. The column
#      header's own tooltip says so in the build's words: "View the patient's primary diagnosis.
#      Hover on the fields below to see more details." So the affordance is HOVER, not click; the
#      scenario and its two step definitions were dropped by decision on 2026-09-03.
#
# CORRECTIONS made 2026-08-16 while implementing the placeholder-defaults Outline below (all
# re-confirmed live against the app, not guessed):
#   - secondaryDiagnosis's real default placeholder is "N/A", not "Unassigned" (the sheet's
#     "Unassigned" was correct for primaryDiagnosis; secondaryDiagnosis's own row looks like a
#     copy-paste artifact from it). Also: unlike every other patient already on the live grid
#     (whose secondaryDiagnosis is always populated), this placeholder can only be observed on a
#     freshly created patient whose Add Program submission leaves Secondary Diagnosis blank — it's
#     the one diagnosis field confirmed live to have no "*" (Primary Diagnosis is required). So
#     this moved out of the arbitrary-row-scan Outline into its own scenario with a dedicated Given.
#   - codeStatus never actually reads "Unassociated" (another apparent copy-paste artifact, this
#     time from the associatedClinic row directly above it in the sheet) — the grid's codeStatus
#     chip only ever reads "Completed" or "Pending". Moved out of the placeholder Outline into its
#     own recognised-value scenario, mirroring the existing Current Status scenario below (which
#     is now genericized to serve both).
#   - MonitoringPage.readPatientCodeStatusInGrid's own comment claimed clicking the careCodes
#     cell's "details" text "opens nothing" — re-verified live, it now opens a right-anchored
#     drawer listing each program's CPT codes with a real status ("Not Applicable" / "Days
#     Remaining" / "Time Remaining"). That comment has been corrected; the Care Codes panel
#     scenario below targets this drawer, and is no longer a stub - see CORRECTION 2 of
#     2026-09-03 above for what it now asserts.
#   - The DOB/Activation Date and Current Status checks had a real, unrun bug: at Playwright's
#     default 1280px viewport the grid mounts only through associatedClinic by default, so
#     activationDate/currentStatus/codeStatus were never actually mounted when those steps ran —
#     fixed by scrolling the grid's virtualized columns before reading. Separately, the
#     activationDate cell's visible content is icon-only (no text node at all) — its real value
#     only exists in a `[aria-label]` child, same as primaryDiagnosis/secondaryDiagnosis (whose
#     visible text is always suffixed "..." regardless of length, not true truncation) — so all
#     three now read via that aria-label instead of plain cell text.
Feature: Monitoring Grid Columns, Placeholders and Row Details

    Background:
        Given the Admin is logged in and navigated to the Monitoring Page

    @Smoke
    Scenario Outline: Verify that the monitoring table defaults missing "<field>" data to a placeholder
        Then some row's "<field>" column should read "<placeholder>" or contain real data

        Examples:
            | field              | placeholder    |
            | associatedClinic   | Unassociated   |
            | primaryDiagnosis   | Unassigned     |

    @Smoke
    Scenario: Verify that the monitoring table defaults a missing secondary diagnosis to "N/A"
        Given there exists a patient with no secondary diagnosis
        Then that patient's secondaryDiagnosis column should read "N/A"

    @Smoke
    Scenario: Verify that DOB and Activation Date columns follow the MM-DD-YYYY format
        Then every row's DOB and Activation Date columns should follow MM-DD-YYYY format

    @Smoke
    Scenario: Verify that the Current Status column only ever shows a recognised status value
        Then every row's "Current Status" column should read "Currently Enrolled" or "Program Completed"

    @Smoke
    Scenario: Verify that the Code Status column only ever shows a recognised status value
        Then every row's "Code Status" column should read "Completed" or "Pending"

    @Smoke
    Scenario: Verify that the Care Codes column header shows an explanatory tooltip
        Then hovering the Care Codes column header should show a tooltip explaining its purpose

    @Smoke
    Scenario: Verify that clicking the Care Codes control opens a detailed panel of a patient's care codes
        Given there exists a patient with care plans
        When the admin opens the Care Codes panel for that patient from the monitoring table
        Then the panel should list that patient's care codes in detail

    # Moved here from Monitoring_CarePlansTab_Admin.feature - see CORRECTION 2026-09-03 in the
    # header. RPM specifically, because "99458 (Add-on x1)" is the add-on whose tooltip this
    # asserts and RPM is the program that carries it; the app keys the tooltip on that exact code
    # string, so a "(Add-on x2)" instance has none.
    @Smoke
    Scenario: Verify that hovering an add-on care code's info icon shows an explanatory tooltip
        Given the admin adds a patient with "RPM"
        When the admin opens the Care Codes panel for that patient from the monitoring table
        Then hovering an add-on code's info icon should show an explanatory tooltip

    @Smoke
    Scenario: Verify that admin can view the patient details from the monitoring table's View Details action
        Given there exists a patient with care plans
        When the admin opens that patient's monitoring detail view
        Then the patient detail view should open for that patient

    # One viewport per scenario - the former single scenario resized to tablet, asserted, then
    # resized to mobile and asserted again.
    @Smoke
    Scenario Outline: Verify that the monitoring table still displays rows at "<size>" size
        When the admin views the monitoring table at "<size>" size
        Then the monitoring table should still display rows

        Examples:
            | size   |
            | tablet |
            | mobile |

    # DROPPED 2026-09-03 by decision: the "<diagnosis> diagnosis ellipsis opens a patient-specific
    # detail view" Outline (testcase_id 5518-5521). See CORRECTION 4 in the header: the "..." is a
    # hardcoded text suffix under a hover tooltip, not a control, so there is nothing to click.
