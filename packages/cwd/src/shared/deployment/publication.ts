import { withScopedSignal } from '@noemata/std/abort.ts';
import { DeploymentLayer } from '../file_layer/deployment_layer.ts';
import {
  PUBLISHED_FILES,
  type DraftFileLayer,
  type DraftPublication,
  type FileLayer,
} from '../file_layer/file_layer.ts';
import { isTombstone, type TreeEntry } from '../file_layer/tree.ts';
import type { File, FileEntry } from '../file_system/file.ts';
import { createPathMatcher } from '../file_system/path_pattern.ts';
import type { FileContentCache } from '../layered/file_content_cache.ts';
import { LayeredWorkingDirectory } from '../layered/layered_working_directory.ts';
import { classifyDraftPath } from './classify_draft_path.ts';
import type { PublicationConflict } from './classify_publication_path.ts';
import { RequiredVersionBumpRefusedError } from './deployment_errors.ts';
import { type DraftState, readDraftState, unlistedPathsBehind } from './draft_state.ts';
import type { DeploymentHistory } from './deployment_history.ts';
import { DeploymentPlan, type DeploymentChange } from './deployment_plan.ts';
import type { DraftListing } from './list_draft.ts';
import type {
  DeploymentAuthor,
  DeploymentRevision,
  DeploymentSnapshot,
} from './deployment_revision.ts';
import {
  type RequiredVersionBump,
  requiredVersionBumpOf,
  type RevisionSchema,
  SERVED_SCHEMA_VERSIONS,
} from './deployment_schema_version.ts';

export interface DraftLayeringOptions {
  draft: DraftFileLayer;
  history: DeploymentHistory;
  /** The draft and served revision to layer, as {@link readDraftState} read them. */
  state: DraftState;
  /**
   * The version the plan uses for a path that changed in both the draft and
   * the deployment: `ours` for the draft's version, `theirs` for the
   * deployment's version.
   */
  conflicts: 'ours' | 'theirs';
  /**
   * Contents the directory shares with other directories of the same call,
   * such as the stores a preview compares; `null` when the call reads through
   * one directory.
   */
  contents: FileContentCache | null;
  signal: AbortSignal;
}

export interface PublicationOptions extends Omit<DraftLayeringOptions, 'state'> {
  /** Upgrade scripts to record on the new revision. */
  migrations?: readonly string[];
  /** Publish updated schema provenance even when no file changed. */
  refreshSchema?: boolean;
  author: DeploymentAuthor;
  message: string;
  /** The noemata version to record on the revision as `DeploymentRevision.noemata_version`. */
  noemataVersion: string | null;
  /**
   * Returns the schema version and optional schema hash the planned revision records
   * (see `DeploymentRevision.schema_version`). It receives the files of the
   * planned revision and the served revision, whose version is the lowest a
   * publication can record.
   */
  schema: (files: PlannedRevisionFiles, signal: AbortSignal) => Promise<RevisionSchema>;
  /**
   * Returns a changed file of the draft as the revision records it, or `null`
   * to record it unchanged. A publication writes each rewritten file back to
   * the draft. `null` records every file as the draft has it.
   */
  rewrite: ((file: File) => File | null) | null;
}

/** The draft layered over the served revision, before a revision is planned. */
export interface DraftLayering {
  /** The snapshot of the served revision. */
  base: DeploymentSnapshot & { revision: DeploymentRevision };
  /** See {@link PublicationPlan.directory}. */
  directory: LayeredWorkingDirectory;
  /** See {@link PublicationPlan.conflicts}. */
  conflicts: readonly PublicationConflict[];
  /** See {@link PublicationPlan.conflicted}. */
  conflicted: ReadonlyMap<string, string | null>;
  /** Sorted paths where the plan keeps the deployment's version. */
  behind: readonly string[];
  /** See {@link PublicationPlan.local}. */
  local: readonly string[];
  /** The paths the directory leaves out of the draft, because the plan keeps the deployment's version. */
  hidden: ReadonlySet<string>;
  /** The published entries and tombstones of the draft. */
  drafted: readonly TreeEntry[];
}

