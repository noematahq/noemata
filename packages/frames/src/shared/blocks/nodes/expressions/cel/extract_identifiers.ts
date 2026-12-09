import type { ASTNode } from '@marcbachmann/cel-js';

/**
 * Walk a parsed CEL AST and collect every top-level identifier
 * reference (a bare `id` node, not a member access on something
 * else). The set is used by `@expr/cel` to discover which
 * surrounding-context bindings need to be resolved before evaluation.
 *
 * "Top-level" means an `id` node that appears as a leaf — references
 * inside `.field` access paths (the `field` part) are not
 * identifiers in this sense; they're string keys against a struct.
 *
 * AST-based extraction is precise — no false positives from string
 * literals or comments, unlike a lex-scan over the source string.
 */
export function extractCELIdentifiers(ast: ASTNode): Set<string> {
  const out = new Set<string>();
  visit(ast);
  return out;

  function visit(node: ASTNode): void {
    if (node.op === 'id') {
      out.add(node.args);
      return;
    }
    walk(node.args);
  }

  function walk(value: unknown): void {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      for (const item of value) walk(item);
      return;
    }
    if ('op' in (value as Record<string, unknown>)) {
      visit(value as ASTNode);
    }
  }
}
