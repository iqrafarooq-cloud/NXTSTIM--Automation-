# Trusted devices: the untrusted-device banner and "Mark As Trusted".
#
# COVERAGE IS PARTIAL AND THE GAPS ARE TAGGED, NOT HIDDEN. Eight scenarios here are
# automated end to end: the banner (shown, manual trust, refused on a bad code, withheld
# outside an MFA-verified session), the trust prompt (accept, decline) and the Trusted
# Devices list (view, revoke). The remaining three carry `@fixme`, so Playwright reports
# them as skipped rather than passed, because their PREMISE cannot be established:
#   - the 1-month expiry and the post-expiry MFA prompt need elapsed real time or
#     backend clock control - nothing else about them is blocked any more, since the
#     list itself is readable now;
#   - the User A / User B device-sharing pair needs a second MFA-capable account. One
#     can be provisioned (provisionThrowawayMfaAccount()), but this app cannot delete
#     users, so every run would strand another permanent account on the shared tenant -
#     that is a decision to take, not a default to assume.
# Their step definitions exist (bddgen requires every step to resolve) and THROW a
# message naming what is missing — so removing a @fixme surfaces the real gap instead of
# a false green.
#
# CORRECTIONS made 2026-09-03, both read out of the app's compiled bundle
# (index-DpZ68D94.js) because live recon was unavailable. The selectors they imply are
# marked "NOTE: best-guess" in MfaPage and NONE has been driven live yet:
#   1. THE "7-DAY RECURRING MODAL" IS A NEW-DEVICE PROMPT. Its own copy opens "We
#      noticed you're logging in from a new device", and every scenario here runs in a
#      brand-new browser context, so it is reachable on demand. 7 days is the RE-prompt
#      interval for a device that declined, not the only trigger. Two scenarios that
#      were skipped for want of elapsed time are now real.
#   2. THE TRUSTED DEVICES LIST EXISTS, on /settings below the MFA panel, with a
#      per-row device name, "Currently active" or a last-active timestamp, an optional
#      location, and a delete control carrying
#      data-testid="trusted-devices-delete-icon-button". The old reason for skipping
#      (no page object, and inventing selectors could not tell "control absent" from
#      "screen not painted") was a statement about this repo, not the app; MfaPage now
#      waits for the section heading explicitly so those two stay distinguishable.
#      Consequence: "the device is added to the Trusted Devices list" now reads the
#      RECORD instead of using the banner as a proxy, and the banner assertion moved
#      ahead of it in the two banner scenarios, because reading the list navigates to
#      /settings where the banner does not live.
#      A location is NOT asserted per row - the app renders it only for records that
#      carry one, so demanding it would fail a correct app on an environment with no
#      geo data. The values are logged instead.
#
# See features/MFA/authenticator-app.feature's header for what @MFA and @timeout do.
@MFA @TrustedDevices @timeout:900000
Feature: MFA Trusted Devices

  @Smoke
  Scenario: Verify that the untrusted device warning banner is displayed
    Given the user is logged into the NXTSTIM portal
    And MFA is enabled on the user's account
    And the user logs in from an untrusted device
    When the login is successful after MFA verification
    Then a warning banner is displayed indicating the device is untrusted
    And the banner contains a "Mark As Trusted" action

  @Smoke
  Scenario: Verify that the user can manually trust a device via the banner
    Given the untrusted device warning banner is displayed
    When the user clicks "Mark As Trusted"
    Then the system prompts for a standard MFA code verification
    And the user enters a valid MFA code
    And the warning banner is dismissed
    And the device is added to the Trusted Devices list

  @Smoke
  Scenario: Verify that manual trust via the banner fails without a valid MFA code
    Given the untrusted device warning banner is displayed
    When the user clicks "Mark As Trusted"
    And the user enters an invalid MFA code
    Then an error message is displayed
    And the device is NOT added to the Trusted Devices list

  # The prompt these two drive is what the source cases call "the 7-day recurring
  # modal". It is raised on a login from a device the account has not trusted, so a
  # fresh browser context reaches it without waiting - see CORRECTION 1 in the header.
  @Smoke
  Scenario: Verify that the user can trust a device via the trust prompt
    Given the trust this device prompt is displayed
    When the user selects "Yes, Trust This Device"
    Then the device is added to the Trusted Devices list without requiring a new MFA code

  # The source case ended with "and the modal will appear again after another 7 days",
  # which needs elapsed real time. Dropped rather than kept as a second Then, matching
  # the 2026-09-03 decision that removed the sibling "appears every 7 days" scenario -
  # the re-prompt interval is not covered by this suite.
  @Smoke
  Scenario: Verify that the user can decline to trust a device via the trust prompt
    Given the trust this device prompt is displayed
    When the user dismisses or declines the modal
    Then the device remains untrusted

  @Smoke
  Scenario: Verify that the user can view the Trusted Devices list
    Given a trusted device exists and the Trusted Devices section is open
    When the list is loaded
    Then each device entry displays the device name (e.g., "MacBook Pro")
    And each device entry displays the last active date
    And each device entry displays the location (e.g., "New York, USA")
    And each device entry has a delete (trash can) icon

  @Smoke
  Scenario: Verify that the user can revoke a trusted device
    Given a trusted device exists and the Trusted Devices section is open
    When the user clicks the delete (trash can) icon next to a device
    Then the device's trusted status is revoked
    And the device is removed from the Trusted Devices list

  @Smoke @fixme
  Scenario: Verify that the trusted device status expires after 1 month
    Given a device was marked as trusted
    And 1 month has elapsed since the device was trusted
    Then the device is automatically removed from the Trusted Devices list
    And the device is treated as untrusted on the next login

  @Smoke
  Scenario: Verify that trust is only granted within an MFA-verified browser session
    Given the user has NOT passed an MFA challenge in the current browser session
    Then the "Mark As Trusted" action is not available
    And trusted status cannot be granted for the device

  @Smoke @fixme
  Scenario: Verify that a trusted device bypasses MFA after switching users on the same device
    Given User A has MFA enabled
    And User A has marked the current device as Trusted
    And the trusted device period has not expired
    When User A logs out
    And User B logs into the same device
    And User B logs out
    And User A logs in again using the same trusted device
    Then User A should be logged in successfully
    And the system should not prompt for an MFA verification code

  @Smoke @fixme
  Scenario: Verify that MFA is required when the trusted device period has expired
    Given User A has MFA enabled
    And User A had previously marked the current device as Trusted
    When User A logs in on the same device
    Then the system should prompt for an MFA verification code
    And User A should complete MFA verification before accessing the application
