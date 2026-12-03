/** Language names and messages with no Node imports, so the web UI can use them too. */

export type ProjectLanguage = 'node' | 'python' | 'go' | 'rust' | 'php' | 'java' | 'unknown';
/** Languages a user may set in `.ralph/config.json` (`unknown` is never stored). */
export const LANGUAGES = ['node', 'python', 'go', 'rust', 'php', 'java'] as const;
export type KnownLanguage = (typeof LANGUAGES)[number];

export const LANGUAGE_NAMES: Record<ProjectLanguage, string> = {
  node: 'Node',
  python: 'Python',
  go: 'Go',
  rust: 'Rust',
  php: 'PHP',
  java: 'Java',
  unknown: 'Unknown',
};

export interface DetectedLanguage {
  language: ProjectLanguage;
  /** The file that decided it. */
  marker?: string;
  /** Other languages with marker files (a monorepo); never used for validators. */
  alsoDetected: KnownLanguage[];
}

const NO_VALIDATOR_HINTS: Record<ProjectLanguage, string> = {
  node: 'add typecheck/test/lint/build scripts to package.json',
  python: 'add a pytest config (pytest.ini or [tool.pytest.ini_options] in pyproject.toml)',
  go: 'check that go.mod is at the repository root',
  rust: 'check that Cargo.toml is at the repository root',
  php: 'add phpunit.xml or a "test" script to composer.json',
  java: 'check that pom.xml or build.gradle is at the repository root',
  unknown: 'no package.json, pyproject.toml, go.mod, Cargo.toml, composer.json or pom.xml at the repository root',
};

/** "No validators found for Python: add a pytest config …, or set "validators" in .ralph/config.json." */
export function noValidatorsMessage(language: ProjectLanguage): string {
  const who = language === 'unknown' ? '' : ` for ${LANGUAGE_NAMES[language]}`;
  return `No validators found${who}: ${NO_VALIDATOR_HINTS[language]}, or set "validators" in .ralph/config.json.`;
}
