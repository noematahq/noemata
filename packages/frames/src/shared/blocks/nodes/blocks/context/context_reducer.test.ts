import * as rxjs from 'rxjs';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { tableFromArrays } from '@uwdata/flechette';
import type { AbstractElement } from '@noemata/frames/shared/blocks/runtime/node.ts';
import { BLOCK_CONTEXT } from '@noemata/frames/shared/blocks/runtime/node.ts';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import { Table } from '@noemata/table/table.ts';
import { useContext, useContext$, useOptionalContext } from '../../../runtime/hooks/use_context.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { useObservable } from '../../../runtime/hooks/use_observable.ts';
import { elementResult } from '../../../runtime/reducer.ts';
import type { RuntimeError } from '../../../runtime/engine_errors.ts';
import type { SnapshotNode } from '../../../runtime/snapshot.ts';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { BlockSuspendSignal } from '../../../runtime/engine_errors.ts';
import { peekContextValue } from '../../../runtime/context/peek_context.ts';
import type { ExpressionEnvironment } from '../../../runtime/expressions/expression_environment.ts';
import {
  ExpressionInstance,
  type ExpressionInstanceClass,
} from '../../../runtime/expressions/expression_instance.ts';
import { SwitchedOutput } from '../../../runtime/expressions/switched_output.ts';
import { frameRuntimeResolver } from '../../testing/frame_runtime_resolver.ts';
import { staticFrameResolver } from '../../testing/static_frame_resolver.ts';
import type { FrameRuntime, DBQueryContext } from '../../../../db/frame_runtime.ts';
import type { PageRuntime } from '../../../../db/frame_resolver.ts';
import { frameDocumentKind } from '../../../../document/frame_document_kind.ts';
import { useFrameRuntime } from '../../../runtime/db_runtime_context.ts';
import { currentFilters, FilterContext } from '../../../runtime/filter_context.ts';
import { TIMERANGE_CONTEXT_KEY, TimerangeContext } from '../../../runtime/timerange_context.ts';
import { createMockFrameRuntime, compileMockNode } from '../../testing/create_mock_db_runtime.ts';
import type { MergedDocument } from '../../../../document/merged_document.ts';
import { documentFromDefinition } from '../../../../testing/document_from_definition.ts';

/** Returns an instance class whose output follows `project(input, env)` on every `next`. */
function projecting(
  project: (input: unknown, env: ExpressionEnvironment) => rxjs.Observable<unknown>,
  onDispose: () => void = () => {},
): ExpressionInstanceClass {
  return class extends ExpressionInstance {
    readonly output$ = new SwitchedOutput<unknown>(this.env.owner);

    next(input: unknown): void {
      this.output$.next(project(input, this.env));
    }

    dispose(): void {
      onDispose();
      this.output$.complete();
    }
  };
}

