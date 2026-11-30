# Gmail MCP Server

## Branch Workflow
Single branch: work lands on `main` directly, and CI must pass after every push: `npm run ci:watch` watches the CI runs of the pushed `HEAD` to the end and exits with their result; `npm run ci:watch -- --quiet` shows no progress and prints only each run's verdict line, with the failed steps of a run that failed. With or without `--quiet`, a failed run's verdict line is followed by the last 60 lines of `gh run view <id> --repo <repo> --log-failed`. `npm run push` (`scripts/push.mjs`) does both from the main checkout: it refuses unless the checkout is on `main` with no uncommitted changes (another session's included), then runs `git push origin main` and `npm run ci:watch -- --quiet`, stopping at the first failing step with its exit code. `scripts/ci-gate.mjs` holds agents to it as this project's Stop hook: a turn cannot end while `HEAD`'s branch has commits not pushed to origin, pushed `HEAD` has no CI run, its runs are still going after seven minutes, any of them failed, or `git` or `gh` cannot answer; the message names the failed steps and the commands that read, rerun or fix them, and the gate keeps blocking until that is resolved. As the SessionStart hook it puts the same findings in a new session's context. Before each commit run `npm run verify`: it runs `npm run lockfile:lint`, `npm run ignored:check`, `npm run roadmap:check`, `npm run duplicates:check`, `npm run typecheck`, `npm test`, `npm run audit` (the `npm audit --audit-level=high` CI runs), `npm run graph:check` and `npm run install-cli` in that order, the quick checks before the test suite, and stops at the first failure, naming it. The ignored-file check (`scripts/check-ignored.mjs`, also in CI) fails on a tracked file that `.gitignore` matches, naming it and the `git rm --cached <path>` that untracks it, and on a non-comment line `.gitignore` repeats. `npm run graph:check` (`scripts/graph-check.mjs`) is the GitNexus pre-commit check: it refreshes the index with `analyze --index-only`, counts the nodes with an empty id (an incremental refresh can keep them, and `impact` then walks upstream from all of them at once, rating unrelated changes CRITICAL), rebuilds the index once with `analyze --index-only --force --no-parse-cache` when there are any and fails naming the count when any remain, then runs `detect-changes --scope all`, printing the output of the index builds and counts only when one fails so a passing check ends in the risk level and changed symbols; when the risk level is `high` or `critical` it queries the `STEP_IN_PROCESS` edges of each flow `detect-changes` lists and prints the steps of each process holding that label apart, in order with their files, naming a flow the query does not find, a query that fails and a flow listing it cannot read, without changing the exit code; it fails on a partial or capped result, on output it does not recognise, and when the local `.gitnexus/run.cjs` is missing. It reads tracked files only, so stage a new file before it. In a linked worktree `npm run verify` passes as in the main checkout: `graph:check` runs the main checkout's `.gitnexus/run.cjs` against the worktree, and `install-cli` builds, leaves the CLI links with the main checkout and says so in one line, still failing on a link that points into neither checkout. A branch from a worktree lands with `npm run land -- <branch>` (`scripts/land.mjs`), run from the main checkout: it refuses unless the checkout is on `main` with no uncommitted changes (another session's included), fetches, refuses a branch that is not a fast-forward of `origin/main` (naming the `git rebase origin/main` to run in its worktree), fast-forwards `main` to it, runs `npm ci` when `package-lock.json` changed, then `npm run verify` and the push and watch `npm run push` runs (`scripts/main-steps.mjs` holds the steps both share), stopping at the first failing step with its exit code. See `.claude/skills/pr-review-sop/SKILL.md` for full SOP.

The agent owns every uncommitted change in the main checkout, whoever made it. When `npm run push` or `npm run land` refuses over uncommitted changes, the agent commits them (after `npm run verify`, dropping only edits that change nothing, such as a duplicated line) and pushes, without asking the user.

## No Duplicated Code
`scripts/check-duplicates.mjs` refuses duplicated code: jscpd, pinned in `devDependencies`, reads every file git's index lists whose extension or name `.jscpd.json` maps to a format (code, tests, scripts, configuration, shell and Dockerfiles; documents and `package-lock.json` are left out), with the thresholds that file sets. It runs in CI and in `npm run verify` (`npm run duplicates:check`), and as this project's PreToolUse hook on every `git commit` run through Claude Code, which reads what the commit records (the staged blobs for a plain commit, so a file staged in part is checked as it is staged, and the working copy for `commit -a`; `npm run duplicates:check` reads the working copy), refuses a commit that names paths, picks hunks (`--include`, `--only`, `--patch`, `--interactive`, `--pathspec-from-file`, `--fixup=reword:`) or uses an option it does not read (an abbreviation included) with a request to stage the change instead, and denies the commit while what it records holds a clone, listing each clone's two ranges in the reason; jscpd's full report is `tmp/jscpd/jscpd-report.json`. A clone is removed by moving the repeated code into one place both sides use, never by raising the thresholds or ignoring the file.

