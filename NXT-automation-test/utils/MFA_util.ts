import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import * as dotenv from 'dotenv';

dotenv.config();

export type UserType = 'Executive_Admin' | 'Elevated_Supervisor' | 'Nurse';

// Executive_Admin/Elevated_Supervisor/Nurse are "+" aliases of ONE real
// mailbox (e.g. base@domain, base+supervisor@domain, base+nurse@domain) — the
// provider ignores the tag and delivers all three to the same inbox. So IMAP
// must always authenticate as the base MAILBOX_EMAIL account; the role is
// resolved afterwards by filtering for which alias a message was sent "to".
const RECIPIENT_ENV_KEY: Record<UserType, string> = {
  Executive_Admin: 'ADMIN_EMAIL',
  Elevated_Supervisor: 'SUPERVISOR_EMAIL',
  Nurse: 'NURSE_EMAIL',
};

interface MailboxConnection {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
}

function getMailboxConnection(): MailboxConnection {
  const host = process.env.IMAP_HOST;
  const port = Number(process.env.IMAP_PORT || 993);
  const secure = (process.env.IMAP_SECURE ?? 'true') !== 'false';
  const user = process.env.MAILBOX_EMAIL || process.env.ADMIN_EMAIL;
  const pass = process.env.MAILBOX_PASSWORD;

  if (!user || !pass || !host) {
    throw new Error(
      'Missing mailbox IMAP config: set MAILBOX_EMAIL (or ADMIN_EMAIL), MAILBOX_PASSWORD, and IMAP_HOST in .env'
    );
  }

  return { host, port, secure, user, pass };
}

function getRecipientAddress(userType: UserType): string {
  const key = RECIPIENT_ENV_KEY[userType];
  const address = key && process.env[key];
  if (!address) {
    throw new Error(
      `Unknown or unconfigured userType "${userType}" — expected Executive_Admin, Elevated_Supervisor, or Nurse with a matching *_EMAIL var set`
    );
  }
  return address;
}

/**
 * Every address a message for `recipient` may legitimately be addressed TO.
 *
 * Normally just the address itself. The second form exists because a forwarding
 * service can REWRITE the recipient before the mail reaches this mailbox:
 * confirmed live against iqra.anonaddy.com — the app sent to
 * `mfalimit1+22@iqra.anonaddy.com`, AnonAddy forwarded it, and the message that
 * landed in the shared inbox carried `To: mfalimit1@iqra.anonaddy.com`. The
 * "+22" is gone, so an exact search for the configured address matched nothing
 * and every Email-MFA scenario timed out at 120s reporting "no mail at all" —
 * while the code was sitting in the inbox the whole time.
 *
 * The base form is NEVER offered when it equals the mailbox's own address. That
 * guard is load-bearing, not defensive padding: the three role accounts are
 * `MAILBOX_EMAIL`'s own "+" aliases (`iqra.farooq+9@`, `iqra.farooq+15@`), and
 * their base IS `MAILBOX_EMAIL`. Without the guard, a search for the Nurse's
 * code would fall back to matching every message in a shared human inbox and
 * happily return the Admin's code — silently, and only sometimes.
 *
 * Residual limitation, deliberately accepted and documented rather than coded
 * around: two app accounts using different tags of the SAME forwarder alias
 * (`mfalimit1+22@` and `mfalimit1+23@`) are indistinguishable once forwarded.
 * Give each account its own alias, not its own tag.
 */
