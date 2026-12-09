import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ALL_FILES,
  type WatchableFileLayer,
  type WritableFileLayer,
} from '@noemata/cwd/file_layer';
import { MemoryLayer } from '@noemata/cwd/file_layer/memory';
import { FileNotFoundError, textContents, withHash } from '@noemata/cwd/file_system';
import { LayeredWorkingDirectory } from '@noemata/cwd/layered';
import {
  createEditorWorkingDirectory,
  type EditorWorkingDirectory,
} from '../../workspace/editor_working_directory.ts';
import { EditorStore } from './editor_store.ts';
import { ReadOnlyFileError } from './editor_store_errors.ts';
import type { ResolveFileAccess } from './file_access.ts';

const WRITABLE: ResolveFileAccess = async () => ({ type: 'writable' });

/** An in-memory workspace whose external changes can be driven by the test. */
function makeWorkspace(initial: Record<string, string> = {}) {
  const files = new Map(Object.entries(initial));
  const memory = new MemoryLayer({
    id: 'disk',
    files: [...files].map(([path, string]) => withHash({ path, contents: { string } })),
  });
  let writeError: Error | null = null;
  // The editor's writes go through this wrapper; external writes go to `memory` directly.
  const layer: WritableFileLayer & WatchableFileLayer = {
    id: memory.id,
    serves: memory.serves,
    writes: memory.writes,
    list: (scope, known, signal) => memory.list(scope, known, signal),
    read: (entries, signal) => memory.read(entries, signal),
    apply: async (mutations, signal) => {
      if (writeError) {
        throw writeError;
      }
      for (const mutation of mutations) {
        if ('write' in mutation) {
          files.set(mutation.write.path, textContents(mutation.write.contents));
        } else {
          files.delete(mutation.delete.path);
        }
      }
      await memory.apply(mutations, signal);
    },
    watch: (listener) => memory.watch(listener),
  };
  const lifetime = new AbortController();
  lifetimes.push(lifetime);
  const workspace = createEditorWorkingDirectory(
    new LayeredWorkingDirectory({
      layers: [layer],
      scope: ALL_FILES,
      contents: null,
      onRefreshError: (error) => {
        throw error;
      },
      signal: lifetime.signal,
    }),
    lifetime.signal,
  );

  /** Simulate an external writer: update the file (null = delete); the layer announces the change. */
  function external(path: string, contents: string | null): void {
    if (contents === null) {
      files.delete(path);
      void memory.apply([{ delete: { path } }], lifetime.signal);
    } else {
      files.set(path, contents);
      void memory.apply(
        [{ write: withHash({ path, contents: { string: contents } }) }],
        lifetime.signal,
      );
    }
  }

  /** Make every subsequent write reject, to exercise failed-save paths. */
  function failWritesWith(error: Error): void {
    writeError = error;
  }

  return { workspace, files, external, failWritesWith };
}

const lifetimes: AbortController[] = [];

/** Let the store's async change/save handlers settle. */
function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function editBuffer(store: EditorStore, path: string, text: string): void {
  store.getSnapshot().handles.get(path)!.doc.getText('root').insert(0, text);
}

