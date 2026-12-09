import { v7 } from 'uuid';
import { isLocalPath } from '../file_store/local_path.ts';
import { isMachineLocalPath } from '../file_store/machine_local_path.ts';
import { isUnservedDotPath } from '../file_store/dot_path.ts';
import { isSharedPath } from '../file_store/shared_path.ts';
import type { File, FileEntry } from '../file_system/file.ts';
import { hashFileContents } from '../file_system/file_hash.ts';
import type { Tree } from '../file_layer/tree.ts';
import { releaseServing, type RevisionSchema } from './deployment_schema_version.ts';
import type {
  DeploymentAuthor,
  DeploymentRevision,
  DeploymentSnapshot,
  DeploymentTreeEntry,
} from './deployment_revision.ts';
import {
  InvalidDeploymentContentError,
  DeploymentContentMismatchError,
} from './deployment_errors.ts';

export interface DeploymentChange {
  path: string;
  kind: 'added' | 'deleted' | 'modified';
}

export interface DeploymentPlanInput {
  base: DeploymentSnapshot;
  /**
   * The complete tree of the revision, already semantically validated by the
   * caller. An item with contents is stored when its hash differs from the
   * base; an entry without contents names contents a revision already stored,
   * which the tree refers to without storing them again.
   */
  content: readonly (File | FileEntry)[];
  author: DeploymentAuthor;
  message: string;
  /**
   * The noemata version that publishes the revision, recorded as provenance (see
   * `DeploymentRevision.noemata_version`).
   */
  noemataVersion: string | null;
  /** The schema version and optional schema hash recorded by the revision. */
  schema: RevisionSchema;
  /** Upgrade scripts completed by this publication, added to the parent's record. */
  migrations?: readonly string[];
}

/**
 * Captured publication input. Construction and inspection perform no writes.
 * The plan holds the caller's files by reference; nothing mutates them.
 */
export class DeploymentPlan {
  readonly #id = v7();
  readonly #changed = new Map<string, File>();
  readonly #tree: readonly DeploymentTreeEntry[];
  readonly #revision: DeploymentRevision;
  readonly #changes: readonly DeploymentChange[];
  readonly expected: string | null;

  constructor(input: DeploymentPlanInput) {
    this.expected = input.base.token;
    const content: Tree<DeploymentTreeEntry> = { entries: new Map() };
    for (const item of input.content) {
      if (
        isLocalPath(item.path) ||
        isSharedPath(item.path) ||
        isMachineLocalPath(item.path) ||
        isUnservedDotPath(item.path)
      ) {
        throw new InvalidDeploymentContentError(item.path);
      }
      content.entries.set(item.path, this.capture(item, input.base.content.entries.get(item.path)));
    }
    this.#tree = [...content.entries.values()];
    this.#changes = diff(input.base.content, content);
    const release = releaseServing(input.schema.schema_version);
    this.#revision = {
      id: this.#id,
      ...input.schema,
      ...(input.migrations === undefined && input.base.revision?.migrations === undefined
        ? {}
        : {
            migrations: [
              ...new Set([...(input.base.revision?.migrations ?? []), ...(input.migrations ?? [])]),
            ],
          }),
      ...(release === null ? {} : { required_noemata_version: release }),
      deployment_name: input.base.deployment,
      noemata_version: input.noemataVersion,
      parent: input.base.revision?.id ?? null,
      generation: input.base.revision === null ? 0 : input.base.revision.generation + 1,
      timestamp: new Date().toISOString(),
      author: input.author,
      message: input.message,
    };
  }

  get revision(): DeploymentRevision {
    return this.#revision;
  }

  get changes(): readonly DeploymentChange[] {
    return this.#changes;
  }

  /** Returns files whose hashes differ from the base and must be stored. */
  changed(): readonly File[] {
    return [...this.#changed.values()];
  }

  /** Every entry of the tree, including the entries retained from the base. */
  tree(): readonly DeploymentTreeEntry[] {
    return this.#tree;
  }

  private capture(
    item: File | FileEntry,
    existing: DeploymentTreeEntry | undefined,
  ): DeploymentTreeEntry {
    if (!('contents' in item)) {
      return { path: item.path, hash: item.hash };
    }
    if (hashFileContents(item.contents) !== item.hash) {
      throw new DeploymentContentMismatchError(item.path);
    }
    if (existing?.hash === item.hash) {
      return existing;
    }
    this.#changed.set(item.path, item);
    return { path: item.path, hash: item.hash };
  }
}

function diff(
  before: Tree<DeploymentTreeEntry>,
  after: Tree<DeploymentTreeEntry>,
): DeploymentChange[] {
  const paths = [...new Set([...before.entries.keys(), ...after.entries.keys()])].sort();
  return paths.flatMap((path): DeploymentChange[] => {
    const old = before.entries.get(path);
    const next = after.entries.get(path);
    if (old?.hash === next?.hash) {
      return [];
    }
    return [
      { path, kind: old === undefined ? 'added' : next === undefined ? 'deleted' : 'modified' },
    ];
  });
}
