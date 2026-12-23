import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import type { TableRow } from 'mdast';
import { describe, expect, it } from 'vitest';
import { COMMANDS } from './commands.js';
import { COMMAND_TABLE_HEADER, edit, gfmTableRows, openingSpan, readRepoFile } from './test-fixtures.js';

// A new command is listed in COMMANDS, package.json's bin, its src/cli/gmail-*.ts entry file,
// the README's command table and the spec's bin table, and counted in both texts; these tests
// keep those in step with COMMANDS.

const cliDir = path.dirname(fileURLToPath(import.meta.url));
const README = readRepoFile('README.md');
const SPEC = readRepoFile('docs/gmail-cli-spec.md');

const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten',
  'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];

// The code span that is the whole of a table cell, space around it aside, or undefined.
function wholeSpan(row: TableRow, cell: number): string | undefined {
  const content = row.children[cell]?.children.filter(child => !(child.type === 'text' && child.value.trim() === '')) ?? [];
  return content.length === 1 && content[0].type === 'inlineCode' ? content[0].value : undefined;
}

// "command tool" for each body row of the GFM tables whose header cells read header, as
// test-fixtures.ts reads them: the command is the first word of the code span the first cell opens
// with, the tool the code span that is the whole of the second cell.
const commandToolRows = (markdown: string, header: string[]): string[] =>
  gfmTableRows(markdown, header).map(row => `${openingSpan(row, 0)?.trim().split(/\s+/)[0]} ${wholeSpan(row, 1)}`).sort();

// The number each pattern's first group spells, as a word ("Nine" is 9), or NaN.
const counts = (text: string, patterns: RegExp[]) =>
  patterns.flatMap(pattern => {
    const match = text.match(pattern);
    return match ? match.slice(1).map(word => NUMBER_WORDS.indexOf(word.toLowerCase())) : [Number.NaN];
  }).map(count => (count === -1 ? Number.NaN : count));

const README_HEADER = COMMAND_TABLE_HEADER;
const SPEC_HEADER = ['bin', 'MCP tool'];
const README_COUNTS = [/^(\w+) commands expose (\w+) MCP tools/m];
const SPEC_COUNTS = [/^(\w+) command-line tools/m, /\(the (\w+)\s+commands\)/];

// The items of from that against does not hold, each counted as often as it repeats: a row listed
// twice is one row too many.
function beyond(from: string[], against: string[]): string[] {
  const rest = [...against];
  return from.filter(item => {
    const index = rest.indexOf(item);
    if (index === -1) return true;
    rest.splice(index, 1);
    return false;
  });
}

type Command = { name: string; tool: string };

// A place where the documents differ from the commands: a table that lacks a row or holds one beyond
// them ("command tool"), or a count, by its position among the text's counts, that reads another
// number.
type ListGap =
  | { place: 'README table' | 'spec table'; kind: 'lacks' | 'holds'; row: string }
  | { place: 'README counts' | 'spec counts'; kind: 'reads'; count: number; number: number };

// Each place where the README's command table, the spec's bin table and the counts in both texts
// differ from commands, a row repeated in a table counted as often as it repeats beyond them.
function listGaps(readme: string, spec: string, commands: Command[]): ListGap[] {
  const expected = commands.map(command => `${command.name} ${command.tool}`);
  const tables = [['README table', commandToolRows(readme, README_HEADER)], ['spec table', commandToolRows(spec, SPEC_HEADER)]] as const;
  const countSets = [['README counts', counts(readme, README_COUNTS)], ['spec counts', counts(spec, SPEC_COUNTS)]] as const;
  return [
    ...tables.flatMap(([place, found]): ListGap[] => [
      ...beyond(expected, found).map(row => ({ place, kind: 'lacks' as const, row })),
      ...beyond(found, expected).map(row => ({ place, kind: 'holds' as const, row })),
    ]),
    ...countSets.flatMap(([place, found]): ListGap[] =>
      found.flatMap((number, index) => (number === commands.length ? [] : [{ place, kind: 'reads' as const, count: index + 1, number }]))),
  ];
}

// Gaps in one order, whatever order they were found in, so a case compares the gaps alone.
const unordered = (gaps: ListGap[]) => gaps.map(gap => JSON.stringify(gap)).sort();

const names = COMMANDS.map(command => command.name).sort();

