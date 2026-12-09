import { lowerThen } from '@noemata/frames-schema/workflows/workflow_then.ts';
import {
  normalizeWorkflowExecute,
  type WorkflowDefinition,
} from '@noemata/frames-schema/workflows/workflow_definition.ts';
import { normalizeSecretPath } from '@noemata/frames-store/secret_path.ts';
import { analyzeFragments } from '../document/fragment_analysis.ts';
import { workflowBranches, withoutWorkflowBranches } from './workflow_branches.ts';
import {
  executionConnectors,
  reachableHelperBodies,
  templateSourcesOf,
} from './workflow_connector_calls.ts';

/**
 * Collect static secret references from the execution, its pinned
 * connectors, and the helper templates either of them reaches.
 */
export function workflowSecretPaths(
  definition: WorkflowDefinition,
  rootPath: string,
  scope: 'all' | 'execution' = 'all',
): string[] {
  const execute = withoutWorkflowBranches(normalizeWorkflowExecute(definition.execute));
  const inputs = [
    execute,
    ...(scope === 'execution' ? [] : Object.values(workflowBranches(definition)).map(lowerThen)),
  ];
  const connectors = Object.values(
    scope === 'execution'
      ? (executionConnectors(definition, rootPath) ?? {})
      : (definition.connector_sources ?? {}),
  ).flatMap((connector) => [connector.execute, connector.params]);
  // Parameter schemas contain literal defaults, not executable expressions.
  const bodies = reachableHelperBodies(
    [...inputs, ...connectors],
    rootPath,
    templateSourcesOf(definition),
  );
  const paths = new Set<string>();
  for (const { key, input, dataDepth } of analyzeFragments([
    inputs,
    bodies,
    connectors,
  ]).occurrences()) {
    if (dataDepth === 0 && key === '@expr/secret' && typeof input === 'string') {
      paths.add(normalizeSecretPath(input));
    }
  }
  return [...paths].sort();
}
