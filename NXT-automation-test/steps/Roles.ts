import { expect } from '@playwright/test';
import { createBdd } from 'playwright-bdd';
import { test } from '../fixtures/merge';
import { RolePage, RoleData, RoleOperation } from '../pages/RolePage';
import { createUniqueRole } from '../utils/createUniqueRole';
import type { PatientContext } from '../fixtures/PatientFixture';

const { Given, When, Then } = createBdd(test);

// Roles the app ships with. The source specs disagree on some captions, so
// only names confirmed against this build are asserted — a name the build does
// not use would fail for the wrong reason. "Nurse" (singular) and "Security
// Privacy Officer" are confirmed; Role.feature's "Nurses" / "Security Officer"
// are not. The supervisor captions are still unconfirmed and stay out.
const SEEDED_ROLE_NAMES = [
  'Executive Admin',
  'Support Staff',
  'Nurse',
  'NXTSTIM Nurse',
  'Monitoring Admin',
  'Billing Admin',
  'Reporting Admin',
  'Security Privacy Officer',
];

/**
 * Retry budget for "is this role in the table" assertions.
 *
 * Generous because a row lookup now SCANS THE WHOLE LIST: `RolePage.revealRole()`
 * bumps the page size to its maximum, walks the virtual scroller, then walks the
 * remaining pages — necessary because the grid both paginates and virtualises. On the
 * live list (125+ roles and climbing, since the suite never deletes what it creates)
 * one scan costs ~30s, so the previous 10s budget aborted it MID-SCAN and reported a
 * role that exists as missing. Sized for two full scans.
 */
const ROLE_ROW_LOOKUP_TIMEOUT = 60_000;

// Maps the label the Gherkin uses to the field's actual placeholder.
const PANEL_FIELD_PLACEHOLDER: Record<string, string> = {
  'Role Name': 'Add role name',
  'Describe the Role': 'Describe the Role',
};

// Ephemeral, single-scenario handoff between a When-step and its Then-step
// (same pattern as steps/Clinic.ts) — always overwritten before being read
// within the scenario that uses it.
let firstCategory = '';
let toggledPermission = '';
// Which permission index the enable-step actually flipped. Needed because it is no
// longer always 0 — see that step for why.
let toggledPermissionIndex = 0;
// The role the side panel was last opened for, so a step that finds the panel closed
// can re-open THAT role rather than guessing from a context field.
let panelRoleName = '';
let permissionsBeforeGrantAll: Array<{ label: string; enabled: boolean }> = [];
let attemptedRoleName = '';
// Just the name: the user COUNT this used to carry came from one Users sub-tab
// while the app's blocked-deletion message counts every assignment, so the two were
// never comparable and the assertion checks the message names *a* count instead.
let roleWithUsers: { name: string } | null = null;
let overLongInput: Record<string, string> = {};
let lastRoleToast = '';
let rolesBeforeFailedOperation: string[] = [];

Given('that the admin has logged in and navigated to Roles Page', async ({ loginPage, navDrawer, rolePage }) => {
  // Clear the handoff variables above — a worker runs its scenarios
  // sequentially in one process, so a leftover `firstCategory` or
  // `attemptedRoleName` from an earlier scenario would otherwise still be
  // readable by a step that expects its own scenario to have set it.
  firstCategory = '';
  toggledPermission = '';
  toggledPermissionIndex = 0;
  panelRoleName = '';
  permissionsBeforeGrantAll = [];
  attemptedRoleName = '';
  roleWithUsers = null;
  overLongInput = {};
  lastRoleToast = '';
  rolesBeforeFailedOperation = [];

  await loginPage.goToLoginPage();
  await loginPage.login();
  await navDrawer.gotoRolesPage();
  await rolePage.waitForLoaded();
  // The roles search is client-side, but a term left in the box by a previous
  // scenario in the same worker would still narrow this one's baseline.
  if (await rolePage.isRoleSearchVisible()) await rolePage.clearRoleSearch();
});

// The initial grant when a role is created — turns ON a couple of
// permissions and explicitly leaves one OFF, exercising RoleData/
// applyRolePermissions' per-permission on/off toggling rather than a
// blanket "grant all".
function initialRolePermissions(): RoleData {
  return new RoleData()
    .set('View Admins', true)
    .set('Add Clinics', true)
    .set('Delete Patient Files', false);
}

// Shared by "the admin submit new role details" and the edit/delete
// scenarios' setup step below — unique per call so it can't collide with a
// role left by an earlier run.
async function createUniqueRoleThroughPanel(rolePage: RolePage, patientContext: PatientContext): Promise<void> {
  await rolePage.clickAddRoleButton();

  const role = await rolePage.fillUniqueRoleForm();
  await rolePage.applyRolePermissions(initialRolePermissions());
  await rolePage.submitRoleForm();

  patientContext.lastRole = { name: role.name, description: role.description };
}

When('the admin submit new role details', async ({ rolePage, patientContext }) => {
  await createUniqueRoleThroughPanel(rolePage, patientContext);
});

Then('the new role should be visible in the roles table', async ({ rolePage, patientContext }) => {
  if (!patientContext.lastRole) {
    throw new Error('No role was submitted in a previous step');
  }
  // The table may take a moment to reflect the newly submitted role.
  await expect(async () => {
    await rolePage.verifyRoleInTable(patientContext.lastRole!.name);
  }).toPass({ timeout: ROLE_ROW_LOOKUP_TIMEOUT });
});

Given('that the custom role exists', async ({ rolePage, patientContext }) => {
  await createUniqueRoleThroughPanel(rolePage, patientContext);
});

