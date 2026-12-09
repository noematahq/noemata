import { clickhouseDialect } from '@noemata/clickhouse-sql/dialect.ts';
import { q, type QueryNode } from '@noemata/sql/query_node.ts';
import { QueryNodeBase } from '@noemata/sql/query_node_base.ts';
import type { QueryInterningTable } from '@noemata/sql/query_interning_table.ts';
import type { KeptStatement } from '@noemata/sql/kept_statement.ts';
import { expr } from '@noemata/frames-schema/blocks/expression.ts';
import type { ResolvedDetectionDefinition } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import { constantSource } from '../../../blocks/runtime/expressions/expression_source.ts';
import { bindMockStatement } from '../../../blocks/nodes/testing/create_mock_db_runtime.ts';
import {
  nodeQueryRun,
  StructuredNodeQueryNode,
  type NodeQueryStep,
} from '../../../blocks/nodes/expressions/query/node_query.ts';
import type { PlanDriver } from '../../../db/engine_plan.ts';
import { ExecutionRegions } from '../../../db/execution_regions.ts';
import { InstanceStatement, statementQuery } from '../../../db/instance_statement.ts';
import { compiledStatementOf } from '../../../db/testing/compiled_statement.ts';
import { preparedStatementOf } from '../../../db/testing/prepared_statement.ts';
import { stepStatement } from '../../../testing/node_query_sql.ts';
import type { ParameterizedViewNode } from '../../../view/model/parameterized_view_node.ts';
import { levelComparatorParameters } from '../alert_level_case.ts';
import { AlertMachine } from '../alert_machine.ts';
import { alertTransitionParameters, alertTransitionStatement } from '../alert_transition_query.ts';
import type { DetectionEmits } from '../detection_emit_projection.ts';
import { detectionInstanceNode, type DetectionInstanceNode } from '../detection_instance_node.ts';
import { detectionNode, detectionParts } from '../detection_node.ts';

/** The input table of a statement, which a statement reads by name only. */
export const INPUT = expr('@expr/raw', constantSource(null));

const DRIVER: PlanDriver = {
  queryDialect: clickhouseDialect,
  render: (node, options) => clickhouseDialect.render(node, options),
  bind: bindMockStatement,
};

/** The occurrence and the workflow of the runs whose statements a test keeps. */
export const RUN = {
  occurrence: { ms: Date.UTC(2026, 7, 30, 12), iso: '2026-08-30T12:00:00.000Z' },
  workflowRef: '@frames/wf.workflows.json#detector',
};

/**
 * The parameter values a kept statement compiles with: those of a transition
 * run of {@link RUN} whose levels have no condition. The values do not
 * change the kept statement.
 */
const KEPT_PARAMETERS = alertTransitionParameters(
  { ...RUN, hold: false },
  levelComparatorParameters({}),
);

/** The statements of one detection, by family. */
export type Statements = Record<string, QueryNode>;

/** The statement of the node query or run `step`, bound with its render contexts. */
export function stepQuery(step: NodeQueryStep): QueryNode {
  const run = nodeQueryRun(step);
  return statementQuery(stepStatement(run, run.query.renderContexts));
}

/** The statement of each emit of a bound emit site, by its index. */
function emitStatements(emits: DetectionEmits): QueryNode[] {
  if (!('bound' in emits)) {
    throw new TypeError('expected a bound emit site');
  }
  return emits.bound.prepared.map((emit) => statementQuery(emit.arguments));
}

/** The transition of each kind of run, and the state and output projections, of `machine`. */
function machineStatements(machine: AlertMachine, prefix: string): Statements {
  const transition = (hold: boolean) => {
    const run = machine.transition({ evaluation: INPUT, state: INPUT, hold, ...RUN });
    return statementQuery(alertTransitionStatement(run.arguments.machine, run.arguments));
  };
  return {
    [`${prefix}transition`]: transition(false),
    [`${prefix}held`]: transition(true),
    [`${prefix}state`]: statementQuery(machine.stateProjection(INPUT).arguments),
    [`${prefix}output`]: statementQuery(machine.outputProjection(INPUT).arguments),
  };
}

/**
 * The statements of the stages `stages`: each node query and run, each
 * alert machine's statements, and the statements of each bound emit site,
 * named by `prefix`, kind and order of discovery. The walk descends into
 * plain objects and arrays and skips query nodes and other class instances.
 */
