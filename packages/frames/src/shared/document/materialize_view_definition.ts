import { escapePointerSegment } from '@noemata/cwd/json';
import type { Format } from '@noemata/format/format.ts';
import type { FrameParam } from '@noemata/frames-schema/document/frame_definition.ts';
import type {
  ViewScalarDefinition,
  ViewTimeseriesExtend,
} from '@noemata/frames-schema/view/view_definition.ts';
import type { ViewTableFrom } from '@noemata/frames-schema/view/view_from.ts';
import type { CachedQuery, QueryExpressionNode } from '@noemata/sql/query_node.ts';
import type { QueryWhereExpression } from '@noemata/sql/structured_query.ts';
import { isViewMeasure, measurePresentation } from '@noemata/frames-schema/view/measure/measure.ts';
import { measureNode } from '@noemata/frames-schema/view/measure/measure_node.ts';
import { entryNodes, type EntryNodeBuilder, type MergeBase } from './entry_nodes.ts';
import {
  ParameterizedViewDefinitionNode,
  ViewDefinitionNode,
  type ViewDefinitionBody,
} from './view_definition_node.ts';
import {
  ViewImportDefinitionNode,
  ViewParameterizedTableDefinitionNode,
  ViewTableDefinitionNode,
  ViewTimeseriesDefinitionNode,
  type ViewImportDefinitionBody,
  type ViewImportTableDefinition,
  type ViewLocalRelationDefinitionNode,
  type ViewTableDefinitionBody,
} from './view_relation_definition_node.ts';
import { ViewScalarsDefinitionNode } from './view_scalars_definition_node.ts';

/** The view of the base document of a merge, which {@link materializeViewDefinition} takes. */
interface ViewDefinitionBase {
  /** The authored `view` of the base document. */
  readonly view: unknown;
  /** The node the base document built for {@link view}. */
  readonly node: ViewDefinitionNode;
}

/**
 * The node of `base` when a merge takes the field `key` of `body` unchanged
 * from the base, and `undefined` otherwise. The caller reads the field's node
 * from the result and builds the node when the result has none.
 */
function unchanged<N>(
  body: Record<string, unknown>,
  key: string,
  base: MergeBase<N> | undefined,
): N | undefined {
  return base !== undefined && body[key] === base.value[key] ? base.node : undefined;
}

/** The base whose value is `value` and whose node is `node`, or `undefined` when either is absent. */
function baseOf<N>(value: unknown, node: N | undefined): MergeBase<N> | undefined {
  return node !== undefined && isRecord(value) ? { value, node } : undefined;
}

/** The base at the field `key` of `base`, whose node is `node`, or `undefined` when either is absent. */
function baseAt<N>(
  base: MergeBase<unknown> | undefined,
  key: string,
  node: N | undefined,
): MergeBase<N> | undefined {
  return baseOf(base?.value[key], node);
}

/**
 * The authored node of SQL text at `pointer`, over the expression leaf that
 * the table of `cached` interns for the text.
 */
function authoredText(cached: CachedQuery, text: string, pointer: string): QueryExpressionNode {
  return cached.layer.uncached.authored(cached.syntax.expression(text), pointer);
}

/** The node of an authored predicate at `pointer`, or `undefined` for a value of another form. */
function predicateNode(
  cached: CachedQuery,
  value: unknown,
  pointer: string,
): QueryExpressionNode | undefined {
  if (typeof value === 'string') {
    return authoredText(cached, value, pointer);
  }
  if (isRecord(value) && typeof value.sql === 'string') {
    return cached.layer.uncached.authored(
      cached.syntax.expression({
        sql: value.sql,
        ...(isRecord(value.parameters) && { parameters: value.parameters }),
      }),
      pointer,
    );
  }
  return undefined;
}

/**
 * The node of an authored predicate at `pointer`: SQL text as its interned
 * expression leaf, a `{ sql, parameters }` fragment as an expression leaf
 * with its bindings, each in an authored node that records `pointer`. Any other value
 * is returned as it is, for schema diagnostics. The table of `cached` interns
 * the leaf.
 */
