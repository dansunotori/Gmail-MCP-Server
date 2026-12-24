#!/usr/bin/env node
// Refuses hand-written Markdown parsing in the code that reads Markdown documents, which reads
// them through the parser (mdast-util-from-markdown, or remark-parse with remark-gfm). The tracked
// .ts and .mjs files are read together by the TypeScript type checker (sourceProgram in
// source-scan.mjs). The scope is read from the texts each file writes, its strings, template
// pieces and regular expression literals (literalTexts), never from what a value or call turns out
// to be: a file names a Markdown file when a text holds `.md` at the end of a name or is the
// extension `md` itself (namesMarkdown), a comment not counting, and loads every tracked file a
// text names as a relative path, whole or as a specifier without its query and fragment, as
// written or percent-decoded, whatever takes the text (loadedFiles). A file reads a Markdown file when it names one or loads, through any chain of
// files, one that does; the scope is those files and every file they load (readers). A text that
// names Markdown other than as a path (an attachment format) is listed in UNNAMED with its reason,
// and an entry whose text is gone fails. In the scope, the check refuses a regular expression,
// read as the HTML check reads one (patternFindings in source-scan.mjs), that names `#`, `|`, a
// backtick, a tilde or `<`, each opening a Markdown construct, as a character it matches or finds
// by a lookaround; a startsWith or endsWith call whose first argument, given in its place, opens
// with a construct's opening (stringTests in source-scan.mjs), an argument whose opening the
// source does not give being passed over, as are other string tests (includes, a comparison); and
// an import() whose module the source does not give as a string, which the scope cannot follow;
// and, for the same reason, a call of a CommonJS loader whose path the source does not give as
// one: `require`, `module.require`, a createRequire() call or a name a declaration binds to one,
// a function of the file's own named `require` being none; and a loader, or `createRequire`,
// written anywhere but where the check follows it, as bound to another name or kept in an object
// (loaderUses). A
// tracked file that cannot be read or does not parse, in scope or not, fails, as in the HTML check
// (runSourceCheck in source-scan.mjs). Patterns that name such a character by design are listed
// below with their reasons.
//
//   node scripts/check-markdown-parsing.mjs   check the tracked .ts and .mjs files of the repository
//                                             of the current directory that read a Markdown file:
//                                             each finding on stderr; exit 0 when there is none, 1
//                                             when there is, 2 when git cannot answer
//   node scripts/check-markdown-parsing.mjs --json   the same check and exit codes, the findings
//                                             on stdout as one JSON array of { file, copy, line,
//                                             kind, text }: copy null, line null for a finding
//                                             about a whole file, kind pattern, string-test,
//                                             computed-import (an import() or a loader call),
//                                             unreadable, unparsed or stale-entry, text the line
//                                             stderr gives without the option
import path from 'node:path';
import ts from 'typescript';
import { processIo, runDirectly } from './script-support.mjs';
import { enclosingName, inType, lineOf, patternFindings, runSourceCheck, sourceOf, staticText, stringTests, unwrap } from './source-scan.mjs';

// The characters a regular expression must not name as ones it matches, or finds by a lookaround
// (a split before each heading, say), each opening a Markdown construct.
const RULES = [
  { name: '`#`, which opens a heading', characters: ['#'], lookarounds: true },
  { name: '`|`, which opens a table row', characters: ['|'], lookarounds: true },
  { name: 'a backtick or a tilde, which open a fence', characters: ['`', '~'], lookarounds: true },
  { name: '`<`, which opens an HTML comment', characters: ['<'], lookarounds: true },
];

// The openings of the Markdown constructs a string test must not look for.
const MARKERS = [
  { name: 'a heading', text: '#' },
  { name: 'a table row', text: '|' },
  { name: 'a fence', text: '```' },
  { name: 'a fence', text: '~~~' },
  { name: 'an HTML comment', text: '<!--' },
];

const ADVICE = 'read the document through the Markdown parser';

// The findings of the string tests of file in program under root: one for each that tests against
// text opening with a marker.
function testFindings(program, root, file) {
  return stringTests(program, sourceOf(program, root, file)).flatMap(test => {
    const marker = test.opening === null ? undefined : MARKERS.find(candidate => test.opening.text.startsWith(candidate.text));
    if (marker === undefined) return [];
    return [{ file, line: test.line, kind: 'string-test', within: test.within, literal: test.literal, text: `${file}:${test.line}: a string test looks for the opening of ${marker.name}; ${ADVICE}` }];
  });
}

