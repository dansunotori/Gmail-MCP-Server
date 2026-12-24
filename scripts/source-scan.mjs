// What the source checks (check-html-parsing.mjs, check-markdown-parsing.mjs) share: the regular
// expressions and the startsWith and endsWith calls a TypeScript or JavaScript file writes, read
// through the TypeScript parser and type checker, so that text in a comment, or in a string that
// is no pattern, is never taken for one; the characters each pattern names as ones it matches,
// read through a regular expression parser; the patterns a check lists as naming such characters
// by design; and the run of a check over the files git tracks.
import { RegExpParser } from '@eslint-community/regexpp';
import path from 'path';
import ts from 'typescript';
import { checkoutPathKind } from './script-support.mjs';

// Whether node is an expression given type arguments of its own (`make<string>`), which runs as
// the value it is; the `extends` and `implements` of a class or an interface are written the same
// way and are none.
const isInstantiation = node => ts.isExpressionWithTypeArguments(node) && !ts.isHeritageClause(node.parent);

// The expression inside any parentheses, type assertions (`as`, `satisfies`, `<T>`), non-null
// assertions and type arguments of its own (isInstantiation) around it, which leave its value as
// it is.
export function unwrap(node) {
  let inner = node;
  while (inner !== undefined && (ts.isParenthesizedExpression(inner) || ts.isAsExpression(inner) || ts.isSatisfiesExpression(inner)
    || ts.isTypeAssertionExpression(inner) || ts.isNonNullExpression(inner) || isInstantiation(inner))) inner = inner.expression;
  return inner;
}

// The text of a string literal, a template with no interpolation, or a `+` of them, wrappers
// aside: the value the source gives whole. Null for any other expression.
export function staticText(node) {
  const inner = unwrap(node);
  if (inner === undefined) return null;
  if (ts.isStringLiteralLike(inner)) return inner.text;
  if (ts.isBinaryExpression(inner) && inner.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const [left, right] = [staticText(inner.left), staticText(inner.right)];
    return left === null || right === null ? null : `${left}${right}`;
  }
  return null;
}

// The name of the nearest function holding node: a function or method declaration, or a variable or
// property whose value is a function or arrow function, wrappers (unwrap) aside; '' at the top
// level of the file.
export function enclosingName(node) {
  const isFunction = initializer => {
    const value = unwrap(initializer);
    return value !== undefined && (ts.isArrowFunction(value) || ts.isFunctionExpression(value));
  };
  for (let parent = node.parent; parent !== undefined; parent = parent.parent) {
    const named = ts.isFunctionDeclaration(parent) || ts.isMethodDeclaration(parent)
      || ((ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent)) && isFunction(parent.initializer));
    if (named && parent.name !== undefined) return parent.name.getText();
  }
  return '';
}

// Whether node sits in a type, which runs nothing: under a type node, two expressions written
// with type arguments aside, each run as the value it is while its type arguments stay types:
// the `extends` of a class, which names the class it runs as its base, and an expression given
// type arguments of its own (`make<string>`).
export function inType(node) {
  for (let child = node, parent = node.parent; parent !== undefined; child = parent, parent = parent.parent) {
    if (ts.isExpressionWithTypeArguments(parent)) {
      if (parent.expression !== child) return true;
      const clause = parent.parent;
      if (ts.isHeritageClause(clause)) return !(clause.token === ts.SyntaxKind.ExtendsKeyword && ts.isClassLike(clause.parent));
    } else if (ts.isTypeNode(parent)) {
      return true;
    }
  }
  return false;
}

// The name an expression spells, wrappers aside: an identifier's, an accessed property's, or a key
// the source gives whole; null for any other expression.
function spelledName(node) {
  const inner = unwrap(node);
  if (ts.isIdentifier(inner)) return inner.text;
  if (ts.isPropertyAccessExpression(inner)) return inner.name.text;
  if (ts.isElementAccessExpression(inner)) return staticText(inner.argumentExpression);
  return null;
}

