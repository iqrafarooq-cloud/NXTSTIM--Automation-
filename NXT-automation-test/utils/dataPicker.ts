import { Page, Locator } from '@playwright/test';

export interface DatePickerTarget {
  day: number; // 1-31
  month: number; // 1-12
  year: number;
}

/**
 * Selects a date in a MUI-style date picker (a labeled text field with a
 * "Choose date" icon button that opens a MuiDateCalendar popup), identified
 * by the field's label text.
 *
 * Drives the actual calendar UI (year view -> month paging -> day click)
 * rather than typing into the input, since MUI's masked/sectioned date
 * inputs don't reliably accept plain text and the expected format varies
 * per app/locale.
 */
export async function selectDatePickerDate(
  page: Page,
  labelName: string,
  target: DatePickerTarget,
  // Optional container to search for the field within. Pass the open dialog/form
  // when the same label text ("Date") could also match background content behind
  // a modal — page-wide matching would otherwise grab the wrong field. The
  // calendar popup itself is a body-level portal, so it's still found via `page`.
  scope?: Locator
): Promise<void> {
  // READ BACK AND RETRY. MEASURED 2026-09-25: driving Add Patient's Start Date with CPU throttled
  // 6x (standing in for six parallel workers) lost 3 of 8 selections SILENTLY - the calendar
  // closed, no error was thrown, and the field kept its previous value. The scenario then died 30s
  // later on a disabled "Add Patient" button with "Enter a valid future date" under Start Date,
  // blaming the submit. So the committed value is read back after every attempt (see
  // readCommittedDate) and a lost selection is retried, instead of being assumed to have landed.
  const maxAttempts = 3;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    await openDatePicker(page, labelName, scope);

    const calendar = page.locator('.MuiDateCalendar-root').first();
    await calendar.waitFor({ state: 'visible', timeout: 10000 });

    await navigateToYear(calendar, target.year);
    await navigateToMonth(calendar, target.month, target.year);
    await clickDay(calendar, target.day);
    await calendar.waitFor({ state: 'hidden', timeout: 10000 }).catch(() => {});

    const committed = await readCommittedDate(page, labelName, scope);
    if (committed === null) {
      // No "Choose date, selected date is ..." button on this picker - nothing to read back.
      return;
    }
    if (matchesTarget(committed, target)) {
      return;
    }
    console.log(
      `[DatePicker] "${labelName}" selection did not land (attempt ${attempt}/${maxAttempts}) - wanted ${target.month}/${target.day}/${target.year}, field holds "${committed}"`
    );
    await page.keyboard.press('Escape').catch(() => {});
  }
  const finalValue = await readCommittedDate(page, labelName, scope);
  throw new Error(
    `Could not set the "${labelName}" date picker to ${target.month}/${target.day}/${target.year} after ${maxAttempts} attempts; the field holds "${finalValue}"`
  );

  // CONFIRMED LIVE (probe, 2026-08-18): the calendar popup itself renders as its OWN
  // `[role="dialog"]`, nested alongside whatever dialog/drawer the date field lives in — e.g.
  // Add Patient's dialog + this calendar dialog are BOTH present in the DOM at once while it's
  // open. clickDay() used to return the instant the day button was clicked, while that second
  // dialog was still mid-closing-transition (confirmed two `[role="dialog"]` elements still
  // present in the same tick as the click). Under load that transition can outlast whatever the
  // caller does next — e.g. PatientPage.fillPatientForm() immediately opens the Gender dropdown
  // right after Date of Birth — and MUI's modal focus-trap on the still-closing calendar dialog
  // can swallow that very next click, which is what produced a "Female" option never appearing
  // (CLAUDE.md's async-retry-safety trap, but on a DIALOG's own close rather than a data refetch).
  // Waiting for the calendar to actually leave the DOM closes that window - done inside the loop
  // above, before the read-back.
}

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** The date named by "Choose date, selected date is Oct 2, 2026", or null when there is no such button. */
async function readCommittedDate(page: Page, labelName: string, scope?: Locator): Promise<string | null> {
  const button = dateFieldWrapper(page, labelName, scope).locator('button[aria-label^="Choose date"]').first();
  if (!(await button.isVisible().catch(() => false))) return null;
  const label = (await button.getAttribute('aria-label').catch(() => null)) ?? '';
  // Pristine field: plain "Choose date" - an empty value, which never matches a target.
  return label.replace(/^Choose date(, selected date is )?/, '').trim();
}

/** MUI's "fullDate" format through the app's adapter (confirmed (bundle)), e.g. "Oct 2, 2026". */
function matchesTarget(committed: string, target: DatePickerTarget): boolean {
  const month = MONTHS_SHORT[target.month - 1];
  return new RegExp(`^${month}[a-z]*[.]? 0?${target.day}, ${target.year}$`).test(committed);
}

/**
 * Waits for MUI's month slide to finish. During the animation BOTH the outgoing and incoming
 * month grids are mounted (their wrappers carry `slideEnter*`/`slideExit*` classes, confirmed
 * (bundle)), so a day read or clicked mid-slide can belong to the month being left.
 */
async function waitForCalendarSettled(calendar: Locator): Promise<void> {
  const transitioning = calendar.locator('[class*="slideEnter"], [class*="slideExit"]');
  for (let i = 0; i < 50; i += 1) {
    if ((await transitioning.count().catch(() => 0)) === 0) return;
    await calendar.page().waitForTimeout(100);
  }
}

