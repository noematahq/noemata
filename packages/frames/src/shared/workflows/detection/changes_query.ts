import type { InternedMark, MarkedFields } from '@noemata/sql/interned_mark.ts';
import { FALSE } from '@noemata/sql/query_literals.ts';
import type { QueryListNode } from '@noemata/sql/query_list_node.ts';
import {
  q,
  type QueryAliasedSelectItemNode,
  type QueryExpressionNode,
  type QueryBuilder,
} from '@noemata/sql/query_node.ts';
import { queryTemplate } from '@noemata/sql/query_template.ts';
import type { AbstractExpression } from '@noemata/frames-schema/blocks/expression.ts';
import {
  NODE_QUERY_SOURCE,
  NODE_QUERY_SOURCE_RELATION,
  StructuredNodeQueryNode,
  singleLevelQuery,
  type BoundStatement,
  type NodeQueryRun,
} from '../../blocks/nodes/expressions/query/node_query.ts';
import { markStatement, statementOf } from '../../db/instance_statement.ts';
import { TIME_BUCKET } from '../../db/frame_runtime.ts';
import { CHANGES_CURSOR_COLUMNS, CHANGES_INTERNAL_COLUMNS } from './changes_cursor.ts';
import { detectionColumnItems } from './detection_column_items.ts';
import { NULL_EXTENDED_JOIN_SETTINGS } from './detection_query.ts';
import { CHANGES_COLUMNS, TRANSIENT_CHANGE_KINDS } from './changes_evaluation.ts';

const FINDINGS = 'f';
const LATEST = 'n';
const PRIOR = 'p';
/** The column `name` of the relation aliased `alias`. */
const aliasedColumn = (build: QueryBuilder, alias: string, name: string): QueryExpressionNode =>
  build.ident([alias, name]);
const finding = (build: QueryBuilder, name: string): QueryExpressionNode =>
  aliasedColumn(build, FINDINGS, name);
const latest = (build: QueryBuilder, name: string): QueryExpressionNode =>
  aliasedColumn(build, LATEST, name);
const prior = (build: QueryBuilder, name: string): QueryExpressionNode =>
  aliasedColumn(build, PRIOR, name);
/** The identifiers the cursor queries read their tables under, as the structured query walk names them. */
const LEFT_JOIN_SOURCE = '__inline_left_join_from';
const FULL_JOIN_SOURCE = '__inline_full_join_from';
const NESTED_SOURCE = '__inline_from_from';

/** The relations of the changes statements' external tables. */
const LEFT_JOIN_RELATION = q.cached.ident(LEFT_JOIN_SOURCE);
const FULL_JOIN_RELATION = q.cached.ident(FULL_JOIN_SOURCE);
const NESTED_RELATION = q.cached.ident(NESTED_SOURCE);

/** The annotation columns a finding keeps, in output order after the boundary. */
const FINDING_COLUMNS = [
  CHANGES_COLUMNS.type,
  CHANGES_COLUMNS.direction,
  CHANGES_COLUMNS.magnitude,
  CHANGES_COLUMNS.severity,
  CHANGES_COLUMNS.valueBefore,
  CHANGES_COLUMNS.valueAfter,
] as const;

const BUCKET = q.cached.ident(TIME_BUCKET);

/**
 * The parameters the unrecorded findings and cursors statements read a run's
 * values from, in milliseconds: a transient's tolerance, a segment
 * boundary's tolerance, and the start of the series window. One statement
 * serves every occurrence.
 */
export const CHANGES_PARAMETERS = {
  interval: '_changes_interval_ms',
  segment: '_changes_segment_ms',
  windowStart: '_changes_window_start_ms',
} as const;

const INTERVAL = q.cached.placeholder(CHANGES_PARAMETERS.interval, 'int64');
const SEGMENT = q.cached.placeholder(CHANGES_PARAMETERS.segment, 'int64');
const WINDOW_START = q.cached.placeholder(CHANGES_PARAMETERS.windowStart, 'int64');

/**
 * Selects findings whose trailing evidence is complete at the occurrence end.
 */
