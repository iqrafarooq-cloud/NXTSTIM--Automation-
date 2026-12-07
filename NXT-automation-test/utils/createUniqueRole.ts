import { randomUUID } from 'node:crypto';

export interface RoleDetails {
  name: string;
  description: string;
}

export type RoleOverrides = Partial<RoleDetails>;

// Same hex-nibble-to-letter trick the other createUnique* factories use — kept
// as a local copy rather than a shared helper, matching this repo's preference
// for small self-contained files over a grab-bag utils module.
const HEX_NIBBLE_TO_LETTER = 'abcdefghijklmnop';

function toLetters(uuid: string): string {
  return uuid
    .replace(/-/g, '')
    .split('')
    .map((hexChar) => HEX_NIBBLE_TO_LETTER[parseInt(hexChar, 16)])
    .join('');
}

/**
 * Builds a Create A Role payload with a UUID baked into the name, so repeat
 * runs never collide with a role an earlier run left behind — which matters
 * more here than elsewhere, since the app rejects a duplicate role name.
 *
 * The name is letters-only: the other name fields in this app reject digits,
 * and a role name that survives the "special characters preserved" scenario
 * shouldn't depend on which characters this build happens to allow.
 */
export function createUniqueRole(overrides: RoleOverrides = {}, namePrefix = 'QA Role'): RoleDetails {
  const unique = randomUUID();

  return {
    // `namePrefix` keeps a human-readable role name ("Billing Officer Custom")
    // while the suffix still makes every run's role distinct.
    name: `${namePrefix} ${toLetters(unique).slice(0, 10)}`,
    description: `Automated role description ${unique}`,
    ...overrides,
  };
}
