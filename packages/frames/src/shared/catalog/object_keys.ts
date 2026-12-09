import { isFileOfKind, toBasePath, type FileKind } from '@noemata/frames-store/file_kinds.ts';
import { ensureError } from '@noemata/std/error.ts';
import type { FrameStore } from '../store/frame_store.ts';
import { recordEventId } from '../workflows/records/record_ids.ts';
import {
  normalizedWorkflowDefinition,
  computeWorkflowDefinitionHash,
} from '../workflows/workflow_definition_hash.ts';
import { workflowViewHash, workflowViewText } from '../workflows/workflow_view_hash.ts';
import { catalogFileMatcher, type CatalogFilter } from './catalog_filter.ts';
import type { KeyedObject, KeyedObjectListing } from './object_key.ts';

/** The kinds of objects whose definitions a publication preview compares. */
export const OBJECT_KINDS = ['workflows', 'resources', 'connectors', 'secrets'] as const;

export type ObjectKind = (typeof OBJECT_KINDS)[number];

/** The noun for one object of each kind, as listings label it. */
export const OBJECT_LABELS: Readonly<Record<ObjectKind, string>> = {
  workflows: 'workflow',
  resources: 'resource',
  connectors: 'connector',
  secrets: 'secret',
};

/** Builds a record with the value `value` returns for each object kind. */
export function byObjectKind<T>(value: (kind: ObjectKind) => T): Record<ObjectKind, T> {
  return {
    workflows: value('workflows'),
    resources: value('resources'),
    connectors: value('connectors'),
    secrets: value('secrets'),
  };
}

export type ObjectKeys = Record<ObjectKind, KeyedObjectListing>;

/** The kinds of the files that declare the objects of each kind. */
export const OBJECT_FILE_KINDS: Readonly<Record<ObjectKind, readonly FileKind[]>> = {
  workflows: ['workflows'],
  resources: ['resources'],
  connectors: ['connectors'],
  secrets: ['secret'],
};

/**
 * The paths of the files and overlays in `store` that declare objects of
 * `kinds` and that `filter` selects. An overlay is selected by its base path,
 * so an overlay whose base file is missing is included.
 */
export async function objectFilePaths(
  store: FrameStore,
  filter: CatalogFilter,
  kinds: readonly ObjectKind[],
): Promise<string[]> {
  const matches = catalogFileMatcher(
    filter,
    filter.owner?.scope === 'imports' ? await store.importedFrames(filter.owner.frameId) : null,
  );
  const tree = store.getFrameTree();
  return [...tree.entries.keys(), ...tree.overlays.keys()].filter((path) => {
    const basePath = toBasePath(path) ?? path;
    return (
      kinds.some((kind) =>
        OBJECT_FILE_KINDS[kind].some((fileKind) => isFileOfKind(basePath, fileKind)),
      ) && matches(basePath, () => store.getFileFrame(basePath))
    );
  });
}

const NO_OBJECTS: KeyedObjectListing = { entries: [], errors: new Map() };

/**
 * Lists the definition key for every object of `kinds` in files `filter`
 * selects and `only` contains. `null` for `only` keys every selected file.
 * Local files are left out, and the listings of other kinds are empty.
 *
 * - A workflow key hashes the resolved definition and the view of its host
 *   frame, as a run does.
 * - A resource key hashes the resolved entry and the host view, including documents it reads.
 *   The key of a `table` entry hashes its name, whether it is enabled, and its evaluated fields.
 * - A connector key hashes the connector the entry resolves to, including its
 *   template.
 * - A secret key hashes the declaration's source and description.
 */
export async function listObjectKeys(
  store: FrameStore,
  filter: CatalogFilter,
  only: ReadonlySet<string> | null,
  kinds: readonly ObjectKind[],
  signal: AbortSignal,
): Promise<ObjectKeys> {
  const listed = (kind: ObjectKind, list: () => Promise<KeyedObjectListing>) =>
    kinds.includes(kind) ? list() : Promise.resolve(NO_OBJECTS);
  const [workflows, resources, connectors, secrets] = await Promise.all([
    listed('workflows', () => workflowKeys(store, filter, only)),
    listed('resources', () => store.listResourceKeys(filter, only)),
    listed('connectors', () =>
      store.listConnectors(filter, only).then(({ entries, errors }) => ({
        entries: entries
          .filter((entry) => !entry.local)
          .map((entry) => keyed(entry, entry.definition)),
        errors,
      })),
    ),
    listed('secrets', () =>
      store.listSecrets(filter, signal, only).then(({ entries, errors }) => ({
        entries: entries
          .filter((entry) => !entry.local)
          .map((entry) =>
            keyed(entry, {
              description: entry.description,
              source: entry.source,
              revision: entry.revision,
              env: entry.env,
            }),
          ),
        errors,
      })),
    ),
  ]);
  return { workflows, resources, connectors, secrets };
}

async function workflowKeys(
  store: FrameStore,
  filter: CatalogFilter,
  only: ReadonlySet<string> | null,
): Promise<KeyedObjectListing> {
  const listing = await store.listWorkflows(filter, 'all', only);
  const errors = new Map(listing.errors);
  const entries = listing.entries.filter((entry) => !entry.local);
  const keys = await Promise.all(
    entries.map(async (entry) => {
      try {
        // The store keeps the host route of each host frame with its view hash.
        const view = await store.resolveHostRoute(entry.path);
        return {
          ref: entry.ref,
          path: entry.path,
          name: entry.name,
          key: computeWorkflowDefinitionHash(entry.resolved.definition, workflowViewHash(view)),
          definition: () =>
            normalizedWorkflowDefinition(entry.resolved.definition, workflowViewText(view)),
        };
      } catch (error) {
        errors.set(entry.path, [ensureError(error)]);
        return null;
      }
    }),
  );
  return {
    entries: keys
      .filter((entry): entry is KeyedObject => entry !== null && !errors.has(entry.path))
      .sort((a, b) => a.ref.localeCompare(b.ref)),
    errors,
  };
}

/** Keys an object whose definition is hashed as is. */
function keyed(
  entry: { ref: string; path: string; name: string },
  definition: unknown,
): KeyedObject {
  return {
    ref: entry.ref,
    path: entry.path,
    name: entry.name,
    key: recordEventId(definition),
    definition: () => definition,
  };
}