const FINDINGS_QUERY = queryTemplate(
  'statement',
  { groups: { list: 'select_item' }, context: 'context' },
  ({ groups, context }, tq) =>
    tq.select({
      items: [
        groups,
        q.uncached.selectItemAs(CHANGES_COLUMNS.boundary, q.uncached.isoTimestamp(BUCKET)),
        q.uncached.selectItemAs(
          CHANGES_INTERNAL_COLUMNS.boundaryMs,
          q.uncached.epochMillis(BUCKET),
        ),
        ...FINDING_COLUMNS.map((name) => q.uncached.columnItem(name)),
      ],
      from: NODE_QUERY_SOURCE_RELATION,
      where: q.uncached.and([
        q.uncached.isNotNull(q.uncached.ident(CHANGES_COLUMNS.type)),
        q.uncached.binary(
          q.uncached.ident(CHANGES_INTERNAL_COLUMNS.provisional),
          { equal: {} },
          FALSE,
        ),
      ]),
      context,
    }),
);

const CURSOR = prior(q.cached, CHANGES_CURSOR_COLUMNS.cursor);
/** The finding's boundary in milliseconds. */
const FINDING_BOUNDARY_MS = finding(q.cached, CHANGES_INTERNAL_COLUMNS.boundaryMs);
const TRANSIENT = q.cached.in(finding(q.cached, CHANGES_COLUMNS.type), {
  values: { expressions: [...TRANSIENT_CHANGE_KINDS].map((kind) => q.uncached.string(kind)) },
});

/**
 * Selects findings with no cursor or with a boundary at least the applicable tolerance after the cursor.
 */
const UNRECORDED_QUERY = queryTemplate(
  'statement',
  {
    columns: { list: 'select_item' },
    on: 'expression',
    findings: 'statement',
    context: 'context',
  },
  ({ columns, on, findings, context }, tq) =>
    tq.select({
      items: [
        columns,
        q.uncached.selectItemAs(CHANGES_INTERNAL_COLUMNS.boundaryMs, FINDING_BOUNDARY_MS),
      ],
      from: tq.join({
        left: {
          left: tq.aliasedRelation(findings, q.uncached.unqualifiedIdentifier(FINDINGS)),
          right: q.uncached.aliasedRelation(
            LEFT_JOIN_RELATION,
            q.uncached.unqualifiedIdentifier(PRIOR),
          ),
          condition: { on },
        },
      }),
      where: tq.binary(
        q.uncached.isNull(CURSOR),
        { or: {} },
        tq.binary(
          FINDING_BOUNDARY_MS,
          { greater_than_or_equal: {} },
          tq.binary(
            CURSOR,
            { add: {} },
            tq.case({ branches: [{ when: TRANSIENT, then: INTERVAL }], else: SEGMENT }),
          ),
        ),
      ),
      context,
    }),
);

/** Selects the newest boundary per recorded series, including ungrouped series. */
const LATEST_BOUNDARIES = {
  ungrouped: queryTemplate(
    'statement',
    { items: { list: 'select_item' }, context: 'context' },
    ({ items, context }, tq) => tq.select({ items, from: NESTED_RELATION, context }),
  ),
  grouped: queryTemplate(
    'statement',
    {
      items: { list: 'select_item' },
      group_by: { list: 'grouping_element' },
      context: 'context',
    },
    ({ items, group_by, context }, tq) =>
      tq.select({ items, from: NESTED_RELATION, group_by, context }),
  ),
};

const NEWEST = latest(q.cached, CHANGES_CURSOR_COLUMNS.cursor);
const ADVANCED_CURSOR = q.cached.case({
  branches: [{ when: q.cached.isNotNull(NEWEST), then: NEWEST }],
  else: CURSOR,
});

/**
 * Advances recorded series to their newest boundary and retains untouched cursors still within the window.
 */
const ADVANCED_CURSORS = queryTemplate(
  'statement',
  {
    groups: { list: 'select_item' },
    latest: 'statement',
    on: 'expression',
    context: 'context',
  },
  ({ groups, latest: newest, on, context }, tq) =>
    tq.select({
      items: [groups, q.uncached.selectItemAs(CHANGES_CURSOR_COLUMNS.cursor, ADVANCED_CURSOR)],
      from: tq.join({
        full: {
          left: tq.aliasedRelation(newest, q.uncached.unqualifiedIdentifier(LATEST)),
          right: q.uncached.aliasedRelation(
            FULL_JOIN_RELATION,
            q.uncached.unqualifiedIdentifier(PRIOR),
          ),
          condition: { on },
        },
      }),
      where: tq.binary(ADVANCED_CURSOR, { greater_than_or_equal: {} }, WINDOW_START),
      context,
    }),
);

