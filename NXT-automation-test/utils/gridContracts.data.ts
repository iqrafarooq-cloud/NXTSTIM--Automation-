/**
 * The measured contract of every grid in this app: its rows-per-page option set, its Sort By
 * label set, its empty-state copy, and the column `data-field`s a check reads.
 *
 * WHY THIS FILE EXISTS. A check that reads the live option list and then asserts "the list I just
 * read is the list" cannot fail, so it proves nothing - it is the vacuous-pass shape this repo
 * documents everywhere else, applied to a dropdown. Every expectation here was MEASURED ONCE
 * against live staging and is now a literal: a step asserts "THESE options are offered", and an
 * app that gains, loses or renames one fails the scenario naming the difference.
 *
 * Committed as code rather than living in `testData/`, for the reason `utils/careCodeRules.data.ts`
 * and `utils/rolePermissionCatalogue.ts` are: `.gitignore` swallows that whole folder, so a fresh
 * clone would have none of it and the suite could not run.
 *
 * HOW TO RE-MEASURE. The recon scripts that produced every value here are read-only and rerunnable:
 *   npx ts-node scripts/recon-grid-contracts.ts          # top-level list screens
 *   npx ts-node scripts/recon-detail-contracts.ts        # clinic detail listings
 *   npx ts-node scripts/recon-patient-detail-contracts.ts # patient detail listings + column sets
 *   npx ts-node scripts/recon-reports-contracts.ts       # the Reports detail views
 * Their JSON output lands in `scripts/recon-output/`. Update the `confirmed` date when you do.
 *
 * TWO TRAPS THIS FILE ENCODES, both measured 2026-09-05:
 *  - The rows-per-page combobox is NOT reliably a screen's first `[role="combobox"]`. On the
 *    Reports screens the first one is the report's own Username autocomplete, and reading it
 *    returned ~200 patient names as if they were page sizes. Identify it by its VALUE being one of
 *    the page-size numbers.
 *  - The same column is named differently across grids. The Patients grid calls its programs
 *    columns `enrolledPrograms` / `pastPrograms`; the Monitoring grid calls its own `programs`.
 *    Reading the wrong key yields empty strings, and an ordering or membership check written over
 *    empty strings passes vacuously (this repo's `Date.parse('')` rule in another guise).
 */

/** Every list screen and detail listing measured. Keys are stable; steps reference them by name. */
export type GridKey =
  | 'clinics'
  | 'users'
  | 'roles'
  | 'patients'
  | 'monitoring'
  | 'invoiceDashboard'
  | 'clinicNurses'
  | 'clinicSupervisor'
  | 'clinicPatientTags'
  | 'clinicFileVault'
  | 'clinicBillingInvoices'
  | 'clinicBillingPayments'
  | 'clinicBillingCreditLog'
  | 'patientCommunications'
  | 'patientForms'
  | 'patientPastPrograms'
  | 'patientFileVault'
  | 'patientPatientTags';

export interface GridContract {
  /** Human name used in a scenario title and in a [Verify] log line. */
  readonly label: string;
  /** Exactly the options the rows-per-page control offers, in the order it offers them. `null` when the grid has no such control. */
  readonly rowsPerPage: readonly string[] | null;
  /** The page size the grid loads with. */
  readonly defaultRowsPerPage: string | null;
  /** Exactly the labels the Sort By control offers, in order. Empty array = the control exists but offered nothing; `null` = there is no Sort By control at all. */
  readonly sortOptions: readonly string[] | null;
  /** The Sort By option the grid loads with, or `null` when none is pre-selected. */
  readonly defaultSortOption: string | null;
  /** The empty-state message, exactly as the app renders it. */
  readonly emptyState: string;
  /** The date these values were last read off the live app. */
  readonly confirmed: string;
}

/**
 * The empty-state overlay is ONE component across this whole app: a `.no-data-text` box reading
 * "Nothing here yet." Fifteen grids were measured and every one of them used it, which is what
 * makes a single shared hook safe to assert against.
 *
 * TWO SHEET CASES DISAGREE WITH THE APP, and the app wins (this repo asserts live behaviour and
 * records the disagreement): case 5036 predicts "No available data" and case 5726 predicts "No
 * past programs exist". Neither string exists anywhere in the build.
 */
export const EMPTY_STATE_HOOK = '.no-data-text';
export const EMPTY_STATE_TEXT = 'Nothing here yet.';

/** Every top-level grid offers the same four page sizes and loads at the smallest. */
const STANDARD_ROWS_PER_PAGE = ['10', '20', '50', '100'] as const;

