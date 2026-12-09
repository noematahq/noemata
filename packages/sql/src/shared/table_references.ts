import type { AnalysisContext } from './analysis_context.ts';
import { nodeAccounting } from './node_accounting.ts';
import { NodeContext } from './node_context.ts';
import { QueryInvocationNode } from './query_invocation_node.ts';
import { QueryListNode } from './query_list_node.ts';
import {
  isQueryNode,
  type QueryExpressionNode,
  type QueryNode,
  type QuerySyntaxNode,
  type QueryRelationNode,
} from './query_node.ts';
import { isQueryLeaf, someSelectChild } from './query_node_children.ts';
import { QueryNodeBase } from './query_node_base.ts';
import { QuerySlotNode } from './query_slot_node.ts';
import { tableFunctionParts } from './table_function_table.ts';

const NONE: ReadonlySet<never> = new Set();

/**
 * The names that the CTEs of the WITH entries `entries`, read in `context`,
 * bind. The entries, or one of them, may be a slot or a list; a slot binds
 * the names of the CTEs its value holds, read outside the invocation that
 * declares it. An unbound slot and a level context bind none.
 */
export function cteNamesOf(entries: unknown, context: NodeContext): ReadonlySet<string> {
  const names = new Set<string>();
  const read = (value: unknown, valueContext: NodeContext): void => {
    if (Array.isArray(value)) {
      for (const item of value) {
        read(item, valueContext);
      }
      return;
    }
    if (!isQueryNode(value)) {
      return;
    }
    if (QuerySlotNode.is(value)) {
      const resolved = valueContext.resolve(value);
      if (resolved !== undefined) {
        read(resolved.value, resolved.environment);
      }
      return;
    }
    const elements = QueryListNode.elementsOf(value);
    if (elements !== undefined) {
      read(elements, valueContext);
    } else if (value.kind === 'cte') {
      names.add(value.body.name.body);
    }
  };
  read(entries, context);
  return names;
}

/**
 * Returns the tables `node` reads, excluding CTE names in scope. A CTE is in
 * scope throughout the select that declares it, including its own body. An
 * invocation reads its prepared body, and a slot reads the value from its
 * declaring invocation. An undeclared slot reads no table. Text in statement
 * position is parsed as SQL; text in other positions uses the dialect's text
 * facts.
 */
export function referencedTables(node: QueryNode, context: AnalysisContext): ReadonlySet<string> {
  nodeAccounting?.engine?.recordTablesWalk();
  const walk = new TableWalk(context);
  walk.statement(node, NodeContext.empty);
  return walk.tables;
}

/** What a walk of a node's children passes from the node to each child. */
interface ChildWalk {
  readonly walk: TableWalk;
  /** The context the node, and so each of its children, is read in. */
  readonly context: NodeContext;
}

/**
 * Collects table names in one subtree, excluding names bound by CTEs in scope.
 * An invocation reads its prepared body in the invocation context. A slot
 * reads its value in the context of its declaring invocation.
 */
class TableWalk {
  readonly #analysis: AnalysisContext;
  #tables: Set<string> | undefined;
  /** CTE names in scope, with the innermost select last. */
  readonly #scopes: ReadonlySet<string>[] = [];

  constructor(analysis: AnalysisContext) {
    this.#analysis = analysis;
  }

  /** Table names not bound by a CTE in scope. */
  get tables(): ReadonlySet<string> {
    return this.#tables ?? NONE;
  }

