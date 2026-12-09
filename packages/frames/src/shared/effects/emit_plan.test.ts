import { describe, expect, test } from 'vitest';
import { q } from '@noemata/sql/query_node.ts';
import { EmitConfigError } from './effect_errors.ts';
import { planEmit } from './emit_plan.ts';

describe('planEmit (metric kinds)', () => {
  test('plans a metric child: bare text projects as SQL, identifiers read by column name', () => {
    const plan = planEmit({
      metric_sum: {
        name: 'service.errors',
        unit: '1',
        value: 'bad_count * 1.0',
        start_time: 'bucket_start',
        attributes: { component: { identifier: 'component_hash' } },
      },
    });
    expect(plan.select).toEqual([
      { as: { component_hash: { identifier: 'component_hash' } } },
      { as: { __e1: 'bad_count * 1.0' } },
      { as: { __e2: 'bucket_start' } },
    ]);
    expect(plan.children).toEqual([
      {
        metric: {
          signal: 'metric_sum',
          name: 'service.errors',
          description: null,
          unit: '1',
          value: { alias: '__e1' },
          count: null,
          sum: null,
          startTime: { alias: '__e2' },
          time: null,
          whereAlias: null,
          attributes: { component: { alias: 'component_hash' } },
          resources: null,
        },
      },
    ]);
  });

  test('plans a histogram child with count and sum, defaulting the interval start', () => {
    const plan = planEmit({
      metric_histogram: { name: 'acme.latency', count: 'n', sum: 'total' },
    });
    expect(plan.children).toEqual([
      {
        metric: expect.objectContaining({
          signal: 'metric_histogram',
          value: null,
          count: { alias: '__e0' },
          sum: { alias: '__e1' },
          startTime: null,
        }),
      },
    ]);
  });

  test('requires start_time when time is authored on a delta kind — the shared base time included', () => {
    expect(() =>
      planEmit({
        metric_sum: { name: 'acme.n', value: 'n', time: { sql: 'bucket_end' } },
      }),
    ).toThrow(EmitConfigError);
    expect(() =>
      planEmit({
        multi: {
          time: { sql: 'bucket_end' },
          events: [{ metric_histogram: { name: 'acme.h', count: 'n', sum: 's' } }],
        },
      }),
    ).toThrow(/start_time is required/);
    // A gauge has no interval, so a per-row time needs nothing else.
    expect(() =>
      planEmit({ metric_gauge: { name: 'acme.g', value: 'n', time: { sql: 'at' } } }),
    ).not.toThrow();
    expect(() =>
      planEmit({
        metric_sum: { name: 'acme.n', value: 'n', time: { sql: 'e' }, start_time: 's' },
      }),
    ).not.toThrow();
  });

  test('a multi mixes kinds over one shared row set', () => {
    const plan = planEmit({
      multi: {
        where: 'value > 0',
        attributes: { svc: { identifier: 'service' } },
        events: [
          { log: { event_name: 'acme.breach' } },
          { metric_gauge: { name: 'acme.reading', value: 'value' } },
        ],
      },
    });
    expect(plan.where).toBe('value > 0');
    expect(plan.children).toHaveLength(2);
    expect(plan.children[0]).toHaveProperty('log');
    expect(plan.children[1]).toHaveProperty('metric');
  });

  test('a handlebars attribute reads the columns it names and renders in memory', () => {
    const plan = planEmit({
      log: {
        attributes: {
          'recommendation.action': { handlebars: 'Scale {{service}} to {{replicas}}' },
        },
      },
    });
    expect(plan.children[0]).toMatchObject({
      log: {
        attributes: {
          'recommendation.action': {
            handlebars: 'Scale {{service}} to {{replicas}}',
            columns: {
              service: 'service',
              replicas: 'replicas',
            },
          },
        },
      },
    });
  });

  test('a composed expression value projects its node under an alias', () => {
    const node = q.uncached.isoTimestamp(q.uncached.ident('exhausts_at'));
    const plan = planEmit({
      log: { event_name: 'acme.breach', attributes: { 'alert.exhausts_at': { expression: node } } },
    });
    expect(plan.select).toEqual([{ as: { __e0: node } }]);
    expect(plan.children[0]).toMatchObject({
      log: { attributes: { 'alert.exhausts_at': { alias: '__e0' } } },
    });
  });
});
