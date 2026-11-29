# Roadmap

Work to implement, in order. Every change applies to the MCP tools and to the CLIs alike, the CLIs being required, not optional. An item leaves this file when its work is done.

Do not renumber. Numbers are unique. Bug and code fixes precede coding and test machinery.

<!-- highest item number: 50 -->

## 53. resolveMessageBody chooses its body with selectBody

`selectBody` in `src/message-body.ts` is described as the body every tool that returns one chooses, and `src/read-tools.ts` and `src/email-export.ts` call it, but `resolveMessageBody` sets `body` with its own expression, `bodySource === 'text' ? parts.text.trim() : htmlToText(parts.html)`. The two rules differ: `resolveMessageBody` trims a plain body and `selectBody` does not, so a plain part with leading or trailing whitespace reads one way in `body` from `resolveMessageBody` and another from `selectBody`. Have `resolveMessageBody` take its body from `selectBody(parts.text, parts.html, 'convert-html')`, and settle in `selectBody` whether a plain body is trimmed, after reading which tools and CLIs deliver each rule's output, so every tool gives the same body for the same message. Test at `resolveMessageBody` and `selectBody` that a plain part with surrounding whitespace gives the same body through both.

## 54. extractMessageParts and walk's own text and HTML joins go, resolveMessageBody being the one reader of a payload's parts

`extractMessageParts` in `src/message-body.ts` is called only by its tests in `src/message-body.test.ts`. `walk` appends each inline body part to `out.text` and `out.html`, but `resolveMessageBody` overwrites both with `joinInOrder`, so those appends are read only through `extractMessageParts`. Remove `extractMessageParts` and the appends in `walk`, leaving `joinInOrder` the one place a payload's text and HTML are joined, and move the cases its tests cover (deferred body parts, attachments by `attachmentId`, a named inline part as an attachment, text and HTML joined in tree order, a missing payload) onto `resolveMessageBody`, keeping each case.

## 36. One reader for the blob batch output that check-duplicates and check-roadmap parse

`writeStagedFiles` in `scripts/check-duplicates.mjs` and `headRoadmap` in `scripts/check-roadmap.mjs` each parse `git cat-file --batch` output by hand: the `<sha> <type> <size>` header, the content of that size and the `missing` answer. Move the parsing into one function in `scripts/script-support.mjs` that takes the output buffer and returns each object's type and content, or `missing`, in input order, and use it from both. Test it with a found blob holding multi-byte text, a missing object and two blobs in one output.

## 35. npm run verify resumes from a named step

A step of `npm run verify` that fails for a reason outside the change, such as the GitNexus worker failing to start in `graph:check` straight after the test suite, means running the full suite again, or the remaining steps one by one by hand. Make `scripts/verify.mjs` take `--from <step>`, running `STEPS` from that step to the end and refusing a step `STEPS` does not hold with the list of steps, and make its failure line name the command that resumes from the failed step (`npm run verify -- --from graph:check`). Describe it in the `npm run verify` sentence of `AGENTS.md`. Test that `--from` runs only that step and those after it, that an unknown step is refused with the steps listed, and that the failure line names the resume command.

## 38. npm run field:trace names every surface that carries a result field

A request to confirm a result field across the server means checking by hand the MCP tool descriptions and output schemas in `src/tools.ts`, the CLI `--help` text in `src/cli/commands.ts`, the README command table, the code that sets the field and the tests that assert it. Add `scripts/field-trace.mjs`, run as `npm run field:trace -- <field>`, which reads the tracked files and prints, for that field, each MCP tool whose description or output schema names it, each CLI whose help names it, whether the README command table names it, each source line outside tests that sets it, and each test file that asserts it, and exits non-zero with the missing surfaces named when a tool or CLI that `src/cli/result-field-docs.test.ts` maps the field to does not document it. Describe it in `AGENTS.md`. Test the output for a field every surface carries and the failure for one a CLI's help leaves out.

## 39. A check refuses hand-written HTML parsing in src

HTML is converted only by libraries (`html-to-text` for text, `turndown` for Markdown); a regular expression that matches tags or character references in source code is a hand-written parser. Add `scripts/check-html-parsing.mjs`, run as `npm run html-parsing:check` in CI and in `npm run verify` beside the other quick checks, which reads every tracked `src/**/*.ts` file outside tests and fails, naming each file and line, on a regular expression literal or `new RegExp` string that matches an HTML tag (`<[^>`, `<\/`, `<br`, `<a\s`, `<style`, `<script` and the like) or a character reference (`&#`, `&(?:`, `&[A-Za-z`). Describe it in `AGENTS.md`. Test that it passes on the current tree, fails on a file holding `.replace(/<[^>]+>/g, ' ')` with that file and line named, and passes on a test file holding the same line.

## 40. npm run release:status reports whether a commit is pushed, passed CI on origin and is the build the linked CLIs run

