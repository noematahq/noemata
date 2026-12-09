import { describe, expect, it } from 'vitest';
import { createNonInteractiveCommandIO } from '@noemata/commands/non_interactive_command_io.ts';
import { CommandFailedError } from '@noemata/commands/command_failed_error.ts';
import { ALL_FILES, type WritableFileLayer } from '@noemata/cwd/file_layer';
import { MemoryLayer } from '@noemata/cwd/file_layer/memory';
import { hashFileContents, withHash } from '@noemata/cwd/file_system';
import { LayeredWorkingDirectory } from '@noemata/cwd/layered';
import type { PackManifest } from '@noemata/frames-store/pack_manifest.ts';
import type { AuthoredWorkflowDefinition } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import {
  CONNECTOR_DISABLE_SPEC,
  CONNECTOR_ENABLE_SPEC,
  RESOURCE_DISABLE_SPEC,
  RESOURCE_ENABLE_SPEC,
  WORKFLOW_DISABLE_SPEC,
  WORKFLOW_ENABLE_SPEC,
  type AnyEnabledSpec,
} from '@noemata/frames-schema/commands/enabled_specs.ts';
import type { EntryKind } from '@noemata/frames-schema/commands/entry_kinds.ts';
import { SILENT_COMMAND_OUTPUT } from '@noemata/commands/silent_command_output.ts';
import { createFrameFixture, type FrameFixture } from '../testing/frame_fixture.ts';
import { FrameStore } from '../store/frame_store.ts';
import { TEST_VIEW_DIALECT } from '../testing/test_view_dialect.ts';
import { setEnabled } from './enabled_commands.ts';

const SPECS: Record<EntryKind, Record<'true' | 'false', AnyEnabledSpec>> = {
  workflow: { true: WORKFLOW_ENABLE_SPEC, false: WORKFLOW_DISABLE_SPEC },
  resource: { true: RESOURCE_ENABLE_SPEC, false: RESOURCE_DISABLE_SPEC },
  connector: { true: CONNECTOR_ENABLE_SPEC, false: CONNECTOR_DISABLE_SPEC },
};

const WORKFLOW: AuthoredWorkflowDefinition = {
  title: 'Check',
  enabled: true,
  schedule: { every: '1m' },
  execute: { steps: [{ '@expr/literal': 1 }] },
};

/** A frame with a `sums` table that resources files can declare columns on. */
const FRAME = JSON.stringify(
  {
    $schema: '../../.data/schemas/frame.json',
    view: {
      tables: {
        sums: {
          timeseries: {
            from: 'otel_metrics_sum',
            timestamp: 'TimeUnix',
            identity: ['ServiceName'],
            with: { ServiceName: 'ServiceName' },
          },
        },
      },
    },
  },
  null,
  2,
);

const WORKFLOWS = JSON.stringify(
  { $schema: '../../.data/schemas/workflows.json', workflows: { check: WORKFLOW } },
  null,
  2,
);

const RESOURCES = JSON.stringify({
  resources: {
    namespace: {
      enabled: false,
      column: { table: 'sums', expression: "ResourceAttributes['service.namespace']" },
    },
  },
});

const CONNECTORS = JSON.stringify({
  connectors: { log: { enabled: true, execute: { '@expr/log': { message: 'sent' } } } },
});

/** A pack manifest for `@frames/acme/` that lists `files`. */
function manifest(...files: string[]): string {
  const value: PackManifest = {
    integrationId: 'acme',
    version: '1.0.0',
    title: null,
    icon: null,
    files: files.map((path) => ({ path, sha256: hashFileContents({ string: '' }) })),
  };
  return JSON.stringify(value);
}

/** User-authored files under `@frames/mine/` and pack files under `@frames/acme/`. */
const FILES = {
  '@frames/mine/index.frame.json': FRAME,
  '@frames/mine/alerts.workflows.json': WORKFLOWS,
  '@frames/mine/index.resources.json': RESOURCES,
  '@frames/mine/.local/team.connectors.json': CONNECTORS,
  '@frames/acme/.pack.json': manifest('index.frame.json', 'alerts.workflows.json'),
  '@frames/acme/index.frame.json': FRAME,
  '@frames/acme/alerts.workflows.json': WORKFLOWS,
};

async function run(
  fixture: FrameFixture,
  kind: EntryKind,
  enabled: boolean,
  ref: string,
  store: FrameStore = fixture.store(),
) {
  const { signal } = new AbortController();
  const result = await setEnabled(store, fixture.directory, SPECS[kind][`${enabled}`], {
    args: { ref },
    io: createNonInteractiveCommandIO(SILENT_COMMAND_OUTPUT, signal),
    signal,
  });
  return { result, text: await fixture.read(result.path) };
}

