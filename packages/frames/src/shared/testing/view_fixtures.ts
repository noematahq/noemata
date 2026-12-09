import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import type { DeploymentSettings } from '@noemata/cwd/deployment/settings';
import type { QueryFragment } from '@noemata/sql/query_fragment.ts';
import { q } from '@noemata/sql/query_node.ts';
import type {
  ViewLevelQuery,
  ViewLevelSelect,
  ViewTaggedQuery,
} from '@noemata/frames-schema/view/view_from.ts';
import type { ViewMeasureNode } from '@noemata/frames-schema/view/measure/measure_node.ts';
import type { Format } from '@noemata/format/format.ts';
import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import type { QueryExpressionNode } from '@noemata/sql/query_node.ts';
import {
  holdsMeasure,
  ViewExpressionScalarNode,
  ViewMeasureScalarNode,
  ViewScalarNodeBase,
  type ViewScalarNode,
} from '../view/model/view_scalar_node.ts';
import { frameDocumentKind } from '../document/frame_document_kind.ts';
import {
  ParameterizedViewRelationNode,
  ParameterizedViewNode,
  type ViewBinding,
} from '../view/model/parameterized_view_node.ts';
import { UNSCOPED, type ViewScope } from '../view/model/view_scope.ts';
import { provenAncestors } from '../view/model/lineage.ts';
import {
  createViewRelation,
  NO_RELATION_RESOURCES,
  type ViewRelationEntry,
  type ViewRelationNode,
  type ViewRelationTimeseries,
} from '../view/model/view_relation_node.ts';
import type { ViewDialect } from '../view/measure/view_dialect.ts';
import { ViewNode } from '../view/model/view_node.ts';
import { documentFromDefinition } from '../testing/document_from_definition.ts';
import { TEST_NODE_HOST } from './test_node_host.ts';
import { TEST_VIEW_DIALECT } from './test_view_dialect.ts';

/**
 * Fixture builders for a view whose measures are lowered — the shape the spec
 * builder and the compiler read. The runtime view is built from typed Maps;
 * these let a test express the domain shape directly.
 * @module
 */

/** The frame document that authors every {@link viewTableOf} table. */
const FIXTURE_DOCUMENT = documentFromDefinition(
  frameDocumentKind,
  { view: { tables: {} } },
  { path: '@frames/fixture.frame.json' },
);

/** The lowering of a fixture's expression scalars, which holds no measure. */

/** An expression scalar a test states as a literal, with its SQL as text or a node. */
export interface ExpressionScalarFixture {
  title: string;
  format?: Format;
  expression: string | QueryExpressionNode;
  derived?: true;
  internal?: true;
  wholePartitions?: { expression: QueryExpressionNode; partition: string };
  determines?: readonly QueryExpressionNode[];
}

/** A measure scalar a test states as a literal. */
export interface MeasureScalarFixture {
  title: string;
  format?: Format;
  measure: ViewMeasureNode;
}

/** A view scalar a test states as a literal, or a scalar node as built. */
export type ScalarFixture = ExpressionScalarFixture | MeasureScalarFixture | ViewScalarNode;

/** The scalar node type the fixtures build from fixtures of type `F`. */
export type ScalarNodeOf<F extends ScalarFixture> = [F] extends [
  ExpressionScalarFixture | ViewExpressionScalarNode,
]
  ? ViewExpressionScalarNode
  : ViewScalarNode;

/** The scalar node of `fixture` in `dialect`; a node is returned as is. */
export function scalarNodeOf<F extends ScalarFixture>(
  fixture: F,
  dialect: QueryDialect = testDialect,
): ScalarNodeOf<F> {
  const node =
    fixture instanceof ViewScalarNodeBase
      ? fixture
      : 'measure' in fixture
        ? new ViewMeasureScalarNode(fixture, dialect)
        : new ViewExpressionScalarNode(
            {
              ...fixture,
              expression:
                typeof fixture.expression === 'string'
                  ? testInterning.cached.syntax.expression(fixture.expression)
                  : fixture.expression,
            },
            dialect,
          );
  return node as ScalarNodeOf<F>;
}

