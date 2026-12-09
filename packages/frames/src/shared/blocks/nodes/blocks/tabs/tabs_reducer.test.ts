import { BehaviorSubject } from 'rxjs';
import { describe, expect, test } from 'vitest';
import type { PageDefinition } from '@noemata/frames-schema/document/page_definition.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { ROOT_FRAME_KEY } from '../../../runtime/db_runtime_context.ts';
import { testRootFrame } from '../../testing/test_root_frame.ts';
import { FRAME_ID_CONTEXT_KEY } from '../../../runtime/route_context.ts';
import { pageDocumentKind } from '../../../../document/page_document_kind.ts';
import { createFrameFixture } from '../../../../testing/frame_fixture.ts';
import { PageRenderHost } from '../../../../store/page_render_host.ts';
import { routeRenderExtend } from '../../route_render_extend.ts';
import {
  createMockDBEngine,
  createMockFrameRuntime,
} from '../../testing/create_mock_db_runtime.ts';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';
import { createMockCommandRunner } from '../../../../commands/testing/mock_command_runner.ts';
import { documentFromDefinition } from '../../../../testing/document_from_definition.ts';

describe('@block/tabs', () => {
  test('renders first tab content with tab list', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/tabs': {
        tabs: {
          items: {
            a: { title: 'Tab A', '@block/text': 'Content A' },
            b: { title: 'Tab B', '@block/text': 'Content B' },
          },
        },
      },
    });

    expect(snapshot.root!.type).toBe('@element/tabs');
    expect(snapshot.root!.props).toMatchObject({
      selectedTab: 'a',
      tabs: [
        { key: 'a', title: 'Tab A' },
        { key: 'b', title: 'Tab B' },
      ],
    });
    expect(typeof snapshot.root!.props!.setSelectedTab).toBe('function');
    engine.dispose();
  });

  test('resolves expressible titles', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/tabs': {
        tabs: {
          items: {
            a: { title: { '@expr/literal': 'Dynamic Title' }, '@block/text': 'Content' },
          },
        },
      },
    });

    expect(snapshot.root!.props).toMatchObject({
      tabs: [{ key: 'a', title: 'Dynamic Title' }],
    });
    engine.dispose();
  });

  test('renders selected tab content as children', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/tabs': {
        tabs: {
          items: {
            a: { title: 'Tab A', '@block/text': 'Content A' },
            b: { title: 'Tab B', '@block/text': 'Content B' },
          },
        },
      },
    });

    expect(snapshot.root!.props!.children).toMatchObject({
      a: { type: '@element/text', props: { text: 'Content A' } },
    });
    engine.dispose();
  });

  test('selected reads from context binding', async () => {
    const engine = await createTestEngine();
    engine.getRootContext().set('selected', new BehaviorSubject('b'));
    const snapshot = await renderAndSettle(engine, {
      '@block/tabs': {
        tabs: {
          selected: { '@expr/context_state': 'selected' },
          items: {
            a: { title: 'Tab A', '@block/text': 'Content A' },
            b: { title: 'Tab B', '@block/text': 'Content B' },
          },
        },
      },
    });

    expect(snapshot.root!.props).toMatchObject({
      selectedTab: 'b',
    });
    engine.dispose();
  });

  test('block prop extracts child using block key', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/tabs': {
        tabs: {
          items: { x: { title: 'Tab X', block: { '@block/text': 'Explicit block' } } },
        },
      },
    });

    expect(snapshot.root!.type).toBe('@element/tabs');
    expect(snapshot.root!.props).toMatchObject({
      selectedTab: 'x',
    });
    expect(snapshot.root!.props!.children).toMatchObject({
      x: { type: '@element/text', props: { text: 'Explicit block' } },
    });
    engine.dispose();
  });

  test('setSelectedTab switches content children', async () => {
    const engine = await createTestEngine();
    let snapshot = await renderAndSettle(engine, {
      '@block/tabs': {
        tabs: {
          items: {
            a: { title: 'Tab A', '@block/text': 'Content A' },
            b: { title: 'Tab B', '@block/text': 'Content B' },
          },
        },
      },
    });

    expect(snapshot.root!.props!.selectedTab).toBe('a');
    expect(snapshot.root!.props!.children).toMatchObject({
      a: { type: '@element/text', props: { text: 'Content A' } },
    });
    const childAId = (snapshot.root!.props!.children as Record<string, { id: string }>).a.id;

    const setter = snapshot.root!.props!.setSelectedTab as (next: string) => void;
    setter('b');

    await engine.waitUntilSettled();
    snapshot = engine.buildSnapshot();

    expect(snapshot.root!.props!.selectedTab).toBe('b');
    expect(snapshot.root!.props!.children).toMatchObject({
      b: { type: '@element/text', props: { text: 'Content B' } },
    });
    // Per-tab node ids: each tab's content keeps its own id, so persisted
    // per-node state (e.g. reserved heights) can't bleed across tabs.
    const childBId = (snapshot.root!.props!.children as Record<string, { id: string }>).b.id;
    expect(childBId).not.toBe(childAId);
    engine.dispose();
  });
});

