# Ported from testData/Testiny-export-Testcases-NXTSTIM-...csv, "Admin >
# Accounts > Patient > Patient Tag" folder (testcase_id 5414-5424).
#
# This folder actually spans TWO different screens:
#   - testcase 5421-5424 are about the Patients LIST page's own "Patient
#     Tags" filter dropdown — in scope, covered below.
#   - testcase 5414-5420 are about the "Patient Tags" TAB on a patient's
#     detail/Monitoring page (enrolling/unenrolling a patient into a tag,
#     that tab's own columns/search/sort) — Monitoring-page territory, kept
#     out of this pass per the "keep monitoring out of it" instruction.
#     Because enrolling a patient into a tag can only be done from that same
#     deferred tab, the filter's actual FILTERING EFFECT (5422-5424: does
#     selecting a tag really narrow the list to enrolled patients) can't be
#     exercised yet either without it — only the filter dimension's presence
#     is verified here. Revisit alongside the Monitoring port.
Feature: Patient Tags Filter

    Background:
        Given the Admin is logged in and navigated to the Patients Page

    @Smoke
    Scenario: Verify that the Patients filter panel offers a "Patient Tags" dimension listing the clinic's tags
        Given the admin has a clinic patient tag available
        When the admin opens the "Patient Tags" filter tab
        Then the "Patient Tags" filter tab should list that tag
