import { withAbort } from '@noemata/std/abort.ts';
import { ensureError } from '@noemata/std/error.ts';
import { patchMap } from '@noemata/std/patched_map.ts';
import type { Unsubscribe } from '@noemata/std-types/unsubscribe.ts';
import {
  checksConditions,
  fileMutationPath,
  isDraftFileLayer,
  isWatchable,
  narrowScope,
  takesWrites,
  type FileLayer,
  type FileLayerMutation,
  type FileLayerWithWrites,
  type FileMutation,
  type FileMutationResult,
  type FileScope,
  type WritableFileLayer,
} from '../file_layer/file_layer.ts';
import { listingToken } from '../file_layer/listing_token.ts';
import { isTombstone, type Tree, type TreeEntry } from '../file_layer/tree.ts';
import { isUnservedDotPath } from '../file_store/dot_path.ts';
import { isMachineLocalPath } from '../file_store/machine_local_path.ts';
import { StaleContentError, UnservedPathError } from '../file_system/file_errors.ts';
import { hashFileContents } from '../file_system/file_hash.ts';
import { createPathMatcher } from '../file_system/path_pattern.ts';
import {
  diffTrees,
  EMPTY_FILE_TREE,
  type FileChange,
  type FileTree,
  type FileTreeEntry,
  type FileTreeUpdate,
} from '../file_tree/file_tree.ts';
import type { FileContentCache } from './file_content_cache.ts';
import { FileContents } from './file_contents.ts';
import { FileSelection } from './file_selection.ts';
import { UnwritablePathError } from './layered_working_directory_errors.ts';

export interface LayeredWorkingDirectoryOptions {
  /** Highest precedence first. A mutation goes to the first member whose `writes` scope selects its path. */
  layers: readonly FileLayer[];
  /** The paths the working directory lists. */
  scope: FileScope;
  /** `null` where one process serves several identities, because cached contents bypass the store's access checks. */
  contents: FileContentCache | null;
  /** Receives the error of a refresh that a layer change started, which has no caller to throw to. */
  onRefreshError: (error: Error) => void;
  /** Ends the subscriptions to watchable layers and the reads in flight. */
  signal: AbortSignal;
  /**
   * Whether a change of a watchable layer refreshes the directory. Defaults to
   * `true`. Set it to `false` when the directory is listed once and a watched
   * layer can outlive the directory.
   */
  watch?: boolean;
}

interface LayerState {
  /**
   * The token of the layer's last listing. `null` after a landed write changed
   * {@link tree}; {@link tokenOf} then derives it from the tree.
   */
  token: string | null;
  tree: Tree<TreeEntry>;
}

/** The token of `state`, derived from its tree after a landed write. */
function tokenOf(state: LayerState): string {
  state.token ??= listingToken(state.tree);
  return state.token;
}

interface ListedLayer {
  layer: FileLayer;
  /** The directory's scope narrowed to the layer's `serves` by `narrowScope`. */
  scope: FileScope;
}

interface Writer {
  layer: FileLayerWithWrites;
  accepts: (path: string) => boolean;
}

/** A mutation a layer reported as applied. */
interface Landed {
  layer: FileLayer;
  mutation: FileMutation;
}

/** A {@link LayeredWorkingDirectory.mutate} call that has not been sent. */
interface QueuedMutate {
  mutations: readonly FileMutation[];
  /** The path of each mutation. */
  paths: readonly string[];
  signal: AbortSignal;
  resolve: (results: FileMutationResult[]) => void;
  reject: (error: unknown) => void;
}

/**
 * Resolves files against an ordered list of layers. It holds the current
 * tree, shares one in-flight refresh among concurrent callers, and reports
 * the changes between two trees to its subscribers. The tree is empty until
 * the first `refresh`. A layer whose `serves` scope cannot intersect the
 * directory's scope is never listed; its files are still read by entry or as
 * the current contents of a path. Every other layer is listed with the
 * directory's scope narrowed to the layer's `serves` by `narrowScope`.
 */
