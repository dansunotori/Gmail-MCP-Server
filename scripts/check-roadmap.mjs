#!/usr/bin/env node
// Refuses text reporting finished work in ROADMAP.md, which holds open items only (AGENTS.md:
// no changelogs, history or reports in the repository): a word list over the file's prose, code
// blocks and inline code spans not checked. Also refuses a `## ` heading that holds no item
// number, holds one roadmap:close cannot close (zero, or written with a leading zero) or repeats one, an item's `Source:` record the prompt readers cannot read as one file
// name (itemRecords in prompt-sources), and a staged ROADMAP.md that drops an item the working copy or HEAD
// holds without its highest-number comment recording the item's number, as roadmap:close does,
// so that number is never given to another item.
//
//   node scripts/check-roadmap.mjs [file]   check the file (default ROADMAP.md); exit 1 on a finding
//   node scripts/check-roadmap.mjs --hook   Claude Code PreToolUse hook: reads the Write/Edit
//                                           payload on stdin and denies a change to ROADMAP.md
//                                           whose result fails
//   node scripts/check-roadmap.mjs --staged check the ROADMAP.md staged for commit, for a git
//                                           pre-commit hook; exit 1 on a finding
//   node scripts/check-roadmap.mjs --commit-hook  Claude Code PreToolUse hook on Bash: denies a
//                                           git commit while its repository's staged or working
//                                           ROADMAP.md fails
//
// A check of a file or of the staged copy prints each finding on stderr; with --json it prints
// them on stdout instead, as one JSON array of { file, copy, line, kind, text } with the same exit
// code: line is null for a finding about a whole copy; copy is null for a check of a file and,
// with --staged, the copy the finding is about (staged, working or HEAD); kind is finished-work,
// numbering, source-record, unreadable (a file or a copy that cannot be read) or dropped-item, which also
// carries heldBy, the copy holding the item; text is the line stderr gives without the option.
import fs from 'fs';
import path from 'path';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { answerHook, readCommit, unreadableCommit } from './commit-hook.mjs';
import { itemRecords } from './prompt-sources.mjs';
import { itemHeadings, numberingProblems, recordedHighest } from './roadmap-close.mjs';
import { processIo, readBatch, runDirectly } from './script-support.mjs';

const ROADMAP = 'ROADMAP.md';
const RULE = `${ROADMAP} lists open work only, each item under a "## N." heading holding a number of its own, from 1 without a leading zero`;

const PATTERNS = [
  /\bfixed\b/gi,
  /\bshipped\b/gi,
  /\blanded\b/gi,
  /\bmerged\b/gi,
  /\bresolved\b/gi,
  /(?<!\bnot (?:yet )?)\bimplemented\b/gi,
  /(?<!\bfor )\bnow\b/gi,
  /\bno longer\b/gi,
  /\bpreviously\b/gi,
  /\[[xX]\]/g,
  /~~[^~]+~~/g,
  // Status markers, matched in capitals only: lower-case "done when" and "complete the flow"
  // describe open work.
  /\*\*Done:\*\*/g,
  /✅/g,
  /\b(?:COMPLETE|DONE|MITIGATED|RESOLVED)\b/g,
];

// Blocks whose source is prose: their raw text, emphasis and bracket markers included, is what
// the patterns read, with every inline code span inside blanked. Code blocks are never read.
const PROSE_BLOCKS = new Set(['paragraph', 'heading', 'html']);

function codeSpans(node, spans = []) {
  if (node.type === 'inlineCode') spans.push(node.position);
  for (const child of node.children ?? []) codeSpans(child, spans);
  return spans;
}

function proseBlocks(node, blocks = []) {
  if (PROSE_BLOCKS.has(node.type)) {
    blocks.push(node);
    return blocks;
  }
  for (const child of node.children ?? []) proseBlocks(child, blocks);
  return blocks;
}

// The line number of an offset in markdown, as a function of the offset: each line ending
// CommonMark reads (\r\n, \r or \n) ends one line.
function lineNumbers(markdown) {
  const lineStarts = [0, ...[...markdown.matchAll(/\r\n|\r|\n/g)].map(match => match.index + match[0].length)];
  return offset => {
    let line = 0;
    while (line + 1 < lineStarts.length && lineStarts[line + 1] <= offset) line++;
    return line + 1;
  };
}

