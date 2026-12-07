/**
 * Every SEARCH BOX in the portal - 24 surfaces - and how each one searches.
 *
 * Inventory measured against live staging on 2026-11-05 (admin account) by crawling every sidebar
 * module, every report (generated), and every tab of a clinic, patient and user detail view.
 * Committed under utils/ (not testData/, which is gitignored) because PortalSearch.feature cannot
 * run without it - see CLAUDE.md quirk #2. What has NO search box, so it is deliberately absent:
 * Code Summary Report (a form), Clinic Profile, Clinic Billing > Billing Information / Invoices /
 * Credit Log, Patient Profile, Care Plans, User Details, Settings, and the role permissions view.
 *
 * Shared shape, and the traps it encodes:
 * - One widget everywhere: a Search By button (its text is the selected field) right before a
 *   `Search for <field>` input in one wrapper div, options as `<label><input type="radio"
 *   value="<attribute>">` rows in a MUI popover. Time Tracking is captioned
 *   "Search by Patient ID or Patient Name" whatever field is chosen. Roles has no dropdown at all.
 * - 23 surfaces search SERVER-SIDE, sending `searchTerm` + `searchAttribute` as GET query
 *   parameters (lists, detail tabs) or in a POST body (reports). Roles filters in the browser.
 * - The list screens' field and term PERSIST per account; reports keep theirs in localStorage.
 * - Phone Number matches on DIGITS on Patients/Monitoring but only on the FORMATTED text on Users -
 *   an app inconsistency asserted as a failure (GAPS-PortalSearch.md).
 * - DOB / Onboarding Date match the DISPLAYED MM-DD-YYYY form; the API's YYYY-MM-DD finds nothing.
 * - Spaces: every surface trims the term except Invoices, which answers a spaces-only search with
 *   HTTP 500 (GAPS-PortalSearch.md).
 * - Patient Data Report shows NOTHING until a term is typed ("Nothing here yet. Select the above
 *   options to generate report."), so for it an empty search - and spaces only - means that state.
 */

export type PortalSearchSurface =
  | 'Patients'
  | 'Monitoring'
  | 'Clinics'
  | 'Users'
  | 'Invoices'
  | 'Roles'
  | 'Report > Patient Data'
  | 'Report > Codes Progress'
  | 'Report > Patient Monitoring'
  | 'Report > Clinic Monthly Goal'
  | 'Report > Mass Data'
  | 'Report > Time Tracking'
  | 'Clinic > Supervisor'
  | 'Clinic > Nurses'
  | 'Clinic > Patient Tags'
  | 'Clinic > File Vault'
  | 'Clinic > Billing > Payments'
  | 'Patient > Forms'
  | 'Patient > Communications'
  | 'Patient > Past Programs'
  | 'Patient > File Vault'
  | 'Patient > Patient Tags'
  | 'User > Communication'
  | 'User > Login History';

/**
 * How a field's value is compared with a search term:
 * - `text`: case-insensitive contains, both sides trimmed;
 * - `phone`: the term's digits contained in the value's digits;
 * - `date`: the value's leading `YYYY-MM-DD`, matched in its displayed `MM-DD-YYYY` form;
 * - `datetime`: an ISO timestamp, matched as `MM-DD-YYYY` in the time zone the request names (or
 *   the browser's own, which is what the grid displays it in);
 * - `extension`: a file type, compared with the part after the last '.' (a patient file row
 *   carries no fileType at all - the grid derives it from the file name).
 */
export type SearchFieldKind = 'text' | 'phone' | 'date' | 'datetime' | 'extension';

export interface SearchFieldContract {
  /** The `searchAttribute` the app sends (also the option radio's `value`). */
  readonly attribute: string;
  /**
   * Where the value lives on a row of the server's answer. `a.b` walks objects, `a[].b` collects
   * from every element of an array; a row matches when ANY listed path matches.
   */
  readonly paths: readonly string[];
  readonly kind: SearchFieldKind;
}

export interface SearchRequestContract {
  readonly method: 'GET' | 'POST';
  /** Matched against the request's pathname. */
  readonly pathPattern: RegExp;
}

