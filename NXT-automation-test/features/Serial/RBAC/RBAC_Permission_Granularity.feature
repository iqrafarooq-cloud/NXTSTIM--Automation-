# The leave-one-PERMISSION-out tier, grouped by category.
#
# This is the only tier that can catch the bug class that matters most here: a
# Delete / Void / Export / Adjust / Merge / Disable permission whose control
# SURVIVES being revoked. The category tier provably cannot see it - revoking a
# whole category removes the surrounding screen too, so "Delete Files is gone" is
# indistinguishable from "the File Vault is gone". So each of these
# configurations revokes exactly ONE permission and asserts that it disappeared
# AND that its siblings in the same feature group did not.
#
# The target set is the curated high-risk one (HIGH_RISK_TOGGLE_KEYS): the
# destructive, irreversible and data-exfiltrating permissions, where a
# granularity bug is a real incident. 20 of the 34 high-risk toggles have an
# automatable check today; the other 14 are reported as `todo` inside their
# category's scenario, so the report never implies they were covered.
#
# GROUPED BY CATEGORY rather than one scenario per permission: the category is
# the unit this area's report is organised around, and the individual permission
# is still named on its own report node and in its own soft-assertion message
# (see utils/rbacSweepReport.ts). A failing run therefore reads:
#
#   x Verify that revoking each high-risk "Billing" permission ...
#       x [RBAC] Billing -> Invoices -> Void Invoices
#           should have been REVOKED but is still available
#
# Only categories that HOLD a high-risk permission with a check appear below. A
# category whose high-risk toggles are all uncovered would spend a full
# configuration to report nothing it does not already report elsewhere, so it is
# excluded - and RBAC_Provisioning.feature's drift scenario fails if that set
# ever changes without this table changing with it.
#
# BEFORE ADDING A ROW OR A CHECK HERE, read GAPS.controlNotHiddenWhenRevoked in
# utils/permissionToggleChecks.ts. Four toggles are gapped because the APP does
# not hide the control when its permission is revoked, and a bare presence check
# for one of those passes the all-granted calibration and then fails forever in
# this tier - reading as an app regression rather than as a check that was never
# valid.

Feature: RBAC Permission Granularity

  Background:
    Given that the admin is logged in and navigated to the Roles Page for the permission sweep

  @Smoke
  Scenario Outline: Verify that revoking each high-risk "<category>" permission removes only that permission
    Given the QA sweep role has every permission category granted
    When the admin revokes each high-risk "<category>" permission in turn and checks the QA user capabilities
    Then revoking each high-risk "<category>" permission should have removed only that permission
    And the QA sweep role is restored to the all-granted baseline

    Examples:
      | category                    |
      | Clinic Management           |
      | Patient Management          |
      | Reports                     |
      | Special Notes               |
      | Billing                     |
      | Multi Factor Authentication |
      | User Management             |
      | Role Management             |
