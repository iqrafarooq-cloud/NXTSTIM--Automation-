/**
 * Care-code behaviour for every program: thresholds, supersession chains, and whether a
 * live interaction is required.
 *
 * COMMITTED AS CODE, not read from testData/, on purpose — exactly the same reason
 * utils/rolePermissionCatalogue.ts is. `.gitignore` lists both `testData/` and
 * `test-data/`, so EVERYTHING under testData/ is untracked (`git ls-files testData/`
 * returns nothing). This data is load-bearing for utils/careCodeRules.ts, which IS
 * tracked, so while it lived in testData/careCodeRules.json a fresh clone could not even
 * compile: the import failed with TS2307 and `tsc --noEmit` plus `bddgen` both died
 * before any test ran. CLAUDE.md's known-quirks list predicts this file by name.
 *
 * Generated from the original testData/careCodeRules.json and verified to produce byte-identical
 * evaluation results for every program at every threshold. That JSON is kept as the historical
 * source but is no longer read by anything.
 *
 * Status states:
 *   - notCompleted: Threshold not yet met; code has not been earned for the billing period.
 *   - completed: Threshold met (and, for codes where requiresInteraction is true, a live interaction occurred once the threshold was crossed); code is earned.
 *   - inapplicable: Code has been superseded by a higher-tier code in the same chain (see supersededByCode) and no longer applies, even if it was previously completed or in progress.
 *
 * Metric types:
 *   - days: Count of distinct calendar days on which at least one touchpoint/reading was recorded. Multiple touchpoints logged on the same day still count as a single day (dedupePerCalendarDay).
 *   - minutes: Cumulative monitoring/interaction time tracked on a shared timer (sharedTimerGroup) for the program. Codes in the same sharedTimerGroup accumulate against the same running total.
 *
 * Evaluation rules (implemented by evaluateProgramAtMinutes in ./careCodeRules):
 *   - Evaluate a code's own threshold against the patient's current metric value (days count or cumulative minutes) for that program.
 *   - value >= threshold.min (and, if threshold.max is set, value < threshold.max when maxInclusive is false, or value <= threshold.max when maxInclusive is true) => status = completed.
 *   - If requiresInteraction is true, status can only be completed once an interaction has occurred at/after the threshold was crossed; otherwise status stays notCompleted even if the time value qualifies.
 *   - If a code has supersededByCode set, and the referenced code's own threshold has been met, this code's status is forced to inapplicable regardless of this code's own value.
 *   - Codes with the same base code and different instance numbers (e.g. 99458 instance 1 and 2) represent repeated additional blocks on the same sharedTimerGroup; evaluate each instance's threshold independently against the same cumulative value.
 */
import type { CareCode } from './careCodeRules';

export interface CareCodeProgramRules {
  name: string;
  codes: CareCode[];
}

