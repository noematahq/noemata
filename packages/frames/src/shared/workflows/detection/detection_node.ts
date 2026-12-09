import type { InternedMark, MarkedFields } from '@noemata/sql/interned_mark.ts';
import {
  q,
  type QueryAliasedSelectItemNode,
  type QueryBuilder,
  type QueryExpressionNode,
  type QueryGroupByClauseNode,
  type QuerySelectListItemNode,
  type QuerySortItemNode,
  type QuerySyntaxNode,
} from '@noemata/sql/query_node.ts';
import type { QueryListNode } from '@noemata/sql/query_list_node.ts';
import { QueryObjectNode } from '@noemata/sql/query_object_node.ts';
import { InternedObjectNode, type InternedObjectParts } from '@noemata/sql/interned_object_node.ts';
import { NULL, TRUE } from '@noemata/sql/query_literals.ts';
import type { QueryValueExpression } from '@noemata/sql/query_fragment.ts';
import type {
  QueryFlatGroupByClause,
  QueryWhereExpression,
} from '@noemata/sql/structured_query.ts';
import type { AlertLevel } from '@noemata/frames-schema/workflows/records/record_severity.ts';
import type { AlertStateDefinition } from '@noemata/frames-schema/workflows/detection/alert_schema.ts';
import type {
  DetectionAppears,
  DetectionBurnRate,
  DetectionChanges,
  DetectionDefinition,
  DetectionDisappears,
  DetectionSource,
  DetectionExtract,
  DetectionThreshold,
  DetectionValueChange,
  ResolvedDetectionDefinition,
} from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import {
  detectionGroupBy,
  detectionGroupName,
  detectionGroupNames,
} from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import { ALERT_LEVELS } from '@noemata/frames-schema/workflows/records/record_severity.ts';
import { TIME_BUCKET, TIMESTAMP } from '../../db/frame_runtime.ts';
import { alertLevelsNode, type AlertLevelsNode } from './alert_levels_node.ts';
import { CHANGES_INTERNAL_COLUMNS } from './changes_cursor.ts';
import {
  changesGroupParts,
  markChangesGroupParts,
  type ChangesGroupParts,
} from './changes_query.ts';
import { VALUE_CHANGE_COLUMNS } from './value_change_state.ts';
import { type DetectionKind } from './detection_runtime_settings.ts';
import type { SourceValuesDetection } from './detection_source_values.ts';
import { detectionSourceNode, type DetectionSourceNode } from './detection_source_node.ts';
import { extractClauses, type ExtractClauses } from './extract_evaluation.ts';
import { authoredSorts, markDetectionSourceClauses } from './detection_source_query.ts';
import { THRESHOLD_VALUE_COLUMN } from './threshold_evaluation.ts';
import { validateAlertGroupNames } from './alert_columns.ts';
import { BURN_RATE_COLUMNS } from './burn_rate_columns.ts';
import {
  burnRateGroupParts,
  markBurnRateGroupParts,
  type BurnRateGroupParts,
} from './burn_rate_query.ts';
import { CHANGES_COLUMNS, TIME_BUCKET_ITEM } from './changes_evaluation.ts';
import { IDENTITY_COLUMNS } from './identity_evaluation.ts';
import { markSeenGroupParts, seenGroupParts, type SeenGroupParts } from './seen_query.ts';
import type { DetectionGroupIdentity } from './detection_record.ts';
import {
  burnRateParts,
  changesParts,
  extractParts,
  markDetectionParts,
  seenParts,
  thresholdParts,
  valueChangeParts,
  type DetectionParts,
} from './detection_parts.ts';
import { AlertGroupsNode } from './alert_groups_node.ts';

/** The values a {@link DetectionGroupByNode} is built from, one entry per dimension in authored order. */
export interface DetectionGroupByBody {
  /** The output column each dimension lands under. */
  readonly names: readonly string[];
  /** Each dimension's expression. */
  readonly elements: readonly QueryExpressionNode[];
}

/**
 * A detection's `group_by`: the dimensions as grouping elements and as
 * select items aliased under their output names. An ungrouped detection has
 * a node without dimensions. A detection node builds it with the builders of
 * its document (`build.object`), so detections with the same dimensions share
 * one node.
 */
export class DetectionGroupByNode extends InternedObjectNode<
  'detection_group_by',
  DetectionGroupByBody