// The members of a function that call it with arguments given apart from the call itself.
const FORWARDING = new Set(['call', 'apply']);

// The key of an access, wrappers aside: a property's name or a key the source gives whole; null
// for a computed key it does not give, and undefined for anything but an access.
function accessKey(node) {
  const inner = unwrap(node);
  if (ts.isPropertyAccessExpression(inner)) return inner.name.text;
  if (ts.isElementAccessExpression(inner)) return staticText(inner.argumentExpression);
  return undefined;
}

// The outermost of the wrappers (unwrap) around node, or node itself: the expression that stands
// for its value where it is used.
function outermost(node) {
  let outer = node;
  while (outer.parent !== undefined && outer.parent.expression === outer && unwrap(outer.parent) !== outer.parent) outer = outer.parent;
  return outer;
}

// Whether node, wrappers around it aside, is the callee of a call, with or without new.
function isCallee(node) {
  const outer = outermost(node);
  return (ts.isCallExpression(outer.parent) || ts.isNewExpression(outer.parent)) && outer.parent.expression === outer;
}

// The operators that read a value without passing it on.
const INSPECTING = new Set([
  ts.SyntaxKind.InstanceOfKeyword, ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken,
]);

// Whether a builder (a value that builds a regular expression from its arguments) at node,
// wrappers around it aside, builds nothing the call holding it does not give: as the callee of a
// call; as the operand of instanceof, a comparison or typeof, which read it without passing it
// on; as the receiver of an access by a key the source gives, the access standing for the member
// it reads, call and apply aside unless the access is itself called, since they call the builder
// with what is passed to them.
function usedInPlace(node) {
  const outer = outermost(node);
  const { parent } = outer;
  if (isCallee(outer) || ts.isTypeOfExpression(parent)) return true;
  if ((ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression === outer) {
    const key = accessKey(parent);
    return key !== null && key !== 'bind' && (!FORWARDING.has(key) || isCallee(parent));
  }
  return ts.isBinaryExpression(parent) && INSPECTING.has(parent.operatorToken.kind);
}

// The pattern and flags arguments a call passes a builder: its own first two for the builder
// called; for call, the two after the this argument; for apply, the elements of an array literal
// after it. Null when the source does not give them as separate arguments (a spread anywhere, the
// this argument's place included, an array held elsewhere, more arguments than the two).
function builderArguments(args, forwarding) {
  if (args.some(argument => ts.isSpreadElement(argument))) return null;
  let given = args;
  if (forwarding === 'call') given = args.slice(1);
  if (forwarding === 'apply') {
    const list = args.length === 2 ? unwrap(args[1]) : undefined;
    if (list === undefined || !ts.isArrayLiteralExpression(list)) return null;
    given = [...list.elements];
  }
  if (given.length > 2 || given.some(argument => ts.isSpreadElement(argument))) return null;
  return [given[0], given[1]];
}

// The arguments a call passes a member that the source gives in their places, in order: its own
// for the member called, those after the this argument for call, the elements of an array literal
// after it for apply, each list cut at its first spread, after which no place is known; none when
// a spread takes the this argument's place or apply's arguments are held elsewhere.
function leadingArguments(args, forwarding) {
  const untilSpread = list => {
    const spread = list.findIndex(argument => ts.isSpreadElement(argument));
    return spread === -1 ? list : list.slice(0, spread);
  };
  if (forwarding === 'call') return args[0] === undefined || ts.isSpreadElement(args[0]) ? [] : untilSpread(args.slice(1));
  if (forwarding === 'apply') {
    const list = args[0] === undefined || ts.isSpreadElement(args[0]) || args[1] === undefined ? undefined : unwrap(args[1]);
    return list === undefined || !ts.isArrayLiteralExpression(list) ? [] : untilSpread([...list.elements]);
  }
  return untilSpread(args);
}

// Whether node is a name that holds no value of its own here: one a declaration gives (a variable
// initialised from a value read where it is written, an interface, a property), or one an import
// or a type-only export moves. A destructured name, a parameter and a shorthand property take or
// pass a value on, so they are not such names.
function nameOnly(node) {
  const { parent } = node;
  if (ts.isBindingElement(parent) || ts.isParameter(parent) || ts.isShorthandPropertyAssignment(parent)) return false;
  if (ts.isImportSpecifier(parent) || ts.isImportClause(parent) || ts.isNamespaceImport(parent)) return true;
  if (ts.isExportSpecifier(parent)) return parent.isTypeOnly || parent.parent.parent.isTypeOnly;
  return ts.getNameOfDeclaration(parent) === node;
}

// The kinds of expression whose type the scan reads: names, accesses, calls, and the expressions
// that pass a value they hold on (wrappers, conditionals, binary expressions); an expression given
// type arguments of its own is one more wrapper, told from a heritage clause's by isInstantiation.
const TYPED = new Set([
  ts.SyntaxKind.Identifier, ts.SyntaxKind.PropertyAccessExpression, ts.SyntaxKind.ElementAccessExpression, ts.SyntaxKind.CallExpression,
  ts.SyntaxKind.NewExpression, ts.SyntaxKind.ConditionalExpression, ts.SyntaxKind.BinaryExpression, ts.SyntaxKind.ParenthesizedExpression,
  ts.SyntaxKind.AsExpression, ts.SyntaxKind.SatisfiesExpression, ts.SyntaxKind.TypeAssertionExpression, ts.SyntaxKind.NonNullExpression,
]);

// The directory of the standard library's declarations TypeScript ships.
const LIBRARY = path.dirname(ts.getDefaultLibFilePath({ target: ts.ScriptTarget.ESNext }));

// Whether a declaration is the standard library's: in a file of that directory, which no file of
// the checkout can be.
const inLibrary = declaration => path.dirname(path.resolve(declaration.getSourceFile().fileName)) === LIBRARY;

// The program the checks read files under root with: the TypeScript parser and type checker over
// those files and the standard library, imports left unresolved, so that a file is read on its own
// and in the same way whatever the packages it imports. The library is read as a file of its own,
// so that no file's directive (`/// <reference no-default-lib="true"/>`) leaves it out; a program
// without it throws, its types being what the checks find builders by. The type checker is made
// with the program, binding each file, so that every node knows its parent before any is read.
export function sourceProgram(root, files) {
  const program = ts.createProgram([path.join(LIBRARY, 'lib.esnext.d.ts'), ...files.map(file => path.join(root, file))], {
    target: ts.ScriptTarget.ESNext, lib: ['lib.esnext.d.ts'], types: [], noResolve: true, allowJs: true, noEmit: true, skipLibCheck: true,
  });
  if (program.getSourceFile(path.join(LIBRARY, 'lib.es5.d.ts')) === undefined) throw new Error(`the standard library declarations in ${LIBRARY} did not load`);
  program.getTypeChecker();
  return program;
}

// The source file of program at path file under root.
export const sourceOf = (program, root, file) => program.getSourceFile(path.join(root, file));

// The 1-based line a position of source falls on, counting the line endings before it as editors
// number lines: a line feed, a carriage return, or the two together as one. A Unicode line or
// paragraph separator, which TypeScript counts as a line break, ends none.
const lineAt = (source, position) => source.text.slice(0, position).split(/\r\n|\r|\n/).length;

// The 1-based line a node of source starts on.
export const lineOf = (source, node) => lineAt(source, node.getStart(source));

// Where a file stops parsing: the line of the parser's first message, with the message; undefined
// for a file that parses.
function parseFailure(program, source) {
  const [failure] = program.getSyntacticDiagnostics(source);
  return failure === undefined ? undefined : { line: lineAt(source, failure.start ?? 0), unparsed: ts.flattenDiagnosticMessageText(failure.messageText, ' ') };
}

// A member of the standard library a scan follows: a value of an interface's type (type, as
// RegExpConstructor for the RegExp constructor) or a method (name, declared in interface owner),
// and the name it is spelt by where its value is typed any (spelt).
/** @typedef {{ type?: string, name?: string, owner?: string, spelt?: string }} Member */

// A call of a followed member: the call, the line it is read at, the arguments passed to the
// member (null when the source does not give them as separate arguments, or the member's value
// goes where it cannot be followed), those of them the source gives in their places before any
// spread (leadingArguments; none when the member's value goes where it cannot be followed), its
// source text and the declaration holding it (enclosingName).
/** @typedef {{ node: import('typescript').Node, line: number, args: Array<import('typescript').Expression | undefined> | null, leading: import('typescript').Expression[], literal: string, within: string }} FollowedCall */

// Each call of a member of members source makes, as the type checker of program reads it. A value
// is a member's when any type it can be read as says so (typesOf: the types asserted over it and
// its own, union and intersection members and type parameters' constraints). Called, with or
// without new, or through call or apply, it gives the arguments passed to it (builderArguments).
// Any other place it goes (an alias, a destructured name, a parameter, an argument, a class's
// base, bind, an access by a key the source does not give) gives none, what it is called with
// being out of reach; a value typed Function, which may be any of them (RegExp.prototype.constructor
// is the RegExp constructor), gives none called, directly or through call or apply, or going to
// any such place. The places where a value is used by itself are left (usedInPlace), wrappers
// around it aside, and a value passed into a wrapper, conditional or binary expression is counted
// there.
/**
 * @param {import('typescript').Program} program
 * @param {import('typescript').SourceFile} source
 * @param {Member[]} members
 * @returns {FollowedCall[]}
 */
export function followedCalls(program, source, members) {
  const checker = program.getTypeChecker();
  // Each type a type stands for: itself, the members of a union or an intersection, and the
  // constraint of a type parameter, followed down.
  const expand = (type, seen = new Set()) => {
    if (type === undefined || seen.has(type)) return [];
    seen.add(type);
    if (type.isUnionOrIntersection()) return [type, ...type.types.flatMap(member => expand(member, seen))];
    if ((type.flags & ts.TypeFlags.TypeParameter) !== 0) return [type, ...expand(checker.getBaseConstraintOfType(type), seen)];
    return [type];
  };
  // Every type the value node holds can be read as: the type each wrapper around it (parentheses,
  // a type assertion, a non-null assertion) gives and the type of the value inside them, each
  // expanded. A wrapper leaves the value as it is, so a type asserted over a builder does not hide
  // it, and a builder's type asserted over a value of another type reveals one.
  const typesOf = node => {
    const layers = [node];
    while (unwrap(layers.at(-1)) !== layers.at(-1)) layers.push(layers.at(-1).expression);
    return layers.flatMap(layer => expand(checker.getTypeAtLocation(layer)));
  };
  // Whether a type node holds is the standard library's name, declared in its interface owner
  // when one is given.
  const fromLibrary = (node, name, owner) => typesOf(node).some(type => {
    const symbol = type.getSymbol();
    return symbol?.getName() === name && (symbol.declarations ?? []).some(declaration => inLibrary(declaration)
      && (owner === undefined || (ts.isInterfaceDeclaration(declaration.parent) && declaration.parent.name.text === owner)));
  });
  // Whether node is a member's value: of one of members by its type, or typed any and spelt as one.
  const typed = node => (TYPED.has(node.kind) || isInstantiation(node)) && !inType(node);
  const isBuilder = node => typed(node)
    && members.some(member => (member.type !== undefined ? fromLibrary(node, member.type) : fromLibrary(node, member.name, member.owner))
      || (member.spelt !== undefined && typesOf(node).some(type => (type.flags & ts.TypeFlags.Any) !== 0) && spelledName(node) === member.spelt));
  // Whether node is opaque: a value typed Function, which may be any function the source does not
  // name, a member among them.
  const isOpaque = node => typed(node) && fromLibrary(node, 'Function');
  const escapes = node => isBuilder(node) || isOpaque(node);
  const found = [];
  const record = (node, at, args, leading = []) => found.push({ node, line: lineOf(source, at), args, leading, literal: node.getText(source), within: enclosingName(node) });
  const visit = node => {
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const callee = node.expression;
      const key = accessKey(callee);
      const forwarded = FORWARDING.has(key) ? unwrap(callee).expression : undefined;
      const forwarding = forwarded !== undefined && isBuilder(forwarded) ? key : undefined;
      if (isBuilder(callee) || forwarding !== undefined) {
        const given = builderArguments([...(node.arguments ?? [])], forwarding);
        record(node, given?.[0] ?? node, given, leadingArguments([...(node.arguments ?? [])], forwarding));
      } else if (isOpaque(callee) || (forwarded !== undefined && isOpaque(forwarded))) {
        record(node, node, null);
      }
    }
    if (node.parent !== undefined && !escapes(node.parent) && !usedInPlace(node) && !(ts.isIdentifier(node) && nameOnly(node)) && escapes(node)) {
      record(node, node, null);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

// The opening of the text an expression gives, as { text, whole }, the source's own text first,
// since that is what runs whatever type is asserted over it: wrappers aside, a string's or a
// template's without interpolations whole; a template's text before its first interpolation; a
// `+`'s left operand given whole followed by its right one's opening, or its left one's opening.
// When the source writes none of its opening, the whole value when its type, or the type a
// wrapper around it asserts, is one string literal, as the type checker of program reads it. Null
// when nothing of its opening is given.
function openingOf(program, node) {
  const inner = unwrap(node);
  if (inner === undefined) return null;
  const written = writtenOpening(program, inner);
  if (written !== null && (written.whole || written.text !== '')) return written;
  for (let layer = node; ; layer = layer.expression) {
    const type = program.getTypeChecker().getTypeAtLocation(layer);
    if (type.isStringLiteral()) return { text: type.value, whole: true };
    if (layer === inner) break;
  }
  return written;
}

// The opening of the text the source of an unwrapped expression writes, as openingOf gives it,
// its operands read by openingOf; null when the source writes none.
function writtenOpening(program, inner) {
  if (ts.isStringLiteralLike(inner)) return { text: inner.text, whole: true };
  if (ts.isTemplateExpression(inner)) return { text: inner.head.text, whole: false };
  if (ts.isBinaryExpression(inner) && inner.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = openingOf(program, inner.left);
    if (left === null || !left.whole) return left;
    const right = openingOf(program, inner.right);
    return right === null ? { text: left.text, whole: false } : { text: `${left.text}${right.text}`, whole: right.whole };
  }
  return null;
}

// The members that test a string's opening or ending against an argument: startsWith and endsWith.
const STRING_TESTS = [{ name: 'startsWith', owner: 'String', spelt: 'startsWith' }, { name: 'endsWith', owner: 'String', spelt: 'endsWith' }];

// A string test a file makes: the line it is read at; the opening of the text it tests against
// (openingOf), null when the source does not give it; its source text; and the declaration holding
// it (enclosingName).
/** @typedef {{ line: number, opening: { text: string, whole: boolean } | null, literal: string, within: string }} StringTest */

// Each call of startsWith or endsWith source makes, as the type checker of program reads it
// (followedCalls), with the opening of the text it tests against: its first argument, when the
// source gives it in its place, spread arguments after it notwithstanding.
/**
 * @param {import('typescript').Program} program
 * @param {import('typescript').SourceFile} source
 * @returns {StringTest[]}
 */
export const stringTests = (program, source) => followedCalls(program, source, STRING_TESTS).map(({ line, leading, literal, within }) => (
  { line, opening: leading[0] === undefined ? null : openingOf(program, leading[0]), literal, within }));

// The members that build a regular expression from a pattern and flags: the RegExp constructor,
// and the compile method of a RegExp.
const REGEXP_BUILDERS = [{ type: 'RegExpConstructor', spelt: 'RegExp' }, { name: 'compile', owner: 'RegExp' }];

// A regular expression a file writes: the line it starts on; its pattern and flags, each null when
// the source does not give it whole; its source text; and the declaration holding it
// (enclosingName).
/** @typedef {{ line: number, pattern: string | null, flags: string | null, literal: string, within: string }} FoundPattern */

// Each regular expression source writes, as the type checker of program reads it: each regular
// expression literal, and each call of the RegExp constructor or compile (followedCalls), its
// pattern and flags the first two arguments passed, when the source gives them whole. A builder
// whose arguments cannot be followed gives neither, what it builds being out of reach.
/**
 * @param {import('typescript').Program} program
 * @param {import('typescript').SourceFile} source
 * @returns {FoundPattern[]}
 */
export function regexPatterns(program, source) {
  const found = [];
  const visit = node => {
    if (node.kind === ts.SyntaxKind.RegularExpressionLiteral) {
      const literal = node.getText(source);
      const slash = literal.lastIndexOf('/');
      found.push({ line: lineOf(source, node), pattern: literal.slice(1, slash), flags: literal.slice(slash + 1), literal, within: enclosingName(node) });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  const text = argument => (argument === undefined ? '' : staticText(argument));
  return [...found, ...followedCalls(program, source, REGEXP_BUILDERS).map(({ line, args, literal, within }) => (
    { line, pattern: args === null ? null : text(args[0]), flags: args === null ? null : text(args[1]), literal, within }))];
}

// The nodes a node of a parsed pattern (@eslint-community/regexpp's syntax tree) holds.
const childrenOf = node => [
  ...(node.alternatives ?? []), ...(node.elements ?? []),
  ...[node.element, node.expression, node.left, node.right].filter(child => child !== undefined),
];

// Whether a node of a parsed pattern writes the character code: as a character by itself, escaped
// or not, or as an end or the inside of a range, anywhere in it.
function writes(node, code) {
  if (node.type === 'Character') return node.value === code;
  if (node.type === 'CharacterClassRange') return node.min.value <= code && code <= node.max.value;
  return childrenOf(node).some(child => writes(child, code));
}

// The strings of a class's string disjunctions (`\q{<b>}`, the v flag) that write the character
// code, each as the text it matches.
const writtenStrings = (node, code) => (node.type === 'StringAlternative'
  ? (writes(node, code) ? [node.elements.map(character => String.fromCodePoint(character.value)).join('')] : [])
  : childrenOf(node).flatMap(child => writtenStrings(child, code)));

// Whether a node of a parsed pattern names the character code as one it matches: as a character
// by itself, escaped or not, or in a class (negated, nested and class expressions of the v flag
// included) that writes it and that the engine, run on the class alone, finds holds it or a string
// of it that writes it, with the case-insensitive flag a modifier group (`(?i:`, `(?-i:`) holding
// it sets. A lookaround matches nothing, so what it names is counted only with lookarounds, for a
// rule whose text a pattern finds without matching it (a heading a split stops before, say); what
// `.`, an escape such as `\S` or a Unicode property takes in without writing it is not counted.
function names(node, code, flags, lookarounds) {
  if (node.type === 'Assertion' && !(lookarounds && (node.kind === 'lookahead' || node.kind === 'lookbehind'))) return false;
  if (node.type === 'Character') return node.value === code;
  if (node.type === 'Group' && node.modifiers) {
    const { add, remove } = node.modifiers;
    const caseFlags = remove?.ignoreCase ? flags.replace('i', '') : add.ignoreCase && !flags.includes('i') ? `${flags}i` : flags;
    return node.alternatives.some(alternative => names(alternative, code, caseFlags, lookarounds));
  }
  if (node.type === 'CharacterClass' || node.type === 'ExpressionCharacterClass') {
    if (!writes(node, code)) return false;
    const whole = new RegExp(`^${node.raw}$`, flags.replace(/[^iuv]/g, ''));
    return [String.fromCodePoint(code), ...writtenStrings(node, code)].some(text => whole.test(text));
  }
  return childrenOf(node).some(child => names(child, code, flags, lookarounds));
}

// A rule a pattern can meet: the characters that, named by a pattern as ones it matches, start
// the text the check refuses to have parsed by hand (`<` for an HTML tag, say), and whether a
// lookaround naming one meets it too (names).
/** @typedef {{ name: string, characters: string[], lookarounds?: boolean }} PatternRule */

// The rules found meets, or null when it cannot be read: the source does not give its pattern or
// flags whole, or they do not compile.
/**
 * @param {FoundPattern} found
 * @param {PatternRule[]} rules
 * @returns {PatternRule[] | null}
 */
export function rulesMet(found, rules) {
  const { pattern, flags } = found;
  if (pattern === null || flags === null) return null;
  let tree;
  try {
    new RegExp(pattern, flags);
    tree = new RegExpParser().parsePattern(pattern, 0, pattern.length, { unicode: flags.includes('u'), unicodeSets: flags.includes('v') });
  } catch {
    return null;
  }
  return rules.filter(rule => rule.characters.some(character => names(tree, character.codePointAt(0), flags, rule.lookarounds === true)));
}

// The findings that no entry of listed covers, and one for each entry that matches none, unless its
// file is among unread (files whose patterns were not read, reported already: missing from the
// working tree, unreadable, not parsing). An entry
// ({ file, within, literal, reason }) covers the finding ({ file, within, literal, text }) of its
// file whose declaration and source text it names when there is exactly one: a pattern matching
// such text by design stays, with its reason, while with two such the entry cannot tell which it
// is about and both are reported, and an entry whose pattern is gone is caught.
export function applyListed(findings, listed, unread = []) {
  const covered = new Set();
  const used = new Set();
  for (const entry of listed) {
    const matching = findings.filter(candidate => candidate.file === entry.file && candidate.within === entry.within && candidate.literal === entry.literal);
    if (matching.length > 0) used.add(entry);
    if (matching.length === 1) covered.add(matching[0]);
  }
  return [
    ...findings.filter(finding => !covered.has(finding)),
    ...listed.filter(entry => !used.has(entry) && !unread.includes(entry.file))
      .map(entry => ({ file: entry.file, line: null, kind: 'stale-entry', text: `${entry.file}: the listed pattern ${entry.literal} in ${entry.within} is gone from the file; remove its entry` })),
  ];
}

// A finding of a source check: its file, the line it points at (null for one about the file as a
// whole), the rule it comes under (one token for each), its text as stderr gives it, and, for a
// finding a listed entry can cover, the declaration holding what it is about and that thing's
// source text, which the entry names.
/** @typedef {{ file: string, line: number | null, kind: string, text: string, within?: string, literal?: string }} Finding */

// The findings of the regular expressions of file in program under root against rules, each
// ending in advice: one for each regular expression that names a rule's characters, naming each
// rule it meets, or cannot be read.
/**
 * @param {import('typescript').Program} program
 * @param {string} root
 * @param {string} file
 * @param {PatternRule[]} rules
 * @param {string} advice
 * @returns {Finding[]}
 */
export const patternFindings = (program, root, file, rules, advice) =>
  regexPatterns(program, sourceOf(program, root, file)).flatMap(found => {
    const finding = message => [{ file, line: found.line, kind: 'pattern', within: found.within, literal: found.literal, text: `${file}:${found.line}: ${message}; ${advice}` }];
    const met = rulesMet(found, rules);
    if (met === null) return finding('a regular expression the source does not give whole, or that does not compile, cannot be read');
    return met.length === 0 ? [] : finding(`a regular expression names ${met.map(rule => rule.name).join(' and ')}, as a character it matches`);
  });

// A source check run with its command line's args and io (processIo in script-support.mjs),
// returning the exit code: it reads
// the files git's index lists with listing (`git <listing>`, run at the work tree root) that
// candidate takes, all in one program (sourceProgram); of those it reads and that parse, the ones
// scope takes (the files of scope(program, root, parsed, unread), unread being the tracked files
// not read or not parsing) give their findings (findingsIn(program, root, file)), less those
// listed covers (applyListed), and the scope gives findings of its own. A file that is missing from the working tree, is not a
// regular file or lies under a directory that is a link or not one, or cannot be read, and a file
// it reads that does not parse, in scope or not, is a finding of its own, at the first place the
// parser fails, the others still being checked; the listed entries of such a file are not looked
// for. Each finding's text goes to stderr, or, with `--json` among args, the findings go to
// stdout as one JSON array of { file, copy, line, kind, text }, copy null, an empty array when
// there is none, and nothing to stderr; exit 0 when there is none, 1 when there is, 2 when
// git cannot answer, naming the check on stderr.
/**
 * @param {string[]} args
 * @param {{ run: (command: string, args: string[], options: { cwd: string }) => string, cwd: string, stdout: (text: string) => void, stderr: (text: string) => void }} io
 * @param {{ name: string, listing: string[], candidate: (file: string) => boolean,
 *   scope: (program: import('typescript').Program, root: string, read: string[], unread: string[]) => { files: string[], findings: Finding[] },
 *   findingsIn: (program: import('typescript').Program, root: string, file: string) => Finding[],
 *   listed: Array<{ file: string, within: string, literal: string, reason: string }> }} check
 * @returns {number}
 */
export function runSourceCheck(args, io, { name, listing, candidate, scope, findingsIn, listed }) {
  try {
    const root = io.run('git', ['rev-parse', '--show-toplevel'], { cwd: io.cwd }).trim();
    const files = io.run('git', listing, { cwd: root }).split('\0').filter(file => file !== '' && candidate(file));
    const kinds = new Map(files.map(file => [file, checkoutPathKind(root, file)]));
    const regular = files.filter(file => kinds.get(file) === 'file');
    const program = sourceProgram(root, regular);
    const read = regular.filter(file => sourceOf(program, root, file) !== undefined);
    const unread = files.filter(file => !read.includes(file));
    const failures = new Map(read.flatMap(file => {
      const failure = parseFailure(program, sourceOf(program, root, file));
      return failure === undefined ? [] : [[file, failure]];
    }));
    const parsed = read.filter(file => !failures.has(file));
    const scoped = scope(program, root, parsed, [...unread, ...failures.keys()]);
    const found = scoped.files.flatMap(file => findingsIn(program, root, file));
    const findings = [
      ...unread.map(file => {
        const finding = text => ({ file, line: null, kind: 'unreadable', text: `${file}: ${text}` });
        if (kinds.get(file) === 'missing') return finding('tracked but missing from the working tree; restore it or stage its deletion');
        if (kinds.get(file) === 'other') return finding('tracked but not a regular file (a symbolic link, say), so it is not read; track the file itself');
        return finding("tracked but cannot be read (its permissions or a directory's, say), so it is not checked; make it readable");
      }),
      ...[...failures].map(([file, { line, unparsed }]) => ({ file, line, kind: 'unparsed', text: `${file}:${line}: the file does not parse (${unparsed}), so it is not checked; fix it` })),
      ...scoped.findings,
      ...applyListed(found, listed, [...unread, ...failures.keys()]),
    ];
    if (args.includes('--json')) io.stdout(`${JSON.stringify(findings.map(({ file, line, kind, text }) => ({ file, copy: null, line, kind, text })))}\n`);
    else if (findings.length > 0) io.stderr(`${findings.map(finding => finding.text).join('\n')}\n`);
    return findings.length === 0 ? 0 : 1;
  } catch (error) {
    io.stderr(`${name}: ${error.message}\n`);
    return 2;
  }
}