/** Keyed by ProgramName. Not typed as Record<ProgramName,...> so a program can be added here first. */
export const CARE_CODE_RULES: Record<string, CareCodeProgramRules> = {
  RPM: {
    name: "Remote Patient Monitoring",
    codes: [
      {
        program: "RPM",
        code: "99453",
        instance: null,
        description: "min 2 days of data",
        metricType: "days",
        dedupePerCalendarDay: true,
        requiresInteraction: false,
        sharedTimerGroup: null,
        threshold: { min: 2, minInclusive: true, max: null, maxInclusive: false },
        supersedesCode: null,
        supersededByCode: null,
      },
      {
        program: "RPM",
        code: "99445",
        instance: null,
        description: "2 - 15 days of data",
        metricType: "days",
        dedupePerCalendarDay: true,
        requiresInteraction: false,
        sharedTimerGroup: null,
        threshold: { min: 2, minInclusive: true, max: 15, maxInclusive: true },
        supersedesCode: null,
        supersededByCode: "99454",
      },
      {
        program: "RPM",
        code: "99454",
        instance: null,
        description: "as days of data reaches 16 days of data this code gets completed and 99445 becomes inapplicable",
        metricType: "days",
        dedupePerCalendarDay: true,
        requiresInteraction: false,
        sharedTimerGroup: null,
        threshold: { min: 16, minInclusive: true, max: null, maxInclusive: false },
        supersedesCode: "99445",
        supersededByCode: null,
      },
      {
        program: "RPM",
        code: "99470",
        instance: null,
        description: "10-19:59 mins of monitoring (once the timer reaches 10 mins and there is an interaction it gets completed; as soon as the timer reaches 20 mins this code becomes inapplicable)",
        metricType: "minutes",
        dedupePerCalendarDay: false,
        requiresInteraction: true,
        sharedTimerGroup: "RPM_treatment_management",
        threshold: { min: 10, minInclusive: true, max: 20, maxInclusive: false },
        supersedesCode: null,
        supersededByCode: "99457",
      },
      {
        program: "RPM",
        code: "99457",
        instance: null,
        description: "as 99470 becomes inapplicable this code becomes applicable and completed, as it uses the same timer and interaction",
        metricType: "minutes",
        dedupePerCalendarDay: false,
        requiresInteraction: true,
        sharedTimerGroup: "RPM_treatment_management",
        threshold: { min: 20, minInclusive: true, max: null, maxInclusive: false },
        supersedesCode: "99470",
        supersededByCode: null,
      },
      {
        program: "RPM",
        code: "99458",
        instance: 1,
        description: "Monitoring 20 mins (first additional 20-minute block beyond 99457)",
        metricType: "minutes",
        dedupePerCalendarDay: false,
        requiresInteraction: true,
        sharedTimerGroup: "RPM_treatment_management",
        threshold: { min: 40, minInclusive: true, max: null, maxInclusive: false },
        supersedesCode: null,
        supersededByCode: null,
      },
      {
        program: "RPM",
        code: "99458",
        instance: 2,
        description: "Monitoring 20 mins (second additional 20-minute block beyond 99457)",
        metricType: "minutes",
        dedupePerCalendarDay: false,
        requiresInteraction: true,
        sharedTimerGroup: "RPM_treatment_management",
        threshold: { min: 60, minInclusive: true, max: null, maxInclusive: false },
        supersedesCode: null,
        supersededByCode: null,
      },
    ],
  },
  RTM: {
    name: "Remote Therapeutic Monitoring",
    codes: [
      {
        program: "RTM",
        code: "98975",
        instance: null,
        description: "min 2 days of data",
        metricType: "days",
        dedupePerCalendarDay: true,
        requiresInteraction: false,
        sharedTimerGroup: null,
        threshold: { min: 2, minInclusive: true, max: null, maxInclusive: false },
        supersedesCode: null,
        supersededByCode: null,
      },
      {
        program: "RTM",
        code: "98985",
        instance: null,
        description: "2 - 15 days of data",
        metricType: "days",
        dedupePerCalendarDay: true,
        requiresInteraction: false,
        sharedTimerGroup: null,
        threshold: { min: 2, minInclusive: true, max: 15, maxInclusive: true },
        supersedesCode: null,
        supersededByCode: "98977",
      },
      {
        program: "RTM",
        code: "98977",
        instance: null,
        description: "as days of data reaches 16 days of data this code gets completed and 98985 becomes inapplicable",
        metricType: "days",
        dedupePerCalendarDay: true,
        requiresInteraction: false,
        sharedTimerGroup: null,
        threshold: { min: 16, minInclusive: true, max: null, maxInclusive: false },
        supersedesCode: "98985",
        supersededByCode: null,
      },
      {
        program: "RTM",
        code: "98979",
        instance: null,
        description: "10-19:59 mins of monitoring (once the timer reaches 10 mins and there is an interaction it gets completed; as soon as the timer reaches 20 mins this code becomes inapplicable)",
        metricType: "minutes",
        dedupePerCalendarDay: false,
        requiresInteraction: true,
        sharedTimerGroup: "RTM_treatment_management",
        threshold: { min: 10, minInclusive: true, max: 20, maxInclusive: false },
        supersedesCode: null,
        supersededByCode: "98980",
      },
      {
        program: "RTM",
        code: "98980",
        instance: null,
        description: "as 98979 becomes inapplicable this code becomes applicable and completed, as it uses the same timer and interaction",
        metricType: "minutes",
        dedupePerCalendarDay: false,
        requiresInteraction: true,
        sharedTimerGroup: "RTM_treatment_management",
        threshold: { min: 20, minInclusive: true, max: null, maxInclusive: false },
        supersedesCode: "98979",
        supersededByCode: null,
      },
      {
        program: "RTM",
        code: "98981",
        instance: 1,
        description: "Monitoring 20 mins (first additional 20-minute block beyond 98980)",
        metricType: "minutes",
        dedupePerCalendarDay: false,
        requiresInteraction: true,
        sharedTimerGroup: "RTM_treatment_management",
        threshold: { min: 40, minInclusive: true, max: null, maxInclusive: false },
        supersedesCode: null,
        supersededByCode: null,
      },
      {
        program: "RTM",
        code: "98981",
        instance: 2,
        description: "Monitoring 20 mins (second additional 20-minute block beyond 98980)",
        metricType: "minutes",
        dedupePerCalendarDay: false,
        requiresInteraction: true,
        sharedTimerGroup: "RTM_treatment_management",
        threshold: { min: 60, minInclusive: true, max: null, maxInclusive: false },
        supersedesCode: null,
        supersededByCode: null,
      },
    ],
  },
  PCM: {
    name: "Principal Care Management",
    codes: [
      {
        program: "PCM",
        code: "99426",
        instance: null,
        description: "Clear cut 30 mins monitoring",
        metricType: "minutes",
        dedupePerCalendarDay: false,
        requiresInteraction: false,
        sharedTimerGroup: "PCM_monitoring",
        threshold: { min: 30, minInclusive: true, max: null, maxInclusive: false },
        supersedesCode: null,
        supersededByCode: null,
      },
      {
        program: "PCM",
        code: "99427",
        instance: 1,
        description: "Clear cut 30 mins monitoring (first additional 30-minute block beyond 99426)",
        metricType: "minutes",
        dedupePerCalendarDay: false,
        requiresInteraction: false,
        sharedTimerGroup: "PCM_monitoring",
        threshold: { min: 60, minInclusive: true, max: null, maxInclusive: false },
        supersedesCode: null,
        supersededByCode: null,
      },
      {
        program: "PCM",
        code: "99427",
        instance: 2,
        description: "Clear cut 30 mins monitoring (second additional 30-minute block beyond 99426)",
        metricType: "minutes",
        dedupePerCalendarDay: false,
        requiresInteraction: false,
        sharedTimerGroup: "PCM_monitoring",
        threshold: { min: 90, minInclusive: true, max: null, maxInclusive: false },
        supersedesCode: null,
        supersededByCode: null,
      },
    ],
  },
  CCM: {
    name: "Chronic Care Management",
    codes: [
      {
        program: "CCM",
        code: "99490",
        instance: null,
        description: "Clear cut 20 mins monitoring",
        metricType: "minutes",
        dedupePerCalendarDay: false,
        requiresInteraction: false,
        sharedTimerGroup: "CCM_monitoring",
        threshold: { min: 20, minInclusive: true, max: null, maxInclusive: false },
        supersedesCode: null,
        supersededByCode: null,
      },
      {
        program: "CCM",
        code: "99439",
        instance: 1,
        description: "Clear cut 20 mins monitoring (first additional 20-minute block beyond 99490)",
        metricType: "minutes",
        dedupePerCalendarDay: false,
        requiresInteraction: false,
        sharedTimerGroup: "CCM_monitoring",
        threshold: { min: 40, minInclusive: true, max: null, maxInclusive: false },
        supersedesCode: null,
        supersededByCode: null,
      },
      {
        program: "CCM",
        code: "99439",
        instance: 2,
        description: "Clear cut 20 mins monitoring (second additional 20-minute block beyond 99490)",
        metricType: "minutes",
        dedupePerCalendarDay: false,
        requiresInteraction: false,
        sharedTimerGroup: "CCM_monitoring",
        threshold: { min: 60, minInclusive: true, max: null, maxInclusive: false },
        supersedesCode: null,
        supersededByCode: null,
      },
    ],
  },
  BHI: {
    name: "Behavioral Health Integration",
    codes: [
      {
        program: "BHI",
        code: "99484",
        instance: null,
        description: "Clear cut 20 mins monitoring",
        metricType: "minutes",
        dedupePerCalendarDay: false,
        requiresInteraction: false,
        sharedTimerGroup: "BHI_monitoring",
        threshold: { min: 20, minInclusive: true, max: null, maxInclusive: false },
        supersedesCode: null,
        supersededByCode: null,
      },
    ],
  },
};
