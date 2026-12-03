import { expect, test } from '@playwright/test';
import { DEMO_CHANGE, openRepo, tab, taskPill } from './helpers.js';

test('history: filter, detail, export', async ({ page, request }) => {
  await openRepo(request, DEMO_CHANGE);
  await page.goto('/');
  await tab(page, 'Implement');
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(taskPill(page, '1.2')).toHaveText(/done/);

  await tab(page, 'History');
  await page.getByRole('combobox', { name: 'Status' }).selectOption('completed');
  const row = page.locator('[data-testid^="run-"]').first();
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: /^Show run / }).click();
  const breakdown = page.getByRole('table', { name: 'Task breakdown' });
  await expect(breakdown).toContainText('1.1');
  await expect(breakdown).toContainText('1.2');
  await expect(page.getByRole('link', { name: 'Export CSV' })).toHaveAttribute('href', /\/api\/history\/export\?.*status=completed/);

  await page.getByRole('combobox', { name: 'Status' }).selectOption('blocked');
  await expect(page.getByText(/No runs match these filters/)).toBeVisible();
});
