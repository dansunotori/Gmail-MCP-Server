# Roadmap

Work to implement, in order. Every change applies to the MCP tools and to the CLIs alike, the CLIs being required, not optional. An item leaves this file when its work is done.

Do not renumber. Numbers are unique. Bug and code fixes precede coding and test machinery.

<!-- highest item number: 57 -->

## 35. npm run verify resumes from a named step

A step of `npm run verify` that fails for a reason outside the change, such as the GitNexus worker failing to start in `graph:check` straight after the test suite, means running the full suite again, or the remaining steps one by one by hand. Make `scripts/verify.mjs` take `--from <step>`, running `STEPS` from that step to the end and refusing a step `STEPS` does not hold with the list of steps, and make its failure line name the command that resumes from the failed step (`npm run verify -- --from graph:check`). Describe it in the `npm run verify` sentence of `AGENTS.md`. Test that `--from` runs only that step and those after it, that an unknown step is refused with the steps listed, and that the failure line names the resume command.

## 38. npm run field:trace names every surface that carries a result field

A request to confirm a result field across the server means checking by hand the MCP tool descriptions and output schemas in `src/tools.ts`, the CLI `--help` text in `src/cli/commands.ts`, the README command table, the code that sets the field and the tests that assert it. Add `scripts/field-trace.mjs`, run as `npm run field:trace -- <field>`, which reads the tracked files and prints, for that field, each MCP tool whose description or output schema names it, each CLI whose help names it, whether the README command table names it, each source line outside tests that sets it, and each test file that asserts it, and exits non-zero with the missing surfaces named when a tool or CLI that `src/cli/result-field-docs.test.ts` maps the field to does not document it. Describe it in `AGENTS.md`. Test the output for a field every surface carries and the failure for one a CLI's help leaves out.

## 39. A check refuses hand-written HTML parsing in src

HTML is converted only by libraries (`html-to-text` for text, `turndown` for Markdown); a regular expression that matches tags or character references in source code is a hand-written parser. Add `scripts/check-html-parsing.mjs`, run as `npm run html-parsing:check` in CI and in `npm run verify` beside the other quick checks, which reads every tracked `src/**/*.ts` file outside tests and fails, naming each file and line, on a regular expression literal or `new RegExp` string that matches an HTML tag (`<[^>`, `<\/`, `<br`, `<a\s`, `<style`, `<script` and the like) or a character reference (`&#`, `&(?:`, `&[A-Za-z`). Describe it in `AGENTS.md`. Test that it passes on the current tree, fails on a file holding `.replace(/<[^>]+>/g, ' ')` with that file and line named, and passes on a test file holding the same line.

## 40. npm run release:status reports whether a commit is pushed, passed CI on origin and is the build the linked CLIs run

A consumer asking whether a change is released and installed means checking by hand that the commit is on `origin/main`, that its CI run passed, and that the `gmail-*` links in `~/.local/bin` point at this checkout's `dist` built from that commit. Plain `gh run list` resolves to the `upstream` remote, so it lists another repository's runs. Add `scripts/release-status.mjs`, run as `npm run release:status -- [<rev>]` (`HEAD` when left out), which fetches `origin`, resolves the revision to a full hash, and prints one line each for: whether `origin/main` contains it; the conclusion of its CI runs on the `origin` repository, passed explicitly with `--repo` as `scripts/ci-watch.mjs` derives it from `origin`; and each CLI that `install-cli` links, naming where its link points and whether `dist` was built from that commit. Have `npm run build` (or `install-cli`) write the hash it built from into `dist`, so the script can compare it. Exit non-zero naming each part that fails. Describe it in `AGENTS.md`. Test it with a commit that is not on `origin/main`, with a CI run that failed, and with a link that points outside the checkout.

## 51. One Markdown reader for the documentation tests, used by the command-list parity test too

`src/cli/result-field-docs.test.ts` reads the README's command table and the CLI spec's `###` sections with unified, `remark-parse`, `remark-gfm` and the unist utilities. `src/cli/command-list-parity.test.ts` reads the same command table, and the spec's bin table, with its own `tableRows`, which splits lines on `|` and finds the table by its header line. Its negative case also finds the README row it removes by its raw `| \`` prefix. A row padded, commented or inside a fenced example therefore reads differently in the two tests. Move `parse`, `readmeRows` and `specSections` into one test-support module beside `src/attachment-text/test-fixtures.ts`, with a reader for any GFM table found by its header cells, and have both tests use it, `tableRows` going. Run the parity test's negative cases on a small document the test holds, as `src/cli/result-field-docs.test.ts` does, instead of editing a raw line of the real README. Keep both tests passing, and add to the parity test a case where a padded row and a row inside a fenced example leave the commands it reads unchanged.

