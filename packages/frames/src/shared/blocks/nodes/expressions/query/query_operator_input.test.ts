import { describe, expect, it } from 'vitest';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import type { ContextQueryOptions } from '@noemata/frames-schema/blocks/nodes/expressions/query/query_schema.ts';
import { QueryOperatorTextError } from './query_errors.ts';
import { normalizeQueryOperatorInput } from './query_operator_input.ts';

const QUERY_TAGS = [
  '@expr/query',
  '@expr/range_query',
  '@expr/timeseries_query',
  '@expr/unbound_query',
] as const;

const from: Expression = { '@expr/literal': 1 };

describe('normalizeQueryOperatorInput', () => {
  it('returns a standalone body unchanged', () => {
    expect(normalizeQueryOperatorInput<ContextQueryOptions>('@expr/query', 'SELECT 1')).toBe(
      'SELECT 1',
    );
    const structured = { from: 'spans', select: { as: { n: 'count()' } } };
    expect(normalizeQueryOperatorInput<ContextQueryOptions>('@expr/query', structured)).toBe(
      structured,
    );
  });

  it.each(QUERY_TAGS)('binds the injected value as %s’s driving relation', (tag) => {
    expect(
      normalizeQueryOperatorInput<ContextQueryOptions>(tag, [
        from,
        { select: { as: { n: 'count()' } }, where: 'Duration > 0' },
      ]),
    ).toEqual({ select: { as: { n: 'count()' } }, where: 'Duration > 0', from });
  });

  it('keeps the tag options alongside the injected relation', () => {
    expect(
      normalizeQueryOperatorInput<ContextQueryOptions>('@expr/query', [
        from,
        { select: { as: { n: 'count()' } }, resolution: 'high' },
      ]),
    ).toEqual({ select: { as: { n: 'count()' } }, resolution: 'high', from });
  });

  it('carries an order_by/limit step through as a SELECT * over the injected relation', () => {
    expect(
      normalizeQueryOperatorInput<ContextQueryOptions>('@expr/unbound_query', [
        from,
        { order_by: { by: { Timestamp: 'DESC' } }, limit: 10 },
      ]),
    ).toEqual({ order_by: { by: { Timestamp: 'DESC' } }, limit: 10, from });
  });

  it.each(QUERY_TAGS)('rejects SQL text in %s’s operator position', (tag) => {
    expect(() =>
      normalizeQueryOperatorInput<ContextQueryOptions>(tag, [from, 'SELECT 1' as never]),
    ).toThrow(QueryOperatorTextError);
  });

  it('rejects a { sql } body, which has no slot for the incoming value either', () => {
    expect(() =>
      normalizeQueryOperatorInput<ContextQueryOptions>('@expr/query', [
        from,
        { sql: 'SELECT 1' } as never,
      ]),
    ).toThrow(QueryOperatorTextError);
  });

  it('names the tag in the error so the message points at the step that failed', () => {
    expect(() =>
      normalizeQueryOperatorInput<ContextQueryOptions>('@expr/range_query', [
        from,
        'SELECT 1' as never,
      ]),
    ).toThrow('`@expr/range_query` as a pipeline operator requires the structured query form');
  });
});
