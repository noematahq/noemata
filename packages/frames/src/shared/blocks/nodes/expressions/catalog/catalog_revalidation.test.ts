import { BehaviorSubject } from 'rxjs';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import { defer } from '@noemata/std/defer.ts';
import type { AbstractBlock } from '@noemata/frames-schema/blocks/block.ts';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import type { Table } from '@noemata/table/table.ts';
import type { FrameStore } from '../../../../store/frame_store.ts';
import { createFrameFixture } from '../../../../testing/frame_fixture.ts';
import { FrameResolverContext, FrameRuntimeContext } from '../../../runtime/db_runtime_context.ts';
import type { Engine } from '../../../runtime/engine.ts';
import { compilingNodeContext } from '../../../runtime/expressions/compiling_node_context.ts';
import { CountedExecutions } from '../../../runtime/expressions/counted_executions.ts';
import { createExpressionEnvironment } from '../../../runtime/expressions/expression_environment.ts';
import { constantSource } from '../../../runtime/expressions/expression_source.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useCompiler } from '../../../runtime/hooks/use_compiler.ts';
import { useContext } from '../../../runtime/hooks/use_context.ts';
import { useObservable } from '../../../runtime/hooks/use_observable.ts';
import { useReadableContext } from '../../../runtime/hooks/use_readable_context.ts';
import type { AbstractElement } from '../../../runtime/node.ts';
import { elementResult, type Reducer } from '../../../runtime/reducer.ts';
import { findSnapshotNode } from '../../testing/find_snapshot_node.ts';
import { frameRuntimeResolver } from '../../testing/frame_runtime_resolver.ts';
import { createInstanceEnv } from '../../testing/create_instance_env.ts';
import { createMockFrameRuntime } from '../../testing/create_mock_db_runtime.ts';
import { createTestEngine } from '../../testing/create_test_engine.ts';
import { QueryTaskModeContext, type QueryTaskMode } from '../query/query_task_mode.ts';
import { UpdateBatch } from '../../../runtime/expressions/update_batch.ts';

const banner = (text: string) => ({
  templates: { blocks: { banner: { reference: { '@block/text': { text } } } } },
});

const FILES = {
  '@frames/index.frame.json': { view: { tables: {} } },
  '@frames/team.templates.json': banner('Team'),
};

/**
 * Makes the template listings of `store` wait for a gate. The returned
 * function closes the gate and returns the function that opens it.
 */