describe('@block/tabs links', () => {
  /** Render as if the tree were rendering the frame `frameId`. */
  function atRoute(frameId: string, block: Block): Block {
    return {
      '@block/context': {
        extend: {
          [ROOT_FRAME_KEY]: {
            '@expr/literal': testRootFrame(frameId),
          },
        },
        block,
      },
    };
  }

  const STRIP: Block = {
    '@block/tabs': {
      links: {
        items: [
          { route: { route: 'ops', title: 'Overview' } },
          { route: { route: 'ops/cpu', title: 'CPU' } },
        ],
        '@block/text': 'slot',
      },
    },
  };

  test('resolves every trigger and hands over the slot', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, STRIP);

    // Both arms reduce to the same element; a `to` on the trigger is what makes
    // the strip navigate.
    expect(snapshot.root!.type).toBe('@element/tabs');
    expect(snapshot.root!.props).toMatchObject({
      tabs: [
        { key: '0', title: 'Overview', to: { frame_id: 'ops' } },
        { key: '1', title: 'CPU', to: { frame_id: 'ops/cpu' } },
      ],
    });
    // A navigating strip writes nothing.
    expect(snapshot.root!.props!.setSelectedTab).toBeUndefined();
    expect(snapshot.root!.props!.children).toMatchObject({
      slot: { type: '@element/text', props: { text: 'slot' } },
    });
    engine.dispose();
  });

  test('marks the trigger whose target is the frame being rendered', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, atRoute('ops/cpu', STRIP));
    expect(snapshot.root!.props!.selectedTab).toBe('1');
    engine.dispose();
  });

  test('marks against the route being shown, over the frame it renders in', async () => {
    // A page and the section filling its outlet are two routes over one
    // frame, so a strip whose targets are sections needs the route rather than
    // the frame — which is also the id a host can publish from its router
    // before the route resolves.
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          [ROOT_FRAME_KEY]: {
            '@expr/literal': testRootFrame('ops'),
          },
          [FRAME_ID_CONTEXT_KEY]: { '@expr/literal': 'ops/cpu' },
        },
        block: STRIP,
      },
    } as Block);

    expect(snapshot.root!.props!.selectedTab).toBe('1');
    engine.dispose();
  });

  test('the deepest containing target wins, not every ancestor', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, atRoute('ops/cpu/cores', STRIP));
    expect(snapshot.root!.props!.selectedTab).toBe('1');
    engine.dispose();
  });

  test('no trigger is current when the route is elsewhere', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, atRoute('@opentelemetry', STRIP));
    expect(snapshot.root!.props!.selectedTab).toBeUndefined();
    engine.dispose();
  });

  test('a bare id shorthand titles the trigger with the id', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/tabs': {
        links: { items: [{ route: 'ops' }], '@block/text': 'slot' },
      },
    });
    expect(snapshot.root!.props).toMatchObject({
      tabs: [{ key: '0', title: 'ops', to: { frame_id: 'ops' } }],
    });
    engine.dispose();
  });

  test('resolves expressible titles and target params', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/tabs': {
        links: {
          items: [
            {
              route: {
                route: '@opentelemetry/services/{ServiceName}',
                params: { ServiceName: { '@expr/literal': 'checkout' } },
                title: { '@expr/literal': 'Traces' },
              },
            },
          ],
          block: { '@block/text': 'slot' },
        },
      },
    });

    expect(snapshot.root!.props).toMatchObject({
      tabs: [
        {
          title: 'Traces',
          to: { frame_id: '@opentelemetry/services/checkout' },
        },
      ],
    });
    engine.dispose();
  });

  test('a target whose placeholder resolves empty leaves the trigger inert', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/tabs': {
        links: {
          items: [
            {
              route: {
                route: '@opentelemetry/services/{ServiceName}',
                params: { ServiceName: { '@expr/literal': '' } },
                title: 'Service',
              },
            },
          ],
          '@block/text': 'slot',
        },
      },
    });

    expect(snapshot.root!.props!.tabs).toEqual([{ key: '0', title: 'Service' }]);
    engine.dispose();
  });
});

