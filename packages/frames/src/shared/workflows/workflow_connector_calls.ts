import type { PinnedConnector } from '@noemata/frames-schema/connectors/pinned_connector.ts';
import type { TemplatesDefinition } from '@noemata/frames-schema/templates/templates_definition.ts';
import {
  normalizeWorkflowExecute,
  type WorkflowDefinition,
} from '@noemata/frames-schema/workflows/workflow_definition.ts';
import { visitConnectorCalls } from '../templates/walk_use_refs.ts';
import { withoutWorkflowBranches } from './workflow_branches.ts';
import {
  workflowTemplateDependenciesFromSources,
  type WorkflowTemplateDependencies,
} from './workflow_template_dependencies.ts';

/** Template sources keyed by file id, as a workflow definition pins them. */
export type TemplateSources = ReadonlyMap<string, TemplatesDefinition | undefined>;

/** The template sources a definition pins, keyed by file id. */
export function templateSourcesOf(
  definition: WorkflowDefinition,
): Map<string, TemplatesDefinition> {
  return new Map(
    (definition.template_sources ?? []).map(({ file_id, templates }) => [file_id, templates]),
  );
}

/**
 * The connector refs `@expr/connect` calls in `values` name, sorted. The refs
 * are read as written: materialization already resolved them to
 * `@frames/<path>.connectors.json#<name>`.
 */
export function connectorRefsIn(values: readonly unknown[]): string[] {
  const refs = new Set<string>();
  for (const value of values) {
    visitConnectorCalls(value, (ref) => refs.add(ref));
  }
  return [...refs].sort();
}

/** The bodies of the helper templates `roots` reach through `@expr/use`. */
export function reachableHelperBodies(
  roots: readonly unknown[],
  rootPath: string,
  sources: TemplateSources,
): unknown[] {
  return Object.values(workflowTemplateDependenciesFromSources(roots, rootPath, sources)).map(
    (template) => ('reference' in template ? template.reference : template.partial.template),
  );
}

/** The connector refs `roots` and the helper templates they reach call. */
export function reachableConnectorRefs(
  roots: readonly unknown[],
  rootPath: string,
  sources: TemplateSources,
): string[] {
  return connectorRefsIn([...roots, ...reachableHelperBodies(roots, rootPath, sources)]);
}

/**
 * The pinned connectors the execution reaches outside its branches: through
 * its steps, the helper templates they use, and the bodies and configuration
 * of the connectors they call. The workflow hash and the execution-scope
 * secret scan read this set.
 */
export function executionConnectors(
  definition: WorkflowDefinition,
  rootPath: string,
): Record<string, PinnedConnector> | undefined {
  const pinned = definition.connector_sources;
  if (pinned === undefined) {
    return undefined;
  }
  const sources = templateSourcesOf(definition);
  const execute = withoutWorkflowBranches(normalizeWorkflowExecute(definition.execute));
  const reached: Record<string, PinnedConnector> = {};
  const queue = reachableConnectorRefs([execute], rootPath, sources);
  while (queue.length > 0) {
    const ref = queue.shift()!;
    const connector = pinned[ref];
    if (connector === undefined || ref in reached) {
      continue;
    }
    reached[ref] = connector;
    queue.push(
      ...reachableConnectorRefs([connector.execute, connector.params], connector.path, sources),
    );
  }
  return Object.keys(reached).length === 0 ? undefined : reached;
}

/**
 * The helper templates the bodies and configuration of `connectors` reach,
 * for the workflow hash. Pass the connectors the execution reaches so
 * branch-only dependencies stay excluded.
 */
export function connectorTemplateDependencies(
  definition: WorkflowDefinition,
  connectors: Readonly<Record<string, PinnedConnector>> | undefined,
): WorkflowTemplateDependencies {
  const sources = templateSourcesOf(definition);
  const dependencies: WorkflowTemplateDependencies = {};
  for (const connector of Object.values(connectors ?? {})) {
    Object.assign(
      dependencies,
      workflowTemplateDependenciesFromSources(
        [connector.execute, connector.params],
        connector.path,
        sources,
      ),
    );
  }
  return dependencies;
}