// A `.md` file name ending a piece of text, or followed by a character no name holds.
const MARKDOWN_NAME = /\.md(?![\w.-])/i;

// The texts source writes: each string, template piece and regular expression literal, the last
// as written, and the text each `+` of strings gives whole (staticText in source-scan.mjs). The
// scope is read from these alone, never from what a value or a call turns out to be, so that no
// way of building a path or calling a loader can take a file out of it.
function literalTexts(source) {
  const texts = [];
  const visit = node => {
    const joined = ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken ? staticText(node) : null;
    if (joined !== null) texts.push(joined);
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) texts.push(node.text);
    else if (node.kind === ts.SyntaxKind.RegularExpressionLiteral) texts.push(node.getText(source));
    ts.forEachChild(node, visit);
  };
  visit(source);
  return texts;
}

// Whether a file writing texts names a Markdown file: a text holds `.md` at the end of a name, or
// is the extension `md` itself, which a path built from parts (`${base}.${ext}`) takes from.
const namesMarkdown = texts => texts.some(text => MARKDOWN_NAME.test(text) || text.toLowerCase() === 'md');

// The files of read that a text file writes names as a relative path (resolved), whatever the
// text is passed to: the text whole, as a CommonJS loader takes it, `#` and `?` included; and as
// an ES module specifier, its query and fragment, which name no part of the path, left out as
// written, then the path read as written or percent-decoded, so that a `%23` or `%3F` in a file
// name stays part of it.
function loadedFiles(file, texts, read) {
  const decoded = text => {
    try {
      return decodeURIComponent(text);
    } catch {
      return text;
    }
  };
  const specifierPath = text => text.split('?')[0].split('#')[0];
  const paths = texts.flatMap(text => [text, specifierPath(text), decoded(specifierPath(text))]);
  const targets = paths.map(text => resolved(file, text, read)).filter(target => target !== undefined);
  return [...new Set(targets)];
}