export const GRID_CONTRACTS: Readonly<Record<GridKey, GridContract>> = {
  clinics: {
    label: 'Clinics list',
    rowsPerPage: STANDARD_ROWS_PER_PAGE,
    defaultRowsPerPage: '10',
    sortOptions: ['ID: Asc', 'ID: Desc'],
    defaultSortOption: 'ID: Desc',
    emptyState: EMPTY_STATE_TEXT,
    confirmed: '2026-09-05',
  },
  users: {
    label: 'Users list',
    rowsPerPage: STANDARD_ROWS_PER_PAGE,
    defaultRowsPerPage: '10',
    // Identical on all four status sub-tabs (Active, Pending, Suspended, Inactive) - measured on each.
    sortOptions: ['ID: Asc', 'ID: Desc', 'Onboarding Date: Oldest to Newest', 'Onboarding Date: Newest to Oldest'],
    defaultSortOption: 'Onboarding Date: Newest to Oldest',
    emptyState: EMPTY_STATE_TEXT,
    confirmed: '2026-09-05',
  },
  roles: {
    label: 'Roles list',
    rowsPerPage: STANDARD_ROWS_PER_PAGE,
    defaultRowsPerPage: '10',
    // The Roles screen has NO Sort By control at all - not an empty menu, no trigger. A "sort the
    // roles list" scenario would therefore be asserting a control the app does not ship.
    sortOptions: null,
    defaultSortOption: null,
    emptyState: EMPTY_STATE_TEXT,
    confirmed: '2026-09-05',
  },
  patients: {
    label: 'Patients list',
    rowsPerPage: STANDARD_ROWS_PER_PAGE,
    defaultRowsPerPage: '10',
    sortOptions: [
      'Clinic ID: Asc',
      'Clinic ID: Desc',
      'Patient ID: Asc',
      'Patient ID: Desc',
      'Start Date: Asc',
      'Start Date: Desc',
    ],
    // Nothing is pre-selected: the menu opens with every radio clear.
    defaultSortOption: null,
    emptyState: EMPTY_STATE_TEXT,
    confirmed: '2026-09-05',
  },
  monitoring: {
    label: 'Monitoring grid',
    rowsPerPage: STANDARD_ROWS_PER_PAGE,
    defaultRowsPerPage: '10',
    sortOptions: [
      'Patient ID: Asc',
      'Patient ID: Desc',
      'DOB: Newest First',
      'DOB: Oldest First',
      'Current Status: Currently Enrolled',
      'Current Status: Program Completed',
      'Activation Date: Newest to Oldest',
      'Activation Date: Oldest to Newest',
    ],
    defaultSortOption: null,
    emptyState: EMPTY_STATE_TEXT,
    confirmed: '2026-09-05',
  },
  invoiceDashboard: {
    label: 'Invoice dashboard',
    rowsPerPage: STANDARD_ROWS_PER_PAGE,
    defaultRowsPerPage: '10',
    sortOptions: [
      'Created On: Desc',
      'Created On: Asc',
      'Due Date: Desc',
      'Due Date: Asc',
      'Invoice Amount: Desc',
      'Invoice Amount: Asc',
    ],
    defaultSortOption: 'Created On: Desc',
    emptyState: EMPTY_STATE_TEXT,
    confirmed: '2026-09-05',
  },
  clinicNurses: {
    label: "the clinic's Nurses listing",
    rowsPerPage: STANDARD_ROWS_PER_PAGE,
    defaultRowsPerPage: '10',
    sortOptions: ['ID: Asc', 'ID: Desc', 'Onboarding Date: Oldest to Newest', 'Onboarding Date: Newest to Oldest'],
    defaultSortOption: 'Onboarding Date: Newest to Oldest',
    emptyState: EMPTY_STATE_TEXT,
    confirmed: '2026-09-05',
  },
  clinicSupervisor: {
    label: "the clinic's Supervisor listing",
    rowsPerPage: STANDARD_ROWS_PER_PAGE,
    defaultRowsPerPage: '10',
    sortOptions: ['ID: Asc', 'ID: Desc', 'Onboarding Date: Oldest to Newest', 'Onboarding Date: Newest to Oldest'],
    defaultSortOption: 'Onboarding Date: Newest to Oldest',
    emptyState: EMPTY_STATE_TEXT,
    confirmed: '2026-09-05',
  },
  clinicPatientTags: {
    label: "the clinic's Patient Tags listing",
    rowsPerPage: STANDARD_ROWS_PER_PAGE,
    defaultRowsPerPage: '10',
    sortOptions: ['ID: Asc', 'ID: Desc', 'Date Created: Oldest to Newest', 'Date Created: Newest to Oldest'],
    defaultSortOption: 'Date Created: Newest to Oldest',
    emptyState: EMPTY_STATE_TEXT,
    confirmed: '2026-09-05',
  },
  clinicFileVault: {
    label: "the clinic's File Vault listing",
    rowsPerPage: STANDARD_ROWS_PER_PAGE,
    defaultRowsPerPage: '10',
    sortOptions: ['Date Uploaded: Newest to Oldest', 'Date Uploaded: Oldest to Newest'],
    defaultSortOption: 'Date Uploaded: Newest to Oldest',
    emptyState: EMPTY_STATE_TEXT,
    confirmed: '2026-09-05',
  },
  clinicBillingInvoices: {
    label: "the clinic's Billing > Invoices listing",
    rowsPerPage: STANDARD_ROWS_PER_PAGE,
    defaultRowsPerPage: '10',
    sortOptions: [
      'Created On: Desc',
      'Created On: Asc',
      'Due Date: Desc',
      'Due Date: Asc',
      'Invoice Amount: Desc',
      'Invoice Amount: Asc',
    ],
    defaultSortOption: 'Created On: Desc',
    emptyState: EMPTY_STATE_TEXT,
    confirmed: '2026-09-05',
  },
  clinicBillingPayments: {
    label: "the clinic's Billing > Payments listing",
    rowsPerPage: STANDARD_ROWS_PER_PAGE,
    defaultRowsPerPage: '10',
    sortOptions: ['Date: Desc', 'Date: Asc', 'Amount: Desc', 'Amount: Asc'],
    defaultSortOption: 'Date: Desc',
    emptyState: EMPTY_STATE_TEXT,
    confirmed: '2026-09-05',
  },
  clinicBillingCreditLog: {
    label: "the clinic's Billing > Credit Log listing",
    // NOT a MUI DataGrid and NOT paginated: the tab renders its own list with no rows-per-page
    // control and no `.MuiDataGrid-root` at all, while still offering a Sort By. A pagination
    // scenario written against it would be asserting a control that does not exist.
    rowsPerPage: null,
    defaultRowsPerPage: null,
    sortOptions: ['Date: Newest to Oldest', 'Date: Oldest to Newest'],
    defaultSortOption: 'Date: Newest to Oldest',
    emptyState: EMPTY_STATE_TEXT,
    confirmed: '2026-09-05',
  },
  patientCommunications: {
    label: "the patient's Communications listing",
    rowsPerPage: STANDARD_ROWS_PER_PAGE,
    defaultRowsPerPage: '10',
    sortOptions: ['Time: Asc', 'Time: Desc', 'Date Uploaded: Oldest to Newest', 'Date Uploaded: Newest to Oldest'],
    defaultSortOption: 'Date Uploaded: Newest to Oldest',
    emptyState: EMPTY_STATE_TEXT,
    confirmed: '2026-09-05',
  },
  patientForms: {
    label: "the patient's Forms listing",
    rowsPerPage: STANDARD_ROWS_PER_PAGE,
    defaultRowsPerPage: '10',
    sortOptions: ['Date Uploaded: Oldest to Newest', 'Date Uploaded: Newest to Oldest'],
    defaultSortOption: 'Date Uploaded: Newest to Oldest',
    emptyState: EMPTY_STATE_TEXT,
    confirmed: '2026-09-05',
  },
  patientPastPrograms: {
    label: "the patient's Past Programs listing",
    rowsPerPage: STANDARD_ROWS_PER_PAGE,
    defaultRowsPerPage: '10',
    sortOptions: [
      'Start Date: Oldest to Newest',
      'Start Date: Newest to Oldest',
      'End Date: Oldest to Newest',
      'End Date: Newest to Oldest',
    ],
    defaultSortOption: 'Start Date: Oldest to Newest',
    emptyState: EMPTY_STATE_TEXT,
    confirmed: '2026-09-05',
  },
  patientFileVault: {
    label: "the patient's File Vault listing",
    rowsPerPage: STANDARD_ROWS_PER_PAGE,
    defaultRowsPerPage: '10',
    sortOptions: ['Date Uploaded: Newest to Oldest', 'Date Uploaded: Oldest to Newest'],
    defaultSortOption: 'Date Uploaded: Newest to Oldest',
    emptyState: EMPTY_STATE_TEXT,
    confirmed: '2026-09-05',
  },
  patientPatientTags: {
    label: "the patient's Patient Tags listing",
    rowsPerPage: STANDARD_ROWS_PER_PAGE,
    defaultRowsPerPage: '10',
    sortOptions: ['ID: Asc', 'ID: Desc', 'Date Created: Oldest to Newest', 'Date Created: Newest to Oldest'],
    defaultSortOption: 'Date Created: Newest to Oldest',
    emptyState: EMPTY_STATE_TEXT,
    confirmed: '2026-09-05',
  },
} as const;

