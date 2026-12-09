import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { escapePointerSegment } from '@noemata/cwd/json';
import { parseConnectorRef } from '@noemata/frames-schema/connectors/connector_ref.ts';
import type { PinnedConnector } from '@noemata/frames-schema/connectors/pinned_connector.ts';
import type { WorkflowDefinition } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import { WorkflowNode, type WorkflowNodeFiles } from '../../workflows/workflow_node.ts';
import { WorkflowDefinitionNode } from '../../workflows/workflow_definition_node.ts';
import { workflowName } from '../../workflows/workflow_ref.ts';
import { ConnectorDefinitionNode } from '../connector_definition_node.ts';
import type { ResolvedConnectorEntry } from '../connector_entry.ts';
import { ParameterizedConnectorDefinitionNode } from '../parameterized_connector_definition_node.ts';
import { TEST_NODE_HOST } from '../../testing/test_node_host.ts';

/**
 * The resolved entry of the pinned connector `connector` at `ref`, for a test
 * that pins a connector without a store. The entry holds a body node and a
 * `partial` template node built from the pinned connector, so a call
 * validates against the connector's own `parameters` and `input` schemas.
 */
function pinnedConnectorEntry(ref: string, connector: PinnedConnector): ResolvedConnectorEntry {
  const key = parseConnectorRef(ref)?.name ?? ref;
  const body = new ConnectorDefinitionNode(key, `/connectors/${key}`, connector);
  return {
    key,
    template: null,
    connector,
    body,
    parameterized: new ParameterizedConnectorDefinitionNode(
      key,
      { parameters: connector.parameters, template: connector },
      body,
    ),
  };
}

/**
 * The resolved workflow of `definition` with a new definition node for its
 * execute, as `WorkflowNode.of` builds it, and a
 * {@link pinnedConnectorEntry} for each connector that the definition pins in
 * `connector_sources`.
 */
export function workflowNodeWithConnectors(
  definition: WorkflowDefinition,
  source: Omit<WorkflowNodeFiles, 'connectors'>,
): WorkflowNode {
  const name = workflowName(source.ref);
  const node = new WorkflowDefinitionNode(
    name,
    `/workflows/${escapePointerSegment(name)}`,
    definition,
    null,
    testInterning.cached,
  );
  return new WorkflowNode(
    definition,
    node,
    {
      ...source,
      connectors: new Map(
        Object.entries(definition.connector_sources ?? {}).map(([ref, connector]) => [
          ref,
          pinnedConnectorEntry(ref, connector),
        ]),
      ),
    },
    TEST_NODE_HOST,
  );
}