## Testing: Matt Pocock's TDD Skill Only
Every test in this repository is written strictly by Matt Pocock's `tdd` skill (`mattpocock-skills:tdd`; in a harness without it, follow the same rules as stated here). Every other testing approach and skill is banned, including superpowers `test-driven-development` and tests written after the code.
- Before any test is written, the seams under test (the public interfaces where behaviour is observed) are written down and confirmed with the user. No test is written at an unconfirmed seam.
- Red before green, in vertical slices: one seam, one failing test, then only the code that makes it pass, then the next test. Never all the tests first.
- Tests verify behaviour through public interfaces, never internals: no mocked internal collaborators, no private functions, no call-count or call-order assertions, no verifying through a side channel. Mocks stand only at system boundaries (the Gmail API, time, randomness, the file system when needed).
- Expected values come from an independent source (a known literal, a worked example, the spec), never recomputed the way the code computes them.
- Refactoring is not part of the red → green loop; it belongs to review.

## PR & Issue Review
Mandatory security audit on every PR before presenting. See `.claude/skills/pr-review-sop/SKILL.md`.

## CLI Result Fields
To confirm a field of a Gmail CLI's output, read it from the command's help with `npm run --silent help:fields -- <command> [<field>]` (`scripts/help-fields.mjs`) rather than parsing the `Result fields` sections by hand. It reads them with `readResultSections` in `src/cli/common.ts`, the reader `src/cli/commands.test.ts` checks the help with, and prints `{section: {field: {type, meaning}}}`, or with `<field>` `{section: {type, meaning}}` for every section that has it; it exits 1 naming each section it read when none has the field, and 2 on a usage error or a name that is not in `COMMANDS`, refused before anything runs. `--silent` keeps npm's banner off the JSON. It imports the build and runs the command's entry in it, `dist/cli/<command>.js`, with node, so it needs only `npm run build`.

## Roadmap
`ROADMAP.md` lists work still to do; an item leaves it when its work is done, with `npm run roadmap:close -- <n>` (`scripts/roadmap-close.mjs`), which removes the `## <n>.` section up to the next `## ` heading, leaves the other items' numbers as they are and raises the `<!-- highest item number: N -->` comment before the first item to `<n>` when it is lower, refusing with the headings it found when there is no item `<n>` or a heading does not hold a number of its own; items keep their numbers for good, and their order, not their numbers, sets the order of work. `scripts/check-roadmap.mjs` refuses wording that reports finished work there and a `## ` heading that holds no item number or repeats one, in CI (`npm run roadmap:check`), as this project's PreToolUse hook on edits to the file, and on every `git commit` run through Claude Code against the target repository's staged and working copies, refusing a commit that is not one plain `git [-c name=value] [-C dir] commit` command (both hooks in `.claude/settings.json`; `npm run roadmap:check:staged` runs the staged check by hand); the staged check also refuses a staged `ROADMAP.md` that drops a `## N.` item the working copy or `HEAD` holds while its highest-number comment records less than `N`, naming the item and `npm run roadmap:close -- <N>`. Prompts written for this server elsewhere (`gmail-*.md`) are added with `node scripts/import-prompts.mjs <prompts-dir>`, which skips any prompt imported before, and any prompt whose file a commit message on the `main` branch ends with as a `Prompt: <file>` token, the file name written whole with nothing after it (a commit that carries out a prompt without importing it, as when a peer session sends the request as a message, ends its message with that token), and numbers each new item above every item number `ROADMAP.md` holds, its highest-number comment records or its git history ever held, so a closed item's number, committed or not, is never given to another. Any other item is added with `npm run roadmap:add -- "<title>"` (`scripts/roadmap-add.mjs`), which numbers it the same way, appends `## <n>. <title>` with an empty body to write under and prints `<n>`, refusing an empty title.

