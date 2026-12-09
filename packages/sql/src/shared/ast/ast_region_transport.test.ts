import { describe, expect, it, vi } from 'vitest';
import {
  ASTAdoptedRegionError,
  ASTRegionDisposedError,
  ASTStaleFragmentError,
  ASTSyncError,
} from './ast_errors.ts';
import type { ASTFragment } from './ast_fragment.ts';
import { ASTReader } from './ast_reader.ts';
import { ASTRegion } from './ast_region.ts';
import { ASTRegionHolder } from './ast_region_holder.ts';
import { ASTRegionSender, type ASTRegionChannel } from './ast_region_sender.ts';
import {
  AST_DISPOSE_REGIONS,
  AST_FREE_CHUNKS,
  AST_REGION_KEPT,
  AST_REGION_SHARED,
  AST_SYNC_NONE,
  AST_SYNC_REGIONS,
  AST_SYNC_WORDS,
} from './ast_region_sync.ts';
import {
  AST_BOOLEAN,
  AST_CHUNK_SHIFT,
  AST_LIST_KIND,
  AST_STRING,
  AST_TRUE,
  astKind,
  astPayload,
} from './ast_words.ts';
import { ASTWriter } from './ast_writer.ts';
import type { StatementAST } from './statement_ast.ts';
import { appendStatementAST, receiveStatementAST } from './statement_ast_codec.ts';
import { countDisposalListeners } from './testing/disposal_listeners.ts';
import { heldView } from './testing/held_view.ts';
import { adoptRegion, createRegionOf, regionBuffers } from './testing/plain_region.ts';

/** A test shape with the fields `name` and `items`. */
const NODE = 8;
const FIELDS = ['name', 'items'] as const;

/** A tree that {@link write} writes: a node, a list, a string, a boolean, or a reference to a fragment. */
type Tree = string | boolean | readonly Tree[] | { name?: Tree; items?: Tree } | ASTFragment;

function write(writer: ASTWriter, tree: Tree): number {
  if (typeof tree === 'string') {
    return writer.string(tree);
  }
  if (typeof tree === 'boolean') {
    return writer.boolean(tree);
  }
  if (Array.isArray(tree)) {
    const list = writer.list(tree.length);
    tree.forEach((element: Tree, index) => writer.element(list, index, write(writer, element)));
    return list;
  }
  if ('offset' in tree) {
    return writer.reference(tree);
  }
  const node = tree as { name?: Tree; items?: Tree };
  const fields = [node.name, node.items];
  const record = writer.record(
    NODE,
    fields.reduce<number>((mask, field, index) => mask | (field === undefined ? 0 : 1 << index), 0),
  );
  fields.forEach((field, index) => {
    if (field !== undefined) {
      writer.put(record, index, write(writer, field));
    }
  });
  return record;
}

function fragment(region: ASTRegion, tree: Tree): ASTFragment {
  return new ASTWriter(region).fragment((draft) => write(draft, tree), null);
}

function statement(root: ASTFragment, regions: readonly ASTRegion[] = [root.region]): StatementAST {
  return { root, regions, parameters: [] };
}

/** The resolved value `word` as the tree that wrote it, with each reference replaced by its target. */
function serialize(reader: ASTReader, region: number, environment: number, word: number): unknown {
  switch (astKind(word)) {
    case AST_STRING:
      return reader.text(region, word);
    case AST_BOOLEAN:
      return word === AST_TRUE;
    case AST_LIST_KIND: {
      const elements = reader.elements(region, environment, word, []);
      const list: unknown[] = [];
      for (let at = 0; at < elements.length; at += 3) {
        list.push(serialize(reader, elements[at]!, elements[at + 2]!, elements[at + 1]!));
      }
      return list;
    }
    default: {
      const out: Record<string, unknown> = {};
      FIELDS.forEach((name, field) => {
        const value = reader.value(region, astPayload(word), environment, field);
        if (value !== 0) {
          out[name] = serialize(reader, reader.region, reader.environment, value);
        }
      });
      return out;
    }
  }
}

/** What a reader of `received` reads from its root. */
function read(received: StatementAST): unknown {
  const reader = new ASTReader(received.regions);
  const word = reader.root(received.root);
  return serialize(reader, reader.region, reader.environment, word);
}