/** A planned publication of a draft. */
export interface PublicationPlan {
  plan: DeploymentPlan;
  /** The revision the deployment served when the plan was made. It is the parent of the planned revision. */
  served: DeploymentRevision;
  /**
   * The files and deletions the draft records as its base after the revision
   * is published. {@link publishDraft} adds the revision the draft is then
   * materialized at.
   */
  settlement: Omit<DraftPublication, 'revision'>;
  /**
   * The files of the planned revision: the draft layered over the served
   * revision, without the paths where the plan keeps the deployment's
   * version. The directory uses the draft listing captured when the plan was
   * made and does not watch for later draft changes.
   */
  directory: LayeredWorkingDirectory;
  /**
   * The paths that changed in both the draft and the deployment since the
   * draft's base. The plan uses the version that `conflicts` selects.
   */
  conflicts: readonly PublicationConflict[];
  /** The hash of the draft's file at each conflicting path, or `null` when the draft deleted the file. */
  conflicted: ReadonlyMap<string, string | null>;
  /** Sorted paths where the plan keeps the deployment's version. */
  behind: readonly string[];
  /** The sorted paths of the draft's local files. The revision does not include them. */
  local: readonly string[];
  /** Rewritten files as recorded in the revision, paired with each original draft file's hash. */
  rewritten: readonly { file: File; draft: string }[];
}

/**
 * Layers the draft over the served revision, so the result's `directory`
 * lists the files of the revision a publication would make.
 * `classifyDraftPath` compares each path of the draft by content:
 *
 * - A changed or added file replaces the deployment's file.
 * - A deleted file is removed from the tree.
 * - A path in `behind` keeps the deployment's version.
 * - A path that changed in both the draft and the deployment is a conflict.
 *   The directory uses the version that `options.conflicts` selects. A path
 *   in `state.integrationFiles` is never a conflict; it follows its pack
 *   manifest (see `classifyDraftPath`).
 *
 * The directory keeps every other file of the deployment by its hash, without
 * reading it, and leaves out local files. The directory lists the draft from
 * `options.state` and the served revision from the history, and it does not
 * list again: a change of the draft after `readDraftState` is not part of the
 * plan.
 */
export async function layerDraft(options: DraftLayeringOptions): Promise<DraftLayering> {
  const { draft, history, signal } = options;
  const { state } = options;
  const { listing, base } = state;
  const { revision } = base;
  const drafted = [...listing.published.values()];
  const behind = new Set<string>();
  const conflicts: PublicationConflict[] = [];
  const conflicted = new Map<string, string | null>();
  for (const entry of drafted) {
    const outcome = classifyDraftPath(state, entry);
    if (outcome === 'behind') {
      behind.add(entry.path);
    } else if (typeof outcome === 'object') {
      conflicts.push({ kind: outcome.conflict, path: entry.path });
      conflicted.set(entry.path, isTombstone(entry) ? null : entry.hash);
    }
  }
  // The plan keeps the deployment's version of an unchanged path without listing the path.
  for (const { path } of unlistedPathsBehind(draft, state)) {
    behind.add(path);
  }
  // The paths where the plan keeps the deployment's version.
  const hidden =
    options.conflicts === 'theirs' ? new Set([...behind, ...conflicted.keys()]) : behind;
  const directory = new LayeredWorkingDirectory({
    layers: [
      listedDraft(draft, listing, hidden),
      new DeploymentLayer({ history, revision: { pinned: { id: revision.id } } }),
    ],
    scope: PUBLISHED_FILES,
    contents: options.contents,
    watch: false,
    // The plan uses the tree of the `refresh` call below, which is the only refresh.
    onRefreshError: () => {},
    signal,
  });
  await directory.refresh(signal);
  return {
    base,
    directory,
    conflicts,
    conflicted,
    behind: [...behind].sort(),
    local: listing.local,
    hidden,
    drafted,
  };
}

/**
 * Plans the revision that publishes the draft's changes since its base, over
 * the files that {@link layerDraft} lists. The plan records the schema version
 * that `options.schema` returns for those files. When another revision
 * is published before this plan, publishing the plan fails the
 * compare-and-swap on the head.
 */
export async function planPublication(options: PublicationOptions): Promise<PublicationPlan> {
  const { draft, signal } = options;
  const layered = await layerDraft({ ...options, state: await readDraftState(options) });
  const { base, directory, hidden, drafted, local } = layered;
  const schema = await options.schema({ directory, local, served: base.revision }, signal);
  const entries = [...directory.tree.entries.values()];
  const written = (layer: string) => layer === draft.id;
  const rewritten: { file: File; draft: string }[] = [];
  const changed = (
    await directory.contents.read(
      entries.filter((entry) => written(entry.layer)),
      signal,
    )
  ).map((file) => {
    const recorded = options.rewrite?.(file) ?? null;
    if (recorded === null) {
      return file;
    }
    rewritten.push({ file: recorded, draft: file.hash });
    return recorded;
  });
  const retained: FileEntry[] = entries
    .filter((entry) => !written(entry.layer))
    .map(({ path, hash }) => ({ path, hash }));
  const plan = new DeploymentPlan({
    base,
    content: [...changed, ...retained],
    author: options.author,
    message: options.message,
    noemataVersion: options.noemataVersion,
    schema,
    migrations: options.migrations,
  });
  return {
    plan,
    served: base.revision,
    settlement: {
      published: changed.map(({ path, hash }) => ({ path, hash })),
      deleted: drafted
        .filter((entry) => isTombstone(entry) && !hidden.has(entry.path))
        .map((entry) => entry.path),
    },
    directory,
    conflicts: layered.conflicts,
    conflicted: layered.conflicted,
    behind: layered.behind,
    local,
    rewritten,
  };
}

