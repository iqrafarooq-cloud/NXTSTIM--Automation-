import * as dotenv from 'dotenv';
import { parseReportMonth, ReportMonth, resolveReportMonth } from './patientMonitoringReport';
import { resolveClinicName } from './referenceClinic';

dotenv.config();

// =============================================================================
// Clinic Monthly Goal Report test data - which clinics and months the scenarios read.
// =============================================================================
//
// The report counts care codes COMPLETED in a month per clinic. Measured 2026-11-04 with
// POST /api/reports/clinic-monthly-report:
//   - CLINIC_MONTHLY_GOAL_CLINIC ("Nurse-Clinic", id 13086) holds completed codes in every program in
//     CLINIC_MONTHLY_GOAL_MONTH (Oct 2026: RPM 1932, RTM 20, CCM 69, PCM 39, BHI 320) - the
//     business-rule checks (Total = sum, add-on <= base) need non-zero figures, or they pass on zeros.
//   - CLINIC_MONTHLY_GOAL_SECOND_CLINIC ("healthcare", id 10024, 18 patients, no October activity) is a
//     second, SMALL clinic for the multi-clinic, search and CSV checks. Small on purpose: the first choice,
//     "Bytecorp Clinic" (4256 patients), kept a two-clinic October request unanswered past 240s with four
//     workers running, failing 8 scenarios on the API's speed; "healthcare" answers in ~3s.
// Neither is REFERENCE_CLINIC_NAME: that one differs per machine, and the end-to-end scenarios that
// CREATE patients use it ("the reference clinic") because that is where createUniquePatient() puts them.
//
// PERFORMANCE, measured the same day: an uncached request for Nurse-Clinic took 22-95s, and up to 150s
// with several in flight; a repeat of the same request answered in under a second. The page object's
// waits are sized for the slow case (see ReportsPage.CMG_REPORT_TIMEOUT_MS).

const DEFAULT_CLINIC = 'Nurse-Clinic';
const DEFAULT_SECOND_CLINIC = 'healthcare';
const DEFAULT_MONTH = '2026-10';

/** One row of POST /api/reports/clinic-monthly-report, as the server sends it. */
export interface ClinicMonthlyGoalApiRow {
  clinicId: number;
  clinicName: string;
  region: string | null;
  uniquePatientCount: number;
  programs: Record<string, Record<string, number>>;
}

/**
 * Resolves a clinic phrase: "the clinic monthly goal clinic", "the second clinic monthly goal clinic",
 * "the reference clinic", or a literal clinic name.
 */
export function resolveClinicMonthlyGoalClinic(phrase: string): string {
  switch (phrase.trim()) {
    case 'the clinic monthly goal clinic':
      return process.env.CLINIC_MONTHLY_GOAL_CLINIC || DEFAULT_CLINIC;
    case 'the second clinic monthly goal clinic':
      return process.env.CLINIC_MONTHLY_GOAL_SECOND_CLINIC || DEFAULT_SECOND_CLINIC;
    default:
      return resolveClinicName(phrase.trim());
  }
}

/** "a, b" -> each resolved. */
export function resolveClinicMonthlyGoalClinics(csv: string): string[] {
  return csv.split(',').map((c) => resolveClinicMonthlyGoalClinic(c)).filter(Boolean);
}

/** "the clinic monthly goal month", or any phrase resolveReportMonth() knows ("the current month", "next month", "YYYY-MM"). */
export function resolveClinicMonthlyGoalMonth(phrase: string): ReportMonth {
  if (phrase.trim() === 'the clinic monthly goal month') {
    return parseReportMonth(process.env.CLINIC_MONTHLY_GOAL_MONTH || DEFAULT_MONTH);
  }
  return resolveReportMonth(phrase);
}

/** The UTC range the month picker sends: "2026-10-01T00:00:00.000Z" .. "2026-10-31T23:59:59.999Z" (measured). */
export function clinicMonthlyGoalMonthRange(month: ReportMonth): { startDate: string; endDate: string } {
  const lastDay = new Date(Date.UTC(month.year, month.month, 0)).getUTCDate();
  const ym = `${month.year}-${String(month.month).padStart(2, '0')}`;
  return { startDate: `${ym}-01T00:00:00.000Z`, endDate: `${ym}-${String(lastDay).padStart(2, '0')}T23:59:59.999Z` };
}

const shortMonth = (month: ReportMonth): string =>
  new Date(Date.UTC(month.year, month.month - 1, 1)).toLocaleString('en-US', { month: 'short', timeZone: 'UTC' });

const lastDayOf = (month: ReportMonth): number => new Date(Date.UTC(month.year, month.month, 0)).getUTCDate();

/** The month trigger's label once a month is applied: "01 Oct - 31 Oct" (measured). */
export function clinicMonthlyGoalMonthLabel(month: ReportMonth): string {
  return `01 ${shortMonth(month)} - ${lastDayOf(month)} ${shortMonth(month)}`;
}

/**
 * What the export should be named: the report month's first and last day. The build formats its UTC
 * month bounds in the BROWSER's time zone (dayjs, no UTC mode), which east of UTC turns the last day
 * into the next month's first - that is the defect GAPS-ClinicMonthlyGoalReport.md records; this is
 * the name the month itself calls for.
 */
export function expectedClinicMonthlyGoalCsvFilename(month: ReportMonth): string {
  const day = (d: number) => String(d).padStart(2, '0');
  return `clinic-monthly-goal-report__01 ${shortMonth(month)} ${month.year}-${day(lastDayOf(month))} ${shortMonth(month)} ${month.year}.csv`;
}

/** The CSV's first line: "Clinic Monthly Goal Report: Oct 01, 2026 - Oct 31, 2026". */
export function expectedClinicMonthlyGoalCsvTitle(month: ReportMonth): string {
  const day = (d: number) => String(d).padStart(2, '0');
  return `Clinic Monthly Goal Report: ${shortMonth(month)} 01, ${month.year} - ${shortMonth(month)} ${day(lastDayOf(month))}, ${month.year}`;
}
