import type { FullResult, Reporter, TestCase, TestResult, TestStep } from '@playwright/test/reporter';
import { chromium } from 'playwright';
import * as fs from 'fs';
import * as path from 'path';

// Produces a client/PM-facing PDF summary alongside the normal Playwright HTML
// report - see configs/verifyLogReporter.ts for the sibling reporter this one
// was modelled on. Wired into configs/playwright.config.ts's `reporter` array.
//
// WHY A SEPARATE ON-DISK STORE, NOT JUST "THIS RUN"'S TESTS: `npm test` invokes
// `playwright test` FOUR separate times (chromium, chromium-serial,
// chromium-rbac, chromium-mfa - see package.json's `test` script), each its own
// process. A reporter only ever sees the tests from ONE of those invocations, so
// a report built from just `this run` would show only whichever project ran
// last. Each invocation instead merges its own project's results into
// reports/pdf-report-data.json (replacing that project's own entry wholesale,
// so a re-run of one project can't leave stale scenario names behind) and
// re-renders the PDF from every project currently in the file. Running the full
// `npm test` therefore ends with a PDF covering all four; running a single
// project script (e.g. `test:rbac-only`) updates just that slice and leaves the
// others at whatever they last recorded - each project's own "as of" timestamp
// in the PDF makes that visible rather than silently stale.
//
// The PDF itself is rendered by launching a throwaway headless Chromium via the
// `playwright` package (already a devDependency) and calling `page.pdf()` on a
// hand-built HTML document - no CDN, no chart library, so it renders identically
// offline. A failure here is caught and logged rather than allowed to fail the
// test run: this report is a convenience on top of the suite, not part of what
// the suite verifies.

const REPORTS_DIR = path.resolve(__dirname, '..', 'reports');
const DATA_FILE = path.join(REPORTS_DIR, 'pdf-report-data.json');
const PDF_FILE = path.join(REPORTS_DIR, 'Test-Summary-Report.pdf');
const VERIFY_PREFIX = '[Verify]';
const MAX_REASONS_SHOWN = 6;

type ScenarioStatus = 'passed' | 'flaky' | 'failed' | 'skipped';

interface ScenarioRecord {
  title: string;
  area: string;
  status: ScenarioStatus;
  file: string;
  line: number;
  failedStep?: string;
  reasons?: string[];
}

interface ProjectRecord {
  project: string;
  finishedAt: string;
  scenarios: ScenarioRecord[];
}

type Store = Record<string, ProjectRecord>;

class PdfReportReporter implements Reporter {
  private byTest = new Map<string, { test: TestCase; result: TestResult }>();

  printsToStdout(): boolean {
    return true;
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    // Retries overwrite the earlier attempt, matching VerifyLogReporter: what's
    // stored is always the attempt that decided the test's final outcome.
    this.byTest.set(test.id, { test, result });
  }

  async onEnd(_fullResult: FullResult): Promise<void> {
    const byProject = new Map<string, ScenarioRecord[]>();
    for (const { test, result } of this.byTest.values()) {
      const projectName = test.parent.project()?.name;
      // The `setup` project provisions role sessions - it has no Gherkin
      // scenarios of its own, so it has nothing to say to a PM/client reader.
      if (!projectName || projectName === 'setup') continue;
      const list = byProject.get(projectName) ?? [];
      list.push(toScenarioRecord(test, result));
      byProject.set(projectName, list);
    }

    if (byProject.size === 0) {
      return;
    }

    const store = loadStore();
    const finishedAt = new Date().toISOString();
    for (const [project, scenarios] of byProject) {
      store[project] = { project, finishedAt, scenarios };
    }
    saveStore(store);

    try {
      await renderPdf(store);
      console.log(`\n[PDF Report] Client-facing summary written to ${PDF_FILE}\n`);
    } catch (error) {
      console.log(
        `\n[PDF Report] Could not generate the PDF summary: ${(error as Error).message}\n` +
          `  (this does not affect the test run's pass/fail result)\n`
      );
    }
  }
}

