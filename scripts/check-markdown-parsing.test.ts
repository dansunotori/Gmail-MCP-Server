import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { checkWith, main } from './check-markdown-parsing.mjs';
import { runMain, withoutInheritedGitEnv } from './git-fixture.js';
import { runCaptured } from './script-support.mjs';
import { expectFindings, expectLocations, sourceCheck } from './source-check-fixture.js';

withoutInheritedGitEnv();

const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

// The check run on files written to a directory of their own (sourceCheck), with no exception
// list, so that a case reads only the files it gives; the check's own list is read on the tracked
// tree.
const check = sourceCheck(checkWith([]), 'git ls-files -z', {});

// An exception list of the cases' own: one pattern of scripts/listed.mjs, by design.
const LISTED_HERE = [{ file: 'scripts/listed.mjs', within: 'plainWords', literal: '/[$`\\\\]/', reason: 'reads a shell command line, not a document' }];
const listedSource = (expression: string) => ["export const document = 'README.md';", 'export function plainWords(quoted) {', `  return ${expression};`, '}', ''].join('\n');
const checkListed = sourceCheck(checkWith(LISTED_HERE), 'git ls-files -z', {});

// The check with a list of the cases' own of texts naming Markdown other than as a path: md as a
// format in scripts/formats.ts.
const checkUnnamed = sourceCheck(checkWith([], [{ file: 'scripts/formats.ts', text: 'md', reason: 'an attachment format, not a file read' }]), 'git ls-files -z', {});

// A file reading README.md through a read helper, as the command-list parity test does, ending in
// the line given.
const readerWith = (line: string) => [
  "import fs from 'node:fs';",
  "import path from 'node:path';",
  'const root = process.cwd();',
  "const read = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');",
  "const lines = read('README.md').split('\\n');",
  line,
  '',
].join('\n');

// A module holding a startsWith call opening with a table row (line 2) and a regular expression
// matching a heading (line 3).
const HAND_PARSER = [
  'export const rowsOf = (lines: string[]) => lines.filter(line =>',
  "  line.startsWith('| ')",
  '  || /^#{2,3} /.test(line));',
  '',
].join('\n');

