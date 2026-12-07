/**
 * Rebuilds reports/Test-Summary-Report.pdf from an ALREADY-COMPLETED run's
 * Playwright HTML report, for when that run happened without
 * PdfReportReporter wired in (e.g. a bare `npx playwright test` invocation on
 * a branch/checkout that predates it) - so the suite does not have to be run
 * again, sometimes at real cost (the run this was first built against took
 * ~95 minutes against live staging).
 *
 * WHERE THE DATA COMES FROM: Playwright's html reporter embeds its FULL
 * structured result set (every test, step, error, and stdout/stderr capture)
 * as a base64-encoded ZIP inside index.html itself
 * (`data:application/zip;base64,...`) - that ZIP contains one `report.json`
 * index plus one JSON "shard" per spec file. This script extracts that ZIP
 * (shelling out to PowerShell's Expand-Archive - no zip library is a
 * dependency of this repo, and this environment is Windows/PowerShell-primary
 * per CLAUDE.md) and walks the shards to reconstruct the same Store shape
 * pdfReportReporter.ts writes to reports/pdf-report-data.json, then calls
 * that file's own buildReportHtml/renderPdf - so the OUTPUT IS IDENTICAL IN
 * SHAPE AND SANITIZATION to a live run's PDF, in particular reusing
 * cleanErrorMessage/summarizeFailureReasons' stripping of stack traces and
 * "Call log:" dumps. MEASURED live on this repo's own actual failure data: a
 * refresh-token timeout's Call log carried a live accessToken/refreshToken
 * cookie pair and an x-api-key header in plain text - exactly the kind of
 * thing that must never reach a document meant for a client, and exactly
 * what that shared cleaning logic already guards against. Do not bypass it
 * by reading `errors[].message` directly in this file.
 *
 * Usage: npx ts-node configs/rebuildPdfFromHtmlReport.ts [path-to-index.html]
 * Defaults to configs/reports/playwright-report/index.html - NOT the
 * top-level reports/playwright-report/ the `pretest` npm script creates -
 * because Playwright resolves the html reporter's relative `outputFolder`
 * against this config file's own directory (rootDir), not the repo root or
 * CWD. That mismatch is pre-existing and unrelated to this script; flagged,
 * not fixed, here.
 */
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { TestError, TestResult } from '@playwright/test/reporter';
import {
  buildReportHtml,
  featureAreaFromFile,
  loadStore,
  renderPdf,
  saveStore,
  summarizeFailureReasons,
  type ScenarioRecord,
  type ScenarioStatus,
  type Store,
} from './pdfReportReporter';

interface JsonAttachment {
  name: string;
  contentType: string;
  path?: string;
  body?: string;
}

interface JsonStep {
  title: string;
  duration: number;
  error?: TestError;
  steps?: JsonStep[];
}

interface JsonTestResult {
  status: string;
  duration: number;
  retry: number;
  steps: JsonStep[];
  errors: TestError[];
  attachments: JsonAttachment[];
}

interface JsonTest {
  testId: string;
  title: string;
  projectName: string;
  location: { file: string; line: number; column: number };
  outcome: 'expected' | 'unexpected' | 'flaky' | 'skipped';
  results: JsonTestResult[];
}

interface JsonShard {
  fileId: string;
  fileName: string;
  tests: JsonTest[];
}

interface JsonReport {
  startTime: number;
  duration: number;
  files: { fileId: string; fileName: string }[];
}

const GHERKIN_PREFIX = /^(Given|When|Then|And|But)\b/;

/**
 * The JSON report's step objects carry no `category` field (unlike the live
 * reporter's TestStep), so pdfReportReporter.ts's category-based
 * findFailedStepTitle can't be reused as-is. This walks the same tree looking
 * for the deepest failing step, tracking the most recent Gherkin-keyword
 * ancestor title seen on the way down and reporting THAT instead of a raw
 * low-level step (e.g. "locator.click") when one was seen.
 */
function findFailedGherkinStep(steps: JsonStep[] | undefined, ancestors: string[] = []): string | undefined {
  if (!steps) return undefined;
  for (const step of steps) {
    const nextAncestors = GHERKIN_PREFIX.test(step.title) ? [...ancestors, step.title] : ancestors;
    const nested = findFailedGherkinStep(step.steps, nextAncestors);
    if (nested) return nested;
    if (step.error) return nextAncestors[nextAncestors.length - 1] ?? step.title;
  }
  return undefined;
}

