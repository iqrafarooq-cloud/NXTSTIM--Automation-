import * as dotenv from 'dotenv';
import type { APIRequestContext } from '@playwright/test';
import { parseReportMonth, ReportMonth } from './patientMonitoringReport';
import { resolveClinicName } from './referenceClinic';

dotenv.config();

// =============================================================================
// Mass Data Report test data - which months, clinics and patients the scenarios read.
// =============================================================================
//
// The report's EcoAI and Track data come from the device and the Track app, neither of which the web
// UI can create, so every data check reads staging data that already exists. Measured 2026-11-04 with
// POST /api/reports/mass-data-report over all 873 clinics:
//   - MASS_DATA_REPORT_MONTH (Nov 2025): MASS_DATA_REPORT_CLINIC ("Bytecorp Clinic") lists one patient, "Seed RTM History"
//     (an RTM program, 47 EcoAI sessions and 20 Track entries) - the CSV and drawer reference case.
//   - MASS_DATA_REPORT_MULTI_CLINIC_MONTH (Jan 2026): that clinic plus
//     MASS_DATA_REPORT_SECOND_CLINIC ("healthcare") list 13 patients - two pages of 10, two clinics,
//     three with Eco AI data and one with Track.
//   - MASS_DATA_REPORT_EMPTY_MONTH (Jun 2020): that clinic lists nobody (its oldest program
//     starts in 2021), so its report stays empty for good.
// Patients for the program-specific CSV rules (RTM, RPM, PCM/CCM/BHI) are DISCOVERED at run time over
// MASS_DATA_REPORT_DISCOVERY_MONTHS rather than pinned: they belong to other teams' clinics and can
// change, while "a patient on RPM with EcoAI data in one of these months" is the fact the rule needs.

const DEFAULT_MONTH = '2025-11';
const DEFAULT_MULTI_CLINIC_MONTH = '2026-01';
const DEFAULT_EMPTY_MONTH = '2020-06';
const DEFAULT_CLINIC = 'Bytecorp Clinic';
const DEFAULT_SECOND_CLINIC = 'healthcare';
const DEFAULT_DISCOVERY_MONTHS = '2025-11,2026-01,2026-03,2026-06';

// The SPA sends this on every request; without it the API answers 401 "API key is required"
// (see CLAUDE.md, Auth). Same default as auth/tokenRefresh.ts and utils/mfaPoolAccounts.ts.
const API_KEY = process.env.NXT_API_KEY || 'api_sk_Lc92xYfNpRAwZmKvQXvT8rMdUNbE3qv7';

export function resolveMassDataMonth(phrase: string): ReportMonth {
  switch (phrase.trim()) {
    case 'the mass data month':
      return parseReportMonth(process.env.MASS_DATA_REPORT_MONTH || DEFAULT_MONTH);
    case 'the multi clinic mass data month':
      return parseReportMonth(process.env.MASS_DATA_REPORT_MULTI_CLINIC_MONTH || DEFAULT_MULTI_CLINIC_MONTH);
    case 'the empty mass data month':
      return parseReportMonth(process.env.MASS_DATA_REPORT_EMPTY_MONTH || DEFAULT_EMPTY_MONTH);
    default:
      throw new Error(
        `Unknown Mass Data Report month "${phrase}" - use "the mass data month", "the multi clinic mass data month" or "the empty mass data month"`
      );
  }
}

/**
 * The clinic holding the reference patient. NOT REFERENCE_CLINIC_NAME: that one differs per machine
 * (measured 2026-11-04: "Nurse-Clinic" in one .env, where the reference patient does not exist, so
 * every data scenario generated an empty report), so this report names its own, as the Patient
 * Monitoring Report does with MONITORING_REPORT_CLINIC_NAME.
 */
export function massDataClinic(): string {
  return process.env.MASS_DATA_REPORT_CLINIC || DEFAULT_CLINIC;
}

/** "the mass data clinic" / "the mass data second clinic" -> their env vars; anything else goes through resolveClinicName(). */
export function resolveMassDataClinic(phrase: string): string {
  switch (phrase.trim()) {
    case 'the mass data clinic':
      return massDataClinic();
    case 'the mass data second clinic':
      return process.env.MASS_DATA_REPORT_SECOND_CLINIC || DEFAULT_SECOND_CLINIC;
    default:
      return resolveClinicName(phrase.trim());
  }
}

/** The reference patient's username in "the mass data month" (env-overridable with the month). */
export function massDataReferencePatient(): string {
  return process.env.MASS_DATA_REPORT_PATIENT || 'Seed RTM History';
}

/**
 * The reference patient's Patient ID - PID 496794 on staging (requester's choice, 2026-11-04). The
 * CSV scenarios narrow the report to it by a Patient ID search before exporting, so the file holds
 * exactly this patient, and it is the "RTM with EcoAI and Track data" patient (no discovery needed).
 */
export function massDataReferencePatientId(): string {
  return process.env.MASS_DATA_REPORT_PATIENT_ID || '496794';
}

