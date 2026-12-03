import { expect, test } from '@playwright/test';
import { DEMO_CHANGE, openRepo, tab, taskPill } from './helpers.js';

test('a task whose validator keeps failing ends blocked', async ({ page, request }) => {
  await openRepo(request, {
    ...DEMO_CHANGE,
    '.ralph/config.json': JSON.stringify({ maxAttemptsPerTask: 2, validators: [{ id: 'test', command: 'node -e "process.exit(1)"' }] }),
  });
  await page.goto('/');
  await tab(page, 'Implement');
  await page.getByRole('radio', { name: 'Loop until green' }).check();
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(taskPill(page, '1.1')).toHaveText(/blocked/);
  await expect(page.locator('.stats .pill')).toHaveText(/blocked/);
  // The run stops: the second task never starts.
  await expect(taskPill(page, '1.2')).toHaveText(/open/);
});
