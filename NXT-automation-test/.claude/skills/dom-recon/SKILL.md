---
name: dom-recon
description: Drive the live NXTSTIM app through the integrated-browser MCP to harvest real selectors (dialog fields, grid columns, portal listboxes) before writing or fixing a page object. Use when a POM's selectors are best-guess, when a step fails to find its target, or when starting a new feature area's page object.
---

# DOM recon for page objects

Purpose: replace `// NOTE: best-guess` selectors with `// confirmed live` ones by reading the
real DOM, then write them up in this repo's page-object shape (see `CLAUDE.md` RULE ZERO).

**Recon only.** Do not treat this as license to create data. The app is shared live staging —
every record you create is visible to every other scenario and worker. Read-only probes are
free; anything that writes needs the user to have asked for it.

## 0. Session bootstrap (do this once per session)

```
browser_status                    -> {"cdp":"disconnected","tabCount":0}  = normal, it lazy-launches
browser_navigate <BASE_URL>       -> first call launches the browser and may land on about:blank
browser_navigate <BASE_URL>       -> call it AGAIN; now it really navigates
browser_url                       -> confirm you're on /login
```

`BASE_URL`, `ADMIN_EMAIL`, `ADMIN_PASSWORD` come from `.env` (gitignored):
`grep -E "^(BASE_URL|ADMIN_EMAIL|ADMIN_PASSWORD)" .env`

### Keep-alive is mandatory, and it is not optional-mandatory

The inactivity modal fires after **5.1 seconds** with no mouse movement and will log you out
between two of your own tool calls. The Playwright suite installs a keep-alive via
`addInitScript`; the MCP browser has no such hook, so install it by hand **after every full page
navigation** (SPA route changes preserve it, a reload does not):

```js
(() => {
  if (window.__kaTimer) clearInterval(window.__kaTimer);
  const fire = () => { for (const t of ['mousemove','pointermove']) {
    const e = new MouseEvent(t, { bubbles: true, clientX: 10 + Math.floor(Date.now()/1000 % 20), clientY: 10 });
    document.dispatchEvent(e); window.dispatchEvent(e); } };
  fire(); window.__kaTimer = setInterval(fire, 2000);
  return { keepAlive: 'installed', url: location.href };
})()
```

2s interval against a 5.1s timeout is a 2.5× margin. **Pause it** (`clearInterval(window.__kaTimer)`)
before touching the MUI analog time picker — the synthetic mousemoves jitter the clock hand so the
element never settles.

### Login

```js
browser_type  input[placeholder="Enter Email"]     <ADMIN_EMAIL>
browser_type  input[placeholder="Enter Password"]  <ADMIN_PASSWORD>
browser_click button[type="submit"]
```

**Trap, confirmed live:** the login form's *first* `<button>` in DOM order is the unlabeled
password-visibility `MuiIconButton` — a selector like `button:not([disabled])` hits that instead
and silently flips the field to `type="text"` while leaving you on `/login`. Always
`button[type="submit"]`.

MFA may not prompt at all if the app still holds a session. If it does, pull the code with the
repo's own IMAP helper rather than inventing one:
`getMfaCodeFromEmail('Executive_Admin')` / `getMfaCodeForEmail(email)` in `utils/MFA_util.ts`.

## 1. Tool-choice rules for this MCP

- **`browser_click` / `browser_type` take plain CSS.** Playwright pseudo-classes are not
  supported — `button:has-text("Add Patient")` throws a malformed zod union error that looks like
  an MCP bug and is actually just an invalid selector. Resolve text→CSS with `browser_eval` first.
- **`browser_eval` is the workhorse.** It awaits async IIFEs, so one call can fill a whole form
  with `sleep()`s between steps. Prefer one scripted call over ten `browser_type` round trips.
- **`browser_snapshot`** (a11y tree) is verbose — good for a first look at a login/empty screen,
  far too noisy for a 14-field dialog or a DataGrid. Use a targeted `browser_eval` probe instead.
- **`browser_dom`** dumps full outer HTML. Almost never worth it here; MUI markup is enormous.
- **`browser_screenshot`** only when layout/visual state is the actual question.

React-controlled inputs ignore `el.value = x`. Use the native setter:

```js
const setNative = (el, v) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v);
  el.dispatchEvent(new Event('input', { bubbles: true }));
};
```

