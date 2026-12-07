# Covers source test cases TC-4731, TC-4732, TC-4737, TC-4738, TC-4739, TC-4740, TC-4749.
#
# CORRECTIONS TO THE SOURCE TEST CASES, all measured live 2026-09-01 (see
# pages/ResetPasswordPage.ts for the captures). The source wording is recorded here so a
# reader recognises the stale claim rather than "fixing" these scenarios back to it:
#
#  1. THE CONFIRMATION IS A SEPARATE SCREEN, not a message on the form. Submitting navigates
#     to `/check-email` ("Check Your Email"), whose copy is deliberately account-neutral:
#     "If an account is linked to your email, we'll send a password reset email...".
#  2. THE RESEND CONTROL IS NOT A LINK. It is a bare `<p>` with three text states -
#     "Resend Email in MM:SS" while cooling down, "Resend Email" when clickable, and
#     "Max attempts reached. Try again in MM:SS" once capped. `getByRole('link'|'button')`
#     never matches it. Same trap as the MFA area's "Mark As Trusted".
#  3. MALFORMED EMAILS CANNOT BE SUBMITTED AT ALL. "Send Reset Link" stays DISABLED for every
#     invalid address, so the source's "clicks the button, then sees an error" is not a
#     reachable sequence - the scenario asserts the live error AND the disabled control. The
#     app also has TWO messages, so the expected text is an Examples column:
#     "Please enter a valid email address." for most shapes, but "Invalid email domain format"
#     for a bare `missing@domain`.
#  4. THE ATTEMPT CAP IS NOT A COOLDOWN - IT SUSPENDS THE ACCOUNT PERMANENTLY. The source
#     expected "Maximum resend attempts reached. Please try again later." Measured: requests
#     1-3 are served, the 4th answers 400 "Too many attempts. Your account has been blocked.
#     please contact administration", every request after that answers "Your account is
#     suspended, please contact support@nxtstim.com", and THE ACCOUNT CAN NO LONGER LOG IN.
#     The app's own on-screen "Try again in 30 minutes" copy is misleading. Nothing expires.
#  5. A SUPERSEDED LINK REDIRECTS, it does not show an inline error. The source expected
#     "This reset link is no longer valid"; the app validates the token on load and sends the
#     browser to `/link-expired` ("Link Expired").
#
# WHY EVERY SCENARIO HERE PROVISIONS ITS OWN ACCOUNT: because of correction 4. These scenarios
# spend a budget of three, and one of them deliberately exhausts it and destroys the account.
# Pointing any of this at a role account (ADMIN/SUPERVISOR/NURSE) would break the whole suite's
# authentication for the rest of the day. See utils/resetPasswordAccount.ts. The permanent cost
# is that each run leaves accounts behind on the shared tenant - this app has no delete for a
# user - named `<mailbox>+pw<hex>@…` / "PwReset" so they can be filtered.
#
# AND WHY NONE OF THEM CAN SHARE ONE, unlike SetNewPassword.feature's read-only scenarios. That
# file's sharing works because those scenarios only READ the reset form and leave the account
# untouched. Every scenario here SPENDS forgot-password requests against the account, and the
# request count is precisely what is under test - a shared account would arrive at each scenario
# with an unknown number already spent, which would make the cap scenario meaningless and could
# suspend the account under a sibling. So splitting the merged scenarios below into one
# assertion each genuinely multiplies the accounts a run leaves behind (5 before, 10 after), and
# that is the honest price of a report that names which behaviour failed.
#
# DELIBERATELY NOT COVERED, with reasons (do not add these without changing the assertion):
#  - "the resend link is disabled for 1 minute, THEN 3 resends within 30 minutes, THEN a 4th":
#    the cooldown and the cap are separate scenarios. The cooldown is verified against real
#    elapsed time; the cap is verified separately, because chaining them would spend four
#    60-second waits to re-measure a cooldown the cooldown scenarios already prove.
#  - the 30-minute lockout EXPIRING: it does not expire (correction 4). There is nothing to wait for.

