# Roadmap

Work to implement, in order. Every change applies to the MCP tools and to the CLIs alike, the CLIs being required, not optional. An item leaves this file when its work is done.

Do not renumber. Numbers are unique. Bug and code fixes precede coding and test machinery.

<!-- highest item number: 50 -->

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

## 43. One body-part predicate in message-body.ts shared by walk and alternativesOf

`walk` and `alternativesOf` in `src/message-body.ts` each decide on their own which parts are body text (a `text/plain` or `text/html` part with no filename) and how an inline one is decoded, and `alternativesOf` falls back to `''` for a deferred part it finds in neither outcome map. If the two rules drift, an `alternatives` item can read `''` with no `error` where `body` and `htmlBody` read the part differently. Move the rule into one exported `isBodyPart(part)` used by both, and have `alternativesOf` read a part's text from the decoded segments `extractWithSegments` already produces, keyed by part, instead of decoding it again. The `resolveMessageBody` alternatives tests in `src/message-body.test.ts` already check one HTML part through both `htmlBody` and its item, and a named `text/html` part left out of its item and listed in `attachments`; add to that named-part test the assertion that `htmlBody` leaves it out too, and keep both tests passing through the change.

## 45. A test fails when the README and CLI spec do not name exactly the commands whose help has Result fields sections

The README paragraph and the CLI spec bullet that describe the `Result fields` sections each list, by hand, the commands that have them and the files `gmail-batch-fetch-window` describes. A check that parses that prose cannot be made reliable: wrapping, opening words, list commas, indentation and comments each break it. Move the inventory to where `src/cli/result-field-docs.test.ts` already reads a command instead:
- name each command's headings, verbatim in backticks, in its README command-table row and in its `### <command>` section of the CLI spec;
- cut the README paragraph and the spec bullet to the line format, naming no command or file, and say a `Result fields of <file>:` section exists for each file a command's row or section names one for.

Then add a check over the commands' own help. For each command in `COMMANDS`, the `Result fields…` headings named in its row and section must equal the headings its help prints, and a row or section that names headings for a name not in `COMMANDS` is a gap. Read the documents as a reader sees them: parse them as CommonMark with GFM tables (`mdast-util-from-markdown` with `micromark-extension-gfm-table` and `mdast-util-gfm-table`, added as devDependencies), drop raw HTML, comments included, and cut each table row to its header's cell count, as GFM drops the cells past it. Then:
- take rows from the body of a table headed `Command | MCP tool | Prints`, each named by the first word of the code span its first cell opens with;
- take sections from top-level `###` headings of one word, each running to the next heading of level three or above;
- count a heading as named only by a code span whose content, a line break read as a space, is the heading, outside code blocks;
- check every row and section of a command on its own, so that a second one cannot hide a gap.

Have the existing field check use the same rows and sections, each on its own, code blocks in a section included, as a JSON example there names fields to a reader.

Run the cases on small documents the test holds, a command table and command sections for two commands with literal headings and a literal field, each case changing a literal line of them, so that no case depends on how the real documents are written. Check the real documents unchanged against the real help, and empty documents against the real help, which must give a gap for every heading it prints. Cover:
- a removed row or section, one hidden in a comment, and the rows of a table without its delimiter row;
- a heading left out, shown in a double-backtick span, spaced differently, in a cell GFM drops, or under a heading whose text is not the command;
- a stale heading in a second row or section placed after the valid one;
- a heading named for a command whose help prints none, or for a name that is no command;
- a padded cell, a comment before the command, a closed, indented or commented heading, a heading broken across lines and a prose heading, which must pass;
- decoys inside fenced examples, indented, unclosed or holding a comment opener, which must not count;
- a field dropped from a row, from a second section placed after the valid one, or left only in a comment or a dropped cell, and a field named only in a code example, which must pass.

Assert only the command and heading each gap names, without order, and for a field only the command, the field and the place.
