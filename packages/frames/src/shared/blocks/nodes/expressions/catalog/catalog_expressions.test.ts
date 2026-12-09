import { BehaviorSubject } from 'rxjs';
import { describe, expect, test, vi } from 'vitest';
import type { AbstractBlock } from '@noemata/frames-schema/blocks/block.ts';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import type { WorkflowDefinition } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import type { Table } from '@noemata/table/table.ts';
import { statusCredentialClient } from '@noemata/secrets/shared/testing/status_credential_client.ts';
import { frameRuntimeResolver } from '../../testing/frame_runtime_resolver.ts';
import type { FrameStore } from '../../../../store/frame_store.ts';
import { createFrameFixture, type FrameFixtureFile } from '../../../../testing/frame_fixture.ts';
import { compileOverView, createMockFrameRuntime } from '../../testing/create_mock_db_runtime.ts';
import { parameterizedViewOf, paramBinding } from '../../../../testing/view_fixtures.ts';
import type { ParameterizedViewNode } from '../../../../view/model/parameterized_view_node.ts';
import { createTestEngine } from '../../testing/create_test_engine.ts';
import { createInstanceEnv } from '../../testing/create_instance_env.ts';
import { innermostErrorMessage } from '../../testing/innermost_error_message.ts';
import type { FrameRuntime } from '../../../../db/frame_runtime.ts';
import { FrameRuntimeContext } from '../../../runtime/db_runtime_context.ts';
import { ExpressionSlot } from '../../../runtime/expressions/expression_slot.ts';
import {
  errorMessages,
  serializeTable,
  tableProbe,
} from '../table_factory_expressions/table_factory_expression_test_util.ts';

const VIEW: FrameDefinition = {
  view: { tables: { logs: { table: { from: 'otel_logs', timestamp: 'Timestamp' } } } },
};

const workflow = (title: string, fields: Partial<WorkflowDefinition> = {}): WorkflowDefinition => ({
  title,
  enabled: true,
  schedule: { every: '5m' },
  execute: { threshold: { from: 'logs', value: 'count()' } },
  ...fields,
});

const connector = (description: string) => ({
  enabled: true,
  description,
  execute: { '@expr/log': { message: description } },
});

const FILES: Record<string, FrameFixtureFile> = {
  '@frames/index.frame.json': VIEW,
  '@frames/services/index.frame.json': VIEW,
  '@frames/services/{ServiceName}/index.frame.json': VIEW,
  '@frames/services/checkout/index.frame.json': VIEW,
  '@frames/hosts/index.frame.json': VIEW,
  '@frames/dashboards/index.frame.json': {
    view: { imports: { 'services/checkout': { tables: ['logs'] } } },
  },
  '@frames/dashboards/{Team}/index.frame.json': {
    view: { imports: { dashboards: { tables: ['logs'] } } },
  },
  '@frames/root.workflows.json': { workflows: { root: workflow('Root') } },
  '@frames/services/services.workflows.json': {
    workflows: { all_services: workflow('All services', { enabled: false }) },
  },
  '@frames/services/{ServiceName}/service.workflows.json': {
    workflows: { per_service: workflow('Per service', { schedule: false }) },
  },
  '@frames/services/checkout/checkout.workflows.json': {
    workflows: { checkout: workflow('Checkout') },
  },
  '@frames/hosts/hosts.workflows.json': { workflows: { hosts: workflow('Hosts') } },
  '@frames/services/checkout/acceleration.resources.json': {
    resources: {
      pod_name: {
        enabled: true,
        column: { table: 'logs', expression: "ResourceAttributes['k8s.pod.name']" },
      },
    },
  },
  '@frames/services/team.connectors.json': { connectors: { page: connector('Pages the team') } },
  '@frames/services/{ServiceName}/owner.connectors.json': {
    connectors: { notify: connector('Notifies the owner') },
  },
};

interface Render {
  /** The current table, or the error messages of the root when it failed. */
  current(): { table: Record<string, unknown>[] } | { errors: string[] };
  dispose(): void;
}

