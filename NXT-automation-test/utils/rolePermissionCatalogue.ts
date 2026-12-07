/**
 * The Roles permission panel's full catalogue: 13 categories → 51 feature
 * groups → 112 individual permission toggles.
 *
 * COMMITTED AS CODE, not read from testData/, on purpose. `.gitignore` lists
 * both `testData/` and `test-data/`, so everything under testData/ is untracked
 * — including hand-authored reference data that looks like it should ship (see
 * CLAUDE.md's known-quirks note about careCodeRules.json). This catalogue is
 * load-bearing for the RBAC sweep, so a fresh clone has to have it.
 *
 * Derived from two live DOM captures of the panel and re-verified against a
 * third: the panel holds exactly 112 row checkboxes plus 13 category
 * "Grant all permissions" switches (125 inputs in total). Facts from that
 * capture that the sweep depends on:
 *
 *   - There is NO per-feature-group master switch. The "feature" tier is a
 *     caption column (`.perm-cell.feature-cell`), so flipping a whole feature
 *     group means clicking each of its rows individually — which is why the
 *     sweep batches by CATEGORY (one `.grant-all` click) and isolates
 *     individual toggles only where it must.
 *   - A category's `.grant-all` really does flip every row underneath it
 *     (measured: Clinic Management 0 → 21, Role Management 0 → 4).
 *   - "Full System Access" does NOT cascade in the UI — turning it on left every
 *     other row unchecked. It is a server-side override, so it is excluded from
 *     the all-ON baseline (it would mask precisely the per-category differences
 *     the sweep measures) and is exercised on its own.
 *   - Fourteen rows cannot be addressed by label alone: "View Patient Tags"
 *     (Clinic Management + Patient Management) and "View Communications"
 *     (Patient Management + User Management) repeat across categories, and
 *     inside Reports "View Report"/"Download Report" each appear six times, once
 *     per report type. Everything here is therefore keyed by the
 *     (category, feature, permission) triple, and RolePage exposes
 *     togglePermissionScoped() for it.
 *
 * If the app adds or renames a permission, this file goes stale. RolePage's
 * getPermissionCatalogue() reads the live panel so a scenario can diff the two
 * and fail on drift rather than silently leaving a new toggle unswept.
 */

export type PermissionCatalogue = Record<string, Record<string, string[]>>;

export const PERMISSION_CATALOGUE: PermissionCatalogue = {
  "Admin Management": {
    "Admins": ["View Admins", "Add Admins", "Edit Admins", "Make Admins Inactive"],
    "Admin Communications": ["View Admin Communications"],
    "Admin Login History": ["View Admin Login History"],
  },
  "Supervisor Management": {
    "Supervisor": [
      "View Supervisors",
      "Add Supervisors",
      "Edit Supervisor Details",
      "Make Supervisors Inactive",
      "Modify Supervisor Permissions",
    ],
    "Supervisor Communications": ["View Supervisor Communications"],
    "Supervisor Login History": ["View Supervisor Login History"],
  },
  "Support Staff Management": {
    "Support Staff": [
      "View Support Staff",
      "Add Support Staff",
      "Edit Support Staff Details",
      "Make Support Staff Inactive",
    ],
    "Support Staff Communications": ["View Support Staff Communications"],
    "Support Staff Login History": ["View Support Staff Login History"],
  },
  "Nurse Management": {
    "Nurses": ["View Nurses", "Add Nurses", "Edit Nurses Details", "Make Nurses Inactive"],
    "Nurse Communications": ["View Nurse Communications"],
    "Nurse Login History": ["View Nurse Login History"],
  },
  "Clinic Management": {
    "Clinics": ["View Clinics", "Add Clinics", "Edit Clinics Details", "Make Clinics Inactive"],
    "Clinic Supervisors": ["View Clinic Supervisors", "Export Clinic Supervisors CSV"],
    "Clinic Nurses": ["View Clinic Nurses", "Export Clinic Nurses CSV"],
    "Clinic Metrics": ["View Clinic Metrics"],
    "Patient Tags": ["View Patient Tags", "Add Patient Tags", "Delete Patient Tags"],
    "Clinic File Vault": ["Upload Files", "View Files", "Download Files", "Delete Files"],
    "Billing Information": ["View Billing Information", "Edit Billing Information"],
    "Clinic Payments": ["View Payments", "Add Payments"],
    "Credit Log": ["View Credit Log"],
  },
  "Patient Management": {
    "Patient Data": ["View All Patient Data"],
    "Patient Information": ["Add New Patients", "Edit Patient Information", "Merge Patient Accounts"],
    "Patient Tags": ["View Patient Tags", "Enroll Patient Tags", "Unroll Patient Tags"],
    "Programs": ["Add Programs", "Deactivate Programs"],
    "Patient Monitoring": ["View All Patient Monitoring Details", "Log Monitoring Time"],
    "Patient Overview": ["View Patient Overview"],
    "Patient Profile": ["View Patient Profile"],
    "Care Plan": ["View Care Plan"],
    "Care Codes": ["View Care Codes"],
    "Session History": ["View Session History"],
    "Past Programs": ["View Past Programs"],
    "Patient File Vault": [
      "View Patient Files",
      "Download Patient Files",
      "Upload Patient Files",
      "Delete Patient Files",
    ],
    "Forms": ["View Forms", "Add Forms", "Delete Forms", "Download Form"],
    "Patient Login History": ["View Patient Login History"],
    "Communications": ["View Communications", "Add Communications", "Delete Communications"],
  },
  "Reports": {
    "Patient Monitoring Report": ["View Report", "Download Report"],
    "Patient Data Report": ["View Report", "Download Report"],
    "Clinic Monthly Goal Report": ["View Report", "Download Report"],
    "Code Summary Report": ["View Report", "Download Report"],
    "Code Progress Report": ["View Report", "Download Report"],
    "Mass Data Report": ["View Report", "Download Report"],
  },
  "Special Notes": {
    "Notes": ["View Notes", "Add Notes", "Edit Notes", "Delete Notes"],
  },
  "Billing": {
    "Invoices": [
      "View Invoices",
      "Edit Invoices",
      "Void Invoices",
      "Download Invoices",
      "Mark Invoices as Paid",
      "Create Invoices",
      "Send Invoices",
    ],
    "Credit Balances": ["Adjust Clinic Credit Balances"],
  },
  "Multi Factor Authentication": {
    "MFA": ["Disable User's MFA"],
  },
  "User Management": {
    "Users": ["View Users", "Add Users", "Edit Users", "Mark User as Inactive", "Manage User Roles"],
    "User Communications": ["View Communications"],
    "User Login History": ["View Login History"],
  },
  "Role Management": {
    "Roles": ["View Role", "Add Role", "Edit Role", "Delete Role"],
  },
  // Confirmed live 2026-08-19: appeared as a NEW 13th category (between Role
  // Management and Full Access) with exactly one feature/permission. No page in
  // the app consumes it yet — /audit-log, /audit, /security and /activity all
  // redirect to /monitoring for an Executive_Admin account that can see every
  // other module, and there is no sidebar link or Settings-menu entry for it
  // either. So this is a permission added to the RBAC panel ahead of its UI —
  // see MODULE_CHECKS/gapFor in utils/permissionToggleChecks.ts, which record it
  // as `todo` rather than guessing at a page that does not exist.
  "Security & Audit": {
    "Audit Log": ["View Audit Log"],
  },
  "Full Access": {
    "Full Access": ["Full System Access"],
  },};