## 52. A check refuses hand-written Markdown parsing in code that reads the repository's Markdown files

Markdown is read only by a parser (unified with `remark-parse` and `remark-gfm`, or `mdast-util-from-markdown`); a regular expression or string test over Markdown structure in code that reads the repository's Markdown is a hand-written parser. Add `scripts/check-markdown-parsing.mjs`, run as `npm run markdown-parsing:check` in CI and in `npm run verify` beside the other quick checks.

It covers two kinds of tracked `.ts` and `.mjs` file:
- every file that loads a `.md` file, by a literal path or one built from a constant or a helper's argument, as `read('README.md')` in `src/cli/command-list-parity.test.ts` builds `path.join(root, file)` for `readFileSync`;
- every file such a file imports to parse Markdown text, such as item 51's shared reader.

It fails, naming each file and line, on any of these:
- a regular expression literal or `new RegExp` string that matches a heading (`^#`, `^ {0,3}#`), a table row (`^\|`, `^\s*\|`), a fence (three backticks or tildes) or an HTML comment (`<!--`);
- a `startsWith` or `endsWith` call whose argument opens with `#`, `|` or a fence.

Code there that matches source text by design is listed in the check, each entry naming the file, the rule and the reason, and the check fails on an entry whose rule is gone. Before writing the list, read each rule the first run reports. One that reads a parsed document's structure moves onto the parse, its tests kept passing. One that reads something else stays, with its reason:
- `highestNumberIn` in `scripts/import-prompts.mjs` counts every `## N.` heading line and highest-number comment line of the roadmap and of each committed version, a fenced example's included, by design: an item number may be skipped but never given twice, and the comment `roadmap:close` raises and the staged roadmap check reads is always among them; its tests that recover a deleted item's number, a number a merge resolution brought in, a reservation after a byte-order mark and a number a fenced example shows stay;
- the heading rewrite in `scripts/import-prompts.mjs` tells an ATX heading from a setext one by its source, which the parsed node does not record; its exact-output test for both spellings stays.

Describe the check in `AGENTS.md`. Test that it passes on the tree once item 51 is done, and that it fails, naming the file and line, in three cases:
- a file reading `README.md` through a `read` helper as the parity test does, holding `line.startsWith('| ')`;
- a file reading it that holds `/^#{2,3} /`;
- a module such a file imports that holds the same lines.

Test that it passes on a file holding them that reads no `.md` file and is imported by none that does, and that it fails on a listed entry whose rule is gone from its file.

## 55. npm run impact runs GitNexus upstream impact on every function of a file in one command

Editing a file means an upstream `impact` call for each function the edit touches, each result read by hand for its risk and affected processes; a change to five functions in one file takes five calls. Add `scripts/impact.mjs`, run as `npm run impact -- <file> [<symbol>...]`, which runs `node .gitnexus/run.cjs impact <symbol> --direction upstream --repo .` for each named symbol, taking the one that file holds, or, with none named, for each function, method and class the index holds in the file, and prints one line per symbol with its risk, direct caller count and affected processes, then the highest risk among them. It exits non-zero naming a symbol the index does not find in the file, and on a result that is partial or truncated. Describe it in `AGENTS.md` beside the rule to run impact before editing. Test the output for a file holding two functions, the failure for a symbol the file does not hold, and the failure on a truncated result.

## 56. npm run mutate runs mutation testing on one file with its tests

