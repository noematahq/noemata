import { coalesceByKey } from '@noemata/std/coalesce_by_key.ts';
import { withAbort } from '@noemata/std/abort.ts';
import {
  areaScope,
  DEFAULT_FILE_STORE_AREAS,
  DEPLOYMENT_REVISIONS_AREA,
} from '../file_store/file_store_areas.ts';
import { ALL_FILES, type FileLayer, type FileScope } from '../file_layer/file_layer.ts';
import type { Tree } from '../file_layer/tree.ts';
import { withHash } from '../file_system/file_hash.ts';
import type { File, FileEntry } from '../file_system/file.ts';
import { textContents } from '../file_system/file_contents.ts';
import { isUnservedDotPath } from '../file_store/dot_path.ts';
import {
  FileNotFoundError,
  StaleContentError,
  UnservedPathError,
} from '../file_system/file_errors.ts';
import type { FileWriteOptions } from '../file_system/file_operation.ts';
import { createPathMatcher } from '../file_system/path_pattern.ts';
import { contentKey } from '../layered/file_content_cache.ts';
import { LayeredWorkingDirectory } from '../layered/layered_working_directory.ts';
import type { RevisionReadResult } from '../working_directory/revision_working_directory.ts';
import {
  DEPLOYMENT_HEAD_PATH,
  DEPLOYMENT_REVISIONS_DIR,
  deploymentRevisionPath,
} from './deployment_paths.ts';
import type { DeploymentPlan } from './deployment_plan.ts';
import { SERVED_SCHEMA_VERSIONS, servesSchemaVersion } from './deployment_schema_version.ts';
import type {
  DeploymentRevision,
  DeploymentRevisionSelector,
  DeploymentSnapshot,
  DeploymentTreeEntry,
} from './deployment_revision.ts';
import {
  DeploymentContentMismatchError,
  DeploymentHeadExistsError,
  DeploymentNameMismatchError,
  StaleDeploymentError,
  UnsupportedSchemaVersionError,
} from './deployment_errors.ts';
import type { RevisionTreeStore } from './revision_tree_store.ts';

/**
 * What the head file holds: the serving revision's id, the deployment it was
 * published to, and the revision's `schema_version` and
 * `required_noemata_version`.
 */
type DeploymentHead = Pick<
  DeploymentRevision,
  'id' | 'schema_version' | 'required_noemata_version' | 'deployment_name'
>;

const headFile = (revision: DeploymentRevision) =>
  withHash({
    path: DEPLOYMENT_HEAD_PATH,
    contents: {
      string: JSON.stringify({
        id: revision.id,
        schema_version: revision.schema_version,
        required_noemata_version: revision.required_noemata_version,
        deployment_name: revision.deployment_name,
      } satisfies DeploymentHead),
    },
  });

const parseHead = (head: File): DeploymentHead => JSON.parse(textContents(head.contents));

/**
 * Controls which schema versions a {@link DeploymentHistory} can read. `serving`
 * accepts versions in this build's served range. `publishing` also accepts
 * versions below that range so callers can replace the head or copy its files
 * to a checkout by hash without interpreting them. Both modes reject versions
 * above the newest served version.
 */
export type DeploymentHistoryReads = 'serving' | 'publishing';

/** Throws {@link UnsupportedSchemaVersionError} when `reads` rejects the revision's `schema_version`. */
function assertReadable(revision: DeploymentHead, reads: DeploymentHistoryReads) {
  const replaceable =
    reads === 'publishing' && revision.schema_version < SERVED_SCHEMA_VERSIONS.oldest;
  if (!replaceable && !servesSchemaVersion(revision.schema_version)) {
    throw new UnsupportedSchemaVersionError(
      revision.id,
      revision.schema_version,
      revision.required_noemata_version ?? null,
    );
  }
}

export interface DeploymentHistoryOptions {
  /** Name of the deployment. Revisions with a different name are refused. */
  deployment: string;
  /** Whether the history is read to serve the deployment or to publish to it. */
  reads: DeploymentHistoryReads;
  /** The layers that serve the deployment areas: the head as a coordinator value, the revision files as files. */
  layers: readonly FileLayer[];
  /** Holds the tree and the contents of every revision. */
  trees: RevisionTreeStore;
  /** Ends the reads in flight. */
  signal: AbortSignal;
}

/** Number of revision trees retained: the served revision, a pinned revision, and revisions around a head move. */
const RETAINED_TREES = 4;

