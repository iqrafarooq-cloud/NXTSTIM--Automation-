/**
 * Generation-only helper config, scoped to features/Parallel/MFA.
 *
 * Purpose: `npx bddgen --config configs/bddgen-mfa.config.ts` gives a clean exit-0
 * signal for the MFA area alone. The whole-suite run legitimately reports missing steps
 * from OTHER in-progress feature areas (see CLAUDE.md's "Deferred / not yet ported" and
 * the stub step files), which drowns out whether the MFA port itself resolves — this
 * config removes that noise without silencing it anywhere else.
 *
 * `outputDir` deliberately matches configs/playwright.config.ts, so the generated specs
 * land in `.features-gen/features/Parallel/MFA/` — the same place the full-suite
 * generation puts them, rather than in a separate folder that could go stale and be run
 * by mistake.
 *
 * NB the `features` glob below must track the real folder. When the suite was restructured
 * into features/Parallel/** and features/Serial/**, this glob still said `features/MFA/**`
 * and therefore matched NOTHING — and `bddgen` exits 0 on an empty match, so this config
 * reported a clean MFA signal while checking zero scenarios. A vacuous pass, which is the
 * one failure mode a config whose entire job is 'give a trustworthy exit code' must not have.
 *
 * NOT a run config: it defines no projects, baseURL, timeout or auth setup. To RUN just
 * the MFA scenarios, use the real config with a tag filter:
 *
 *   npm run gen
 *   npx playwright test --config configs/playwright.config.ts --project=chromium --grep @MFA
 */
import { defineConfig } from '@playwright/test';
import { defineBddConfig } from 'playwright-bdd';

const testDir = defineBddConfig({
  featuresRoot: '..',
  features: '../features/Parallel/MFA/**/*.feature',
  steps: ['../steps/**/*.ts', '../fixtures/**/*.ts'],
  outputDir: '../.features-gen',
});

export default defineConfig({ testDir });
