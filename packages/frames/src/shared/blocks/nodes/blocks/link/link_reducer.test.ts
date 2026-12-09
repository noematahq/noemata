import { describe, expect, test } from 'vitest';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { ROOT_FRAME_KEY } from '../../../runtime/db_runtime_context.ts';
import { testRootFrame } from '../../testing/test_root_frame.ts';
import { FrameLinkParamError, LinkRefError } from '../../../../store/link_errors.ts';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';

/**
 * Render `block` as if the tree were rendering the frame `frameId`.
 *
 * The engine already seeds a root frame id, so this shadows it the way
 * `@block/frame` injects its own — through a `@block/context` extend.
 */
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

describe('@block/link', () => {
  test('renders a URL target with its text', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/link': { to: { url: 'https://example.com', text: 'Click here' } },
    });
    expect(snapshot.root!.type).toBe('@element/link');
    expect(snapshot.root!.props).toMatchObject({
      to: { url: 'https://example.com' },
      // A URL names no route, so it can never be the frame on screen.
      current: false,
      display: 'inline',
      size: 'sm',
      icon: true,
    });
    expect(snapshot.root!.props!.children).toBeDefined();
    engine.dispose();
  });

  test('passes an authored icon: false to the element', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/link': { to: { url: '/a', icon: false, text: 'A' } },
    });
    expect(snapshot.root!.props).toMatchObject({ icon: false });
    engine.dispose();
  });

  test("gives the text the link's size", async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/link': { to: { url: 'https://example.com', size: 'lg', text: 'Docs' } },
    });
    expect(snapshot.root!.props).toMatchObject({ size: 'lg' });
    expect(snapshot.root!.props!.children).toMatchObject({
      type: '@element/text',
      props: { text: 'Docs', size: 'lg' },
    });
    engine.dispose();
  });

  test('passes text props to the text and box props to the anchor', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/link': {
        to: {
          url: 'https://example.com',
          text: 'Docs',
          weight: 'bold',
          color: 'muted',
          white_space: 'nowrap',
          max_width: '40c',
          padding: 'sm',
        },
      },
    });
    expect(snapshot.root!.props).toMatchObject({
      color: 'muted',
      maxWidth: '40c',
      padding: 'sm',
    });
    expect(snapshot.root!.props!.children).toMatchObject({
      props: { text: 'Docs', weight: 'bold', color: 'muted', whiteSpace: 'nowrap' },
    });
    expect(snapshot.root!.props!.children).not.toHaveProperty('props.maxWidth');
    engine.dispose();
  });

  test('an authored icon replaces the trailing icon, and false hides it', async () => {
    const engine = await createTestEngine();
    const replaced = await renderAndSettle(engine, {
      '@block/link': { to: { url: '/a', text: 'A', icon: 'file' } },
    });
    expect(replaced.root!.props).toMatchObject({ icon: false });
    expect(replaced.root!.props!.children).toMatchObject({
      props: { icon: { iconType: 'file', position: 'before' } },
    });
    const hidden = await renderAndSettle(engine, {
      '@block/link': { to: { url: '/a', text: 'A', icon: false } },
    });
    expect(hidden.root!.props).toMatchObject({ icon: false });
    expect(hidden.root!.props!.children).not.toHaveProperty('props.icon');
    engine.dispose();
  });

  test('appends query params to a URL target', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/link': {
        to: { url: '/search', query: { q: 'traces', page: '2' }, text: 'Search' },
      },
    });
    expect(snapshot.root!.props).toMatchObject({ to: { url: '/search?q=traces&page=2' } });
    engine.dispose();
  });

  test('resolves a frame target to a frame id', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/link': { route: { route: 'dashboard', text: 'Dashboard' } },
    });
    expect(snapshot.root!.props).toMatchObject({ to: { frame_id: 'dashboard' } });
    engine.dispose();
  });

  test('takes a frame id verbatim', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/link': {
        frame_id: { frame_id: 'services/checkout', text: 'Checkout' },
      },
    });
    expect(snapshot.root!.props).toMatchObject({
      to: { frame_id: 'services/checkout' },
    });
    engine.dispose();
  });

  test('substitutes expressible params into the placeholders', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: { Name: { '@expr/state': 'checkout' } },
        block: {
          '@block/link': {
            route: {
              route: 'services/{ServiceName}',
              params: { ServiceName: { '@expr/handlebars': '{{Name}}' } },
              '@block/text': 'Service',
            },
          },
        },
      },
    });
    expect(snapshot.root!.props).toMatchObject({
      to: { frame_id: 'services/checkout' },
    });
    engine.dispose();
  });

  test('a param that fills no placeholder becomes a query param', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/link': {
        route: { route: 'dashboard', params: { section: 'usage' }, text: 'Usage' },
      },
    });
    expect(snapshot.root!.props).toMatchObject({
      to: { frame_id: 'dashboard', query: { section: 'usage' } },
    });
    engine.dispose();
  });

  test('a param value carrying a slash stays inside its segment', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/link': {
        route: {
          route: 'operations/{Operation}',
          params: { Operation: 'GET /api/products' },
          '@block/text': 'Operation',
        },
      },
    });
    expect(snapshot.root!.props).toMatchObject({
      to: { frame_id: 'operations/GET%20%2Fapi%2Fproducts' },
    });
    engine.dispose();
  });

  test('errors when a placeholder has no param', async () => {
    const engine = await createTestEngine(undefined, undefined, () => {});
    const snapshot = await renderAndSettle(engine, {
      '@block/link': { route: { route: 'service/{ServiceName}', text: 'Broken' } },
    });
    expect(snapshot.errorCount).toBe(1);
    const cause = snapshot.root!.error!.cause;
    expect(FrameLinkParamError.is(cause)).toBe(true);
    expect((cause as FrameLinkParamError).missing).toEqual(['ServiceName']);
    engine.dispose();
  });

  test('resolves an expression URL against context', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: { Url: { '@expr/state': 'https://github.com/acme/repo/pull/1' } },
        block: {
          '@block/link': { to: { url: { '@expr/get_context': 'Url' }, text: 'PR' } },
        },
      },
    });
    expect(snapshot.root!.props).toMatchObject({
      to: { url: 'https://github.com/acme/repo/pull/1' },
      display: 'inline',
    });
    engine.dispose();
  });

  test('an expression URL resolving empty degrades to plain children', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: { Url: { '@expr/state': '' } },
        block: {
          '@block/link': { to: { url: { '@expr/get_context': 'Url' }, text: 'PR' } },
        },
      },
    });
    expect(snapshot.errorCount).toBe(0);
    expect(snapshot.root!.props!.to).toBeNull();
    expect(snapshot.root!.props!.children).toBeDefined();
    engine.dispose();
  });

  test('a static empty URL degrades to plain children', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/link': { to: { url: '', text: 'PR' } },
    });
    expect(snapshot.root!.props!.to).toBeNull();
    engine.dispose();
  });

  test('a placeholder param resolving empty degrades to plain children, not an error', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: { Sid: { '@expr/state': '' } },
        block: {
          '@block/link': {
            route: {
              route: 'sessions/{SessionId}',
              params: { SessionId: { '@expr/get_context': 'Sid' } },
              '@block/text': 'Session',
            },
          },
        },
      },
    });
    expect(snapshot.errorCount).toBe(0);
    expect(snapshot.root!.props!.to).toBeNull();
    engine.dispose();
  });

  test('marks the link current when it addresses the frame being rendered', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(
      engine,
      atRoute('services/checkout', {
        '@block/link': {
          route: {
            route: 'services/{ServiceName}',
            params: { ServiceName: 'checkout' },
            text: 'Checkout',
          },
        },
      }),
    );
    expect(snapshot.root!.props).toMatchObject({
      to: { frame_id: 'services/checkout' },
      current: true,
    });
    engine.dispose();
  });

  test('a link to a different route is not current', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(
      engine,
      atRoute('services/cart', {
        '@block/link': { route: { route: 'services/checkout', text: 'Checkout' } },
      }),
    );
    expect(snapshot.root!.props!.current).toBe(false);
    engine.dispose();
  });

  test('an ancestor of the current route is not itself current', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(
      engine,
      atRoute('services/checkout/logs', {
        '@block/link': { route: { route: 'services/checkout', text: 'Checkout' } },
      }),
    );
    // `current` is exact. Containment is a different relation, which a tab
    // strip uses to pick its deepest matching trigger.
    expect(snapshot.root!.props!.current).toBe(false);
    engine.dispose();
  });

  test('a link naming a route the tree is not rendering is not current', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/link': { route: { route: 'dashboard', text: 'Dashboard' } },
    });
    expect(snapshot.root!.props!.current).toBe(false);
    engine.dispose();
  });

  test('a `to` shorthand takes the URL as its text', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/link': { to: 'https://example.com' },
    });
    expect(snapshot.root!.props).toMatchObject({ to: { url: 'https://example.com' } });
    expect(snapshot.root!.props!.children).toMatchObject({
      type: '@element/text',
      props: { text: 'https://example.com' },
    });
    engine.dispose();
  });

  test('a `frame_instance` shorthand takes the id as its text', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/link': { frame_id: 'services/checkout' },
    });
    expect(snapshot.root!.props).toMatchObject({
      to: { frame_id: 'services/checkout' },
    });
    expect(snapshot.root!.props!.children).toMatchObject({
      type: '@element/text',
      props: { text: 'services/checkout' },
    });
    engine.dispose();
  });

  test('an expression `to` shorthand resolves for both the target and the text', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: { Url: { '@expr/state': 'https://example.com/pr/1' } },
        block: { '@block/link': { to: { '@expr/get_context': 'Url' } } },
      },
    });
    expect(snapshot.root!.props).toMatchObject({ to: { url: 'https://example.com/pr/1' } });
    expect(snapshot.root!.props!.children).toMatchObject({
      props: { text: 'https://example.com/pr/1' },
    });
    engine.dispose();
  });

  test('resolves an expression ID and query from context', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          Route: { '@expr/state': 'services/checkout/+/detections/@shop.errors' },
          Event: { '@expr/state': 'evt-1' },
        },
        block: {
          '@block/link': {
            frame_id: {
              frame_id: { '@expr/get_context': 'Route' },
              query: { event: { '@expr/get_context': 'Event' }, tab: 'history' },
              '@block/text': 'Open',
            },
          },
        },
      },
    });
    expect(snapshot.root!.props!.to).toEqual({
      frame_id: 'services/checkout/+/detections/@shop.errors',
      query: { event: 'evt-1', tab: 'history' },
    });
    engine.dispose();
  });

  test('renders link text without a link when the route is empty', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: { Route: { '@expr/state': '' } },
        block: { '@block/link': { frame_id: { '@expr/get_context': 'Route' } } },
      },
    });
    expect(snapshot.errorCount).toBe(0);
    expect(snapshot.root!.props!.to).toBeNull();
    engine.dispose();
  });

  test('a frame arm fills an expression id under an encoded host', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          Home: { '@expr/state': 'services/GET%20%2Fapi' },
          Key: { '@expr/state': 'a / b' },
        },
        block: {
          '@block/link': {
            route: {
              route: { '@expr/handlebars': '{{Home}}/+/detections/{Workflow}/{Key}' },
              params: { Workflow: '@shop.errors', Key: { '@expr/get_context': 'Key' } },
              '@block/text': 'Open',
            },
          },
        },
      },
    });
    expect(snapshot.root!.props!.to).toEqual({
      frame_id: 'services/GET%20%2Fapi/+/detections/@shop.errors/a%20%2F%20b',
    });
    engine.dispose();
  });

  test('a frame arm expression id resolves at the root when the host is empty', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: { Home: { '@expr/state': '' } },
        block: {
          '@block/link': {
            route: {
              route: { '@expr/handlebars': '{{#if Home}}{{Home}}/{{/if}}+/detections/{Workflow}' },
              params: { Workflow: '@shop.errors' },
              '@block/text': 'Open',
            },
          },
        },
      },
    });
    expect(snapshot.root!.props!.to).toEqual({
      frame_id: '+/detections/@shop.errors',
    });
    engine.dispose();
  });

  test('a frame arm expression id errors when a placeholder has no param', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/link': {
        route: {
          route: { '@expr/handlebars': 'services/{ServiceName}' },
          '@block/text': 'Open',
        },
      },
    });
    expect(snapshot.errorCount).toBe(1);
    expect(FrameLinkParamError.is(snapshot.root!.error!.cause)).toBe(true);
    engine.dispose();
  });

  test('a shorthand arm is still marked current', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(
      engine,
      atRoute('services/checkout', { '@block/link': { frame_id: 'services/checkout' } }),
    );
    expect(snapshot.root!.props!.current).toBe(true);
    engine.dispose();
  });

  test('resolves `file` and `ref` arms to file targets', async () => {
    const blocks: Block[] = [
      { '@block/link': { file: { path: '@frames/svc/index.frame.json', text: 'Frame' } } },
      { '@block/link': { ref: '@frames/svc/checkout.workflows.json#errors' } },
      {
        '@block/context': {
          extend: { Ref: { '@expr/literal': '@frames/svc/checkout.workflows.json#latency' } },
          block: { '@block/link': { ref: { '@expr/get_context': 'Ref' } } },
        },
      },
    ];
    // One engine renders one root, so each block gets its own.
    const engines = await Promise.all(blocks.map(() => createTestEngine()));
    const snapshots = await Promise.all(
      blocks.map((block, index) => renderAndSettle(engines[index]!, block)),
    );
    expect(snapshots.map((snapshot) => snapshot.root!.props)).toMatchObject([
      { to: { file: { path: '@frames/svc/index.frame.json', entry: null } }, current: false },
      {
        to: { file: { path: '@frames/svc/checkout.workflows.json', entry: 'errors' } },
        children: { props: { text: '@frames/svc/checkout.workflows.json#errors' } },
      },
      { to: { file: { path: '@frames/svc/checkout.workflows.json', entry: 'latency' } } },
    ]);
    engines.forEach((engine) => engine.dispose());
  });

  test('an empty `file` path degrades to plain children', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/link': { file: { path: '', text: 'No file' } },
    });
    expect(snapshot.errorCount).toBe(0);
    expect(snapshot.root!.props!.to).toBeNull();
    engine.dispose();
  });

  test('errors when a `ref` has no entry name', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/link': { ref: '@frames/svc/checkout.workflows.json' },
    });
    expect(snapshot.errorCount).toBe(1);
    expect(LinkRefError.is(snapshot.root!.error!.cause)).toBe(true);
    engine.dispose();
  });
});
