import { describe, expect, test } from 'vitest';
import type { AbstractBlock } from '@noemata/frames-schema/blocks/block.ts';
import { createPreloadedEngine } from '../nodes/testing/create_preloaded_engine.ts';
import { renderAndSettle } from '../nodes/testing/create_test_engine.ts';
import { useState } from './hooks/use_state.ts';
import { useContext } from './hooks/use_context.ts';
import { useAsyncValue } from './hooks/use_async_value.ts';
import type { SnapshotNode } from './snapshot.ts';

describe('Engine partial updates', () => {
  test('partial update: only dirty child re-resolves', async () => {
    let parentCalls = 0;
    let childACalls = 0;
    let childBCalls = 0;
    let setterA!: (v: number) => void;

    const engine = await createPreloadedEngine({
      '@block/parent': () => {
        parentCalls++;
        return {
          '@element/parent': {
            children: [{ '@block/childA': {} }, { '@block/childB': {} }] as AbstractBlock[],
          },
        };
      },
      '@block/childA': () => {
        childACalls++;
        const [val, setVal] = useState(0);
        setterA = setVal;
        return { '@element/childA': { val } };
      },
      '@block/childB': () => {
        childBCalls++;
        return { '@element/childB': { label: 'B' } };
      },
    });
    await renderAndSettle(engine, { '@block/parent': {} });

    expect(parentCalls).toBe(1);
    expect(childACalls).toBe(1);
    expect(childBCalls).toBe(1);

    // Invalidate only childA via its state setter
    setterA(42);
    await engine.waitUntilSettled();
    const snapshot = engine.buildSnapshot();

    // Parent and childB were NOT re-resolved
    expect(parentCalls).toBe(1);
    expect(childBCalls).toBe(1);

    // Only childA was re-resolved
    expect(childACalls).toBe(2);

    const children = snapshot.root!.props!.children as SnapshotNode[];
    expect(children[0].props).toEqual({ val: 42 });
    expect(children[1].props).toEqual({ label: 'B' });

    engine.dispose();
  });

  test('partial update: hasDirtyDescendants walks to deeply nested dirty node', async () => {
    let grandchildCalls = 0;
    let childCalls = 0;
    let parentCalls = 0;
    let setter!: (v: number) => void;

    const engine = await createPreloadedEngine({
      '@block/root': () => {
        parentCalls++;
        return {
          '@element/root': {
            children: [{ '@block/mid': {} }] as AbstractBlock[],
          },
        };
      },
      '@block/mid': () => {
        childCalls++;
        return {
          '@element/mid': {
            children: [{ '@block/leaf': {} }] as AbstractBlock[],
          },
        };
      },
      '@block/leaf': () => {
        grandchildCalls++;
        const [val, setVal] = useState(0);
        setter = setVal;
        return { '@element/leaf': { val } };
      },
    });
    await renderAndSettle(engine, { '@block/root': {} });

    expect(parentCalls).toBe(1);
    expect(childCalls).toBe(1);
    expect(grandchildCalls).toBe(1);

    // Invalidate only the leaf
    setter(99);
    await engine.waitUntilSettled();
    const snapshot = engine.buildSnapshot();

    // Root and mid were NOT re-resolved
    expect(parentCalls).toBe(1);
    expect(childCalls).toBe(1);

    // Leaf was re-resolved
    expect(grandchildCalls).toBe(2);

    const mid = (snapshot.root!.props!.children as SnapshotNode[])[0];
    const leaf = (mid.props!.children as SnapshotNode[])[0];
    expect(leaf.props).toEqual({ val: 99 });

    engine.dispose();
  });

  test('render() re-resolves blocks whose props changed', async () => {
    let parentCalls = 0;
    let childCalls = 0;

    const engine = await createPreloadedEngine({
      '@block/parent': (props) => {
        parentCalls++;
        return {
          '@element/parent': {
            label: props['label'],
            children: [{ '@block/child': {} }] as AbstractBlock[],
          },
        };
      },
      '@block/child': () => {
        childCalls++;
        return { '@element/child': { ok: true } };
      },
    });
    await renderAndSettle(engine, { '@block/parent': { label: 'v1' } });

    expect(parentCalls).toBe(1);
    expect(childCalls).toBe(1);

    // Parent props changed — parent re-resolves.
    // Child props unchanged ({}) — child is skipped via shallow compare.
    const snapshot = await renderAndSettle(engine, { '@block/parent': { label: 'v2' } });

    expect(parentCalls).toBe(2);
    expect(childCalls).toBe(1);
    expect(snapshot.root!.props).toMatchObject({ label: 'v2' });

    engine.dispose();
  });

  test('new children from re-resolved parent are rendered', async () => {
    let setter!: (v: boolean) => void;
    let extraCalls = 0;

    const engine = await createPreloadedEngine({
      '@block/parent': () => {
        const [show, setShow] = useState(false);
        setter = setShow;
        const kids: AbstractBlock[] = [{ '@block/always': {} }];
        if (show) {
          kids.push({ '@block/extra': {} });
        }
        return { '@element/parent': { children: kids } };
      },
      '@block/always': () => ({ '@element/always': { ok: true } }),
      '@block/extra': () => {
        extraCalls++;
        return { '@element/extra': { extra: true } };
      },
    });
    await renderAndSettle(engine, { '@block/parent': {} });

    expect(extraCalls).toBe(0);

    setter(true);
    await engine.waitUntilSettled();
    const snapshot = engine.buildSnapshot();

    expect(extraCalls).toBe(1);
    const children = snapshot.root!.props!.children as SnapshotNode[];
    expect(children).toHaveLength(2);
    expect(children[1].props).toEqual({ extra: true });

    engine.dispose();
  });

  test('partial update: context value change only re-resolves subscriber', async () => {
    let parentCalls = 0;
    let subscriberCalls = 0;
    let bystandardCalls = 0;

    const engine = await createPreloadedEngine({
      '@block/parent': () => {
        parentCalls++;
        return {
          '@element/parent': {
            children: [{ '@block/subscriber': {} }, { '@block/bystander': {} }] as AbstractBlock[],
          },
        };
      },
      '@block/subscriber': () => {
        subscriberCalls++;
        const theme = useAsyncValue(useContext('theme'));
        return { '@element/subscriber': { theme } };
      },
      '@block/bystander': () => {
        bystandardCalls++;
        return { '@element/bystander': { static: true } };
      },
    });

    const tree = {
      '@block/context': {
        id: 'root',
        extend: {
          theme: {
            '@expr/state': {
              defaults: 'light',
            },
          },
        },
        '@block/parent': {},
      },
    };

    await renderAndSettle(engine, tree);

    // Re-render to pick up context changes.
    engine.render(tree);
    await engine.waitUntilSettled();

    // Reset call counts after initial render.
    parentCalls = 0;
    subscriberCalls = 0;
    bystandardCalls = 0;

    // Update the context binding value
    engine.getContextById('root').setBindingValue('theme', 'dark');
    await engine.waitUntilSettled();
    const snapshot = engine.buildSnapshot();

    // Only subscriber re-resolved; parent and bystander were skipped
    expect(parentCalls).toBe(0);
    expect(bystandardCalls).toBe(0);
    expect(subscriberCalls).toBe(1);

    const children = snapshot.root!.props!.children as SnapshotNode[];
    expect(children[0].props).toEqual({ theme: 'dark' });
    expect(children[1].props).toEqual({ static: true });

    engine.dispose();
  });

  test('structural sharing: unchanged sibling keeps same SnapshotNode reference', async () => {
    let setterA!: (v: number) => void;

    const engine = await createPreloadedEngine({
      '@block/parent': () => ({
        '@element/parent': {
          children: [{ '@block/childA': {} }, { '@block/childB': {} }] as AbstractBlock[],
        },
      }),
      '@block/childA': () => {
        const [val, setVal] = useState(0);
        setterA = setVal;
        return { '@element/childA': { val } };
      },
      '@block/childB': () => ({ '@element/childB': { label: 'B' } }),
    });
    await renderAndSettle(engine, { '@block/parent': {} });
    const before = engine.buildSnapshot();

    setterA(99);
    await engine.waitUntilSettled();
    const after = engine.buildSnapshot();

    const childrenBefore = before.root!.props!.children as SnapshotNode[];
    const childrenAfter = after.root!.props!.children as SnapshotNode[];

    // Changed child is a different object
    expect(childrenAfter[0]).not.toBe(childrenBefore[0]);
    expect(childrenAfter[0].props).toEqual({ val: 99 });

    // Unchanged sibling is the SAME object (structural sharing)
    expect(childrenAfter[1]).toBe(childrenBefore[1]);

    engine.dispose();
  });

  test('child block re-resolves when parent provides new props', async () => {
    let childCalls = 0;
    let setter!: (v: string) => void;

    const engine = await createPreloadedEngine({
      '@block/parent': () => {
        const [label, setLabel] = useState('A');
        setter = setLabel;
        return {
          '@element/parent': {
            children: [{ '@block/child': { label } }] as AbstractBlock[],
          },
        };
      },
      '@block/child': (props) => {
        childCalls++;
        return { '@element/child': { label: props['label'] } };
      },
    });
    await renderAndSettle(engine, { '@block/parent': {} });

    expect(childCalls).toBe(1);

    setter('B');
    await engine.waitUntilSettled();
    const snapshot = engine.buildSnapshot();

    // Child must re-resolve because its props changed
    expect(childCalls).toBe(2);

    const children = snapshot.root!.props!.children as SnapshotNode[];
    expect(children[0].props).toEqual({ label: 'B' });

    engine.dispose();
  });

  test('skips block re-render when props are shallowly equal', async () => {
    let reduceCount = 0;
    const engine = await createPreloadedEngine({
      '@block/counter': (props) => {
        reduceCount++;
        return { '@element/counter': { label: props.label } };
      },
    });

    // First render
    await renderAndSettle(engine, { '@block/counter': { label: 'hello' } });
    expect(reduceCount).toBe(1);

    // Re-render with a new object that is shallowly equal
    engine.render({ '@block/counter': { label: 'hello' } });
    await engine.waitUntilSettled();
    // Reducer should NOT have been called again
    expect(reduceCount).toBe(1);

    // Re-render with different props
    engine.render({ '@block/counter': { label: 'world' } });
    await engine.waitUntilSettled();
    expect(reduceCount).toBe(2);

    engine.dispose();
  });

  test('partial update through clean @block/context preserves context scope', async () => {
    let childCalls = 0;
    let setter!: (v: number) => void;

    const engine = await createPreloadedEngine({
      '@block/parent': () => ({
        '@element/parent': {
          children: [{ '@block/child': {} }] as AbstractBlock[],
        },
      }),
      '@block/child': () => {
        childCalls++;
        const [val, setVal] = useState(0);
        setter = setVal;
        const theme = useAsyncValue(useContext('theme'));
        return { '@element/child': { val, theme } };
      },
    });

    // Wrap in @block/context that declares the "theme" binding.
    await renderAndSettle(engine, {
      '@block/context': {
        extend: { theme: { '@expr/state': 'light' } },
        '@block/parent': {},
      },
    });

    expect(childCalls).toBe(1);

    // Invalidate only the child. @block/context and @block/parent stay
    // clean — the engine must walk through the clean context node and
    // still provide its context scope to the dirty child.
    setter(42);
    await engine.waitUntilSettled();
    const snapshot = engine.buildSnapshot();

    expect(childCalls).toBe(2);

    const parent = snapshot.root!;
    const children = parent.props!.children as SnapshotNode[];
    expect(children[0].props).toEqual({ val: 42, theme: 'light' });
    expect(children[0].error).toBeUndefined();

    engine.dispose();
  });
});
