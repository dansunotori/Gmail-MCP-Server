# Roadmap

Work to implement, in order. Every change applies to the MCP tools and to the CLIs alike, the CLIs being required, not optional. An item leaves this file when its work is done.

Do not renumber. Numbers are unique. Bug and code fixes precede coding and test machinery.

<!-- highest item number: 68 -->

## 69. instruction files

Every instruction file here not verifiably written for humans, must be rewritten using writing-for-agents skill's strict rules. Do it in one go. This must be codified and enforced for future agents, too.

## 38. npm run field:trace names every surface that carries a result field

A request to confirm a result field across the server means checking by hand the MCP tool descriptions and output schemas in `src/tools.ts`, the CLI `--help` text in `src/cli/commands.ts`, the README command table, the code that sets the field and the tests that assert it. Add `scripts/field-trace.mjs`, run as `npm run field:trace -- <field>`, which reads the tracked files and prints, for that field, each MCP tool whose description or output schema names it, each CLI whose help names it, whether the README command table names it, each source line outside tests that sets it, and each test file that asserts it, and exits non-zero with the missing surfaces named when a tool or CLI that `src/cli/result-field-docs.test.ts` maps the field to does not document it. Describe it in `AGENTS.md`. Test the output for a field every surface carries and the failure for one a CLI's help leaves out.

## 40. npm run release:status reports whether a commit is pushed, passed CI on origin and is the build the linked CLIs run

A consumer asking whether a change is released and installed means checking by hand that the commit is on `origin/main`, that its CI run passed, and that the `gmail-*` links in `~/.local/bin` point at this checkout's `dist` built from that commit. Plain `gh run list` resolves to the `upstream` remote, so it lists another repository's runs. Add `scripts/release-status.mjs`, run as `npm run release:status -- [<rev>]` (`HEAD` when left out), which fetches `origin`, resolves the revision to a full hash, and prints one line each for: whether `origin/main` contains it; the conclusion of its CI runs on the `origin` repository, passed explicitly with `--repo` as `scripts/ci-watch.mjs` derives it from `origin`; and each CLI that `install-cli` links, naming where its link points and whether `dist` was built from that commit. Have `npm run build` (or `install-cli`) write the hash it built from into `dist`, so the script can compare it. Exit non-zero naming each part that fails. Describe it in `AGENTS.md`. Test it with a commit that is not on `origin/main`, with a CI run that failed, and with a link that points outside the checkout.

## 55. npm run impact runs GitNexus upstream impact on every function of a file in one command

Editing a file means an upstream `impact` call for each function the edit touches, each result read by hand for its risk and affected processes; a change to five functions in one file takes five calls. Add `scripts/impact.mjs`, run as `npm run impact -- <file> [<symbol>...]`, which runs `node .gitnexus/run.cjs impact <symbol> --direction upstream --repo .` for each named symbol, taking the one that file holds, or, with none named, for each function, method and class the index holds in the file, and prints one line per symbol with its risk, direct caller count and affected processes, then the highest risk among them. It exits non-zero naming a symbol the index does not find in the file, and on a result that is partial or truncated. Describe it in `AGENTS.md` beside the rule to run impact before editing. Test the output for a file holding two functions, the failure for a symbol the file does not hold, and the failure on a truncated result.

## 56. npm run mutate runs mutation testing on one file with its tests

Showing that a test catches a fault in the code it covers means editing that code by hand one mutation at a time, running the test file and reverting each edit. Add StrykerJS with its vitest runner as devDependencies and `scripts/mutate.mjs`, run as `npm run mutate -- <source-file> <test-file>`, which mutates only that source file, runs only that test file against each mutant, prints each mutant the test did not detect (Stryker's `Survived` and `NoCoverage` statuses alike) with its status, file, line and replacement and the mutation score, and exits non-zero when there is one, leaving the working copy unchanged. Describe it in `AGENTS.md` beside the testing rules. Test that it exits 0 on a small source file whose test kills every mutant, exits 1 naming the mutant on one whose test lets a mutant survive and on one whose test never reaches a mutated line, and leaves the files as they were.
