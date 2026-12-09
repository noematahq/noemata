import { BehaviorSubject, firstValueFrom, of, type Observable } from 'rxjs';
import { describe, expect, test, vi } from 'vitest';
import { q } from '@noemata/sql/query_node.ts';
import type { Table } from '@noemata/table/table.ts';
import type { ExprColorScale } from '@noemata/frames-schema/blocks/nodes/expressions/color/color_schema.ts';
import { useReadableContext } from '../../../runtime/hooks/use_readable_context.ts';
import type { FrameRuntime } from '../../../../db/frame_runtime.ts';
import { FrameRuntimeContext } from '../../../runtime/db_runtime_context.ts';
import { useCompiler } from '../../../runtime/hooks/use_compiler.ts';
import {
  createTimerangeEvaluation,
  TimerangeEvaluationContext,
} from '../../../runtime/timerange_context.ts';
import { createCompilerEnv } from '../../testing/create_compiler_env.ts';
import { createMockFrameRuntime } from '../../testing/create_mock_db_runtime.ts';
import { buildColorCase, buildScaleCase } from './color_compiler.ts';
import { ExprColorPaletteError, ExprColorScaleError } from './color_errors.ts';

const OUTCOME_ROWS = [
  { service: 'api-gateway', Outcome: 'Ok' },
  { service: 'database', Outcome: 'Ok' },
  { service: 'worker', Outcome: 'Error' },
  { service: 'cache', Outcome: 'Unset' },
  { service: 'proxy', Outcome: 'Unknown' },
];

async function createEnv() {
  const { hooks, context } = await createCompilerEnv([
    '@expr/literal',
    '@expr/data_table',
    '@expr/unbound_query',
    '@expr/pipeline',
    '@expr/color',
    '@expr/raw',
    '@expr/resolve',
  ]);
  // Fail the test if any query falls through to the engine. The wrap over an
  // inline `@expr/data_table` is expected to plan locally — `tryInMemoryQuery`
  // runs the case natively — so `engine.query` must not be invoked.
  const engineQuery = vi.fn(async () => {
    throw new Error('engine.query was called — the in-memory planner refused the wrap');
  });
  context.set(
    FrameRuntimeContext,
    new BehaviorSubject<FrameRuntime>(createMockFrameRuntime({ engine: { query: engineQuery } })),
  );
  context.set(TimerangeEvaluationContext, new BehaviorSubject(createTimerangeEvaluation()));
  return { hooks, context, engineQuery };
}

describe('@expr/color compiler', () => {
  test('appends a tone column for each source row via a named palette', async () => {
    const { hooks, engineQuery } = await createEnv();

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      result$ = compile<Table>(
        {
          '@expr/color': {
            from: { '@expr/data_table': OUTCOME_ROWS },
            value: 'Outcome',
            color: { palette: 'outcome' },
          },
        },
        compilationContext,
      );
    });

    const result = await firstValueFrom(result$);
    expect(result.names).toEqual(['service', 'Outcome', 'color']);
    expect([...result].map((row) => row.color)).toEqual([
      'success',
      'success',
      'error',
      'muted',
      'default',
    ]);
    // The wrap query plans over the inline `@expr/data_table` — `tryInMemoryQuery`
    // types the case node with `typedCase` and executes it via
    // `executeInMemoryPlan`, so the engine is never asked.
    expect(engineQuery).not.toHaveBeenCalled();

    hooks.dispose();
  });

  test('honours the long palette form to override the unknown fallback', async () => {
    const { hooks } = await createEnv();

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      result$ = compile<Table>(
        {
          '@expr/color': {
            from: { '@expr/data_table': OUTCOME_ROWS },
            value: 'Outcome',
            color: { palette: { name: 'outcome', unknown: 'muted' } },
          },
        },
        compilationContext,
      );
    });

    const result = await firstValueFrom(result$);
    expect([...result].map((row) => row.color)).toEqual([
      'success',
      'success',
      'error',
      'muted',
      'muted',
    ]);

    hooks.dispose();
  });

  test('names the appended column via `as`', async () => {
    const { hooks } = await createEnv();

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      result$ = compile<Table>(
        {
          '@expr/color': {
            from: { '@expr/data_table': OUTCOME_ROWS },
            value: 'Outcome',
            color: { palette: 'outcome' },
            as: 'outcome_bg',
          },
        },
        compilationContext,
      );
    });

    const result = await firstValueFrom(result$);
    expect(result.names).toContain('outcome_bg');
    expect(result.names).not.toContain('color');

    hooks.dispose();
  });

  test('runs as a pipeline operator on top of an existing table', async () => {
    const { hooks } = await createEnv();

    let result$!: Observable<Table>;
    hooks.cycle(() => {
      const compilationContext = useReadableContext();
      const compile = useCompiler();
      result$ = compile<Table>(
        {
          '@expr/pipeline': [
            { '@expr/data_table': OUTCOME_ROWS },
            {
              '@expr/color': { value: 'Outcome', color: { palette: 'outcome' }, as: 'outcome_bg' },
            },
            {
              '@expr/color': {
                value: 'Outcome',
                color: { palette: { name: 'outcome', unknown: 'info' } },
                as: 'outcome_bg_info',
              },
            },
          ],
        },
        compilationContext,
      );
    });

    const result = await firstValueFrom(result$);
    expect(result.names).toEqual(['service', 'Outcome', 'outcome_bg', 'outcome_bg_info']);
    expect([...result].map((row) => row.outcome_bg_info)).toEqual([
      'success',
      'success',
      'error',
      'muted',
      'info',
    ]);

    hooks.dispose();
  });
});