/**
 * The Reports screens do not follow the grid contract above, and their empty state carries an
 * INSTRUCTION rather than the shared copy - which is what sheet cases 4791 and 4821 assert: the
 * report is empty until it is asked for, and says so.
 *
 * The `/reports` landing page itself is a card chooser with no grid, no search box and no
 * pagination control at all.
 */
export const REPORT_EMPTY_STATES = {
  'Codes Progress Report': {
    route: '/reports/codes-progress',
    beforeGenerating: 'Nothing here yet. Select the above options to generate report',
    confirmed: '2026-09-05',
  },
  /**
   * RE-MEASURED 2026-10-09: the copy changed since 2026-09-05 ("Nothing here yet. Search to
   * generate results") and now matches the Codes Progress instruction, WITH a trailing period.
   */
  'Patient Data Report': {
    route: '/reports/patient-data-report',
    beforeGenerating: 'Nothing here yet. Select the above options to generate report.',
    confirmed: '2026-10-09',
  },
  'Patient Monitoring Report': {
    route: '/reports/patient-monitoring',
    beforeGenerating: 'Nothing here yet. Select the above options to generate report.',
    confirmed: '2026-10-27',
  },
  /**
   * The Clinic Monthly Goal Report shows MUI's own "No columns" overlay before a report is
   * generated - not a `.no-data-text` box at all, so it needs its own reader. Its columns do not
   * exist until Generate Report is pressed.
   */
  'Clinic Monthly Goal Report': {
    route: '/reports/clinic-monthly-goal',
    beforeGenerating: 'No columns',
    confirmed: '2026-09-05',
  },
} as const;

/**
 * The Patient Data Report's own contract, measured live 2026-10-09 (admin, staging). Every
 * Patient Data Report scenario asserts against these literals rather than against what the page
 * happens to render, for the vacuous-pass reason this file's header gives.
 *
 * Load-bearing facts, each measured:
 * - Nothing is fetched until the search box holds text: Filters and Sort By are DISABLED, and the
 *   grid shows the instruction empty state. Typing fires `POST /api/reports/patient-data-report`
 *   with `searchTerm` + `searchAttribute` (`username` | `patientId`) - no autocomplete pick needed.
 * - The search is a server-side CONTAINS match, case-insensitive, trimmed, and collapses inner
 *   runs of spaces ("JANE DOE-NEKP", "  Jane Doe-nekp  ", "Jane  Doe-nekp" and the bare fragment
 *   "nekpkogpndjk" all found the same patient).
 * - A search that matches nothing shows the SHARED empty state ("Nothing here yet."), not the
 *   instruction copy, and no count chip.
 * - The search field, sort order and page size are PERSISTED across navigation (the app's own
 *   stored UI state), so a scenario must pin each one rather than inherit a default.
 * - The count chip reads "<n> Reports" and singularises to "1 Report".
 * - The Expand (detail panel) toggle is rendered on every row and disabled on every row measured
 *   (100 rows) - recorded, not asserted.
 */
