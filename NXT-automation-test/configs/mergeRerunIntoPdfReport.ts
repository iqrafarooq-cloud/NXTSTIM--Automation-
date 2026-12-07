/**
 * Folds a PARTIAL re-run's results back into reports/pdf-report-data.json and
 * re-renders the PDF, instead of letting that re-run replace the project's
 * whole record.
 *
 * WHY THIS EXISTS: PdfReportReporter's own `saveStore` replaces a project's
 * entry WHOLESALE (`store[project] = { ... scenarios }`), which is right for
 * `npm test` - a re-run of one project must not leave another project's stale
 * scenario names behind - and exactly wrong for the common triage loop of
 * "re-run only the scenarios that failed". Wired in, a 24-scenario re-run
 * turns a 587-scenario report into a 24-scenario one, silently discarding
 * every passing result the long run established. So a triage re-run is done
 * WITHOUT that reporter (`--reporter=list,json`) and merged here afterwards.
 *
 * Matching is BY (FILE, TITLE), not by file:line and not by title alone.
 *
 * Not by LINE, because a re-run's line numbers legitimately move when a
 * .feature file is edited between the two runs - which is the whole point of a
 * fix-then-re-run loop.
 *
 * Not by TITLE ALONE, and that one was measured rather than reasoned: a first
 * version keyed on title and silently turned a 587-row record into 577. This
 * suite has FIFTEEN scenarios whose recorded title is just "Example #1" ...
 * "Example #4" - playwright-bdd's fallback naming for some Scenario Outline
 * rows - spread across several feature files, so a title-keyed map merged rows
 * belonging to entirely different features into one and dropped the other
 * eleven. A merge that quietly deletes passing results is worse than no merge,
 * and the file makes the key unique. (Those "Example #N" titles are their own
 * report-quality problem - a reader cannot tell what they cover - but that
 * belongs to how the Outline rows are named, not here.)
 *
 * A (file, title) pair in the re-run that is not in the stored record is ADDED
 * rather than dropped - that is what a RENAMED scenario looks like from here -
 * and the addition is reported so the row under the old name can be pruned
 * deliberately rather than by accident.
 *
 * Usage:
 *   npx ts-node configs/mergeRerunIntoPdfReport.ts <results.json> [project]
 * where <results.json> is Playwright's own `json` reporter output and
 * `project` defaults to "chromium".
 */
