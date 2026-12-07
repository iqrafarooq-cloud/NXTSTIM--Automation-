import type { ProgramName } from '../pages/PatientPage';
import { CARE_CODE_RULES } from './careCodeRules.data';

// Single source of truth for care-code behaviour is ./careCodeRules.data.ts.
// This module is the *only* place that knows how to read/evaluate those rules —
// pages and steps ask it "which code should be completed and how much time do I
// need to inject", so no thresholds/CPT codes are ever hardcoded in the tests.
//
// The data used to be imported from testData/careCodeRules.json. It was moved because
// .gitignore excludes the whole testData/ folder, so that JSON was never committed and a
// fresh clone could not compile this file at all (TS2307 → tsc and bddgen both fail before
// any test runs). Same reasoning, and same shape, as utils/rolePermissionCatalogue.ts.

export type MetricType = 'days' | 'minutes';

// Mirrors statusStates in careCodeRules.json.
export type CareStatus = 'notCompleted' | 'completed' | 'inapplicable';

export interface Threshold {
  min: number;
  minInclusive: boolean;
  max: number | null;
  maxInclusive: boolean;
}

export interface CareCode {
  program: ProgramName;
  code: string;
  // null for single-shot codes; 1, 2, ... for repeated additional blocks that
  // share the same base code (e.g. 99458 x1 / x2 on the same timer).
  instance: number | null;
  description: string;
  metricType: MetricType;
  dedupePerCalendarDay: boolean;
  requiresInteraction: boolean;
  sharedTimerGroup: string | null;
  threshold: Threshold;
  supersedesCode: string | null;
  supersededByCode: string | null;
}

// ---------------------------------------------------------------------------
// Lookups
// ---------------------------------------------------------------------------

/** Every code defined for a program, in declaration order. */
export function getProgramCodes(program: ProgramName): CareCode[] {
  const entry = CARE_CODE_RULES[program];
  if (!entry) {
    throw new Error(
      `No care-code rules defined for program "${program}". Known: ${Object.keys(CARE_CODE_RULES).join(', ')}`
    );
  }
  return entry.codes;
}

/**
 * Only the timer-driven (minutes) codes for a program, sorted by ascending
 * threshold — i.e. the codes that can be completed purely by logging monitoring
 * time (via a communication's duration), lowest requirement first. Days-of-data
 * codes are excluded because they need N distinct calendar days and can't be
 * fast-forwarded through the timer.
 */
export function getTimerCodes(program: ProgramName): CareCode[] {
  return getProgramCodes(program)
    .filter((code) => code.metricType === 'minutes')
    .sort((a, b) => a.threshold.min - b.threshold.min);
}

/**
 * Finds a specific code by CPT code and instance. Instance defaults to null,
 * which matches single-shot codes and the (instance-null) superseding codes —
 * pass an explicit instance number to target a repeated block like 99458 x2.
 */
export function findCareCode(
  program: ProgramName,
  code: string,
  instance: number | null = null
): CareCode | undefined {
  return getProgramCodes(program).find((c) => c.code === code && c.instance === instance);
}

/** Human-readable label for logging/matching, e.g. "99458 x1" or "99484". */
export function formatCodeLabel(code: { code: string; instance: number | null }): string {
  return code.instance ? `${code.code} x${code.instance}` : code.code;
}

/**
 * The label the APP itself prints for a code on the Care Plans tab — confirmed live:
 * repeated blocks read "99458 (Add-on x1)" / "99458 (Add-on x2)", single-shot codes
 * read just "99457". Deliberately separate from formatCodeLabel(), which produces
 * "99458 x1" for logs and would never match the DOM.
 */
export function formatAppCodeLabel(code: { code: string; instance: number | null }): string {
  return code.instance ? `${code.code} (Add-on x${code.instance})` : code.code;
}

/**
 * Inverse of formatAppCodeLabel — turns a label read off the Care Plans tab back into a
 * code + instance. Returns null when the text isn't a code label at all, so a caller can
 * tell "not a code row" from "instance 0".
 */
