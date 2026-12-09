import type { InternedMark } from '@noemata/sql/interned_mark.ts';
import type { InstalledResources } from '@noemata/db/resources/installed_resources.ts';
import { QueryObjectNode } from '@noemata/sql/query_object_node.ts';

/**
 * The installed resources one discovery read for a physical table. Each read
 * constructs a new node, so a view bound over the node is bound again after
 * the table is read again.
 */
export class InstalledResourcesNode extends QueryObjectNode<
  'installed_resources',
  InstalledResources
> {
  constructor(resources: InstalledResources) {
    super('installed_resources', resources);
  }

  /** Passes the installed resources, whose definitions hold the nodes of their expressions, to `mark`. */
  override markInterned(mark: InternedMark): void {
    mark.value(this.body);
  }
}
