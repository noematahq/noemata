import type { QueryIdentifierObject } from '@noemata/sql/query_fragment.ts';
import type { QueryExpressionNode } from '@noemata/sql/query_node.ts';
import { queryIdentifierObjectSchema } from '@noemata/sql/query_fragment.ts';
import type {
  QueryValueExpressionText,
  QueryWhereExpression,
} from '@noemata/sql/structured_query.ts';
import {
  queryValueExpressionTextSchema,
  queryTableExpressionTextSchema,
  queryWhereExpressionSchema,
} from '@noemata/sql/structured_query.ts';
import { ts } from '@noemata/tinyschema';
import type { Format } from '@noemata/format/format.ts';
import { framesDocument } from '../schema_documents.ts';
import { formatSchema } from '../format/format.ts';
import type { ViewMeasure, ViewRowMeasure } from './measure/measure.ts';
import type { ViewMeasureNode } from './measure/measure_node.ts';
import { viewMeasureSchema, viewRowMeasureSchema } from './measure/measure.ts';
import type { ViewTableFrom } from './view_from.ts';
import { viewTableFromSchema } from './view_from.ts';

interface ViewScalarExpressionObject {
  expression: QueryValueExpressionText;
  title?: string;
  format?: Format;
}

// Owned by `framesDocument` (rather than a bare `ts.def`) so the override
// documents — which reuse the view entry types verbatim — reference them as
// `frame.json#/$defs/…` cross-document refs instead of inlining a second copy.
const viewScalarExpressionObjectSchema = ts.exact<ViewScalarExpressionObject>()(
  framesDocument.def(
    'ViewScalarExpressionObject',
    ts.object(
      {
        expression: queryValueExpressionTextSchema,
        title: ts.string(),
        format: formatSchema,
      },
      { required: ['expression'], additionalProperties: false },
    ),
  ),
);

/** A constant scalar value. The dialect quotes a string when it renders. */
export interface ViewScalarLiteral {
  literal: string | number;
}

const viewScalarLiteralSchema = ts.exact<ViewScalarLiteral>()(
  framesDocument.def(
    'ViewScalarLiteral',
    ts.object(
      { literal: ts.oneOf([ts.string(), ts.number()]) },
      { required: ['literal'], additionalProperties: false },
    ),
  ),
);

/** An array of literal constants and identifiers, in the dialect's array form. */
export interface ViewScalarArray {
  array: (ViewScalarLiteral | QueryIdentifierObject)[];
}

const viewScalarArraySchema = ts.exact<ViewScalarArray>()(
  framesDocument.def(
    'ViewScalarArray',
    ts.object(
      { array: ts.array(ts.taggedUnion([viewScalarLiteralSchema, queryIdentifierObjectSchema])) },
      { required: ['array'], additionalProperties: false },
    ),
  ),
);

/**
 * A `with` entry on any table: SQL text, a `value` with presentation attached,
 * a `literal` constant, one `identifier` such as a column, a scalar, or
 * `_host_frame_id`, or an `array` of literals and identifiers.
 */
export type ViewScalarExpression =
  | QueryValueExpressionText
  | { value: ViewScalarExpressionObject }
  | ViewScalarLiteral
  | QueryIdentifierObject
  | ViewScalarArray;

const viewScalarExpressionSchema = ts.exact<ViewScalarExpression>()(
  framesDocument.def(
    'ViewScalarExpression',
    ts.oneOf([
      ts.robject({ value: viewScalarExpressionObjectSchema }, { additionalProperties: false }),
      viewScalarLiteralSchema,
      queryIdentifierObjectSchema,
      viewScalarArraySchema,
      queryValueExpressionTextSchema,
    ]),
  ),
);

/** SQL expressions, delta counters, and SLIs on event rows. */
export type ViewRowScalar = ViewScalarExpression | ViewRowMeasure;

const viewRowScalarSchema = ts.exact<ViewRowScalar>()(
  framesDocument.def('ViewRowScalar', ts.oneOf([viewScalarExpressionSchema, viewRowMeasureSchema])),
);

/**
 * A `with` entry on a table whose rows are samples: either plain SQL, or a
 * {@link ViewMeasure} — a reading declared by *what it is*, whose SQL the
 * engine derives from the table's `identity`.
 */
export type ViewTimeseriesScalar = ViewScalarExpression | ViewMeasure;