const HEAP_ROWS = [
  { instance: 'a', HeapShare: 0.2 },
  { instance: 'b', HeapShare: 0.75 },
  { instance: 'c', HeapShare: 0.8 },
  { instance: 'd', HeapShare: 0.95 },
  { instance: 'e', HeapShare: null },
];

/** Compile `@expr/color` with `scale` over {@link HEAP_ROWS}. */
async function compileScale(scale: ExprColorScale) {
  const env = await createEnv();
  let result$!: Observable<Table>;
  env.hooks.cycle(() => {
    const compilationContext = useReadableContext();
    const compile = useCompiler();
    result$ = compile<Table>(
      {
        '@expr/color': {
          from: { '@expr/data_table': HEAP_ROWS },
          value: 'HeapShare',
          color: { scale },
        },
      },
      compilationContext,
    );
  });
  return { ...env, result$ };
}

/** The tone column of the first emission. */
async function tonesOf(result$: Observable<Table>): Promise<unknown[]> {
  return [...(await firstValueFrom(result$))].map((row) => row.color);
}

/** Compile `@expr/color` with `scale` over {@link HEAP_ROWS} and read the tone column. */
async function scaleTonesOf(scale: ExprColorScale): Promise<unknown[]> {
  const { hooks, engineQuery, result$ } = await compileScale(scale);
  const tones = await tonesOf(result$);
  expect(engineQuery).not.toHaveBeenCalled();
  hooks.dispose();
  return tones;
}

describe('@expr/color scale', () => {
  test('threshold steps through the alert scheme; a boundary value lands in the step above', async () => {
    expect(await scaleTonesOf({ type: 'threshold', domain: [0.75, 0.9] })).toEqual([
      'default',
      'warning',
      'warning',
      'error',
      'default',
    ]);
  });

  test('threshold samples the scheme to the step count and honours `unknown`', async () => {
    expect(
      await scaleTonesOf({ type: 'threshold', domain: [0.5], scheme: 'health', unknown: 'muted' }),
    ).toEqual(['success', 'error', 'error', 'error', 'muted']);
  });

  test('threshold reads an explicit `range`, reversed', async () => {
    expect(
      await scaleTonesOf({
        type: 'threshold',
        domain: [0.5, 0.9],
        range: ['error', 'info', 'success'],
        reverse: true,
      }),
    ).toEqual(['success', 'info', 'info', 'error', 'default']);
  });

  test('resolves a `domain` expression before building the comparisons', async () => {
    expect(
      await scaleTonesOf({ type: 'threshold', domain: { '@expr/literal': [0.5, 0.9] } }),
    ).toEqual(['default', 'warning', 'warning', 'error', 'default']);
  });

  test('re-emits the tones when the `domain` expression changes', async () => {
    const domain$ = new BehaviorSubject<number[]>([0.9]);
    const { hooks, result$ } = await compileScale({
      type: 'threshold',
      domain: { '@expr/raw': domain$ },
    });

    expect(await tonesOf(result$)).toEqual(['default', 'default', 'default', 'error', 'default']);
    domain$.next([0.5]);
    expect(await tonesOf(result$)).toEqual(['default', 'error', 'error', 'error', 'default']);

    hooks.dispose();
  });

  test('reads bigint boundaries from a `domain` expression as numbers', async () => {
    expect(
      await scaleTonesOf({ type: 'threshold', domain: { '@expr/raw': of([0n, 1n]) } }),
    ).toEqual(['warning', 'warning', 'warning', 'warning', 'default']);
  });

  test('names a non-numeric `domain` in the error, bigints included', async () => {
    const scale: ExprColorScale = JSON.parse(
      '{ "type": "threshold", "domain": { "@expr/literal": ["a"] } }',
    );
    await expect(scaleTonesOf(scale)).rejects.toThrow(
      'scale `domain` must resolve to a non-empty list of numbers, got ["a"].',
    );
    await expect(
      scaleTonesOf({ type: 'threshold', domain: { '@expr/raw': of([1n, 'a']) } }),
    ).rejects.toThrow('scale `domain` must resolve to a non-empty list of numbers, got ["1","a"].');
  });

  test('rejects a `domain` expression that resolves to something other than numbers', async () => {
    // An expression's resolved value is unchecked by the schema, so build the
    // invalid domain from untyped JSON.
    const scale: ExprColorScale = JSON.parse(
      '{ "type": "quantize", "domain": { "@expr/literal": [0, 1, 2] } }',
    );
    await expect(scaleTonesOf(scale)).rejects.toThrow(
      'a quantize scale `domain` must resolve to [min, max], got [0,1,2].',
    );
  });

  test('quantize splits the domain into one equal-width step per tone and clamps', async () => {
    expect(await scaleTonesOf({ type: 'quantize', domain: [0, 0.9], scheme: 'health' })).toEqual([
      'success',
      'error',
      'error',
      'error',
      'default',
    ]);
    expect(await scaleTonesOf({ type: 'quantize', domain: [0.6, 1.2] })).toEqual([
      'default',
      'default',
      'warning',
      'warning',
      'default',
    ]);
  });

  test('quantize takes a bucket count and samples the scheme to it', async () => {
    expect(
      await scaleTonesOf({ type: { quantize: { n: 2 } }, domain: [0, 1], scheme: 'health' }),
    ).toEqual(['success', 'error', 'error', 'error', 'default']);
  });
});

