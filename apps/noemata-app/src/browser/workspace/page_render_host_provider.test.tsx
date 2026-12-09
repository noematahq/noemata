// @vitest-environment happy-dom
import { StrictMode, useEffect } from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { collectGarbage } from '@noemata/dev-config/testing/collect_garbage.ts';
import { undisposedNodeHostCount } from '@noemata/std/node_host.ts';
import { createMockDBEngine } from '@noemata/frames/shared/blocks/nodes/testing/create_mock_db_runtime.ts';
import type { DBEngine } from '@noemata/frames/shared/db/db_engine.ts';
import type { FrameStore } from '@noemata/frames/shared/store/frame_store.ts';
import type { PageRenderHost } from '@noemata/frames/shared/store/page_render_host.ts';
import { createFrameFixture } from '@noemata/frames/shared/testing/frame_fixture.ts';
import { DBEngineReactContext } from '../db/use_db_engine.ts';
import { PageRenderHostProvider } from './page_render_host_provider.tsx';
import { usePageRenderHost } from './use_page_render_host.ts';
import { WorkspaceContext } from './workspace_context.ts';
import type { WorkspaceContextValue } from './workspace_types.ts';

/** The number of hosts the provider created, the hosts of discarded renders included. */
const created = vi.hoisted(() => ({ hosts: 0 }));

vi.mock('@noemata/frames/shared/store/page_render_host.ts', async (importOriginal) => {
  const original = await importOriginal<{ PageRenderHost: typeof PageRenderHost }>();
  class CountedPageRenderHost extends original.PageRenderHost {
    constructor(...parameters: ConstructorParameters<typeof original.PageRenderHost>) {
      super(...parameters);
      created.hosts += 1;
    }
  }
  return { ...original, PageRenderHost: CountedPageRenderHost };
});

vi.mock('../commands/use_frame_command_runner.ts', async () => {
  const { createMockCommandRunner } =
    await import('@noemata/frames/shared/commands/testing/mock_command_runner.ts');
  const runner = createMockCommandRunner();
  return { useFrameCommandRunner: () => runner };
});

afterEach(() => {
  cleanup();
});

/** What a child of the provider observed of the hosts it received. */
interface Observed {
  /** Each distinct host a render received. */
  hosts: PageRenderHost[];
  /** Whether a render or a mounted effect received a host that was already disposed. */
  receivedDisposed: boolean;
  /** Each mount and unmount of the child, in order. */
  lifecycle: ('mount' | 'unmount')[];
}

function observation(): Observed {
  return { hosts: [], receivedDisposed: false, lifecycle: [] };
}

function Probe({ observed }: { observed: Observed }) {
  const host = usePageRenderHost();
  if (!observed.hosts.includes(host)) {
    observed.hosts.push(host);
  }
  observed.receivedDisposed ||= host.disposed;
  useEffect(() => {
    observed.receivedDisposed ||= host.disposed;
  }, [host, observed]);
  useEffect(() => {
    observed.lifecycle.push('mount');
    return () => {
      observed.lifecycle.push('unmount');
    };
  }, [observed]);
  return <span>rendered</span>;
}

function tree(store: FrameStore, engine: DBEngine, observed: Observed) {
  return (
    <WorkspaceContext.Provider value={{ frameStore: store } as WorkspaceContextValue}>
      <DBEngineReactContext value={engine}>
        <PageRenderHostProvider>
          <Probe observed={observed} />
        </PageRenderHostProvider>
      </DBEngineReactContext>
    </WorkspaceContext.Provider>
  );
}

describe('PageRenderHostProvider', () => {
  it('hands its children one live host under StrictMode and disposes it after the unmount', async () => {
    const store = (await createFrameFixture({})).store();
    const attach = vi.spyOn(store, 'attachNodeHost');
    const observed = observation();

    const view = render(<StrictMode>{tree(store, createMockDBEngine(), observed)}</StrictMode>);
    await act(async () => {});
    const mounted = {
      received: observed.hosts.length,
      disposed: observed.hosts.map((host) => host.disposed),
      // A host that resolved nothing is not attached to the store, the host of a discarded render included.
      attached: attach.mock.calls.length,
    };
    view.unmount();
    await act(async () => {});

    expect({
      mounted,
      receivedDisposed: observed.receivedDisposed,
      afterUnmount: observed.hosts.map((host) => host.disposed),
    }).toEqual({
      mounted: { received: 1, disposed: [false], attached: 0 },
      receivedDisposed: false,
      afterUnmount: [true],
    });
    store.dispose();
  });

  it('counts no host of a discarded render as collected without disposal', async () => {
    const store = (await createFrameFixture({})).store();
    await collectGarbage();
    const before = { created: created.hosts, undisposed: undisposedNodeHostCount() };

    // StrictMode renders the provider twice and discards the host of one render.
    const view = render(
      <StrictMode>{tree(store, createMockDBEngine(), observation())}</StrictMode>,
    );
    await act(async () => {});
    view.unmount();
    await act(async () => {});
    await collectGarbage();

    expect({
      created: created.hosts - before.created,
      undisposed: undisposedNodeHostCount() - before.undisposed,
    }).toEqual({ created: 2, undisposed: 0 });
    store.dispose();
  });

  it('renders its children with a host in the first render', async () => {
    const store = (await createFrameFixture({})).store();
    const observed = observation();

    // A render to a string runs no effect and commits once.
    const html = renderToString(tree(store, createMockDBEngine(), observed));

    expect({ html, hosts: observed.hosts.length, disposed: observed.receivedDisposed }).toEqual({
      html: '<span>rendered</span>',
      hosts: 1,
      disposed: false,
    });
    store.dispose();
  });

  it('replaces the host when the engine is replaced, and keeps its children mounted', async () => {
    const store = (await createFrameFixture({})).store();
    const observed = observation();
    const first = createMockDBEngine();
    const second = createMockDBEngine();

    const view = render(tree(store, first, observed));
    await act(async () => {});
    view.rerender(tree(store, second, observed));
    await act(async () => {});

    expect({
      engines: observed.hosts.map((host) => (host.engine === first ? 'first' : 'second')),
      disposed: observed.hosts.map((host) => host.disposed),
      receivedDisposed: observed.receivedDisposed,
      lifecycle: observed.lifecycle,
    }).toEqual({
      engines: ['first', 'second'],
      disposed: [true, false],
      receivedDisposed: false,
      lifecycle: ['mount'],
    });
    view.unmount();
    await act(async () => {});
    store.dispose();
  });
});
