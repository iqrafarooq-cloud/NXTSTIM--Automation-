import { mergeTests } from '@playwright/test';
import { test as pagesTest } from './PatientFixture';
import { test as roleTest } from './RoleFixture';
import { test as monitoringTest } from './MonitoringFixture';
import { test as clinicTest } from './ClinicFixture';
import { test as userTest } from './UserFixture';
import { test as rbacTest } from './RbacFixture';
import { test as invoiceTest } from './InvoiceFixture';
import { test as mfaTest } from './MfaFixture';
import { test as resetPasswordTest } from './ResetPasswordFixture';
import { test as portalSearchTest } from './PortalSearchFixture';

// Central place to combine every fixture-defining `test` (page objects,
// and any future ones — API context, seeded data, etc.) into a single
// `test` for step files to import. Add new fixture files as extra
// arguments to mergeTests() rather than chaining .extend() by hand.
export const test = mergeTests(
  pagesTest,
  roleTest,
  monitoringTest,
  clinicTest,
  userTest,
  rbacTest,
  invoiceTest,
  mfaTest,
  resetPasswordTest,
  portalSearchTest
);
