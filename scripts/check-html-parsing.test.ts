import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { main } from './check-html-parsing.mjs';
import { withoutInheritedGitEnv } from './git-fixture.js';
import { expectFailed, expectFiles, expectFindings, expectPassed, findingsOf, itPassesOnTheTrackedTree, numbered, sourceCheck } from './source-check-fixture.js';

withoutInheritedGitEnv();

const LISTED = 'src/reply-all-helpers.ts';

// Stand-ins for the files the check lists a pattern of, each holding that pattern alone in the
// function the check names, so that a case reads only the text it gives.
const listedIn = (name: string, pattern: string) => `export function ${name}(value: string) {\n  return value.match(${pattern});\n}\n`;
const STAND_INS = {
  'src/cli/commands.ts': listedIn('createDraftCommand', '/<([^>]*)>/'),
  'src/error-text.ts': listedIn('messageOf', '/^\\s*</'),
  [LISTED]: listedIn('parseEmailAddresses', '/<([^>]+)>/'),
  'src/gmail-batch.ts': listedIn('parseBatchResponse', '/^Content-ID:\\s*<response-(gmail-index-\\d+)>\\s*$/im'),
};

// The check run on files written to a directory of their own (sourceCheck).
const check = sourceCheck(main, 'git ls-files -z -- src', STAND_INS);

// Directories a case makes outside the check's, for a link to point into.
const outsideDirs: string[] = [];
afterAll(() => {
  for (const dir of outsideDirs) fs.rmSync(dir, { recursive: true, force: true });
});

const STRIP = "export const strip = (html: string) =>\n  html.replace(/<[^>]+>/g, ' ');\n";

