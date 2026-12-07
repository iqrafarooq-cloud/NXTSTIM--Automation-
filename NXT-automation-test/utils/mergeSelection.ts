import { Page, Locator } from '@playwright/test';

// The "Select Data to Keep" screen only lists fields whose value actually
// differs between the two selected patients (confirmed live: when both
// patients share the same phone/start date, those fields don't render a row
// at all) — its field-group divs are the direct children of the container
// right after the section heading, not under any stable class name.
async function getMergeFieldsContainer(page: Page): Promise<Locator> {
  const heading = page.getByText('Select Data to Keep', { exact: true }).first();
  return heading.locator('xpath=following-sibling::*[1]');
}

// Required fields carry a trailing "*" glued directly onto the label text
// (e.g. "Patient ID*", no separating space) — so match by substring, and
// scope to the merge screen's own fields container rather than the whole
// page, since a page-wide substring search would also match unrelated text
// elsewhere (e.g. the underlying patients table's own "Patient ID" column
// header).
function getMergeFieldGroup(fieldsContainer: Locator, fieldLabel: string): Locator {
  const escapedLabel = fieldLabel.replace(/"/g, '\\"');
  return fieldsContainer
    .locator(`xpath=./*[p[1][contains(normalize-space(.), "${escapedLabel}")]]`)
    .first();
}

// Clicking the radio marker the instant the two accounts are picked can
// silently no-op (confirmed live: click() resolves, no error, but
// aria-checked never flips) — the "Select Data to Keep" section re-renders
// asynchronously right after the second account is selected, and a click
// during that window can land on an instance whose handler isn't wired up
// yet. Retry the click until the checked state actually updates rather than
// trusting a single click to have landed.
async function clickRadioUntilChecked(radio: Locator): Promise<void> {
  await radio.waitFor({ state: 'visible', timeout: 10000 });

  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    await radio.click();
    if ((await radio.getAttribute('aria-checked')) === 'true') {
      return;
    }
    await radio.page().waitForTimeout(300);
  }

  throw new Error('Clicking the merge field radio never resulted in it becoming checked');
}

/**
 * Selects a radio-style option within a "Select Data to Keep" merge field
 * group, identified by the field's label (e.g. "Patient ID") and the
 * option's visible value (e.g. "10751"). Generalized so any field/value
 * combination on the merge screen can be selected with a single call.
 *
 * @param page         Playwright page the merge screen lives on.
 * @param fieldLabel   The field's label text (e.g. "Last Name").
 * @param selectOption The option's visible value to select (e.g. "Doe").
 */
export async function selectMergeFieldOption(page: Page, fieldLabel: string, selectOption: string): Promise<void> {
  const fieldsContainer = await getMergeFieldsContainer(page);
  const fieldGroup = getMergeFieldGroup(fieldsContainer, fieldLabel);

  const optionValue = fieldGroup.locator(`[title="${selectOption}"]`).first();
  await optionValue.waitFor({ state: 'visible', timeout: 10000 });

  // The value's own <p> isn't the clickable target — the immediately
  // preceding sibling element carrying role="radio" is (confirmed from the
  // merge screen's markup).
  const radio = optionValue.locator('xpath=preceding-sibling::*[@role="radio"]').first();
  await clickRadioUntilChecked(radio);
}

/**
 * Selects the first (leftmost) option for a "Select Data to Keep" merge
 * field, identified by its label — i.e. keeps the first listed patient's
 * value for that field, without needing to know the value's exact text.
 */
export async function selectMergeFieldFirstOption(page: Page, fieldLabel: string): Promise<void> {
  const fieldsContainer = await getMergeFieldsContainer(page);
  const fieldGroup = getMergeFieldGroup(fieldsContainer, fieldLabel);

  const radio = fieldGroup.locator('[role="radio"]').first();
  await clickRadioUntilChecked(radio);
}

/**
 * Reads back which fields the "Select Data to Keep" screen actually rendered
 * for the current pair of patients — only fields with differing values show
 * up, so a fixed field list would hang waiting on whichever ones happen to
 * already match this run.
 */
export async function getMergeFieldLabels(page: Page): Promise<string[]> {
  const fieldsContainer = await getMergeFieldsContainer(page);
  const labels = fieldsContainer.locator('xpath=./*/p[1]');
  const texts = await labels.allTextContents();
  return texts.map((text) => text.replace(/\*\s*$/, '').trim());
}
