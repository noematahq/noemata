import { ControlFlowError } from '@noemata/std/control_flow_error.ts';
import { NodeKinds } from '../node_kinds.ts';
import { NodeRead } from '../node_read.ts';
import { rewrite, type RewritePass } from '../node_visit.ts';
import type { QueryCatalogs } from '../query_catalogs.ts';
import {
  q,
  type QueryExpressionNode,
  type QueryNode,
  QuerySyntaxNode,
  type QueryBuilder,
} from '../query_node.ts';
import type { QueryParser } from '../query_parser.ts';
import type { QueryBindableLeaf } from './placeholder_values.ts';
import { scalarRead } from './table_scalars.ts';

/**
 * Returns the constant a leaf holds: a bound parameter as the literal of its
 * value, and opaque text with each SQL placeholder replaced by the value the
 * view binds. Returns `undefined` when a placeholder has no value.
 */
export type InlineParameters = (leaf: QueryBindableLeaf) => QueryExpressionNode | undefined;

/** Describes whether a name expands to a scalar body, remains unchanged, or cannot be expanded. */
export type DefinitionName =
  | {
      body: QueryExpressionNode;
      /** Whether the table projects the name as a column, which a path qualified by the table reads. */
      column?: true;
    }
  | { kept: Record<string, never> }
  | { refused: string };

/** The names of the current table scope that are not physical columns. */
export type DefinitionScope = ReadonlyMap<string, DefinitionName>;

/** The expanded expression or a reason expansion was refused. */
export type ExpandedDefinition = { expression: QueryExpressionNode } | { refused: string };

/**
 * An expansion and whether it depends on the values of bound parameters.
 * `inlined` is true when the expansion replaced a parameter or placeholder
 * by its value, or refused one that has no value.
 */
export interface InlinedDefinition {
  expanded: ExpandedDefinition;
  inlined: boolean;
}

/** Where an expression sits, which decides how its bare names resolve. */
export interface DefinitionPosition {
  /**
   * The select aliases, which take precedence over scalar names at the top
   * level. Each is replaced by the expression it names, expanded in turn. An
   * expression read in a template environment is expanded as it reads outside
   * that environment (`NodeRead.wrapped`).
   */
  aliases?: ReadonlyMap<string, QueryExpressionNode | NodeRead<QueryExpressionNode>>;
  /** Alias currently being expanded; references to its name resolve to the shadowed column. */
  alias?: string;
  /** Scalar whose body is being expanded. References to its name remain columns. */
  self?: string;
}

/** Options for {@link DefinitionExpander}. */
export interface DefinitionExpansionOptions {
  /**
   * Whether expansion keeps bound parameters and placeholders as they are,
   * refuses an expression that holds one, or replaces each by its value.
   */
  parameters: 'keep' | 'refuse' | { inline: InlineParameters };
  /**
   * The builders of the expansion of a macro; see `ViewSpec.build`. With the
   * cached builders of the table that holds the macro's operands, a repeated
   * expansion reads the nodes of the first.
   */
  build: QueryBuilder;
  /**
   * The name a query reads the table by. A path qualified by it reads a
   * column of the table: a scalar the table projects, or a physical column.
   */
  table?: string;
  /**
   * Whether expansion refuses an expression that holds a subquery, which is the
   * default, or keeps the subquery as written and expands the expressions
   * around it. A kept subquery is not checked: the caller decides whether the
   * names it reads resolve inside it.
   */
  subqueries?: 'refuse' | 'keep';
}

/** Recursively replaces scalar references and refuses cycles. */
export class DefinitionExpander {
  private readonly scope: DefinitionScope;

  private readonly dialect: QueryParser & QueryCatalogs;

  private readonly options: DefinitionExpansionOptions;

  private readonly scalars = new Map<string, InlinedDefinition>();

  /** The aliases of the expansion in progress, read at its top level only. */
  private aliases: DefinitionPosition['aliases'];

  /** The select aliases whose expressions are being expanded, outermost first. */
  private aliasPath: string[] = [];

  /** Whether the expansion in progress has inlined a bound value. */
  private inlined = false;

  constructor(
    scope: DefinitionScope,
    dialect: QueryParser & QueryCatalogs,
    options: DefinitionExpansionOptions,
  ) {
    this.scope = scope;
    this.dialect = dialect;
    this.options = options;
  }

  /**
   * Replaces resolvable scalar references in `node` with their bodies. Returns
   * unchanged expressions as they are and preserves native spelling when
   * rewritten operands change.
   */
  expand(node: QueryExpressionNode, position: DefinitionPosition = {}): ExpandedDefinition {
    return this.expandInlining(node, position).expanded;
  }

