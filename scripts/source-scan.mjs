// What the source checks share: the regular expressions a TypeScript or JavaScript file writes,
// read through the TypeScript parser, so that text in a comment, or in a string that is no
// pattern, is never taken for one; the characters each names as ones it matches, read through a
// regular expression parser; and the patterns a check lists as naming such characters by design.
import { RegExpParser } from '@eslint-community/regexpp';
import path from 'path';
import ts from 'typescript';

// The expression inside any parentheses, type assertions (`as`, `satisfies`, `<T>`) and non-null
// assertions around it, which leave its value as it is.
function unwrap(node) {
  let inner = node;
  while (inner !== undefined && (ts.isParenthesizedExpression(inner) || ts.isAsExpression(inner) || ts.isSatisfiesExpression(inner)
    || ts.isTypeAssertionExpression(inner) || ts.isNonNullExpression(inner))) inner = inner.expression;
  return inner;
}

// The text of a string literal, a template with no interpolation, or a `+` of them, wrappers
// aside: the value the source gives whole. Null for any other expression.
function staticText(node) {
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
function enclosingName(node) {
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

// Whether node sits in a type, which runs nothing: under a type node, the `extends` of a class
// aside, which names the class it runs as its base.
function inType(node) {
  for (let parent = node.parent; parent !== undefined; parent = parent.parent) {
    if (ts.isExpressionWithTypeArguments(parent)) {
      const clause = parent.parent;
      return !(ts.isHeritageClause(clause) && clause.token === ts.SyntaxKind.ExtendsKeyword && ts.isClassLike(clause.parent));
    }
    if (ts.isTypeNode(parent)) return true;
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
// that pass a value they hold on (wrappers, conditionals, binary expressions).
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
// without it throws, its types being what the checks find builders by.
export function sourceProgram(root, files) {
  const program = ts.createProgram([path.join(LIBRARY, 'lib.esnext.d.ts'), ...files.map(file => path.join(root, file))], {
    target: ts.ScriptTarget.ESNext, lib: ['lib.esnext.d.ts'], types: [], noResolve: true, allowJs: true, noEmit: true, skipLibCheck: true,
  });
  if (program.getSourceFile(path.join(LIBRARY, 'lib.es5.d.ts')) === undefined) throw new Error(`the standard library declarations in ${LIBRARY} did not load`);
  return program;
}

// The source file of program at path file under root.
export const sourceOf = (program, root, file) => program.getSourceFile(path.join(root, file));

// The 1-based line a position of source falls on.
const lineAt = (source, position) => source.getLineAndCharacterOfPosition(position).line + 1;

// The 1-based line a node of source starts on.
export const lineOf = (source, node) => lineAt(source, node.getStart(source));

// A regular expression a file writes: the line it starts on; its pattern and flags, each null when
// the source does not give it whole; its source text; and the declaration holding it
// (enclosingName). A file that does not parse gives one, at the first place it fails, with the
// parser's message as unparsed.
/** @typedef {{ line: number, pattern: string | null, flags: string | null, literal: string, within: string, unparsed?: string }} FoundPattern */

// Each regular expression source writes, as the type checker of program reads it. A builder (the
// standard library's RegExp constructor by its type, RegExpConstructor, or, typed as any, spelt
// RegExp; and the compile method of a RegExp, however it is reached) builds one: called, with or
// without new, or through call or apply, it gives the pattern and flags of its arguments when the
// source gives them whole (builderArguments). A value is a builder when any type it can be read
// as says so (typesOf: the types asserted over it and its own, union and intersection members and
// type parameters' constraints). Any other place a builder goes (an alias, a destructured name, a
// parameter, an argument, a class's base, bind, an access by a key the source does not give)
// gives neither, what it builds being out of reach; a value typed Function, which may be the
// constructor (RegExp.prototype.constructor is), gives neither called, directly or through call
// or apply, or going to any such place. The places where a value builds nothing by itself are left
// (usedInPlace), wrappers around it aside, and a value passed into a wrapper, conditional or
// binary expression is counted there. A regular expression literal gives its own.
/**
 * @param {import('typescript').Program} program
 * @param {import('typescript').SourceFile} source
 * @returns {FoundPattern[]}
 */
export function regexPatterns(program, source) {
  const [failure] = program.getSyntacticDiagnostics(source);
  if (failure !== undefined) {
    return [{ line: lineAt(source, failure.start ?? 0), pattern: null, flags: null, literal: '', within: '', unparsed: ts.flattenDiagnosticMessageText(failure.messageText, ' ') }];
  }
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
  // Whether node is a builder: the RegExp constructor, or the compile method of a RegExp.
  const isBuilder = node => TYPED.has(node.kind) && !inType(node)
    && (fromLibrary(node, 'RegExpConstructor') || fromLibrary(node, 'compile', 'RegExp')
      || (typesOf(node).some(type => (type.flags & ts.TypeFlags.Any) !== 0) && spelledName(node) === 'RegExp'));
  // Whether node is opaque: a value typed Function, which may be any function the source does not
  // name, the RegExp constructor among them (RegExp.prototype.constructor).
  const isOpaque = node => TYPED.has(node.kind) && !inType(node) && fromLibrary(node, 'Function');
  const escapes = node => isBuilder(node) || isOpaque(node);
  const found = [];
  const record = (node, at, pattern, flags) => found.push({ line: lineOf(source, at), pattern, flags, literal: node.getText(source), within: enclosingName(node) });
  const visit = node => {
    if (node.kind === ts.SyntaxKind.RegularExpressionLiteral) {
      const literal = node.getText(source);
      const slash = literal.lastIndexOf('/');
      record(node, node, literal.slice(1, slash), literal.slice(slash + 1));
    } else if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const callee = node.expression;
      const key = accessKey(callee);
      const forwarded = FORWARDING.has(key) ? unwrap(callee).expression : undefined;
      const forwarding = forwarded !== undefined && isBuilder(forwarded) ? key : undefined;
      if (isBuilder(callee) || forwarding !== undefined) {
        const given = builderArguments([...(node.arguments ?? [])], forwarding);
        const text = argument => (argument === undefined ? '' : staticText(argument));
        record(node, given?.[0] ?? node, given === null ? null : text(given[0]), given === null ? null : text(given[1]));
      } else if (isOpaque(callee) || (forwarded !== undefined && isOpaque(forwarded))) {
        record(node, node, null, null);
      }
    }
    if (node.parent !== undefined && !escapes(node.parent) && !usedInPlace(node) && !(ts.isIdentifier(node) && nameOnly(node)) && escapes(node)) {
      record(node, node, null, null);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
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
// it sets. A lookaround matches nothing, so what it names is not counted; nor is what `.`, an
// escape such as `\S` or a Unicode property takes in without writing it.
function names(node, code, flags) {
  if (node.type === 'Assertion') return false;
  if (node.type === 'Character') return node.value === code;
  if (node.type === 'Group' && node.modifiers) {
    const { add, remove } = node.modifiers;
    const caseFlags = remove?.ignoreCase ? flags.replace('i', '') : add.ignoreCase && !flags.includes('i') ? `${flags}i` : flags;
    return node.alternatives.some(alternative => names(alternative, code, caseFlags));
  }
  if (node.type === 'CharacterClass' || node.type === 'ExpressionCharacterClass') {
    if (!writes(node, code)) return false;
    const whole = new RegExp(`^${node.raw}$`, flags.replace(/[^iuv]/g, ''));
    return [String.fromCodePoint(code), ...writtenStrings(node, code)].some(text => whole.test(text));
  }
  return childrenOf(node).some(child => names(child, code, flags));
}

// A rule a pattern can meet: the characters that, named by a pattern as ones it matches, start
// the text the check refuses to have parsed by hand (`<` for an HTML tag, say).
/** @typedef {{ name: string, characters: string[] }} PatternRule */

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
  return rules.filter(rule => rule.characters.some(character => names(tree, character.codePointAt(0), flags)));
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
    ...findings.filter(finding => !covered.has(finding)).map(finding => finding.text),
    ...listed.filter(entry => !used.has(entry) && !unread.includes(entry.file))
      .map(entry => `${entry.file}: the listed pattern ${entry.literal} in ${entry.within} is gone from the file; remove its entry`),
  ];
}
