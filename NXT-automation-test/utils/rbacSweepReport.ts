import { expect, test } from '@playwright/test';
import { tripleKey } from './rolePermissionCatalogue';
import { coverageSummary, formatResults, tally, type CheckResult } from './permissionToggleChecks';

/**
 * Turns one scenario's banked observations into a Playwright report a reader can
 * act on WITHOUT opening an attachment.
 *
 * ## The problem this exists to fix
 *
 * The sweep used to be two Playwright tests — one per tier — each looping over
 * every configuration, banking every observation and throwing ONCE at the end.
 * That design was right about one thing and wrong about another. Right: a sweep
 * whose value is its mismatch list must not stop at the first mismatch, or a run
 * reports one broken toggle and says nothing about the hundred-plus other
 * observations it already made. Wrong: it collapsed all of that into a single
 * red row in the HTML report whose error text was a truncated blob, so "which
 * permission is failing?" could not be answered from the report at all.
 *
 * Both halves are now satisfiable at once, and the mechanism is soft
 * assertions. `expect.soft()` records a failure and KEEPS GOING, and Playwright
 * surfaces each one as its own error — with its own message and its own node in
 * the report tree, nested under the per-permission step
 * utils/permissionToggleChecks.ts already opens. So the report reads:
 *
 *     ✗ Verify that revoking the "Special Notes" permission category …
 *         ✗ [RBAC] Special Notes → Notes → Delete Notes
 *             expected true, got false
 *
 * The scenario title names the configuration, the step names the permission, the
 * error names the direction. Nothing has to be inferred and nothing is
 * truncated.
 *
 * The attachments stay, unchanged in spirit: they are the machine-readable
 * record and the full observation list (passes included), which no assertion
 * output should try to be.
 */

/**
 * `todo` observations are NEVER assertion failures — a toggle with no
 * automatable signal is a recorded gap, not a defect — but they must never read
 * as passes either. They are counted in the summary, listed in the attachment,
 * and excluded from the soft assertions.
 *
 * `not-verifiable` is the same: it means the configuration provably could not
 * observe the signal (a co-granting category was still granted, or the screen
 * the check needs was legitimately unreachable while the permission was ON).
 */
const FAILING_OUTCOMES = ['mismatch'] as const;

/** Accumulates results across the steps of one scenario. */
export function bankSweepResults(
  context: { toggleSweepResults?: CheckResult[] },
  results: CheckResult[]
): void {
  context.toggleSweepResults = [...(context.toggleSweepResults ?? []), ...results];
}

export function bankedSweepResults(context: { toggleSweepResults?: CheckResult[] }): CheckResult[] {
  return context.toggleSweepResults ?? [];
}

/**
 * Reports every banked observation and soft-fails once per mismatch.
 *
 * @param configuration what this scenario changed, e.g. `revoked category
 *   "Billing"`. It leads every assertion message, because a mismatch is only
 *   interpretable against the configuration that produced it — "Void Invoices
 *   is absent" is correct when Billing is revoked and a defect when it is not.
 */
export async function reportSweepResults(
  results: CheckResult[],
  configuration: string
): Promise<void> {
  if (!results.length) {
    // A scenario that observed nothing is a broken scenario, not a passing one.
    // Thrown rather than soft-failed: there is nothing to keep going for.
    throw new Error(
      `The permission sweep recorded no observations for ${configuration} — no check ran, so this ` +
        `scenario proved nothing. Look for a failed navigation or an empty check set further up the log.`
    );
  }

  const counts = tally(results);
  // Broken out because a pass on an UNREACHABLE screen is a weaker fact than a
  // pass on a reachable one, and conflating the two hid a real finding.
  // MEASURED 2026-09-02: with "Role Management" revoked the roles screen is
  // usually unreachable, so Add/Edit/Delete Role all passed WITHOUT ever being
  // observed - a legitimate pass by runChecks()' own rule (the module is gone,
  // so the capability is provably unavailable) but not evidence about the
  // controls themselves. On the one run where that screen WAS reachable, Edit
  // and Delete were correctly gone and **Add Role was still there**. Surfacing
  // this count makes "category X passed" honest about how much of it was
  // actually looked at.
  const vacuousPasses = results.filter((result) => result.outcome === 'pass' && !result.screenReachable).length;
  const vacuousNote = vacuousPasses ? ` (${vacuousPasses} on an unreachable screen)` : '';
  const coverage = coverageSummary();
  const mismatches = results.filter((result) => (FAILING_OUTCOMES as readonly string[]).includes(result.outcome));

  console.log(
    `\n[RBAC] ===== ${configuration} =====\n` +
      `  observations   : ${results.length}\n` +
      `  pass           : ${counts.pass}${vacuousNote}\n` +
      `  mismatch       : ${counts.mismatch}\n` +
      `  not-verifiable : ${counts['not-verifiable']}\n` +
      `  todo           : ${counts.todo}\n` +
      `  registry       : ${coverage.verifiable}/${coverage.total} toggles have an automatable signal`
  );

  const slug = configuration
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60);
  // Attached BEFORE the assertions, and unconditionally, so a passing run's
  // full observation list is just as inspectable as a failing one's. JSON for
  // tooling, plain text (sorted by permission, for a human) — both built from
  // the SAME results this scenario banked, never a re-derived source of truth.
  await test.info().attach(`rbac-${slug || 'sweep'}-results.json`, {
    body: JSON.stringify({ configuration, counts, coverage, results }, null, 2),
    contentType: 'application/json',
  });
  const sortedByPermission = [...results].sort((a, b) => tripleKey(a).localeCompare(tripleKey(b)));
  await test.info().attach(`rbac-${slug || 'sweep'}-report.txt`, {
    body:
      `RBAC permission sweep — ${configuration}\n` +
      `observations: ${results.length}  pass: ${counts.pass}${vacuousNote}  mismatch: ${counts.mismatch}  ` +
      `not-verifiable: ${counts['not-verifiable']}  todo: ${counts.todo}\n\n` +
      (mismatches.length
        ? `MISMATCHES (${mismatches.length})\n${'-'.repeat(40)}\n${formatResults(mismatches)}\n\n`
        : `MISMATCHES: none\n\n`) +
      `ALL OBSERVATIONS (by permission)\n${'-'.repeat(40)}\n${formatResults(sortedByPermission)}\n`,
    contentType: 'text/plain',
  });

  for (const mismatch of mismatches) {
    const direction = mismatch.expected
      ? 'should still be AVAILABLE but was not'
      : 'should have been REVOKED but is still available';
    // One soft assertion per permission. The message is the whole point: it
    // names the permission, the configuration and the direction, so the report
    // row is self-contained. `.toBe()` on the raw observation rather than a
    // bare `fail()` so the report also shows expected-vs-received.
    expect
      .soft(
        mismatch.actual,
        `${tripleKey(mismatch)} — ${direction} (${configuration}` +
          `${mismatch.screenReachable ? '' : ', its screen was NOT reachable'}` +
          `${mismatch.detail ? `; ${mismatch.detail}` : ''})`
      )
      .toBe(mismatch.expected);
  }
}
