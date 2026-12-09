import type { Rule } from 'eslint';

/** The members `lib.d.ts` declares on the `Error` interface. */
const ERROR_FIELDS = new Set(['cause', 'message', 'name', 'stack']);

/** Structural shape of the class-field properties the TypeScript parser adds. */
interface ClassFieldNode {
  key: { type: string; name?: string };
  /** `true` for a `declare` field, which emits no code. */
  declare?: boolean;
}

/** The parts of a class node that name the class and its superclass. */
type ClassNode = Pick<
  Extract<Rule.Node, { type: 'ClassDeclaration' | 'ClassExpression' }>,
  'id' | 'superClass'
>;

/** Returns whether the class is an `Error` subclass, judged by its own name or its superclass's name. */
function isErrorSubclass(classNode: ClassNode): boolean {
  const { superClass } = classNode;
  if (!superClass) {
    return false;
  }
  const superName = superClass.type === 'MemberExpression' ? superClass.property : superClass;
  return [superName, classNode.id].some(
    (name) => name?.type === 'Identifier' && name.name.endsWith('Error'),
  );
}

/**
 * Rule: no-error-field-redeclaration
 *
 * A class field without an initializer assigns `undefined` after `super()`
 * returns. Redeclaring `cause`, `message`, `name`, or `stack` on an `Error`
 * subclass therefore discards the value the `Error` constructor stored.
 * TypeScript reports this overwrite (TS2612) only when the base member comes
 * from a class, and `lib.d.ts` declares `Error` as an interface.
 */
export const noErrorFieldRedeclarationRule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Disallow redeclaring `Error` members as class fields without an initializer',
    },
    schema: [],
    messages: {
      redeclared:
        'The field `{{name}}` assigns `undefined` after `super()` returns, which discards the value `Error` stored. Remove the declaration, or add `declare` to narrow the type.',
    },
  },
  create(context) {
    return {
      'PropertyDefinition[static=false][computed=false]:not([value])'(
        node: Rule.Node & ClassFieldNode,
      ): void {
        const { name } = node.key;
        if (name === undefined || !ERROR_FIELDS.has(name) || node.declare === true) {
          return;
        }
        const classNode = context.sourceCode.getAncestors(node).at(-2);
        if (
          (classNode?.type === 'ClassDeclaration' || classNode?.type === 'ClassExpression') &&
          isErrorSubclass(classNode)
        ) {
          context.report({ node, messageId: 'redeclared', data: { name } });
        }
      },
    };
  },
};
