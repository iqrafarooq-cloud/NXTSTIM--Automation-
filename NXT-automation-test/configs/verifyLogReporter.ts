import type { FullResult, Reporter, TestCase, TestResult } from '@playwright/test/reporter';

// Reprints every scenario's `[Verify] ...` assertion log lines in bannered
// blocks after the run - PASSED scenarios first, then FAILED - so a long
// interleaved parallel log doesn't have to be scrolled to find which
// Expected/Actual comparison each scenario made and which one sank a failure.
// Wired into configs/playwright.config.ts's `reporter` array alongside `list`
// and `html`; it writes to the console (stdout) only and does not touch the
// HTML report.
//
// Reads the lines from `result.stdout`/`result.stderr` (Playwright captures a
// test's console output per attempt) rather than hooking console.log itself,
// so no page object or step file needs to cooperate beyond the existing
// `[Verify]` logging convention.

const VERIFY_PREFIX = '[Verify]';
const BANNER = '='.repeat(80);

interface ScenarioLogs {
  test: TestCase;
  verifyLines: string[];
}

class VerifyLogReporter implements Reporter {
  // Keyed by test id: retries overwrite earlier attempts, so what's stored is
  // always the attempt that decided the test's final outcome.
  private byTest = new Map<string, ScenarioLogs>();

  printsToStdout(): boolean {
    return true;
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    this.byTest.set(test.id, { test, verifyLines: extractVerifyLines(result) });
  }

  onEnd(result: FullResult): void {
    const all = [...this.byTest.values()];
    // 'flaky' passed on a retry, so it belongs with the passed scenarios;
    // 'skipped' ran no assertions and is left out of both sections.
    const passed = all.filter(({ test }) => {
      const outcome = test.outcome();
      return outcome === 'expected' || outcome === 'flaky';
    });
    const failed = all.filter(({ test }) => test.outcome() === 'unexpected');
    if (passed.length === 0 && failed.length === 0) {
      printElapsedTime(result.duration);
      return;
    }

    console.log('');
    console.log(BANNER);
    console.log(`  PASSED SCENARIOS - [Verify] assertion logs (${passed.length} passed)`);
    console.log(BANNER);
    // Unlike the failed section, silent passes are collapsed into one count
    // line - a full run has many scenarios whose steps simply never log
    // [Verify], and a 4-line stanza for each would drown the useful blocks.
    const passedWithLines = passed.filter(({ verifyLines }) => verifyLines.length > 0);
    const silentPasses = passed.length - passedWithLines.length;
    for (const scenario of passedWithLines) {
      printScenarioBlock('PASSED', scenario);
    }
    if (silentPasses > 0) {
      console.log('');
      console.log(`  (${silentPasses} passed scenario(s) logged no [Verify] lines and are omitted)`);
    }

    console.log('');
    console.log(BANNER);
    console.log(`  FAILED SCENARIOS - [Verify] assertion logs (${failed.length} failed)`);
    console.log(BANNER);
    for (const scenario of failed) {
      printScenarioBlock('FAILED', scenario);
    }
    if (failed.length === 0) {
      console.log('');
      console.log('  (none)');
    }
    printElapsedTime(result.duration);
  }
}

function printElapsedTime(durationMs: number): void {
  console.log('');
  console.log(BANNER);
  console.log(`  Elapsed time: ${formatElapsed(durationMs)}`);
  console.log(BANNER);
}

function formatElapsed(ms: number): string {
  const totalSeconds = Math.round(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const parts: string[] = [];
  if (hours > 0) parts.push(`${hours}h`);
  if (hours > 0 || minutes > 0) parts.push(`${minutes}m`);
  parts.push(`${seconds}s`);
  return parts.join(' ');
}

function printScenarioBlock(status: 'PASSED' | 'FAILED', { test, verifyLines }: ScenarioLogs): void {
  // test.location points at the generated spec under .features-gen, which
  // playwright-bdd derives 1:1 from the .feature file - still the fastest
  // clickable path to the scenario.
  console.log('');
  console.log(`  ${status === 'FAILED' ? 'X FAILED' : 'PASSED'}: ${test.title}`);
  console.log(`    at ${test.location.file}:${test.location.line}`);
  console.log(`    ${'-'.repeat(74)}`);
  if (verifyLines.length === 0) {
    // Say so explicitly - an empty failed section must read as "this scenario
    // logged no [Verify] line before failing", not as a reporter glitch.
    console.log('    (no [Verify] log lines were emitted by this scenario)');
    return;
  }
  for (const line of verifyLines) {
    console.log(`    ${line}`);
  }
}

function extractVerifyLines(result: TestResult): string[] {
  const chunks = [...result.stdout, ...result.stderr];
  const lines: string[] = [];
  for (const chunk of chunks) {
    const text = typeof chunk === 'string' ? chunk : chunk.toString('utf-8');
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed.startsWith(VERIFY_PREFIX)) {
        lines.push(trimmed);
      }
    }
  }
  return lines;
}

export default VerifyLogReporter;