export const PATIENT_DATA_REPORT = {
  searchFields: ['Username', 'Patient ID'],
  columns: ['srNo', 'username', 'patientID', 'programs', 'phoneNumber', 'dateOfBirth', 'painProgram', 'clinicName', 'actions'],
  columnHeaders: ['Username', 'Patient ID', 'Programs', 'Phone Number', 'DOB', 'Pain Program', 'Clinic Name', 'Actions'],
  filterTabs: ['Programs', 'Clinic Name'],
  /** The Programs tab, in order. "All Programs" is a caption and "Select All" a convenience box. */
  programOptions: ['RPM', 'CCM', 'PCM', 'BHI', 'RTM', 'Unassigned'],
  /** The Clinic Name tab's "Search Clinics" box, when it matches no clinic (measured 2026-10-21). */
  clinicFilterNoMatch: 'No search results found',
  sortOptions: ['Patient ID: Asc', 'Patient ID: Desc', 'Clinic Name: A-Z', 'Clinic Name: Z-A'],
  rowsPerPage: STANDARD_ROWS_PER_PAGE,
  noResults: EMPTY_STATE_TEXT,
  downloadDialog: {
    title: 'Download Report',
    subtitle: 'Download a report in PDF format.',
    labels: ['Start Date*', 'End Date*', 'Report Category*', 'Form Submission*'],
    formSubmissionOptions: ['Yes', 'No'],
    /** Report Category lists the patient's programs active inside the chosen range (`GET /api/program/programs-by-date-range`). */
    errors: {
      categoryBeforeDates: 'Please fill Start Date and End Date first',
      categoryRequired: 'Report Category is required',
      required: 'This field is required',
      endNotAfterStart: 'End Date must be greater than Start Date',
      startNotBeforeEnd: 'Start Date must be less than End Date',
      endInFuture: 'End Date cannot be in the future',
    },
    pdfTitle: 'NXTSTIM - Patient Clinical Report',
  },
  confirmed: '2026-10-09',
} as const;

/**
 * The Patient Monitoring Report's own contract, measured live 2026-10-27 (admin and nurse,
 * staging, `/reports/patient-monitoring`). Every Patient Monitoring Report scenario asserts against
 * these literals, not against what the page happens to render.
 *
 * Load-bearing facts, each measured:
 * - Rows are CLAIMS, not completions. Generate posts `POST /api/reports/patient-monitoring-report`
 *   ({clinicIds, startDate, endDate, sortBy, sortDirection, pageNumber, pageSize, programIds}, plus
 *   searchTerm/searchAttribute once a search is typed) and each row carries
 *   `extraDetails[].careCodes[].claimDates`. A month-end job writes those claims (requester,
 *   2026-10-27), so a program completed this month is reported only once the month has closed.
 * - The period is a whole UTC month: "June" sends 2026-06-01T00:00:00.000Z..2026-06-30T23:59:59.999Z.
 * - The current month and every later one are still PICKABLE in the calendar; Generate Report stays
 *   disabled for them (requester's ruling 2026-10-27: that is the check).
 * - Generate Report is the only thing that runs the report: changing the month afterwards leaves the
 *   generated rows in place and sends no request.
 * - The default columns carry no patient name - First/Last Name are opt-in "Main Columns".
 * - The count chip reads "<n> Reports"; S.No restarts at 1 on every page.
 */
export const PATIENT_MONITORING_REPORT = {
  route: '/reports/patient-monitoring',
  cardTitle: 'Patient Monitoring Report',
  /** The page's own title (its breadcrumb). Measured "Patients Monitoring Report" - asserted as the card title, a finding. */
  pageTitle: 'Patient Monitoring Report',
  beforeGenerating: 'Nothing here yet. Select the above options to generate report.',
  noResults: EMPTY_STATE_TEXT,
  /** Default grid columns, in order (header captions; S.No and the expand toggle have none). */
  columnHeaders: ['Clinic ID', 'Programs', 'Phone Number', 'Clinic Name', 'Total Days of Data'],
  /** The search box's field selector, in order, with the radio value the request sends as searchAttribute. */
  searchFields: { 'Clinic ID': 'clinicId', 'Phone Number': 'phoneNo', 'Clinic Name': 'clinicName' },
  /** "Main Columns" - all OFF by default. Label -> grid data-field / API property, in menu order. */
  mainColumns: {
    'First Name': 'firstName',
    'Last Name': 'lastName',
    'Organization Name': 'organizationName',
    'Date of Birth': 'dateOfBirth',
    'Device Use Location': 'deviceUseLocation',
    'Primary Diagnosis': 'primaryDiagnosis',
    'Secondary Diagnosis': 'secondaryDiagnosis',
    'Supervising Provider': 'supervisingProvider',
    Status: 'status',
    'Activation Date': 'activationDate',
  },
  /** "Detail Columns" - the expanded panel's optional columns, OFF by default. */
  detailColumns: ['Claim Date'],
  /** The expanded panel's fixed columns. */
  detailColumnHeaders: ['Care Programs', 'Care Codes'],
  filterTabs: ['Programs'],
  programOptions: ['RPM', 'CCM', 'PCM', 'BHI', 'RTM'],
  sortOptions: ['Clinic ID: Asc', 'Clinic ID: Desc'],
  defaultSort: 'Clinic ID: Asc',
  rowsPerPage: STANDARD_ROWS_PER_PAGE,
  /** The export's leading columns; the enabled Main Columns follow, then one claim-date column per code. */
  csvBaseColumns: ['Clinic ID', 'Programs', 'Phone Number', 'Clinic Name', 'Total Days of Data'],
  /** Every per-code claim-date column, in export order (present whatever the data). */
  csvClaimDateColumns: [
    '99453', '99445', '99454', '99470', '99457', '99458(x1)', '99458(x2)', '99490', '99439(x1)', '99439(x2)',
    '99426', '99427(x1)', '99427(x2)', '99484', '98975', '98985', '98977', '98979', '98980', '98981(x1)', '98981(x2)',
  ].map((code) => `${code} Claim Dates`),
  confirmed: '2026-10-27',
} as const;

