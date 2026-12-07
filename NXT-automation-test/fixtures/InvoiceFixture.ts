import { test as base } from 'playwright-bdd';
import { InvoicePage } from '../pages/InvoicePage';

type InvoiceFixtures = {
  invoicePage: InvoicePage;
};

export const test = base.extend<InvoiceFixtures>({
  invoicePage: async ({ page }, use) => {
    await use(new InvoicePage(page));
  },
});