export class LayeredWorkingDirectory {
  /** Contents by path and hash, shared by every tree of this working directory. */
  readonly contents: FileContents;
  /** The layers a refresh lists: those that can hold a path the scope selects. */
  private readonly listed: readonly ListedLayer[];
  /** The layers that take writes, with the matcher of their scope, in precedence order. */
  private readonly writers: readonly Writer[];
  private readonly selects: (path: string) => boolean;
  private readonly onRefreshError: (error: Error) => void;
  private readonly signal: AbortSignal;
  private readonly states = new Map<string, LayerState>();
  private readonly listeners = new Set<(update: FileTreeUpdate) => void>();
  private current: FileTree = EMPTY_FILE_TREE;
  private listedOnce = false;
  private refreshing: Promise<FileTreeUpdate> | null = null;
  /** A layer changed while a refresh was in flight, so that refresh may have listed the layer too early. */
  private stale = false;
  /** A background refresh starts at the end of the current task. */
  private refreshQueued = false;
  /** The mutations that landed while a listing was in flight; that listing may predate them. */
  private landedDuringListing: Landed[] = [];
  /** Mutations waiting on an in-flight or earlier queued mutation to one of their paths. */
  private waiting: QueuedMutate[] = [];
  /** The paths of the calls being sent. Calls in flight mutate disjoint paths. */
  private readonly sending = new Set<string>();

  constructor(options: LayeredWorkingDirectoryOptions) {
    this.listed = options.layers.flatMap((layer) => {
      const scope = narrowScope(options.scope, layer.serves);
      return scope === null ? [] : [{ layer, scope }];
    });
    this.writers = options.layers
      .filter(takesWrites)
      .map((layer) => ({ layer, accepts: createPathMatcher(layer.writes) }));
    this.selects = createPathMatcher(options.scope);
    this.onRefreshError = options.onRefreshError;
    this.signal = options.signal;
    this.contents = new FileContents({
      layers: options.layers,
      cache: options.contents,
      listed: (path) => this.current.entries.get(path)?.layer ?? null,
      signal: options.signal,
    });
    for (const { layer } of options.watch === false ? [] : this.listed) {
      if (isWatchable(layer)) {
        const unsubscribe = layer.watch(() => this.refreshInBackground());
        this.signal.addEventListener('abort', unsubscribe, { once: true });
      }
    }
  }

  /** Reads nothing. */
  get tree(): FileTree {
    return this.current;
  }

  /**
   * Lists every layer and replaces the tree. Concurrent calls share one
   * listing. `signal` cancels the wait of this caller; the listing itself ends
   * with the working directory.
   */
  refresh(signal: AbortSignal): Promise<FileTreeUpdate> {
    signal.throwIfAborted();
    this.refreshing ??= this.list().finally(() => {
      this.refreshing = null;
      if (this.stale) {
        this.refreshInBackground();
      }
    });
    return withAbort(this.refreshing, signal);
  }

  /**
   * The token of the last listing of the layer `id`, derived from its tree
   * after a landed write, or `null` before it was listed. A deployment layer's
   * token is the revision id it lists.
   */
  listingToken(id: string): string | null {
    const state = this.states.get(id);
    return state === undefined ? null : tokenOf(state);
  }

  /** Starts a listing after the call, so the result includes a write that finished before the call. */
  private async refreshFromNow(signal: AbortSignal): Promise<FileTreeUpdate> {
    while (this.refreshing !== null) {
      await withAbort(
        this.refreshing.catch(() => {}),
        signal,
      );
    }
    return this.refresh(signal);
  }

  /** The paths `scope` selects, with the changes among them. */
  select(scope: FileScope): FileSelection {
    return new FileSelection(this, scope);
  }

