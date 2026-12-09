import noop from 'lodash-es/noop.js';
import { describe, expect, test } from 'vitest';
import type { SnapshotNode } from '../../../runtime/snapshot.ts';
import {
  createTestEngine,
  renderAndSettle,
  unwrapBoundary,
} from '../../testing/create_test_engine.ts';

/**
 * The page body is auto-wrapped in a default `@block/crosshair`, so the
 * page's single child is the crosshair element and the authored body is its
 * child. Drill through and assert the wrapper on the way.
 */
function crosshairBody(root: SnapshotNode): SnapshotNode {
  const crosshair = root.props!.children as SnapshotNode;
  expect(crosshair.type).toBe('@element/crosshair');
  return crosshair.props!.children as SnapshotNode;
}

/** The control in a page body, inside its `@element/inspectable` boundary. */
function bodyControl(root: SnapshotNode): SnapshotNode {
  return unwrapBoundary(crosshairBody(root));
}

describe('@block/page', () => {
  test('produces an @element/page with default padding, the title, and the body child', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/page': {
        title: 'Dashboard',
        '@block/text': 'Page body',
      },
    });
    expect(snapshot.root!.type).toBe('@element/page');
    expect(snapshot.root!.props).toMatchObject({ padding: 'lg', title: 'Dashboard' });

    const body = crosshairBody(snapshot.root!);
    expect(body.type).toBe('@element/text');
    expect(body.props).toMatchObject({ text: 'Page body' });
    engine.dispose();
  });

  test('omits the title when no title is given', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/page': {
        '@block/text': 'Body only',
      },
    });
    expect(snapshot.root!.type).toBe('@element/page');
    expect(snapshot.root!.props!.title).toBeUndefined();

    const body = crosshairBody(snapshot.root!);
    expect(body.type).toBe('@element/text');
    expect(body.props).toMatchObject({ text: 'Body only' });
    engine.dispose();
  });

  test('omits the title when it resolves to an empty string', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/page': {
        title: '',
        '@block/text': 'Body',
      },
    });
    expect(snapshot.root!.type).toBe('@element/page');
    expect(snapshot.root!.props!.title).toBeUndefined();
    engine.dispose();
  });

  test('resolves an expression title', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/page': {
        title: { '@expr/literal': 'Dynamic Title' },
        '@block/text': 'Body',
      },
    });
    expect(snapshot.root!.props).toMatchObject({ title: 'Dynamic Title' });
    engine.dispose();
  });

  test('honours an explicit padding token', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/page': {
        padding: 'xl',
        title: 'Title',
        '@block/text': 'Body',
      },
    });
    expect(snapshot.root!.props).toMatchObject({ padding: 'xl' });
    engine.dispose();
  });

  test('seeds the body `_timerange` slot when `timerange` is given', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/page': {
        title: 'Scoped',
        // A writable state Subject so the picker (and crosshair brush) bind to it.
        timerange: { '@expr/state': { defaults: { start: 1000, end: 2000 } } },
        // Reads the default `_timerange` binding, which the page now seeds.
        block: { '@block/timerange': {} },
      },
    });
    const picker = bodyControl(snapshot.root!);
    expect(picker.type).toBe('@element/timerange');
    expect(picker.props!.timerange).toEqual({ start: 1000, end: 2000 });
    expect(picker.props!.setTimerange).toBeTypeOf('function');
    engine.dispose();
  });

  test('seeds no window of its own — the frame boundary owns that', async () => {
    // The page never binds a window; the enclosing `@block/frame` seeds it from
    // the route's `settings.default_timerange` (see `frame_reducer.test.ts`).
    // With no frame and no `timerange` prop the slot is simply absent, so a
    // picker beneath it fails to resolve rather than binding an invented window.
    const engine = await createTestEngine(undefined, undefined, noop);
    const snapshot = await renderAndSettle(engine, {
      '@block/page': {
        title: 'Root',
        block: { '@block/timerange': {} },
      },
    });
    expect(snapshot.errorCount).toBe(1);
    expect(bodyControl(snapshot.root!).error?.message).toContain(
      'Context key "_timerange" is not declared',
    );
    engine.dispose();
  });

  test('inherits an ambient `_timerange` instead of re-seeding the default', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      // A surrounding context (e.g. a host page) already provides `_timerange`.
      '@block/context': {
        extend: { _timerange: { '@expr/state': { defaults: { start: 5, end: 6 } } } },
        block: {
          '@block/page': {
            title: 'Nested',
            block: { '@block/timerange': {} },
          },
        },
      },
    });
    const picker = bodyControl(snapshot.root!);
    expect(picker.type).toBe('@element/timerange');
    // The host's window, not the last-15-minutes default.
    expect(picker.props!.timerange).toEqual({ start: 5, end: 6 });
    engine.dispose();
  });

  test('accepts the body via the explicit block property', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/page': {
        title: 'Page',
        block: { '@block/text': 'body via block prop' },
      },
    });
    const body = crosshairBody(snapshot.root!);
    expect(body.type).toBe('@element/text');
    expect(body.props).toMatchObject({ text: 'body via block prop' });
    engine.dispose();
  });
});
