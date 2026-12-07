/**
 * The reset/activation link's `key` token, and what that token says about itself.
 *
 * Pure URL and JWT handling with no page or mailbox involvement, which is why it
 * lives here rather than on a page object: two unrelated callers need it
 * (`utils/throwawayMfaAccount.ts` while provisioning, and the password-reset
 * scenarios while verifying), and it used to be copy-pasted into both. The copies
 * were identical, un-timed, un-retried, and one of them turned a third party's
 * dropped connection into a failed scenario - see resolveResetKey below.
 */

/** Transient network conditions that are worth another attempt. */
const TRANSIENT = /ECONNRESET|ETIMEDOUT|ECONNREFUSED|EAI_AGAIN|ENOTFOUND|socket hang up|network|aborted|timeout/i;

/**
 * Everything an error says about itself, flattened into one string.
 *
 * MORE THAN IT LOOKS, and a first version of this was wrong in a way its own test
 * caught: a failed Node `fetch` throws `TypeError: fetch failed` whose message
 * carries NOTHING useful, and the real reason hides in three different places
 * depending on the failure:
 *   - `cause.code` (`ECONNRESET`, `ECONNREFUSED`, ...) - the code is NOT in the
 *     message, so reading only `cause.message` classified a textbook transient
 *     failure as permanent and skipped every retry;
 *   - `cause.message`, which for an AggregateError is often an empty string;
 *   - `cause.errors[]`, where AggregateError actually keeps the per-address
 *     failures (Node tries IPv6 and IPv4 and aggregates both).
 * So all three are walked. This is also what makes a CI log readable instead of
 * saying only "fetch failed".
 */
function describeError(error: unknown): string {
  const parts: string[] = [];
  const visit = (value: unknown, depth: number): void => {
    if (depth > 3 || value === null || value === undefined) return;
    if (!(value instanceof Error)) {
      parts.push(String(value));
      return;
    }
    if (value.message) parts.push(value.message);
    const code = (value as Error & { code?: unknown }).code;
    if (code) parts.push(String(code));
    const nested = (value as Error & { errors?: unknown }).errors;
    if (Array.isArray(nested)) for (const inner of nested) visit(inner, depth + 1);
    visit((value as Error & { cause?: unknown }).cause, depth + 1);
  };
  visit(error, 0);
  return parts.filter(Boolean).join(' | ') || String(error);
}

function isTransient(error: unknown): boolean {
  return TRANSIENT.test(describeError(error));
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The `key` token from a reset/activation mail's link, read WITHOUT navigating a
 * browser to it.
 *
 * The mail's link is a SendGrid CLICK-TRACKER (`url*.nxtstim.com/ls/click?...`)
 * whose final destination is PRODUCTION, so it is resolved with a plain HTTP
 * request only far enough to read the token out of the redirected URL. The token
 * itself was minted by the staging backend that sent the mail, so the reset
 * performed with it still acts on BASE_URL alone. Never navigate the browser
 * here.
 *
 * RETRIED AND TIMED OUT, because the un-retried version was a real, recurring
 * flake: the tracker host reset the connection mid-request and Node surfaced it
 * as a bare `TypeError: fetch failed / read ECONNRESET`, failing the scenario at
 * whatever step happened to be resolving a link. Observed twice on separate
 * runs, in two different steps, because the logic was duplicated. Three things
 * make it robust now:
 *   - a bounded per-attempt timeout, so a hung tracker cannot sit until the test
 *     timeout and then blame the step it was called from;
 *   - retries with backoff, but ONLY for transient network conditions - a link
 *     that resolves fine and simply carries no `key` is a real problem and must
 *     fail immediately rather than being tried three times;
 *   - a message that names the tracker host and the underlying cause, so the next
 *     reader can tell a third party's outage from an app or token defect.
 */
export async function resolveResetKey(
  link: string,
  options: { attempts?: number; timeoutMs?: number } = {}
): Promise<string> {
  const { attempts = 3, timeoutMs = 20_000 } = options;

  // The common case needs no network at all: if the mail carried a direct link,
  // the token is already in hand.
  const direct = link.match(/[?&]key=([^&\s]+)/i);
  if (direct) return decodeURIComponent(direct[1]);

  let host = link;
  try {
    host = new URL(link).host;
  } catch {
    // Keep the raw link in the message if it will not parse.
  }

  let lastError = '';
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const response = await fetch(link, {
        redirect: 'follow',
        signal: AbortSignal.timeout(timeoutMs),
      });
      const match = response.url.match(/[?&]key=([^&\s]+)/i);
      if (match) return decodeURIComponent(match[1]);
      // Resolved successfully but carries no token. Not transient - do not retry.
      throw new Error(
        `Resolved the reset link via "${host}" but found no "key" token in the final URL "${response.url}"`
      );
    } catch (error) {
      if (!isTransient(error)) throw error instanceof Error ? error : new Error(String(error));
      lastError = describeError(error);
      if (attempt < attempts) {
        const backoffMs = 1000 * attempt;
        console.log(
          `[ResetLink] "${host}" failed on attempt ${attempt}/${attempts} (${lastError}) - retrying in ${backoffMs}ms`
        );
        await sleep(backoffMs);
      }
    }
  }

  throw new Error(
    `Could not resolve the reset link through "${host}" after ${attempts} attempts: ${lastError}. ` +
      `That host is SendGrid's click-tracker, not this app - a persistent failure here is a mail/network ` +
      `problem rather than an app or token defect.`
  );
}

/**
 * What a reset token says about itself, decoded from the JWT it is.
 *
 * Confirmed live 2026-09-01: the `key` is a JWT carrying `{ email, iat, exp }`.
 * Exposed because it makes a link's lifetime and its subject account readable
 * without waiting the link out or opening it.
 *
 * THE TWO LIFETIMES DIFFER, and conflating them would mis-size any expiry
 * reasoning - both measured by decoding real tokens:
 *   - a FORGOT-PASSWORD reset link: `exp - iat` = 900s, a 15-minute link;
 *   - a new user's ACTIVATION link:  `exp - iat` = 43200s, a 12-hour link.
 * The practical consequence is for the 15-minute one: a scenario that requests a
 * reset and then spends minutes polling the mailbox has a real budget to stay
 * inside, so nothing should sit on an unused key.
 *
 * Never throws - an unparseable token returns an empty object, because every
 * caller uses this for diagnostics alongside a real assertion, and a malformed
 * token should fail on the assertion that needed it rather than here.
 */
export function decodeResetKey(key: string): { email?: string; issuedAt?: Date; expiresAt?: Date } {
  const parts = key.split('.');
  if (parts.length < 2) return {};
  try {
    const json = Buffer.from(parts[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
    const claims = JSON.parse(json) as { email?: string; iat?: number; exp?: number };
    return {
      email: claims.email,
      issuedAt: claims.iat ? new Date(claims.iat * 1000) : undefined,
      expiresAt: claims.exp ? new Date(claims.exp * 1000) : undefined,
    };
  } catch {
    return {};
  }
}
