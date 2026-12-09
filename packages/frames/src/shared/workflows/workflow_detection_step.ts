import type { QueryBuilder } from '@noemata/sql/query_node.ts';
import type { DetectionDefinition } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import { detectionNode, detectionParts, type DetectionNode } from './detection/detection_node.ts';
import {
  detectionSettings,
  runtimeSettingsUnder,
  type DetectionSettings,
} from './detection/detection_runtime_settings.ts';
import type { DefinitionDetection, WorkflowDefinitionNode } from './workflow_definition_node.ts';
import { WorkflowInvocationNode } from './workflow_invocation_node.ts';

/**
 * The lowered detection of the workflow that `workflow` defines: the
 * detection node, with the runtime settings that the definition or the params
 * of the invocation fix and the parts those settings fix. `null` for an
 * execute of steps. The first read lowers the detection, and the definition
 * node and the invocation keep the results: every use of a template reads the
 * detection node of the template's definition node, and an invocation keeps
 * the settings that read a param of its use.
 */
export function workflowDetectionStep(
  workflow: WorkflowDefinitionNode | WorkflowInvocationNode,
): DefinitionDetection | null {
  return workflow instanceof WorkflowInvocationNode
    ? workflow.detectionStep(invocationDetection)
    : workflow.detectionStep(lowerDetection);
}

const NO_PARAMS: Readonly<Record<string, unknown>> = {};

/**
 * The node of `detection` and its settings without template parameter
 * values. The settings resolve when none of them holds an expression, and
 * are then the same under every set of parameter values.
 */
function lowerDetection(detection: DetectionDefinition, build: QueryBuilder): DefinitionDetection {
  let node: DetectionNode;
  let settings: DetectionSettings;
  try {
    node = detectionNode(build, detection);
    settings = detectionSettings(detection, NO_PARAMS);
  } catch (error) {
    return { error };
  }
  return withParts(build, node, settings);
}

/**
 * The detection of the template of `invocation` under the params of the
 * invocation. The template's definition node keeps the detection node and the
 * runtime settings, so an invocation only applies its params to them. When
 * the definition node resolved the settings, or no param resolves them, the
 * value is that node's.
 */
function invocationDetection(invocation: WorkflowInvocationNode): DefinitionDetection | null {
  const { definition } = invocation.template;
  const shared = definition.detectionStep(lowerDetection);
  const { execute } = definition;
  if (
    shared === null ||
    'error' in shared ||
    !('perRun' in shared.settings) ||
    !('detect' in execute)
  ) {
    return shared;
  }
  let settings: DetectionSettings;
  try {
    settings = runtimeSettingsUnder(execute.detect, shared.settings.perRun, invocation.params);
  } catch (error) {
    return { error };
  }
  return 'perRun' in settings ? shared : withParts(invocation.build, shared.node, settings);
}

/**
 * The detection of `node` under `settings`, with the parts that resolved
 * settings fix, built with `build`, the builders of the workflow's definition.
 */
function withParts(
  build: QueryBuilder,
  node: DetectionNode,
  settings: DetectionSettings,
): DefinitionDetection {
  if ('perRun' in settings) {
    return { node, settings };
  }
  try {
    return {
      node,
      settings: {
        resolved: settings.resolved,
        parts: detectionParts(build, node, settings.resolved),
      },
    };
  } catch (error) {
    return { node, settings: { error } };
  }
}
