import { createHmac } from 'crypto';

/**
 * RFC 6238 TOTP generation, plus the parsing needed to lift a secret out of the
 * app's "Authenticator App" setup modal.
 *
 * Why this exists at all: the Authenticator App MFA flow cannot be automated by
 * reading a mailbox the way the email MFA flow can (utils/MFA_util.ts) — the
 * code is derived locally from a shared secret the app shows exactly once, on
 * the QR/manual-entry screen. So the suite plays the part of the authenticator
 * app: capture the secret while it is on screen, then generate the same codes
 * the user's phone would.
 *
 * Deliberately dependency-free (node:crypto only) rather than pulling in an
 * `otplib`-style package: the algorithm is ~20 lines, and a new runtime
 * dependency in a suite that already ships its own IMAP/CSV/PDF readers buys
 * nothing.
 */

/** The app's authenticator step, in seconds. RFC 6238's default, and what every mainstream authenticator app uses. */
export const TOTP_STEP_SECONDS = 30;

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/**
 * Strips a displayed secret down to raw base32.
 *
 * The manual-entry string is rendered for humans, so it arrives with spaces
 * every four characters and sometimes with `-`/`:` separators; base32 has no
 * such characters, so removing everything outside the alphabet is safe and
 * loses nothing.
 */
export function normaliseSecret(value: string | null | undefined): string {
  return String(value || '')
    .replace(/\s+/g, '')
    .replace(/[-:]/g, '')
    .replace(/[^A-Za-z2-7]/g, '')
    .toUpperCase();
}

/** Base32 (RFC 4648, no padding) -> bytes. Unknown characters are skipped, matching normaliseSecret. */
export function decodeBase32(secret: string): Buffer {
  const cleaned = normaliseSecret(secret);
  const bytes: number[] = [];
  let bits = 0;
  let value = 0;

  for (const char of cleaned) {
    const index = BASE32_ALPHABET.indexOf(char);
    if (index < 0) continue;
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >> bits) & 0xff);
    }
  }

  return Buffer.from(bytes);
}

/**
 * Finds the TOTP secret in whatever text the setup screen exposes.
 *
 * Three shapes are tried, most authoritative first:
 *   1. an `otpauth://totp/...?secret=...` URI — what the QR code encodes, and
 *      unambiguous when the app also renders it as text or in an attribute;
 *   2. a `Secret: ABCD EFGH ...` caption;
 *   3. a bare run of >=16 base32 characters, which is what the manual-entry
 *      block usually is on its own.
 *
 * Returns null rather than throwing so a caller can fall back to a persisted
 * secret and produce a message about the real problem ("no secret anywhere")
 * instead of one about parsing.
 */
export function extractTotpSecret(rawText: string | null | undefined): string | null {
  if (!rawText) return null;

  const uriMatch = rawText.match(/otpauth:\/\/totp\/[^?]*\?([^\s"'#<>]+)/i);
  if (uriMatch) {
    const params = new URLSearchParams(uriMatch[1].replace(/&amp;/g, '&'));
    const fromUri = params.get('secret');
    if (fromUri) return normaliseSecret(fromUri);
  }

  const labelled = rawText.match(/secret\s*(?:key)?\s*[:=]\s*([A-Za-z2-7][A-Za-z2-7\s-]{15,})/i);
  if (labelled) {
    const normalised = normaliseSecret(labelled[1]);
    if (normalised.length >= 16) return normalised;
  }

  // Bare run. Anchored on length rather than on surrounding copy because the
  // manual-entry block is often just the code with no caption of its own.
  // Case-sensitive on purpose: lowercase prose ("authenticator") would otherwise
  // match, and a real secret is always rendered uppercase.
  const bare = rawText.match(/\b([A-Z2-7]{16,})\b/);
  if (bare) return normaliseSecret(bare[1]);

  return null;
}

/** The RFC 6238 time-step counter a code generated at `atMs` belongs to. */
export function totpCounter(atMs: number = Date.now(), stepSeconds: number = TOTP_STEP_SECONDS): number {
  return Math.floor(atMs / 1000 / stepSeconds);
}

export interface TotpOptions {
  digits?: number;
  stepSeconds?: number;
  /** Generate the code for this instant instead of now — used by the unit-level checks. */
  atMs?: number;
}

/**
 * The 6-digit code an authenticator app would show for `secret` right now.
 *
 * Throws on an undecodable secret instead of returning a code that would simply
 * be rejected: a wrong-looking secret is a capture problem (the QR screen moved
 * on before it was read), and "Incorrect Code" six steps later is a much harder
 * failure to read than being told the secret could not be decoded.
 */
export function generateTotp(secret: string, options: TotpOptions = {}): string {
  const { digits = 6, stepSeconds = TOTP_STEP_SECONDS, atMs = Date.now() } = options;

  const key = decodeBase32(secret);
  if (key.length === 0) {
    throw new Error(`Unable to decode TOTP secret "${secret}" — it contains no base32 characters.`);
  }

  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(totpCounter(atMs, stepSeconds)), 0);

  const digest = createHmac('sha1', key).update(counter).digest();
  // RFC 4226 dynamic truncation: the low nibble of the last byte picks the
  // 4-byte window, whose top bit is masked off to keep the value positive.
  const offset = digest[digest.length - 1] & 0x0f;
  const code = (digest.readUInt32BE(offset) & 0x7fffffff) % 10 ** digits;
  return String(code).padStart(digits, '0');
}
