import { describe, expect, test } from 'vitest';
import type { AbstractBlock } from '@noemata/frames-schema/blocks/block.ts';
import type { PageDefinition } from '@noemata/frames-schema/document/page_definition.ts';
import type { Snapshot, SnapshotNode } from '../../../runtime/snapshot.ts';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';
import { createMockFrameRuntime } from '../../testing/create_mock_db_runtime.ts';
import { pageDocumentKind } from '../../../../document/page_document_kind.ts';
import { documentFromDefinition } from '../../../../testing/document_from_definition.ts';

/**
 * The panel registers itself as an inspect boundary, so the root is the
 * `@element/inspectable` marker and the `@element/panel` is its child.
 * Unwrap to the panel node for the panel-shape assertions.
 */
function panelOf(snapshot: Snapshot): SnapshotNode {
  const root = snapshot.root!;
  expect(root.type).toBe('@element/inspectable');
  return root.props!.children as SnapshotNode;
}

describe('@block/panel', () => {
  test('wraps itself in @element/inspectable', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/panel': {
        title: 'Panel',
        '@block/text': 'body',
      },
    });

    expect(snapshot.root!.type).toBe('@element/inspectable');
    const panel = snapshot.root!.props!.children as SnapshotNode;
    expect(panel.type).toBe('@element/panel');
    engine.dispose();
  });

  test('marks the inspect boundary as filling when the panel fills (default), not when fixed', async () => {
    const engine = await createTestEngine();

    // Default panel fills its slot, so its inspect boundary must grow with it.
    const filling = await renderAndSettle(engine, {
      '@block/panel': { '@block/text': 'body' },
    });
    expect(filling.root!.props).toMatchObject({ fill: true });

    // A fixed-height panel shrink-wraps, so the boundary must not grow.
    const fixed = await renderAndSettle(engine, {
      '@block/panel': { height: '50r', '@block/text': 'body' },
    });
    expect(fixed.root!.props!.fill).toBeUndefined();
    engine.dispose();
  });

  test('declares a fixed authored height on the inspect boundary in pixels', async () => {
    const engine = await createTestEngine();

    const fixed = await renderAndSettle(engine, {
      '@block/panel': { height: '53r', '@block/text': 'body' },
    });
    const filling = await renderAndSettle(engine, {
      '@block/panel': { '@block/text': 'body' },
    });

    expect({ fixed: fixed.root!.props!.height, filling: filling.root!.props!.height }).toEqual({
      fixed: 212,
      filling: undefined,
    });
    engine.dispose();
  });

  test('an expression-valued height reads as filling — unknown must not collapse', async () => {
    const engine = await createTestEngine();

    // The boundary is emitted before anything resolves, so an expressible
    // dimension is genuinely unknown to it. Erring towards filling only
    // over-covers; erring the other way collapses a panel whose expression
    // resolved to `fill`.
    const snapshot = await renderAndSettle(engine, {
      '@block/panel': { height: { '@expr/literal': 'fill' }, '@block/text': 'body' },
    } as unknown as AbstractBlock);

    expect(snapshot.root!.props).toMatchObject({ fill: true });
    const panel = snapshot.root!.props!.children as SnapshotNode;
    // The panel element itself still gets the RESOLVED height.
    expect(panel.props).toMatchObject({ height: 'fill' });
    engine.dispose();
  });

  test('a panel whose TITLE expression fails is still an inspect boundary', async () => {
    const engine = await createTestEngine();

    const snapshot = await renderAndSettle(engine, {
      '@block/panel': {
        title: { '@expr/does_not_exist': {} },
        '@block/text': 'body',
      },
    } as unknown as AbstractBlock);

    // The panel props resolve alongside the body inside the boundary's own
    // node, so even a failure in the panel's own HEADER leaves the boundary
    // standing — the case a boundary emitted from the reduction cannot survive.
    expect(snapshot.root!.type).toBe('@element/inspectable');
    expect(snapshot.root!.error).toBeUndefined();
    expect((snapshot.root!.props!.children as SnapshotNode).error).toBeDefined();
    engine.dispose();
  });

  test('scrolls an overflowing body by default and fades it with content_overflow: fade', async () => {
    const engine = await createTestEngine();
    const scrolling = await renderAndSettle(engine, { '@block/panel': { '@block/text': 'body' } });
    const fading = await renderAndSettle(engine, {
      '@block/panel': { content_overflow: 'fade', '@block/text': 'body' },
    });
    expect([panelOf(scrolling).props!.overflow, panelOf(fading).props!.overflow]).toEqual([
      'scroll',
      'fade',
    ]);
    engine.dispose();
  });

  test('renders with string title', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/panel': {
        title: 'My Panel',
        '@block/text': 'Panel body',
      },
    });
    const panel = panelOf(snapshot);
    expect(panel.type).toBe('@element/panel');

    const children = panel.props!.children as Record<string, SnapshotNode>;
    expect(children).toHaveProperty('title');
    expect(children).toHaveProperty('body');
    expect(children.title.type).toBe('@element/text');
    expect(children.title.props).toMatchObject({ text: 'My Panel' });
    engine.dispose();
  });

  test('renders with expression title', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/panel': {
        title: { '@expr/literal': 'Dynamic Title' },
        '@block/text': 'body content',
      },
    });
    const panel = panelOf(snapshot);
    expect(panel.type).toBe('@element/panel');

    const children = panel.props!.children as Record<string, SnapshotNode>;
    expect(children.title.type).toBe('@element/text');
    expect(children.title.props).toMatchObject({ text: 'Dynamic Title' });
    engine.dispose();
  });

  test('merges title props over the panel title style', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/panel': {
        title: { text: 'Important', weight: 'bold', icon: 'bell' },
        '@block/text': 'body content',
      },
    });
    const children = panelOf(snapshot).props!.children as Record<string, SnapshotNode>;
    expect(children.title.type).toBe('@element/text');
    expect(children.title.props).toMatchObject({
      text: 'Important',
      size: 'md',
      weight: 'bold',
      whiteSpace: 'nowrap',
      icon: { iconType: 'bell', position: 'before' },
    });
    engine.dispose();
  });

  test('omits title and aside children when neither is set', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/panel': {
        '@block/text': 'body only',
      },
    });
    const panel = panelOf(snapshot);
    expect(panel.type).toBe('@element/panel');

    const children = panel.props!.children as Record<string, SnapshotNode>;
    expect(children).not.toHaveProperty('title');
    expect(children).not.toHaveProperty('aside');
    expect(children).toHaveProperty('body');
    expect(children.body.type).toBe('@element/text');
    engine.dispose();
  });

  test('threads the aside block into the aside child slot', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/panel': {
        title: 'Panel',
        aside: { '@block/badge': { title: 'Switcher' } },
        '@block/text': 'body',
      },
    });
    const panel = panelOf(snapshot);

    const children = panel.props!.children as Record<string, SnapshotNode>;
    expect(children.title.type).toBe('@element/text');
    expect(children.aside.type).toBe('@element/badge');
    expect(children.body.type).toBe('@element/text');
    engine.dispose();
  });

  test('resolves the link target and omits it when unauthored or empty', async () => {
    const engine = await createTestEngine();
    const linked = await renderAndSettle(engine, {
      '@block/panel': {
        title: 'Panel',
        link: { route: { route: 'services/{ServiceName}', params: { ServiceName: 'checkout' } } },
        '@block/text': 'body',
      },
    });
    expect(panelOf(linked).props!.link).toEqual({ frame_id: 'services/checkout' });

    const empty = await renderAndSettle(engine, {
      '@block/panel': { title: 'Panel', link: { to: '' }, '@block/text': 'body' },
    });
    expect(panelOf(empty).props).not.toHaveProperty('link');

    const plain = await renderAndSettle(engine, {
      '@block/panel': { title: 'Panel', '@block/text': 'body' },
    });
    expect(panelOf(plain).props).not.toHaveProperty('link');
    engine.dispose();
  });

  test('renders with description', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/panel': {
        title: 'Panel',
        description: 'Some description',
        '@block/text': 'body',
      },
    });
    const children = panelOf(snapshot).props!.children as Record<string, SnapshotNode>;
    expect(children.description).toMatchObject({
      type: '@element/tooltip',
      props: { content: 'Some description' },
    });
    expect(children.description.props).not.toHaveProperty('children');
    engine.dispose();
  });

  test('defaults padding, gap, and height, and sets no inset on an elevated surface', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/panel': {
        title: 'Panel',
        '@block/text': 'body',
      },
    });
    expect(panelOf(snapshot).props).toMatchObject({
      padding: 'lg',
      elevatedPadding: 'none',
      gap: 'md',
      height: 'fill',
    });
    engine.dispose();
  });

  test('forwards explicit padding, gap, and overrides the height default', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/panel': {
        title: 'Panel',
        padding: 'lg',
        gap: 'sm',
        height: '24r',
        '@block/text': 'body',
      },
    });
    expect(panelOf(snapshot).props).toMatchObject({ padding: 'lg', gap: 'sm', height: '24r' });
    expect(panelOf(snapshot).props).not.toHaveProperty('elevatedPadding');
    engine.dispose();
  });

  test('tags the inspect marker with its node id, resolvable to the panel source', async () => {
    const definition = {
      title: 'T',
      page: { '@block/panel': { title: 'P', '@block/text': 'body' } },
    } as PageDefinition;
    const document = documentFromDefinition(pageDocumentKind, definition, {
      path: '@frames/x.page.json',
    });
    const engine = await createTestEngine(
      undefined,
      undefined,
      undefined,
      createMockFrameRuntime({ document }),
    );

    // Render the document's own materialized page, so the panel's props are the
    // authored fragments the document tracks pointers for.
    const page = document.definition.page as AbstractBlock;
    const snapshot = await renderAndSettle(engine, page);

    expect(snapshot.root!.type).toBe('@element/inspectable');
    // The boundary's snapshot id is the engine node id; the client resolves
    // the source lazily at click time through it.
    const source = engine.getNodeSourceLocation(snapshot.root!.id)!;
    expect(source.path).toBe('@frames/x.page.json');
    expect(typeof source.line).toBe('number');
    // The line lands at (or just above) where the panel is authored, so opening
    // the file there reveals the block.
    const sourceLines = JSON.stringify(definition, null, 2).split('\n');
    expect(sourceLines.slice(source.line! - 1, source.line! + 1).join('\n')).toContain(
      '@block/panel',
    );
    engine.dispose();
  });

  test('renders with body via block property', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/panel': {
        title: 'Panel',
        block: { '@block/text': 'body via block prop' },
      },
    });
    const panel = panelOf(snapshot);
    expect(panel.type).toBe('@element/panel');

    const children = panel.props!.children as Record<string, SnapshotNode>;
    expect(children.body.type).toBe('@element/text');
    expect(children.body.props).toMatchObject({ text: 'body via block prop' });
    engine.dispose();
  });
});
