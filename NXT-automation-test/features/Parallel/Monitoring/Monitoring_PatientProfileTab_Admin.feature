# Ported from testData/Testiny-export-Testcases-NXTSTIM-...csv, "Admin >
# Monitoring > Dashboard- monitoring > Patient Profile" folder and its two
# sub-folders "supervisor Info" and "supervisor Info > Supervisor info - CCM"
# (testcase_id 5570-5591), plus the single "Admin > Login History" row that
# turned out to describe the SAME patient detail view's own "Login History"
# tab (testcase_id 5742 — its steps literally say "navigate to the Patient
# monitoring page... go to the Login History tab of a patient", so it's
# bundled here with the rest of this page's read-only detail tabs rather
# than treated as an unrelated admin-account screen).
#
# Written from the ADMIN perspective.
#
# Deliberately collapsed as a duplicate: "supervisor Info" (5582-5586) and
# "Supervisor info - CCM" (5587-5591) are the exact same five test cases
# filed under two folders — one Scenario below covers both.
#
# UPDATE 2026-08-18: field selectors confirmed live (dom-recon) and the assertions below are
# now implemented — see MonitoringPage.ts's "Patient Profile tab" banner section. Corrections
# made against the live app, all documented in more depth there:
#  - "none of the personal information fields should be editable" / "...insurance and height
#    should be shown and non-editable" are verified as NOT INLINE-editable on this tab's own
#    display (every field renders as plain text) — Personal Info/Diagnosis Info each carry a
#    separate "Edit" button opening its own gated dialog, and Height genuinely IS editable
#    through that dialog, so "non-editable" cannot mean "cannot be changed by any means".
#  - Insurance and Height are rendered under "Personal Info", not "Program Info" as the
#    original case's phrasing implied — Program Info holds only Start Date + Program Name.
#  - The third scenario originally targeted "RPM, CCM, BHI" (3 distinct supervisors). The
#    reference clinic ("Bytecorp Clinic") seeds only 2 distinct Supervising Providers ("QA
#    Automation", "Nofil Khalid" — confirmed live, searched across five letters), so a 3-way
#    distinctness claim isn't provable against real seeded data; reduced to 2 programs.
#  - The Login History check accepts the table's real empty state ("0 Login History" /
#    "Nothing here yet.") — a suite-created test patient has never logged into the app
#    themselves, so asserting a populated row would be vacuous by construction. Columns are
#    checked regardless of row count.
Feature: Monitoring Patient Profile and Login History Tabs

    Background:
        Given the Admin is logged in and navigated to the Monitoring Page

    @Smoke
    Scenario: Verify that the Patient Profile tab shows every personal field correctly and read-only
        Given there exists a patient with care plans
        When the admin opens that patient's monitoring detail view
        And the admin opens the "Patient Profile" monitoring detail tab
        Then the patient's first name, last name, email, phone number, date of birth and gender should be shown correctly
        And none of the personal information fields should be editable

    @Smoke
    Scenario: Verify that the Patient Profile tab shows program and preference fields correctly and read-only
        Given there exists a patient with care plans
        When the admin opens that patient's monitoring detail view
        And the admin opens the "Patient Profile" monitoring detail tab
        Then the program start date, program name, insurance and height should be shown and non-editable
        And the time zone should match the patient's registered location and be read-only
        And the preferred language should be shown and be read-only

    @Smoke
    Scenario: Verify that each enrolled program can show its own distinct supervisor
        Given the admin adds a patient with "RPM, CCM"
        When the admin opens the newly added patient's monitoring detail view
        And the admin opens the "Patient Profile" monitoring detail tab
        And the admin assigns a distinct supervisor to each of the "RPM, CCM" programs
        Then each program section should show its own assigned supervisor's full name under a "Supervisor Info" header

    @Smoke
    Scenario: Verify that the Login History tab shows a table with the expected columns
        Given there exists a patient with care plans
        When the admin opens that patient's monitoring detail view
        And the admin opens the "Login History" monitoring detail tab
        Then the Login History table should show columns for User ID, Device, Log In, Log Out and Country