/** The scalar nodes of `fixtures` in `dialect`, by name. */
export function scalarNodesOf<F extends ScalarFixture>(
  fixtures: ReadonlyMap<string, F> | Record<string, F>,
  dialect: QueryDialect = testDialect,
): Map<string, ScalarNodeOf<F>> {
  const entries = fixtures instanceof Map ? fixtures : Object.entries(fixtures);
  const nodes = new Map<string, ScalarNodeOf<F>>();
  for (const [name, fixture] of entries) {
    nodes.set(name, scalarNodeOf(fixture, dialect));
  }
  return nodes;
}

/**
 * A view table a test states as a literal: the fields of a declaration and
 * its scalars, which {@link viewTableOf} and {@link parameterizedRelationOf} build
 * the runtime objects from.
 */
export interface TableFixture<TScalar extends ScalarFixture = ScalarFixture> {
  table: string;
  /** The column types of the `table` entry that declares {@link table}, by column name. */
  declaredColumns?: Readonly<Record<string, string>>;
  relation?: ViewTaggedQuery;
  where?: QueryExpressionNode;
  timestamp?: QueryExpressionNode;
  timeseries?: ViewRelationTimeseries;
  scalars: ReadonlyMap<string, TScalar>;
  disableAutoScope?: boolean;
}

/** A {@link TableFixture} whose physical `table` may be omitted; {@link buildView} defaults it to the alias key. */
export type PartialTableBinding = Omit<
  TableFixture<ExpressionScalarFixture | ViewExpressionScalarNode>,
  'table'
> & {
  table?: string;
};

export function tableBinding(
  input: {
    scalars?: Record<string, string>;
    /** Scalars the engine derived (a lowered measure), rather than the author. */
    derivedScalars?: Record<string, string>;
    /** Engine-internal helpers, kept out of the table's public vocabulary. */
    internalScalars?: Record<string, string>;
    /** A WHERE predicate expressed as a `QueryFragment`; stored as a node. */
    where?: QueryFragment;
    timestamp?: string;
    /** Physical table. Defaults to the alias key when the binding is placed via {@link buildView}. */
    table?: string;
    /** A tagged `from` rooted at {@link table}. */
    relation?: ViewTaggedQuery;
    /** The column types of the `table` entry that declares {@link table}, by column name. */
    declaredColumns?: Record<string, string>;
    /** The names each scalar determines, as a lowered series hash declares them. */
    determines?: Record<string, string[]>;
  } = {},
): Omit<TableFixture<ExpressionScalarFixture>, 'table'> & { table?: string } {
  const scalars = new Map<string, ExpressionScalarFixture>();
  for (const [name, expression] of Object.entries(input.scalars ?? {})) {
    scalars.set(name, { title: name, expression });
  }
  for (const [name, expression] of Object.entries(input.derivedScalars ?? {})) {
    scalars.set(name, { title: name, expression, derived: true });
  }
  for (const [name, expression] of Object.entries(input.internalScalars ?? {})) {
    scalars.set(name, { title: name, expression, internal: true });
  }
  for (const [name, names] of Object.entries(input.determines ?? {})) {
    scalars.set(name, {
      ...scalars.get(name)!,
      determines: names.map((part) => q.uncached.ident(part)),
    });
  }
  // A document interns the leaf of a table's `where` in the table of its store.
  const where =
    input.where === undefined ? undefined : testInterning.cached.syntax.expression(input.where);
  return {
    scalars,
    ...(input.table !== undefined ? { table: input.table } : {}),
    ...(input.declaredColumns !== undefined ? { declaredColumns: input.declaredColumns } : {}),
    ...(input.relation !== undefined ? { relation: input.relation } : {}),
    ...(where !== undefined ? { where } : {}),
    ...(input.timestamp !== undefined
      ? { timestamp: testInterning.cached.syntax.expression(input.timestamp) }
      : {}),
  };
}

export function scalarBinding(expression: string): ViewBinding {
  return { scalar: { title: expression, expression } };
}