export function parseAppCodeLabel(label: string): { code: string; instance: number | null } | null {
  const text = (label ?? '').trim();
  const match = text.match(/^(\d{5})(?:\s*\(Add-on\s*x\s*(\d+)\s*\))?$/i);
  if (!match) return null;
  return { code: match[1], instance: match[2] ? Number(match[2]) : null };
}

/**
 * The lowest-threshold minutes code with NO upper bound (threshold.max === null) — the
 * overshoot-safe target for a monitoring scenario.
 *
 * WHY this and not getTimerCodes(program)[0]: the lowest-threshold timer code is, for RPM
 * and RTM, a *bounded* one (99470 valid only for 10 <= t < 20, superseded by 99457 at 20;
 * 98979 likewise). On a shared live staging app any extra accrued minute — a concurrent
 * scenario, a stray communication, or simply time spent on the detail view — pushes the
 * timer past 20 and flips that target to "inapplicable", failing the scenario against a
 * perfectly correct app. An open-ended code cannot be superseded, so overshoot is harmless.
 *
 * Derived from the JSON rather than naming the five CPT codes anywhere, which is the whole
 * point of this module.
 */
export function getOpenEndedTimerCode(program: ProgramName): CareCode {
  const openEnded = getTimerCodes(program).filter((code) => code.threshold.max === null);
  if (openEnded.length === 0) {
    throw new Error(
      `Program "${program}" has no open-ended (threshold.max === null) timer code — every ` +
        `minutes code is bounded, so no overshoot-safe target exists`
    );
  }
  // getTimerCodes already sorts by ascending threshold.min, so the first is the cheapest.
  return openEnded[0];
}

/** Program names whose OWN code set includes at least one days-based code (see the guard below). */
const PROGRAMS_WITH_DAYS_BASED_CODES: ProgramName[] = ['RPM', 'RTM'];

/**
 * The HIGHEST-threshold minutes code for a program — the target that drives every one of its
 * timer codes to Completed simultaneously in one sitting, not just the cheapest one.
 *
 * Only meaningful for PCM/CCM/BHI. Confirmed live: none of their codes supersede each other
 * (unlike RPM/RTM's bounded-then-open-ended pair) and none require an interaction beyond the one
 * that logs the time, so at the top code's own threshold every lower tier's threshold is ALSO met
 * and stays met (no supersession forces an earlier tier back to inapplicable). Measured on a
 * PCM+BHI patient driven to 90 min: 99426, 99427 (Add-on x1) and 99427 (Add-on x2) all read
 * Completed simultaneously, and the monitoring grid's patient-level Code Status chip flips from
 * Pending to Completed once every enrolled program reaches this state.
 *
 * Deliberately refuses RPM/RTM: even driving 99458/98981's top tier leaves 99453/99445/99454 (or
 * 98975/98985/98977) permanently unearned — they need 2 and 16 DISTINCT CALENDAR DAYS of data,
 * which no amount of injected monitoring minutes can satisfy same-day. A caller reaching for
 * "drive this program to full completion" on RPM/RTM has a premise that cannot be satisfied by the
 * app, not a usage mistake to paper over — hence a hard error rather than silently returning a
 * top tier that still leaves the program's Code Status permanently Pending.
 */
export function getHighestTierTimerCode(program: ProgramName): CareCode {
  if (PROGRAMS_WITH_DAYS_BASED_CODES.includes(program)) {
    throw new Error(
      `"${program}" cannot be driven to full completion — it has days-based codes ` +
        `(2/16 distinct calendar days) that no amount of monitoring TIME can satisfy same-day. ` +
        `Use a program without days-based codes (PCM, CCM, BHI) for a "full completion" scenario.`
    );
  }
  const codes = getTimerCodes(program);
  if (codes.length === 0) {
    throw new Error(`Program "${program}" has no timer-based (minutes) codes to drive to completion`);
  }
  // getTimerCodes sorts ascending by threshold.min, so the last is the highest tier.
  return codes[codes.length - 1];
}