/** Renders `expression` on `owner`, reading catalogs from `store`. */
async function render(
  expression: object,
  options: { store: FrameStore | null; owner?: string | null; view?: ParameterizedViewNode },
): Promise<Render> {
  const runtime = createMockFrameRuntime({
    hostFrameId: options.owner ?? null,
    ...(options.view !== undefined && {
      view: options.view,
      compileViewQuery: compileOverView(options.view),
    }),
  });
  const capture: { table?: Table } = {};
  const engine = await createTestEngine(
    { '@block/probe': tableProbe(capture) },
    undefined,
    undefined,
    runtime,
    {
      ...frameRuntimeResolver(runtime),
      ...(options.store === null
        ? {}
        : { catalogs: options.store, fileChanges$: options.store.fileChanges$ }),
    },
  );
  engine.render({
    '@block/context': { extend: { result: expression }, block: { '@block/probe': {} } },
  } as AbstractBlock);
  await engine.waitUntilSettled();
  return {
    current() {
      const error = engine.buildSnapshot().root?.error;
      return error === undefined
        ? { table: serializeTable(capture.table) }
        : { errors: [...new Set(errorMessages(error))] };
    },
    dispose: () => engine.dispose(),
  };
}

/** Renders `expression` and returns one column of its rows, or the error messages. */
async function column(
  expression: object,
  name: string,
  options: { store: FrameStore | null; owner?: string | null; view?: ParameterizedViewNode },
): Promise<unknown[] | string[][]> {
  const rendered = await render(expression, options);
  try {
    const current = rendered.current();
    return 'table' in current ? current.table.map((row) => row[name]) : [current.errors];
  } finally {
    rendered.dispose();
  }
}

