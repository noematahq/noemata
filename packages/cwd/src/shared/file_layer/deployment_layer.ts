import { DeploymentNotInitializedError } from '../deployment/deployment_errors.ts';
import type { DeploymentHistory } from '../deployment/deployment_history.ts';
import type { DeploymentRevisionSelector } from '../deployment/deployment_revision.ts';
import { isUnservedDotPath } from '../file_store/dot_path.ts';
import type { FileRead } from '../file_system/file.ts';
import type { RevisionReadResult } from '../working_directory/revision_working_directory.ts';
import { readWithListing } from './read_current.ts';
import {
  PUBLISHED_FILES,
  type DraftFileLayer,
  type FileLayer,
  type FileLayerListing,
  type FileScope,
} from './file_layer.ts';

/**
 * The revision a deployment layer serves: the head, a pinned revision, or
 * the revision a draft is materialized at. A draft without a tracked revision
 * uses the head.
 */
export type DeploymentLayerRevision = DeploymentRevisionSelector | { tracked: DraftFileLayer };

export interface DeploymentLayerOptions {
  history: DeploymentHistory;
  revision: DeploymentLayerRevision;
}

/**
 * The published files of a deployment. The token is the revision id. A
 * `latest` layer returns `'unchanged'` after reading only the head, and a
 * `tracked` layer after reading only the draft's revision. A pinned layer
 * returns `'unchanged'` for its own id without reading anything, because the
 * tree of a revision never changes. A deployment without a revision cannot be
 * listed. Every instance has a revision from initialization onwards.
 */
export class DeploymentLayer implements FileLayer {
  readonly id = 'deployment';
  readonly serves = PUBLISHED_FILES;
  private readonly history: DeploymentHistory;
  private readonly selector: DeploymentLayerRevision;

  constructor(options: DeploymentLayerOptions) {
    this.history = options.history;
    this.selector = options.revision;
  }

  /** The id of the revision the layer serves, or `null` for a deployment without a revision. */
  async revisionID(signal: AbortSignal): Promise<string | null> {
    if (typeof this.selector === 'object' && 'tracked' in this.selector) {
      const tracked = await this.selector.tracked.revision(signal);
      // Resolved as a pinned revision, so the history checks its schema version and deployment name.
      return this.history.revisionID(
        tracked === null ? 'latest' : { pinned: { id: tracked } },
        signal,
      );
    }
    return this.history.revisionID(this.selector, signal);
  }

  async list(
    scope: FileScope,
    known: string | null,
    signal: AbortSignal,
  ): Promise<'unchanged' | FileLayerListing> {
    if (
      typeof this.selector === 'object' &&
      'pinned' in this.selector &&
      known === this.selector.pinned.id
    ) {
      signal.throwIfAborted();
      return 'unchanged';
    }
    const id = await this.revisionID(signal);
    if (id === null) {
      throw new DeploymentNotInitializedError();
    }
    if (id === known) {
      return 'unchanged';
    }
    // A revision entry outside the published paths, such as a dot path published before they were excluded, is never listed.
    const served = {
      patterns: scope.patterns,
      exclude: [...scope.exclude, ...this.serves.exclude],
    };
    const { entries } = await this.history.tree(id, served, signal);
    return {
      tree: { entries: new Map([...entries].filter(([path]) => !isUnservedDotPath(path))) },
      token: id,
    };
  }

  read(entries: readonly FileRead[], signal: AbortSignal): Promise<RevisionReadResult[]> {
    return readWithListing(
      this,
      (entries, signal) => this.history.read(entries, signal),
      entries,
      signal,
    );
  }
}