interface Task {
  readonly message: unknown[];
  readonly transferList: ArrayBuffer[];
}

function encode(sender: ASTRegionSender, sent: StatementAST, values = false): Task {
  const message: unknown[] = [];
  const transferList: ArrayBuffer[] = [];
  appendStatementAST(message, transferList, sent, sender, values);
  return { message, transferList };
}

/** The statement that `holder` reads from `task` after the task crossed a thread boundary. */
function receive(holder: ASTRegionHolder, task: Task): StatementAST {
  const values = structuredClone(task.message, { transfer: task.transferList });
  return receiveStatementAST(values, 0, holder).statement;
}

/** A worker with its holder and the channel that serves its controls in post order. */
function worker() {
  const holder = new ASTRegionHolder();
  const lifetime = new AbortController();
  /** Each control posted to the worker, as the calling thread made it. */
  const controls: { name: string; value: unknown[] }[] = [];
  /** The ID of each region whose view a disposal control dropped. */
  const dropped: number[] = [];
  const channel: ASTRegionChannel = {
    signal: lifetime.signal,
    post: (name, value, transferList) => {
      // A copy, because the transfer below detaches the words of the control.
      controls.push({ name, value: structuredClone(value as unknown[]) });
      const received = structuredClone(value, { transfer: [...transferList] }) as unknown[];
      if (name === AST_SYNC_REGIONS) {
        holder.applySync(received, 1);
      } else if (name === AST_DISPOSE_REGIONS) {
        dropped.push(...holder.applyDisposals(received as number[]));
      }
    },
  };
  return { holder, lifetime, channel, controls, dropped };
}

/**
 * Encodes `sent`, dispatches it to `to` and has its holder read it, as the
 * pool runs a task. Returns the controls that the dispatch posted and the
 * received statement.
 */
function deliver(
  sender: ASTRegionSender,
  to: ReturnType<typeof worker>,
  sent: StatementAST,
): { controls: { name: string; value: unknown[] }[]; received: StatementAST } {
  const task = encode(sender, sent);
  const before = to.controls.length;
  sender.dispatch(sent.regions, to.channel);
  return { controls: to.controls.slice(before), received: receive(to.holder, task) };
}

/** Writes fragments into `region` until it adds a chunk, and returns the fragment in the new chunk. */
function grow(region: ASTRegion, name: string): ASTFragment {
  const chunks = region.indexCount;
  let last: ASTFragment;
  do {
    last = fragment(region, { name, items: Array.from({ length: 300 }, () => true) });
  } while (region.indexCount === chunks);
  return last;
}

const GROWN = (name: string) => ({ name, items: Array.from({ length: 300 }, () => true) });

/** The words copies and the shared buffers that `values` carries. */
function carried(values: readonly unknown[]): { words: number[]; buffers: number } {
  return {
    words: values.flatMap((value) => (value instanceof Int32Array ? [value.length] : [])),
    buffers: values.filter((value) => value instanceof SharedArrayBuffer).length,
  };
}