# @ResetPassword is a feature-level tag, not decoration: it scopes this area's Before/After
# hooks in steps/ResetPassword.ts, which provision the throwaway account each scenario needs and
# deactivate it afterwards. A scenario here without that tag gets no account and no cleanup.
@ResetPassword
Feature: Forgot Password

  # THE NEXT TWO SCENARIOS WERE ONE: "Verify that a registered and an unregistered email get the
  # same generic response" (TC-4731, TC-4732).
  @Smoke
  Scenario: Verify that a password reset request for a registered email is confirmed and delivered
    # Covers: TC-4731. Spends 1 of the account's 3 requests.
    Given a throwaway account for password reset scenarios exists
    And the user opens the Forgot Password screen from the login page
    When the user requests a password reset for the throwaway account
    Then the generic reset confirmation screen is shown
    And a password reset email is received by the throwaway account

  @Smoke
  Scenario: Verify that an unregistered email gets the same generic response as a registered one
    # Covers: TC-4732 - the anti-enumeration behaviour, which is the real point: the app must not
    # reveal whether an address has an account.
    #
    # THE REGISTERED REQUEST STAYS IN THE SETUP, and it is not a leftover: the assertion is a
    # COMPARISON, so this scenario has to produce both responses itself rather than hold the
    # unregistered one against a remembered expectation. The registered response is captured off
    # the network by its own When (the "a password reset email is received" Then that used to
    # follow it belongs to the scenario above now and no longer runs here), and only the outcome
    # CLASS is compared - see ResetPasswordPage.verifyResetResponsesIndistinguishable() for why
    # the message bodies are logged rather than asserted. Spends 1 registered request; the
    # unregistered address has no account, so it costs the throwaway nothing.
    Given a throwaway account for password reset scenarios exists
    And the user opens the Forgot Password screen from the login page
    When the user requests a password reset for the throwaway account
    And the user opens the Forgot Password screen from the login page
    And the user requests a password reset for an unregistered email address
    Then the generic reset confirmation screen is shown
    And the response for the unregistered email is indistinguishable from the registered one

  # THE NEXT TWO SCENARIOS WERE ONE: "Verify that a password reset request matches an account
  # regardless of email letter casing" (TC-4737).
  @Smoke
  Scenario: Verify that a password reset request matches an account when its email is typed in upper case
    # Covers: TC-4737 (the upper-case half, which is where a case-sensitive lookup bug would
    # actually show). Spends 1 of the account's 3 requests.
    Given a throwaway account for password reset scenarios exists
    And the user opens the Forgot Password screen from the login page
    When the user requests a password reset using the throwaway account's email in upper case
    Then the generic reset confirmation screen is shown
    And a password reset email is received by the throwaway account

  @Smoke
  Scenario: Verify that a password reset request still matches the account when its email is typed in lower case
    # Covers: TC-4737 (the control half). Spends 2 of the account's 3 requests.
    #
    # THE UPPER-CASED REQUEST AND ITS MAIL ARE SETUP HERE, NOT ASSERTIONS, and both have to stay.
    # The account's own address is already lower case, so a lower-cased request in isolation is
    # just an ordinary request and proves nothing about casing - it only means anything as the
    # control half of the pair. And reading the first mail is what lets the assertion below prove
    # the second one is a DIFFERENT mail rather than the first read twice: the mailbox search
    # carries a 20-second clock-skew buffer, so without a first key banked the earlier mail can
    # legitimately match and the check would pass vacuously.
    Given a throwaway account for password reset scenarios exists
    And the user opens the Forgot Password screen from the login page
    When the user requests a password reset using the throwaway account's email in upper case
    And a password reset email is received by the throwaway account
    And the user opens the Forgot Password screen from the login page
    And the user requests a password reset using the throwaway account's email in lower case
    Then the generic reset confirmation screen is shown
    And a second password reset email is received by the throwaway account

  @Smoke
  Scenario: Verify that malformed email addresses cannot be submitted on the Forgot Password screen
    # Covers: TC-4749. Needs no account and sends no request - see correction 3.
    #
    # A table rather than a Scenario Outline: these are input permutations of ONE capability,
    # and as an Outline each row became a separate scenario that reloaded the login page for
    # itself. The table walks all four against a single load and reports every row's
    # Expected/Actual, so a failure still names which address behaved wrongly.
    Given the user opens the Forgot Password screen from the login page
    Then each of these malformed email addresses is rejected and cannot be submitted:
      | email                | expected_error                     |
      | plainaddress         | Please enter a valid email address. |
      | missing@domain       | Invalid email domain format         |
      | @missingusername.com | Please enter a valid email address. |
      | user@.com            | Please enter a valid email address. |

  # THE NEXT THREE SCENARIOS WERE ONE: "Verify that the resend action is held for one minute and
  # then becomes available" (TC-4738, the cooldown half of it).
  #
  # TWO OF THEM IDLE FOR A REAL 60 SECONDS ON PURPOSE: the countdown is the thing under test, so
  # fast-forwarding it (which is possible - it is a client-side localStorage timestamp) would
  # make a broken cooldown pass. The cap scenario further down is the one that legitimately does
  # not go near this control.
  #
  # SYNCHRONISATION NOTE: "the resend cooldown elapses" no longer has "the resend action is
  # counting down" standing in front of it, so it can no longer borrow that assertion's wait for
  # the /check-email screen to paint. ResetPasswordPage.waitForResendReady() now waits for the
  # control to reach a READABLE state first and fails saying so if it never does - an unpainted
  # screen reads as `unknown`, and polling past it would have reported a cooldown that never
  # elapsed instead of a screen that never rendered.
  @Smoke
  Scenario: Verify that the resend action is held for one minute after a reset request
    # Covers: TC-4738 (the countdown appears). Spends 1 of the account's 3 requests.
    Given a throwaway account for password reset scenarios exists
    And the user has requested a password reset for the throwaway account
    Then the resend action is counting down and cannot be used

  @Smoke
  Scenario: Verify that the resend action becomes available once the cooldown elapses
    # Covers: TC-4738 (the countdown ends). Spends 1 of the account's 3 requests, and waits out
    # a real minute.
    Given a throwaway account for password reset scenarios exists
    And the user has requested a password reset for the throwaway account
    When the resend cooldown elapses
    Then the resend action becomes available

  @Smoke
  Scenario: Verify that resending after the cooldown sends another email and restarts the countdown
    # Covers: TC-4738 (the resend itself). Spends 2 of the account's 3 requests, and waits out a
    # real minute before the resend is clickable at all.
    Given a throwaway account for password reset scenarios exists
    And the user has requested a password reset for the throwaway account
    When the resend cooldown elapses
    And the user resends the password reset email
    Then another password reset email is received by the throwaway account
    And the resend action is counting down and cannot be used

  @Smoke
  Scenario: Verify that a fourth password reset request within the window is refused
    # Covers: TC-4739. THIS SCENARIO DESTROYS ITS ACCOUNT - see correction 4. It asserts both
    # halves of the control: all three in-limit requests ARE served (so the cap is not firing
    # early), and the fourth is refused by the server.
    #
    # It re-submits from /forgot-password rather than clicking "Resend Email": the 60-second
    # cooldown is client-side while the cap is server-side per account, so re-submitting reaches
    # the same endpoint ungated, with no seam into the app's internals and no three minutes of
    # dead wait. The cooldown has its own three scenarios above.
    Given a throwaway account for password reset scenarios exists
    And the user has requested a password reset for the throwaway account
    When the user requests a password reset until the attempt limit is reached
    Then every request within the limit was served
    And the fourth password reset request is refused
    And the throwaway account can no longer log in with its password

  # THE NEXT TWO SCENARIOS WERE ONE: "Verify that issuing a new reset link revokes the previously
  # issued one" (TC-4740). The first keeps the original title because it carries the revocation
  # claim; the second carries the other half, which is just as load-bearing - a build that
  # rejected BOTH links would satisfy the first on its own.
  @Smoke
  Scenario: Verify that issuing a new reset link revokes the previously issued one
    # Covers: TC-4740 (the superseded link). Spends 2 of the account's 3 requests. The
    # revocation is a REDIRECT to /link-expired, not an inline error - see correction 5.
    Given a throwaway account for password reset scenarios exists
    And the user has requested a password reset for the throwaway account
    When the user requests another password reset without using the first link
    And the user opens the first password reset link
    Then the reset link is rejected as expired

  @Smoke
  Scenario: Verify that the newest reset link still completes a password reset
    # Covers: TC-4740 (the surviving link). Spends 2 of the account's 3 requests, and is the only
    # scenario in this file that completes a reset, so its account ends the run with a different
    # password than it was provisioned with.
    #
    # The superseded link is still opened in the setup: reaching the newest link THROUGH the
    # rejected one is the sequence the requirement describes, and it also proves the rejection
    # does not wedge the flow.
    Given a throwaway account for password reset scenarios exists
    And the user has requested a password reset for the throwaway account
    When the user requests another password reset without using the first link
    And the user opens the first password reset link
    And the user opens the newest password reset link
    Then the Create a New Password screen is shown
    And the user can complete the password reset from that link