describe('check-html-parsing.mjs', () => {
  it('fails on a regular expression that matches an HTML tag in source code, naming its file and line', () => {
    expectFindings(check({ 'src/strip.ts': STRIP }), 'src/strip.ts', [2]);
  });

  it('with --json, gives a pattern finding on stdout as its file, line, kind and the text it prints on stderr without the option, with the same exit code', () => {
    const result = check({ 'src/strip.ts': STRIP });
    expectFailed(result, [{ file: 'src/strip.ts', copy: null, line: 2, kind: 'pattern', text: expect.any(String) }]);
    expect(check({ 'src/strip.ts': STRIP }, {}, [])).toEqual({ code: 1, stderr: `${findingsOf(result)[0].text}\n`, stdout: '' });
  });

  it('with --json, gives a file it cannot read as an unreadable finding about the whole file', () => {
    const result = check({ 'src/locked.ts': 'export const locked = 1;\n' }, { 'src/locked.ts': 0o000 });
    expectFailed(result, [{ file: 'src/locked.ts', copy: null, line: null, kind: 'unreadable', text: expect.any(String) }]);
  });

  it('with --json, gives a file that does not parse as an unparsed finding at the line where it stops', () => {
    const result = check({ 'src/unterminated.ts': 'export const plain = 1;\nconst pattern = /g' });
    expectFailed(result, [{ file: 'src/unterminated.ts', copy: null, line: 2, kind: 'unparsed', text: expect.any(String) }]);
  });

  it('with --json, gives a listed pattern gone from its file as a stale-entry finding about the whole file', () => {
    const result = check({ [LISTED]: 'export const none = 1;\n' });
    expectFailed(result, [{ file: LISTED, copy: null, line: null, kind: 'stale-entry', text: expect.any(String) }]);
  });

  it('fails on a RegExp string that matches a character reference, naming its file and line', () => {
    expectFindings(check({ 'src/decode.ts': "const named = 'amp';\nconst entity = new RegExp('&#(\\\\d+);', 'g');\n" }), 'src/decode.ts', [2]);
  });

  it('fails on every pattern that matches a tag or a character reference, however it is written', () => {
    const source = [
      'const breaks = /<(?:br|p)\\b[^>]*>/gi;',
      'const entities = /&([A-Za-z]+);/g;',
      "const tags = new globalThis.RegExp('<[^>]+>', 'g');",
      'const closing = /<(?:x|\\/)/;',
      'const bold = /<[bi]>/;',
      'const named = /&[algtmp]+;/;',
      'const spaced = /<\\s*br\\s*\\/?>/i;',
      'const bracket = /[<][^>]+>/;',
      'const escaped = /\\x26amp;/;',
      'const heading = /<h[1-6]\\b[^>]*>/i;',
      'const section = /<section>/;',
      'const input = /<input\\b/;',
      'const copy = /&copy;/;',
      "const spacedTag = /\\s+<[^>]+>/g;",
      'const upper = /<(?:BR|HR)>/g;',
      'const upperNamed = /&(?:AMP|LT);/g;',
      'const either = /&[A-Za-z]+;|#[\\w-]+/g;',
      "const joined = new RegExp('<' + '[^>]+>', 'g');",
      'const hex = /&#xA0;/i;',
      'const quoteBlock = /<(?:div|span) class="gmail_quote">/;',
      'const range = /[;-=]+/;',
      'const coded = /\\u{3c}br>/u;',
      'const nested = /[[a-z]&]/v;',
      'const both = /[<&]/;',
      'const intersected = /[\\x3c&&\\S][^>]+>/v;',
      'const intersectedClass = /[[<]&&[^>]][^>]+>/v;',
      'const subtracted = /[[<&]--[^&]]amp;/v;',
      'const string = /[\\q{<b>}]/v;',
      'class Pattern extends RegExp {}',
      'const instantiated = (RegExp)<never>;',
      'const instantiatedInside = ((RegExp)<never>);',
      "const instantiatedCall = ((RegExp as unknown as <T>(pattern: string) => RegExp)<unknown>)('<br>');",
      'const built = [String.raw`<br>`].map(RegExp);',
      'const restored = /(?-i:[\\q{<b}--\\q{<B}])/iv;',
      "const { 'RegExp': Destructured } = globalThis;",
      "const destructuredTag = new Destructured('<br>');",
      "const recompiled = /x/.compile('<br>');",
      'const species = RegExp[Symbol.species];',
      "const untyped = (globalThis as any).RegExp('<br>');",
      "const bracketCompiled = /x/['compile']('<br>');",
      "const called = RegExp.call(null, '<br>');",
      "const applied = RegExp['apply'](null, ['<br>']);",
      "const protoCompiled = RegExp.prototype.compile.call(/y/, '<br>');",
      "const asserted = (RegExp as (pattern: string) => RegExp)('<br>');",
      "const assertedCompile = (/z/.compile as (pattern: string) => RegExp)('<br>');",
      "const assertedCall = (RegExp as unknown as { call(self: null, pattern: string): RegExp }).call(null, '<br>');",
      "const assertedApply = (RegExp!).apply(null, ['<br>']);",
      'function viaConstraint<T extends RegExpConstructor>(ctor: T) {',
      "  return ctor('<br>');",
      '}',
      'function viaIntersection(ctor: RegExpConstructor & { extra?: string }) {',
      "  return ctor('<br>');",
      '}',
      'const unknownCtor: unknown = /x/.constructor;',
      "const viaUnknown = (unknownCtor as RegExpConstructor)('<br>');",
      '',
    ];
    expectFindings(check({ 'src/grouped.ts': source.join('\n') }), 'src/grouped.ts', numbered(source).filter(([, text]) => text !== '' && text !== '}').map(([line]) => line));
  });

  it('fails by design on a pattern that names a delimiter but matches no HTML, since whether a pattern matches HTML cannot be decided', () => {
    const source = [
      'const id = /^Content-ID:\\s*<response-(\\d+)>$/;',
      'const digits = /<(?!br)[0-9]+>/;',
      'const nested = /[[0-9]<i>]/v;',
      '',
    ];
    expectFindings(check({ 'src/named.ts': source.join('\n') }), 'src/named.ts', [1, 2, 3]);
  });

  it('passes on a test file holding the same line, and on patterns that name no delimiter as a character they match', () => {
    const near = [
      "import type { RegExp as ImportedType } from './types.js';",
      "export type { RegExp as ExportedType } from './types.js';",
      'const cid = /^[^\\s<>]+$/;',
      'const text = /[^<!&#]+/;',
      'const other = /[^a-z0-9]+/g;',
      'const word = /\\S+/;',
      'const any = /.+/s;',
      'const behind = /(?<!&)draft/;',
      'const ahead = /draft(?=<)/;',
      'const named = /(?<input>\\w+)/;',
      "const and = 'a & b';",
      'const typed: RegExp = /a/;',
      'const exec = (pattern: RegExp, text: string) => pattern.exec(text) as RegExpExecArray;',
      "const plain = new RegExp('[a-z]+', 'g');",
      "const instantiatedCall = ((RegExp as unknown as <T>(pattern: string) => RegExp)<unknown>)('plain');",
      'const emptied = /[\\x3c--\\S][^>]+>/v;',
      'const removed = /[[<a]--[^a]]/v;',
      'const symbol = /\\p{Sm}+/u;',
      'interface RegExp { source: string }',
      'interface Pattern extends RegExp { name: string }',
      'const ignore = (RegExp: number) => 0;',
      'type Constructor = typeof RegExp;',
      'const isPattern = (value: unknown) => value instanceof RegExp;',
      'const isGlobalPattern = (value: unknown) => value instanceof globalThis.RegExp;',
      "const isKeyedPattern = (value: unknown) => value instanceof globalThis['RegExp'];",
      'const isWrappedPattern = (value: unknown) => value instanceof (RegExp);',
      'const testsX = (value: string) => RegExp.prototype.test.call(/x/, value);',
      'const shown = RegExp.prototype.toString.call(/x/);',
      'const sameConstructor = (value: object) => value.constructor === RegExp;',
      'const kind = typeof RegExp;',
      'const errorName = (error: Error) => error.constructor.name;',
      "const wrappedCall = (RegExp.call)(null, 'abc');",
      "const wrappedApply = (RegExp.apply)(null, ['abc']);",
      "const wrappedCompile = (RegExp.prototype.compile.call)(/x/, 'abc');",
      'enum TokenKind { RegExp, Text }',
      "const isToken = (kind: TokenKind) => kind === TokenKind.RegExp || kind === TokenKind['RegExp'];",
      '',
    ].join('\n');
    expectPassed(check({ 'src/strip.test.ts': STRIP, 'src/near.ts': near }));
  });

  it('fails on a tag written out with attributes, a pattern in parentheses or a type assertion, and one that does not compile, invalid flags included', () => {
    const source = [
      'const quote = /<div class="gmail_quote">/;',
      'const css = /<style type="text\\/css">/;',
      "const wrapped = new RegExp(('<[^>]+>'), 'g');",
      "const asserted = new RegExp('<[^>]+>' as const, 'g');",
      "const broken = new RegExp('(<[^>]+>');",
      "const flags = new RegExp('abc', 'gg');",
      '',
    ];
    expectFindings(check({ 'src/written.ts': source.join('\n') }), 'src/written.ts', [1, 2, 3, 4, 5, 6]);
  });

  it('fails on a regular expression the source does not give whole, and on RegExp used other than as the callee it reads', () => {
    const source = [
      "const tagged = (className: string) => new RegExp('<div class=\"' + className + '\">', 'g');",
      "const numbered = (digits: string) => new RegExp('&#' + digits + ';', 'g');",
      'const compare = (operator: string) => new RegExp(`<${operator}body>`);',
      'const plainText = (word: string) => new RegExp(word);',
      "const flagged = (flags: string) => new RegExp('[a-z]+', flags);",
      "const wrappedCallee = new (RegExp)('<br>');",
      "const bracketed = globalThis['RegExp']('&amp;');",
      'const alias = RegExp;',
      'const bound = RegExp.bind(null);',
      'const appliedFrom = (args: [string]) => RegExp.apply(null, args);',
      "const keyed = (key: 'escape') => RegExp[key]('a');",
      "const spreadCall = (args: [null, string]) => RegExp.call(...args);",
      "const spreadCompile = (args: [RegExp, string]) => RegExp.prototype.compile.call(...args);",
      "const viaConstructor = RegExp.prototype.constructor('<br>');",
      "const viaConstructorCall = RegExp.prototype.constructor.call(null, '<br>');",
      "const viaConstructorApply = RegExp.prototype.constructor.apply(null, ['<br>']);",
      "const viaConstructorAsserted = (RegExp.prototype.constructor as any)('<br>');",
      "const boundConstructor = RegExp.prototype.constructor.bind(null, '<br>')();",
      "const reflected = Reflect.apply(RegExp.prototype.constructor, null, ['<br>']);",
      "const constructed = Reflect.construct(RegExp.prototype.constructor, ['<br>']);",
      '',
    ];
    expectFindings(check({ 'src/dynamic.ts': source.join('\n') }), 'src/dynamic.ts', [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
  });

  it('lets a listed pattern stand only as the one occurrence listed: two in its function both fail, and one in another function fails', () => {
    const listedOnce = 'export function parseEmailAddresses(value: string) {\n  return value.match(/<([^>]+)>/);\n}\n';
    expectPassed(check({ [LISTED]: listedOnce }));
    const twice = 'export function parseEmailAddresses(value: string) {\n  const stripped = value.replace(/<([^>]+)>/, "");\n  return value.match(/<([^>]+)>/);\n}\n';
    expectFindings(check({ [LISTED]: twice }), LISTED, [2, 3]);
    const elsewhere = `${listedOnce}export const strip = (html: string) => html.replace(/<([^>]+)>/, '');\n`;
    expectFindings(check({ [LISTED]: elsewhere }), LISTED, [4]);
    const wrapped = 'export const parseEmailAddresses = ((value: string) => value.match(/<([^>]+)>/)) as (value: string) => RegExpMatchArray | null;\n';
    expectPassed(check({ [LISTED]: wrapped }));
  });

  it('fails on a source file that does not parse, naming the line where it stops, and nothing about a pattern listed in it', () => {
    expectFindings(check({ 'src/unterminated.ts': 'export const plain = 1;\nconst pattern = /g' }), 'src/unterminated.ts', [2]);
    expectFindings(check({ [LISTED]: `${STAND_INS[LISTED]}const pattern = /g` }), LISTED, [4]);
  });

  it('reads the standard library whatever a file directs, so a file turning it off leaves the other files read', () => {
    const files = { 'src/no-library.ts': '/// <reference no-default-lib="true"/>\nexport const plain = 1;\n', 'src/compiled.ts': "export const compiled = /x/.compile('<br>');\n" };
    expectFindings(check(files), 'src/compiled.ts', [1]);
  });

  it('fails on a tracked source file missing from the working tree, naming it and nothing about the patterns listed in it', () => {
    for (const file of [LISTED, 'src/gone.ts']) expectFiles(check({ [file]: null }), [file]);
  });

  it('fails on a tracked source file under a directory that is a link or not a directory, and checks the other files', () => {
    const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'check-html-parsing-outside-')));
    outsideDirs.push(outside);
    fs.writeFileSync(path.join(outside, 'plain.ts'), 'export const plain = 1;\n');
    expectFiles(check({ 'src/lib': { link: outside }, 'src/strip.ts': STRIP, 'src/lib/plain.ts': null }), ['src/lib/plain.ts', 'src/strip.ts']);
    expectFiles(check({ 'src/lib': 'not a directory\n', 'src/strip.ts': STRIP, 'src/lib/plain.ts': null }), ['src/lib/plain.ts', 'src/strip.ts']);
  });

  it('fails on a tracked source file it cannot read, naming it, and checks the other files', () => {
    expectFiles(check({ 'src/locked.ts': 'export const locked = 1;\n', 'src/strip.ts': STRIP }, { 'src/locked.ts': 0o000 }), ['src/locked.ts', 'src/strip.ts']);
    expectFiles(check({ 'src/closed/inside.ts': 'export const inside = 1;\n', 'src/strip.ts': STRIP }, { 'src/closed': 0o000 }), ['src/closed/inside.ts', 'src/strip.ts']);
  });

  it('fails on a tracked source path that is not a regular file', () => {
    const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'check-html-parsing-outside-')));
    outsideDirs.push(outside);
    fs.writeFileSync(path.join(outside, 'plain.ts'), 'export const plain = 1;\n');
    expectFiles(check({ 'src/linked.ts': { link: path.join(outside, 'plain.ts') } }), ['src/linked.ts']);
  });

  itPassesOnTheTrackedTree(main);
});
