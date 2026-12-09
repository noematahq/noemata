import {
  ALL_FILES,
  type FileLayer,
  type WatchableFileLayer,
  type WritableFileLayer,
} from '@noemata/cwd/file_layer';
import { MemoryLayer } from '@noemata/cwd/file_layer/memory';
import {
  type FileContents,
  textContents,
  throwBulkErrors,
  withHash,
} from '@noemata/cwd/file_system';
import { LayeredWorkingDirectory } from '@noemata/cwd/layered';
import type { SecretDefinition } from '@noemata/frames-schema/secrets/secret_definition.ts';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import type { PageDefinition } from '@noemata/frames-schema/document/page_definition.ts';
import type {
  FrameDefinitionOverride,
  PageDefinitionOverride,
  TemplatesFileDefinitionOverride,
  WorkflowsFileDefinitionOverride,
} from '@noemata/frames-schema/override/frame_definition_override.ts';
import type { WorkflowsFileDefinition } from '@noemata/frames-schema/workflows/workflows_file_definition.ts';
import type { TemplatesFileDefinition } from '@noemata/frames-schema/templates/templates_file_definition.ts';
import type { ResourcesFileDefinition } from '@noemata/frames-schema/db/resources/resources_file_definition.ts';
import type {
  ConnectorsFileDefinition,
  ConnectorsFileDefinitionOverride,
} from '@noemata/frames-schema/connectors/connectors_file_definition.ts';
import { FrameStore, type FrameStoreOptions } from '../store/frame_store.ts';
import { TEST_VIEW_DIALECT } from './test_view_dialect.ts';

/**
 * A file a frame fixture can hold: one of the authored document kinds, a
 * `.local` override of one, raw text, or binary contents such as an Arrow
 * file. The raw-text form is how a fixture seeds a deliberately malformed file
 * (a non-string `title`, an override authoring a base-only field), so the
 * typed forms stay honest and a typo in a fixture that is meant to be valid is
 * a compile error.
 */
export type FrameFixtureFile =
  | SecretDefinition
  | FrameDefinition
  | PageDefinition
  | TemplatesFileDefinition
  | WorkflowsFileDefinition
  | ResourcesFileDefinition
  | ConnectorsFileDefinition
  | ConnectorsFileDefinitionOverride
  | FrameDefinitionOverride
  | PageDefinitionOverride
  | TemplatesFileDefinitionOverride
  | WorkflowsFileDefinitionOverride
  | string
  | Uint8Array;

/** A working directory over files in memory, and the stores that follow its refreshes. */
export interface FrameFixture {
  /** Lists the memory layer; listed once at creation. */
  readonly directory: LayeredWorkingDirectory;
  /** How often each path was read from the layer. */
  readonly reads: Map<string, number>;
  /** Paths whose reads from the layer reject while they are in the set. */
  readonly failingReads: Set<string>;
  /**
   * A store on the current tree that follows every refresh of {@link directory},
   * in the test view dialect and without a credential client or planner unless
   * `options` gives them.
   */
  store(options?: Partial<FrameStoreOptions>): FrameStore;
  /** The current text of `path`, or `null` when the fixture does not hold it. */
  read(path: string): Promise<string | null>;
  /** Writes a file (a document is JSON-serialized; raw text and binary contents are stored verbatim) and refreshes. */
  write(path: string, value: FrameFixtureFile): Promise<void>;
  /** Deletes a file and refreshes. */
  remove(path: string): Promise<void>;
}

const serialize = (value: FrameFixtureFile): FileContents =>
  value instanceof Uint8Array
    ? { binary: value }
    : { string: typeof value === 'string' ? value : JSON.stringify(value) };

/**
 * A {@link LayeredWorkingDirectory} over a {@link MemoryLayer} that holds
 * `initial`. An edit goes through `directory.bulk`, so a store made by
 * {@link FrameFixture.store} is updated the way the browser and the scheduler
 * update theirs: from the changes the refresh reports to its selection.
 */
export async function createFrameFixture(
  initial: Record<string, FrameFixtureFile>,
): Promise<FrameFixture> {
  const reads = new Map<string, number>();
  const failingReads = new Set<string>();
  // One layer stands in for every layer of a real working directory, so it accepts every path.
  const memory = new MemoryLayer({
    id: 'memory',
    files: Object.entries(initial).map(([path, value]) =>
      withHash({ path, contents: serialize(value) }),
    ),
    scope: ALL_FILES,
  });
  const layer: FileLayer & WritableFileLayer & WatchableFileLayer = {
    id: memory.id,
    serves: memory.serves,
    writes: memory.writes,
    list: (scope, known, signal) => memory.list(scope, known, signal),
    read: (entries, signal) => {
      for (const entry of entries) {
        reads.set(entry.path, (reads.get(entry.path) ?? 0) + 1);
        if (failingReads.has(entry.path)) {
          return Promise.reject(new Error(`Failed to read ${entry.path}.`));
        }
      }
      return memory.read(entries, signal);
    },
    apply: (mutations, signal) => memory.apply(mutations, signal),
    watch: (listener) => memory.watch(listener),
  };
  // The fixture lives as long as the test that made it; nothing aborts it.
  const { signal } = new AbortController();
  const directory = new LayeredWorkingDirectory({
    layers: [layer],
    scope: ALL_FILES,
    contents: null,
    onRefreshError: (error) => {
      throw error;
    },
    signal,
  });
  await directory.refresh(signal);
  return {
    directory,
    reads,
    failingReads,
    store(options) {
      return new FrameStore(directory.select(ALL_FILES), {
        credentials: null,
        planner: null,
        ...options,
        dialect: options?.dialect ?? TEST_VIEW_DIALECT,
      });
    },
    async read(path) {
      const [read] = await directory.contents.readEach([{ path, hash: null }], signal);
      return read !== undefined && 'file' in read ? textContents(read.file.contents) : null;
    },
    async write(path, value) {
      const file = withHash({ path, contents: serialize(value) });
      throwBulkErrors(
        await directory.mutate([{ write: { ...file, condition: { always: {} } } }], signal),
      );
    },
    async remove(path) {
      throwBulkErrors(
        await directory.mutate([{ delete: { path, condition: { always: {} } } }], signal),
      );
    },
  };
}

/** A store over a fixed set of files. */
export async function createMemoryFrameStore(
  files: Record<string, FrameFixtureFile>,
  options?: Partial<FrameStoreOptions>,
): Promise<FrameStore> {
  return (await createFrameFixture(files)).store(options);
}
