# Covers source test cases TC-4734, TC-4735, TC-4736, TC-4742, TC-4743, TC-4744, TC-4750,
# TC-4751, TC-4752, TC-4759, TC-4761, TC-4762, TC-4763, TC-4766.
#
# The screen is the app's "Create a New Password" form at `/reset-password?key=<token>`, reached
# by opening a reset link. The `key` is a JWT carrying `{ email, iat, exp }`; a forgot-password reset
# link lives 15 minutes (a new user's ACTIVATION link is the 12-hour one - do not conflate them).
#
# CORRECTIONS TO THE SOURCE TEST CASES, all measured live 2026-09-01:
#
#  1. THE MISMATCH MESSAGE IS "Passwords must match." - not the source's "Password does not
#     match". That other wording is real but belongs to a DIFFERENT surface: the in-app
#     Settings > Change Password modal, whose fields are `newPassword`/`confirmNewPassword`
#     rather than this screen's `password`/`confirmPassword`. Mixing the two up produces a
#     failure that reads like an app defect.
#  2. NOTHING CAN BE SUBMITTED UNTIL IT IS VALID. "Reset Password" stays disabled until both
#     fields are filled, matching, AND all five complexity rules pass. So every source step of
#     the form "the user submits the form, then an error is shown" is unreachable; those
#     scenarios assert the live error plus the disabled control instead.
#  3. THERE ARE NO "Weak"/"Medium"/"Strong" LABELS ANYWHERE. The strength indicator is a bar
#     only. It exposes `aria-valuenow` = (satisfied rules / 5) * 100 and is painted red below
#     50, orange below 80, green at 80 and above. The source's strength_label column was a
#     fiction, so it is kept only as a readable intent column and the assertion is on the
#     percentage and colour.
#  4. THE SOURCE'S OWN STRENGTH TABLE WAS WRONG. It called `Abcdef123` an orange/"Medium"
#     password. That password satisfies four of five rules, so the app scores it 80 and paints
#     it GREEN - correctly, by its own formula. A hardcoded expectation would have reported a
#     correct app as broken, so the checklist/strength assertions DERIVE the expectation from
#     the app's documented rules (length >= 8, /[A-Z]/, /[a-z]/, /\d/, punctuation-or-symbol)
#     and the Examples only pin the resulting colour. `abcdef12` is the genuine 3/5 orange case.
#  5. THE RESET DOES NOT LOG THE USER IN. Submitting lands on `/reset-success`, which offers a
#     "Go to Login" button; the new password has to be used in a fresh login. Treating the
#     reset as a login is what made an earlier recon pass report a vacuous "not authenticated".
#
# WHY A SCENARIO THAT SUBMITS PROVISIONS ITS OWN ACCOUNT: reaching this screen legitimately costs
# a reset request, and an account only has three before the server suspends it permanently (see
# ForgotPassword.feature's header). A scenario that submits also MOVES the account's password, so
# it cannot hand the account on.
#
# WHY A SCENARIO THAT NEVER SUBMITS DOES NOT. A read-only scenario leaves the account exactly as
# it found it, so what it needs is not an account but a `key` that is still inside its 15-minute
# life - and one key serves as many of them as fit in that window. Two mechanisms do this, and
# they are different things:
#
#  1. WITHIN one scenario, a DataTable walks every case against a single loaded form (the
#     complexity and strength scenarios below). As Scenario Outlines each Examples row
#     provisioned its own account.
#  2. ACROSS scenarios, `Given the user has opened a password reset link for the shared read-only
#     account` borrows a worker-scoped link (utils/resetPasswordAccount.ts,
#     fixtures/ResetPasswordFixture.ts). It mints a new key when the banked one is running out
#     and a new account only when the previous one's three requests are spent, and it deactivates
#     what it held at worker teardown.
#
# Mechanism 2 exists because splitting the merged scenarios one-assertion-each turned two
# read-only scenarios into four, and this app cannot delete a user: without it the split alone
# would have left two more permanent accounts on the shared tenant every run, for checks that
# change nothing. The four scenarios that use it are marked below. The four OLDER read-only
# scenarios (mismatch, complexity, strength, paste) still take an account each - they were not
# touched by the split, and moving them onto the shared link would save four more accounts per
# run whenever someone wants that.

