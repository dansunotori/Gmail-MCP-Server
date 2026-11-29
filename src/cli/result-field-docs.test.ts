import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import type { Nodes, Root } from 'mdast';
import { headingRange } from 'mdast-util-heading-range';
import { toString } from 'mdast-util-to-string';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { remove } from 'unist-util-remove';
import { SKIP, visit } from 'unist-util-visit';
import { describe, expect, it } from 'vitest';
import { getToolByName } from '../tools.js';
import { COMMANDS } from './commands.js';
import { readResultSections } from './common.js';

// An optional field a read result can carry is written by hand in four places: the command's
// --help, its MCP tool's description, the command's row of the README's command table and the
// command's section of the CLI spec. This test keeps the four in step with what each command
// emits.

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const README = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
const SPEC = fs.readFileSync(path.join(root, 'docs/gmail-cli-spec.md'), 'utf8');

const MESSAGE_FIELDS = ['htmlBody', 'htmlBodyError', 'plainBodyError', 'calendarMethod', 'calendarReply', 'calendarFailures'];

// The optional fields each command can emit, as its code writes them.
const EMITTED: Record<string, string[]> = {
  'gmail-get-message': MESSAGE_FIELDS,
  'gmail-get-thread': MESSAGE_FIELDS,
  'gmail-get-inbox-with-threads': MESSAGE_FIELDS,
  'gmail-download-email': MESSAGE_FIELDS,
  'gmail-batch-fetch-window': ['htmlBody', 'htmlBodyError', 'plainBodyError', 'calendarMethod', 'calendarReply'],
};

