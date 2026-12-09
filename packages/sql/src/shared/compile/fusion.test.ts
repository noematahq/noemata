import { describe, expect, test } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { q, type QueryNode } from '../query_node.ts';
import { countingBuilds } from '../testing/counting_builds.ts';
import { expandInvocations } from '../testing/expand_invocations.ts';
import { absoluteTemplate, slotSelectTemplate } from '../testing/slot_templates.ts';
import type { Assembly, TableProjection } from './assembly.ts';
import { tableIdentifiers } from './assembly.ts';
import { fuse } from './fusion.ts';
import { NO_REFERENCES } from './reachability.ts';
import { structuralDialect } from './test_dialect.ts';
import { projectedItem, withEntry } from './view_spec.ts';

const series = q.uncached.call('hash', [q.uncached.ident('Host')]);

const projection: TableProjection = {
  name: 'metrics',
  ...tableIdentifiers(q.cached, 'metrics', 'raw_metrics'),
  table: 'raw_metrics',
  where: q.uncached.binary(q.uncached.ident('Time'), { greater_than: {} }, q.uncached.number(0)),
  scalars: [
    {
      name: 'Series',
      body: series,
      references: new Set(['Host']),
      window: false,
      item: projectedItem(q.cached, 'Series', series),
      internal: false,
    },
  ],
  columns: ['Host', 'Time', 'Value'],
};

const start = q.uncached.number(0);

function assembly(body: QueryNode): Assembly {
  return {
    body,
    tables: [projection],
    cses: [
      {
        name: 'Start',
        body: start,
        references: NO_REFERENCES,
        entry: withEntry(q.cached, 'Start', start),
      },
    ],
    keep: new Set(['metrics', 'Series', 'Start']),
    dynamic: false,
    hidden: new Set(),
    inline: false,
    build: testInterning.cached,
  };
}

/** `SELECT * FROM metrics WHERE where ORDER BY abs(value), sorts…`. */
const starTemplate = q.template(
  'statement',
  { sorts: { list: 'sort' }, where: { optional: 'expression' }, value: 'expression' },
  ({ sorts, where, value }, tq) =>
    tq.select({
      items: [tq.selectStar()],
      from: tq.ident('metrics'),
      where,
      order_by: [tq.sort(absoluteTemplate.nest({ value })), sorts],
    }),
);

describe('fuse', () => {
  test('fuses a query read through its arguments as it fuses the bound tree', () => {
    const ident = (name: string) => q.uncached.ident(name);
    const invocations = [
      slotSelectTemplate.bind({
        columns: [q.uncached.selectItem(ident('Series'))],
        where: undefined,
        value: ident('Value'),
        source: ident('metrics'),
      }),
      slotSelectTemplate.bind({
        columns: [],
        where: q.uncached.binary(ident('Host'), { equal: {} }, ident('Start')),
        value: ident('Value'),
        source: ident('metrics'),
      }),
      starTemplate.bind({
        sorts: [q.uncached.sort(ident('Time'))],
        where: q.uncached.binary(ident('Host'), { equal: {} }, q.uncached.string('a')),
        value: ident('Value'),
      }),
      starTemplate.bind({ sorts: [], where: undefined, value: ident('Value') }),
    ];
    const serialize = (fused: Assembly) => ({
      body: fused.body.structuralKey,
      cses: fused.cses.map((entry) => [entry.name, entry.body.structuralKey]),
      tables: fused.tables.map((table) => table.name),
      keep: [...fused.keep].sort(),
      inline: fused.inline,
    });
    const plain = invocations.map((invocation) =>
      serialize(fuse(assembly(expandInvocations(invocation)), structuralDialect)),
    );
    const { result, builds } = countingBuilds(() =>
      invocations.map((invocation) => serialize(fuse(assembly(invocation), structuralDialect))),
    );
    expect({ result, builds }).toEqual({ result: plain, builds: 0 });
    expect(plain.map(({ tables, inline }) => ({ tables, inline }))).toEqual([
      { tables: [], inline: true },
      { tables: [], inline: true },
      { tables: [], inline: true },
      { tables: [], inline: true },
    ]);
  });
});
