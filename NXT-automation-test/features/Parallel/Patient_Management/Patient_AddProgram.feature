# Ported from testData/Testiny-export-Testcases-NXTSTIM-...csv, "Admin >
# Accounts > Patient > Total Patient Table > Add program" folder
# (testcase_id 5369-5399). The happy-path add/deactivate flow, its success
# toast wording, and multi-program assignment are already covered by
# Patient_lifecycle_Admin.feature's existing scenarios — this file adds the
# program-conflict dropdown rules, the checklist page's button gating, and
# the other Add Program wizard behaviors that had no coverage yet.
#
# Deliberately NOT ported (agreed scope cuts):
#   - testcase 5388, "Add Program modal opens from Monitoring > Patient
#     Profile" — that entry point is Monitoring-page territory, kept out of
#     this pass per the "keep monitoring out of it" instruction.
#   - testcase 5398, "modal behavior when clicking outside the modal area" —
#     its own expected result is "Modal should remain open OR close
#     depending on the intended behavior," an either/or outcome that cannot
#     fail regardless of what the app does (same reasoning CLAUDE.md gives
#     for dropping Role.feature's two-admins-editing-concurrently scenario).
#   - testcase 5380, "users can select only one program at a time" — inherent
#     to the Choose Program field being a single-select Autocomplete/dropdown
#     (already exercised by every other scenario that fills it); not an
#     independently testable behavior on its own.
#   - testcase 5375/5382/5387, program-history-after-enroll-and-deactivate /
#     assigning multiple programs one after another / opening the modal from
#     the Patients list — verbatim duplicates of Patient_lifecycle_Admin
#     .feature's existing "assign care plan" and "deactivate program"
#     scenarios (which already assign two programs and deactivate one).
Feature: Patient Add Program

    Background:
        Given the Admin is logged in and navigated to the Patients Page

    @Smoke
    Scenario Outline: Verify that the program dropdown hides the conflicting program option
        Given there exists a patient enrolled in "<enrolledProgram>"
        When the admin opens the Add Program dropdown for that patient
        Then the "<hiddenProgram>" option should not be offered

        Examples:
            | enrolledProgram | hiddenProgram |
            | RPM             | RTM           |
            | RTM             | RPM           |
            | CCM             | PCM           |
            | PCM             | CCM           |

    # CORRECTED from Testiny testcase 5373 ("Select a patient who is not enrolled in any
    # programs... RPM, RTM, CCM, and PCM should all be visible"): a zero-enrollment patient
    # would pass that check even if the conflict/already-enrolled filtering didn't exist at
    # all, so it never actually exercised the rule. Rewritten to the opposite, meaningful
    # extreme: enroll the patient in the maximum simultaneous non-conflicting combination
    # (RPM + CCM + BHI -- RTM and PCM are each one's conflict partner) and verify the dropdown
    # hides ALL five options -- three as already-enrolled, two as their conflict partners --
    # proving the already-enrolled filter and the conflict filter compound correctly together.
    @Smoke
    Scenario: Verify that the program dropdown hides every option once the patient holds the maximum non-conflicting program combination
        Given there exists a patient enrolled in "RPM, CCM, BHI"
        When the admin opens the Add Program dropdown for that patient
        Then the Add Program dropdown should offer no programs

    @Smoke
    Scenario: Verify that inline validation errors appear when the Add Program form is submitted with empty required fields
        Given there exists a patient with care plans
        When the admin opens the Add Program dialog for that patient and leaves the required fields empty
        Then a validation message should be shown

    @Smoke
    Scenario Outline: Verify that the Add Program checklist gates the submit button until every item is checked
        Given there exists a patient with care plans
        When the admin fills the Add Program form and advances to the checklist page
        And the admin checks <checkedCount> checklist item(s)
        Then the "Add Program" submit button should be <state>

        Examples:
            | checkedCount | state    |
            | 0             | disabled |
            | 1             | disabled |
            | 4             | enabled  |

    @Smoke
    Scenario: Verify that clicking Back on the checklist page retains the previously entered Page 1 data
        Given there exists a patient with care plans
        When the admin fills the Add Program form and advances to the checklist page
        And the admin clicks Back on the Add Program checklist page
        Then the Add Program form should still show the previously entered Page 1 data

    @Smoke
    Scenario: Verify that a success toast confirms the program was added
        When the admin starts Add Patient Flow
        And the admin submit the form with correct data
        And the admin adds a program to that patient
        Then a success toast confirming the program was added should be shown

    # Split from the scenario above (was one scenario chaining a second Then after this same
    # setup) - repeats the setup so the toast is freshly shown before this scenario dismisses it.
    @Smoke
    Scenario: Verify that the success toast confirming a program was added can be dismissed
        When the admin starts Add Patient Flow
        And the admin submit the form with correct data
        And the admin adds a program to that patient
        And the admin dismisses the toast
        Then the toast should no longer be visible

    @Smoke
    Scenario: Verify that adding a program the patient is already enrolled in is prevented or validated
        Given there exists a patient enrolled in "RPM"
        When the admin opens the Add Program dropdown for that patient
        Then the "RPM" option should not be offered

    @Smoke
    Scenario: Verify that a newly added program appears on the patient's Overview tab
        Given there exists a patient enrolled in "RPM"
        When the admin opens the patient details view
        Then the "RPM" program should be visible on the Overview tab
