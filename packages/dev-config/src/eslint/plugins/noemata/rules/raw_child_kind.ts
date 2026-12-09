import type { Rule } from 'eslint';

/** The fields of an ESTree node that the rule reads. */
interface SyntaxNode {
  readonly type: string;
  readonly computed?: boolean;
  readonly object?: SyntaxNode;
  readonly property?: SyntaxNode;
  readonly callee?: SyntaxNode;
  readonly name?: string;
  readonly init?: SyntaxNode | null;
  readonly id?: SyntaxNode;
  readonly right?: SyntaxNode;
}

/** Whether `node` is a member chain that ends in a node's `body` or passes through it (`node.body`, `node.body.items`). */
function isBodyChain(node: SyntaxNode | null | undefined): boolean {
  for (let current = node; current?.type === 'MemberExpression'; current = current.object) {
    if (readsField(current, 'body')) {
      return true;
    }
  }
  return false;
}

/** Whether `node` is a member expression that reads the field `name` by its identifier. */
function readsField(node: SyntaxNode | undefined, name: string): boolean {
  return (
    node?.type === 'MemberExpression' &&
    node.computed === false &&
    node.property?.type === 'Identifier' &&
    node.property.name === name
  );
}

/**
 * Whether `object`, the object of a `.kind` read, is a child of a query node
 * reached without a read: a member chain through a node's `body` with at
 * least one field after it (`node.body.left`, `node.body.source.subquery`),
 * or an element of a `children()` result (`node.children()[0]`).
 */
function isRawChild(object: SyntaxNode | undefined): boolean {
  let current = object;
  let fields = 0;
  while (current?.type === 'MemberExpression') {
    if (fields > 0 && readsField(current, 'body')) {
      return true;
    }
    if (
      current.computed === true &&
      current.object?.type === 'CallExpression' &&
      readsField(current.object.callee, 'children')
    ) {
      return true;
    }
    fields++;
    current = current.object;
  }
  return false;
}

/**
 * Rule: raw-child-kind
 *
 * A query node's child can be a node that reads as another node: a slot, an
 * invocation, a parsed text leaf, or an authored expression. Reading the
 * child's `kind` straight from the parent's body sees the wrapper instead of
 * the node a reader sees, so compile and lowering code reads children with
 * `NodeRead`, `NodeContext.read`, `QueryNodeBase.readThrough`, or a
 * visitor. The rule reports a `.kind` read on a field of a node's `body`
 * (`node.body.left.kind`) or on an element of `children()`. It does not see
 * a child first stored in a local variable or passed as an argument. A line
 * whose child cannot read as another node needs an `eslint-disable-next-line`
 * comment that says why.
 */
export const rawChildKindRule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Read a query node child before testing its kind',
    },
    schema: [],
    messages: {
      raw: 'This reads the `kind` of a child without a read, so a slot, an invocation, a parsed text leaf, or an authored node hides the node a reader sees. Read the child with `NodeRead`, `NodeContext.read`, or `QueryNodeBase.readThrough` first.',
    },
  },
  create(context) {
    /**
     * Whether the variable `identifier` names is bound to a part of a node's
     * body: destructured from it (`const { left } = node.body`), assigned a
     * field of it (`const left = node.body.left`), or iterated from a list in
     * it (`for (const item of node.body.items)`).
     */
    const boundToBody = (identifier: SyntaxNode): boolean => {
      const scope = context.sourceCode.getScope(identifier as Rule.Node);
      for (let current: typeof scope | null = scope; current !== null; current = current.upper) {
        const variable = current.set.get(identifier.name ?? '');
        if (variable === undefined) {
          continue;
        }
        return variable.defs.some((definition) => {
          const declarator = definition.node as SyntaxNode;
          if (declarator.type !== 'VariableDeclarator') {
            return false;
          }
          if (declarator.init !== null && declarator.init !== undefined) {
            return declarator.id?.type === 'ObjectPattern'
              ? isBodyChain(declarator.init)
              : isRawChild(declarator.init) ||
                  (isBodyChain(declarator.init) && !readsField(declarator.init, 'body'));
          }
          const loop = (definition.parent as Rule.Node | null)?.parent as SyntaxNode | undefined;
          return loop?.type === 'ForOfStatement' && isBodyChain(loop.right);
        });
      }
      return false;
    };
    return {
      "MemberExpression[computed=false][property.type='Identifier'][property.name='kind']"(
        node: Rule.Node,
      ) {
        const { object } = node as SyntaxNode;
        if (isRawChild(object) || (object?.type === 'Identifier' && boundToBody(object))) {
          context.report({ node, messageId: 'raw' });
        }
      },
    };
  },
};
