// The Markdown reader the documentation tests share: the README and the CLI spec are read by one
// parser, as GitHub renders them, so every test reads a padded row, a comment or a fenced example
// the same way.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import type { Nodes, Root, TableRow } from 'mdast';
import { headingRange } from 'mdast-util-heading-range';
import { toString } from 'mdast-util-to-string';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { remove } from 'unist-util-remove';
import { visit } from 'unist-util-visit';
import { expect } from 'vitest';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// A file of the repository, by its path from the repository root, as text.
export const readRepoFile = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');

// The document with one literal piece changed, for a case run on a small document of its own; a
// change that finds nothing fails its case.
export function edit(text: string, from: string, to: string): string {
  expect(text).toContain(from);
  return text.replace(from, to);
}

// The documents are parsed as GitHub renders them, by unified with remark-parse and remark-gfm, so a
// fenced or indented code block, closed or running to the end of the document, holds no row,
// section or heading, a table counts only with its delimiter row, and a heading's closing run of #
// goes only where CommonMark drops it. The tree is then cut to what a reader sees in a row or
// section: raw HTML, comments included, is dropped, and so is a footnote definition, which GitHub
// shows apart from the text or not at all; each table row is cut to its header's cell count, as GFM
// drops the cells past it; a footnote reference, which renders as a marker, and a hard break and a
// line ending inside a code span, which render as a space, become a space.
export function parse(markdown: string): Root {
  const tree = unified().use(remarkParse).use(remarkGfm).parse(markdown);
  // Without cascade, so a heading or table cell that held only a comment stays, empty, where it
  // is: a section boundary and a cell position are kept.
  remove(tree, { cascade: false }, ['html', 'footnoteDefinition']);
  visit(tree, node => {
    if (node.type === 'break' || node.type === 'footnoteReference') Object.assign(node, { type: 'text', value: ' ' });
  });
  visit(tree, 'inlineCode', node => {
    node.value = node.value.replace(/\r\n?|\n/g, ' ');
  });
  visit(tree, 'table', table => {
    const width = table.children[0]?.children.length ?? 0;
    for (const row of table.children) row.children.splice(width);
  });
  return tree;
}

// The text of a node as mdast-util-to-string gives it, an image's alt text left out, since a reader
// sees the image.
export const textOf = (node: Nodes) => toString(node, { includeImageAlt: false });

// The text of each top-level heading of markdown at depth, in order, as parse reads it: a closing
// run of # left out where CommonMark drops it.
export const headingTexts = (markdown: string, depth: number) =>
  parse(markdown).children.flatMap(node => (node.type === 'heading' && node.depth === depth ? [textOf(node)] : []));

// The body rows of every GFM table in markdown whose header cells read header, in order, each cell's
// text trimmed.
export function gfmTableRows(markdown: string, header: string[]): TableRow[] {
  const rows: TableRow[] = [];
  visit(parse(markdown), 'table', table => {
    const [head, ...body] = table.children;
    if ((head?.children ?? []).map(cell => textOf(cell).trim()).join('\n') === header.join('\n')) rows.push(...body);
  });
  return rows;
}

// A command one document documents: the name its row's first cell or its section's heading gives,
// and the nodes of the row's cells or of the section.
export type Entry = { name: string; nodes: Nodes[] };

// The code span a table cell opens with, space before it aside, or undefined when it opens with
// anything else.
export function openingSpan(row: TableRow, cell: number): string | undefined {
  const opening = row.children[cell]?.children.find(child => !(child.type === 'text' && child.value.trim() === ''));
  return opening?.type === 'inlineCode' ? opening.value : undefined;
}

export const COMMAND_TABLE_HEADER = ['Command', 'MCP tool', 'Prints'];

// Each row of the README's command tables, the GFM tables whose header cells read Command, MCP tool
// and Prints: each body row whose first cell opens with a code span, named by the span's first word.
// Every row is returned, a command's second row included.
export function readmeRows(readme: string): Entry[] {
  return gfmTableRows(readme, COMMAND_TABLE_HEADER).flatMap(row => {
    const span = openingSpan(row, 0);
    return span === undefined ? [] : [{ name: span.trim().split(/\s+/)[0], nodes: row.children }];
  });
}

// Each command section of the CLI spec: a top-level level-three heading whose text is one word, a
// command name whether or not COMMANDS holds it, and the nodes mdast-util-heading-range gives for
// it, up to the next heading of level three or above. A heading of several words, or of none, opens
// no command section, though it ends the one before. Every section is returned, a command's second
// section included.
export function specSections(spec: string): Entry[] {
  const tree = parse(spec);
  const sections: Entry[] = [];
  for (const heading of tree.children) {
    const name = heading.type === 'heading' && heading.depth === 3 ? textOf(heading).trim() : '';
    if (!/^\S+$/.test(name)) continue;
    headingRange(tree, (_text, candidate) => candidate === heading, (_start, nodes) => {
      sections.push({ name, nodes });
    });
  }
  return sections;
}
