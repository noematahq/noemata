import { expect, it } from 'vitest';
import { isAbortError } from '@noemata/std/abort.ts';
import { listFilter } from '../commands/list_commands.ts';
import { ALL_CATALOG_FILES, type CatalogFilter } from './catalog_filter.ts';
import {
  batchedCatalogPlanner,
  cachedCatalogPlanner,
  catalogPlanOf,
  previewRequestOf,
  NO_CATALOG_PLAN,
  type CatalogPlanner,
  type CatalogPreviewResult,
} from './catalog_planner.ts';
import type { ObjectKind } from './object_keys.ts';

it('requests the files of the given kinds and reports only that kind’s unresolved files', () => {
  const preview = {
    objects: {
      workflows: [],
      resources: [],
      connectors: [],
      secrets: [
        { ref: '@frames/a.secret.json', kind: 'added' as const },
        { ref: '@frames/b.secret.json', kind: 'deleted' as const },
      ],
    },
    unresolved: [
      {
        revision: 'proposed' as const,
        kind: 'workflows' as const,
        path: '@frames/checks.workflows.json',
        message: 'missing template',
      },
    ],
  };
  const plan = (kind: 'secrets' | 'workflows') => {
    const { changes, errors } = catalogPlanOf(preview, kind);
    return {
      changes: Object.fromEntries(changes),
      errors: errors.map(({ path, error }) => `${path}: ${error.message}`),
    };
  };
  expect({
    request: previewRequestOf({ paths: null, owner: null }, ['secrets']),
    secrets: plan('secrets'),
    workflows: plan('workflows'),
  }).toEqual({
    request: { validate: false, kinds: ['secrets'] },
    secrets: { changes: { '@frames/a.secret.json': 'added' }, errors: [] },
    workflows: {
      changes: {},
      errors: [
        '@frames/checks.workflows.json: The publication preview could not compare the proposed revision of this file: missing template',
      ],
    },
  });
});

it('requests the files of each owner scope with the options that select them again', () => {
  const filters: CatalogFilter[] = (['self', 'subtree', 'imports'] as const).map((scope) => ({
    paths: ['@frames/services/**'],
    owner: { frameId: 'services', scope },
  }));
  const requests = filters.map((filter) => previewRequestOf(filter, ['resources']));
  expect({
    requests,
    filters: requests.map((request) => listFilter(request)),
  }).toEqual({
    requests: [
      {
        validate: false,
        kinds: ['resources'],
        paths: ['@frames/services/**'],
        owner: 'services',
        subtree: false,
      },
      {
        validate: false,
        kinds: ['resources'],
        paths: ['@frames/services/**'],
        owner: 'services',
        subtree: true,
      },
      {
        validate: false,
        kinds: ['resources'],
        paths: ['@frames/services/**'],
        owner: 'services',
        imports: true,
      },
    ],
    filters,
  });
});

const ADDED_EVERYWHERE: CatalogPreviewResult = {
  objects: {
    workflows: [{ ref: '@frames/a.workflows.json#/w', kind: 'added' }],
    resources: [{ ref: '@frames/a.resources.js#/r', kind: 'modified' }],
    connectors: [],
    secrets: [{ ref: '@frames/a.secret.json', kind: 'added' }],
  },
  unresolved: [],
};

function recordingPlanner() {
  const previews: Array<{ kinds: readonly ObjectKind[]; paths: CatalogFilter['paths'] }> = [];
  const planner = batchedCatalogPlanner(async (kinds, filter, signal) => {
    previews.push({ kinds, paths: filter.paths });
    signal.throwIfAborted();
    return ADDED_EVERYWHERE;
  });
  return { planner, previews };
}

it('sends one preview for the plans of one filter requested together', async () => {
  const { planner, previews } = recordingPlanner();
  const signal = new AbortController().signal;
  const scoped: CatalogFilter = { paths: ['@frames/a/**'], owner: null };
  const plans = await Promise.all([
    planner.plan('workflows', ALL_CATALOG_FILES, signal),
    planner.plan('resources', ALL_CATALOG_FILES, signal),
    planner.plan('secrets', { paths: null, owner: null }, signal),
    planner.plan('secrets', scoped, signal),
  ]);
  const later = await planner.plan('connectors', ALL_CATALOG_FILES, signal);
  expect({
    previews,
    plans: [...plans, later].map(({ changes }) => Object.fromEntries(changes)),
  }).toEqual({
    previews: [
      { kinds: ['workflows', 'resources', 'secrets'], paths: null },
      { kinds: ['secrets'], paths: ['@frames/a/**'] },
      { kinds: ['connectors'], paths: null },
    ],
    plans: [
      { '@frames/a.workflows.json#/w': 'added' },
      { '@frames/a.resources.js#/r': 'modified' },
      { '@frames/a.secret.json': 'added' },
      { '@frames/a.secret.json': 'added' },
      {},
    ],
  });
});

