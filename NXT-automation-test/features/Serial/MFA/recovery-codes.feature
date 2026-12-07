
@MFA @RecoveryCodes @timeout:900000
Feature: MFA Recovery Codes

  @Smoke
  Scenario: Verify that the Recovery Codes modal launches after successful Authenticator App activation
    Given the user is logged into the NXTSTIM portal
    And the user has completed the 6-digit verification handshake to activate the Authenticator App
    When the user clicks "Complete" on the activation screen
    Then a "Recovery Codes" modal overlay is immediately displayed

  @Smoke
  Scenario: Verify that the Recovery Codes modal displays the warning banner
    Given the "Recovery Codes" modal is displayed
    Then a warning banner is shown stating "Copy or save this now, these won't be shown again."

  @Smoke
  Scenario: Verify that the Recovery Codes modal displays the descriptive header
    Given the "Recovery Codes" modal is displayed
    Then a descriptive header reads "If you lose access to your auth app, you can login using your recovery codes. Each code can only be used once."

  @Smoke
  Scenario: Verify that ten unique backup codes are generated
    Given the "Recovery Codes" modal is displayed
    Then a code grid is shown containing exactly 10 unique alphanumeric backup codes

  @Smoke
  Scenario: Verify that the user can download the recovery codes as a text file
    Given the "Recovery Codes" modal is displayed with the code grid
    When the user clicks the "Download" button
    Then a clean .txt file is downloaded
    And the file contains the raw recovery tokens in plain text

  @Smoke
  Scenario: Verify that the user can copy the recovery codes to the clipboard
    Given the "Recovery Codes" modal is displayed with the code grid
    When the user clicks the "Copy" button
    Then the plain-text block of all recovery codes is copied to the clipboard

  @Smoke
  Scenario: Verify that the user can close the Recovery Codes modal
    Given the "Recovery Codes" modal is displayed
    When the user clicks the "Continue" button
    Then the modal is closed

  @Smoke
  Scenario: Verify that the Regenerate Backup Codes link is available after the initial generation
    Given MFA via Authenticator App has been successfully activated
    And the initial recovery codes have been generated
    When the user navigates to the Authenticator App configuration settings
    Then a "Regenerate Backup Codes" link is displayed

  @Smoke
  Scenario: Verify that the Regenerate Backup Codes verification offers a backup code alternative
    Given the "Regenerate Backup Codes" link is displayed under the Authenticator App settings
    When the user clicks "Regenerate Backup Codes"
    Then the MFA verification process is re-triggered
    And a "Use a backup code instead" option is available

  @Smoke
  Scenario: Verify that the user can regenerate the backup codes
    Given the "Regenerate Backup Codes" link is displayed under the Authenticator App settings
    When the user clicks "Regenerate Backup Codes"
    Then the MFA verification process is re-triggered
    And upon successful verification, a new set of 10 unique recovery codes is generated
    And all previously issued recovery codes are invalidated

  @Smoke
  Scenario: Verify that old recovery codes are invalid after regeneration
    Given the user has regenerated their backup codes
    When the user attempts to use an old recovery code to log in
    Then the login attempt is rejected
    And an error message is displayed