// ---------------------------------------------------------------------------
// Evaluation (mirrors evaluationRules in careCodeRules.json)
// ---------------------------------------------------------------------------

/** True when `value` satisfies a threshold's min/max (respecting inclusivity). */
export function isThresholdMet(threshold: Threshold, value: number): boolean {
  const minOk = threshold.minInclusive ? value >= threshold.min : value > threshold.min;
  if (!minOk) return false;
  if (threshold.max === null) return true;
  return threshold.maxInclusive ? value <= threshold.max : value < threshold.max;
}

export interface CodeStatusResult {
  code: string;
  instance: number | null;
  status: CareStatus;
}

export interface EvaluateOptions {
  // Adding a communication IS the live interaction, so by default we assume one
  // has occurred. Set false to model "time logged but no interaction yet".
  interactionOccurred?: boolean;
}

/**
 * Evaluates every timer (minutes) code for a program at a given cumulative
 * minutes value on the shared timer, applying the JSON's rules:
 *  - supersession wins first: if a code is supersededByCode X and X's own time
 *    threshold is met, this code is inapplicable regardless of its own value.
 *  - requiresInteraction gates completion: no interaction => stays notCompleted.
 *  - otherwise: completed iff the code's own threshold is met.
 */
export function evaluateProgramAtMinutes(
  program: ProgramName,
  minutes: number,
  options: EvaluateOptions = {}
): CodeStatusResult[] {
  const interactionOccurred = options.interactionOccurred ?? true;

  return getTimerCodes(program).map((code) => {
    const base = { code: code.code, instance: code.instance };

    if (code.supersededByCode) {
      const superseding = findCareCode(program, code.supersededByCode);
      // Supersession triggers off the superseding code's *time* threshold only
      // (per the JSON descriptions, e.g. "as soon as the timer reaches 20 mins
      // this code becomes inapplicable") — independent of interaction.
      if (superseding && isThresholdMet(superseding.threshold, minutes)) {
        return { ...base, status: 'inapplicable' as CareStatus };
      }
    }

    if (code.requiresInteraction && !interactionOccurred) {
      return { ...base, status: 'notCompleted' as CareStatus };
    }

    const ownMet = isThresholdMet(code.threshold, minutes);
    return { ...base, status: (ownMet ? 'completed' : 'notCompleted') as CareStatus };
  });
}

// ---------------------------------------------------------------------------
// Monitoring plan — what the test actually acts on and verifies
// ---------------------------------------------------------------------------

export interface MonitoringPlanOptions {
  // Target a specific code instead of the program's base (lowest-threshold)
  // timer code — e.g. { code: '99457' } to drive RPM to the 20-min tier.
  code?: string;
  instance?: number | null;
  // Override the minutes injected via the communication duration. Defaults to
  // exactly the target code's minimum threshold.
  minutesToInject?: number;
  interactionOccurred?: boolean;
}

export interface MonitoringPlan {
  program: ProgramName;
  // The code we intend to earn for this program.
  targetCode: CareCode;
  // Minutes to enter into the communication's duration field to earn it.
  minutesToInject: number;
  // Codes expected to read "Completed" in the UI once minutesToInject is logged.
  expectedCompleted: CareCode[];
  // Codes expected to read "Inapplicable" (superseded) at that same point.
  expectedInapplicable: CareCode[];
}

/**
 * Builds the plan for monitoring one program: which code to earn, how many
 * minutes of duration to log to earn it, and the exact set of code statuses
 * that should result — all derived from careCodeRules.json so verification and
 * action can never drift apart.
 *
 * Default target is the program's lowest-threshold timer code (the first
 * billable one), which minimises the monitoring time needed. Override via
 * options to drive a program to a higher tier.
 */
