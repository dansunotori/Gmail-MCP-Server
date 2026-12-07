// What a roadmap item is, for every script that reads ROADMAP.md: a top-level level-two heading,
// as CommonMark reads it, whose first source line is `## `, the item number and a full stop and a
// space. The number is read from that raw line, never from the parsed heading text, which can
// lose it, as when a title of hashes reads as the heading's closing sequence. It imports no
// package outside Node: the Markdown parser (mdast-util-from-markdown's fromMarkdown) is passed in.

const NUMBERED = /^## (\d+)\. /;

// The comment recording the highest item number the roadmap has held, so that a number closed
// before any commit is still never given to another item: the first line that holds only
// `<!-- highest item number: N -->`, the first line of the file read past a byte-order mark, a
// line ending being any CommonMark reads (\n, \r or \r\n). The mark and the line ending stay
// outside the match, so a replacement keeps them.
export const HIGHEST_COMMENT = /(?<=^﻿?|[\r\n])<!-- highest item number: (\d+) -->(?=[\r\n]|$)/;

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
