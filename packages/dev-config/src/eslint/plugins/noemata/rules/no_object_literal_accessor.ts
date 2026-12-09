import type { Rule } from 'eslint';

type CallNode = Extract<Rule.Node, { type: 'CallExpression' }>;
type Argument = CallNode['arguments'][number];

/** Calls that define one property from the descriptor at the given argument. */
const DESCRIPTOR_ARGUMENT: Readonly<Record<string, number>> = {
  'Object.defineProperty': 2,
  'Reflect.defineProperty': 2,
};

/** Calls whose argument at the given position maps property names to descriptors. */
const DESCRIPTOR_MAP_ARGUMENT: Readonly<Record<string, number>> = {
  'Object.defineProperties': 1,
  'Object.create': 1,
};

/** Returns the `Object.name` form of a callee, or `undefined` for other callees. */
function calleeName(node: CallNode): string | undefined {
  const { callee } = node;
  if (
    callee.type !== 'MemberExpression' ||
    callee.computed ||
    callee.object.type !== 'Identifier' ||
    callee.property.type !== 'Identifier'
  ) {
    return undefined;
  }
  return `${callee.object.name}.${callee.property.name}`;
}

/** Returns whether `node` is an object literal with a `get` or `set` property. */
function isAccessorDescriptor(
  node: Argument | undefined,
): node is Extract<Argument, { type: 'ObjectExpression' }> {
  return (
    node?.type === 'ObjectExpression' &&
    node.properties.some(
      (property) =>
        property.type === 'Property' &&
        !property.computed &&
        property.key.type === 'Identifier' &&
        (property.key.name === 'get' || property.key.name === 'set'),
    )
  );
}

/**
 * Rule: no-object-literal-accessor
 *
 * V8 stores each object-literal accessor and each property defined from an
 * accessor descriptor in an old-space `AccessorPair`. The pair references the
 * accessor function. After the object is collected, minor collections can
 * promote the function's scope chain and every object it references to old
 * space. A major collection frees those objects. Class accessors are stored
 * once on the prototype.
 */
export const noObjectLiteralAccessorRule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow accessors in object literals and accessor descriptors in `Object.defineProperty`',
    },
    schema: [],
    messages: {
      literal:
        'An accessor in an object literal allocates an old-space AccessorPair per object, which keeps the scope of the accessor alive until a major collection. Declare `{{name}}` on a class, or use a method.',
      descriptor:
        'An accessor descriptor allocates an old-space AccessorPair per call, which keeps the scope of the accessor alive until a major collection. Declare the accessor on a class, or use a method.',
    },
  },
  create(context) {
    return {
      'ObjectExpression > Property[kind=/^(get|set)$/]'(
        node: Extract<Rule.Node, { type: 'Property' }>,
      ): void {
        context.report({
          node,
          messageId: 'literal',
          data: { name: context.sourceCode.getText(node.key) },
        });
      },
      CallExpression(node): void {
        const name = calleeName(node);
        if (name === undefined) {
          return;
        }
        const descriptor = DESCRIPTOR_ARGUMENT[name];
        if (descriptor !== undefined) {
          const argument = node.arguments[descriptor];
          if (isAccessorDescriptor(argument)) {
            context.report({ node: argument, messageId: 'descriptor' });
          }
          return;
        }
        const map = DESCRIPTOR_MAP_ARGUMENT[name];
        const descriptors = map === undefined ? undefined : node.arguments[map];
        if (descriptors?.type !== 'ObjectExpression') {
          return;
        }
        for (const property of descriptors.properties) {
          if (property.type === 'Property' && property.value.type === 'ObjectExpression') {
            if (isAccessorDescriptor(property.value)) {
              context.report({ node: property.value, messageId: 'descriptor' });
            }
          }
        }
      },
    };
  },
};