describe('@block/tabs children', () => {
  /** A page declaring two sections, as the runtime's document. */
  const HUB_PAGE = documentFromDefinition(
    pageDocumentKind,
    {
      title: 'Hub',
      routes: {
        default: 'overview',
        children: {
          overview: { title: 'Overview', block: { '@block/text': 'overview' } },
          cpu: { title: 'CPU', block: { '@block/text': 'cpu' } },
        },
      },
      page: { '@block/outlet': {} },
    } as PageDefinition,
    { path: '@frames/hub/index.page.json' },
  );

  const STRIP: Block = { '@block/tabs': { children: ['overview', 'cpu'] } };

  /**
   * Render the strip inside the page that declares its sections, as the route
   * `frameId` — the page's own id when nothing is passed.
   */
  async function renderStrip(frameId?: string) {
    const engine = await createTestEngine(
      undefined,
      undefined,
      undefined,
      createMockFrameRuntime({ document: HUB_PAGE }),
    );
    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          [ROOT_FRAME_KEY]: { '@expr/literal': testRootFrame('hub') },
          ...(frameId === undefined
            ? {}
            : { [FRAME_ID_CONTEXT_KEY]: { '@expr/literal': frameId } }),
        },
        block: STRIP,
      },
    } as Block);
    engine.dispose();
    return snapshot;
  }

  test('titles and links every section it names, over the outlet they render into', async () => {
    const snapshot = await renderStrip();

    expect(snapshot.root!.type).toBe('@element/tabs');
    expect(snapshot.root!.props).toMatchObject({
      tabs: [
        { key: 'overview', title: 'Overview', to: { frame_id: 'hub/overview' } },
        { key: 'cpu', title: 'CPU', to: { frame_id: 'hub/cpu' } },
      ],
    });
    // A navigating strip writes nothing, and its slot is the page's outlet.
    expect(snapshot.root!.props!.setSelectedTab).toBeUndefined();
    expect(Object.keys(snapshot.root!.props!.children as object)).toEqual(['slot']);
  });

  test('marks the section being shown', async () => {
    const snapshot = await renderStrip('hub/cpu');
    expect(snapshot.root!.props!.selectedTab).toBe('cpu');
  });

  test('marks the default section once the page’s own URL resolves to it', async () => {
    // `routes.default` resolves in place, so the route being shown at `hub` is
    // `hub/overview` — which is the id the host publishes once it has resolved.
    expect((await renderStrip('hub/overview')).root!.props!.selectedTab).toBe('overview');
    // Until then the router's own path is published, and no trigger spells it.
    expect((await renderStrip('hub')).root!.props!.selectedTab).toBeUndefined();
  });

  test('leaves a key the page does not declare inert', async () => {
    const engine = await createTestEngine(
      undefined,
      undefined,
      undefined,
      createMockFrameRuntime({ document: HUB_PAGE }),
    );
    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          [ROOT_FRAME_KEY]: { '@expr/literal': testRootFrame('hub') },
        },
        block: { '@block/tabs': { children: ['gone'] } },
      },
    } as Block);

    // Titled by its key and with nowhere to go, which the component renders as
    // a disabled trigger; `validatePageSections` reports it offline.
    expect(snapshot.root!.props).toMatchObject({ tabs: [{ key: 'gone', title: 'gone' }] });
    expect((snapshot.root!.props!.tabs as { to?: unknown }[])[0]!.to).toBeUndefined();
    engine.dispose();
  });
});

describe('@block/tabs inherited sections', () => {
  test.each([
    { path: '+/hub', selected: 'overview', routeId: '+/hub' },
    {
      path: 'services/checkout/+/hub',
      selected: 'overview',
      routeId: 'services/{ServiceName}/+/hub',
    },
    {
      path: 'services/checkout/+/hub/cpu',
      selected: 'cpu',
      routeId: 'services/{ServiceName}/+/hub',
    },
    {
      path: 'services/shop%2Fcheckout/+/hub/cpu',
      selected: 'cpu',
      routeId: 'services/{ServiceName}/+/hub',
    },
  ])('keeps section links and selection under $path', async ({ path, selected, routeId }) => {
    const strip: Block = { '@block/tabs': { children: ['overview', 'cpu'] } };
    const files = await createFrameFixture({
      '@frames/services/{ServiceName}/index.frame.json': {
        scope: { params: ['ServiceName'] },
        view: { tables: {} },
      },
      '@frames/+/hub/index.frame.json': { view: { tables: {} } },
      '@frames/+/hub/index.page.json': {
        title: 'Hub',
        routes: {
          default: 'overview',
          children: {
            overview: { title: 'Overview', block: { '@block/text': 'overview' } },
            cpu: { title: 'CPU', block: { '@block/text': 'cpu' } },
          },
        },
        page: strip,
      },
    });
    const store = files.store();
    const descent = await store.resolveRouteDescent(path);
    using host = new PageRenderHost(store, createMockDBEngine(), createMockCommandRunner());
    using lease = await host.resolve(descent.host.frameId);
    const { runtime } = lease;
    const engine = await createTestEngine(undefined, undefined, undefined, runtime, host);
    try {
      const snapshot = await renderAndSettle(engine, {
        '@block/context': {
          extend: routeRenderExtend({
            section: descent.section,
            frameId: descent.section!.frameId,
          }),
          block: strip,
        },
      });
      expect({
        routeId: runtime.frame.route?.routeId,
        frameId: runtime.frame.route?.frameId,
        tabs: snapshot.root!.props!.tabs,
        selectedTab: snapshot.root!.props!.selectedTab,
      }).toEqual({
        routeId,
        frameId: descent.host.frameId,
        tabs: [
          {
            key: 'overview',
            title: 'Overview',
            to: { frame_id: `${descent.host.frameId}/overview` },
          },
          {
            key: 'cpu',
            title: 'CPU',
            to: { frame_id: `${descent.host.frameId}/cpu` },
          },
        ],
        selectedTab: selected,
      });
    } finally {
      engine.dispose();
    }
  });
});