// Flips the SAME permissions the other way from initialRolePermissions() —
// turns OFF what was granted at creation and turns ON what was withheld —
// so the edit demonstrably changes the role's permissions rather than
// re-saving it unchanged.
function updatedRolePermissions(): RoleData {
  return new RoleData()
    .set('View Admins', false)
    .set('Add Clinics', false)
    .set('Delete Patient Files', true);
}

When('the admin edits the custom role', async ({ rolePage, patientContext }) => {
  if (!patientContext.lastRole) {
    throw new Error('No role exists from a previous step');
  }
  await rolePage.clickEditRole(patientContext.lastRole.name);
  await rolePage.applyRolePermissions(updatedRolePermissions());
  await rolePage.submitRoleEditForm();
});

Then('the updated role should be visible in the roles table', async ({ rolePage, patientContext }) => {
  if (!patientContext.lastRole) {
    throw new Error('No role exists from a previous step');
  }
  // The table may take a moment to reflect the edit.
  await expect(async () => {
    await rolePage.verifyRoleInTable(patientContext.lastRole!.name);
  }).toPass({ timeout: ROLE_ROW_LOOKUP_TIMEOUT });
});

When('the admin deletes the custom role', async ({ rolePage, patientContext }) => {
  if (!patientContext.lastRole) {
    throw new Error('No role exists from a previous step');
  }
  await rolePage.clickDeleteRole(patientContext.lastRole.name);
});

Then('the deleted role should not be visible in the roles table', async ({ rolePage, patientContext }) => {
  if (!patientContext.lastRole) {
    throw new Error('No role exists from a previous step');
  }
  // The table may take a moment to reflect the deletion.
  await expect(async () => {
    await rolePage.verifyRoleNotInTable(patientContext.lastRole!.name);
  }).toPass({ timeout: ROLE_ROW_LOOKUP_TIMEOUT });
});

// ---------------------------------------------------------------------------
// Roles list view
// ---------------------------------------------------------------------------

Then('the Roles tab should be active', async ({ rolePage }) => {
  const active = await rolePage.isRolesTabActive();
  console.log(`[Verify] Roles tab active — Expected: "true" Actual: "${active}"`);
  if (!active) throw new Error('Expected the Roles tab to be the active tab');
});

Then('a Total Roles count should be displayed', async ({ rolePage }) => {
  const count = await rolePage.getTotalRolesCount();
  console.log(`[Verify] Total Roles count — Expected: a number Actual: "${count}"`);
  if (count === null) throw new Error('Expected a Total Roles count to be displayed');
});

Then('the roles list should include the seeded roles', async ({ rolePage }) => {
  await rolePage.verifyRolesListed(SEEDED_ROLE_NAMES);
});

Then('every role row should offer a view or edit action', async ({ rolePage }) => {
  await rolePage.verifyEveryRoleHasViewAction();
});

Then('the Total Roles count should match the number of listed roles', async ({ rolePage }) => {
  // Compared against the list rather than asserted to have decremented by
  // exactly 1: the suite runs fullyParallel against a shared live app, so a
  // sibling scenario can create or delete a role between two readings of the
  // badge. "The badge agrees with what is on screen" holds either way and is
  // what "the badge updates without a page refresh" actually means.
  await expect(async () => {
    const badge = await rolePage.getTotalRolesCount();
    const listed = (await rolePage.getRoleNames()).length;
    console.log(`[Verify] Total Roles badge vs listed roles — Expected: "${listed}" Actual: "${badge}"`);
    if (badge !== listed) throw new Error(`The Total Roles badge reads ${badge} but ${listed} roles are listed`);
    // getRoleNames() harvests every page/virtualised row — see ROLE_ROW_LOOKUP_TIMEOUT.
  }).toPass({ timeout: ROLE_ROW_LOOKUP_TIMEOUT });
});

When('the admin searches the roles list for {string}', async ({ rolePage }, term: string) => {
  await rolePage.searchRoles(term);
});

When('the admin clears the roles search', async ({ rolePage }) => {
  await rolePage.clearRoleSearch();
});

Then('every listed role name should contain {string}', async ({ rolePage }, term: string) => {
  // verifyRoleSearchResults samples only the first ~10 mounted rows (a full
  // every-page harvest costs ~30s on the live list and blew this budget), so
  // 10s is plenty here.
  await expect(async () => {
    await rolePage.verifyRoleSearchResults(term);
  }).toPass({ timeout: 10000 });
});

Then('at least one role should be listed', async ({ rolePage }) => {
  await expect(async () => {
    const count = await rolePage.getRoleRowCount();
    console.log(`[Verify] Roles listed — Expected: at least 1 Actual: "${count}"`);
    if (count === 0) throw new Error('Expected at least one role to be listed');
  }).toPass({ timeout: 10000 });
});

Then('the roles list should report that no roles match', async ({ rolePage }) => {
  await expect(async () => {
    const rowCount = await rolePage.getRoleRowCount();
    console.log(`[Verify] Roles list row count — Expected: 0 Actual: "${rowCount}"`);
    if (rowCount !== 0) throw new Error(`Expected no roles to match, found ${rowCount} row(s)`);
  }).toPass({ timeout: 10000 });
  // Exact-copy half: not merely "some no-match message is showing", but the literal
  // "Nothing here yet." the app ships (see utils/gridContracts.data.ts).
  await rolePage.verifyGridEmptyState();
});

// ---------------------------------------------------------------------------
// Role side panel — view & edit
// ---------------------------------------------------------------------------

