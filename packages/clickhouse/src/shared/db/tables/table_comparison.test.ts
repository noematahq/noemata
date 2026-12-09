import { describe, expect, it } from 'vitest';
import type { TableDeclaration } from '@noemata/db/resources/table_declaration.ts';
import type { DeclaredColumnForm, DeclaredTableForms } from './declared_table_forms.ts';
import type { CatalogColumn, CatalogTable } from './table_catalog.ts';
import { compareDeclaredTable, type TableComparisonInput } from './table_comparison.ts';
import { tableOwnerComment } from './table_owner.ts';

const TABLE = 'default.events';

function declaration(managed: boolean, fields: Partial<TableDeclaration> = {}): TableDeclaration {
  return {
    managed,
    columns: {
      t: { type: 'DateTime' },
      service: { type: 'LowCardinality(String)', default: "''", comment: 'The emitting service' },
    },
    engine: { merge_tree: {} },
    order_by: ['service', 't'],
    partition_by: 'toDate(t)',
    retention: { column: 't', keep: '7d' },
    ...fields,
  };
}

const FORMS: DeclaredTableForms = {
  columns: [
    { name: 't', type: 'DateTime', default: null, comment: null, codec: null, defaultReads: [] },
    {
      name: 'service',
      type: 'LowCardinality(String)',
      default: "''",
      comment: 'The emitting service',
      codec: null,
      defaultReads: [],
    },
  ],
  sortingKey: ['service', 't'],
  partitionKey: 'toDate(t)',
  indexes: [],
};

function column(name: string, type: string, fields: Partial<CatalogColumn> = {}): CatalogColumn {
  return { name, type, defaultKind: '', defaultExpression: '', comment: '', codec: '', ...fields };
}

const COLUMNS: readonly CatalogColumn[] = [
  column('t', 'DateTime'),
  column('service', 'LowCardinality(String)', {
    defaultKind: 'DEFAULT',
    defaultExpression: "''",
    comment: 'The emitting service',
  }),
];

/** The table that the declaration creates, owned by `owner`. */
function catalog(owner: string | null, fields: Partial<CatalogTable> = {}): CatalogTable {
  return {
    engine: 'MergeTree',
    engineFull:
      'MergeTree PARTITION BY toDate(t) ORDER BY (service, t) TTL toDateTime(t) + toIntervalDay(7) SETTINGS index_granularity = 8192',
    sortingKey: 'service, t',
    partitionKey: 'toDate(t)',
    comment: owner === null ? '' : tableOwnerComment(owner),
    columns: COLUMNS,
    indexes: [],
    ...fields,
  };
}

function compare(input: Partial<TableComparisonInput> & Pick<TableComparisonInput, 'declaration'>) {
  const comparison = compareDeclaredTable({
    table: TABLE,
    forms: FORMS,
    catalog: catalog('prod'),
    deployment: 'prod',
    replicated: false,
    pendingColumns: new Map(),
    siblingColumns: new Set(),
    ...input,
  });
  return {
    refusals: comparison.refusals,
    notices: comparison.notices,
    statements: comparison.statements.map(({ sql }) => sql),
    creates: comparison.creates,
    adoption: comparison.adoption,
  };
}

const UNCHANGED = { refusals: [], notices: [], statements: [], creates: false, adoption: null };

