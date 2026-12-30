import type { SkillFile, SkillTemplate } from '@yoke/contracts';

const file = (path: string, text: string, executable = false): SkillFile => ({
  path,
  executable,
  content: Buffer.from(text).toString('base64'),
});

/** Skills to start from. Development data has them too, so that the offline stack shows what they do. */
export const SKILL_TEMPLATES: readonly SkillTemplate[] = [
  {
    name: 'conventional-commit',
    content: {
      description: 'Writes a commit message in the Conventional Commits form from the staged changes.',
      whenToUse: 'Use when asked to commit, or to write or improve a commit message.',
      instructions: `# Write a conventional commit

1. Read what is staged: \`git diff --cached --stat\`, then \`git diff --cached\`. If nothing is staged, say so and
   ask what belongs in the commit. Do not stage everything by yourself.
2. Decide on one type. \`references/types.md\` lists them. If the changes need two types, propose two commits.
3. Take the scope from the part of the code that changed, in one word. Leave it out when there is no obvious one.
4. Write the subject as \`type(scope): what the commit does\`: imperative, lower case after the colon, no full
   stop, at most 72 characters.
5. Add a body only when the reason is not obvious from the subject. Say why, not how, in lines of at most
   100 characters.
6. Mark a change that breaks users with \`!\` before the colon and a \`BREAKING CHANGE:\` line at the end that
   says what they have to do.

Show the message before you commit, unless you were told to commit right away.`,
      files: [
        file(
          'references/types.md',
          `# Types

| Type       | For                                                        |
| ---------- | ---------------------------------------------------------- |
| \`feat\`     | Something users can do that they could not do before       |
| \`fix\`      | Something that did not work as it should                   |
| \`perf\`     | The same behaviour, faster or with less memory             |
| \`refactor\` | The same behaviour, in clearer code                        |
| \`test\`     | Only tests                                                 |
| \`docs\`     | Only documentation                                         |
| \`build\`    | Dependencies, packaging, continuous integration            |
| \`chore\`    | Whatever is left, which should be little                   |
`,
        ),
      ],
    },
  },
  {
    name: 'review-diff',
    content: {
      description: 'Reviews a diff for bugs and reports only what would go wrong in practice.',
      whenToUse: 'Use when asked to review changes, a branch, a commit or a pull request.',
      instructions: `# Review a diff for bugs

Find out which changes are meant. Without another hint, compare the branch with the one it started from:
\`git diff $(git merge-base HEAD origin/HEAD)...HEAD\`. Do not change any file.

For each changed part, read enough of the code around it to know who calls it and with what. Then look for:

- inputs that were not thought of: empty, missing, very large, twice, in another order;
- errors that are swallowed, and state that is left half changed when something fails;
- two things that run at the same time;
- access that is not checked, and text from outside that ends up in a command, a query or a page;
- callers that still expect the old behaviour, and tests that no longer test anything.

Before you report something, try to prove yourself wrong. Look for the check that already prevents it.

Report each finding with its file and line, what happens and with which input, and the smallest change that
fixes it. Put the worst first. Leave out matters of taste. If you find nothing, say so in one sentence, and
name what you could not check.`,
      files: [],
    },
  },
  {
    name: 'handover',
    content: {
      description: 'Summarises the work of this session so that somebody else can go on with it.',
      whenToUse: 'Use when asked for a hand-over, a summary of the session, or where things stand.',
      instructions: `# Summarise the session for a hand-over

Write for somebody who was not here and has five minutes. Use these headings, and leave out an empty one:

- **Goal:** what was asked for, in one or two sentences.
- **State:** what works now, and how you know. Say "not tested" where that is so.
- **Changes:** branches, commits, pull requests and the files that matter, each with a few words.
- **Decisions:** what was chosen, and why not the alternative.
- **Open:** what is left, the next step first. Name what is blocked, and by what.
- **Watch out:** what surprised you and would surprise the next person.

Check the facts with \`git status\` and \`git log\` instead of writing them from memory. Never copy a password,
a token or a key into the summary.`,
      files: [],
    },
  },
];