/** A `{ param }` availability binding (a route param bound to `value`). */
export function paramBinding(value: string): ViewBinding {
  return { param: { value } };
}

export function buildView(input: {
  tables?: Record<string, PartialTableBinding>;
  bindings?: Record<string, ViewBinding>;
  dialect?: ViewDialect;
}): ParameterizedViewNode<ViewExpressionScalarNode> {
  const tables: Record<
    string,
    TableFixture<ExpressionScalarFixture | ViewExpressionScalarNode>
  > = {};
  for (const [alias, binding] of Object.entries(input.tables ?? {})) {
    // The physical table defaults to the alias (the map key).
    tables[alias] = { ...binding, table: binding.table ?? alias };
  }
  return parameterizedViewOf(tables, { bindings: input.bindings, dialect: input.dialect });
}

/**
 * A declaration view table with the fields of `binding`: a test's stand-in
 * for the relation `resolveViewNode` builds from an authored entry.
 */
export function viewTableOf(
  alias: string,
  binding: TableFixture,
  dialect: ViewDialect = TEST_VIEW_DIALECT,
): ViewRelationNode {
  return createViewRelation(
    alias,
    {
      declaration: {
        table: binding.table,
        declared:
          binding.declaredColumns === undefined
            ? null
            : {
                name: binding.table.slice(binding.table.lastIndexOf('.') + 1),
                table: binding.table,
                columns: new Map(Object.entries(binding.declaredColumns)),
                pending: null,
              },
      },
    },
    viewTableEntryOf(binding, dialect.query),
    FIXTURE_DOCUMENT,
    dialect,
    NO_RELATION_RESOURCES,
  );
}

/**
 * A view table named `alias` that derives from `base` and adds the `where`
 * and scalars of `binding`, as an authored entry whose `from` names `base`.
 */
export function derivedViewTableOf(
  alias: string,
  base: ViewRelationNode,
  binding: Pick<TableFixture, 'where' | 'scalars'>,
): ViewRelationNode {
  return createViewRelation(
    alias,
    { derivation: { base } },
    viewTableEntryOf(binding, base.dialect.query),
    FIXTURE_DOCUMENT,
    base.dialect,
    NO_RELATION_RESOURCES,
  );
}

/** The entry of a fixture: its scalars as nodes with its other fields as written. */
function viewTableEntryOf(
  binding: Omit<TableFixture, 'table'>,
  dialect: QueryDialect,
): ViewRelationEntry {
  return {
    where: binding.where === undefined ? [] : [binding.where],
    scalars: scalarNodesOf(binding.scalars, dialect),
    params: new Map(),
    parameters: [],
    timestamp: binding.timestamp,
    timeseries: binding.timeseries,
    relation: binding.relation,
    extendsShape: false,
    disableAutoScope: binding.disableAutoScope === true,
  };
}

/**
 * The parameterized relation of {@link viewTableOf} under `scope`. A relation
 * whose scalars hold no measure is lowered, as the spec builder and the
 * compiler read it.
 */
export function parameterizedRelationOf<TScalar extends ScalarFixture>(
  alias: string,
  binding: TableFixture<TScalar>,
  scope: ViewScope = UNSCOPED,
  dialect: ViewDialect = TEST_VIEW_DIALECT,
): ParameterizedViewRelationNode<ScalarNodeOf<TScalar>> {
  return relationNodeOf<TScalar>(viewTableOf(alias, binding, dialect), scope);
}

/** The relation node of `relation` under `scope`, lowered when its scalars hold no measure. */
function relationNodeOf<TScalar extends ScalarFixture>(
  relation: ViewRelationNode,
  scope: ViewScope,
): ParameterizedViewRelationNode<ScalarNodeOf<TScalar>> {
  const node = ParameterizedViewRelationNode.over(relation.name, relation, scope);
  return (holdsMeasure(node.scalars) ? node : node.lower()) as ParameterizedViewRelationNode<
    ScalarNodeOf<TScalar>
  >;
}

