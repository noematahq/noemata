import { describe, expect, test, vi } from 'vitest';
import { BehaviorSubject, firstValueFrom, type Observable } from 'rxjs';
import type { QueryFragment } from '@noemata/sql/query_fragment.ts';
import { toFragmentObject } from '@noemata/sql/to_fragment_object.ts';
import type { QueryNode } from '@noemata/sql/query_node.ts';
import { Table } from '@noemata/table/table.ts';
import { Context } from '../../../runtime/context/context.ts';
import { BlockRuntimeZone } from '../../../runtime/zone/zone.ts';
import { Hooks } from '../../../runtime/hooks/hooks.ts';
import { FrameRuntimeContext } from '../../../runtime/db_runtime_context.ts';
import type { ExpressionInstanceClass } from '../../../runtime/expressions/expression_instance.ts';
import { scopeExpressionEnvironment } from '../../../runtime/hooks/scope_expression_environment.ts';
import { ExpressionRegistryContext } from '../../../runtime/expression_registry_context.ts';
import {
  createTimerangeEvaluation,
  TimerangeEvaluationContext,
} from '../../../runtime/timerange_context.ts';
import { createExpressionRegistry } from '../../../registry/create_expression_registry.ts';
import type { FrameRuntime } from '../../../../db/frame_runtime.ts';
import {
  compileMockNodeForDatabase,
  createMockFrameRuntime,
} from '../../testing/create_mock_db_runtime.ts';
import { emptyParameterizedView } from '../../../../view/model/parameterized_view_node.ts';
import { SQLTextInterpolationError } from './query_errors.ts';
import { useQuery } from './use_query.ts';

/** A URL value that ends a quoted SQL literal early, followed by SQL and a backslash. */
const PAYLOAD = "x') OR 1=1 --\\";

async function createTestEnv() {
  const context = new Context();
  const zone = new BlockRuntimeZone({
    parent: null,
    onSettle: () => {},
    onInvalidate: () => {},
  });
  const hooks = new Hooks({ id: 'test', zone, context });
  const statements: QueryFragment[] = [];
  const frameRuntime = createMockFrameRuntime({
    engine: {
      query: vi.fn(async (query: QueryFragment) => {
        statements.push(query);
        return Table.fromArrays({ n: [1] });
      }),
    },
    compileViewQuery: vi.fn((query: QueryNode) => compileMockNodeForDatabase(query)),
    view: emptyParameterizedView(),
  });
  const registry = createExpressionRegistry();
  // The registry loads compilers lazily; preload the ones the slots use so the
  // cycle doesn't suspend.
  await Promise.all(
    [
      '@expr/case',
      '@expr/get',
      '@expr/handlebars',
      '@expr/literal',
      '@expr/paired_query',
      '@expr/resolve',
    ].map((tag) => registry.get(tag)),
  );
  context.set(FrameRuntimeContext, new BehaviorSubject<FrameRuntime>(frameRuntime));
  context.set(ExpressionRegistryContext, new BehaviorSubject(registry));
  context.set(TimerangeEvaluationContext, new BehaviorSubject(createTimerangeEvaluation()));
  return { context, hooks, statements, registry };
}

type Env = Awaited<ReturnType<typeof createTestEnv>>;

function compile(env: Env, input: Parameters<typeof useQuery>[1]): Observable<Table> {
  let result$!: Observable<Table>;
  env.hooks.cycle(() => {
    result$ = useQuery('@expr/unbound_query', input, env.hooks.context);
  });
  return result$;
}

async function statementFor(env: Env, input: Parameters<typeof useQuery>[1]) {
  await firstValueFrom(compile(env, input));
  return toFragmentObject(env.statements.at(-1)!);
}

