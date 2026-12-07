import { test as base } from 'playwright-bdd';
import { RolePage } from '../pages/RolePage';

type RoleFixtures = {
  rolePage: RolePage;
};

export const test = base.extend<RoleFixtures>({
  rolePage: async ({ page }, use) => {
    await use(new RolePage(page));
  },
});