const viewTimeseriesScalarSchema = ts.exact<ViewTimeseriesScalar>()(
  framesDocument.def(
    'ViewTimeseriesScalar',
    ts.oneOf([
      ts.robject({ value: viewScalarExpressionObjectSchema }, { additionalProperties: false }),
      viewScalarLiteralSchema,
      queryIdentifierObjectSchema,
      viewScalarArraySchema,
      viewMeasureSchema,
      queryValueExpressionTextSchema,
    ]),
  ),
);

/**
 * The fields common to every view source — both {@link ViewTableDefinition}
 * kinds and a frame {@link ViewImportDefinition}: a filter and scalars folded
 * into the source's table(s), and the auto-scope opt-out.
 * `collectContributions` derives each source's contributions from exactly
 * these.
 *
 * `TScalar` specifies the permitted `with` entries. Plain tables accept SQL,
 * delta counters, and SLIs; series tables accept every measure kind.
 */
export interface ViewSource<TScalar = ViewScalarExpression> {
  /** A filter combined (AND) into every table this source contributes. */
  where?: QueryWhereExpression;
  /** Scalars folded into every table this source contributes. */
  with?: Record<string, TScalar>;
}

/** A constant bound to a parameter: a literal, an identifier of a view-wide binding, or an array of those. */
export type ViewParameterValue = ViewScalarLiteral | QueryIdentifierObject | ViewScalarArray;

const viewParameterValueSchema = ts.exact<ViewParameterValue>()(
  framesDocument.def(
    'ViewParameterValue',
    ts.taggedUnion([viewScalarLiteralSchema, queryIdentifierObjectSchema, viewScalarArraySchema]),
  ),
);

/**
 * A materialized `with` entry or bound parameter, including its query or
 * measure node and presentation metadata. Tables in the chain share it.
 */
export type ViewScalarDefinition =
  | { expression: QueryExpressionNode; title: string; format?: Format }
  | { measure: ViewMeasureNode; title: string; format?: Format };

const viewParamsSchema = ts.object({}, { additionalProperties: viewParameterValueSchema });

/**
 * What both table kinds share. The {@link ViewDefinition.tables} key is the
 * **CTE alias** — the handle blocks reference in their `from` — and the
 * physical source is {@link ViewTableBase.from}, which **defaults to the
 * alias**, so a single-table view can be just `{ "otel_logs": { "table": {} } }`.
 * Decoupling the two lets differently-filtered views of one physical table
 * coexist under distinct aliases (e.g. `errors` reading `otel_logs WHERE
 * SeverityText = 'ERROR'`). Shipped packs always decouple — a semantic alias
 * (`logs`) over the physical name (`otel_logs`) — so physical names stay
 * unambiguous in queries.
 */
interface ViewTableBase<TScalar, TFrom = ViewTableFrom> extends ViewSource<TScalar> {
  /**
   * What this CTE reads from, resolved **alias-first within this frame's own
   * view** (its `tables` plus everything its imports contribute): a name
   * matching one of those aliases *derives* from it, inheriting its `where`,
   * `timestamp`, and scalars and refining them with this entry's own; any other
   * name is a physical table. Defaults to the record key (the alias).
   *
   * Derivation is how one physical stream is split into event-typed sub-views —
   * `events` refines `logs` with a scope predicate, `api_requests` refines
   * `events` again — without restating the base view's vocabulary. A redefined
   * scalar wins over the parent's. Chains are flattened at compile time
   * (`resolveDerivedContributions`), so a derived alias is an ordinary table
   * everywhere downstream — and an importer's `tables` filter may expose it
   * without its parent.
   *
   * A tagged query level (`query` or `unbound_query`; see `ViewTaggedQuery` in
   * `view_from.ts`) joins or nests physical tables. Its root `from` resolves
   * alias-first. The view's `where`, `timestamp`, and scalars can read columns
   * from the root and joined tables; shared unqualified names resolve to the
   * root. Join targets and nested levels must name physical tables. A root can
   * derive from a sibling alias only if every level down to it is structured
   * and has no `select` or `group_by`. Tables with a tagged `from` cannot host
   * stored columns, projections, or rollups.
   *
   * A `timeseries` widens this to `{ "extend": "<alias>" }`; see
   * {@link ViewTimeseriesTable.from}.
   */
  from?: TFrom;
  /**
   * Values for the parameters of the `parameterized_table` that `from` (or
   * `extend`) names, keyed by parameter name. Every parameter must be bound;
   * each bound value is a scalar of this table.
   */
  params?: Record<string, ViewParameterValue>;
  /**
   * Opt this table out of route-param auto-scoping. By default every declared
   * frame param contributes a `column = value` WHERE to each view table; set
   * `disable_auto_scope: true` for a table that doesn't carry those columns.
   * The param still reaches the page through the block context. A derived
   * table inherits its base's opt-out.
   */
  disable_auto_scope?: boolean;
}

