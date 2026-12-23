#!/usr/bin/env node
// Refuses hand-written HTML parsing in src: HTML is converted only by libraries (html-to-text for
// text, turndown for Markdown), so a regular expression in source code outside the tests that
// names `<`, which opens an HTML tag, or `&`, which opens a character reference, as a character
// it matches is taken for a parser written by hand. Each pattern is read through a regular
// expression parser (rulesMet in source-scan.mjs): a delimiter counts written by itself or
// escaped, or written in a class (a member, a range or a `\q{}` string, nested classes and class
// expressions of the v flag included) that, run alone, holds it; inside a lookaround, which
// matches nothing, it does not. Whether a pattern matches HTML cannot be decided, so the rule does
// not try: a pattern naming a delimiter fails though it matches no tag, as `/<(?!br)[0-9]+>/` and
// `/[[0-9]<i>]/v` do, and one that matches no HTML by design is listed below with its reason. A
// pattern that reaches a delimiter only through `.`, an escape such as `\S`, a Unicode property or
// a class that does not write it passes, as `/\S+/` and `/[^a-z]+/` do, and so does one whose
// class writes a delimiter it does not hold, as `/[^<&]+/` does; a class is run with the
// case-insensitive flag a modifier group around it sets. The files are read together by the
// TypeScript type checker (regexPatterns in source-scan.mjs), which finds the standard RegExp
// constructor and the compile method of a RegExp by their types, however they are reached
// (globalThis['RegExp'], a destructured name, an alias): a value counts when any type it can be
// read as is one of theirs, the type asserted over it or its own (parentheses and type assertions
// leave a value as it is, so an assertion neither hides a builder nor stops one being seen), a
// member of a union or intersection, or a type parameter's constraint. Called, directly or through
// call or apply, each gives the pattern and flags of its arguments. A pattern the source does not give
// whole (a template with interpolations, a `+` with a variable operand, flags held in a variable,
// a spread among a call's arguments, apply's arguments held elsewhere), one that does not compile,
// the constructor or compile going anywhere but a call, an access by a key the source gives or the
// operand of instanceof, a comparison or typeof (an alias, an argument, a class's base, bind), a
// value typed Function, which may be the constructor, called, directly or through call or apply,
// or going anywhere such, fail, as patterns that cannot be read; a tracked file that does not parse
// fails at the place the parser stops, and so does one that cannot be read, its permissions or a
// directory's keeping it closed (runSourceCheck in source-scan.mjs); the listed patterns of a file
// not read are not looked for. The
// standard library's declarations are always read, whatever a file directs. A value typed any builds what the checker cannot see, so it is read as the
// constructor only when spelt RegExp. Each pattern gives one finding, naming each delimiter it
// names.
//
//   node scripts/check-html-parsing.mjs   check the tracked src/**/*.ts files of the repository of
//                                         the current directory, *.test.ts aside: each finding on
//                                         stderr; exit 0 when there is none, 1 when there is, 2
//                                         when git cannot answer
//   node scripts/check-html-parsing.mjs --json   the same check and exit codes, the findings on
//                                         stdout as one JSON array of { file, copy, line, kind,
//                                         text }: copy null, line null for a finding about a whole
//                                         file, kind pattern, unreadable, unparsed or stale-entry,
//                                         text the line stderr gives without the option
import { processIo, runDirectly } from './script-support.mjs';
import { patternFindings, runSourceCheck } from './source-scan.mjs';

const RULES = [
  { name: '`<`, which opens an HTML tag', characters: ['<'] },
  { name: '`&`, which opens a character reference', characters: ['&'] },
];

// Patterns that name a delimiter by design, each by its file, the declaration holding it and its
// source text, with the reason.
const ADDRESS = 'reads the bracketed address of an address header ("Name <user@example.com>"), not HTML';
export const LISTED = [
  { file: 'src/cli/commands.ts', within: 'createDraftCommand', literal: '/<([^>]*)>/', reason: ADDRESS },
  {
    file: 'src/error-text.ts',
    within: 'messageOf',
    literal: '/^\\s*</',
    reason: 'tells an HTML error page by its opening bracket, to replace the page whole with the HTTP status text, not to read it',
  },
  { file: 'src/reply-all-helpers.ts', within: 'parseEmailAddresses', literal: '/<([^>]+)>/', reason: ADDRESS },
  {
    file: 'src/gmail-batch.ts',
    within: 'parseBatchResponse',
    literal: '/^Content-ID:\\s*<response-(gmail-index-\\d+)>\\s*$/im',
    reason: 'reads the bracketed Content-ID header of a part of a Gmail batch response, not HTML',
  },
];

const ADVICE = 'convert HTML with html-to-text or turndown';

// The command line with io (processIo in script-support.mjs); returns the exit code.
export const main = (args, io) => runSourceCheck(args, io, {
  name: 'check-html-parsing',
  listing: ['ls-files', '-z', '--', 'src'],
  candidate: file => file.endsWith('.ts') && !file.endsWith('.test.ts'),
  scope: (program, root, read) => ({ files: read, findings: [] }),
  findingsIn: (program, root, file) => patternFindings(program, root, file, RULES, ADVICE),
  listed: LISTED,
});

if (runDirectly(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2), processIo);
}
