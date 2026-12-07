import * as dotenv from 'dotenv';

dotenv.config();

// The suite's shared, long-lived clinic that carries real accumulated data —
// existing Sent invoices, a nonzero Credit Balance, nurses, supervisors,
// monitoring metrics — that a freshly created clinic would not have (see
// CLAUDE.md's Invoice module section for why several Billing scenarios
// specifically depend on that pre-existing state, not just "any" clinic).
// Configurable via REFERENCE_CLINIC_NAME so a different environment/tenant
// can point this at their own equivalent clinic instead of this repo's own
// "Bytecorp Clinic" default.
export const REFERENCE_CLINIC_NAME = process.env.REFERENCE_CLINIC_NAME || 'Bytecorp Clinic';

// The Supervising Provider offered by the Add Program wizard is scoped to the selected clinic,
// so it moves together with REFERENCE_CLINIC_NAME rather than being independent of it — pointing
// at a different reference clinic means this needs to name a provider that actually exists on
// THAT clinic. Configurable via REFERENCE_SUPERVISOR_NAME for exactly that reason (confirmed live:
// this repo's own "Bytecorp Clinic" offers a "QA Automation" provider that a different clinic did
// not). createUniquePatient.ts's createUniqueProgram() reads this as its providerName default.
export const REFERENCE_SUPERVISOR_NAME = process.env.REFERENCE_SUPERVISOR_NAME || 'QA Automation';

// Feature files say "the reference clinic" instead of naming a literal
// clinic, so the .feature text itself never needs to change per environment
// — step definitions resolve the phrase to the configured name via
// resolveClinicName() below. Any other literal clinic name passed through is
// returned unchanged, so a scenario naming a specific, non-reference clinic
// still works as written.
export const REFERENCE_CLINIC_PHRASE = 'the reference clinic';

// A SECOND, genuinely different clinic, for the scenarios that need two.
//
// This exists because a feature file cannot tell that two names are the same
// clinic. `TimeTracking.feature`'s "several clinics at once" scenario asked for
// "the reference clinic" and the literal "Bytecorp Clinic" — which is exactly
// what REFERENCE_CLINIC_NAME is set to, so both resolved to one clinic. Select
// Clinic is a multi-select, so the second pick DESELECTED the first, nothing was
// selected, and "Generate Report" stayed disabled until the step timed out on the
// button (measured 2026-09-29). Naming the second clinic through its own phrase
// makes the collision impossible to reintroduce by editing .env.
//
// Default confirmed live 2026-09-29 from this suite's own Users grid, where
// "Staging-Nurse-Clinic" is the Associated Clinic of several seeded users. In
// tenants whose primary reference clinic is different, prefer "Bytecorp Clinic"
// as the second clinic; deployments can override either choice explicitly.
const DEFAULT_SECOND_CLINIC_NAME = REFERENCE_CLINIC_NAME.trim().toLowerCase() === 'bytecorp clinic'
  ? 'Staging-Nurse-Clinic'
  : 'Bytecorp Clinic';

export const REFERENCE_SECOND_CLINIC_NAME = process.env.REFERENCE_SECOND_CLINIC_NAME || DEFAULT_SECOND_CLINIC_NAME;

export const REFERENCE_SECOND_CLINIC_PHRASE = 'the second reference clinic';

// The Patient Monitoring Report reads CLAIMS, which only a month-end job writes, so its populated
// scenarios need a clinic that already holds claims - the reference clinic holds none (measured
// 2026-10-27 across every month). Requester's choice 2026-10-27: "healthcare" (6 claimed patients
// in June 2026, several on more than one program). The second clinic exists for the multi-clinic
// and sort checks: "QAclinic" holds 1 claimed patient that same month, with a higher Clinic ID.
export const MONITORING_REPORT_CLINIC_NAME = process.env.MONITORING_REPORT_CLINIC_NAME || 'healthcare';
export const MONITORING_REPORT_CLINIC_PHRASE = 'the monitoring report clinic';
export const MONITORING_REPORT_SECOND_CLINIC_NAME = process.env.MONITORING_REPORT_SECOND_CLINIC_NAME || 'QAclinic';
export const MONITORING_REPORT_SECOND_CLINIC_PHRASE = 'the second monitoring report clinic';

export function resolveClinicName(name: string): string {
  if (name === REFERENCE_CLINIC_PHRASE) return REFERENCE_CLINIC_NAME;
  if (name === REFERENCE_SECOND_CLINIC_PHRASE) return REFERENCE_SECOND_CLINIC_NAME;
  if (name === MONITORING_REPORT_CLINIC_PHRASE) return MONITORING_REPORT_CLINIC_NAME;
  if (name === MONITORING_REPORT_SECOND_CLINIC_PHRASE) return MONITORING_REPORT_SECOND_CLINIC_NAME;
  return name;
}
