import { expect, test } from '@playwright/test';
import { gitLog, openRepo, tab, taskPill } from './helpers.js';

test('init → plan → implement → review → merge', async ({ page, request }) => {
  const root = await openRepo(request);
  await page.goto('/');
  await page.getByRole('button', { name: 'Initialize OpenSpec' }).click();
  await expect(page.getByRole('tab', { name: /^Plan/ })).toBeVisible();
  // Like a user would: commit the files Initialize created, so runs start from a clean tree.
  await expect(async () => {
    const res = await request.post('/__e2e/commit', { data: { root, message: 'init openspec' } });
    expect(res.ok(), await res.text()).toBe(true);
  }).toPass();

  await tab(page, 'Plan');
  await page.getByPlaceholder(/Describe the change/).fill('Add a greeting');
  await page.getByRole('button', { name: 'Create plan' }).click();
  await expect(page.getByText(/Created add-greeting/)).toBeVisible();

  await tab(page, 'Implement');
  await expect(page.getByTestId('task-1.2')).toBeVisible();
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(taskPill(page, '1.1')).toHaveText(/done/);
  await expect(taskPill(page, '1.2')).toHaveText(/done/);

  await tab(page, 'Review');
  for (let i = 0; i < 2; i++) await page.getByRole('button', { name: 'Accept', exact: true }).and(page.locator(':enabled')).first().click();
  await page.getByRole('button', { name: /^Merge into main/ }).click();
  await expect(page.getByText(/Nothing to review/)).toBeVisible();

  const log = await gitLog(request, root, 'main');
  expect(log).toContain('ralph: 1.1 Write the greeting');
  expect(log).toContain('ralph: 1.2 Document the greeting');
});