/** Reshapes one JSON-report result attempt into just enough of a TestResult for summarizeFailureReasons. */
function toFakeTestResult(result: JsonTestResult): TestResult {
  const stdoutBody = result.attachments.find((attachment) => attachment.name === 'stdout')?.body ?? '';
  const stderrBody = result.attachments.find((attachment) => attachment.name === 'stderr')?.body ?? '';
  return {
    stdout: [stdoutBody],
    stderr: [stderrBody],
    errors: result.errors ?? [],
    error: result.errors?.[0],
  } as unknown as TestResult;
}

function toScenarioRecordFromJson(test: JsonTest): ScenarioRecord {
  const status: ScenarioStatus =
    test.outcome === 'skipped'
      ? 'skipped'
      : test.outcome === 'expected'
        ? 'passed'
        : test.outcome === 'flaky'
          ? 'flaky'
          : 'failed';
  const lastResult = test.results[test.results.length - 1];

  const record: ScenarioRecord = {
    title: test.title,
    area: featureAreaFromFile(test.location.file),
    status,
    file: test.location.file,
    line: test.location.line,
  };
  if (status === 'failed' && lastResult) {
    record.failedStep = findFailedGherkinStep(lastResult.steps);
    record.reasons = summarizeFailureReasons(toFakeTestResult(lastResult));
  }
  return record;
}

function extractReportData(htmlPath: string): { report: JsonReport; shards: Map<string, JsonShard> } {
  if (!fs.existsSync(htmlPath)) {
    throw new Error(`No HTML report found at ${htmlPath}`);
  }
  const html = fs.readFileSync(htmlPath, 'utf-8');
  const marker = 'data:application/zip;base64,';
  const markerIdx = html.indexOf(marker);
  if (markerIdx === -1) {
    throw new Error(`${htmlPath} doesn't look like a self-contained Playwright HTML report (no embedded report data found)`);
  }
  const start = markerIdx + marker.length;
  let end = start;
  while (end < html.length && html[end] !== '"' && html[end] !== "'") end++;
  const zipBuffer = Buffer.from(html.slice(start, end), 'base64');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nxt-pdf-rebuild-'));
  try {
    const zipPath = path.join(tmpDir, 'report.zip');
    fs.writeFileSync(zipPath, zipBuffer);
    execFileSync('powershell', [
      '-NoProfile',
      '-Command',
      `Expand-Archive -Path "${zipPath}" -DestinationPath "${tmpDir}" -Force`,
    ]);
    const report = JSON.parse(fs.readFileSync(path.join(tmpDir, 'report.json'), 'utf-8')) as JsonReport;
    const shards = new Map<string, JsonShard>();
    for (const file of report.files) {
      const shardPath = path.join(tmpDir, `${file.fileId}.json`);
      if (fs.existsSync(shardPath)) {
        shards.set(file.fileId, JSON.parse(fs.readFileSync(shardPath, 'utf-8')) as JsonShard);
      }
    }
    return { report, shards };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  const htmlPath = path.resolve(process.argv[2] ?? path.join(__dirname, 'reports', 'playwright-report', 'index.html'));
  console.log(`[Rebuild] Reading ${htmlPath}`);
  const { report, shards } = extractReportData(htmlPath);

  const byProject = new Map<string, ScenarioRecord[]>();
  let testCount = 0;
  for (const shard of shards.values()) {
    for (const test of shard.tests) {
      // Mirrors pdfReportReporter.ts's own live-run filter: the `setup`
      // project provisions role sessions, not Gherkin scenarios.
      if (test.projectName === 'setup') continue;
      const list = byProject.get(test.projectName) ?? [];
      list.push(toScenarioRecordFromJson(test));
      byProject.set(test.projectName, list);
      testCount++;
    }
  }

  if (byProject.size === 0) {
    throw new Error('No non-setup scenarios found in that HTML report - nothing to build a PDF from.');
  }

  const finishedAt = new Date(report.startTime + report.duration).toISOString();
  const store: Store = loadStore();
  for (const [project, scenarios] of byProject) {
    store[project] = { project, finishedAt, scenarios };
  }
  saveStore(store);

  console.log(
    `[Rebuild] Reconstructed ${testCount} scenario(s) across ${byProject.size} project(s): ${[...byProject.keys()].join(', ')}`
  );
  await renderPdf(store);
  console.log('[Rebuild] Done.');
}

main().catch((error) => {
  console.error(`[Rebuild] Failed: ${(error as Error).message}`);
  process.exitCode = 1;
});