/**
 * Immutable revision files and the head that names the serving one. The head
 * is read by path on every read. The history retains each revision file it
 * reads and the trees of the {@link RETAINED_TREES} most recently listed
 * revisions. It lists the revisions directory only when a revision file is
 * missing from its tree. Concurrent reads of one entry share one in-flight
 * read of the tree store. Shared reads use the history's signal; a caller's
 * signal ends only that caller's wait.
 */
export class DeploymentHistory {
  /** Scoped to the revision files; the head is read and written by path through its owning layer. */
  private readonly files: LayeredWorkingDirectory;
  private readonly trees: RevisionTreeStore;
  private readonly deployment: string;
  private readonly reads: DeploymentHistoryReads;
  private readonly signal: AbortSignal;
  private readonly revisionOf: (id: string) => Promise<DeploymentRevision>;
  /** The trees listed at `ALL_FILES`, least recently listed first. */
  private readonly listed = new Map<string, Promise<Tree<DeploymentTreeEntry>>>();
  /** The reads in flight, by content key. */
  private readonly reading = new Map<string, Promise<RevisionReadResult>>();

  constructor(options: DeploymentHistoryOptions) {
    this.deployment = options.deployment;
    this.reads = options.reads;
    this.signal = options.signal;
    this.files = new LayeredWorkingDirectory({
      layers: options.layers,
      scope: areaScope(DEFAULT_FILE_STORE_AREAS, DEPLOYMENT_REVISIONS_AREA),
      contents: null,
      // No area layer announces changes, so no refresh starts without a caller.
      onRefreshError: () => {},
      signal: options.signal,
    });
    this.trees = options.trees;
    this.revisionOf = coalesceByKey((id) => this.readRevision(id));
  }

  /**
   * Returns the serving revision ID, or `null` before the first publication.
   * Throws `UnsupportedSchemaVersionError` when this history may not read the
   * revision's schema version; see {@link DeploymentHistoryReads}.
   */
  async headID(signal: AbortSignal): Promise<string | null> {
    const head = await this.readHead(signal);
    if (head === null) {
      return null;
    }
    const parsed = parseHead(head);
    assertReadable(parsed, this.reads);
    const { id, deployment_name: recorded } = parsed;
    if (recorded !== this.deployment) {
      throw new DeploymentNameMismatchError(id, recorded, this.deployment);
    }
    return id;
  }

  async snapshot(signal: AbortSignal): Promise<DeploymentSnapshot> {
    return this.snapshotAt(await this.headID(signal), signal);
  }

  private async readHead(signal: AbortSignal): Promise<File | null> {
    try {
      const [file] = await this.files.contents.read(
        [{ path: DEPLOYMENT_HEAD_PATH, hash: null }],
        signal,
      );
      return file ?? null;
    } catch (error) {
      if (FileNotFoundError.is(error)) {
        return null;
      }
      throw error;
    }
  }

  async snapshotAt(id: string | null, signal: AbortSignal): Promise<DeploymentSnapshot> {
    if (id === null) {
      signal.throwIfAborted();
      return {
        deployment: this.deployment,
        token: null,
        revision: null,
        content: { entries: new Map() },
      };
    }
    const [revision, content] = await Promise.all([
      this.revision(id, signal),
      this.tree(id, ALL_FILES, signal),
    ]);
    return {
      deployment: this.deployment,
      token: headFile(revision).hash,
      revision,
      content,
    };
  }

  /** Reads revision `id` once; throws if its schema version or deployment name is not allowed. */
  async revision(id: string, signal: AbortSignal): Promise<DeploymentRevision> {
    signal.throwIfAborted();
    return withAbort(this.revisionOf(id), signal);
  }

  private async readRevision(id: string): Promise<DeploymentRevision> {
    const path = deploymentRevisionPath(id);
    const { signal } = this;
    // A revision file never changes, so the tree is listed again only when it lacks the file.
    const entry =
      this.files.tree.entries.get(path) ??
      (await this.files.refresh(signal)).next.entries.get(path);
    if (entry === undefined) {
      throw new FileNotFoundError(path);
    }
    const [file] = await this.files.contents.read([entry], signal);
    const revision: DeploymentRevision = JSON.parse(textContents(file!.contents));
    assertReadable(revision, this.reads);
    if (revision.deployment_name !== this.deployment) {
      throw new DeploymentNameMismatchError(id, revision.deployment_name, this.deployment);
    }
    return revision;
  }