> {
  static override readonly internedKind = 'detection_group_by';
  /** The `GROUP BY` of {@link elements}. */
  readonly clause: QueryGroupByClauseNode;
  /** Each dimension's expression aliased under its name. */
  readonly items: QueryListNode<QueryAliasedSelectItemNode>;
  /** The alert machine's join parts over the dimensions. */
  readonly alert: AlertGroupsNode;

  constructor(parts: InternedObjectParts<DetectionGroupByBody>) {
    super(DetectionGroupByNode.internedKind, parts);
    const { body, build } = parts;
    const { names, elements } = body;
    this.clause = build.groupBy([...elements]);
    this.items = itemList(
      build,
      elements.map((element, index) => aliasedItem(build, names[index]!, element)),
    );
    this.alert = build.object(AlertGroupsNode, { names });
  }

  /** Passes the elements, the clause, the items and the alert groups to `mark`. The names are strings. */
  override markInterned(mark: InternedMark): void {
    for (const element of this.body.elements) {
      mark.node(element);
    }
    mark.node(this.clause);
    mark.node(this.items);
    mark.node(this.alert);
  }

  /** See {@link DetectionGroupByBody.names}. */
  get names(): readonly string[] {
    return this.body.names;
  }

  /** See {@link DetectionGroupByBody.elements}. */
  get elements(): readonly QueryExpressionNode[] {
    return this.body.elements;
  }

  /** The group key, instance hash, and label over {@link names}: those of the alert groups. */
  get identity(): DetectionGroupIdentity {
    return this.alert.identity;
  }
}

/** The authored parts every detection kind has, as query nodes. */
export interface DetectionNodeBody {
  readonly kind: DetectionKind;
  /** The authored `from`. */
  readonly source: DetectionSourceNode;
  /** The authored `where`, or `null` for a detection without one. */
  readonly where: QueryExpressionNode | null;
  readonly groupBy: DetectionGroupByNode;
  /**
   * The authored values that may read source columns, which
   * `detectionNodeSourceValues` rewrites for one dialect and keeps as a
   * dialect member of this node.
   */
  readonly sourceValues: SourceValuesDetection;
}

/**
 * Passes the source, the predicate and the groups of `body` to `mark`. The
 * kind is a string, and the source values are authored data.
 */
function markDetectionBody(
  {
    source,
    where,
    groupBy,
  }: MarkedFields<
    DetectionNodeBody,
    { kind: 'skip'; source: 'mark'; where: 'mark'; groupBy: 'mark'; sourceValues: 'skip' }
  >,
  mark: InternedMark,
): void {
  mark.node(source);
  if (where !== null) {
    mark.node(where);
  }
  mark.node(groupBy);
}

/**
 * A detection definition lowered to query nodes. The nodes are built with the
 * cached builders of the workflow's document from the authored text, so
 * detections with equal text in one frame store share a node and the facts
 * kept on it. The node holds no
 * runtime setting: a template parameter or a run resolves those into the
 * resolved definition the instance node reads. Alert definitions are not lowered here.
 */
export abstract class DetectionNode<
  B extends DetectionNodeBody = DetectionNodeBody,
> extends QueryObjectNode<'detection', B> {
  constructor(body: B) {
    super('detection', body);
  }

  /**
   * Passes the fields of the body that every kind has to `mark`, then the
   * fields that the kind adds ({@link markKind}).
   */
  override markInterned(mark: InternedMark): void {
    markDetectionBody(this.body, mark);
    this.markKind(mark);
  }

  /** Passes the fields that the body of the kind adds to {@link DetectionNodeBody} to `mark`. */
  protected abstract markKind(mark: InternedMark): void;

  /**
   * Passes `parts`, the parts of this detection under resolved settings
   * ({@link detectionParts}), to `mark`. A workflow definition node keeps
   * the parts beside this node and passes them here, so its module imports
   * no detection code.
   */
  markParts(parts: DetectionParts, mark: InternedMark): void {
    markDetectionParts(parts, mark);
  }

  get detectionKind(): DetectionKind {
    return this.body.kind;
  }

  /** See {@link DetectionNodeBody.source}. */
  get source(): DetectionSourceNode {
    return this.body.source;
  }

  /** See {@link DetectionNodeBody.where}. */
  get where(): QueryExpressionNode | null {
    return this.body.where;
  }

  /** See {@link DetectionNodeBody.groupBy}. */
  get groupBy(): DetectionGroupByNode {
    return this.body.groupBy;
  }

  /** See {@link DetectionNodeBody.sourceValues}. */
  get sourceValues(): SourceValuesDetection {
    return this.body.sourceValues;
  }
}

/** The authored parts of an appears or disappears detection, as query nodes. */
export interface IdentityDetectionBody extends DetectionNodeBody, SeenGroupParts {
  readonly kind: 'appears' | 'disappears';
  /** The alert's level predicates, or `null` for a detection without `alert`. */
  readonly alert: AlertLevelsNode | null;
}

