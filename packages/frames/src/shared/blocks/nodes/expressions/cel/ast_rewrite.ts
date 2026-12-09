import type { ASTNode } from '@marcbachmann/cel-js';

/**
 * Rebuild `node` with each immediate child replaced by
 * `rewrite(child)`. The per-operator `args` shapes are destructured
 * once here so an AST pass only has to describe the nodes it actually
 * cares about, recursing through this for everything else.
 */
export function rewriteChildren(node: ASTNode, rewrite: (child: ASTNode) => ASTNode): ASTNode {
  switch (node.op) {
    case 'value':
    case 'id':
      return node;
    case 'call': {
      const [name, args] = node.args;
      const callArgs: [string, ASTNode[]] = [name, args.map(rewrite)];
      return { ...node, args: callArgs };
    }
    case 'rcall': {
      const [name, receiver, args] = node.args;
      const rcallArgs: [string, ASTNode, ASTNode[]] = [name, rewrite(receiver), args.map(rewrite)];
      return { ...node, args: rcallArgs };
    }
    case '.':
    case '.?': {
      const [base, field] = node.args;
      const accessArgs: [ASTNode, string] = [rewrite(base), field];
      return { ...node, args: accessArgs };
    }
    case 'list':
      return { ...node, args: node.args.map(rewrite) };
    case 'map':
      return {
        ...node,
        args: node.args.map((entry) => pair(rewrite(entry[0]), rewrite(entry[1]))),
      };
    case '!_':
    case '-_':
      return { ...node, args: rewrite(node.args) };
    case '?:': {
      const [cond, thenNode, elseNode] = node.args;
      const ternaryArgs: [ASTNode, ASTNode, ASTNode] = [
        rewrite(cond),
        rewrite(thenNode),
        rewrite(elseNode),
      ];
      return { ...node, args: ternaryArgs };
    }
    default: {
      // Every remaining operator (binary arithmetic / comparison /
      // logical, `[]`, `[?]`, `in`) carries a [left, right] node pair.
      const [left, right] = node.args;
      return { ...node, args: pair(rewrite(left), rewrite(right)) };
    }
  }
}

/**
 * Build an `id` node named `name` in place of `from`, reusing its
 * source metadata (`pos`/`start`/`end`/…) — only `op` and `args`
 * change. The per-row compiler reads just `op`/`args`, so the
 * carried-over span is harmless and keeps error anchoring pointed at
 * the replaced expression.
 */
export function asIdentifier(from: ASTNode, name: string): ASTNode {
  return { ...from, op: 'id', args: name };
}

function pair(left: ASTNode, right: ASTNode): [ASTNode, ASTNode] {
  return [left, right];
}