  /**
   * Returns the entries of revision `id` selected by `scope`. The full tree is
   * listed once while retained, then filtered for each scope. Get `id` from
   * {@link revisionID} or {@link revision}, which reject schema versions this
   * build does not serve.
   */
  async tree(
    id: string,
    scope: FileScope,
    signal: AbortSignal,
  ): Promise<Tree<DeploymentTreeEntry>> {
    signal.throwIfAborted();
    const all = await withAbort(this.listTree(id), signal);
    const matches = createPathMatcher(scope);
    return {
      entries: new Map([...all.entries].filter(([path]) => matches(path))),
    };
  }

  /** The tree of revision `id` at `ALL_FILES`, listed once while it is among the retained trees. */
  private listTree(id: string): Promise<Tree<DeploymentTreeEntry>> {
    const retained = this.listed.get(id);
    if (retained !== undefined) {
      // A Map iterates in insertion order, so re-inserting marks the tree as most recently listed.
      this.listed.delete(id);
      this.listed.set(id, retained);
      return retained;
    }
    const listing = this.trees.list(id, ALL_FILES, this.signal);
    this.listed.set(id, listing);
    listing.catch(() => {
      if (this.listed.get(id) === listing) {
        this.listed.delete(id);
      }
    });
    for (const stale of this.listed.keys()) {
      if (this.listed.size <= RETAINED_TREES) {
        break;
      }
      this.listed.delete(stale);
    }
    return listing;
  }

  /**
   * Reads contents by path and hash, whichever revision listed the entry.
   * Results keep the order of `entries`. An entry another call is reading
   * shares that read. Paths that `isUnservedDotPath` matches are refused,
   * because revisions published before that rule can still hold them.
   */
  async read(entries: readonly FileEntry[], signal: AbortSignal): Promise<RevisionReadResult[]> {
    signal.throwIfAborted();
    const fresh: { entry: FileEntry; pending: PromiseWithResolvers<RevisionReadResult> }[] = [];
    const results = entries.map((entry) => {
      if (isUnservedDotPath(entry.path)) {
        return Promise.resolve<RevisionReadResult>({ error: new UnservedPathError(entry.path) });
      }
      const key = contentKey(entry);
      const shared = this.reading.get(key);
      if (shared !== undefined) {
        return shared;
      }
      const pending = Promise.withResolvers<RevisionReadResult>();
      // Every caller awaits the promise; this handler keeps a rejection from counting as unhandled first.
      pending.promise.catch(() => {});
      this.reading.set(key, pending.promise);
      fresh.push({ entry, pending });
      return pending.promise;
    });
    if (fresh.length > 0) {
      this.trees
        .read(
          fresh.map(({ entry }) => entry),
          this.signal,
        )
        .then(
          (read) => fresh.forEach(({ pending }, index) => pending.resolve(read[index]!)),
          (error: unknown) => fresh.forEach(({ pending }) => pending.reject(error)),
        )
        .finally(() => fresh.forEach(({ entry }) => this.reading.delete(contentKey(entry))));
    }
    return withAbort(Promise.all(results), signal);
  }

  /**
   * Returns the id of the revision that `selector` selects, or `null` for
   * `latest` before the first publication. A pinned revision is read, so a
   * revision at a level this build does not serve throws
   * `UnsupportedSchemaVersionError`.
   */
  async revisionID(
    selector: DeploymentRevisionSelector,
    signal: AbortSignal,
  ): Promise<string | null> {
    return selector === 'latest'
      ? this.headID(signal)
      : (await this.revision(selector.pinned.id, signal)).id;
  }

  /**
   * Returns every stored revision file in one read, including revisions at
   * unsupported levels and revisions that were never the head. Initialization
   * uses the files to distinguish a lost head from a deployment that never
   * published. Serving does not read these files.
   */
  async storedRevisions(signal: AbortSignal): Promise<DeploymentRevision[]> {
    const { next } = await this.files.refresh(signal);
    const entries = [...next.entries.values()].filter(
      (entry) =>
        entry.path.startsWith(`${DEPLOYMENT_REVISIONS_DIR}/`) && entry.path.endsWith('.json'),
    );
    if (entries.length === 0) {
      return [];
    }
    const files = await this.files.contents.read(entries, signal);
    return files.map((file) => JSON.parse(textContents(file.contents)) as DeploymentRevision);
  }