describe('check-markdown-parsing.mjs', () => {
  it('fails on a startsWith call opening with a table row in a file reading README.md, naming its file and line', () => {
    expectFindings(check({ 'scripts/reader.test.ts': readerWith("export const rows = lines.filter(line => line.startsWith('| '));") }), 'scripts/reader.test.ts', [6]);
  });

  it('fails on a startsWith call opening with a table row whose later arguments are spread, directly or through call', () => {
    const tests = [
      'const positions = [0];',
      "export const rows = lines.filter(line => line.startsWith('| ', ...positions));",
      "export const called = lines.filter(line => String.prototype.startsWith.call(line, '| ', ...positions));",
    ].join('\n');
    expectFindings(check({ 'scripts/reader.test.ts': readerWith(tests) }), 'scripts/reader.test.ts', [7, 8]);
  });

  it('fails on a startsWith call whose argument a type assertion gives a literal type opening with a heading', () => {
    expectFindings(check({ 'scripts/reader.test.ts': readerWith("const prefix: string = '#';\nexport const headings = lines.filter(line => line.startsWith(prefix as '#'));") }), 'scripts/reader.test.ts', [7]);
  });

  it('fails on a startsWith call whose argument is a `+` the source does not give whole, a type assertion giving it a literal type opening with a heading', () => {
    expectFindings(check({ 'scripts/reader.test.ts': readerWith("const prefix: string = '##';\nexport const headings = lines.filter(line => line.startsWith((prefix + ' ') as '## '));") }), 'scripts/reader.test.ts', [7]);
  });

  it('fails on a regular expression matching a heading in a file reading README.md, naming its file and line', () => {
    expectFindings(check({ 'scripts/reader.test.ts': readerWith('export const headings = lines.filter(line => /^#{2,3} /.test(line));') }), 'scripts/reader.test.ts', [6]);
  });

  it('fails on hand parsing in a file reading a Markdown file by a path a template or a `+` builds from constants, naming each file and line', () => {
    const reading = (...lines: string[]) => [...lines, 'export const headings = (text: string) => text.split(/^#{2,3} /m);', ''].join('\n');
    expectLocations(check({
      'scripts/template.test.ts': reading("const ext = 'md';", 'export const document = `README.${ext}`;'),
      'scripts/sum.test.ts': reading("const ext = 'md';", "export const document = 'README.' + ext;"),
    }), ['scripts/template.test.ts:3', 'scripts/sum.test.ts:3']);
  });

  it('fails on hand parsing in a file reading a Markdown file by a path constant it imports by name, as a namespace or as the default, naming each file and line', () => {
    const paths = [
      "const ext = 'md';",
      'export const README_PATH = `README.${ext}`;',
      "const spec = 'docs/spec' + '.' + ext;",
      'export { spec as SPEC };',
      "const guide = 'docs/guide.' + ext;",
      'export { guide as default };',
      '',
    ].join('\n');
    const reading = (binding: string) => [`import ${binding} from './paths.js';`, 'export const headings = (text: string) => text.split(/^#{2,3} /m);', ''].join('\n');
    expectLocations(check({
      'scripts/paths.ts': paths,
      'scripts/named.test.ts': reading('{ README_PATH as readme }'),
      'scripts/namespace.test.ts': reading('* as paths'),
      'scripts/default.test.ts': reading('guide'),
    }), ['scripts/named.test.ts:2', 'scripts/namespace.test.ts:2', 'scripts/default.test.ts:2']);
  });

  it('fails on hand parsing in a file that loads a file naming a Markdown file, through any chain of files and by any string naming it, whatever takes the string', () => {
    const paths = "export const GUIDE = 'README.md';\nexport const words = (text: string) => text.split(' ');\n";
    const parsing = 'export const headings = (text: string) => text.split(/^#{2,3} /m);';
    const loading = (...lines: string[]) => [...lines, parsing, ''].join('\n');
    expectLocations(check({
      'scripts/paths.ts': paths,
      'scripts/relay.ts': "import { GUIDE } from './paths.js';\nexport { GUIDE };\n",
      'scripts/outer.ts': "export { GUIDE as PATH } from './relay.js';\n",
      'scripts/chained.test.ts': loading("import { PATH } from './outer.js';"),
      'scripts/other.test.ts': loading("import { words } from './paths.js';"),
      'scripts/dynamic.test.ts': loading("const paths = await import('./paths.js');"),
      'scripts/wrapped.test.ts': loading("const paths = (require)('./paths.js');"),
      'scripts/aliased.test.ts': loading("import { createRequire as makeRequire } from 'node:module';", 'const load = makeRequire(import.meta.url);', "const paths = load('./paths.js');"),
      'scripts/held.test.ts': loading("const target = './paths.js';", 'export const load = () => import(/* given */ `${target}`);'),
    }), [
      'scripts/chained.test.ts:2', 'scripts/other.test.ts:2', 'scripts/dynamic.test.ts:2', 'scripts/wrapped.test.ts:2', 'scripts/aliased.test.ts:4',
      'scripts/held.test.ts:2', 'scripts/held.test.ts:3',
    ]);
  });

  it('follows a specifier written percent-encoded to the file it names, as an ES module import does', () => {
    expectFindings(check({
      'scripts/reader.test.ts': readerWith("import { rowsOf } from './heading%20rows.js';\nexport const rows = rowsOf(lines);"),
      'scripts/heading rows.ts': HAND_PARSER,
    }), 'scripts/heading rows.ts', [2, 3]);
  });

  it('follows a specifier whose file name holds a percent-encoded # or ?, its own query and fragment stripped before it is decoded', () => {
    expectLocations(check({
      'scripts/reader.test.ts': readerWith("import { rowsOf } from './rows%23table.js';\nimport { rowsOf as wide } from './cols%3Fwide.js?fresh=1#top';\nexport const rows = rowsOf(lines);"),
      'scripts/rows#table.ts': HAND_PARSER,
      'scripts/cols?wide.ts': HAND_PARSER,
    }), ['scripts/rows#table.ts:2', 'scripts/rows#table.ts:3', 'scripts/cols?wide.ts:2', 'scripts/cols?wide.ts:3']);
  });

  it('follows a path a CommonJS loader takes whole, a # or ? in its file name included', () => {
    expectLocations(check({
      'scripts/reader.test.ts': readerWith("import { createRequire } from 'node:module';\nconst load = createRequire(import.meta.url);\nexport const { rowsOf } = load('./hash#rows.ts');\nexport const { colsOf } = load('./ask?cols.ts');"),
      'scripts/hash#rows.ts': HAND_PARSER,
      'scripts/ask?cols.ts': HAND_PARSER,
    }), ['scripts/hash#rows.ts:2', 'scripts/hash#rows.ts:3', 'scripts/ask?cols.ts:2', 'scripts/ask?cols.ts:3']);
  });

  it('reads a path or specifier a `+` of strings gives whole, as the Markdown file it names and the module it loads', () => {
    expectLocations(check({
      'scripts/split.test.ts': ["export const document = 'README.m' + 'd';", 'export const headings = (text: string) => text.split(/^#{2,3} /m);', ''].join('\n'),
      'scripts/reader.test.ts': readerWith("export const { rowsOf } = await import('./' + 'rows.js');"),
      'scripts/rows.ts': HAND_PARSER,
    }), ['scripts/split.test.ts:2', 'scripts/rows.ts:2', 'scripts/rows.ts:3']);
  });

  it('reads the opening a string test\'s argument writes before the literal type an assertion gives it', () => {
    const tests = ["export const headings = lines.filter(line => line.startsWith('#' as 'prefix'));", "export const titles = lines.filter(line => line.startsWith(('# ') as 'plain'));"].join('\n');
    expectFindings(check({ 'scripts/reader.test.ts': readerWith(tests) }), 'scripts/reader.test.ts', [6, 7]);
  });

  it('fails on hand parsing in a file writing the md extension apart from the name it ends, however the path is built', () => {
    const reading = (...lines: string[]) => [...lines, 'export const headings = (text: string) => text.split(/^#{2,3} /m);', ''].join('\n');
    expectLocations(check({
      'scripts/defaulted.test.ts': reading("export const document = (requested?: string) => 'README.' + (requested ?? 'md');"),
      'scripts/looped.test.ts': reading("const ext = 'md';", 'export const documents = (names: string[]) => { const paths = []; for (const base of names) paths.push(base + "." + ext); return paths; };'),
      'scripts/template.test.ts': reading("const { kind: ext } = { kind: 'md' };", 'export const document = (base: string) => `${base}.${ext}`;'),
    }), ['scripts/defaulted.test.ts:2', 'scripts/looped.test.ts:3', 'scripts/template.test.ts:3']);
  });

  it('fails on no call of a function of the file\'s own named require, whose argument names no module', () => {
    const local = ['const require = (value: unknown) => value !== undefined;', 'export const checked = require(process.argv[2]);'].join('\n');
    expectFindings(check({ 'scripts/local.test.ts': readerWith(`${local}\nexport const headings = lines.filter(line => /^#{2,3} /.test(line));`) }), 'scripts/local.test.ts', [8]);
  });

  it('leaves out of the scope a file whose only Markdown text its list of texts naming Markdown other than as a path gives, and fails on an entry whose text or file is gone', () => {
    const formats = "export const FORMATS = ['txt', 'md'];\nexport const headings = (text: string) => text.split(/^#{2,3} /m);\n";
    expect(checkUnnamed({ 'scripts/formats.ts': formats })).toEqual({ code: 0, stderr: '' });
    expectFindings(check({ 'scripts/formats.ts': formats }), 'scripts/formats.ts', [2]);
    expectLocations(checkUnnamed({ 'scripts/formats.ts': "export const FORMATS = ['txt'];\n" }), ['scripts/formats.ts']);
    expectLocations(checkUnnamed({ 'scripts/other.ts': 'export const other = 1;\n' }), ['scripts/formats.ts']);
    expectLocations(checkUnnamed({ 'scripts/formats.ts': formats }, { 'scripts/formats.ts': 0o000 }), ['scripts/formats.ts']);
  });

  it('follows a relative import of a directory to its index file, written with or without a closing slash, or as . or ..', () => {
    const importing = (specifier: string) => readerWith(`import { rowsOf } from '${specifier}';\nexport const rows = rowsOf(lines);`);
    expectLocations(check({
      'scripts/a/reader.test.ts': importing('./rows'),
      'scripts/a/rows/index.ts': HAND_PARSER,
      'scripts/b/reader.test.ts': importing('./rows/'),
      'scripts/b/rows/index.ts': HAND_PARSER,
      'scripts/c/reader.test.ts': importing('.'),
      'scripts/c/index.ts': HAND_PARSER,
      'scripts/d/e/reader.test.ts': importing('..'),
      'scripts/d/index.ts': HAND_PARSER,
    }), ['a/rows', 'b/rows', 'c', 'd'].flatMap(directory => [`scripts/${directory}/index.ts:2`, `scripts/${directory}/index.ts:3`]));
  });

  it('follows an import naming a directory, by a closing slash or as . or .., to its index file though a file of the same name stands beside the directory', () => {
    const importing = (specifier: string) => readerWith(`import { rowsOf } from '${specifier}';\nexport const rows = rowsOf(lines);`);
    // A file the check would report on, were it followed.
    const beside = 'export const rowsOf = (lines: string[]) => lines.filter(line => /^#/.test(line));\n';
    expectLocations(check({
      'scripts/a/reader.test.ts': importing('./rows/'),
      'scripts/a/rows.ts': beside,
      'scripts/a/rows/index.ts': HAND_PARSER,
      'scripts/c/reader.test.ts': importing('.'),
      'scripts/c.ts': beside,
      'scripts/c/index.ts': HAND_PARSER,
      'scripts/d/e/reader.test.ts': importing('..'),
      'scripts/d.ts': beside,
      'scripts/d/index.ts': HAND_PARSER,
    }), ['a/rows', 'c', 'd'].flatMap(directory => [`scripts/${directory}/index.ts:2`, `scripts/${directory}/index.ts:3`]));
  });

  it('fails on the hand parsing of a module a file reading README.md imports, naming its file and lines', () => {
    expectFindings(check({
      'scripts/reader.test.ts': readerWith("import { rowsOf } from './rows.js';\nexport const rows = rowsOf(lines);"),
      'scripts/rows.ts': HAND_PARSER,
    }), 'scripts/rows.ts', [2, 3]);
  });

  it('follows a relative import whose specifier carries a query or a fragment to the file it names', () => {
    expectFindings(check({
      'scripts/reader.test.ts': readerWith("import { rowsOf } from './rows.js?fresh=1#top';\nexport const rows = rowsOf(lines);"),
      'scripts/rows.ts': HAND_PARSER,
    }), 'scripts/rows.ts', [2, 3]);
  });

  it('follows an import() whose module the source gives inside parentheses or a type assertion', () => {
    expectFindings(check({
      'scripts/reader.test.ts': readerWith("export const rows = await import((('./rows.js') as string));"),
      'scripts/rows.ts': HAND_PARSER,
    }), 'scripts/rows.ts', [2, 3]);
  });

  it('fails on an import() in a file reading README.md whose module the source does not give, naming its file and line', () => {
    expectFindings(check({ 'scripts/reader.test.ts': readerWith("const helper = './rows.js';\nexport const rows = await import(helper);") }), 'scripts/reader.test.ts', [7]);
  });

  it('passes on hand parsing in a file that names no Markdown file outside its comments and that no file reading one imports', () => {
    const result = check({
      'scripts/rows.ts': `// Rows of the tables of README.md.\n${HAND_PARSER}`,
      'scripts/reader.test.ts': readerWith('export const count = lines.length;'),
    });
    expect(result).toEqual({ code: 0, stderr: '' });
  });

  it('fails on a tracked file that does not parse, though it names no Markdown file and none reading one imports it, naming its file and line', () => {
    expectFindings(check({ 'scripts/broken.mjs': 'export const ready = true;\nexport const broken =\n' }), 'scripts/broken.mjs', [2]);
  });

  it('passes on a pattern its exception list names by file, declaration and source text', () => {
    expect(checkListed({ 'scripts/listed.mjs': listedSource('/[$`\\\\]/.test(quoted)') })).toEqual({ code: 0, stderr: '' });
  });

  it('fails on a listed entry whose pattern is gone from its file, naming the file and the pattern', () => {
    const result = checkListed({ 'scripts/listed.mjs': listedSource("quoted.includes('$')") });
    expect(result.code).toBe(1);
    for (const name of ['scripts/listed.mjs', '/[$`\\\\]/', 'plainWords']) expect(result.stderr).toContain(name);
  });

  // The tree's every .ts and .mjs file goes through the type checker, which takes some seconds.
  it('passes on the tracked tree', () => {
    expect(runMain(main, [], runCaptured, repo)).toEqual({ code: 0, stderr: '' });
  }, 60_000);

  it('fails on a regular expression that finds a heading inside a lookaround, as a split into sections does', () => {
    const splits = ["export const sections = read('README.md').split(/(?=^## )/m);", "export const after = read('README.md').split(/(?<=^#{2} .*\\n)/m);"].join('\n');
    expectFindings(check({ 'scripts/reader.test.ts': readerWith(splits) }), 'scripts/reader.test.ts', [6, 7]);
  });

  it('numbers lines as editors end them, by a line feed, a carriage return or the two together', () => {
    const source = "const document = 'README.md';\r\nconst first = 1;\rconst second = 2;\nexport const headings = /^#{2,3} /;\n";
    expectFindings(check({ 'scripts/reader.test.ts': source }), 'scripts/reader.test.ts', [4]);
  });

  it('numbers lines by their line feeds, a Unicode line or paragraph separator in a string ending none', () => {
    const separators = "export const separators = [' ', ' '];";
    expectFindings(check({ 'scripts/reader.test.ts': readerWith(`${separators}\nexport const headings = lines.filter(line => /^#{2,3} /.test(line));`) }), 'scripts/reader.test.ts', [7]);
  });
});
