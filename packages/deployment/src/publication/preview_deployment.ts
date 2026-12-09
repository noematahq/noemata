import type { DeploymentHistory } from '@noemata/cwd/deployment/history';
import { planPublication, type PublicationPlan } from '@noemata/cwd/deployment/publication';
import type { DeploymentAuthor } from '@noemata/cwd/deployment/revision';
import { UnsupportedSchemaVersionError } from '@noemata/cwd/deployment/errors';
import {
  lowestPublishableSchemaVersion,
  servesSchemaVersion,
} from '@noemata/cwd/deployment/schema_version';
import type { DraftFileLayer } from '@noemata/cwd/file_layer';
import { DeploymentLayer } from '@noemata/cwd/file_layer/deployment';
import { PlannedDeploymentLayer } from '@noemata/cwd/file_layer/planned_deployment';
import type { CatalogFilter } from '@noemata/frames/shared/catalog/catalog_filter.ts';
import {
  byObjectKind,
  listObjectKeys,
  objectFilePaths,
  OBJECT_KINDS,
  type ObjectKeys,
  type ObjectKind,
} from '@noemata/frames/shared/catalog/object_keys.ts';
import type { ResourceChecks } from '@noemata/frames/shared/db/resources/check_resources.ts';
import type { FrameStore, FrameStoreOptions } from '@noemata/frames/shared/store/frame_store.ts';
import { openLayeredFrameStore } from '@noemata/frames/shared/store/open_layered_frame_store.ts';
import type { CredentialClient } from '@noemata/secrets/shared/credential_client.ts';
import type { PublishedTable } from '@noemata/frames/shared/db/resources/table_declaration.ts';
import type {
  PreviewObjectsDTO,
  PreviewUnresolvedDTO,
} from '@noemata/specs/api/deployment/deployment_specs.ts';
import type { PublicationTablesPlan } from '@noemata/specs/api/deployment/publication_plans.ts';
import { withScopedSignal } from '@noemata/std/abort.ts';
import { revisionSchemaOf } from '../schema_versions/revision_schema.ts';
import { compareObjectKeys } from './compare_object_keys.ts';
import { DraftConflictsError } from './preview_errors.ts';
import { previewSelection } from './preview_selection.ts';
import { publicationContents } from './publication_contents.ts';
import { validatePublication, type PublicationIssue } from './validate_publication.ts';

export interface PreviewDeploymentOptions {
  draft: DraftFileLayer;
  history: DeploymentHistory;
  /** Recorded on the planned revision, which a preview stores nowhere. */
  author: DeploymentAuthor;
  noemataVersion: string | null;
  /** The resource checks of the host's database driver. */
  resourceChecks: ResourceChecks;
  /** Checks the credentials that the validated secret declarations select. */
  credentials: CredentialClient | null;
  /**
   * The objects to compare. `kinds` limits comparison and validation to files
   * that declare those objects. With `changed`, only files affected by draft
   * file changes are compared and validated. `filter` narrows the comparison
   * by path and host route.
   */
  selection: { changed: boolean; filter: CatalogFilter; kinds: readonly ObjectKind[] };
  /** Whether to validate the selected files of the proposed revision. */
  validate: boolean;
  /**
   * Compares enabled `table` entries with the database catalog without
   * changing tables. `null` when the caller does not read the catalog
   * because its database is not ClickHouse or it only compares definitions.
   */
  tables:
    | ((
        declarations: readonly PublishedTable[],
        signal: AbortSignal,
      ) => Promise<PublicationTablesPlan>)
    | null;
  signal: AbortSignal;
}

export interface DeploymentPreview {
  /** The revision a publication of the draft would make. */
  plan: PublicationPlan;
  /** Objects whose definition keys differ between the revisions, by kind, sorted by ref. */
  objects: PreviewObjectsDTO;
  /** Files whose objects were not compared, sorted by revision and path. */
  unresolved: PreviewUnresolvedDTO[];
  /** Validation findings for the selected files, or `null` when `validate` is `false`. */
  issues: PublicationIssue[] | null;
  /**
   * The comparison of every enabled `table` entry of the proposed revision
   * with the catalog. `null` when `selection.kinds` excludes resources, the
   * options give no `tables`, or neither revision has an enabled `table`
   * entry.
   */
  tables: PublicationTablesPlan | null;
}

/**
 * Plans the publication of a draft and compares the definition keys of its
 * workflows, resources, connectors, and secrets with the served revision.
 * Both revisions are read without schema validation, and the proposed
 * revision is validated separately. Throws
 * {@link UnsupportedSchemaVersionError} when this build does not serve the
 * served revision and {@link DraftConflictsError} when the draft has conflicts.
 */
