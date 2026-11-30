#!/usr/bin/env node
// Appends this server's prompts (gmail-*.md in a prompts directory, such as
// figaro-pa-predecessor/docs/prompts) to ROADMAP.md as numbered items, each with a
// `Source: \`<file>\`` line, numbered above every item number ROADMAP.md holds or ever held. A prompt already imported is skipped: its Source line is in
// ROADMAP.md, or was in an earlier version of it, since an item leaves the roadmap once it
// is implemented. A prompt whose file a commit message on main names with a `Prompt: <file>`
// token is skipped too, its work having landed without an item. Idempotent.
//
//   node scripts/import-prompts.mjs <prompts-dir>
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { recordedHighest } from './roadmap-close.mjs';
import { runDirectly } from './script-support.mjs';

const PROMPT_FILE = /^gmail-.+\.md$/;

const sourceLine = name => `Source: \`${name}\``;

// The next item number: one more than the highest `## N.` heading, than the number the
// roadmap's highest-number comment records and than highestUsed, so a number closed with
// roadmap:close, committed or not, is never given to another item.
export function nextNumber(roadmap, highestUsed) {
  const numbers = [...roadmap.matchAll(/^## (\d+)\./gm)].map(match => Number(match[1]));
  return Math.max(highestUsed, recordedHighest(roadmap), ...numbers) + 1;
}

// The raw source of a heading's text, without its # markers or setext underline.
function headingText(text, heading) {
  const children = heading.children ?? [];
  if (children.length === 0) return '';
  return text.slice(children[0].position.start.offset, children[children.length - 1].position.end.offset);
}

// The prompt as a roadmap item: its first top-level "# " heading becomes the numbered heading,
// and its body is kept as written, except that its top-level headings move one level down to
// sit under that heading, and a further "# " heading two levels down, so none reads as an item
// heading. The prompt is parsed as CommonMark (mdast-util-from-markdown), so a "#" line in code,
// a block quote or a list item is left alone.
function sectionFor(number, name, content) {
  const text = content.replace(/\r\n?/g, '\n');
  const tree = fromMarkdown(text);
  const titleIndex = tree.children.findIndex(node => node.type === 'heading' && node.depth === 1);
  const title = tree.children[titleIndex];
  if (title === undefined || headingText(text, title).trim() === '') throw new Error(`${name} has no "# " title line`);
  let body = text;
  const headings = tree.children.slice(titleIndex + 1).filter(node => node.type === 'heading' && node.depth <= 5);
  // Edited from the end so earlier offsets stay valid.
  for (const heading of headings.reverse()) {
    const { offset: start } = heading.position.start;
    const { offset: end } = heading.position.end;
    const depth = Math.max(heading.depth + 1, 3);
    const atx = /^ {0,3}#/.test(text.slice(start, end));
    body = atx
      ? body.slice(0, start) + body.slice(start, end).replace('#', '#'.repeat(depth - heading.depth + 1)) + body.slice(end)
      : body.slice(0, start) + `${'#'.repeat(depth)} ${headingText(text, heading).replace(/\n/g, ' ')}` + body.slice(end);
  }
  const section = body.slice(title.position.end.offset).replace(/^\n+/, '').replace(/\s+$/, '');
  return `## ${number}. ${headingText(text, title).trim()}\n\n${sourceLine(name)}\n\n${section}\n`;
}

// Returns the roadmap with every prompt not yet imported appended, and the names it added.
// imported(sourceLine) says whether an earlier version of the roadmap held that line;
// named(name) whether a commit names the prompt file, its work having landed without an item;
// highestUsed is the highest item number an earlier version held.
/**
 * @param {{ promptsDir: string, roadmap: string, imported: (source: string) => boolean, named?: (name: string) => boolean, highestUsed?: number }} options
 */
export function importPrompts({ promptsDir, roadmap, imported, named = () => false, highestUsed = 0 }) {
  const names = fs.readdirSync(promptsDir).filter(name => PROMPT_FILE.test(name)).sort();
  const added = [];
  let result = roadmap.endsWith('\n') ? roadmap : `${roadmap}\n`;
  for (const name of names) {
    const source = sourceLine(name);
    const present = result.split('\n').some(line => line.startsWith(source));
    if (present || imported(source) || named(name)) continue;
    const section = sectionFor(nextNumber(result, highestUsed), name, fs.readFileSync(path.join(promptsDir, name), 'utf-8'));
    result += `\n${section}`;
    added.push(name);
  }
  return { roadmap: result, added };
}

// Variables that point git at a repository other than its working directory's; git sets some
// of them when it runs a hook. The repository here is always repoRoot, so they are dropped.
const GIT_LOCATION = /^GIT_(?:DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|NAMESPACE|CEILING_DIRECTORIES|DISCOVERY_ACROSS_FILESYSTEM)$/;

// git log in repoRoot with the given arguments: its output.
function gitLogIn(repoRoot, args) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !GIT_LOCATION.test(key)));
  return execFileSync('git', ['log', ...args], { cwd: repoRoot, env, encoding: 'utf-8', maxBuffer: 256 * 1024 * 1024 });
}