import * as fs from 'fs';
import * as path from 'path';
import type { TestError, TestResult } from '@playwright/test/reporter';
import {
  featureAreaFromFile,
  loadStore,
  renderPdf,
  saveStore,
  summarizeFailureReasons,
  type ScenarioRecord,
  type ScenarioStatus,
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
interface JsonResult {
  status: string;
  errors?: TestError[];
  error?: TestError;
  stdout?: (string | { text?: string; buffer?: string })[];
  stderr?: (string | { text?: string; buffer?: string })[];
  steps?: JsonStep[];
  attachments?: JsonAttachment[];
  retry: number;
}
interface JsonTest {
  projectName: string;
  status: string;
  results: JsonResult[];
}
interface JsonSpec {
  title: string;
  file: string;
  line: number;
  tests: JsonTest[];
}
interface JsonSuite {
  title: string;
  file?: string;
  specs: JsonSpec[];
  suites?: JsonSuite[];
}
interface JsonReport {
  suites: JsonSuite[];
}

/** Playwright's json reporter records stdout as `{ text }` chunks; TestResult wants raw strings. */
function toChunks(raw: JsonResult['stdout']): (string | Buffer)[] {
  if (!raw) return [];
  return raw.map((chunk) => {
    if (typeof chunk === 'string') return chunk;
    if (chunk.text !== undefined) return chunk.text;
    if (chunk.buffer !== undefined) return Buffer.from(chunk.buffer, 'base64');
    return '';
  });
}

/**
 * Adapts one json-report result into the shape summarizeFailureReasons reads.
 * Only the fields it actually touches are populated - errors/error and the
 * stdout/stderr captures - so this deliberately casts rather than pretending
 * to build a whole TestResult.
 */
function toTestResult(result: JsonResult): TestResult {
  return {
    errors: result.errors ?? (result.error ? [result.error] : []),
    error: result.error,
    stdout: toChunks(result.stdout),
    stderr: toChunks(result.stderr),
  } as unknown as TestResult;
}

/** Mirrors PdfReportReporter's own mapping of an outcome onto the four report statuses. */
function toStatus(spec: JsonSpec, test: JsonTest): ScenarioStatus {
  if (test.status === 'skipped') return 'skipped';
  if (test.status === 'expected') return 'passed';
  if (test.status === 'flaky') return 'flaky';
  return 'failed';
}

function findFailedStepTitle(steps: JsonStep[] | undefined): string | undefined {
  for (const step of steps ?? []) {
    const nested = findFailedStepTitle(step.steps);
    if (nested) return nested;
    if (step.error) return step.title;
  }
  return undefined;
}

function collectSpecs(suites: JsonSuite[], out: JsonSpec[] = []): JsonSpec[] {
  for (const suite of suites) {
    out.push(...(suite.specs ?? []));
    if (suite.suites) collectSpecs(suite.suites, out);
  }
  return out;
}

function main(): Promise<void> {
  const [resultsPath, projectArg] = process.argv.slice(2);
  if (!resultsPath) {
    throw new Error('Usage: npx ts-node configs/mergeRerunIntoPdfReport.ts <results.json> [project]');
  }
  const project = projectArg ?? 'chromium';
  const report = JSON.parse(fs.readFileSync(path.resolve(resultsPath), 'utf-8')) as JsonReport;

  const rerun: ScenarioRecord[] = [];
  for (const spec of collectSpecs(report.suites)) {
    for (const test of spec.tests) {
      if (test.projectName !== project) continue;
      // The attempt that DECIDED the outcome, matching PdfReportReporter's own
      // "retries overwrite the earlier attempt" rule.
      const deciding = test.results[test.results.length - 1];
      const status = toStatus(spec, test);
      const record: ScenarioRecord = {
        title: spec.title,
        area: featureAreaFromFile(spec.file),
        status,
        file: spec.file,
        line: spec.line,
      };
      if (status === 'failed' && deciding) {
        record.failedStep = findFailedStepTitle(deciding.steps);
        record.reasons = summarizeFailureReasons(toTestResult(deciding));
      }
      rerun.push(record);
    }
  }

  const store = loadStore();
  const existing = store[project];
  if (!existing) {
    throw new Error(
      `reports/pdf-report-data.json holds no entry for project "${project}", so there is nothing to merge into. ` +
        `Run the suite with PdfReportReporter wired in first, or use configs/rebuildPdfFromHtmlReport.ts.`
    );
  }

  // UPDATE IN PLACE, and never build the output from a Map.
  //
  // NOT EVEN (file, title) IS UNIQUE - measured on this repo's own record, and
  // it is why a keyed Map is abandoned rather than re-keyed:
  // Patient_AddProgram.feature.spec.js holds TWO Scenario Outlines that each
  // emit rows titled "Example #1" / "#2" / "#3", so that one file accounts for
  // three colliding pairs. Adding `line` to the key would be unique today and
  // wrong tomorrow, because a re-run's lines move as soon as a .feature file is
  // edited - which is exactly the loop this script exists for.
  //
  // So: match a re-run row to stored rows by (file, title); replace the single
  // match when there is one, disambiguate by nearest `line` when there are
  // several, and APPEND when there are none. The stored array is only ever
  // written THROUGH, never rebuilt, so no row can be dropped by construction -
  // and the count assertion below proves that rather than trusting it.
  // Compared from the `features/` segment onward, NOT as raw paths - the two
  // sides genuinely disagree about shape and a raw comparison silently matches
  // nothing. PdfReportReporter records Playwright's `test.location.file`, which
  // is ABSOLUTE
  // ("C:\...\.features-gen\features\Parallel\Reports\Reports.feature.spec.js"),
  // while the json reporter emits paths RELATIVE to its rootDir
  // ("features/Parallel/Reports/Reports.feature.spec.js"). Measured: a merge
  // keyed on the raw strings reported "0 updated, 9 added" and appended
  // duplicate rows beside the failures it was supposed to replace - which the
  // "added" counter is there to make visible rather than silent.
  //
  // Matching on a `features` path SEGMENT (never the substring) is the same rule
  // featureAreaFromFile uses, and it is what keeps ".features-gen" from being
  // mistaken for the folder itself.
  const norm = (file: string) => {
    const segments = file.replace(/\\/g, '/').split('/');
    const idx = segments.lastIndexOf('features');
    return (idx === -1 ? segments : segments.slice(idx)).join('/');
  };
  const scenarios = [...existing.scenarios];
  const before = scenarios.length;
  let updated = 0;
  let added = 0;
  let disambiguated = 0;
  for (const record of rerun) {
    const candidates = scenarios
      .map((scenario, index) => ({ scenario, index }))
      .filter(({ scenario }) => norm(scenario.file) === norm(record.file) && scenario.title === record.title);
    if (candidates.length === 0) {
      scenarios.push(record);
      added += 1;
      continue;
    }
    let target = candidates[0];
    if (candidates.length > 1) {
      target = candidates.reduce((best, next) =>
        Math.abs(next.scenario.line - record.line) < Math.abs(best.scenario.line - record.line) ? next : best
      );
      disambiguated += 1;
    }
    scenarios[target.index] = record;
    updated += 1;
  }

  store[project] = {
    project,
    // The merged record's "as of" is the re-run's, because that is the most
    // recent measurement it contains - the PDF prints it per project so a
    // reader can see the record is a merge of two moments.
    finishedAt: new Date().toISOString(),
    scenarios,
  };
  if (scenarios.length !== before + added) {
    throw new Error(
      `Merge arithmetic does not hold: ${before} stored + ${added} added should be ${before + added}, ` +
        `got ${scenarios.length}. Refusing to write a record that lost rows.`
    );
  }
  saveStore(store);

  const counts = store[project].scenarios.reduce<Record<string, number>>((acc, s) => {
    acc[s.status] = (acc[s.status] ?? 0) + 1;
    return acc;
  }, {});
  console.log(
    `[Merge] project "${project}": ${updated} scenario(s) updated from the re-run, ${added} added, ` +
      `${store[project].scenarios.length} total. Now: ${JSON.stringify(counts)}`
  );
  if (disambiguated > 0) {
    console.log(
      `[Merge] ${disambiguated} re-run row(s) matched several stored rows sharing one (file, title) and were ` +
        `resolved by nearest line - the "Example #N" Scenario Outline titles are why (see this file's header).`
    );
  }
  if (added > 0) {
    console.log(
      `[Merge] NOTE: ${added} re-run scenario(s) had no stored row (a renamed scenario looks like this). ` +
        `The row under the OLD name is still in the report - prune it deliberately if so.`
    );
  }

  return renderPdf(store).then(() => {
    console.log('[Merge] reports/Test-Summary-Report.pdf re-rendered.');
  });
}

main().catch((error) => {
  console.error(`[Merge] failed: ${(error as Error).message}`);
  process.exit(1);
});
