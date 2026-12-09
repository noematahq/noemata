import { describe, expect, it, vi } from 'vitest';
import type { RetiringObject } from '@noemata/clickhouse/shared/db/resources/resource_installer.ts';
import {
  declarationLabel,
  describePlan,
  resourceReport,
  resourceReviewKey,
} from './report_resources.ts';

const logged = vi.hoisted((): string[] => []);
vi.mock('@clack/prompts', () => {
  const record = (level: string) => (message: string) => {
    logged.push(`${level}: ${message}`);
  };
  return {
    log: {
      step: record('step'),
      info: record('info'),
      warn: record('warn'),
      error: record('error'),
      message: record('message'),
    },
    spinner: () => ({
      start: record('spinner start'),
      message: record('spinner'),
      stop: record('spinner stop'),
      error: record('spinner error'),
    }),
  };
});

const ACCELERATION = '@frames/@opentelemetry/views/traces/acceleration.resources.json';
const DEMO = '@frames/@opentelemetry/views/traces/demo-accelerators.resources.json';

describe('describePlan', () => {
  it('prints one line per changed object, named by its declaration', () => {
    const retiring: RetiringObject[] = [
      {
        rollup: {
          table: 'default.otel_traces',
          name: 'noemata.noemata_rollup_entry_requests_1m_87b559__59fa823e',
          declaration: `${ACCELERATION}#entry_requests/1m`,
        },
      },
      {
        accelerator: {
          kind: 'projection',
          name: '__nm_1a2b3c4d',
          comment: '',
          table: 'default.otel_logs',
          declaration: `${DEMO}#logs_by_scope_event`,
        },
      },
      {
        accelerator: {
          kind: 'column',
          name: '__nm_0f0f0f0f',
          comment: '',
          table: 'default.otel_logs',
          declaration: null,
        },
      },
    ];

    expect(
      describePlan(
        {
          tables: [
            {
              table: 'default.otel_traces',
              steps: [],
              changes: [
                {
                  resource: `${ACCELERATION}#entry_requests/1m`,
                  kind: 'rollup',
                  name: 'noemata.noemata_rollup_entry_requests_1m_87b559__fb97201d',
                  change: 'create',
                },
              ],
            },
            {
              table: 'default.otel_logs',
              steps: [],
              changes: [
                {
                  resource: `${DEMO}#logs_event_name`,
                  kind: 'column',
                  name: '__nm_9e9e9e9e',
                  change: 'create',
                },
                {
                  resource: `${DEMO}#logs_by_scope_event`,
                  kind: 'projection',
                  name: '__nm_5d5d5d5d',
                  change: 'create',
                },
              ],
            },
          ],
          async: new Set([`${DEMO}#logs_by_scope_event`]),
        },
        retiring,
      ),
    ).toEqual([
      [
        'default.otel_logs',
        `  Create column logs_event_name (${DEMO})`,
        `  Replace projection logs_by_scope_event (${DEMO}), continues after the publication`,
        '  Retire column __nm_0f0f0f0f: no declaration names it. Prune drops it after 7 days',
      ].join('\n'),
      ['default.otel_traces', `  Replace rollup entry_requests/1m (${ACCELERATION})`].join('\n'),
    ]);
  });

  it('names a removed object by its physical name and declaration', () => {
    expect(
      describePlan(
        {
          tables: [
            {
              table: 'default.otel_traces',
              steps: [],
              changes: [
                {
                  resource: `${ACCELERATION}#entry_requests/1m`,
                  kind: 'rollup',
                  name: 'noemata.noemata_rollup_entry_requests_1m_87b559__59fa823e',
                  change: 'remove',
                },
              ],
            },
          ],
          async: new Set(),
        },
        [],
      ),
    ).toEqual([
      [
        'default.otel_traces',
        `  Remove rollup noemata.noemata_rollup_entry_requests_1m_87b559__59fa823e (entry_requests/1m (${ACCELERATION}))`,
      ].join('\n'),
    ]);
  });
});

