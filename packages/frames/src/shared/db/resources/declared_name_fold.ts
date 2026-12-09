import type { DefinitionExpander } from '@noemata/sql/compile/expand_definitions.ts';
import { NodeContext } from '@noemata/sql/node_context.ts';
import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import {
  isQueryExpressionNode,
  q,
  type QueryExpressionNode,
  type QueryNode,
} from '@noemata/sql/query_node.ts';
import { mapChildrenIn, rewriteRead } from '@noemata/sql/template_rewrite.ts';
import { comparisonFormKey, definitionKey } from './definition_keys.ts';

const NO_NAMES: ReadonlySet<string> = new Set();

/**
 * Rewrites expressions over physical columns to use declared scalar and
 * aggregate names when their definitions match the view table's current
 * definitions. Expressions whose definitions changed since recording keep
 * their recorded form.
 *
 * When names share a definition, {@link fold} prefers a name in `preferred`
 * and otherwise uses the first name in declaration order.
 */
export class DeclaredNameFold {
  readonly #dialect: QueryDialect;
  /** The declared names of each definition key, in declaration order. */
  readonly #names: ReadonlyMap<string, readonly string[]>;
  /** The lists of {@link #names} with more than one name. */
  readonly #tied: readonly (readonly string[])[];
  readonly #environment: NodeContext;
  /** The names a tie prefers during one {@link fold}. */
  #preferred: ReadonlySet<string> = NO_NAMES;

  private constructor(dialect: QueryDialect, names: ReadonlyMap<string, readonly string[]>) {
    this.#dialect = dialect;
    this.#names = names;
    this.#tied = [...names.values()].filter((tied) => tied.length > 1);
    this.#environment = NodeContext.parsing(dialect);
  }

  /**
   * Expands `names` in declaration order and groups them by definition. Names
   * with unexpandable definitions, bare columns, or literals are omitted.
   */
  static of(
    names: Iterable<string>,
    expander: DefinitionExpander,
    dialect: QueryDialect,
  ): DeclaredNameFold {
    const byKey = new Map<string, string[]>();
    for (const name of names) {
      const expanded = expander.expand(q.uncached.ident(name));
      if ('refused' in expanded) {
        continue;
      }
      const form = dialect.canonicalExpression(expanded.expression);
      if (form.kind === 'identifier' || form.kind === 'literal') {
        continue;
      }
      const key = comparisonFormKey(form);
      const known = byKey.get(key);
      if (known === undefined) {
        byKey.set(key, [name]);
      } else {
        known.push(name);
      }
    }
    return new DeclaredNameFold(dialect, byKey);
  }

  /**
   * Encodes the preferred name for each definition shared by multiple names.
   * Equal strings mean two sets select the same names. Empty when no
   * definitions are shared.
   */
  choices(preferred: ReadonlySet<string>): string {
    return this.#tied.map((names) => pick(names, preferred)).join(',');
  }

  /**
   * Replaces each matching subexpression in `node` with a declared name,
   * preferring names in `preferred` when definitions are shared. The outermost
   * match is replaced. Subqueries and unparsed text are unchanged. Returns
   * `node` when no definition matches.
   */
  fold(node: QueryExpressionNode, preferred: ReadonlySet<string>): QueryExpressionNode {
    if (this.#names.size === 0) {
      return node;
    }
    this.#preferred = preferred;
    try {
      return rewriteRead(node, this.#environment, this.#rewrite) as QueryExpressionNode;
    } finally {
      this.#preferred = NO_NAMES;
    }
  }

  readonly #rewrite = (node: QueryNode, environment: NodeContext): QueryNode => {
    const { kind } = node;
    if (kind === 'select' || kind === 'set_operation' || kind === 'values' || kind === 'syntax') {
      return node;
    }
    if (kind !== 'identifier' && kind !== 'literal' && isQueryExpressionNode(node)) {
      const names = this.#names.get(definitionKey(node, this.#dialect));
      if (names !== undefined) {
        return q.uncached.ident(pick(names, this.#preferred));
      }
    }
    return mapChildrenIn(node, environment, this.#rewrite);
  };
}

/** Returns the first preferred name, or the first name when none is preferred. */
function pick(names: readonly string[], preferred: ReadonlySet<string>): string {
  if (names.length > 1) {
    for (const name of names) {
      if (preferred.has(name)) {
        return name;
      }
    }
  }
  return names[0]!;
}