describe('buildScaleCase', () => {
  test('threshold emits a null branch, one branch per boundary, and the last tone as ELSE', () => {
    expect(buildScaleCase({ type: 'threshold', domain: [0.75, 0.9] }, 'HeapShare')).toEqual(
      q.uncached.case({
        branches: [
          {
            when: q.uncached.isNull(q.uncached.syntax.expression('HeapShare')),
            then: q.uncached.string('default'),
          },
          {
            when: q.uncached.binary(
              q.uncached.syntax.expression('HeapShare'),
              { less_than: {} },
              q.uncached.number(0.75),
            ),
            then: q.uncached.string('default'),
          },
          {
            when: q.uncached.binary(
              q.uncached.syntax.expression('HeapShare'),
              { less_than: {} },
              q.uncached.number(0.9),
            ),
            then: q.uncached.string('warning'),
          },
        ],
        else: q.uncached.string('error'),
      }),
    );
  });

  test('quantile compares the cumulative count against each equal-count step', () => {
    const value = q.uncached.syntax.expression('Rate');
    const cumulative = q.uncached.over(
      q.uncached.aggregate('count', { expressions: [value] }),
      q.uncached.windowSpecification({ order_by: [q.uncached.sort(value)] }),
    );
    const total = q.uncached.over(
      q.uncached.aggregate('count', { expressions: [value] }),
      q.uncached.windowSpecification({}),
    );
    const step = (index: number) =>
      q.uncached.binary(
        q.uncached.binary(cumulative, { multiply: {} }, q.uncached.number(3)),
        { less_than_or_equal: {} },
        q.uncached.binary(total, { multiply: {} }, q.uncached.number(index)),
      );
    expect(buildScaleCase({ type: 'quantile', scheme: 'health' }, 'Rate')).toEqual(
      q.uncached.case({
        branches: [
          { when: q.uncached.isNull(value), then: q.uncached.string('default') },
          { when: step(1), then: q.uncached.string('success') },
          { when: step(2), then: q.uncached.string('warning') },
        ],
        else: q.uncached.string('error'),
      }),
    );
  });

  test('quantize without a domain reads the extent from min / max windows', () => {
    const value = q.uncached.syntax.expression('Rate');
    const min = q.uncached.over(
      q.uncached.aggregate('min', { expressions: [value] }),
      q.uncached.windowSpecification({}),
    );
    const max = q.uncached.over(
      q.uncached.aggregate('max', { expressions: [value] }),
      q.uncached.windowSpecification({}),
    );
    const boundary = (step: number) =>
      q.uncached.binary(
        value,
        { less_than: {} },
        q.uncached.binary(
          min,
          { add: {} },
          q.uncached.binary(
            q.uncached.binary(
              q.uncached.binary(max, { subtract: {} }, min),
              { multiply: {} },
              q.uncached.number(step),
            ),
            { divide: {} },
            q.uncached.number(3),
          ),
        ),
      );
    expect(buildScaleCase({ type: 'quantize' }, 'Rate')).toEqual(
      q.uncached.case({
        branches: [
          { when: q.uncached.isNull(value), then: q.uncached.string('default') },
          { when: q.uncached.binary(min, { equal: {} }, max), then: q.uncached.string('default') },
          { when: boundary(1), then: q.uncached.string('default') },
          { when: boundary(2), then: q.uncached.string('warning') },
        ],
        else: q.uncached.string('error'),
      }),
    );
  });

  test('rejects a range whose length does not match the step count', () => {
    const build = () =>
      buildScaleCase({ type: 'threshold', domain: [1, 2], range: ['success', 'error'] }, 'v');
    expect(build).toThrow(ExprColorScaleError);
    expect(build).toThrow('a threshold scale with 3 steps needs 3 tones in `range`, got 2.');
    expect(() =>
      buildScaleCase({ type: { quantile: { n: 4 } }, range: ['success', 'error'] }, 'v'),
    ).toThrow('a quantile scale with 4 steps needs 4 tones in `range`, got 2.');
  });

  test('rejects a bucket count below 1 and a domain on a quantile scale', () => {
    expect(() => buildScaleCase({ type: { quantize: { n: 0 } }, domain: [0, 1] }, 'v')).toThrow(
      'a quantize scale needs a whole number of steps of at least 1, got 0.',
    );
    expect(() => buildScaleCase({ type: 'quantile', domain: [0, 1] }, 'v')).toThrow(
      'a quantile scale reads its steps from the rows and takes no `domain`.',
    );
  });

  test('rejects a domain that is not strictly ascending', () => {
    expect(() => buildScaleCase({ type: 'quantize', domain: [1, 1] }, 'v')).toThrow(
      'scale `domain` must be strictly ascending, got [1,1].',
    );
  });
});

