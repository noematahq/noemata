import type { ConnectorListing } from '../connectors/connector_entry.ts';
import type { ResourceListing } from '../db/resources/resource_entry.ts';
import type { WorkflowListing } from '../workflows/workflow_entry.ts';
import type { SecretListing } from '../secrets/secret_entry.ts';
import type { TemplateListing } from '../templates/template_entry.ts';
import type { FileFrame } from '../store/file_frame.ts';
import type { DescendantFrameRoute } from '../store/route_trie.ts';
import type { CatalogFilter } from './catalog_filter.ts';
import type { CatalogPlan } from './catalog_planner.ts';
import type { ObjectKind } from './object_keys.ts';

/** Lists workflow, resource, connector, and secret declarations, plus templates, in a workspace. */
export interface WorkspaceCatalogs {
  listWorkflows(filter: CatalogFilter): Promise<WorkflowListing>;
  listResources(filter: CatalogFilter): Promise<ResourceListing>;
  listConnectors(filter: CatalogFilter): Promise<ConnectorListing>;
  listSecrets(filter: CatalogFilter, signal: AbortSignal): Promise<SecretListing>;
  listTemplates(filter: CatalogFilter): Promise<TemplateListing>;
  /** The frame and route hosting `path`, or `null` when no frame hosts it. */
  fileFrameOf(path: string): FileFrame | null;
  /**
   * Descendant frame routes of `frameDocumentId` that bind parameters, with each
   * route's parameter columns. Empty for a frame id outside the route tree.
   */
  descendantRoutesOf(frameDocumentId: string): readonly DescendantFrameRoute[];
  /**
   * The objects of `kind` in the selected files that a publication of the
   * draft adds or modifies, and the files it cannot compare.
   */
  planChanges(kind: ObjectKind, filter: CatalogFilter, signal: AbortSignal): Promise<CatalogPlan>;
  /**
   * Calls `onChange` after each update that changes a workspace file. Returns
   * a function that removes the listener.
   */
  subscribe(onChange: () => void): () => void;
}