/** Passes the alert levels of `body`, the field it adds to the shared fields and the seen parts, to `mark`. */
function markIdentityBody(
  {
    alert,
  }: MarkedFields<
    Omit<IdentityDetectionBody, keyof DetectionNodeBody | keyof SeenGroupParts>,
    { alert: 'mark' }
  >,
  mark: InternedMark,
): void {
  if (alert !== null) {
    mark.node(alert);
  }
}

/** An appears or disappears detection lowered to query nodes. */
export class IdentityDetectionNode extends DetectionNode<IdentityDetectionBody> {
  protected override markKind(mark: InternedMark): void {
    markSeenGroupParts(this.body, mark);
    markIdentityBody(this.body, mark);
  }

  /** See {@link IdentityDetectionBody.alert}. */
  get alert(): AlertLevelsNode | null {
    return this.body.alert;
  }

  /** The parts of the seen set's statements that the group dimensions fix. */
  get seen(): SeenGroupParts {
    return this.body;
  }

  static is(value: unknown): value is IdentityDetectionNode {
    return value instanceof IdentityDetectionNode;
  }
}

/** The authored parts of a threshold detection, as query nodes. */
export interface ThresholdDetectionBody extends DetectionNodeBody {
  readonly kind: 'threshold';
  /** The reading: an aggregate under the grouping. */
  readonly value: QueryExpressionNode;
  /** The guard ANDed into every level's enter condition, or `null` for none. */
  readonly require: QueryExpressionNode | null;
  /** {@link value} under `THRESHOLD_VALUE_COLUMN`, the evaluation's reading. */
  readonly valueItem: QueryAliasedSelectItemNode;
  /** The group dimensions' items, then {@link valueItem}: the evaluation's items before its projections and flags. */
  readonly items: QueryListNode<QuerySelectListItemNode>;
  /** The authored `order_by`, or `null` without one. */
  readonly orderBy: readonly QuerySortItemNode[] | null;
}

/** Passes each field that `body` adds to the shared fields to `mark`. */
function markThresholdBody(
  {
    value,
    require,
    valueItem,
    items,
    orderBy,
  }: MarkedFields<
    Omit<ThresholdDetectionBody, keyof DetectionNodeBody>,
    { value: 'mark'; require: 'mark'; valueItem: 'mark'; items: 'mark'; orderBy: 'mark' }
  >,
  mark: InternedMark,
): void {
  mark.node(value);
  if (require !== null) {
    mark.node(require);
  }
  mark.node(valueItem);
  mark.node(items);
  if (orderBy !== null) {
    for (const sort of orderBy) {
      mark.node(sort);
    }
  }
}

/** A threshold detection lowered to query nodes. */
export class ThresholdDetectionNode extends DetectionNode<ThresholdDetectionBody> {
  protected override markKind(mark: InternedMark): void {
    markThresholdBody(this.body, mark);
  }

  /** See {@link ThresholdDetectionBody.valueItem}. */
  get valueItem(): QueryAliasedSelectItemNode {
    return this.body.valueItem;
  }

  /** See {@link ThresholdDetectionBody.items}. */
  get items(): QueryListNode<QuerySelectListItemNode> {
    return this.body.items;
  }

  /** See {@link ThresholdDetectionBody.orderBy}. */
  get orderBy(): readonly QuerySortItemNode[] | null {
    return this.body.orderBy;
  }

  /** See {@link ThresholdDetectionBody.value}. */
  get value(): QueryExpressionNode {
    return this.body.value;
  }

  /** See {@link ThresholdDetectionBody.require}. */
  get require(): QueryExpressionNode | null {
    return this.body.require;
  }

  static is(value: unknown): value is ThresholdDetectionNode {
    return value instanceof ThresholdDetectionNode;
  }
}

/** The authored parts of an extract detection, as query nodes. */
export interface ExtractDetectionBody extends DetectionNodeBody {
  readonly kind: 'extract';
  /** Each classified level's predicate; empty for an extract without `alert`. */
  readonly levels: Partial<Record<AlertLevel, QueryExpressionNode>>;
  /** The evaluation's clauses besides its `limit`. */
  readonly clauses: ExtractClauses;
}

/** Passes the level predicates and the clauses that `body` adds to the shared fields to `mark`. */
function markExtractBody(
  {
    levels,
    clauses,
  }: MarkedFields<
    Omit<ExtractDetectionBody, keyof DetectionNodeBody>,
    { levels: 'mark'; clauses: 'mark' }
  >,
  mark: InternedMark,
): void {
  for (const level of ALERT_LEVELS) {
    const predicate = levels[level];
    if (predicate !== undefined) {
      mark.node(predicate);
    }
  }
  markDetectionSourceClauses(clauses, mark);
}