export interface PortalSearchContract {
  /** The request each search sends, or null when the surface filters client-side (Roles). */
  readonly request: SearchRequestContract | null;
  /** Where the answer keeps its rows and its total. */
  readonly rowsPath: string;
  readonly totalPath: string;
  /** The value(s) that identify a row, joined - most surfaces have an `id`, some reports do not. */
  readonly idPaths: readonly string[];
  /** Whether a Search By dropdown sits in front of the box. */
  readonly hasFieldDropdown: boolean;
  /** The field the surface opens on and is restored to after every scenario. */
  readonly defaultField: string;
  /** A fixed placeholder, when the box does not read "Search for <field>". */
  readonly fixedPlaceholder?: string;
  /** What an EMPTY search shows: every record, or nothing at all (Patient Data Report). */
  readonly emptySearch: 'everything' | 'nothing';
  /** The copy shown for an empty search when `emptySearch` is 'nothing'. */
  readonly emptySearchText?: string;
  /** A term that lists reference records when an empty search lists nothing. */
  readonly referenceSeed?: string;
  /** Every Search By option, in the order the menu lists them. */
  readonly fields: Readonly<Record<string, SearchFieldContract>>;
}

const LIST = { rowsPath: 'data', totalPath: 'meta.total', idPaths: ['id'], emptySearch: 'everything' } as const;
const get = (pathPattern: RegExp): SearchRequestContract => ({ method: 'GET', pathPattern });
const post = (pathPattern: RegExp): SearchRequestContract => ({ method: 'POST', pathPattern });
const text = (attribute: string, ...paths: string[]): SearchFieldContract => ({ attribute, paths, kind: 'text' });
const phone = (attribute: string, ...paths: string[]): SearchFieldContract => ({ attribute, paths, kind: 'phone' });
const date = (attribute: string, ...paths: string[]): SearchFieldContract => ({ attribute, paths, kind: 'date' });
const datetime = (attribute: string, ...paths: string[]): SearchFieldContract => ({ attribute, paths, kind: 'datetime' });
const extension = (attribute: string, ...paths: string[]): SearchFieldContract => ({ attribute, paths, kind: 'extension' });