/**
 * A `timeseries` reading another alias's rows **and inheriting its sample
 * shape**. The alias must exist in this view — unlike a bare string `from`,
 * which falls back to a physical table when it matches nothing, so a typo
 * becomes a missing-table error at query time rather than here.
 */
export interface ViewTimeseriesExtend {
  extend: string;
}

/** Event rows with SQL scalars, delta counters, and SLIs. */
export interface ViewPlainTable extends ViewTableBase<ViewRowScalar> {
  /** The column used for time bucketing. Inherited by derived tables. */
  timestamp?: QueryValueExpressionText;
}

/**
 * The fields both `timeseries` forms share.
 */
interface ViewTimeseriesTableBase extends ViewTableBase<
  ViewTimeseriesScalar,
  ViewTableFrom | ViewTimeseriesExtend
> {
  /**
   * When the series a sample belongs to began accumulating, as a timestamp
   * expression. Named for the accumulation rather than the window: it is
   * compared against the query's own `timerange.start`, and the two mean
   * opposite ends of that comparison. Read only by a `cumulative` counter, which
   * uses it twice: to credit a series born inside the window in full (observed
   * once, it has no increase, so without this it vanishes), and to split the
   * series where it changes, so a reset starts a new accumulation instead of
   * clamping to zero.
   *
   * Omit when the source carries no such column; both terms are then dropped.
   * Under `{ extend }` an omitted one is inherited and a stated one overrides.
   */
  accumulation_start?: QueryValueExpressionText;
  /**
   * Expressions that describe a series without identifying it, such as a
   * process's executable name next to its PID. The compiler treats each as
   * constant within one series epoch: a query `where` or `group_by` over one
   * can filter the scan below a measure's window and can read a whole-window
   * rate without a window function. A value that changes within a series
   * loses the counter step across the change in those queries.
   *
   * Under `{ extend }` an omitted list is inherited and a stated one replaces
   * it.
   */
  descriptive?: QueryValueExpressionText[];
}

/**
 * A series declared over a **table name** — a physical table, or a sibling alias
 * whose rows it refines. There is nothing to inherit a shape from, so it states
 * the whole of one.
 */
interface ViewTimeseriesRoot extends ViewTimeseriesTableBase {
  from?: ViewTableFrom;
  /**
   * What orders the samples of a series, and the column time-bucketing uses. A
   * sample without a time cannot be placed relative to the one before it, which
   * is the whole of what a counter reads.
   */
  timestamp: QueryValueExpressionText;
  /**
   * What makes two rows samples of the *same* series, as expressions over one
   * row. Prefer whatever is complete by construction (a whole attribute map)
   * over an enumeration that can go stale, and keep the emitter in it — two
   * emitters' copies of one series are different series, and merging them
   * under-reports every reading taken across more than one.
   *
   * Narrowing is a claim about the data ("one resource per service"), so it is
   * checkable: if it is false, series merge and readings fall silently.
   */
  identity: QueryValueExpressionText[];
}

/**
 * A series **extending another alias's**: it takes that alias's `timestamp`,
 * `identity` and `accumulation_start` field-wise and states only what it
 * changes — how a pack narrows an imported series shape without restating (and
 * then drifting from) the rest.
 *
 * It declares a new alias rather than overriding the extended one, which keeps
 * its own shape. Every field stays statable, so **overriding the inherited
 * `timestamp` is allowed** — a stream timestamped on a different column needs
 * exactly that.
 */
interface ViewTimeseriesExtension extends ViewTimeseriesTableBase {
  from: ViewTimeseriesExtend;
  /** Inherited from the extended alias when omitted; stated, it overrides. */
  timestamp?: QueryValueExpressionText;
  /** Inherited from the extended alias when omitted; stated, it replaces. */
  identity?: QueryValueExpressionText[];
}

