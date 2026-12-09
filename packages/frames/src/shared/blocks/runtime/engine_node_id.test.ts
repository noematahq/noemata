import { describe, expect, test } from 'vitest';
import { type AbstractBlock } from '@noemata/frames-schema/blocks/block.ts';
import { createTestEngine, renderAndSettle } from '../nodes/testing/create_test_engine.ts';
import { useDeclaredId } from './hooks/use_declared_id.ts';
import { useState } from './hooks/use_state.ts';
import type { Reducer, ReducerResult } from './reducer.ts';
import type { SnapshotNode } from './snapshot.ts';
import type { RuntimeError } from './engine_errors.ts';

/**
 * The declared-id alias: a block returns a `declaredId` (from its props) and the
 * engine registers it as an alias onto the node's positional id — so the node is
 * addressable and reportable by that id, without changing the node id itself.
 */

/** A leaf block that declares its top-level `id` as a node alias. */
const idLeaf: Reducer = {
  reduce: (props): ReducerResult => {
    useDeclaredId((props as { id?: string }).id);
    return { children: { '@element/leaf': {} } };
  },
};

/** A leaf block that declares no id (stand-in for `@block/frame`, whose `id` is a frame ref). */
const plainLeaf: Reducer = {
  reduce: (): ReducerResult => ({ children: { '@element/leaf': {} } }),
};

