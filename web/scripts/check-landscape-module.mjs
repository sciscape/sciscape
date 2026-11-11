// Parse imported issue source without evaluating it. This enforces dependency rules, not a sandbox;
// the module's executable code still needs review before it is compiled into the Worker.
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const filename = process.argv[2];
if (!filename) throw new Error('usage: node web/scripts/check-landscape-module.mjs <issue.ts>');
const source = ts.createSourceFile(filename, readFileSync(filename, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const allowed = '../../../interface.ts';
const errors = [];
const reject = (node, message) => {
  const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
  errors.push(`${filename}:${line + 1}:${character + 1}: ${message}`);
};
const allowedSpecifier = (node) => node && ts.isStringLiteral(node) && node.text === allowed;

function visit(node) {
  if (ts.isImportDeclaration(node)) {
    // Require a type-only declaration: `import { type T }` can retain `import {}` with verbatimModuleSyntax.
    if (!node.importClause?.isTypeOnly || !allowedSpecifier(node.moduleSpecifier)) {
      reject(node, `only type imports from '${allowed}' are allowed`);
    }
  } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
    reject(node, 're-exports from other modules are not allowed');
  } else if (ts.isImportEqualsDeclaration(node)) {
    reject(node, 'import assignments are not allowed');
  } else if (ts.isImportTypeNode(node)) {
    if (!ts.isLiteralTypeNode(node.argument) || !allowedSpecifier(node.argument.literal)) {
      reject(node, `only type imports from '${allowed}' are allowed`);
    }
  } else if (node.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node) && node.text === 'require')) {
    reject(node, 'dynamic import and require are not allowed');
  }
  ts.forEachChild(node, visit);
}

for (const diagnostic of source.parseDiagnostics) {
  errors.push(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
}
visit(source);
if (errors.length) {
  console.error(errors.join('\n'));
  process.exitCode = 1;
}