export function getMonitoringPlan(
  program: ProgramName,
  options: MonitoringPlanOptions = {}
): MonitoringPlan {
  const timerCodes = getTimerCodes(program);
  if (timerCodes.length === 0) {
    throw new Error(
      `Program "${program}" has no timer-based (minutes) codes — it can't be completed by logging monitoring time`
    );
  }

  let targetCode: CareCode;
  if (options.code) {
    const found = findCareCode(program, options.code, options.instance ?? null);
    if (!found) {
      throw new Error(
        `Care code "${options.code}" (instance ${options.instance ?? 'null'}) not found for program "${program}"`
      );
    }
    targetCode = found;
  } else {
    targetCode = timerCodes[0];
  }

  const minutesToInject = options.minutesToInject ?? targetCode.threshold.min;
  const interactionOccurred = options.interactionOccurred ?? true;

  const results = evaluateProgramAtMinutes(program, minutesToInject, { interactionOccurred });
  const byStatus = (status: CareStatus) =>
    results
      .filter((r) => r.status === status)
      .map((r) => findCareCode(program, r.code, r.instance))
      .filter((c): c is CareCode => Boolean(c));

  return {
    program,
    targetCode,
    minutesToInject,
    expectedCompleted: byStatus('completed'),
    expectedInapplicable: byStatus('inapplicable'),
  };
}

// ---------------------------------------------------------------------------
// UI helpers
// ---------------------------------------------------------------------------

/**
 * Normalises a status string read from the UI (a chip label, cell text, etc.)
 * into one of our CareStatus values, or 'unknown' if it doesn't match. Order
 * matters: "Not Completed" contains "Completed", so the negative/inapplicable
 * cases are checked first.
 */
export function normalizeCareStatus(text: string): CareStatus | 'unknown' {
  const t = text.trim().toLowerCase();
  if (!t) return 'unknown';
  if (t.includes('inapplicable') || t.includes('not applicable') || t === 'n/a') return 'inapplicable';
  if (t.includes('not completed') || t.includes('incomplete') || t.includes('not earned')) return 'notCompleted';
  if (t.includes('in progress') || t.includes('pending')) return 'notCompleted';
  if (t.includes('complete') || t.includes('earned')) return 'completed';
  return 'unknown';
}

/**
 * Parses the monitoring timer's ELAPSED time into seconds, or returns null when the text
 * is not a timer at all.
 *
 * Confirmed live, the timer has two shapes depending on whether the applicable code has an
 * upper bound: "02 : 29 / 10 : 00 - 19 : 59" (bounded, e.g. 99470's 10–19:59 window) and
 * "20 : 00 / 20 : 00" (open-ended, e.g. 99484). Only the part before "/" is elapsed.
 *
 * WHY it returns null instead of a number, and why the shape is validated: the previous
 * version stripped non-digits and summed whatever was left, so the real page text
 * "Login Date & Time: Jul 29, 2026 - 05:12 PM" — which sits in a sibling element and was
 * measured being picked up when the timer had not painted yet — parsed to 1,752,156,312
 * seconds. Any selector drift onto a clock-like string therefore made
 * waitForTimerToReachMinutes(20) pass INSTANTLY and vacuously. A vacuous pass on the timer
 * is worse than a failure, so unparseable text is now an explicit null the caller must handle.
 */
export function parseTimerToSeconds(display: string): number | null {
  const raw = (display ?? '').trim();
  if (!raw) return null;

  // Only the portion before "/" is the elapsed time; drop the threshold range.
  const elapsed = (raw.includes('/') ? raw.split('/')[0] : raw).trim();

  // Accept exactly "MM : SS" or "HH : MM : SS" (the app pads with spaces around the colons)
  // and nothing else — no stray words, dates or am/pm.
  const match = elapsed.match(/^(\d{1,3})\s*:\s*(\d{1,2})(?:\s*:\s*(\d{1,2}))?$/);
  if (!match) return null;

  const groups = [match[1], match[2], match[3]].filter((g): g is string => g !== undefined).map(Number);
  if (groups.some((n) => Number.isNaN(n))) return null;

  if (groups.length === 3) {
    const [hours, minutes, seconds] = groups;
    if (minutes > 59 || seconds > 59) return null;
    return hours * 3600 + minutes * 60 + seconds;
  }
  const [minutes, seconds] = groups;
  if (seconds > 59) return null;
  return minutes * 60 + seconds;
}