// The markdown is parsed as CommonMark (mdast-util-from-markdown), so fences of any length,
// in block quotes and list items, CRLF line endings and code spans across line breaks are
// read as the spec reads them. The parser reads past a leading byte-order mark and leaves it out
// of its offsets, so the blocks are sliced from the markdown past it.
export function findCompletionLanguage(markdown) {
  const lineOf = lineNumbers(markdown);
  const mark = markdown.startsWith('﻿') ? 1 : 0;
  const found = [];
  for (const block of proseBlocks(fromMarkdown(markdown))) {
    const start = block.position.start.offset;
    let prose = markdown.slice(start + mark, block.position.end.offset + mark);
    for (const span of codeSpans(block)) {
      const from = span.start.offset - start;
      const to = span.end.offset - start;
      prose = prose.slice(0, from) + prose.slice(from, to).replace(/[^\r\n]/g, ' ') + prose.slice(to);
    }
    for (const pattern of PATTERNS) {
      for (const match of prose.matchAll(pattern)) found.push({ offset: start + mark + match.index, phrase: match[0] });
    }
  }
  return found.sort((a, b) => a.offset - b.offset).map(({ offset, phrase }) => ({ line: lineOf(offset), phrase }));
}

function replace(content, oldString, newString, replaceAll) {
  if (!content.includes(oldString)) return null;
  return replaceAll ? content.split(oldString).join(newString) : content.replace(oldString, () => newString);
}

// The file as the Write or Edit would leave it, or null when the edit does not apply.
export function applyToolEdit(current, toolName, toolInput) {
  if (toolName === 'Write') return toolInput.content;
  if (toolName === 'Edit') return replace(current, toolInput.old_string, toolInput.new_string, toolInput.replace_all);
  return null;
}

const lineAt = (markdown, offset) => lineNumbers(markdown)(offset);

// The records that do not name one file beyond doubt, as itemRecords tells them, each with its
// offset and first line.
const unreadableRecords = markdown => itemRecords(markdown, fromMarkdown).filter(({ readable }) => !readable);

// The copies of the roadmap a commit's check reads, each with the words its findings name it by.
const COPIES = { staged: 'staged', working: 'working copy', HEAD: 'HEAD' };

// The name a finding gives the roadmap at file: the file, with the copy it is about when there is
// one.
const labelOf = (file, copy) => (copy === null ? file : `${file} (${COPIES[copy]})`);

// The findings of the roadmap at file, as the copy given (a key of COPIES) when it is one of a
// commit's, each as { file, copy, line, kind, text }, kind being one token for each rule and text
// the line stderr gives: the words reporting finished work, the headings without a number of
// their own, then the records the prompt readers cannot read, which would let the prompt they
// mean be imported again.
function findingsOf(file, markdown, copy = null) {
  const finding = (line, kind, text) => ({ file, copy, line, kind, text: `${labelOf(file, copy)}:${line}: ${text}` });
  return [
    ...findCompletionLanguage(markdown).map(({ line, phrase }) => finding(line, 'finished-work', `"${phrase}"`)),
    ...numberingProblems(markdown).map(({ start, line, problem }) => finding(lineAt(markdown, start), 'numbering', `"${line}" ${problem}`)),
    ...unreadableRecords(markdown).map(({ start, line }) => finding(lineAt(markdown, start), 'source-record', `"${line}" does not name one file beyond doubt; write it as \`Source: \` and the file name in a code span, with nothing after the span or whitespace and a note that holds no backtick`)),
  ];
}

// Claude Code PreToolUse hook on Write and Edit: the deny reason for a change to the project's
// ROADMAP.md (env.CLAUDE_PROJECT_DIR, else the session directory) whose result fails, or
// undefined.
export function runHook(payload, env) {
  const project = env.CLAUDE_PROJECT_DIR || payload.cwd;
  const target = path.resolve(payload.cwd || project, payload.tool_input?.file_path ?? '');
  const roadmap = path.join(project, ROADMAP);
  if (target !== roadmap) return undefined;
  const current = fs.existsSync(roadmap) ? fs.readFileSync(roadmap, 'utf8') : '';
  const result = applyToolEdit(current, payload.tool_name, payload.tool_input);
  if (result === null) return undefined;
  const findings = findingsOf(ROADMAP, result);
  if (findings.length === 0) return undefined;
  return `${RULE}; fix these:\n${findings.map(finding => finding.text).join('\n')}`;
}

