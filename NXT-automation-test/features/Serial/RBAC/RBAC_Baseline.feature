# The two calibration configurations, and the reason the rest of the area can be
# trusted.
#
# ALL GRANTED is the one that earns its keep. If a check reports "absent" with
# every permission granted, the CHECK is wrong - not the app - and every
# revoked-direction observation that same check makes in the other scenarios is
# then a VACUOUS PASS. Two whole classes of bad check were caught this way and
# nowhere else: checks that read a screen before it had painted, and checks whose
# capability is granted by a UNION of categories.
#
# ALL REVOKED is the cheap converse: it proves the checks are reading something
# real rather than a control that is simply always there.
#
# Split into two scenarios rather than one so the report attributes a mismatch to
# a direction without a reader having to work out which half of a long scenario
# it came from - and so the two can run on different workers.

Feature: RBAC Permission Baseline

  Background:
    Given that the admin is logged in and navigated to the Roles Page for the permission sweep

  @Smoke
  Scenario: Verify that every mapped permission is available with every category granted
    Given the QA sweep role has every permission category granted
    When the QA user session is refreshed
    And the QA user capabilities are checked with every permission granted
    Then every mapped permission should be available

  @Smoke
  Scenario: Verify that no mapped permission is available with every category revoked
    Given the QA sweep role has every permission category revoked
    When the QA user session is refreshed
    And the QA user capabilities are checked with every permission revoked
    Then no mapped permission should be available
    And the QA sweep role is restored to the all-granted baseline
