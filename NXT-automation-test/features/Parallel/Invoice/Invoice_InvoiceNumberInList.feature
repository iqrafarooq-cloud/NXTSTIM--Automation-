# Ticket: "Invoice Number in the Invoice Lists" — each invoice should show its number next to its
# created date, whether the admin is looking at the main Invoice Dashboard or a specific clinic's
# own invoice list.
#
# CONFIRMED LIVE 2026-11-20: this is already shipped on both grids. The Invoice Dashboard's table
# headers read "Clinic ID, Clinic Information, Invoice Type, Month Of Service, Invoice Status,
# Created On, Invoice No., Invoice Amount, Outstanding Amount, Due Date, Payment Status" — "Invoice
# No." sits immediately after "Created On", matching the acceptance criterion exactly. The clinic
# Billing > Invoices sub-tab carries the identical pair of headers.
#
# NOTE — the Invoice Dashboard grid is no longer a MUI DataGrid: both grids are now plain
# `<table>`s (same app, different component than what the rest of InvoicePage.ts/ClinicPage.ts was
# written against). See the "Table-based Invoice Dashboard list" section of InvoicePage.ts for what
# that means for the REST of this suite's Invoice coverage — out of scope for this feature, flagged
# to the user rather than fixed here.
Feature: Invoice Number in the Invoice Lists

    Background:
        Given that the admin is logged in and navigated to the Invoice Page

    @Smoke
    Scenario: Verify that the Invoice Dashboard shows each invoice's number next to its created date
        Then each invoice in the Invoice Dashboard list should show its invoice number next to its created date

    @Smoke
    Scenario: Verify that a clinic's own invoice list shows each invoice's number next to its created date
        Given the admin has sent a new invoice to a clinic
        When the admin opens that clinic's Billing Invoices sub-tab
        Then each invoice in the clinic's invoice list should show its invoice number next to its created date
