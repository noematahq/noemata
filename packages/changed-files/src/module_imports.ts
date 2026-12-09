import ts from 'typescript';

/** The import specifiers of one module. */
export interface ModuleImports {
  /** Specifiers that are loaded at run time. */
  value: string[];
  /** Specifiers that only type positions refer to. */
  typeOnly: string[];
  /**
   * Paths from `new URL(path, import.meta.url)` expressions. For a template
   * literal, the path is its directory prefix before the first substitution.
   */
  urls: string[];
  /** Literal specifiers passed to `import.meta.resolve`. */
  resolved: string[];
}

function allTypeOnly(elements: ts.NodeArray<ts.ImportSpecifier | ts.ExportSpecifier>): boolean {
  return elements.length > 0 && elements.every((element) => element.isTypeOnly);
}

function isTypeOnlyImport(statement: ts.ImportDeclaration): boolean {
  const clause = statement.importClause;
  if (clause === undefined) {
    return false;
  }
  const bindings = clause.namedBindings;
  return (
    clause.isTypeOnly ||
    (clause.name === undefined &&
      bindings !== undefined &&
      ts.isNamedImports(bindings) &&
      allTypeOnly(bindings.elements))
  );
}

function isTypeOnlyExport(statement: ts.ExportDeclaration): boolean {
  const clause = statement.exportClause;
  return (
    statement.isTypeOnly ||
    (clause !== undefined && ts.isNamedExports(clause) && allTypeOnly(clause.elements))
  );
}

const DYNAMIC_IMPORT = /\bimport\s*[(/]/;

/**
 * Returns the literal path or a template literal's directory prefix.
 */
function moduleRelativeURLPath(target: ts.Expression): string | undefined {
  if (ts.isStringLiteralLike(target)) {
    return target.text;
  }
  if (ts.isTemplateExpression(target)) {
    const prefix = target.head.text;
    const directoryEnd = prefix.lastIndexOf('/');
    return directoryEnd === -1 ? undefined : prefix.slice(0, directoryEnd + 1);
  }
  return undefined;
}

/** Checks whether `node` is the property access `import.meta.<name>`. */
function isImportMetaProperty(node: ts.Node, name: string): boolean {
  return (
    ts.isPropertyAccessExpression(node) &&
    node.name.text === name &&
    ts.isMetaProperty(node.expression) &&
    node.expression.keywordToken === ts.SyntaxKind.ImportKeyword
  );
}

/** Checks whether `node` is `new URL(path, import.meta.url)` with a static path. */
function isModuleRelativeURL(
  node: ts.Node,
): node is ts.NewExpression & { arguments: ts.NodeArray<ts.Expression> } {
  if (
    !ts.isNewExpression(node) ||
    !ts.isIdentifier(node.expression) ||
    node.expression.text !== 'URL' ||
    node.arguments?.length !== 2
  ) {
    return false;
  }
  const [target, base] = node.arguments;
  return (
    (ts.isStringLiteralLike(target!) || ts.isTemplateExpression(target!)) &&
    isImportMetaProperty(base!, 'url')
  );
}

/** Matches `import.meta.resolve()` calls whose first argument is a string literal. */
function isImportMetaResolve(
  node: ts.Node,
): node is ts.CallExpression & { arguments: [ts.StringLiteralLike] } {
  return (
    ts.isCallExpression(node) &&
    isImportMetaProperty(node.expression, 'resolve') &&
    node.arguments.length > 0 &&
    ts.isStringLiteralLike(node.arguments[0]!)
  );
}

/**
 * Collects static imports, re-exports, literal `import()` calls, paths passed
 * to `new URL(path, import.meta.url)`, and literal specifiers passed to
 * `import.meta.resolve`. Separates type-only imports.
 */
export function readModuleImports(file: string, source: string): ModuleImports {
  const sourceFile = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.ESNext,
    false,
    file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const imports: ModuleImports = { value: [], typeOnly: [], urls: [], resolved: [] };
  for (const statement of sourceFile.statements) {
    if (
      (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) &&
      statement.moduleSpecifier !== undefined &&
      ts.isStringLiteralLike(statement.moduleSpecifier)
    ) {
      const typeOnly = ts.isImportDeclaration(statement)
        ? isTypeOnlyImport(statement)
        : isTypeOnlyExport(statement);
      (typeOnly ? imports.typeOnly : imports.value).push(statement.moduleSpecifier.text);
    }
  }
  // Skip the syntax-tree walk when neither syntax appears in the source.
  // Whitespace or a comment may separate `import` from the parenthesis.
  if (DYNAMIC_IMPORT.test(source) || source.includes('import.meta.')) {
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        const [argument] = node.arguments;
        if (argument !== undefined && ts.isStringLiteralLike(argument)) {
          imports.value.push(argument.text);
        }
      } else if (isImportMetaResolve(node)) {
        imports.resolved.push(node.arguments[0].text);
      } else if (isModuleRelativeURL(node)) {
        const url = moduleRelativeURLPath(node.arguments[0]!);
        if (url !== undefined) {
          imports.urls.push(url);
        }
      } else if (
        ts.isImportTypeNode(node) &&
        ts.isLiteralTypeNode(node.argument) &&
        ts.isStringLiteralLike(node.argument.literal)
      ) {
        imports.typeOnly.push(node.argument.literal.text);
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
  }
  return imports;
}
