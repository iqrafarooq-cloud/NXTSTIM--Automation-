Feature: Invoice Management (Serial)

    # This file holds scenarios that must NOT run alongside the rest of the
    # fullyParallel suite. Each one reads a "before" value on some SHARED
    # live resource (Bytecorp Clinic's aggregate Credit Balance), mutates it,
    # then reads an "after" value to assert a DIRECTION of change or relies
    # on that balance being in a specific state. Running that before/mutate/
    # after sequence among the rest of the suite lets a sibling scenario's
    # own mutation of the SAME shared number land in the window between the
    # two reads and flip the observed result — measured live 2026-08-03 on
    # the Credit Balance Outline below (a real parallel run showed the
    # balance move in the opposite direction from an isolated single-scenario
    # run of the exact same action).
    #
    # Living in this folder (rather than carrying an `@Serial` tag inside
    # Invoice.feature) is what actually selects these scenarios into the
    # `chromium-serial` project in configs/playwright.config.ts, which runs
    # `fullyParallel: false` / `workers: 1` — see that project's comment for
    # why plain tag-based `--grep` filtering wasn't used instead.
    #
    # Everything else about these scenarios (step definitions, page objects,
    # Background phrasing) is unchanged from Invoice.feature — only their
    # file location moved.

    Background:
        Given that the admin is logged in and navigated to the Invoice Page

    @Smoke
    Scenario Outline: Verify that a clinic's Credit Balance changes correctly after "<source>"
        Given there exists a clinic with a Credit Balance
        When "<source>" is applied to the clinic
        Then the clinic's Credit Balance should "<direction>"

        # "a credit note" -> decrease: CORRECTED 2026-08-03. The earlier
        # "increase" reading came from runs taken before this file's own
        # Serial isolation existed to guarantee — exactly the contamination
        # this file's header comment warns about, where a concurrent
        # sibling's mutation of the same shared Credit Balance can flip the
        # observed direction of an otherwise-correct action. Root-caused via
        # tmp-probe/credit-note*.probe.spec.ts: the "Issue Credit Note" drawer
        # also had a real app-level bug (its pre-filled Amount field wasn't
        # committed to form state until clicked, so the POST silently carried
        # amount:0 and 500'd, hanging the confirm dialog indefinitely) that
        # masked the true behavior until InvoicePage.submitCreditNote() was
        # fixed to click+blur the field first. With that fixed and this
        # Outline running in true single-worker isolation, three clean
        # readings (two probes, one full scenario run) all agree: issuing a
        # credit note SPENDS DOWN existing credit to zero out the invoice's
        # Amount Due (measured $675.00 -> $660.00, a $15 decrease matching the
        # invoice's own amount) — it does not refund the invoice amount back
        # onto the account.
        Examples:
            | source                     | direction |
            | an overpayment             | increase  |
            | a manual credit adjustment | increase  |
            | a credit note              | decrease  |
            | a credit deduction         | decrease  |

    # The "overpayment" Example credits the excess onto Bytecorp Clinic's
    # shared Credit Balance (see the Outline above) — moved here (whole
    # Outline, for simplicity) so it can't run at the same time as that
    # Outline's own before/after read.
    @Smoke
    Scenario Outline: Verify that marking an invoice as paid externally with a "<allocation>" amount produces the correct payment status
        Given there exists a sent invoice with an unpaid balance
        When the admin marks the invoice as paid externally with a "<allocation>" amount
        Then a confirmation modal specific to the "<allocation>" scenario should be shown
        And the invoice's payment status should become "<resultStatus>"

        # "underpayment" -> "Partially Paid" corrected from the original "Unpaid" to
        # match confirmed live behavior (dom-recon 2026-07-31: a $5 external payment
        # against a $15 invoice left it "Partially Paid" with a $10.00 Outstanding
        # Amount) — mirrors this file's existing "Overdue is Invoice Status not
        # Payment Status" style correction elsewhere in this repo.
        #
        # "exact match"/"overpayment" -> "Paid Externally", same correction, confirmed
        # live 2026-08-02: an OFFLINE payment that settles an invoice in full resolves
        # it to "Paid Externally", never to "Paid". That is a first-class status the
        # app exposes in its own Payment Status filter list (Open / Unpaid / Paid /
        # Paid Externally / Partially Paid), and filtering by it returned exactly the
        # six externally-settled invoices. "Paid" is reserved for an ONLINE charge,
        # which is a different scenario in Invoice.feature.
        Examples:
            | allocation   | resultStatus    |
            | underpayment | Partially Paid  |
            | exact match  | Paid Externally |
            | overpayment  | Paid Externally |

    # This scenario's own assertion only reads this invoice's row-scoped
    # Outstanding Amount, not Bytecorp Clinic's shared Credit Balance - but
    # issuing a credit note still mutates that shared balance (see the
    # Credit Balance Outline above), so it lives here purely so it can't
    # land in the middle of that Outline's before/after read. The memo the
    # drawer accepts is filled but NOT asserted (decision 2026-09-03): reading
    # it back needs the issued credit-note document view, which nothing drives.
    @Smoke
    Scenario: Verify that admin can issue a credit note against a clinic's available credit
        Given a clinic has available credit and a sent invoice with an amount due
        When the admin issues a credit note from the invoice's menu
        Then the invoice's Amount Due should drop after the credit note is applied
        And the clinic's Outstanding Balance should update immediately
