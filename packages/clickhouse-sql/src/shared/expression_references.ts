import type { ClickHouseExpression, ClickHouseNode } from './ast.ts';
import { hasRelationArguments } from './catalog.ts';
import type { SyntaxTree } from './parse_error.ts';
import { forEachChild } from './traverse.ts';

/** Returns the unqualified names an expression reads when its full scope can be read. */
export function expressionReferences(
  syntax: SyntaxTree<ClickHouseExpression>,
): ReadonlySet<string> | undefined {
  if ('failure' in syntax) {
    return undefined;
  }
  const expression: ClickHouseNode = syntax.tree;
  const names = new Set<string>();
  let understood = true;
  function visit(node: ClickHouseNode, bound: ReadonlySet<string>): void {
    if (!understood) {
      return;
    }
    if ('identifier' in node) {
      const [name] = node.identifier.parts;
      if (node.identifier.parts.length !== 1 || typeof name !== 'string') {
        understood = false;
      } else if (!bound.has(name)) {
        names.add(name);
      }
      return;
    }
    if ('lambda' in node) {
      visit(node.lambda.body, new Set([...bound, ...node.lambda.params]));
      return;
    }
    if (
      'raw' in node ||
      'subquery' in node ||
      'aliased' in node ||
      'star' in node ||
      'columns' in node ||
      ('call' in node && hasRelationArguments(node.call.name)) ||
      ('param' in node && node.param.type.toLowerCase() === 'identifier') ||
      ('call' in node &&
        node.call.over !== undefined &&
        (typeof node.call.over === 'string' || node.call.over.parent !== undefined))
    ) {
      understood = false;
      return;
    }
    forEachChild(node, (child) => visit(child, bound));
  }
  visit(expression, new Set());
  return understood ? names : undefined;
}
