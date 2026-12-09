import type {
  ConditionCheckingFileLayer,
  FileLayer,
  FileLayerListing,
  FileMutation,
  FileMutationResult,
  FileScope,
  WatchableFileLayer,
} from '@noemata/cwd/file_layer';
import type { TreeEntry } from '@noemata/cwd/file_layer/tree';
import type { RevisionReadResult } from '@noemata/cwd/working_directory/revision';
import type { FileRead } from '@noemata/cwd/file_system';
import type { APIClient } from '@noemata/specs/api/api_client.ts';
import type { FileMutationDTO } from '@noemata/specs/api/working_directory/working_directory_specs.ts';
import { fileContentsFromDTO, fileContentsToDTO } from './file_contents_dto.ts';
import { decodeFileError } from './file_error_dto.ts';
import type { RevisionPin } from './revision_pin.ts';
import type { RevisionTreeCache } from './revision_tree_cache.ts';

export interface HTTPFileLayerOptions {
  client: APIClient;
  /** The id of the server layer this layer fronts, from the `file_layers` of the auth context. */
  id: string;
  /** The paths the server layer can hold, from the same description. */
  serves: FileScope;
  /**
   * Subscribes to the server's announcement that files changed and returns the
   * unsubscribe function. The layer keeps no token of its own: a change only
   * tells the working directory to list again, and the server answers
   * `unchanged` when the token still holds.
   */
  changes: (listener: () => void) => () => void;
  /** The pin whose selector every request sends as its `revision`. */
  pin: RevisionPin;
  /** Whether this layer is the deployment layer. The token of its listing is a revision id, which the pin adopts. */
  pinnable: boolean;
  /** The cache of revision listings. A pinnable layer looks up a pinned revision there before it requests the listing from the server. */
  trees: RevisionTreeCache;
}

/** One file layer of the server's working directory, reached over HTTP. */
export class HTTPFileLayer implements FileLayer, WatchableFileLayer {
  readonly id: string;
  readonly serves: FileScope;
  protected readonly client: APIClient;
  protected readonly pin: RevisionPin;
  private readonly changes: HTTPFileLayerOptions['changes'];
  private readonly pinnable: boolean;
  private readonly trees: RevisionTreeCache;

  constructor(options: HTTPFileLayerOptions) {
    this.id = options.id;
    this.serves = options.serves;
    this.client = options.client;
    this.changes = options.changes;
    this.pin = options.pin;
    this.pinnable = options.pinnable;
    this.trees = options.trees;
  }

  async list(
    scope: FileScope,
    known: string | null,
    signal: AbortSignal,
  ): Promise<'unchanged' | FileLayerListing> {
    const revision = this.pin.selector();
    const pinned = this.pinnable && revision !== 'latest' ? revision.pinned.id : null;
    // The token of a deployment listing is the revision id. The files of a revision never change.
    if (pinned !== null && pinned === known) {
      return 'unchanged';
    }
    if (pinned !== null) {
      const cached = await this.trees.getTree(pinned, scope, signal);
      if (cached) {
        return { tree: cached, token: pinned };
      }
    }
    const {
      data: { listing },
    } = await this.client.post('/internal/working_directory/layers/list', {
      json: { layer: this.id, scope, known, revision },
      signal,
    });
    if ('unchanged' in listing) {
      return 'unchanged';
    }
    const tree = {
      entries: new Map(
        listing.tree.entries.map((entry): [string, TreeEntry] => [
          entry.path,
          entry.hash === null
            ? { path: entry.path, deleted: true }
            : { path: entry.path, hash: entry.hash },
        ]),
      ),
    };
    if (this.pinnable) {
      // The token of a deployment listing is the revision id.
      this.pin.adopt(listing.tree.token);
      // `putTree` does not reject, so the listing returns without waiting for it.
      void this.trees.putTree(listing.tree.token, scope, tree, signal);
    }
    return { token: listing.tree.token, tree };
  }

  async read(entries: readonly FileRead[], signal: AbortSignal): Promise<RevisionReadResult[]> {
    const {
      data: { results },
    } = await this.client.post('/internal/working_directory/layers/read', {
      json: {
        layer: this.id,
        entries: entries.map(({ path, hash }) => ({ path, hash })),
        revision: this.pin.selector(),
      },
      signal,
    });
    return results.map((result) =>
      'error' in result
        ? { error: decodeFileError(result.error) }
        : { file: { ...result.file, contents: fileContentsFromDTO(result.file.contents) } },
    );
  }

  watch(listener: () => void): () => void {
    return this.changes(listener);
  }
}

export interface HTTPWritableFileLayerOptions extends HTTPFileLayerOptions {
  /** The paths the server layer accepts, from the `file_layers` of the auth context. */
  writes: FileScope;
}

/**
 * A server layer that takes writes. Mutations go to
 * `/internal/working_directory/mutate` with their conditions, and the server
 * checks them against all of its layers next to the write.
 */
export class HTTPWritableFileLayer extends HTTPFileLayer implements ConditionCheckingFileLayer {
  readonly writes: FileScope;

  constructor(options: HTTPWritableFileLayerOptions) {
    super(options);
    this.writes = options.writes;
  }

  async mutate(
    mutations: readonly FileMutation[],
    signal: AbortSignal,
  ): Promise<FileMutationResult[]> {
    if (mutations.length === 0) {
      return [];
    }
    const {
      data: { results },
    } = await this.client.post('/internal/working_directory/mutate', {
      json: {
        mutations: mutations.map((mutation): FileMutationDTO =>
          'write' in mutation
            ? {
                write: {
                  ...mutation.write,
                  contents: fileContentsToDTO(mutation.write.contents),
                },
              }
            : { delete: mutation.delete },
        ),
        revision: this.pin.selector(),
      },
      signal,
    });
    return results.map((result) =>
      'error' in result ? { error: decodeFileError(result.error) } : { success: {} },
    );
  }
}