function toScenarioRecord(test: TestCase, result: TestResult): ScenarioRecord {
  const outcome = test.outcome();
  const status: ScenarioStatus =
    outcome === 'skipped' ? 'skipped' : outcome === 'expected' ? 'passed' : outcome === 'flaky' ? 'flaky' : 'failed';

  const record: ScenarioRecord = {
    title: test.title,
    area: featureAreaFromFile(test.location.file),
    status,
    file: test.location.file,
    line: test.location.line,
  };
  if (status === 'failed') {
    record.failedStep = findFailedStepTitle(result.steps);
    record.reasons = summarizeFailureReasons(result);
  }
  return record;
}

/**
 * Derives a human-readable feature area from a spec file path, e.g.
 * ".../.features-gen/features/Parallel/Clinic/Clinic.feature.spec.js" ->
 * "Clinic". Deliberately DROPS the Parallel/Serial execution-mode folder -
 * that split is an internal scheduling detail (see CLAUDE.md's Directory
 * layout: it exists so the right project/isolation applies, not because a
 * PM/client cares how a scenario was scheduled). Dropping it also means an
 * area that exists under both - Invoice has both features/Parallel/Invoice
 * and a Serial Invoice_Serial file - merges into one "Invoice" bucket, which
 * is the intended behaviour: one area, one row, regardless of where its
 * scenarios happen to run.
 *
 * Matches by finding a path SEGMENT literally named "features" rather than a
 * "/features/" substring, so it works both for the live reporter's absolute
 * paths (".../.features-gen/features/Parallel/Clinic/...") and for the
 * RELATIVE paths Playwright's own JSON report format uses
 * ("features/Parallel/Clinic/...", no leading slash) - see
 * rebuildPdfFromHtmlReport.ts, which reuses this against that format.
 */
function featureAreaFromFile(file: string): string {
  const segments = file.replace(/\\/g, '/').split('/');
  const idx = segments.indexOf('features');
  if (idx === -1) return 'Other';
  return segments[idx + 2] || segments[idx + 1] || 'Other';
}

/**
 * Finds the deepest `test.step` (playwright-bdd wraps every Given/When/Then in
 * one) that carries an error, so a failure reads as "failed at: the nurse
 * clicks Save" instead of a raw `locator.click` or a stack trace.
 */
function findFailedStepTitle(steps: readonly TestStep[]): string | undefined {
  for (const step of steps) {
    const nested = step.steps.length > 0 ? findFailedStepTitle(step.steps) : undefined;
    if (nested) return nested;
    if (step.error && step.category === 'test.step') return step.title;
  }
  return undefined;
}

/** Mirrors VerifyLogReporter's own extraction of `[Verify] ...` log lines. */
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