When('the admin opens the side panel for the custom role', async ({ rolePage, patientContext }) => {
  if (!patientContext.lastRole) throw new Error('No role exists from a previous step');
  panelRoleName = patientContext.lastRole.name;
  await rolePage.openRolePanel(panelRoleName);
});

When('the admin opens the side panel for that role', async ({ rolePage }) => {
  if (!roleWithUsers) throw new Error('No role with assigned users was noted in a previous step');
  panelRoleName = roleWithUsers.name;
  await rolePage.openRolePanel(panelRoleName);
});

Then('the side panel should show the role name and description', async ({ rolePage, patientContext }) => {
  if (!patientContext.lastRole) throw new Error('No role exists from a previous step');
  const name = await rolePage.getPanelRoleName();
  const description = await rolePage.getPanelDescription();
  console.log(`[Verify] Side panel details — Expected name: "${patientContext.lastRole.name}", description: "${patientContext.lastRole.description}" Actual name: "${name}"`);
  if (!name.includes(patientContext.lastRole.name)) {
    throw new Error(`The side panel does not show the role name "${patientContext.lastRole.name}"`);
  }
  if (!description.includes(patientContext.lastRole.description)) {
    throw new Error(`The side panel does not show the role description "${patientContext.lastRole.description}"`);
  }
});

Then('the side panel should list its permission categories', async ({ rolePage }) => {
  const categories = await rolePage.permissionCategoryNames();
  console.log(`[Verify] Side panel permission categories — Expected: at least 1 Actual: "${categories.join(', ')}"`);
  if (!categories.length) throw new Error('The side panel lists no permission categories');
});

Then('the side panel should offer a Delete Role button', async ({ rolePage }) => {
  const visible = await rolePage.isDeleteRoleButtonVisible();
  console.log(`[Verify] Side panel Delete Role button — Expected: visible Actual: "${visible}"`);
  if (!visible) throw new Error('Expected the side panel to offer a "Delete Role" button');
});

Then('the side panel should offer an Edit Role button', async ({ rolePage }) => {
  const visible = await rolePage.isEditRoleButtonVisible();
  console.log(`[Verify] Side panel Edit Role button — Expected: visible Actual: "${visible}"`);
  if (!visible) throw new Error('Expected the side panel to offer an "Edit Role" button');
});

When('the admin expands the first permission category', async ({ rolePage }) => {
  const categories = await rolePage.permissionCategoryNames();
  if (!categories.length) throw new Error('The panel lists no permission categories to expand');
  firstCategory = categories[0];
  await rolePage.expandCategory(firstCategory);
});

Then('its granular permissions should be listed', async ({ rolePage }) => {
  const permissions = await rolePage.getCategoryPermissions(firstCategory);
  console.log(`[Verify] "${firstCategory}" granular permissions — Expected: at least 1 Actual: "${permissions.map((permission) => permission.label).join(', ')}"`);
  if (!permissions.length) throw new Error(`The "${firstCategory}" category lists no granular permissions`);
});

Then('the permission toggles should be read-only', async ({ rolePage }) => {
  const readOnly = await rolePage.arePermissionsReadOnly();
  console.log(`[Verify] Permission toggles in view mode — Expected: read-only Actual: "${readOnly}"`);
  if (!readOnly) throw new Error('Expected the permission toggles to be read-only before "Edit Role" is clicked');
});

When('the admin clicks Edit Role in the side panel', async ({ rolePage }) => {
  await rolePage.clickEditRoleInPanel();
});

When('the admin enables the first granular permission in the first category', async ({ rolePage }) => {
  const categories = await rolePage.permissionCategoryNames();
  if (!categories.length) throw new Error('The panel lists no permission categories');
  firstCategory = categories[0];
  const before = await rolePage.getCategoryPermissions(firstCategory);
  permissionsBeforeGrantAll = before.map((permission) => ({
    label: permission.label,
    enabled: permission.enabled,
  }));
  // The first permission that is currently OFF — not blindly index 0. In edit mode
  // the role under test already has permissions granted, so "enable index 0" was a
  // no-op: nothing became dirty, so no unsaved-changes prompt could appear and the
  // "change" the following steps assert on had never happened. On a fresh Create A
  // Role panel every permission is off, so this still resolves to index 0 there.
  toggledPermissionIndex = before.findIndex((permission) => !permission.enabled);
  if (toggledPermissionIndex === -1) {
    throw new Error(`Every permission in "${firstCategory}" is already enabled — there is nothing left to enable`);
  }
  toggledPermission = await rolePage.setCategoryPermissionAt(firstCategory, toggledPermissionIndex, true);
});

When('the admin disables the first granular permission in the first category', async ({ rolePage }) => {
  if (!firstCategory) throw new Error('No permission category was worked with in a previous step');
  toggledPermission = await rolePage.setCategoryPermissionAt(firstCategory, 0, false);
});

When('the admin saves the role edit', async ({ rolePage }) => {
  // attemptSubmit(), not submitRoleEditForm(): the validation outline reaches
  // this step with Save disabled, and a plain click would block on
  // actionability for the entire test timeout.
  await rolePage.attemptSubmit();
  lastRoleToast = await rolePage.captureToast(3000);
});