describe.each([
  ['plain', false],
  ['shared', true],
] as const)('a %s kept region', (_mode, shared) => {
  it('is carried whole by the control to a worker without it, and then by its state alone', () => {
    using region = createRegionOf(shared, true);
    const sender = new ASTRegionSender();
    const to = worker();
    const sent = statement(fragment(region, { name: 'a', items: ['b', true] }));

    const first = deliver(sender, to, sent);
    const second = deliver(sender, to, sent);
    expect({
      controls: [first.controls.map(({ name }) => name), second.controls.length],
      from: first.controls[0]!.value.slice(8, shared ? 9 : 11),
      read: read(second.received),
      view: [second.received.regions[0]!.id, second.received.regions[0]!.kept],
      shared: second.received.regions[0]!.shared,
      hash: second.received.root.hash,
    }).toEqual({
      controls: [[AST_SYNC_REGIONS], 0],
      from: shared ? [0] : [0, 0, 0],
      read: { name: 'a', items: ['b', true] },
      view: [region.id, true],
      shared,
      hash: sent.root.hash,
    });
  });

  it('carries the words appended to a chunk since the worker received it', () => {
    using region = createRegionOf(shared, true);
    const sender = new ASTRegionSender();
    const to = worker();
    deliver(sender, to, statement(fragment(region, { name: 'first', items: ['a'] })));

    const chunk = region.chunkAt(0);
    const before = { used: chunk.used, strings: chunk.strings };
    const second = statement(fragment(region, { name: 'second', items: ['a', 'new'] }));
    const appended = chunk.used - before.used + (chunk.strings - before.strings);
    const { controls, received } = deliver(sender, to, second);
    expect({
      // A worker reads the appended words of a shared chunk in place.
      carried: controls.map(({ value }) => carried(value)),
      small: appended < 32,
      read: read(received),
    }).toEqual({
      carried: shared ? [] : [{ words: [appended], buffers: 0 }],
      small: true,
      read: { name: 'second', items: ['a', 'new'] },
    });
  });

  it('carries a chunk that the region added', () => {
    using region = createRegionOf(shared, true);
    const sender = new ASTRegionSender();
    const to = worker();
    deliver(sender, to, statement(fragment(region, { name: 'first' })));

    const grown = statement(grow(region, 'grown'));
    const { controls, received } = deliver(sender, to, grown);
    expect({
      root: grown.root.offset >>> AST_CHUNK_SHIFT,
      // A plain sync also carries the fragments appended to the first chunk.
      carried: controls.map(({ value }) => carried(value)),
      read: read(received),
      indexCount: received.regions[0]!.indexCount,
      again: deliver(sender, to, grown).controls.length,
    }).toEqual({
      root: 1,
      carried: [
        shared
          ? { words: [], buffers: 1 }
          : { words: [expect.any(Number), expect.any(Number)], buffers: 0 },
      ],
      read: GROWN('grown'),
      indexCount: 2,
      again: 0,
    });
  });

  it('refuses a root whose chunk the region freed, and reads the fragment written into the chunk', () => {
    using region = createRegionOf(shared, true);
    const sender = new ASTRegionSender();
    const to = worker();
    const old = statement(fragment(region, { name: 'old', items: ['dropped'] }));
    deliver(sender, to, old);

    region.free(0);
    const next = statement(fragment(region, { name: 'next' }));
    expect(old.root.stale).toBe(true);
    expect(() => deliver(sender, to, old)).toThrow(ASTStaleFragmentError);

    const { controls, received } = deliver(sender, to, next);
    expect({
      controls: controls.length,
      read: read(received),
      generation: received.regions[0]!.generation(0),
      rootGeneration: received.root.generation,
    }).toEqual({
      // The control before the refused task brought the copy to the state after the free.
      controls: 0,
      read: { name: 'next' },
      generation: region.generation(0),
      rootGeneration: next.root.generation,
    });
  });

  it('carries the words written into a chunk that was freed before the worker received the region', () => {
    using region = createRegionOf(shared, true);
    const sender = new ASTRegionSender();
    const to = worker();
    fragment(region, { name: 'dropped' });
    const second = statement(grow(region, 'second'));
    region.free(0);
    deliver(sender, to, second);

    let reused: ASTFragment;
    do {
      reused = fragment(region, GROWN('reused'));
    } while (reused.offset >>> AST_CHUNK_SHIFT !== 0);
    const { controls, received } = deliver(sender, to, statement(reused));
    expect({
      controls: controls.length,
      read: read(received),
      state: [region.indexCount, region.freePoint],
      generation: received.regions[0]!.generation(0),
    }).toEqual({
      controls: shared ? 0 : 1,
      read: GROWN('reused'),
      state: [2, 1],
      generation: region.generation(0),
    });
  });

  it('is read by a task that was encoded before a later control brought the view further', () => {
    using region = createRegionOf(shared, true);
    const sender = new ASTRegionSender();
    const to = worker();
    const early = statement(fragment(region, { name: 'early' }));
    deliver(sender, to, early);
    const task = encode(sender, early);
    deliver(sender, to, statement(grow(region, 'later')));
    expect(read(receive(to.holder, task))).toEqual({ name: 'early' });
  });

  it('is refused at encoding and at dispatch once it is disposed', () => {
    const region = createRegionOf(shared, true);
    const sender = new ASTRegionSender();
    const sent = statement(fragment(region, { name: 'gone' }));
    encode(sender, sent);
    region[Symbol.dispose]();
    expect(() => encode(sender, sent)).toThrow(ASTRegionDisposedError);
    expect(() => sender.dispatch(sent.regions, worker().channel)).toThrow(ASTRegionDisposedError);
  });

  it('is dropped at its disposal by a control to each worker that holds it, and to no other worker', () => {
    const disposed = createRegionOf(shared, true);
    using live = createRegionOf(shared, true);
    const sender = new ASTRegionSender();
    const [holding, other, never] = [worker(), worker(), worker()];
    const view = deliver(sender, holding, statement(fragment(disposed, { name: 'dropped' })))
      .received.regions[0]!;
    deliver(sender, other, statement(fragment(live, { name: 'kept' })));
    const before = [holding, other, never].map(({ controls }) => controls.length);

    disposed[Symbol.dispose]();
    expect({
      controls: [holding, other, never].map(({ controls }, index) =>
        controls.slice(before[index]).map(({ name, value }) => [name, value]),
      ),
      dropped: holding.dropped,
      view: view.disposed,
      held: heldView(holding.holder, disposed),
    }).toEqual({
      controls: [[[AST_DISPOSE_REGIONS, [disposed.id]]], [], []],
      dropped: [disposed.id],
      view: true,
      held: null,
    });
  });

  it('drops the record of a worker whose channel ends, and carries the region whole to the next worker', () => {
    using region = createRegionOf(shared, true);
    const sender = new ASTRegionSender();
    const ended = worker();
    const sent = statement(fragment(region, { name: 'kept' }));
    deliver(sender, ended, sent);
    const posted = vi.spyOn(ended.channel, 'post');
    ended.lifetime.abort();
    const next = worker();
    const { controls } = deliver(sender, next, sent);
    const other = createRegionOf(shared, true);
    deliver(sender, next, statement(fragment(other, { name: 'other' })));
    other[Symbol.dispose]();
    expect({
      from: controls[0]!.value.slice(8, shared ? 9 : 11),
      ended: posted.mock.calls.length,
    }).toEqual({ from: shared ? [0] : [0, 0, 0], ended: 0 });
  });

  it('holds no listener of the sender on a region or a channel once the sender is disposed', () => {
    const region = createRegionOf(shared, true);
    const listeners = countDisposalListeners(region);
    const sender = new ASTRegionSender();
    const to = worker();
    const removed = vi.spyOn(to.lifetime.signal, 'removeEventListener');
    deliver(sender, to, statement(fragment(region, { name: 'kept' })));
    sender[Symbol.dispose]();
    region[Symbol.dispose]();
    expect({ listeners, removed: removed.mock.calls.length, controls: to.controls.length }).toEqual(
      {
        listeners: { added: 1, removed: 1, called: 0 },
        removed: 1,
        controls: 1,
      },
    );
  });

  it('is referenced by a region that is not kept, which travels whole with each task', () => {
    using kept = createRegionOf(shared, true);
    const sender = new ASTRegionSender();
    const to = worker();
    const child = fragment(kept, { name: 'child', items: ['x'] });
    deliver(sender, to, statement(child));

    using run = createRegionOf(shared, false);
    const first = fragment(run, { name: 'first', items: [child] });
    const one = deliver(sender, to, statement(first, [run, kept]));
    const second = fragment(run, { name: 'second', items: [first, child, 'y'] });
    const two = deliver(sender, to, statement(second, [run, kept]));
    const childTree = { name: 'child', items: ['x'] };
    expect({
      controls: [one.controls.length, two.controls.length],
      kept: two.received.regions.map((region) => region.kept),
      second: read(two.received),
    }).toEqual({
      controls: [0, 0],
      kept: [false, true],
      second: { name: 'second', items: [{ name: 'first', items: [childTree] }, childTree, 'y'] },
    });
    to.holder.release(two.received.regions);
    expect(two.received.regions.map((region) => region.disposed)).toEqual([true, false]);
  });
});