## No Changelogs, History, Reports or Self-Praise in the Repository
Every file and code comment describes the code as it is now. Git history records how it got there; chat and PR comments carry reports.
- No changelogs: no "added", "fixed", "new", "now", "updated" or version notes, and no CHANGELOG file.
- No history: no "previously", "used to", "no longer", "originally", "ported from", "kept for compatibility", dates of changes, or issue, PR or commit references describing past work. A comment never names a past bug; it states the constraint the code keeps.
- No reports: no live-check results, test counts, audit findings or "verified" or "done" notes. A finished roadmap item is deleted, never marked done. Results go to the user in chat, or to a PR comment.
- No self-praise: no "powerful", "robust", "comprehensive", "seamless", "enhanced" or similar.
- When behaviour changes, rewrite the passage that describes it so it states the new behaviour; never append a note about the change. A roadmap item or prompt that asks for a "changed" note is satisfied by describing the current behaviour.
- Commit messages are the place for what changed and why.

<!-- gitnexus:start -->
# GitNexus — Code Intelligence

This project is indexed by GitNexus as **Gmail-MCP-Server**.

> Index stale? Run `node .gitnexus/run.cjs analyze --index-only` from the project root — it auto-selects an available runner. No `.gitnexus/run.cjs` yet? Bootstrap with `npx`, `bunx`, or `pnpm dlx` — e.g. `bunx gitnexus@latest analyze` (npm 11 npx crash; #1939).

## Always Do

- **MUST run impact before editing.** Use `impact({target: "symbolName", direction: "upstream"})` or `node .gitnexus/run.cjs impact "symbolName" --direction upstream --repo .`; report callers, processes, and risk. Never substitute grep for graph analysis.
- **MUST analyze graph changes before committing.** Use `detect_changes({scope: "all"})` (MCP) or `node .gitnexus/run.cjs detect-changes --scope all --repo .` (CLI fallback). `partial: true` or `truncated: true` is not a clean check — a zero means unseen, not unaffected; re-run it. For regression review: `detect_changes({scope: "compare", base_ref: "main"})` or `node .gitnexus/run.cjs detect-changes --scope compare --base-ref "main" --repo .`.
- MUST warn on HIGH/CRITICAL `risk` pre-edit; never use `riskSharedAxes` to waive a HIGH/CRITICAL `risk` warning. Compare File/symbol: MCP File omits axes; Graph-RAG expands File.
- **MUST treat `risk: UNKNOWN` as unresolved, not as low.** An empty caller set is not evidence the symbol is unused — it can also mean the callers are not resolvable by the index (plain-object property access, dynamic dispatch, cross-language calls). `impact` pairs `UNKNOWN` with a `riskNote` saying so. Confirm with a text search before treating the symbol as safe to change or delete; do not proceed on the strength of a zero.
- **MUST use `query({search_query: "concept"})` for concepts/flows, `context({name: "symbolName"})` for a named symbol, or `impact` for blast radius, on read-only callers, dependencies, imports, or execution flow.** Graph first; text search only for empty/`UNKNOWN`/literals.
- For security review, `explain({target: "fileOrSymbol"})` lists taint findings (source→sink flows; needs `analyze --pdg`).

## Never Do

- NEVER edit a function, class, or method before MCP/CLI impact analysis.
- NEVER ignore HIGH or CRITICAL risk warnings from impact analysis, and never read `UNKNOWN` as an all-clear — it means the walk could not answer, which is the one verdict that requires confirming by other means.
- NEVER rename symbols with find-and-replace — use `rename` which understands the call graph.
- NEVER commit before MCP/CLI graph change analysis.

## Resources

| Resource | Use for |
| --- | --- |
| `gitnexus://repo/Gmail-MCP-Server/context` | Codebase overview, check index freshness |
| `gitnexus://repo/Gmail-MCP-Server/clusters` | All functional areas |
| `gitnexus://repo/Gmail-MCP-Server/processes` | All execution flows |
| `gitnexus://repo/Gmail-MCP-Server/process/{name}` | Step-by-step execution trace |

## CLI

| Task | Read this skill file |
| --- | --- |
| Understand architecture / "How does X work?" | `.claude/skills/gitnexus-exploring/SKILL.md` |
| Blast radius / "What breaks if I change X?" | `.claude/skills/gitnexus-impact-analysis/SKILL.md` |
| Trace bugs / "Why is X failing?" | `.claude/skills/gitnexus-debugging/SKILL.md` |
| Rename / extract / split / refactor | `.claude/skills/gitnexus-refactoring/SKILL.md` |
| Tools, resources, schema reference | `.claude/skills/gitnexus-guide/SKILL.md` |
| Index, status, clean, wiki CLI commands | `.claude/skills/gitnexus-cli/SKILL.md` |

<!-- gitnexus:end -->

GitNexus generates `.claude/skills/gitnexus/` locally. The directory is intentionally untracked; when it is absent, use installed user-level GitNexus skills or the CLI and MCP commands above.