/**
 * Mass Data Report (`/reports/mass-data-report`), measured live 2026-11-04 by driving the app as
 * Executive_Admin and by reading the build's own MassDataReport chunk (its column, header and CSV
 * definitions are literals there). Every control carries a `mass-data-report-*` testid except Select
 * Clinic, Select Month and Filters. Where the user stories and the portal disagree (the search
 * fields, Track's columns), the PORTAL is the spec - owner's ruling 2026-11-04.
 */
export const MASS_DATA_REPORT = {
  route: '/reports/mass-data-report',
  cardTitle: 'Mass Data Report',
  beforeGenerating: 'Nothing here yet. Select the above options to generate report.',
  noResults: EMPTY_STATE_TEXT,
  /** Grid header captions in order; S.No and the View Report icon column have none. */
  columnHeaders: ['Patient ID', 'Username', 'Phone Number', 'Clinic Name', 'Source'],
  /** What the Source column, the drawer's pills and the Source filter call each source. */
  sources: ['Eco AI', 'Track', 'Web App'],
  /**
   * The search box's field selector, in order; the first is selected on a fresh load. The story's
   * "Username and Clinic ID" was superseded by the build (owner's ruling 2026-11-04: the portal is
   * correct) - there is no Clinic ID field.
   */
  searchFields: ['Clinic Name', 'Username', 'Patient ID', 'Phone Number'],
  filterTabs: ['Clinic Name', 'Source'],
  rowsPerPage: ['10', '20', '50', '100'],
  drawerTitle: 'Patient Details',
  /** The drawer's header detail labels (each rendered "<label> :"). */
  drawerDetailLabels: ['Gender', 'Clinic', 'Onboarding Date', 'Email Address', 'Phone Number'],
  drawerSections: {
    'Web Application': 'mass-data-report-drawer-web-app-accordion',
    EcoAI: 'mass-data-report-drawer-ecoai-accordion',
    Track: 'mass-data-report-drawer-track-accordion',
  },
  drawerSectionEmpty: 'No data available',
  /**
   * The section columns the build renders (headers come from the patient-details API). Track's
   * Pain Intensity / Pain Description / Therapies Used and its five extra columns supersede the
   * story's "Pain Score (0-10)" / "Pain Type" / "Management Methods" (owner's ruling 2026-11-04).
   */
  drawerSectionColumns: {
    'Web Application': ['Program', 'Start Date', 'End Date', 'Primary DX', 'Secondary DX'],
    EcoAI: ['Date/Time', 'Session Duration', 'Cure Intensity', 'Pain Intensity', 'Body Location', 'Profile Type', 'Service'],
    Track: [
      'Date/Time', 'Pain Location', 'Pain Intensity', 'Pain Description', 'Pain Pattern', 'Activity Impact',
      'Mood Impact', 'Sleep Impact', 'Effect On Pain', 'Overall Condition', 'Therapies Used',
    ],
  },
  /** A section's table container is capped at 388px: a 56px header row plus six 56px rows, then it scrolls. */
  drawerSectionMaxRows: 6,
  /** CSV row 1: each source's caption over its first column, the rest blank. */
  csvGroups: { 'Web Application Data': 0, 'EcoAI Data': 10, 'Track Data': 17 },
  /** CSV row 2, as the build writes it. */
  csvColumns: [
    'PT ID', 'Patient Name', 'DOB', 'Program(s)', 'Start Date', 'End Date', 'Clinic', 'Primary DX', 'Secondary DX', 'Gender',
    'Date/Time', 'Session Duration', 'Cure Intensity', 'Pain Intensity (EcoAI)', 'Body Location', 'Profile Type', 'Service',
    'Date/Time', 'Pain Location', 'Pain Intensity', 'Pain Description', 'Pain Pattern', 'Activity Impact', 'Mood Impact',
    'Sleep Impact', 'Effect On Pain', 'Overall Condition', 'Therapies Used',
  ],
  /** "mass-data-report-YYYY-MM-DD.csv", the download DATE (UTC, toISOString), not the report's month. */
  csvFilenamePattern: /^mass-data-report-\d{4}-\d{2}-\d{2}\.csv$/,
  exportFailedToast: "Couldn't download! Some error occurred. Please try again.",
  confirmed: '2026-11-04',
} as const;

