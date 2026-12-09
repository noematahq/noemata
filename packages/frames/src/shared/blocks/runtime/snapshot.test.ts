import { describe, expect, test } from 'vitest';
import type { AbstractElement } from '@noemata/frames/shared/blocks/runtime/node.ts';
import { serializeSnapshot } from '../nodes/testing/snapshot_serializer.ts';
import { SnapshotBuilder } from './snapshot.ts';
import { BlockNodeInstance, ElementNodeInstance } from './node_instance/node_instance.ts';
import type { NodeInstance, NodeInstanceRuntime } from './node_instance/node_instance.ts';
import { BlockRuntimeZone } from './zone/zone.ts';
import { Context } from './context/context.ts';
import { Hooks } from './hooks/hooks.ts';
import type { AbstractNodeChildren } from './normalize_children.ts';
import { UpdateBatch } from './expressions/update_batch.ts';

function createTestRuntime(): NodeInstanceRuntime {
  const context = new Context();
  const zone = new BlockRuntimeZone({
    parent: null,
    onSettle: () => {},
    onInvalidate: () => {},
  }).child();
  return {
    context,
    zone,
    hooks: new Hooks({ id: 'test', zone, context }),
  };
}

function createTestElementNode(
  id: string,
  type: string,
  runtime: NodeInstanceRuntime,
): ElementNodeInstance {
  return new ElementNodeInstance({
    id,
    parentId: null,
    type,
    parentBlockRuntime: runtime,
  });
}

/**
 * The node map the engine produces for a `@block/fragment` root: the block node
 * `$`, the `@element/fragment` it resolves to at `$/0`, and one
 * `@element/text` per entry of `texts` (an array for array children, a record
 * for keyed children).
 */
function createFragmentRootNodes(
  texts: string[] | Record<string, string>,
): Map<string, NodeInstance> {
  const runtime = createTestRuntime();
  const nodes = new Map<string, NodeInstance>();

  const blockNode = new BlockNodeInstance({
    id: '$',
    parentId: null,
    type: '@block/fragment',
    zone: runtime.zone,
    context: runtime.context,
    batch: new UpdateBatch(),
  });
  blockNode.output.childIds.set('0', '$/0');
  nodes.set('$', blockNode);

  const fragmentNode = createTestElementNode('$/0', '@element/fragment', runtime);
  nodes.set('$/0', fragmentNode);

  const entries = (
    Array.isArray(texts)
      ? texts.map((text, index) => [String(index), text] as const)
      : Object.entries(texts)
  ).map(([key, text]) => [key, { '@element/text': { text } } as AbstractElement] as const);

  for (const [key, element] of entries) {
    const childId = `$/0/${key}`;
    fragmentNode.output.childIds.set(key, childId);
    const childNode = createTestElementNode(childId, '@element/text', runtime);
    childNode.output.element = element;
    nodes.set(childId, childNode);
  }

  const children = Array.isArray(texts)
    ? entries.map(([, element]) => element)
    : Object.fromEntries(entries);
  fragmentNode.output.element = { '@element/fragment': { children } } as AbstractElement;
  fragmentNode.output.children = children as AbstractNodeChildren;
  return nodes;
}

function buildFragmentRoot(texts: string[] | Record<string, string>): unknown {
  const snapshot = new SnapshotBuilder().build({
    rootNodeId: '$',
    nodes: createFragmentRootNodes(texts),
    settled: true,
    errorCount: 0,
    loading: false,
  });
  return serializeSnapshot(snapshot.root);
}