/** An extract detection lowered to query nodes. */
export class ExtractDetectionNode extends DetectionNode<ExtractDetectionBody> {
  protected override markKind(mark: InternedMark): void {
    markExtractBody(this.body, mark);
  }

  /** See {@link ExtractDetectionBody.levels}. */
  get levels(): Partial<Record<AlertLevel, QueryExpressionNode>> {
    return this.body.levels;
  }

  /** See {@link ExtractDetectionBody.clauses}. */
  get clauses(): ExtractClauses {
    return this.body.clauses;
  }

  static is(value: unknown): value is ExtractDetectionNode {
    return value instanceof ExtractDetectionNode;
  }
}

/** The authored parts of a changes detection, as query nodes. */
export interface ChangesDetectionBody extends DetectionNodeBody, ChangesGroupParts {
  readonly kind: 'changes';
  /** The series reading under the grouping. */
  readonly value: QueryExpressionNode;
  /** The classification predicates of the findings, or `null` for a detection without `alert`. */
  readonly alert: AlertLevelsNode | null;
  /** {@link value} as the series column of the bucket query. */
  readonly valueItem: QueryAliasedSelectItemNode;
  /** The bucket query's items: `_time_bucket`, the group dimensions, then {@link valueItem}. */
  readonly seriesItems: QueryListNode<QuerySelectListItemNode>;
  /** The bucket query's `GROUP BY`: `_time_bucket`, then the group dimensions. */
  readonly seriesGroupBy: QueryGroupByClauseNode;
  /**
   * The alert machine's join parts over the group dimensions and the finding
   * boundary: the machine admits each boundary separately within the public series.
   */
  readonly alertGroups: AlertGroupsNode;
}

/** Passes each field that `body` adds to the shared fields and the finding parts to `mark`. */
function markChangesBody(
  {
    value,
    alert,
    valueItem,
    seriesItems,
    seriesGroupBy,
    alertGroups,
  }: MarkedFields<
    Omit<ChangesDetectionBody, keyof DetectionNodeBody | keyof ChangesGroupParts>,
    {
      value: 'mark';
      alert: 'mark';
      valueItem: 'mark';
      seriesItems: 'mark';
      seriesGroupBy: 'mark';
      alertGroups: 'mark';
    }
  >,
  mark: InternedMark,
): void {
  mark.node(value);
  if (alert !== null) {
    mark.node(alert);
  }
  mark.node(valueItem);
  mark.node(seriesItems);
  mark.node(seriesGroupBy);
  mark.node(alertGroups);
}

/** A changes detection lowered to query nodes. */
export class ChangesDetectionNode extends DetectionNode<ChangesDetectionBody> {
  protected override markKind(mark: InternedMark): void {
    markChangesGroupParts(this.body, mark);
    markChangesBody(this.body, mark);
  }

  /** See {@link ChangesDetectionBody.value}. */
  get value(): QueryExpressionNode {
    return this.body.value;
  }

  /** See {@link ChangesDetectionBody.valueItem}. */
  get valueItem(): QueryAliasedSelectItemNode {
    return this.body.valueItem;
  }

  /** See {@link ChangesDetectionBody.seriesItems}. */
  get seriesItems(): QueryListNode<QuerySelectListItemNode> {
    return this.body.seriesItems;
  }

  /** See {@link ChangesDetectionBody.seriesGroupBy}. */
  get seriesGroupBy(): QueryGroupByClauseNode {
    return this.body.seriesGroupBy;
  }

  /** The parts of the finding and cursor statements that the group dimensions fix. */
  get findings(): ChangesGroupParts {
    return this.body;
  }

  /** See {@link ChangesDetectionBody.alert}. */
  get alert(): AlertLevelsNode | null {
    return this.body.alert;
  }

  /** See {@link ChangesDetectionBody.alertGroups}. */
  get alertGroups(): AlertGroupsNode {
    return this.body.alertGroups;
  }

  static is(value: unknown): value is ChangesDetectionNode {
    return value instanceof ChangesDetectionNode;
  }
}

/** The authored parts of a value change detection, as query nodes. */
export interface ValueChangeDetectionBody extends DetectionNodeBody {
  readonly kind: 'value_change';
  /** The watched value. */
  readonly value: QueryExpressionNode;
  /** The guard an observation must pass, or `null` for none. */
  readonly require: QueryExpressionNode | null;
  /** The classification predicates of the changes, or `null` for a detection without `alert`. */
  readonly alert: AlertLevelsNode | null;
  /** The observation query's clauses besides the group dimensions and the projections. */
  readonly observation: ValueChangeObservation;
}

