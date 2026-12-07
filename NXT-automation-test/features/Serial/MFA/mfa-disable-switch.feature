
@MFA @DisableSwitch @timeout:900000
Feature: MFA Disable and Method Switching

  @Smoke
  Scenario: Verify that the user can disable an enabled MFA method
    Given MFA is enabled via "Authenticator App"
    When the user clicks "Disable" next to the enabled method
    Then a confirmation modal is displayed
    And the modal asks for a verification code from the currently enabled MFA method

  @Smoke
  Scenario: Verify that the user can confirm the MFA disable with a valid code
    Given the disable confirmation modal is displayed
    When the user enters a valid verification code
    And the user confirms the action
    Then MFA is disabled successfully
    And the "Enabled" chip is removed from the method
    And the "Disable" option is no longer available

  # The four scenarios below were one "toggle back and forth" scenario until the
  # one-behaviour split. The last two deliberately repeat the earlier toggles as
  # SETUP rather than asserting them again: what they are about is that the swap
  # still works on the way BACK, which only exists after a round trip. Do not
  # "simplify" their setup down to a single toggle - that would test the first
  # swap twice and the return swap never.
  @Smoke
  Scenario: Verify that the disable modal's authenticator code step offers a backup code option
    Given the disable confirmation modal is displayed
    When the user proceeds to the authenticator code step
    Then an authenticator code entry field is displayed
    And a "Use a backup code instead" option is available

  @Smoke
  Scenario: Verify that the user can switch the disable modal to backup recovery code entry
    Given the disable confirmation modal is displayed
    When the user proceeds to the authenticator code step
    And the user chooses to "Use a backup code instead"
    Then a backup recovery code entry field is displayed
    And a "Use authenticator code instead" option is available

  @Smoke
  Scenario: Verify that the user can switch back to the authenticator code entry on the disable modal
    Given the disable confirmation modal is displayed
    When the user proceeds to the authenticator code step
    And the user chooses to "Use a backup code instead"
    And the user chooses to "Use authenticator code instead"
    Then an authenticator code entry field is displayed
    And a "Use a backup code instead" option is available

  @Smoke
  Scenario: Verify that the user can switch back to the backup recovery code entry on the disable modal
    Given the disable confirmation modal is displayed
    When the user proceeds to the authenticator code step
    And the user chooses to "Use a backup code instead"
    And the user chooses to "Use authenticator code instead"
    And the user chooses to "Use a backup code instead"
    Then a backup recovery code entry field is displayed

  @Smoke
  Scenario: Verify that the user can disable MFA using a backup recovery code instead of the authenticator code
    Given MFA via Authenticator App has been freshly activated with backup codes saved
    When the user clicks "Disable" next to the enabled method
    And the user confirms turning off Multifactor Authentication
    And the user chooses to "Use a backup code instead"
    And the user enters a valid backup recovery code
    And the user confirms the action
    Then MFA is disabled successfully
    And the "Enabled" chip is removed from the method
    And the "Disable" option is no longer available

  @Smoke
  Scenario: Verify that MFA is not disabled when an invalid authenticator code is entered
    Given the disable confirmation modal is displayed
    When the user proceeds to the authenticator code step
    And the user enters an invalid 6-digit code
    And the user attempts to confirm the disable
    Then the code verification fails
    And the MFA method remains enabled

  @Smoke
  Scenario: Verify that MFA is not disabled when an invalid backup recovery code is entered
    Given the disable confirmation modal is displayed
    When the user proceeds to the authenticator code step
    And the user chooses to "Use a backup code instead"
    And the user enters an invalid backup recovery code
    And the user attempts to confirm the disable
    Then the code verification fails
    And the MFA method remains enabled

  @Smoke
  Scenario Outline: Verify that the user can switch the MFA method from <from> to <to>
    Given MFA is currently enabled via "<from>"
    When the user selects the "<to>" radio button
    Then a "Switch multi-factor authentication method" modal is displayed

    Examples:
      | from               | to                 |
      | Email Verification | Authenticator App  |
      | Authenticator App  | Email Verification |

  # Split from one "confirm the switch" scenario. The two halves are genuinely
  # different behaviours, and CONFIRMED live: committing the identity gate does
  # NOT complete the switch, it only OPENS the new method's setup, and the old
  # method stays enabled until that setup finishes (see completeSetupForMethod in
  # steps/MFA.ts). So the second scenario has to re-drive Proceed as setup.
  @Smoke
  Scenario Outline: Verify that confirming the switch from <from> to <to> starts the new method's setup
    Given the "Switch multi-factor authentication method" modal is displayed switching from "<from>" to "<to>"
    When the user clicks "Proceed"
    Then the setup flow for the new method (<to>) begins immediately

    Examples:
      | from               | to                 |
      | Email Verification | Authenticator App  |
      | Authenticator App  | Email Verification |

  @Smoke
  Scenario Outline: Verify that the user can complete the switch of the MFA method from <from> to <to>
    Given the "Switch multi-factor authentication method" modal is displayed switching from "<from>" to "<to>"
    When the user clicks "Proceed"
    And the user completes the setup for the new method "<to>"
    Then the old MFA method (<from>) is automatically deactivated
    And an "Enabled" chip is displayed next to "<to>"

    Examples:
      | from               | to                 |
      | Email Verification | Authenticator App  |
      | Authenticator App  | Email Verification |

  @Smoke
  Scenario: Verify that the user can cancel switching the MFA method
    Given the "Switch multi-factor authentication method" modal is displayed
    When the user dismisses or cancels the modal
    Then the previously enabled MFA method remains active
    And no changes are made