export function materializePredicate(
  cached: CachedQuery,
  value: QueryWhereExpression,
  pointer: string,
): QueryExpressionNode;
export function materializePredicate(cached: CachedQuery, value: unknown, pointer: string): unknown;
export function materializePredicate(
  cached: CachedQuery,
  value: unknown,
  pointer: string,
): unknown {
  return predicateNode(cached, value, pointer) ?? value;
}

/** The node of a `literal` or `identifier` constant, or `undefined` for any other value. */
function constantNode(cached: CachedQuery, value: unknown): QueryExpressionNode | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const { uncached } = cached.layer;
  if (typeof value.identifier === 'string') {
    return uncached.ident(value.identifier);
  }
  if (typeof value.literal === 'string') {
    return uncached.string(value.literal);
  }
  if (typeof value.literal === 'number') {
    return uncached.number(value.literal);
  }
  return undefined;
}

/**
 * The definition of one `with` or `params` entry, or `undefined` when the
 * entry is malformed. A parameter value takes the constant forms a scalar does.
 */
function scalarDefinition(
  cached: CachedQuery,
  name: string,
  value: unknown,
  pointer: string,
): ViewScalarDefinition | undefined {
  if (typeof value === 'string') {
    return { expression: authoredText(cached, value, pointer), title: name };
  }
  if (!isRecord(value)) {
    return undefined;
  }
  if ('value' in value) {
    const { expression, title, format } = isRecord(value.value) ? value.value : {};
    if (typeof expression !== 'string') {
      return undefined;
    }
    return {
      expression: authoredText(cached, expression, `${pointer}/value/expression`),
      title: typeof title === 'string' ? title : name,
      ...(format !== undefined ? { format: format as Format } : {}),
    };
  }
  if (isViewMeasure(value)) {
    // A kind key with a body that is not an object, such as `{ counter: null }`.
    if (Object.keys(value).length !== 1 || !isRecord(Object.values(value)[0])) {
      return undefined;
    }
    const { title, format } = measurePresentation(value);
    const measure = measureNode(cached, value, pointer);
    return {
      measure,
      title: title ?? name,
      ...(format !== undefined ? { format } : {}),
    };
  }
  if (Array.isArray(value.array)) {
    const items = value.array.map((item) => constantNode(cached, item));
    if (!items.every((node) => node !== undefined)) {
      return undefined;
    }
    const { uncached } = cached.layer;
    return { expression: uncached.authored(uncached.list(items), pointer), title: name };
  }
  const node = constantNode(cached, value);
  return node === undefined
    ? undefined
    : { expression: cached.layer.uncached.authored(node, pointer), title: name };
}

/**
 * Builds the definition nodes of one document's `view`. A stated value that
 * matches no authored form has no node, and the builder records its pointer.
 * A field's pointer is built only when the field is stated. For a merge, each
 * method takes the base's value and node at its position and keeps the node
 * where the merged value is the base's.
 */
class ViewDefinitionMaterializer {
  /** The JSON pointers of the stated values that have no node. */
  readonly malformed: string[] = [];
  /** The builders of the document; see `DocumentDefinitionNode.cached`. */
  readonly #cached: CachedQuery;

  constructor(cached: CachedQuery) {
    this.#cached = cached;
  }