/**
 * The observation of a value change: the latest valid value with its source
 * time per identity, and the rows it reads.
 */
export interface ValueChangeObservation {
  /** The value and the source time, under their state column names. */
  readonly items: readonly QueryAliasedSelectItemNode[];
  /** The authored `where` and `require`, a non-null value, and a non-null source time. */
  readonly where: QueryExpressionNode;
}

/** Passes the items and the predicate of `observation` to `mark`. */
function markValueChangeObservation(
  { items, where }: MarkedFields<ValueChangeObservation, { items: 'mark'; where: 'mark' }>,
  mark: InternedMark,
): void {
  for (const item of items) {
    mark.node(item);
  }
  mark.node(where);
}

/** Passes each field that `body` adds to the shared fields to `mark`. */
function markValueChangeBody(
  {
    value,
    require,
    alert,
    observation,
  }: MarkedFields<
    Omit<ValueChangeDetectionBody, keyof DetectionNodeBody>,
    { value: 'mark'; require: 'mark'; alert: 'mark'; observation: 'mark' }
  >,
  mark: InternedMark,
): void {
  mark.node(value);
  if (require !== null) {
    mark.node(require);
  }
  if (alert !== null) {
    mark.node(alert);
  }
  markValueChangeObservation(observation, mark);
}

/** A value change detection lowered to query nodes. */
export class ValueChangeDetectionNode extends DetectionNode<ValueChangeDetectionBody> {
  protected override markKind(mark: InternedMark): void {
    markValueChangeBody(this.body, mark);
  }

  /** See {@link ValueChangeDetectionBody.observation}. */
  get observation(): ValueChangeObservation {
    return this.body.observation;
  }

  /** See {@link ValueChangeDetectionBody.value}. */
  get value(): QueryExpressionNode {
    return this.body.value;
  }

  /** See {@link ValueChangeDetectionBody.require}. */
  get require(): QueryExpressionNode | null {
    return this.body.require;
  }

  /** See {@link ValueChangeDetectionBody.alert}. */
  get alert(): AlertLevelsNode | null {
    return this.body.alert;
  }

  static is(value: unknown): value is ValueChangeDetectionNode {
    return value instanceof ValueChangeDetectionNode;
  }
}

/** The authored parts of a burn-rate detection, as query nodes. */
export interface BurnRateDetectionBody extends DetectionNodeBody, BurnRateGroupParts {
  readonly kind: 'burn_rate';
  /** The view table the readings select from, as authored table text. */
  readonly table: QuerySyntaxNode<'relation'>;
}

/** Passes the table of `body`, the field it adds to the shared fields and the join parts, to `mark`. */
function markBurnRateBody(
  {
    table,
  }: MarkedFields<
    Omit<BurnRateDetectionBody, keyof DetectionNodeBody | keyof BurnRateGroupParts>,
    { table: 'mark' }
  >,
  mark: InternedMark,
): void {
  mark.node(table);
}

/** A burn-rate detection lowered to query nodes. */
export class BurnRateDetectionNode extends DetectionNode<BurnRateDetectionBody> {
  protected override markKind(mark: InternedMark): void {
    markBurnRateGroupParts(this.body, mark);
    markBurnRateBody(this.body, mark);
  }

  /** See {@link BurnRateDetectionBody.table}. */
  get table(): QuerySyntaxNode<'relation'> {
    return this.body.table;
  }

  /** See {@link BurnRateGroupParts.joinGroups}. */
  get joinGroups(): QueryListNode<QueryAliasedSelectItemNode> {
    return this.body.joinGroups;
  }

  /** See {@link BurnRateGroupParts.joinOn}. */
  get joinOn(): QueryExpressionNode {
    return this.body.joinOn;
  }

  /** See {@link BurnRateGroupParts.groupColumns}. */
  get groupColumns(): QueryListNode<QueryAliasedSelectItemNode> {
    return this.body.groupColumns;
  }

  static is(value: unknown): value is BurnRateDetectionNode {
    return value instanceof BurnRateDetectionNode;
  }
}

/**
 * `node` as an instance of `type`. Throws a `TypeError` when an instance node receives
 * the node of another kind than its definition's.
 */
export function expectNode<N extends DetectionNode>(
  node: DetectionNode,
  type: { is(value: unknown): value is N; readonly name: string },
): N {
  if (!type.is(node)) {
    throw new TypeError(`A ${node.detectionKind} instance node requires a ${type.name}.`);
  }
  return node;
}

