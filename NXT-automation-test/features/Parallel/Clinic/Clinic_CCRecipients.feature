# Ticket: "CC Additional Recipients for a Clinic" — when creating a clinic the admin can add one
# or more additional email addresses that get copied on every invoice sent to that clinic
# afterwards, without re-adding them each time; editing a clinic lets the admin add/change/remove
# them, and the change applies to invoices sent after the edit.
#
# CONFIRMED LIVE 2026-11-20: the UI never says "CC". The only matching mechanism on either the Add
# Clinic wizard's Clinic Profile step or the Edit Clinic modal is a repeatable "Secondary Email"
# field (`input[name$="secondaryEmails.<n>"]`), added via a plain "Add Secondary Email" link (not a
# button), each with its own "Remove" control, validated with this app's shared
# "Please enter a valid email address." copy. The New Invoice wizard's own clinic-info panel echoes
# it back as "Secondary Email" right next to "Primary Email", and the Clinic Profile detail tab
# lists it under "Secondary Emails" in Contact Info.
#
# CONFIRMED APP DEFECT (measured 2026-11-20, four independent mailbox reads spanning up to a
# 1-hour window, the last with no subject filter at all): sending an invoice to a clinic with a
# secondary email reliably delivers "New invoice from NXTSTIM #<number>" to the clinic's PRIMARY
# contact/billing address, but the secondary address never receives anything — not that mail, not
# any mail at all, in the same window. The field is stored and displayed everywhere; the outbound
# invoice email simply does not read it. The three scenarios below asserting delivery are expected
# to FAIL until this is fixed — do not soften them to match the current app. The two UI-only
# scenarios (adding an invalid address is rejected; editing can add/change/remove the field) are
# real app behaviour today and pass.
Feature: CC Additional Recipients for a Clinic

    Background:
        Given that the admin is logged in and navigated to the Clinics Page

    @Smoke
    Scenario: Verify that an invalid CC recipient email address cannot be added while creating a clinic
        Given the admin is filling in a new clinic's profile details
        When they type an invalid email address into a CC recipient field
        Then the CC recipient field should show an invalid email error
        And the clinic should not be submittable

    @Smoke
    Scenario: Verify that the admin can add one or more valid CC recipients while creating a clinic
        When the admin creates a new clinic with two CC recipient email addresses
        Then the new clinic's profile should list both CC recipients as its Secondary Emails

    @Smoke
    Scenario: Verify that an invoice sent to a clinic copies its CC recipients on the invoice email
        Given a clinic has a CC recipient
        When the admin sends an invoice to that clinic
        Then the clinic receives the invoice email, and the CC recipient is copied on it

    @Smoke
    Scenario: Verify that the admin does not have to re-add a clinic's CC recipients for a later invoice
        Given a clinic has a CC recipient
        And the admin has already sent one invoice to that clinic
        When the admin sends a second invoice to the same clinic without adding any recipients
        Then the clinic's CC recipient is copied on the second invoice too

    @Smoke
    Scenario: Verify that editing a clinic can add, change and remove its CC recipients
        Given a clinic already exists with one CC recipient
        When the admin edits the clinic to add a second CC recipient
        And the admin edits the clinic to replace the first CC recipient with a new address
        And the admin edits the clinic to remove the second CC recipient
        Then the clinic's profile should list only the replacement CC recipient as its Secondary Email

    @Smoke
    Scenario: Verify that a CC recipient added by editing a clinic is copied on invoices sent after the edit
        Given a clinic already exists with no CC recipients
        When the admin edits the clinic to add a CC recipient
        And the admin sends an invoice to that clinic
        Then the clinic's CC recipient is copied on that invoice