  /** Records the value at `pointer` as one that has no node. */
  #malformed(pointer: string): undefined {
    this.malformed.push(pointer);
    return undefined;
  }

  /** The authored node of the SQL text `value` at `<parent>/<key>`. */
  #expression(
    value: unknown,
    parent: string,
    key: string | number,
  ): QueryExpressionNode | undefined {
    if (value === undefined) {
      return undefined;
    }
    const pointer = `${parent}/${key}`;
    return typeof value === 'string'
      ? authoredText(this.#cached, value, pointer)
      : this.#malformed(pointer);
  }

  /** The authored node of each SQL text of the list `value` at `<parent>/<key>`. */
  #expressions(value: unknown, parent: string, key: string): QueryExpressionNode[] | undefined {
    if (value === undefined) {
      return undefined;
    }
    const pointer = `${parent}/${key}`;
    return Array.isArray(value)
      ? value.flatMap((item, index) => this.#expression(item, pointer, index) ?? [])
      : this.#malformed(pointer);
  }

  /** The node of the predicate `value` at `<parent>/where`. */
  #where(value: unknown, parent: string): QueryExpressionNode | undefined {
    if (value === undefined) {
      return undefined;
    }
    const pointer = `${parent}/where`;
    return predicateNode(this.#cached, value, pointer) ?? this.#malformed(pointer);
  }

  /**
   * The node of the `with` or `params` map `value` at `<parent>/<key>`: a
   * definition for each well-formed entry and the name of each malformed
   * one, which an overlay entry of that name can replace.
   */
  #scalars(
    value: unknown,
    parent: string,
    key: 'with' | 'params',
    base: MergeBase<ViewScalarsDefinitionNode> | undefined,
  ): ViewScalarsDefinitionNode | undefined {
    if (value === undefined) {
      return undefined;
    }
    const pointer = `${parent}/${key}`;
    if (!isRecord(value)) {
      return this.#malformed(pointer);
    }
    const definitions = new Map<string, ViewScalarDefinition>();
    const malformed: string[] = [];
    for (const [name, entry] of Object.entries(value)) {
      // An unchanged entry that is malformed in the base has no definition there and is checked again.
      const definition =
        unchanged(value, name, base)?.definitions.get(name) ??
        scalarDefinition(this.#cached, name, entry, `${pointer}/${escapePointerSegment(name)}`);
      if (definition === undefined) {
        malformed.push(name);
      } else {
        definitions.set(name, definition);
      }
    }
    return new ViewScalarsDefinitionNode({ definitions, malformed });
  }

  /** The authored `from` of a table body at `parent`: a name or an object, which `resolveViewNode` resolves. */
  #from(value: unknown, parent: string): string | Record<string, unknown> | undefined {
    return value === undefined || typeof value === 'string' || isRecord(value)
      ? value
      : this.#malformed(`${parent}/from`);
  }

  /** The fields a `table` or `timeseries` body at `pointer` states, apart from `from` and `with`. */
  #tableFields(
    body: Record<string, unknown>,
    pointer: string,
    base: MergeBase<Omit<ViewTableDefinitionBody, 'from' | 'scalars'>> | undefined,
  ): Omit<ViewTableDefinitionBody, 'from' | 'scalars'> {
    return {
      where: unchanged(body, 'where', base)?.where ?? this.#where(body.where, pointer),
      params:
        unchanged(body, 'params', base)?.params ??
        this.#scalars(body.params, pointer, 'params', baseAt(base, 'params', base?.node.params)),
      timestamp:
        unchanged(body, 'timestamp', base)?.timestamp ??
        this.#expression(body.timestamp, pointer, 'timestamp'),
      disableAutoScope:
        typeof body.disable_auto_scope === 'boolean' ? body.disable_auto_scope : undefined,
    };
  }

  /** The node of the `table` or `timeseries` body an entry at `pointer` holds, when it holds one. */
  #tableBody(
    entry: Record<string, unknown>,
    pointer: string,
    base: MergeBase<ViewTableDefinitionNode | ViewTimeseriesDefinitionNode> | undefined,
  ): ViewTableDefinitionNode | ViewTimeseriesDefinitionNode | undefined {
    const { table, timeseries } = entry;
    if (isRecord(table)) {
      // A base body of the other kind shares nothing with this one.
      const node = base?.node instanceof ViewTableDefinitionNode ? base.node : undefined;
      if (node !== undefined && table === base?.value.table) {
        return node;
      }
      const at = `${pointer}/table`;
      const body = baseAt(base, 'table', node?.body);
      return new ViewTableDefinitionNode({
        from: this.#from(table.from, at) as ViewTableFrom | undefined,
        scalars:
          unchanged(table, 'with', body)?.scalars ??
          this.#scalars(table.with, at, 'with', baseAt(body, 'with', body?.node.scalars)),
        ...this.#tableFields(table, at, body),
      });
    }
    if (isRecord(timeseries)) {
      const node = base?.node instanceof ViewTimeseriesDefinitionNode ? base.node : undefined;
      if (node !== undefined && timeseries === base?.value.timeseries) {
        return node;
      }
      const at = `${pointer}/timeseries`;
      const body = baseAt(base, 'timeseries', node?.body);
      return new ViewTimeseriesDefinitionNode({
        from: this.#from(timeseries.from, at) as ViewTableFrom | ViewTimeseriesExtend | undefined,
        scalars:
          unchanged(timeseries, 'with', body)?.scalars ??
          this.#scalars(timeseries.with, at, 'with', baseAt(body, 'with', body?.node.scalars)),
        ...this.#tableFields(timeseries, at, body),
        identity:
          unchanged(timeseries, 'identity', body)?.identity ??
          this.#expressions(timeseries.identity, at, 'identity'),
        accumulationStart:
          unchanged(timeseries, 'accumulation_start', body)?.accumulationStart ??
          this.#expression(timeseries.accumulation_start, at, 'accumulation_start'),
        descriptive:
          unchanged(timeseries, 'descriptive', body)?.descriptive ??
          this.#expressions(timeseries.descriptive, at, 'descriptive'),
      });
    }
    return undefined;
  }

  /** The node of the `tables` entry at `pointer`, or `undefined` when the entry has no table body. */
  #table(
    entry: unknown,
    pointer: string,
    base: MergeBase<ViewLocalRelationDefinitionNode> | undefined,
  ): ViewLocalRelationDefinitionNode | undefined {
    if (!isRecord(entry)) {
      return undefined;
    }
    const parameterized = entry.parameterized_table;
    const baseParameterized =
      base?.node instanceof ViewParameterizedTableDefinitionNode ? base.node : undefined;
    if (!isRecord(parameterized)) {
      return this.#tableBody(
        entry,
        pointer,
        base === undefined || base.node instanceof ViewParameterizedTableDefinitionNode
          ? undefined
          : { value: base.value, node: base.node },
      );
    }
    const at = `${pointer}/parameterized_table`;
    const table = this.#tableBody(
      parameterized,
      at,
      baseAt(base, 'parameterized_table', baseParameterized?.body.table),
    );
    if (table === undefined) {
      return undefined;
    }
    const { parameters } = parameterized;
    return new ViewParameterizedTableDefinitionNode({
      parameters:
        parameters === undefined || Array.isArray(parameters)
          ? (parameters as string[] | undefined)
          : this.#malformed(`${at}/parameters`),
      table,
    });
  }

  /** The tables of an import at `parent`: the listed names, or the entries of the map. */
  #importTables(value: unknown, parent: string): ViewImportDefinitionBody['tables'] {
    if (value === undefined) {
      return undefined;
    }
    if (Array.isArray(value)) {
      return { list: value as string[] };
    }
    const pointer = `${parent}/tables`;
    if (!isRecord(value)) {
      return this.#malformed(pointer);
    }
    const map = new Map<string, ViewImportTableDefinition>();
    for (const [name, entry] of Object.entries(value)) {
      const at = `${pointer}/${escapePointerSegment(name)}`;
      if (!isRecord(entry)) {
        this.#malformed(at);
        continue;
      }
      const { from } = entry;
      map.set(name, {
        from: from === undefined || typeof from === 'string' ? from : this.#malformed(`${at}/from`),
        params: this.#scalars(entry.params, at, 'params', undefined),
        disableAutoScope: entry.disable_auto_scope === true,
      });
    }
    return { map };
  }

  /** The node of the `imports` entry at `pointer`, or `undefined` when the entry is not an object. */
  #import(
    entry: unknown,
    pointer: string,
    base: MergeBase<ViewImportDefinitionNode> | undefined,
  ): ViewImportDefinitionNode | undefined {
    if (!isRecord(entry)) {
      return undefined;
    }
    const body: MergeBase<ViewImportDefinitionBody> | undefined =
      base === undefined ? undefined : { value: base.value, node: base.node.body };
    return new ViewImportDefinitionNode({
      tables: unchanged(entry, 'tables', body)?.tables ?? this.#importTables(entry.tables, pointer),
      where: unchanged(entry, 'where', body)?.where ?? this.#where(entry.where, pointer),
      scalars:
        unchanged(entry, 'with', body)?.scalars ??
        this.#scalars(entry.with, pointer, 'with', baseAt(body, 'with', body?.node.scalars)),
    });
  }

  /**
   * The node of each entry of the map `value` at `pointer`, by name. A merge
   * keeps the base's node of each unchanged entry (`entryNodes`). A value that
   * is no object is malformed and has no entry.
   */
  #entries<N>(
    value: unknown,
    pointer: string,
    build: EntryNodeBuilder<N>,
    base: MergeBase<ReadonlyMap<string, N>> | undefined,
  ): Map<string, N> {
    if (isRecord(value)) {
      return entryNodes(value, pointer, build, base);
    }
    if (value !== undefined) {
      this.#malformed(pointer);
    }
    return new Map<string, N>();
  }

  /**
   * The entries of `view`, which is the document's `/view`. A section that a
   * merge leaves unchanged is the base's map.
   */
  view(view: unknown, base: MergeBase<ViewDefinitionNode> | undefined): ViewDefinitionBody {
    if (!isRecord(view)) {
      this.#malformed('/view');
    }
    const body = isRecord(view) ? view : {};
    return {
      tables:
        unchanged(body, 'tables', base)?.tables ??
        this.#entries(
          body.tables,
          '/view/tables',
          (_name, at, entry, inherited, baseEntry) =>
            this.#table(entry, at, baseOf(baseEntry, inherited)) ?? this.#malformed(at),
          baseAt(base, 'tables', base?.node.tables),
        ),
      imports:
        unchanged(body, 'imports', base)?.imports ??
        this.#entries(
          body.imports,
          '/view/imports',
          (_name, at, entry, inherited, baseEntry) =>
            this.#import(entry, at, baseOf(baseEntry, inherited)) ?? this.#malformed(at),
          baseAt(base, 'imports', base?.node.imports),
        ),
      malformed: this.malformed,
    };
  }
}

