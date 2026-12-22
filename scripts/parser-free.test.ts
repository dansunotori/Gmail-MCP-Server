import fs from 'node:fs';
import { isBuiltin } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const scripts = path.dirname(fileURLToPath(import.meta.url));

// The modules prompts-pending loads before it has found a Markdown parser, which may sit outside
// the checkout it runs in: they import nothing but Node built-ins and one another, the parser
// being passed in.
const PARSER_FREE = ['prompt-sources.mjs', 'roadmap-items.mjs', 'script-support.mjs'];

// The module specifiers a source file names, as TypeScript parses it: its import declarations,
// its export-from declarations and each import() of a string literal.
function specifiersOf(file: string): string[] {
  const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      found.push(node.moduleSpecifier.text);
    }
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const [argument] = node.arguments;
      found.push(argument !== undefined && ts.isStringLiteralLike(argument) ? argument.text : `<computed: ${argument?.getText(source) ?? ''}>`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

describe('the parser-free script modules', () => {
  it('import only Node built-ins and one another, following every relative import', () => {
    const offending: string[] = [];
    const seen = new Set<string>();
    const queue = [...PARSER_FREE];
    while (queue.length > 0) {
      const name = queue.shift() as string;
      if (seen.has(name)) continue;
      seen.add(name);
      for (const specifier of specifiersOf(path.join(scripts, name))) {
        if (isBuiltin(specifier)) continue;
        const relative = specifier.startsWith('./') ? path.normalize(specifier) : null;
        if (relative !== null && PARSER_FREE.includes(relative)) queue.push(relative);
        else offending.push(`${name} imports ${specifier}`);
      }
    }
    expect(offending).toEqual([]);
  });
});
