# Throttling on the MFA verification endpoints.
#
# THE AUTHORITATIVE CONFIG (supplied by the team 2026-08-31) — the MFA-relevant rows,
# reproduced here because this file's numbers are only correct relative to it:
#
#   POST /auth/login                                  5 req  / 15 min
#   POST /auth/mfa/verify-login                       5 req  / 15 min   <- the login challenge
#   POST /auth/mfa/resend-email                       1 req  / 1 min
#   POST /auth/resend-otp                             3 req  / 10 min
#   POST /auth/mfa/setup/totp/verify   (first time)   5 req  / 1 hour   <- the setup handshake
#   POST /auth/mfa/setup/totp/verify-code            10 req  / 1 hour
#   MFA verify totp/email/disable/switch              5 req  / 1 hour
#   POST /auth/devices/trust                          5 req  / 1 hour
#   Global (all routes)                             100 req  / 1 min
#
# CORRECTION (2026-08-31) — the login-challenge scenario asserted the WRONG limit.
# It was written as "10 requests within 1 hour", which is `/auth/mfa/setup/totp/verify-code`
# (row 6 above), an endpoint it never touches. The login challenge posts to
# `/auth/mfa/verify-login`, capped at 5 per 15 MINUTES. The old scenario therefore spent
# twice the real allowance before expecting a block, so the throttle engaged around the
# 6th request while the burst step was still counting up to 10 — reported as
# "the limiter engaged after 5 of 10 allowed requests", i.e. the suite's own bad number
# reading as an app defect.
#
# ENDPOINT AMBIGUITY, and why it does not matter here: it is arguable that the login
# challenge is covered by "MFA verify totp/email/disable/switch" (5 req / 1 hour) rather
# than by `/auth/mfa/verify-login` (5 req / 15 min). BOTH allow 5, so the burst count —
# the only thing this file actually drives — is right either way. The two readings differ
# only in the retry-after the block reports, and that digit run is wildcarded (see below),
# so neither scenario can fail on the ambiguity.
#
# Driven with deliberately INVALID codes: each submission is a real verify request the
# server counts, but none authenticates the session off the screen, so the loop can keep
# issuing them. The in-limit requests must all be served (each rejected as a bad code);
# only the request past the cap may be throttled.
#
# @RateLimit gives each scenario a BRAND NEW throwaway account, provisioned by the @MFA
# Before hook. That is not tidiness — these scenarios exhaust an account's verify budget
# for the whole window, so a shared account makes every later scenario in the window
# report `0/5 requests served before the cap engaged`: the suite failing its own premise,
# saying nothing about the app, and unfixable by any timeout because the budget is gone.
#
# THE SPLIT INTO THREE, AND WHAT IT COSTS. This was ONE scenario asserting all three
# things in sequence (the in-limit requests are served, the request past the cap is
# blocked, a VALID code inside the same window is still blocked). It is now three, each
# repeating the earlier requests as SETUP, because a scenario may hold only one
# action -> assertion cycle. The consequence is not free, and is written down here so
# nobody quietly optimises it back: the @MFA Before hook provisions one brand new account
# PER SCENARIO, so a full run of this file now creates SIX accounts (3 scenarios x 2
# Examples rows) where it used to create two, and this app cannot delete a user. That
# cost is exactly what buys the split its correctness - the three pieces cannot share one
# account, because the second and third each need the cap to be reachable from a COLD
# budget of their own.
#
# WHICH PIECE HOLDS THE KNOWN FAILURE. The app finding on record is that neither endpoint
# actually ENFORCES its cap: all 5 in-limit requests are served with nothing throttled
# early, and the 6th comes back as an ordinary invalid-code rejection rather than a
# throttle. So "serves <allowance> requests within the limit" passes and the two "blocked"
# scenarios fail, and after the split that separation is visible per Examples row instead
# of being buried inside one red scenario. LEAVE THE TWO FAILING ONES FAILING: they are
# the report, they will go green by themselves once the limiter is enabled, and softening
# the assertion to make the suite green would delete the only measurement of it.
#
# SOURCE CORRECTION: the throttle copy is "Too many requests. Try again in <n> seconds"
# for both endpoints — confirmed by the team. The source test cases had the first-time
# Authenticator scenario expecting "Try again in 1 hour", which is the same duration
# worded differently and cannot be what the app renders.
#
# The comparison folds whitespace and wildcards DIGIT RUNS — the countdown ticks down
# between the blocked request and the read, so pinning 3600 or 900 exactly would fail on
# correct behaviour. The unit WORD is not folded, so "seconds" vs "hour" stays a real
# mismatch. The numbers in the Examples therefore document the configured window rather
# than being asserted literally.
#
# NOT COVERED by this file, deliberately, each needing work beyond changing a number:
#   - `/auth/login` (5/15min) and `/auth/mfa/resend-email` (1/1min) — exhausting either
#     would lock the acting account out of the very flow every other MFA scenario needs;
#   - `/auth/mfa/setup/totp/verify-code` (10/1hour) and `/auth/devices/trust` (5/1hour) —
#     no scenario in this repo drives those endpoints yet;
#   - the global 100/1min cap — not reachable from a single-account UI flow.
@MFA @RateLimit @timeout:900000
Feature: MFA Rate Limiting

  @Smoke
  Scenario Outline: Verify that the <endpoint> verification endpoint serves <allowance> requests within the limit
    Given the user is on the "<endpoint>" verification screen
    When the user submits the "<endpoint>" verification code <allowance> times within "<window>"
    Then the system should process the requests according to the configured rate limit
    And the request should not be blocked by the rate limiter

    Examples:
      | endpoint                 | allowance | window     | retry |
      | first-time Authenticator | 5         | 1 hour     | 3600  |
      | login MFA                | 5         | 15 minutes | 900   |

  @Smoke
  Scenario Outline: Verify that the <endpoint> verification endpoint blocks the request past <allowance> requests
    Given the user is on the "<endpoint>" verification screen
    When the user submits the "<endpoint>" verification code <allowance> times within "<window>"
    And the user submits one more "<endpoint>" verification request within the same window
    Then the system should block the request
    And the error message should be "Too many requests. Try again in <retry> seconds"

    Examples:
      | endpoint                 | allowance | window     | retry |
      | first-time Authenticator | 5         | 1 hour     | 3600  |
      | login MFA                | 5         | 15 minutes | 900   |

  @Smoke
  Scenario Outline: Verify that a valid <endpoint> verification code is still blocked past <allowance> requests
    Given the user is on the "<endpoint>" verification screen
    When the user submits the "<endpoint>" verification code <allowance> times within "<window>"
    And the user submits one more "<endpoint>" verification request within the same window
    And the user submits a valid "<endpoint>" verification code within the same window
    Then the system should block the request

    Examples:
      | endpoint                 | allowance | window     | retry |
      | first-time Authenticator | 5         | 1 hour     | 3600  |
      | login MFA                | 5         | 15 minutes | 900   |
