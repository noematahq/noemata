import { expect, test } from 'vitest';
import { createMockDBEngine } from '../blocks/nodes/testing/create_mock_db_runtime.ts';
import { ALL_CATALOG_FILES } from '../catalog/catalog_filter.ts';
import { createFrameFixture } from '../testing/frame_fixture.ts';
import { WorkflowRuntimeHost } from '../workflows/runtime/workflow_runtime_host.ts';

const LOCAL = '@frames/p/{Aaa}/.local/x.frame.json';
const SHARED = '@frames/p/{Service}/index.frame.json';
const HOST = '@frames/svc/index.frame.json';
const WORKFLOWS = '@frames/svc/detectors.workflows.json';
const RESOURCES = '@frames/p/{Service}/new.resources.json';

/** Lets the store apply a written file and notify its subscribers. */
async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

test('drops a host route when only the shared member changes a hosted resources marker of its view', async () => {
  // The local `{Aaa}` folder precedes the `{Service}` folder in the tree, so
  // the route trie of the store skips the frame `p/{Service}` as an ambiguous
  // dynamic segment, and the trie of its shared member holds it.
  const files = await createFrameFixture({
    [LOCAL]: { view: { tables: {} } },
    [SHARED]: {
      view: { tables: { events: { table: { from: 'events', timestamp: 'Timestamp' } } } },
    },
    [HOST]: { view: { imports: { 'p/{Service}': { tables: ['events'] } }, tables: {} } },
    [WORKFLOWS]: {
      workflows: {
        errors: {
          title: 'Errors',
          enabled: true,
          schedule: { every: '1m' },
          execute: { threshold: { from: 'events', value: 'count()' } },
        },
      },
    },
  });
  const store = files.store({ schemaValidation: false });
  using host = new WorkflowRuntimeHost(createMockDBEngine(), store);

  const first = await store.resolveHostRoute(WORKFLOWS);
  await files.write(RESOURCES, JSON.stringify({ resources: {} }));
  await flush();
  const hosts = {
    store: store.getFileFrame(RESOURCES)?.frameDocumentId ?? null,
    shared: store.shared.getFileFrame(RESOURCES)?.frameDocumentId ?? null,
  };
  const holdsFirst = store.holdsHostRoute(first);

  const { entries } = await store.listWorkflows(ALL_CATALOG_FILES);
  const entry = entries.find((candidate) => candidate.ref === `${WORKFLOWS}#errors`)!;
  let leased: { outcome: string; viewDisposed: boolean | null; firstView: boolean | null };
  try {
    using lease = await host.lease(entry.resolved, entry.path);
    const view = lease.instance.view.view;
    leased = {
      outcome: 'leased',
      viewDisposed: view.disposed,
      firstView: view === first.invocation.parameterized.view,
    };
  } catch (error) {
    leased = { outcome: (error as Error).name, viewDisposed: null, firstView: null };
  }

  expect({ hosts, holdsFirst, leased }).toEqual({
    hosts: { store: null, shared: 'p/{Service}' },
    holdsFirst: false,
    leased: { outcome: 'leased', viewDisposed: false, firstView: false },
  });
  store.dispose();
});