/** The files of a planned revision, passed to the schema version choice and to validation. */
export interface PlannedRevisionFiles {
  /** The files of the planned revision. */
  directory: LayeredWorkingDirectory;
  /** Local draft paths excluded from the revision. */
  local: readonly string[];
  /** The revision the deployment serves, which is the parent of the planned revision. */
  served: DeploymentRevision;
}

export interface PublishDraftOptions extends Omit<PublicationOptions, 'conflicts'> {
  /** When `true`, plans and validates the revision without publishing it or changing the draft. */
  dryRun: boolean;
  /**
   * Whether the publication may change which Noemata builds can read the
   * deployment (see `RequiredVersionBump`). With `false`, a publication that
   * raises the schema version or records a different hash for the same version
   * throws `RequiredVersionBumpRefusedError` before validation, including in a
   * dry run. Drafts without changes do not require approval.
   */
  bumpRequiredVersion: boolean;
  /** Inspects the selected revision before validation or installation, after conflict refusal. */
  onPlan?(plan: PublicationPlan, signal: AbortSignal): Promise<void>;
  /**
   * Validates the planned revision and its references. Return `false` to
   * cancel publication. A revision without changes is not checked.
   */
  validate: ((revision: PlannedRevisionFiles, signal: AbortSignal) => Promise<boolean>) | null;
  /**
   * Installs what the planned revision declares outside its files, such as
   * database resources. It runs after `validate` and before the revision is
   * stored; when it throws, nothing is published. With `null`, only files are
   * published. A dry run calls it with mode `plan`, so it reports what it
   * would install; a dry run installs nothing. A draft without changes calls
   * it for the served revision and runs `activate` and `settle` without moving
   * the head.
   */
  install:
    | ((
        directory: LayeredWorkingDirectory,
        signal: AbortSignal,
        mode: PublicationInstallMode,
      ) => Promise<PublicationInstallation>)
    | null;
}

/** Whether an installation runs, or only reports what it would run. */
export type PublicationInstallMode = 'install' | 'plan';

/** What an installation leaves for the head swap and for after it. */
export interface PublicationInstallation {
  /** Runs right before the head compare-and-swap; when it throws, the head does not move. */
  activate(signal: AbortSignal): Promise<void>;
  /**
   * Runs after the head moved and the draft recorded its new base. A failure
   * is thrown to the caller; the revision stays published.
   */
  settle(signal: AbortSignal): Promise<void>;
  /**
   * Ends what the installation holds, such as its lock on the database. The
   * publication calls it once it is done with the installation, whether it
   * published, lost the head, or failed.
   */
  release(): Promise<void>;
}

/** The plan of a publication, reported for every outcome. */
export interface PublicationReport {
  /** The revision the deployment served when the publication was planned. */
  served: DeploymentRevision;
  /** The planned revision. The deployment serves it only after a `published` result. */
  revision: DeploymentRevision;
  changes: readonly DeploymentChange[];
  /** The paths that changed in both the draft and the deployment. A publication with conflicts is refused. */
  conflicts: readonly PublicationConflict[];
  behind: readonly string[];
  /** The sorted paths of the draft's local files. The revision does not include them. */
  local: readonly string[];
  /**
   * Compatibility bump made by the planned revision, or `null` when the
   * revision preserves the served schema version and hash, or publication is
   * `unchanged`.
   */
  bump: RequiredVersionBump | null;
}

/**
 * - `conflicted`: refused, because paths changed in both the draft and the
 *   deployment. A dry run is refused too.
 * - `invalid`: refused, because `validate` returned `false`.
 * - `unchanged`: files and requested migration/schema metadata are unchanged,
 *   and this build serves the current revision. Unless this is a dry run, the draft records that revision as its
 *   base, and `install` runs for it.
 * - `planned`: a dry run of a publication with changes.
 * - `published`: the deployment serves the revision, and the draft records it
 *   as its base.
 */