const ANSI_PATTERN = /\x1b\[[0-9;]*m/g;

/**
 * Reduces a raw Playwright error message to the plain-English part a PM/client
 * can read, and cuts it off before the stack trace, the "Call log:"
 * step-by-step dump, or a source code snippet, none of which belong in front
 * of a non-engineer. Two more things are deliberately stripped, not just
 * cut off after: the `expect(received).toBe(expected) // Object.is equality`
 * assertion signature is pure jargon that adds nothing beyond what the
 * scenario's own custom message already says, and a bare `Expected:`/
 * `Received:` pair is folded into one short parenthetical ("expected true,
 * got false") on the message itself rather than left as raw diff lines - and
 * only when both sides are short, single-line values, so a huge DOM/HTML dump
 * from a `toHaveText`-style mismatch is silently dropped rather than pasted
 * into the report.
 */
function cleanErrorMessage(raw: string): string {
  const noAnsi = raw.replace(ANSI_PATTERN, '');
  const bodyLines: string[] = [];
  let expectedValue: string | undefined;
  let receivedValue: string | undefined;
  for (const line of noAnsi.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^at\s/.test(trimmed)) break;
    if (/^call log:/i.test(trimmed)) break;
    if (/^\d+\s*\|/.test(trimmed)) break;
    if (/^expect\(/i.test(trimmed)) continue;
    const expectedMatch = trimmed.match(/^Expected(?: (?:string|value|pattern))?:\s*(.+)$/i);
    const receivedMatch = trimmed.match(/^Received(?: string)?:\s*(.+)$/i);
    if (expectedMatch) {
      expectedValue = expectedMatch[1];
      continue;
    }
    if (receivedMatch) {
      receivedValue = receivedMatch[1];
      continue;
    }
    bodyLines.push(trimmed);
    if (bodyLines.join(' ').length > 280) break;
  }

  let message = bodyLines.join(' ').trim().replace(/^Error:\s*/i, '');
  if (!message) message = 'The scenario failed, but no readable error message was captured.';
  const isShortValue = (value: string) => value.length <= 60 && !/[<>]/.test(value);
  if (expectedValue && receivedValue && isShortValue(expectedValue) && isShortValue(receivedValue)) {
    message += ` (expected ${expectedValue}, got ${receivedValue})`;
  }
  if (message.length > 400) message = `${message.slice(0, 400)}…`;
  return message;
}

/**
 * Prefers the scenario's own `[Verify] <field> — Expected: "…" Actual: "…"`
 * log lines (this repo's own convention - see CLAUDE.md's Page Object
 * conventions) since they are already written in plain English. Falls back to
 * cleaned assertion messages. Reports every soft-assertion failure (not just
 * the first) because the RBAC sweep in particular banks many `expect.soft()`
 * mismatches into one scenario - see utils/rbacSweepReport.ts - and a PM
 * reading "only the first of nine" would under-count a real finding.
 */
function summarizeFailureReasons(result: TestResult): string[] {
  // THE ERROR COMES FIRST, AND THE `[Verify]` LINES ARE ONLY CONTEXT BENEATH IT.
  //
  // This used to return the `[Verify]` lines INSTEAD of the error whenever any
  // existed, and that made the report actively misleading rather than merely
  // terse - measured against the 2026-09-03 full run, which a reader then had
  // to be talked out of:
  //
  //   - a `[Verify]` line is logged for every check a scenario makes, PASS OR
  //     FAIL. So a scenario that failed on its third check was reported as
  //     'Billable Service - Expected: "BHI" Actual: "BHI"' - two identical
  //     values presented as the reason it failed. Nothing in the report said
  //     which of the listed checks was the one that broke.
  //   - `slice(-MAX_REASONS_SHOWN)` keeps the LAST few lines, and a scenario
  //     that fails early logs its remaining checks from the RETRY, so the
  //     surviving lines could belong to a different attempt than the failure.
  //   - the actual assertion message - the one sentence that names the
  //     mismatch - was dropped entirely.
  //
  // Now: the error message leads (it is the failure), and the last few
  // `[Verify]` lines follow under a caption that says what they are, which is
  // what preserves the one thing the old behaviour got right - a scenario like
  // the RBAC sweep banks many soft assertions, and a reader must see more than
  // just the first.
  const reasons: string[] = [];
  const errors = result.errors.length > 0 ? result.errors : result.error ? [result.error] : [];
  const shownErrors = errors.slice(0, MAX_REASONS_SHOWN).map((error) => cleanErrorMessage(error.message ?? String(error.value ?? 'Unknown error')));
  reasons.push(...shownErrors.filter((message) => message.length > 0));
  if (errors.length > MAX_REASONS_SHOWN) {
    reasons.push(`… and ${errors.length - MAX_REASONS_SHOWN} more issue(s) — see the full test run log for details.`);
  }

  const verifyLines = extractVerifyLines(result);
  if (verifyLines.length > 0) {
    const context = verifyLines.slice(-MAX_REASONS_SHOWN).map((line) => line.replace(/^\[Verify\]\s*/, ''));
    reasons.push(
      verifyLines.length > context.length
        ? `Checks this scenario recorded (the last ${context.length} of ${verifyLines.length}; some may have passed):`
        : `Checks this scenario recorded (some may have passed):`
    );
    reasons.push(...context);
  }

  if (reasons.length === 0) {
    return ['The scenario failed, but no readable error message was captured.'];
  }
  return reasons;
}

function loadStore(): Store {
  try {
    return JSON.parse(fs.readFileSync(DATA_FILE, 'utf-8')) as Store;
  } catch {
    return {};
  }
}

function saveStore(store: Store): void {
  fs.mkdirSync(REPORTS_DIR, { recursive: true });
  // Atomic write (temp + rename) so a reader never sees a half-written file -
  // same shape as auth/sessionFile.ts's own reasoning for this pattern.
  const tmpFile = `${DATA_FILE}.tmp-${process.pid}`;
  fs.writeFileSync(tmpFile, JSON.stringify(store, null, 2), 'utf-8');
  fs.renameSync(tmpFile, DATA_FILE);
}

async function renderPdf(store: Store): Promise<void> {
  const html = buildReportHtml(store);
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.setContent(html, { waitUntil: 'load' });
    // header/footerTemplate render in an isolated context (no access to the
    // page's own <style>), so every rule they need is inlined here. Margins
    // are sized generously above/below the printable area so this one-line
    // running header/footer never overlaps the body content.
    await page.pdf({
      path: PDF_FILE,
      format: 'A4',
      printBackground: true,
      margin: { top: '20mm', bottom: '16mm', left: '14mm', right: '14mm' },
      displayHeaderFooter: true,
      headerTemplate: `
        <div style="width:100%; font-family:Arial,sans-serif; font-size:8px; color:#94a3b8; padding:0 14mm; display:flex; justify-content:space-between;">
          <span>NXTSTIM Automated Test Report</span>
          <span>${escapeHtml(new Date().toLocaleDateString())}</span>
        </div>`,
      footerTemplate: `
        <div style="width:100%; font-family:Arial,sans-serif; font-size:8px; color:#94a3b8; padding:0 14mm; display:flex; justify-content:space-between;">
          <span>Prepared by the NXTSTIM QA Automation Suite</span>
          <span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span>
        </div>`,
    });
  } finally {
    await browser.close();
  }
}

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function statusLabel(status: ScenarioStatus): string {
  switch (status) {
    case 'passed':
      return 'Passed';
    case 'flaky':
      return 'Passed (after retry)';
    case 'failed':
      return 'Failed';
    case 'skipped':
      return 'Skipped';
  }
}

