// Which of this server's prompts (gmail-*.md in a prompts directory) are still waiting to be
// imported into ROADMAP.md, and the git history that decides it. import-prompts and
// prompts-pending share it. It imports no package outside Node: the Markdown parser
// (mdast-util-from-markdown's fromMarkdown) is passed in, so prompts-pending can find one outside
// the checkout it runs in.
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { itemHeadingsOf } from './roadmap-items.mjs';
import { readBatch, withoutGitLocation } from './script-support.mjs';

const PROMPT_FILE = /^gmail-.+\.md$/;

// The line an imported prompt's item holds under its heading: `Source: ` and the file name as a
// code span, its delimiter one backtick longer than any run of backticks in the name, and padded
// with spaces when the name begins or ends with one, so the parser reads the name back whole.
export function sourceLine(name) {
  const fence = '`'.repeat(Math.max(0, ...(name.match(/`+/g) ?? []).map(run => run.length)) + 1);
  const padded = name.startsWith('`') || name.endsWith('`') ? ` ${name} ` : name;
  return `Source: ${fence}${padded}${fence}`;
}

// git log in repoRoot with the given arguments: its output. The repository is always repoRoot,
// so the variables that would point git at another one are dropped.
function gitLogIn(repoRoot, args) {
  return execFileSync('git', ['log', ...args], { cwd: repoRoot, env: withoutGitLocation(process.env), encoding: 'utf-8', maxBuffer: 256 * 1024 * 1024 });
}

// The main branch as a git log revision: the bracket keeps git from reading the pattern as
// refs/heads/main/*, so it names that one branch, and nothing in a repository without it, never a
// tag called main.
const MAIN_BRANCH = '--glob=refs/heads/[m]ain';

// git log of ROADMAP.md in repoRoot with the given options, over the checkout's HEAD and the main
// branch, so a linked worktree whose branch left main before an item was imported still reads
// that import, and over every commit that changed it, a branch whose merge left it as it was
// included: its output.
export function roadmapLog(repoRoot, options) {
  return gitLogIn(repoRoot, ['--full-history', ...options, 'HEAD', MAIN_BRANCH, '--', 'ROADMAP.md']);
}

// Whether a commit message on the main branch ends with the `Prompt: <name>` token, so the
// prompt's work has landed without an item. The token is the marker `Prompt:` at the start of the
// message or after whitespace, then the file name as written, spaces included, and nothing after
// it but whitespace: a file name can hold spaces, so only the end of the message ends it, and a
// longer name that begins with this one is not it.
export function namedByCommitOnMain(repoRoot, name) {
  const token = new RegExp(`(?:^|\\s)Prompt: ${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`);
  return gitLogIn(repoRoot, ['-F', `--grep=Prompt: ${name}`, '--format=%B%x00', MAIN_BRANCH, '--'])
    .split('\0')
    .some(message => token.test(message));
}

// A prompt file's content as the text its parse is sliced from: without a leading byte-order mark,
// which the parser reads past and so leaves out of its offsets, and with its line endings as \n.
export const promptText = content => content.replace(/^﻿/, '').replace(/\r\n?/g, '\n');

// The raw source of a parsed heading's text, without its # markers or setext underline, on one
// line: each line break of a setext heading becomes a space, and every other character, inside
// inline code too, stays as written.
export function headingText(text, heading) {
  const children = heading.children ?? [];
  if (children.length === 0) return '';
  return text.slice(children[0].position.start.offset, children[children.length - 1].position.end.offset).replace(/\n/g, ' ');
}

// The file name each roadmap item in markdown records, an item as itemHeadingsOf reads it: the
// paragraph that comes first after its heading, when it opens with `Source: ` and a code span,
// names one file, the span's text as CommonMark reads it (the parser's text of it with each line
// ending read as a space, as the parser leaves it written). The record opens the item, as the
// importer writes it; every item ROADMAP.md has held has its heading line followed by a blank
// line, so no record ever sits after a title continued under its heading. Every record it has held
// names a file without a backtick in a code span CommonMark reads whole, so the span is the one
// reading of a record. A Source line anywhere else, after any other block, in a later paragraph or
// further down an item, is none.
function recordedNames(markdown, fromMarkdown) {
  return itemHeadingsOf(markdown, fromMarkdown).flatMap(({ number, next: opening }) => {
    if (number === undefined || opening?.type !== 'paragraph') return [];
    const [label, file] = opening.children;
    const named = label?.type === 'text' && label.value === 'Source: ' && file?.type === 'inlineCode';
    return named ? [file.value.replace(/\r\n?|\n/g, ' ')] : [];
  });
}

// Whether markdown records a prompt as imported, by its file name, as a predicate read from one
// parse: an item's opening record names it, as recordedNames reads it.
export function recordsOf(markdown, fromMarkdown) {
  const names = new Set(recordedNames(markdown, fromMarkdown));
  return name => names.has(name);
}

// Every committed version of ROADMAP.md on HEAD and on main, as text, read in one
// `git cat-file --batch`.
export function roadmapVersions(repoRoot) {
  const commits = roadmapLog(repoRoot, ['--format=%H']).split('\n').filter(Boolean);
  if (commits.length === 0) return [];
  const output = execFileSync('git', ['cat-file', '--batch'], { cwd: repoRoot, env: withoutGitLocation(process.env), input: `${commits.map(commit => `${commit}:ROADMAP.md`).join('\n')}\n`, maxBuffer: 1 << 30 });
  return readBatch(output).flatMap(object => ('missing' in object || object.type !== 'blob' ? [] : [object.content.toString('utf8')]));
}

// The title of a prompt holding content: its first top-level "# " heading's text, or null when it
// has none or an empty one.
export function titleOf(content, fromMarkdown) {
  const text = promptText(content);
  const title = fromMarkdown(text).children.find(node => node.type === 'heading' && node.depth === 1);
  const heading = title === undefined ? '' : headingText(text, title).trim();
  return heading === '' ? null : heading;
}

// The checks of the repository at root's history: whether a committed version of ROADMAP.md on
// HEAD or main recorded a prompt, by the rule recordsOf reads the roadmap as it stands by, and
// whether a commit on main names it. Every version is read and parsed once, on the first check;
// none is passed over by its raw text, which can spell a recorded name otherwise than the parser
// reads it.
export function historyOf(root, fromMarkdown) {
  let recorded;
  return {
    imported: name => {
      recorded ??= roadmapVersions(root).map(version => recordsOf(version, fromMarkdown));
      return recorded.some(records => records(name));
    },
    named: name => namedByCommitOnMain(root, name),
  };
}

// The gmail prompts in promptsDir, in file-name order, still waiting to be imported: roadmap as it
// stands records no item for them, imported(name) says no earlier version did, and named(name)
// says no commit names the file, its work having landed without an item. Each is judged against
// roadmap alone, never against another prompt's text.
/**
 * @param {{ promptsDir: string, roadmap: string, imported: (name: string) => boolean, named?: (name: string) => boolean, fromMarkdown: (markdown: string) => any }} options
 * @returns {string[]}
 */
export function waitingPrompts({ promptsDir, roadmap, imported, named = () => false, fromMarkdown }) {
  const recorded = recordsOf(roadmap, fromMarkdown);
  // A prompt is a file, or a symbolic link to one; a directory with a prompt's name is passed over.
  // Only the names still waiting are looked at on disk, so a prompt handled before whose link no
  // longer resolves is never read.
  return fs.readdirSync(promptsDir)
    .filter(name => PROMPT_FILE.test(name))
    .sort()
    .filter(name => !recorded(name) && !imported(name) && !named(name))
    .filter(name => fs.statSync(path.join(promptsDir, name), { throwIfNoEntry: false })?.isFile());
}