/** The name and value of each control posted to `to` from the control at `from`. */
function postedSince(to: ReturnType<typeof worker>, from: number): [string, unknown[]][] {
  return to.controls.slice(from).map(({ name, value }) => [name, value]);
}

/** A kept region with fragments in chunks 0, 1 and 2, delivered to each of `workers`. */
function threeChunks(
  region: ASTRegion,
  sender: ASTRegionSender,
  workers: readonly ReturnType<typeof worker>[],
): StatementAST {
  fragment(region, { name: 'first' });
  grow(region, 'second');
  const third = statement(grow(region, 'third'));
  for (const to of workers) {
    deliver(sender, to, third);
  }
  return third;
}

describe.each([
  ['plain', false],
  ['shared', true],
] as const)('the chunk frees of a %s kept region', (_mode, shared) => {
  it('reach each idle worker that holds the region in one control after the synchronous pass', async () => {
    using region = createRegionOf(shared, true);
    using sender = new ASTRegionSender();
    const [first, second, never] = [worker(), worker(), worker()];
    threeChunks(region, sender, [first, second]);
    const before = [first, second, never].map(({ controls }) => controls.length);

    region.free(0);
    region.free(1);
    region.free(0);
    const synchronous = [first, second, never].map((to, index) => postedSince(to, before[index]!));
    await Promise.resolve();
    expect({
      synchronous,
      posted: [first, second, never].map((to, index) => postedSince(to, before[index]!)),
    }).toEqual({
      synchronous: [[], [], []],
      posted: [
        [[AST_FREE_CHUNKS, [region.id, 0, 1, region.id, 1, 1]]],
        [[AST_FREE_CHUNKS, [region.id, 0, 1, region.id, 1, 1]]],
        [],
      ],
    });
  });

  it('are posted before the sync of a dispatch in the same tick, and not again by the flush', async () => {
    using region = createRegionOf(shared, true);
    using sender = new ASTRegionSender();
    const to = worker();
    const third = threeChunks(region, sender, [to]);
    const before = to.controls.length;

    region.free(0);
    sender.dispatch(third.regions, to.channel);
    await Promise.resolve();
    expect(
      postedSince(to, before).map(([name, value]) => [
        name,
        name === AST_FREE_CHUNKS ? value : null,
      ]),
    ).toEqual([
      [AST_FREE_CHUNKS, [region.id, 0, 1]],
      // A plain copy takes the free point of the owner; a shared view reads it in place.
      ...(shared ? [] : [[AST_SYNC_REGIONS, null]]),
    ]);
  });

  it('are not posted by a flush that was queued before the sender was disposed', async () => {
    using region = createRegionOf(shared, true);
    const sender = new ASTRegionSender();
    const to = worker();
    threeChunks(region, sender, [to]);
    const before = to.controls.length;

    region.free(0);
    sender[Symbol.dispose]();
    await Promise.resolve();
    expect(postedSince(to, before)).toEqual([]);
  });

  it('are not posted for a region that was disposed in the same tick', async () => {
    const region = createRegionOf(shared, true);
    using sender = new ASTRegionSender();
    const to = worker();
    threeChunks(region, sender, [to]);
    const before = to.controls.length;

    region.free(0);
    region.free(1);
    region[Symbol.dispose]();
    await Promise.resolve();
    expect(postedSince(to, before)).toEqual([[AST_DISPOSE_REGIONS, [region.id]]]);
  });
});

