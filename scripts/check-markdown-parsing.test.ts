import { describe, expect, it } from 'vitest';
import { checkWith, main } from './check-markdown-parsing.mjs';
import { withoutInheritedGitEnv } from './git-fixture.js';
import { expectFailed, expectFindings, expectLocations, expectPassed, findingsOf, itPassesOnTheTrackedTree, sourceCheck } from './source-check-fixture.js';

withoutInheritedGitEnv();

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

  it('with --json, gives a startsWith call opening with a table row as a string-test finding at its line, the text being what stderr prints without the option', () => {
    const files = { 'scripts/reader.test.ts': readerWith("export const rows = lines.filter(line => line.startsWith('| '));") };
    const result = check(files);
    expectFailed(result, [{ file: 'scripts/reader.test.ts', copy: null, line: 6, kind: 'string-test', text: expect.any(String) }]);
    expect(check(files, {}, [])).toEqual({ code: 1, stderr: `${findingsOf(result)[0].text}\n`, stdout: '' });
  });

  it('with --json, gives an import() and a require call whose module the source does not give as computed-import findings at their lines', () => {
    const result = check({ 'scripts/reader.test.ts': readerWith("const helper = './rows.js';\nexport const rows = await import(helper);\nexport const more = require(helper);") });
    expectFailed(result, [7, 8].map(line => ({ file: 'scripts/reader.test.ts', copy: null, line, kind: 'computed-import', text: expect.any(String) })));
  });

  it('with --json, gives a listed text naming Markdown other than as a path that its file does not write as a stale-entry finding about the whole file', () => {
    const result = checkUnnamed({ 'scripts/formats.ts': "export const FORMATS = ['txt'];\n" });
    expectFailed(result, [{ file: 'scripts/formats.ts', copy: null, line: null, kind: 'stale-entry', text: expect.any(String) }]);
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
    expectPassed(checkUnnamed({ 'scripts/formats.ts': formats }));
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

  it('fails on a require call in a file reading README.md whose path the source does not give, in a TypeScript or a JavaScript file, naming its file and line', () => {
    expectLocations(check({
      'scripts/reader.test.ts': readerWith("const helper = './rows.js';\nexport const rows = require(helper);"),
      'scripts/reader.mjs': "const document = 'README.md';\nconst helper = './rows.js';\nexport const rows = (require)(helper);\n",
    }), ['scripts/reader.test.ts:7', 'scripts/reader.mjs:3']);
  });

  it('fails on a module.require call in a file reading README.md whose path the source does not give, naming its file and line', () => {
    expectFindings(check({ 'scripts/reader.test.ts': readerWith("const helper = './rows.js';\nexport const rows = (module.require)(helper);") }), 'scripts/reader.test.ts', [7]);
  });

  it('fails on a call of what a createRequire() call returns, imported under its own name, another or with its module, whose path the source does not give', () => {
    const calling = (binding: string, loader: string) => readerWith(`import ${binding} from 'node:module';\nconst helper = './rows.js';\nexport const rows = ${loader}(helper);`);
    expectLocations(check({
      'scripts/named.test.ts': calling('{ createRequire }', 'createRequire(import.meta.url)'),
      'scripts/aliased.test.ts': calling('{ createRequire as makeRequire }', '(makeRequire(import.meta.url))'),
      'scripts/namespace.test.ts': calling('* as nodeModule', 'nodeModule.createRequire(import.meta.url)'),
    }), ['scripts/named.test.ts:8', 'scripts/aliased.test.ts:8', 'scripts/namespace.test.ts:8']);
  });

  it('fails on a call of a name a const binds to a createRequire() call, require included, whose path the source does not give', () => {
    const calling = (name: string) => readerWith(`import { createRequire } from 'node:module';\nconst ${name} = (createRequire(import.meta.url));\nconst helper = './rows.js';\nexport const rows = ${name}(helper);`);
    expectLocations(check({ 'scripts/load.test.ts': calling('load'), 'scripts/require.test.ts': calling('require') }), ['scripts/load.test.ts:9', 'scripts/require.test.ts:9']);
  });

  it('fails on a call of a loader made by a createRequire destructured from what require or import() gives, under its own name or another', () => {
    const calling = (...lines: string[]) => readerWith([...lines, "const helper = './rows.js';", 'export const rows = load(helper);'].join('\n'));
    expectLocations(check({
      'scripts/required.test.ts': calling("const { createRequire } = require('node:module');", 'const load = createRequire(__filename);'),
      'scripts/imported.test.ts': calling("const { 'createRequire': make } = await import('node:module');", 'const load = make(import.meta.url);'),
    }), ['scripts/required.test.ts:9', 'scripts/imported.test.ts:9']);
  });

  it('fails on a call of a loader made by a createRequire destructured by a key in brackets that the source gives whole', () => {
    const calling = (key: string) => readerWith(`const { [${key}]: make } = await import('node:module');\nconst load = make(import.meta.url);\nconst helper = './rows.js';\nexport const rows = load(helper);`);
    expectLocations(check({
      'scripts/keyed.test.ts': calling("'createRequire'"),
      'scripts/joined.test.ts': calling("('create' + 'Require')"),
    }), ['scripts/keyed.test.ts:9', 'scripts/joined.test.ts:9']);
  });

  it('fails on a call of module.require or of what a createRequire member returns, the member written as a key in brackets', () => {
    const calling = (loader: string) => readerWith(`import * as nodeModule from 'node:module';\nconst helper = './rows.js';\nexport const rows = ${loader}(helper);`);
    expectLocations(check({
      'scripts/member.test.ts': calling("module['require']"),
      'scripts/maker.test.ts': calling("nodeModule['createRequire'](import.meta.url)"),
    }), ['scripts/member.test.ts:8', 'scripts/maker.test.ts:8']);
  });

  // A file reading README.md that imports createRequire by its name and with its module, then
  // holds the lines given, the first of them line 8.
  const withModule = (...lines: string[]) => readerWith(["import { createRequire } from 'node:module';", "import * as nodeModule from 'node:module';", ...lines].join('\n'));

  it('fails where a loader goes anywhere but a call, bound to another name, kept, passed, returned, assigned or exported, naming the line it is written on', () => {
    const made = 'const load = createRequire(import.meta.url);';
    expectLocations(check({
      'scripts/bound.test.ts': withModule('const load = (require);', "export const rows = load('./rows.js');"),
      'scripts/member.test.ts': withModule('let load = module.require;'),
      'scripts/kept.test.ts': withModule('export const tools = { load: require };'),
      'scripts/short.test.ts': withModule('export const tools = { require };'),
      'scripts/passed.test.ts': withModule('export const rows = [process.argv[2]].map(require);'),
      'scripts/returned.test.ts': withModule('export const loader = () => require;'),
      'scripts/applied.test.ts': withModule('export const rows = require.call(null, process.argv[2]);'),
      'scripts/made.test.ts': withModule('export const tools = { load: createRequire(import.meta.url) };'),
      'scripts/assigned.test.ts': withModule('let load;', 'load = createRequire(import.meta.url);'),
      'scripts/again.test.ts': withModule(made, 'export const again = load;'),
      'scripts/exported.test.ts': withModule(made, 'export { load };'),
    }), ['bound', 'member', 'kept', 'short', 'passed', 'returned', 'applied', 'made'].map(form => `scripts/${form}.test.ts:8`)
      .concat(['assigned', 'again', 'exported'].map(form => `scripts/${form}.test.ts:9`)));
  });

  it('fails where createRequire, under its name or as a member, goes anywhere but a call, naming the line it is written on', () => {
    expectLocations(check({
      'scripts/bound.test.ts': withModule('const make = (createRequire);', 'export const load = make(import.meta.url);'),
      'scripts/member.test.ts': withModule("const make = nodeModule['createRequire'];"),
      'scripts/short.test.ts': withModule('export const tools = { createRequire };'),
      'scripts/getter.test.ts': withModule('export const tools = { get createRequire() { return createRequire; } };'),
      'scripts/field.test.ts': withModule('export class Tools { make = createRequire as typeof createRequire; }'),
      'scripts/chosen.test.ts': withModule('export const pick = (enabled: boolean) => (enabled ? createRequire : undefined);'),
      'scripts/nested.test.ts': withModule('const { tools: { createRequire: make } } = { tools: { createRequire } };', 'export const load = typeof make;'),
    }), ['bound', 'member', 'short', 'getter', 'field', 'chosen', 'nested'].map(form => `scripts/${form}.test.ts:8`));
  });

  it('fails where a loader goes into the expression a class extends, and where createRequire is exported from the module it comes from, under its name or another', () => {
    expectLocations(check({
      'scripts/base.test.ts': withModule('const withLoader = (load: unknown) => class { loader = load; };', 'export class Reader extends withLoader(createRequire(import.meta.url)) {}'),
      'scripts/renamed.test.ts': readerWith("export { createRequire as make } from 'node:module';"),
      'scripts/named.test.ts': readerWith("export { createRequire } from 'node:module';"),
    }), ['scripts/base.test.ts:9', 'scripts/renamed.test.ts:6', 'scripts/named.test.ts:6']);
  });

  it('passes on a name bound to a call of itself, on a member named require exported from another module, and on a class that implements a type named after createRequire', () => {
    expectPassed(check({
      'scripts/self.test.ts': readerWith('declare var value: undefined | (() => unknown);\nvar value = value?.();\nexport const held = value;'),
      'scripts/reexport.test.ts': readerWith("export { require } from './helpers.js';"),
      'scripts/typed.test.ts': withModule('interface Maker { make: typeof createRequire }', 'export class Tools implements Maker { make!: typeof createRequire; }'),
      'scripts/types.test.ts': withModule("export type { createRequire as Maker } from 'node:module';", 'export { type createRequire };'),
      'scripts/rest.test.ts': readerWith('const helpers = { createRequire: 1, other: 2 };\nexport const { ...createRequire } = helpers;\nexport const kept = createRequire;'),
      'scripts/module.test.ts': readerWith("export const id = typeof module === 'object' ? module.id : '';\nexport const { filename, paths: [first] } = module;"),
    }));
  });

  it('fails where a destructuring assignment takes a loader or createRequire, or gives a name one as its default', () => {
    expectLocations(check({
      'scripts/default.test.ts': withModule('let load: unknown;', '({ load = createRequire(import.meta.url) } = {} as { load?: unknown });'),
      'scripts/bare.test.ts': withModule('let load: unknown;', '({ load = require } = {} as { load?: unknown });'),
      'scripts/taken.test.ts': withModule('let load: unknown;', '({ require: load } = module);'),
      'scripts/maker.test.ts': withModule('let make: unknown;', '({ createRequire: make } = nodeModule);'),
      'scripts/short.test.ts': readerWith("let createRequire: unknown;\n({ createRequire } = await import('node:module'));"),
    }), ['default', 'bare', 'taken', 'maker'].map(form => `scripts/${form}.test.ts:9`).concat('scripts/short.test.ts:7'));
  });

  it('fails where module goes anywhere but a member read by a key the source gives or a destructuring that names each member it takes', () => {
    expectLocations(check({
      'scripts/bound.test.ts': readerWith("const held = module;\nexport const rows = held.require('./rows.js');"),
      'scripts/keyed.test.ts': readerWith('export const loaded = module[process.argv[2]];'),
      'scripts/rest.test.ts': readerWith('export const { ...rest } = module;'),
      'scripts/computed.test.ts': readerWith('export const { [process.argv[2]]: taken } = module;'),
    }), ['bound', 'keyed', 'rest', 'computed'].map(form => `scripts/${form}.test.ts:6`));
  });

  const TYPED_LOADER = '(require as <T>(id: string) => T)<unknown>';

  it('reads a loader written with type arguments of its own as the value it is: bound to a name it fails, and called with a path the source does not give it fails', () => {
    expectLocations(check({
      'scripts/bound.test.ts': withModule(`const load = ${TYPED_LOADER};`, "export const rows = load('./rows.js');"),
      'scripts/computed.test.ts': withModule(`export const rows = (${TYPED_LOADER})(process.argv[2]);`),
    }), ['scripts/bound.test.ts:8', 'scripts/computed.test.ts:8']);
  });

  it('fails where an exported declaration binds a name to a loader or takes createRequire, as where the name is exported after', () => {
    expectLocations(check({
      'scripts/made.test.ts': withModule('export const load = createRequire(import.meta.url);'),
      'scripts/taken.test.ts': withModule('export const { require: load } = module;'),
      'scripts/maker.test.ts': readerWith("export const { createRequire: make } = await import('node:module');"),
      'scripts/nested.test.ts': readerWith("export const { tools: { createRequire } } = await import('./tools.js');"),
    }), ['scripts/made.test.ts:8', 'scripts/taken.test.ts:8', 'scripts/maker.test.ts:6', 'scripts/nested.test.ts:6']);
  });

  it('passes on a loader a let binds, called with a string, where an assignment, a pattern or a for loop writes another value over the name on the way', () => {
    expectPassed(check({
      'scripts/reassigned.test.ts': withModule('let load = createRequire(import.meta.url);', 'if (process.argv[2]) load = ((id: string) => id) as typeof load;', "export const rows = load('./rows.js');"),
      'scripts/pattern.test.ts': withModule('let load = createRequire(import.meta.url);', 'const own = (id: string) => id;', '[load] = [own as typeof load];', '({ own: load } = { own: own as typeof load });',
        'for (load of [] as (typeof load)[]) break;', "export const rows = load('./rows.js');"),
    }));
  });

  it('fails on a call of a loader a let binds whose path the source does not give, though the name is assigned another value on the way', () => {
    const own = 'const own = ((id: string) => id) as unknown;';
    expectLocations(check({
      'scripts/reassigned.test.ts': withModule('let load = createRequire(import.meta.url);', own, 'load = own as typeof load;', 'export const rows = load(process.argv[2]);'),
      'scripts/pattern.test.ts': withModule('let load = createRequire(import.meta.url);', own, '[load] = [own as typeof load];', 'export const rows = load(process.argv[2]);'),
    }), ['scripts/reassigned.test.ts:11', 'scripts/pattern.test.ts:11']);
  });

  it('fails on a createRequire member the file writes as a function of its own, called with a path the source does not give or going anywhere but a call', () => {
    const own = 'const local = { createRequire: () => (value: unknown) => String(value) };';
    expectLocations(check({
      'scripts/called.test.ts': readerWith(`${own}\nexport const text = local.createRequire()(process.argv[2]);`),
      'scripts/bound.test.ts': readerWith(`${own}\nconst make = local.createRequire;\nexport const text = make()(process.argv[2]);`),
    }), ['scripts/called.test.ts:7', 'scripts/bound.test.ts:7']);
  });

  it('passes on a loader under typeof, a member read from one, createRequire named in a type and a name bound to a function of the file\'s own', () => {
    expectPassed(check({
      'scripts/typeof.test.ts': withModule("export const loads = typeof require === 'function' && typeof createRequire === 'function';"),
      'scripts/resolve.test.ts': withModule("export const where = createRequire(import.meta.url).resolve('typescript');", 'export const cached = require.cache;'),
      'scripts/type.test.ts': withModule('export type Maker = typeof createRequire;', 'export type Module = typeof nodeModule.createRequire;'),
      'scripts/own.test.ts': readerWith('const pick = (value: unknown) => value !== undefined;\nconst load = pick;\nexport const checked = load(process.argv[2]);'),
    }));
  });

  it('fails on a call of a name a let or a var binds to a createRequire() call, or of require taken by destructuring module, whose path the source does not give', () => {
    const calling = (binding: string) => withModule(binding, "const helper = './rows.js';", 'export const rows = load(helper);');
    expectLocations(check({
      'scripts/let.test.ts': calling('let load = createRequire(import.meta.url);'),
      'scripts/var.test.ts': calling('var load = (createRequire(import.meta.url));'),
      'scripts/taken.test.ts': calling("const { ['require']: load } = module;"),
    }), ['scripts/let.test.ts:10', 'scripts/var.test.ts:10', 'scripts/taken.test.ts:10']);
  });

  it('passes on a call, with a string or a `+` of strings, of a name a let or a var binds to a createRequire() call, of require taken by destructuring module and of a loader written with type arguments of its own', () => {
    expectPassed(check({
      'scripts/let.test.ts': withModule('let load = createRequire(import.meta.url);', "export const rows = load('./rows.js');"),
      'scripts/var.test.ts': withModule('var load = createRequire(import.meta.url);', "export const rows = load('./' + 'rows.js');"),
      'scripts/taken.test.ts': withModule('const { require: load } = module;', "export const rows = load('./rows.js');"),
      'scripts/typed.test.ts': withModule(`export const rows = (${TYPED_LOADER})('./rows.js');`),
    }));
  });

  it('fails on a call of a loader or of what createRequire returns written inside a type assertion', () => {
    const calling = (loader: string) => readerWith(`import { createRequire } from 'node:module';\nconst helper = './rows.js';\nexport const rows = ${loader}(helper);`);
    expectLocations(check({
      'scripts/bare.test.ts': calling('(require as (id: string) => unknown)'),
      'scripts/made.test.ts': calling('(createRequire as typeof createRequire)(import.meta.url)!'),
    }), ['scripts/bare.test.ts:8', 'scripts/made.test.ts:8']);
  });

  it('checks the module a string, or a `+` of strings, passed to each loader names, as it does for any text naming a file, and reports nothing where the call is written', () => {
    const loading = (...lines: string[]) => readerWith(["import { createRequire } from 'node:module';", ...lines].join('\n'));
    expectLocations(check({
      'scripts/bare.test.ts': loading("export const rows = require('./bare-rows.js');"),
      'scripts/bare-rows.ts': HAND_PARSER,
      'scripts/member.test.ts': loading("export const rows = module.require('./' + 'member-rows.js');"),
      'scripts/member-rows.ts': HAND_PARSER,
      'scripts/made.test.ts': loading("export const rows = createRequire(import.meta.url)('./made-rows.js');"),
      'scripts/made-rows.ts': HAND_PARSER,
      'scripts/bound.test.ts': loading('const load = createRequire(import.meta.url);', "export const rows = load(('./bound-rows.js'));"),
      'scripts/bound-rows.ts': HAND_PARSER,
    }), ['bare', 'member', 'made', 'bound'].flatMap(form => [`scripts/${form}-rows.ts:2`, `scripts/${form}-rows.ts:3`]));
  });

  it('passes on hand parsing in a file that names no Markdown file outside its comments and that no file reading one imports', () => {
    const result = check({
      'scripts/rows.ts': `// Rows of the tables of README.md.\n${HAND_PARSER}`,
      'scripts/reader.test.ts': readerWith('export const count = lines.length;'),
    });
    expectPassed(result);
  });

  it('fails on a tracked file that does not parse, though it names no Markdown file and none reading one imports it, naming its file and line', () => {
    expectFindings(check({ 'scripts/broken.mjs': 'export const ready = true;\nexport const broken =\n' }), 'scripts/broken.mjs', [2]);
  });

  it('passes on a pattern its exception list names by file, declaration and source text', () => {
    expectPassed(checkListed({ 'scripts/listed.mjs': listedSource('/[$`\\\\]/.test(quoted)') }));
  });

  it('fails on a listed entry whose pattern is gone from its file, naming the file and the pattern', () => {
    const result = checkListed({ 'scripts/listed.mjs': listedSource("quoted.includes('$')") });
    expectFailed(result, [{ file: 'scripts/listed.mjs', copy: null, line: null, kind: 'stale-entry', text: expect.any(String) }]);
    for (const name of ['/[$`\\\\]/', 'plainWords']) expect(findingsOf(result)[0].text).toContain(name);
  });

  itPassesOnTheTrackedTree(main);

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