  /**
   * Makes revision `id` the head of a deployment that has no head, for example
   * after the coordinator's storage was lost. A publication stores a
   * revision's tree before its revision file, so every stored revision file
   * has its tree. When the head is already `id`, the call returns the revision.
   * Another head throws {@link DeploymentHeadExistsError}. Activation must
   * succeed before the missing head is written, and also runs for a retry at `id`.
   */
  async restoreHead(
    id: string,
    signal: AbortSignal,
    activate: ((signal: AbortSignal) => Promise<void>) | null,
  ): Promise<DeploymentRevision> {
    const revision = await this.revision(id, signal);
    const existing = await this.headID(signal);
    if (existing !== null && existing !== id) {
      throw new DeploymentHeadExistsError(existing);
    }
    await activate?.(signal);
    signal.throwIfAborted();
    const head: FileWriteOptions = { ...headFile(revision), condition: { ifAbsent: {} } };
    if (await this.landed(this.files, head, signal)) {
      return revision;
    }
    const current = await this.headID(signal);
    if (current === id) {
      return revision;
    }
    throw new DeploymentHeadExistsError(current ?? id);
  }

  /**
   * Stores the tree, writes the revision file, and then replaces the head by
   * compare-and-swap on the plan's base head. `activate` runs after the head
   * was found unchanged and right before the compare-and-swap; when it
   * throws, the head does not move. A repeated call with the same plan
   * returns the revision when the head is the revision or a descendant of it,
   * without calling `activate`.
   */
  async publish(
    plan: DeploymentPlan,
    signal: AbortSignal,
    activate: ((signal: AbortSignal) => Promise<void>) | null = null,
  ): Promise<DeploymentRevision> {
    const revision = plan.revision;
    signal.throwIfAborted();
    await this.trees.write(revision.id, plan.tree(), plan.changed(), signal);
    await this.retain(revision, signal);
    const current = await this.readHead(signal);
    if (current !== null && (await this.wasActivated(revision, current, signal))) {
      return revision;
    }
    if ((current?.hash ?? null) !== plan.expected) {
      throw new StaleDeploymentError(revision.parent);
    }
    signal.throwIfAborted();
    await activate?.(signal);
    const head: FileWriteOptions = {
      ...headFile(revision),
      condition: current === null ? { ifAbsent: {} } : { ifMatch: current.hash },
    };
    if (await this.landed(this.files, head, signal)) {
      return revision;
    }
    // A concurrent call with the same plan may have activated the revision.
    const observed = await this.readHead(signal);
    if (observed !== null && (await this.wasActivated(revision, observed, signal))) {
      return revision;
    }
    throw new StaleDeploymentError(revision.parent);
  }

  /** Writes the revision file, accepting one that already holds the same contents. */
  private async retain(revision: DeploymentRevision, signal: AbortSignal): Promise<void> {
    const captured = withHash({
      path: deploymentRevisionPath(revision.id),
      contents: { string: JSON.stringify(revision) },
    });
    if (await this.landed(this.files, { ...captured, condition: { ifAbsent: {} } }, signal)) {
      return;
    }
    const existing =
      this.files.tree.entries.get(captured.path) ??
      (await this.files.refresh(signal)).next.entries.get(captured.path);
    if (existing === undefined) {
      throw new FileNotFoundError(captured.path);
    }
    if (existing.hash !== captured.hash) {
      throw new DeploymentContentMismatchError(captured.path);
    }
  }

  /** Whether `write` landed. A failed condition reports `false`; any other failure throws. */
  private async landed(
    directory: LayeredWorkingDirectory,
    write: FileWriteOptions,
    signal: AbortSignal,
  ): Promise<boolean> {
    const [result] = await directory.mutate([{ write }], signal);
    if (result === undefined || 'success' in result) {
      return true;
    }
    if (StaleContentError.is(result.error)) {
      return false;
    }
    throw result.error;
  }

  private async wasActivated(
    target: DeploymentRevision,
    head: File,
    signal: AbortSignal,
  ): Promise<boolean> {
    let id: string | null = parseHead(head).id;
    while (id !== null) {
      if (id === target.id) {
        return true;
      }
      const revision = await this.revision(id, signal);
      if (revision.generation <= target.generation) {
        return false;
      }
      id = revision.parent;
    }
    return false;
  }
}