Showing that a test catches a fault in the code it covers means editing that code by hand one mutation at a time, running the test file and reverting each edit. Add StrykerJS with its vitest runner as devDependencies and `scripts/mutate.mjs`, run as `npm run mutate -- <source-file> <test-file>`, which mutates only that source file, runs only that test file against each mutant, prints each mutant the test did not detect (Stryker's `Survived` and `NoCoverage` statuses alike) with its status, file, line and replacement and the mutation score, and exits non-zero when there is one, leaving the working copy unchanged. Describe it in `AGENTS.md` beside the testing rules. Test that it exits 0 on a small source file whose test kills every mutant, exits 1 naming the mutant on one whose test lets a mutant survive and on one whose test never reaches a mutated line, and leaves the files as they were.

## 58. check-roadmap refuses an item record the prompt readers cannot read as one file name

`recordedNames` in `scripts/prompt-sources.mjs` reads an item's record, the paragraph that comes first after its heading, only as `Source: ` followed by a code span, and takes the file name CommonMark reads from that span. A record it cannot read that way is quietly passed over, and the prompt it means is imported again. Two cases: a paragraph that opens with `Source:` but holds no code span straight after it (`Source: gmail-example.md`), and a span closed early by a backtick in the file name, so that more of the name follows the span with no space or punctuation between (`Source: \`gmail-a\`b.md\``). Have `scripts/check-roadmap.mjs` (CI, the Write and Edit hook and the staged commit check) refuse an item whose opening paragraph opens with `Source:` in either of those cases, naming the line, reading items with `itemHeadingsOf` in `scripts/roadmap-items.mjs` and the record by the same rule as `recordedNames`. Test that it refuses both cases and passes, as the readers do, a record written by `sourceLine` (longer delimiters around a name holding backticks), a span that wraps onto a second line, a record directly under its heading, a record with a note after its span, and a final item with an empty body that `npm run roadmap:add` leaves at the end of the file.

## 59. A test holds the parser-free script modules to Node built-ins and other parser-free modules

`scripts/prompt-sources.mjs` and `scripts/roadmap-items.mjs` must not import `mdast-util-from-markdown` or any other package. `prompts-pending` passes in a parser it finds for the script, the checkout or the main checkout, so it can still run in a linked worktree that has no `node_modules`. Only their header comments say so. Add a test that parses the import statements of each module named in one list in the test, follows its relative imports, and fails naming the module and the specifier when any of them imports something other than a `node:` or bare Node built-in or another listed module.

## 60. import-prompts reads the highest-number comment with the shared HIGHEST_COMMENT pattern

`highestNumberIn` in `scripts/import-prompts.mjs` matches `<!-- highest item number: N -->` lines with its own regular expression, apart from `HIGHEST_COMMENT` in `scripts/roadmap-items.mjs`, which `roadmap-close` and `check-roadmap` read the comment with. The two read the same lines, but they can drift apart on what a comment line is, for instance on a byte-order mark or a line ending. Build `highestNumberIn`'s match of every comment line from `HIGHEST_COMMENT`'s pattern with the global flag, keeping the `## N.` heading lines it also counts. Behaviour stays the same, and the existing `importPrompts` and `roadmap-add` tests are the check.

## 61. check-roadmap numbers the lines of its findings by every line ending CommonMark reads

`scripts/check-roadmap.mjs` numbers the lines of its findings in two places, and both count only `\n`: `lineAt`, for headings without a number of their own, and the line table in `findCompletionLanguage`, for words that report finished work. The parser that finds both reads a lone `\r` as a line ending too, so in a roadmap whose lines end in `\r` every finding names line 1. `findCompletionLanguage` also slices the raw text with the parser's offsets, which leave out a leading byte-order mark, so in a roadmap that opens with one, the code spans it blanks out sit one character off. Number lines in one helper both findings use, counting `\r\n`, `\r` and `\n` each as one line ending, and move the offsets past a leading byte-order mark as `itemHeadingsOf` in `scripts/roadmap-items.mjs` does. Test it through `runHook` with a Write whose lines end in `\r`, holding a heading without an item number on line 3 and a word reporting finished work on line 5, expecting the findings to name lines 3 and 5. Test also a roadmap that opens with a byte-order mark and holds a word reporting finished work just after a code span, which is found, and one inside a code span, which is not.

## 62. The recordedNames comment states the record rule without the blank-line argument

The comment on `recordedNames` in `scripts/prompt-sources.mjs` says every item ROADMAP.md has held has a blank line after its heading line, so no record sits after a title continued under its heading. An ATX heading is one line by CommonMark's own rule, so a title never continues under it, and the readers take a record that sits directly under its heading (tested in `scripts/import-prompts.test.ts`). Rewrite the comment to state the rule as the code keeps it: the record is the first block after the heading, a paragraph opening with `Source: ` and a code span, wherever it starts. This is a comment-only change.