/** The category the panel lists last, and the one the sweep must isolate. */
export const FULL_ACCESS_CATEGORY = 'Full Access';

export const PERMISSION_CATEGORIES: string[] = Object.keys(PERMISSION_CATALOGUE);

/**
 * Every category except Full Access — the set the all-ON baseline turns on.
 *
 * "Full System Access" is an override: with it on, a per-category difference
 * cannot be observed at all, so including it here would make every leave-one-out
 * config silently pass.
 */
export const SWEEPABLE_CATEGORIES: string[] = PERMISSION_CATEGORIES.filter(
  (category) => category !== FULL_ACCESS_CATEGORY
);

export interface PermissionTriple {
  category: string;
  feature: string;
  permission: string;
}

/** Flattens the catalogue into (category, feature, permission) triples. */
export function allPermissionTriples(): PermissionTriple[] {
  const triples: PermissionTriple[] = [];
  for (const [category, features] of Object.entries(PERMISSION_CATALOGUE)) {
    for (const [feature, permissions] of Object.entries(features)) {
      for (const permission of permissions) {
        triples.push({ category, feature, permission });
      }
    }
  }
  return triples;
}

/** The triples belonging to one category. */
export function triplesInCategory(category: string): PermissionTriple[] {
  return allPermissionTriples().filter((triple) => triple.category === category);
}

/** A stable key for a triple — used to index the check registry and results. */
export function tripleKey(triple: PermissionTriple): string {
  return `${triple.category} → ${triple.feature} → ${triple.permission}`;
}

/**
 * Compares the live panel against this file and returns human-readable
 * differences (empty when they agree).
 *
 * The point is to fail a sweep on catalogue DRIFT: a permission this file does
 * not know about would otherwise never be swept, and the run would still report
 * a clean pass over the toggles it did know.
 */
export function diffCatalogue(live: PermissionCatalogue): string[] {
  const differences: string[] = [];
  const expectedKeys = new Set(allPermissionTriples().map(tripleKey));
  const liveKeys = new Set<string>();

  for (const [category, features] of Object.entries(live)) {
    for (const [feature, permissions] of Object.entries(features)) {
      for (const permission of permissions) {
        liveKeys.add(tripleKey({ category, feature, permission }));
      }
    }
  }
  for (const key of expectedKeys) {
    if (!liveKeys.has(key)) differences.push(`MISSING from the live panel: ${key}`);
  }
  for (const key of liveKeys) {
    if (!expectedKeys.has(key)) differences.push(`NEW in the live panel, not in the catalogue: ${key}`);
  }
  return differences;
}
