import { describe, expect, it, vi } from 'vitest';
import { someError } from '@noemata/std/error.ts';
import { EmptyExpression } from '../../blocks/nodes/testing/empty_expression.ts';
import type { ExpressionInstanceClass } from '../../blocks/runtime/expressions/expression_instance.ts';
import { CompletedWithoutValueError } from '../../blocks/runtime/expressions/expression_source_errors.ts';
import { Registry } from '../../blocks/runtime/registry.ts';
import { ExprFromSettingsUnavailableError } from '../../blocks/nodes/expressions/from_settings/from_settings_errors.ts';
import { evaluateResourceValue } from './evaluate_resource_value.ts';
import { UnsupportedResourceExpressionError } from './resource_expression_errors.ts';

const DOCUMENT = { path: '@frames/metrics/a.resources.json', definition: {} };
const NO_TEMPLATES = { params: {}, document: DOCUMENT, templates: [], settings: null };

describe('evaluateResourceValue', () => {
  it('evaluates resource expressions with template parameters as context', async () => {
    expect(
      await evaluateResourceValue(
        {
          rollup: {
            table: 'spans',
            grain: {
              '@expr/case': {
                lookup: { from: { '@expr/get': 'tier' }, cases: { hourly: '1h' }, default: '1m' },
              },
            },
            dimensions: { '@expr/concat': [{ '@expr/get_context': 'dimensions' }, ['SpanKind']] },
            measures: ['Count'],
            retention: { '@expr/handlebars': '{{days}}d' },
          },
        },
        {
          params: { tier: 'hourly', dimensions: ['ServiceName'], days: 90 },
          document: DOCUMENT,
          templates: [],
          settings: null,
        },
      ),
    ).toEqual({
      rollup: {
        table: 'spans',
        grain: '1h',
        dimensions: ['ServiceName', 'SpanKind'],
        measures: ['Count'],
        retention: '90d',
      },
    });
  });

  it('evaluates a query node in a case branch', async () => {
    const query = {
      from: {
        '@expr/case': {
          lookup: {
            from: { '@expr/get': 'cluster' },
            cases: { none: { '@expr/get_context': 'source' } },
            default: {
              '@expr/struct/query': {
                table_function: {
                  name: 'clusterAllReplicas',
                  arguments: ['_cluster_name', { '@expr/get_context': 'source' }],
                },
              },
            },
          },
        },
      },
    };
    expect(
      await evaluateResourceValue(query, {
        ...NO_TEMPLATES,
        params: { cluster: 'default', source: 'system.query_log' },
      }),
    ).toEqual({
      from: {
        table_function: {
          name: 'clusterAllReplicas',
          arguments: ['_cluster_name', 'system.query_log'],
        },
      },
    });
  });

  it('resolves expression templates declared in the resources file', async () => {
    const document = {
      path: DOCUMENT.path,
      definition: {
        templates: {
          expressions: { grain: { reference: { '@expr/handlebars': '{{minutes}}m' } } },
        },
      },
    };
    expect(
      await evaluateResourceValue(
        { grain: { '@expr/use': `${DOCUMENT.path}#/expr/grain` } },
        { params: { minutes: 5 }, document, templates: [], settings: null },
      ),
    ).toEqual({ grain: '5m' });
  });

  it('rejects an expression that completes without a value', async ({ onTestFinished }) => {
    const emptyType = '@expr/test_empty';
    const registry = Registry.prototype as Registry<ExpressionInstanceClass>;
    const get = registry.get;
    const spy = vi.spyOn(registry, 'get').mockImplementation(function (
      this: Registry<ExpressionInstanceClass>,
      type: string,
    ) {
      return type === emptyType ? EmptyExpression : get.call(this, type);
    });
    onTestFinished(() => spy.mockRestore());

    const error: unknown = await evaluateResourceValue(
      { grain: { [emptyType]: null } },
      NO_TEMPLATES,
    ).catch((caught: unknown) => caught);
    expect(someError(error, CompletedWithoutValueError.is)).toBe(true);
  });

  it('rejects expressions that read state', async () => {
    await expect(
      evaluateResourceValue({ grain: { '@expr/state': '1m' } }, NO_TEMPLATES),
    ).rejects.toThrow(UnsupportedResourceExpressionError);
  });

  it('selects a value by a setting, and fails without a settings file', async () => {
    const value = {
      grain: {
        '@expr/case': {
          lookup: {
            from: {
              '@expr/get': {
                from: { '@expr/from_settings': { filter: { keys: ['db.clickhouse.cluster'] } } },
                path: 'value',
              },
            },
            cases: { replicas: '1h' },
            null: '1m',
          },
        },
      },
    };
    const settings = (cluster: string | null) => ({
      ...NO_TEMPLATES,
      settings: {
        db: { clickhouse: { cluster } },
        collect: { schema: { owner: 'noemata' as const } },
        integrations: {},
      },
    });
    const missing: unknown = await evaluateResourceValue(value, NO_TEMPLATES).catch(
      (caught: unknown) => caught,
    );
    expect({
      replicas: await evaluateResourceValue(value, settings('replicas')),
      local: await evaluateResourceValue(value, settings(null)),
      missing: someError(missing, ExprFromSettingsUnavailableError.is),
    }).toEqual({ replicas: { grain: '1h' }, local: { grain: '1m' }, missing: true });
  });
});