/**
 * A table whose rows are **samples of series**, which is what lets a
 * {@link ViewMeasure} on it mean anything: a measure reads across the samples
 * of one series before combining series, and `identity` is what says which
 * samples those are.
 *
 * One table is one series shape. Two shapes over the same physical rows are two
 * tables — a query reads one of them, so it partitions once however many
 * measures it selects, and a second shape costs a second query rather than a
 * silently doubled sort.
 *
 * Which form an entry takes follows from `from`, which is also what decides
 * whether there is a shape to inherit.
 */
export type ViewTimeseriesTable = ViewTimeseriesRoot | ViewTimeseriesExtension;

/**
 * A table in a view, keyed in {@link ViewDefinition.tables} by its **CTE
 * alias**. The kind says what the rows are: `table` for rows, `timeseries` for
 * samples of series. Plain tables accept delta counters and SLIs. Series
 * measures require the `identity` and `timestamp` of a `timeseries` table.
 */
export type ViewTableDefinition =
  | { table: ViewPlainTable }
  | { timeseries: ViewTimeseriesTable }
  | { parameterized_table: ViewParameterizedTable };

/**
 * A table whose `where` and scalars read the names in `parameters` without
 * defining them. The table is abstract: a block cannot read it and a resource
 * cannot target it. A derivation binds every parameter in `params`, and the
 * bound table is concrete.
 */
export type ViewParameterizedTable =
  | { parameters: string[]; table: ViewPlainTable }
  | { parameters: string[]; timeseries: ViewTimeseriesTable };

/** The row-kind entry of a table: itself, or the body of a `parameterized_table`. */
export function viewTableEntry(
  table: ViewTableDefinition,
): { table: ViewPlainTable } | { timeseries: ViewTimeseriesTable } {
  return 'parameterized_table' in table ? table.parameterized_table : table;
}

/** Whichever kind's body, for the fields both kinds share. */
export function viewTableSource(table: ViewTableDefinition): ViewPlainTable | ViewTimeseriesTable {
  const entry = viewTableEntry(table);
  return 'table' in entry ? entry.table : entry.timeseries;
}

/**
 * A table an import takes under the importer's own name: `from` names the
 * imported view's table (the entry's key when omitted), and `params` binds
 * the parameters of a `parameterized_table`. The entry is a derivation, so an
 * abstract table never enters the importer's view unbound.
 */
export interface ViewImportTableEntry {
  from?: string;
  params?: Record<string, ViewParameterValue>;
  /** Opts the table out of route-param auto-scoping; see {@link ViewTableBase.disable_auto_scope}. */
  disable_auto_scope?: boolean;
}

/**
 * A frame import in a view, keyed in {@link ViewDefinition.imports} by the
 * imported frame's name. The importer's view gets each table `tables` names,
 * with the import's `where` and `with` added to it.
 */
export interface ViewImportDefinition extends ViewSource<ViewTimeseriesScalar> {
  /**
   * Which of the imported frame's tables to take: a list of their names, or a
   * map from the name the importer uses to a {@link ViewImportTableEntry}.
   * Naming a table the frame doesn't export is a resolution error, and a list
   * may not name an abstract table.
   */
  tables: string[] | Record<string, ViewImportTableEntry>;
}

/**
 * Alias keys in {@link ViewDefinition.tables}: `NODE_ID_PATTERN`
 * (`schema_documents.ts`) **plus dots**, so a defaulted alias like
 * `system.parts` is legal. The leading letter/underscore matters: a
 * numeric-looking key is misread as an array index by `resolveSchemaAtPath`
 * (it tests `isIndex` before `properties`), silently killing editor completion
 * at that path.
 */
export const VIEW_TABLE_ALIAS_PATTERN = /^[a-zA-Z_][a-zA-Z0-9_.-]*$/;

const viewPlainTableSchema = ts.exact<ViewPlainTable>()(
  framesDocument.def(
    'ViewPlainTable',
    ts.object(
      {
        from: viewTableFromSchema,
        where: queryWhereExpressionSchema,
        with: ts.object({}, { additionalProperties: viewRowScalarSchema }),
        timestamp: queryValueExpressionTextSchema,
        params: viewParamsSchema,
        disable_auto_scope: ts.boolean(),
      },
      { additionalProperties: false },
    ),
  ),
);