// The documents are parsed as GitHub renders them, by unified with remark-parse and remark-gfm, so a
// fenced or indented code block, closed or running to the end of the document, holds no row,
// section or heading, a table counts only with its delimiter row, and a heading's closing run of #
// goes only where CommonMark drops it. The tree is then cut to what a reader sees in a row or
// section: raw HTML, comments included, is dropped, and so is a footnote definition, which GitHub
// shows apart from the text or not at all; each table row is cut to its header's cell count, as GFM
// drops the cells past it; a footnote reference, which renders as a marker, and a hard break and a
// line ending inside a code span, which render as a space, become a space.
function parse(markdown: string): Root {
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
const textOf = (node: Nodes) => toString(node, { includeImageAlt: false });

// The content of each code span in nodes.
function codeSpans(nodes: Nodes[]): string[] {
  const spans: string[] = [];
  for (const node of nodes) visit(node, 'inlineCode', span => void spans.push(span.value));
  return spans;
}

// The text of nodes for the field check: each paragraph, heading, table cell and code block on its
// own, as mdast-util-to-string gives it, joined by spaces; code blocks are included, as a JSON
// example in a section names fields to a reader too.
const RUNS = new Set(['paragraph', 'heading', 'tableCell', 'code']);
function fieldText(nodes: Nodes[]): string {
  const runs: string[] = [];
  for (const node of nodes) {
    visit(node, child => {
      if (!RUNS.has(child.type)) return undefined;
      runs.push(textOf(child));
      return SKIP;
    });
  }
  return runs.join(' ');
}

// A command one document documents: the name its row's first cell or its section's heading gives,
// and the nodes of the row's cells or of the section.
type Entry = { name: string; nodes: Nodes[] };

const COMMAND_TABLE_HEADER = ['Command', 'MCP tool', 'Prints'];

// Each row of the README's command tables, the GFM tables whose header cells read Command, MCP tool
// and Prints: each body row whose first cell opens with a code span, space before it aside, named by
// the span's first word. Every row is returned, a command's second row included.
function readmeRows(readme: string): Entry[] {
  const rows: Entry[] = [];
  visit(parse(readme), 'table', table => {
    const [header, ...body] = table.children;
    if ((header?.children ?? []).map(cell => textOf(cell).trim()).join('\n') !== COMMAND_TABLE_HEADER.join('\n')) return;
    for (const row of body) {
      const opening = row.children[0]?.children.find(child => !(child.type === 'text' && child.value.trim() === ''));
      if (opening?.type === 'inlineCode') rows.push({ name: opening.value.trim().split(/\s+/)[0], nodes: row.children });
    }
  });
  return rows;
}

// Each command section of the CLI spec: a top-level level-three heading whose text is one word, a
// command name whether or not COMMANDS holds it, and the nodes mdast-util-heading-range gives for
// it, up to the next heading of level three or above. A heading of several words, or of none, opens
// no command section, though it ends the one before. Every section is returned, a command's second
// section included.
function specSections(spec: string): Entry[] {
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

// What a reader sees in each row or section of a command, as [place, text], each occurrence on
// its own; a command with none has one place with no text.
function documentedIn(entries: Entry[], name: string, place: string): [string, string][] {
  const own = entries.filter(entry => entry.name === name);
  return own.length === 0 ? [[place, '']] : own.map(entry => [place, fieldText(entry.nodes)]);
}

// The places outside the documents that name a command's fields: its help and its MCP tool's
// description.
function codePlaces(name: string): [string, string][] {
  const command = COMMANDS.find(candidate => candidate.name === name)!;
  return [['--help', command.help()], [`${command.tool} description`, getToolByName(command.tool)?.description ?? '']];
}

// A field missing from a place: --help, a tool description, a README row or a spec section.
type FieldGap = { command: string; field: string; place: string };

// Each of a command's fields missing from each of the places given, as [place, text].
const gapsAt = (command: string, fields: string[], places: [string, string][]): FieldGap[] =>
  fields.flatMap(field => places.filter(([, text]) => !new RegExp(`\\b${field}\\b`).test(text)).map(([place]) => ({ command, field, place })));

// Each place in the documents a field is missing from, for the optional fields each command emits:
// every README row and spec section of the command, a command with none missing it from both.
function documentGaps(readme: string, spec: string, emitted: Record<string, string[]>): FieldGap[] {
  const rows = readmeRows(readme);
  const sections = specSections(spec);
  return Object.entries(emitted).flatMap(([name, fields]) =>
    gapsAt(name, fields, [...documentedIn(rows, name, 'README row'), ...documentedIn(sections, name, 'spec section')]));
}

// Each place a field the commands emit is missing from: its help, its tool's description, and the
// documents.
function missing(readme: string, spec: string): FieldGap[] {
  return [...Object.entries(EMITTED).flatMap(([name, fields]) => gapsAt(name, fields, codePlaces(name))), ...documentGaps(readme, spec, EMITTED)];
}

// The Result fields headings a README row or spec section names: each code span whose whole
// content is a heading.
const RESULT_HEADING = /^Result fields(?: of .+)?:$/;
const namedHeadings = (nodes: Nodes[]) => new Set(codeSpans(nodes).filter(span => RESULT_HEADING.test(span)));

type HeadingGap = { command: string; heading: string; place: 'README row' | 'spec section'; problem: 'not named' | 'not in its help' | 'no such command' };

// Each command with the Result fields headings its help prints.
type CommandHeadings = { name: string; headings: string[] };
const helpHeadings = (): CommandHeadings[] =>
  COMMANDS.map(command => ({ name: command.name, headings: command.help().split('\n').filter(line => RESULT_HEADING.test(line)) }));

// Where the README's command table and the CLI spec's sections disagree with the commands' help:
// for each row and section of a command, a Result fields heading its help prints that the row or
// section does not name (a command with no row or section names none) and one named that its help
// does not print; and each heading named in a row or section whose name is not a command.
function headingGaps(readme: string, spec: string, commands = helpHeadings()): HeadingGap[] {
  const gaps: HeadingGap[] = [];
  const documented = [['README row', readmeRows(readme)], ['spec section', specSections(spec)]] as const;
  for (const { name, headings } of commands) {
    for (const [place, entries] of documented) {
      const own = entries.filter(entry => entry.name === name);
      for (const named of own.length === 0 ? [new Set<string>()] : own.map(entry => namedHeadings(entry.nodes))) {
        for (const heading of headings.filter(heading => !named.has(heading))) gaps.push({ command: name, heading, place, problem: 'not named' });
        for (const heading of [...named].filter(heading => !headings.includes(heading))) gaps.push({ command: name, heading, place, problem: 'not in its help' });
      }
    }
  }
  for (const [place, entries] of documented) {
    for (const entry of entries.filter(entry => !commands.some(command => command.name === entry.name))) {
      for (const heading of namedHeadings(entry.nodes)) gaps.push({ command: entry.name, heading, place, problem: 'no such command' });
    }
  }
  return gaps;
}

// The cases run on small documents of their own, a command table and command sections for two
// commands, tool-a with two headings and an optional field and tool-b with neither, each case
// changing a literal line of them, so that no case depends on how the real documents are written.
const A_ROW = '| `tool-a <id>` | `a` | `{id, htmlBody}`; help sections `Result fields:` and `Result fields of --auth:` |';
const B_ROW = '| `tool-b` | `b` | `{}` |';
const TABLE_HEADER = '| Command | MCP tool | Prints |\n|-|-|-|';
const DOC_README = `# Tools\n\n${TABLE_HEADER}\n${A_ROW}\n${B_ROW}\n\nMore text.\n`;
const A_HEADING = '### tool-a';
const A_BODY = 'Prints `{id, htmlBody}`. Help sections: `Result fields:` and `Result fields of --auth:`.';
const DOC_SPEC = `# Spec\n\n## Commands\n\n${A_HEADING}\n\n${A_BODY}\n\n### tool-b\n\nPrints \`{}\`.\n\n## Tests\n\n- an item\n`;
const DOC_COMMANDS: CommandHeadings[] = [{ name: 'tool-a', headings: ['Result fields:', 'Result fields of --auth:'] }, { name: 'tool-b', headings: [] }];
const AUTH = 'Result fields of --auth:';

// The document with one literal line or span changed; a change that finds nothing fails its case.
function edit(text: string, from: string, to: string): string {
  expect(text).toContain(from);
  return text.replace(from, to);
}
// The command and heading each gap names, as "command: heading", without order or repeats: a case
// asserts only these, not how a gap is worded.
const named = (gaps: HeadingGap[]) => [...new Set(gaps.map(gap => `${gap.command}: ${gap.heading}`))].sort();
const gapsIn = (readme: string, spec: string) => named(headingGaps(readme, spec, DOC_COMMANDS));
const pairs = (...named: string[]) => [...named].sort();
const UNNAMED = ['tool-a: Result fields:', `tool-a: ${AUTH}`];

describe("each command's README row and spec section name the Result fields headings its help prints", () => {
  const AUTH_SPAN = '`Result fields of --auth:`';
  const STALE = 'Result fields of stale.json:';

  it('holds for the real documents and commands, and finds every heading the real help prints missing from empty documents', () => {
    expect(headingGaps(README, SPEC)).toEqual([]);
    // The headings each command's help prints, read by readResultSections, the reader help:fields
    // uses, which names a section by its heading without the colon; each empty document on its own
    // must miss every one of them.
    const printed = (place: string) =>
      COMMANDS.flatMap(command => [...readResultSections(command.help()).keys()].map(section => `${place}: ${command.name}: ${section}:`));
    expect(printed('README row')).toContain('README row: gmail-batch-fetch-window: Result fields of manifest.json:');
    const placed = (gaps: HeadingGap[]) => [...new Set(gaps.map(gap => `${gap.place}: ${gap.command}: ${gap.heading}`))].sort();
    expect(placed(headingGaps('', SPEC))).toEqual(pairs(...printed('README row')));
    expect(placed(headingGaps(README, ''))).toEqual(pairs(...printed('spec section')));
  });

  it('holds for spellings a reader sees as the same: a padded cell, a comment before the command, a closed or indented heading, one with a comment in its name, a heading broken across lines, and a prose heading that names no command', () => {
    const readmes = [
      DOC_README,
      edit(DOC_README, '| `tool-a', '|     `tool-a'),
      edit(DOC_README, '| `tool-a', '| <!-- a note --> `tool-a'),
    ];
    for (const readme of readmes) expect(gapsIn(readme, DOC_SPEC)).toEqual([]);
    const specs = [
      DOC_SPEC,
      edit(DOC_SPEC, A_HEADING, '### tool-a ###'),
      edit(DOC_SPEC, A_HEADING, '  ### tool-a'),
      edit(DOC_SPEC, A_HEADING, '### tool-<!-- a comment -->a'),
      edit(DOC_SPEC, AUTH_SPAN, '`Result fields of\n--auth:`'),
      edit(DOC_SPEC, AUTH_SPAN, '`Result fields of\r--auth:`'),
      `${DOC_SPEC}\n### Reading command help\n\nThe help ends with \`Result fields:\`.\n`,
      `${DOC_SPEC}\n###\n\nThe help ends with \`Result fields:\`.\n`,
      `${DOC_SPEC}\n### <!-- a comment -->\n\nThe help ends with \`Result fields:\`.\n`,
      edit(DOC_SPEC, '### tool-b', '### <!-- a comment -->\n\nHelp sections: `Result fields of stale.json:`.\n\n### tool-b'),
    ];
    for (const spec of specs) expect(gapsIn(DOC_README, spec)).toEqual([]);
  });

  it('rejects every heading of a row or section that is missing, hidden in a comment, in a table without its delimiter row or under a heading that is not the command, and a heading in a cell GFM drops', () => {
    const unnamed = pairs(...UNNAMED);
    expect(gapsIn(edit(DOC_README, `${A_ROW}\n`, ''), DOC_SPEC)).toEqual(unnamed);
    expect(gapsIn(edit(DOC_README, '|-|-|-|', '| no delimiter |'), DOC_SPEC)).toEqual(unnamed);
    const section = `${A_HEADING}\n\n${A_BODY}\n`;
    expect(gapsIn(DOC_README, edit(DOC_SPEC, `${section}\n`, ''))).toEqual(unnamed);
    expect(gapsIn(DOC_README, edit(DOC_SPEC, section, `<!--\n${section}-->\n`))).toEqual(unnamed);
    expect(gapsIn(DOC_README, edit(DOC_SPEC, A_HEADING, '### tool-a###'))).toEqual(pairs(...UNNAMED, 'tool-a###: Result fields:', `tool-a###: ${AUTH}`));
    expect(gapsIn(edit(DOC_README, ` and ${AUTH_SPAN} |`, ` | ${AUTH_SPAN} |`), DOC_SPEC)).toEqual([`tool-a: ${AUTH}`]);
    const tableBody = 'Help sections: `Result fields:` and:\n\n| Section | File |\n|-|-|\n| auth | none | `Result fields of --auth:` |';
    expect(gapsIn(DOC_README, edit(DOC_SPEC, A_BODY, tableBody))).toEqual([`tool-a: ${AUTH}`]);
  });

  it('rejects a heading left out, shown as code, spaced differently or stale in a second row or section, and one named for a command whose help prints none or that does not exist', () => {
    expect(gapsIn(DOC_README, edit(DOC_SPEC, AUTH_SPAN, 'the --auth output'))).toEqual([`tool-a: ${AUTH}`]);
    const footnoted = edit(edit(DOC_SPEC, AUTH_SPAN, 'the --auth output[^a]'), '### tool-b', `[^a]: ${AUTH_SPAN}\n\n### tool-b`);
    expect(gapsIn(DOC_README, footnoted)).toEqual([`tool-a: ${AUTH}`]);
    expect(gapsIn(DOC_README, edit(DOC_SPEC, A_HEADING, '### ![tool-a](badge.svg)'))).toEqual(pairs(...UNNAMED));
    expect(gapsIn(edit(DOC_README, AUTH_SPAN, '`` `Result fields of --auth:` ``'), DOC_SPEC)).toEqual([`tool-a: ${AUTH}`]);
    expect(gapsIn(DOC_README, edit(DOC_SPEC, AUTH_SPAN, '`Result fields of  --auth:`'))).toEqual(pairs(`tool-a: ${AUTH}`, 'tool-a: Result fields of  --auth:'));
    const stale = pairs(`tool-a: ${AUTH}`, `tool-a: ${STALE}`);
    expect(gapsIn(edit(DOC_README, A_ROW, `${A_ROW}\n${edit(A_ROW, AUTH_SPAN, `\`${STALE}\``)}`), DOC_SPEC)).toEqual(stale);
    const staleSection = `${A_HEADING}\n\nHelp sections: \`Result fields:\` and \`${STALE}\`.\n\n`;
    expect(gapsIn(DOC_README, edit(DOC_SPEC, '### tool-b', `${staleSection}### tool-b`))).toEqual(stale);
    expect(gapsIn(edit(DOC_README, '`{}` |', '`{}`; help sections `Result fields:` |'), DOC_SPEC)).toEqual(['tool-b: Result fields:']);
    const goneRow = '| `tool-gone` | `gone` | help sections `Result fields:` |';
    expect(gapsIn(edit(DOC_README, B_ROW, `${B_ROW}\n${goneRow}`), DOC_SPEC)).toEqual(['tool-gone: Result fields:']);
    expect(gapsIn(DOC_README, `${DOC_SPEC}\n### tool-gone\n\nHelp sections: \`Result fields:\`.\n`)).toEqual(['tool-gone: Result fields:']);
  });

  it('reads no row or section from a fenced example, indented, unclosed or holding a comment opener', () => {
    const staleTable = `${TABLE_HEADER}\n${edit(A_ROW, AUTH_SPAN, `\`${STALE}\``)}\n`;
    const readmes = [
      edit(DOC_README, TABLE_HEADER, `  \`\`\`\n${staleTable}  \`\`\`\n\n${TABLE_HEADER}`),
      `${DOC_README}\n\`\`\`\n${staleTable}\`\`\`~\n`,
    ];
    for (const readme of readmes) expect(gapsIn(readme, DOC_SPEC)).toEqual([]);
    const staleSection = `${A_HEADING}\n\nHelp sections: \`${STALE}\`.\n`;
    const section = `${A_HEADING}\n\n${A_BODY}\n`;
    const specs = [
      `${DOC_SPEC}\n## Examples\n\n   ~~~\n${staleSection}   ~~~\n`,
      `${DOC_SPEC}\n## Examples\n\n~~~~\n${staleSection}~~~\n`,
      edit(DOC_SPEC, section, `\`\`\`\n<!--\n\`\`\`\n\n${section}\n\`\`\`\n-->\n\`\`\`\n`),
    ];
    for (const spec of specs) expect(gapsIn(DOC_README, spec)).toEqual([]);
  });
});