it('aborts the preview only when every caller has aborted', async () => {
  const { planner, previews } = recordingPlanner();
  const outcome = (plan: Promise<unknown>) =>
    plan.then(
      () => 'planned',
      (error: unknown) => (isAbortError(error) ? 'aborted' : 'failed'),
    );

  const first = new AbortController();
  const second = new AbortController();
  const partly = [
    outcome(planner.plan('workflows', ALL_CATALOG_FILES, first.signal)),
    outcome(planner.plan('secrets', ALL_CATALOG_FILES, second.signal)),
  ];
  first.abort();

  const third = new AbortController();
  const fourth = new AbortController();
  const fully = [
    outcome(planner.plan('workflows', { paths: ['x'], owner: null }, third.signal)),
    outcome(planner.plan('secrets', { paths: ['x'], owner: null }, fourth.signal)),
  ];
  third.abort();
  fourth.abort();

  expect({
    partly: await Promise.all(partly),
    fully: await Promise.all(fully),
    previews,
  }).toEqual({
    partly: ['aborted', 'planned'],
    fully: ['aborted', 'aborted'],
    previews: [{ kinds: ['workflows', 'secrets'], paths: null }],
  });
});

/** A planner that counts its calls and resolves or rejects each one by hand. */
function manualPlanner() {
  const calls: { kind: ObjectKind; resolve(): void; reject(error: Error): void }[] = [];
  const planner: CatalogPlanner = {
    plan: (kind) =>
      new Promise((resolve, reject) =>
        calls.push({ kind, resolve: () => resolve(NO_CATALOG_PLAN), reject }),
      ),
  };
  return { planner, calls };
}

it('keeps plans by kind and filter until the version changes', async () => {
  const { planner, calls } = manualPlanner();
  let version = 'v1';
  const cached = cachedCatalogPlanner(planner, () => version, new AbortController().signal);
  const signal = new AbortController().signal;
  const first = cached.plan('workflows', ALL_CATALOG_FILES, signal);
  const again = cached.plan('workflows', ALL_CATALOG_FILES, signal);
  cached.plan('secrets', ALL_CATALOG_FILES, signal);
  calls.forEach((call) => call.resolve());
  await Promise.all([first, again]);
  cached.plan('workflows', ALL_CATALOG_FILES, signal);
  version = 'v2';
  cached.plan('workflows', ALL_CATALOG_FILES, signal);
  expect(calls.map((call) => call.kind)).toEqual(['workflows', 'secrets', 'workflows']);
});

it('keeps a plan running when one caller aborts', async () => {
  const { planner, calls } = manualPlanner();
  const cached = cachedCatalogPlanner(planner, () => 'v1', new AbortController().signal);
  const leaving = new AbortController();
  const left = cached.plan('workflows', ALL_CATALOG_FILES, leaving.signal);
  const staying = cached.plan('workflows', ALL_CATALOG_FILES, new AbortController().signal);
  leaving.abort();
  calls[0]!.resolve();
  expect({
    left: await left.then(
      () => 'resolved',
      (error: unknown) => (isAbortError(error) ? 'aborted' : 'failed'),
    ),
    staying: await staying,
    calls: calls.length,
  }).toEqual({ left: 'aborted', staying: NO_CATALOG_PLAN, calls: 1 });
});

it('plans again after a plan rejects', async () => {
  const { planner, calls } = manualPlanner();
  const cached = cachedCatalogPlanner(planner, () => 'v1', new AbortController().signal);
  const signal = new AbortController().signal;
  const failed = cached.plan('workflows', ALL_CATALOG_FILES, signal);
  calls[0]!.reject(new Error('preview failed'));
  await expect(failed).rejects.toThrow('preview failed');
  const retried = cached.plan('workflows', ALL_CATALOG_FILES, signal);
  calls[1]!.resolve();
  expect({ retried: await retried, calls: calls.length }).toEqual({
    retried: NO_CATALOG_PLAN,
    calls: 2,
  });
});