/**
 * The Clinic Monthly Goal Report's own contract, measured live 2026-11-04 (Executive_Admin, staging)
 * and read out of the build's ClinicMonthlyGoal chunk. Load-bearing facts:
 * - One row per selected clinic: Clinic ID / Clinic Name / Region/City / Unique Patients, then for
 *   each program a Total followed by its care codes. The column groups and the code list are the
 *   build's own (`columnGroupingModel`); the grid does NOT virtualise (disableVirtualization), so every
 *   column is mounted at once.
 * - For the current month every code's figure equals the clinic's View Metrics "<code> Completed"
 *   (POST /api/reports/clinic-monthly-report vs GET /api/clinic/:id/metrics, equal on all 15 codes),
 *   and a program's Total is the sum of its codes (the server computes it; equal on every row read).
 * - Each program group header carries an unlabelled arrow that hides that program's codes and keeps
 *   its Total (the build's setColumnVisibilityModel), `data-collapsed` flipping "false" -> "true".
 * - The server lists the selected clinics in NO stable order (12 clinics came back unsorted by id or
 *   name), so nothing may assert row order - only membership.
 * - A clinic with no patients is still listed, with Unique Patients 0 and every figure 0.
 * - Before Generate the grid shows MUI's own "No columns" overlay (`.MuiDataGrid-overlay`), not the
 *   shared `.no-data-text` box; a search that matches nothing shows the shared "Nothing here yet.".
 * - The CSV is built in the browser from the same endpoint with pageSize 0: row 1 the period caption,
 *   row 2 the program captions over each Total, row 3 the column captions, then one row per clinic and
 *   a "Generated on: ..." footer.
 */
export const CLINIC_MONTHLY_GOAL_REPORT = {
  route: '/reports/clinic-monthly-goal',
  cardTitle: 'Clinic Monthly Goal Report',
  beforeGenerating: 'No columns',
  noResults: EMPTY_STATE_TEXT,
  monthPopoverHint: 'Based on the month you select, you can generate report.',
  /** The search box's field selector, in order; the first is selected on a fresh load. */
  searchFields: ['Clinic ID', 'Clinic Name'],
  searchAttributes: { 'Clinic ID': 'clinicId', 'Clinic Name': 'clinicName' },
  rowsPerPage: ['10', '20', '50', '100'],
  /** The identity columns, before the program groups, as `data-field` -> caption. */
  identityColumns: { clinicId: 'Clinic ID', clinicName: 'Clinic Name', region: 'Region/City', uniquePatientCount: 'Unique Patients' },
  /** Each program's care-code columns in order; every group also has a "Total" (`total<PROGRAM>`) first. */
  programCodes: {
    RPM: ['99470', '99457', '99458 (1)', '99458 (2)'],
    RTM: ['98979', '98980', '98981 (1)', '98981 (2)'],
    CCM: ['99490', '99439 (1)', '99439 (2)'],
    PCM: ['99426', '99427 (1)', '99427 (2)'],
    BHI: ['99484'],
  },
  /**
   * Add-on codes and the base code each one builds on: an add-on is billed only on top of its base
   * (care-code rules, utils/careCodeRules.data.ts), so a clinic can never complete more add-ons than
   * bases in a month, nor a second add-on instance more often than the first.
   */
  addOnChains: [
    ['99457', '99458 (1)', '99458 (2)'],
    ['98980', '98981 (1)', '98981 (2)'],
    ['99490', '99439 (1)', '99439 (2)'],
    ['99426', '99427 (1)', '99427 (2)'],
  ],
  /** View Metrics names an add-on instance "99458(x1)" where this report says "99458 (1)". */
  viewMetricsKey: (code: string): string => {
    const instance = code.match(/^(\d+)\s*\((\d+)\)$/);
    return instance ? `${instance[1]}(x${instance[2]}) Completed` : `${code} Completed`;
  },
  /** "clinic-monthly-goal-report__01 Oct 2026-31 Oct 2026.csv" - the report month's first and last day. */
  csvFilenamePrefix: 'clinic-monthly-goal-report__',
  csvTitlePrefix: 'Clinic Monthly Goal Report: ',
  csvFooterPattern: /^Generated on: [A-Z][a-z]+day, [A-Z][a-z]{2} \d{2}, \d{4} \d{2}:\d{2}:\d{2} [AP]M$/,
  /** The server's refusal when the report is requested for no clinic (measured 2026-11-04). */
  emptyClinicsRefusal: 'clinicIds should not be empty',
  confirmed: '2026-11-04',
} as const;

export type ClinicMonthlyGoalProgram = keyof typeof CLINIC_MONTHLY_GOAL_REPORT.programCodes;

/**
 * The Code Summary Report has NO grid and no empty state: it is a Select Clinic / Select Month /
 * Download Report form only. A "shows an empty state before generating" scenario cannot be written
 * against it, and one written anyway would pass by finding nothing.
 */
export const REPORTS_WITHOUT_A_GRID = ['Code Summary Report'] as const;

/**
 * The six cards the Reports landing page offers. `ReportsPage`'s own `ReportName` type models all
 * of them since the Mass Data Report was automated (2026-11-04).
 */
export const REPORT_CARDS = [
  'Patient Monitoring Report',
  'Codes Progress Report',
  'Patient Data Report',
  'Clinic Monthly Goal Report',
  'Code Summary Report',
  'Mass Data Report',
] as const;

/**
 * Column `data-field`s per grid, split by whether the column is mounted before the virtualised
 * scroller is pushed fully right. A check that reads a right-hand field without scrolling first
 * reads nothing, silently - see MonitoringPage.readPatientCodeStatusInGrid's two-phase read.
 */