// The ROADMAP.md the commit will record, from git's index, or null when none is staged. Run
// from a pre-commit hook, git's own environment names the repository. Both queries name the
// file at the repository root from any directory inside it (`:(top)` and `:<path>` are
// root-relative). A git failure throws.
function stagedRoadmap(cwd, run) {
  const git = args => run('git', args, { cwd });
  if (git(['ls-files', '--stage', '--', `:(top)${ROADMAP}`]) === '') return null;
  return git(['show', `:${ROADMAP}`]);
}

// The ROADMAP.md HEAD holds, or null when it holds none or there is no commit yet: one
// `git cat-file --batch` answers both, naming an object it cannot find "missing". The path is
// read from the repository root from any directory inside it. A git failure throws.
function headRoadmap(cwd, run) {
  const [object] = readBatch(Buffer.from(run('git', ['cat-file', '--batch'], { cwd, input: `HEAD:${ROADMAP}\n`, encoding: 'buffer' })));
  if (object === undefined || 'missing' in object || object.type !== 'blob') return null;
  return object.content.toString('utf8');
}

// The ROADMAP.md of the work tree at root, or null when there is none.
function workingRoadmap(root) {
  const working = path.join(root, ROADMAP);
  return fs.existsSync(working) ? fs.readFileSync(working, 'utf8') : null;
}

// A copy of the roadmap read, copy being a key of COPIES: { copy, label, markdown }, markdown
// null when there is no such copy, or { copy, label, error } when it cannot be read, so one
// unreadable copy does not hide the findings of another.
function readCopy(copy, read) {
  const label = labelOf(ROADMAP, copy);
  try {
    return { copy, label, markdown: read() };
  } catch (error) {
    return { copy, label, error: error.message };
  }
}

// The finding that the roadmap at file, as the copy given, cannot be read, with the reason.
const unreadableFinding = (file, copy, reason) => ({ file, copy, line: null, kind: 'unreadable', text: `${labelOf(file, copy)}: cannot be read: ${reason}` });

const unreadable = ({ copy, error }) => (error === undefined ? [] : [unreadableFinding(ROADMAP, copy, error)]);

// The findings of the roadmap at file, a path taken from cwd: its own (findingsOf), or the one
// finding that it cannot be read.
function fileFindings(cwd, file) {
  let markdown;
  try {
    markdown = fs.readFileSync(path.resolve(cwd, file), 'utf8');
  } catch (error) {
    return [unreadableFinding(file, null, error.message)];
  }
  return findingsOf(file, markdown);
}
const ownFindings = copy => (typeof copy.markdown === 'string' ? findingsOf(ROADMAP, copy.markdown, copy.copy) : unreadable(copy));

// The items the copies hold that the staged copy does not, numbered above the number its
// highest-number comment records, each named once by its heading with the first copy holding it.
// The guard keeps a number from being given to another item, and the numbering allocator never
// gives a number a roadmap holds, so an item is its number: whichever item the staged copy holds a
// number under, the number stays out of reach, and a number the staged copy no longer holds must
// be recorded. Each item of a copy takes one item of the staged copy: all the items first take a
// staged heading identical to theirs, then those left one whose number is written the same way,
// then one whose number has the same value, so that of two items a copy holds under one number
// (`5. Fifth` and `5. Again`, or `5` and `05`, which the numbering check refuses in the staged and
// working copies but an older HEAD may hold), the staged copy keeping one drops the other, and the
// one it keeps is never named. A dropped item can be put back and closed with roadmap:close
// only when its number is written without a leading zero and the staged copy holds no item under
// that number, since roadmap:close refuses a padded number and a number two headings hold; any
// other is recorded by raising the highest-number comment to its number, keeping the staged items.
function unrecordedRemovals(staged, copies) {
  if (typeof staged.markdown !== 'string') return [];
  const kept = itemHeadings(staged.markdown).filter(heading => heading.number !== undefined);
  const recorded = recordedHighest(staged.markdown);
  const pairings = [
    (candidate, heading) => candidate.line === heading.line,
    (candidate, heading) => candidate.number === heading.number,
    (candidate, heading) => Number(candidate.number) === Number(heading.number),
  ];
  const named = new Set();
  const found = [];
  for (const { copy: heldBy, label, markdown } of copies.filter(copy => typeof copy.markdown === 'string')) {
    const headings = itemHeadings(markdown).filter(heading => heading.number !== undefined);
    const untaken = [...kept];
    const paired = new Set();
    for (const pairs of pairings) {
      for (const heading of headings) {
        const index = paired.has(heading) ? -1 : untaken.findIndex(candidate => pairs(candidate, heading));
        if (index === -1) continue;
        untaken.splice(index, 1);
        paired.add(heading);
      }
    }
    for (const { number: written, line } of headings.filter(heading => !paired.has(heading))) {
      const number = Number(written);
      if (number <= recorded || named.has(line)) continue;
      named.add(line);
      const closable = written === String(number) && !kept.some(candidate => Number(candidate.number) === number);
      const recovery = closable
        ? `stage ${ROADMAP} with the item, or put it back and close it with npm run roadmap:close -- ${number}`
        : `raise its highest-number comment to ${number}, which records the number, keeping the items the staged copy holds`;
      found.push({
        file: ROADMAP, copy: staged.copy, line: null, kind: 'dropped-item', heldBy,
        text: `${staged.label} drops "${line}", which ${label} holds, while its highest-number comment records ${recorded}: ${recovery}`,
      });
    }
  }
  return found;
}