describe('setEnabled', () => {
  it('edits a user-authored file in place and keeps its formatting', async () => {
    const fixture = await createFrameFixture(FILES);
    const outcome = await run(
      fixture,
      'workflow',
      false,
      '@frames/mine/alerts.workflows.json#check',
    );
    expect(outcome).toEqual({
      result: {
        path: '@frames/mine/alerts.workflows.json',
        pointer: '/workflows/check/enabled',
        changed: true,
        applies: 'on_publish',
      },
      text: WORKFLOWS.replace('"enabled": true', '"enabled": false'),
    });
  });

  it('creates the overrides file of a pack file with the schema of its kind', async () => {
    const fixture = await createFrameFixture(FILES);
    const outcome = await run(
      fixture,
      'workflow',
      false,
      '@frames/acme/alerts.workflows.json#check',
    );
    expect({ path: outcome.result.path, text: outcome.text }).toEqual({
      path: '@frames/acme/alerts.workflows.overrides.json',
      text: `${JSON.stringify(
        {
          $schema: '../../.data/schemas/workflows.overrides.json',
          workflows: { check: { enabled: false } },
        },
        null,
        2,
      )}\n`,
    });
    const listed = await fixture.store().listWorkflows();
    expect(
      listed.entries.map((entry) => [entry.ref, entry.resolved.definition.enabled]),
    ).toContainEqual(['@frames/acme/alerts.workflows.json#check', false]);
  });

  it('edits an existing overrides file and keeps its other entries', async () => {
    const fixture = await createFrameFixture({
      ...FILES,
      '@frames/acme/alerts.workflows.overrides.json': JSON.stringify(
        { workflows: { check: { enabled: false, title: 'Mine' } } },
        null,
        2,
      ),
    });
    const outcome = await run(
      fixture,
      'workflow',
      true,
      '@frames/acme/alerts.workflows.json#check',
    );
    expect(outcome.text).toEqual(
      JSON.stringify({ workflows: { check: { enabled: true, title: 'Mine' } } }, null, 2),
    );
  });

  it('reports an entry that already has the requested state without writing', async () => {
    const fixture = await createFrameFixture(FILES);
    const outcome = await run(
      fixture,
      'workflow',
      true,
      '@frames/mine/alerts.workflows.json#check',
    );
    expect(outcome).toEqual({
      result: {
        path: '@frames/mine/alerts.workflows.json',
        pointer: '/workflows/check/enabled',
        changed: false,
        applies: 'on_publish',
      },
      text: WORKFLOWS,
    });
  });

  it('writes a boolean over an `enabled` expression, in the file or in the overrides of a pack file', async () => {
    const resources = JSON.stringify(
      {
        resources: {
          namespace: {
            enabled: { '@expr/literal': true },
            column: { table: 'sums', expression: "ResourceAttributes['service.namespace']" },
          },
        },
      },
      null,
      2,
    );
    const fixture = await createFrameFixture({
      ...FILES,
      '@frames/mine/index.resources.json': resources,
      '@frames/acme/.pack.json': manifest('index.frame.json', 'index.resources.json'),
      '@frames/acme/index.resources.json': resources,
    });
    const [unchanged, mine, pack] = [
      await run(fixture, 'resource', true, '@frames/mine/index.resources.json#namespace'),
      await run(fixture, 'resource', false, '@frames/mine/index.resources.json#namespace'),
      await run(fixture, 'resource', false, '@frames/acme/index.resources.json#namespace'),
    ];
    const listed = await fixture.store().listResources();
    expect({
      unchanged: { changed: unchanged.result.changed, text: unchanged.text },
      mine: { path: mine.result.path, text: mine.text },
      pack: { path: pack.result.path, text: pack.text },
      enabled: Object.fromEntries(listed.entries.map(({ ref, enabled }) => [ref, enabled])),
    }).toEqual({
      unchanged: { changed: false, text: resources },
      mine: {
        path: '@frames/mine/index.resources.json',
        text: resources.replace(/"enabled": \{[^}]*\}/, '"enabled": false'),
      },
      pack: {
        path: '@frames/acme/index.resources.overrides.json',
        text: `${JSON.stringify({ resources: { namespace: { enabled: false } } }, null, 2)}\n`,
      },
      enabled: {
        '@frames/mine/index.resources.json#namespace': false,
        '@frames/acme/index.resources.json#namespace': false,
      },
    });
  });

  it('applies a resource on publish and a local connector now', async () => {
    const fixture = await createFrameFixture(FILES);
    const resource = await run(
      fixture,
      'resource',
      true,
      '@frames/mine/index.resources.json#namespace',
    );
    const connector = await run(
      fixture,
      'connector',
      false,
      '@frames/mine/.local/team.connectors.json#log',
    );
    expect({
      resource: [resource.result, resource.text],
      connector: [connector.result, connector.text],
    }).toEqual({
      resource: [
        {
          path: '@frames/mine/index.resources.json',
          pointer: '/resources/namespace/enabled',
          changed: true,
          applies: 'on_publish',
        },
        RESOURCES.replace('"enabled":false', '"enabled":true'),
      ],
      connector: [
        {
          path: '@frames/mine/.local/team.connectors.json',
          pointer: '/connectors/log/enabled',
          changed: true,
          applies: 'now',
        },
        CONNECTORS.replace('"enabled":true', '"enabled":false'),
      ],
    });
  });

  it('edits the overlay that defines an entry the user-authored base lacks', async () => {
    const fixture = await createFrameFixture({
      ...FILES,
      '@frames/mine/extra.workflows.json': JSON.stringify({ workflows: {} }),
      '@frames/mine/extra.workflows.overrides.json': JSON.stringify(
        { workflows: { added: WORKFLOW } },
        null,
        2,
      ),
    });
    const outcome = await run(
      fixture,
      'workflow',
      false,
      '@frames/mine/extra.workflows.json#added',
    );
    const listed = await fixture.store().listWorkflows();
    expect({
      path: outcome.result.path,
      text: outcome.text,
      base: await fixture.read('@frames/mine/extra.workflows.json'),
      enabled: listed.entries.find((entry) => entry.name === 'added')?.resolved.definition.enabled,
    }).toEqual({
      path: '@frames/mine/extra.workflows.overrides.json',
      text: JSON.stringify({ workflows: { added: { ...WORKFLOW, enabled: false } } }, null, 2),
      base: JSON.stringify({ workflows: {} }),
      enabled: false,
    });
  });

  it.each([
    ['a ref without a name', '@frames/mine/alerts.workflows.json', 'is not a workflow ref'],
    ['a frame ref', '@frames/acme/index.frame.json#embedded', 'No workflow'],
    ['an unknown entry', '@frames/mine/alerts.workflows.json#nightly', 'No workflow'],
    ['an unknown file', '@frames/mine/other.workflows.json#check', 'No workflow'],
  ])('fails for %s', async (_, ref, message) => {
    const fixture = await createFrameFixture(FILES);
    await expect(run(fixture, 'workflow', false, ref)).rejects.toSatisfy(
      (error: unknown) => CommandFailedError.is(error) && error.message.includes(message),
    );
  });

  it('fails with the load error of a file that does not parse', async () => {
    const fixture = await createFrameFixture({
      ...FILES,
      '@frames/mine/alerts.workflows.json': '{',
    });
    await expect(
      run(fixture, 'workflow', false, '@frames/mine/alerts.workflows.json#check'),
    ).rejects.toSatisfy(
      (error: unknown) =>
        CommandFailedError.is(error) &&
        error.message.startsWith('@frames/mine/alerts.workflows.json: '),
    );
  });

  it('edits the overrides file of a user-authored file when it sets the field', async () => {
    const fixture = await createFrameFixture({
      ...FILES,
      '@frames/mine/alerts.workflows.overrides.json': JSON.stringify({
        workflows: { check: { enabled: true } },
      }),
    });
    const outcome = await run(
      fixture,
      'workflow',
      false,
      '@frames/mine/alerts.workflows.json#check',
    );
    const listed = await fixture.store().listWorkflows();
    expect({
      path: outcome.result.path,
      text: outcome.text,
      base: await fixture.read('@frames/mine/alerts.workflows.json'),
      enabled: listed.entries.find(
        (entry) => entry.ref === '@frames/mine/alerts.workflows.json#check',
      )?.resolved.definition.enabled,
    }).toEqual({
      path: '@frames/mine/alerts.workflows.overrides.json',
      text: JSON.stringify({ workflows: { check: { enabled: false } } }),
      base: WORKFLOWS,
      enabled: false,
    });
  });

  it('fails with 409 when the file changed after the store indexed it', async () => {
    const memory = new MemoryLayer({
      id: 'memory',
      files: Object.entries(FILES).map(([path, string]) =>
        withHash({ path, contents: { string } }),
      ),
      scope: ALL_FILES,
    });
    const target = '@frames/mine/alerts.workflows.json';
    // Rewrites the target on the command's read, which follows the store's read
    // of the file for the catalog, as another writer would after the store
    // listed the file. The read at the indexed hash then fails.
    let reads = 0;
    const layer: WritableFileLayer = {
      id: memory.id,
      serves: memory.serves,
      writes: memory.writes,
      list: (scope, known, signal) => memory.list(scope, known, signal),
      read: async (entries, signal) => {
        if (entries.some((entry) => entry.path === target) && ++reads === 2) {
          await memory.apply(
            [{ write: withHash({ path: target, contents: { string: `${WORKFLOWS}\n` } }) }],
            signal,
          );
        }
        return memory.read(entries, signal);
      },
      apply: (mutations, signal) => memory.apply(mutations, signal),
    };
    const { signal } = new AbortController();
    const directory = new LayeredWorkingDirectory({
      layers: [layer],
      scope: ALL_FILES,
      contents: null,
      onRefreshError: () => {},
      signal,
    });
    await directory.refresh(signal);
    const store = new FrameStore(directory.select(ALL_FILES), {
      dialect: TEST_VIEW_DIALECT,
      credentials: null,
      planner: null,
    });
    await expect(
      setEnabled(store, directory, WORKFLOW_DISABLE_SPEC, {
        args: { ref: `${target}#check` },
        io: createNonInteractiveCommandIO(SILENT_COMMAND_OUTPUT, signal),
        signal,
      }),
    ).rejects.toMatchObject({
      name: 'CommandFailedError',
      statusCode: 409,
      message: `"${target}" changed while the command ran. Run the command again.`,
    });
  });
});