  /**
   * Walks `node`, read in `context`, in statement position: a text leaf the
   * dialect has not parsed reads its relation names, and a select reads its
   * `FROM` as a relation.
   */
  statement(node: QueryNode, context: NodeContext): void {
    if (QuerySlotNode.is(node)) {
      this.#slot(node, context, TableWalk.#child);
      return;
    }
    if (QueryInvocationNode.is(node)) {
      this.#invocation(node, context);
      return;
    }
    if (node.kind === 'syntax') {
      // A text leaf in statement position parses in place on its first read.
      const parse = QueryNodeBase.readsAsOf(node, this.#analysis.parser);
      if (parse === node) {
        this.#relationText(node);
      } else {
        this.statement(parse, context);
      }
      return;
    }
    const children: ChildWalk = { walk: this, context };
    if (node.kind === 'select') {
      const names =
        node.body.with === undefined ? NONE : cteNamesOf(node.body.with.entries, context);
      if (names.size > 0) {
        this.#scopes.push(names);
      }
      try {
        if (node.body.from !== undefined) {
          this.#relation(node.body.from, context);
        }
        someSelectChild(node.body, false, TableWalk.#visitChild, children);
      } finally {
        if (names.size > 0) {
          this.#scopes.pop();
        }
      }
    } else {
      node.someChild(TableWalk.#visitChild, children);
    }
  }

  /**
   * Walks the prepared body of `invocation`, read in `context`, inside it. A
   * body that is one of the template's slots reads its value in statement
   * position, outside the invocation.
   */
  #invocation(invocation: QueryInvocationNode, context: NodeContext): void {
    const { template, prepared, arguments: values } = invocation;
    if (QuerySlotNode.is(prepared) && template.declares(prepared)) {
      const value = values[prepared.body.index];
      if (isQueryNode(value)) {
        this.statement(value, context);
      }
      return;
    }
    this.statement(prepared, context.enter(invocation));
  }

  /**
   * Reads the value of `slot`, read in `context`, with `read`, each element
   * of a list value one by one, in the context outside the invocation that
   * declares the slot. An unbound slot and a level context read nothing.
   */
  #slot(
    slot: QuerySlotNode,
    context: NodeContext,
    read: (node: QueryNode, walk: TableWalk, context: NodeContext) => void,
  ): void {
    const resolved = context.resolve(slot);
    if (resolved === undefined) {
      return;
    }
    const { value, environment } = resolved;
    const elements = QueryListNode.elementsOf(value);
    if (elements !== undefined) {
      for (const element of elements) {
        read(element, this, environment);
      }
    } else if (isQueryNode(value)) {
      read(value, this, environment);
    }
  }

  /** Walks `child`, for `someChild`. */
  static #visitChild(child: QueryNode, children: ChildWalk): boolean {
    TableWalk.#child(child, children.walk, children.context);
    return false;
  }

  /** Walks a child in a position other than a relation; a text child reads its table names. */
  static #child(node: QueryNode, walk: TableWalk, context: NodeContext): void {
    if (QuerySlotNode.is(node)) {
      walk.#slot(node, context, TableWalk.#child);
      return;
    }
    if (node.kind === 'syntax') {
      for (const name of walk.#analysis.parser.textFacts(node)?.tables ?? []) {
        walk.#table(name);
      }
      return;
    }
    // A leaf reads no table.
    if (isQueryLeaf(node)) {
      return;
    }
    walk.statement(node, context);
  }

  static #relationOf(node: QueryNode, walk: TableWalk, context: NodeContext): void {
    walk.#relation(node, context);
  }

  #relation(relation: QueryRelationNode | QueryNode, context: NodeContext): void {
    if (QuerySlotNode.is(relation)) {
      this.#slot(relation, context, TableWalk.#relationOf);
      return;
    }
    if (relation.kind === 'identifier') {
      this.#table(leafName(relation.body));
      return;
    }
    if (relation.kind === 'aliased_relation') {
      this.#relation(relation.body.relation, context);
      return;
    }
    if (relation.kind === 'table_function') {
      this.#tableFunction(relation.body.name, relation.body.arguments, context);
      return;
    }
    if (relation.kind === 'join') {
      const { body: join } = relation;
      const sides =
        'inner' in join
          ? join.inner
          : 'left' in join
            ? join.left
            : 'right' in join
              ? join.right
              : 'full' in join
                ? join.full
                : join.cross;
      this.#relation(sides.left, context);
      this.#relation(sides.right, context);
      return;
    }
    if (relation.kind === 'syntax') {
      this.#relationText(relation);
      return;
    }
    this.statement(relation, context);
  }

  /** Adds the table a table function call reads and walks its value arguments. */
  #tableFunction(name: string, args: readonly QueryExpressionNode[], context: NodeContext): void {
    const { path, values } = tableFunctionParts(name, args, this.#analysis.catalogs);
    if (path !== undefined) {
      this.#table(leafName(path));
    }
    for (const value of values) {
      TableWalk.#child(value, this, context);
    }
  }

  #relationText(fragment: QuerySyntaxNode): void {
    const facts = this.#analysis.parser.textFacts(fragment);
    if (facts === undefined) {
      return;
    }
    for (const name of facts.tables ?? facts.names) {
      // Token facts list punctuation too; a name a binding could carry has a
      // letter, digit or underscore in it.
      if (/[\p{L}\p{N}_]/u.test(name)) {
        this.#table(name);
      }
    }
  }

  #table(name: string): void {
    if (!this.#scopes.some((names) => names.has(name))) {
      (this.#tables ??= new Set()).add(name);
    }
  }
}

function leafName(path: string | string[]): string {
  return Array.isArray(path) ? path[path.length - 1]! : path;
}