describe.each([
  ['plain', false],
  ['shared', true],
] as const)('a %s region that is not kept', (_mode, shared) => {
  it('is read from its task by a worker that never saw it, without a control', () => {
    using run = createRegionOf(shared, false);
    const sent = statement(fragment(run, { name: 'run', items: ['a', false] }));
    const { controls, received } = deliver(new ASTRegionSender(), worker(), sent);
    expect({ controls, read: read(received), shared: received.regions[0]!.shared }).toEqual({
      controls: [],
      read: { name: 'run', items: ['a', false] },
      shared,
    });
  });

  it('is sent once when the statement lists it twice', () => {
    using run = createRegionOf(shared, false);
    const sent = statement(fragment(run, { name: 'run' }), [run, run]);
    const { received } = deliver(new ASTRegionSender(), worker(), sent);
    expect({ regions: received.regions.length, read: read(received) }).toEqual({
      regions: 1,
      read: { name: 'run' },
    });
  });
});

describe('a plain region that is not kept', () => {
  it('is copied by the words and the strings in use, and not by the capacity of its chunks', () => {
    using run = createRegionOf(false, false);
    while (run.indexCount < 6) {
      grow(run, 'filler');
    }
    run.reset();
    const tree = { name: 'small', items: Array.from({ length: 40 }, () => true) };
    const task = encode(new ASTRegionSender(), statement(fragment(run, tree)));
    // The lengths before the task crosses the boundary, which detaches the words.
    const { words } = carried(task.message);
    const received = receive(new ASTRegionHolder(), task);
    const view = received.regions[0]!;
    expect({
      capacity: run.bytes,
      buffers: task.transferList.length,
      words: words.map((length) => length < 64),
      // The copy of the chunk in use, and one header-only chunk for the five chunk indexes after it.
      bytes: view.bytes - (3 + words[0]!) * 4,
      indexCount: view.indexCount,
      read: read(received),
    }).toEqual({
      capacity: 258_048,
      buffers: 1,
      words: [true],
      bytes: 12,
      indexCount: run.indexCount,
      read: tree,
    });
  });

  it('refuses a reference into a chunk that the region emptied, as its owner does', () => {
    using run = createRegionOf(false, false);
    const old = fragment(run, { name: 'old' });
    let referencing: ASTFragment;
    do {
      referencing = fragment(run, { name: 'referencing', items: [old, GROWN('filler')] });
    } while (referencing.offset >>> AST_CHUNK_SHIFT === 0);
    run.free(0);

    const sent = statement(referencing);
    const task = encode(new ASTRegionSender(), sent);
    const received = receive(new ASTRegionHolder(), task);
    expect({
      chunks: task.message.filter((value) => value instanceof Int32Array).length,
      indexCount: received.regions[0]!.indexCount,
    }).toEqual({ chunks: 1, indexCount: 2 });
    expect(() => read(sent)).toThrow(ASTStaleFragmentError);
    expect(() => read(received)).toThrow(ASTStaleFragmentError);
  });
});

