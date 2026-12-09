import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClickHouseResourceInstaller } from '@noemata/clickhouse/shared/db/resources/resource_installer.ts';
import { createValidatorFromSchema } from '@noemata/tinyschema';
import {
  previewResponseSchema,
  type PreviewOptions,
  type PreviewResponse,
} from '@noemata/specs/api/deployment/deployment_specs.ts';
import { resourceChecksOf } from '@noemata/frames/shared/db/resources/check_resources.ts';
import { clickhouseSQLDriver } from '@noemata/clickhouse/shared/db/clickhouse_sql_driver.ts';
import { DraftConflictsError } from '@noemata/deployment/publication/preview_errors.ts';
import { statusCredentialClient } from '@noemata/secrets/shared/testing/status_credential_client.ts';
import { previewRequestDraft } from './preview_request_draft.ts';
import {
  CHECK_WORKFLOW,
  createDraftFixture,
  PAGE,
  type DraftFixture,
} from './testing/draft_fixture.ts';

const FRAME = '@frames/logs/index.frame.json';
const RESOURCES = '@frames/logs/acceleration.resources.json';
const WORKFLOWS = '@frames/logs/checks.workflows.json';
const CONNECTORS = '@frames/team.connectors.json';
const SECRET = '@frames/team/api.secret.json';

const frame = (from: string) =>
  JSON.stringify({ view: { tables: { logs: { table: { from, timestamp: 'Timestamp' } } } } });
const resources = (expression: string) =>
  JSON.stringify({
    resources: { pod: { enabled: false, column: { table: 'logs', expression } } },
  });
const connectors = (entries: Record<string, string>) =>
  JSON.stringify({
    connectors: Object.fromEntries(
      Object.entries(entries).map(([name, description]) => [
        name,
        { enabled: true, description, execute: { '@expr/log': { message: description } } },
      ]),
    ),
  });
const secret = (name: string) => JSON.stringify({ source: { env: { name } } });
const workflows = (titles: Record<string, string>) =>
  JSON.stringify({
    workflows: Object.fromEntries(
      Object.entries(titles).map(([name, title]) => [
        name,
        { title, enabled: true, schedule: false, execute: { steps: [{ '@expr/literal': 1 }] } },
      ]),
    ),
  });

const SERVED = {
  [FRAME]: frame('otel_logs'),
  [RESOURCES]: resources("ResourceAttributes['k8s.pod.name']"),
  [WORKFLOWS]: workflows({ check: 'Check' }),
  [CONNECTORS]: connectors({ page: 'Pages the team', old: 'Unused' }),
  [SECRET]: secret('NOEMATA_SECRET_TOKEN'),
};

const OBJECT_KINDS = ['workflows', 'resources', 'connectors', 'secrets'] as const;

/** Each changed object, as `<kind> <object kind> <ref>`. */
const changesOf = (result: PreviewResponse) =>
  OBJECT_KINDS.flatMap((type) =>
    result.objects[type].map(({ kind, ref }) => `${kind} ${type} ${ref}`),
  );