/** The pinned reference patient as a pick, for the RTM rule. */
export function referenceMassDataPick(): MassDataPatientPick {
  return {
    month: resolveMassDataMonth('the mass data month'),
    clinicName: massDataClinic(),
    patientId: massDataReferencePatientId(),
    username: massDataReferencePatient(),
    program: 'RTM',
  };
}

function discoveryMonths(): ReportMonth[] {
  return (process.env.MASS_DATA_REPORT_DISCOVERY_MONTHS || DEFAULT_DISCOVERY_MONTHS)
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean)
    .map(parseReportMonth);
}

/** The month as the report's request sends it: a UTC month, first millisecond to last. */
export function massDataMonthRange(month: ReportMonth): { startDate: string; endDate: string } {
  const lastDay = new Date(Date.UTC(month.year, month.month, 0)).getUTCDate();
  const ym = `${month.year}-${String(month.month).padStart(2, '0')}`;
  return { startDate: `${ym}-01T00:00:00.000Z`, endDate: `${ym}-${String(lastDay).padStart(2, '0')}T23:59:59.999Z` };
}

// =============================================================================
// CSV structure
// =============================================================================

/** One CSV line keyed by the build's column order, the two Date/Time columns told apart. */
export interface MassDataCsvRow {
  web: Record<string, string>;
  eco: Record<string, string>;
  track: Record<string, string>;
}

const WEB_COLUMNS = 10;
const ECO_COLUMNS = 7;

/** Splits a CSV line into its three sources by position (row 1 of the file says where each starts). */
export function splitMassDataCsvLine(header: string[], line: string[]): MassDataCsvRow {
  const pick = (from: number, to: number) =>
    Object.fromEntries(header.slice(from, to).map((name, i) => [name.trim(), (line[from + i] ?? '').trim()]));
  return {
    web: pick(0, WEB_COLUMNS),
    eco: pick(WEB_COLUMNS, WEB_COLUMNS + ECO_COLUMNS),
    track: pick(WEB_COLUMNS + ECO_COLUMNS, header.length),
  };
}

/** A blank cell or "-" carries no data point. */
export function hasData(fields: Record<string, string>): boolean {
  return Object.values(fields).some((v) => v !== '' && v !== '-');
}

/** A program instance: the same program twice (a re-enrolment) differs by its dates. */
export function programKey(web: Record<string, string>): string {
  return [web['PT ID'], web['Program(s)'], web['Start Date'], web['End Date']].join(' | ');
}

/** Identity of a data point: every field of its source, in order. */
export function dataPointKey(fields: Record<string, string>): string {
  return JSON.stringify(Object.values(fields));
}

export type MassDataProgramKind = 'RTM' | 'RPM' | 'Other';

export function programKind(program: string): MassDataProgramKind {
  if (program === 'RTM') return 'RTM';
  if (program === 'RPM') return 'RPM';
  return 'Other';
}

export interface MassDataProgramGroup {
  key: string;
  program: string;
  rows: MassDataCsvRow[];
  ecoCount: number;
  trackCount: number;
}

export function groupMassDataCsvRows(rows: MassDataCsvRow[]): MassDataProgramGroup[] {
  const groups = new Map<string, MassDataProgramGroup>();
  for (const row of rows) {
    const key = programKey(row.web);
    const group = groups.get(key) ?? { key, program: row.web['Program(s)'], rows: [], ecoCount: 0, trackCount: 0 };
    group.rows.push(row);
    if (hasData(row.eco)) group.ecoCount++;
    if (hasData(row.track)) group.trackCount++;
    groups.set(key, group);
  }
  return [...groups.values()];
}

/**
 * The export user story's row-grouping rule for one program instance, or null when it holds:
 *   - RTM: one row per data point of the longer source, EcoAI and Track packed side by side (so no
 *     row is empty on both, and the Web data repeats on each row).
 *   - RPM: one row per EcoAI data point (one row when there are none), and no Track data.
 *   - PCM / CCM / BHI: exactly one row, with no EcoAI or Track data.
 */
export function checkProgramGroupingRule(group: MassDataProgramGroup): string | null {
  const kind = programKind(group.program);
  const rows = group.rows.length;
  const webVaries = new Set(group.rows.map((r) => JSON.stringify(r.web))).size > 1;
  if (webVaries) return `${group.key}: the Web Application Data differs between its own rows`;
  if (kind === 'RTM') {
    const expected = Math.max(group.ecoCount, group.trackCount, 1);
    const blank = group.rows.filter((r) => !hasData(r.eco) && !hasData(r.track)).length;
    if (rows !== expected) return `${group.key}: ${rows} row(s) for ${group.ecoCount} EcoAI and ${group.trackCount} Track data point(s) - an RTM program needs max(EcoAI, Track) = ${expected}`;
    if (expected > 1 && blank > 0) return `${group.key}: ${blank} row(s) carry neither an EcoAI nor a Track data point`;
    return null;
  }
  if (kind === 'RPM') {
    const expected = Math.max(group.ecoCount, 1);
    if (group.trackCount > 0) return `${group.key}: an RPM program's rows carry ${group.trackCount} Track data point(s); RPM repeats for EcoAI data points only`;
    if (rows !== expected) return `${group.key}: ${rows} row(s) for ${group.ecoCount} EcoAI data point(s) - an RPM program needs one row per EcoAI data point`;
    return null;
  }
  if (rows !== 1) return `${group.key}: ${rows} rows - a ${group.program} program appears once per patient`;
  if (group.ecoCount > 0 || group.trackCount > 0) return `${group.key}: a ${group.program} program carries device data (${group.ecoCount} EcoAI, ${group.trackCount} Track)`;
  return null;
}

