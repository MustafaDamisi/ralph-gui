/**
 * The reviewer agent: a read-only Claude run that judges one task's diff against its spec and
 * answers with a JSON verdict.
 */
import { buildClaudeArgs } from './claude.js';
import type { PromptTask } from './prompts.js';
import type { ReviewFinding, ReviewVerdict } from './review.js';

export const REVIEWER_TOOLS: readonly string[] = ['Read', 'Glob', 'Grep'];
export const DIFF_LIMIT = 60_000;

export interface ReviewerPromptInput {
  change: string;
  task: PromptTask;
  specPaths: string[];
  diff: string;
}

export function buildReviewerPrompt({ change, task, specPaths, diff }: ReviewerPromptInput): string {
  const truncated = diff.length > DIFF_LIMIT;
  return [
    `You are reviewing one task of the OpenSpec change "${change}". You cannot edit files or run commands; read files if you need more context.`,
    '',
    `## Task ${task.id}: ${task.title}`,
    task.body,
    '',
    '## Specs (read these)',
    ...specPaths.map((p) => `- ${p}`),
    '',
    '## How to judge',
    '- Judge ONLY whether the diff implements this task as the task text and the spec scenarios require.',
    '- The validators (tests, typecheck, lint, build) already passed; do not re-check style or formatting.',
    '- Use "high" for a requirement or scenario that is missing or wrong, "medium" for a real bug or a scenario without a meaningful test, "low" for minor suggestions.',
    '- Request changes only for high or medium problems.',
    '',
    `## Diff${truncated ? ` (diff truncated to the first ${DIFF_LIMIT} characters; read the files for the rest)` : ''}`,
    '```diff',
    truncated ? diff.slice(0, DIFF_LIMIT) : diff,
    '```',
    '',
    '## Answer format',
    'End your answer with exactly one fenced JSON block in this shape:',
    '```json',
    '{"verdict": "approve" | "changes_requested", "summary": "one sentence", "findings": [{"severity": "high" | "medium" | "low", "file": "path", "line": 12, "message": "what is wrong"}]}',
    '```',
    'Example: {"verdict": "approve", "summary": "Implements both scenarios with tests.", "findings": []}',
  ].join('\n');
}

export function buildReviewerArgs(prompt: string, { model, maxBudgetUsd }: { model?: string | undefined; maxBudgetUsd: number }): string[] {
  return buildClaudeArgs(prompt, { allowedTools: REVIEWER_TOOLS, ...(model ? { model } : {}) }, maxBudgetUsd);
}

const SEVERITIES = new Set(['high', 'medium', 'low']);

function lastJsonCandidate(text: string): string | undefined {
  const fenced = [...text.matchAll(/```json\s*([\s\S]*?)```/gi)];
  if (fenced.length > 0) return fenced[fenced.length - 1]![1];
  // Fall back to the last balanced {...} that mentions "verdict".
  for (let end = text.lastIndexOf('}'); end !== -1; end = text.lastIndexOf('}', end - 1)) {
    let depth = 0;
    for (let i = end; i >= 0; i--) {
      if (text[i] === '}') depth++;
      else if (text[i] === '{' && --depth === 0) {
        const candidate = text.slice(i, end + 1);
        if (candidate.includes('"verdict"')) return candidate;
        break;
      }
    }
  }
  return undefined;
}

export function parseVerdict(text: string | undefined): ReviewVerdict {
  const inconclusive = (summary: string): ReviewVerdict => ({ verdict: 'inconclusive', summary, findings: [] });
  if (!text) return inconclusive('The reviewer gave no answer');
  const candidate = lastJsonCandidate(text);
  if (!candidate) return inconclusive('No JSON verdict found in the reviewer answer');
  let raw: unknown;
  try {
    raw = JSON.parse(candidate);
  } catch {
    return inconclusive('The reviewer verdict is not valid JSON');
  }
  if (typeof raw !== 'object' || raw === null) return inconclusive('The reviewer verdict is not an object');
  const r = raw as Record<string, unknown>;
  if (r.verdict !== 'approve' && r.verdict !== 'changes_requested') return inconclusive(`Unknown verdict ${JSON.stringify(r.verdict)}`);
  const findings: ReviewFinding[] = [];
  for (const f of Array.isArray(r.findings) ? r.findings : []) {
    if (typeof f !== 'object' || f === null) continue;
    const x = f as Record<string, unknown>;
    if (typeof x.severity !== 'string' || !SEVERITIES.has(x.severity) || typeof x.message !== 'string' || x.message.trim() === '') continue;
    findings.push({
      severity: x.severity as ReviewFinding['severity'],
      message: x.message.trim(),
      ...(typeof x.file === 'string' && x.file !== '' ? { file: x.file } : {}),
      ...(typeof x.line === 'number' && Number.isInteger(x.line) ? { line: x.line } : {}),
    });
  }
  return { verdict: r.verdict, summary: typeof r.summary === 'string' ? r.summary : '', findings };
}

/** Only changes_requested with a high or medium finding blocks (in blocking mode). */
export function blocks(verdict: ReviewVerdict): boolean {
  return verdict.verdict === 'changes_requested' && verdict.findings.some((f) => f.severity !== 'low');
}

export function formatFindings(verdict: ReviewVerdict): string {
  return verdict.findings.map((f) => `- [${f.severity}] ${f.file ? `${f.file}${f.line !== undefined ? `:${f.line}` : ''}: ` : ''}${f.message}`).join('\n');
}
