import { describe, expect, test } from 'vitest';
import noop from 'lodash-es/noop.js';
import { type AbstractBlock } from '@noemata/frames-schema/blocks/block.ts';
import { createPreloadedEngine } from '../nodes/testing/create_preloaded_engine.ts';
import { renderAndSettle } from '../nodes/testing/create_test_engine.ts';
import { useState } from './hooks/use_state.ts';
import { useContext } from './hooks/use_context.ts';
import { useAsyncValue } from './hooks/use_async_value.ts';
import type { RuntimeError } from './engine_errors.ts';
import type { SnapshotNode } from './snapshot.ts';

describe('Engine — @block/context id', () => {
  test('getContextById resolves a context declared on a nested @block/context', async () => {
    const engine = await createPreloadedEngine({
      '@block/reader': () => {
        const value = useAsyncValue(useContext('value'));
        return { '@element/reader': { value } };
      },
    });

    await renderAndSettle(engine, {
      '@block/context': {
        id: 'page',
        extend: { value: { '@expr/state': 'initial' } },
        block: { '@block/reader': {} },
      },
    } as AbstractBlock);

    engine.getContextById('page').setBindingValue('value', 'updated');
    await engine.waitUntilSettled();

    expect(engine.buildSnapshot().root!.props).toEqual({ value: 'updated' });
    // The id aliases the context's (positional) node id — it is not the path.
    const nodeId = engine.resolveNodeIdById('page');
    expect(nodeId).toBeDefined();
    expect(nodeId).not.toBe('page');

    engine.dispose();
  });

  test("a nested context's id gives its descendants a concise readable path", async () => {
    const engine = await createPreloadedEngine({
      '@block/parent': () => ({
        '@element/parent': {
          children: [
            {
              '@block/context': {
                id: 'panel',
                extend: {},
                block: { '@block/leaf': {} },
              },
            },
          ] as AbstractBlock[],
        },
      }),
      '@block/leaf': () => ({ '@element/leaf': { ok: true } }),
    });

    const snapshot = await renderAndSettle(engine, { '@block/parent': {} });
    const children = snapshot.root!.props!.children as SnapshotNode[];

    expect(children).toHaveLength(1);
    expect(children[0].type).toBe('@element/leaf');
    // The leaf's node id is positional; readableNodeId anchors it on `panel`.
    const leafNodeId = children[0].debug!.nodeId;
    expect(leafNodeId).toContain('/');
    expect(engine.readableNodeId(leafNodeId).startsWith('panel/')).toBe(true);
    expect(engine.getNodeById('panel')?.identity.type).toBe('@block/context');

    engine.dispose();
  });

  test('duplicate id across siblings: first wins, second errors, first stays usable', async () => {
    const errors: RuntimeError[] = [];
    const engine = await createPreloadedEngine(
      {
        '@block/parent': () => ({
          '@element/parent': {
            children: [
              {
                '@block/context': {
                  id: 'dup',
                  extend: { v: { '@expr/state': 'first' } },
                  block: { '@block/reader': {} },
                },
              },
              {
                '@block/context': {
                  id: 'dup',
                  extend: { v: { '@expr/state': 'second' } },
                  block: { '@block/reader': {} },
                },
              },
            ] as AbstractBlock[],
          },
        }),
        '@block/reader': () => {
          const v = useAsyncValue(useContext('v'));
          return { '@element/reader': { v } };
        },
      },
      (error) => errors.push(error),
    );

    const snapshot = await renderAndSettle(engine, { '@block/parent': {} });

    expect(snapshot.errorCount).toBe(1);
    expect(errors).toHaveLength(1);
    expect((errors[0].cause as Error).message).toContain('Duplicate node id "dup"');
    // First sibling claimed the id and is fully functional.
    expect(engine.resolveNodeIdById('dup')).toBeDefined();
    expect(engine.getContextById('dup')).toBeDefined();

    engine.dispose();
  });

  test('failed id validation does NOT clear the previously valid mapping', async () => {
    const engine = await createPreloadedEngine(
      {
        '@block/reader': () => ({ '@element/reader': {} }),
      },
      noop,
    );

    await renderAndSettle(engine, {
      '@block/context': {
        id: 'good',
        extend: {},
        block: { '@block/reader': {} },
      },
    } as AbstractBlock);
    expect(engine.resolveNodeIdById('good')).toBeDefined();

    // Render a sibling tree that re-uses the same node but with an
    // invalid id. The previously valid 'good' registration must
    // survive even though this render errors out.
    engine.render({
      '@block/context': {
        id: 'good',
        extend: {},
        block: {
          '@block/context': {
            id: 'bad id',
            extend: {},
            block: { '@block/reader': {} },
          },
        },
      },
    } as never);
    await engine.waitUntilSettled();

    expect(engine.buildSnapshot().errorCount).toBe(1);
    // 'good' mapping is intact — the bad nested id fails validation
    // before mutating the registry.
    expect(engine.resolveNodeIdById('good')).toBeDefined();

    engine.dispose();
  });

  test('changing the id between renders re-points the alias (old id no longer resolves)', async () => {
    const engine = await createPreloadedEngine({
      '@block/reader': () => ({ '@element/reader': {} }),
    });

    const make = (id: string): AbstractBlock =>
      ({
        '@block/context': {
          id,
          extend: {},
          block: { '@block/reader': {} },
        },
      }) as AbstractBlock;

    await renderAndSettle(engine, make('first'));
    expect(engine.resolveNodeIdById('first')).toBeDefined();

    await renderAndSettle(engine, make('second'));
    expect(engine.resolveNodeIdById('first')).toBeUndefined();
    expect(engine.resolveNodeIdById('second')).toBeDefined();
    expect(() => engine.getContextById('first')).toThrow();

    engine.dispose();
  });

  test('applyResolution error leaves the prior successful child render intact', async () => {
    let setMode!: (m: 'ok' | 'dup') => void;
    const engine = await createPreloadedEngine(
      {
        '@block/parent': () => {
          const [mode, setM] = useState<'ok' | 'dup'>('ok');
          setMode = setM;
          if (mode === 'ok') {
            return {
              '@element/parent': {
                children: [
                  {
                    '@block/context': {
                      id: 'a',
                      extend: {},
                      block: { '@block/leaf': {} },
                    },
                  },
                ] as AbstractBlock[],
              },
            };
          }
          return {
            '@element/parent': {
              children: [
                {
                  '@block/context': {
                    id: 'a',
                    extend: {},
                    block: { '@block/leaf': {} },
                  },
                },
                {
                  '@block/context': {
                    id: 'a',
                    extend: {},
                    block: { '@block/leaf': {} },
                  },
                },
              ] as AbstractBlock[],
            },
          };
        },
        '@block/leaf': () => ({ '@element/leaf': { ok: true } }),
      },
      noop,
    );

    let snapshot = await renderAndSettle(engine, { '@block/parent': {} });
    let children = snapshot.root!.props!.children as SnapshotNode[];
    expect(children).toHaveLength(1);
    expect(children[0].type).toBe('@element/leaf');

    setMode('dup');
    await engine.waitUntilSettled();

    snapshot = engine.buildSnapshot();
    expect(snapshot.errorCount).toBe(1);
    // The first sibling rendered successfully and IS in the snapshot.
    children = snapshot.root!.props!.children as SnapshotNode[];
    expect(Array.isArray(children)).toBe(true);
    expect(children[0].type).toBe('@element/leaf');

    engine.dispose();
  });

  test('applyResolution error does NOT reset the reducer cycle hook effects', async () => {
    // Regression: handleError used to call hooks.reset() on every
    // error path, including failures in applyResolution AFTER the
    // reducer had completed. That tore down useEffect cleanups
    // (notably useChildContext's), disposing the just-created Context.
    const engine = await createPreloadedEngine(
      {
        '@block/parent': () => ({
          '@element/parent': {
            children: [
              {
                '@block/context': {
                  id: 'dup',
                  extend: { keep: { '@expr/state': 'alive' } },
                  block: { '@block/reader': {} },
                },
              },
              {
                '@block/context': {
                  id: 'dup',
                  extend: {},
                  block: { '@block/reader': {} },
                },
              },
            ] as AbstractBlock[],
          },
        }),
        '@block/reader': () => {
          const v = useAsyncValue(useContext('keep'));
          return { '@element/reader': { v } };
        },
      },
      noop,
    );

    await renderAndSettle(engine, { '@block/parent': {} });

    // The first sibling's child context owns its own Context. If the
    // sibling's apply-error reset hooks, useChildContext's cleanup
    // would have disposed it. Mutating the binding should propagate.
    const context = engine.getContextById('dup');
    context.setBindingValue('keep', 'still-alive');
    await engine.waitUntilSettled();

    const children = engine.buildSnapshot().root!.props!.children as SnapshotNode[];
    expect(children[0].props).toEqual({ v: 'still-alive' });

    engine.dispose();
  });

  test('successful render bumps renderCount exactly once', async () => {
    let calls = 0;
    const engine = await createPreloadedEngine({
      '@block/leaf': () => {
        calls++;
        return { '@element/leaf': {} };
      },
    });

    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        id: 'parent',
        extend: {},
        block: { '@block/leaf': {} },
      },
    } as AbstractBlock);

    expect(calls).toBe(1);
    expect(snapshot.root!.debug!.renderCount).toBe(1);

    engine.dispose();
  });

  test('node id without an id falls back to positional', async () => {
    const engine = await createPreloadedEngine({
      '@block/leaf': () => ({ '@element/leaf': { ok: true } }),
    });

    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {},
        block: { '@block/leaf': {} },
      },
    } as AbstractBlock);

    expect(snapshot.root!.debug!.nodeId).toBe('$/0/0');

    engine.dispose();
  });

  test('the id unregisters when the @block/context is removed from the tree', async () => {
    let toggle!: (show: boolean) => void;
    const engine = await createPreloadedEngine({
      '@block/parent': () => {
        const [show, setShow] = useState(true);
        toggle = setShow;
        return {
          '@element/parent': {
            children: show
              ? [
                  {
                    '@block/context': {
                      id: 'gone',
                      extend: {},
                      block: { '@block/leaf': {} },
                    },
                  },
                ]
              : [],
          },
        };
      },
      '@block/leaf': () => ({ '@element/leaf': {} }),
    });

    await renderAndSettle(engine, { '@block/parent': {} });
    expect(engine.resolveNodeIdById('gone')).toBeDefined();

    toggle(false);
    await engine.waitUntilSettled();

    expect(engine.resolveNodeIdById('gone')).toBeUndefined();
    expect(() => engine.getContextById('gone')).toThrow(/No node with id "gone"/);

    engine.dispose();
  });

  test('getContext(nodeId) and getContextById return the same Context', async () => {
    const engine = await createPreloadedEngine({
      '@block/leaf': () => ({ '@element/leaf': {} }),
    });

    await renderAndSettle(engine, {
      '@block/context': {
        id: 'shared',
        extend: { v: { '@expr/state': 'x' } },
        block: { '@block/leaf': {} },
      },
    } as AbstractBlock);

    expect(engine.getContextById('shared')).toBe(
      engine.getContext(engine.resolveNodeIdById('shared')),
    );

    engine.dispose();
  });
});