This works on plain fields, MUI Autocomplete inputs, AND the single-input MUI date fields
(confirmed live on Add Patient — `01/01/1990` typed straight into `input[placeholder="Select DOB"]`
was accepted, no calendar needed). It does **not** reliably drive masked/react-hook-form fields
in Playwright — that's why `PatientPage` uses `pressSequentially`; but for *recon* the setter is
fine, and you record the real selector, not the typing technique.

## 2. Probe recipes

### Dialog / form field inventory

The single highest-value probe. Run it right after opening any modal:

```js
(() => {
  const dlg = document.querySelector('[role="dialog"]');
  if (!dlg) return { dialog: false, bodyTail: document.body.innerText.slice(-300) };
  return {
    title: dlg.innerText.split('\n')[0],
    fields: [...dlg.querySelectorAll('input, textarea, select')].map(el => ({
      tag: el.tagName.toLowerCase(), name: el.name || null, id: el.id || null, type: el.type,
      placeholder: el.placeholder || null, role: el.getAttribute('role'),
      readOnly: el.readOnly, ariaLabel: el.getAttribute('aria-label')
    })),
    labels: [...dlg.querySelectorAll('label')].map(l => ({ text: l.textContent.trim(), for: l.getAttribute('for') })),
    btns: [...dlg.querySelectorAll('button')].map(b => ({ text: b.textContent.trim(), disabled: b.disabled, aria: b.getAttribute('aria-label') }))
  };
})()
```

Read the output in this order, which is also this repo's selector priority:
1. a real `name=` → `input[name="firstName"]` is your selector. Done.
2. `label[for]` pointing at the input's `id` → `getByLabel()` works.
3. **`label` with `for: null`** → the label is NOT wired to the input. `getByLabel()` will fail
   and any shared label-based helper (`selectDropdownOption`) can only fall back to positional
   guessing. Use `getByPlaceholder()` instead. This is the common case in this app.
4. Only then structural/MUI classes.

Also note **label text is not the caption you'd guess**: required fields carry a literal `*`
(`Clinic*`, `Gender*`, `Time Zone*`) and casing is inconsistent (`Date Of Birth*`, capital `Of`).
A label-matching helper that's passed `'Date of Birth'` does not match `'Date Of Birth*'`.

### Autocomplete / Select options (portal)

The listbox is appended to `<body>`, not inside the dialog — never scope the option query to the
dialog:

```js
(async () => {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const el = document.querySelector('[role="dialog"] input[placeholder="Select Timezone"]');
  el.focus();
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '');
  el.dispatchEvent(new Event('input', { bubbles: true }));
  await sleep(600);
  return [...document.querySelectorAll('li[role="option"]')].map(o => o.textContent.trim());
})()
```

**Harvest the option text verbatim** — it frequently differs from the value you'd pass in.
Confirmed live: the Time Zone options read `GMT-4 — America/New_York`, not `America/New_York`.
An exact-match option lookup against the bare IANA name finds nothing.

### MUI DataGrid columns and rows

The grid virtualizes **rows and columns**. Only ~9-13 rows and only on-screen columns exist in
the DOM at any moment.

```js
// what's mounted right now
(() => ({
  headers: [...document.querySelectorAll('[role="columnheader"]')].map(h => h.getAttribute('data-field')),
  rows: [...document.querySelectorAll('[role="row"][data-id]')].slice(0, 3).map(r => Object.fromEntries(
    [...r.querySelectorAll('[data-field]')].map(c => [c.getAttribute('data-field'), c.textContent.trim()])
  ))
}))()

// then scroll right and re-probe headers — the set will be DIFFERENT
document.querySelector('.MuiDataGrid-virtualScroller').scrollLeft = 1e6
```

Two rules that follow, both already burned into `CLAUDE.md`:
- Data rows carry `data-id`; the header row does not. `[role="row"][data-id]` is how you exclude
  the header from a cell scan.
- A row located by `filter({ hasText: name })` **stops matching once you scroll right**, because
  the name column virtualizes out. Capture `data-id` first, then re-locate by
  `[role="row"][data-id="…"]`. Record this in the page object as a two-phase read.

### Buttons with no app-specific hook

```js
(() => {
  const b = [...document.querySelectorAll('button')].find(x => x.textContent.trim() === 'Add Patient');
  return { classList: [...b.classList], parentCls: [...b.parentElement.classList],
           uniqueByMui: document.querySelectorAll('button.MuiButton-filledPrimary').length };
})()
```

