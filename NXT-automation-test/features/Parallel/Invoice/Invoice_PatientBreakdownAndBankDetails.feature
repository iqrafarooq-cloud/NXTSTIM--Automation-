# Ticket: "Patient Breakdown and Bank Details Stay on the Sent Invoice" — the New Invoice wizard's
# own live preview shows a "Total Patients Breakdown" (RPM/RTM/PCM/CCM/BHI/Unique Patients) and a
# "Pay via bank transfer" block (Bank name/Routing number/Account number/SWIFT code/Reference)
# before the admin sends; the report is that after sending, both are missing for the clinic.
#
# CONFIRMED LIVE 2026-11-20 against the real app: the wizard's preview is a `.pdf-container` that
# renders the same content the final document will, and "Download Invoice" on an already-Sent
# invoice's row menu produces a real Stripe-generated PDF carrying the identical two sections. On
# every invoice checked this way (a brand-new throwaway clinic and an existing live one, both with
# zero enrolled patients) both sections were present both before AND after sending — this scenario
# could not reproduce the reported bug as described. It is still worth keeping: it reads the
# admin's own pre-send preview rather than a hardcoded expectation, so it would catch a REAL
# regression (the two sections going missing, or diverging from what was reviewed) the moment one
# reappears, rather than merely proving "a breakdown/bank block exists somewhere".
#
# KNOWN FLAKE (measured 2026-11-20, same shape as this app's other documented staging/external-
# service hiccups): "Download Invoice" is Stripe-hosted and opens a new page that occasionally
# lands on a dead `chrome-error://` state instead of firing the download, even running alone with
# no worker contention. InvoicePage.downloadInvoicePdfForClinic() retries the click once internally;
# combined with this suite's own test-level retries it passed reliably within the normal retry
# budget across every measurement run. Do not "fix" this by removing the retry or widening scope -
# it is inherent to the external redirect, not a selector or timing bug in this file's own code.
Feature: Invoice Patient Breakdown and Bank Transfer Details Persist After Send

    Background:
        Given that the admin is logged in and navigated to the Invoice Page

    @Smoke
    Scenario: Verify that a sent invoice shows the same patient breakdown and bank transfer details the admin reviewed before sending
        Given the admin has reviewed a new invoice that shows the patient breakdown and the bank transfer details
        When they confirm and send it
        Then the invoice the clinic receives shows the same patient breakdown and the same bank transfer