const viewTimeseriesExtendSchema = ts.exact<ViewTimeseriesExtend>()(
  framesDocument.def(
    'ViewTimeseriesExtend',
    ts.object(
      { extend: queryTableExpressionTextSchema },
      { required: ['extend'], additionalProperties: false },
    ),
  ),
);

const viewTimeseriesTableFields = {
  where: queryWhereExpressionSchema,
  with: ts.object({}, { additionalProperties: viewTimeseriesScalarSchema }),
  timestamp: queryValueExpressionTextSchema,
  identity: ts.array(queryValueExpressionTextSchema),
  accumulation_start: queryValueExpressionTextSchema,
  descriptive: ts.array(queryValueExpressionTextSchema),
  params: viewParamsSchema,
  disable_auto_scope: ts.boolean(),
};

/**
 * The two `timeseries` shapes, told apart by what `from` is — which is exactly
 * what decides whether there is anything to inherit.
 *
 * Over a **table name** (or none, defaulting to the alias) the entry declares a
 * series from scratch, so `identity` and `timestamp` are required. Over
 * `{ extend }` it takes them from the named alias and states only what it
 * changes, so both are optional. Encoding it in the schema rather than deferring
 * to compilation is what keeps the editor honest for the common case: omit
 * `identity` on a raw table and it is flagged where you are typing.
 */
const viewTimeseriesTableSchema = ts.exact<ViewTimeseriesTable>()(
  framesDocument.def(
    'ViewTimeseriesTable',
    ts.oneOf([
      ts.object(
        { ...viewTimeseriesTableFields, from: viewTableFromSchema },
        { required: ['timestamp', 'identity'], additionalProperties: false },
      ),
      ts.object(
        { ...viewTimeseriesTableFields, from: viewTimeseriesExtendSchema },
        { required: ['from'], additionalProperties: false },
      ),
    ]),
  ),
);

/**
 * An overlay's table entry: the same kinds, with nothing required. An overlay
 * names only the fields it changes, so requiring `identity`/`timestamp` there
 * would make every overlay restate the base's — and then drift from it.
 *
 * Completeness is still enforced, one level up: the *merged* document is
 * validated against {@link viewTableDefinitionSchema}, so an overlay that adds
 * a half-declared table fails there, naming the table.
 */
interface ViewTimeseriesTableOverride extends Partial<Omit<ViewTimeseriesTableBase, 'from'>> {
  /** Either form's `from`: an overlay may retarget a stream at an alias to extend. */
  from?: ViewTableFrom | ViewTimeseriesExtend;
  timestamp?: QueryValueExpressionText;
  identity?: QueryValueExpressionText[];
}

type ViewTableEntryOverride =
  { table: Partial<ViewPlainTable> } | { timeseries: ViewTimeseriesTableOverride };

/** An overlay's `parameterized_table` entry: the parameters and the body, each optional. */
export type ViewParameterizedTableOverride =
  | { parameters?: string[]; table: Partial<ViewPlainTable> }
  | { parameters?: string[]; timeseries: ViewTimeseriesTableOverride };

export type ViewTableDefinitionOverride =
  ViewTableEntryOverride | { parameterized_table: ViewParameterizedTableOverride };

const viewTableBaseOverrideFields = {
  from: viewTableFromSchema,
  where: queryWhereExpressionSchema,
  with: ts.object({}, { additionalProperties: viewRowScalarSchema }),
  timestamp: queryValueExpressionTextSchema,
  params: viewParamsSchema,
  disable_auto_scope: ts.boolean(),
};

const viewPlainTableOverrideSchema = framesDocument.def(
  'ViewPlainTableOverride',
  ts.object({ ...viewTableBaseOverrideFields }, { additionalProperties: false }),
);

const viewTimeseriesTableOverrideSchema = framesDocument.def(
  'ViewTimeseriesTableOverride',
  ts.object(
    {
      ...viewTableBaseOverrideFields,
      // Widened for the same reason the base entry has two shapes: an
      // overlay may retarget a stream at an alias to extend.
      from: ts.oneOf([viewTableFromSchema, viewTimeseriesExtendSchema]),
      with: ts.object({}, { additionalProperties: viewTimeseriesScalarSchema }),
      identity: ts.array(queryValueExpressionTextSchema),
      accumulation_start: queryValueExpressionTextSchema,
      descriptive: ts.array(queryValueExpressionTextSchema),
    },
    { additionalProperties: false },
  ),
);