# @ResetPassword is a feature-level tag, not decoration: it scopes this area's Before/After
# hooks in steps/ResetPassword.ts, which provision the throwaway account each scenario needs and
# deactivate it afterwards. A scenario here without that tag gets no account and no cleanup.
@ResetPassword
Feature: Set a New Password

  # THE NEXT FOUR SCENARIOS WERE ONE: "Verify that a reset password becomes the only valid
  # credential going forward" (TC-4734, TC-4735, TC-4736, TC-4766), which asserted the whole
  # end-to-end contract in four steps. Each now carries one of them, the last keeping the
  # original title because "the only valid credential" is precisely what it asserts.
  #
  # ONLY THE FIRST IS READ-ONLY, so only the first shares a link; the other three each complete a
  # reset and so each needs an account of its own. Their setups look repetitive on purpose - a
  # scenario that asserts "the old password is refused" has to have set a new one itself, or it
  # would be asserting against whatever an earlier scenario happened to leave behind.
  @Smoke
  Scenario: Verify that opening a password reset link shows the Create a New Password screen
    # Covers: TC-4734. Submits nothing, so it borrows the shared read-only link.
    Given the user has opened a password reset link for the shared read-only account
    Then the Create a New Password screen is shown

  @Smoke
  Scenario: Verify that setting a valid new password reaches the reset confirmation
    # Covers: TC-4735. No "the Create a New Password screen is shown" checkpoint in front of the
    # When any more: ResetPasswordPage.setPasswordAndExpectSuccess() waits for the form itself.
    Given a throwaway account for password reset scenarios exists
    And the user has opened a password reset link for the throwaway account
    When the user sets a new password that meets all complexity requirements
    Then the password reset confirmation is shown

  @Smoke
  Scenario: Verify that a reset password authenticates the account
    # Covers: TC-4736. The reset does NOT log the user in (correction 5), so this login is a
    # real, separate one. SetPasswordPage.setPassword() throws unless it reaches /reset-success,
    # which is why the dropped confirmation checkpoint is not needed before the login.
    Given a throwaway account for password reset scenarios exists
    And the user has opened a password reset link for the throwaway account
    When the user sets a new password that meets all complexity requirements
    And the user logs in with the new password
    Then the login is accepted

  @Smoke
  Scenario: Verify that a reset password becomes the only valid credential going forward
    # Covers: TC-4766. The login with the NEW password stays in the setup: "the old one no longer
    # works" is only meaningful once the new one demonstrably does, otherwise a reset that broke
    # the account entirely would satisfy this scenario.
    Given a throwaway account for password reset scenarios exists
    And the user has opened a password reset link for the throwaway account
    When the user sets a new password that meets all complexity requirements
    And the user logs in with the new password
    And the user attempts to log in with the old password
    Then the login is refused as invalid credentials

  @Smoke
  Scenario: Verify that a notification email is delivered once a password reset completes
    # Covers: TC-4742. Kept separate from the scenario above because it asserts a mailbox
    # outcome rather than an app one, and a mailbox timeout should not mask the credential
    # contract above (or vice versa).
    Given a throwaway account for password reset scenarios exists
    And the user has opened a password reset link for the throwaway account
    When the user sets a new password that meets all complexity requirements
    Then the password reset confirmation is shown
    And the throwaway account receives a password change confirmation email

  @Smoke
  Scenario: Verify that a reset is blocked when New Password and Confirm Password differ
    # Covers: TC-4743, TC-4763. See correction 1 for the message and 2 for why nothing is
    # submitted.
    Given a throwaway account for password reset scenarios exists
    And the user has opened a password reset link for the throwaway account
    When the user enters "ValidPass123!" as the new password
    And the user enters "DifferentPass123!" in the Confirm Password field
    Then a "Passwords must match." validation error is shown
    And the reset cannot be submitted
    And the throwaway account can still log in with its password

  # THE NEXT THREE SCENARIOS WERE ONE: "Verify that the Reset Password action stays blocked until
  # both fields are filled and matching" (TC-4744, TC-4762), which walked the control through
  # three states in one scenario. Each state is now its own scenario and each re-drives the
  # states before it, because the claim is about the control's state given what has been typed -
  # not about a sequence of edits.
  #
  # ALL THREE SUBMIT NOTHING, so all three borrow the shared read-only link rather than
  # provisioning three accounts to type into a form and read a disabled attribute.
  @Smoke
  Scenario: Verify that the reset cannot be submitted while both password fields are blank
    # Covers: TC-4744.
    Given the user has opened a password reset link for the shared read-only account
    When the user leaves the New Password and Confirm Password fields blank
    Then the reset cannot be submitted

  @Smoke
  Scenario: Verify that the reset cannot be submitted with only the New Password field filled
    # Covers: TC-4744.
    Given the user has opened a password reset link for the shared read-only account
    When the user leaves the New Password and Confirm Password fields blank
    And the user enters "ValidPass123!" as the new password
    Then the reset cannot be submitted

  @Smoke
  Scenario: Verify that the reset can be submitted once both password fields match
    # Covers: TC-4762. Leaves the form valid and the control enabled, and deliberately does not
    # click it - the shared account's password must be exactly what the next borrower expects.
    Given the user has opened a password reset link for the shared read-only account
    When the user leaves the New Password and Confirm Password fields blank
    And the user enters "ValidPass123!" as the new password
    And the user enters "ValidPass123!" in the Confirm Password field
    Then the reset can be submitted

  @Smoke
  Scenario: Verify that passwords failing the complexity rules are rejected on the reset screen
    # Covers: TC-4750. Each row fails exactly one rule, so every rejection is attributable to it.
    #
    # A table rather than a Scenario Outline, and here it saves more than time: as an Outline
    # each row provisioned its OWN throwaway account (reaching this screen costs a reset
    # request), so four rows meant four accounts that can never be deleted from the shared
    # tenant. One table walks all four against one reset link.
    Given a throwaway account for password reset scenarios exists
    And the user has opened a password reset link for the throwaway account
    Then each of these passwords is rejected as too weak and cannot be submitted:
      | password            | fails_rule           |
      | short1              | 8 characters minimum |
      | alllowercase123     | One uppercase letter |
      | NOSPECIALCHARACTER1 | One lowercase letter |
      | NoDigitsHere!       | A number             |

  @Smoke
  Scenario: Verify that the strength indicator and requirement checklist update live as a password is typed
    # Covers: TC-4751, TC-4759. See corrections 3 and 4 - strength_label is documentation only;
    # the assertion is on the app's own percentage (derived from its own rules) and the bar
    # colour. A table rather than an Outline, for the account cost described above.
    #
    # The `expected_score` column is what makes correction 4 visible at a glance: Abcdef123
    # scores 80, which is GREEN by the app's own <50/<80/>=80 thresholds, not the "Medium
    # orange" the source test case claimed.
    Given a throwaway account for password reset scenarios exists
    And the user has opened a password reset link for the throwaway account
    Then the strength indicator classifies each of these passwords:
      | password     | strength_label | expected_score | expected_colour |
      | abc123       | Weak           | 40             | red             |
      | abcdef12     | Medium         | 60             | orange          |
      | Abcdef123    | Strong         | 80             | green           |
      | Abcdef123!@# | Strong         | 100            | green           |

  @Smoke
  Scenario: Verify that the Confirm Password field blocks pasted input and requires manual entry
    # Covers: TC-4752, TC-4761. The field's onPaste/onCopy/onCut/onContextMenu all
    # preventDefault, so the assertion is that a paste event is cancelled and Ctrl+V leaves the
    # field empty - AND that typing still works, without which "paste is blocked" would be
    # indistinguishable from "the field is read-only".
    Given a throwaway account for password reset scenarios exists
    And the user has opened a password reset link for the throwaway account
    When the user attempts to paste a password into the Confirm Password field
    Then the paste is blocked and the value must be typed manually