describe('@expr/from_workflows', () => {
  test('selects workflows by path and owner', async () => {
    const store = (await createFrameFixture(FILES)).store();
    const names = async (input: object, owner: string | null = 'services/checkout') =>
      (await column({ '@expr/from_workflows': input }, 'Name', { store, owner })).toSorted();
    expect({
      all: await names({}),
      paths: await names({ filter: { paths: ['@frames/services/**'] } }),
      excluded: await names({
        filter: { paths: ['@frames/**/*.workflows.json', '!@frames/hosts/**'] },
      }),
      self: await names({ filter: { owner: 'self' } }),
      subtree: await names({ filter: { owner: 'subtree' } }, 'services'),
      root: await names({ filter: { owner: 'self' } }, ''),
      everything: await names({ filter: { owner: 'subtree' } }, ''),
      both: await names({ filter: { paths: ['@frames/services/**'], owner: 'self' } }, 'services'),
      noOwner: await names({ filter: { owner: 'self' } }, null),
    }).toEqual({
      all: ['all_services', 'checkout', 'hosts', 'per_service', 'root'],
      paths: ['all_services', 'checkout', 'per_service'],
      excluded: ['all_services', 'checkout', 'per_service', 'root'],
      self: ['checkout', 'per_service'],
      subtree: ['all_services', 'checkout', 'per_service'],
      // No frame hosts a flat file in `@frames/`, so it belongs to the root.
      root: ['root'],
      everything: ['all_services', 'checkout', 'hosts', 'per_service', 'root'],
      both: ['all_services'],
      noOwner: [],
    });
  });

  test('returns the definition columns', async () => {
    const store = (await createFrameFixture(FILES)).store();
    const rendered = await render(
      {
        '@expr/from_workflows': { filter: { paths: ['@frames/services/services.workflows.json'] } },
      },
      { store },
    );
    try {
      expect(rendered.current()).toEqual({
        table: [
          {
            Ref: '@frames/services/services.workflows.json#all_services',
            Name: 'all_services',
            Path: '@frames/services/services.workflows.json',
            FrameId: 'services',
            Route: 'services',
            OwnerFrameId: 'services',
            Local: false,
            Error: null,
            Enabled: false,
            Change: null,
            Title: 'All services',
            Description: null,
            GuideBlock: null,
            Kind: 'threshold',
            Detection: true,
            ObservedRoute: null,
            Stateful: false,
            Scheduled: true,
            Schedule: 'every 5m',
            IntervalMs: 300_000,
            Definition: workflow('All services', { enabled: false }),
          },
        ],
      });
    } finally {
      rendered.dispose();
    }
  });

  test('names the page a detection describes in ObservedRoute', async () => {
    const store = (
      await createFrameFixture({
        '@frames/index.frame.json': VIEW,
        '@frames/services/index.frame.json': VIEW,
        '@frames/services/{ServiceName}/index.frame.json': VIEW,
        '@frames/services/{ServiceName}/endpoints/{Endpoint}/index.frame.json': VIEW,
        '@frames/services/detections.workflows.json': {
          workflows: {
            inferred: workflow('Inferred', {
              execute: {
                threshold: { from: 'logs', value: 'count()', group_by: ['ServiceName'] },
              },
            }),
            deepest: workflow('Deepest', {
              execute: {
                threshold: {
                  from: 'logs',
                  value: 'count()',
                  group_by: ['ServiceName', 'Endpoint'],
                },
              },
            }),
            authored: workflow('Authored', {
              execute: {
                threshold: {
                  from: 'logs',
                  value: 'count()',
                  group_by: ['Endpoint'],
                  observed_route: 'services/{Endpoint}',
                },
              },
            }),
            whole: workflow('Whole'),
            pipeline: workflow('Pipeline', {
              execute: { steps: [{ '@expr/literal': 1 }] },
            }),
          },
        },
      })
    ).store();
    const rendered = await render(
      { '@expr/from_workflows': { filter: { paths: ['@frames/services/**'] } } },
      { store },
    );
    try {
      const current = rendered.current();
      expect(
        'table' in current
          ? Object.fromEntries(current.table.map((row) => [row.Name, row.ObservedRoute]))
          : current.errors,
      ).toEqual({
        inferred: 'services/{ServiceName}',
        deepest: 'services/{ServiceName}/endpoints/{Endpoint}',
        authored: 'services/{Endpoint}',
        whole: null,
        pipeline: null,
      });
    } finally {
      rendered.dispose();
    }
  });

  test('fills Change from the planner for the selected files when plan is true', async () => {
    const planned: unknown[] = [];
    const store = (await createFrameFixture(FILES)).store({
      planner: {
        plan: async (catalog, filter) => {
          planned.push({ catalog, filter });
          return {
            changes: new Map([
              ['@frames/services/checkout/checkout.workflows.json#checkout', 'modified'],
              ['@frames/hosts/hosts.workflows.json#hosts', 'added'],
            ]),
            errors: [],
          };
        },
      },
    });
    const rows = async (input: object) => {
      const rendered = await render({ '@expr/from_workflows': input }, { store, owner: '' });
      try {
        const current = rendered.current();
        return 'table' in current
          ? current.table
              .map(({ Name, Change }) => ({ Name, Change }))
              .sort((a, b) => String(a.Name).localeCompare(String(b.Name)))
          : current;
      } finally {
        rendered.dispose();
      }
    };
    expect({
      unplanned: await rows({ filter: { paths: ['@frames/hosts/**'] } }),
      planned: await rows({
        filter: { paths: ['@frames/hosts/**', '@frames/services/checkout/**'] },
        plan: true,
      }),
      filters: planned,
    }).toEqual({
      unplanned: [{ Name: 'hosts', Change: null }],
      planned: [
        { Name: 'checkout', Change: 'modified' },
        { Name: 'hosts', Change: 'added' },
      ],
      filters: [
        {
          catalog: 'workflows',
          filter: { paths: ['@frames/hosts/**', '@frames/services/checkout/**'], owner: null },
        },
      ],
    });
  });

  test('reports the host frame and route, as run records do', async () => {
    const store = (
      await createFrameFixture({
        ...FILES,
        '@frames/services/payments/payments.workflows.json': {
          workflows: { payments: workflow('Payments') },
        },
      })
    ).store();
    const rendered = await render(
      {
        '@expr/from_workflows': {
          filter: { paths: ['@frames/services/payments/**'] },
        },
      },
      { store },
    );
    try {
      const current = rendered.current();
      expect(
        'table' in current
          ? current.table.map(({ FrameId, Route }) => ({ FrameId, Route }))
          : current,
      ).toEqual([{ FrameId: 'services/payments', Route: 'services/{ServiceName}' }]);
    } finally {
      rendered.dispose();
    }
  });

  test('applies where, order_by, and limit to the listed rows', async () => {
    const store = (await createFrameFixture(FILES)).store();
    expect(
      await column(
        {
          '@expr/from_workflows': {
            where: 'Enabled AND Scheduled',
            order_by: { by: { Title: 'DESC' } },
            limit: 2,
          },
        },
        'Title',
        { store },
      ),
    ).toEqual(['Root', 'Hosts']);
  });

  test('binds the view’s placeholder values in where', async () => {
    const store = (await createFrameFixture(FILES)).store();
    const view = parameterizedViewOf(
      {},
      { bindings: { WorkflowName: paramBinding('hosts'), frame: paramBinding('hosts') } },
    );
    expect(
      await column(
        {
          '@expr/from_workflows': {
            where: 'Name = {WorkflowName:String} AND FrameId = {frame:String}',
          },
        },
        'Name',
        { store, view },
      ),
    ).toEqual(['hosts']);
  });

  test('lists again when a selected file changes', async () => {
    const fixture = await createFrameFixture(FILES);
    const rendered = await render(
      { '@expr/from_workflows': { filter: { paths: ['@frames/hosts/**'] } } },
      { store: fixture.store() },
    );
    const titles = () => {
      const current = rendered.current();
      return 'table' in current
        ? current.table.map((row) => row.Title ?? `${String(row.Ref)}: failed`)
        : current.errors;
    };
    try {
      expect(titles()).toEqual(['Hosts']);
      await fixture.write('@frames/hosts/hosts.workflows.json', {
        workflows: { hosts: workflow('Hosts, renamed') },
      });
      await vi.waitFor(() => expect(titles()).toEqual(['Hosts, renamed']));
      await fixture.write('@frames/hosts/hosts.workflows.json', '{ "workflows": ');
      await vi.waitFor(() =>
        expect(titles()).toEqual(['@frames/hosts/hosts.workflows.json: failed']),
      );
      await fixture.write('@frames/hosts/hosts.workflows.json', {
        workflows: { hosts: workflow('Hosts') },
      });
      await vi.waitFor(() => expect(titles()).toEqual(['Hosts']));
    } finally {
      rendered.dispose();
    }
  });

  test('adds a row for a file that cannot be loaded and lists the other files', async () => {
    const store = (
      await createFrameFixture({
        ...FILES,
        '@frames/hosts/broken.workflows.json': '{ "workflows": ',
      })
    ).store();
    const rendered = await render(
      {
        '@expr/from_workflows': {
          filter: { paths: ['@frames/hosts/**'] },
        },
      },
      { store },
    );
    try {
      const current = rendered.current();
      expect(
        'table' in current
          ? current.table.map(({ Ref, Name, FrameId, Title, Error }) => ({
              Ref,
              Name,
              FrameId,
              Title,
              Error: typeof Error === 'string' ? Error.length > 0 : Error,
            }))
          : current,
      ).toEqual([
        {
          Ref: '@frames/hosts/broken.workflows.json',
          Name: 'broken',
          FrameId: 'hosts',
          Title: null,
          Error: true,
        },
        {
          Ref: '@frames/hosts/hosts.workflows.json#hosts',
          Name: 'hosts',
          FrameId: 'hosts',
          Title: 'Hosts',
          Error: null,
        },
      ]);
    } finally {
      rendered.dispose();
    }
  });

  test('adds a row for a workflow that fails to resolve and lists its siblings', async () => {
    const store = (
      await createFrameFixture({
        ...FILES,
        '@frames/hosts/mixed.workflows.json': {
          workflows: {
            fine: workflow('Fine'),
            broken: {
              title: 'Broken',
              enabled: true,
              schedule: { every: '5m' },
              use: { ref: './missing.templates.json#gone', params: {} },
            },
          },
        },
      })
    ).store();
    const rendered = await render(
      { '@expr/from_workflows': { filter: { paths: ['@frames/hosts/mixed.workflows.json'] } } },
      { store },
    );
    try {
      const current = rendered.current();
      expect(
        'table' in current
          ? current.table.map(({ Ref, Title, Enabled, Error }) => ({
              Ref,
              Title,
              Enabled,
              Error: typeof Error === 'string' ? Error.length > 0 : Error,
            }))
          : current,
      ).toEqual([
        {
          Ref: '@frames/hosts/mixed.workflows.json#broken',
          Title: null,
          Enabled: null,
          Error: true,
        },
        {
          Ref: '@frames/hosts/mixed.workflows.json#fine',
          Title: 'Fine',
          Enabled: true,
          Error: null,
        },
      ]);
    } finally {
      rendered.dispose();
    }
  });

  test('fails when the host has no workspace catalogs', async () => {
    expect(await column({ '@expr/from_workflows': {} }, 'Name', { store: null })).toEqual([
      ['@expr/from_workflows requires a workspace catalog'],
    ]);
  });
});

