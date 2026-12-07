import { randomUUID } from 'node:crypto';
import * as dotenv from 'dotenv';

dotenv.config();

export interface ClinicProfile {
  name: string;
  contactFullName: string;
  contactEmail: string;
  phone: string;
  /**
   * The Clinic Profile step's repeatable "Secondary Email" fields — the only
   * mechanism in the Add Clinic wizard matching "CC recipients for a clinic"
   * (the UI never uses the word "CC"; the form field is literally named
   * `secondaryEmails`). Omitted by default so every existing caller is
   * unaffected; pass one or more addresses to exercise the CC feature.
   */
  secondaryEmails?: string[];
}

export interface ClinicBilling {
  billingEmail?: string;
  sameAsClinicProfile?: boolean;
  street?: string;
  city?: string;
  state?: string;
  zipCode?: string;
  taxStatus?: string;
  taxId?: string;
  subscriptionPlan?: string;
}

export interface ClinicShipping {
  shippingEmail?: string;
  sameAsBillingDetails?: boolean;
  street?: string;
  city?: string;
  state?: string;
  zipCode?: string;
}

export interface ClinicData {
  name: string;
  profile: ClinicProfile;
  billing: ClinicBilling;
  shipping: ClinicShipping;
}

export type ClinicOverrides = {
  name?: string;
  profile?: Partial<ClinicProfile>;
  billing?: Partial<ClinicBilling>;
  shipping?: Partial<ClinicShipping>;
};

// Maps each hex nibble (0-9, a-f) to its own letter (mirrors the same trick in
// utils/createUniquePatient.ts) so a UUID can be turned into a letters-only
// string without losing uniqueness. The Clinic Name field rejects digits
// ("Only letters, hyphens, apostrophes, or spaces allowed"), but email/other
// fields don't need this and keep the original UUID.
const HEX_NIBBLE_TO_LETTER = 'abcdefghijklmnop';

function toLetters(uuid: string): string {
  return uuid
    .replace(/-/g, '')
    .split('')
    .map((hexChar) => HEX_NIBBLE_TO_LETTER[parseInt(hexChar, 16)])
    .join('');
}

/**
 * Builds a full 3-step Add Clinic wizard payload (Clinic Profile / Billing
 * Details / Shipping Details) with a UUID baked into the name and emails, so
 * repeat test runs never collide with a clinic created by an earlier run.
 */
/**
 * A "+"-aliased address on the configured mailbox, mirroring
 * createUniqueUser.ts's mailboxAliasEmail() rather than pinning this repo's own
 * domain - a different tenant's mailbox is not @bytecorp.io, and a clinic
 * created with an address that does not exist there is a portability trap even
 * though the clinic wizard never needs the mail to be readable. The FALLBACK
 * used to pin that domain anyway, contradicting this very comment; it is
 * `example.com` (RFC 2606) as of 2026-09-02, so an unconfigured run cannot post
 * test clinics at a real mailbox belonging to somebody else.
 *
 * `tag` keeps the two addresses on one clinic distinct (contact vs billing).
 * The existing local part is stripped of any "+tag" it already carries, so a
 * MAILBOX_EMAIL of "base+admin@..." does not become "base+admin+billing+uuid@...".
 */
export function mailboxAliasEmail(tag: string, unique: string): string {
  const base = process.env.MAILBOX_EMAIL || process.env.ADMIN_EMAIL || '';
  const [local, domain] = base.split('@');
  if (!local || !domain) return `${tag}+${unique}@example.com`;
  return `${local.split('+')[0]}+${tag}.${unique}@${domain}`;
}

export function createUniqueClinic(overrides: ClinicOverrides = {}): ClinicData {
  const unique = randomUUID();
  const name = overrides.name ?? `QA Clinic ${toLetters(unique).slice(0, 10)}`;

  return {
    name,
    profile: {
      name,
      contactFullName: 'QA Automation',
      contactEmail: mailboxAliasEmail('qa.clinic', unique),
      phone: '3105648721',
      ...overrides.profile,
    },
    billing: {
      billingEmail: mailboxAliasEmail('billing', unique),
      street: '123 QA Street',
      city: 'San Diego',
      state: 'CA',
      zipCode: '92130',
      taxStatus: 'Taxable',
      subscriptionPlan: 'Free',
      ...overrides.billing,
    },
    shipping: {
      sameAsBillingDetails: true,
      ...overrides.shipping,
    },
  };
}