describe('resourceReport', () => {
  it('reports replacement progress once per declaration', () => {
    logged.length = 0;
    const report = resourceReport({ detail: 'objects' });
    const resource = `${ACCELERATION}#entry_requests/1m`;
    const table = 'default.otel_traces';
    report.plan(
      {
        tables: [
          {
            table,
            steps: [],
            changes: [{ resource, kind: 'rollup', name: 'noemata.new', change: 'create' }],
          },
        ],
        refusals: [],
        notices: [],
        releases: [],
        adoptions: [],
        async: new Set(),
        objects: new Set(),
        declared: new Map(),
        context: { deployment: 'noemata', tables: new Map(), declarations: new Map() },
      },
      [{ rollup: { table, name: 'noemata.old', declaration: resource } }],
    );
    const day = 86_400_000;
    const cutover = Date.UTC(2026, 9, 19, 14, 53, 23);
    report.progress({ step: { table, resource, description: 'Create the rollup table' } });
    report.progress({ step: { table, resource, description: 'Backfill the rollup' } });
    report.progress({ waiting: { table, resource, untilMs: cutover } });
    report.progress({
      chunk: { table, resource, fromMs: cutover - day, toMs: cutover, oldestMs: cutover - day },
    });

    expect(logged).toEqual([
      `step: default.otel_traces\n  Replace rollup entry_requests/1m (${ACCELERATION})`,
      'step: Replacing rollup entry_requests/1m on default.otel_traces',
      'info: entry_requests/1m: the backfill starts at 2026-10-19T14:53:23Z',
      'info: entry_requests/1m: backfilled 2026-10-18T14:53:23Z to 2026-10-19T14:53:23Z, complete',
    ]);
  });

  it('counts the objects of a plan by change and kind, and logs no step starts', () => {
    logged.length = 0;
    const report = resourceReport({ detail: 'count' });
    const column = (key: string) => ({
      resource: `${DEMO}#${key}`,
      kind: 'column' as const,
      name: `__nm_${key}`,
      change: 'create' as const,
    });
    const rollup = `${ACCELERATION}#entry_requests/1m`;
    report.plan(
      {
        tables: [
          {
            table: 'default.otel_logs',
            steps: [],
            changes: [
              column('logs_event_name'),
              column('logs_sdk_version'),
              {
                resource: `${DEMO}#logs_by_service`,
                kind: 'projection',
                name: '__nm_p',
                change: 'update',
              },
            ],
          },
          {
            table: 'default.otel_traces',
            steps: [],
            changes: [{ resource: rollup, kind: 'rollup', name: 'noemata.new', change: 'create' }],
          },
          { table: 'default.otel_metrics_sum', steps: [], changes: [] },
        ],
        refusals: [],
        notices: [],
        releases: [],
        adoptions: [],
        async: new Set(),
        objects: new Set(),
        declared: new Map(),
        context: { deployment: 'noemata', tables: new Map(), declarations: new Map() },
      },
      [],
    );
    report.progress({
      step: { table: 'default.otel_traces', resource: rollup, description: 'Create the rollup' },
    });

    expect(logged).toEqual([
      'step: Resources on default.otel_logs and default.otel_traces: create 2 columns and 1 rollup; update 1 projection',
    ]);
  });
});