If the app exposes a hook (`.add-clinic-button`, `.edit-button`, `.filters-button`), use it. If it
doesn't — Add Patient has none — check whether a MUI variant class is unique on the page
(`button.MuiButton-filledPrimary` was 1/1 on `/patients`) and comment *why* you settled for it.
Never use an emotion hash (`css-17qewwr`); it changes on any style edit.

### Outcome signals after a submit

```js
(async () => {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  await sleep(4000);
  const open = !!document.querySelector('[role="dialog"]');
  return { dialogStillOpen: open,
    errors: [...document.querySelectorAll('[role="dialog"] .Mui-error, [role="dialog"] .MuiFormHelperText-root')].map(e => e.textContent.trim()).filter(Boolean),
    toast: [...document.querySelectorAll('.Toastify__toast, .MuiAlert-message, [role="alert"]')].map(e => e.textContent.trim()),
    url: location.href };
})()
```

Dialog-closed **plus** a toast is the real success signal. Record the exact toast string — the
page object's wait should key off the dialog closing (`PatientPage` learned this the hard way:
a `.catch(() => {})` on that wait reported validation failures as successes).

## 3. Turning recon into a page object

Write findings into `pages/<Area>Page.ts` in this repo's shape — re-read `CLAUDE.md` if unsure:

- Locators are **private zero-arg methods** returning `Locator`, never class fields.
- One class per **feature area**, `// ===…===` banner sections, `constructor(private readonly page: Page) {}`.
- Assertions are `verifyX()` methods on the page object, each logging
  `[Verify] <field> — Expected: "…" Actual: "…"` **before** it throws.
- Flip `// NOTE: best-guess` to `// confirmed live` **only for what you actually observed**, and
  say what surprised you. A selector copied from another codebase stays best-guess.

Then verify mechanically: `npx tsc --noEmit` and
`npx bddgen --config configs/playwright.config.ts` (exit 0 for the whole suite).

## Appendix — confirmed live, 2026-07-30

Nav (sidebar `<a href>`): `/monitoring` `/reports` `/invoices` `/clinics` `/patients` `/users` `/roles`.

`/patients` — buttons `Merge Accounts`, `Add Patient` (`button.MuiButton-filledPrimary`, unique),
`Filters`, `Sort By`, `Export CSV`; search box `input[placeholder="Search for Username"]`;
grid `data-field`s mounted before scrolling: `username`, `id`, `clinicId`, `source`, `firstName`,
`lastName`, `phoneNumber`, `dateOfBirth`, `associatedClinic`.

**Add Patient dialog** (`[role="dialog"]`, title `Add Patient`, submit button text `Add Patient`,
disabled while pristine; also `Cancel`):

| Field | Selector | Label (`for`) |
|---|---|---|
| Clinic | `input[placeholder="Choose Clinic"]` (combobox) | `Clinic*` (wired) |
| Insurance | `input[name="insurance"]` | `Insurance` (null) |
| First Name | `input[name="firstName"]` | `First Name*` (null) |
| Last Name | `input[name="lastName"]` | `Last Name*` (null) |
| Email | `input[name="email"]` (`type=email`) | `Email Address*` (null) |
| Phone | `input[type="tel"]` — no `name` | `Phone Number*` (null) |
| DOB | `input[placeholder="Select DOB"]` | `Date Of Birth*` (null) |
| Gender | `input[placeholder="Select Gender"]` (combobox) | `Gender*` (wired) |
| Height ft / in | `input[name="heightFeet"]` / `input[name="heightInches"]` | **no label element at all** |
| Weight | `input[name="weight"]` | `Weight (lb)` (null) |
| Start Date | `input[placeholder="Select Date"]` | `Start Date*` (null) |
| Language | `input[placeholder="Select Language"]` (combobox) | `Language` (wired) |
| Time Zone | `input[placeholder="Select Timezone"]` (combobox) | `Time Zone*` (wired) |

Note `input[name="lastName"]` — camelCase `N`, while the `PatientData` interface field is
`lastname`. Success toast: `Patient added successfully`. The app re-formats the submitted phone
digits `5551234567` and renders them back as `+55 (51) 234567` (the country-code quirk
`PatientPage.verifyPhoneVisible` exists to absorb — do not assert the formatted string).