Then('the permission change should not have been saved', async ({ rolePage, patientContext }) => {
  if (!patientContext.lastRole) throw new Error('No role exists from a previous step');
  if (!toggledPermission) throw new Error('No permission was toggled in a previous step');
  // Compare the permission that was actually flipped, which is not necessarily
  // index 0 any more (the enable-step picks the first one that was OFF).
  const wasEnabled = permissionsBeforeGrantAll[toggledPermissionIndex]?.enabled ?? false;
  // Re-open from scratch so the assertion reads PERSISTED state, not whatever
  // the still-open panel is holding in memory.
  await rolePage.ensurePanelClosed();
  await rolePage.openRolePanel(patientContext.lastRole.name);
  const permissions = await rolePage.getCategoryPermissions(firstCategory);
  const actual = permissions[toggledPermissionIndex]?.enabled ?? false;
  console.log(`[Verify] Discarded permission edit — Expected "${toggledPermission}": "${wasEnabled}" Actual: "${actual}"`);
  if (actual !== wasEnabled) {
    throw new Error(`"${toggledPermission}" was persisted as ${actual} even though the edit was discarded`);
  }
});

When('the admin closes the side panel', async ({ rolePage }) => {
  await rolePage.closePanel();
});

Then('an unsaved changes confirmation should be shown', async ({ rolePage }) => {
  await expect(async () => {
    const visible = await rolePage.isUnsavedChangesDialogVisible();
    const text = visible ? await rolePage.unsavedChangesDialogText() : '';
    console.log(`[Verify] Unsaved changes confirmation — Expected: shown Actual: "${visible}" ("${text}")`);
    if (!visible) throw new Error('Expected an unsaved-changes confirmation when closing the panel mid-edit');
  }).toPass({ timeout: 8000 });
});

When('the admin chooses Continue Editing', async ({ rolePage }) => {
  await rolePage.continueEditing();
});

When('the admin chooses Discard', async ({ rolePage }) => {
  await rolePage.discardUnsavedChanges();
});

Then('the side panel should still be open in edit mode', async ({ rolePage }) => {
  const open = await rolePage.isPanelOpen();
  const readOnly = await rolePage.arePermissionsReadOnly();
  console.log(`[Verify] Panel after Continue Editing — Actual open: "${open}", read-only: "${readOnly}"`);
  if (!open) throw new Error('Expected the side panel to stay open after choosing "Continue Editing"');
  if (readOnly) throw new Error('Expected the side panel to stay in edit mode after choosing "Continue Editing"');
});

Then('the side panel should be closed', async ({ rolePage }) => {
  await expect(async () => {
    const open = await rolePage.isPanelOpen();
    console.log(`[Verify] Side panel — Expected: "false" Actual: "${open}"`);
    if (open) throw new Error('Expected the side panel to be closed');
  }).toPass({ timeout: 8000 });
});

When('the admin clears the {string} field in the panel', async ({ rolePage }, field: string) => {
  const placeholder = PANEL_FIELD_PLACEHOLDER[field];
  if (!placeholder) throw new Error(`Unknown role panel field "${field}"`);
  await rolePage.clearPanelField(placeholder);
});

Then('a validation message should be shown for the {string} field in the panel', async ({ rolePage }, field: string) => {
  const messages = await rolePage.waitForValidationMessages();
  const flagged = await rolePage.hasValidationFor(field);
  console.log(`[Verify] Panel validation for "${field}" — Expected: flagged Actual: "${flagged}" (messages: "${messages.join(' | ')}", submit enabled: "${await rolePage.isSubmitEnabled()}")`);
  if (!flagged) {
    throw new Error(`The panel accepted an empty "${field}" — no inline error and the submit button is still enabled`);
  }
});

Then('the role edit should not have been saved', async ({ rolePage, patientContext }) => {
  if (!patientContext.lastRole) throw new Error('No role exists from a previous step');
  await rolePage.ensurePanelClosed();
  await expect(async () => {
    await rolePage.verifyRoleInTable(patientContext.lastRole!.name);
  }).toPass({ timeout: ROLE_ROW_LOOKUP_TIMEOUT });
});

// ---------------------------------------------------------------------------
// Create A Role panel
// ---------------------------------------------------------------------------

When('the admin opens the Create A Role panel', async ({ rolePage }) => {
  await rolePage.clickAddRoleButton();
});

Then('the Create A Role panel should be open', async ({ rolePage }) => {
  await expect(async () => {
    const open = await rolePage.isCreateRolePanelOpen();
    console.log(`[Verify] Create A Role panel — Expected: open Actual: "${open}"`);
    if (!open) throw new Error('Expected the Create A Role panel to be open');
  }).toPass({ timeout: 10000 });
});

Then('no clinic assignment options should be visible', async ({ rolePage }) => {
  const hidden = await rolePage.areClinicScopeOptionsHidden();
  const options = await rolePage.clinicScopeOptions();
  console.log(`[Verify] Clinic scope options — Expected: hidden Actual: "${options.join(', ') || 'none'}"`);
  if (!hidden) throw new Error(`Expected no clinic assignment options to be visible, found: ${options.join(', ')}`);
});

When('the admin disables the clinic assignment toggle', async ({ rolePage }) => {
  await rolePage.setClinicAssignment(false);
});

Then('the selected clinic scope should be {string}', async ({ rolePage }, scope: string) => {
  const selected = await rolePage.selectedClinicScope();
  const matches = selected !== null && new RegExp(`^${scope}`, 'i').test(selected.replace(/\s+/g, ' ').trim());
  console.log(`[Verify] Selected clinic scope — Expected: "${scope}" Actual: "${selected}"`);
  if (!matches) throw new Error(`Expected the "${scope}" clinic scope to be selected, found "${selected}"`);
});

