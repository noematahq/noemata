import { FileNotFoundError } from '../file_system/file_errors.ts';
import type { File, FileRead } from '../file_system/file.ts';
import { createPathMatcher } from '../file_system/path_pattern.ts';
import type { RevisionReadResult } from '../working_directory/revision_working_directory.ts';
import {
  narrowScope,
  type DraftBases,
  type DraftFileLayer,
  type DraftPublication,
  type DraftResolution,
  type FileLayerListing,
  type FileLayerMutation,
  type FileMutationResult,
  type FileScope,
} from './file_layer.ts';
import { listingToken } from './listing_token.ts';

/**
 * A draft that lists and reads `files` in place of the entries `draft` has at
 * their paths. Writes, bases, settlements, and resolutions go to `draft`.
 *
 * A dry run of a publication reads through this layer the files that the
 * publication would write before it reads the draft.
 */
export class SubstitutedDraftLayer implements DraftFileLayer {
  private readonly draft: DraftFileLayer;
  private readonly files: ReadonlyMap<string, File>;

  constructor(draft: DraftFileLayer, files: readonly File[]) {
    this.draft = draft;
    this.files = new Map(files.map((file) => [file.path, file]));
  }

  get id(): string {
    return this.draft.id;
  }

  get materialized(): boolean {
    return this.draft.materialized;
  }

  get serves(): FileScope {
    return this.draft.serves;
  }

  get writes(): FileScope {
    return this.draft.writes;
  }

  async list(
    scope: FileScope,
    known: string | null,
    signal: AbortSignal,
  ): Promise<'unchanged' | FileLayerListing> {
    // The token of this layer covers the substituted files, so it is not a token of `draft`.
    const listing = await this.draft.list(scope, null, signal);
    if (listing === 'unchanged') {
      return listing;
    }
    const served = narrowScope(scope, this.serves);
    const matches = served === null ? () => false : createPathMatcher(served);
    const entries = new Map(listing.tree.entries);
    for (const { path, hash } of this.files.values()) {
      if (matches(path)) {
        entries.set(path, { path, hash });
      }
    }
    const tree = { entries };
    const token = listingToken(tree);
    return token === known ? 'unchanged' : { tree, token };
  }

  async read(entries: readonly FileRead[], signal: AbortSignal): Promise<RevisionReadResult[]> {
    const below = entries.filter((entry) => !this.files.has(entry.path));
    const read = (await this.draft.read(below, signal))[Symbol.iterator]();
    return entries.map((entry): RevisionReadResult => {
      const file = this.files.get(entry.path);
      if (file === undefined) {
        return read.next().value!;
      }
      return entry.hash === null || entry.hash === file.hash
        ? { file }
        : { error: new FileNotFoundError(`${entry.path} (${entry.hash})`) };
    });
  }

  apply(mutations: readonly FileLayerMutation[], signal: AbortSignal): Promise<void> {
    return this.draft.apply(mutations, signal);
  }

  bases(signal: AbortSignal): Promise<DraftBases> {
    return this.draft.bases(signal);
  }

  revision(signal: AbortSignal): Promise<string | null> {
    return this.draft.revision(signal);
  }

  settle(publication: DraftPublication, signal: AbortSignal): Promise<void> {
    return this.draft.settle(publication, signal);
  }

  resolve(
    resolutions: readonly DraftResolution[],
    revision: string,
    signal: AbortSignal,
  ): Promise<FileMutationResult[]> {
    return this.draft.resolve(resolutions, revision, signal);
  }
}
