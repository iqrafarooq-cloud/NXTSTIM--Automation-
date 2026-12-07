@MFA @AuthenticatorApp @timeout:900000
Feature: Authenticator App MFA

  @Smoke
  Scenario: Verify that the user can enable MFA via Authenticator App
    Given the user is logged into the NXTSTIM portal
    And the user navigates to the Settings page by clicking on the profile icon
    And no MFA method is currently enabled
    When the user selects the "Authenticator App" radio button
    And the user clicks "Enable MFA"
    Then a modal is displayed showing a QR code
    And a manual entry string for app linking is displayed below the QR code

  @Smoke
  Scenario: Verify that the user can complete the Authenticator App setup
    Given the Authenticator App setup modal is displayed with the QR code
    When the user clicks "Next"
    Then the modal transitions to a 6-digit authentication code input screen

  @Smoke
  Scenario: Verify that the user can verify the Authenticator App code successfully
    Given the user is on the 6-digit authentication code input screen
    When the user enters a valid 6-digit code from their authenticator app
    And the user clicks "Complete"
    Then the code is verified successfully
    And a success toast appears at the bottom of the screen saying "Multi-Factor Authentication Enabled Successfully!"
    And the modal closes
    And an "Enabled" chip is displayed next to "Authenticator App"
    And a "Disable" option is available for the Authenticator App method

  @Smoke
  Scenario: Verify that an invalid code is rejected during Authenticator App setup
    Given the user is on the 6-digit authentication code input screen
    When the user enters an invalid 6-digit code
    And the user clicks "Complete"
    Then the code verification fails
    And the user remains on the code input screen with an error message
