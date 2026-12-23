import { defineConfig } from 'vitest/config';

// Worktrees are other checkouts of this repository: their tests are not this tree's, and running
// both copies at once races them on shared temporary files.
const exclude = ['dist/**', 'node_modules/**', '.claude/worktrees/**', '.worktrees/**'];

// The shell-per-line tests of graph-check.test.ts run past their limit while verify.test.ts starts
// its npm processes, so graph-check.test.ts runs alone once every other file, verify.test.ts
// among them, has run in parallel.
const SEPARATE = 'scripts/graph-check.test.ts';

export default defineConfig({
  test: {
    exclude,
    projects: [
      { extends: true, test: { name: 'suite', exclude: [...exclude, SEPARATE], sequence: { groupOrder: 0 } } },
      { extends: true, test: { name: 'graph-check', include: [SEPARATE], sequence: { groupOrder: 1 } } },
    ],
  },
});
