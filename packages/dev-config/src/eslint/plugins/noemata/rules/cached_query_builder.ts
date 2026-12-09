import type { Rule } from 'eslint';

/** The node types inside which a read of `q.cached` is not a module constant. */
const FUNCTION_SCOPES = new Set([
  'FunctionDeclaration',
  'FunctionExpression',
  'ArrowFunctionExpression',
  'ClassBody',
]);

/**
 * Rule: cached-query-builder
 *
 * `q.cached` are the cached builders of the process interning table, which
 * holds the module constants and is never released. The rule allows
 * `q.cached` in the initializer of a module-level `const` declaration only.
 * Code that builds for a frame store receives the cached builders of the
 * store's interning table as a parameter or from the definition node or the
 * resolved node it works for, and code that builds for a render or a run
 * builds with uncached builders. Any other use of `q.cached` needs an
 * `eslint-disable-next-line` comment that states why its nodes are module
 * constants. The ESLint config turns the rule off only for tests.
 *
 * The rule reads `q.cached` and `q['cached']` on an identifier `q`. It also
 * reports a name for the builders that a later use would not be checked
 * under: a declaration whose initializer is `q.cached` itself, and a
 * destructuring of `cached` from `q`. It does not follow `q` under another
 * name or as an argument.
 */
export const cachedQueryBuilderRule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Restrict `q.cached` to module constants',
    },
    schema: [],
    messages: {
      cached:
        '`q.cached` stores nodes in the process interning table, which is never released. Build this node with the builders of its owner, which a parameter, a definition node or a resolved node supplies, or with `q.uncached`, or move a fixed node into a module-level constant.',
      alias:
        'A name for `q.cached` hides the builds made with it from this rule. Read `q.cached` in the initializer of each module-level constant.',
    },
  },
  create(context) {
    return {
      "MemberExpression[object.type='Identifier'][object.name='q']"(node: Rule.Node) {
        const { property, computed } = node as Rule.Node & {
          property: { type: string; name?: string; value?: unknown };
          computed: boolean;
        };
        const cached = computed
          ? property.type === 'Literal' && property.value === 'cached'
          : property.type === 'Identifier' && property.name === 'cached';
        if (!cached) {
          return;
        }
        const ancestors = context.sourceCode.getAncestors(node);
        const declaration = ancestors.findLastIndex(
          (ancestor) => ancestor.type === 'VariableDeclaration',
        );
        const constant =
          declaration >= 0 &&
          (ancestors[declaration] as { kind: string }).kind === 'const' &&
          (ancestors[declaration - 1]?.type === 'Program' ||
            (ancestors[declaration - 1]?.type === 'ExportNamedDeclaration' &&
              ancestors[declaration - 2]?.type === 'Program')) &&
          !ancestors.slice(declaration).some((ancestor) => FUNCTION_SCOPES.has(ancestor.type));
        if (!constant) {
          context.report({ node, messageId: 'cached' });
          return;
        }
        const declarator = ancestors[ancestors.length - 1] as { type: string; init?: unknown };
        if (declarator.type === 'VariableDeclarator' && declarator.init === node) {
          context.report({ node, messageId: 'alias' });
        }
      },
      "VariableDeclarator[init.type='Identifier'][init.name='q'] > ObjectPattern > Property[key.type='Identifier'][key.name='cached']"(
        node: Rule.Node,
      ) {
        context.report({ node, messageId: 'alias' });
      },
    };
  },
};
