import { parseArgs } from 'node:util';
import * as clack from '@clack/prompts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ParsedArgs,
  RunCallback,
  RunConfig,
  RunOptionsConfig,
} from '@noemata/app-bootstrap/types.ts';
import {
  applyDraftUpdate,
  planDraftUpdate,
  resolveDraftPaths,
  type DraftUpdatePlan,
} from '@noemata/cwd/deployment/draft_update';
import type { DeploymentRevision } from '@noemata/cwd/deployment/revision';
import { SERVED_SCHEMA_VERSIONS } from '@noemata/cwd/deployment/schema_version';
import { GracefulExitError } from '@noemata/std/graceful_exit_error.ts';
import { ServerLoggerProvider } from '@noemata/telemetry/server';
import { promptResolutions } from '../checkout/prompt_resolutions.ts';
import { resolveProject } from '../project/resolve_project.ts';
import { runFetch } from './command.ts';

const inputs = vi.hoisted(() => ({ argv: [] as string[] }));

vi.mock('@noemata/app-bootstrap/run.ts', () => ({
  run: async <O extends RunOptionsConfig>(callback: RunCallback<O>, config: RunConfig<O>) => {
    const parsed = parseArgs({
      args: inputs.argv,
      options: { debug: { type: 'boolean' }, trace: { type: 'boolean' }, ...config.options },
    });
    // parseArgs returns a broad union; these values were parsed with the callback's option schema.
    const args = {
      values: { debug: false, trace: false, silent: false, help: false, ...parsed.values },
      positionals: parsed.positionals,
    } as ParsedArgs<O>;
    const lifetime = new AbortController();
    try {
      await callback({
        args,
        logger: new ServerLoggerProvider({ format: 'json' }).get(),
        resourceAttributes: null,
        signal: lifetime.signal,
        development: null,
      });
    } finally {
      lifetime.abort();
    }
  },
}));
vi.mock('@clack/prompts', () => ({
  intro: vi.fn(),
  outro: vi.fn(),
  isCancel: () => false,
  log: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), step: vi.fn(), success: vi.fn() },
}));
vi.mock('../project/resolve_project.ts', () => ({ resolveProject: vi.fn() }));
vi.mock('../project/db/project_db.ts', () => ({
  withProjectDB: (_options: unknown, fn: (db: object) => Promise<unknown>) => fn({}),
}));
vi.mock('../project/deployment/with_project_deployment.ts', () => ({
  withProjectDeployment: (_options: unknown, fn: (deployment: object) => Promise<unknown>) =>
    fn({ history: {} }),
}));
vi.mock('../checkout/checkout_draft.ts', () => ({ checkoutDraft: () => ({}) }));
vi.mock('../checkout/prompt_resolutions.ts', () => ({ promptResolutions: vi.fn() }));
vi.mock('@noemata/cwd/deployment/draft_update', () => ({
  planDraftUpdate: vi.fn(),
  applyDraftUpdate: vi.fn(),
  resolveDraftPaths: vi.fn(),
}));

const revision: DeploymentRevision = {
  id: 'latest',
  deployment_name: 'noemata',
  schema_version: SERVED_SCHEMA_VERSIONS.newest,
  noemata_version: '1.2.3',
  author: { name: 'jane', username: 'jane' },
  message: 'Published files',
  timestamp: '2026-01-10T12:00:00.000Z',
  parent: null,
  generation: 0,
};

const PLAN: DraftUpdatePlan = {
  revision,
  take: [{ path: '@frames/a.md', draft: 'a0', revision: 'a1' }],
  adopt: [],
  kept: [],
  keptOlderBases: false,
  conflicts: [
    { path: '@frames/b.md', draft: 'b0', revision: 'b1', kind: 'both-edited' },
    { path: '@frames/c.md', draft: 'c0', revision: 'c1', kind: 'both-edited' },
    { path: '@frames/d.md', draft: 'd0', revision: 'd1', kind: 'both-edited' },
  ],
  local: [],
};

const tty = process.stdin.isTTY;

beforeEach(() => {
  vi.clearAllMocks();
  inputs.argv = [];
  vi.mocked(resolveProject).mockResolvedValue({
    name: 'project',
    dir: '/project',
    config: { fs: { remote: {} } },
    local: {},
    worktreeName: null,
  });
  vi.mocked(planDraftUpdate).mockResolvedValue(PLAN);
});

afterEach(() => {
  process.stdin.isTTY = tty;
});

describe('noemata fetch with conflicts and no --accept-* flag', () => {
  it.each([false, true])(
    'fails without a terminal with dryRun=%s and writes nothing',
    async (dryRun) => {
      process.stdin.isTTY = false;
      inputs.argv = dryRun ? ['--dry-run'] : [];
      await expect(runFetch()).rejects.toBeInstanceOf(GracefulExitError);
      expect(clack.outro).toHaveBeenCalledWith('Nothing was fetched.');
      expect(promptResolutions).not.toHaveBeenCalled();
      expect(applyDraftUpdate).not.toHaveBeenCalled();
    },
  );

  it('asks in a terminal during a dry run and reports the answers without writing them', async () => {
    process.stdin.isTTY = true;
    inputs.argv = ['--dry-run'];
    vi.mocked(promptResolutions).mockResolvedValue([
      { path: '@frames/b.md', take: 'theirs', expected: 'b0' },
      { path: '@frames/c.md', take: 'ours', expected: 'c0' },
    ]);
    await runFetch();
    expect(promptResolutions).toHaveBeenCalledWith(
      expect.objectContaining({ conflicts: PLAN.conflicts }),
    );
    expect(resolveDraftPaths).not.toHaveBeenCalled();
    expect(applyDraftUpdate).not.toHaveBeenCalled();
    expect({
      steps: vi.mocked(clack.log.step).mock.calls.map(([message]) => message),
      warnings: vi
        .mocked(clack.log.warn)
        .mock.calls.slice(1)
        .map(([message]) => message),
      outro: vi.mocked(clack.outro).mock.calls.map(([message]) => message),
    }).toEqual({
      steps: ['write  @frames/a.md', 'write  @frames/b.md'],
      warnings: [
        "Would take the deployment's version of 1 path(s) you changed too:\n1 path(s) conflict with the deployment:\n  Both edited:\n    @frames/b.md",
        '1 conflict(s) would be left as they are. Resolve them with `noemata resolve`.',
      ],
      outro: ['Dry run: 2 written. The workspace was not touched.'],
    });
  });

  it('fails a dry run when the user cancels the questions', async () => {
    process.stdin.isTTY = true;
    inputs.argv = ['--dry-run'];
    vi.mocked(promptResolutions).mockResolvedValue(null);
    await expect(runFetch()).rejects.toBeInstanceOf(GracefulExitError);
    expect(clack.outro).toHaveBeenCalledWith('Nothing was fetched.');
  });
});