describe('owner filters on a {Name} frame', () => {
  test('keep the concrete instance of a file hosted by the {Name} frame', async () => {
    const files: Record<string, FrameFixtureFile> = {
      '@frames/services/index.frame.json': VIEW,
      '@frames/services/{ServiceName}/index.frame.json': VIEW,
      '@frames/services/{ServiceName}/shared.connectors.json': {
        connectors: { shared: connector('Every service') },
      },
    };
    for (const service of ['checkout', 'payments']) {
      files[`@frames/services/${service}/${service}.workflows.json`] = {
        workflows: { [service]: workflow(service) },
      };
      files[`@frames/services/${service}/${service}.resources.json`] = {
        resources: {
          [service]: {
            enabled: true,
            column: { table: 'logs', expression: `'${service}'` },
          },
        },
      };
      files[`@frames/services/${service}/${service}.connectors.json`] = {
        connectors: { [service]: connector(service) },
      };
    }
    const store = (await createFrameFixture(files)).store();
    const names = async (expression: string) =>
      (
        await column({ [expression]: { filter: { owner: 'self' } } }, 'Name', {
          store,
          owner: 'services/checkout',
        })
      ).toSorted();
    expect({
      workflows: await names('@expr/from_workflows'),
      resources: await names('@expr/from_resources'),
      connectors: await names('@expr/from_connectors'),
    }).toEqual({
      workflows: ['checkout'],
      resources: ['checkout'],
      connectors: ['checkout', 'shared'],
    });
  });
});