  /**
   * Expands `node` as {@link expand} does and reports whether the result
   * depends on bound values, including values inlined by an earlier expansion
   * of a scalar that this expansion reuses.
   */
  expandInlining(node: QueryExpressionNode, position: DefinitionPosition = {}): InlinedDefinition {
    this.aliases = position.aliases;
    this.aliasPath = position.alias === undefined ? [] : [position.alias];
    this.inlined = false;
    try {
      const expression = this.visit(node, position.self === undefined ? [] : [position.self]);
      return { expanded: { expression }, inlined: this.inlined };
    } catch (error) {
      if (error instanceof ExpansionRefusal) {
        return { expanded: { refused: error.message }, inlined: this.inlined };
      }
      throw error;
    }
  }

  /** Expands the scalar body for `name`; references to `name` remain column references. */
  private scalar(
    name: string,
    body: QueryExpressionNode,
    path: readonly string[],
  ): QueryExpressionNode {
    if (path.includes(name)) {
      throw new ExpansionRefusal(`scalar cycle: ${[...path, name].join(' → ')}`);
    }
    const known = this.scalars.get(name);
    if (known !== undefined) {
      this.inlined ||= known.inlined;
      if ('refused' in known.expanded) {
        throw new ExpansionRefusal(known.expanded.refused);
      }
      return known.expanded.expression;
    }
    const outer = this.inlined;
    this.inlined = false;
    let expanded: ExpandedDefinition;
    try {
      expanded = { expression: this.visit(body, [...path, name]) };
    } catch (error) {
      if (!(error instanceof ExpansionRefusal)) {
        throw error;
      }
      expanded = { refused: error.message };
    }
    const { inlined } = this;
    this.inlined = outer || inlined;
    // Cache only complete expansions or refusals independent of an outer scalar path.
    if ('expression' in expanded || path.length === 0) {
      this.scalars.set(name, { expanded, inlined });
    }
    if ('refused' in expanded) {
      throw new ExpansionRefusal(expanded.refused);
    }
    return expanded.expression;
  }