Then('only that granular permission should be enabled in the category', async ({ rolePage }) => {
  const permissions = await rolePage.getCategoryPermissions(firstCategory);
  const enabled = permissions.filter((permission) => permission.enabled).map((permission) => permission.label);
  console.log(`[Verify] "${firstCategory}" enabled permissions — Expected only: "${toggledPermission}" Actual: "${enabled.join(', ')}"`);
  if (enabled.length !== 1) {
    throw new Error(`Expected exactly one enabled permission in "${firstCategory}", found ${enabled.length}: ${enabled.join(', ')}`);
  }
});

When('the admin enables Grant all permissions for the first category', async ({ rolePage }) => {
  if (!firstCategory) {
    const categories = await rolePage.permissionCategoryNames();
    if (!categories.length) throw new Error('The panel lists no permission categories');
    firstCategory = categories[0];
  }
  await rolePage.toggleGrantAllPermissions(firstCategory, true);
});

Then('every granular permission in the first category should be enabled', async ({ rolePage }) => {
  await expect(async () => {
    const permissions = await rolePage.getCategoryPermissions(firstCategory);
    const disabled = permissions.filter((permission) => !permission.enabled).map((permission) => permission.label);
    console.log(`[Verify] "${firstCategory}" after Grant all — Expected: all enabled Actual still disabled: "${disabled.join(', ')}"`);
    if (!permissions.length) throw new Error(`The "${firstCategory}" category lists no granular permissions`);
    if (disabled.length) throw new Error(`Grant all permissions left these disabled: ${disabled.join(', ')}`);
  }).toPass({ timeout: 8000 });
});

Then('the Grant all permissions toggle for the first category should be off', async ({ rolePage }) => {
  await expect(async () => {
    const on = await rolePage.isGrantAllOn(firstCategory);
    console.log(`[Verify] "${firstCategory}" Grant all toggle — Expected: off Actual on: "${on}"`);
    if (on) throw new Error('Expected the "Grant all permissions" toggle to turn itself off when a permission is disabled');
  }).toPass({ timeout: 8000 });
});

Then('every other granular permission in the first category should stay enabled', async ({ rolePage }) => {
  const permissions = await rolePage.getCategoryPermissions(firstCategory);
  const stillDisabled = permissions.slice(1).filter((permission) => !permission.enabled).map((permission) => permission.label);
  console.log(`[Verify] "${firstCategory}" remaining permissions — Expected: enabled Actual disabled: "${stillDisabled.join(', ')}"`);
  if (stillDisabled.length) {
    throw new Error(`Disabling one permission also cleared: ${stillDisabled.join(', ')}`);
  }
});

When('the admin creates a role whose name carries special characters', async ({ rolePage, patientContext }) => {
  // The unique suffix keeps a repeat run from colliding with the role the last
  // run left behind; the punctuation is what the scenario is actually about.
  const base = createUniqueRole();
  const name = `${base.name} (Part-Time) / Temp`;
  attemptedRoleName = name;
  await rolePage.fillRoleForm(name, base.description);
  await rolePage.submitRoleForm();
  lastRoleToast = await rolePage.captureToast();
  patientContext.lastRole = { name, description: base.description };
});

When('the admin creates a role whose name is padded with spaces', async ({ rolePage, patientContext }) => {
  const base = createUniqueRole();
  attemptedRoleName = base.name;
  await rolePage.fillRoleForm(`  ${base.name}  `, base.description);
  await rolePage.submitRoleForm();
  lastRoleToast = await rolePage.captureToast();
  patientContext.lastRole = { name: base.name, description: base.description };
});

Then('the role name should be listed exactly as entered', async ({ rolePage }) => {
  await expect(async () => {
    await rolePage.verifyRoleInTable(attemptedRoleName);
  }).toPass({ timeout: ROLE_ROW_LOOKUP_TIMEOUT });
});

Then('the role name should be listed trimmed', async ({ rolePage }) => {
  // Searches for the exact name rather than harvesting every page/virtualised
  // row of the live list (300+ roles and climbing) — see
  // RolePage.findDisplayedRoleName().
  await expect(async () => {
    const match = await rolePage.findDisplayedRoleName(attemptedRoleName);
    console.log(`[Verify] Trimmed role name — Expected: "${attemptedRoleName}" Actual match: "${match}"`);
    if (!match) throw new Error(`No role is listed as "${attemptedRoleName}" after saving it padded with spaces`);
    if (match !== attemptedRoleName) {
      throw new Error(`The role name was saved as "${match}" rather than trimmed to "${attemptedRoleName}"`);
    }
  }).toPass({ timeout: 15000 });
});

When('the admin attempts to submit the Create A Role drawer', async ({ rolePage }) => {
  // A disabled submit button is itself valid validation feedback, and the
  // assertion that follows treats "disabled" and "inline error" alike.
  await rolePage.attemptSubmit();
  lastRoleToast = await rolePage.captureToast(3000);
});

Then('the role should not have been created', async ({ rolePage, patientContext }) => {
  const name = patientContext.lastRole?.name;
  if (!name) throw new Error('No role name was entered in a previous step');
  await rolePage.cancelRoleForm().catch(() => {});
  await rolePage.ensurePanelClosed();
  await expect(async () => {
    await rolePage.verifyRoleNotInTable(name);
  }).toPass({ timeout: ROLE_ROW_LOOKUP_TIMEOUT });
});

When('the admin enters the existing role\'s name and a new description', async ({ rolePage, patientContext }) => {
  if (!patientContext.lastRole) throw new Error('No role exists from a previous step');
  attemptedRoleName = patientContext.lastRole.name;
  await rolePage.fillRoleForm(attemptedRoleName, `Duplicate test role ${Date.now()}`);
});