describe('@expr/from_resources', () => {
  test('lists entries with the shared and resource columns', async () => {
    const store = (await createFrameFixture(FILES)).store();
    const rendered = await render(
      { '@expr/from_resources': { filter: { owner: 'subtree' } } },
      { store, owner: 'services' },
    );
    try {
      expect(rendered.current()).toEqual({
        table: [
          {
            Ref: '@frames/services/checkout/acceleration.resources.json#pod_name',
            Name: 'pod_name',
            Path: '@frames/services/checkout/acceleration.resources.json',
            FrameId: 'services/checkout',
            Route: 'services/{ServiceName}',
            OwnerFrameId: 'services/checkout',
            Local: false,
            Error: null,
            Enabled: true,
            Change: null,
            Kind: 'column',
            Table: 'logs',
            Binding: 'services/checkout#logs',
            Async: false,
            Importers: ['dashboards', 'dashboards/{Team}', 'services/checkout'],
            Definition: {
              enabled: true,
              column: { expression: "ResourceAttributes['k8s.pod.name']", table: 'logs' },
            },
          },
        ],
      });
    } finally {
      rendered.dispose();
    }
  });

  test('lists a table entry with the kind `table` and its declared name', async () => {
    const table = {
      name: 'otel_logs',
      database: 'archive',
      managed: false,
      columns: { Body: { type: 'String' } },
    };
    const store = (
      await createFrameFixture({
        '@frames/logs/index.frame.json': VIEW,
        '@frames/logs/tables.resources.json': { resources: { archived: { enabled: true, table } } },
      })
    ).store();
    const rendered = await render(
      { '@expr/from_resources': { filter: { owner: 'self' } } },
      { store, owner: 'logs' },
    );
    try {
      expect(rendered.current()).toEqual({
        table: [
          {
            Ref: '@frames/logs/tables.resources.json#archived',
            Name: 'archived',
            Path: '@frames/logs/tables.resources.json',
            FrameId: 'logs',
            Route: 'logs',
            OwnerFrameId: 'logs',
            Local: false,
            Error: null,
            Enabled: true,
            Change: null,
            Kind: 'table',
            Table: 'archive.otel_logs',
            Binding: 'logs#archive.otel_logs',
            Async: false,
            Importers: ['logs'],
            Definition: { enabled: true, table },
          },
        ],
      });
    } finally {
      rendered.dispose();
    }
  });

  test('selects the entries hosted by the frames the owner imports', async () => {
    const store = (await createFrameFixture(FILES)).store();
    const refs = async (owner: string, scope: 'subtree' | 'imports') =>
      column({ '@expr/from_resources': { filter: { owner: scope } } }, 'Ref', { store, owner });
    expect({
      dashboards: await refs('dashboards', 'imports'),
      team: await refs('dashboards/platform', 'imports'),
      hosts: await refs('hosts', 'imports'),
      subtree: await refs('dashboards', 'subtree'),
    }).toEqual({
      dashboards: ['@frames/services/checkout/acceleration.resources.json#pod_name'],
      team: ['@frames/services/checkout/acceleration.resources.json#pod_name'],
      hosts: [],
      subtree: [],
    });
  });
});

