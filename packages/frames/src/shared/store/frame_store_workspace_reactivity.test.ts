import { describe, it, expect } from 'vitest';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import type { ViewDefinition } from '@noemata/frames-schema/view/view_definition.ts';
import { nextNotification } from '../testing/next_store_notification.ts';
import { createFrameFixture } from '../testing/frame_fixture.ts';

const EMPTY_PAGE: Block = { '@block/fragment': null };

/** Flush a fixed number of macrotasks — enough for a fire-and-forget invalidate. */
async function flush(times = 5): Promise<void> {
  for (let i = 0; i < times; i++) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
}

/** Flush until `predicate` holds or the budget runs out. */
async function waitFor(predicate: () => boolean, times = 50): Promise<void> {
  for (let i = 0; i < times && !predicate(); i++) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
}

function definition(view: ViewDefinition): string {
  const frame: FrameDefinition = { view };
  return JSON.stringify(frame);
}

function tableView(table: string): ViewDefinition {
  return { tables: { [table]: { table: {} } } };
}

function pageFile(title: string): string {
  return JSON.stringify({ title, page: EMPTY_PAGE });
}

/** A `FrameStore` over files whose edits update it. */
async function makeReactiveStore(initial: Record<string, string>) {
  const files = await createFrameFixture(initial);
  return { store: files.store(), files };
}

describe('FrameStore updates', () => {
  it('re-resolves a frame when the workspace reports it changed', async () => {
    const path = '@frames/root.frame.json';
    const { store, files } = await makeReactiveStore({
      [path]: definition(tableView('requests')),
    });

    const before = await store.getRouteInvocation('root');
    expect([...before.parameterized.relations.keys()]).toEqual(['requests']);

    await files.write(path, definition(tableView('logs')));

    const after = await store.getRouteInvocation('root');
    expect([...after.parameterized.relations.keys()]).toEqual(['logs']);
  });

  it('ignores changes outside the frame globs', async () => {
    const { store, files } = await makeReactiveStore({
      '@frames/root.frame.json': definition(tableView('requests')),
    });
    await store.getRouteInvocation('root');
    const before = store.getRouteRevision('root');

    // Outside the frame patterns, so the update changes nothing in the store.
    await files.write('docs/readme.md', 'notes');

    expect(store.getRouteRevision('root')).toBe(before);
  });

  it('bumps a page revision when the page file changes', async () => {
    const framePath = '@frames/services/index.frame.json';
    const pagePath = '@frames/services/foo.page.json';
    const { store, files } = await makeReactiveStore({
      [framePath]: definition(tableView('requests')),
      [pagePath]: pageFile('Foo'),
    });

    await store.resolveView('services/foo');
    expect(store.getRouteRevision('services/foo')).toBe(0);

    const notified = nextNotification(store);
    await files.write(pagePath, pageFile('Renamed'));
    await notified;

    expect(store.getRouteRevision('services/foo')).toBe(1);
  });

  it('bumps a frame-served route when the page that will render it is created', async () => {
    // The route renders nothing until the page exists, so the page it is
    // waiting for is tracked as an absent dependency — otherwise authoring it
    // leaves the open route blank until a full reload.
    const framePath = '@frames/services/foo.frame.json';
    const pagePath = '@frames/services/foo.page.json';
    const { store, files } = await makeReactiveStore({
      [framePath]: definition(tableView('requests')),
    });

    await store.resolveView('services/foo');
    expect(store.getRouteRevision('services/foo')).toBe(0);

    const notified = nextNotification(store);
    await files.write(pagePath, pageFile('Foo'));
    await notified;

    expect(store.getRouteRevision('services/foo')).toBe(1);
  });

  it('bumps a page revision when its view-source frame changes', async () => {
    const framePath = '@frames/services/index.frame.json';
    const pagePath = '@frames/services/foo.page.json';
    const { store, files } = await makeReactiveStore({
      [framePath]: definition(tableView('requests')),
      [pagePath]: pageFile('Foo'),
    });

    await store.resolveView('services/foo');

    // The page borrows the frame's view, so an edit to the frame must
    // re-resolve the page even though the page file itself is untouched.
    const notified = nextNotification(store);
    await files.write(framePath, definition(tableView('logs')));
    await notified;

    expect(store.getRouteRevision('services/foo')).toBe(1);
    const after = await store.getRouteInvocation('services/foo');
    expect([...after.parameterized.relations.keys()]).toEqual(['logs']);
  });

  it('revision$ ticks for the resolved definition and ignores unrelated edits', async () => {
    const rootPath = '@frames/root.frame.json';
    const otherPath = '@frames/other.frame.json';
    const { store, files } = await makeReactiveStore({
      [rootPath]: definition(tableView('requests')),
      [otherPath]: definition(tableView('orders')),
    });

    const seen: number[] = [];
    const sub = store.revision$('root').subscribe((value) => seen.push(value));

    // Record `root`'s dependency snapshot so a later edit can bump its revision.
    await store.getRouteInvocation('root');
    await flush();
    expect(seen).toEqual([0]);

    // Editing an unrelated frame must not tick `root`'s signal.
    await files.write(otherPath, definition(tableView('shipments')));
    await flush();
    expect(seen).toEqual([0]);

    // Editing `root` itself ticks it exactly once, to a distinct value.
    await files.write(rootPath, definition(tableView('logs')));
    await waitFor(() => seen.length > 1);
    expect(seen).toHaveLength(2);
    expect(seen[1]).not.toBe(seen[0]);

    sub.unsubscribe();
  });

  it('re-bumps the revision when a broken frame is fixed (HMR recovery)', async () => {
    const path = '@frames/root.frame.json';
    const { store, files } = await makeReactiveStore({
      [path]: definition(tableView('requests')),
    });
    // Resolve once so `root` records its dependency snapshot.
    await store.getRouteInvocation('root');
    expect(store.getRouteRevision('root')).toBe(0);

    // Break it: the view references a missing frame, so resolveView throws.
    await files.write(path, definition({ imports: { missing: { tables: [] } }, tables: {} }));
    await waitFor(() => store.getRouteRevision('root') === 1);

    // The engine re-resolves the broken frame and it throws; the `finally` in
    // resolveView must still record root's baseline deps (its own file), or the
    // snapshot (dropped by the bump above) is gone and the fix goes unnoticed.
    await expect(store.getRouteInvocation('root')).rejects.toThrow();

    // Fix it. Without the recovery fix the revision would stay at 1 (the broken
    // resolve recorded nothing), so this would never reach 2.
    await files.write(path, definition(tableView('logs')));
    await waitFor(() => store.getRouteRevision('root') === 2);
    expect(store.getRouteRevision('root')).toBe(2);
  });
});