Then('the drawer should report that the role name already exists', async ({ rolePage }) => {
  const messages = await rolePage.waitForValidationMessages();
  const haystack = `${lastRoleToast} | ${messages.join(' | ')}`.toLowerCase();
  console.log(`[Verify] Duplicate role name feedback — Expected: an "already exists" message Actual toast: "${lastRoleToast}", inline: "${messages.join(' | ')}"`);
  if (!/already exist|duplicate|taken|in use/.test(haystack)) {
    throw new Error(`The drawer did not report a duplicate role name (toast: "${lastRoleToast}", inline: "${messages.join(' | ')}")`);
  }
});

Then('only one role should be listed with that name', async ({ rolePage }) => {
  await rolePage.cancelRoleForm().catch(() => {});
  await rolePage.ensurePanelClosed();
  await expect(async () => {
    if (await rolePage.isRoleSearchVisible()) await rolePage.searchRoles(attemptedRoleName);
    const count = await rolePage.countRoleRowsNamed(attemptedRoleName);
    console.log(`[Verify] Rows named "${attemptedRoleName}" — Expected: 1 Actual: "${count}"`);
    if (count !== 1) throw new Error(`Expected exactly one role named "${attemptedRoleName}", found ${count}`);
  }).toPass({ timeout: 15000 });
});

When('the admin types {int} characters into the {string} field', async ({ rolePage }, length: number, field: string) => {
  const placeholder = PANEL_FIELD_PLACEHOLDER[field];
  if (!placeholder) throw new Error(`Unknown role panel field "${field}"`);
  const value = 'a'.repeat(length);
  overLongInput[field] = value;
  await rolePage.setPanelField(placeholder, value);
});

Then('the {string} field should reject the over-long value', async ({ rolePage }, field: string) => {
  const placeholder = PANEL_FIELD_PLACEHOLDER[field];
  if (!placeholder) throw new Error(`Unknown role panel field "${field}"`);
  const typed = overLongInput[field] ?? '';
  const value = await rolePage.getPanelFieldValue(placeholder);
  const messages = await rolePage.waitForValidationMessages(2000);
  // Either acceptable outcome counts: the field truncates the input at its
  // maximum, or it keeps the value and flags it. What must NOT happen is the
  // over-long value being silently accepted as valid.
  const truncated = value.length < typed.length;
  const flagged = messages.length > 0 || !(await rolePage.isSubmitEnabled());
  console.log(`[Verify] "${field}" max length — Typed: ${typed.length} chars, field holds: ${value.length}, messages: "${messages.join(' | ')}"`);
  if (!truncated && !flagged) {
    throw new Error(`The "${field}" field accepted all ${typed.length} characters with no truncation and no validation error`);
  }
});

When('the admin rapidly clicks Create Role several times', async ({ rolePage, page }) => {
  // Read the name back off the form so the duplicate check below looks for
  // exactly what was submitted, whichever step filled it in.
  attemptedRoleName = await rolePage.getPanelFieldValue('Add role name');
  const button = page.locator('button:has-text("Create Role")').first();
  await button.waitFor({ state: 'visible', timeout: 10000 });
  // No awaits between the clicks — a sequential click-then-settle loop would
  // never reproduce the double-submit this scenario is about.
  await Promise.all([
    button.click({ force: true }).catch(() => {}),
    button.click({ force: true }).catch(() => {}),
    button.click({ force: true }).catch(() => {}),
  ]);
  await page.waitForTimeout(4000);
});

// ---------------------------------------------------------------------------
// Delete role
// ---------------------------------------------------------------------------

When('the admin clicks Delete Role in the side panel', async ({ rolePage }) => {
  // Re-open the panel if an intervening step closed it. This scenario clicks Delete
  // Role TWICE, and the "should still be visible in the roles table" check between
  // the two works the GRID (page size, scrolling) — clicking outside a modal drawer
  // dismisses it, so the second click had no panel to act on and reported
  // "Panel open: false". Re-opened by the name the panel was LAST opened for, never
  // by a context field: two scenarios use this step for different roles, and
  // guessing wrong here would delete the wrong role.
  if (!(await rolePage.isPanelOpen())) {
    if (!panelRoleName) throw new Error('The role panel is closed and no role was noted to re-open it for');
    await rolePage.openRolePanel(panelRoleName);
  }
  await rolePage.clickDeleteRoleInPanel();
});

Then('a delete confirmation should be shown', async ({ rolePage }) => {
  await expect(async () => {
    const visible = await rolePage.isConfirmDialogVisible();
    const text = visible ? await rolePage.confirmDialogText() : '';
    console.log(`[Verify] Delete confirmation — Expected: shown Actual: "${visible}" ("${text}")`);
    if (!visible) throw new Error('Expected a confirmation dialog before the role is deleted');
  }).toPass({ timeout: 8000 });
});

When('the admin cancels the delete confirmation', async ({ rolePage }) => {
  await rolePage.cancelDeletion();
});

Then('the delete confirmation should be closed', async ({ rolePage }) => {
  await expect(async () => {
    const visible = await rolePage.isConfirmDialogVisible();
    console.log(`[Verify] Delete confirmation — Expected: closed Actual visible: "${visible}"`);
    if (visible) throw new Error('Expected the delete confirmation to close on Cancel');
  }).toPass({ timeout: 8000 });
});

When('the admin confirms the delete', async ({ rolePage }) => {
  await rolePage.confirmDeletion();
  lastRoleToast = await rolePage.captureToast(3000);
});