describe('@expr/from_connectors', () => {
  test('matches concrete and parameterized hosts of the owner route', async () => {
    const store = (await createFrameFixture(FILES)).store();
    const rows = async (owner: string) => {
      const rendered = await render(
        { '@expr/from_connectors': { filter: { owner: 'self' } } },
        { store, owner },
      );
      try {
        return rendered.current();
      } finally {
        rendered.dispose();
      }
    };
    expect({ checkout: await rows('services/checkout'), services: await rows('services') }).toEqual(
      {
        checkout: {
          table: [
            {
              Ref: '@frames/services/{ServiceName}/owner.connectors.json#notify',
              Name: 'notify',
              Path: '@frames/services/{ServiceName}/owner.connectors.json',
              FrameId: null,
              Route: 'services/{ServiceName}',
              OwnerFrameId: null,
              Local: false,
              Error: null,
              Enabled: true,
              Change: null,
              Template: null,
              Description: 'Notifies the owner',
            },
          ],
        },
        services: {
          table: [
            {
              Ref: '@frames/services/team.connectors.json#page',
              Name: 'page',
              Path: '@frames/services/team.connectors.json',
              FrameId: 'services',
              Route: 'services',
              OwnerFrameId: 'services',
              Local: false,
              Error: null,
              Enabled: true,
              Change: null,
              Template: null,
              Description: 'Pages the team',
            },
          ],
        },
      },
    );
  });
});

describe('@expr/from_secrets', () => {
  test('lists declarations with their host and the status that the store reads', async () => {
    const store = (
      await createFrameFixture({
        ...FILES,
        '@frames/services/slack.secret.json': {
          description: 'Slack bot token',
          source: { managed: { revision: 'r2' } },
        },
        '@frames/github.secret.json': { source: { env: { name: 'NOEMATA_SECRET_GITHUB' } } },
      })
    ).store({
      credentials: statusCredentialClient(async (references) => references.map(() => 'available')),
    });
    const rendered = await render(
      { '@expr/from_secrets': { order_by: 'Path' } },
      { store, owner: null },
    );
    try {
      expect(rendered.current()).toEqual({
        table: [
          {
            Ref: '@frames/github.secret.json',
            Name: 'github',
            Path: '@frames/github.secret.json',
            FrameId: null,
            Route: null,
            OwnerFrameId: '',
            Local: false,
            Error: null,
            Change: null,
            Description: null,
            Source: 'env',
            Revision: null,
            Env: 'NOEMATA_SECRET_GITHUB',
            Status: 'available',
          },
          {
            Ref: '@frames/services/slack.secret.json',
            Name: 'slack',
            Path: '@frames/services/slack.secret.json',
            FrameId: 'services',
            Route: 'services',
            OwnerFrameId: 'services',
            Local: false,
            Error: null,
            Change: null,
            Description: 'Slack bot token',
            Source: 'managed',
            Revision: 'r2',
            Env: null,
            Status: 'available',
          },
        ],
      });
    } finally {
      rendered.dispose();
    }
  });
});

