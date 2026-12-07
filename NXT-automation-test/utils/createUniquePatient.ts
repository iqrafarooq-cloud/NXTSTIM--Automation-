import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { PatientData, ProgramData, ProgramName } from '../pages/PatientPage';
import { REFERENCE_CLINIC_NAME, REFERENCE_SUPERVISOR_NAME } from './referenceClinic';

// __dirname always resolves to this file's own directory, regardless of the
// process's current working directory — so this works whether it's invoked
// from the repo root, a step file, or anywhere else.
const OUTPUT_PATH = path.join(__dirname, '..', 'testData', 'patientData.json');

// The form's startDate must always be in the future, so default to 7 days
// out rather than today.
function futureDateString(daysAhead = 7): string {
  const date = new Date();
  date.setDate(date.getDate() + daysAhead);
  return date.toISOString().slice(0, 10);
}

// A fixed DOB meant every patient this suite created shared the exact same
// birth date, which made the Monitoring grid's "sort by DOB" check trivially
// satisfied (every row equal) rather than real evidence of correct ordering
// — see MONITORING_SORT_OPTIONS in utils/monitoringTableParser.ts. Random,
// within a realistic adult range so the date picker's year view has real
// values to page through.
function randomDobString(): string {
  const year = 1950 + Math.floor(Math.random() * 56); // 1950-2005 inclusive
  const month = 1 + Math.floor(Math.random() * 12);
  const daysInMonth = new Date(year, month, 0).getDate();
  const day = 1 + Math.floor(Math.random() * daysInMonth);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${year}-${pad(month)}-${pad(day)}`;
}

// Always the same clinic — never overridable, so it's excluded from the
// overrides type below rather than just relying on assignment order. Exported
// so other steps (e.g. filtering the patient table) can filter by the same
// clinic every test patient actually belongs to, instead of repeating the
// literal. Sourced from utils/referenceClinic.ts, which reads
// REFERENCE_CLINIC_NAME so a different environment/tenant isn't stuck with
// this repo's own "Bytecorp Clinic".
export const CLINIC_NAME = REFERENCE_CLINIC_NAME;

// Maps each hex nibble (0-9, a-f — 16 possible values) to its own letter, so
// a UUID can be turned into a letters-only string without losing any of its
// uniqueness. The app's Last Name field rejects digits ("Only letters,
// hyphens, apostrophes, periods or spaces allowed"), but email/other fields
// don't need this and keep the original UUID.
const HEX_NIBBLE_TO_LETTER = 'abcdefghijklmnop';

function toLetters(uuid: string): string {
  return uuid
    .replace(/-/g, '')
    .split('')
    .map((hexChar) => HEX_NIBBLE_TO_LETTER[parseInt(hexChar, 16)])
    .join('');
}

export type PatientOverrides = Partial<Omit<PatientData, 'clinicName' | 'activeProgram' | 'inactiveProgram'>>;
export type ProgramOverrides = Partial<Omit<ProgramData, 'patientName'>>;

// The dialog's "Choose Program" field only ever offers these five values —
// restricting ProgramName to this union catches a typo'd program name at
// compile time instead of failing at the dropdown click.
const PROGRAM_NAMES: ProgramName[] = ['RPM', 'RTM', 'CCM', 'PCM', 'BHI'];

/**
 * Builds program data tied to a specific patient (by name) so the
 * association between the two survives the round trip through the JSON
 * fixture — a later step can look up "this patient's program" without
 * threading extra state through the test.
 */
export function createUniqueProgram(patientName: string, overrides: ProgramOverrides = {}): ProgramData {
  const unique = randomUUID();

  return {
    patientName,
    programName: PROGRAM_NAMES[0],
    // Sourced from utils/referenceClinic.ts, which reads REFERENCE_SUPERVISOR_NAME — this
    // provider must exist on whichever clinic REFERENCE_CLINIC_NAME points at (see that file's
    // own note on why the two move together).
    providerName: REFERENCE_SUPERVISOR_NAME,
    primaryDiagnosis: `Test Primary Diagnosis ${unique.slice(0, 8)}`,
    secondaryDiagnosis: `Test Secondary Diagnosis ${unique.slice(0, 8)}`,
    ...overrides,
  };
}

/**
 * Builds a patient with a UUID baked into the name/email so repeat test runs
 * never collide with a patient created by an earlier run.
 */
export function createUniquePatient(overrides: PatientOverrides = {}): PatientData {
  const unique = randomUUID();
  const firstName = 'Jane';
  const lastname = `Doe-${toLetters(unique)}`;

  return {
    clinicName: CLINIC_NAME,
    insurance: 'Test Insurance',
    firstName,
    lastname,
    email: `jane.doe.${unique}@example.com`,
    phone: '5551234567',
    dob: randomDobString(),
    gender: 'Female',
    heightFeet: '5',
    heightInches: '6',
    weight: '140',
    startDate: futureDateString(),
    language: 'English',
    timeZone: 'America/New_York',
    activeProgram: [createUniqueProgram(`${firstName} ${lastname}`)],
    inactiveProgram: [],
    ...overrides,
  };
}

/** Persists an existing patient object to testData/patientData.json. */
export function writePatientData(patient: PatientData): void {
  fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true });
  fs.writeFileSync(OUTPUT_PATH, JSON.stringify(patient, null, 2), 'utf-8');
}

/** Creates a unique patient and persists it to testData/patientData.json. */
export function saveUniquePatient(overrides: PatientOverrides = {}): PatientData {
  const patient = createUniquePatient(overrides);
  writePatientData(patient);
  return patient;
}

/** Reads back whatever patient was last saved by saveUniquePatient(). */
export function readSavedPatient(): PatientData {
  const raw = fs.readFileSync(OUTPUT_PATH, 'utf-8');
  return JSON.parse(raw) as PatientData;
}