/** The columns a finding leaves the node with: the dimensions and the public finding columns. */
export function changesOutputColumns(groupBy: readonly string[]): string[] {
  return [...groupBy, CHANGES_COLUMNS.boundary, ...FINDING_COLUMNS];
}

/**
 * The unrecorded findings of an occurrence: the root level's context, the
 * finding columns and group items, and the join condition with the carried
 * cursors.
 */
const UNRECORDED_SLOTS = {
  context: 'context',
  columns: { list: 'select_item' },
  groups: { list: 'select_item' },
  on: 'expression',
} as const;
const UNRECORDED_STATEMENT = queryTemplate(
  'statement',
  UNRECORDED_SLOTS,
  ({ context, columns, groups, on }) =>
    UNRECORDED_QUERY.compose({
      columns,
      on,
      findings: FINDINGS_QUERY.compose({ groups, context }),
      context,
    }),
);

/** The slots of an advanced cursors statement over the newest boundary of each ungrouped series. */
const CURSOR_SLOTS = {
  outer: 'context',
  nested: 'context',
  groups: { list: 'select_item' },
  items: { list: 'select_item' },
  on: 'expression',
} as const;

/** The advanced cursors of an occurrence over the newest boundary of the ungrouped series. */
const UNGROUPED_CURSORS = queryTemplate('statement', CURSOR_SLOTS, (slots) =>
  ADVANCED_CURSORS.compose({
    groups: slots.groups,
    latest: LATEST_BOUNDARIES.ungrouped.compose({ items: slots.items, context: slots.nested }),
    on: slots.on,
    context: slots.outer,
  }),
);

/** The advanced cursors of an occurrence over the newest boundary of each recorded series. */
const GROUPED_CURSORS = queryTemplate(
  'statement',
  { ...CURSOR_SLOTS, group_by: { list: 'grouping_element' } },
  (slots) =>
    ADVANCED_CURSORS.compose({
      groups: slots.groups,
      latest: LATEST_BOUNDARIES.grouped.compose({
        items: slots.items,
        group_by: slots.group_by,
        context: slots.nested,
      }),
      on: slots.on,
      context: slots.outer,
    }),
);

/** `f.column AS column` of the output columns after the group dimensions, which every unrecorded statement selects. */
const FINDING_ITEMS = findingItems(q.cached, changesOutputColumns([]));

/** `f.name AS name` of each of `names`. */
function findingItems(build: QueryBuilder, names: readonly string[]): QueryAliasedSelectItemNode[] {
  return names.map((name) => build.selectItemAs(name, finding(build, name)));
}

/** The newest boundary of a series as its cursor, which every latest boundaries level selects. */
const NEWEST_BOUNDARY_ITEM = q.cached.selectItemAs(
  CHANGES_CURSOR_COLUMNS.cursor,
  q.cached.aggregate('max', { expressions: [q.cached.ident(CHANGES_INTERNAL_COLUMNS.boundaryMs)] }),
);

/**
 * The parts of the finding and cursor statements that the group dimensions
 * of a `changes` definition fix, built at document parse.
 */
export interface ChangesGroupParts {
  /** `f.name AS name` of each group dimension, then the finding columns: the unrecorded findings' items. */
  readonly findingColumns: QueryListNode<QueryAliasedSelectItemNode>;
  /** `name AS name` of each group dimension: the findings' and the newest boundaries' leading items. */
  readonly groupColumns: QueryListNode<QueryAliasedSelectItemNode>;
  /** The null-safe equality of the findings' and the cursors' group dimensions. */
  readonly findingOn: QueryExpressionNode;
  /** `coalesce(n.name, p.name) AS name` of each group dimension: the advanced cursors' leading items. */
  readonly cursorGroups: QueryListNode<QueryAliasedSelectItemNode>;
  /** The group dimensions' items, then the newest boundary as the cursor. */
  readonly cursorItems: QueryListNode<QueryAliasedSelectItemNode>;
  /** The null-safe equality of the newest boundaries' and the cursors' group dimensions. */
  readonly cursorOn: QueryExpressionNode;
  /** The newest boundaries' grouping elements, or `null` for a definition without group dimensions. */
  readonly cursorGroupBy: QueryListNode<QueryExpressionNode> | null;
}

