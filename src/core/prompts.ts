import type { Validator } from './config.js';
import { PLAN_PROCEDURE } from './templates/plan.js';

export const FAILURE_OUTPUT_LIMIT = 4000;

export interface PromptTask {
  id: string;
  title: string;
  body: string;
}

export interface ValidatorFailure {
  id: string;
  command?: string;
  output: string;
}

export interface ImplementPromptInput {
  change: string;
  task: PromptTask;
  /** Paths (relative to the repo root) of the change's proposal and spec deltas. */
  specPaths: string[];
  validators: Validator[];
  /** Failing validators from the previous attempt, for retries in loop mode. */
  previousFailure?: ValidatorFailure[];
  /** Note from a human reviewer when a task is retried from the Review tab. Included on every attempt. */
  reviewerNote?: string;
  /** Blocking findings from the reviewer agent on the previous attempt. */
  reviewerFindings?: string;
}

/** Keeps the last `limit` characters, which is where test failures usually are. */
export function tail(text: string, limit = FAILURE_OUTPUT_LIMIT): string {
  if (text.length <= limit) return text;
  return `...(truncated)\n${text.slice(text.length - limit)}`;
}

export function buildImplementPrompt(input: ImplementPromptInput): string {
  const { change, task, specPaths, validators, previousFailure, reviewerNote, reviewerFindings } = input;
  const parts: string[] = [];
  parts.push(
    `You are implementing one task of the OpenSpec change "${change}" in this repository.`,
    '',
    `## Task ${task.id}: ${task.title}`,
  );
  if (task.body.trim() !== '') parts.push(task.body);
  parts.push(
    '',
    '## Context',
    'Read these files first; they define the required behavior:',
    ...specPaths.map((p) => `- ${p}`),
    `- openspec/changes/${change}/tasks.md (the full task list, for context only)`,
    '',
    '## Rules',
    `- Implement only task ${task.id}. Keep the change small and test-backed.`,
    '- Do NOT edit checkboxes in tasks.md. The tool ticks the task itself once the validators pass.',
    '- Add or update tests for the behavior you implement.',
    '',
    '## Validators',
  );
  if (validators.length === 0) {
    parts.push('No validator commands are configured.');
  } else {
    parts.push('These commands must all exit 0 when you are done. Run them yourself before finishing:');
    for (const v of validators) parts.push(`- ${v.id}: \`${v.command}\``);
  }
  if (reviewerNote && reviewerNote.trim() !== '') {
    parts.push(
      '',
      '## Reviewer note',
      'A previous version of this task was rejected in review. Follow this note from the reviewer:',
      reviewerNote,
    );
  }
  if (reviewerFindings && reviewerFindings.trim() !== '') {
    parts.push('', '## Reviewer findings', 'A reviewer checked your previous attempt against the spec and asked for these changes:', reviewerFindings);
  }
  if (previousFailure && previousFailure.length > 0) {
    parts.push('', '## Previous attempt failed', 'Fix these failures. Validator output (last part):');
    for (const f of previousFailure) {
      parts.push('', `### ${f.id}${f.command ? ` (\`${f.command}\`)` : ''}`, '```', tail(f.output), '```');
    }
  }
  return parts.join('\n');
}

export interface PlanPromptInput {
  idea: string;
  projectMd?: string;
}

export function buildPlanPrompt({ idea, projectMd }: PlanPromptInput): string {
  const parts = [PLAN_PROCEDURE, '', '## The idea to plan', idea.trim()];
  if (projectMd && projectMd.trim() !== '') {
    parts.push('', '## openspec/project.md', projectMd.trim());
  }
  return parts.join('\n');
}
