import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockDBEngine } from '@noemata/frames/shared/blocks/nodes/testing/create_mock_db_runtime.ts';
import { resourceChecksOf } from '@noemata/frames/shared/db/resources/check_resources.ts';
import { clickhouseSQLDriver } from '@noemata/clickhouse/shared/db/clickhouse_sql_driver.ts';
import type { ValidationUpdateDTO } from '@noemata/specs/api/deployment/deployment_specs.ts';
import { statusCredentialClient } from '@noemata/secrets/shared/testing/status_credential_client.ts';
import { checkRequestDraft } from './check_request_draft.ts';
import { createDraftFixture, PAGE, type DraftFixture } from './testing/draft_fixture.ts';

const FRAME = JSON.stringify({ $schema: '../.data/schemas/frame.json', view: { tables: {} } });

describe('checkRequestDraft', () => {
  let fixture: DraftFixture;
  const openEngine = vi.fn(async () => createMockDBEngine());

  beforeEach(async () => {
    fixture = await createDraftFixture();
    openEngine.mockClear();
  });
  afterEach(async () => {
    await fixture.dispose();
  });

  function check(online: boolean) {
    const { draft, history, lifetime } = fixture;
    const updates: ValidationUpdateDTO[] = [];
    const result = checkRequestDraft({
      layers: { draft, history },
      openEngine,
      online,
      resourceChecks: resourceChecksOf(clickhouseSQLDriver, 'noemata'),
      credentials: statusCredentialClient(async (declarations) =>
        declarations.map(() => 'unavailable'),
      ),
      onUpdate: (update) => updates.push(update),
      signal: lifetime.signal,
    });
    return result.then((response) => ({ response, updates }));
  }

  it('validates the draft statically without opening an engine', async () => {
    await fixture.put('@frames/broken.frame.json', '{ not json');
    const { response, updates } = await check(false);
    expect({
      ok: response.ok,
      issues: response.issues.map(
        ({ target, severity, state }) => `${target} ${severity} ${state}`,
      ),
      updates,
    }).toEqual({ ok: false, issues: ['broken error null'], updates: [] });
    expect(openEngine).not.toHaveBeenCalled();
  });

  it('renders each frame after a clean static validation and reports progress', async () => {
    await fixture.put('@frames/clean.frame.json', FRAME);
    const { response, updates } = await check(true);
    expect({ ok: response.ok, issues: response.issues, updates }).toEqual({
      ok: true,
      issues: [],
      updates: [
        { validated: { issues: [] } },
        { progress: { target: 'clean', state: 'default', index: 1, total: 1, failed: 0 } },
      ],
    });
    expect(openEngine).toHaveBeenCalledOnce();
  });

  it('reports render failures of a frame state with the state and no engine for static errors', async () => {
    openEngine.mockResolvedValueOnce(
      createMockDBEngine({
        query: async () => {
          throw new Error('query denied');
        },
      }),
    );
    await Promise.all([
      fixture.put('@frames/query.frame.json', FRAME),
      fixture.put(
        '@frames/query.page.json',
        JSON.stringify({
          $schema: '../.data/schemas/page.json',
          title: 'Query',
          page: {
            '@block/context': {
              extend: { rows: { '@expr/query': 'SELECT 1 AS n' } },
              block: { '@block/stat': { title: 'n', value: { '@expr/get': 'rows' } } },
            },
          },
        }),
      ),
    ]);
    const { response } = await check(true);
    expect(response).toMatchObject({
      ok: false,
      issues: [
        {
          target: 'query',
          severity: 'error',
          state: 'default',
          message: expect.stringContaining('query denied'),
        },
      ],
    });
  });

  it("validates the draft's version of a conflicting path", async () => {
    const { history, lifetime } = fixture;
    await fixture.put(PAGE, '# Notes, mine');
    await fixture.publishElsewhere(PAGE, '# Notes, theirs');
    const before = await history.headID(lifetime.signal);
    const { response } = await check(false);
    expect(response).toEqual({ ok: true, issues: [] });
    expect(await history.headID(lifetime.signal)).toBe(before);
  });
});
