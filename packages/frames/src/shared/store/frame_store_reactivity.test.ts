import { describe, it, expect, vi } from 'vitest';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import type { ViewDefinition } from '@noemata/frames-schema/view/view_definition.ts';
import type { FileSelection } from '@noemata/cwd/layered/selection';
import type { PageDefinition } from '@noemata/frames-schema/document/page_definition.ts';
import { textContents } from '@noemata/cwd/file_system';
import { createFrameFixture } from '../testing/frame_fixture.ts';

function definition(view: ViewDefinition): string {
  const frame: FrameDefinition = { view };
  return JSON.stringify(frame);
}

function tableView(table: string): ViewDefinition {
  return { tables: { [table]: { table: {} } } };
}

function frameRefView(ref: string, tables: string[]): ViewDefinition {
  return { imports: { [ref]: { tables } }, tables: {} };
}

describe('FrameStore.update', () => {
  it('re-reads a frame edited in place and bumps its view revision', async () => {
    const path = '@frames/root.frame.json';
    const files = await createFrameFixture({
      [path]: definition(tableView('requests')),
    });
    const store = files.store();
    const onChange = vi.fn();
    store.subscribe(onChange);

    const before = await store.getRouteInvocation('root');
    expect([...before.parameterized.relations.keys()]).toEqual(['requests']);
    expect(store.getRouteRevision('root')).toBe(0);

    await files.write(path, definition(tableView('logs')));

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(store.getRouteRevision('root')).toBe(1);
    const after = await store.getRouteInvocation('root');
    expect([...after.parameterized.relations.keys()]).toEqual(['logs']);
  });

  it('leaves a view untouched when an unrelated frame changes', async () => {
    const other = '@frames/other.frame.json';
    const files = await createFrameFixture({
      '@frames/root.frame.json': definition(tableView('requests')),
      [other]: definition(tableView('spans')),
    });
    const store = files.store();

    await store.getRouteInvocation('root');
    expect(store.getRouteRevision('root')).toBe(0);

    await files.write(other, definition(tableView('spans_v2')));

    // `other` changed, but `root` does not depend on it.
    expect(store.getRouteRevision('root')).toBe(0);
  });

  it('bumps a view when a frame it references changes', async () => {
    const child = '@frames/child.frame.json';
    const files = await createFrameFixture({
      '@frames/root.frame.json': definition(frameRefView('child', ['requests'])),
      [child]: definition(tableView('requests')),
    });
    const store = files.store();

    const before = await store.getRouteInvocation('root');
    expect(before.parameterized.relations.get('requests')?.table).toBe('requests');
    expect(store.getRouteRevision('root')).toBe(0);

    await files.write(
      child,
      definition({ tables: { requests: { table: { from: 'otel_requests' } } } }),
    );

    expect(store.getRouteRevision('root')).toBe(1);
    const after = await store.getRouteInvocation('root');
    expect(after.parameterized.relations.get('requests')?.table).toBe('otel_requests');
  });

  it('reports changed files, frame files and table files alike, after the store moved to the new tree', async () => {
    const frame = '@frames/root.frame.json';
    const csv = '@frames/data/prices.csv';
    const files = await createFrameFixture({
      [frame]: definition(tableView('requests')),
      [csv]: 'price\n1\n',
    });
    const store = files.store();
    const changes: Array<{ paths: string[]; contents: string }> = [];
    store.fileChanges$.subscribe((paths) => {
      void store.read(csv).then((contents) => {
        changes.push({ paths: [...paths].sort(), contents: textContents(contents) });
      });
    });

    await files.write(csv, 'price\n2\n');
    await files.write(frame, definition(tableView('logs')));
    await vi.waitFor(() => expect(changes).toHaveLength(2));

    expect(changes).toEqual([
      { paths: [csv], contents: 'price\n2\n' },
      { paths: [frame], contents: 'price\n2\n' },
    ]);
  });

  it('stops notifying after unsubscribe', async () => {
    const files = await createFrameFixture({
      '@frames/root.frame.json': definition(tableView('requests')),
    });
    const store = files.store();
    const onChange = vi.fn();
    const unsubscribe = store.subscribe(onChange);

    unsubscribe();
    await files.write('@frames/root.frame.json', definition(tableView('logs')));

    expect(onChange).not.toHaveBeenCalled();
  });

  it('re-emits the reloaded tree to frameTree$ consumers', async () => {
    const path = '@frames/a.frame.json';
    const files = await createFrameFixture({
      [path]: definition(tableView('requests')),
    });
    const store = files.store();

    const trees: string[][] = [];
    const subscription = store.frameTree$.subscribe((tree) => trees.push([...tree.entries.keys()]));

    store.getFrameTree();
    await files.write('@frames/b.frame.json', definition(tableView('logs')));
    store.getFrameTree();

    subscription.unsubscribe();
    expect(trees.at(-1)).toEqual(['@frames/a.frame.json', '@frames/b.frame.json']);
  });
});

describe('FrameStore page loads across a move', () => {
  const FRAME: FrameDefinition = { view: { tables: { requests: { table: {} } } } };
  const page = (title: string): PageDefinition => ({ title, page: { '@block/fragment': null } });

  it('rereads a page at its new path when a coalesced load retries after the move', async () => {
    const files = await createFrameFixture({
      '@frames/root.frame.json': FRAME,
      '@frames/root/index.page.json': page('index'),
    });
    // Without local files the store reads its own tree rather than a shared member store.
    const store = files.store({ local: false });
    // Hold the first read open until the page has moved to its flat path, so
    // the load that joined it retries against the changed tree.
    const selection = (store as unknown as { files: FileSelection }).files;
    const read = selection.read.bind(selection);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.spyOn(selection, 'read').mockImplementationOnce(
      async (paths: readonly string[], signal: AbortSignal) => {
        await gate;
        return read(paths, signal);
      },
    );
    const first = store.tryGetPageDocument('root');
    const joined = store.tryGetPageDocument('root');
    await files.write('@frames/root.page.json', page('flat'));
    release();
    expect((await first)?.definition.title).toBe('index');
    expect((await joined)?.definition.title).toBe('flat');
    expect((await store.tryGetPageDocument('root'))?.definition.title).toBe('flat');
  });
});
