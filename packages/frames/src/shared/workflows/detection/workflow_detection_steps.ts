import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import type { WorkflowInstanceNode } from '../workflow_instance_node.ts';
import { DetectionStepNode } from './detection_instance_node.ts';
import { resolveObservedRoute, resolvedDetectionBase } from './observed_route.ts';

/**
 * The instance node of the detect step of `instance` under `dialect`, or
 * `null` for an execute of steps. The instance keeps the node, which the
 * first read for the dialect builds.
 */
export function detectStepOf(
  instance: WorkflowInstanceNode,
  dialect: QueryDialect,
): DetectionStepNode | null {
  return instance.detectStep(dialect, buildDetectStep);
}

function buildDetectStep(
  instance: WorkflowInstanceNode,
  dialect: QueryDialect,
): DetectionStepNode | null {
  const definition = instance.workflow.source;
  const { execute } = definition;
  if (!('detect' in execute)) {
    return null;
  }
  const { view } = instance;
  return new DetectionStepNode({
    definition,
    dialect,
    view: view.parameterized,
    observedRoute: resolveObservedRoute(
      resolvedDetectionBase(execute.detect),
      view.route === null ? null : { routes: view.route.descendants },
    ),
    stepIndex: 0,
  });
}
