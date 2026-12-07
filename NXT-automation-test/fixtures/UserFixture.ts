import { test as base } from 'playwright-bdd';
import type { BrowserContext } from '@playwright/test';
import { UsersPage } from '../pages/UsersPage';
import { installAppAssetCache } from '../utils/appAssetCache';

type UserFixtures = {
  usersPage: UsersPage;
  // A clean, unauthenticated context for a suite-created custom-role user who
  // acts on OTHER users (ReactivateAccount.feature's acting-user outline).
  // Same shape as RbacFixture's qaUserContext: requested lazily, so scenarios
  // that never use it never open it, and closed with the scenario.
  actingUserContext: BrowserContext;
};

export const test = base.extend<UserFixtures>({
  usersPage: async ({ page }, use) => {
    await use(new UsersPage(page));
  },
  actingUserContext: async ({ browser, baseURL }, use) => {
    const context = await browser.newContext({ baseURL });
    await installAppAssetCache(context, baseURL);
    await use(context);
    await context.close();
  },
});