export const viewTableDefinitionOverrideSchema = ts.exact<ViewTableDefinitionOverride>()(
  framesDocument.def(
    'ViewTableDefinitionOverride',
    ts.taggedUnion([
      ts.robject({ table: viewPlainTableOverrideSchema }, { additionalProperties: false }),
      ts.robject(
        { timeseries: viewTimeseriesTableOverrideSchema },
        { additionalProperties: false },
      ),
      ts.robject(
        {
          parameterized_table: framesDocument.def(
            'ViewParameterizedTableOverride',
            ts.oneOf([
              ts.object(
                { parameters: ts.array(ts.string()), table: viewPlainTableOverrideSchema },
                { required: ['table'], additionalProperties: false },
              ),
              ts.object(
                {
                  parameters: ts.array(ts.string()),
                  timeseries: viewTimeseriesTableOverrideSchema,
                },
                { required: ['timeseries'], additionalProperties: false },
              ),
            ]),
          ),
        },
        { additionalProperties: false },
      ),
    ]),
  ),
);

const viewParameterizedTableSchema = ts.exact<ViewParameterizedTable>()(
  framesDocument.def(
    'ViewParameterizedTable',
    ts.oneOf([
      ts.object(
        { parameters: ts.array(ts.string()), table: viewPlainTableSchema },
        { required: ['parameters', 'table'], additionalProperties: false },
      ),
      ts.object(
        { parameters: ts.array(ts.string()), timeseries: viewTimeseriesTableSchema },
        { required: ['parameters', 'timeseries'], additionalProperties: false },
      ),
    ]),
  ),
);

const viewTableDefinitionSchema = ts.exact<ViewTableDefinition>()(
  framesDocument.def(
    'ViewTableDefinition',
    ts.taggedUnion([
      ts.robject({ table: viewPlainTableSchema }, { additionalProperties: false }),
      ts.robject({ timeseries: viewTimeseriesTableSchema }, { additionalProperties: false }),
      ts.robject(
        { parameterized_table: viewParameterizedTableSchema },
        { additionalProperties: false },
      ),
    ]),
  ),
);

const viewImportTableEntrySchema = ts.exact<ViewImportTableEntry>()(
  framesDocument.def(
    'ViewImportTableEntry',
    ts.object(
      { from: ts.string(), params: viewParamsSchema, disable_auto_scope: ts.boolean() },
      { additionalProperties: false },
    ),
  ),
);

const viewImportFields = {
  tables: ts.oneOf([
    ts.array(ts.string()),
    ts.object({}, { additionalProperties: viewImportTableEntrySchema }),
  ]),
  where: queryWhereExpressionSchema,
  with: ts.object({}, { additionalProperties: viewTimeseriesScalarSchema }),
};

const viewImportDefinitionSchema = ts.exact<ViewImportDefinition>()(
  framesDocument.def(
    'ViewImportDefinition',
    ts.object(viewImportFields, { required: ['tables'], additionalProperties: false }),
  ),
);

/**
 * An import entry of an overlay. Its fields replace the base entry's, and
 * `with` merges by key, so an entry that changes `where` need not restate
 * `tables`. The merged frame must list the import's tables.
 */
export type ViewImportDefinitionOverride = Partial<ViewImportDefinition>;

export const viewImportDefinitionOverrideSchema = ts.exact<ViewImportDefinitionOverride>()(
  framesDocument.def(
    'ViewImportDefinitionOverride',
    ts.object(viewImportFields, { additionalProperties: false }),
  ),
);

export interface ViewDefinition {
  /** Frame imports, keyed by frame name. Each takes the tables it lists from the named frame's view. */
  imports?: Record<string, ViewImportDefinition>;
  /** Direct table CTEs, keyed by alias. */
  tables: Record<string, ViewTableDefinition>;
}

export const viewDefinitionSchema = ts.exact<ViewDefinition>()(
  ts.def(
    'ViewDefinition',
    ts.object(
      {
        imports: ts.object({}, { additionalProperties: viewImportDefinitionSchema }),
        tables: ts.object(
          {},
          {
            additionalProperties: viewTableDefinitionSchema,
            propertyNames: ts.string({ pattern: VIEW_TABLE_ALIAS_PATTERN.source }),
          },
        ),
      },
      { required: ['tables'], additionalProperties: false },
    ),
  ),
);
