# Pinned Notes on the patient's monitoring page (user story: "As a nurse, I want pinned notes to be
# visible on the patient's monitoring page"). No Testiny cases exist; the acceptance criteria are
# the spec, and every selector was measured live on the QA build on 2026-11-16 (see the "Pinned
# Notes" section of pages/MonitoringPage.ts).
#
# Roles: the ADMIN pins (its own browser context) and the NURSE views - the story's "another nurse"
# with the accounts .env provides (decided with the user 2026-11-16).
#
# Serial, on ONE reference patient (PINNED_NOTES_PATIENT_ID, default 497398): a patient holds at
# most three pins, so parallel scenarios on one patient would take each other's pins. Every
# scenario starts by unpinning and deleting the suite's own "PinQA" notes; it refuses to touch
# anyone else's.
#
# How the build differs from the story (the live app is asserted wherever the two disagree):
#   - pinned notes render as CHIPS (tag + title + NEW badge); the title, author, avatar, timestamp
#     and body are on the chip's HOVER CARD, which is where "Read more" lives;
#   - pinning requires a TAG ("Tag Pinned Note" dialog) and is capped at three per patient - both
#     asserted below as negative cases;
#   - the "New" highlight is shown on a freshly pinned note. WHEN it clears was not measurable: it
#     stayed after the pinning nurse opened the note and reloaded, so only its presence is asserted;
#   - "with that note in view": pinned notes always sort to the top of the sidebar, so this holds
#     by construction on any patient; the check is still made.
#
# EXPECTED TO FAIL BY DESIGN (do not relax them): the two collapse scenarios. The band ships no
# collapse control (2026-11-16), so they fail with an [AppFinding] naming the buttons it does offer,
# and go green by themselves once a toggle ships. "Across patients" persistence needs a second
# patient with pins and is not covered until the control exists to measure.

Feature: Monitoring Pinned Notes

    Background:
        Given the Nurse is logged in and navigated to the Monitoring Page

    @Smoke
    Scenario: Verify that the nurse can see the Pinned Notes section below the patient header and above the program tabs
        Given the reference patient has no pinned notes
        And the admin has pinned new notes tagged "P1"
        When the nurse opens the reference patient's monitoring page
        Then the Pinned Notes section should be displayed below the patient header and above the program tabs

    @Smoke
    Scenario: Verify that the nurse can see every pinned note in the same order as the notes sidebar
        Given the reference patient has no pinned notes
        And the admin has pinned new notes tagged "P1, P3, NIL"
        When the nurse opens the reference patient's monitoring page
        Then the Pinned Notes section should list every pinned note in the same order as the notes sidebar

    @Smoke
    Scenario: Verify that the nurse can see a pinned note's title, author, avatar, timestamp and body
        Given the reference patient has no pinned notes
        And the admin has pinned new notes tagged "P3"
        When the nurse opens the reference patient's monitoring page
        And the nurse hovers over the pinned note
        Then the pinned note should show its title, tag, the author's avatar and name, the timestamp and the body

    @Smoke
    Scenario: Verify that a long pinned note body is truncated with a Read more control
        Given the reference patient has no pinned notes
        And the admin has pinned a new long note tagged "P1"
        When the nurse opens the reference patient's monitoring page
        And the nurse hovers over the pinned note
        Then the pinned note body should be truncated with a Read more control

    @Smoke
    Scenario: Verify that the nurse can expand a long pinned note in place with Read more
        Given the reference patient has no pinned notes
        And the admin has pinned a new long note tagged "P1"
        When the nurse opens the reference patient's monitoring page
        And the nurse hovers over the pinned note
        And the nurse selects Read more on the pinned note
        Then the pinned note body should expand in place

    @Smoke
    Scenario: Verify that a short pinned note does not offer Read more
        Given the reference patient has no pinned notes
        And the admin has pinned new notes tagged "NIL"
        When the nurse opens the reference patient's monitoring page
        And the nurse hovers over the pinned note
        Then the pinned note should not offer a Read more control

    @Smoke
    Scenario: Verify that the Pinned Notes section is not displayed for a patient with no pinned notes
        Given the reference patient has no pinned notes
        When the nurse opens the reference patient's monitoring page
        Then the Pinned Notes section should not be displayed

    @Smoke
    Scenario: Verify that the nurse can open a pinned note in the notes sidebar by selecting it
        Given the reference patient has no pinned notes
        And the admin has pinned new notes tagged "P1"
        When the nurse opens the reference patient's monitoring page
        And the nurse selects the pinned note
        Then the notes sidebar should open with the pinned note in view

    @Smoke
    Scenario: Verify that a note pinned from the sidebar appears for the nurse without a page refresh
        Given the reference patient has no pinned notes
        And the nurse opens the reference patient's monitoring page
        When the admin pins a new note tagged "P1"
        Then the pinned note should appear in the Pinned Notes section without a page refresh

    @Smoke
    Scenario: Verify that unpinning the last note removes it and the section without a page refresh
        Given the reference patient has no pinned notes
        And the admin has pinned new notes tagged "P1"
        And the nurse opens the reference patient's monitoring page
        When the admin unpins the pinned note
        Then the unpinned note should disappear from the Pinned Notes section without a page refresh
        And the Pinned Notes section should not be displayed

    @Smoke
    Scenario: Verify that a newly pinned note is highlighted as new for the nurse
        Given the reference patient has no pinned notes
        And the admin has pinned new notes tagged "P3"
        When the nurse opens the reference patient's monitoring page
        Then the pinned note should be highlighted as new

    @Smoke
    Scenario: Verify that a note cannot be pinned without choosing a tag
        Given the reference patient has no pinned notes
        When the admin adds a new unpinned note
        And the admin starts pinning the new note without choosing a tag
        Then the note should not be pinnable until a tag is chosen

    @Smoke
    Scenario: Verify that a fourth note cannot be pinned while three are pinned
        Given the reference patient has no pinned notes
        And the admin has pinned new notes tagged "P1, P3, NIL"
        When the admin adds a new unpinned note
        Then the new note should not be pinnable because 3 notes are already pinned

    @Smoke
    Scenario: Verify that the notes sidebar keeps its existing controls alongside pinned notes
        Given the reference patient has no pinned notes
        And the admin has pinned new notes tagged "P1"
        When the nurse opens the reference patient's monitoring page
        And the nurse opens the notes sidebar
        Then the notes sidebar should keep its existing controls

    @Smoke
    Scenario: Verify that the nurse can collapse the Pinned Notes section
        Given the reference patient has no pinned notes
        And the admin has pinned new notes tagged "P1"
        When the nurse opens the reference patient's monitoring page
        And the nurse collapses the Pinned Notes section
        Then the Pinned Notes section should be collapsed

    @Smoke
    Scenario: Verify that the collapsed Pinned Notes section stays collapsed in a new session
        Given the reference patient has no pinned notes
        And the admin has pinned new notes tagged "P1"
        When the nurse opens the reference patient's monitoring page
        And the nurse collapses the Pinned Notes section
        And the nurse opens the reference patient's monitoring page in a new browser session
        Then the Pinned Notes section should still be collapsed in the new session