describe('compareDeclaredTable', () => {
  it.each([true, false])('plans nothing for a table that matches (managed: %s)', (managed) => {
    expect(compare({ declaration: declaration(managed) })).toEqual(UNCHANGED);
  });

  it('reports a missing table for an unmanaged declaration and creates it for a managed one', () => {
    expect({
      unmanaged: compare({ declaration: declaration(false), catalog: null }),
      managed: compare({
        declaration: declaration(true, {
          columns: {
            t: { type: 'DateTime', codec: 'Delta, ZSTD' },
            service: { type: 'LowCardinality(String)', default: "''", comment: "The 'service'" },
          },
          indexes: { idx_service: { expression: 'service', type: 'bloom_filter', granularity: 4 } },
          settings: { index_granularity: 4096, min_bytes_for_wide_part: '10M' },
        }),
        forms: {
          ...FORMS,
          columns: [
            {
              name: 't',
              type: 'DateTime',
              default: null,
              comment: null,
              codec: 'Delta(4), ZSTD(1)',
              defaultReads: [],
            },
            { ...FORMS.columns[1]!, comment: "The 'service'" },
          ],
          indexes: [
            { name: 'idx_service', expression: 'service', type: 'bloom_filter', granularity: 4 },
          ],
        },
        catalog: null,
      }),
      replicated: compare({
        declaration: declaration(true, {
          engine: { replacing_merge_tree: { version: 'v', is_deleted: 'deleted' } },
          order_by: ['t'],
          partition_by: undefined,
          retention: undefined,
        }),
        forms: { ...FORMS, sortingKey: ['t'], partitionKey: null },
        catalog: null,
        replicated: true,
      }),
    }).toEqual({
      unmanaged: {
        refusals: [],
        notices: [
          'the table does not exist, or the account holds no grant on it. Queries that read it fail until it exists.',
        ],
        statements: [],
        creates: false,
        adoption: null,
      },
      managed: {
        refusals: [],
        notices: [],
        statements: [
          [
            'CREATE TABLE default.events',
            '(',
            '    `t` DateTime CODEC(Delta(4), ZSTD(1)),',
            "    `service` LowCardinality(String) DEFAULT '' COMMENT 'The \\'service\\'',",
            '    INDEX idx_service service TYPE bloom_filter GRANULARITY 4',
            ')',
            'ENGINE = MergeTree',
            'PARTITION BY toDate(t)',
            'ORDER BY (service, t)',
            'TTL toDateTime(t) + toIntervalDay(7)',
            "SETTINGS index_granularity = 4096, min_bytes_for_wide_part = '10M'",
            "COMMENT 'Managed by the Noemata deployment prod'",
          ].join('\n'),
        ],
        creates: true,
        adoption: null,
      },
      replicated: {
        refusals: [],
        notices: [],
        statements: [
          [
            'CREATE TABLE default.events',
            '(',
            '    `t` DateTime,',
            "    `service` LowCardinality(String) DEFAULT '' COMMENT 'The emitting service'",
            ')',
            'ENGINE = ReplicatedReplacingMergeTree(`v`, `deleted`)',
            'ORDER BY t',
            "COMMENT 'Managed by the Noemata deployment prod'",
          ].join('\n'),
        ],
        creates: true,
        adoption: null,
      },
    });
  });

  it('refuses a managed declaration of a table that another deployment owns, and adopts a table without an owner', () => {
    const drifted = { columns: [COLUMNS[0]!] };
    expect({
      other: compare({ declaration: declaration(true), catalog: catalog('staging', drifted) }),
      unowned: compare({ declaration: declaration(true), catalog: catalog(null, drifted) }),
    }).toEqual({
      other: {
        refusals: [
          {
            reason:
              'the deployment "staging" owns the table. Set `managed` to `false` to read the table without changing it. The deployment "prod" can adopt the table after "staging" releases it.',
            ownership: { owner: 'staging' },
          },
        ],
        notices: [],
        statements: [],
        creates: false,
        adoption: null,
      },
      unowned: {
        refusals: [],
        notices: [],
        statements: [
          "ALTER TABLE default.events MODIFY COMMENT 'Managed by the Noemata deployment prod'",
          "ALTER TABLE default.events ADD COLUMN `service` LowCardinality(String) DEFAULT '' COMMENT 'The emitting service'",
        ],
        creates: false,
        adoption: { replacedComment: null },
      },
    });
  });

  it.each(['staging', null])(
    'compares an unmanaged declaration with a table owned by %s',
    (owner) => {
      expect(compare({ declaration: declaration(false), catalog: catalog(owner) })).toEqual(
        UNCHANGED,
      );
    },
  );

  it('adds a missing declared column to a managed table, and compares an unmanaged declaration with the pending columns', () => {
    const missing = catalog('prod', { columns: [COLUMNS[0]!] });
    expect({
      managed: compare({ declaration: declaration(true), catalog: missing }),
      unmanaged: compare({ declaration: declaration(false), catalog: missing }),
      pending: compare({
        declaration: declaration(false),
        catalog: missing,
        pendingColumns: new Map([['service', 'LowCardinality(String)']]),
      }),
      retyped: compare({
        declaration: declaration(false),
        catalog: missing,
        pendingColumns: new Map([['service', 'String']]),
      }),
      created: compare({
        declaration: declaration(false),
        catalog: null,
        pendingColumns: new Map([['t', 'DateTime64(9)']]),
      }),
    }).toEqual({
      managed: {
        ...UNCHANGED,
        statements: [
          "ALTER TABLE default.events ADD COLUMN `service` LowCardinality(String) DEFAULT '' COMMENT 'The emitting service'",
        ],
      },
      unmanaged: {
        ...UNCHANGED,
        refusals: [{ reason: 'the table has no column "service".', ownership: null }],
      },
      pending: UNCHANGED,
      retyped: {
        ...UNCHANGED,
        refusals: [
          {
            reason:
              'column "service" has the type `String`, and the entry declares `LowCardinality(String)`. Publication does not change a column type.',
            ownership: null,
          },
        ],
      },
      // The managed entry of the table creates it with the pending columns.
      created: {
        ...UNCHANGED,
        refusals: [
          {
            reason:
              'column "t" has the type `DateTime64(9)`, and the entry declares `DateTime`. Publication does not change a column type.',
            ownership: null,
          },
          { reason: 'the table has no column "service".', ownership: null },
        ],
      },
    });
  });

  it('adds a column after the added columns that its default reads', () => {
    const added = (
      name: string,
      value: string | null,
      defaultReads: string[],
    ): DeclaredColumnForm => ({
      name,
      type: 'String',
      default: value,
      comment: null,
      codec: null,
      defaultReads,
    });
    const comparison = compare({
      declaration: declaration(true),
      forms: {
        ...FORMS,
        columns: [
          ...FORMS.columns,
          // `label` reads `region` through `zone`, and `service` is in the table.
          added('label', "concat(service, '-', zone)", ['service', 'zone']),
          added('host', null, []),
          added('zone', "concat(region, '-a')", ['region']),
          added('region', "'eu'", []),
        ],
      },
    });
    expect(comparison.statements.map((sql) => /ADD COLUMN `(\w+)`/.exec(sql)?.[1])).toEqual([
      'region',
      'zone',
      'label',
      'host',
    ]);
  });

  it.each([true, false])(
    'refuses a declared column that has another type (managed: %s)',
    (managed) => {
      expect(
        compare({
          declaration: declaration(managed),
          catalog: catalog('prod', { columns: [column('t', 'DateTime64(9)'), COLUMNS[1]!] }),
        }),
      ).toEqual({
        ...UNCHANGED,
        refusals: [
          {
            reason:
              'column "t" has the type `DateTime64(9)`, and the entry declares `DateTime`. Publication does not change a column type.',
            ownership: null,
          },
        ],
      });
    },
  );

  it.each([true, false])(
    'reports the catalog columns that no entry declares, except derived ones (managed: %s)',
    (managed) => {
      expect(
        compare({
          declaration: declaration(managed),
          catalog: catalog('prod', {
            columns: [
              ...COLUMNS,
              column('host', 'String'),
              column('region', 'String'),
              column('__nm_stored', 'String', {
                defaultKind: 'MATERIALIZED',
                defaultExpression: 'lower(service)',
              }),
            ],
          }),
        }),
      ).toEqual({
        ...UNCHANGED,
        notices: ['the table has 2 columns that no entry declares: "host", "region".'],
      });
    },
  );

  it('leaves out a catalog column that another entry of the table declares', () => {
    expect(
      compare({
        declaration: declaration(false),
        catalog: catalog('prod', {
          columns: [...COLUMNS, column('host', 'String'), column('region', 'String')],
        }),
        siblingColumns: new Set(['host']),
      }),
    ).toEqual({
      ...UNCHANGED,
      notices: ['the table has a column that no entry declares: "region".'],
    });
  });

  it('changes the retention, a default, and a comment of a managed table and reports them for an unmanaged one', () => {
    const drifted = catalog('prod', {
      engineFull:
        'MergeTree PARTITION BY toDate(t) ORDER BY (service, t) TTL toDateTime(t) + toIntervalHour(72) SETTINGS index_granularity = 8192',
      columns: [
        column('t', 'DateTime', { defaultKind: 'DEFAULT', defaultExpression: 'now()' }),
        column('service', 'LowCardinality(String)', {
          defaultKind: 'DEFAULT',
          defaultExpression: "'unknown'",
          comment: 'Service',
        }),
      ],
    });
    expect({
      managed: compare({ declaration: declaration(true), catalog: drifted }),
      unmanaged: compare({ declaration: declaration(false), catalog: drifted }),
    }).toEqual({
      managed: {
        ...UNCHANGED,
        // The entry declares no default for `t`, so the catalog default of `t` stays.
        statements: [
          "ALTER TABLE default.events MODIFY COLUMN `service` DEFAULT ''",
          "ALTER TABLE default.events COMMENT COLUMN `service` 'The emitting service'",
          'ALTER TABLE default.events MODIFY TTL toDateTime(t) + toIntervalDay(7)',
        ],
      },
      unmanaged: {
        ...UNCHANGED,
        notices: [
          "column \"service\" has the default `'unknown'`, and the entry declares `''`.",
          'column "service" has the comment "Service", and the entry declares "The emitting service".',
          "the table's retention is `toDateTime(t) + toIntervalHour(72)`, and the entry declares `toDateTime(t) + toIntervalDay(7)`.",
        ],
      },
    });
  });

  it('sets a default after the defaults of the columns it reads, directly or through a default the table keeps', () => {
    const numbers = (columns: Record<string, string | null>, reads: Record<string, string[]>) => ({
      declaration: declaration(true, {
        columns: Object.fromEntries(
          Object.entries(columns).map(([name, value]) => [
            name,
            { type: 'UInt32', ...(value === null ? {} : { default: value }) },
          ]),
        ),
        order_by: ['k'],
        partition_by: undefined,
        retention: undefined,
      }),
      forms: {
        columns: Object.entries(columns).map(([name, value]) => ({
          name,
          type: 'UInt32',
          default: value,
          comment: null,
          codec: null,
          defaultReads: reads[name] ?? [],
        })),
        sortingKey: ['k'],
        partitionKey: null,
        indexes: [],
      },
    });
    const table = (columns: Record<string, Partial<CatalogColumn>>) =>
      catalog('prod', {
        engineFull: 'MergeTree ORDER BY k SETTINGS index_granularity = 8192',
        sortingKey: 'k',
        partitionKey: '',
        columns: Object.entries(columns).map(([name, fields]) => column(name, 'UInt32', fields)),
      });
    const withDefault = (defaultExpression: string, defaultKind = 'DEFAULT') => ({
      defaultKind,
      defaultExpression,
    });
    expect({
      // Setting `b` first leaves `a` reading `b` and `b` reading `a`.
      swapped: compare({
        ...numbers({ k: null, b: 'a + 1', a: '0' }, { b: ['a'] }),
        catalog: table({ k: {}, b: withDefault('0'), a: withDefault('b + 1') }),
      }),
      // `b` reads `c` through `a`, whose default the entry does not declare.
      throughKeptDefault: compare({
        ...numbers({ k: null, b: 'a + 1', a: null, c: '0' }, { b: ['a'] }),
        catalog: table({
          k: {},
          b: withDefault('0'),
          a: withDefault('c + 1'),
          c: withDefault('b'),
        }),
      }),
      // `b` reads `c` through `a` and `total`, a column the entry does not declare.
      throughUndeclaredColumn: compare({
        ...numbers({ k: null, b: 'a + 1', a: null, c: '0' }, { b: ['a'] }),
        catalog: table({
          k: {},
          b: withDefault('0'),
          a: withDefault('total'),
          c: withDefault('b'),
          total: withDefault('c + 1', 'MATERIALIZED'),
        }),
      }),
      independent: compare({
        ...numbers({ k: null, b: '1', a: '2' }, {}),
        catalog: table({ k: {}, a: withDefault('0'), b: withDefault('0') }),
      }),
      cycleWithKeptDefault: compare({
        ...numbers({ k: null, b: 'a + 1', a: null }, { b: ['a'] }),
        catalog: table({ k: {}, b: withDefault('0'), a: withDefault('b + 1') }),
      }),
    }).toEqual({
      swapped: {
        ...UNCHANGED,
        statements: [
          'ALTER TABLE default.events MODIFY COLUMN `a` DEFAULT 0',
          'ALTER TABLE default.events MODIFY COLUMN `b` DEFAULT a + 1',
        ],
      },
      throughKeptDefault: {
        ...UNCHANGED,
        statements: [
          'ALTER TABLE default.events MODIFY COLUMN `c` DEFAULT 0',
          'ALTER TABLE default.events MODIFY COLUMN `b` DEFAULT a + 1',
        ],
      },
      throughUndeclaredColumn: {
        ...UNCHANGED,
        statements: [
          'ALTER TABLE default.events MODIFY COLUMN `c` DEFAULT 0',
          'ALTER TABLE default.events MODIFY COLUMN `b` DEFAULT a + 1',
        ],
      },
      independent: {
        ...UNCHANGED,
        statements: [
          'ALTER TABLE default.events MODIFY COLUMN `b` DEFAULT 1',
          'ALTER TABLE default.events MODIFY COLUMN `a` DEFAULT 2',
        ],
      },
      cycleWithKeptDefault: {
        ...UNCHANGED,
        refusals: [
          {
            reason:
              'the declared defaults form a cycle with the defaults the table has: "b" reads "a" and "a" reads "b". ClickHouse does not set such a default.',
            ownership: null,
          },
        ],
      },
    });
  });

  it('treats equal intervals in other units as the same retention', () => {
    const hours = catalog('prod', {
      engineFull:
        'MergeTree PARTITION BY toDate(t) ORDER BY (service, t) TTL toDateTime(t) + toIntervalHour(168) SETTINGS index_granularity = 8192, ttl_only_drop_parts = 1',
    });
    const bare = catalog('prod', {
      engineFull:
        'MergeTree PARTITION BY toDate(t) ORDER BY (service, t) TTL t + toIntervalWeek(1) SETTINGS index_granularity = 8192',
    });
    expect([
      compare({ declaration: declaration(true), catalog: hours }),
      compare({ declaration: declaration(false), catalog: hours }),
      compare({ declaration: declaration(true), catalog: bare }),
    ]).toEqual([UNCHANGED, UNCHANGED, UNCHANGED]);
  });

  /** A `TTL` clause that a `retention` field cannot declare. */
  const CONDITIONAL_TTL =
    "MergeTree PARTITION BY toDate(t) ORDER BY (service, t) TTL toDateTime(t) + toIntervalDay(if(service = 'audit', 30, 7)) SETTINGS index_granularity = 8192";

  it.each([true, false])(
    'does not compare a default, comment, retention, or partition key that the entry omits (managed: %s)',
    (managed) => {
      expect(
        compare({
          declaration: declaration(managed, {
            columns: { t: { type: 'DateTime' }, service: { type: 'LowCardinality(String)' } },
            retention: undefined,
            partition_by: undefined,
          }),
          forms: {
            ...FORMS,
            columns: FORMS.columns.map((form) => ({ ...form, default: null, comment: null })),
            partitionKey: null,
          },
          catalog: catalog('prod', { engineFull: CONDITIONAL_TTL }),
        }),
      ).toEqual(UNCHANGED);
    },
  );

  it('replaces a retention clause that differs from the declared retention', () => {
    const conditional = catalog('prod', { engineFull: CONDITIONAL_TTL });
    expect({
      managed: compare({ declaration: declaration(true), catalog: conditional }),
      unmanaged: compare({ declaration: declaration(false), catalog: conditional }),
    }).toEqual({
      managed: {
        ...UNCHANGED,
        statements: ['ALTER TABLE default.events MODIFY TTL toDateTime(t) + toIntervalDay(7)'],
      },
      unmanaged: {
        ...UNCHANGED,
        notices: [
          "the table's retention is `toDateTime(t) + toIntervalDay(if(service = 'audit', 30, 7))`, and the entry declares `toDateTime(t) + toIntervalDay(7)`.",
        ],
      },
    });
  });

  it.each([true, false])(
    'reports another engine, sort key, or partition key and leaves the table unchanged (managed: %s)',
    (managed) => {
      expect(
        compare({
          declaration: declaration(managed),
          catalog: catalog('prod', {
            engine: 'ReplicatedReplacingMergeTree',
            engineFull:
              "ReplicatedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}', version) PARTITION BY toYYYYMM(t) ORDER BY (t, service) TTL toDateTime(t) + toIntervalDay(7) SETTINGS index_granularity = 8192",
            sortingKey: 't, service',
            partitionKey: 'toYYYYMM(t)',
          }),
        }),
      ).toEqual({
        ...UNCHANGED,
        notices: [
          "the table's engine is `ReplicatedReplacingMergeTree(version)`, and the entry declares `MergeTree`. Publication does not change it.",
          "the table's sort key is `t, service`, and the entry declares `service, t`. Publication does not change it.",
          "the table's partition key is `toYYYYMM(t)`, and the entry declares `toDate(t)`. Publication does not change it.",
        ],
      });
    },
  );

  it.each(['ReplicatedMergeTree', 'SharedMergeTree'])(
    'matches a declared merge_tree engine with %s',
    (engine) => {
      const replicated = catalog('prod', {
        engine,
        engineFull: `${engine}('/clickhouse/tables/{uuid}/{shard}', '{replica}') PARTITION BY toDate(t) ORDER BY (service, t) TTL toDateTime(t) + toIntervalDay(7) SETTINGS index_granularity = 8192`,
      });
      expect(compare({ declaration: declaration(true), catalog: replicated })).toEqual(UNCHANGED);
    },
  );

  it('compares a sort key and a partition key in parentheses with the unwrapped declaration', () => {
    expect(
      compare({
        declaration: declaration(true, { order_by: ['t'], partition_by: '(toDate(t))' }),
        forms: { ...FORMS, sortingKey: ['t'], partitionKey: '(toDate(t))' },
        catalog: catalog('prod', { sortingKey: '(t)', partitionKey: 'toDate(t)' }),
      }),
    ).toEqual(UNCHANGED);
  });

  it('adds a missing index to a managed table and reports codec, index, and setting differences', () => {
    const fields: Partial<TableDeclaration> = {
      columns: {
        t: { type: 'DateTime', codec: 'Delta, ZSTD' },
        service: { type: 'LowCardinality(String)', default: "''", comment: 'The emitting service' },
      },
      indexes: {
        idx_service: { expression: 'service', type: 'bloom_filter(0.01)' },
        idx_t: { expression: 't', type: 'minmax', granularity: 2 },
      },
      settings: { index_granularity: 4096, ttl_only_drop_parts: 1 },
    };
    const forms: DeclaredTableForms = {
      ...FORMS,
      columns: [{ ...FORMS.columns[0]!, codec: 'Delta(4), ZSTD(1)' }, FORMS.columns[1]!],
      indexes: [
        {
          name: 'idx_service',
          expression: 'service',
          type: 'bloom_filter(0.01)',
          granularity: null,
        },
        { name: 'idx_t', expression: 't', type: 'minmax', granularity: 2 },
      ],
    };
    const existing = catalog('prod', {
      columns: [column('t', 'DateTime', { codec: 'ZSTD(1)' }), COLUMNS[1]!],
      indexes: [{ name: 'idx_t', expression: 't', type: 'minmax', granularity: 1 }],
    });
    const notices = [
      'column "t" has the codec `ZSTD(1)`, and the entry declares `Delta(4), ZSTD(1)`. Publication does not change it.',
      'the table\'s index "idx_t" is `t TYPE minmax GRANULARITY 1`, and the entry declares `t TYPE minmax GRANULARITY 2`. Publication does not change it.',
      'the table sets `index_granularity` to `8192`, and the entry declares `4096`. Publication applies settings when it creates a table.',
      'the table does not set `ttl_only_drop_parts`, and the entry declares `1`. Publication applies settings when it creates a table.',
    ];
    expect({
      managed: compare({
        declaration: declaration(true, fields),
        forms,
        catalog: existing,
      }),
      unmanaged: compare({
        declaration: declaration(false, fields),
        forms,
        catalog: existing,
      }),
    }).toEqual({
      managed: {
        ...UNCHANGED,
        notices,
        statements: [
          'ALTER TABLE default.events ADD INDEX idx_service service TYPE bloom_filter(0.01)',
        ],
      },
      unmanaged: {
        ...UNCHANGED,
        notices: [notices[0], 'the table has no index "idx_service".', ...notices.slice(1)],
      },
    });
  });

  it('refuses a managed declaration without an engine or a sort key', () => {
    expect(
      compare({
        declaration: declaration(true, { engine: undefined }),
        catalog: null,
      }),
    ).toEqual({
      ...UNCHANGED,
      refusals: [{ reason: 'a managed table requires `engine` and `order_by`.', ownership: null }],
    });
  });
});
