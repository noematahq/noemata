import { describe, expect, test } from 'vitest';
import { blocksDocument } from '@noemata/frames-schema/schema_documents.ts';
import { exprPairedQuerySchema } from '@noemata/frames-schema/blocks/nodes/expressions/query/paired_query_schema.ts';

const validator = blocksDocument.toValidator({ root: exprPairedQuerySchema });

function accepts(body: unknown): boolean {
  return validator.validate({ '@expr/paired_query': body }).valid;
}

const SELECT = { Latency: 'quantile(0.95)(Duration)' };

/**
 * A mistake caught here is caught by offline validation; one caught only in
 * the compiler surfaces at render. Everything expressible as a shape belongs
 * in the schema.
 */
describe('@expr/paired_query schema', () => {
  test('a minimal body is accepted', () => {
    expect(accepts({ from: 'traces', select: SELECT, resolution: 'none' })).toBe(true);
    expect(accepts({ from: 'traces', select: SELECT, resolution: 'low' })).toBe(true);
  });

  // The grain decides what a row means, so it is never implied.
  test('resolution is required, and only the three grains are valid', () => {
    expect(accepts({ from: 'traces', select: SELECT })).toBe(false);
    expect(accepts({ from: 'traces', select: SELECT, resolution: 'medium' })).toBe(false);
    expect(accepts({ from: 'traces', select: SELECT, resolution: false })).toBe(false);
  });

  // A select is a clause: a bare entry names itself, a map entry names its
  // keys, and the two mix. Selecting a view scalar shouldn't mean restating it.
  test('a select clause takes bare names, maps, and a mix of both', () => {
    const select = (value: unknown) =>
      accepts({ from: 'traces', select: value, resolution: 'none' });
    expect(select(['Cost', 'ErrorRate'])).toBe(true);
    expect(select(['Cost', { AvgDuration: 'avg(Duration)' }])).toBe(true);
    expect(select('Cost')).toBe(true);
    expect(select([])).toBe(false);
    expect(select([{}])).toBe(false);
    expect(select([1])).toBe(false);
  });

  // `<alias>__background` is the alias a same-window background rides under in
  // the generated SQL, so an authored select may not claim it — under either
  // spelling.
  test('the reserved background suffix is rejected', () => {
    expect(
      accepts({ from: 'traces', select: { Latency__background: 'count()' }, resolution: 'none' }),
    ).toBe(false);
    expect(accepts({ from: 'traces', select: ['Latency__background'], resolution: 'none' })).toBe(
      false,
    );
    expect(
      accepts({ from: 'traces', select: { LatencyBackground: 'count()' }, resolution: 'none' }),
    ).toBe(true);
  });

  // A background's key references a name the foreground declared, so it stays
  // a map even though the foreground takes a clause.
  test('a background select is a map, not a clause', () => {
    const background = (value: unknown) =>
      accepts({
        from: 'traces',
        select: SELECT,
        resolution: 'none',
        background: { select: value },
      });
    expect(background({ Latency: 'count()' })).toBe(true);
    expect(background(['Latency'])).toBe(false);
    expect(background('Latency')).toBe(false);
  });

  test('both background arms are accepted, and only those', () => {
    const base = { from: 'traces', select: SELECT, resolution: 'none' };
    expect(
      accepts({ ...base, background: { select: { Latency: 'quantile(0.5)(Duration)' } } }),
    ).toBe(true);
    expect(
      accepts({ ...base, background: { timerange: { transform: { shift: 'previous_period' } } } }),
    ).toBe(true);
    expect(accepts({ ...base, background: false })).toBe(true);
    // `where` and `split` are deliberately absent, so they must not slip through.
    expect(accepts({ ...base, background: { where: "Service = 'api'" } })).toBe(false);
    expect(accepts({ ...base, background: { split: { by: 'Version' } } })).toBe(false);
  });

  // The join pairs the two windows' rows by position, so the background
  // window must keep the foreground's length: a shift only.
  test('a timerange background accepts a shift and no other transform', () => {
    const background = (transform: unknown) =>
      accepts({
        from: 'traces',
        select: SELECT,
        resolution: 'none',
        background: { timerange: { transform } },
      });
    expect(background({ shift: { value: -7, unit: 'days' } })).toBe(true);
    expect(background({ expand: { value: 1, unit: 'hours' } })).toBe(false);
    expect(background({ window: { value: 1, unit: 'hours' } })).toBe(false);
  });

  test('a background select may not claim the reserved suffix either', () => {
    expect(
      accepts({
        from: 'traces',
        select: SELECT,
        resolution: 'none',
        background: { select: { Latency__background: 'count()' } },
      }),
    ).toBe(false);
  });

  // Two shifted windows can't compose: `previous_period` is relative to this
  // query's own window, whose width the plan can't know. The literal form is
  // rejected offline; an expression-bound background resolves too late for the
  // schema, so the compiler throws for that one.
  test('an own transform plus a literal shifted background is rejected', () => {
    const shifted = { timerange: { transform: { shift: 'previous_period' } } };
    expect(accepts({ from: 'traces', select: SELECT, resolution: 'none', ...shifted })).toBe(true);
    expect(
      accepts({
        from: 'traces',
        select: SELECT,
        resolution: 'none',
        ...shifted,
        background: { timerange: { transform: { shift: 'previous_period' } } },
      }),
    ).toBe(false);
    // Only the shifted arm conflicts — a same-window background is fine.
    expect(
      accepts({
        from: 'traces',
        select: SELECT,
        resolution: 'none',
        ...shifted,
        background: { select: { Latency: 'count()' } },
      }),
    ).toBe(true);
    // Bound to an expression, the schema can't see it; the compiler catches it.
    expect(
      accepts({
        from: 'traces',
        select: SELECT,
        resolution: 'none',
        ...shifted,
        background: { '@expr/get': 'cmp' },
      }),
    ).toBe(true);
  });

  // A raw `sql:` body has no declared names to pair, and the body is closed so
  // a typo is rejected rather than ignored.
  test('a raw body and unknown keys are rejected', () => {
    expect(accepts({ sql: 'SELECT 1', resolution: 'none' })).toBe(false);
    expect(accepts({ from: 'traces', select: SELECT, resolution: 'none', bogus: 1 })).toBe(false);
    expect(
      accepts({ from: 'traces', select: SELECT, resolution: 'none', timerange: { start: 1 } }),
    ).toBe(false);
  });
});