function gateTemplateListings(store: FrameStore): () => () => void {
  const list = store.listTemplates.bind(store);
  let gate: Promise<void> = Promise.resolve();
  vi.spyOn(store, 'listTemplates').mockImplementation(async (filter) => {
    await gate;
    return list(filter);
  });
  return () => {
    const opened = defer<void>();
    gate = opened.asPromise();
    return opened.resolve;
  };
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** Lists the `Ref` column of the table it reads as `@element/refs`. */
function refsElement(table: Table): ReturnType<Reducer['reduce']> {
  return elementResult({
    '@element/refs': { refs: [...table].map((row) => row.Ref) },
  } as unknown as AbstractElement);
}

/** A block that compiles `expression` under `mode`, or under the default task mode when `null`. */
function compilingProbe(expression: Expression, mode: QueryTaskMode | null): Reducer {
  // One overlay for every cycle: a new compile context would compile a new instance.
  const overlay = mode === null ? null : new Map([[QueryTaskModeContext, constantSource(mode)]]);
  return {
    reduce() {
      const context = useReadableContext();
      const compilationContext = overlay ?? context;
      return refsElement(
        useAsyncValue(useObservable(useCompiler()<Table>(expression, compilationContext))),
      );
    },
  };
}

/** A block that reads the context entry `result`. */
const readingProbe: Reducer = {
  reduce() {
    return refsElement(useAsyncValue(useContext<Table>('result')));
  },
};

/** The refs and loading flags of the probe's `@element/refs` node. */
function probeState(engine: Engine) {
  const snapshot = engine.buildSnapshot();
  const node = findSnapshotNode(snapshot.root, '@element/refs')!;
  return {
    refs: (node.props as { refs: string[] } | null)?.refs ?? null,
    suspended: node.suspended ?? false,
    settled: snapshot.settled,
  };
}

const BEFORE = ['@frames/team.templates.json#/block/banner'];
const AFTER = [
  '@frames/ops.templates.json#/block/banner',
  '@frames/team.templates.json#/block/banner',
];

/**
 * Renders `block` and returns functions that drive one listing of a new
 * template file: `relist` starts it behind the gate and returns the probe
 * while it is in flight, and `release` lets it finish and returns the
 * settled probe.
 */
async function render(probe: Reducer, block: AbstractBlock) {
  const fixture = await createFrameFixture(FILES);
  const store = fixture.store();
  const hold = gateTemplateListings(store);
  const runtime = createMockFrameRuntime();
  const engine = await createTestEngine({ '@block/probe': probe }, undefined, undefined, runtime, {
    ...frameRuntimeResolver(runtime),
    catalogs: store,
    fileChanges$: store.fileChanges$,
  });
  onTestFinished(() => engine.dispose());
  engine.render(block);
  await engine.waitUntilSettled();
  let open: (() => void) | null = null;
  return {
    state: () => probeState(engine),
    async relist() {
      open = hold();
      await fixture.write('@frames/ops.templates.json', banner('Ops'));
      await vi.waitFor(() => expect(probeState(engine).settled).toBe(false));
      // Lets the engine process the execution before the snapshot is read.
      await tick();
      return probeState(engine);
    },
    async release() {
      open!();
      await engine.waitUntilSettled();
      return probeState(engine);
    },
  };
}

const SETTLED_AFTER = { refs: AFTER, suspended: false, settled: true };

describe('catalog listings in flight', () => {
  test.each([
    ['without a query', { '@expr/from_templates': {} }],
    ['with a query over the rows', { '@expr/from_templates': { order_by: 'Ref' } }],
  ])(
    'suspend a block that compiles the expression over its previous rows (%s)',
    async (_, expression) => {
      const rendered = await render(compilingProbe(expression as Expression, null), {
        '@block/probe': {},
      });
      expect(rendered.state()).toEqual({ refs: BEFORE, suspended: false, settled: true });
      expect(await rendered.relist()).toEqual({ refs: BEFORE, suspended: true, settled: false });
      expect(await rendered.release()).toEqual(SETTLED_AFTER);
    },
  );

  test('suspend a block that reads the expression through an extend entry', async () => {
    const rendered = await render(readingProbe, {
      '@block/context': {
        extend: { result: { '@expr/from_templates': {} } },
        block: { '@block/probe': {} },
      },
    } as AbstractBlock);
    expect(await rendered.relist()).toEqual({ refs: BEFORE, suspended: true, settled: false });
    expect(await rendered.release()).toEqual(SETTLED_AFTER);
  });

  test('do not suspend a block that compiles the expression under the deferred task mode', async () => {
    const rendered = await render(
      compilingProbe({ '@expr/from_templates': {} } as Expression, 'deferred'),
      { '@block/probe': {} },
    );
    // The listing still holds the engine unsettled, so a headless render waits for it.
    expect(await rendered.relist()).toEqual({ refs: BEFORE, suspended: false, settled: false });
    expect(await rendered.release()).toEqual(SETTLED_AFTER);
  });
});

describe('one-shot evaluation of a catalog expression', () => {
  test('counts the listing as an execution until it delivers', async () => {
    const fixture = await createFrameFixture(FILES);
    const store = fixture.store();
    const hold = gateTemplateListings(store);
    const runtime = createMockFrameRuntime();
    const { context, registry } = await createInstanceEnv(['@expr/from_templates']);
    context.set(FrameRuntimeContext, new BehaviorSubject(runtime));
    context.set(
      FrameResolverContext,
      new BehaviorSubject({ ...frameRuntimeResolver(runtime), catalogs: store }),
    );
    const counted = new CountedExecutions();
    const events: string[] = [];
    const env = createExpressionEnvironment({
      batch: new UpdateBatch(),
      context,
      registry,
      executions: {
        begin(options) {
          events.push(options.blocking ? 'begin blocking' : 'begin');
          const end = counted.begin();
          return () => {
            events.push('end');
            end();
          };
        },
      },
      telemetry: compilingNodeContext('test'),
    });
    const instance = env.create('@expr/from_templates');
    const release = hold();
    try {
      instance.next({});
      const evaluation = instance.evaluate();
      let idle = false;
      void counted.idle().then(() => {
        idle = true;
      });
      await tick();
      expect({ events, idle }).toEqual({ events: ['begin blocking'], idle: false });

      release();
      const table = (await evaluation) as Table;
      await counted.idle();
      expect({ events, refs: [...table].map((row) => row.Ref) }).toEqual({
        events: ['begin blocking', 'end'],
        refs: BEFORE,
      });
    } finally {
      instance.dispose();
    }
  });
});