// =============================================================================
// Discovering a patient for a program rule
// =============================================================================

export interface MassDataPatientPick {
  month: ReportMonth;
  clinicName: string;
  patientId: string;
  username: string;
  program: string;
}

export type MassDataPatientProfile = 'RTM with EcoAI and Track data' | 'RPM with EcoAI data' | 'PCM, CCM or BHI';

interface MassDataApiRow {
  id: number;
  username: string;
  clinic: { id: number; name: string };
  sources: string[];
}

function matchesProfile(group: MassDataProgramGroup, profile: MassDataPatientProfile): boolean {
  if (profile === 'RTM with EcoAI and Track data') return group.program === 'RTM' && group.ecoCount > 0 && group.trackCount > 0;
  if (profile === 'RPM with EcoAI data') return group.program === 'RPM' && group.ecoCount > 0;
  return ['PCM', 'CCM', 'BHI'].includes(group.program);
}

/**
 * Finds a patient whose export holds a program of `profile`, over the discovery months, asking the
 * same API the page uses with the browser context's own session. Patients of the mass data clinic are
 * tried first. Read-only: two POSTs per candidate, nothing is written.
 */
export async function discoverMassDataPatient(
  request: APIRequestContext,
  apiBase: string,
  profile: MassDataPatientProfile
): Promise<MassDataPatientPick> {
  const headers = { 'x-api-key': API_KEY };
  const clinicsResponse = await request.get(`${apiBase}/api/clinic/list?pageSize=0&page=1&sortBy=created_at&sortDirection=desc&isActive=true`, { headers, timeout: 120000 });
  if (!clinicsResponse.ok()) throw new Error(`[Env] GET /api/clinic/list answered HTTP ${clinicsResponse.status()} - cannot discover a Mass Data Report patient`);
  const clinicIds = ((await clinicsResponse.json()).data as { id: number }[]).map((c) => c.id);
  const tried: string[] = [];
  for (const month of discoveryMonths()) {
    const range = massDataMonthRange(month);
    const listed = await request.post(`${apiBase}/api/reports/mass-data-report`, {
      headers,
      timeout: 120000,
      data: { ...range, clinicIds, sortBy: 'id', sortDirection: 'asc', page: 1, pageSize: 100, sources: [] },
    });
    if (!listed.ok()) throw new Error(`POST /api/reports/mass-data-report answered HTTP ${listed.status()} while discovering a patient`);
    const rows = ((await listed.json()).data ?? []) as MassDataApiRow[];
    const wantsDevice = profile !== 'PCM, CCM or BHI';
    const candidates = rows
      .filter((r) => !wantsDevice || r.sources.includes('Eco AI'))
      .filter((r) => profile !== 'RTM with EcoAI and Track data' || r.sources.includes('Track'))
      .sort((a, b) => Number(b.clinic.name === massDataClinic()) - Number(a.clinic.name === massDataClinic()))
      .slice(0, 12);
    for (const candidate of candidates) {
      const exported = await request.post(`${apiBase}/api/reports/mass-data-report/export`, {
        headers,
        timeout: 120000,
        data: { ...range, clinicIds: [candidate.clinic.id], searchTerm: String(candidate.id), searchAttribute: 'patientId', timezone: 'UTC' },
      });
      if (!exported.ok()) continue;
      const lines = (((await exported.json()).data ?? []) as Record<string, string>[]).filter((l) => String(l['PT ID']) === String(candidate.id));
      const asRows: MassDataCsvRow[] = lines.map((l) => ({
        web: { 'PT ID': String(l['PT ID']), 'Program(s)': l['Program(s)'] ?? '', 'Start Date': l['Start Date'] ?? '', 'End Date': l['End Date'] ?? '' },
        eco: { a: l['EcoAI Date/Time'] ?? '' },
        track: { a: l['Track Date/Time'] ?? '' },
      }));
      const group = groupMassDataCsvRows(asRows).find((g) => matchesProfile(g, profile));
      tried.push(`${candidate.username} (${candidate.id})`);
      if (group) {
        console.log(`[MassData] "${profile}": patient ${candidate.id} "${candidate.username}" of ${candidate.clinic.name}, ${month.year}-${month.month} (${group.program})`);
        return { month, clinicName: candidate.clinic.name, patientId: String(candidate.id), username: candidate.username, program: group.program };
      }
    }
  }
  throw new Error(
    `No patient with a "${profile}" program was found in the Mass Data Report over ${discoveryMonths().map((m) => `${m.year}-${m.month}`).join(', ')} ` +
      `(tried ${tried.length}: ${tried.slice(0, 10).join(', ')}). This is staging data, not app behaviour - point MASS_DATA_REPORT_DISCOVERY_MONTHS at months that hold one.`
  );
}
