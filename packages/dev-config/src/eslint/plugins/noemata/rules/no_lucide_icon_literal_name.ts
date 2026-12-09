import type { Rule } from 'eslint';

/** Structural shape of a selected JSX attribute's `value`. */
interface JSXAttributeValue {
  value?: { type: string } | null;
}

/** Reports literal `name` props on `LucideIcon`; dynamic names remain allowed. */
export const noLucideIconLiteralNameRule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Disallow literal LucideIcon names',
    },
    schema: [],
    messages: {
      literal_name:
        'Use a static `react-icons/lu` import for a literal icon name. Reserve `LucideIcon` for dynamic names.',
    },
  },
  create(context) {
    return {
      'JSXOpeningElement[name.name="LucideIcon"] > JSXAttribute[name.name="name"]'(
        node: Rule.Node & JSXAttributeValue,
      ): void {
        // Literal values use `Literal`; expressions use `JSXExpressionContainer`.
        if (node.value?.type === 'Literal') {
          context.report({ node, messageId: 'literal_name' });
        }
      },
    };
  },
};
