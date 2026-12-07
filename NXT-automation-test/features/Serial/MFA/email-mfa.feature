@MFA @EmailMFA @timeout:900000
Feature: Email Verification MFA

  @Smoke
  Scenario: Verify that the user can enable MFA via Email Verification
    Given the user is logged into the NXTSTIM portal
    And the user navigates to the Settings page by clicking on the profile icon
    And no MFA method is currently enabled
    When the user selects the "Email Verification" radio button
    And the user clicks "Enable MFA"
    Then the system sends a verification code to the user's registered email
    And a modal is displayed asking for the emailed code

  @Smoke
  Scenario: Verify that the user can verify the Email MFA code successfully
    Given the Email MFA verification modal is displayed
    When the user enters the correct code received via email
    And the user clicks "Verify"
    Then the code is confirmed successfully
    And a success modal is displayed
    And an "Enabled" chip is displayed next to "Email Verification"
    And a "Disable" option is available for the Email Verification method

  @Smoke
  Scenario: Verify that an invalid code is rejected during Email MFA setup
    Given the Email MFA verification modal is displayed
    When the user enters an invalid 6-digit code
    And the user clicks "Verify"
    Then the code verification fails
    And the user remains on the code input screen with an error message

  @Smoke
  Scenario: Verify that the resend timer is displayed for Email MFA
    Given the user's MFA method is "Email Verification"
    And the user is on the MFA verification screen
    Then a "Resend" option is displayed
    And the "Resend" option is initially disabled with a 1-minute countdown timer

  @Smoke
  Scenario: Verify that the user can resend the Email MFA code after the timer expires
    Given the user's MFA method is "Email Verification"
    And the user is on the MFA verification screen
    And the 1-minute resend timer has expired
    When the user clicks "Resend Code"
    Then a new verification code is sent to the user's registered email
    And the resend timer resets to 1 minute
