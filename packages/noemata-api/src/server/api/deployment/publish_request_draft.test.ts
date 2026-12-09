import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createValidatorFromSchema } from '@noemata/tinyschema';
import {
  publishResponseSchema,
  type PublishOptions,
} from '@noemata/specs/api/deployment/deployment_specs.ts';
import { resourceChecksOf } from '@noemata/frames/shared/db/resources/check_resources.ts';
import { clickhouseSQLDriver } from '@noemata/clickhouse/shared/db/clickhouse_sql_driver.ts';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import { statusCredentialClient } from '@noemata/secrets/shared/testing/status_credential_client.ts';
import { TableAdoptionRequiredError } from '@noemata/clickhouse/shared/db/resources/resource_install_errors.ts';
import { publishRequestDraft, type PublishRequestDraftOptions } from './publish_request_draft.ts';
import {
  CHECK_WORKFLOW,
  createDraftFixture,
  PAGE,
  type DraftFixture,
} from './testing/draft_fixture.ts';

describe('publishRequestDraft', () => {
  let fixture: DraftFixture;

  beforeEach(async () => {
    fixture = await createDraftFixture();
  });
  afterEach(async () => {
    await fixture.dispose();
  });

  function publish(
    body: PublishOptions,
    resources: PublishRequestDraftOptions['resources'] = null,
  ) {
    const { draft, history, workflowStore, lifetime } = fixture;
    return publishRequestDraft({
      layers: { draft, history },
      body,
      author: { name: 'jane', username: 'jane' },
      noemataVersion: '1.2.3',
      resources,
      resourceChecks: resourceChecksOf(clickhouseSQLDriver, 'noemata'),
      credentials: statusCredentialClient(async (declarations) =>
        declarations.map(() => 'unavailable'),
      ),
      workflowStore,
      logger: SILENT_LOGGER,
      signal: lifetime.signal,
    });
  }

  it('plans resources and workflow changes in a dry run without installing', async () => {
    const { history, lifetime } = fixture;
    await fixture.put('@frames/check.workflows.json', CHECK_WORKFLOW);
    const installer = fixture.installer();
    const plan = vi.spyOn(installer, 'plan').mockResolvedValue({
      tables: [
        {
          table: 'default.logs',
          steps: [
            {
              resource: 'index',
              metadata: {
                sql: 'ALTER TABLE logs ADD INDEX example',
                description: 'Add index',
                grants: [],
              },
            },
          ],
          changes: [{ resource: 'index', kind: 'index', name: 'example', change: 'create' }],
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
    });
    vi.spyOn(installer, 'retiring').mockResolvedValue([
      { rollup: { table: 'default.logs', name: 'old', declaration: 'old' } },
    ]);
    const install = vi.spyOn(installer, 'install');
    const acquire = vi.fn(() => Promise.reject(new Error('A dry run must not acquire a lock')));
    const before = await history.headID(lifetime.signal);
    const result = await publish({ dry_run: true }, { installer, lock: { acquire } });
    expect(result).toMatchObject({
      outcome: 'planned',
      issues: [
        {
          path: '@frames/check.workflows.json',
          severity: 'warning',
          message: 'This file has no `$schema` key. Publishing adds it.',
        },
      ],
      resources: {
        tables: [
          {
            table: 'default.logs',
            steps: [
              {
                resource: 'index',
                kind: 'metadata',
                description: 'Add index',
                phase: 'install',
                grants: [],
              },
            ],
          },
        ],
        retiring: [{ kind: 'rollup', table: 'default.logs', name: 'old' }],
        refusals: [],
        notices: [],
        releases: [],
      },
      workflows: {
        changes: [
          {
            ref: '@frames/check.workflows.json#check',
            path: '@frames/check.workflows.json',
            name: 'check',
            title: 'Check',
            kind: 'added',
            scheduling: 'enabled',
            retires: null,
          },
        ],
        issues: [],
      },
    });
    expect(plan).toHaveBeenCalledOnce();
    expect(install).not.toHaveBeenCalled();
    expect(acquire).not.toHaveBeenCalled();
    expect(await history.headID(lifetime.signal)).toBe(before);
    expect(
      createValidatorFromSchema(publishResponseSchema).validate(JSON.parse(JSON.stringify(result)))
        .valid,
    ).toBe(true);
  });

  it('refuses a plan that adopts a table, in a dry run too, without installing or moving the head', async () => {
    const { history, lifetime } = fixture;
    await fixture.put(PAGE, '# Notes, edited');
    const installer = fixture.installer();
    vi.spyOn(installer, 'plan').mockResolvedValue({
      tables: [],
      refusals: [],
      notices: [],
      releases: [],
      adoptions: [
        {
          table: 'default.otel_logs',
          resource: 'otel.resources.json#otel_logs',
          replacedComment: null,
        },
      ],
      async: new Set(),
      objects: new Set(),
      declared: new Map(),
      context: { deployment: 'noemata', tables: new Map(), declarations: new Map() },
    });
    vi.spyOn(installer, 'retiring').mockResolvedValue([]);
    const install = vi.spyOn(installer, 'install');
    const before = await history.headID(lifetime.signal);
    const lock = {
      acquire: async (signal: AbortSignal) => ({ signal, release: async () => {} }),
    };
    for (const body of [{ dry_run: true }, {}]) {
      await expect(publish(body, { installer, lock })).rejects.toSatisfy(
        TableAdoptionRequiredError.is,
      );
    }
    expect(install).not.toHaveBeenCalled();
    expect(await history.headID(lifetime.signal)).toBe(before);
    const approved = await publish({ dry_run: true, adopt_tables: true }, { installer, lock });
    expect(approved.outcome).toBe('planned');
  });

  it('publishes the draft with the defaults of noemata publish and excludes the project config', async () => {
    const { history, lifetime } = fixture;
    await Promise.all([
      fixture.put(PAGE, '# Notes, edited'),
      fixture.put('noemata.json', '{"fs":{"local":{}}}'),
      fixture.put('config/server/server.overrides.yml', 'api: {}'),
    ]);
    const served = await history.snapshot(lifetime.signal);
    const response = await publish({});
    expect(response).toMatchObject({
      outcome: 'published',
      served: { id: served.revision!.id, generation: 0 },
      published: { generation: 1 },
      changes: [{ path: PAGE, kind: 'modified' }],
      conflicts: [],
      behind: [],
      issues: [],
    });
    const revision = await history.revision(response.published!.id, lifetime.signal);
    expect(revision).toMatchObject({
      message: 'Publish',
      author: { name: 'jane', username: 'jane' },
      noemata_version: '1.2.3',
      generation: 1,
      parent: served.revision!.id,
    });
    // The draft has no changes left. `published` is `null`, and `served` is the
    // revision published above.
    expect(await publish({ message: 'Again' })).toMatchObject({
      outcome: 'unchanged',
      served: { id: revision.id, generation: 1 },
      published: null,
    });
  });

  it('validates a dry run without moving the head or settling the draft', async () => {
    const { draft, history, lifetime } = fixture;
    await fixture.put(PAGE, '# Previewed edit');
    const before = {
      head: await history.headID(lifetime.signal),
      bases: Object.fromEntries(await draft.bases(lifetime.signal)),
    };
    const dryRun = await publish({ dry_run: true });
    expect(dryRun).toMatchObject({
      outcome: 'planned',
      published: null,
      changes: [{ path: PAGE, kind: 'modified' }],
      issues: [],
    });
    expect({
      head: await history.headID(lifetime.signal),
      bases: Object.fromEntries(await draft.bases(lifetime.signal)),
    }).toEqual(before);
    expect(await publish({})).toMatchObject({ outcome: 'published', changes: dryRun.changes });
  });

  it('refuses a revision whose shared files reference the local files of the draft', async () => {
    const { history, lifetime } = fixture;
    const frame = JSON.stringify({ view: { tables: {} } });
    const page = (block: unknown) => JSON.stringify({ title: 'Page', page: block });
    await Promise.all([
      fixture.put('@frames/ben.local/index.frame.json', frame),
      fixture.put('@frames/+/details/index.frame.json', frame),
      fixture.put('@frames/embeds/index.frame.json', frame),
      fixture.put(
        '@frames/embeds/index.page.json',
        page({ '@block/context': { frame: 'ben.local', '@block/md': 'borrowed' } }),
      ),
      fixture.put('@frames/links/index.frame.json', frame),
      fixture.put(
        '@frames/links/index.page.json',
        page({ '@block/link': { frame_id: 'ben.local/+/details' } }),
      ),
      fixture.put(
        '@frames/imports/index.frame.json',
        JSON.stringify({ view: { imports: { 'ben.local': { tables: [] } }, tables: {} } }),
      ),
    ]);
    const refused = await publish({});
    const dependency = (target: string) => `references machine-local dependency "${target}"`;
    expect({
      outcome: refused.outcome,
      issues: Object.fromEntries(
        ['embeds', 'links', 'imports'].map((frame) => [
          frame,
          refused.issues.some(
            (issue) =>
              issue.target === frame &&
              issue.message.includes(
                dependency(frame === 'links' ? 'ben.local/+/details' : 'ben.local'),
              ),
          ),
        ]),
      ),
    }).toEqual({ outcome: 'invalid', issues: { embeds: true, links: true, imports: true } });
    expect(await history.headID(lifetime.signal)).toBe(refused.served.id);
  });

  it('reports the validation errors of an invalid revision, in a dry run too', async () => {
    const { history, lifetime } = fixture;
    await fixture.put('@frames/broken.frame.json', '{ not json');
    const refused = await publish({});
    const dryRun = await publish({ dry_run: true });
    const findings = (issues: typeof refused.issues) =>
      new Set(issues.map(({ target, severity, state }) => `${target} ${severity} ${state}`));
    expect({
      refused: { outcome: refused.outcome, issues: findings(refused.issues) },
      dryRun: { outcome: dryRun.outcome, issues: findings(dryRun.issues) },
    }).toEqual({
      refused: { outcome: 'invalid', issues: new Set(['broken error null']) },
      dryRun: { outcome: 'invalid', issues: new Set(['broken error null']) },
    });
    expect(await history.headID(lifetime.signal)).toBe(refused.served.id);
  });

  it('refuses a draft with an unresolved conflict, in a dry run too', async () => {
    await fixture.put(PAGE, '# Notes, mine');
    await fixture.publishElsewhere(PAGE, '# Notes, theirs');
    const refused = await publish({});
    const dryRun = await publish({ dry_run: true });
    expect({ refused, dryRun }).toMatchObject({
      refused: {
        outcome: 'conflicted',
        conflicts: [{ path: PAGE, kind: 'both-edited' }],
        changes: [],
        workflows: null,
        issues: [],
      },
      dryRun: { outcome: 'conflicted', conflicts: [{ path: PAGE, kind: 'both-edited' }] },
    });
  });
});
