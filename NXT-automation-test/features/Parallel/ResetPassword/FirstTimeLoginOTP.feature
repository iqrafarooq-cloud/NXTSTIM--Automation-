# Covers source test cases TC-4753, TC-4754, TC-4755.
#
# The first-login flow for a brand-new user: the account-creation mail carries a credential, and
# using it does not reach the app - it forces a password reset first.
#
# CORRECTIONS TO THE SOURCE TEST CASES:
#
#  1. THE ACTIVATION MAIL HAS TWO SHAPES and which one arrives is not understood - both were
#     seen hours apart on the same app and the same wizard (documented in CLAUDE.md's Auth
#     section, independently re-confirmed 2026-09-01):
#       - "Get Started with Your NXTSTIM Account", carrying the credential INLINE as
#         `Email: *…*` / `One-Time Password (OTP): *…*`;
#       - "NXTSTIM Password Reset Request", carrying only a SendGrid click-tracker LINK.
#     So TC-4753's "an email containing their login email and a one-time password" is only true
#     half the time. Asserting the OTP shape specifically would fail against an app that is
#     behaving as it does the rest of the time, so the scenario asserts that the mail arrives
#     and carries a USABLE credential of either shape, and logs which one it got. That is the
#     honest form of the requirement until the app settles on one.
#  2. THERE IS NO "Invalid OTP. Please try again." - there is no on-screen error at all.
#     Confirmed live: a refused login answers `400 {"message":"Login failed, Invalid
#     Credentials"}` and the app shows no toast, no inline message and no [role="alert"]; the
#     form just sits there still filled in. So TC-4755 is asserted against the API's own answer,
#     which is the only signal that exists. A DOM-based assertion here would be unfalsifiable.
#  3. The mail's CTA points at PRODUCTION through a click-tracker. It is never navigated to -
#     the link is resolved with a plain fetch only far enough to read its `key`, and the reset
#     is then performed against BASE_URL.
#  4. A PENDING ACCOUNT'S LOGIN IS REFUSED ON ACCOUNT STATE, BEFORE THE CREDENTIAL IS CHECKED.
#     Measured 2026-09-01: a never-activated account answers
#     `400 "Your account is in pending state, please use the link provided in your email to reset
#     your password"` for ANY password - right or wrong, identically. So TC-4755's premise, that a
#     wrong OTP produces a distinguishable credential error, is not testable on such an account:
#     there is nothing to distinguish it from. The scenario therefore asserts the falsifiable part
#     (a wrong value does not let the user in, and does not reach the reset screen) and credential
#     checking proper is covered against an ACTIVE account by SetNewPassword.feature's
#     "the old password is refused" step. Pinning "Invalid Credentials" here failed against an app
#     that was behaving correctly.
#
# DELIBERATELY NOT COVERED:
#  - TC-4756, "OTP-based login is refused once the OTP has passed its expiry window". The
#     activation credential expires TWO DAYS after the account is created and there is no way to
#     age it, mint a pre-expired one, or move the server's clock. A scenario for it could only
#     ever assert something it had not established, so it is dropped rather than left as a
#     @fixme that can never run. The sibling fact that IS measurable - a reset `key` is a JWT
#     whose `exp` claim is 12 hours after issue - is asserted by ForgotPassword.feature's
#     link-revocation scenario instead.

# @ResetPassword is a feature-level tag, not decoration: it scopes this area's Before/After
# hooks in steps/ResetPassword.ts, which provision the throwaway account each scenario needs and
# deactivate it afterwards. A scenario here without that tag gets no account and no cleanup.
@ResetPassword
Feature: First-Time Login via One-Time Password

  @Smoke
  Scenario: Verify that creating an account delivers a usable login credential by email
    # Covers: TC-4753 - see correction 1 for why "either shape" is the honest assertion.
    Given the admin has just created a new user account
    Then an activation email carrying a usable credential is received by that account

  # THE NEXT THREE SCENARIOS WERE ONE, and are the three assertions it made in order:
  # "Verify that the activation credential takes a new user to set a password, and that password
  # then works" (TC-4754). Each now carries a single assertion, and each repeats the setup the
  # dropped assertions used to sit between - so the second and third genuinely re-drive the
  # activation rather than inheriting a screen from an earlier claim.
  #
  # THE COST IS THREE PENDING ACCOUNTS RATHER THAN ONE, and it is unavoidable for two of them:
  # the activation credential is single-use in practice (setting a password activates the
  # account), so a scenario that sets one cannot hand the account to the next. Only the first
  # scenario below leaves its account untouched. Unlike SetNewPassword.feature's read-only
  # scenarios there is no shared fixture to borrow here, because what these need is a PENDING
  # account and the shared one is deliberately activated.
  #
  # The step covers BOTH mail shapes, per correction 1 - an inline OTP is typed into the login
  # form (accepted, then redirected to the forced reset), while a link is simply opened. An
  # earlier version asserted only the OTP path and failed on its first live run, because the
  # mail arrived as a LINK on all three accounts that run. That was the test being wrong about
  # the app, not the app misbehaving.

  @Smoke
  Scenario: Verify that the activation credential takes a new user to the Create a New Password screen
    # Covers: TC-4754 (the forced-reset gate). "Taken to set a new password" is the app's real
    # behaviour and it is stronger than it sounds: the credential is honoured but does NOT reach
    # the app, so this proves the gate holds. Leaves its account Pending and unspent.
    Given the admin has just created a new user account
    And the activation credential for that account has been received
    When the new user uses the activation credential
    Then the Create a New Password screen is shown

  @Smoke
  Scenario: Verify that a new user can set a password from the activation credential
    # Covers: TC-4754 (the reset itself). No "the Create a New Password screen is shown"
    # checkpoint in front of the When any more: ResetPasswordPage.setPasswordAndExpectSuccess()
    # waits for the form itself, so the synchronisation the dropped Then provided incidentally is
    # in the action rather than in a neighbouring assertion.
    Given the admin has just created a new user account
    And the activation credential for that account has been received
    When the new user uses the activation credential
    And the user sets a new password that meets all complexity requirements
    Then the password reset confirmation is shown

  @Smoke
  Scenario: Verify that the password a new user sets on activation then logs them in
    # Covers: TC-4754 (the credential works afterwards). The reset does NOT authenticate - it
    # lands on /reset-success - so the login below is a real, separate one. SetPasswordPage's own
    # setPassword() throws unless it reaches that success screen, which is why the dropped "the
    # password reset confirmation is shown" checkpoint is not needed before the login.
    Given the admin has just created a new user account
    And the activation credential for that account has been received
    When the new user uses the activation credential
    And the user sets a new password that meets all complexity requirements
    And the user logs in with the new password
    Then the login is accepted

  @Smoke
  Scenario: Verify that an incorrect one-time password does not let a new user in
    # Covers: TC-4755 - see correction 2 for why this is asserted on the API's answer rather than
    # on the screen, and correction 4 below for why the claim is "does not let them in" rather
    # than the source's "an explicit Invalid OTP error".
    Given the admin has just created a new user account
    When the new user attempts to log in with an incorrect one-time password
    Then the login is refused
    And the Create a New Password screen is not shown