describe('@expr/from_templates', () => {
  const TEMPLATE_FILES: Record<string, FrameFixtureFile> = {
    ...FILES,
    '@frames/services/notify.templates.json': {
      templates: {
        connectors: {
          webhook: {
            partial: {
              parameters: {
                type: 'object',
                properties: { url: { type: 'string' } },
                required: ['url'],
              },
              template: connector('Posts to a webhook'),
            },
          },
        },
        blocks: { banner: { reference: { '@block/text': { text: 'Banner' } } } },
      },
    },
    '@frames/team.templates.json': {
      templates: { connectors: { pager: { reference: connector('Pages on-call') } } },
    },
    '@frames/hosts/index.frame.json': VIEW,
    '@frames/hosts/cards.templates.json': {
      templates: {
        blocks: {
          host_card: {
            partial: {
              parameters: {
                type: 'object',
                description: 'A card for one host.',
                properties: { host: { type: 'string' } },
              },
              template: { '@block/text': { text: 'Host' } },
            },
          },
        },
      },
    },
  };

  test('lists templates of every kind in shared libraries; where selects a kind', async () => {
    const store = (await createFrameFixture(TEMPLATE_FILES)).store();
    const rows = async (kind: string) => {
      const rendered = await render(
        { '@expr/from_templates': { where: `Kind = '${kind}'` } },
        { store },
      );
      try {
        return rendered.current();
      } finally {
        rendered.dispose();
      }
    };
    expect({ connector: await rows('connector'), block: await rows('block') }).toEqual({
      connector: {
        table: [
          {
            Ref: '@frames/services/notify.templates.json#/connector/webhook',
            Name: 'webhook',
            Path: '@frames/services/notify.templates.json',
            FrameId: 'services',
            Route: 'services',
            OwnerFrameId: 'services',
            Local: false,
            Error: null,
            Kind: 'connector',
            Description: 'Posts to a webhook',
            Parameters: {
              type: 'object',
              properties: { url: { type: 'string' } },
              required: ['url'],
            },
            Configure: {
              form: { fields: [{ key: 'params.url', title: 'url', required: true, text: {} }] },
            },
            Steps: [
              {
                title: 'Configure',
                description: "Set the template's parameters.",
                fields: [{ key: 'params.url', title: 'url', required: true, text: {} }],
              },
            ],
          },
          {
            Ref: '@frames/team.templates.json#/connector/pager',
            Name: 'pager',
            Path: '@frames/team.templates.json',
            FrameId: null,
            Route: null,
            OwnerFrameId: '',
            Local: false,
            Error: null,
            Kind: 'connector',
            Description: 'Pages on-call',
            Parameters: null,
            Configure: null,
            Steps: [],
          },
        ],
      },
      block: {
        table: [
          {
            Ref: '@frames/hosts/cards.templates.json#/block/host_card',
            Name: 'host_card',
            Path: '@frames/hosts/cards.templates.json',
            FrameId: 'hosts',
            Route: 'hosts',
            OwnerFrameId: 'hosts',
            Local: false,
            Error: null,
            Kind: 'block',
            Description: 'A card for one host.',
            Parameters: {
              type: 'object',
              description: 'A card for one host.',
              properties: { host: { type: 'string' } },
            },
            Configure: { form: { fields: [{ key: 'params.host', title: 'host', text: {} }] } },
            Steps: [
              {
                title: 'Configure',
                description: "Set the template's parameters.",
                fields: [{ key: 'params.host', title: 'host', text: {} }],
              },
            ],
          },
          {
            Ref: '@frames/services/notify.templates.json#/block/banner',
            Name: 'banner',
            Path: '@frames/services/notify.templates.json',
            FrameId: 'services',
            Route: 'services',
            OwnerFrameId: 'services',
            Local: false,
            Error: null,
            Kind: 'block',
            Description: null,
            Parameters: null,
            Configure: null,
            Steps: [],
          },
        ],
      },
    });
  });

  test('returns an authored configure, and an error row for one that misses a parameter', async () => {
    const store = (
      await createFrameFixture({
        ...FILES,
        '@frames/forms.templates.json': {
          templates: {
            workflows: {
              fixed: {
                partial: {
                  parameters: {
                    type: 'object',
                    properties: { threshold: { type: 'number', default: 2 } },
                  },
                  configure: {
                    form: {
                      fields: [
                        { key: 'params.threshold', title: 'Threshold', number: { minimum: 0 } },
                      ],
                    },
                  },
                  template: { execute: { threshold: { from: 'logs', value: 'count()' } } },
                },
              },
              broken: {
                partial: {
                  parameters: {
                    type: 'object',
                    properties: { service: { type: 'string' } },
                    required: ['service'],
                  },
                  configure: { form: { fields: [{ key: 'params.threshold', number: {} }] } },
                  template: { execute: { threshold: { from: 'logs', value: 'count()' } } },
                },
              },
            },
          },
        },
      })
    ).store();
    const rendered = await render(
      { '@expr/from_templates': { where: "Kind = 'workflow'" } },
      { store },
    );
    try {
      const result = rendered.current();
      expect(
        'table' in result
          ? result.table.map((row) => ({
              Name: row.Name,
              Configure: row.Configure,
              Error: row.Error,
            }))
          : result,
      ).toEqual([
        {
          Name: 'broken',
          Configure: { form: { fields: [{ key: 'params.threshold', number: {} }] } },
          Error:
            'Form field "params.threshold" does not name a template parameter.\nRequired template parameter "service" has no form field "params.service".',
        },
        {
          Name: 'fixed',
          Configure: {
            form: {
              fields: [{ key: 'params.threshold', title: 'Threshold', number: { minimum: 0 } }],
            },
          },
          Error: null,
        },
      ]);
    } finally {
      rendered.dispose();
    }
  });

  test('applies the owner filter and where', async () => {
    const store = (await createFrameFixture(TEMPLATE_FILES)).store();
    expect(
      await column({ '@expr/from_templates': { filter: { owner: 'subtree' } } }, 'Ref', {
        store,
        owner: 'services',
      }),
    ).toEqual([
      '@frames/services/notify.templates.json#/block/banner',
      '@frames/services/notify.templates.json#/connector/webhook',
    ]);
    expect(
      await column(
        { '@expr/from_templates': { where: "Kind = 'connector' AND Parameters IS NULL" } },
        'Name',
        { store },
      ),
    ).toEqual(['pager']);
  });
});