/**
 * The parts of `detection`, whose authored parts `node` lowers. The
 * workflow definition node builds them when its settings resolve at
 * document parse; a run that resolves the settings builds them with its
 * instance node.
 */
export function detectionParts(
  build: QueryBuilder,
  node: DetectionNode,
  detection: ResolvedDetectionDefinition,
): DetectionParts {
  if ('extract' in detection) {
    expectNode(node, ExtractDetectionNode);
    return { extract: extractParts(build, detection.extract) };
  }
  if ('appears' in detection || 'disappears' in detection) {
    expectNode(node, IdentityDetectionNode);
    return { seen: seenParts(build, detection) };
  }
  if ('value_change' in detection) {
    expectNode(node, ValueChangeDetectionNode);
    return { value_change: valueChangeParts(build, detection.value_change) };
  }
  if ('changes' in detection) {
    return {
      changes: changesParts(build, detection.changes, expectNode(node, ChangesDetectionNode)),
    };
  }
  if ('burn_rate' in detection) {
    return {
      burn_rate: burnRateParts(build, detection.burn_rate, expectNode(node, BurnRateDetectionNode)),
    };
  }
  return {
    threshold: thresholdParts(build, detection.threshold, expectNode(node, ThresholdDetectionNode)),
  };
}

/**
 * Lowers `detection` to the node of its kind. Throws
 * a `DetectionConfigError` for a `group_by` dimension without a stable name,
 * or, outside an extract, with a name that detection output reserves.
 */
export function detectionNode(build: QueryBuilder, detection: DetectionDefinition): DetectionNode {
  if ('threshold' in detection) {
    return thresholdDetectionNode(build, detection.threshold);
  }
  if ('extract' in detection) {
    return extractDetectionNode(build, detection.extract);
  }
  if ('changes' in detection) {
    return changesDetectionNode(build, detection.changes);
  }
  if ('value_change' in detection) {
    return valueChangeDetectionNode(build, detection.value_change);
  }
  if ('burn_rate' in detection) {
    return burnRateDetectionNode(build, detection.burn_rate);
  }
  if ('appears' in detection) {
    return identityDetectionNode(build, 'appears', detection.appears);
  }
  return identityDetectionNode(build, 'disappears', detection.disappears);
}

/** The node of the appears or disappears detection `identity`; see {@link detectionNode}. */
export function identityDetectionNode(
  build: QueryBuilder,
  kind: 'appears' | 'disappears',
  identity: Pick<
    DetectionAppears | DetectionDisappears,
    'from' | 'where' | 'group_by' | 'alert' | 'attributes' | 'resource_attributes' | 'recommend'
  >,
): IdentityDetectionNode {
  const parts = sharedParts(build, identity, {
    alertValue:
      identity.alert === undefined
        ? undefined
        : kind === 'disappears'
          ? IDENTITY_COLUMNS.misses
          : null,
  });
  return new IdentityDetectionNode({
    ...parts,
    ...seenGroupParts(build, parts.groupBy.names),
    kind,
    alert: authoredAlert(build, identity.alert),
  });
}

/** The node of the threshold detection `threshold`; see {@link detectionNode}. */
export function thresholdDetectionNode(
  build: QueryBuilder,
  threshold: Pick<
    DetectionThreshold,
    | 'from'
    | 'where'
    | 'group_by'
    | 'order_by'
    | 'value'
    | 'require'
    | 'alert'
    | 'attributes'
    | 'resource_attributes'
    | 'recommend'
  >,
): ThresholdDetectionNode {
  const value = authoredNode(build, threshold.value);
  const parts = sharedParts(build, threshold, {
    alertValue: threshold.alert === undefined ? undefined : THRESHOLD_VALUE_COLUMN,
  });
  const valueItem = aliasedItem(build, THRESHOLD_VALUE_COLUMN, value);
  return new ThresholdDetectionNode({
    ...parts,
    kind: 'threshold',
    value,
    require: optionalNode(build, threshold.require),
    valueItem,
    items: parts.groupBy.items.concat(valueItem),
    orderBy: threshold.order_by === undefined ? null : authoredSorts(build, threshold.order_by),
  });
}