describe('a malformed regions run', () => {
  it('is refused by a holder with a typed error, and changes nothing the holder holds', () => {
    using region = createRegionOf(false, true);
    const sender = new ASTRegionSender();
    const to = worker();
    const sent = statement(fragment(region, { name: 'held' }));
    deliver(sender, to, sent);
    const state = [region.id, AST_REGION_KEPT, region.indexCount, 0, region.writePoint];
    const runs: Record<string, unknown[]> = {
      'a negative number of regions': [-1],
      'a fraction as the number of regions': [0.5],
      'a sync of an unknown kind': [1, ...state, 7],
      'a words sync of a shared region': [
        1,
        ...[region.id, AST_REGION_KEPT | AST_REGION_SHARED, 1, 0, 0],
        ...[AST_SYNC_WORDS, 0, 0, 0, 0],
      ],
      'a region that is not kept and has no sync': [1, region.id + 1000, 0, 1, 0, 0, AST_SYNC_NONE],
      'a run that ends after its message': [2, ...state, AST_SYNC_NONE],
      'a kept region that the holder lacks': [
        1,
        region.id + 1000,
        AST_REGION_KEPT,
        1,
        0,
        0,
        AST_SYNC_NONE,
      ],
      'a chunk that carries more words than its copy takes': [
        1,
        ...[region.id + 1000, 0, 1, 0, 40],
        ...[AST_SYNC_WORDS, 0, 0, 0, 1],
        ...[0, 1, 16, 0, 3, 0, 0, new Int32Array(40)],
      ],
    };
    const outcome = (run: () => unknown) => {
      try {
        run();
        return 'read';
      } catch (error) {
        return ASTSyncError.is(error) ? 'ASTSyncError' : String(error);
      }
    };
    const outcomes = Object.fromEntries(
      Object.entries(runs).map(([name, values]) => [
        name,
        outcome(() => to.holder.receive(values, 0)),
      ]),
    );
    const syncs = {
      'a sync for another state': outcome(() =>
        to.holder.applySync([1, ...state, AST_SYNC_WORDS, 0, 0, 0, 0], 0),
      ),
      'a sync of a region that is not kept': outcome(() =>
        to.holder.applySync([1, region.id + 1000, 0, 1, 0, 0, AST_SYNC_WORDS, 0, 0, 0, 0], 0),
      ),
    };
    expect({
      outcomes,
      syncs,
      read: read(receive(to.holder, encode(sender, sent))),
    }).toEqual({
      outcomes: Object.fromEntries(Object.keys(runs).map((name) => [name, 'ASTSyncError'])),
      syncs: {
        'a sync for another state': 'ASTSyncError',
        'a sync of a region that is not kept': 'ASTSyncError',
      },
      read: { name: 'held' },
    });
  });
});