export const GRID_COLUMNS = {
  patients: {
    unscrolled: ['srNo', 'username', 'id', 'clinicId', 'source', 'firstName', 'lastName', 'phoneNumber', 'dateOfBirth', 'associatedClinic', 'action'],
    scrolledRight: ['srNo', 'source', 'firstName', 'lastName', 'phoneNumber', 'dateOfBirth', 'associatedClinic', 'startDate', 'enrolledPrograms', 'pastPrograms', 'action'],
    confirmed: '2026-09-05',
  },
  monitoring: {
    unscrolled: ['srNo', 'username', 'id', 'firstName', 'lastName', 'email', 'phoneNumber', 'dateOfBirth', 'associatedClinic', 'action'],
    scrolledRight: ['srNo', 'careCodes', 'programs', 'codeStatus', 'primaryDiagnosis', 'secondaryDiagnosis', 'currentStatus', 'activationDate', 'action'],
    confirmed: '2026-09-05',
  },
  clinics: {
    unscrolled: ['srNo', 'id', 'name', 'address', 'city', 'state', 'zipCode', 'monitoring', 'contactInfo', 'status', 'action'],
    scrolledRight: [],
    confirmed: '2026-09-05',
  },
  clinicNurses: {
    unscrolled: ['srNo', 'id', 'firstName', 'lastName', 'email', 'phoneNumber', 'associatedClinic', 'created_at', 'action'],
    scrolledRight: [],
    confirmed: '2026-09-05',
  },
  clinicSupervisor: {
    unscrolled: ['srNo', 'id', 'firstName', 'lastName', 'email', 'phoneNumber', 'associatedClinic', 'created_at', 'action'],
    scrolledRight: [],
    confirmed: '2026-09-05',
  },
  clinicPatientTags: {
    unscrolled: ['srNo', 'id', 'tagName', 'description', 'createdAt', 'actions'],
    scrolledRight: [],
    confirmed: '2026-09-05',
  },
  clinicFileVault: {
    unscrolled: ['srNo', '__check__', 'fileName', 'fileType', 'dateUploaded', 'uploadedBy', 'fileSize', 'actions'],
    scrolledRight: [],
    confirmed: '2026-09-05',
  },
  clinicBillingInvoices: {
    unscrolled: ['invoiceAmount', 'createdAt', 'invoiceType', 'monthOfService', 'invoiceStatus', 'outstandingAmount', 'dueDate', 'paymentStatus', 'action'],
    scrolledRight: [],
    confirmed: '2026-09-05',
  },
  clinicBillingPayments: {
    unscrolled: ['amount', 'currency', 'status', 'linkedInvoice', 'description', 'date', 'action'],
    scrolledRight: [],
    confirmed: '2026-09-05',
  },
  patientCommunications: {
    unscrolled: ['srNo', 'formName', 'billableService', 'ticketNumber', 'stringDate', 'time', 'dateUploaded', 'callDurationInSec', 'comments', 'action'],
    scrolledRight: [],
    confirmed: '2026-09-05',
  },
  patientForms: {
    unscrolled: ['srNo', 'formName', 'stringDate', 'stringTime', 'action'],
    scrolledRight: [],
    confirmed: '2026-09-05',
  },
  patientPastPrograms: {
    unscrolled: ['srNo', 'programName', 'primaryDiagnosis', 'secondaryDiagnosis', 'supervisor', 'startDate', 'endDate', 'duration', 'deactivationReason'],
    scrolledRight: [],
    confirmed: '2026-09-05',
  },
  patientFileVault: {
    unscrolled: ['srNo', '__check__', 'fileName', 'fileType', 'dateUploaded', 'uploadedBy', 'comments', 'fileSize', 'action'],
    scrolledRight: [],
    confirmed: '2026-09-05',
  },
  patientPatientTags: {
    unscrolled: ['srNo', 'id', 'tagName', 'description', 'status', 'dateCreated', 'actions'],
    scrolledRight: [],
    confirmed: '2026-09-05',
  },
} as const;

/**
 * The patient detail view's tab strip, measured on a suite-created patient (id 14639).
 *
 * NOTE, and do NOT harden this into an assertion without measuring a second patient: the strip
 * held SEVEN tabs, and "Login History" was not among them - nor were "Overview" and "Sessions
 * History", both of which `MonitoringPage`'s own `MonitoringDetailTab` type names. Whether those
 * are gated on enrolment, on the patient's history, or simply gone is not established, and an
 * absence check written off this single reading could not tell the three apart.
 */
export const PATIENT_DETAIL_TABS_OBSERVED = [
  'Patient Profile',
  'Care Plans',
  'Forms',
  'Communications',
  'Past Programs',
  'File Vault',
  'Patient Tags',
] as const;

/**
 * Per-form inline validation copy, measured 2026-09-05 by emptying every named field, blurring it,
 * and then typing a malformed value (`scripts/recon-form-validation.ts`). Nothing was submitted.
 *
 * THE EMAIL ERROR IS NOT ONE STRING. Three forms say "Please enter a valid email address." and the
 * Add New User wizard says "Enter a valid email". A single hardcoded email-error literal would
 * therefore have failed one of these against a perfectly correct app - which is exactly the class
 * of wrong-expectation failure this whole contract file exists to prevent, so it is recorded per
 * form rather than shared.
 *
 * THE REQUIRED-FIELD COPY DIFFERS IN CASE TOO: Add Patient says "First Name is required" and the
 * Add New User wizard says "First name is required". Sheet case 5228 asks for the format
 * "[field name] is required", which both satisfy; an exact assertion must still use the form's own.
 *
 * `submitDisabledWhileInvalid` says whether the form ALSO gates its action button. Where it is
 * false the button stays live and only the inline text reports the problem, so a scenario asserting
 * a disabled control there would fail against correct behaviour.
 */
