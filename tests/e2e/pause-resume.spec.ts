import { expect, test } from '@playwright/test';
import { DEMO_CHANGE, openRepo, tab, taskPill } from './helpers.js';

test('pause now, then resume from the banner', async ({ page, request }) => {
  await openRepo(request, DEMO_CHANGE);
  await request.post('/__e2e/claude', { data: { mode: 'hang' } });
  await page.goto('/');
  await tab(page, 'Implement');
  await page.getByRole('radio', { name: 'Loop until green' }).check();
  await page.getByRole('button', { name: 'Run', exact: true }).click();

  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  await expect(page.getByText('Pausing after the current attempt…')).toBeVisible();
  await page.getByRole('button', { name: 'Pause now' }).click();
  await expect(page.getByText(/Run of demo is paused/)).toBeVisible();

  await request.post('/__e2e/claude', { data: { mode: 'ok' } });
  await page.getByRole('button', { name: 'Resume' }).click();
  await expect(taskPill(page, '1.1')).toHaveText(/done/);
  await expect(taskPill(page, '1.2')).toHaveText(/done/);
  await expect(page.getByText(/Run of demo is paused/)).toHaveCount(0);
});