describe('buildColorCase', () => {
  test('emits one WHEN branch per palette entry, ELSE unknown', () => {
    const node = buildColorCase({ name: 'outcome', unknown: 'default', aliases: {} }, 'Outcome');
    expect(node).toEqual(
      q.uncached.case({
        branches: [
          {
            when: q.uncached.binary(
              q.uncached.syntax.expression('Outcome'),
              { equal: {} },
              q.uncached.string('Unset'),
            ),
            then: q.uncached.string('muted'),
          },
          {
            when: q.uncached.binary(
              q.uncached.syntax.expression('Outcome'),
              { equal: {} },
              q.uncached.string('Ok'),
            ),
            then: q.uncached.string('success'),
          },
          {
            when: q.uncached.binary(
              q.uncached.syntax.expression('Outcome'),
              { equal: {} },
              q.uncached.string('Error'),
            ),
            then: q.uncached.string('error'),
          },
        ],
        else: q.uncached.string('default'),
      }),
    );
  });

  test("appends one WHEN branch per alias with its target entry's tone", () => {
    const node = buildColorCase(
      { name: 'outcome', unknown: 'default', aliases: { failed: 'Error', passed: 'Ok' } },
      'Outcome',
    );
    expect(node.body.branches.slice(3).map(({ when, then }) => ({ when, then }))).toEqual([
      {
        when: q.uncached.binary(
          q.uncached.syntax.expression('Outcome'),
          { equal: {} },
          q.uncached.string('failed'),
        ),
        then: q.uncached.string('error'),
      },
      {
        when: q.uncached.binary(
          q.uncached.syntax.expression('Outcome'),
          { equal: {} },
          q.uncached.string('passed'),
        ),
        then: q.uncached.string('success'),
      },
    ]);
  });

  test('rejects an alias that targets a value the palette does not define', () => {
    expect(() =>
      buildColorCase(
        { name: 'outcome', unknown: 'default', aliases: { failed: 'Failed' } },
        'Outcome',
      ),
    ).toThrowError(ExprColorPaletteError);
  });

  test('splices a SQL fragment `value` verbatim into every WHEN branch', () => {
    const node = buildColorCase(
      { name: 'severity', unknown: 'muted', aliases: {} },
      'lower(SeverityText)',
    );
    for (const branch of node.body.branches) {
      expect(branch.when).toEqual(
        expect.objectContaining({
          kind: 'binary',
          body: expect.objectContaining({
            left: q.uncached.syntax.expression('lower(SeverityText)'),
            operator: { equal: {} },
          }),
        }),
      );
    }
    expect(node.body.else).toEqual(q.uncached.string('muted'));
  });

  test('maps http_status classes to their tones', () => {
    const node = buildColorCase(
      { name: 'http_status', unknown: 'default', aliases: {} },
      'StatusClass',
    );
    const outcomes = node.body.branches.map((branch) => {
      if (
        branch.when.kind !== 'binary' ||
        branch.when.body.right.kind !== 'literal' ||
        !('string' in branch.when.body.right.body) ||
        branch.then.kind !== 'literal' ||
        !('string' in branch.then.body)
      ) {
        throw new Error('Expected string comparison and result');
      }
      return [branch.when.body.right.body.string.value, branch.then.body.string.value];
    });
    expect(outcomes).toEqual([
      ['1xx', 'muted'],
      ['2xx', 'success'],
      ['3xx', 'info'],
      ['4xx', 'warning'],
      ['5xx', 'error'],
    ]);
  });
});
