import { beforeEach, expect, it, vi } from 'vitest';
import { UnsupportedResourcesError } from '@noemata/clickhouse/shared/db/resources/resource_install_errors.ts';
import { createMemoryFrameStore } from '@noemata/frames/shared/testing/frame_fixture.ts';
import { ServerLoggerProvider } from '@noemata/telemetry/server';
import { statusCredentialClient } from '@noemata/secrets/shared/testing/status_credential_client.ts';
import { createMockDBEngine } from '@noemata/frames/shared/blocks/nodes/testing/create_mock_db_runtime.ts';
import { selectAffectedFrames } from '../checks/selection.ts';
import { defaultTestConfiguration } from './configuration.ts';
import { NO_DECLARED_TABLES, type DeclaredTableComparison } from './declared_tables.ts';
import { testAffectedFrames } from './test_affected.ts';
import {
  runFramePhase,
  runWorkflowPhase,
  runGuidePhase,
  withTestEngine,
  type TestSession,
} from './run_tests.ts';

vi.mock('../checks/selection.ts', () => ({ selectAffectedFrames: vi.fn() }));
vi.mock(import('./run_tests.ts'), async (importOriginal) => ({
  ...(await importOriginal()),
  withTestEngine: vi.fn(),
  runFramePhase: vi.fn(),
  runWorkflowPhase: vi.fn(),
  runGuidePhase: vi.fn(),
}));
beforeEach(() => vi.clearAllMocks());

async function check(concurrency = 1): Promise<Awaited<ReturnType<typeof testAffectedFrames>>> {
  const lifetime = new AbortController();
  try {
    return await testAffectedFrames({
      project: {
        name: 'project',
        dir: '/project',
        config: { fs: { local: {} } },
        local: {},
        worktreeName: null,
      },
      fileInputs: ['@frames/index.frame.json'],
      cwd: '/project',
      credentials: statusCredentialClient(async (declarations) =>
        declarations.map(() => 'unavailable' as const),
      ),
      signal: lifetime.signal,
      logger: new ServerLoggerProvider({ format: 'json' }).get(),
      ...defaultTestConfiguration(),
      concurrency,
    });
  } finally {
    lifetime.abort();
  }
}

/**
 * Makes `withTestEngine` run the phases with a mock engine, the store it is
 * given, and `tables` as the comparison with the database.
 */
function openSession(tables: DeclaredTableComparison): void {
  vi.mocked(withTestEngine).mockImplementation(async (_project, _logger, store, run) => {
    const lifetime = new AbortController();
    try {
      const session: TestSession = {
        dbEngine: createMockDBEngine(),
        signal: lifetime.signal,
        checkCredential: async () => {},
        store,
        tables,
      };
      return await run(session);
    } finally {
      lifetime.abort();
    }
  });
}

/** Makes every phase pass without an outcome. */
function passPhases(): void {
  vi.mocked(runFramePhase).mockResolvedValue({
    ok: true,
    report: { ok: true, outcomes: [], unhandledErrors: [] },
  });
  vi.mocked(runWorkflowPhase).mockResolvedValue({ ok: true, outcomes: [], loadErrors: new Map() });
  vi.mocked(runGuidePhase).mockResolvedValue({ ok: true, outcomes: [], unhandledErrors: [] });
}

it.each([{ noMatch: {} }, { noFrames: {} }])(
  'does not open the backend for an empty selection: %j',
  async (selection) => {
    vi.mocked(selectAffectedFrames).mockResolvedValue(selection);
    expect(await check()).toEqual(selection);
    expect(withTestEngine).not.toHaveBeenCalled();
  },
);

it('returns static errors before opening a test engine', async () => {
  const store = await createMemoryFrameStore({
    '@frames/index.frame.json': '{"view":{"tables":{}},"unexpected":true}',
  });
  vi.mocked(selectAffectedFrames).mockResolvedValue({
    selected: { store, only: new Set(['@frames/index.frame.json']) },
  });
  const result = await check();
  expect(result).toMatchObject({
    completed: {
      validation: {
        errors: [
          {
            path: '@frames/index.frame.json',
            line: 1,
            column: 1,
            message: 'Unexpected property "unexpected"',
          },
        ],
        warnings: [],
      },
      tests: { errors: [] },
    },
  });
  expect(withTestEngine).not.toHaveBeenCalled();
});

