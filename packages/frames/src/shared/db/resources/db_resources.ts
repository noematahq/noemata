import type { InstalledResourcesNode } from './installed_resources_node.ts';

/**
 * Returns the node of the latest discovery of the physical table used by a
 * view binding, or `undefined` when nothing is known about the table.
 */
export type DBResources = (table: string) => InstalledResourcesNode | undefined;
