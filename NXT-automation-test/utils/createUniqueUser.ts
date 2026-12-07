import { randomUUID } from 'node:crypto';
import * as dotenv from 'dotenv';

dotenv.config();

export interface UserData {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  gender: string;
  language: string;
}

export type UserOverrides = Partial<UserData>;

// Maps each hex nibble (0-9, a-f) to its own letter (same trick as
// utils/createUniquePatient.ts and utils/createUniqueClinic.ts) so a UUID can
// be turned into a letters-only string without losing uniqueness. The Add New
// User wizard's name fields reject digits; the email keeps the raw UUID.
const HEX_NIBBLE_TO_LETTER = 'abcdefghijklmnop';

function toLetters(uuid: string): string {
  return uuid
    .replace(/-/g, '')
    .split('')
    .map((hexChar) => HEX_NIBBLE_TO_LETTER[parseInt(hexChar, 16)])
    .join('');
}

/**
 * A "+"-alias of the shared QA mailbox, so a created user's set-password /
 * reactivation mail lands in an inbox the suite can actually read (the same
 * plus-aliasing utils/MFA_util.ts relies on for the three login roles). Any
 * existing "+tag" on the base address is stripped first, otherwise a mailbox
 * already configured as "base+admin@…" would produce "base+admin+uuid@…".
 * Falls back to an `example.com` address when no mailbox is configured — user
 * creation itself never needs the mail to be readable. `example.com`, NOT this
 * repo's own domain, which is what this fell back to until 2026-09-02: a
 * fallback naming a real, deliverable mailbox is one somebody else's run would
 * quietly post test users to, and `example.com` is reserved by RFC 2606 for
 * exactly this (the patient factory and unregisteredEmailAddress() already use
 * it). MAILBOX_EMAIL is a required env var now, so this should be unreachable —
 * kept portable rather than deleted because "unreachable" is a claim about
 * today's env check, not a property of this function.
 */
function mailboxAliasEmail(unique: string): string {
  const base = process.env.MAILBOX_EMAIL || process.env.ADMIN_EMAIL || '';
  const [local, domain] = base.split('@');
  if (!local || !domain) return `qa.user+${unique}@example.com`;
  return `${local.split('+')[0]}+${unique}@${domain}`;
}

/**
 * Builds an Add New User "Basic Details" payload with a UUID baked into the
 * last name and email, so repeat runs never collide with a user an earlier run
 * left behind — and, because the wizard rejects a duplicate email outright,
 * so a re-run can't fail on "User with this email already exists or deleted".
 */
export function createUniqueUser(overrides: UserOverrides = {}): UserData {
  const unique = randomUUID();

  return {
    firstName: 'QA',
    lastName: `User-${toLetters(unique).slice(0, 12)}`,
    email: mailboxAliasEmail(unique),
    phone: '3105648721',
    // Gender/Language are MUI Autocompletes; these are the labels the live
    // build offers (Language is matched on its leading word — see
    // UsersPage.pickAutocomplete).
    gender: 'Male',
    language: 'English (United States)',
    ...overrides,
  };
}