export type PublishDraftResult =
  | { conflicted: PublicationReport }
  | { invalid: PublicationReport }
  | { unchanged: PublicationReport }
  | { planned: PublicationReport }
  | { published: PublicationReport };

/**
 * Publishes a draft as the deployment's next revision. Plans the revision
 * with {@link planPublication}, refuses conflicts and invalid revisions,
 * publishes with a compare-and-swap on the head, and records the published
 * files as the draft's base. Rewritten files are then written back to the
 * draft if their contents have not changed since planning. Throws `StaleDeploymentError` when another
 * revision was published after the plan read the deployment.
 */
export function publishDraft(options: PublishDraftOptions): Promise<PublishDraftResult> {
  // The signal is scoped to this call, so the reads of the plan's directory end with it.
  return withScopedSignal(options.signal, (signal) => publishPlanned({ ...options, signal }));
}

async function publishPlanned(options: PublishDraftOptions): Promise<PublishDraftResult> {
  const { draft, history, dryRun, validate, install, signal } = options;
  // A conflict refuses the publication below. The plan keeps the deployment's
  // version of each conflicting path, so the reported changes leave out the
  // conflicts.
  const planned = await planPublication({ ...options, conflicts: 'theirs' });
  const { plan } = planned;
  // Replace an unsupported head even when the draft has no file changes.
  const unchanged =
    plan.changes.length === 0 &&
    (!options.refreshSchema || plan.revision.schema_hash === planned.served.schema_hash) &&
    planned.served.schema_version >= SERVED_SCHEMA_VERSIONS.oldest &&
    (options.migrations ?? []).every((id) => planned.served.migrations?.includes(id));
  const bump = unchanged ? null : requiredVersionBumpOf(planned.served, plan.revision);
  const report: PublicationReport = {
    served: planned.served,
    revision: plan.revision,
    changes: plan.changes,
    conflicts: planned.conflicts,
    behind: planned.behind,
    local: planned.local,
    bump,
  };
  if (planned.conflicts.length > 0) {
    return { conflicted: report };
  }
  await options.onPlan?.(planned, signal);
  if (unchanged) {
    if (dryRun) {
      if (install !== null) {
        await install(planned.directory, signal, 'plan');
      }
      return { unchanged: report };
    }
    const served = planned.served.id;
    await draft.settle(
      { ...planned.settlement, revision: { moved: { from: served, to: served } } },
      signal,
    );
    if (install !== null) {
      const installation = await install(planned.directory, signal, 'install');
      try {
        await installation.activate(signal);
        await installation.settle(signal);
      } finally {
        await installation.release();
      }
    }
    return { unchanged: report };
  }
  if (bump !== null && !options.bumpRequiredVersion) {
    throw new RequiredVersionBumpRefusedError(bump);
  }
  if (
    validate !== null &&
    !(await validate(
      { directory: planned.directory, local: planned.local, served: planned.served },
      signal,
    ))
  ) {
    return { invalid: report };
  }
  if (dryRun) {
    if (install !== null) {
      await install(planned.directory, signal, 'plan');
    }
    return { planned: report };
  }
  const installation =
    install === null ? null : await install(planned.directory, signal, 'install');
  try {
    await history.publish(
      plan,
      signal,
      installation === null ? null : (signal) => installation.activate(signal),
    );
    await draft.settle(
      {
        ...planned.settlement,
        revision: { moved: { from: planned.served.id, to: plan.revision.id } },
      },
      signal,
    );
    // A file edited since the plan read it keeps the edit, and stays a change.
    await draft.resolve(
      planned.rewritten.map(({ file, draft: expected }) => ({
        theirs: { path: file.path, file, expected },
      })),
      plan.revision.id,
      signal,
    );
    await installation?.settle(signal);
    return { published: report };
  } finally {
    await installation?.release();
  }
}

/**
 * The draft as `listing` listed it, without the paths in `hidden`, so a
 * directory reads those paths from the layers below. Every listing answers
 * from `listing`, so the directory never lists the draft itself. Reads go to
 * the draft.
 */
function listedDraft(
  draft: DraftFileLayer,
  listing: DraftListing,
  hidden: ReadonlySet<string>,
): FileLayer {
  return {
    id: draft.id,
    serves: draft.serves,
    list: async (scope, known, signal) => {
      signal.throwIfAborted();
      if (known === listing.token) {
        return 'unchanged';
      }
      const matches = createPathMatcher(scope);
      const entries = new Map(
        [...listing.published].filter(([path]) => matches(path) && !hidden.has(path)),
      );
      return { tree: { entries }, token: listing.token };
    },
    read: (entries, signal) => draft.read(entries, signal),
  };
}