describe('the optional result fields are documented wherever each command is', () => {
  const fieldsIn = (readme: string, spec: string) => documentGaps(readme, spec, { 'tool-a': ['htmlBody'] });
  const ROW_GAP: FieldGap = { command: 'tool-a', field: 'htmlBody', place: 'README row' };
  const SECTION_GAP: FieldGap = { command: 'tool-a', field: 'htmlBody', place: 'spec section' };
  const FIELD_SPAN = '`{id, htmlBody}`';
  const withoutField = (text: string) => edit(text, FIELD_SPAN, '`{id}`');

  it('names every field a command emits in its help, its tool description, its README row and its spec section', () => {
    expect(missing(README, SPEC)).toEqual([]);
    expect(fieldsIn(DOC_README, DOC_SPEC)).toEqual([]);
  });

  it('finds every emitted field missing from an empty README, and from an empty spec, and from nowhere the real help and descriptions name it', () => {
    const everyField = (place: string) => Object.entries(EMITTED).flatMap(([command, fields]) => fields.map(field => ({ command, field, place })));
    expect(missing('', SPEC)).toEqual(everyField('README row'));
    expect(missing(README, '')).toEqual(everyField('spec section'));
  });

  it('notices a field dropped from a row or from one of two sections, or left only in a comment or a cell GFM drops', () => {
    expect(fieldsIn(withoutField(DOC_README), DOC_SPEC)).toEqual([ROW_GAP]);
    expect(fieldsIn(DOC_README, edit(DOC_SPEC, '### tool-b', `${A_HEADING}\n\n${withoutField(A_BODY)}\n\n### tool-b`))).toEqual([SECTION_GAP]);
    expect(fieldsIn(edit(DOC_README, FIELD_SPAN, '`{id}` <!-- htmlBody -->'), DOC_SPEC)).toEqual([ROW_GAP]);
    expect(fieldsIn(DOC_README, edit(DOC_SPEC, FIELD_SPAN, '`{id}` <!-- htmlBody -->'))).toEqual([SECTION_GAP]);
    expect(fieldsIn(edit(DOC_README, A_ROW, `${withoutField(A_ROW)} \`htmlBody\` |`), DOC_SPEC)).toEqual([ROW_GAP]);
  });

  it('reads a field as its inline pieces render it, joined', () => {
    expect(fieldsIn(edit(DOC_README, FIELD_SPAN, '`{id}`, html**Body**'), DOC_SPEC)).toEqual([]);
    expect(fieldsIn(edit(DOC_README, FIELD_SPAN, '`{id}`, htmlBody**Error**'), DOC_SPEC)).toEqual([ROW_GAP]);
    expect(fieldsIn(DOC_README, edit(DOC_SPEC, FIELD_SPAN, '`{id}`, html\\\nBody'))).toEqual([SECTION_GAP]);
  });

  it('reads no field from an image, a footnote definition, or across a footnote reference', () => {
    expect(fieldsIn(edit(DOC_README, FIELD_SPAN, '`{id}` ![htmlBody](badge.svg)'), DOC_SPEC)).toEqual([ROW_GAP]);
    const footnoted = (body: string, definition: string) => edit(edit(DOC_SPEC, FIELD_SPAN, body), '### tool-b', `${definition}\n\n### tool-b`);
    expect(fieldsIn(DOC_README, footnoted('`{id}`[^n]', '[^n]: htmlBody'))).toEqual([SECTION_GAP]);
    expect(fieldsIn(DOC_README, footnoted('html[^n]Body', '[^n]: a note'))).toEqual([SECTION_GAP]);
  });

  it('reads a field named only in a code example of a section', () => {
    const example = `${withoutField(A_BODY)}\n\n\`\`\`json\n{"htmlBody": null}\n\`\`\``;
    expect(fieldsIn(DOC_README, edit(DOC_SPEC, A_BODY, example))).toEqual([]);
  });
});