export function previewDeployment(options: PreviewDeploymentOptions): Promise<DeploymentPreview> {
  // The signal is scoped to this call, so the reads of the plan's directory
  // and of the compared stores end with it.
  return withScopedSignal(options.signal, async (signal) => {
    const { draft, history } = options;
    const contents = publicationContents();
    const plan = await planPublication({
      draft,
      history,
      author: options.author,
      message: 'Preview',
      noemataVersion: options.noemataVersion,
      conflicts: 'ours',
      contents,
      rewrite: null,
      schema: async ({ served }) =>
        revisionSchemaOf(lowestPublishableSchemaVersion(served.schema_version)),
      signal,
    });
    const { served } = plan;
    if (!servesSchemaVersion(served.schema_version)) {
      throw new UnsupportedSchemaVersionError(
        served.id,
        served.schema_version,
        served.required_noemata_version ?? null,
      );
    }
    if (plan.conflicts.length > 0) {
      throw new DraftConflictsError(plan.conflicts.map(({ path }) => path));
    }
    const storeOptions: FrameStoreOptions = {
      dialect: options.resourceChecks.dialect,
      resources: options.resourceChecks,
      local: false,
      credentials: null,
      planner: null,
      schemaValidation: false,
    };
    const [before, after] = await Promise.all([
      openLayeredFrameStore(
        [new DeploymentLayer({ history, revision: { pinned: { id: served.id } } })],
        storeOptions,
        contents,
        signal,
      ),
      openLayeredFrameStore(
        [new PlannedDeploymentLayer(plan.plan, history)],
        storeOptions,
        contents,
        signal,
      ),
    ]);
    const changed = plan.plan.changes.map(({ path }) => path);
    // Without `changed`, the selection only fills in `changed_by`, so it runs beside the comparison.
    const selection = previewSelection(before, after, changed);
    const only = options.selection.changed ? (await selection).paths : null;
    const { filter, kinds } = options.selection;
    const compareTables = kinds.includes('resources') ? options.tables : null;
    const [servedKeys, proposedKeys, issues, affected, tables] = await Promise.all([
      listObjectKeys(before, filter, only, kinds, signal),
      listObjectKeys(after, filter, only, kinds, signal),
      options.validate
        ? validatedPaths(after, filter, kinds, only)
            .then((validated) =>
              validatePublication({
                directory: plan.directory,
                local: plan.local,
                resources: options.resourceChecks,
                credentials: options.credentials,
                only: validated,
                draft: draft.id,
                signal,
              }),
            )
            .then(({ report }) => report.issues)
        : null,
      selection,
      compareTables === null ? null : comparedTables(before, after, compareTables, signal),
    ]);
    signal.throwIfAborted();
    const causes = new Map([...affected.causes].map(([path, from]) => [path, [...from].sort()]));
    const changedBy = (path: string) => causes.get(path) ?? [];
    return {
      plan,
      objects: byObjectKind((kind) =>
        compareObjectKeys(servedKeys[kind], proposedKeys[kind], changedBy),
      ),
      unresolved: [
        ...unresolvedFiles('served', servedKeys),
        ...unresolvedFiles('proposed', proposedKeys),
      ].sort((a, b) => a.revision.localeCompare(b.revision) || a.path.localeCompare(b.path)),
      issues,
      tables,
    };
  });
}

/**
 * Compares the enabled `table` entries of the proposed revision with the
 * catalog. Returns `null` without reading the catalog when neither revision
 * has an enabled `table` entry: a deployment owns a table only after a
 * revision or a checkout declared it, and a publication releases a table
 * that was adopted and never published.
 */
async function comparedTables(
  before: FrameStore,
  after: FrameStore,
  compare: NonNullable<PreviewDeploymentOptions['tables']>,
  signal: AbortSignal,
): Promise<PublicationTablesPlan | null> {
  const [served, proposed] = await Promise.all([
    before.resourceDeclarations(),
    after.resourceDeclarations(),
  ]);
  if (served.tableDeclarations.length === 0 && proposed.tableDeclarations.length === 0) {
    return null;
  }
  return compare(proposed.tableDeclarations, signal);
}

/**
 * The proposed files to validate: the files in `only` that declare objects of
 * `kinds` and that `filter` selects. `only` itself when neither `filter` nor
 * `kinds` narrows the selection, so pages and templates are validated too.
 */
async function validatedPaths(
  store: FrameStore,
  filter: CatalogFilter,
  kinds: readonly ObjectKind[],
  only: ReadonlySet<string> | null,
): Promise<ReadonlySet<string> | null> {
  if (filter.paths === null && filter.owner === null && kinds.length === OBJECT_KINDS.length) {
    return only;
  }
  return new Set(
    (await objectFilePaths(store, filter, kinds)).filter((path) => only === null || only.has(path)),
  );
}

function unresolvedFiles(
  revision: PreviewUnresolvedDTO['revision'],
  keys: ObjectKeys,
): PreviewUnresolvedDTO[] {
  return OBJECT_KINDS.flatMap((kind) =>
    [...keys[kind].errors].flatMap(([path, errors]) =>
      errors.map((error) => ({ revision, kind, path, message: error.message })),
    ),
  );
}
