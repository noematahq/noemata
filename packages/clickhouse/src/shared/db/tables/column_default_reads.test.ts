import { describe, expect, it } from 'vitest';
import {
  defaultExpressionReads,
  defaultReadCycle,
  orderedByDefaultReads,
  transitiveDefaultReads,
  type ColumnDefaultReads,
} from './column_default_reads.ts';

function columns(reads: Record<string, string[]>): ColumnDefaultReads[] {
  return Object.entries(reads).map(([name, defaultReads]) => ({ name, defaultReads }));
}

describe('defaultExpressionReads', () => {
  it('lists the unqualified names a default reads, without lambda parameters', () => {
    const reads = (sql: string) => {
      const read = defaultExpressionReads(sql);
      return 'names' in read ? [...read.names].sort() : read.unread;
    };
    expect({
      constant: reads("'eu'"),
      call: reads("concat(service, '-', region)"),
      lambda: reads('arrayMap(x -> x + offset, items)'),
      qualified: reads('events.region'),
      subquery: reads('(SELECT max(t) FROM events)'),
      two: reads('a, b'),
      unbalanced: reads('concat(a'),
    }).toEqual({
      constant: [],
      call: ['region', 'service'],
      lambda: ['items', 'offset'],
      qualified: 'scope',
      subquery: 'scope',
      two: 'syntax',
      unbalanced: 'syntax',
    });
  });
});

describe('the default reads of declared columns', () => {
  const READS = columns({
    t: [],
    label: ['service', 'zone'],
    host: [],
    zone: ['region'],
    region: [],
    service: [],
  });

  it('orders each column after the columns its default reads, and keeps the order otherwise', () => {
    const names = (list: ColumnDefaultReads[]) =>
      orderedByDefaultReads(list).map(({ name }) => name);
    expect({
      all: names(READS),
      // `service` is not among the ordered columns.
      some: names(READS.filter(({ name }) => name !== 'service' && name !== 't')),
      independent: names(columns({ b: [], a: [], c: [] })),
    }).toEqual({
      all: ['t', 'service', 'region', 'zone', 'label', 'host'],
      some: ['region', 'zone', 'label', 'host'],
      independent: ['b', 'a', 'c'],
    });
  });

  it('lists the columns a default reads through other defaults', () => {
    const cyclic = columns({ low: ['high'], high: ['low'], other: ['low'] });
    expect({
      label: [...transitiveDefaultReads(READS, 'label')].sort(),
      region: [...transitiveDefaultReads(READS, 'region')],
      undeclared: [...transitiveDefaultReads(READS, 'missing')],
      cyclic: [...transitiveDefaultReads(cyclic, 'low')].sort(),
      besideCycle: [...transitiveDefaultReads(cyclic, 'other')].sort(),
    }).toEqual({
      label: ['region', 'service', 'zone'],
      region: [],
      undeclared: [],
      cyclic: ['high', 'low'],
      besideCycle: ['high', 'low'],
    });
  });

  it('returns the first cycle of defaults in declaration order', () => {
    expect({
      none: defaultReadCycle(READS),
      own: defaultReadCycle(columns({ a: [], own: ['a', 'own'] })),
      pair: defaultReadCycle(columns({ entry: ['low'], low: ['high'], high: ['low'] })),
      three: defaultReadCycle(columns({ a: ['b'], b: ['c'], c: ['a'], own: ['own'] })),
    }).toEqual({
      none: null,
      own: ['own'],
      pair: ['low', 'high'],
      three: ['a', 'b', 'c'],
    });
  });
});
