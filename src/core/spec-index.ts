import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

export interface SpecRequirement {
  name: string;
  scenarios: string[];
}

export interface SpecDetails {
  domain: string;
  purpose?: string;
  requirements: SpecRequirement[];
}

export interface SpecSummary {
  domain: string;
  purpose?: string;
  requirementCount: number;
  scenarioCount: number;
}

export class SpecNotFoundError extends Error {
  override name = 'SpecNotFoundError';
}

const SAFE_DOMAIN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function specsDir(root: string): string {
  return path.join(root, 'openspec', 'specs');
}

/** Parses requirement/scenario headings and the first line of `## Purpose`. */
export function parseSpec(domain: string, markdown: string): SpecDetails {
  const details: SpecDetails = { domain, requirements: [] };
  let inPurpose = false;
  let current: SpecRequirement | undefined;
  for (const raw of markdown.split(/\r?\n/)) {
    const line = raw.trimEnd();
    const req = /^### Requirement:\s*(.+)$/.exec(line);
    const scen = /^#### Scenario:\s*(.+)$/.exec(line);
    if (/^## Purpose\s*$/.test(line)) {
      inPurpose = true;
      continue;
    }
    if (inPurpose && line.trim() !== '') {
      if (!line.startsWith('#')) details.purpose = line.trim();
      inPurpose = false;
    }
    if (req) {
      current = { name: req[1]!.trim(), scenarios: [] };
      details.requirements.push(current);
    } else if (scen && current) {
      current.scenarios.push(scen[1]!.trim());
    }
  }
  return details;
}

export async function readSpec(root: string, domain: string): Promise<SpecDetails & { content: string }> {
  if (!SAFE_DOMAIN.test(domain) || domain.includes('..')) throw new SpecNotFoundError(`Spec not found: ${domain}`);
  let content: string;
  try {
    content = await readFile(path.join(specsDir(root), domain, 'spec.md'), 'utf8');
  } catch {
    throw new SpecNotFoundError(`Spec not found: ${domain}`);
  }
  return { ...parseSpec(domain, content), content };
}

/** One summary per `openspec/specs/<domain>/spec.md`, sorted by domain. */
export async function listSpecs(root: string): Promise<SpecSummary[]> {
  let entries;
  try {
    entries = await readdir(specsDir(root), { withFileTypes: true });
  } catch {
    return [];
  }
  const out: SpecSummary[] = [];
  for (const e of entries.filter((d) => d.isDirectory() && SAFE_DOMAIN.test(d.name)).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    try {
      const spec = await readSpec(root, e.name);
      const summary: SpecSummary = {
        domain: spec.domain,
        requirementCount: spec.requirements.length,
        scenarioCount: spec.requirements.reduce((n, r) => n + r.scenarios.length, 0),
      };
      if (spec.purpose) summary.purpose = spec.purpose;
      out.push(summary);
    } catch {
      // folder without spec.md
    }
  }
  return out;
}
