# The MFA challenge at login, for both methods plus the backup-code fallback.
#
# These scenarios log in with credentials directly rather than through the suite's
# saved-session reuse (auth/sessionStore.ts): a restored session skips the very
# challenge under test, and writing one back would hand a later run this account's
# half-changed MFA state.
#
# See features/MFA/authenticator-app.feature's header for what @MFA and @timeout do.
@MFA @Login @timeout:900000
Feature: MFA Login Verification

  @Smoke
  Scenario: Verify that the user is redirected to the MFA screen after a successful primary login
    Given the user has MFA enabled on their account
    And the user is on the primary login page
    When the user enters a valid email and password
    And submits the login form
    Then the system redirects to the "Multi-Factor Authentication" screen
    And a 6-box input field is displayed for the 6-digit verification code

  @Smoke
  Scenario: Verify that the user can verify via the Authenticator App at login successfully
    Given the user's MFA method is "Authenticator App"
    And the user is on the MFA verification screen
    When the user enters a valid 6-digit TOTP code from their authenticator app
    And submits the code
    Then the code is validated against the time-based one-time password (TOTP) logic
    And the user is granted access to the Dashboard

  @Smoke
  Scenario: Verify that an invalid Authenticator App code is rejected at login
    Given the user's MFA method is "Authenticator App"
    And the user is on the MFA verification screen
    When the user enters an invalid 6-digit code
    And submits the code
    Then an "Invalid Code" warning is displayed
    And the user remains on the MFA verification screen

  @Smoke
  Scenario: Verify that the Authenticator login challenge offers a backup recovery code option
    Given the user's MFA method is "Authenticator App"
    And the user is on the MFA verification screen
    Then a "Use a backup code instead" option is available

  @Smoke
  Scenario: Verify that the user can switch the Authenticator login challenge to backup recovery code entry
    Given the user's MFA method is "Authenticator App"
    And the user is on the MFA verification screen
    When the user chooses to "Use a backup code instead"
    Then a backup recovery code entry field is displayed
    And a "Use authenticator code instead" option is available

  @Smoke
  Scenario: Verify that the user can log in using a backup recovery code instead of the authenticator code
    Given MFA via Authenticator App is freshly activated and the user is logged out
    And the user is on the MFA verification screen
    When the user chooses to "Use a backup code instead"
    And the user enters a valid backup recovery code
    And submits the code
    Then the user is granted access to the Dashboard

  @Smoke
  Scenario: Verify that an invalid backup recovery code is rejected at login
    Given the user's MFA method is "Authenticator App"
    And the user is on the MFA verification screen
    When the user chooses to "Use a backup code instead"
    And the user enters an invalid backup recovery code
    And submits the code
    Then an "Invalid Code" warning is displayed
    And the user remains on the MFA verification screen

  # Split from one scenario. The two halves each read the mailbox independently -
  # "enters the correct 6-digit code from the email" fetches its own code through
  # getEmailedCode() rather than reading anything the dropped Then banked, so the
  # second scenario is self-sufficient. Both are anchored to the cutoff stamped by
  # their own login submit, so neither can be satisfied by a stale code.
  @Smoke
  Scenario: Verify that the Email MFA login challenge sends a code to the masked registered email
    Given the user's MFA method is "Email Verification"
    And the user is on the MFA verification screen
    Then the system sends a unique verification code to the user's registered email
    And the UI displays a masked version of the email (e.g., "m****r@bytecorp.io")

  @Smoke
  Scenario: Verify that the user can verify via Email MFA at login successfully
    Given the user's MFA method is "Email Verification"
    And the user is on the MFA verification screen
    When the user enters the correct 6-digit code from the email
    And submits the code
    Then the user is granted access to the Dashboard

  @Smoke
  Scenario: Verify that an invalid Email MFA code is rejected at login
    Given the user's MFA method is "Email Verification"
    And the user is on the MFA verification screen
    When the user enters an incorrect 6-digit code
    And submits the code
    Then an "Invalid Code" warning is displayed
    And the user remains on the MFA verification screen

  @Smoke
  Scenario: Verify that a user without MFA enabled is not prompted for MFA
    Given the user does NOT have MFA enabled on their account
    When the user enters valid email and password on the primary login page
    Then the user is granted access to the Dashboard directly
    And no MFA verification screen is shown