describe('@block/context', () => {
  test('creates a child context accessible by descendants', async () => {
    const engine = await createTestEngine({
      '@block/reader': {
        reduce: () => {
          const themeValue = useContext('theme');
          const theme = useAsyncValue(themeValue);
          return elementResult({ '@element/reader': { theme } });
        },
      },
    });

    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          theme: { '@expr/state': 'light' },
        },
        block: {
          '@block/reader': {},
        },
      },
    });

    expect(snapshot.root!.props).toEqual({ theme: 'light' });
    engine.dispose();
  });

  test('passes children via block property', async () => {
    const engine = await createTestEngine({
      '@block/outer': {
        reduce: () => {
          return elementResult({
            '@element/outer': {
              children: [
                {
                  [BLOCK_CONTEXT]: {
                    block: { '@block/inner': {} },
                  },
                },
              ],
            },
          });
        },
      },
      '@block/inner': {
        reduce: () => {
          return elementResult({ '@element/inner': { ok: true } } as AbstractElement);
        },
      },
    });

    const snapshot = await renderAndSettle(engine, {
      '@block/outer': {},
    });

    const outerChildren = snapshot.root!.props!.children as SnapshotNode[];
    const inner = outerChildren[0];
    expect(inner.props).toEqual({ ok: true });
    engine.dispose();
  });

  test('passes children inline', async () => {
    const engine = await createTestEngine({
      '@block/outer': {
        reduce: () => {
          return elementResult({
            '@element/outer': {
              children: [
                {
                  [BLOCK_CONTEXT]: {
                    '@block/inner': {},
                  },
                },
              ],
            },
          });
        },
      },
      '@block/inner': {
        reduce: () => {
          return elementResult({ '@element/inner': { ok: true } });
        },
      },
    });

    const snapshot = await renderAndSettle(engine, {
      '@block/outer': {},
    });

    const outerChildren = snapshot.root!.props!.children as SnapshotNode[];
    const inner = outerChildren[0];
    expect(inner.props).toEqual({ ok: true });
    engine.dispose();
  });

  // An unchanged `extend` is a memo hit, so the compile loop does not run —
  // and the entries it declared have to stay live anyway, along with the hooks
  // and the child `Context` an `@expr/context` opens under them, because this
  // block goes on publishing the values that read from them.
  test('an unchanged extend keeps its entries alive across re-renders', async () => {
    let torndown = 0;
    const engine = await createTestEngine(undefined, {
      '@expr/scope_probe': projecting(
        () => rxjs.of('hello'),
        () => {
          torndown++;
        },
      ),
    });

    // The `extend` object is shared across renders — that identity is what made
    // the compile loop a memo hit — while a sibling prop changes, so the block
    // re-cycles. Both together are the condition.
    const extend = { greeting: { '@expr/scope_probe': null } };
    const tree = (render: number) => ({
      '@block/context': {
        extend,
        block: { '@block/row': [{ '@block/text': { text: `render ${render}` } }] },
      },
    });

    await renderAndSettle(engine, tree(0) as never);
    for (let render = 1; render <= 3; render++) {
      engine.render(tree(render) as never);
      await engine.waitUntilSettled();
    }

    expect(torndown).toBe(0);
    expect(engine.buildSnapshot().errorCount).toBe(0);
    engine.dispose();
  });

  // The authoring loop: re-parsing a frame file gives every authored object a
  // new identity. An `@expr/state` behind an `extend` entry has to ride that
  // out, or every keystroke in the file editor would clear the page's
  // selections. `useMemo` re-cycles rather than resets, which is what carries
  // the compiled state across — unlike `useMemoArray`, which
  // resets a slot precisely so a *different* expression cannot inherit it.
  test('an extend entry keeps its state when the authored expression is re-parsed', async () => {
    const engine = await createTestEngine();

    const render = async () =>
      renderAndSettle(engine, {
        '@block/context': {
          id: 'page',
          // Re-parsed each render: same content, fresh objects.
          extend: JSON.parse('{"tab":{"@expr/state":"overview"}}'),
          block: { '@block/text': { text: { '@expr/get_context': 'tab' } } },
        },
      } as never);

    await render();
    engine.getContextById('page').setBindingValue('tab', 'traces');
    await engine.waitUntilSettled();
    expect(engine.buildSnapshot().root!.props).toMatchObject({ text: 'traces' });

    await render();
    expect(engine.buildSnapshot().root!.props).toMatchObject({ text: 'traces' });

    engine.dispose();
  });

  test('expressions in extend are memoized per key', async () => {
    let compileCount = 0;
    const customExpression = projecting((input) => {
      compileCount++;
      return rxjs.of(input);
    });

    const engine = await createTestEngine(
      {
        '@block/reader': {
          reduce: () => elementResult({ '@element/reader': {} }),
        },
      },
      {
        '@expr/custom': customExpression,
      },
    );

    const expr = { '@expr/custom': 'foo' };

    const block1 = {
      '@block/context': {
        extend: { a: expr },
        block: { '@block/reader': {} },
      },
    };

    await renderAndSettle(engine, block1);
    expect(compileCount).toBe(1);

    // Re-render with structurally identical expression
    const block2 = {
      '@block/context': {
        extend: { a: expr },
        block: { '@block/reader': {} },
      },
    };

    await renderAndSettle(engine, block2);
    // Should still be 1 because memoized
    expect(compileCount).toBe(1);

    // Re-render with new expression
    const block3 = {
      '@block/context': {
        extend: { a: { '@expr/custom': 'bar' } },
        block: { '@block/reader': {} },
      },
    };

    await renderAndSettle(engine, block3);
    // Should compile the new expression
    expect(compileCount).toBe(2);

    engine.dispose();
  });

  test('expressions can reference each other in newly created child context', async () => {
    const engine = await createTestEngine({
      '@block/reader': {
        reduce: () => {
          const greeting = useAsyncValue(useContext('greeting'));
          return elementResult({ '@element/reader': { greeting } });
        },
      },
    });

    const tree = {
      '@block/context': {
        id: 'root',
        extend: {
          base: { '@expr/state': 'hello' },
          greeting: { '@expr/handlebars': '{{base}} world' },
        },
        block: {
          '@block/reader': {},
        },
      },
    };

    let snapshot = await renderAndSettle(engine, tree);

    // The greeting template should successfully resolve {{base}} from the same context
    expect(snapshot.root!.props).toEqual({ greeting: 'hello world' });

    // after updating a value, the template re-renders
    engine.getContextById('root').setBindingValue('base', 'goodbye');

    snapshot = await renderAndSettle(engine, tree);

    expect(snapshot.root!.props).toEqual({ greeting: 'goodbye world' });

    engine.dispose();
  });

  test('an extend entry can eagerly reference a sibling entry', async () => {
    // `@expr/get_context` reads at compile time. The context declares its
    // whole extend key set before compiling entries, so the eager read
    // subscribes the sibling's slot (resolving once the sources land)
    // instead of falling through to the parent chain — same semantics the
    // deferred (handlebars) path always had.
    const engine = await createTestEngine({
      '@block/reader': {
        reduce: () => {
          const b = useAsyncValue(useContext('b'));
          return elementResult({ '@element/reader': { b } });
        },
      },
    });

    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          a: { '@expr/state': 5 },
          b: { '@expr/get_context': 'a' },
        },
        block: { '@block/reader': {} },
      },
    });

    expect(snapshot.root!.props).toEqual({ b: 5 });
    engine.dispose();
  });

  test("an extend entry's own key resolves from the enclosing scope", async () => {
    // Own-name reads mean "the outer value" (pin/derive-from-shadow), not
    // the slot the entry itself is about to fill.
    const engine = await createTestEngine({
      '@block/reader': {
        reduce: () => {
          const x = useAsyncValue(useContext('x'));
          return elementResult({ '@element/reader': { x } });
        },
      },
    });

    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: { x: { '@expr/state': 'outer' } },
        block: {
          '@block/context': {
            extend: { x: { '@expr/get_context': 'x' } },
            block: { '@block/reader': {} },
          },
        },
      },
    });

    expect(snapshot.root!.props).toEqual({ x: 'outer' });
    engine.dispose();
  });

  test('mutually recursive extend entries surface a clear cycle error', async () => {
    // Two entries reading each other would park forever on each other's
    // never-emitting sources; the resolution guard turns that livelock
    // into an actionable error at the reading node.
    const engine = await createTestEngine({
      '@block/reader': {
        reduce: () => {
          const a = useAsyncValue(useContext('a'));
          return elementResult({ '@element/reader': { a } });
        },
      },
    });

    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          a: { '@expr/get_context': 'b' },
          b: { '@expr/get_context': 'a' },
        },
        block: { '@block/reader': {} },
      },
    });

    const error = snapshot.root!.error?.cause as Error;
    // The message has to self-locate: which keys cycle, which context declares
    // them, and which frame it renders in — a console report has no repro.
    expect(error.message).toBe(
      'Circular context extension: "a" → "b" → "a" — extend entries may reference siblings, ' +
        'but not in a cycle. Declared by the context extending {a, b} in frame "__empty__"',
    );

    engine.dispose();
  });

  test('a sibling read nested inside an already-emitted entry is not a cycle', async () => {
    // The diamond every frame has: one consumer subscribes `a` and, inside
    // `a`'s synchronous delivery, subscribes `b` — which reads `a` again.
    // `a` has already produced its value, so the second read replays it;
    // re-entrance here is a diamond, not a livelock, and must not error.
    // This is the shape a query-valued extend hits against the frame's
    // `_filter` entry, which is a literal and can never cycle.
    const engine = await createTestEngine({
      '@block/reader': {
        reduce: () => {
          const a$ = useContext$('a');
          const b$ = useContext$('b');
          const merged$ = useMemo(
            () => a$.pipe(rxjs.switchMap((a) => b$.pipe(rxjs.map((b) => `${a}|${b}`)))),
            [a$, b$],
          );
          const merged = useAsyncValue(useObservable(merged$));
          return elementResult({ '@element/reader': { merged } });
        },
      },
    });

    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          a: { '@expr/literal': 'A' },
          b: { '@expr/get_context': 'a' },
        },
        block: { '@block/reader': {} },
      },
    });

    expect(snapshot.root!.error).toBeUndefined();
    expect(snapshot.root!.props).toEqual({ merged: 'A|A' });

    engine.dispose();
  });

  test('primitives in extend are treated as bindings with default values', async () => {
    const engine = await createTestEngine({
      '@block/reader': {
        reduce: () => {
          const userIdValue = useContext('userId');
          const userId = useAsyncValue(userIdValue);
          const tagsValue = useContext('tags');
          const tags = useAsyncValue(tagsValue);
          return elementResult({ '@element/reader': { userId, tags } });
        },
      },
    });

    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        extend: {
          userId: 123,
          tags: ['a', 'b'],
        },
        block: {
          '@block/reader': {},
        },
      },
    });

    expect(snapshot.root!.props).toEqual({ userId: 123, tags: ['a', 'b'] });
    engine.dispose();
  });

  test('id registers an alias onto the node id', async () => {
    const engine = await createTestEngine({
      '@block/reader': {
        reduce: () => elementResult({ '@element/reader': {} }),
      },
    });

    await renderAndSettle(engine, {
      '@block/context': {
        id: 'root',
        extend: {},
        block: { '@block/reader': {} },
      },
    });

    expect(engine.resolveNodeIdById('root')).toBeDefined();
    expect(engine.getContextById('root')).toBeDefined();
    engine.dispose();
  });

  test('context with id nested in element children resolves in the snapshot', async () => {
    // A context declared inside an element's children still renders in the
    // snapshot (looked up by positional path key) and registers its id alias.
    const engine = await createTestEngine({
      '@block/parent': {
        reduce: () =>
          elementResult({
            '@element/parent': {
              children: [
                {
                  '@block/context': {
                    id: 'inner',
                    extend: {},
                    block: { '@block/reader': {} },
                  },
                },
              ],
            },
          }),
      },
      '@block/reader': {
        reduce: () => elementResult({ '@element/reader': { ok: true } }),
      },
    });

    const snapshot = await renderAndSettle(engine, { '@block/parent': {} });
    expect(snapshot.errorCount).toBe(0);
    const children = snapshot.root!.props!.children as Array<{
      type: string;
      props: { ok: boolean };
    }>;
    expect(children).toHaveLength(1);
    expect(children[0].type).toBe('@element/reader');
    expect(children[0].props).toEqual({ ok: true });
    expect(engine.resolveNodeIdById('inner')).toBeDefined();
    engine.dispose();
  });

  test('getContextById resolves the context declared with that id', async () => {
    const engine = await createTestEngine({
      '@block/reader': {
        reduce: () => {
          const name = useAsyncValue(useContext('name'));
          return elementResult({ '@element/reader': { name } });
        },
      },
    });

    await renderAndSettle(engine, {
      '@block/context': {
        id: 'page',
        extend: { name: { '@expr/state': 'Alice' } },
        block: { '@block/reader': {} },
      },
    });

    engine.getContextById('page').setBindingValue('name', 'Bob');
    await engine.waitUntilSettled();

    const snapshot = engine.buildSnapshot();
    expect(snapshot.root!.props).toEqual({ name: 'Bob' });
    engine.dispose();
  });

  test('getContextById on an unknown id throws', async () => {
    const engine = await createTestEngine({
      '@block/reader': {
        reduce: () => elementResult({ '@element/reader': {} }),
      },
    });

    await renderAndSettle(engine, {
      '@block/context': {
        extend: {},
        block: { '@block/reader': {} },
      },
    });

    expect(() => engine.getContextById('missing')).toThrow(
      'No node with id "missing" is registered',
    );
    engine.dispose();
  });

  test('duplicate id within the same parent surfaces as a per-node error', async () => {
    const errors: RuntimeError[] = [];
    const engine = await createTestEngine(
      {
        '@block/parent': {
          reduce: () =>
            elementResult({
              '@element/parent': {
                children: [
                  {
                    '@block/context': {
                      id: 'dup',
                      extend: {},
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
                ],
              },
            }),
        },
        '@block/reader': {
          reduce: () => elementResult({ '@element/reader': {} }),
        },
      },
      undefined,
      (error) => errors.push(error),
    );

    const snapshot = await renderAndSettle(engine, { '@block/parent': {} });

    // First sibling claims the id; the second can't and the engine surfaces
    // the duplicate as a per-node error.
    expect(snapshot.errorCount).toBe(1);
    expect(errors).toHaveLength(1);
    expect((errors[0].cause as Error).message).toContain('Duplicate node id "dup"');
    expect(engine.resolveNodeIdById('dup')).toBeDefined();

    engine.dispose();
  });

  test('duplicate id across separate subtrees surfaces as a node error', async () => {
    const errors: RuntimeError[] = [];
    const engine = await createTestEngine(
      {
        '@block/reader': {
          reduce: () => elementResult({ '@element/reader': {} }),
        },
      },
      undefined,
      (error) => errors.push(error),
    );

    // The two `@block/context` blocks each live inside their own
    // intermediate fragment, so they normalize to distinct path keys —
    // the engine's frame-wide registry is what catches the duplicate.
    const snapshot = await renderAndSettle(engine, {
      '@block/fragment': {
        children: [
          {
            '@block/fragment': {
              children: [
                {
                  '@block/context': {
                    id: 'dup',
                    extend: {},
                    block: { '@block/reader': {} },
                  },
                },
              ],
            },
          },
          {
            '@block/fragment': {
              children: [
                {
                  '@block/context': {
                    id: 'dup',
                    extend: {},
                    block: { '@block/reader': {} },
                  },
                },
              ],
            },
          },
        ],
      },
    });

    expect(snapshot.errorCount).toBe(1);
    expect(errors).toHaveLength(1);
    expect((errors[0].cause as Error).message).toContain('Duplicate node id "dup"');
    engine.dispose();
  });

  test('invalid id surfaces as a node error', async () => {
    const engine = await createTestEngine({
      '@block/reader': {
        reduce: () => elementResult({ '@element/reader': {} }),
      },
    });

    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        id: '1-bad start',
        extend: {},
        block: { '@block/reader': {} },
      } as never,
    });

    expect(snapshot.root!.error).toBeDefined();
    expect((snapshot.root!.error!.cause as Error).message).toContain('Invalid node id');

    engine.dispose();
  });

  test('id can change between renders without leaking the previous id', async () => {
    const engine = await createTestEngine({
      '@block/reader': {
        reduce: () => elementResult({ '@element/reader': {} }),
      },
    });

    await renderAndSettle(engine, {
      '@block/context': {
        id: 'first',
        extend: {},
        block: { '@block/reader': {} },
      },
    });
    expect(engine.resolveNodeIdById('first')).toBeDefined();

    await renderAndSettle(engine, {
      '@block/context': {
        id: 'second',
        extend: {},
        block: { '@block/reader': {} },
      },
    });
    expect(engine.resolveNodeIdById('first')).toBeUndefined();
    expect(engine.resolveNodeIdById('second')).toBeDefined();

    engine.dispose();
  });

  test('throws for invalid input in extend', async () => {
    const engine = await createTestEngine({
      '@block/reader': {
        reduce: () => elementResult({ '@element/reader': {} }),
      },
    });

    const tree = {
      '@block/context': {
        extend: {
          invalid: { some: 'object' } as any,
        },
        block: {
          '@block/reader': {},
        },
      },
    };

    const snapshot = await renderAndSettle(engine, tree);
    const error = snapshot.root!.error?.cause as Error;
    expect(error.message).toContain(
      'Invalid input for context extension at key "invalid". Expected an expression or a primitive value, but got {"some":"object"}',
    );

    engine.dispose();
  });

  test('inner context shadows a parent binding of the same key', async () => {
    const engine = await createTestEngine();
    const snapshot = await renderAndSettle(engine, {
      '@block/context': {
        id: 'outer',
        extend: { v: { '@expr/literal': 'outer-value' } },
        block: {
          '@block/context': {
            id: 'inner',
            extend: { v: { '@expr/literal': 'inner-value' } },
            block: { '@block/text': { text: { '@expr/handlebars': '{{v}}' } } },
          },
        },
      },
    });

    // The leaf reads the nearest binding — the inner value shadows the outer.
    expect(snapshot.root!.props).toMatchObject({ text: 'inner-value' });
    engine.dispose();
  });

  describe('timerange option', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    test('seeds `_timerange` for descendants from from/to', async () => {
      const now = Date.UTC(2026, 5, 22, 12, 0, 0);
      vi.setSystemTime(now);

      let captured: unknown;
      const engine = await createTestEngine({
        '@block/probe': {
          reduce: () => {
            captured = useAsyncValue(useOptionalContext(TimerangeContext));
            return elementResult({ '@element/probe': {} });
          },
        },
      });

      await renderAndSettle(engine, {
        '@block/context': {
          timerange: { from: { value: -15, unit: 'minutes' } },
          block: { '@block/probe': {} },
        },
      });

      // `to` defaults to `now`.
      expect(captured).toMatchObject({ start: now - 15 * 60 * 1000, end: now });
      engine.dispose();
    });

    test('seeds `_timerange` writably, so a picker beneath it can set a new window', async () => {
      let captured: unknown;
      const engine = await createTestEngine({
        '@block/probe': {
          reduce: () => {
            captured = useAsyncValue(useOptionalContext(TimerangeContext));
            return elementResult({ '@element/probe': {} });
          },
        },
      });

      await renderAndSettle(engine, {
        '@block/context': {
          id: 'tr',
          timerange: { from: { value: -15, unit: 'minutes' } },
          block: { '@block/probe': {} },
        },
      });

      const written = { start: 1_000, end: 2_000 };
      engine.getContextById('tr').setBindingValue(TimerangeContext, written);
      await engine.waitUntilSettled();

      expect(captured).toEqual(written);
      engine.dispose();
    });

    test('does not seed `_timerange` when omitted', async () => {
      let captured: unknown = 'unset';
      const engine = await createTestEngine({
        '@block/probe': {
          reduce: () => {
            captured = useAsyncValue(useOptionalContext(TimerangeContext));
            return elementResult({ '@element/probe': {} });
          },
        },
      });

      await renderAndSettle(engine, {
        '@block/context': { extend: {}, block: { '@block/probe': {} } },
      });

      expect(captured).toBeUndefined();
      engine.dispose();
    });
  });

  describe('extend resolves against this context own bindings', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    /** A runtime whose `compileViewQuery` records the DB context each query got. */
    function spyingRuntime(document?: MergedDocument<'frame_definition'>) {
      const contexts: (DBQueryContext | undefined)[] = [];
      const runtime = createMockFrameRuntime({
        document,
        compileViewQuery: (query, context) => {
          contexts.push(context);
          return compileMockNode(query);
        },
        engine: {
          query: async () => Table.fromArrow(tableFromArrays({ value: Float64Array.from([1]) })),
        },
      });
      return { runtime, contexts };
    }

    test('an `@expr/query` sees the `timerange` the same context seeds', async () => {
      const now = Date.UTC(2026, 5, 22, 12, 0, 0);
      vi.setSystemTime(now);

      const { runtime, contexts } = spyingRuntime();
      let rows: unknown = 'unset';
      const engine = await createTestEngine(
        {
          '@block/probe': {
            reduce: () => {
              rows = useAsyncValue(useContext('rows'));
              return elementResult({ '@element/probe': {} });
            },
          },
        },
        undefined,
        undefined,
        runtime,
      );

      const snapshot = await renderAndSettle(engine, {
        '@block/context': {
          timerange: { from: { value: -7, unit: 'days' } },
          extend: { rows: { '@expr/query': 'SELECT 1' } },
          block: { '@block/probe': {} },
        },
      });

      // The query ran, and against this context's own window — not the
      // surrounding one, and not no window at all.
      expect(contexts).toHaveLength(1);
      expect(contexts[0]?.timerange).toMatchObject({
        start: now - 7 * 24 * 60 * 60 * 1000,
        end: now,
      });
      // A silent hang leaves `loading` true with the value never delivered,
      // which is why asserting the engine settles is not enough on its own.
      expect(snapshot.loading).toBe(false);
      expect(rows).toBeInstanceOf(Table);
      engine.dispose();
    });

    test('an `@expr/query` runs against the `frame` the same context borrows', async () => {
      // An entry's compiler resolves context through its own hook scope, not
      // the node's, so `useFrameRuntime()` inside `@expr/query` sees the frame
      // this block declares — the same one every descendant block below it
      // sees, rather than the enclosing frame.
      const definition = { title: 'Embedded', view: { tables: {} }, page: {} } as FrameDefinition;
      const embedded = spyingRuntime(
        documentFromDefinition(frameDocumentKind, definition, {
          path: '@frames/embedded.frame.json',
        }),
      );
      const root = spyingRuntime();

      let rows: unknown = 'unset';
      const engine = await createTestEngine(
        {
          '@block/probe': {
            reduce: () => {
              rows = useAsyncValue(useContext('rows'));
              return elementResult({ '@element/probe': {} });
            },
          },
        },
        undefined,
        undefined,
        root.runtime,
        frameRuntimeResolver(embedded.runtime),
      );

      const snapshot = await renderAndSettle(engine, {
        '@block/context': {
          frame: { route: 'embedded' },
          extend: { rows: { '@expr/query': 'SELECT 1' } },
          block: { '@block/probe': {} },
        },
      });

      expect(embedded.contexts).toHaveLength(1);
      expect(root.contexts).toHaveLength(0);
      expect(snapshot.loading).toBe(false);
      expect(rows).toBeInstanceOf(Table);
      engine.dispose();
    });

    test('a retried entry keeps the hook state its first attempt built', async () => {
      // The compiler's scope is keyed on the entry's context view, so that
      // view has to be the same object on the retry — mint a fresh one and
      // every retry restarts the compiler from scratch, so one that makes
      // progress through hook state (`@expr/state`'s subject, an in-flight
      // subscription) can never converge.
      let scopes = 0;
      let attempts = 0;
      class SuspendsOnce extends ExpressionInstance {
        readonly output$ = new SwitchedOutput<unknown>(this.env.owner);
        private readonly seen = ++scopes;

        next(): void {
          if (attempts++ === 0) {
            throw new BlockSuspendSignal(Promise.resolve());
          }
          this.output$.next(rxjs.of(this.seen));
        }

        dispose(): void {
          this.output$.complete();
        }
      }

      let captured: unknown = 'unset';
      const engine = await createTestEngine(
        {
          '@block/probe': {
            reduce: () => {
              captured = useAsyncValue(useContext('v'));
              return elementResult({ '@element/probe': {} });
            },
          },
        },
        { '@expr/suspends-once': SuspendsOnce },
      );

      await renderAndSettle(engine, {
        '@block/context': {
          extend: { v: { '@expr/suspends-once': {} } },
          block: { '@block/probe': {} },
        },
      } as never);

      // One scope across both attempts — the retry resumed rather than restarted.
      expect({ captured, scopes }).toEqual({ captured: 1, scopes: 1 });
      engine.dispose();
    });

    test('a promise-less suspension does not mask a sibling that carries one', async () => {
      // The promise is the engine's only retry hook. Keeping the first signal
      // seen would let a parked sibling read (promise-less, from
      // `useAsyncValue`) hide the lazily-loading compiler behind it, and the
      // node would park with nothing scheduled to wake it.
      let pending: (() => void) | undefined;
      const gate = new Promise<void>((resolve) => {
        pending = resolve;
      });
      let attempts = 0;
      class Gated extends ExpressionInstance {
        readonly output$ = new SwitchedOutput<unknown>(this.env.owner);

        next(): void {
          if (attempts++ === 0) {
            queueMicrotask(() => pending?.());
            throw new BlockSuspendSignal(gate);
          }
          this.output$.next(rxjs.of('ready'));
        }

        dispose(): void {
          this.output$.complete();
        }
      }

      // Reads a sibling synchronously in `next`, so it parks with a
      // promise-less signal — the shape `useAsyncValue` throws.
      class Parks extends ExpressionInstance {
        readonly output$ = new SwitchedOutput<unknown>(this.env.owner);

        next(): void {
          const seen = peekContextValue(this.env.context, 'gated');
          if (!seen.emitted) {
            throw new BlockSuspendSignal();
          }
          this.output$.next(rxjs.of(`saw:${String(seen.value)}`));
        }

        dispose(): void {
          this.output$.complete();
        }
      }

      let captured: unknown = 'unset';
      const engine = await createTestEngine(
        {
          '@block/probe': {
            reduce: () => {
              captured = useAsyncValue(useContext('parked'));
              return elementResult({ '@element/probe': {} });
            },
          },
        },
        { '@expr/gated': Gated, '@expr/parks': Parks },
      );

      await renderAndSettle(engine, {
        '@block/context': {
          extend: {
            // Compiles first and parks promise-less on the sibling below it.
            parked: { '@expr/parks': {} },
            gated: { '@expr/gated': {} },
          },
          block: { '@block/probe': {} },
        },
      } as never);

      expect(captured).toBe('saw:ready');
      engine.dispose();
    });

    test('a suspended entry does not strand the siblings it is waiting on', async () => {
      // Declaration order must not matter: the query is declared before the
      // binding it reads.
      const now = Date.UTC(2026, 5, 22, 12, 0, 0);
      vi.setSystemTime(now);

      const { runtime, contexts } = spyingRuntime();
      const engine = await createTestEngine(
        {
          '@block/probe': {
            reduce: () => {
              useAsyncValue(useContext('rows'));
              return elementResult({ '@element/probe': {} });
            },
          },
        },
        undefined,
        undefined,
        runtime,
      );

      const snapshot = await renderAndSettle(engine, {
        '@block/context': {
          extend: {
            rows: { '@expr/query': 'SELECT 1' },
            [TIMERANGE_CONTEXT_KEY]: { '@expr/literal': { start: 1000, end: 2000 } },
          },
          block: { '@block/probe': {} },
        },
      });

      expect(contexts).toHaveLength(1);
      expect(contexts[0]?.timerange).toEqual({ start: 1000, end: 2000 });
      expect(snapshot.loading).toBe(false);
      engine.dispose();
    });
  });

  describe('filters option', () => {
    /** Render `block` with a probe registered and return the labels of the filters in its scope. */
    async function filtersInScope(block: Record<string, unknown>): Promise<string[]> {
      let labels: string[] = [];
      const engine = await createTestEngine({
        '@block/probe': {
          reduce: () => {
            const api = useAsyncValue(useOptionalContext(FilterContext));
            labels = api ? currentFilters(api).map((filter) => filter.label ?? '') : [];
            return elementResult({ '@element/probe': {} });
          },
        },
      });
      await renderAndSettle(engine, block);
      engine.dispose();
      return labels;
    }

    test('opens a filter scope seeded with the authored filters', async () => {
      expect(
        await filtersInScope({
          '@block/context': {
            filters: [
              "ServiceName = 'checkout'",
              { expression: 'Duration > 100', label: 'slow' },
              { field: { column: 'env', value: 'prod', operator: 'neq' } },
            ],
            block: { '@block/probe': {} },
          },
        }),
      ).toEqual(["ServiceName = 'checkout'", 'slow', 'env ≠ prod']);
    });

    test('adds to the surrounding scope when no frame is set', async () => {
      expect(
        await filtersInScope({
          '@block/context': {
            filters: ['outer'],
            block: {
              '@block/context': { filters: ['inner'], block: { '@block/probe': {} } },
            },
          },
        }),
      ).toEqual(['outer', 'inner']);
    });

    test('opens no filter scope without the option', async () => {
      expect(await filtersInScope({ '@block/context': { block: { '@block/probe': {} } } })).toEqual(
        [],
      );
    });
  });

  describe('frame option', () => {
    function embeddedRuntime(): PageRuntime {
      const page: unknown = { '@block/page-probe': {} };
      const definition = {
        title: 'Embedded',
        view: { tables: {} },
        page,
      } as FrameDefinition;
      return createMockFrameRuntime({
        document: documentFromDefinition(frameDocumentKind, definition, {
          path: '@frames/embedded.frame.json',
        }),
      });
    }

    test('injects the resolved frame runtime + a filter scope, without its page', async () => {
      const embedded = embeddedRuntime();
      const resolver = frameRuntimeResolver(embedded);

      let runtime: FrameRuntime | undefined;
      let hasFilter = false;
      let pageRendered = false;

      const engine = await createTestEngine(
        {
          '@block/probe': {
            reduce: () => {
              runtime = useFrameRuntime();
              hasFilter = useAsyncValue(useOptionalContext(FilterContext)) != null;
              return elementResult({ '@element/probe': {} });
            },
          },
          '@block/page-probe': {
            reduce: () => {
              pageRendered = true;
              return elementResult({ '@element/page-probe': {} });
            },
          },
        },
        undefined,
        undefined,
        undefined,
        resolver,
      );

      await renderAndSettle(engine, {
        '@block/context': { frame: { route: 'embedded' }, block: { '@block/probe': {} } },
      });

      // The body resolves against the borrowed runtime + a fresh filter scope…
      expect(runtime).toBe(embedded);
      expect(hasFilter).toBe(true);
      // …and the referenced frame's own page is never pulled in.
      expect(pageRendered).toBe(false);
      engine.dispose();
    });

    test('an authored extend `_timerange` beats the frame\u2019s default window', async () => {
      // `settings.default_timerange` is an implicit default; an `extend` entry
      // for the same slot is a declaration, so it wins. Without this the seed
      // lands in the *owned* map, which strips colliding `extend` keys.
      const embedded = createMockFrameRuntime({
        document: documentFromDefinition(
          frameDocumentKind,
          {
            settings: { default_timerange: { from: { value: -24, unit: 'hours' } } },
            view: { tables: {} },
          } satisfies FrameDefinition,
          { path: '@frames/embedded.frame.json' },
        ),
      });

      let timerange: unknown;
      const engine = await createTestEngine(
        {
          '@block/probe': {
            reduce: () => {
              timerange = useAsyncValue(useOptionalContext(TimerangeContext));
              return elementResult({ '@element/probe': {} });
            },
          },
        },
        undefined,
        undefined,
        undefined,
        staticFrameResolver(async () => embedded),
      );

      await renderAndSettle(engine, {
        '@block/context': {
          frame: { route: 'embedded' },
          extend: { _timerange: { '@expr/literal': { start: 1, end: 2 } } },
          block: { '@block/probe': {} },
        },
      });

      expect(timerange).toEqual({ start: 1, end: 2 });
      engine.dispose();
    });

    test('an authored extend key overrides a same-named frame param seed', async () => {
      // Explicit declaration beats the implicit route seed — what lets a
      // copied block pin a captured value (e.g. a for-row field that
      // shadowed the param) in the same flat context as its frame.
      const embedded = embeddedRuntime();
      const resolver = frameRuntimeResolver(embedded, { service: 'checkout', region: 'eu' });

      let service: unknown;
      let region: unknown;
      const engine = await createTestEngine(
        {
          '@block/probe': {
            reduce: () => {
              service = useAsyncValue(useContext('service'));
              region = useAsyncValue(useContext('region'));
              return elementResult({ '@element/probe': {} });
            },
          },
        },
        undefined,
        undefined,
        undefined,
        resolver,
      );

      await renderAndSettle(engine, {
        '@block/context': {
          frame: { route: 'embedded' },
          extend: { service: { '@expr/literal': 'payments' } },
          block: { '@block/probe': {} },
        },
      });

      expect(service).toBe('payments');
      // A param the extend does not touch still seeds.
      expect(region).toBe('eu');
      engine.dispose();
    });

    test('accepts a bare id string as shorthand for { id }', async () => {
      const embedded = embeddedRuntime();
      const seen: string[] = [];
      const resolver = staticFrameResolver(async (id) => {
        seen.push(id);
        return embedded;
      });

      let runtime: FrameRuntime | undefined;
      const engine = await createTestEngine(
        {
          '@block/probe': {
            reduce: () => {
              runtime = useFrameRuntime();
              return elementResult({ '@element/probe': {} });
            },
          },
        },
        undefined,
        undefined,
        undefined,
        resolver,
      );

      await renderAndSettle(engine, {
        '@block/context': { frame: 'embedded', block: { '@block/probe': {} } },
      });

      expect(seen).toEqual(['embedded']);
      expect(runtime).toBe(embedded);
      engine.dispose();
    });

    test('can toggle the frame on and off across renders without a hook-count mismatch', async () => {
      const embedded = embeddedRuntime();
      const resolver = frameRuntimeResolver(embedded);

      const engine = await createTestEngine(
        { '@block/probe': { reduce: () => elementResult({ '@element/probe': {} }) } },
        undefined,
        undefined,
        undefined,
        resolver,
      );

      // The frame-resolution hooks run unconditionally, so the same node can
      // gain and lose its `frame` across renders without shifting the hook
      // count (which would surface as a per-node error).
      await renderAndSettle(engine, { '@block/context': { block: { '@block/probe': {} } } });
      expect(engine.buildSnapshot().errorCount).toBe(0);

      engine.render({
        '@block/context': { frame: { route: 'embedded' }, block: { '@block/probe': {} } },
      });
      await engine.waitUntilSettled();
      expect(engine.buildSnapshot().errorCount).toBe(0);

      engine.render({ '@block/context': { block: { '@block/probe': {} } } });
      await engine.waitUntilSettled();
      expect(engine.buildSnapshot().errorCount).toBe(0);

      engine.dispose();
    });
  });
});
