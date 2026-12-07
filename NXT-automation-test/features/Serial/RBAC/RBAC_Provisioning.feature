# The fixtures every other RBAC scenario reads, stated as scenarios.
#
# Each of these is ALSO provisioned on demand by a worker-scoped fixture (see
# fixtures/RbacFixture.ts), because this area runs fullyParallel and nothing
# orders one scenario before another - "run the provisioning scenario first" is
# not an instruction this project can honour. What these scenarios add on top of
# the fixtures is the REPAIR and CALIBRATION pass: the fixtures only ask "does a
# record exist", while these re-assert every seeded fixture and then prove it is
# usable BY THE QA USER, which is the only principal whose permissions are under
# test.
#
# Why calibrating as the QA user matters: "the admin can see this control" says
# nothing about whether the QA user can, and a check that cannot find its target
# even with everything granted is a broken CHECK - which would then report a
# vacuous pass in the revoked direction for the rest of the run.

Feature: RBAC Sweep Provisioning

  Background:
    Given that the admin is logged in and navigated to the Roles Page for the permission sweep

  @Smoke
  Scenario: Verify that the RBAC sweep QA role and user can be provisioned for this worker
    When the admin ensures the RBAC sweep QA role and user exist
    Then the QA sweep identity should be usable for a permission sweep

  @Smoke
  Scenario: Verify that the RBAC sweep reference patient can be provisioned
    When the admin ensures the RBAC sweep reference patient exists
    Then the RBAC sweep reference patient should carry every seeded fixture

  @Smoke
  Scenario: Verify that a reference deactivation target user can be provisioned
    Given the QA sweep role has every permission category granted
    When the admin ensures a reference deactivation target user is recorded
    And the QA user session is refreshed
    Then the reference deactivation target user should be markable by the QA user

  @Smoke
  Scenario: Verify that a reference role management target user can be provisioned
    Given the QA sweep role has every permission category granted
    When the admin ensures a reference role management target user is recorded
    And the QA user session is refreshed
    Then the reference role management target user should be editable by the QA user

  @Smoke
  Scenario: Verify that the live permission catalogue matches the committed catalogue
    Then the live permission catalogue should match the committed catalogue

  @Smoke
  Scenario: Verify that every permission category is covered by a revocation scenario
    Then every permission category should have its own revocation scenario