/**
 * A view node over `relations`, as `resolveViewNode` builds one for a frame that
 * imports no frame and hosts no resources file. {@link TEST_NODE_HOST} owns it.
 */
export function viewNodeOf(
  relations: Iterable<ViewRelationNode>,
  options: { dialect?: ViewDialect; settings?: DeploymentSettings | null } = {},
): ViewNode {
  return new ViewNode(
    FIXTURE_DOCUMENT,
    options.dialect ?? TEST_VIEW_DIALECT,
    options.settings ?? null,
    [],
    {
      imports: new Map(),
      inlineViews: new Map(),
      relations: new Map(Array.from(relations, (relation) => [relation.name, relation])),
      parameterizedRelations: new Map(),
    },
    TEST_NODE_HOST,
  );
}

/** What {@link parameterizedViewOf} builds a view with besides its tables. */
export interface ParameterizedViewOptions {
  bindings?: Record<string, ViewBinding> | ReadonlyMap<string, ViewBinding>;
  ancestors?: ReadonlyMap<string, readonly string[]>;
  scope?: ViewScope;
  /** The dialect of the view's relations; the pass-through test view dialect by default. */
  dialect?: ViewDialect;
  /** The deployment settings of the view node; none by default. */
  settings?: DeploymentSettings;
}

/** A parameterized view over `tables`, each a binding literal keyed by alias, under `options.scope`. */
export function parameterizedViewOf<TScalar extends ScalarFixture>(
  tables: Record<string, TableFixture<TScalar>> | ReadonlyMap<string, TableFixture<TScalar>>,
  options: ParameterizedViewOptions = {},
): ParameterizedViewNode<ScalarNodeOf<TScalar>> {
  const scope = options.scope ?? UNSCOPED;
  const parameterized = new Map<string, ParameterizedViewRelationNode<ScalarNodeOf<TScalar>>>();
  const entries = tables instanceof Map ? tables : Object.entries(tables);
  const relations: ViewRelationNode[] = [];
  for (const [alias, binding] of entries) {
    const relation = viewTableOf(alias, binding, options.dialect);
    relations.push(relation);
    parameterized.set(alias, relationNodeOf<TScalar>(relation, scope));
  }
  const bindings =
    options.bindings === undefined
      ? new Map<string, ViewBinding>()
      : options.bindings instanceof Map
        ? options.bindings
        : new Map(Object.entries(options.bindings));
  return new ParameterizedViewNode(
    parameterized,
    options.ancestors ?? new Map(),
    bindings,
    scope,
    viewNodeOf(relations, { dialect: options.dialect, settings: options.settings }),
  );
}

/**
 * An unscoped parameterized view over `tables`, each parameterized relation
 * reading its view relation's scalars, with the ancestors
 * {@link provenAncestors} proves.
 */
export function viewOfTables(tables: readonly ViewRelationNode[]): ParameterizedViewNode {
  return new ParameterizedViewNode(
    new Map(
      tables.map((table) => [
        table.name,
        ParameterizedViewRelationNode.over(table.name, table, UNSCOPED),
      ]),
    ),
    provenAncestors(new Map(tables.map((table) => [table.name, table]))),
    new Map(),
    UNSCOPED,
    viewNodeOf(tables, { dialect: tables[0]?.dialect }),
  );
}

/** An `unbound_query` level counting the active parts of each partition in `system.parts`. */
export const ACTIVE_PARTS_LEVEL: ViewLevelSelect = {
  select: ['database', 'table', 'partition_id', 'count() AS active_parts'],
  from: 'system.parts',
  where: 'active',
  group_by: ['database', 'table', 'partition_id'],
};

export const ACTIVE_PARTS: ViewTaggedQuery = { unbound_query: ACTIVE_PARTS_LEVEL };

/** A `query` level joining `from` to {@link ACTIVE_PARTS} on the partition key. */
export function partEventsJoin(from: string): { query: ViewLevelQuery } {
  return {
    query: {
      from,
      left_join: { from: ACTIVE_PARTS, as: 'ap', using: ['database', 'table', 'partition_id'] },
    },
  };
}
