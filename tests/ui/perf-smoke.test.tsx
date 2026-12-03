import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { ChangeInfo } from '../../web/src/api.js';
import { ImplementScreen } from '../../web/src/screens/ImplementScreen.js';
import { makeApi, workspace } from './helpers.js';

afterEach(cleanup);

describe('Performance smoke (UI)', () => {
  it('renders Implement with 200 tasks in under a second', async () => {
    const tasks = Array.from({ length: 200 }, (_, i) => ({
      id: `${Math.floor(i / 20) + 1}.${(i % 20) + 1}`,
      title: `Task number ${i + 1}`,
      done: i % 3 === 0,
      line: i,
      body: '  - **Test plan:** it works',
      section: `${Math.floor(i / 20) + 1}. Section`,
    }));
    const change: ChangeInfo = { name: 'big', proposal: '# P', tasksMd: '', tasks, specs: [] };
    const { api } = makeApi({ 'GET /api/changes/big': change });
    const started = performance.now();
    render(<ImplementScreen api={api} change="big" config={workspace().config} />);
    await screen.findByTestId('task-10.20');
    expect(performance.now() - started).toBeLessThan(1000);
    expect(screen.getAllByRole('checkbox', { name: /^Select / })).toHaveLength(200);
  });
});