interface AreaTotals {
  area: string;
  passed: number;
  failed: number;
  skipped: number;
}

function donutChart(totals: { passed: number; failed: number; skipped: number }): string {
  const total = totals.passed + totals.failed + totals.skipped;
  if (total === 0) {
    return '<p class="muted">No scenarios have been recorded yet.</p>';
  }
  const size = 200;
  const cx = size / 2;
  const cy = size / 2;
  const r = 78;
  const strokeWidth = 30;
  const circumference = 2 * Math.PI * r;

  const segments = [
    { value: totals.passed, color: '#16a34a', label: 'Passed' },
    { value: totals.failed, color: '#dc2626', label: 'Failed' },
    { value: totals.skipped, color: '#94a3b8', label: 'Skipped' },
  ].filter((segment) => segment.value > 0);

  let drawn = 0;
  const arcs = segments
    .map((segment) => {
      const dash = (segment.value / total) * circumference;
      const gap = circumference - dash;
      const circle = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${segment.color}" stroke-width="${strokeWidth}" stroke-dasharray="${dash} ${gap}" stroke-dashoffset="${-drawn}" transform="rotate(-90 ${cx} ${cy})" />`;
      drawn += dash;
      return circle;
    })
    .join('\n');

  const legend = segments
    .map(
      (segment) =>
        `<div class="legend-item"><span class="swatch" style="background:${segment.color}"></span>${segment.label}: <strong>${segment.value}</strong> (${Math.round((segment.value / total) * 100)}%)</div>`
    )
    .join('');

  const passRate = Math.round((totals.passed / total) * 100);

  return `
    <div class="donut-wrap">
      <svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
        <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="#e2e8f0" stroke-width="${strokeWidth}" />
        ${arcs}
        <text x="${cx}" y="${cy - 2}" text-anchor="middle" font-size="30" font-weight="700" fill="#0f172a">${passRate}%</text>
        <text x="${cx}" y="${cy + 20}" text-anchor="middle" font-size="12" fill="#64748b">pass rate</text>
      </svg>
      <div class="legend">${legend}</div>
    </div>`;
}

function areaBarChart(areas: AreaTotals[]): string {
  if (areas.length === 0) return '';
  const maxTotal = Math.max(...areas.map((area) => area.passed + area.failed + area.skipped), 1);
  const rows = areas
    .map((area) => {
      const total = area.passed + area.failed + area.skipped;
      const passedPct = (area.passed / maxTotal) * 100;
      const failedPct = (area.failed / maxTotal) * 100;
      const skippedPct = (area.skipped / maxTotal) * 100;
      const summary = `${area.passed}/${total} passed${area.failed ? `, ${area.failed} failed` : ''}${area.skipped ? `, ${area.skipped} skipped` : ''}`;
      return `
        <div class="bar-row">
          <div class="bar-label">${escapeHtml(area.area)}</div>
          <div class="bar-track">
            <div class="bar-seg bar-pass" style="width:${passedPct}%"></div>
            <div class="bar-seg bar-fail" style="width:${failedPct}%"></div>
            <div class="bar-seg bar-skip" style="width:${skippedPct}%"></div>
          </div>
          <div class="bar-count">${escapeHtml(summary)}</div>
        </div>`;
    })
    .join('');
  return `<div class="bar-chart">${rows}</div>`;
}