When('the admin confirms the delete if a confirmation is shown', async ({ rolePage }) => {
  if (await rolePage.isConfirmDialogVisible()) {
    await rolePage.confirmDeletion();
  }
  lastRoleToast = await rolePage.captureToast(6000);
});

Given('the admin notes a role that has users assigned', async ({ navDrawer, usersPage, rolePage }) => {
  // Read from the Users screen's own Roles filter rather than a column on the
  // Roles tab: the filter is data-driven and guaranteed to name a role that
  // really does have users, whatever this build calls its user-count column.
  await navDrawer.gotoUsersPage();
  await usersPage.waitForLoaded();
  await usersPage.resetListState();
  // EVERY role the grid shows as held by a user, not just the first: the role also
  // has to be DELETABLE for this scenario to reach the app's "users are assigned"
  // message at all. Confirmed live, a system role's row disables delete
  // ("System roles cannot be deleted") and its side panel omits the button
  // altogether — so picking the first role with users, which is almost always a
  // system role, left nothing to click and timed out on a missing button.
  const rolesWithUsers = await usersPage.gridFilterValues('Roles');
  if (!rolesWithUsers.length) throw new Error('No role with assigned users could be found on the Users screen');

  await navDrawer.gotoRolesPage();
  await rolePage.waitForLoaded();

  let chosen: string | null = null;
  for (const candidate of rolesWithUsers) {
    if (await rolePage.isRoleDeletable(candidate)) {
      chosen = candidate;
      break;
    }
  }
  if (!chosen) {
    throw new Error(
      `No DELETABLE role has users assigned, so the "deletion is blocked while users are assigned" ` +
        `message cannot be reached. Roles with users: [${rolesWithUsers.join(', ')}] — all of them are ` +
        `system roles, which the app refuses to delete for a different reason. This scenario needs a ` +
        `custom role with at least one user assigned to it.`
    );
  }
  roleWithUsers = { name: chosen };
  console.log(`[Verify] Role with assigned users AND deletable — Actual: "${roleWithUsers.name}" (of ${rolesWithUsers.length} role(s) with users)`);
  if (await rolePage.isRoleSearchVisible()) await rolePage.searchRoles(roleWithUsers.name);
});

Then('the deletion should be blocked and report that users are assigned', async ({ rolePage }) => {
  const dialogText = (await rolePage.confirmDialogText().catch(() => '')) || '';
  const panelText = await rolePage.panelText();
  const haystack = `${lastRoleToast} | ${dialogText} | ${panelText}`;
  // Asserts the message NAMES a user count rather than a specific number: the
  // count read off the Users screen covers one status sub-tab, while the app's
  // message counts every assignment, so the two need not be equal.
  const blocked = /cannot be deleted|reassign|assigned to it|user\(s\) are assigned/i.test(haystack);
  const namesACount = /\b\d+\s*(user|user\(s\))/i.test(haystack);
  console.log(`[Verify] Blocked deletion message — Expected: "cannot be deleted … users assigned" Actual toast: "${lastRoleToast}", dialog: "${dialogText.replace(/\s+/g, ' ').slice(0, 200)}"`);
  if (!blocked) {
    throw new Error(`Deleting a role with users assigned was not reported as blocked (toast: "${lastRoleToast}")`);
  }
  if (!namesACount) {
    throw new Error(`The blocked-deletion message does not name how many users are assigned: "${haystack.replace(/\s+/g, ' ').slice(0, 200)}"`);
  }
});

Then('that role should still be listed', async ({ rolePage }) => {
  if (!roleWithUsers) throw new Error('No role with assigned users was noted in a previous step');
  await rolePage.ensurePanelClosed();
  await expect(async () => {
    await rolePage.verifyRoleInTable(roleWithUsers!.name);
  }).toPass({ timeout: ROLE_ROW_LOOKUP_TIMEOUT });
});

// ---------------------------------------------------------------------------
// Network failure
// ---------------------------------------------------------------------------

When('the admin performs the {string} role operation with the network failing', async ({ rolePage, patientContext }, operation: string) => {
  const typedOperation = operation as RoleOperation;
  if (!patientContext.lastRole) throw new Error('No role exists from a previous step');
  rolesBeforeFailedOperation = await rolePage.getRoleNames();
  await rolePage.failRoleRequests(typedOperation);

  switch (typedOperation) {
    case 'creating': {
      await rolePage.clickAddRoleButton();
      const role = await rolePage.fillUniqueRoleForm();
      attemptedRoleName = role.name;
      await rolePage.submitRoleForm();
      break;
    }
    case 'editing': {
      attemptedRoleName = patientContext.lastRole.name;
      await rolePage.clickEditRole(attemptedRoleName);
      const categories = await rolePage.permissionCategoryNames();
      if (!categories.length) throw new Error('The edit panel lists no permission categories to change');
      firstCategory = categories[0];
      // FLIP the permission rather than forcing it on. Forcing `true` is a no-op
      // whenever it is already enabled — and the role this runs against is created
      // with permissions granted — so the form stayed pristine, "Save Changes"
      // stayed DISABLED, and the click burned the whole 30s action timeout instead
      // of exercising the injected network failure.
      const current = await rolePage.getCategoryPermissions(firstCategory);
      if (!current.length) throw new Error(`Category "${firstCategory}" lists no granular permissions to change`);
      await rolePage.setCategoryPermissionAt(firstCategory, 0, !current[0].enabled);
      await rolePage.submitRoleEditForm();
      break;
    }
    case 'deleting': {
      attemptedRoleName = patientContext.lastRole.name;
      await rolePage.openRolePanel(attemptedRoleName);
      await rolePage.clickDeleteRoleInPanel();
      if (await rolePage.isConfirmDialogVisible()) await rolePage.confirmDeletion();
      break;
    }
    default:
      throw new Error(`Unknown role operation "${operation}"`);
  }
  lastRoleToast = await rolePage.captureToast();
});