/** The node of the extract detection `extract`; see {@link detectionNode}. */
export function extractDetectionNode(
  build: QueryBuilder,
  extract: Pick<
    DetectionExtract,
    | 'from'
    | 'where'
    | 'select'
    | 'group_by'
    | 'order_by'
    | 'limit'
    | 'alert'
    | 'attributes'
    | 'resource_attributes'
    | 'recommend'
  >,
): ExtractDetectionNode {
  const authored = extract.alert?.levels ?? {};
  const levels: Partial<Record<AlertLevel, QueryExpressionNode>> = {};
  for (const level of ALERT_LEVELS) {
    const predicate = authored[level];
    if (predicate !== undefined) {
      levels[level] = authoredNode(build, predicate);
    }
  }
  // An extract's `alert` classifies rows; it has no body.
  const parts = sharedParts(build, { ...extract, alert: undefined }, { names: 'unreserved' });
  return new ExtractDetectionNode({
    ...parts,
    kind: 'extract',
    levels,
    clauses: extractClauses(build, extract, parts.where, extractClassification(build, levels)),
  });
}

/**
 * The `CASE` that classifies an extract's rows by `levels`: the highest
 * level whose predicate matches, `NULL` otherwise; `null` without levels.
 * The authored predicates are the `WHEN` conditions; the dialect prints
 * each with the precedence guarding the surrounding `CASE` needs.
 */
function extractClassification(
  build: QueryBuilder,
  levels: Partial<Record<AlertLevel, QueryExpressionNode>>,
): QueryExpressionNode | null {
  const classified = ALERT_LEVELS.filter((level) => levels[level] !== undefined);
  return classified.length === 0
    ? null
    : build.case({
        branches: classified.map((level) => ({
          when: levels[level]!,
          then: build.string(level),
        })),
        else: NULL,
      });
}

/** `_time_bucket`, the leading dimension of a changes series. */
const TIME_BUCKET_IDENT = q.cached.ident(TIME_BUCKET);

/** The node of the changes detection `changes`; see {@link detectionNode}. */
export function changesDetectionNode(
  build: QueryBuilder,
  changes: Pick<
    DetectionChanges,
    | 'from'
    | 'where'
    | 'group_by'
    | 'value'
    | 'alert'
    | 'attributes'
    | 'resource_attributes'
    | 'recommend'
  >,
): ChangesDetectionNode {
  const value = authoredNode(build, changes.value);
  const parts = sharedParts(build, changes, {
    alertValue: changes.alert === undefined ? undefined : CHANGES_COLUMNS.magnitude,
  });
  const valueItem = aliasedItem(build, CHANGES_INTERNAL_COLUMNS.value, value);
  return new ChangesDetectionNode({
    ...parts,
    kind: 'changes',
    value,
    alert: authoredAlert(build, changes.alert),
    valueItem,
    seriesItems: itemList<QuerySelectListItemNode>(build, [TIME_BUCKET_ITEM]).concat(
      parts.groupBy.items,
      valueItem,
    ),
    seriesGroupBy: build.groupBy([TIME_BUCKET_IDENT, ...parts.groupBy.elements]),
    alertGroups: alertBoundaryGroups(build, parts.groupBy.names),
    ...changesGroupParts(build, parts.groupBy.names),
  });
}

/** The alert machine's join parts over the group dimensions `names` and the finding boundary. */
function alertBoundaryGroups(build: QueryBuilder, names: readonly string[]): AlertGroupsNode {
  return build.object(AlertGroupsNode, { names: [...names, CHANGES_COLUMNS.boundary] });
}

/** The node of the value change detection `valueChange`; see {@link detectionNode}. */
export function valueChangeDetectionNode(
  build: QueryBuilder,
  valueChange: Pick<
    DetectionValueChange,
    | 'from'
    | 'where'
    | 'group_by'
    | 'value'
    | 'require'
    | 'alert'
    | 'attributes'
    | 'resource_attributes'
    | 'recommend'
  >,
): ValueChangeDetectionNode {
  const parts = sharedParts(build, valueChange, {
    alertValue: valueChange.alert === undefined ? undefined : null,
  });
  const value = authoredNode(build, valueChange.value);
  const require = optionalNode(build, valueChange.require);
  return new ValueChangeDetectionNode({
    ...parts,
    kind: 'value_change',
    value,
    require,
    alert: authoredAlert(build, valueChange.alert),
    observation: valueChangeObservation(build, value, parts.where, require),
  });
}