describe('previewRequestDraft', () => {
  let fixture: DraftFixture;

  beforeEach(async () => {
    fixture = await createDraftFixture();
  });
  afterEach(async () => {
    await fixture.dispose();
  });

  function preview(body: PreviewOptions, installer: ClickHouseResourceInstaller | null = null) {
    const { draft, history, lifetime } = fixture;
    return previewRequestDraft({
      layers: { draft, history },
      body,
      author: { name: 'jane', username: 'jane' },
      noemataVersion: '1.2.3',
      resourceChecks: resourceChecksOf(clickhouseSQLDriver, 'noemata'),
      credentials: statusCredentialClient(async (declarations) =>
        declarations.map(() => 'unavailable'),
      ),
      installer,
      signal: lifetime.signal,
    });
  }

  it('compares the objects of each kind and validates the draft without writing', async () => {
    const { draft, history, lifetime } = fixture;
    await fixture.publish(SERVED);
    await Promise.all([
      fixture.put(RESOURCES, resources("ResourceAttributes['k8s.node.name']")),
      fixture.put(WORKFLOWS, workflows({ check: 'Check', nightly: 'Nightly' })),
      fixture.put(CONNECTORS, connectors({ page: 'Pages the team', call: 'Calls on-call' })),
      fixture.put(SECRET, secret('NOEMATA_SECRET_KEY')),
      fixture.put(PAGE, '# Previewed edit'),
    ]);
    const before = {
      head: await history.headID(lifetime.signal),
      bases: Object.fromEntries(await draft.bases(lifetime.signal)),
    };
    const result = await preview({});
    expect({
      objects: changesOf(result),
      unresolved: result.unresolved,
      errors: result.issues?.filter(({ severity }) => severity === 'error'),
    }).toEqual({
      objects: [
        `added workflows ${WORKFLOWS}#nightly`,
        `modified resources ${RESOURCES}#pod`,
        `added connectors ${CONNECTORS}#call`,
        `deleted connectors ${CONNECTORS}#old`,
        `modified secrets ${SECRET}`,
      ],
      unresolved: [],
      errors: [],
    });
    expect(
      result.objects.connectors.map(({ served_key, proposed_key }) => [
        served_key === null,
        proposed_key === null,
      ]),
    ).toEqual([
      [true, false],
      [false, true],
    ]);
    expect({
      head: await history.headID(lifetime.signal),
      bases: Object.fromEntries(await draft.bases(lifetime.signal)),
    }).toEqual(before);
    expect(
      createValidatorFromSchema(previewResponseSchema).validate(JSON.parse(JSON.stringify(result)))
        .valid,
    ).toBe(true);
  });

  it('marks workflows and resources modified after a host view change with both selection modes', async () => {
    await fixture.publish(SERVED);
    await fixture.put(FRAME, frame('otel_logs_v2'));
    const expected = [
      `modified workflows ${WORKFLOWS}#check`,
      `modified resources ${RESOURCES}#pod`,
    ];
    expect({
      all: changesOf(await preview({ validate: false })),
      changed: changesOf(await preview({ changed: true, validate: false })),
    }).toEqual({ all: expected, changed: expected });
  });

  it('returns both materialized definitions of a modified workflow, with the host view as JSON', async () => {
    await fixture.publish(SERVED);
    await fixture.put(FRAME, frame('otel_logs_v2'));
    const [workflow] = (await preview({ validate: false })).objects.workflows;
    const served = JSON.parse(workflow?.definitions?.served ?? 'null');
    const proposed = JSON.parse(workflow?.definitions?.proposed ?? 'null');
    expect({
      sameDefinition: JSON.stringify(proposed.definition) === JSON.stringify(served.definition),
      servedReadsV2: JSON.stringify(served.view).includes('otel_logs_v2'),
      proposedReadsV2: JSON.stringify(proposed.view).includes('otel_logs_v2'),
      indented: workflow?.definitions?.proposed.startsWith('{\n  "definition"'),
    }).toEqual({
      sameDefinition: true,
      servedReadsV2: false,
      proposedReadsV2: true,
      indented: true,
    });
  });

  it('reports no validation with validate: false', async () => {
    await fixture.put(WORKFLOWS, CHECK_WORKFLOW);
    expect((await preview({ validate: false })).issues).toBeNull();
  });

  it('reports a changed file that is not valid JSON as unresolved and invalid', async () => {
    const broken = '@frames/broken.workflows.json';
    await fixture.put(broken, '{ not json');
    const result = await preview({});
    expect({
      unresolved: result.unresolved.map(({ revision, kind, path }) => ({ revision, kind, path })),
      invalid: [...new Set(result.issues?.map(({ path }) => path))],
    }).toEqual({
      unresolved: [{ revision: 'proposed', kind: 'workflows', path: broken }],
      invalid: [broken],
    });
  });

  it('fails when the draft has conflicts', async () => {
    await fixture.put(PAGE, '# Notes, mine');
    await fixture.publishElsewhere(PAGE, '# Notes, theirs');
    await expect(preview({})).rejects.toSatisfy(
      (error) => DraftConflictsError.is(error) && error.paths.join() === PAGE,
    );
  });

  it('treats an override that repeats the served values as no change', async () => {
    await fixture.publish({ [WORKFLOWS]: workflows({ check: 'Check' }) });
    await fixture.put(
      '@frames/logs/checks.workflows.overrides.json',
      JSON.stringify({ workflows: { check: { enabled: true } } }),
    );
    expect(changesOf(await preview({ validate: false }))).toEqual([]);
  });

  it('reports each table that a publication would adopt with its steps', async () => {
    const entry = '@frames/logs/tables.resources.json#otel_logs';
    await fixture.put(FRAME, frame('otel_logs'));
    await fixture.put(
      '@frames/logs/tables.resources.json',
      JSON.stringify({
        resources: {
          otel_logs: {
            enabled: true,
            table: {
              managed: true,
              columns: { Body: { type: 'String' } },
              engine: { merge_tree: {} },
              order_by: ['Body'],
            },
          },
        },
      }),
    );
    const installer = fixture.installer();
    const statement = (sql: string) => ({ sql, description: sql, grants: [] });
    vi.spyOn(installer, 'planTables').mockResolvedValue({
      tables: [
        {
          table: 'default.otel_logs',
          steps: [
            { resource: entry, metadata: statement('ALTER TABLE otel_logs MODIFY COMMENT') },
            { resource: entry, metadata: statement('ALTER TABLE otel_logs ADD COLUMN Body') },
          ],
          changes: [],
          columns: null,
          creates: false,
          adds: null,
        },
      ],
      pending: { entries: new Map(), tables: [] },
      refusals: [],
      notices: [],
      releases: [],
      adoptions: [
        { table: 'default.otel_logs', resource: entry, replacedComment: 'Exporter table' },
      ],
    });
    const { tables } = await preview({ validate: false }, installer);
    expect(tables).toEqual({
      refusals: [],
      notices: [],
      steps: [
        {
          resource: entry,
          table: 'default.otel_logs',
          description: 'ALTER TABLE otel_logs MODIFY COMMENT',
        },
        {
          resource: entry,
          table: 'default.otel_logs',
          description: 'ALTER TABLE otel_logs ADD COLUMN Body',
        },
      ],
      adoptions: [
        { resource: entry, table: 'default.otel_logs', replaced_comment: 'Exporter table' },
      ],
      releases: [],
    });
  });

  it('compares only the objects of the files the preview selects', async () => {
    await Promise.all([
      fixture.put('@frames/check.workflows.json', CHECK_WORKFLOW),
      fixture.put('@frames/other/other.workflows.json', CHECK_WORKFLOW.replace('Check', 'Other')),
    ]);
    const result = await preview({ paths: ['@frames/other/**'], validate: false });
    expect(changesOf(result)).toEqual(['added workflows @frames/other/other.workflows.json#check']);
  });

  it('marks a resource modified when a view scalar its expression names changes', async () => {
    const scalarFrame = (expression: string) =>
      JSON.stringify({
        view: {
          tables: {
            logs: {
              table: { from: 'otel_logs', timestamp: 'Timestamp', with: { Pod: expression } },
            },
          },
        },
      });
    await fixture.publish({
      [FRAME]: scalarFrame("ResourceAttributes['k8s.pod.name']"),
      [RESOURCES]: resources('Pod'),
    });
    await fixture.put(FRAME, scalarFrame("ResourceAttributes['k8s.node.name']"));
    expect(changesOf(await preview({ validate: false }))).toEqual([
      `modified resources ${RESOURCES}#pod`,
    ]);
  });

  it('marks a workflow modified when its template changes, with changed', async () => {
    const template = '@frames/library.templates.json';
    const library = (value: number) =>
      JSON.stringify({
        templates: {
          workflows: { check: { reference: { execute: { steps: [{ '@expr/literal': value }] } } } },
        },
      });
    await fixture.publish({
      [template]: library(1),
      [WORKFLOWS]: JSON.stringify({
        workflows: {
          check: { title: 'Check', enabled: true, schedule: false, use: `${template}#check` },
        },
      }),
    });
    await fixture.put(template, library(2));
    expect(changesOf(await preview({ changed: true, validate: false }))).toEqual([
      `modified workflows ${WORKFLOWS}#check`,
    ]);
  });

  it('reads only the files of the requested kinds', async () => {
    await fixture.publish(SERVED);
    await Promise.all([
      fixture.put(SECRET, secret('NOEMATA_SECRET_KEY')),
      fixture.put(
        WORKFLOWS,
        JSON.stringify({
          workflows: {
            check: {
              title: 'Check',
              enabled: true,
              schedule: false,
              use: '@frames/missing.templates.json#check',
            },
          },
        }),
      ),
    ]);
    const result = await preview({ kinds: ['secrets'] });
    expect({
      objects: changesOf(result),
      unresolved: result.unresolved,
      issues: result.issues?.map(({ path }) => path),
    }).toEqual({ objects: [`modified secrets ${SECRET}`], unresolved: [], issues: [] });
  });

  it.each([
    {
      name: 'after the opening entries map',
      cut: (text: string) => text.slice(0, text.indexOf('{', 1) + 1),
    },
    { name: 'without the final brace', cut: (text: string) => text.slice(0, -1) },
  ])(
    'reports truncated resources, connectors, and secret files $name as unresolved',
    async ({ cut }) => {
      await fixture.publish(SERVED);
      await Promise.all(
        ([RESOURCES, CONNECTORS, SECRET] as const).map((path) =>
          fixture.put(path, cut(SERVED[path])),
        ),
      );
      const result = await preview({ validate: false });
      expect({
        objects: changesOf(result),
        unresolved: result.unresolved.map(({ revision, kind, path }) => ({ revision, kind, path })),
      }).toEqual({
        objects: [],
        unresolved: [
          { revision: 'proposed', kind: 'resources', path: RESOURCES },
          { revision: 'proposed', kind: 'connectors', path: CONNECTORS },
          { revision: 'proposed', kind: 'secrets', path: SECRET },
        ],
      });
    },
  );

  it('reports a secret declaration without a source as unresolved and invalid', async () => {
    await fixture.publish(SERVED);
    await fixture.put(SECRET, JSON.stringify({ description: 'Missing source' }));
    const result = await preview({});
    expect({
      objects: changesOf(result),
      unresolved: result.unresolved.map(({ revision, kind, path }) => ({ revision, kind, path })),
      invalid: [...new Set(result.issues?.map(({ path }) => path))],
    }).toEqual({
      objects: [],
      unresolved: [{ revision: 'proposed', kind: 'secrets', path: SECRET }],
      invalid: [SECRET],
    });
  });

  it('reports a resources file whose entry does not resolve as unresolved, not as a deletion', async () => {
    await fixture.publish(SERVED);
    await fixture.put(
      RESOURCES,
      JSON.stringify({ resources: { pod: { use: '@frames/missing.templates.json#pod' } } }),
    );
    const result = await preview({ validate: false });
    expect({
      objects: changesOf(result),
      unresolved: result.unresolved.map(({ revision, kind, path }) => ({ revision, kind, path })),
    }).toEqual({
      objects: [],
      unresolved: [{ revision: 'proposed', kind: 'resources', path: RESOURCES }],
    });
  });

  it('validates only the files the preview selects', async () => {
    await Promise.all([
      fixture.put('@frames/other/other.workflows.json', CHECK_WORKFLOW.replace('Check', 'Other')),
      fixture.put(
        '@frames/broken.workflows.json',
        JSON.stringify({ workflows: { broken: { title: 'Broken' } } }),
      ),
    ]);
    const result = await preview({ paths: ['@frames/other/**'] });
    expect(result.issues?.filter(({ severity }) => severity === 'error')).toEqual([]);
  });

  it('reports an overlay without its base file under a path filter', async () => {
    const overlay = '@frames/logs/missing.resources.overrides.json';
    await fixture.put(overlay, JSON.stringify({ resources: {} }));
    const result = await preview({ paths: ['@frames/**'] });
    expect([...new Set(result.issues?.map(({ path }) => path))]).toEqual([overlay]);
  });
});