export const PORTAL_SEARCH: Readonly<Record<PortalSearchSurface, PortalSearchContract>> = {
  // ===========================================================================
  // Sidebar list screens
  // ===========================================================================
  Patients: {
    ...LIST,
    request: get(/^\/api\/patient\/list$/),
    hasFieldDropdown: true,
    defaultField: 'Username',
    fields: {
      Username: text('username', 'user.username'),
      'Patient ID': text('id', 'id'),
      'Clinic ID': text('clinicId', 'clinic.id'),
      'First Name': text('firstName', 'user.firstName'),
      'Last Name': text('lastName', 'user.lastName'),
      'Phone Number': phone('phoneNo', 'phoneNumber'),
      DOB: date('dateOfBirth', 'dateOfBirth'),
    },
  },
  Monitoring: {
    ...LIST,
    request: get(/^\/api\/monitorings\/list$/),
    hasFieldDropdown: true,
    defaultField: 'Username',
    fields: {
      Username: text('username', 'user.username'),
      'Patient ID': text('id', 'id'),
      'First Name': text('firstName', 'user.firstName'),
      'Last Name': text('lastName', 'user.lastName'),
      Email: text('email', 'user.email'),
      'Phone Number': phone('phoneNo', 'phoneNumber'),
      'Primary Diagnosis': text('primaryDiagnosis', 'monitorings[].primaryDiagnosis'),
      'Secondary Diagnosis': text('secondaryDiagnosis', 'monitorings[].secondaryDiagnosis'),
      DOB: date('dateOfBirth', 'dateOfBirth'),
    },
  },
  Clinics: {
    ...LIST,
    request: get(/^\/api\/clinic\/list$/),
    hasFieldDropdown: true,
    defaultField: 'ID',
    fields: {
      ID: text('id', 'id'),
      'Clinic Name': text('name', 'name'),
      'Street Address': text('address', 'address'),
      City: text('city', 'city'),
      State: text('state', 'state'),
      'Zip Code': text('zipCode', 'zipCode'),
    },
  },
  Users: {
    ...LIST,
    request: get(/^\/api\/users\/list$/),
    hasFieldDropdown: true,
    defaultField: 'User ID',
    fields: {
      'User ID': text('id', 'id'),
      Username: text('username', 'username'),
      'First Name': text('firstName', 'firstName'),
      'Last Name': text('lastName', 'lastName'),
      Email: text('email', 'email'),
      'Phone Number': phone('phoneNo', 'phoneNumber'),
      'Onboarding Date': datetime('onboardingDate', 'created_at'),
    },
  },
  Invoices: {
    ...LIST,
    request: get(/^\/api\/invoices\/list$/),
    hasFieldDropdown: true,
    defaultField: 'Clinic ID',
    fields: {
      'Clinic ID': text('clinicId', 'clinicId'),
      // The grid's "Clinic Information" cell; the row's own clinic object carries the name.
      'Clinic Name': text('clinicName', 'clinic.name'),
      'Invoice Type': text('invoiceType', 'invoiceType'),
    },
  },
  Roles: {
    ...LIST,
    request: null,
    hasFieldDropdown: false,
    defaultField: 'Role Name',
    fields: {
      // Captioned "Role Name", but it matches the description too (see RolePage.verifyRoleSearchResults).
      'Role Name': text('name', 'name', 'description'),
    },
  },

  // ===========================================================================
  // Reports (searchable once generated; Patient Data Report searches to generate)
  // ===========================================================================
  'Report > Patient Data': {
    ...LIST,
    request: post(/^\/api\/reports\/patient-data-report$/),
    hasFieldDropdown: true,
    defaultField: 'Username',
    emptySearch: 'nothing',
    emptySearchText: 'Nothing here yet. Select the above options to generate report.',
    referenceSeed: 'a',
    fields: {
      Username: text('username', 'username'),
      'Patient ID': text('patientId', 'id'),
    },
  },
  'Report > Codes Progress': {
    ...LIST,
    request: post(/^\/api\/reports\/code-progress-report$/),
    idPaths: ['clinicId', 'username', 'dateOfBirth'],
    hasFieldDropdown: true,
    defaultField: 'Clinic ID',
    fields: {
      'Clinic ID': text('clinicId', 'clinicId'),
      Username: text('username', 'username'),
      'Phone Number': phone('phoneNo', 'phoneNumber'),
      'Clinic Name': text('clinicName', 'clinicName'),
    },
  },
  'Report > Patient Monitoring': {
    ...LIST,
    request: post(/^\/api\/reports\/patient-monitoring-report$/),
    idPaths: ['clinicId', 'firstName', 'lastName', 'dateOfBirth'],
    hasFieldDropdown: true,
    defaultField: 'Clinic ID',
    fields: {
      'Clinic ID': text('clinicId', 'clinicId'),
      'Phone Number': phone('phoneNo', 'phoneNumber'),
      'Clinic Name': text('clinicName', 'clinicName'),
    },
  },
  'Report > Clinic Monthly Goal': {
    ...LIST,
    request: post(/^\/api\/reports\/clinic-monthly-report$/),
    idPaths: ['clinicId'],
    hasFieldDropdown: true,
    defaultField: 'Clinic ID',
    fields: {
      'Clinic ID': text('clinicId', 'clinicId'),
      'Clinic Name': text('clinicName', 'clinicName'),
    },
  },
  'Report > Mass Data': {
    ...LIST,
    request: post(/^\/api\/reports\/mass-data-report$/),
    hasFieldDropdown: true,
    defaultField: 'Clinic Name',
    fields: {
      'Clinic Name': text('clinicName', 'clinic.name'),
      Username: text('username', 'username'),
      'Patient ID': text('patientId', 'id'),
      'Phone Number': phone('phoneNo', 'phoneNumber'),
    },
  },
  'Report > Time Tracking': {
    ...LIST,
    request: post(/^\/api\/reports\/time-tracking-report$/),
    idPaths: ['patientId'],
    hasFieldDropdown: true,
    defaultField: 'Patient ID',
    fixedPlaceholder: 'Search by Patient ID or Patient Name',
    fields: {
      'Patient ID': text('patientId', 'patientId'),
      'Patient Name': text('patientName', 'patientName'),
    },
  },

  // ===========================================================================
  // Clinic detail tabs
  // ===========================================================================
  'Clinic > Supervisor': {
    ...LIST,
    request: get(/^\/api\/clinic\/supervisors\/\d+$/),
    hasFieldDropdown: true,
    defaultField: 'ID',
    fields: {
      ID: text('userId', 'id'),
      'First Name': text('firstName', 'firstName'),
      'Last Name': text('lastName', 'lastName'),
      Email: text('email', 'email'),
      'Phone No.': phone('phoneNo', 'phoneNumber'),
      'Onboarding Date': datetime('onboardingDate', 'created_at'),
    },
  },
  'Clinic > Nurses': {
    ...LIST,
    request: get(/^\/api\/clinic\/nurses\/\d+$/),
    hasFieldDropdown: true,
    defaultField: 'ID',
    fields: {
      ID: text('userId', 'id'),
      'First Name': text('firstName', 'firstName'),
      'Last Name': text('lastName', 'lastName'),
      Email: text('email', 'email'),
      'Phone No.': phone('phoneNo', 'phoneNumber'),
      'Onboarding Date': datetime('onboardingDate', 'created_at'),
    },
  },
  'Clinic > Patient Tags': {
    ...LIST,
    request: get(/^\/api\/patient-tags$/),
    hasFieldDropdown: true,
    defaultField: 'ID',
    fields: {
      ID: text('id', 'id'),
      'Tag Name': text('tagName', 'tagName'),
      'Date Created': datetime('dateCreated', 'createdAt'),
    },
  },
  'Clinic > File Vault': {
    ...LIST,
    request: get(/^\/api\/clinic-files\/list$/),
    hasFieldDropdown: true,
    defaultField: 'File Name',
    fields: {
      'File Name': text('fileName', 'fileName'),
      'File Type': extension('fileType', 'fileType', 'fileName'),
    },
  },
  'Clinic > Billing > Payments': {
    ...LIST,
    request: get(/^\/api\/clinic-payments\/list\/\d+$/),
    hasFieldDropdown: true,
    defaultField: 'Linked Invoice',
    fields: {
      'Linked Invoice': text('linkedInvoice', 'linkedInvoice.invoiceNo'),
    },
  },

  // ===========================================================================
  // Patient detail tabs (program-scoped: the selected program's records)
  // ===========================================================================
  'Patient > Forms': {
    ...LIST,
    request: get(/^\/api\/form\/list$/),
    hasFieldDropdown: true,
    defaultField: 'Form Name',
    fields: {
      'Form Name': text('formName', 'formName'),
      // The grid's Date Uploaded column renders `stringDate`.
      'Date Uploaded': date('dateUploaded', 'stringDate'),
    },
  },
  'Patient > Communications': {
    ...LIST,
    request: get(/^\/api\/communications\/list$/),
    hasFieldDropdown: true,
    defaultField: 'Communication Type',
    fields: {
      // The row calls it formName; the grid captions it Communication Type.
      'Communication Type': text('communicationType', 'formName'),
      'Billable Service': text('billableService', 'billableService'),
      'Ticket Number': text('ticketNumber', 'ticketNumber'),
      'Communication Date': date('communicationDate', 'stringDate'),
      'Date Uploaded': datetime('dateUploaded', 'dateUploaded'),
    },
  },
  'Patient > Past Programs': {
    ...LIST,
    request: get(/^\/api\/past-programs\/list$/),
    totalPath: 'total',
    hasFieldDropdown: true,
    defaultField: 'Primary Diagnosis',
    fields: {
      'Primary Diagnosis': text('primaryDiagnosis', 'primaryDiagnosis'),
      'Secondary Diagnosis': text('secondaryDiagnosis', 'secondaryDiagnosis'),
    },
  },
  'Patient > File Vault': {
    ...LIST,
    request: get(/^\/api\/files\/list$/),
    hasFieldDropdown: true,
    defaultField: 'File Name',
    fields: {
      'File Name': text('fileName', 'fileName'),
      // A patient file row carries no fileType; the grid derives it from the name's extension.
      'File Type': extension('fileType', 'fileType', 'fileName'),
    },
  },
  'Patient > Patient Tags': {
    ...LIST,
    request: get(/^\/api\/patient-tags\/list-with-patient-enrollment-status$/),
    hasFieldDropdown: true,
    defaultField: 'ID',
    fields: {
      ID: text('id', 'id'),
      'Tag Name': text('tagName', 'tagName'),
      'Date Created': datetime('dateCreated', 'createdAt'),
    },
  },

  // ===========================================================================
  // User detail tabs
  // ===========================================================================
  'User > Communication': {
    ...LIST,
    request: get(/^\/api\/users\/\d+\/communications$/),
    hasFieldDropdown: true,
    defaultField: 'Communication Type',
    fields: {
      'Communication Type': text('communicationType', 'formName'),
      'Billable Service': text('billableService', 'billableService'),
      'Clinic ID': text('clinicId', 'clinicId'),
      'Patient Name': text('patientName', 'patientName'),
      'Patient ID': text('patientId', 'patientId'),
      'Date Uploaded': datetime('dateUploaded', 'dateUploaded'),
    },
  },
  'User > Login History': {
    ...LIST,
    request: get(/^\/api\/login-history\/\d+$/),
    hasFieldDropdown: true,
    defaultField: 'User ID',
    fields: {
      'User ID': text('userId', 'user.id'),
      Country: text('country', 'country'),
    },
  },
};

export const PORTAL_SEARCH_SURFACES = Object.keys(PORTAL_SEARCH) as PortalSearchSurface[];

export function isPortalSearchSurface(value: string): value is PortalSearchSurface {
  return (PORTAL_SEARCH_SURFACES as string[]).includes(value);
}