describe('plan: true on resources, connectors, and secrets', () => {
  test('fills Change from the planner of each catalog', async () => {
    const planned: unknown[] = [];
    const store = (
      await createFrameFixture({
        ...FILES,
        '@frames/services/slack.secret.json': {
          source: { env: { name: 'NOEMATA_SECRET_SLACK' } },
        },
      })
    ).store({
      planner: {
        plan: async (catalog, filter) => {
          planned.push({ catalog, owner: filter.owner });
          return {
            changes: new Map([
              ['@frames/services/checkout/acceleration.resources.json#pod_name', 'added'],
              ['@frames/services/team.connectors.json#page', 'modified'],
              ['@frames/services/slack.secret.json', 'added'],
            ]),
            errors: [],
          };
        },
      },
    });
    const rows = async (expression: string, plan: boolean) => {
      const rendered = await render(
        { [expression]: { filter: { owner: 'subtree' }, plan } },
        { store, owner: 'services' },
      );
      try {
        const current = rendered.current();
        return 'table' in current
          ? current.table.map(({ Name, Change }) => ({ Name, Change }))
          : current;
      } finally {
        rendered.dispose();
      }
    };
    expect({
      resources: await rows('@expr/from_resources', true),
      connectors: await rows('@expr/from_connectors', true),
      secrets: await rows('@expr/from_secrets', true),
      unplanned: await rows('@expr/from_connectors', false),
      planned,
    }).toEqual({
      resources: [{ Name: 'pod_name', Change: 'added' }],
      connectors: [
        { Name: 'notify', Change: null },
        { Name: 'page', Change: 'modified' },
      ],
      secrets: [{ Name: 'slack', Change: 'added' }],
      unplanned: [
        { Name: 'notify', Change: null },
        { Name: 'page', Change: null },
      ],
      planned: [
        { catalog: 'resources', owner: { frameId: 'services', scope: 'subtree' } },
        { catalog: 'connectors', owner: { frameId: 'services', scope: 'subtree' } },
        { catalog: 'secrets', owner: { frameId: 'services', scope: 'subtree' } },
      ],
    });
  });

  test('keeps the rows of a file the plan cannot compare, with Error set', async () => {
    const store = (await createFrameFixture(FILES)).store({
      planner: {
        plan: async () => ({
          changes: new Map(),
          errors: [
            {
              path: '@frames/services/team.connectors.json',
              error: new Error('served revision: Invalid JSON'),
            },
          ],
        }),
      },
    });
    const rendered = await render(
      { '@expr/from_connectors': { filter: { owner: 'subtree' }, plan: true } },
      { store, owner: 'services' },
    );
    try {
      const current = rendered.current();
      expect(
        'table' in current
          ? current.table.map(({ Ref, Change, Error }) => ({ Ref, Change, Error }))
          : current,
      ).toEqual([
        {
          Ref: '@frames/services/{ServiceName}/owner.connectors.json#notify',
          Change: null,
          Error: null,
        },
        {
          Ref: '@frames/services/team.connectors.json#page',
          Change: null,
          Error: 'served revision: Invalid JSON',
        },
      ]);
    } finally {
      rendered.dispose();
    }
  });
});

describe('authored errors of where, order_by, and limit', () => {
  const unknownWhere = { '@expr/from_workflows': { where: { '@expr/unknown': null } } };

  test('throw from set without a subscriber when the runtime is available', async () => {
    const { env, context } = await createInstanceEnv(['@expr/from_workflows']);
    context.set(FrameRuntimeContext, new BehaviorSubject<FrameRuntime>(createMockFrameRuntime()));
    const slot = new ExpressionSlot(env);
    let thrown: unknown = null;
    try {
      slot.set(unknownWhere);
    } catch (error) {
      thrown = error;
    }
    expect(innermostErrorMessage(thrown)).toBe('No factory registered for type "@expr/unknown"');
    slot.dispose();
  });
});
