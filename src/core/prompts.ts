import type { Validator } from './config.js';
import { languagePromptLine, type ProjectLanguage } from './language.js';
import { PLAN_PROCEDURE } from './templates/plan.js';

export const FAILURE_OUTPUT_LIMIT = 4000;

/** Added to every prompt to keep answers (and output tokens) short. */
export const TERSE_LINE =
  'Be terse. Do not explain your changes, do not write a summary, do not add preamble. Output code and test changes only, plus at most 3 lines if a decision needs explaining.';

export const SINGLE_TEST_LINE =
  'Run ONLY the single most relevant test for the files you changed. Do NOT run the full test suite, typecheck, lint, or build — the runner runs those after you finish.';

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
  /** The project language; adds one "Project language: …" line. */
  language?: ProjectLanguage;
  /** Run-only instructions from the Implement screen; never written to tasks.md. */
  extraInstructions?: string;
}

/** Keeps the last `limit` characters, which is where test failures usually are. */
export function tail(text: string, limit = FAILURE_OUTPUT_LIMIT): string {
  if (text.length <= limit) return text;
  return `...(truncated)\n${text.slice(text.length - limit)}`;
}

export function buildImplementPrompt(input: ImplementPromptInput): string {
  const { change, task, specPaths, validators, previousFailure, reviewerNote, reviewerFindings, language, extraInstructions } = input;
  const parts: string[] = [];
  parts.push(
    `You are implementing one task of the OpenSpec change "${change}" in this repository.`,
    '',
    `## Task ${task.id}: ${task.title}`,
  );
  const languageLine = languagePromptLine(language, validators);
  if (languageLine) parts.push(languageLine);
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
    '- The validators must pass when you finish. If the task asks for tests that can only pass after a later task, mark those tests skipped or todo with a one-line reason instead of leaving them failing.',
    `- ${SINGLE_TEST_LINE}`,
    `- ${TERSE_LINE}`,
    '',
    '## Validators (the runner runs these after you finish)',
  );
  if (validators.length === 0) {
    parts.push('No validator commands are configured.');
  } else {
    parts.push('These commands must all exit 0 for the task to pass. Do not run them yourself:');
    for (const v of validators) parts.push(`- ${v.id}: \`${v.command}\``);
  }
  if (extraInstructions && extraInstructions.trim() !== '') {
    parts.push('', '## Extra instructions for this run', extraInstructions.trim());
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

export interface ConflictPromptInput {
  change: string;
  task: PromptTask;
  /** Conflicted files (relative to the workspace root), still containing conflict markers. */
  files: string[];
  specPaths: string[];
  validators: Validator[];
}

/** Asks Claude to merge this task's earlier work with tasks that landed meanwhile, without redoing it. */
export function buildConflictPrompt({ change, task, files, specPaths, validators }: ConflictPromptInput): string {
  return [
    `You already implemented task ${task.id} of the OpenSpec change "${change}", but other tasks changed the same files meanwhile.`,
    'Your earlier changes have been re-applied on top of theirs. These files now contain git conflict markers:',
    ...files.map((f) => `- ${f}`),
    '',
    `## Task ${task.id}: ${task.title}`,
    task.body,
    '',
    '## What to do',
    '- Resolve each conflict so the file keeps the intent of both sides: your task and the changes that landed before it.',
    '- Remove every conflict marker (lines starting with <<<<<<<, ======= or >>>>>>>).',
    '- Do not redo the task from scratch and do not touch unrelated code.',
    '- Do NOT edit checkboxes in tasks.md.',
    `- ${SINGLE_TEST_LINE}`,
    `- ${TERSE_LINE}`,
    '',
    '## Specs',
    ...specPaths.map((p) => `- ${p}`),
    '',
    '## Validators (the runner runs these afterwards)',
    ...(validators.length > 0 ? validators.map((v) => `- ${v.id}: \`${v.command}\``) : ['No validator commands are configured.']),
  ].join('\n');
}

/** One short Claude call that writes a Conventional Commits message for the given diff. */
export function buildCommitMessagePrompt(diff: string): string {
  return [
    'Write a git commit message for the changes below.',
    '',
    '## Rules',
    '- Use Conventional Commits: `type(optional scope): subject`.',
    '- type is one of: feat, fix, docs, style, refactor, test, chore.',
    '- The subject line is at most 72 characters, imperative mood, no trailing period.',
    '- After a blank line, 2 to 6 bullet lines (`- ...`) saying what changed and why.',
    '- Do not mention AI, Claude or Ralph GUI.',
    '- Reply with ONLY the commit message: no preamble, no explanation, no code fences.',
    '',
    '## Changes',
    diff,
  ].join('\n');
}

/** The commit message from Claude's answer: trimmed, with surrounding code fences removed. */
export function parseCommitMessage(text: string | undefined): string {
  let t = (text ?? '').replace(/\r\n/g, '\n').trim();
  const fenced = /^```[a-z]*\n([\s\S]*?)\n?```$/i.exec(t);
  if (fenced) t = fenced[1]!.trim();
  return t;
}

export interface PlanPromptInput {
  idea: string;
  projectMd?: string;
}

export function buildPlanPrompt({ idea, projectMd }: PlanPromptInput): string {
  const parts = [PLAN_PROCEDURE, '', TERSE_LINE, '', '## The idea to plan', idea.trim()];
  if (projectMd && projectMd.trim() !== '') {
    parts.push('', '## openspec/project.md', projectMd.trim());
  }
  return parts.join('\n');
}
