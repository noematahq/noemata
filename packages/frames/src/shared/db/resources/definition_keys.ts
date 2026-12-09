import type {
  DefinitionExpansionOptions,
  DefinitionName,
  DefinitionPosition,
  DefinitionScope,
  ExpandedDefinition,
  InlinedDefinition,
  InlineParameters,
} from '@noemata/sql/compile/expand_definitions.ts';
import { DefinitionExpander } from '@noemata/sql/compile/expand_definitions.ts';
import type { ViewTableSpec } from '@noemata/sql/compile/view_spec.ts';
import { structuralKey } from '@noemata/sql/compile/with_entries.ts';
import { NodeRead } from '@noemata/sql/node_read.ts';
import { freeNames, levelReferences } from '@noemata/sql/compile/references.ts';
import { tableSource, type TableSourceAnalysis } from '@noemata/sql/compile/table_source.ts';
import {
  placeholderLiteral,
  type PlaceholderValues,
} from '@noemata/sql/compile/placeholder_values.ts';
import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import type { QueryBuilder, QueryExpressionNode } from '@noemata/sql/query_node.ts';
import type { QueryParser } from '@noemata/sql/query_parser.ts';
import type { QueryRenderer } from '@noemata/sql/query_renderer.ts';
import type { QueryCatalogs } from '@noemata/sql/query_catalogs.ts';
import type { ParameterizedViewRelationNode } from '../../view/model/parameterized_view_node.ts';
import { ViewMeasureScalarNode } from '../../view/model/view_scalar_node.ts';

export type { InlineParameters };

/** How {@link DefinitionKeys} expands names, and the table source a binding must not shadow. */
type DefinitionKeysOptions = Omit<DefinitionExpansionOptions, 'parameters'> & {
  source?: TableSourceAnalysis;
};

/** Expands view-table names and keys expressions by the dialect's comparison form. */
export class DefinitionKeys {
  readonly dialect: QueryDialect;

  /** The table's names, as `DefinitionExpander` resolves them. */
  readonly scope: DefinitionScope;

  private readonly expander: DefinitionExpander;

  private readonly source: TableSourceAnalysis | undefined;

  constructor(
    scope: DefinitionScope,
    dialect: QueryDialect,
    inline: InlineParameters,
    options: DefinitionKeysOptions,
  ) {
    this.dialect = dialect;
    this.scope = scope;
    const { source, ...expansion } = options;
    this.source = source;
    this.expander = new DefinitionExpander(scope, dialect, {
      ...expansion,
      parameters: { inline },
    });
  }

  /**
   * Creates keys for a compiled table spec. Row scalars expand to their
   * bodies; the table's aggregates and the names of `kept` stay as they are.
   * `build` are the builders of the relation the spec compiles.
   */
  static ofSpec(
    build: QueryBuilder,
    spec: ViewTableSpec,
    kept: Iterable<string>,
    dialect: QueryDialect,
    inline: InlineParameters,
  ): DefinitionKeys {
    const scope = new Map<string, DefinitionName>();
    for (const [name, scalar] of spec.scalars) {
      scope.set(name, { body: scalar.body, column: true });
    }
    for (const name of [...spec.aggregates.keys(), ...kept]) {
      scope.set(name, { kept: {} });
    }
    return new DefinitionKeys(scope, dialect, inline, {
      build,
      ...(spec.relation === undefined
        ? {}
        : { source: tableSource(spec.relation, dialect.context) }),
    });
  }

  /** Expands `node` over physical columns and kept names, with the view's values inlined. */
  expand(node: QueryExpressionNode, position: DefinitionPosition = {}): ExpandedDefinition {
    return this.expandInlining(node, position).expanded;
  }

  /** Expands `node` as {@link expand} does and reports whether the result depends on inlined values. */
  private expandInlining(
    node: QueryExpressionNode,
    position: DefinitionPosition,
  ): InlinedDefinition {
    const bindingRefusal =
      this.source === undefined ? undefined : this.bindingRefusal(node, new Set(), position.self);
    if (bindingRefusal !== undefined) {
      return { expanded: { refused: bindingRefusal }, inlined: false };
    }
    const result = this.expander.expandInlining(node, position);
    const { expanded, inlined } = result;
    if ('refused' in expanded || this.source === undefined) {
      return result;
    }
    if ('refused' in this.source) {
      return { expanded: this.source, inlined };
    }
    const names = freeNames(
      levelReferences(expanded.expression.parse(this.dialect.context), this.dialect.context),
    );
    if (names === undefined) {
      return {
        expanded: { refused: 'the expression has unresolved source-column dependencies' },
        inlined,
      };
    }
    for (const name of names) {
      const refused = this.source.column(name);
      if (refused !== undefined) {
        return { expanded: { refused }, inlined };
      }
    }
    return result;
  }