function acceptableRecipients(recipient: string): string[] {
  const forms = [recipient];
  const [local, domain] = recipient.split('@');
  if (!domain || !local.includes('+')) return forms;

  const base = `${local.split('+')[0]}@${domain}`.toLowerCase();
  const mailbox = (process.env.MAILBOX_EMAIL || process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  if (base === recipient.toLowerCase() || base === mailbox) return forms;

  forms.push(base);
  return forms;
}

// The email MFA challenge sends a 6-digit code (matches the "Digit N" boxes
// mfa.js fills in enterVerificationCode()).
const CODE_PATTERN = /\b(\d{6})\b/;

export interface GetMfaCodeOptions {
  /** Total time to keep polling the inbox for the code email (ms). */
  timeoutMs?: number;
  /** Delay between poll attempts (ms). */
  pollIntervalMs?: number;
  /** Ignore mail older than this (defaults to 5 minutes ago). */
  since?: Date;
  /** Subject filter — only messages matching this are considered. */
  subjectMatch?: string | RegExp;
}

const DEFAULT_SUBJECT_MATCH = /verification code|multi-factor|mfa|one-time|otp/i;

// The set-password / account-activation mail. Deliberately broad: the RBAC
// toggle sweep provisions its own QA user and this build's exact subject line
// was not captured up front, so a near-miss should not look like "no mail
// arrived". Narrow it once a real message has been seen.
const DEFAULT_SET_PASSWORD_SUBJECT_MATCH =
  /set (up )?(your )?password|create (your )?password|reset (your )?password|activate|invitation|invite | welcome|get started/i;

function matchesSubject(subject: string, matcher: string | RegExp): boolean {
  if (matcher instanceof RegExp) return matcher.test(subject);
  return subject.toLowerCase().includes(matcher.toLowerCase());
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * One line of delivery-path evidence, appended to every mailbox timeout.
 *
 * Exists because "No mail at all was addressed to X" is read — every time — as
 * "the app never sent it", and that inference has been wrong. Measured on
 * 2026-08-18: the app displayed "A code was sent to m****2@iqra.anonaddy.com"
 * with no error, the mailbox was receiving ~900 messages an hour, and NOTHING
 * addressed through the `iqra.anonaddy.com` forwarder had arrived for 45 minutes
 * while directly-addressed mail from the same senders kept landing. The forwarder
 * was the broken hop, and four scenarios reported it as their own failure.
 *
 * So the counts matter: "the mailbox received N messages, 0 to this address"
 * separates a dead alias/forwarder from a genuinely silent app. Only ever called
 * on the failure path, and any error is swallowed — a diagnostic must never
 * replace the real timeout with an IMAP error of its own.
 */
async function describeDeliveryHealth(client: ImapFlow, since: Date, recipient: string): Promise<string> {
  try {
    const all = (await client.search({ since }, { uid: true })) || [];
    if (!all.length) {
      return `The mailbox received NO mail at all in this window, so suspect the IMAP account or the window itself rather than the app`;
    }
    const domain = (recipient.split('@')[1] || '').toLowerCase();
    const mailboxDomain = ((process.env.MAILBOX_EMAIL || '').split('@')[1] || '').toLowerCase();
    const relayed = domain && mailboxDomain && domain !== mailboxDomain;
    return (
      `The mailbox itself received ${all.length} message(s) in the same window, none of them addressed to this account` +
      (relayed
        ? ` — "${domain}" is a FORWARDER, not the mailbox's own domain ("${mailboxDomain}"), so check that it is still relaying ` +
          `(a quota-exhausted or disabled alias drops mail silently) before suspecting the app`
        : ` — so the app appears not to have sent, or sent to a different address`)
    );
  } catch {
    return 'Could not read overall mailbox activity for comparison';
  }
}

/**
 * The one connect → poll → search → parse → extract loop every mailbox reader
 * in this file shares.
 *
 * Extracted so that adding a reader (a link instead of a code, an arbitrary
 * recipient instead of one of the three `UserType` aliases) is a matter of
 * supplying an `extract` callback rather than duplicating IMAP plumbing — and
 * so a fix to the polling/aliasing logic lands in one place. `extract` returns
 * null to mean "this message is not the one", which keeps the loop moving to
 * the next candidate instead of failing on the first near-miss.
 *
 * `describe` only shapes the timeout error message; it is what makes a failure
 * say which mail never arrived for whom.
 */
async function findInMailbox<T>(
  recipient: string,
  options: GetMfaCodeOptions,
  defaultSubjectMatch: RegExp,
  extract: (body: string, subject: string) => T | null,
  describe: string
): Promise<T> {
  const {
    timeoutMs = 60000,
    pollIntervalMs = 3000,
    since = new Date(Date.now() - 5 * 60 * 1000),
    subjectMatch = defaultSubjectMatch,
  } = options;

  const conn = getMailboxConnection();
  const openClient = (): ImapFlow =>
    new ImapFlow({
      host: conn.host,
      port: conn.port,
      secure: conn.secure,
      auth: { user: conn.user, pass: conn.pass },
      logger: false,
    });

  /**
   * Opens the connection, retrying a refusal before giving up.
   *
   * THIS WAS THE LAST UNGUARDED AWAIT IN THIS READER, and it cost 27 scenarios
   * on 2026-09-29 - the whole password-reset area plus one Users scenario. The
   * poll loop below already catches a failed read and re-opens (see its own
   * catch), but the FIRST connect sat outside every handler, so an ImapFlow
   * rejection propagated straight out of findInMailbox as
   *
   *     Error: Command failed
   *         at ImapFlow.reader (node_modules/imapflow/lib/imap-flow.js:805:35)
   *
   * - no host, no account, not even the word IMAP. That reads as a bug in this
   * suite and is nothing of the kind, which is exactly the failure shape the
   * timeout message below was written to prevent. ImapFlow raises it from its
   * socket reader when the server drops or refuses during the greeting or AUTH,
   * and one shared mailbox is polled by every worker of every project here, so a
   * refusal is usually transient: three attempts cost seconds and convert almost
   * all of them. What survives that is a real outage, and it now SAYS so.
   */
  const connectWithRetry = async (): Promise<ImapFlow> => {
    const attempts = 3;
    let lastError: unknown;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      const candidate = openClient();
      try {
        await candidate.connect();
        return candidate;
      } catch (error) {
        lastError = error;
        // The half-built client holds a socket; drop it before trying again.
        try {
          candidate.close();
        } catch {
          // Never opened - nothing to close.
        }
        console.log(
          `[Mailbox] Connect attempt ${attempt}/${attempts} to ${conn.host}:${conn.port} failed: ` +
            `${error instanceof Error ? error.message : String(error)}`
        );
        if (attempt < attempts) await sleep(2000 * attempt);
      }
    }
    throw new Error(
      `Could not open the IMAP connection to ${conn.host}:${conn.port} as "${conn.user}" after ${attempts} attempts ` +
        `while waiting for ${describe}. The MAILBOX is unreachable or refusing - this is the test environment, ` +
        `not the app under test. Last error: ${lastError instanceof Error ? lastError.message : String(lastError)}`
    );
  };

  // Re-creatable, not const: this mailbox drops a long-lived connection while
  // we are still polling it (measured 2026-08-29 - dead after ~2 minutes of 3s
  // polls), and one scenario in that run failed with a bare
  // "Error: Connection not available" from getMailboxLock(). A reader whose
  // whole job is to wait must survive that rather than report it as the app's
  // fault.
  let client = await connectWithRetry();

  // The INBOX plus the server's spam folder. Measured 2026-11-06: Gmail began
  // classifying the Executive_Admin code mails (forwarded through AnonAddy) as
  // spam, so all four attempts of a run timed out with "the app appears not to
  // have sent a new one" while each code sat in [Gmail]/Spam ~20s after its
  // login. The spam folder is resolved from its RFC 6154 \Junk special-use flag
  // rather than by name, because Gmail localises "[Gmail]/Spam". Resolved once
  // and cached; a LIST failure just means the Inbox alone is read, as before.
  let folders: string[] | undefined;
  const foldersToRead = async (): Promise<string[]> => {
    if (folders) return folders;
    try {
      const junk = (await client.list()).find((box) => box.specialUse === '\\Junk')?.path;
      folders = junk ? ['INBOX', junk] : ['INBOX'];
    } catch {
      return ['INBOX'];
    }
    return folders;
  };

  // Counted so the timeout can say the mailbox could not be READ. Silence from
  // a broken connection and silence from an app that never sent look identical
  // otherwise, and they need opposite fixes.
  let readFailures = 0;

  const reopen = async (): Promise<void> => {
    await client.logout().catch(() => {
      try {
        client.close();
      } catch {
        // Already gone - nothing to close.
      }
    });
    // Same retry as the initial connect: a re-open races the very condition that
    // forced it, so a single attempt here is the shape that made a transient
    // refusal look permanent.
    client = await connectWithRetry();
  };
  try {
    const deadline = Date.now() + timeoutMs;
    // Banked purely for the timeout message: without it a miss reads as "no mail
    // at all" even when three mails arrived and every one failed the subject
    // filter, which is the far more common cause and points at a different fix.
    const seenSubjects: string[] = [];
    // This mailbox is shared by every parallel worker/run, so `to:` can match a
    // large, ever-growing backlog for one alias: IMAP's SINCE search compares
    // whole DATES and ignores time of day (RFC 3501), so `since = 30 seconds
    // ago` really means "today, from 00:00". Two independent failures came out
    // of that, and BOTH fixes below are needed — either one alone still fails.
    //
    // 1. WRONG CODE RETURNED. The newest mail PRESENT is not the newest mail
    //    SENT. On the first poll after a login/Resend the fresh mail has not
    //    landed yet, so the best match available is the PREVIOUS code — which
    //    gets returned, rejected as "Incorrect Code", and blamed on the app.
    //    Fixed by re-checking `since` against each message's OWN timestamp,
    //    which is the only thing that makes a caller's tight cutoff (LoginPage's
    //    per-submission `submittedAt`) mean anything at all, and by ordering on
    //    SEND time rather than arrival: a forwarder in the path (this mailbox
    //    has one) adds variable per-message delay, so two codes issued seconds
    //    apart can arrive out of order and the higher UID can be the OLDER code.
    //
    // 2. TOO SLOW TO MATTER. Re-downloading and re-MIME-parsing the FULL source
    //    of every same-day candidate on every 3s poll burned the whole timeout
    //    on a busy alias, which then read as "the mail never arrived". Fixed by
    //    never re-examining a UID already ruled out, and by doing ALL filtering
    //    and ordering on the cheap ENVELOPE (to/subject/date — no body
    //    download); only a message that survives every filter pays for a
    //    `source` fetch + simpleParser.
    // Keyed by folder: an IMAP UID is only unique WITHIN one mailbox.
    const checkedUidsByFolder = new Map<string, Set<number>>();
    // Off unless MAILBOX_DEBUG is set. It exists because this reader has now
    // been misdiagnosed three times from its failure message alone - that
    // message can only report what the loop SAW, which is exactly useless when
    // the question is why it did not see something. This prints the loop's own
    // view, poll by poll.
    const debugOn = Boolean(process.env.MAILBOX_DEBUG);
    const startedAt = Date.now();
    const debug = (line: string): void => {
      if (debugOn) console.log(`[mailbox ${recipient} +${Math.round((Date.now() - startedAt) / 1000)}s] ${line}`);
    };
    // Counted, not just skipped: "5 mails arrived but all predate your cutoff"
    // is the signature of the app not having sent a NEW code, and needs a
    // different fix from "no mail arrived at all". Without it both read alike.
    let staleSkipped = 0;
    let pollCount = 0;
    // Usually one form; a second appears only when a forwarder may have stripped
    // the "+tag" from the configured address (see acceptableRecipients).
    const recipients = acceptableRecipients(recipient);
    debug(`cutoff=${since.toISOString()} timeout=${timeoutMs}ms looking for=[${recipients.join(', ')}]`);
    while (Date.now() < deadline) {
      try {
        // Computed once per POLL, not per folder, so the sweep cadence is
        // unchanged by how many folders are read.
        const sweepThisPoll = pollCount % 4 === 0;
        pollCount += 1;
        for (const folder of await foldersToRead()) {
          let checkedUids = checkedUidsByFolder.get(folder);
          if (!checkedUids) {
            checkedUids = new Set<number>();
            checkedUidsByFolder.set(folder, checkedUids);
          }
          const lock = await client.getMailboxLock(folder);
          try {
            // The RECIPIENT search is the cheap, precise query and carries the
            // normal case. The date-only sweep is a FALLBACK, not a partner: it
            // returns everything since midnight (IMAP's SINCE compares whole
            // DATES - RFC 3501 - so a 30-second cutoff still means "today"), and
            // running it every poll tripled this loop's IMAP traffic. That matters
            // now that six MFA workers poll one Gmail account every 3s: measured
            // 2026-08-31, a single poll's union was 61 messages and climbing with
            // every run of the day, all of which need an envelope fetched before
            // they can be judged. Gmail throttles that, and a throttled search
            // returns less than the truth - which is what made mail that was
            // provably in the inbox look absent.
            //
            // So the sweep runs on the first poll and then only every 4th, which
            // keeps the safety net (the recipient search HAS been seen to miss
            // mail) without paying for it twelve times a minute.
            const searches = await Promise.all([
              ...recipients.map((address) => client.search({ since, to: address }, { uid: true })),
              ...(sweepThisPoll ? [client.search({ since }, { uid: true })] : []),
            ]);
            // imapflow answers `false` for a SEARCH that did not run, and
            // `undefined` when no mailbox is selected - NEVER an empty array. The
            // previous `|| []` collapsed both into "nothing arrived", so a
            // connection that died mid-wait reported "No mail at all was addressed
            // to <alias>" while the code email was sitting in the mailbox the whole
            // time. Exactly the unreadable-value-must-fail rule the page objects
            // follow: an unread mailbox must never pass for an empty one.
            if (searches.some((result) => !Array.isArray(result))) {
              throw new Error('IMAP SEARCH did not run - the connection is no longer usable');
            }
            const uids = [...new Set(searches.flatMap((result) => result as number[]))];
            // Newest first, and bounded. A UID only ever increases with arrival,
            // so the message this loop is waiting for is always among the highest
            // - re-examining the whole day's backlog on the first poll buys
            // nothing and is precisely the cost that makes six concurrent readers
            // throttle. The rest still get marked checked, so they are not
            // revisited on later polls either.
            const MAX_EXAMINED_PER_POLL = 25;
            const allFresh = uids.filter((uid) => !checkedUids.has(uid)).sort((a, b) => b - a);
            const freshUids = allFresh.slice(0, MAX_EXAMINED_PER_POLL);
            for (const skipped of allFresh.slice(MAX_EXAMINED_PER_POLL)) checkedUids.add(skipped);
            debug(
              `searches=[${searches.map((r) => (r as number[]).length).join(',')}] union=${uids.length} ` +
                `fresh=${freshUids.length}${freshUids.length ? ` [${freshUids.slice(-6).join(',')}]` : ''}`
            );
            if (freshUids.length) {
              // Everything surviving the recipient/date/subject filters, kept as
              // {sentAt, uid} so the choice between them is made on send time (see
              // the sort below) rather than on arrival order.
              const candidates: { sentAt: number; uid: number }[] = [];
              for await (const message of client.fetch(freshUids, { envelope: true }, { uid: true })) {
                checkedUids.add(message.uid);
                // Defensive re-check in case the server's TO search is lenient.
                const toText = (message.envelope?.to || [])
                  .map((address) => `${address.name || ''} <${address.address || ''}>`)
                  .join(' ')
                  .toLowerCase();
                if (!recipients.some((address) => toText.includes(address.toLowerCase()))) {
                  debug(`uid=${message.uid} SKIP not-for-us to="${toText.trim().slice(0, 55)}"`);
                  continue;
                }
                const subject = message.envelope?.subject || '';
                // Banked BEFORE the freshness check, so a timeout can report a mail
                // that was the right shape but too old — the single most informative
                // thing this loop can say when it gives up.
                if (!seenSubjects.includes(subject)) seenSubjects.push(subject);
                // Fails OPEN on a missing/unparseable Date header (sentAt === 0)
                // rather than discarding a mail that might be the right one.
                const sentAt = message.envelope?.date ? message.envelope.date.getTime() : 0;
                if (since && sentAt && sentAt < since.getTime()) {
                  staleSkipped += 1;
                  debug(
                    `uid=${message.uid} SKIP stale sent=${new Date(sentAt).toISOString()} ` +
                      `(${Math.round((since.getTime() - sentAt) / 1000)}s before cutoff) "${subject}"`
                  );
                  continue;
                }
                if (subjectMatch && !matchesSubject(subject, subjectMatch)) {
                  debug(`uid=${message.uid} SKIP subject "${subject}"`);
                  continue;
                }
                debug(`uid=${message.uid} CANDIDATE sent=${new Date(sentAt).toISOString()} "${subject}"`);
                candidates.push({ sentAt, uid: message.uid });
              }
              // Newest SEND time wins; UID is only the tie-breaker, because the Date
              // header has one-second resolution. Sorting HERE rather than on the
              // requested UID list is load-bearing: imapflow collapses a UID array
              // into a `UID FETCH 120,119,118` string (`range.join(',')` in
              // imap-flow.js) and servers answer untagged FETCH responses in their
              // own ascending order — the request order never survives the round
              // trip, so ordering the input array buys nothing.
              candidates.sort((a, b) => b.sentAt - a.sentAt || b.uid - a.uid);
              // Only a message that passed every envelope filter pays for its body.
              for (const candidate of candidates) {
                const message = await client.fetchOne(candidate.uid, { source: true }, { uid: true });
                if (!message || !message.source) continue;
                const parsed = await simpleParser(message.source);
                const subject = parsed.subject || '';
                const body = `${parsed.text || ''}\n${parsed.html || ''}`;
                const found = extract(body, subject);
                debug(`uid=${candidate.uid} extract -> ${found === null || found === undefined ? 'NOTHING' : 'MATCH'}`);
                if (found !== null && found !== undefined) {
                  if (folder !== 'INBOX') {
                    console.log(
                      `[Mailbox] WARNING: ${describe} was found in "${folder}", not the Inbox - the mail ` +
                        `provider is classifying it as spam. Add a "never send to spam" filter for ${recipient}.`
                    );
                  }
                  return found;
                }
              }
            }
          } finally {
            lock.release();
          }
        }
      } catch (error) {
        readFailures += 1;
        console.log(
          `[Mailbox] Re-opening the IMAP connection after a failed read (${readFailures}): ` +
            `${error instanceof Error ? error.message : String(error)}`
        );
        // Not fatal: the next poll re-tries and the deadline above still bounds
        // the wait, so a re-open that fails once must not blame the app for a
        // network event. Logged rather than swallowed, so a mailbox that is
        // never reachable leaves a trail instead of a silent 120s of nothing.
        await reopen().catch((reopenError: unknown) => {
          console.log(
            `[Mailbox] Re-open failed, retrying on the next poll: ` +
              `${reopenError instanceof Error ? reopenError.message : String(reopenError)}`
          );
        });
      }
      await sleep(pollIntervalMs);
    }
    // Names every recipient form tried, so a forwarder that rewrote the address
    // into a THIRD shape reads as "we looked for these and none arrived" rather
    // than sending the next reader hunting for a mail-delivery failure.
    const tried = recipients.join(' or ');
    throw new Error(
      `Timed out after ${timeoutMs}ms waiting for ${describe}` +
        (seenSubjects.length
          ? `. Mail addressed to ${tried} that did NOT match: ${seenSubjects.map((s) => `"${s}"`).join(', ')}`
          : `. No mail at all was addressed to ${tried} in the search window`) +
        // Separates "the app sent nothing new" from "nothing arrived at all".
        // Without this the two are indistinguishable in a log, and they need
        // different fixes: a silent app vs. a dead alias/forwarder.
        (staleSkipped
          ? `. ${staleSkipped} message(s) to ${tried} DID arrive but predate the ${since.toISOString()} cutoff, so the app appears not to have sent a new one`
          : '') +
        // Never let a mailbox we could not read pass for one that was empty.
        (readFailures
          ? `. NOTE: ${readFailures} poll(s) failed to read the mailbox at all (the connection was re-opened each time), so "no mail" here may mean "not looked at" - suspect the IMAP connection before the app`
          : '') +
        // Delivery-path evidence, but ONLY when nothing reached this alias at
        // all. Its wording ("none of them addressed to this account") flatly
        // contradicts the stale-mail line above, and mail that arrived but was
        // too old is already fully explained by it. Gated rather than reworded
        // so the IMAP round trip is also skipped when it has nothing to add.
        (seenSubjects.length || staleSkipped
          ? ''
          : `. ${await describeDeliveryHealth(client, since, recipient)}`)
    );
  } finally {
    // A teardown must never REPLACE the outcome. `logout()` on a connection that
    // has already gone rejects with ImapFlow's own "Command failed", and the old
    // `.catch(() => client.close())` let a throw from close() escape the finally
    // - masking either the code this reader just found or the diagnostic timeout
    // above it with a stack that points into node_modules.
    await client.logout().catch(() => {
      try {
        client.close();
      } catch {
        // Already gone - nothing to close, and nothing worth failing over.
      }
    });
  }
}

/**
 * Connects to the shared mailbox, waits for the MFA email addressed to
 * `userType`'s alias to arrive, and returns the 6-digit code from it. Polls
 * because delivery is async and can land a few seconds after the app
 * triggers the send.
 */
export async function getMfaCodeFromEmail(
  userType: UserType,
  options: GetMfaCodeOptions = {}
): Promise<string> {
  return await getMfaCodeForEmail(getRecipientAddress(userType), options, `MFA code email for "${userType}"`);
}

/**
 * Same 6-digit extraction as getMfaCodeFromEmail, but for ANY address rather
 * than only the three `UserType` aliases.
 *
 * Needed because the RBAC toggle sweep logs in as a QA user it provisioned
 * itself, whose mailbox alias is generated at creation time and so can never be
 * one of the three `*_EMAIL` env vars `RECIPIENT_ENV_KEY` maps.
 */
export async function getMfaCodeForEmail(
  recipientEmail: string,
  options: GetMfaCodeOptions = {},
  describe = `MFA code email for "${recipientEmail}"`
): Promise<string> {
  return await findInMailbox(
    recipientEmail,
    options,
    DEFAULT_SUBJECT_MATCH,
    (body) => {
      const match = body.match(CODE_PATTERN);
      return match ? match[1] : null;
    },
    describe
  );
}

/**
 * Waits for a freshly created user's activation mail and returns the TEMPORARY
 * PASSWORD it carries.
 *
 * CONFIRMED live against a real activation mail (subject "Get Started with Your
 * NXTSTIM Account", from no-reply@nxtstim.com): this build does NOT send a
 * set-password link. It sends the account's initial credential inline —
 *
 *     Email: *someone@example.com*
 *     One-Time Password (OTP): *A1bC2d]e*
 *     Please log in using the OTP provided above.
 *     The *OTP will expire in 2 days* from the date of this email.
 *
 * (the OTP above is an illustrative stand-in with the same SHAPE as a real one —
 * mixed case, digits and punctuation — deliberately not a captured value)
 *
 * so "OTP" here is a real password typed into the login form's password field,
 * NOT the 6-digit MFA challenge CODE_PATTERN matches. Two consequences worth
 * knowing before touching this:
 *   - it can contain punctuation (`]` in the sample above), so it must not be
 *     narrowed to alphanumerics;
 *   - it expires in 2 days, which is why the sweep changes it to a durable
 *     password of its own on first login instead of persisting this one.
 *
 * The mail's own CTA is deliberately NOT returned: it points at production
 * (app.nxtstim.com) through a SendGrid click-tracker, so following it would
 * drive a completely different environment from BASE_URL.
 */
export async function getInitialPasswordFromEmail(
  recipientEmail: string,
  options: GetMfaCodeOptions = {}
): Promise<string> {
  return await findInMailbox(
    recipientEmail,
    options,
    DEFAULT_SET_PASSWORD_SUBJECT_MATCH,
    (body) => extractInitialPassword(body),
    `activation mail (temporary password) for "${recipientEmail}"`
  );
}

/** What an activation mail hands the user: an inline OTP, or a set-password link. */
export type ActivationSecret = { kind: 'otp'; otp: string } | { kind: 'link'; trackerUrls: string[] };

/**
 * Reads an activation / reactivation mail of EITHER shape. Confirmed live
 * 2026-09-29 that the app picks the shape by ROLE:
 *   - custom roles and seeded Billing Officer: inline OTP ("OTP sent to email");
 *   - seeded admin roles (Billing Admin, Monitoring Admin): a set-password LINK
 *     ("A set-password link has been sent to their email").
 *
 * For a link only the SendGrid tracker URLs are returned, never followed: the
 * link ultimately points at PRODUCTION, so the caller resolves the tracker's
 * redirect just far enough to read the `key` (see resolveResetKey()).
 */
export async function getActivationSecretFromEmail(
  recipientEmail: string,
  options: GetMfaCodeOptions = {}
): Promise<ActivationSecret> {
  return await findInMailbox<ActivationSecret>(
    recipientEmail,
    options,
    DEFAULT_SET_PASSWORD_SUBJECT_MATCH,
    (body) => {
      const otp = extractInitialPassword(body);
      if (otp) return { kind: 'otp', otp };
      const trackerUrls = [
        ...new Set(
          (body.match(/https?:\/\/url\d+\.nxtstim\.com\/ls\/click\?[^\s"'<>)]+/gi) || []).map((url) => decodeHtmlEntities(url))
        ),
      ];
      return trackerUrls.length ? { kind: 'link', trackerUrls } : null;
    },
    `activation mail (OTP or set-password link) for "${recipientEmail}"`
  );
}

/**
 * Walks a click-tracker's redirect chain WITHOUT loading the destination, and
 * returns the `key` query parameter of the first hop that carries one — the
 * reset token, minted by the backend that sent the mail (staging here). Only
 * tracker hops are requested; a hop to any other host is read from the
 * Location header and never fetched, which is what keeps production untouched.
 */
export async function resolveResetKey(trackerUrls: string[]): Promise<string> {
  const seen: string[] = [];
  for (const start of trackerUrls) {
    let url = start;
    for (let hop = 0; hop < 6; hop += 1) {
      const current = new URL(url);
      const key = current.searchParams.get('key');
      if (key) return key;
      if (!/^url\d+\.nxtstim\.com$/i.test(current.hostname)) break; // never request a non-tracker host
      const response = await fetch(url, { redirect: 'manual' });
      const location = response.headers.get('location');
      seen.push(`${current.hostname} -> ${location ? new URL(location, url).hostname : `HTTP ${response.status}`}`);
      if (!location) break;
      url = new URL(location, url).toString();
    }
  }
  throw new Error(`No reset key found behind the mail's tracker links (hops: ${seen.join('; ') || 'none'})`);
}

/**
 * Pulls the temporary password out of an activation mail body.
 *
 * Exported so a diagnostic can be run against a saved body without an IMAP
 * round trip. The value is wrapped in `*…*` in the text part and in bold markup
 * in the HTML part, so both delimiters are tolerated and stripped.
 */
export function extractInitialPassword(body: string): string | null {
  // PREFERRED: the HTML part's `<strong>…</strong>`, entity-decoded. CONFIRMED
  // live 2026-09-29 that the OTP alphabet includes `*`, `>` and `&` — e.g.
  // `R;s5*4emyU19` and `2V7ND+h>yR*` — so the `*…*` text-part delimiters and
  // the `[^\s*<>]` class below both TRUNCATE it (`R;s5`), which the app then
  // rejects as a wrong password. It failed intermittently, only when a generated
  // OTP happened to contain one of those characters. The text part cannot be
  // trusted for the value either: it carries the HTML entity verbatim
  // (`2V7ND+h&gt;yR*`).
  const html = body.match(/One[-\s]?Time\s+Password\s*(?:\(OTP\))?\s*:?\s*<strong>([^<]+)<\/strong>/i);
  if (html) {
    const value = decodeHtmlEntities(html[1]).trim();
    if (value.length >= 4) return value;
  }
  // Text-part fallback: everything between the first and the LAST `*` on the
  // caption's own line, so an inner `*` survives.
  const text = body.match(/One[-\s]?Time\s+Password\s*(?:\(OTP\))?\s*:?[ \t]*\*(.+)\*[ \t]*$/im);
  if (text) {
    const value = decodeHtmlEntities(text[1]).trim();
    if (value.length >= 4) return value;
  }
  // Anchor on the caption rather than on the value's shape — the value is an
  // arbitrary mixed-character string and any "password-looking token" pattern
  // would also match the copyright year or a tracking id.
  const patterns = [
    /One[-\s]?Time\s+Password\s*(?:\(OTP\))?\s*:?\s*(?:<[^>]+>\s*)*\*?\s*([^\s*<>]{4,64})/i,
    /\bOTP\s*(?:is)?\s*:?\s*(?:<[^>]+>\s*)*\*?\s*([^\s*<>]{4,64})/i,
    /Temporary\s+Password\s*:?\s*(?:<[^>]+>\s*)*\*?\s*([^\s*<>]{4,64})/i,
  ];
  for (const pattern of patterns) {
    const match = body.match(pattern);
    if (!match) continue;
    const value = match[1].replace(/^\*+|\*+$/g, '').trim();
    // Guard against the caption's own trailing markup being captured when the
    // value sits in a separate tag: an empty/very short grab is not a password.
    if (value.length >= 4) return value;
  }
  return null;
}

/**
 * Both shapes of the account-activation mail, whichever this build sends.
 *
 * MEASURED 2026-08-29/31, hours apart on the same app and the same wizard:
 *   - "Get Started with Your NXTSTIM Account" carries the credentials INLINE as
 *     `One-Time Password (OTP): *…*`, which extractInitialPassword() reads;
 *   - "NXTSTIM Password Reset Request" carries only a SendGrid click-tracker
 *     LINK and no password anywhere.
 * Which one arrives is not understood, so a provisioning path must handle both.
 *
 * Deliberately a WIDER subject filter than DEFAULT_SET_PASSWORD_SUBJECT_MATCH:
 * that one wants "reset password" and this subject reads "Password Reset", so
 * getInitialPasswordFromEmail() times out on the link shape saying "no mail"
 * rather than failing on the parse - which is exactly how it came to be recorded
 * as broken.
 *
 * The returned link points at PRODUCTION and must never be navigated to; resolve
 * it only far enough to read its `key`, then reset against BASE_URL.
 */
export interface ActivationMail {
  otp?: string;
  link?: string;
}

const ACTIVATION_SUBJECT_MATCH =
  /get started|set (up )?(your )?password|create (your )?password|password reset|reset (your )?password|activate|invitation|invite|welcome/i;

/**
 * Waits for ANY mail to `recipientEmail` whose SUBJECT matches, and answers
 * with that subject.
 *
 * Every other reader in this file extracts something out of the body - a code,
 * a temporary password, a link - and answers `null` when it finds none, which
 * makes findInMailbox() walk on to the next candidate. That is right when the
 * payload is the point, and wrong for a NOTIFICATION, whose arrival is the
 * whole assertion.
 *
 * MEASURED 2026-09-02 against the live mailbox, and the reason this exists:
 * NXTSTIM's password-change confirmation ("Your NXTSTIM Password Has Been
 * Successfully Changed") carries no OTP and not one http link - its only
 * address is a plain `support@` mailto. The password-reset scenario asserting
 * it had reused getActivationFromEmail(), whose extractor therefore returned
 * null for the very mail it was waiting for: the mail sat in the inbox the
 * whole time while the scenario failed after 120s reporting that none had
 * arrived, and named the app as the likely culprit. Same shape as the
 * unreadable-value rule the page objects follow - a reader must never report
 * "absent" for something it merely could not parse.
 */
export async function waitForMailSubject(
  recipientEmail: string,
  subjectMatch: RegExp,
  options: GetMfaCodeOptions = {}
): Promise<string> {
  return await findInMailbox<string>(
    recipientEmail,
    { ...options, subjectMatch },
    subjectMatch,
    // Never null: subject matching alone decides, which is the entire point.
    (_body, subject) => subject || '(no subject)',
    `mail to "${recipientEmail}" with a subject matching ${subjectMatch}`
  );
}

export async function getActivationFromEmail(
  recipientEmail: string,
  options: GetMfaCodeOptions = {}
): Promise<ActivationMail> {
  return await findInMailbox<ActivationMail>(
    recipientEmail,
    options,
    ACTIVATION_SUBJECT_MATCH,
    (body) => {
      const otp = extractInitialPassword(body);
      if (otp) return { otp };
      const links = (body.match(/https?:\/\/[^\s<>"')]+/g) || []).filter(
        (url) => !/fonts\.googleapis|sendgrid\.net|\/wf\/open/i.test(url)
      );
      return links.length ? { link: links[0].replace(/&amp;/g, '&') } : null;
    },
    `activation mail (OTP or reset link) for "${recipientEmail}"`
  );
}

/** Decodes the named and numeric HTML entities a mail body can carry in an OTP. */
function decodeHtmlEntities(value: string): string {
  const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, code: string) => {
    if (code[0] === '#') {
      const point = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(point) ? String.fromCodePoint(point) : entity;
    }
    return named[code.toLowerCase()] ?? entity;
  });
}