Then('an error message should report the role request failed', async () => {
  console.log(`[Verify] Failed role request — Expected: an error message Actual toast: "${lastRoleToast}"`);
  if (!/fail|error|try again|went wrong/i.test(lastRoleToast)) {
    throw new Error(`Expected an error message after the injected network failure, got "${lastRoleToast}"`);
  }
});

Then('the roles list should be unchanged after the failed {string} operation', async ({ rolePage }, operation: string) => {
  await rolePage.cancelRoleForm().catch(() => {});
  await rolePage.ensurePanelClosed();
  await expect(async () => {
    const names = await rolePage.getRoleNames();
    console.log(`[Verify] Roles list after a failed "${operation}" — Expected to still hold: "${attemptedRoleName}" (created: no) Actual: "${names.join(', ')}"`);
    if (operation === 'creating') {
      if (names.includes(attemptedRoleName)) {
        throw new Error(`"${attemptedRoleName}" was created even though the create request failed`);
      }
      return;
    }
    // Editing and deleting must both leave the role exactly where it was.
    if (!names.includes(attemptedRoleName)) {
      throw new Error(`"${attemptedRoleName}" is no longer listed even though the ${operation} request failed`);
    }
    const vanished = rolesBeforeFailedOperation.filter((name) => !names.includes(name));
    if (vanished.length) {
      throw new Error(`Role(s) disappeared after the failed ${operation} request: ${vanished.join(', ')}`);
    }
  }).toPass({ timeout: 15000 });
});

// ---------------------------------------------------------------------------
// End to end — role creation feeding the Add New User wizard
// ---------------------------------------------------------------------------

When('the admin starts the Add New User wizard with the new role', async ({ navDrawer, rolePage, usersPage, patientContext }) => {
  if (!patientContext.lastRole) throw new Error('No role was created in a previous step');
  // The end-to-end scenarios used to assert "the new role should be visible in the
  // roles table" between the submit and this step, and that assertion WORKED THE
  // GRID - which is what proved the Create A Role drawer had come down before
  // anything navigated. That assertion now lives in its own scenario, so close the
  // drawer here instead: this project sets no `actionTimeout`, so a nav click under
  // a drawer backdrop that is still fading blocks for the whole 600s test timeout
  // rather than failing fast. A no-op when nothing is layered over the list.
  await rolePage.ensurePanelClosed();
  await navDrawer.gotoUsersPage();
  await usersPage.waitForLoaded();
  await usersPage.openAddUser();
  await usersPage.selectRoles(patientContext.lastRole.name);
});

When('the admin assigns {string} clinics and submits the wizard', async ({ usersPage, patientContext }, count: string) => {
  const requested = Number(count);
  const assigned = await usersPage.selectClinicCount(requested);
  if (assigned.length < requested) {
    console.log(`[Verify] Clinic assignment — the environment offered only ${assigned.length} of the ${requested} clinics requested`);
  }
  await usersPage.submit();
  if (patientContext.lastUser) {
    patientContext.lastUser.clinics = assigned;
    patientContext.lastUser.roles = [patientContext.lastRole!.name];
  }
});

Then('the new user should have the new role', async ({ usersPage, patientContext }) => {
  if (!patientContext.lastUser || !patientContext.lastRole) {
    throw new Error('No user and role pair was created in a previous step');
  }
  await expect(async () => {
    await usersPage.verifyUserRole(patientContext.lastUser!.data.email, patientContext.lastRole!.name);
  }).toPass({ timeout: 15000 });
});

// ---------------------------------------------------------------------------
// Package P3, Shape B — "forward and back restores the same records", roles list.
// The roles list defaults to 10 rows/page over a ~45-role seeded+custom list, so it always spans
// more than one page (utils/gridContracts.data.ts, GRID_CONTRACTS.roles).
// ---------------------------------------------------------------------------

Given('the admin has noted the record keys on page 1 of the roles list', async ({ rolePage, patientContext }) => {
  patientContext.pageKeys = { page1: await rolePage.getPageRecordKeys(), page2: [] };
});

When('the admin goes to the next roles page', async ({ rolePage }) => {
  await rolePage.goToNextPage();
});

When('the admin notes the record keys on page 2 of the roles list', async ({ rolePage, patientContext }) => {
  if (!patientContext.pageKeys) throw new Error('Page 1 record keys were not captured in a previous step');
  patientContext.pageKeys.page2 = await rolePage.getPageRecordKeys();
});

When('the admin goes back to the previous roles page', async ({ rolePage }) => {
  await rolePage.goToPreviousPage();
});

Then('page 1\'s roles record keys should be shown again', async ({ rolePage, patientContext }) => {
  if (!patientContext.pageKeys) throw new Error('Page 1 record keys were not captured in a previous step');
  const after = await rolePage.getPageRecordKeys();
  rolePage.verifyPageRestored(patientContext.pageKeys.page1, after);
});

Then('page 2\'s roles record keys should have differed from page 1\'s', async ({ rolePage, patientContext }) => {
  if (!patientContext.pageKeys) throw new Error('Page 1/2 record keys were not captured in previous steps');
  rolePage.verifyPagesDiffered(patientContext.pageKeys.page1, patientContext.pageKeys.page2);
});