/** Passes each list and condition of `parts` to `mark`. */
export function markChangesGroupParts(
  {
    findingColumns,
    groupColumns,
    findingOn,
    cursorGroups,
    cursorItems,
    cursorOn,
    cursorGroupBy,
  }: MarkedFields<
    ChangesGroupParts,
    {
      findingColumns: 'mark';
      groupColumns: 'mark';
      findingOn: 'mark';
      cursorGroups: 'mark';
      cursorItems: 'mark';
      cursorOn: 'mark';
      cursorGroupBy: 'mark';
    }
  >,
  mark: InternedMark,
): void {
  mark.node(findingColumns);
  mark.node(groupColumns);
  mark.node(findingOn);
  mark.node(cursorGroups);
  mark.node(cursorItems);
  mark.node(cursorOn);
  if (cursorGroupBy !== null) {
    mark.node(cursorGroupBy);
  }
}

/** The {@link ChangesGroupParts} of the group-by names `groupBy` of a changes definition. */
export function changesGroupParts(
  build: QueryBuilder,
  groupBy: readonly string[],
): ChangesGroupParts {
  const groups = groupBy.map((name) => build.ident(name));
  const groupColumns = build.nodeList(detectionColumnItems(build, groupBy));
  const findingGroups = findingItems(build, groupBy);
  return {
    findingColumns: build.nodeList([...findingGroups, ...FINDING_ITEMS]),
    groupColumns,
    findingOn: build.notDistinctAll(
      groupBy.map((name) => [finding(build, name), prior(build, name)] as const),
    ),
    cursorGroups: build.nodeList(
      groupBy.map((name) =>
        build.selectItemAs(name, build.coalesceCall([latest(build, name), prior(build, name)])),
      ),
    ),
    cursorItems: build.nodeList([...groupColumns.body, NEWEST_BOUNDARY_ITEM]),
    cursorOn: build.notDistinctAll(
      groupBy.map((name) => [latest(build, name), prior(build, name)] as const),
    ),
    cursorGroupBy: groupBy.length > 0 ? build.nodeList(groups) : null,
  };
}

/** The finding and cursor statements of a changes detection, which its instance node exposes to `@expr/changes_detect`. */
export interface ChangesStatements {
  /**
   * The confirmed findings of `annotated` that the carried cursors have not
   * recorded, with a segment boundary's tolerance `segmentToleranceMs` and a
   * transient's tolerance `intervalMs`.
   */
  unrecorded(
    annotated: AbstractExpression,
    carried: AbstractExpression,
    tolerance: ChangesTolerance,
  ): NodeQueryRun<ChangesUnrecordedBinding>;
  /** The cursors advanced to the newest boundary of `unrecorded`, dropping those before `windowStartMs`. */
  cursors(
    unrecorded: AbstractExpression,
    carried: AbstractExpression,
    windowStartMs: number,
  ): NodeQueryRun<ChangesCursorsBinding>;
}

/** A segment boundary's tolerance and a transient's tolerance, in milliseconds. */
export interface ChangesTolerance {
  readonly segmentToleranceMs: number;
  readonly intervalMs: number;
}

/**
 * The node query of the unrecorded findings statements, which every changes
 * detection shares: a run passes the statement of its instance node and the
 * tolerances, which the statement reads from {@link CHANGES_PARAMETERS}.
 */
const UNRECORDED_NODE_QUERY = singleLevelQuery<ChangesUnrecordedBinding>(
  (_context, { statement }) => statement,
  {
    settings: NULL_EXTENDED_JOIN_SETTINGS.settings,
    parameters: ({ tolerance }) => ({
      [CHANGES_PARAMETERS.interval]: tolerance.intervalMs,
      [CHANGES_PARAMETERS.segment]: tolerance.segmentToleranceMs,
    }),
  },
);

/** The arguments of one unrecorded findings run: the instance's statement and the run's tolerances. */
export interface ChangesUnrecordedBinding {
  readonly statement: BoundStatement;
  readonly tolerance: ChangesTolerance;
}

