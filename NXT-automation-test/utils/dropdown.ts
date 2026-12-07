import { Page } from '@playwright/test';

/**
 * Selects an option from a dropdown, identified by its visible label text.
 * Works for both native <select> elements and custom dropdowns (e.g. MUI
 * Select/Autocomplete, which render a clickable trigger plus a popup listbox
 * rather than a real <select>) — the caller doesn't need to know which kind
 * a given form uses.
 *
 * @param page       Playwright page the form lives on.
 * @param labelName  The dropdown's associated label text (e.g. "Gender").
 * @param optionText The option to select, matched by its visible text
 *                    (e.g. "Female"). Partial/case-insensitive match.
 */
export async function selectDropdownOption(
  page: Page,
  labelName: string,
  optionText: string
): Promise<void> {
  const control = await locateDropdownControl(page, labelName);
  await control.waitFor({ state: 'visible', timeout: 10000 });

  const tagName = await control.evaluate((el) => el.tagName.toLowerCase());
  if (tagName === 'select') {
    await control.selectOption({ label: optionText });
    return;
  }

  // Custom dropdowns (MUI Select/Autocomplete) render their popup listbox in
  // a portal appended to <body>, not inside the form, so search the whole
  // page rather than scoping to `control`.
  const option = page.getByRole('option', { name: optionText, exact: false }).first();

  // CONFIRMED LIVE (probe, 2026-08-18): a click on the control does not reliably open the
  // listbox on the first attempt — reproduced directly (an identical click sequence opened it
  // immediately once, and returned zero options a moment earlier under otherwise-identical
  // conditions). A single click with no recovery meant the ENTIRE form fill aborted on a mis-fire
  // that had nothing to do with the option actually being absent. Retrying the click (short
  // per-attempt wait, so a genuine miss is caught fast) survives that instead of only widening
  // the one-shot timeout.
  await control.click();
  const opened = await option
    .waitFor({ state: 'visible', timeout: 4000 })
    .then(() => true)
    .catch(() => false);
  if (!opened) {
    // THE RETRY MUST NOT FIRE WHEN THE LISTBOX IS ALREADY OPEN — a click on the control is a
    // TOGGLE, so re-clicking an open listbox SHUTS it, and the 10s wait below then runs against a
    // closed dropdown and can only time out. That turns "the options were still loading" into
    // "the option does not exist", which is a different and much more misleading failure.
    //
    // Measured 2026-09-23: the Add Patient form's clinic field (820 options, loaded async) failed
    // exactly this way — `waiting for getByRole('option', { name: 'Nurse-Clinic' })` timed out on
    // a clinic that is demonstrably in the list, and the identical call succeeded on a re-run.
    // So distinguish the two cases: only a listbox that never opened gets another click.
    //
    // Measured again 2026-09-25: that single retry still failed. The listbox was open but still
    // LOADING when checked, so no click was made, and it then closed on its own; the failure
    // screenshot shows the field focused with no list at all. So keep re-checking until a deadline,
    // reopening whenever the list is shut, and on a searchable (Autocomplete <input>) control type
    // the option's text, so an 820-item list filters down to it rather than rendering all of it.
    const deadline = Date.now() + 30000;
    const typeable = tagName === 'input' && (await control.isEditable().catch(() => false));
    while (!(await option.isVisible().catch(() => false))) {
      if (Date.now() > deadline) {
        await option.waitFor({ state: 'visible', timeout: 1000 });
      }
      const listboxOpen = await page
        .locator('[role="listbox"], [role="presentation"] .MuiMenu-list')
        .first()
        .isVisible()
        .catch(() => false);
      if (!listboxOpen) {
        await control.click();
      }
      if (typeable && (await control.inputValue().catch(() => '')) !== optionText) {
        await control.fill(optionText);
      }
      await option.waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
    }
  }
  await option.click();
}

/**
 * Reads every option currently offered by a dropdown, identified the same
 * way selectDropdownOption() locates it, WITHOUT selecting one — used to
 * assert a dropdown's option set (e.g. "Gender offers Male/Female/Non-Binary/
 * Prefer Not to Say") rather than drive it. Leaves the dropdown open (the
 * caller didn't ask for a selection), so callers that don't need it open
 * afterward should press Escape.
 */
export async function getDropdownOptions(page: Page, labelName: string): Promise<string[]> {
  const control = await locateDropdownControl(page, labelName);
  await control.waitFor({ state: 'visible', timeout: 10000 });

  const tagName = await control.evaluate((el) => el.tagName.toLowerCase());
  if (tagName === 'select') {
    const options = await control.locator('option').allTextContents();
    return options.map((option) => option.trim()).filter(Boolean);
  }

  await control.click();
  const options = await page.getByRole('option').allTextContents();
  return options.map((option) => option.trim()).filter(Boolean);
}

// Tries the accessible name first (works when the label is properly wired
// via <label for>/aria-labelledby/aria-label, which covers most native and
// MUI form fields). Falls back to locating the label text, then the nearest
// interactive control in its FormControl wrapper, for cases where the
// accessible name isn't set up.
async function locateDropdownControl(page: Page, labelName: string) {
  // The form is typically opened in a modal dialog, and MUI renders dialogs
  // via a portal appended at the END of <body> — so an unscoped page-wide
  // search matches whatever else on the page happens to share this label
  // (a table cell, a tooltip icon, etc.) via .first() before it ever reaches
  // the dialog's own field. Scope to the open dialog when one exists; this
  // was confirmed against the live app, where an unscoped getByLabel("Clinic")
  // matched 7 unrelated background elements ahead of the real input.
  const dialog = page.locator('[role="dialog"]').first();
  const scope = (await dialog.count()) > 0 ? dialog : page;

  const byLabel = scope.getByLabel(labelName, { exact: false }).first();
  if (await byLabel.isVisible().catch(() => false)) {
    return byLabel;
  }

  // When two fields' labels are substrings of each other's containing text
  // (e.g. "Patient Account 1" / "Patient Account 2" both sit under one
  // shared wrapper, so a hasText filter for either matches that wrapper
  // too) `.first()` on the matches picks the outermost, shared ancestor —
  // whose first nested input belongs to the OTHER field entirely (confirmed
  // live: selecting "Patient Account 2" this way clicked into "Patient
  // Account 1" instead, since it's the outer match's first descendant
  // control). `.last()` picks the innermost/most specific matching
  // container instead, since an ancestor always appears before its own
  // descendants among the matches.
  const formControl = scope
    .locator('.MuiFormControl-root, [role="group"], div')
    .filter({ hasText: labelName })
    .last();
  return formControl
    .locator('select, input, [role="combobox"], [role="button"]')
    .first();
}
