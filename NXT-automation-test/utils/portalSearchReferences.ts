/**
 * The existing records each PortalSearch surface is searched on. Search scenarios create nothing;
 * they need a record that already HAS data in the searched tab or report, so each one names a record
 * measured to hold some (2026-11-05), overridable per environment from .env (see .env.example).
 *
 * Why these and not REFERENCE_CLINIC_NAME: that one differs per machine ("Nurse-Clinic" in one .env),
 * and several tabs searched here are empty on it. The defaults below reuse the knobs the report
 * feature files already define wherever one fits, so an environment configured for those reports
 * needs nothing new.
 */
import { massDataClinic, massDataReferencePatient } from './massDataReport';
import { MONITORING_REPORT_CLINIC_NAME } from './referenceClinic';
import { resolveReportMonth, parseReportMonth, ReportMonth } from './patientMonitoringReport';
import { resolveClinicMonthlyGoalClinics, resolveClinicMonthlyGoalMonth } from './clinicMonthlyGoalReport';

/** Clinic whose Supervisor, Nurses, Patient Tags and Payments tabs are searched (3 / 2 / 4 / 1252 rows measured). */
export function portalSearchClinic(): string {
  return process.env.PORTAL_SEARCH_CLINIC || massDataClinic();
}

/** Clinic whose File Vault is searched - the default clinic's vault is EMPTY (measured), this one holds 6 files. */
export function portalSearchFileVaultClinic(): string {
  return process.env.PORTAL_SEARCH_FILE_VAULT_CLINIC || 'Test Customer - CCQA';
}

/** Patient whose detail tabs are searched (Forms 2117, Communications 139, Past Programs 1, Files 5, Tags 4 measured). */
export function portalSearchPatient(): string {
  return process.env.PORTAL_SEARCH_PATIENT || massDataReferencePatient();
}

/**
 * User whose Communication tab is searched. The admin's OWN Communication tab answers 403 (measured:
 * `GET /api/users/10434/communications` -> Forbidden), so this is the Nurse, who logs them (503 measured).
 */
export function portalSearchCommunicationUserEmail(): string {
  const email = process.env.PORTAL_SEARCH_COMMUNICATION_USER_EMAIL || process.env.NURSE_EMAIL;
  if (!email) throw new Error('Set NURSE_EMAIL (or PORTAL_SEARCH_COMMUNICATION_USER_EMAIL) - the User > Communication search needs a user who logs communications');
  return email;
}

/** User whose Login History is searched: the admin running the suite, who always has some. */
export function portalSearchLoginHistoryUserEmail(): string {
  const email = process.env.PORTAL_SEARCH_LOGIN_HISTORY_USER_EMAIL || process.env.ADMIN_EMAIL;
  if (!email) throw new Error('Set ADMIN_EMAIL (or PORTAL_SEARCH_LOGIN_HISTORY_USER_EMAIL) for the User > Login History search');
  return email;
}

/** Clinic the Codes Progress and Time Tracking reports are generated for (10 / 4 rows measured). */
export function portalSearchReportClinic(): string {
  return process.env.PORTAL_SEARCH_REPORT_CLINIC || 'Nurse-Clinic';
}

/**
 * Month the Codes Progress report is generated for, as a month NAME of the current year - the
 * report's month picker offers only the current year's months (ReportsPage.selectMonth()).
 */
export function portalSearchCodesProgressMonthName(): string {
  return process.env.PORTAL_SEARCH_CODES_PROGRESS_MONTH || 'October';
}

export function portalSearchMonitoringReport(): { clinic: string; month: ReportMonth } {
  return { clinic: MONITORING_REPORT_CLINIC_NAME, month: resolveReportMonth('the monitoring report month') };
}

export function portalSearchClinicMonthlyGoalReport(): { clinics: string[]; month: ReportMonth } {
  return {
    clinics: resolveClinicMonthlyGoalClinics('the clinic monthly goal clinic, the second clinic monthly goal clinic'),
    month: resolveClinicMonthlyGoalMonth('the clinic monthly goal month'),
  };
}

/**
 * Mass Data Report clinic + month. NOT the mass data feature's own month: in that month its clinic
 * holds one patient with NO phone number (measured), so Phone Number could not be searched; in
 * October 2026 it holds 3810 patients with phones.
 */
export function portalSearchMassDataReport(): { clinic: string; month: ReportMonth } {
  return { clinic: massDataClinic(), month: parseReportMonth(process.env.PORTAL_SEARCH_MASS_DATA_MONTH || '2026-10') };
}