function failureCard(scenario: ScenarioRecord): string {
  const reasons = (scenario.reasons ?? []).map((reason) => `<li>${escapeHtml(reason)}</li>`).join('');
  return `
    <div class="fail-card">
      <div class="fail-card-head">
        <span class="badge badge-area">${escapeHtml(scenario.area)}</span>
        <span class="badge badge-fail">FAILED</span>
      </div>
      <div class="fail-title">${escapeHtml(scenario.title)}</div>
      ${scenario.failedStep ? `<div class="fail-step">Failed at step: <em>${escapeHtml(scenario.failedStep)}</em></div>` : ''}
      <ul class="fail-reasons">${reasons || '<li>No further detail was captured for this failure.</li>'}</ul>
    </div>`;
}

function areaSection(area: string, scenarios: ScenarioRecord[]): string {
  const rows = [...scenarios]
    .sort((a, b) => Number(a.status !== 'failed') - Number(b.status !== 'failed') || a.title.localeCompare(b.title))
    .map(
      (scenario) => `
      <tr>
        <td>${escapeHtml(scenario.title)}</td>
        <td><span class="pill pill-${scenario.status}">${statusLabel(scenario.status)}</span></td>
      </tr>`
    )
    .join('');
  return `
    <h3 class="area-heading">${escapeHtml(area)}</h3>
    <table class="scenario-table"><tbody>${rows}</tbody></table>`;
}

/**
 * A short, auto-generated plain-English paragraph up top - the one thing a
 * PM/client reads even if nothing else. Derived entirely from the same totals
 * the charts below use, never a separate source, so it can't drift from them.
 */
function buildExecutiveSummary(total: number, totals: { passed: number; failed: number; skipped: number }, areaCount: number): string {
  if (total === 0) {
    return 'No automated scenarios were executed in this run.';
  }
  const passRate = Math.round((totals.passed / total) * 100);
  const sentences: string[] = [];
  sentences.push(
    `This report summarizes an automated end-to-end test run of the NXTSTIM application, covering ${areaCount} feature area${areaCount === 1 ? '' : 's'}.`
  );
  const outcomeParts = [`${totals.passed} passed (${passRate}%)`];
  if (totals.failed > 0) outcomeParts.push(`${totals.failed} failed`);
  if (totals.skipped > 0) outcomeParts.push(`${totals.skipped} skipped`);
  sentences.push(`Of ${total} scenarios executed, ${outcomeParts.join(', ')}.`);
  sentences.push(
    totals.failed > 0
      ? 'Every failure below names the exact step it failed at and a plain-language reason, so it can be triaged without reading test code.'
      : 'No failures were recorded in this run.'
  );
  return sentences.join(' ');
}

