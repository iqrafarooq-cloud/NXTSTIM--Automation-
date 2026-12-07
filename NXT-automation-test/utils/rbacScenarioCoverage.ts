import * as fs from 'fs';
import * as path from 'path';
import { PERMISSION_CATEGORIES, SWEEPABLE_CATEGORIES, tripleKey } from './rolePermissionCatalogue';
import { HIGH_RISK_TOGGLE_KEYS, TOGGLE_CHECKS, type ToggleCheck } from './permissionToggleChecks';

/**
 * Keeps the RBAC feature files' `Examples` tables honest against the live
 * permission catalogue.
 *
 * ## Why a drift check rather than generation
 *
 * The whole point of breaking this area into one scenario per category is that
 * the Playwright report shows a named row per category, red or green, without a
 * reader opening an attachment. Playwright gets those rows from Gherkin
 * `Examples`, and Gherkin cannot read a TypeScript array — so the category list
 * is necessarily written out in the feature files, duplicating
 * PERMISSION_CATEGORIES.
 *
 * This repo already has the answer to that shape of problem: commit the data,
 * read the live source of truth, and FAIL ON DRIFT. `diffCatalogue()` does it
 * for the permission catalogue against the live panel; this does it for the
 * feature files against the catalogue. The alternative — generating the
 * `.feature` files from code — was rejected because a generated feature file is
 * no longer readable as the specification, which is most of what a feature file
 * is for here.
 *
 * What it catches, concretely: a category added to the app (the RBAC panel
 * gained "Security & Audit" as a 13th category mid-2026, so this is not
 * hypothetical) would otherwise get no scenario at all and the run would still
 * report a clean pass over the twelve it did know.
 */

const FEATURE_DIR = path.join(__dirname, '..', 'features', 'Serial', 'RBAC');
const CATEGORY_FEATURE = 'RBAC_Category_Permissions.feature';
const GRANULARITY_FEATURE = 'RBAC_Permission_Granularity.feature';

/** This category's high-risk permissions that have a real check. */
export function highRiskTargetsInCategory(category: string): ToggleCheck[] {
  return TOGGLE_CHECKS.filter(
    (entry) =>
      entry.category === category &&
      entry.check !== null &&
      HIGH_RISK_TOGGLE_KEYS.includes(tripleKey(entry))
  );
}

/**
 * The categories that earn a granularity scenario: those holding at least one
 * high-risk permission with an automatable check.
 *
 * A category whose high-risk toggles are ALL uncovered is deliberately excluded
 * — its scenario could only report `todo`, which is already reported by that
 * category's own revocation scenario. Adding one would spend a configuration to
 * learn nothing.
 */
export function categoriesWithGranularityScenarios(): string[] {
  return SWEEPABLE_CATEGORIES.filter((category) => highRiskTargetsInCategory(category).length > 0);
}

/**
 * The first column of every `Examples` row in a feature file.
 *
 * Deliberately a small hand-rolled reader rather than a Gherkin parser: the
 * tables this validates are single-column by construction, and pulling in a
 * parser to read eight lines would be the more surprising choice. The header row
 * (the first row after an `Examples:` line) is skipped, which is what makes
 * `| category |` not read as a category named "category".
 */
function examplesFirstColumn(file: string): string[] {
  const contents = fs.readFileSync(path.join(FEATURE_DIR, file), 'utf-8');
  const values: string[] = [];
  let inExamples = false;
  let seenHeader = false;
  for (const rawLine of contents.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (/^Examples:/i.test(line)) {
      inExamples = true;
      seenHeader = false;
      continue;
    }
    if (!inExamples) continue;
    if (!line.startsWith('|')) {
      // Any non-table line ends the table — a blank line, a comment, or the next
      // Scenario. Only a run of pipe rows belongs to the Examples block.
      if (line.length) inExamples = false;
      continue;
    }
    const cells = line
      .split('|')
      .slice(1, -1)
      .map((cell) => cell.trim());
    if (!seenHeader) {
      seenHeader = true;
      continue;
    }
    if (cells[0]) values.push(cells[0]);
  }
  return values;
}

/**
 * Every way the feature files and the catalogue can disagree, as reader-facing
 * lines. Empty when they agree.
 */
export function verifyScenarioCoverage(): string[] {
  const problems: string[] = [];

  const covered = examplesFirstColumn(CATEGORY_FEATURE);
  for (const category of SWEEPABLE_CATEGORIES) {
    if (!covered.includes(category)) {
      problems.push(
        `${CATEGORY_FEATURE} has no Examples row for the category "${category}" — it would never be revoked by any scenario`
      );
    }
  }
  for (const category of covered) {
    if (!PERMISSION_CATEGORIES.includes(category)) {
      problems.push(
        `${CATEGORY_FEATURE} has an Examples row for "${category}", which is not a category in the live catalogue`
      );
    } else if (!SWEEPABLE_CATEGORIES.includes(category)) {
      // "Full Access" is the only such category: it is a server-side override
      // that masks every per-category difference, so revoking it in a
      // leave-one-out configuration measures nothing.
      problems.push(
        `${CATEGORY_FEATURE} has an Examples row for "${category}", which is excluded from the sweepable ` +
          `set (see SWEEPABLE_CATEGORIES) and cannot be observed by a leave-one-out configuration`
      );
    }
  }

  const granularity = examplesFirstColumn(GRANULARITY_FEATURE);
  const expectGranularity = categoriesWithGranularityScenarios();
  for (const category of expectGranularity) {
    if (!granularity.includes(category)) {
      const names = highRiskTargetsInCategory(category)
        .map((entry) => entry.permission)
        .join(', ');
      problems.push(
        `${GRANULARITY_FEATURE} has no Examples row for "${category}", whose high-risk permissions ` +
          `(${names}) therefore get no leave-one-out configuration`
      );
    }
  }
  for (const category of granularity) {
    if (!expectGranularity.includes(category)) {
      problems.push(
        `${GRANULARITY_FEATURE} has an Examples row for "${category}", which holds no high-risk ` +
          `permission with an automatable check — that scenario can only observe nothing`
      );
    }
  }

  return problems;
}
