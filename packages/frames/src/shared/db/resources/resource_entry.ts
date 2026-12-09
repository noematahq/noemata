import type { ResourceKind } from '@noemata/db/resources/db_resource.ts';
import type { ResourceCatalogDefinition } from '@noemata/frames-schema/catalog/catalog_rows.ts';
import type { FileFrame } from '../../store/file_frame.ts';

/** A resolved entry from a workspace resources file. */
export interface ResourceEntry {
  /** `<workspace path>#<key>`, the resource reference used by the ledger. */
  ref: string;
  /** The entry's key in the resources file. */
  name: string;
  /** Workspace path of the resources file. */
  path: string;
  /** The frame and route hosting the resources file. */
  fileFrame: FileFrame;
  /** Whether the resources file is in a local directory. */
  local: boolean;
  /** The resource kind, `inline_view`, or `table` for a table declaration. */
  kind: ResourceKind | 'inline_view' | 'table';
  /**
   * Alias of a table in the host frame's view, the name an inline view
   * defines, or the name of a declared table, qualified with its database
   * when the declaration names one.
   */
  table: string;
  /** Whether the deployment installs the resource. */
  enabled: boolean;
  /** Whether publication can serve the revision before installation finishes. */
  async: boolean;
  /**
   * Frame IDs of the frames whose views import the file's host frame, directly
   * or through other imports, with the host frame itself, sorted.
   */
  importers: string[];
  /** The entry after its template and `.overrides.json` apply, with resource expressions evaluated. */
  definition: ResourceCatalogDefinition;
}

export interface ResourceListing {
  entries: ResourceEntry[];
  /** Errors grouped by resources file path. Entries that fail to resolve are omitted. */
  errors: Map<string, Error[]>;
}