// git log of ROADMAP.md in repoRoot with the given options: its output.
export function roadmapLog(repoRoot, options) {
  return gitLogIn(repoRoot, [...options, '--', 'ROADMAP.md']);
}

// Whether a commit message on the main branch ends with the `Prompt: <name>` token, so the
// prompt's work has landed without an item. The token is the marker `Prompt:` at the start of the
// message or after whitespace, then the file name as written, spaces included, and nothing after
// it but whitespace: a file name can hold spaces, so only the end of the message ends it, and a
// longer name that begins with this one is not it. The branch is named in full, so a tag called
// main is never read for it.
export function namedByCommitOnMain(repoRoot, name) {
  const token = new RegExp(`(?:^|\\s)Prompt: ${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`);
  return gitLogIn(repoRoot, ['-F', `--grep=Prompt: ${name}`, '--format=%B%x00', 'refs/heads/main', '--'])
    .split('\0')
    .some(message => token.test(message));
}

// Whether any commit added or removed the line in ROADMAP.md. gitLog runs as roadmapLog does.
export function everInRoadmapHistory(repoRoot, line, gitLog = roadmapLog) {
  return gitLog(repoRoot, ['-F', `-S${line}`, '--format=%h']).trim() !== '';
}

// The highest `## N.` item number any commit added or removed in ROADMAP.md, or 0. gitLog runs
// as roadmapLog does.
export function highestNumberInRoadmapHistory(repoRoot, gitLog = roadmapLog) {
  const numbers = [...gitLog(repoRoot, ['-p', '--format=']).matchAll(/^[-+]## (\d+)\./gm)].map(match => Number(match[1]));
  return Math.max(0, ...numbers);
}

// Imports the prompts in promptsDir into the ROADMAP.md of the repository at root, reading its
// history for the prompts imported before or named by a commit on main, and writing the roadmap
// only when a prompt is added. Returns the names it added.
export function runImport(root, promptsDir) {
  const roadmapPath = path.join(root, 'ROADMAP.md');
  const { roadmap, added } = importPrompts({
    promptsDir,
    roadmap: fs.readFileSync(roadmapPath, 'utf-8'),
    imported: line => everInRoadmapHistory(root, line),
    named: name => namedByCommitOnMain(root, name),
    highestUsed: highestNumberInRoadmapHistory(root),
  });
  if (added.length > 0) fs.writeFileSync(roadmapPath, roadmap);
  return added;
}

if (runDirectly(import.meta.url)) {
  const promptsDir = process.argv[2];
  if (!promptsDir || process.argv.length > 3) {
    console.error('usage: node scripts/import-prompts.mjs <prompts-dir>');
    process.exit(2);
  }
  const added = runImport(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), promptsDir);
  if (added.length === 0) console.log('nothing to import');
  for (const name of added) console.log(`imported ${name}`);
}
