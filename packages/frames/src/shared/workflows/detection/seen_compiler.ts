import type { InternedMark, MarkedFields, MarkedVariants } from '@noemata/sql/interned_mark.ts';
import { type Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import { expr } from '@noemata/frames-schema/blocks/expression.ts';
import type {
  ResolvedDetectionAppears,
  ResolvedDetectionDisappears,
} from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import { constantSource } from '../../blocks/runtime/expressions/expression_source.ts';
import type { SetStepStateProps } from '../runtime/set_step_state_compiler.ts';
import { recordEventId } from '../records/record_ids.ts';
import { workflowViewHash } from '../workflow_view_hash.ts';
import {
  markNodeQueryRun,
  nodeQueryExpression,
  type BoundStatement,
  type NodeQueryRun,
} from '../../blocks/nodes/expressions/query/node_query.ts';
import { markStatement } from '../../db/instance_statement.ts';
import {
  markSourceProjections,
  projectionNames,
  type SourceProjection,
} from './detection_source_values.ts';
import { readCarriedTable } from './detection_state.ts';
import { TableStateStaging } from './table_state_staging.ts';
import {
  seenHorizon,
  validateDisappearsGrace,
  validateIdentityGroupNames,
} from './identity_evaluation.ts';
import { seenSeedRows, type SeenStatements } from './seen_query.ts';
import { SEEN_STATE_KEY, seenStateColumns } from './seen_state.ts';
import { initializeSeen } from './seen_initialization.ts';
import { identityCompiler } from './identity_compiler.ts';

/** Workflow-only node advancing the carried seen set. */
export const SEEN_TYPE = '@expr/seen';
type SeenDetectionProps =
  { appears: ResolvedDetectionAppears } | { disappears: ResolvedDetectionDisappears };
/** The source projections, the sightings and the instance node's statements of a seen stage. */
interface SeenStageFields {
  projections: readonly SourceProjection[];
  /** The sightings evaluation over the authored source. */
  sightings: NodeQueryRun<BoundStatement>;
  statements: SeenStatements;
}

/**
 * Detection settings, source projections, and the instance node's
 * statements. The seen set stores carried projections with each identity.
 */
export type SeenNodeProps = SeenDetectionProps & SeenStageFields;

/**
 * Passes the projections, the sightings and the statements of `props` to
 * `mark`. The statements are the instance node that built the stage. The
 * detection is authored data.
 */
export function markSeenNodeProps(
  {
    projections,
    sightings,
    statements,
  }: MarkedFields<SeenStageFields, { projections: 'mark'; sightings: 'mark'; statements: 'mark' }> &
    MarkedVariants<SeenDetectionProps, { appears: 'skip'; disappears: 'skip' }>,
  mark: InternedMark,
): void {
  markSourceProjections(projections, mark);
  markNodeQueryRun(sightings, mark, markStatement);
  mark.value(statements);
}

/** Stages the persisted seen set and preserves columns used to select output rows. */
export function seenStateStaging(identityColumns: readonly string[]): SetStepStateProps {
  return new TableStateStaging(SEEN_STATE_KEY, seenStateColumns(identityColumns));
}

const seenCompiler = identityCompiler<SeenNodeProps>(
  SEEN_TYPE,
  async (props, { run, window, intervalMs, query, seedRange, initializationRange }) => {
    const { projections, sightings: sightingsQuery, statements, ...identity } = props;
    const detection = 'appears' in identity ? identity.appears : identity.disappears;
    const groupBy = validateIdentityGroupNames(detection);
    const identityColumns = [...groupBy, ...projectionNames(projections, 'carried')];
    const horizon = seenHorizon(
      'appears' in identity ? identity.appears.remember : identity.disappears.forget,
    );
    if ('disappears' in identity) {
      validateDisappearsGrace(identity.disappears, intervalMs);
    }
    const sightings = nodeQueryExpression(sightingsQuery);
    const prior = readCarriedTable({
      state: run.state,
      key: SEEN_STATE_KEY,
      subject: "the seen set's table",
      requiredColumns: seenStateColumns(identityColumns),
    });
    const pipelineType: string = '@expr/pipeline';
    if (prior === null) {
      const horizonMs =
        'occurrences' in horizon ? horizon.occurrences * intervalMs : horizon.durationMs;
      const seed = await initializeSeen({
        range: seedRange(horizonMs),
        maxSourceRangeMs: initializationRange(detection.initialization, horizonMs),
        identity: recordEventId({
          detection: identity,
          view_hash: workflowViewHash(run.instance.view),
        }),
        groupBy,
        progress: run.progress,
        signal: run.signal,
        query: (range) =>
          query(
            {
              [pipelineType]: [sightings, nodeQueryExpression(statements.seed(window.end))],
            } as Expression,
            range,
          ),
      });
      // The statements that read the seen set plan one schema for the seed's rows and the advance's.
      return seenSeedRows(seed, 'appears' in identity ? 'appears' : 'disappears');
    }
    return query(
      {
        [pipelineType]: [
          sightings,
          nodeQueryExpression(
            statements.advance(window.end, expr('@expr/raw', constantSource(prior))),
          ),
        ],
      } as Expression,
      window,
    );
  },
);
export default seenCompiler;
