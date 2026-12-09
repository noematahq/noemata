import { expect, it } from 'vitest';
import { serializeResourcePlan, serializeTablesPlan } from './serialize_resource_plan.ts';

it('returns JSON-safe resource summaries with execution phases and retirement targets', () => {
  const statement = {
    sql: 'SELECT 1',
    description: 'Install object',
    grants: [{ privilege: 'SELECT' as const, table: 'default.logs' }],
  };
  const result = serializeResourcePlan(
    {
      tables: [
        {
          table: 'default.logs',
          steps: [
            { resource: 'sync', metadata: statement },
            { resource: 'sync', swap: statement },
            { resource: 'async', metadata: statement },
            { resource: 'async', mutation: statement },
            { resource: 'async', swap: statement },
            {
              resource: 'async',
              backfill: {
                description: 'Fill history',
                object: 'target',
                chunkMs: 1000,
                chunks: {
                  ...statement,
                  sql: () => 'SELECT toUInt16(toDate(ts)) * 86400000 AS from_ms',
                },
                chunk: { ...statement, sql: () => 'INSERT INTO target SELECT 1' },
                progress: () => ({ update: { name: 'target', update: { coveredFromMs: 0 } } }),
              },
            },
          ],
          changes: [],
        },
      ],
      async: new Set(['async']),
      objects: new Set(['target']),
      declared: new Map(),
      context: { deployment: 'noemata', tables: new Map(), declarations: new Map() },
      refusals: [
        {
          resource: 'unsupported',
          table: 'default.logs',
          reason: 'Not supported',
          ownership: null,
        },
        {
          resource: 'tables.resources.json#events',
          table: 'default.events',
          reason: 'the deployment "staging" owns the table.',
          ownership: { owner: 'staging' },
        },
      ],
      notices: [
        {
          resource: 'tables.resources.json#audit',
          table: 'default.audit',
          message: 'the table does not exist.',
        },
      ],
      releases: [
        {
          table: 'default.old',
          statement: {
            sql: "ALTER TABLE default.old MODIFY COMMENT ''",
            description: 'Clear the owner comment of default.old',
            grants: [{ privilege: 'ALTER MODIFY COMMENT', table: 'default.old' }],
          },
        },
      ],
      adoptions: [
        { resource: 'tables.resources.json#logs', table: 'default.logs', replacedComment: null },
      ],
    },
    [
      { rollup: { table: 'default.logs', name: 'old_rollup', declaration: 'old' } },
      {
        accelerator: {
          table: 'default.logs',
          kind: 'index',
          name: 'old_index',
          comment: '',
          declaration: null,
        },
      },
    ],
  );
  expect(
    result.tables[0]?.steps.map(({ resource, kind, phase }) => ({ resource, kind, phase })),
  ).toEqual([
    { resource: 'sync', kind: 'metadata', phase: 'install' },
    { resource: 'sync', kind: 'swap', phase: 'activate' },
    { resource: 'async', kind: 'metadata', phase: 'install' },
    { resource: 'async', kind: 'mutation', phase: 'converge' },
    { resource: 'async', kind: 'swap', phase: 'converge' },
    { resource: 'async', kind: 'backfill', phase: 'converge' },
  ]);
  expect(result.retiring).toEqual([
    { kind: 'rollup', table: 'default.logs', name: 'old_rollup' },
    { kind: 'index', table: 'default.logs', name: 'old_index' },
  ]);
  expect({
    deployment: result.deployment,
    refusals: result.refusals,
    notices: result.notices,
    adoptions: result.adoptions,
    releases: result.releases,
  }).toEqual({
    deployment: 'noemata',
    refusals: [
      { resource: 'unsupported', table: 'default.logs', reason: 'Not supported' },
      {
        resource: 'tables.resources.json#events',
        table: 'default.events',
        reason: 'the deployment "staging" owns the table.',
      },
    ],
    notices: [
      {
        resource: 'tables.resources.json#audit',
        table: 'default.audit',
        message: 'the table does not exist.',
      },
    ],
    adoptions: [
      { resource: 'tables.resources.json#logs', table: 'default.logs', replaced_comment: null },
    ],
    releases: [{ table: 'default.old', description: 'Clear the owner comment of default.old' }],
  });
  expect(result.tables[0]?.steps.at(-1)).toMatchObject({
    description: 'Fill history',
    grants: [statement.grants[0], statement.grants[0]],
  });
  expect(JSON.parse(JSON.stringify(result))).toEqual(result);
});

it('returns the comparison of table entries with the description of each statement', () => {
  const statement = (description: string) => ({ sql: 'ALTER TABLE t', description, grants: [] });
  const resource = 'tables.resources.json#events';
  expect(
    serializeTablesPlan({
      tables: [
        {
          table: 'default.events',
          steps: [
            { resource, metadata: statement('Add the column "host" String to default.events') },
            { resource, metadata: statement('Set the comment of "host" on default.events') },
          ],
          changes: [{ resource, kind: 'table', name: 'default.events', change: 'update' }],
          columns: null,
          creates: false,
          adds: null,
        },
      ],
      pending: { entries: new Map(), tables: [] },
      refusals: [
        {
          resource: 'tables.resources.json#audit',
          table: 'default.audit',
          reason: 'the deployment "staging" owns the table.',
          ownership: { owner: 'staging' },
        },
      ],
      notices: [{ resource, table: 'default.events', message: 'the table has no index "idx".' }],
      releases: [
        { table: 'default.old', statement: statement('Clear the owner comment of default.old') },
      ],
      adoptions: [{ table: 'default.events', resource, replacedComment: 'Exporter table' }],
    }),
  ).toEqual({
    refusals: [
      {
        resource: 'tables.resources.json#audit',
        table: 'default.audit',
        reason: 'the deployment "staging" owns the table.',
      },
    ],
    notices: [{ resource, table: 'default.events', message: 'the table has no index "idx".' }],
    steps: [
      {
        resource,
        table: 'default.events',
        description: 'Add the column "host" String to default.events',
      },
      {
        resource,
        table: 'default.events',
        description: 'Set the comment of "host" on default.events',
      },
    ],
    adoptions: [{ resource, table: 'default.events', replaced_comment: 'Exporter table' }],
    releases: [{ table: 'default.old', description: 'Clear the owner comment of default.old' }],
  });
});