describe('resourceReport for declared tables', () => {
  const TABLES = '@frames/@opentelemetry/tables.resources.json';
  const statement = (description: string) => ({ sql: 'ALTER TABLE t', description, grants: [] });
  const plan = {
    tables: [
      {
        table: 'default.otel_logs',
        steps: [
          {
            resource: `${TABLES}#otel_logs`,
            metadata: statement('Add the column "EventName" String to default.otel_logs'),
          },
          {
            resource: `${TABLES}#otel_logs`,
            metadata: statement(
              'Change the retention of default.otel_logs from `toDateTime(Timestamp) + toIntervalDay(7)` to `toDateTime(Timestamp) + toIntervalDay(30)`',
            ),
          },
          { resource: `${DEMO}#logs_event_name`, metadata: statement('Add the stored column') },
        ],
        changes: [
          {
            resource: `${TABLES}#otel_logs`,
            kind: 'table' as const,
            name: 'default.otel_logs',
            change: 'update' as const,
          },
          {
            resource: `${DEMO}#logs_event_name`,
            kind: 'column' as const,
            name: '__nm_event',
            change: 'create' as const,
          },
        ],
      },
    ],
    refusals: [
      {
        resource: `${TABLES}#otel_traces`,
        table: 'default.otel_traces',
        reason: 'the deployment "staging" owns the table.',
        ownership: { owner: 'staging' },
      },
    ],
    notices: [
      {
        resource: `${TABLES}#otel_logs`,
        table: 'default.otel_logs',
        message: 'the table has a column that no entry declares: "Extra".',
      },
    ],
    releases: [
      {
        table: 'default.otel_metrics_sum',
        statement: statement('Clear the owner comment of default.otel_metrics_sum'),
      },
    ],
    adoptions: [
      {
        table: 'default.otel_logs',
        resource: `${TABLES}#otel_logs`,
        replacedComment: 'Application logs',
      },
    ],
    async: new Set<string>(),
    objects: new Set<string>(),
    declared: new Map(),
    context: { deployment: 'noemata', tables: new Map(), declarations: new Map() },
  };
  const always = [
    `error: Resource "${TABLES}#otel_traces" on default.otel_traces is not installed: the deployment "staging" owns the table.`,
    `warn: default.otel_logs (${TABLES}#otel_logs): the table has a column that no entry declares: "Extra".`,
    `info: Adopt default.otel_logs: the table has no owner, and otel_logs (${TABLES}) manages it. Publication records the deployment as its owner in place of the comment "Application logs".`,
    'info: Clear the owner comment of default.otel_metrics_sum once the revision is served: no enabled declaration manages the table. The table and its rows stay.',
  ];
  const statements = [
    '    Add the column "EventName" String to default.otel_logs',
    '    Change the retention of default.otel_logs from `toDateTime(Timestamp) + toIntervalDay(7)` to `toDateTime(Timestamp) + toIntervalDay(30)`',
  ];

  it('prints refusals, notices, adoptions, releases, and the statements of a table at every level', () => {
    const print = (detail: 'count' | 'objects') => {
      logged.length = 0;
      resourceReport({ detail, spinner: false }).plan(plan, []);
      return [...logged];
    };
    expect({ count: print('count'), objects: print('objects') }).toEqual({
      count: [
        ...always,
        ['step: default.otel_logs', `  Update table otel_logs (${TABLES})`, ...statements].join(
          '\n',
        ),
        'step: Resources on default.otel_logs: update 1 table; create 1 column',
      ],
      objects: [
        ...always,
        [
          'step: default.otel_logs',
          `  Update table otel_logs (${TABLES})`,
          ...statements,
          `  Create column logs_event_name (${DEMO})`,
        ].join('\n'),
      ],
    });
  });
});

