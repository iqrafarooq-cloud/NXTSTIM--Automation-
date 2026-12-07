import { test as base } from 'playwright-bdd';
import { ClinicPage } from '../pages/ClinicPage';

type ClinicFixtures = {
  clinicPage: ClinicPage;
};

export const test = base.extend<ClinicFixtures>({
  clinicPage: async ({ page }, use) => {
    await use(new ClinicPage(page));
  },
});