  /**
   * Calls `listener` after every refresh that changed the tree. A directory
   * that has not listed starts a listing, so the changes the listener receives
   * are measured against a listed tree.
   */
  subscribe(listener: (update: FileTreeUpdate) => void): Unsubscribe {
    this.listeners.add(listener);
    if (!this.listedOnce) {
      this.refreshInBackground();
    }
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Sends each mutation to the layer that accepts its path and reports each
   * outcome, in the order of `mutations`. A layer that checks conditions
   * itself receives them; for any other layer the condition is checked
   * against a refreshed tree of all layers, and only the mutations whose
   * conditions hold are applied. That check and the write are not atomic:
   * another process can change a path between them. The tree then takes the
   * mutations that landed without a listing, so a write costs no listing of
   * any layer; a directory that has not listed yet stays empty.
   *
   * Calls that mutate disjoint paths are sent in parallel. Calls that mutate
   * the same path wait in call order, including when an earlier call is still
   * waiting to be sent.
   */
  mutate(mutations: readonly FileMutation[], signal: AbortSignal): Promise<FileMutationResult[]> {
    return new Promise((resolve, reject) => {
      const call = { mutations, paths: mutations.map(fileMutationPath), signal, resolve, reject };
      const held = new Set(this.waiting.flatMap(({ paths }) => paths));
      if (call.paths.some((path) => this.sending.has(path) || held.has(path))) {
        this.waiting.push(call);
      } else {
        void this.send(call);
      }
    });
  }

  /**
   * Sends waiting calls whose paths do not overlap in-flight or earlier
   * queued calls.
   */
  private sendWaiting(): void {
    const held = new Set<string>();
    const waiting: QueuedMutate[] = [];
    for (const call of this.waiting) {
      if (call.paths.some((path) => this.sending.has(path) || held.has(path))) {
        waiting.push(call);
        for (const path of call.paths) {
          held.add(path);
        }
      } else {
        void this.send(call);
      }
    }
    this.waiting = waiting;
  }

  /** Sends one call, then the waiting calls it held back. */
  private async send(call: QueuedMutate): Promise<void> {
    const { paths } = call;
    for (const path of paths) {
      this.sending.add(path);
    }
    try {
      call.resolve(await this.route(call.mutations, call.signal));
    } catch (error) {
      call.reject(error);
    } finally {
      for (const path of paths) {
        this.sending.delete(path);
      }
      if (this.waiting.length > 0) {
        this.sendWaiting();
      }
    }
  }

  private async route(
    mutations: readonly FileMutation[],
    signal: AbortSignal,
  ): Promise<FileMutationResult[]> {
    const results: FileMutationResult[] = [];
    const landed: Landed[] = [];
    const groups = new Map<FileLayerWithWrites, { index: number; mutation: FileMutation }[]>();
    mutations.forEach((mutation, index) => {
      const path = fileMutationPath(mutation);
      // Checked in lower case, before the case-sensitive write scopes of the layers,
      // so `.ENV` is refused like `.env`.
      if (isMachineLocalPath(path) || isUnservedDotPath(path)) {
        results[index] = { error: new UnservedPathError(path) };
        return;
      }
      const owner = this.ownerOf(path);
      if (owner === null) {
        results[index] = { error: new UnwritablePathError(path) };
        return;
      }
      const group = groups.get(owner) ?? [];
      groups.set(owner, group);
      group.push({ index, mutation });
    });
    for (const [owner, group] of groups) {
      const batch = group.map(({ mutation }) => mutation);
      const outcomes = checksConditions(owner)
        ? await owner.mutate(batch, signal)
        : await this.applyChecked(owner, batch, signal);
      group.forEach(({ index, mutation }, slot) => {
        const outcome = outcomes[slot]!;
        results[index] = outcome;
        if ('success' in outcome) {
          landed.push({ layer: owner, mutation });
        }
      });
    }
    this.applyLanded(landed);
    return results;
  }

  /**
   * Checks each condition against a refreshed tree and applies the mutations
   * that pass. A batch of unconditional writes to a layer other than a draft
   * uses the current tree and lists no layer. For a draft layer, each mutation
   * of a path that the layer has no entry for carries the path's base from the
   * refreshed tree (see `FileLayerMutation`).
   */
  private async applyChecked(
    layer: WritableFileLayer,
    mutations: readonly FileMutation[],
    signal: AbortSignal,
  ): Promise<FileMutationResult[]> {
    const drafts = isDraftFileLayer(layer);
    const unconditionalWrites = mutations.every(
      (mutation) => 'write' in mutation && 'always' in mutation.write.condition,
    );
    const tree =
      unconditionalWrites && !drafts ? this.current : (await this.refreshFromNow(signal)).next;
    const held = drafts ? this.states.get(layer.id)?.tree.entries : undefined;
    const beneath = (path: string): { base?: string | null } =>
      held === undefined || held.has(path) || !this.selects(path)
        ? {}
        : { base: tree.entries.get(path)?.hash ?? null };
    const results: FileMutationResult[] = mutations.map((mutation) => {
      const error = checkCondition(mutation, tree);
      return error === null ? { success: {} } : { error };
    });
    const unconditional = mutations.flatMap((mutation, index): FileLayerMutation[] => {
      if ('error' in results[index]!) {
        return [];
      }
      if ('write' in mutation) {
        const { path, contents, hash } = mutation.write;
        return [{ write: { path, contents, hash }, ...beneath(path) }];
      }
      // A path the tree does not hold needs no tombstone.
      const { path } = mutation.delete;
      return tree.entries.has(path) ? [{ delete: { path }, ...beneath(path) }] : [];
    });
    if (unconditional.length === 0) {
      return results;
    }
    try {
      await layer.apply(unconditional, signal);
    } catch (error) {
      // The layer reports the failure for the batch, so every mutation it received fails.
      return results.map((result) => ('error' in result ? result : { error: ensureError(error) }));
    }
    return results;
  }

  /**
   * Moves the tree to the outcome of the mutations that landed. A layer the
   * directory has listed takes each write as its entry and each delete as a
   * tombstone; its token is then derived from its tree when it is next needed,
   * so a layer with tokens of its own lists again on the next refresh. Written
   * contents go to the cache, so a reader of the new tree needs no layer read.
   */
  private applyLanded(landed: readonly Landed[]): void {
    const selected = landed.filter(({ mutation }) => this.selects(fileMutationPath(mutation)));
    if (this.refreshing !== null) {
      this.landedDuringListing.push(...selected);
    }
    this.contents.put(
      selected.flatMap(({ mutation }) =>
        'write' in mutation
          ? [
              {
                path: mutation.write.path,
                contents: mutation.write.contents,
                hash: mutation.write.hash,
              },
            ]
          : [],
      ),
    );
    if (this.overlay(selected)) {
      this.settlePaths(selected.map(({ mutation }) => fileMutationPath(mutation)));
    }
  }

  /** Puts each landed mutation into the state of its layer. `false` when no listed layer's state changed. */
  private overlay(landed: readonly Landed[]): boolean {
    const touched = new Set<LayerState>();
    for (const { layer, mutation } of landed) {
      const state = this.states.get(layer.id);
      if (state === undefined) {
        continue;
      }
      const path = fileMutationPath(mutation);
      state.tree.entries.set(
        path,
        'write' in mutation ? { path, hash: mutation.write.hash } : { path, deleted: true },
      );
      touched.add(state);
    }
    for (const state of touched) {
      state.token = null;
    }
    return touched.size > 0;
  }

  /** Whether a layer of this working directory accepts writes to `path`. */
  acceptsWrites(path: string): boolean {
    return this.ownerOf(path) !== null;
  }

  private ownerOf(path: string): FileLayerWithWrites | null {
    return this.writers.find(({ accepts }) => accepts(path))?.layer ?? null;
  }

  /**
   * Starts a refresh once the current task ends, so layers that announce a
   * change in the same task, such as the browser's layers on one batch of the
   * server's change stream, cost one listing. A refresh already in flight
   * lists again when it settles.
   */
  private refreshInBackground(): void {
    if (this.signal.aborted || this.refreshQueued) {
      return;
    }
    this.refreshQueued = true;
    queueMicrotask(() => {
      this.refreshQueued = false;
      if (this.signal.aborted) {
        return;
      }
      if (this.refreshing !== null) {
        this.stale = true;
        return;
      }
      this.refresh(this.signal).catch((error: unknown) => {
        if (!this.signal.aborted) {
          this.onRefreshError(ensureError(error));
        }
      });
    });
  }

  private async list(): Promise<FileTreeUpdate> {
    this.stale = false;
    const listings = await Promise.all(
      this.listed.map(({ layer, scope }) =>
        layer.list(scope, this.listingToken(layer.id), this.signal),
      ),
    );
    let changed = false;
    listings.forEach((listing, index) => {
      if (listing !== 'unchanged') {
        changed = true;
        this.states.set(this.listed[index]!.layer.id, listing);
      }
    });
    // A listing that started before a write may not show it; the write is newer than the listing.
    const landed = this.landedDuringListing;
    this.landedDuringListing = [];
    changed = this.overlay(landed) || changed;
    if (!changed) {
      this.listedOnce = true;
      return { prev: this.current, next: this.current, changes: [] };
    }
    return this.settle();
  }

  /** Replaces the tree with the merge of the layer states and notifies the listeners of the changes. */
  private settle(): FileTreeUpdate {
    this.listedOnce = true;
    const id = hashFileContents({
      string: this.listed
        .map(({ layer }) => `${layer.id}\0${tokenOf(this.states.get(layer.id)!)}`)
        .join('\n'),
    });
    const next: FileTree = { id, entries: this.merge() };
    const update: FileTreeUpdate = {
      prev: this.current,
      next,
      changes: diffTrees(this.current, next),
    };
    this.current = next;
    if (update.changes.length > 0) {
      this.listeners.forEach((listener) => listener(update));
    }
    return update;
  }

  /**
   * Replaces the entries at `paths` with their merged layer entries and
   * notifies listeners of the changes. Other entries remain unchanged. The
   * new ID hashes the previous ID and the changes, preserving equal entries
   * for trees with equal IDs.
   */
  private settlePaths(paths: readonly string[]): void {
    const prev = this.current;
    const changes: FileChange[] = [];
    for (const path of new Set(paths)) {
      const before = prev.entries.get(path) ?? null;
      const after = this.mergedEntry(path);
      if (before?.hash !== after?.hash || before?.layer !== after?.layer) {
        changes.push({ path, prev: before, next: after });
      }
    }
    if (changes.length === 0) {
      return;
    }
    // The previous tree stays valid for listeners that hold it, so the entries are patched, not copied.
    const entries = patchMap(
      prev.entries,
      changes.map(({ path, next }) => [path, next ?? undefined] as const),
    );
    const id = hashFileContents({
      string: [
        prev.id,
        ...changes.map(({ path, next }) => `${path}\0${next?.layer ?? ''}\0${next?.hash ?? ''}`),
      ].join('\n'),
    });
    this.current = { id, entries };
    const update: FileTreeUpdate = { prev, next: this.current, changes };
    this.listeners.forEach((listener) => listener(update));
  }

  /** Returns the highest listed layer's entry for `path`, or `null` for a tombstone or missing path. */
  private mergedEntry(path: string): FileTreeEntry | null {
    for (const { layer } of this.listed) {
      const entry = this.states.get(layer.id)?.tree.entries.get(path);
      if (entry !== undefined) {
        return isTombstone(entry) ? null : { path, hash: entry.hash, layer: layer.id };
      }
    }
    return null;
  }

  /** Applies the trees from the lowest layer up, so a higher layer replaces or deletes the paths below it. */
  private merge(): Map<string, FileTreeEntry> {
    const merged = new Map<string, FileTreeEntry>();
    for (const { layer } of [...this.listed].reverse()) {
      for (const entry of this.states.get(layer.id)!.tree.entries.values()) {
        if (isTombstone(entry)) {
          merged.delete(entry.path);
        } else {
          merged.set(entry.path, { path: entry.path, hash: entry.hash, layer: layer.id });
        }
      }
    }
    return merged;
  }
}

/** The `StaleContentError` of a condition `tree` does not satisfy, or `null` when it holds. */
function checkCondition(mutation: FileMutation, tree: FileTree): Error | null {
  const { path, condition } = 'write' in mutation ? mutation.write : mutation.delete;
  if ('always' in condition) {
    return null;
  }
  const actual = tree.entries.get(path)?.hash ?? null;
  const expected = 'ifMatch' in condition ? condition.ifMatch : null;
  return actual === expected ? null : new StaleContentError(path, expected, actual);
}
