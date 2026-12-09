import { describe, expect, test } from 'vitest';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { Engine } from '../../../runtime/engine.ts';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';
import { seedViewportRendering } from '../../../runtime/viewport_rendering.ts';

const lazyBlock: Block = {
  '@block/lazy': {
    placeholder: { '@block/text': 'placeholder' },
    '@block/text': 'deferred',
  },
};

/** The snapshot omits `children` when the reducer emitted `null`. */
type LazyProps = {
  visible: boolean;
  setVisible: (next: boolean) => void;
  children?: { type: string; props: Record<string, unknown> };
};

/** An engine standing in for the browser host, where deferral is enabled. */
async function createViewportEngine(): Promise<Engine> {
  const engine = await createTestEngine();
  seedViewportRendering(engine.getRootContext());
  return engine;
}

describe('@block/lazy', () => {
  test('withholds the child and shows the placeholder while hidden', async () => {
    const engine = await createViewportEngine();
    const snapshot = await renderAndSettle(engine, lazyBlock);

    const root = snapshot.root!;
    expect(root.type).toBe('@element/lazy');

    const props = root.props as LazyProps;
    expect(props.visible).toBe(false);
    expect(props.children?.type).toBe('@element/text');
    expect(props.children?.props.text).toBe('placeholder');
    engine.dispose();
  });

  test('reduces the child and drops the placeholder once visible', async () => {
    const engine = await createViewportEngine();
    const hidden = await renderAndSettle(engine, lazyBlock);
    (hidden.root!.props as LazyProps).setVisible(true);

    const shown = await renderAndSettle(engine, lazyBlock);
    const props = shown.root!.props as LazyProps;
    expect(props.visible).toBe(true);
    expect(props.children?.type).toBe('@element/text');
    expect(props.children?.props.text).toBe('deferred');
    engine.dispose();
  });

  test('leaves the placeholder slot empty when none is authored', async () => {
    const engine = await createViewportEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/lazy': { '@block/text': 'deferred' },
    });

    const props = snapshot.root!.props as LazyProps;
    expect(props.visible).toBe(false);
    expect(props.children).toBeUndefined();
    engine.dispose();
  });

  test('renders the child up front on a host with no viewport', async () => {
    // No `seedViewportRendering` — the headless default, and what any host that
    // never mounts the element component gets.
    const engine = await createTestEngine();

    const snapshot = await renderAndSettle(engine, lazyBlock);
    const props = snapshot.root!.props as LazyProps;
    expect(props.visible).toBe(true);
    expect(props.children?.props.text).toBe('deferred');
    engine.dispose();
  });

  test('supports the child provided via the explicit `block` slot', async () => {
    const engine = await createViewportEngine();
    const block: Block = { '@block/lazy': { block: { '@block/text': 'explicit-child' } } };

    const hidden = await renderAndSettle(engine, block);
    (hidden.root!.props as LazyProps).setVisible(true);

    const shown = await renderAndSettle(engine, block);
    const props = shown.root!.props as LazyProps;
    expect(props.children?.props.text).toBe('explicit-child');
    engine.dispose();
  });
});