// The copies a commit's staged check reads, cwd being any directory of the work tree at root:
// the staged copy, the working copy and HEAD's, the last two read only when a copy is staged.
function commitCopies(cwd, root, run) {
  const staged = readCopy('staged', () => stagedRoadmap(cwd, run));
  if (typeof staged.markdown !== 'string') return { staged, compared: [] };
  return {
    staged,
    compared: [readCopy('working', () => workingRoadmap(root())), readCopy('HEAD', () => headRoadmap(cwd, run))],
  };
}

// Claude Code PreToolUse hook on Bash (configured for git commands only): the deny reason for a
// git commit while its repository's ROADMAP.md fails, or undefined. Both the staged copy and the
// working copy are checked, since `commit -a` and a pathspec commit record the working copy;
// which one a given command records is not predicted from its flags. A staged copy is also
// checked for items it drops. run answers as runCaptured (script-support.mjs) does.
export function runCommitHook(payload, run) {
  const commit = readCommit(payload, run);
  if (commit === null) return undefined;
  if (commit === 'refuse') return unreadableCommit(ROADMAP);
  const { root } = commit;
  const { staged, compared } = commitCopies(root, () => root, run);
  const [working = readCopy('working', () => workingRoadmap(root)), head] = compared;
  const reports = [...ownFindings(staged), ...ownFindings(working), ...(head ? unreadable(head) : []), ...unrecordedRemovals(staged, compared)];
  if (reports.length === 0) return undefined;
  return `${RULE}; fix these, stage the file again and commit:\n${reports.map(report => report.text).join('\n')}`;
}

// The command line with io (processIo in script-support.mjs); returns the exit code. With
// `--json` among the arguments of a check of a file or of the staged copy, the findings go to
// stdout as one JSON array of { file, copy, line, kind, text }, an empty array when there is none,
// and nothing to stderr.
export function main(args, io) {
  const [mode] = args.filter(argument => argument !== '--json');
  if (mode === '--hook') return answerHook(io, payload => runHook(payload, io.env));
  if (mode === '--commit-hook') return answerHook(io, payload => runCommitHook(payload, io.run));
  let findings;
  if (mode === '--staged') {
    const root = () => io.run('git', ['rev-parse', '--show-toplevel'], { cwd: io.cwd }).trim();
    const { staged, compared } = commitCopies(io.cwd, root, io.run);
    findings = [...ownFindings(staged), ...compared.flatMap(unreadable), ...unrecordedRemovals(staged, compared)];
  } else {
    findings = fileFindings(io.cwd, mode ?? ROADMAP);
  }
  if (args.includes('--json')) io.stdout(`${JSON.stringify(findings)}\n`);
  else if (findings.length > 0) io.stderr(`${findings.map(finding => finding.text).join('\n')}\n`);
  return findings.length === 0 ? 0 : 1;
}

if (runDirectly(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2), processIo);
}