export function stageStatements(stages: unknown, prefix = ''): Statements {
  const statements: Statements = {};
  const counts = { query: 0, machine: 0, emit: 0 };
  const seen = new Set<unknown>();
  const visit = (value: unknown): void => {
    if (typeof value !== 'object' || value === null || seen.has(value)) {
      return;
    }
    seen.add(value);
    if (value instanceof StructuredNodeQueryNode) {
      statements[`${prefix}query ${counts.query++}`] = stepQuery(value);
      return;
    }
    if (value instanceof AlertMachine) {
      Object.assign(statements, machineStatements(value, `${prefix}machine ${counts.machine++} `));
      return;
    }
    if (value instanceof QueryNodeBase) {
      return;
    }
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (Object.getPrototypeOf(value) !== Object.prototype) {
      return;
    }
    if ('query' in value && value.query instanceof StructuredNodeQueryNode) {
      statements[`${prefix}query ${counts.query++}`] = stepQuery(value as NodeQueryStep);
      return;
    }
    if ('bound' in value && typeof value.bound === 'object' && value.bound !== null) {
      const site = counts.emit++;
      emitStatements(value as DetectionEmits).forEach((statement, index) => {
        statements[`${prefix}emit ${site}.${index}`] = statement;
      });
      return;
    }
    if ('machine' in value && value.machine instanceof AlertMachine) {
      visit(value.machine);
    }
    Object.values(value).forEach(visit);
  };
  visit(stages);
  return statements;
}

/**
 * The instance node of `detection` on `view`, built with uncached builders.
 * `kept` is whether the detect step keeps the node across runs
 * (`DetectionInstanceBody.kept`); by default the node is one a run builds.
 */
export function instanceOf(
  detection: ResolvedDetectionDefinition,
  view: ParameterizedViewNode,
  kept = false,
): DetectionInstanceNode {
  const build = q.uncached;
  const node = detectionNode(build, detection);
  return detectionInstanceNode(
    build,
    node,
    detection,
    detectionParts(build, node, detection),
    { dialect: clickhouseDialect, view, observedRoute: null, stepIndex: 0 },
    kept,
  );
}

/**
 * Whether the statement of each node query run of `stages` is an
 * `InstanceStatement`, named by order of discovery. The walk descends into
 * plain objects and arrays as {@link stageStatements} does, and skips the
 * alert machines and the bound emit sites.
 */
export function stageInstanceStatements(stages: unknown): Record<string, boolean> {
  const statements: Record<string, boolean> = {};
  let count = 0;
  const seen = new Set<unknown>();
  const visit = (value: unknown): void => {
    if (typeof value !== 'object' || value === null || seen.has(value)) {
      return;
    }
    seen.add(value);
    if (value instanceof StructuredNodeQueryNode) {
      statements[`query ${count++}`] = isInstanceStatement(value);
      return;
    }
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (Object.getPrototypeOf(value) !== Object.prototype || 'bound' in value) {
      return;
    }
    if ('query' in value && value.query instanceof StructuredNodeQueryNode) {
      statements[`query ${count++}`] = isInstanceStatement(value as NodeQueryStep);
      return;
    }
    Object.values(value).forEach(visit);
  };
  visit(stages);
  return statements;
}

/** Whether the statement that a run of `step` binds is an `InstanceStatement`. */
export function isInstanceStatement(step: NodeQueryStep): boolean {
  const run = nodeQueryRun(step);
  return run.query.bindStatement(run.query.renderContexts, run) instanceof InstanceStatement;
}

/** The kept statement that `node` composes to in the kept region of `table`. */
function kept(
  node: QueryNode,
  table: QueryInterningTable,
  regions: ExecutionRegions,
): KeptStatement {
  return preparedStatementOf(DRIVER, compiledStatementOf(node, KEPT_PARAMETERS, table), regions)
    .kept;
}

/**
 * The number of distinct kept statements of each family over the statements
 * `statements` of each of `detections`.
 */
export function keptShapes<D>(
  detections: readonly D[],
  statements: (detection: D) => Statements,
): Record<string, number> {
  using table = q.table();
  const regions = new ExecutionRegions();
  try {
    const families = new Map<string, Set<KeptStatement>>();
    for (const detection of detections) {
      for (const [family, node] of Object.entries(statements(detection))) {
        const family$ = families.get(family) ?? new Set();
        family$.add(kept(node, table, regions));
        families.set(family, family$);
      }
    }
    return Object.fromEntries(
      [...families]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([family, kept$]) => [family, kept$.size]),
    );
  } finally {
    regions[Symbol.dispose]();
  }
}
