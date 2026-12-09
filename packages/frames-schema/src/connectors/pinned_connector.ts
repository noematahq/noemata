import type { JSONSchemaObjectType } from '@noemata/tinyschema';
import type { ConnectorDefinition } from './connectors_file_definition.ts';

/**
 * A connector resolved from its connectors file and pinned beside a workflow
 * definition. A run invokes the pinned connector, not the live file.
 */
export interface PinnedConnector extends ConnectorDefinition {
  /** Workspace path of the connectors file. */
  path: string;
  /** File that declares the execute expression, including a template library. */
  source_path: string;
  enabled: boolean;
  /** Configuration parameter schema of the template; an empty object schema for an inline entry. */
  parameters: JSONSchemaObjectType;
  /** Configuration parameter values as authored in the connectors file, bound at invocation. */
  params: Record<string, unknown>;
}