describe('EditorStore', () => {
  let store: EditorStore;

  beforeEach(() => {
    store = new EditorStore(makeWorkspace().workspace, WRITABLE);
  });
  afterEach(() => {
    store.destroy();
    lifetimes.splice(0).forEach((lifetime) => lifetime.abort());
  });

  it('opens files and activates the last requested', async () => {
    const { workspace } = makeWorkspace({ 'a.json': '1', 'b.json': '2' });
    store = new EditorStore(workspace, WRITABLE);

    await store.open(['a.json', 'b.json']);

    const snapshot = store.getSnapshot();
    expect([...snapshot.openPaths]).toEqual(['a.json', 'b.json']);
    expect(snapshot.activePath).toBe('b.json');
    expect(snapshot.handles.get('a.json')!.getContents()).toBe('1');
  });

  it('restores persisted files and activates the persisted tab', async () => {
    const { workspace } = makeWorkspace({ 'a.json': '1', 'b.json': '2' });
    store = new EditorStore(workspace, WRITABLE);

    await store.restore(['a.json', 'b.json', 'gone.json'], 'a.json');

    const snapshot = store.getSnapshot();
    expect({ openPaths: [...snapshot.openPaths], activePath: snapshot.activePath }).toEqual({
      openPaths: ['a.json', 'b.json'],
      activePath: 'a.json',
    });
  });

  it('keeps a file opened during restoration active', async () => {
    const { workspace } = makeWorkspace({ 'a.json': '1', 'b.json': '2', 'c.json': '3' });
    let release!: () => void;
    const restorationReads = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slow: EditorWorkingDirectory = {
      ...workspace,
      read: async (options) => {
        if (options.path !== 'c.json') {
          await restorationReads;
        }
        return workspace.read(options);
      },
    };
    store = new EditorStore(slow, WRITABLE);

    const restoring = store.restore(['a.json', 'b.json'], 'a.json');
    await store.open('c.json');
    expect(store.activePath).toBe('c.json');
    release();
    await restoring;

    const snapshot = store.getSnapshot();
    expect({ openPaths: [...snapshot.openPaths], activePath: snapshot.activePath }).toEqual({
      openPaths: ['c.json', 'a.json', 'b.json'],
      activePath: 'c.json',
    });
  });

  it('skips files that cannot be read', async () => {
    const { workspace } = makeWorkspace({ 'a.json': '1' });
    store = new EditorStore(workspace, WRITABLE);

    await store.open(['missing.json', 'a.json']);

    expect([...store.getSnapshot().openPaths]).toEqual(['a.json']);
  });

  it('rejects with the read error when the requested file cannot be read', async () => {
    const { workspace } = makeWorkspace({ 'a.json': '1' });
    store = new EditorStore(workspace, WRITABLE);

    await expect(store.open(['a.json', 'missing.json'])).rejects.toSatisfy(FileNotFoundError.is);

    expect({
      openPaths: [...store.getSnapshot().openPaths],
      activePath: store.getSnapshot().activePath,
    }).toEqual({ openPaths: ['a.json'], activePath: 'a.json' });
  });

  it('silently resets a clean buffer when the file changes on disk', async () => {
    const ws = makeWorkspace({ 'a.json': 'one' });
    store = new EditorStore(ws.workspace, WRITABLE);
    await store.open('a.json');

    ws.external('a.json', 'two');
    await tick();

    expect(store.getSnapshot().handles.get('a.json')!.getContents()).toBe('two');
    expect(store.getSnapshot().conflicts.has('a.json')).toBe(false);
  });

  it('raises a modified conflict when the file changes with unsaved edits', async () => {
    const ws = makeWorkspace({ 'a.json': 'one' });
    store = new EditorStore(ws.workspace, WRITABLE);
    await store.open('a.json');
    editBuffer(store, 'a.json', 'mine ');

    ws.external('a.json', 'theirs');
    await tick();

    const conflict = store.getSnapshot().conflicts.get('a.json');
    expect(conflict).toEqual({ type: 'modified', theirContents: 'theirs' });
    // Buffer is left untouched until the user resolves.
    expect(store.getSnapshot().handles.get('a.json')!.getContents()).toBe('mine one');
  });

  it('acceptRemote adopts the disk version and clears the conflict', async () => {
    const ws = makeWorkspace({ 'a.json': 'one' });
    store = new EditorStore(ws.workspace, WRITABLE);
    await store.open('a.json');
    editBuffer(store, 'a.json', 'mine ');
    ws.external('a.json', 'theirs');
    await tick();

    store.acceptRemote('a.json');

    expect(store.getSnapshot().conflicts.has('a.json')).toBe(false);
    expect(store.getSnapshot().handles.get('a.json')!.getContents()).toBe('theirs');
    expect(store.getSnapshot().handles.get('a.json')!.hasUnsavedChanges).toBe(false);
  });

  it('keepLocal force-overwrites disk with the buffer', async () => {
    const ws = makeWorkspace({ 'a.json': 'one' });
    store = new EditorStore(ws.workspace, WRITABLE);
    await store.open('a.json');
    editBuffer(store, 'a.json', 'mine ');
    ws.external('a.json', 'theirs');
    await tick();

    await store.keepLocal('a.json');

    expect(store.getSnapshot().conflicts.has('a.json')).toBe(false);
    expect(ws.files.get('a.json')).toBe('mine one');
    expect(store.getSnapshot().handles.get('a.json')!.hasUnsavedChanges).toBe(false);
  });

  it('closes a clean file deleted on disk, but conflicts when dirty', async () => {
    const ws = makeWorkspace({ 'a.json': 'one', 'b.json': 'two' });
    store = new EditorStore(ws.workspace, WRITABLE);
    await store.open(['a.json', 'b.json']);

    ws.external('a.json', null); // clean → auto-close
    await tick();
    expect([...store.getSnapshot().openPaths]).toEqual(['b.json']);

    editBuffer(store, 'b.json', 'edit ');
    ws.external('b.json', null); // dirty → conflict
    await tick();
    expect(store.getSnapshot().conflicts.get('b.json')).toEqual({ type: 'deleted' });
  });

  it('ignores its own save echoing back through the watcher', async () => {
    const ws = makeWorkspace({ 'a.json': 'one' });
    store = new EditorStore(ws.workspace, WRITABLE);
    await store.open('a.json');
    editBuffer(store, 'a.json', 'two ');

    await store.save(['a.json']);
    // The watcher reports our own write; hash matches the advanced baseline.
    ws.external('a.json', ws.files.get('a.json')!);
    await tick();

    expect(store.getSnapshot().conflicts.has('a.json')).toBe(false);
    expect(store.getSnapshot().handles.get('a.json')!.hasUnsavedChanges).toBe(false);
    expect(ws.files.get('a.json')).toBe('two one');
  });

  it('blocks save while a conflict is pending, unless forced', async () => {
    const ws = makeWorkspace({ 'a.json': 'one' });
    store = new EditorStore(ws.workspace, WRITABLE);
    await store.open('a.json');
    editBuffer(store, 'a.json', 'mine ');
    ws.external('a.json', 'theirs');
    await tick();

    await expect(store.save(['a.json'])).rejects.toThrow(/resolve the conflict/);
  });

  it('opens a file with its access and refuses to save a read-only file', async () => {
    const ws = makeWorkspace({ 'a.json': 'one' });
    store = new EditorStore(ws.workspace, async () => ({ type: 'no_writable_layer' }));
    await store.open('a.json');
    editBuffer(store, 'a.json', 'x');

    expect(store.getSnapshot().handles.get('a.json')!.access).toEqual({
      type: 'no_writable_layer',
    });
    await expect(store.save(['a.json'])).rejects.toSatisfy(ReadOnlyFileError.is);
    expect(ws.files.get('a.json')).toBe('one');
  });

  it('opens a file from a read the caller already made', async () => {
    const ws = makeWorkspace({ 'a.json': 'disk' });
    store = new EditorStore(ws.workspace, WRITABLE);
    const read = withHash({ path: 'a.json', contents: { string: 'read' } });

    await store.open('a.json', [read]);

    expect(store.getSnapshot().handles.get('a.json')!.getContents()).toBe('read');
  });

  it('reads the buffer of an open file and the saved text of any other file', async () => {
    const ws = makeWorkspace({ 'a.json': 'one', 'b.json': 'two' });
    store = new EditorStore(ws.workspace, WRITABLE);
    await store.open('a.json');
    editBuffer(store, 'a.json', 'x');

    const [a, b, missing] = await Promise.all(
      ['a.json', 'b.json', 'missing.json'].map((path) => store.contentsOf(path)),
    );

    expect({ a, b: b && { text: b.text, path: b.file?.path }, missing }).toEqual({
      a: { text: 'xone', file: null },
      b: { text: 'two', path: 'b.json' },
      missing: null,
    });
  });

  it('reactivates a neighbor when the active file closes', async () => {
    const ws = makeWorkspace({ 'a.json': '1', 'b.json': '2', 'c.json': '3' });
    store = new EditorStore(ws.workspace, WRITABLE);
    await store.open(['a.json', 'b.json', 'c.json']);
    store.setActivePath('b.json');

    store.close('b.json');
    expect(store.getSnapshot().activePath).toBe('c.json');

    store.close('c.json');
    store.close('a.json');
    expect(store.getSnapshot().activePath).toBeNull();
    expect([...store.getSnapshot().openPaths]).toEqual([]);
  });

  it('opens a path requested twice concurrently only once', async () => {
    const ws = makeWorkspace({ 'a.json': '1' });
    store = new EditorStore(ws.workspace, WRITABLE);

    await Promise.all([store.open('a.json'), store.open('a.json')]);

    expect([...store.getSnapshot().openPaths]).toEqual(['a.json']);
    expect(store.getSnapshot().handles.size).toBe(1);
  });

  it('opens and watches a path containing glob metacharacters', async () => {
    const path = '@frames/svc/{ServiceName}/index.frame.json';
    const ws = makeWorkspace({ [path]: 'one' });
    store = new EditorStore(ws.workspace, WRITABLE);

    await store.open(path); // a brace-containing path must not throw as a pattern
    ws.external(path, 'two');
    await tick();

    expect(store.getSnapshot().handles.get(path)!.getContents()).toBe('two');
  });

  it('keeps the buffer dirty when it is edited again while the save is in flight', async () => {
    const ws = makeWorkspace({ 'a.json': 'one' });
    store = new EditorStore(ws.workspace, WRITABLE);
    await store.open('a.json');
    editBuffer(store, 'a.json', 'first ');

    const saving = store.save(['a.json']); // suspends at the workspace write
    editBuffer(store, 'a.json', 'second '); // a keystroke lands mid-flight
    await saving;

    const handle = store.getSnapshot().handles.get('a.json')!;
    expect(handle.hasUnsavedChanges).toBe(true);
    expect(handle.getContents()).toBe('second first one');
    expect(ws.files.get('a.json')).toBe('first one'); // disk has the in-flight snapshot
  });

  it('keeps the conflict and buffer when the forced keepLocal write fails', async () => {
    const ws = makeWorkspace({ 'a.json': 'one' });
    store = new EditorStore(ws.workspace, WRITABLE);
    await store.open('a.json');
    editBuffer(store, 'a.json', 'mine ');
    ws.external('a.json', 'theirs');
    await tick();
    expect(store.getSnapshot().conflicts.has('a.json')).toBe(true);

    ws.failWritesWith(new Error('disk full'));
    await expect(store.keepLocal('a.json')).rejects.toThrow('disk full');

    expect(store.getSnapshot().conflicts.has('a.json')).toBe(true);
    expect(store.getSnapshot().handles.get('a.json')!.hasUnsavedChanges).toBe(true);
  });
});