describe('resourceReport count level', () => {
  const resource = `${ACCELERATION}#entry_requests/1m`;
  const table = 'default.otel_traces';
  const plan = {
    tables: [
      {
        table,
        steps: [],
        changes: [
          { resource, kind: 'rollup' as const, name: 'noemata.new', change: 'create' as const },
        ],
      },
    ],
    refusals: [],
    notices: [],
    releases: [],
    adoptions: [],
    async: new Set<string>(),
    objects: new Set<string>(),
    declared: new Map(),
    context: { deployment: 'noemata', tables: new Map(), declarations: new Map() },
  };
  const cutover = Date.UTC(2026, 9, 19, 14, 53, 23);
  const run = () => {
    const report = resourceReport({ detail: 'count' });
    report.plan(plan, []);
    report.progress({ step: { table, resource, description: 'Create the rollup table' } });
    report.progress({ mutation: { table, resource, pending: 1, partsToDo: 3 } });
    report.progress({ waiting: { table, resource, untilMs: cutover } });
    report.progress({
      chunk: {
        table,
        resource,
        fromMs: cutover - 60_000,
        toMs: cutover,
        oldestMs: cutover - 60_000,
      },
    });
    report.finish(true);
  };

  it('logs only the count and the start of a backfill wait without a terminal', () => {
    logged.length = 0;
    vi.stubGlobal('process', { ...process, stdout: { ...process.stdout, isTTY: false } });
    try {
      run();
    } finally {
      vi.unstubAllGlobals();
    }
    expect(logged).toEqual([
      'step: Resources on default.otel_traces: create 1 rollup',
      'info: entry_requests/1m: the backfill starts at 2026-10-19T14:53:23Z',
    ]);
  });

  it('can summarize a preview on a terminal without starting an installation spinner', () => {
    logged.length = 0;
    vi.stubGlobal('process', { ...process, stdout: { ...process.stdout, isTTY: true } });
    try {
      resourceReport({ detail: 'count', spinner: false }).plan(plan, []);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(logged).toEqual(['step: Resources on default.otel_traces: create 1 rollup']);
  });

  it('logs a repeated plan once and starts the spinner with the first progress event', () => {
    logged.length = 0;
    vi.stubGlobal('process', { ...process, stdout: { ...process.stdout, isTTY: true } });
    try {
      const report = resourceReport({ detail: 'count' });
      report.plan(plan, []);
      report.plan(plan, []);
      report.finish(false);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(logged).toEqual(['step: Resources on default.otel_traces: create 1 rollup']);
  });

  it('shows progress on a spinner on a terminal', () => {
    logged.length = 0;
    vi.stubGlobal('process', { ...process, stdout: { ...process.stdout, isTTY: true } });
    try {
      run();
    } finally {
      vi.unstubAllGlobals();
    }
    expect(logged).toEqual([
      'step: Resources on default.otel_traces: create 1 rollup',
      'spinner start: Installing the resources',
      'spinner: Installing the resources: entry_requests/1m',
      'spinner: Installing the resources: entry_requests/1m: ClickHouse is writing existing parts, 3 parts left',
      'spinner: Installing the resources: entry_requests/1m: the backfill starts at 2026-10-19T14:53:23Z',
      'spinner: Installing the resources: entry_requests/1m: backfilled 2026-10-19T14:52:23Z to 2026-10-19T14:53:23Z, complete',
      'spinner stop: Installed the resources',
    ]);
  });
});

describe('declarationLabel', () => {
  it('shows the key followed by the file, and leaves a table name unchanged', () => {
    expect([declarationLabel(`${DEMO}#logs_event_name`), declarationLabel('otel_logs')]).toEqual([
      `logs_event_name (${DEMO})`,
      'otel_logs',
    ]);
  });
});

it('distinguishes changed SQL and retirements from the reviewed resource plan', () => {
  const plan = (sql: string) => ({
    tables: [
      {
        table: 'samples',
        changes: [],
        steps: [{ resource: 'probe', metadata: { sql, description: 'Add probe', grants: [] } }],
      },
    ],
    async: new Set<string>(),
  });
  const approved = resourceReviewKey(plan('ALTER TABLE samples ADD COLUMN probe UInt64'), []);
  expect(resourceReviewKey(plan('ALTER TABLE samples ADD COLUMN probe UInt64'), [])).toBe(approved);
  expect(resourceReviewKey(plan('ALTER TABLE samples ADD COLUMN probe String'), [])).not.toBe(
    approved,
  );
  expect(
    resourceReviewKey(plan('ALTER TABLE samples ADD COLUMN probe UInt64'), [
      { rollup: { table: 'samples', name: 'retired', declaration: 'probe' } },
    ]),
  ).not.toBe(approved);
});