A consumer asking whether a change is released and installed means checking by hand that the commit is on `origin/main`, that its CI run passed, and that the `gmail-*` links in `~/.local/bin` point at this checkout's `dist` built from that commit. Plain `gh run list` resolves to the `upstream` remote, so it lists another repository's runs. Add `scripts/release-status.mjs`, run as `npm run release:status -- [<rev>]` (`HEAD` when left out), which fetches `origin`, resolves the revision to a full hash, and prints one line each for: whether `origin/main` contains it; the conclusion of its CI runs on the `origin` repository, passed explicitly with `--repo` as `scripts/ci-watch.mjs` derives it from `origin`; and each CLI that `install-cli` links, naming where its link points and whether `dist` was built from that commit. Have `npm run build` (or `install-cli`) write the hash it built from into `dist`, so the script can compare it. Exit non-zero naming each part that fails. Describe it in `AGENTS.md`. Test it with a commit that is not on `origin/main`, with a CI run that failed, and with a link that points outside the checkout.

## 41. import-prompts skips a prompt whose file a commit on main names, so a prompt whose work lands without import is never added as new work

A peer session can send a prompt's request as a message, and its work then lands without the prompt ever passing through `ROADMAP.md`. `scripts/import-prompts.mjs` skips a prompt only when its `Source:` line is or was in `ROADMAP.md`, so such a prompt (`gmail-alternative-parts.md` is one: `alternatives` is in the code, yet its Source line has never been in the roadmap) is imported as new work. Have the importer also skip a prompt whose file name a commit message on `main` carries as a `Prompt: <file>` token, found with `git log -F --grep`, and describe the token in `AGENTS.md` beside the import command so a commit that carries out a prompt directly names it. The commit on `main` that adds this item carries `Prompt: gmail-alternative-parts.md`, so that prompt is the first one recorded this way. Test that a prompt named by such a commit is skipped, that a prompt named only in an unrelated commit's prose without the token is still imported, and that the importer stays idempotent; check on the live repository that the importer and item 42's list both leave `gmail-alternative-parts.md` out.

## 42. npm run prompts:pending lists the gmail prompts neither imported nor named by a commit, and the SessionStart hook puts that list in a new session's context

A session that loses a peer's request (an editor restart drops the conversation) has to find the prompt file by hand among dozens in the prompts directory. Add `scripts/prompts-pending.mjs`, run as `npm run prompts:pending -- <prompts-dir>`, which reuses `importPrompts`' rules (and item 41's `Prompt:` token) without writing anything and prints each `gmail-*.md` prompt that is neither imported nor named by such a commit, with its title line and modification time, or `no pending prompts`. With no argument the script reads `../figaro-pa-predecessor/docs/prompts` taken relative to the main checkout's root (so a linked worktree reads the same directory), held as one constant in the script; document that default in `AGENTS.md` beside the import command. Have the project's SessionStart hook run it with no argument and put its output in a new session's context when that directory exists, saying nothing when it does not. Test it with an imported prompt, a prompt named by a `Prompt:` commit, a pending prompt, the default directory read from a linked worktree, and a missing directory.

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
- `highestNumberInRoadmapHistory` in `scripts/import-prompts.mjs` reads `git log -p` diffs, whose `-## 2. Item` lines are patch text, not a document; its test that recovers a deleted item's number stays;
- the heading rewrite in `scripts/import-prompts.mjs` tells an ATX heading from a setext one by its source, which the parsed node does not record; its exact-output test for both spellings stays.

Describe the check in `AGENTS.md`. Test that it passes on the tree once item 51 is done, and that it fails, naming the file and line, in three cases:
- a file reading `README.md` through a `read` helper as the parity test does, holding `line.startsWith('| ')`;
- a file reading it that holds `/^#{2,3} /`;
- a module such a file imports that holds the same lines.

Test that it passes on a file holding them that reads no `.md` file and is imported by none that does, and that it fails on a listed entry whose rule is gone from its file.

## 55. npm run impact runs GitNexus upstream impact on every function of a file in one command

Editing a file means an upstream `impact` call for each function the edit touches, each result read by hand for its risk and affected processes; a change to five functions in one file takes five calls. Add `scripts/impact.mjs`, run as `npm run impact -- <file> [<symbol>...]`, which runs `node .gitnexus/run.cjs impact <symbol> --direction upstream --repo .` for each named symbol, taking the one that file holds, or, with none named, for each function, method and class the index holds in the file, and prints one line per symbol with its risk, direct caller count and affected processes, then the highest risk among them. It exits non-zero naming a symbol the index does not find in the file, and on a result that is partial or truncated. Describe it in `AGENTS.md` beside the rule to run impact before editing. Test the output for a file holding two functions, the failure for a symbol the file does not hold, and the failure on a truncated result.