describe('Engine — declared node id alias', () => {
  test('a block registers its declared id as an alias onto its positional node id', async () => {
    const engine = await createTestEngine({ '@block/table': idLeaf });

    await renderAndSettle(engine, { '@block/table': { id: 'token_cost' } } as AbstractBlock);

    const nodeId = engine.resolveNodeIdById('token_cost');
    expect(nodeId).toBeDefined();
    expect(nodeId).not.toBe('token_cost'); // it's a positional path, aliased by the id
    expect(engine.listNodeIds()).toEqual(['token_cost']);
    const node = engine.getNodeById('token_cost');
    expect(node?.identity.type).toBe('@block/table');
    expect(node?.identity.id).toBe(nodeId);
    expect(node?.state.error).toBeNull();

    engine.dispose();
  });

  test('a block with no declared id (an @block/frame-style `id`) registers nothing', async () => {
    const engine = await createTestEngine({ '@block/frame': plainLeaf });

    // `plainLeaf` never returns a declaredId, so a `services/logs` frame ref is
    // never mistaken for a node id.
    await renderAndSettle(engine, { '@block/frame': { id: 'services/logs' } } as AbstractBlock);

    expect(engine.listNodeIds()).toEqual([]);
    expect(engine.buildSnapshot().errorCount).toBe(0);

    engine.dispose();
  });

  test('duplicate ids: the second registrant errors, the first stays registered', async () => {
    const errors: RuntimeError[] = [];
    const engine = await createTestEngine(
      {
        '@block/parent': {
          reduce: (): ReducerResult => ({
            children: {
              '@element/parent': {
                children: [
                  { '@block/table': { id: 'dup' } },
                  { '@block/stat': { id: 'dup' } },
                ] as AbstractBlock[],
              },
            },
          }),
        },
        '@block/table': idLeaf,
        '@block/stat': idLeaf,
      },
      undefined,
      (error) => errors.push(error),
    );

    await renderAndSettle(engine, { '@block/parent': {} });

    expect(errors).toHaveLength(1);
    expect((errors[0].cause as Error).message).toContain('Duplicate node id "dup"');
    expect(engine.listNodeIds()).toEqual(['dup']);
    expect(engine.getNodeById('dup')?.identity.type).toBe('@block/table');

    engine.dispose();
  });

  test('changing a block’s id re-points the alias without remounting', async () => {
    let rename!: (id: string) => void;
    const engine = await createTestEngine({
      '@block/parent': {
        reduce: (): ReducerResult => {
          const [id, setId] = useState('first');
          rename = setId;
          return {
            children: {
              '@element/parent': { children: [{ '@block/table': { id } }] as AbstractBlock[] },
            },
          };
        },
      },
      '@block/table': idLeaf,
    });

    await renderAndSettle(engine, { '@block/parent': {} });
    const before = engine.getNodeById('first');
    expect(before?.identity.type).toBe('@block/table');

    rename('second');
    await engine.waitUntilSettled();

    // Node ids are positional, so the node instance is unchanged — only the
    // alias moved. No remount (contrast a React `key` change).
    expect(engine.resolveNodeIdById('first')).toBeUndefined();
    expect(engine.getNodeById('first')).toBeUndefined();
    expect(engine.listNodeIds()).toEqual(['second']);
    expect(engine.getNodeById('second')).toBe(before);

    engine.dispose();
  });

  test('readableNodeId reports a descendant concisely as alias + positional suffix', async () => {
    const engine = await createTestEngine({
      '@block/card': {
        reduce: (props): ReducerResult => {
          useDeclaredId((props as { id?: string }).id);
          return { children: { '@element/wrap': { children: [{ '@block/leaf': {} }] } } };
        },
      },
      '@block/leaf': plainLeaf,
    });

    const snapshot = await renderAndSettle(engine, {
      '@block/card': { id: 'card' },
    } as AbstractBlock);

    const cardNodeId = engine.resolveNodeIdById('card');
    expect(cardNodeId).toBeDefined();
    // The aliased node itself reports as just the alias.
    expect(engine.readableNodeId(cardNodeId!)).toBe('card');

    // Its descendant reports as `card/<positional suffix>`, not the raw path.
    const leaf = (snapshot.root!.props!.children as SnapshotNode[])[0];
    const leafNodeId = leaf.debug!.nodeId;
    expect(leafNodeId).toContain('/'); // a positional descendant path
    const readable = engine.readableNodeId(leafNodeId);
    expect(readable.startsWith('card/')).toBe(true);
    expect(readable).not.toContain('$'); // the positional prefix was replaced by the alias

    engine.dispose();
  });

  test('an errored descendant reports its readable path relative to an aliased ancestor', async () => {
    const engine = await createTestEngine(
      {
        '@block/card': {
          reduce: (props): ReducerResult => {
            useDeclaredId((props as { id?: string }).id);
            return { children: { '@element/wrap': { children: [{ '@block/broken': {} }] } } };
          },
        },
        '@block/broken': {
          reduce: (): ReducerResult => {
            throw new Error('kaboom');
          },
        },
      },
      undefined,
      () => {},
    );

    // The card reduces and registers its alias before its child renders; the
    // child then throws, and its error is reported relative to the alias.
    const snapshot = await renderAndSettle(engine, {
      '@block/card': { id: 'card' },
    } as AbstractBlock);

    const broken = (snapshot.root!.props!.children as SnapshotNode[])[0];
    expect(broken.type).toBe('@block/broken');
    expect((broken.error!.cause as Error).message).toContain('kaboom');
    expect(broken.error!.readablePath.startsWith('card/')).toBe(true);

    engine.dispose();
  });

  test('disposing an aliased node unregisters its id', async () => {
    let toggle!: (show: boolean) => void;
    const engine = await createTestEngine({
      '@block/parent': {
        reduce: (): ReducerResult => {
          const [show, setShow] = useState(true);
          toggle = setShow;
          return {
            children: {
              '@element/parent': {
                children: [
                  { '@block/table': { id: 'always' } },
                  ...(show ? [{ '@block/table': { id: 'sometimes' } }] : []),
                ] as AbstractBlock[],
              },
            },
          };
        },
      },
      '@block/table': idLeaf,
    });

    await renderAndSettle(engine, { '@block/parent': {} });
    expect(engine.listNodeIds().sort()).toEqual(['always', 'sometimes']);

    toggle(false);
    await engine.waitUntilSettled();

    expect(engine.listNodeIds()).toEqual(['always']);
    expect(engine.getNodeById('sometimes')).toBeUndefined();

    engine.dispose();
  });

  /**
   * A block that fails is exactly the one whose authored name matters most —
   * it is what error messages, the debug panel, and "open in debug" report. The
   * declared id is recorded on the hooks before the reducer's work, so it
   * survives a cycle that throws even though `applyResolution` never runs.
   */
  describe('a cycle that did not complete', () => {
    /** Declares its id first (the required order), then throws. */
    const failingIdLeaf: Reducer = {
      reduce: (props): ReducerResult => {
        useDeclaredId((props as { id?: string }).id);
        throw new Error('boom: bad SQL');
      },
    };

    test('an errored block is still addressable by its declared id', async () => {
      const engine = await createTestEngine({ '@block/stat': failingIdLeaf });

      const snapshot = await renderAndSettle(engine, {
        '@block/stat': { id: 'broken_stat' },
      } as AbstractBlock);

      expect(engine.getNodeById('broken_stat')?.identity.type).toBe('@block/stat');
      // The report names the block, not `$/0/0/…`.
      expect(snapshot.root!.error!.readablePath).toBe('broken_stat');

      engine.dispose();
    });

    test('a duplicate id does not replace the error that actually broke the node', async () => {
      const errors: RuntimeError[] = [];
      const engine = await createTestEngine(
        {
          '@block/parent': {
            reduce: (): ReducerResult => ({
              children: {
                '@element/parent': {
                  children: [
                    { '@block/table': { id: 'dup' } },
                    { '@block/stat': { id: 'dup' } },
                  ] as AbstractBlock[],
                },
              },
            }),
          },
          '@block/table': idLeaf,
          '@block/stat': failingIdLeaf,
        },
        undefined,
        (error) => errors.push(error),
      );

      await renderAndSettle(engine, { '@block/parent': {} });

      // The failing block reports its own failure — one error, about the SQL,
      // not a duplicate-id complaint layered over it.
      expect(errors).toHaveLength(1);
      expect((errors[0].cause as Error).message).toBe('boom: bad SQL');
      // …and the id stays with the block that legitimately resolved.
      expect(engine.getNodeById('dup')?.identity.type).toBe('@block/table');

      engine.dispose();
    });

    test('an invalid id on an errored block is deferred, not reported over the failure', async () => {
      const errors: RuntimeError[] = [];
      const engine = await createTestEngine({ '@block/stat': failingIdLeaf }, undefined, (error) =>
        errors.push(error),
      );

      await renderAndSettle(engine, { '@block/stat': { id: 'cost breakdown' } } as AbstractBlock);

      expect(errors).toHaveLength(1);
      expect((errors[0].cause as Error).message).toBe('boom: bad SQL');
      expect(engine.listNodeIds()).toEqual([]);

      engine.dispose();
    });

    test('a failed cycle never drops the alias a successful one established', async () => {
      let explode!: (value: boolean) => void;
      const engine = await createTestEngine({
        '@block/parent': {
          reduce: (): ReducerResult => {
            const [failing, setFailing] = useState(false);
            explode = setFailing;
            return {
              children: {
                '@element/parent': {
                  children: [{ '@block/table': { id: 'kept', failing } }] as AbstractBlock[],
                },
              },
            };
          },
        },
        // Throws BEFORE declaring — the order reducers must not use, so the
        // engine must not depend on it to keep an already-registered alias.
        '@block/table': {
          reduce: (props): ReducerResult => {
            if ((props as { failing?: boolean }).failing) {
              throw new Error('boom');
            }
            useDeclaredId((props as { id?: string }).id);
            return { children: { '@element/leaf': {} } };
          },
        },
      });

      await renderAndSettle(engine, { '@block/parent': {} });
      expect(engine.listNodeIds()).toEqual(['kept']);

      explode(true);
      await engine.waitUntilSettled();

      expect(engine.listNodeIds()).toEqual(['kept']);

      engine.dispose();
    });
  });

  test('lookups return undefined for an unknown id', async () => {
    const engine = await createTestEngine({ '@block/table': idLeaf });

    await renderAndSettle(engine, { '@block/table': {} } as AbstractBlock);

    expect(engine.getNodeById('nope')).toBeUndefined();
    expect(engine.resolveNodeIdById('nope')).toBeUndefined();
    expect(engine.listNodeIds()).toEqual([]);

    engine.dispose();
  });
});
