# ONE SCENARIO PER PERMISSION CATEGORY - the leave-one-category-out tier.
#
# Design is leave-one-OUT, not one-in: every category granted, then every
# category granted EXCEPT the one under test. Each scenario asserts both halves,
# and the second half is the one that catches the higher-value bug:
#
#   1. the revoked category's own capabilities are gone - except any another
#      still-granted category also grants (measured: /users is granted by the
#      union of five categories, so revoking only "User Management" correctly
#      leaves it in place);
#   2. every OTHER category's capabilities are still there. That is
#      over-broad revocation, and a one-category-ON design cannot see it at all.
#
# WHY ONE SCENARIO PER CATEGORY, rather than one scenario looping over all of
# them. Two reasons, both about what a reader gets out of a run:
#
#   - the Playwright report now has a named row per category, red or green, and
#     inside it a named node per individual permission with its own error
#     message (see utils/rbacSweepReport.ts). The old single-scenario design
#     reported "83 mismatches" on one row and named no permission anywhere a
#     reader would look without opening an attachment;
#   - they run in PARALLEL. Each worker owns its own QA role and user (see
#     utils/rbacSlot.ts), so there is no shared role to serialise on and the
#     tier's wall clock divides by the worker count.
#
# A category with no automatable signal of its own (the four *-Management ones,
# whose screens are reached through the Users module, and Security & Audit, whose
# page does not exist in the app yet) still gets a scenario. Its own toggles
# report as `todo` - counted, loud, never a pass - while the "nothing else went
# with them" half is a real assertion about a real revocation.
#
# The Examples table duplicates SWEEPABLE_CATEGORIES, and has to: Gherkin cannot
# read a TypeScript array, and the report's per-category rows come from Gherkin.
# The duplication is made safe the way this repo already makes the committed
# permission catalogue safe - RBAC_Provisioning.feature's last scenario reads
# both lists and FAILS ON DRIFT (utils/rbacScenarioCoverage.ts).
#
# "Full Access" is deliberately absent: "Full System Access" is a server-side
# override, and with it in play a per-category difference cannot be observed at
# all, so a leave-one-out configuration over it measures nothing.

Feature: RBAC Category Permissions

  Background:
    Given that the admin is logged in and navigated to the Roles Page for the permission sweep

  @Smoke
  Scenario Outline: Verify that revoking the "<category>" permission category removes only its own capabilities
    Given the QA sweep role has every permission category granted
    When the admin revokes the "<category>" permission category
    And the QA user session is refreshed
    And the QA user capabilities are checked against the "<category>" revocation
    Then only the "<category>" permissions should have been removed
    And the QA sweep role is restored to the all-granted baseline

    Examples:
      | category                    |
      | Admin Management            |
      | Supervisor Management       |
      | Support Staff Management    |
      | Nurse Management            |
      | Clinic Management           |
      | Patient Management          |
      | Reports                     |
      | Special Notes               |
      | Billing                     |
      | Multi Factor Authentication |
      | User Management             |
      | Role Management             |
      | Security & Audit            |
