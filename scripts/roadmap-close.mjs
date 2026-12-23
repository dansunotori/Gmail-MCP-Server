#!/usr/bin/env node
// Closes a roadmap item (npm run roadmap:close -- <n>): removes the `## <n>.` section of
// ROADMAP.md up to the next `## ` heading, leaving the numbers of the other items, the preamble
// and the spacing between sections as they are, and raises the `<!-- highest item number: N -->`
// comment to n when it is lower. Refuses, naming the headings found, when there is no section n
// or a heading does not hold a number of its own.
import fs from 'fs';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { HIGHEST_COMMENT, itemHeadingsOf } from './roadmap-items.mjs';
import { runDirectly } from './script-support.mjs';

const ROADMAP = 'ROADMAP.md';
const USAGE = 'usage: npm run roadmap:close -- <n>';

// The top-level `## ` headings, as itemHeadingsOf reads them: each with its offset, its source
// line and the item number it holds, undefined when none.
export const itemHeadings = markdown => itemHeadingsOf(markdown, fromMarkdown);

// An item number roadmap:close takes: a whole number from 1, written without a leading zero.
const ITEM_NUMBER = /^[1-9]\d*$/;

// The `## ` headings that hold no item number, hold one roadmap:close cannot take (ITEM_NUMBER),
// or repeat the number of a heading before them: each as itemHeadings gives it, with the problem.
export function numberingProblems(markdown) {
  const seen = new Set();
  const problems = [];
  for (const heading of itemHeadings(markdown)) {
    if (heading.number === undefined) problems.push({ ...heading, problem: 'holds no item number' });
    else if (!ITEM_NUMBER.test(heading.number)) problems.push({ ...heading, problem: `holds item number ${heading.number}, which roadmap:close cannot close; number it from 1 without a leading zero, as npm run roadmap:add does` });
    else if (seen.has(heading.number)) problems.push({ ...heading, problem: `repeats item number ${heading.number}` });
    seen.add(heading.number);
  }
  return problems;
}

const highestComment = number => `<!-- highest item number: ${number} -->`;

// The number the roadmap's highest-number comment, as HIGHEST_COMMENT reads it, records, or 0
// when it has none.
export function recordedHighest(markdown) {
  return Number(HIGHEST_COMMENT.exec(markdown)?.[1] ?? 0);
}

// The markdown with item n removed and the highest-number comment at least n, as { markdown },
// or { error } naming the headings found. The comment HIGHEST_COMMENT reads is the one replaced;
// a missing comment goes before the first item.
export function closeItem(markdown, n) {
  const closed = removeItem(markdown, n);
  if (closed.error) return closed;
  const comment = highestComment(Math.max(recordedHighest(markdown), n));
  if (HIGHEST_COMMENT.test(closed.markdown)) return { markdown: closed.markdown.replace(HIGHEST_COMMENT, comment) };
  const eol = markdown.includes('\r\n') ? '\r\n' : '\n';
  const first = itemHeadings(markdown)[0].start;
  return removeItem(markdown.slice(0, first) + comment + eol + eol + markdown.slice(first), n);
}

function removeItem(markdown, n) {
  const headings = itemHeadings(markdown);
  const found = headings.length === 0 ? 'no ## headings' : `the headings are:\n${headings.map(heading => heading.line).join('\n')}`;
  if (numberingProblems(markdown).length > 0) return { error: `the ## headings do not each hold a unique number; ${found}` };
  const index = headings.findIndex(heading => heading.number === String(n));
  if (index === -1) return { error: `there is no item ${n}; ${found}` };

  const removed = headings[index];
  const next = headings[index + 1];
  if (next) return { markdown: markdown.slice(0, removed.start) + markdown.slice(next.start) };
  // The last item: the file keeps the line ending it ended with, after the previous section.
  const ending = /\r?\n$/.exec(markdown)?.[0] ?? '';
  return { markdown: markdown.slice(0, removed.start).replace(/(?:\r?\n)+$/, '') + ending };
}

// The command line: read() gives ROADMAP.md, write(markdown) replaces it and log(line) reports.
// Returns the exit code.
export function main(args, { read, write, log }) {
  if (args.length !== 1 || !ITEM_NUMBER.test(args[0])) {
    log(USAGE);
    return 2;
  }
  const closed = closeItem(read(), Number(args[0]));
  if (closed.error) {
    log(`roadmap:close: ${closed.error}`);
    return 1;
  }
  write(closed.markdown);
  return 0;
}

// The ROADMAP.md of the current directory, as the roadmap command lines take it: read() gives
// it, write(markdown) replaces it and log(line) writes to stderr.
export const roadmapFileIo = {
  read: () => fs.readFileSync(ROADMAP, 'utf8'),
  write: markdown => fs.writeFileSync(ROADMAP, markdown),
  log: line => process.stderr.write(`${line}\n`),
};

if (runDirectly(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2), roadmapFileIo);
}