export const FORM_VALIDATION = {
  addClinicWizardStep1: {
    submitDisabledWhileInvalid: true,
    actionLabel: 'Next',
    requiredWhenEmpty: {
      'clinicProfile.name': 'Clinic name is required',
      'clinicProfile.contactFullName': 'Full name is required',
      'clinicProfile.contactEmail': 'Email is required',
    },
    malformed: { 'clinicProfile.contactEmail': 'Please enter a valid email address.' },
    confirmed: '2026-09-05',
  },
  editClinicProfile: {
    // Save stays ENABLED with every field empty - this form reports only through inline text.
    submitDisabledWhileInvalid: false,
    actionLabel: 'Save',
    requiredWhenEmpty: {
      name: 'Clinic name is required',
      address: 'Street Address is required',
      city: 'City is required',
      state: 'State is required',
      zipCode: 'Please enter a valid ZIP code. It should be either 5 digits (e.g., 12345) or 9 digits with a hyphen (e.g., 12345-6789)',
      contactFullName: 'Full name is required',
      contactEmail: 'Email is required',
    },
    malformed: { contactEmail: 'Please enter a valid email address.' },
    confirmed: '2026-09-05',
  },
  addNewUserStep2: {
    submitDisabledWhileInvalid: true,
    actionLabel: 'Next',
    requiredWhenEmpty: {
      firstName: 'First name is required',
      lastName: 'Last name is required',
      email: 'Email is required',
    },
    malformed: { email: 'Enter a valid email' },
    phone: {
      /** Emptied and blurred. */
      whenEmpty: 'Phone number is required',
      /**
       * A too-short number showed NO message on this form (typing "123" left the field at
       * "+1 (23)" with nothing rendered), unlike Add Patient which does complain. Recorded as
       * measured-absent rather than assumed, because "no error appeared" and "I was reading the
       * wrong node" look identical, and the same probe DID find Add Patient's message.
       */
      whenTooShort: null,
    },
    confirmed: '2026-09-05',
  },
  addPatient: {
    submitDisabledWhileInvalid: true,
    actionLabel: 'Add Patient',
    requiredWhenEmpty: {
      firstName: 'First Name is required',
      lastName: 'Last Name is required',
      email: 'Email is required',
    },
    malformed: { email: 'Please enter a valid email address.' },
    /** Dropdown fields carry no `name`, so they are keyed by their message rather than a field id. */
    unnamedDropdownErrors: [
      'Select a valid clinic option from the list given',
      'Select a valid gender option',
      'Select a valid time zone option from the list given',
    ],
    phone: {
      whenEmpty: 'Phone number must contain at least 7 digits',
      whenTooShort: 'Phone number must contain at least 7 digits',
    },
    confirmed: '2026-09-05',
  },
} as const;

/**
 * THE PHONE FIELD'S ERROR IS NOT A MuiFormHelperText, and looking for one there reports a
 * perfectly validated field as unvalidated.
 *
 * It is a `react-tel-input`, and its message renders as the component's NEXT SIBLING - so the hook
 * is `.react-tel-input + p`. The general form sweep reads each field's error from inside its own
 * `.MuiFormControl-root` and therefore saw nothing on any form, which is a fact about the sweep and
 * not about the app: a second probe pointed at the sibling found the messages immediately.
 *
 * The field also refuses letters outright (typing "abcdefghij" leaves the previous value in place),
 * so a "letters are rejected" scenario would have to assert the unchanged VALUE, not an error.
 */
export const PHONE_ERROR_HOOK = '.react-tel-input + p';

/**
 * NOT MEASURED, and listed so nobody writes an assertion on the assumption that they were:
 *  - **Create A Role**: its role-name field carries no `name` attribute (it is found by the
 *    placeholder "Add role name"), so the named-field sweep touched nothing and reported no
 *    validation. "Create Role" is disabled while pristine; whether the form renders inline text is
 *    simply unknown.
 *  - **Edit Clinic Profile's phone field**. It could not be emptied at all: click, select-all and
 *    Delete left "+1 (221) 548-4544" in place across three attempts, so nothing about its
 *    validation was observed. The other two forms' phone fields cleared normally under the same
 *    recipe, so this is specific to that form and needs a different clearing technique (repeated
 *    Backspace) before anything can be asserted. Reported as unmeasured, NOT as "no validation".
 *  - **Add Communication**: known from prior live work to render zero inline errors and only
 *    disable its submit, so it is out of P8's scope by the owner's own rule.
 */
export const FORM_VALIDATION_UNMEASURED = ['createRole', 'editClinicProfilePhone', 'addCommunication'] as const;

/**
 * Behaviour facts that decide which assertion is correct, where BOTH readings were plausible and a
 * guess would have produced a check that fails against a correct app. Measured 2026-09-05.
 */
export const GRID_BEHAVIOUR = {
  /**
   * The Patients "Programs" filter with two values ticked is a UNION, not an intersection.
   * Measured on the live totals: 3766 unfiltered, RPM alone 2772, CCM alone 222, RPM+CCM 2888 -
   * above max(2772, 222), and exactly 2772 + 222 minus the 106 patients carrying both.
   * So the assertion is "every row carries RPM OR CCM", never "carries both".
   */
  programsFilterIsUnion: true,
  /** The options the Programs filter tab offers, in order. */
  programsFilterOptions: ['RPM', 'CCM', 'PCM', 'BHI', 'RTM', 'Unassigned'],
  /**
   * ID search is a CONTAINS match, not merely a prefix one. Measured on the Users list against a
   * row with id 14637: the prefix "146" listed it, and so did the interior fragment "463" - so a
   * partial-term scenario may take a fragment from anywhere in the value.
   */
  idSearchMatchesSubstring: true,
  /**
   * The clinic detail listings' search narrows the list WHILE TYPING - no Enter is needed.
   * Measured on the Supervisor listing: 3 rows before, 2 after typing an ID prefix and never
   * pressing Enter.
   */
  detailListingSearchNarrowsWhileTyping: true,
  confirmed: '2026-09-05',
} as const;