describe('SnapshotBuilder', () => {
  test('build returns a snapshot from element node', () => {
    const builder = new SnapshotBuilder();
    const runtime = createTestRuntime();
    const node = createTestElementNode('$', '@element/root', runtime);
    node.output.element = { '@element/root': { title: 'Hello' } } as AbstractElement;

    const nodes = new Map([['$', node as any]]);
    const snapshot = builder.build({
      rootNodeId: '$',
      nodes,
      settled: true,
      errorCount: 0,
      loading: false,
    });

    expect(snapshot.root).toBeDefined();
    expect(snapshot.root!.type).toBe('@element/root');
    expect(snapshot.root!.props).toEqual({ title: 'Hello' });
    expect(snapshot.settled).toBe(true);
  });

  test('returns cached snapshot node when version is unchanged', () => {
    const builder = new SnapshotBuilder();
    const runtime = createTestRuntime();
    const node = createTestElementNode('$', '@element/root', runtime);
    node.output.element = { '@element/root': {} } as AbstractElement;
    node.state.version = 1;

    const nodes = new Map([['$', node as any]]);
    const params = {
      rootNodeId: '$' as string | null,
      nodes,
      settled: true,
      errorCount: 0,
      loading: false,
    };

    const snapshot1 = builder.build(params);
    const snapshot2 = builder.build(params);

    expect(snapshot1.root).toBe(snapshot2.root);
  });

  test('returns new snapshot node when version changes', () => {
    const builder = new SnapshotBuilder();
    const runtime = createTestRuntime();
    const node = createTestElementNode('$', '@element/root', runtime);
    node.output.element = { '@element/root': {} } as AbstractElement;
    node.state.version = 1;

    const nodes = new Map([['$', node as any]]);
    const params = {
      rootNodeId: '$' as string | null,
      nodes,
      settled: true,
      errorCount: 0,
      loading: false,
    };

    const snapshot1 = builder.build(params);
    node.state.version++;
    node.output.element = { '@element/root': { updated: true } } as AbstractElement;
    const snapshot2 = builder.build(params);

    expect(snapshot1.root).not.toBe(snapshot2.root);
    expect(snapshot2.root!.props).toEqual({ updated: true });
  });

  test('returns null root when rootNodeId is null', () => {
    const builder = new SnapshotBuilder();
    const snapshot = builder.build({
      rootNodeId: null,
      nodes: new Map(),
      settled: true,
      errorCount: 0,
      loading: false,
    });

    expect(snapshot.root).toBe(null);
    expect(snapshot.settled).toBe(true);
    expect(snapshot.errorCount).toBe(0);
  });

  test('errorCount comes from params', () => {
    const builder = new SnapshotBuilder();
    const snapshot = builder.build({
      rootNodeId: null,
      nodes: new Map(),
      settled: true,
      errorCount: 3,
      loading: false,
    });
    expect(snapshot.errorCount).toBe(3);
  });

  describe('a fragment at a position that takes one node', () => {
    test('keeps the fragment node when it has several array children', () => {
      expect(buildFragmentRoot(['one', 'two'])).toEqual({
        id: '$',
        type: '@element/fragment',
        props: {
          children: [
            { id: '$/0/0', type: '@element/text', props: { text: 'one' } },
            { id: '$/0/1', type: '@element/text', props: { text: 'two' } },
          ],
        },
      });
    });

    test('keeps the fragment node when it has several record children', () => {
      expect(buildFragmentRoot({ first: 'one', second: 'two' })).toEqual({
        id: '$',
        type: '@element/fragment',
        props: {
          children: {
            first: { id: '$/0/first', type: '@element/text', props: { text: 'one' } },
            second: { id: '$/0/second', type: '@element/text', props: { text: 'two' } },
          },
        },
      });
    });

    test('collapses to the child when the fragment holds exactly one', () => {
      expect(buildFragmentRoot(['only'])).toEqual({
        id: '$/0/0',
        type: '@element/text',
        props: { text: 'only' },
      });
      expect(buildFragmentRoot({ body: 'only' })).toEqual({
        id: '$/0/body',
        type: '@element/text',
        props: { text: 'only' },
      });
    });

    test('collapses to nothing when the fragment holds no children', () => {
      expect(buildFragmentRoot([])).toBe(null);
    });
  });
});
