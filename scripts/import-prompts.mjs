#!/usr/bin/env node
// Appends this server's prompts (gmail-*.md in a prompts directory, such as
// figaro-pa-predecessor/docs/prompts) to ROADMAP.md as numbered items, each with a
// `Source: \`<file>\`` line, numbered above every item number ROADMAP.md holds or ever held. A prompt already imported is skipped: its Source line is in
// ROADMAP.md, or was in an earlier version of it, since an item leaves the roadmap once it
// is implemented. A prompt whose file a commit message on main names with a `Prompt: <file>`
// token is skipped too, its work having landed without an item. Idempotent.
//
//   node scripts/import-prompts.mjs <prompts-dir>
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { headingText, historyOf, promptText, recordsOf, roadmapVersions, sourceLine, waitingPrompts } from './prompt-sources.mjs';
import { EVERY_RESERVATION } from './roadmap-items.mjs';
import { runDirectly } from './script-support.mjs';

// The name of the probe item the read-back check appends; no prompt file is named so.
const PROBE_PREFIX = 'import-prompts-probe-';

export { namedByCommitOnMain } from './prompt-sources.mjs';

// The highest item number a roadmap holds or reserves, or 0: the highest of its `## N.` heading
// lines and its highest-number comment lines. Every such line counts, one in a fenced example
// included, among them the comment roadmap:close raises and the staged roadmap check reads, so a
// number can be skipped but is never given twice.
function highestNumberIn(markdown) {
  const headings = [...markdown.replace(/^﻿/, '').matchAll(/^## (\d+)\./gm)].map(match => Number(match[1]));
  const comments = [...markdown.matchAll(EVERY_RESERVATION)].map(match => Number(match[1]));
  return Math.max(0, ...headings, ...comments);
}

// The next item number: one more than the highest number the roadmap holds or reserves and than
// highestUsed, so a number closed with roadmap:close, committed or not, is never given to another
// item.
export function nextNumber(roadmap, highestUsed) {
  return Math.max(highestUsed, highestNumberIn(roadmap)) + 1;
}

// The highest item number any committed version of ROADMAP.md on HEAD or main holds or reserves,
// by the rule the roadmap as it stands is read by, or 0.
export function highestNumberInRoadmapHistory(repoRoot) {
  return Math.max(0, ...roadmapVersions(repoRoot).map(highestNumberIn));
}

// A prompt's text with its line endings as \n, its CommonMark tree, and the index of its title,
// its first top-level "# " heading; a prompt with none, or with an empty one, is refused, naming
// the file.
function parsePrompt(name, content) {
  const text = promptText(content);
  const tree = fromMarkdown(text);
  const titleIndex = tree.children.findIndex(node => node.type === 'heading' && node.depth === 1);
  const title = tree.children[titleIndex];
  if (title === undefined || headingText(text, title).trim() === '') throw new Error(`${name} has no "# " title line`);
  return { text, tree, titleIndex, title };
}

// The prompt as a roadmap item: its first top-level "# " heading becomes the numbered heading,
// and its body is kept as written, except that its top-level headings move one level down to
// sit under that heading, and a further "# " heading two levels down, so none reads as an item
// heading. The prompt is parsed as CommonMark (mdast-util-from-markdown), so a "#" line in code,
// a block quote or a list item is left alone.
function sectionFor(number, name, content) {
  const { text, tree, titleIndex, title } = parsePrompt(name, content);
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
      : body.slice(0, start) + `${'#'.repeat(depth)} ${headingText(text, heading)}` + body.slice(end);
  }
  const section = body.slice(title.position.end.offset).replace(/^\n+/, '').replace(/\s+$/, '');
  return `## ${number}. ${headingText(text, title).trim()}\n\n${sourceLine(name)}\n\n${section}\n`;
}

// Returns the roadmap with every prompt waitingPrompts finds appended, in file-name order, and
// the names it added. imported(name) says whether an earlier version of the roadmap recorded the
// prompt; named(name) whether a commit names the prompt file, its work having landed without an
// item; highestUsed is the highest item number an earlier version held.
/**
 * @param {{ promptsDir: string, roadmap: string, imported: (name: string) => boolean, named?: (name: string) => boolean, highestUsed?: number }} options
 */
export function importPrompts({ promptsDir, roadmap, imported, named, highestUsed = 0 }) {
  const added = waitingPrompts({ promptsDir, roadmap, imported, named, fromMarkdown });
  let result = roadmap.endsWith('\n') ? roadmap : `${roadmap}\n`;
  for (const name of added) {
    result += `\n${sectionFor(nextNumber(result, highestUsed), name, fs.readFileSync(path.join(promptsDir, name), 'utf-8'))}`;
  }
  if (added.length === 0) return { roadmap: result, added };
  // The roadmap is read back before it is given out, with a probe item after the last one: an
  // imported prompt that swallows what follows it, as an unclosed code fence does, would leave the
  // record of the item after it unreadable, so that prompt would be imported again, or swallow
  // whatever is added next. Items are only appended, so the records the roadmap held before stay
  // as they were. The prompt named is the one before the first item that does not read back.
  const probe = `${PROBE_PREFIX}.md`;
  const recorded = recordsOf(`${result}\n## ${nextNumber(result, highestUsed)}. Probe\n\n${sourceLine(probe)}\n`, fromMarkdown);
  const unread = [...added, probe].findIndex(name => !recorded(name));
  if (unread !== -1) {
    const swallowing = unread === 0 ? 'the roadmap before the first prompt' : added[unread - 1];
    throw new Error(`import-prompts: ${swallowing} swallows the item after it (an unclosed code fence, say), so the roadmap would not read back as written; nothing is written`);
  }
  return { roadmap: result, added };
}

// Imports the prompts in promptsDir into the ROADMAP.md of the repository at root, its history
// read for the prompts imported before or named by a commit on main, writing the roadmap only
// when a prompt is added. Returns the names it added.
export function runImport(root, promptsDir) {
  const roadmapPath = path.join(root, 'ROADMAP.md');
  const { roadmap, added } = importPrompts({
    promptsDir,
    roadmap: fs.readFileSync(roadmapPath, 'utf-8'),
    ...historyOf(root, fromMarkdown),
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
