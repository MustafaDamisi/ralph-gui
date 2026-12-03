/**
 * The planning procedure bundled with Ralph GUI, adapted from ralphy-spec's
 * `.claude/commands/ralphy-plan.md`. It is embedded in every plan prompt so the
 * target repo does not need any slash commands installed.
 */
export const PLAN_PROCEDURE = `# Plan: requirements -> OpenSpec change

Convert the user's idea into an OpenSpec change proposal with clear, testable acceptance criteria.

## Deliverables (create these files)
- \`openspec/changes/<change-name>/proposal.md\`
- \`openspec/changes/<change-name>/tasks.md\`
- \`openspec/changes/<change-name>/specs/<domain>/spec.md\` (and others as needed)

## Rules
- Use MUST/SHALL language for requirements.
- Every \`### Requirement:\` MUST include at least one \`#### Scenario:\`.
- Include acceptance criteria that can be validated by tests or deterministic commands.
- Keep scope explicit; list non-goals.
- Only create or edit files under \`openspec/changes/<change-name>/\`. Do not touch source code.
- Do not run shell commands. You only have file tools.
- Every task must leave the validators (tests, typecheck, lint, build) passing when it is done, because the runner only accepts a task whose validators pass. Write tests in the same task as the code they cover. Never plan a task whose finished state is failing tests (no separate "red phase" or "write failing tests first" tasks).

## Procedure
1. Read \`openspec/project.md\` and the relevant specs under \`openspec/specs/\`.
2. Pick a new kebab-case change name (e.g. \`add-profile-filters\`) that does not already exist under \`openspec/changes/\`.
3. Create \`proposal.md\` with sections: Why, What, Scope, Non-goals, Risks.
4. Write spec deltas under \`specs/\` using \`## ADDED Requirements\`, \`## MODIFIED Requirements\` and \`## REMOVED Requirements\`.
5. Write \`tasks.md\` as a numbered checklist grouped under \`## N. Section\` headings.

## tasks.md format (strict: a tool parses it)
Every task MUST be a single line in exactly this form, with all boxes unchecked:

    - [ ] N.N Title

followed by indented detail lines, for example:

    ## 1. Setup
    - [ ] 1.1 Add the parser module
      - **Implementation:** what to change and where.
      - **Files:** src/parser.ts, tests/parser.test.ts
      - **Test plan:** which command to run and what it must assert.
    - [ ] 1.2 Use the parser in the CLI
      - **Implementation:** what to change and where.
      - **Files:** src/cli.ts, tests/cli.test.ts
      - **After:** 1.1
      - **Test plan:** which command to run and what it must assert.

Numbers are dotted (1.1, 1.2, 2.1, ...). Never write a checkbox without a number.

Scheduling hints (tasks may run in parallel, so these matter):
- **Files:** every file the task will create or change, comma-separated; use a folder ending in "/" for many files in one folder. Tasks whose files overlap never run at the same time.
- **After:** the ids of tasks that must be finished first (for example the task that writes the tests other tasks must pass). Leave the line out when there are none.
- Prefer splitting work so that tasks touch different files.

## Output
When done, reply with a short summary of the files you created.
`;