function dateFieldWrapper(page: Page, labelName: string, scope?: Locator): Locator {
  return (scope ?? page)
    .locator('.c-date-picker-wrapper, .MuiFormControl-root, div')
    .filter({ hasText: labelName })
    .last();
}

async function openDatePicker(page: Page, labelName: string, scope?: Locator): Promise<void> {
  // The field is a text input labeled by a sibling <label>, with a
  // "Choose date" icon button next to it that actually opens the calendar
  // (clicking the input itself may not, depending on the app's config).
  // `.last()`, NOT `.first()`. CONFIRMED LIVE (probe, 2026-08-18): `hasText` matches on the whole
  // subtree's text content, so EVERY ancestor up to <body> "has text" Start Date/Date Of Birth
  // too (the Add Patient dialog is one big nested div tree) — Playwright's `.first()` returns the
  // OUTERMOST match in document order, which is the whole dialog, not the field's own
  // `.c-date-picker-wrapper`. That wrapper contains only ONE "Choose date" button, but the
  // outer/whole-dialog match contains BOTH the DOB and Start Date ones — so opening "Start Date"
  // this way can silently open/operate on the DOB field's calendar instead (whichever "Choose
  // date" button happens to come first in DOM order), corrupting DOB with the Start Date's
  // intended value. `.last()` picks the innermost/most-specific matching container instead,
  // mirroring the identical, already-documented fix in utils/dropdown.ts's
  // locateDropdownControl().
  const wrapper = dateFieldWrapper(page, labelName, scope);

  // `^=` (starts-with), NOT an exact match. CONFIRMED LIVE (probe, 2026-08-18): the button's own
  // aria-label is "Choose date" only while the field is pristine — once it holds a value, MUI
  // renames it to "Choose date, selected date is <formatted date>". An exact-match selector finds
  // nothing the SECOND time a field that's already been filled once needs its picker reopened
  // (e.g. overriding a Date of Birth/Start Date that fillPatientForm() already set to a valid
  // date), and the fallback below (clicking the input) does not open the calendar on this form —
  // confirmed by direct probe, so that fallback silently does nothing and the calendar never
  // appears, timing out at the `calendar.waitFor` this function's caller performs next.
  const openButton = wrapper.locator('button[aria-label^="Choose date"]').first();
  if (await openButton.isVisible().catch(() => false)) {
    await openButton.click();
    // Give the calendar popup a beat to actually open before the caller
    // starts interacting with it.
    await page.waitForTimeout(500);
    return;
  }

  // Fallback for date pickers without a dedicated calendar-icon button.
  await wrapper.locator('input').first().click();
  await page.waitForTimeout(500);
}

async function navigateToYear(calendar: Locator, year: number): Promise<void> {
  const switchViewButton = calendar.locator('[aria-label*="switch to year view" i]').first();
  if (!(await switchViewButton.isVisible().catch(() => false))) {
    // Year view isn't offered (or we're already on the right year) — month
    // paging in navigateToMonth() will still get us there.
    return;
  }
  await switchViewButton.click();

  // MUI has rendered year options as both <button> and role="radio" across
  // versions — try the accessible role first, fall back to plain text match.
  const yearRadio = calendar.getByRole('radio', { name: String(year), exact: true }).first();
  const yearOption = (await yearRadio.isVisible().catch(() => false))
    ? yearRadio
    : calendar.locator(`button:text-is("${year}")`).first();

  await yearOption.click();
}

async function navigateToMonth(calendar: Locator, month: number, year: number): Promise<void> {
  const label = calendar.locator('.MuiPickersCalendarHeader-label').first();
  const targetMonthIndex = month - 1; // 0-based, to match Date#getMonth()

  // Hard cap so a selector mismatch fails fast instead of looping forever.
  for (let i = 0; i < 240; i += 1) {
    // Read the header only once the previous page turn has finished sliding - mid-slide it can
    // still name the month being left, which made this click one month too many.
    await waitForCalendarSettled(calendar);
    const text = ((await label.textContent().catch(() => '')) || '').trim();
    const current = new Date(`1 ${text}`);
    if (current.getFullYear() === year && current.getMonth() === targetMonthIndex) {
      return;
    }

    const isBeforeTarget =
      current.getFullYear() < year ||
      (current.getFullYear() === year && current.getMonth() < targetMonthIndex);
    const button = calendar
      .locator(isBeforeTarget ? '[aria-label="Next month"]' : '[aria-label="Previous month"]')
      .first();
    await button.click();
  }

  throw new Error(`Could not navigate date picker to month ${month}/${year}`);
}

async function clickDay(calendar: Locator, day: number): Promise<void> {
  await waitForCalendarSettled(calendar);
  // Anchored exact match so e.g. day 1 doesn't also match 10/11/21 etc. Days of the neighbouring
  // months (`dayOutsideMonth`, confirmed (bundle)) are excluded so "2" cannot hit next month's 2nd.
  const dayButton = calendar
    .locator('button[role="gridcell"]:not(.MuiPickersDay-dayOutsideMonth)')
    .filter({ hasText: new RegExp(`^${day}$`) })
    .first();
  await dayButton.waitFor({ state: 'visible', timeout: 10000 });
  await dayButton.click();
}