  /** A WITH binding cannot be expanded when the source may expose a column with its name. */
  private bindingRefusal(
    node: QueryExpressionNode,
    seen: Set<string>,
    self?: string,
  ): string | undefined {
    const source = this.source;
    if (source === undefined || 'refused' in source) {
      return undefined;
    }
    const names = freeNames(
      levelReferences(node.parse(this.dialect.context), this.dialect.context),
    );
    for (const name of names ?? []) {
      const binding = this.scope.get(name);
      if (name === self || seen.has(name) || binding === undefined || !('body' in binding)) {
        continue;
      }
      seen.add(name);
      if (binding.column !== true && !source.excludes(name)) {
        return `the source may expose ${name}, which also names a scalar binding`;
      }
      const refused = this.bindingRefusal(binding.body, seen, name);
      if (refused !== undefined) {
        return refused;
      }
    }
    return undefined;
  }

  /** The key of `node`'s definition, or `undefined` when it cannot be expanded. */
  key(node: QueryExpressionNode, position: DefinitionPosition = {}): string | undefined {
    const { expanded } = this.expandInlining(node, position);
    return 'refused' in expanded ? undefined : this.formKey(expanded.expression);
  }

  /** The key of an expression already over physical columns and kept names. */
  formKey(node: QueryExpressionNode): string {
    return definitionKey(node, this.dialect);
  }
}

/**
 * The key of an expression over physical columns: the structural key of the
 * form the dialect uses to compare definitions. Expressions with the same key
 * hold the same definition.
 */
export function definitionKey(node: QueryExpressionNode, catalogs: QueryCatalogs): string {
  return comparisonFormKey(catalogs.canonicalExpression(node));
}

/**
 * Returns the structural key of an expression in comparison form, such as
 * the form returned by `QueryCatalogs.canonicalExpression`.
 */
export function comparisonFormKey(form: QueryExpressionNode): string {
  return structuralKey(form);
}

/** For a view that binds no SQL placeholder values. */
export const NO_PARAMETERS: InlineParameters = (leaf) => leaf;

/**
 * Returns an inliner that replaces each `param` or `raw` leaf with the literal
 * for its bound placeholder values. Raw leaves containing other SQL text are
 * not inlined.
 */
export function inlinePlaceholders(
  values: PlaceholderValues,
  dialect: QueryParser & QueryRenderer,
): InlineParameters {
  return (leaf) => placeholderLiteral(leaf, values, dialect);
}

/** Returns the top-level AND-conjuncts of `predicate`. */
export function conjunctsOf(
  predicate: QueryExpressionNode | NodeRead<QueryExpressionNode> | undefined,
): QueryExpressionNode[] {
  if (predicate === undefined) {
    return [];
  }
  const read = NodeRead.from(predicate);
  const node = read.view();
  if (node.is('binary') && 'and' in node.node.body.operator) {
    return [...conjunctsOf(node.field('left')), ...conjunctsOf(node.field('right'))];
  }
  return [read.wrapped()];
}

/** Returns the top-level OR-disjuncts of `predicate`. */
export function disjunctsOf(
  predicate: QueryExpressionNode | NodeRead<QueryExpressionNode>,
): QueryExpressionNode[] {
  const read = NodeRead.from(predicate);
  const node = read.view();
  if (node.is('binary') && 'or' in node.node.body.operator) {
    return [...disjunctsOf(node.field('left')), ...disjunctsOf(node.field('right'))];
  }
  return [read.wrapped()];
}

/** Returns the names of the measures declared by `table`. */
export function measureNames(table: ParameterizedViewRelationNode): string[] {
  return [...table.scalars]
    .filter(([, scalar]) => scalar instanceof ViewMeasureScalarNode)
    .map(([name]) => name);
}