// Each call of source that loads takes (a call that loads a module by its first argument) whose
// first argument the source does not give as a string (a `+` of strings, parentheses and type
// assertions around it aside: staticText in source-scan.mjs), as { line, literal, within },
// within the declaration holding it (enclosingName).
function computedLoads(source, loads) {
  const computed = [];
  const visit = node => {
    if (ts.isCallExpression(node) && loads(node) && (node.arguments[0] === undefined || staticText(node.arguments[0]) === null)) {
      computed.push({ line: lineOf(source, node), literal: node.getText(source), within: enclosingName(node) });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return computed;
}

// Each import() of source whose module the source does not give as a string (computedLoads).
const computedImports = source => computedLoads(source, node => node.expression.kind === ts.SyntaxKind.ImportKeyword);

// The member an access names: the name after a dot, or a key in brackets that the source gives
// as a string (staticText in source-scan.mjs); null for a key it does not give, and undefined for
// anything but an access.
function memberName(node) {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  return ts.isElementAccessExpression(node) ? staticText(node.argumentExpression) : undefined;
}

// The member an import or a destructuring takes by key: a name, a string, or a key in brackets
// that the source gives as a string (staticText); null for any other key.
function keyName(key) {
  if (ts.isComputedPropertyName(key)) return staticText(key.expression);
  return ts.isIdentifier(key) || ts.isStringLiteralLike(key) ? key.text : null;
}

// The uses source makes of the CommonJS loaders, as the type checker of program reads its names,
// that the scope cannot follow: `computed`, each call of a loader whose path the source does not
// give as a string (computedLoads), and `stray`, each place a loader or a maker is written other
// than where the check follows it (followed), as { line, literal, within }. A loader, parentheses
// and type assertions aside (unwrap), is `require`, a name the file does not declare; the
// `require` member of `module`, such a name too, read as a member or taken by destructuring
// `module`; a call of a maker; or a name a `const`, `let` or `var` declaration binds to such a
// call. A maker is a name the file takes as `createRequire`, under that name or another, by an
// import or by destructuring an object, or a `createRequire` member of anything. A member is one
// written after a dot or as a key the source gives whole in brackets (memberName), and so is the
// key a destructuring takes it by (keyName). What a value is cannot be decided, so the check does
// not try: a loader, a maker or `module`, which holds a loader, bound to another name, kept in an
// object, a class or a getter, passed, returned, assigned, taken by a destructuring assignment or
// exported is a finding where it is written, whatever is done with it after, and a
// `createRequire` member is a maker though the file writes it as a function of its own; a use
// that is so by design is listed (LISTED).
function loaderUses(program, source) {
  const checker = program.getTypeChecker();
  const own = symbol => (symbol?.declarations ?? []).filter(declaration => declaration.getSourceFile() === source);
  // The declarations in the file of the value a name is read for: for the name of a shorthand
  // property or of an export, those of the value it stands for.
  const declarations = name => {
    const holder = name.parent;
    if (ts.isShorthandPropertyAssignment(holder) && holder.name === name) return own(checker.getShorthandAssignmentValueSymbol(holder));
    return own(ts.isExportSpecifier(holder) ? checker.getExportSpecifierLocalTargetSymbol(holder) : checker.getSymbolAtLocation(name));
  };
  const ambient = (node, name) => ts.isIdentifier(node) && node.text === name && declarations(node).length === 0;
  const takenAs = declaration => keyName(declaration.propertyName ?? declaration.name);
  // Whether a declaration takes the member key of an object by destructuring it; a rest element
  // takes an object of the members left, none of them.
  const takes = (declaration, key) => ts.isBindingElement(declaration) && ts.isObjectBindingPattern(declaration.parent) && declaration.dotDotDotToken === undefined
    && takenAs(declaration) === key;
  const fromModule = declaration => {
    const holder = declaration.parent.parent;
    return ts.isVariableDeclaration(holder) && holder.initializer !== undefined && ambient(unwrap(holder.initializer), 'module');
  };
  // Whether an expression, wrappers off, is a maker, read from the name alone or from how the
  // file takes it, never from a value bound to it, so the reading ends.
  const isMaker = node => (ts.isIdentifier(node)
    ? declarations(node).some(declaration => (ts.isImportSpecifier(declaration) && takenAs(declaration) === 'createRequire') || takes(declaration, 'createRequire'))
    : memberName(node) === 'createRequire');
  const makerCall = node => ts.isCallExpression(node) && isMaker(unwrap(node.expression));
  // What an expression, wrappers off, is: a `loader`, a `maker`, `module`, which holds a loader,
  // or none of them (undefined). A name is a loader by the one value its declaration binds it to,
  // which is not read further.
  const roleOf = node => {
    if (isMaker(node)) return 'maker';
    if (makerCall(node) || ambient(node, 'require') || (memberName(node) === 'require' && ambient(unwrap(node.expression), 'module'))) return 'loader';
    if (ambient(node, 'module')) return 'module';
    return ts.isIdentifier(node) && declarations(node).some(declaration => (takes(declaration, 'require') && fromModule(declaration))
      || (ts.isVariableDeclaration(declaration) && declaration.initializer !== undefined && makerCall(unwrap(declaration.initializer)))) ? 'loader' : undefined;
  };
  // Whether a name is written as the name of something (a declaration, a member, a key a
  // destructuring or an import takes, a label) and not as a value read.
  const names = node => {
    const holder = node.parent;
    if (ts.isShorthandPropertyAssignment(holder)) return false;
    if (ts.isExportSpecifier(holder)) return (holder.propertyName ?? holder.name) !== node;
    return holder.name === node || holder.propertyName === node || holder.label === node;
  };
  // Whether an expression is what a plain assignment or a `for` loop writes over, by itself or as
  // a place in an array or object pattern, which reads nothing; the default a pattern gives a
  // place is a value read.
  const writtenOver = node => {
    const holder = node.parent;
    if (ts.isBinaryExpression(holder)) return holder.operatorToken.kind === ts.SyntaxKind.EqualsToken && holder.left === node;
    if (ts.isForOfStatement(holder) || ts.isForInStatement(holder)) return holder.initializer === node;
    if (ts.isPropertyAssignment(holder)) return holder.initializer === node && writtenOver(holder);
    if (ts.isShorthandPropertyAssignment(holder)) return holder.name === node && writtenOver(holder);
    const inPattern = ts.isArrayLiteralExpression(holder) || ts.isObjectLiteralExpression(holder) || ts.isSpreadElement(holder) || ts.isSpreadAssignment(holder);
    return inPattern && writtenOver(holder);
  };
  // Whether a destructuring declaration names, by a key the source gives, each member it takes.
  const namesEachMember = declaration => ts.isObjectBindingPattern(declaration.name)
    && declaration.name.elements.every(element => element.dotDotDotToken === undefined && takenAs(element) !== null);
  // Whether a loader, a maker or `module` is written where the check follows it: as the callee of
  // a call, under `typeof`, or as what an assignment writes over (writtenOver); a loader also as
  // the object a member other than `call`, `apply` or `bind` is read from, and a maker's call as
  // the value a declaration binds one name to; `module` as the object a member is read from by a
  // key the source gives, and as what a declaration destructures, naming each member it takes.
  const followed = (node, role) => {
    let outer = node;
    while (unwrap(outer.parent) !== outer.parent) outer = outer.parent;
    const holder = outer.parent;
    if ((ts.isCallExpression(holder) && holder.expression === outer) || ts.isTypeOfExpression(holder)) return true;
    if (writtenOver(outer)) return true;
    if (role === 'maker') return false;
    const key = (ts.isPropertyAccessExpression(holder) || ts.isElementAccessExpression(holder)) && holder.expression === outer ? memberName(holder) : undefined;
    if (key !== undefined) return key !== null && (role === 'module' || !['call', 'apply', 'bind'].includes(key));
    if (!ts.isVariableDeclaration(holder) || holder.initializer !== outer) return false;
    return role === 'module' ? namesEachMember(holder) : makerCall(node) && ts.isIdentifier(holder.name) && !exported(holder);
  };
  // Whether a variable declaration, or the one a place in a destructuring belongs to, is exported
  // where it is written.
  const exported = declaration => {
    let holder = declaration;
    while (ts.isBindingElement(holder) || ts.isObjectBindingPattern(holder) || ts.isArrayBindingPattern(holder)) holder = holder.parent;
    const statement = ts.isVariableDeclaration(holder) ? holder.parent.parent : undefined;
    return statement !== undefined && ts.isVariableStatement(statement) && (ts.getModifiers(statement) ?? []).some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword);
  };
  const stray = [];
  const found = node => stray.push({ line: lineOf(source, node), literal: node.getText(source), within: enclosingName(node) });
  const visit = node => {
    // An export of a type runs nothing. A name exported from another module is no name of the
    // file: only `createRequire`, a maker by its name there as an import of it is, goes somewhere.
    if (ts.isExportSpecifier(node)) {
      if (node.isTypeOnly || node.parent.parent.isTypeOnly) return;
      if (node.parent.parent.moduleSpecifier !== undefined) {
        if (takenAs(node) === 'createRequire') found(node);
        return;
      }
    }
    // A destructuring assignment that takes `createRequire` gives a name a maker no declaration
    // of the name shows.
    if ((ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) && keyName(node.name) === 'createRequire' && writtenOver(node.parent)) found(node);
    // An exported declaration that takes a maker, or `require` from `module`, exports it.
    if ((takes(node, 'createRequire') || (takes(node, 'require') && fromModule(node))) && exported(node)) found(node);
    const value = (ts.isIdentifier(node) ? !names(node) : ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node) || ts.isCallExpression(node)) && !inType(node);
    const role = value ? roleOf(node) : undefined;
    if (role !== undefined && !followed(node, role)) found(node);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { computed: computedLoads(source, node => roleOf(unwrap(node.expression)) === 'loader'), stray };
}

// The file of read a relative path of file names, a specifier's query and fragment left out
// (loadedFiles): the path itself, or, for a `.js` or `.mjs` path, the TypeScript file the
// compiler reads in its place, or the path with a script extension added, or else its index file
// as a directory; a path that names a directory (`.`, `..`, or ending in `/`, `/.` or `/..`) is
// read as a directory only, as TypeScript resolves one. Undefined for a package or a file read
// does not hold.
function resolved(file, written, read) {
  const relative = written === '.' || written === '..' || written.startsWith('./') || written.startsWith('../');
  if (!relative) return undefined;
  const directory = written.endsWith('/') || ['.', '..'].includes(path.posix.basename(written));
  const target = path.posix.join(path.posix.dirname(file), written).replace(/\/+$/, '');
  const stem = target.replace(/\.m?js$/, '');
  const extensions = ['.ts', '.mts', '.mjs', '.js'];
  const files = directory ? [] : [target, `${stem}.ts`, `${stem}.mts`, ...extensions.map(extension => `${target}${extension}`)];
  return [...files, ...extensions.map(extension => path.posix.join(target, `index${extension}`))].find(candidate => read.includes(candidate));
}

// The findings of the loads of file in program under root that the scope cannot follow: the
// import() calls whose module the source does not give (computedImports), then the CommonJS loader
// calls whose path it does not give (computedRequires).
function loadFindings(program, root, file) {
  const source = sourceOf(program, root, file);
  const finding = message => ({ line, literal, within }) => ({ file, line, kind: 'computed-import', within, literal, text: `${file}:${line}: ${message}` });
  const uses = loaderUses(program, source);
  return [
    ...computedImports(source).map(finding('an import() whose module the source does not give cannot be followed, so the module it loads is not checked; import it by a string')),
    ...uses.computed.map(finding('a require call whose path the source does not give cannot be followed, so the module it loads is not checked; load it by a string')),
    ...uses.stray.map(finding('require, module, createRequire or a loader it makes goes somewhere other than a call, so the modules loaded through it cannot be followed and are not checked; call the loader where it is written')),
  ];
}

// The scope of the check with unnamed, texts that name Markdown other than as a path, each by its
// file and text, with the reason: the files of read in program under root that read a Markdown
// file, and every file of read those load, directly or through others (loadedFiles). A file reads
// one when it names one (namesMarkdown), the texts unnamed gives for it aside, or loads, directly
// or through others, a file that names one, whatever it takes from it: what a file passes on, by
// a re-export, a value or a call, is not followed, so every file a path could reach counts. An
// entry of unnamed whose file is not read, gone from the index or no longer a candidate, or no
// longer writes its text, is a finding, unless its file is among unread (tracked but not read or
// not parsing, reported already).
const readers = unnamed => (program, root, read, unread) => {
  const texts = new Map(read.map(file => [file, literalTexts(sourceOf(program, root, file))]));
  const named = file => texts.get(file).filter(text => !unnamed.some(entry => entry.file === file && entry.text === text));
  const findings = unnamed.filter(entry => !unread.includes(entry.file) && !(texts.get(entry.file) ?? []).includes(entry.text))
    .map(entry => ({ file: entry.file, line: null, kind: 'stale-entry', text: `${entry.file}: listed as writing ${JSON.stringify(entry.text)} other than as a Markdown path (${entry.reason}), but it no longer writes it; remove the entry` }));
  const loads = new Map(read.map(file => [file, loadedFiles(file, texts.get(file), read)]));
  const reading = new Set(read.filter(file => namesMarkdown(named(file))));
  for (let grown = true; grown;) {
    grown = false;
    for (const file of read) {
      if (!reading.has(file) && loads.get(file).some(target => reading.has(target))) {
        reading.add(file);
        grown = true;
      }
    }
  }
  const scope = read.filter(file => reading.has(file));
  for (let index = 0; index < scope.length; index += 1) {
    for (const target of loads.get(scope[index])) {
      if (!scope.includes(target)) scope.push(target);
    }
  }
  return { files: scope, findings };
};

// Texts that name Markdown other than as a path, each by its file and text, with the reason.
const ATTACHMENT_FORMAT = 'the Markdown attachment format the attachment reader returns a text part as, not a file it reads';
export const UNNAMED = [
  { file: 'src/attachment-text/formats.ts', text: '.md', reason: `an attachment name's extension mapped to ${ATTACHMENT_FORMAT}` },
  { file: 'src/attachment-text/formats.ts', text: 'md', reason: ATTACHMENT_FORMAT },
  { file: 'src/tools.ts', text: 'md', reason: `a value of the format field of get_attachment_text's output schema, ${ATTACHMENT_FORMAT}` },
];

// Patterns that name a rule's character by design, each by its file, the declaration holding it
// ('' at the top level) and its source text, with the reason: each reads something other than a
// document's structure, or reads the source of a construct the parser has found.
const ADDRESS = 'reads the bracketed address of an address header ("Name <user@example.com>"), not Markdown';
export const LISTED = [
  {
    file: 'scripts/check-roadmap.mjs',
    within: '',
    literal: '/~~[^~]+~~/g',
    reason: 'a word-list pattern over the raw source of the prose blocks the parser gives, refusing a struck-through note of finished work as written',
  },
  {
    file: 'scripts/import-prompts.mjs',
    within: 'highestNumberIn',
    literal: '/^## (\\d+)\\./gm',
    reason: 'counts every `## N.` heading line, one in a fenced example included, so an item number can be skipped but is never given twice',
  },
  {
    file: 'scripts/import-prompts.mjs',
    within: 'sectionFor',
    literal: '/^ {0,3}#/',
    reason: 'tells an ATX heading the parser found from a setext one by its source, to rewrite its level in place',
  },
  {
    file: 'scripts/prompt-sources.mjs',
    within: 'sourceLine',
    literal: '/`+/g',
    reason: 'measures the runs of backticks in a prompt file name, to size the code span that writes it, not a document',
  },
  {
    file: 'scripts/prompt-sources.mjs',
    within: 'namedByCommitOnMain',
    literal: '/[.*+?^${}()|[\\]\\\\]/g',
    reason: 'escapes a prompt file name for a pattern over commit messages, not a document',
  },
  {
    file: 'scripts/prompt-sources.mjs',
    within: 'namedByCommitOnMain',
    literal: "new RegExp(`(?:^|\\\\s)Prompt: ${name.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&')}\\\\s*$`)",
    reason: 'reads the `Prompt: <file>` token of a commit message, not a document',
  },
  {
    file: 'scripts/prompts-pending.mjs',
    within: 'markdownParser',
    literal: 'import(pathToFileURL(resolved).href)',
    reason: 'loads the Markdown parser package, resolved for the checkout that has it installed, not a module of the repository',
  },
  {
    file: 'scripts/source-scan.mjs',
    within: 'names',
    literal: "new RegExp(`^${node.raw}$`, flags.replace(/[^iuv]/g, ''))",
    reason: 'runs a class of a pattern the source checks read, to see which characters it holds, not a document',
  },
  {
    file: 'scripts/source-scan.mjs',
    within: 'rulesMet',
    literal: 'new RegExp(pattern, flags)',
    reason: 'compiles a pattern the source checks read, to refuse one that does not compile, not a document',
  },
  { file: 'scripts/commit-hook.mjs', within: 'plainWords', literal: '/[$`\\\\]/', reason: 'reads a shell command line, not a document' },
  {
    file: 'scripts/check-ignored.mjs',
    within: 'repeatedLines',
    literal: "text.startsWith('#')",
    reason: 'passes over the comment lines of a .gitignore, where `#` opens a comment, not a Markdown heading',
  },
  {
    file: 'scripts/roadmap-items.mjs',
    within: '',
    literal: '/^## (\\d+)\\. /',
    reason: 'reads the item number from the raw first line of a heading the parser found, which its parsed text can lose',
  },
  {
    file: 'scripts/roadmap-items.mjs',
    within: 'commentLine',
    literal: 'new RegExp(`(?<=^\\\\u{FEFF}?|[${endings}])<!-- highest item number: (\\\\d+) -->(?=[${endings}]|$)`, flags)',
    reason: 'reads every line any reader might take for a highest-number comment, one in a code block included, so a reserved number is never given again',
  },
  {
    file: 'src/cli/result-field-docs.test.ts',
    within: 'gapsAt',
    literal: 'new RegExp(`\\\\b${field}\\\\b`)',
    reason: 'finds a field name in the text the parser gives for a table row or a section, not Markdown',
  },
  { file: 'src/cli/commands.ts', within: 'createDraftCommand', literal: '/<([^>]*)>/', reason: ADDRESS },
  {
    file: 'src/error-text.ts',
    within: 'messageOf',
    literal: '/^\\s*</',
    reason: 'tells an HTML error page by its opening bracket, to replace the page whole with the HTTP status text, not Markdown',
  },
  { file: 'src/reply-all-helpers.ts', within: 'parseEmailAddresses', literal: '/<([^>]+)>/', reason: ADDRESS },
  {
    file: 'src/gmail-batch.ts',
    within: 'parseBatchResponse',
    literal: '/^Content-ID:\\s*<response-(gmail-index-\\d+)>\\s*$/im',
    reason: 'reads the bracketed Content-ID header of a part of a Gmail batch response, not Markdown',
  },
];

// The command line of the check with listed as its exception list and unnamed as the texts that
// name Markdown other than as a path (readers), run with io (processIo in script-support.mjs);
// returns the exit code.
export const checkWith = (listed, unnamed = []) => (args, io) => runSourceCheck(args, io, {
  name: 'check-markdown-parsing',
  listing: ['ls-files', '-z'],
  candidate: file => file.endsWith('.ts') || file.endsWith('.mjs'),
  scope: readers(unnamed),
  findingsIn: (program, root, file) => [
    ...patternFindings(program, root, file, RULES, ADVICE), ...testFindings(program, root, file), ...loadFindings(program, root, file),
  ],
  listed,
});

// The command line of the check with its exception lists (LISTED, UNNAMED).
export const main = checkWith(LISTED, UNNAMED);

if (runDirectly(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2), processIo);
}
