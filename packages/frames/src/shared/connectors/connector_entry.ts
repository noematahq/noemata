import type { PinnedConnector } from '@noemata/frames-schema/connectors/pinned_connector.ts';
import type { FileFrame } from '../store/file_frame.ts';
import type { ConnectorDefinitionNode } from './connector_definition_node.ts';
import type { ParameterizedConnectorDefinitionNode } from './parameterized_connector_definition_node.ts';

/** A resolved entry from a workspace connectors file. */
export interface ConnectorEntry {
  /** `<workspace path>#<key>`, the ref workflows invoke. */
  ref: string;
  /** The entry's key in the connectors file. */
  name: string;
  /** Workspace path of the connectors file. */
  path: string;
  /** The frame and route hosting the connectors file, or `null` when no frame hosts it. */
  fileFrame: FileFrame | null;
  /** Whether the connectors file is in a local directory. */
  local: boolean;
  /** The template the entry uses, or `null` for an inline definition. */
  template: string | null;
  description: string | null;
  enabled: boolean;
  /** The connector the entry resolves to. */
  definition: PinnedConnector;
}

export interface ConnectorListing {
  entries: ConnectorEntry[];
  /** Errors grouped by connectors file path. Entries that fail to resolve are omitted. */
  errors: Map<string, Error[]>;
}

/**
 * One entry of a connectors file, resolved to the connector it defines. The
 * store keeps one per entry of a loaded connectors file, and every workflow
 * that pins the connector holds that entry, so the runs of those workflows
 * read the values its nodes keep.
 */
export interface ResolvedConnectorEntry {
  key: string;
  /** The normalized template ref, or `null` for an inline definition. */
  template: string | null;
  /** The serialized connector, which a resolved workflow definition pins. */
  connector: PinnedConnector;
  /**
   * The definition node of the body a call executes: the entry's own node,
   * or the body node of the template it uses. It keeps the prepared `input`
   * schema.
   */
  body: ConnectorDefinitionNode;
  /**
   * The `partial` template the entry uses, which keeps the prepared
   * parameter schema. `null` for an inline definition and for a use of a
   * `reference` template, which take no configuration parameters.
   */
  parameterized: ParameterizedConnectorDefinitionNode | null;
}
