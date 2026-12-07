import * as fs from 'node:fs';
import * as path from 'node:path';
import * as dotenv from 'dotenv';

dotenv.config();

/** A calendar month; `month` is 1-12. */
export interface ReportMonth {
  year: number;
  month: number;
}

// Months the Patient Monitoring Report scenarios read, measured live 2026-10-27 with
// POST /api/reports/patient-monitoring-report over all 872 clinics. Configurable because they are
// staging data, not app behaviour - point them elsewhere in another environment.
//   - MONITORING_REPORT_MONTH: "healthcare" holds 6 claimed patients and "QAclinic" 1 (June 2026).
//   - MONITORING_REPORT_EMPTY_MONTH: NO clinic holds a claim (March 2026) - and the reference
//     clinic did not exist yet, so its report for that month stays empty for good. Chosen over
//     the requester's suggested September because the reference clinic DID complete programs in
//     September: the day the month-end job is run for it, a September empty-state check turns red
//     for the right reason in the wrong scenario.
//   - MONITORING_REPORT_PAGING_MONTH: 12 claimed patients across all clinics (February 2026) -
//     the only month holding more than one page of 10.
const DEFAULT_MONTH = '2026-06';
const DEFAULT_EMPTY_MONTH = '2026-03';
const DEFAULT_PAGING_MONTH = '2026-02';

export function parseReportMonth(value: string): ReportMonth {
  const match = value.trim().match(/^(\d{4})-(\d{2})$/);
  if (!match || Number(match[2]) < 1 || Number(match[2]) > 12) {
    throw new Error(`"${value}" is not a month in the YYYY-MM form the Patient Monitoring Report settings use`);
  }
  return { year: Number(match[1]), month: Number(match[2]) };
}

export function formatReportMonth(month: ReportMonth): string {
  return `${month.year}-${String(month.month).padStart(2, '0')}`;
}

/** "June 2026" - how logs and failure messages name a month. */
export function describeReportMonth(month: ReportMonth): string {
  return `${new Date(Date.UTC(month.year, month.month - 1, 1)).toLocaleString('en-US', { month: 'long', timeZone: 'UTC' })} ${month.year}`;
}

function addMonths(month: ReportMonth, delta: number): ReportMonth {
  const date = new Date(Date.UTC(month.year, month.month - 1 + delta, 1));
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1 };
}

/**
 * The month "now" falls in. UTC, because the report's own month is a UTC month (June sends
 * 2026-06-01T00:00:00.000Z..2026-06-30T23:59:59.999Z), so that is the calendar a month-end belongs to.
 */
export function currentReportMonth(): ReportMonth {
  const now = new Date();
  return { year: now.getUTCFullYear(), month: now.getUTCMonth() + 1 };
}

/**
 * Resolves a month phrase a feature file uses. Gherkin cannot read an env var, and relative months
 * must not be hardcoded, so the feature names the role a month plays and this picks it.
 */
export function resolveReportMonth(phrase: string): ReportMonth {
  const current = currentReportMonth();
  switch (phrase.trim()) {
    case 'the monitoring report month':
      return parseReportMonth(process.env.MONITORING_REPORT_MONTH || DEFAULT_MONTH);
    case 'the empty monitoring report month':
      return parseReportMonth(process.env.MONITORING_REPORT_EMPTY_MONTH || DEFAULT_EMPTY_MONTH);
    case 'the paging monitoring report month':
      return parseReportMonth(process.env.MONITORING_REPORT_PAGING_MONTH || DEFAULT_PAGING_MONTH);
    case 'the current month':
      return current;
    case 'last month':
      return addMonths(current, -1);
    case 'next month':
      return addMonths(current, 1);
    case 'the same month next year':
      return addMonths(current, 12);
    default:
      return parseReportMonth(phrase);
  }
}

// ---------------------------------------------------------------------------
// Month-end ledger
// ---------------------------------------------------------------------------
//
// A completed program reaches the Patient Monitoring Report only once the month-end job has
// claimed it (requester, 2026-10-27: "it's a month-end job, check last month after month-end"). So
// the end-to-end check is split across months: the scenario that completes a program records it
// here, and a later run - in a following month - checks that last month's records were reported.
//
// One JSON object per line, appended: workers run in parallel, and an append of one short line is
// a single write, where read-modify-write of a JSON array would let two workers drop each other's
// record. It lives in testData/ (gitignored) because it is runtime state of THIS machine's runs,
// so a fresh clone starts with none and the month-end check says so instead of failing.

const LEDGER_FILE = path.join('testData', 'patientMonitoringLedger.jsonl');

export interface CompletedProgramRecord {
  /** The UTC month the program was completed in - the month whose report must list it. */
  month: string;
  recordedAt: string;
  clinicName: string;
  firstName: string;
  lastName: string;
  /** Program -> the care codes the nurse completed for it (code numbers, e.g. "99484"). */
  programs: { program: string; codes: string[] }[];
}

export function recordCompletedPrograms(record: Omit<CompletedProgramRecord, 'month' | 'recordedAt'>): CompletedProgramRecord {
  const full: CompletedProgramRecord = {
    month: formatReportMonth(currentReportMonth()),
    recordedAt: new Date().toISOString(),
    ...record,
  };
  fs.mkdirSync(path.dirname(LEDGER_FILE), { recursive: true });
  fs.appendFileSync(LEDGER_FILE, `${JSON.stringify(full)}\n`);
  return full;
}

/** Every record of programs completed in `month`. An unreadable line is reported, not skipped. */
export function readCompletedPrograms(month: ReportMonth): CompletedProgramRecord[] {
  if (!fs.existsSync(LEDGER_FILE)) return [];
  const wanted = formatReportMonth(month);
  return fs
    .readFileSync(LEDGER_FILE, 'utf8')
    .split('\n')
    .filter((line) => line.trim())
    .map((line, index) => {
      try {
        return JSON.parse(line) as CompletedProgramRecord;
      } catch {
        throw new Error(`${LEDGER_FILE} line ${index + 1} is not valid JSON: ${line.slice(0, 120)}`);
      }
    })
    .filter((record) => record.month === wanted);
}
