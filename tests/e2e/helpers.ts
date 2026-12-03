import { expect, type APIRequestContext, type Page } from '@playwright/test';

export const DEMO_CHANGE = {
  'openspec/project.md': '# Project\n',
  'openspec/changes/demo/proposal.md': '# Proposal: demo\n',
  'openspec/changes/demo/tasks.md': '## 1. Build\n- [ ] 1.1 First task\n- [ ] 1.2 Second task\n',
};

/** A fresh git repo (via the e2e control route), opened as the workspace. */
export async function openRepo(request: APIRequestContext, files: Record<string, string> = {}): Promise<string> {
  await request.post('/__e2e/claude', { data: { mode: 'ok' } });
  const { root } = (await (await request.post('/__e2e/repo', { data: { files } })).json()) as { root: string };
  const open = await request.post('/api/workspace/open', { data: { path: root } });
  expect(open.ok()).toBe(true);
  return root;
}

export async function tab(page: Page, name: string): Promise<void> {
  await page.getByRole('tab', { name: new RegExp(`^${name}`) }).click();
}

export async function gitLog(request: APIRequestContext, root: string, ...args: string[]): Promise<string> {
  return (await request.post('/__e2e/git', { data: { root, args: ['log', '--oneline', ...args] } })).text();
}

/** The status pill of a task row on Implement. */
export function taskPill(page: Page, id: string) {
  return page.getByTestId(`task-${id}`).locator('.pill');
}