describe('the command list is the same everywhere it is written', () => {
  it("package.json's bin has one entry per command, built from its own entry file, beside the server's", () => {
    const bin: Record<string, string> = JSON.parse(readRepoFile('package.json')).bin;
    expect(Object.keys(bin).filter(name => name !== 'gmail-mcp').sort()).toEqual(names);
    for (const name of names) expect(bin[name], name).toBe(`./dist/cli/${name}.js`);
  });

  it('src/cli has one gmail-*.ts entry file per command, each running that command', () => {
    const entries = fs.readdirSync(cliDir).filter(file => /^gmail-.*\.ts$/.test(file) && !file.endsWith('.test.ts'));
    expect(entries.map(file => file.replace(/\.ts$/, '')).sort()).toEqual(names);
    for (const name of names) expect(fs.readFileSync(path.join(cliDir, `${name}.ts`), 'utf8'), name).toContain(`main('${name}', `);
  });

  it("the README's command table and the spec's bin table name each command with its MCP tool, and both texts count the commands as COMMANDS does", () => {
    expect(listGaps(README, SPEC, COMMANDS)).toEqual([]);
  });
});

// The cases below run on small documents of their own, each case changing a literal piece of
// them, so that no case depends on how the real documents are written.
const B_ROW = '| `tool-b` | `b` | `{}` |\n';
const DOC_README = `Two commands expose two MCP tools.\n\n| Command | MCP tool | Prints |\n|-|-|-|\n| \`tool-a <id>\` | \`a\` | \`{}\` |\n${B_ROW}`;
const DOC_SPEC = 'Two command-line tools (the two\ncommands).\n\n| bin | MCP tool |\n|-|-|\n| `tool-a` | `a` |\n| `tool-b` | `b` |\n';
const DOC_COMMANDS: Command[] = [{ name: 'tool-a', tool: 'a' }, { name: 'tool-b', tool: 'b' }];
const gapsIn = (readme: string, spec: string) => unordered(listGaps(readme, spec, DOC_COMMANDS));

describe('the command tables and counts are read as GitHub renders them', () => {
  it('finds no gap in a padded row, and reads no row from a table in a fenced example', () => {
    expect(gapsIn(DOC_README, DOC_SPEC)).toEqual([]);
    const padded = edit(edit(DOC_README, '| `tool-a <id>` | `a` |', '|    `tool-a <id>`    |   `a`   |'), B_ROW, `  ${B_ROW}`);
    const fenced = '```\n| Command | MCP tool | Prints |\n|-|-|-|\n| `tool-stale` | `stale` | `{}` |\n```\n\n';
    for (const readme of [padded, `${fenced}${DOC_README}`]) expect(gapsIn(readme, DOC_SPEC)).toEqual([]);
  });

  it('notices a table row left out, repeated or naming another tool, and a count out of step', () => {
    const B = 'tool-b b';
    expect(gapsIn(edit(DOC_README, B_ROW, ''), DOC_SPEC)).toEqual(unordered([{ place: 'README table', kind: 'lacks', row: B }]));
    const thrice = edit(DOC_README, B_ROW, `${B_ROW}${B_ROW}${B_ROW}`);
    expect(gapsIn(thrice, DOC_SPEC)).toEqual(unordered([{ place: 'README table', kind: 'holds', row: B }, { place: 'README table', kind: 'holds', row: B }]));
    expect(gapsIn(DOC_README, edit(DOC_SPEC, '| `tool-b` | `b` |\n', ''))).toEqual(unordered([{ place: 'spec table', kind: 'lacks', row: B }]));
    expect(gapsIn(DOC_README, edit(DOC_SPEC, '| `b` |', '| `other_tool` |'))).toEqual(unordered([
      { place: 'spec table', kind: 'holds', row: 'tool-b other_tool' },
      { place: 'spec table', kind: 'lacks', row: B },
    ]));
    expect(gapsIn(edit(DOC_README, 'Two commands expose', 'Eight commands expose'), DOC_SPEC)).toEqual(unordered([{ place: 'README counts', kind: 'reads', count: 1, number: 8 }]));
    expect(gapsIn(DOC_README, edit(DOC_SPEC, '(the two', '(the many'))).toEqual(unordered([{ place: 'spec counts', kind: 'reads', count: 2, number: Number.NaN }]));
  });
});