/** The observation clauses of a value change over `value`; see {@link ValueChangeObservation}. */
function valueChangeObservation(
  build: QueryBuilder,
  value: QueryExpressionNode,
  where: QueryExpressionNode | null,
  require: QueryExpressionNode | null,
): ValueChangeObservation {
  const timestamp = build.ident(TIMESTAMP);
  return {
    items: [
      aliasedItem(
        build,
        VALUE_CHANGE_COLUMNS.value,
        build.call('argMax', [
          value,
          build.call('tuple', [timestamp, build.call('toString', [value])]),
        ]),
      ),
      aliasedItem(
        build,
        VALUE_CHANGE_COLUMNS.time,
        build.call('max', [build.call('toDateTime64', [timestamp, build.number('3')])]),
      ),
    ],
    where: [
      ...(where === null ? [] : [where]),
      ...(require === null ? [] : [require]),
      build.call('isNotNull', [value]),
      build.call('isNotNull', [timestamp]),
    ].reduce<QueryExpressionNode>((left, right) => build.binary(left, { and: {} }, right), TRUE),
  };
}

/** `value` aliased under `name`, as document syntax. */
function aliasedItem(
  build: QueryBuilder,
  name: string,
  value: QueryExpressionNode,
): QueryAliasedSelectItemNode {
  return build.aliasedSelectItem(build.selectItem(value), build.unqualifiedIdentifier(name));
}

/** The node of the burn-rate detection `burnRate`; see {@link detectionNode}. */
export function burnRateDetectionNode(
  build: QueryBuilder,
  burnRate: Pick<
    DetectionBurnRate,
    'where' | 'group_by' | 'from' | 'alert' | 'attributes' | 'resource_attributes' | 'recommend'
  >,
): BurnRateDetectionNode {
  const { alert } = burnRate;
  // A burn rate's `alert: true` derives its levels from the settings; only an authored block has a body.
  const parts = sharedParts(
    build,
    { ...burnRate, alert: typeof alert === 'object' ? alert : undefined },
    { alertValue: alert === undefined || alert === false ? undefined : BURN_RATE_COLUMNS.value },
  );
  return new BurnRateDetectionNode({
    ...parts,
    ...burnRateGroupParts(build, parts.groupBy.names),
    kind: 'burn_rate',
    table: build.syntax.relation(burnRate.from),
  });
}

/**
 * The `where` and `group_by` of an authored detection as nodes. Names
 * `'reserved'`, the default, rejects a dimension named like a detection
 * output column; an extract's dimensions shape copied rows and may use those
 * names. An alerting detection also rejects a dimension named like the alert
 * machine's vocabulary ({@link validateAlertGroupNames}).
 */
function sharedParts(
  build: QueryBuilder,
  authored: {
    from: DetectionSource;
    where?: QueryWhereExpression;
    group_by?: QueryFlatGroupByClause;
  } & SourceValuesDetection,
  options: {
    names?: 'reserved' | 'unreserved';
    /**
     * The alert machine's value column of an alerting detection, `null` for
     * one without a value column, and `undefined` for a detection that does
     * not alert.
     */
    alertValue?: string | null;
  } = {},
): Pick<DetectionNodeBody, 'source' | 'where' | 'groupBy' | 'sourceValues'> {
  const dimensions = detectionGroupBy(authored);
  const outputNames =
    options.names === 'unreserved'
      ? dimensions.map(detectionGroupName)
      : detectionGroupNames(authored);
  if (options.alertValue !== undefined) {
    validateAlertGroupNames(outputNames, options.alertValue);
  }
  const elements = dimensions.map((dimension) => authoredNode(build, dimension));
  const { attributes, resource_attributes, recommend, alert } = authored;
  return {
    source: detectionSourceNode(build, authored.from),
    where: optionalNode(build, authored.where),
    sourceValues: {
      ...(attributes !== undefined && { attributes }),
      ...(resource_attributes !== undefined && { resource_attributes }),
      ...(recommend !== undefined && { recommend }),
      ...(alert?.body !== undefined && { alert: { body: alert.body } }),
    },
    groupBy: build.object(DetectionGroupByNode, { names: outputNames, elements }),
  };
}

/** The level predicates of an authored alert, or `null` without one. */
function authoredAlert(
  build: QueryBuilder,
  alert: Pick<AlertStateDefinition<string>, 'levels'> | undefined,
): AlertLevelsNode | null {
  return alert === undefined ? null : alertLevelsNode(build, alert);
}

/** A list node of `items`, the document's items in select order. */
function itemList<T extends QuerySelectListItemNode>(
  build: QueryBuilder,
  items: readonly T[],
): QueryListNode<T> {
  return build.nodeList(items);
}

/** The node of an authored value expression, interned as document syntax. */
function authoredNode(build: QueryBuilder, value: QueryValueExpression): QueryExpressionNode {
  return build.valueExpression(value);
}

/** {@link authoredNode} of an optional value, or `null` when it is absent. */
function optionalNode(
  build: QueryBuilder,
  value: QueryValueExpression | undefined,
): QueryExpressionNode | null {
  return value === undefined ? null : authoredNode(build, value);
}