/**
 * Builds the definition tree of a document's `view` when the document parses
 * or merges: a node for each `tables` and `imports` entry, with each
 * predicate, scalar, and series field as an authored node that records its
 * pointer over the interned node of its text or the node of its constant. A
 * stated value that matches no authored form has no node, and the definition
 * records its pointer as malformed. A frame that declares `params` gets a
 * {@link ParameterizedViewDefinitionNode}.
 *
 * `base` is the view of the base document of a merge, or `null` for a
 * document that is built from its own text. `view` is then the merged value,
 * and `params` are the params of the merged document. The result holds the
 * base's node of each entry, `with` definition, and field whose merged value
 * is the base's value. It is the base's node when no entry changes and the
 * params are the base's. A base that holds a malformed value shares no node,
 * and the merged value alone then decides what is malformed.
 *
 * The table of `cached` interns the leaf of each text; see
 * `DocumentDefinitionNode.cached`.
 */
export function materializeViewDefinition(
  cached: CachedQuery,
  view: unknown,
  params: readonly FrameParam[],
  base: ViewDefinitionBase | null,
): ViewDefinitionNode {
  const inherited =
    base !== null && base.node.malformed.length === 0 && isRecord(base.view)
      ? { value: base.view, node: base.node }
      : undefined;
  const body = new ViewDefinitionMaterializer(cached).view(view, inherited);
  if (
    inherited !== undefined &&
    body.tables === inherited.node.tables &&
    body.imports === inherited.node.imports &&
    body.malformed.length === 0 &&
    sameParams(inherited.node.params, params)
  ) {
    return inherited.node;
  }
  return params.length === 0
    ? new ViewDefinitionNode(body)
    : new ParameterizedViewDefinitionNode(body, params);
}

/** Whether `a` and `b` declare the same params with the same columns in the same order. */
function sameParams(a: readonly FrameParam[], b: readonly FrameParam[]): boolean {
  return (
    a.length === b.length &&
    a.every((param, index) => param.name === b[index]!.name && param.column === b[index]!.column)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