it('validates the affected files before opening a test engine', async () => {
  const store = await createMemoryFrameStore({
    '@frames/index.frame.json': { view: { tables: {} } },
  });
  const validate = vi.spyOn(store, 'validateAll');
  const only = new Set(['@frames/index.frame.json']);
  vi.mocked(selectAffectedFrames).mockResolvedValue({
    selected: { store, only },
  });
  vi.mocked(withTestEngine).mockResolvedValue({ completed: { errors: [], warnings: [] } });
  expect(await check()).toEqual({ completed: { errors: [], warnings: [] } });
  expect(validate).toHaveBeenCalledWith({ only });
  expect(validate.mock.invocationCallOrder[0]).toBeLessThan(
    vi.mocked(withTestEngine).mock.invocationCallOrder[0]!,
  );
});

it.each([1, 4])(
  'passes concurrency %i to every phase and retains suite errors',
  async (concurrency) => {
    const store = await createMemoryFrameStore({
      '@frames/index.frame.json': { view: { tables: {} } },
    });
    vi.mocked(selectAffectedFrames).mockResolvedValue({
      selected: { store, only: new Set(['@frames/index.frame.json']) },
    });
    openSession(NO_DECLARED_TABLES);
    vi.mocked(runFramePhase).mockResolvedValue({
      ok: true,
      report: { ok: false, outcomes: [], unhandledErrors: ['frame escape'] },
    });
    vi.mocked(runWorkflowPhase).mockResolvedValue({
      ok: true,
      outcomes: [],
      loadErrors: new Map(),
    });
    vi.mocked(runGuidePhase).mockResolvedValue({
      ok: false,
      outcomes: [],
      unhandledErrors: ['guide escape'],
    });
    expect(await check(concurrency)).toMatchObject({
      completed: {
        tests: {
          errors: [
            'Unhandled render error (source frame unknown): frame escape',
            'Unhandled render error (source frame unknown): guide escape',
          ],
        },
      },
    });
    expect([
      vi.mocked(runFramePhase).mock.calls[0]![2].concurrency,
      vi.mocked(runWorkflowPhase).mock.calls[0]![2].concurrency,
      vi.mocked(runGuidePhase).mock.calls[0]![2].concurrency,
    ]).toEqual([concurrency, concurrency, concurrency]);
  },
);

it('aborts with the message of publication when it would refuse a table entry', async () => {
  const store = await createMemoryFrameStore({
    '@frames/index.frame.json': { view: { tables: {} } },
  });
  vi.mocked(selectAffectedFrames).mockResolvedValue({
    selected: { store, only: new Set(['@frames/index.frame.json']) },
  });
  const refused = new UnsupportedResourcesError([
    {
      resource: '@frames/tables.resources.json#events',
      table: 'default.events',
      reason: 'The table has no column "region".',
      ownership: null,
    },
  ]);
  vi.mocked(withTestEngine).mockRejectedValue(refused);
  expect(await check()).toEqual({
    aborted: {
      reason:
        'The declared resources cannot be installed: @frames/tables.resources.json#events on default.events: The table has no column "region".',
    },
  });
  expect(runFramePhase).not.toHaveBeenCalled();
});

it('returns the notices and the pending tables of the comparison as test warnings', async () => {
  const store = await createMemoryFrameStore({
    '@frames/index.frame.json': { view: { tables: {} } },
  });
  vi.mocked(selectAffectedFrames).mockResolvedValue({
    selected: { store, only: new Set(['@frames/index.frame.json']) },
  });
  openSession({
    adoptions: [],
    notices: [
      {
        resource: '@frames/tables.resources.json#audit',
        table: 'default.audit',
        message: 'The table does not exist.',
      },
    ],
    pending: {
      entries: new Map([['@frames/tables.resources.json#events', { created: {} }]]),
      tables: [{ table: 'default.events', pending: { created: {} } }],
    },
  });
  passPhases();
  expect(await check()).toEqual({
    completed: {
      validation: { errors: [], warnings: [] },
      tests: {
        errors: [],
        warnings: [
          'default.audit (@frames/tables.resources.json#audit): The table does not exist.',
          'default.events: the table does not exist, and the next publication creates it. Queries read it as a table without rows.',
        ],
      },
    },
  });
  expect(vi.mocked(runFramePhase).mock.calls[0]![2].store).toBe(store);
});