  /**
   * `node` with its definitions expanded. Each node is visited as read in
   * the invocations around it, so a window or a subquery inside an
   * invocation is refused as in the plain tree.
   */
  private visit(node: QueryExpressionNode, path: readonly string[]): QueryExpressionNode {
    // An expression rewrites to an expression.
    return rewrite(node, DefinitionExpander.#expansion, {
      expander: this,
      path,
    }) as QueryExpressionNode;
  }

  /**
   * The expansion of one expression: names, text, bound values, and macros
   * are replaced, and windows and subqueries refused. A subtree without a
   * node of these kinds is kept without being read. As in an expression
   * rewrite, a native node whose wrapped node changes is replaced by the
   * rewritten node, and the nodes inside a select, set operation, or
   * `VALUES` are not expanded.
   */
  static readonly #expansion: RewritePass<ExpansionScope> = {
    name: 'expandDefinitions',
    kinds:
      NodeKinds.identifier |
      NodeKinds.qualifiedIdentifier |
      NodeKinds.text |
      NodeKinds.param |
      NodeKinds.placeholder |
      NodeKinds.macro |
      NodeKinds.window |
      NodeKinds.subquery,
    enter: {
      identifier: (node, { state: { expander, path } }) => expander.identifier(node, path),
      syntax: (node, { state: { expander, path } }) =>
        // Text in an expression's place is expression text.
        expander.syntax(node as QuerySyntaxNode<'expression' | 'name'>, path),
      param: (node, { state }) => state.expander.bound(node),
      placeholder: (node, { state }) => state.expander.bound(node),
      // The lowered macro holds the macro's operands, so it reads in the macro's environment.
      macro: (node, context) => context.rewrite(context.state.expander.macro(node)),
      over: DefinitionExpander.#refuseWindow,
      window: DefinitionExpander.#refuseWindow,
      scalar_subquery: (node, { state }) => {
        state.expander.refuseSubquery();
        // The subquery is kept as written.
        return node;
      },
      in: (node, { state }) => {
        if ('subquery' in node.body.source) {
          state.expander.refuseSubquery();
        }
        // The operands of a kept subquery expression are expanded; the subquery is not one of them.
        return undefined;
      },
      native: (node, context) => {
        const inner = context.rewrite(node.body.node);
        return inner === node.body.node ? node : inner;
      },
      select: DefinitionExpander.#kept,
      set_operation: DefinitionExpander.#kept,
      values: DefinitionExpander.#kept,
      // A slot that no entered invocation declares has no value to expand.
      slot: DefinitionExpander.#kept,
    },
  };

  static #kept(node: QueryNode): QueryNode {
    return node;
  }

  static #refuseWindow(): never {
    throw new ExpansionRefusal('definition evaluates a window function');
  }

  /** Refuses a subquery unless the options keep subqueries. */
  private refuseSubquery(): void {
    if (this.options.subqueries !== 'keep') {
      throw new ExpansionRefusal('definition contains a subquery');
    }
  }

  /** A leaf that holds a bound value, under the parameter policy. */
  private bound(leaf: QueryBindableLeaf): QueryExpressionNode {
    const { parameters } = this.options;
    if (parameters === 'refuse') {
      throw new ExpansionRefusal('definition contains a bound parameter');
    }
    if (parameters === 'keep') {
      return leaf;
    }
    this.inlined = true;
    const inlined = parameters.inline(leaf);
    if (inlined === undefined) {
      throw new ExpansionRefusal('the definition reads a placeholder the view binds no value for');
    }
    return inlined;
  }

  private identifier(
    node: Extract<QueryExpressionNode, { kind: 'identifier' }>,
    path: readonly string[],
  ): QueryExpressionNode {
    const name = node.body;
    if (typeof name !== 'string') {
      return this.qualified(node, name, path);
    }
    const resolved = this.resolve(name, path);
    if (resolved === undefined || 'kept' in resolved) {
      return node;
    }
    if ('refused' in resolved) {
      throw new ExpansionRefusal(resolved.refused);
    }
    if ('alias' in resolved) {
      this.aliasPath.push(name);
      try {
        const { alias } = resolved;
        return this.visit(alias instanceof NodeRead ? alias.wrapped() : alias, path);
      } finally {
        this.aliasPath.pop();
      }
    }
    return this.scalar(name, resolved.body, path);
  }

  /**
   * A qualified path. At the top level, a path qualified by the table reads
   * the table's column of that name. Any other path names a column as written.
   */
  private qualified(
    node: Extract<QueryExpressionNode, { kind: 'identifier' }>,
    parts: readonly string[],
    path: readonly string[],
  ): QueryExpressionNode {
    if (path.length > 0 || parts.length < 2 || parts[0] !== this.options.table) {
      return node;
    }
    if (parts.length > 2) {
      return q.uncached.ident(parts.slice(1));
    }
    const name = parts[1]!;
    const resolved = this.scope.get(name);
    if (resolved !== undefined && 'body' in resolved && resolved.column === true) {
      return this.scalar(name, resolved.body, path);
    }
    return q.uncached.ident(name);
  }

  private macro(node: Extract<QueryNode, { kind: 'macro' }>): QueryExpressionNode {
    try {
      return node.lower({ catalogs: this.dialect }, this.options.build);
    } catch (error) {
      throw new ExpansionRefusal(
        `definition contains a macro that does not expand: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private syntax(
    node: QuerySyntaxNode<'expression' | 'name'>,
    path: readonly string[],
  ): QueryExpressionNode {
    // The scope and the expression come from a compiled view spec, whose text
    // the dialect has already tried to parse: a leaf is text it cannot read.
    const { parameters } = node.body;
    const sql = node.text;
    const placeholders = this.dialect.syntaxPlaceholders(node.body.syntax);
    const binds =
      (parameters !== undefined && Object.keys(parameters).length > 0) || placeholders.length > 0;
    if (binds && this.options.parameters === 'refuse') {
      throw new ExpansionRefusal('definition contains a bound parameter');
    }
    const facts = this.dialect.textFacts(new QuerySyntaxNode({ syntax: node.body.syntax }));
    if (facts === undefined) {
      throw new ExpansionRefusal(`cannot inspect SQL text: ${sql}`);
    }
    // Preserve opaque SQL only when it contains no scalar references.
    const bound = new Set(placeholders.map(({ name }) => name));
    for (const name of facts.names) {
      const resolved = this.resolve(name, path);
      if (bound.has(name) || resolved === undefined || 'kept' in resolved) {
        continue;
      }
      throw new ExpansionRefusal(`cannot expand scalar ${name} inside opaque SQL: ${sql}`);
    }
    return binds ? this.bound(node) : node;
  }

  /**
   * Resolves the bare `name` at `path`, or returns `undefined` for a physical
   * column. At the top level a select alias is read first, and inside a
   * scalar's body its own name reads the column it shadows ({@link scalarRead}).
   */
  private resolve(
    name: string,
    path: readonly string[],
  ): DefinitionName | { alias: QueryExpressionNode | NodeRead<QueryExpressionNode> } | undefined {
    const alias = path.length === 0 ? this.aliases?.get(name) : undefined;
    if (alias !== undefined && this.aliasPath.at(-1) !== name) {
      if (this.aliasPath.includes(name)) {
        return { refused: `select alias cycle: ${[...this.aliasPath, name].join(' → ')}` };
      }
      return { alias };
    }
    return scalarRead(this.scope, path.at(-1), name);
  }
}

class ExpansionRefusal extends ControlFlowError {}

/** The expander and the scalar names whose bodies are being expanded, outermost first. */
interface ExpansionScope {
  readonly expander: DefinitionExpander;
  readonly path: readonly string[];
}
