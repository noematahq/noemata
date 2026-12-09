import type { InternedMark, MarkedFields } from '@noemata/sql/interned_mark.ts';
import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import { SELECT_STAR } from '@noemata/sql/query_literals.ts';
import { q, type QueryBuilder } from '@noemata/sql/query_node.ts';
import { queryTemplate } from '@noemata/sql/query_template.ts';
import { parseWorkflowDuration } from '@noemata/frames-schema/workflows/workflow_duration.ts';
import { type ResolvedDetectionValueChange } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import { recordEventId } from '../records/record_ids.ts';
import { workflowViewHash } from '../workflow_view_hash.ts';
import {
  boundStatementQuery,
  markNodeQueryRun,
  NODE_QUERY_SOURCE_RELATION,
  nodeQueryExpression,
  type BoundStatement,
  type NodeQueryRun,
} from '../../blocks/nodes/expressions/query/node_query.ts';
import { markStatement, statementOf } from '../../db/instance_statement.ts';
import {
  markSourceProjections,
  projectionNames,
  projectionSelect,
  type SourceProjection,
} from './detection_source_values.ts';
import { readCarriedTable } from './detection_state.ts';
import type { ValueChangeDetectionNode } from './detection_node.ts';
import { detectionSourceStatementRun } from './detection_source_query.ts';
import { identityCompiler } from './identity_compiler.ts';
import { initializeIdentity } from './identity_initialization.ts';
import { validateGroupNames } from './detection_columns.ts';
import { validateIdentityGroupNames } from './identity_evaluation.ts';
import {
  advanceValueChange,
  VALUE_CHANGE_COLUMNS as c,
  VALUE_CHANGE_STATE_KEY,
  valueChangeStateColumns,
} from './value_change_state.ts';

export const VALUE_CHANGE_TYPE = '@expr/value_change';

/**
 * Detection settings, the source projections its observation query selects,
 * and that query. The state stores the carried projections with each
 * identity.
 */
export interface ValueChangeNodeProps {
  value_change: ResolvedDetectionValueChange;
  projections: readonly SourceProjection[];
  /** The latest valid observation per identity, from {@link valueChangeObservations}. */
  observations: NodeQueryRun<BoundStatement>;
}

/** Passes the projections and the observations of `props` to `mark`. The detection is authored data. */
export function markValueChangeNodeProps(
  {
    projections,
    observations,
  }: MarkedFields<
    ValueChangeNodeProps,
    { value_change: 'skip'; projections: 'mark'; observations: 'mark' }
  >,
  mark: InternedMark,
): void {
  markSourceProjections(projections, mark);
  markNodeQueryRun(observations, mark, markStatement);
}

/** The changed rows of the advanced state. */
const VALUE_CHANGE_OUTPUT = queryTemplate('statement', { context: 'context' }, ({ context }, tq) =>
  tq.select({
    items: [SELECT_STAR],
    from: NODE_QUERY_SOURCE_RELATION,
    where: q.uncached.ident(c.output),
    context,
  }),
);

/** The node query of the changed rows, which every value change shares; a run passes its statement. */
const VALUE_CHANGE_OUTPUT_QUERY = boundStatementQuery();

/** The statement of {@link VALUE_CHANGE_OUTPUT_QUERY}, bound once with its root render context. */
const VALUE_CHANGE_OUTPUT_STATEMENT = q.cached.bind(VALUE_CHANGE_OUTPUT, {
  context: VALUE_CHANGE_OUTPUT_QUERY.renderContexts[0],
});

/**
 * The pipeline step that keeps the rows whose value changed. A kept
 * instance node (`kept`) passes an `InstanceStatement` of the module
 * statement, which plans later runs from its prepared form.
 */
export function valueChangeOutputRun(kept: boolean): NodeQueryRun<BoundStatement> {
  return {
    query: VALUE_CHANGE_OUTPUT_QUERY,
    arguments: statementOf(VALUE_CHANGE_OUTPUT_STATEMENT, kept),
  };
}

/**
 * The observation query of a definition: per identity, the latest valid
 * value with its source time, and the source projections. Built when the
 * instance node is constructed, with the statement bound once by `build`; a
 * kept instance node (`kept`) binds an `InstanceStatement`.
 */
export function valueChangeObservations(
  build: QueryBuilder,
  node: ValueChangeDetectionNode,
  projections: readonly SourceProjection[],
  dialect: QueryDialect,
  kept: boolean,
): NodeQueryRun<BoundStatement> {
  const { groupBy, observation } = node;
  return detectionSourceStatementRun(
    build,
    {
      relation: node.source.relation(dialect, build),
      items: groupBy.items.concat(...projectionSelect(projections), ...observation.items),
      where: observation.where,
      group_by: groupBy.clause,
    },
    'query',
    kept,
  ).run;
}

const valueChangeCompiler = identityCompiler<ValueChangeNodeProps>(
  VALUE_CHANGE_TYPE,
  async (
    { value_change: detection, projections, observations },
    { run, window, query, seedRange, initializationRange },
  ) => {
    const groupBy = validateIdentityGroupNames(detection);
    const carried = projectionNames(projections, 'carried');
    const transient = projections
      .filter((projection) => !projection.carried)
      .map((projection) => projection.name);
    validateGroupNames(groupBy, { columns: Object.values(c) }, 'value_change');
    const horizonMs = parseWorkflowDuration(detection.remember ?? '7d');
    const expression = nodeQueryExpression(observations);
    const prior = readCarriedTable({
      state: run.state,
      key: VALUE_CHANGE_STATE_KEY,
      subject: 'the latest value observations',
      requiredColumns: valueChangeStateColumns([...groupBy, ...carried]),
    });
    if (prior === null) {
      return initializeIdentity({
        range: seedRange(horizonMs),
        maxSourceRangeMs: initializationRange(detection.initialization, horizonMs),
        identity: recordEventId({
          value_change: detection,
          view_hash: workflowViewHash(run.instance.view),
        }),
        progress: run.progress,
        signal: run.signal,
        query: (range) => query(expression, range),
        merge: (seed, observations) =>
          advanceValueChange({
            prior: seed,
            observations,
            groupBy,
            carried,
            transient,
            cutoffMs: window.end - horizonMs,
            initializing: true,
            signal: run.signal,
          }),
      });
    }
    return advanceValueChange({
      prior,
      observations: await query(expression, window),
      groupBy,
      carried,
      transient,
      cutoffMs: window.end - horizonMs,
      initializing: false,
      signal: run.signal,
    });
  },
);
export default valueChangeCompiler;