/** The levels of the cursors statement: the advanced cursors over the newest boundaries. */
const CURSOR_LEVELS = [
  { tag: 'query', options: {}, parent: null },
  { tag: 'query', options: {}, parent: 0 },
] as const;

/**
 * The node query of the cursors statements, which every changes detection
 * shares: a run passes the statement of its instance node and the window
 * start, which the statement reads from {@link CHANGES_PARAMETERS}.
 */
const CURSORS_NODE_QUERY = new StructuredNodeQueryNode<ChangesCursorsBinding>({
  levels: CURSOR_LEVELS,
  settings: NULL_EXTENDED_JOIN_SETTINGS.settings,
  statement: (_contexts, { statement }) => statement,
  parameters: ({ windowStartMs }) => ({ [CHANGES_PARAMETERS.windowStart]: windowStartMs }),
});

/** The arguments of one cursors run: the instance's statement and the run's window start. */
export interface ChangesCursorsBinding {
  readonly statement: BoundStatement;
  readonly windowStartMs: number;
}

/** The unrecorded findings and cursors statements of one changes instance node. */
export interface ChangesFindingStatements {
  readonly unrecorded: BoundStatement;
  readonly cursors: BoundStatement;
}

/** Passes the two statements of `statements` to `mark`. */
export function markChangesFindingStatements(
  {
    unrecorded,
    cursors,
  }: MarkedFields<ChangesFindingStatements, { unrecorded: 'mark'; cursors: 'mark' }>,
  mark: InternedMark,
): void {
  markStatement(unrecorded, mark);
  markStatement(cursors, mark);
}

/**
 * The unrecorded findings and cursors statements over `parts`, bound once
 * with `build` and the render contexts of their node queries. A kept
 * instance node (`kept`) binds `InstanceStatement`s, which plan later
 * occurrences from their prepared forms.
 */
export function changesFindingStatements(
  build: QueryBuilder,
  parts: ChangesGroupParts,
  kept: boolean,
): ChangesFindingStatements {
  const [outer, nested] = CURSORS_NODE_QUERY.renderContexts;
  const unrecorded = build.bind(UNRECORDED_STATEMENT, {
    columns: parts.findingColumns,
    groups: parts.groupColumns,
    on: parts.findingOn,
    context: UNRECORDED_NODE_QUERY.renderContexts[0],
  });
  const cursors =
    parts.cursorGroupBy === null
      ? build.bind(UNGROUPED_CURSORS, {
          groups: parts.cursorGroups,
          items: parts.cursorItems,
          on: parts.cursorOn,
          outer,
          nested,
        })
      : build.bind(GROUPED_CURSORS, {
          groups: parts.cursorGroups,
          items: parts.cursorItems,
          on: parts.cursorOn,
          group_by: parts.cursorGroupBy,
          outer,
          nested,
        });
  return { unrecorded: statementOf(unrecorded, kept), cursors: statementOf(cursors, kept) };
}

/**
 * A run of the unrecorded findings `statement` (see
 * {@link ChangesStatements.unrecorded}) over `annotated` and the carried
 * cursors `carried`, with the run's tolerances.
 */
export function changesUnrecordedRun(
  statement: BoundStatement,
  annotated: AbstractExpression,
  carried: AbstractExpression,
  tolerance: ChangesTolerance,
): NodeQueryRun<ChangesUnrecordedBinding> {
  return {
    query: UNRECORDED_NODE_QUERY,
    tables: [
      [NODE_QUERY_SOURCE, annotated],
      [LEFT_JOIN_SOURCE, carried],
    ],
    arguments: { statement, tolerance },
  };
}

/**
 * A run of the advanced cursors `statement` (see
 * {@link ChangesStatements.cursors}) over `unrecorded` and the carried
 * cursors `carried`, with the run's window start.
 */
export function changesCursorsRun(
  statement: BoundStatement,
  unrecorded: AbstractExpression,
  carried: AbstractExpression,
  windowStartMs: number,
): NodeQueryRun<ChangesCursorsBinding> {
  return {
    query: CURSORS_NODE_QUERY,
    tables: [
      [NESTED_SOURCE, unrecorded],
      [FULL_JOIN_SOURCE, carried],
    ],
    arguments: { statement, windowStartMs },
  };
}
