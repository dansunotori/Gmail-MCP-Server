// What a roadmap item is, for every script that reads ROADMAP.md: a top-level level-two heading,
// as CommonMark reads it, whose first source line is `## `, the item number and a full stop and a
// space. The number is read from that raw line, never from the parsed heading text, which can
// lose it, as when a title of hashes reads as the heading's closing sequence. It imports no
// package outside Node: the Markdown parser (mdast-util-from-markdown's fromMarkdown) is passed in.

const NUMBERED = /^## (\d+)\. /;

// A line that holds only `<!-- highest item number: N -->`, the comment recording the highest
// item number the roadmap has held, so that a number closed before any commit is still never
// given to another item: the first line of the file read past a byte-order mark, or a line after
// one of the line endings ends, before one of them or the end. The mark and the line ending stay
// outside the match, so a replacement keeps them.
const commentLine = (endings, flags) => new RegExp(`(?<=^\\u{FEFF}?|[${endings}])<!-- highest item number: (\\d+) -->(?=[${endings}]|$)`, flags);

// The comment roadmap:close raises and the staged roadmap check reads: the first such line, a line
// ending being one CommonMark reads (\n, \r or \r\n), so a comment set in prose after a Unicode
// line separator, which CommonMark reads as part of that line, is not it.
export const HIGHEST_COMMENT = commentLine('\\r\\n', 'u');

// Every line any reader might take for such a comment, for the allocator, which must never give
// a reserved number again: a line ending is also U+2028 or U+2029, as JavaScript's multiline
// anchors take them. Kept private: matchAll reads it from a copy, so its lastIndex never carries
// from one read to the next.
const EVERY_RESERVATION = commentLine('\\r\\n\\p{Zl}\\p{Zp}', 'gu');

// The numbers every line of markdown that any reader might take for a highest-number comment
// records, in order.
/**
 * @param {string} markdown
 * @returns {number[]}
 */
export const reservedNumbers = markdown => [...markdown.matchAll(EVERY_RESERVATION)].map(match => Number(match[1]));

// The top-level `## ` headings of markdown, so a heading-like line in a code block is not one:
// each with its offset in markdown, its source line, the item number it holds, undefined when
// none, and the parser's top-level node after it, undefined at the end. The parser reads past a
// leading byte-order mark and leaves it out of its offsets, so the offsets given are moved past it.
/**
 * @param {string} markdown
 * @param {(markdown: string) => any} fromMarkdown
 * @returns {Array<{ start: number, line: string, number: string | undefined, next: any }>}
 */
export function itemHeadingsOf(markdown, fromMarkdown) {
  const mark = markdown.startsWith('﻿') ? 1 : 0;
  const nodes = fromMarkdown(markdown).children;
  return nodes.flatMap((node, index) => {
    if (node.type !== 'heading' || node.depth !== 2) return [];
    const start = node.position.start.offset + mark;
    const line = markdown.slice(start, node.position.end.offset + mark).split(/\r?\n/)[0];
    return [{ start, line, number: NUMBERED.exec(line)?.[1], next: nodes[index + 1] }];
  });
}