describe('values in query SQL', () => {
  test('binds a URL value chosen by an @expr/case branch as a parameter', async () => {
    const env = await createTestEnv();
    env.context.set('endpoint', new BehaviorSubject<unknown>(PAYLOAD));

    const statement = await statementFor(env, {
      from: 'spans',
      where: {
        '@expr/case': {
          lookup: {
            from: { '@expr/get': 'endpoint' },
            cases: { 'All endpoints': 'IsApiCall' },
            default: 'IsApiCall AND ApiRoute = {endpoint:String}',
          },
        },
      },
      select: 'count()',
    });

    expect(statement.sql).toContain('ApiRoute = {qp0:String}');
    expect(statement.sql).not.toContain(PAYLOAD);
    expect(statement.parameters).toEqual({ qp0: PAYLOAD });
    env.hooks.dispose();
  });

  test('binds a telemetry value read from a query result as a parameter', async () => {
    const env = await createTestEnv();
    env.context.set(
      'identity',
      new BehaviorSubject<unknown>(Table.fromArrays({ ServerLabel: [PAYLOAD] })),
    );

    const statement = await statementFor(env, {
      from: 'detections',
      where: {
        sql: 'Instance = {server_label:String}',
        parameters: { server_label: { '@expr/get': 'identity.ServerLabel' } },
      },
      select: 'count()',
    });

    expect(statement.sql).toContain('Instance = {qp0:String}');
    expect(statement.sql).not.toContain(PAYLOAD);
    expect(statement.parameters).toEqual({ qp0: PAYLOAD });
    env.hooks.dispose();
  });

  test('binds a fragment parameter built with @expr/handlebars', async () => {
    const env = await createTestEnv();
    env.context.set('endpoint', new BehaviorSubject<unknown>(PAYLOAD));

    const statement = await statementFor(env, {
      from: 'spans',
      where: {
        sql: 'ApiRoute = {route:String}',
        parameters: { route: { '@expr/handlebars': '/api/{{endpoint}}' } },
      },
      select: 'count()',
    });

    expect(statement.parameters).toEqual({ qp0: `/api/${PAYLOAD}` });
    env.hooks.dispose();
  });

  test.each([
    {
      site: 'where',
      field: 'where',
      body: { where: { '@expr/handlebars': "ApiRoute = '{{endpoint}}'" }, select: 'count()' },
    },
    {
      site: 'an @expr/case branch of where',
      field: 'where',
      body: {
        where: {
          '@expr/case': {
            lookup: {
              from: { '@expr/get': 'endpoint' },
              cases: { 'All endpoints': 'IsApiCall' },
              default: { '@expr/handlebars': "ApiRoute = '{{endpoint}}'" },
            },
          },
        },
        select: 'count()',
      },
    },
    {
      site: 'a select alias',
      field: 'select',
      body: { select: [{ as: { Route: { '@expr/handlebars': "'{{endpoint}}'" } } }] },
    },
    {
      site: 'group_by',
      field: 'group_by',
      body: { select: 'count()', group_by: { '@expr/handlebars': '{{endpoint}}' } },
    },
  ])('rejects @expr/handlebars in $site', async ({ field, body }) => {
    const env = await createTestEnv();
    env.context.set('endpoint', new BehaviorSubject<unknown>(PAYLOAD));

    let caught: unknown;
    try {
      compile(env, { from: 'spans', ...body } as Parameters<typeof useQuery>[1]);
    } catch (error) {
      caught = error;
    }

    expect(SQLTextInterpolationError.is(caught)).toBe(true);
    expect(caught).toMatchObject({ expression: '@expr/handlebars', field });
    expect(env.statements).toEqual([]);
    env.hooks.dispose();
  });

  test('rejects @expr/handlebars in an expression-valued paired-query background', async () => {
    const env = await createTestEnv();
    env.context.set('endpoint', new BehaviorSubject<unknown>(PAYLOAD));

    const input = {
      from: 'spans',
      select: { N: 'count()' },
      resolution: 'none',
      background: {
        '@expr/resolve': {
          select: { N: { '@expr/handlebars': "countIf(ApiRoute = '{{endpoint}}')" } },
        },
      },
    };

    const PairedQuery = (await env.registry.get('@expr/paired_query')) as ExpressionInstanceClass;
    const pairedQuery = new PairedQuery(scopeExpressionEnvironment(env.hooks));
    let caught: unknown;
    try {
      pairedQuery.next(input);
    } catch (error) {
      caught = error;
    }
    pairedQuery.dispose();

    expect(SQLTextInterpolationError.is(caught)).toBe(true);
    expect(caught).toMatchObject({ expression: '@expr/handlebars', field: 'background' });
    expect(env.statements).toEqual([]);
    env.hooks.dispose();
  });
});