describe('the parameters of a statement', () => {
  it('arrive as values when the task carries values', () => {
    using run = createRegionOf(false, false);
    const sent: StatementAST = {
      root: fragment(run, { name: 'root' }),
      regions: [run],
      parameters: [1, 'a', [1, 2], null],
    };
    const task = encode(new ASTRegionSender(), sent, true);
    const values = structuredClone(task.message, { transfer: task.transferList });
    const received = receiveStatementAST(values, 0, new ASTRegionHolder());
    expect({
      parameters: received.statement.parameters,
      end: received.end === values.length,
    }).toEqual({ parameters: [1, 'a', [1, 2], null], end: true });
  });

  it('arrive as positions when the task carries no values', () => {
    using run = createRegionOf(false, false);
    const sent: StatementAST = {
      root: fragment(run, { name: 'root' }),
      regions: [run],
      parameters: ['x', { large: true }, 3],
    };
    const task = encode(new ASTRegionSender(), sent, false);
    expect(task.message).not.toContain('x');
    const values = structuredClone(task.message, { transfer: task.transferList });
    const received = receiveStatementAST(values, 0, new ASTRegionHolder());
    expect({
      parameters: received.statement.parameters,
      end: received.end === values.length,
    }).toEqual({ parameters: [0, 1, 2], end: true });
  });
});

describe.each([
  ['plain', false],
  ['shared', true],
] as const)('the view a holder has of a %s kept region', (_mode, shared) => {
  it('is one view through appended words and an added chunk', () => {
    using region = createRegionOf(shared, true);
    const sender = new ASTRegionSender();
    const to = worker();
    const first = statement(fragment(region, { name: 'first' }));
    const view = deliver(sender, to, first).received.regions[0]!;

    const appended = deliver(sender, to, statement(fragment(region, { name: 'appended' })));
    const grown = deliver(sender, to, statement(grow(region, 'grown')));
    const again = deliver(sender, to, first);
    expect({
      appended: appended.received.regions[0] === view,
      grown: grown.received.regions[0] === view,
      again: again.received.regions[0] === view,
      chunks: view.indexCount === region.indexCount,
      read: read(again.received),
    }).toEqual({ appended: true, grown: true, again: true, chunks: true, read: { name: 'first' } });
  });

  it.each([
    ['a kept region', true],
    ['a region that is not kept', false],
  ] as const)(
    'reads a string of 200,000 code units of %s, whose chunk takes two chunk indexes',
    (_name, kept) => {
      using region = createRegionOf(shared, kept);
      const text = Array.from({ length: 200_000 }, (_, index) =>
        String.fromCharCode(0x20 + (index % 0xd000)),
      ).join('');
      const { received } = deliver(
        new ASTRegionSender(),
        worker(),
        statement(fragment(region, { name: text })),
      );
      const name = (read(received) as { name: string }).name;
      expect({
        indexes: [region.indexCount, received.regions[0]!.indexCount],
        length: name.length,
        equal: name === text,
      }).toEqual({ indexes: [2, 2], length: 200_000, equal: true });
    },
  );
});

describe('an adopted region', () => {
  it('rejects a free and a write, and leaves the generation of the owner unchanged', () => {
    using owner = createRegionOf(true, true);
    fragment(owner, { name: 'owned' });
    using view = adoptRegion(owner.id, true, regionBuffers(owner));

    expect(() => view.free(0)).toThrow(ASTAdoptedRegionError);
    expect(() => fragment(view, { name: 'written' })).toThrow(ASTAdoptedRegionError);
    expect(owner.generation(0)).toBe(0);
  });

  it('writes no word of a chunk it adopts', () => {
    using view = ASTRegion.adoptEmpty(1, false, true);
    const buffer = new ArrayBuffer(64);
    view.adoptChunk(buffer);

    expect(Array.from(new Int32Array(buffer).subarray(0, 3))).toEqual([0, 0, 0]);
  });
});