function buildReportHtml(store: Store): string {
  const all: ScenarioRecord[] = Object.values(store).flatMap((project) => project.scenarios);
  const totals = { passed: 0, failed: 0, skipped: 0 };
  for (const scenario of all) {
    if (scenario.status === 'failed') totals.failed++;
    else if (scenario.status === 'skipped') totals.skipped++;
    else totals.passed++; // 'flaky' folds into passed - it did pass, on retry
  }
  const total = all.length;
  const passRate = total ? Math.round((totals.passed / total) * 100) : 0;

  const areaMap = new Map<string, AreaTotals>();
  for (const scenario of all) {
    const bucket = areaMap.get(scenario.area) ?? { area: scenario.area, passed: 0, failed: 0, skipped: 0 };
    if (scenario.status === 'failed') bucket.failed++;
    else if (scenario.status === 'skipped') bucket.skipped++;
    else bucket.passed++;
    areaMap.set(scenario.area, bucket);
  }
  const areas = [...areaMap.values()].sort((a, b) => b.failed - a.failed || a.area.localeCompare(b.area));

  const failures = all
    .filter((scenario) => scenario.status === 'failed')
    .sort((a, b) => a.area.localeCompare(b.area) || a.title.localeCompare(b.title));

  const projectRows = Object.values(store)
    .sort((a, b) => a.project.localeCompare(b.project))
    .map(
      (project) =>
        `<div>${escapeHtml(project.project)}: <strong>${project.scenarios.length}</strong> scenario(s) — last run ${new Date(project.finishedAt).toLocaleString()}</div>`
    )
    .join('');

  const generatedAt = new Date().toLocaleString();
  const environment = process.env.BASE_URL || 'staging';
  const executiveSummary = buildExecutiveSummary(total, totals, areaMap.size);

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<title>NXTSTIM Automated Test Report</title>
<style>${REPORT_CSS}</style>
</head>
<body>
  <div class="brand-bar"></div>
  <header class="report-header">
    <div class="eyebrow">NXTSTIM QA Automation</div>
    <h1>Automated Test Report</h1>
    <div class="subtitle">End-to-end test execution summary — prepared for product and client review</div>
    <div class="meta-grid">
      <div><span class="meta-label">Generated</span>${escapeHtml(generatedAt)}</div>
      <div><span class="meta-label">Environment</span>${escapeHtml(environment)}</div>
      <div><span class="meta-label">Feature areas</span>${areaMap.size}</div>
      <div><span class="meta-label">Scenarios run</span>${total}</div>
      <div><span class="meta-label">Pass rate</span>${passRate}%</div>
    </div>
    <p class="exec-summary">${escapeHtml(executiveSummary)}</p>
  </header>

  <section class="summary">
    <div class="stat-cards">
      <div class="stat-card stat-total"><div class="stat-num">${total}</div><div class="stat-label">Total Scenarios</div></div>
      <div class="stat-card stat-pass"><div class="stat-num">${totals.passed}</div><div class="stat-label">Passed</div></div>
      <div class="stat-card stat-fail"><div class="stat-num">${totals.failed}</div><div class="stat-label">Failed</div></div>
      <div class="stat-card stat-skip"><div class="stat-num">${totals.skipped}</div><div class="stat-label">Skipped</div></div>
    </div>
    ${donutChart(totals)}
  </section>

  <section class="area-breakdown">
    <h2>Test Coverage by Feature Area</h2>
    ${areaBarChart(areas)}
  </section>

  <section class="failures">
    <h2>Failure Details${failures.length ? ` (${failures.length})` : ''}</h2>
    ${failures.length ? failures.map((scenario) => failureCard(scenario)).join('') : '<p class="all-clear">No failures in this run — every scenario passed.</p>'}
  </section>

  <section class="full-list page-break">
    <h2>Full Scenario List</h2>
    ${[...areaMap.keys()].sort().map((area) => areaSection(area, all.filter((scenario) => scenario.area === area))).join('')}
  </section>

  <footer class="report-footer">
    <div>Data sources for this report (one automated run per project):</div>
    ${projectRows}
  </footer>
</body>
</html>`;
}

const REPORT_CSS = `
  * { box-sizing: border-box; }
  body {
    font-family: -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif;
    color: #0f172a;
    margin: 0;
    font-size: 13px;
    line-height: 1.55;
  }
  .brand-bar { height: 6px; border-radius: 4px; margin-bottom: 22px; background: linear-gradient(90deg, #1e3a8a, #2563eb); }
  .eyebrow { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.08em; color: #2563eb; margin-bottom: 4px; }
  h1 { font-size: 26px; margin: 0 0 4px; color: #0f172a; }
  .subtitle { font-size: 13px; color: #64748b; margin-bottom: 14px; }
  h2 { font-size: 16px; margin: 0 0 14px; color: #0f172a; border-bottom: 2px solid #e2e8f0; padding-bottom: 7px; }
  h3.area-heading { font-size: 13px; margin: 18px 0 6px; color: #1e3a8a; font-weight: 700; }
  .report-header { margin-bottom: 26px; }
  .meta-grid { display: flex; gap: 26px; margin-top: 4px; margin-bottom: 14px; flex-wrap: wrap; }
  .meta-grid > div { font-size: 13px; color: #334155; }
  .meta-label { display: block; font-size: 10px; text-transform: uppercase; letter-spacing: 0.04em; color: #94a3b8; }
  .exec-summary { font-size: 13px; color: #334155; background: #f8fafc; border: 1px solid #e2e8f0; border-left: 3px solid #2563eb; border-radius: 6px; padding: 12px 14px; margin: 0; }
  section { margin-bottom: 30px; }
  .stat-cards { display: flex; gap: 12px; margin-bottom: 20px; }
  .stat-card { flex: 1; border-radius: 10px; padding: 16px 14px; text-align: center; background: #f8fafc; border: 1px solid #e2e8f0; box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04); }
  .stat-num { font-size: 27px; font-weight: 700; }
  .stat-label { font-size: 11px; color: #64748b; text-transform: uppercase; letter-spacing: 0.03em; }
  .stat-pass .stat-num { color: #16a34a; }
  .stat-fail .stat-num { color: #dc2626; }
  .stat-skip .stat-num { color: #64748b; }
  .donut-wrap { display: flex; align-items: center; gap: 30px; }
  .legend-item { display: flex; align-items: center; gap: 8px; margin-bottom: 7px; font-size: 13px; }
  .swatch { width: 12px; height: 12px; border-radius: 3px; display: inline-block; }
  .bar-chart { display: flex; flex-direction: column; gap: 11px; }
  .bar-row { display: grid; grid-template-columns: 170px 1fr 200px; align-items: center; gap: 10px; }
  .bar-label { font-size: 12px; color: #334155; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .bar-track { display: flex; height: 14px; border-radius: 7px; overflow: hidden; background: #f1f5f9; }
  .bar-seg { height: 100%; }
  .bar-pass { background: #16a34a; }
  .bar-fail { background: #dc2626; }
  .bar-skip { background: #94a3b8; }
  .bar-count { font-size: 11px; color: #64748b; }
  .all-clear { color: #16a34a; font-weight: 600; }
  .fail-card { border: 1px solid #fecaca; background: #fef2f2; border-radius: 8px; padding: 13px 15px; margin-bottom: 12px; page-break-inside: avoid; }
  .fail-card-head { display: flex; gap: 8px; margin-bottom: 7px; }
  .badge { font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.03em; padding: 2px 8px; border-radius: 999px; }
  .badge-area { background: #e2e8f0; color: #334155; }
  .badge-fail { background: #dc2626; color: white; }
  .fail-title { font-weight: 600; margin-bottom: 4px; }
  .fail-step { font-size: 12px; color: #7f1d1d; margin-bottom: 7px; }
  .fail-reasons { margin: 0; padding-left: 18px; font-size: 12px; color: #334155; }
  .fail-reasons li { margin-bottom: 3px; }
  .scenario-table { width: 100%; border-collapse: collapse; margin-bottom: 4px; }
  .scenario-table tr:nth-child(even) { background: #f8fafc; }
  .scenario-table td { padding: 6px 8px; border-bottom: 1px solid #f1f5f9; font-size: 12px; }
  .scenario-table td:last-child { text-align: right; }
  .pill { display: inline-block; padding: 2px 9px; border-radius: 999px; font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.02em; }
  .pill-passed { background: #dcfce7; color: #166534; }
  .pill-flaky { background: #fef3c7; color: #92400e; }
  .pill-failed { background: #fee2e2; color: #991b1b; }
  .pill-skipped { background: #f1f5f9; color: #475569; }
  .page-break { page-break-before: always; }
  .report-footer { border-top: 1px solid #e2e8f0; padding-top: 10px; font-size: 11px; color: #94a3b8; }
  .muted { color: #94a3b8; }
`;

export default PdfReportReporter;

// Exported for rebuildPdfFromHtmlReport.ts, which reconstructs this same
// Store shape from an already-completed run's HTML report (its embedded
// report.json) instead of a live run, then reuses this exact rendering and
// sanitization logic - most importantly cleanErrorMessage/summarizeFailureReasons'
// stripping of stack traces and "Call log:" dumps, which is what keeps a
// leaked session cookie or API key (both have shown up in real Call log
// output here) out of a document meant for a client.
export type { ScenarioStatus, ScenarioRecord, ProjectRecord, Store };
export { featureAreaFromFile, summarizeFailureReasons, buildReportHtml, renderPdf, loadStore, saveStore };
