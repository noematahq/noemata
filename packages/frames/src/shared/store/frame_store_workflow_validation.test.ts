import { afterAll, assert, beforeAll, beforeEach, expect, it, vi, type MockInstance } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { createValidatorFromSchema, ts } from '@noemata/tinyschema';
import type { AuthoredWorkflowDefinition } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import { ALL_CATALOG_FILES } from '../catalog/catalog_filter.ts';
import { frameDocumentKind } from '../document/frame_document_kind.ts';
import { MergedDocument } from '../document/merged_document.ts';
import { createFrameFixture } from '../testing/frame_fixture.ts';
import { workflowsDocumentKind } from '../workflows/workflows_document_kind.ts';
import { documentFromDefinition } from '../testing/document_from_definition.ts';
import { FrameValidationError } from './frame_store_errors.ts';
import {
  assertAuthoredWorkflowDefinition,
  checkAuthoredWorkflowDefinition,
} from './validate_authored_workflow.ts';
import { validateFrameDefinition } from './validate_frame_definition.ts';
import { validateWorkflowsFile } from './validate_workflows_file.ts';

type Validator = ReturnType<typeof createValidatorFromSchema>;
type ValidatorKind = 'frame' | 'workflows' | 'authored';
const validators = new Map<unknown, ValidatorKind>();
let validate: MockInstance<Validator['validate']>;

beforeAll(() => {
  // The prototype spy includes validators cached by earlier files in a shared worker.
  const prototype = Object.getPrototypeOf(createValidatorFromSchema(ts.string())) as Pick<
    Validator,
    'validate'
  >;
  validate = vi.spyOn(prototype, 'validate');
  const identify = (kind: ValidatorKind, check: () => void) => {
    validate.mockClear();
    check();
    expect(validate).toHaveBeenCalledTimes(1);
    const instance = validate.mock.contexts[0];
    assert(instance !== undefined);
    validators.set(instance, kind);
  };
  identify('frame', () =>
    validateFrameDefinition(
      documentFromDefinition(
        frameDocumentKind,
        { view: { tables: {} } },
        { path: '@frames/probe.frame.json' },
      ),
      'probe',
    ),
  );
  identify('workflows', () =>
    validateWorkflowsFile(
      MergedDocument.fromText(workflowsDocumentKind, '{ "workflows": {} }', {
        path: '@frames/probe.workflows.json',
        cached: testInterning.cached,
      }),
      '@frames/probe.workflows.json',
    ),
  );
  identify('authored', () => assertAuthoredWorkflowDefinition(workflow()));
});

beforeEach(() => {
  validate.mockClear();
});
afterAll(() => {
  validate.mockRestore();
});

function validationCalls() {
  const calls = { frame: 0, workflows: 0, authored: 0 };
  for (const instance of validate.mock.contexts) {
    const kind = validators.get(instance);
    if (kind !== undefined) {
      calls[kind] += 1;
    }
  }
  return calls;
}

function workflow(title = 'Check'): AuthoredWorkflowDefinition {
  return {
    title,
    enabled: true,
    schedule: false,
    execute: { steps: [{ '@expr/literal': 1 }] },
  };
}

function issues(errors: readonly Error[]) {
  return errors.flatMap((error) =>
    FrameValidationError.is(error)
      ? error.issues.map(({ kind, pointer }) => ({ kind, pointer }))
      : [],
  );
}

it('reuses a successful workflows root check for resolution and semantic diagnostics', async () => {
  const path = '@frames/check.workflows.json';
  const files = await createFrameFixture({
    [path]: { workflows: { first: workflow(), second: workflow() } },
  });
  const store = files.store();

  expect((await store.validateAll()).diagnostics.errors).toEqual([]);
  expect((await store.listWorkflows()).entries).toHaveLength(2);
  expect(await store.validateWorkflowFile(path)).toEqual([]);
  expect(validationCalls()).toEqual({ frame: 0, workflows: 1, authored: 0 });
});

it('loads targeted workflows without checking unrelated root structure or reading other files', async () => {
  const path = '@frames/check/check.workflows.json';
  const framePath = '@frames/check.frame.json';
  const untouched = '@frames/untouched.workflows.json';
  const files = await createFrameFixture({
    [path]: JSON.stringify({ unexpected: true, workflows: { check: workflow() } }),
    [framePath]: JSON.stringify({ view: 42 }),
    [untouched]: JSON.stringify({ workflows: { invalid: null } }),
  });
  const store = files.store();
  const listing = await store.listWorkflows(ALL_CATALOG_FILES, 'all', new Set([path]));

  expect({ names: listing.entries.map(({ name }) => name), errors: [...listing.errors] }).toEqual({
    names: ['check'],
    errors: [],
  });
  expect(validationCalls()).toEqual({ frame: 0, workflows: 0, authored: 1 });
  expect(issues(await store.validateWorkflowFile(path))).toEqual([{ kind: 'schema', pointer: '' }]);
  expect(validationCalls()).toEqual({ frame: 0, workflows: 1, authored: 1 });
  expect({
    frameRead: files.reads.has(framePath),
    unrelatedRead: files.reads.has(untouched),
  }).toEqual({
    frameRead: false,
    unrelatedRead: false,
  });
});

it('keeps checks on the nodes of each document and retains an entry check made before its file check', () => {
  const text = JSON.stringify({ workflows: { check: workflow() } });
  const path = '@frames/check.workflows.json';
  const first = MergedDocument.fromText(workflowsDocumentKind, text, {
    path,
    cached: testInterning.cached,
  });
  const second = MergedDocument.fromText(workflowsDocumentKind, text, {
    path,
    cached: testInterning.cached,
  });
  const entryCheck = ({ definitionNode }: typeof first) =>
    definitionNode.entryCheck(
      definitionNode.definitions.get('check')!,
      checkAuthoredWorkflowDefinition,
    );
  const check = entryCheck(first);

  validateWorkflowsFile(first, path);
  validateWorkflowsFile(first, path);

  expect(entryCheck(first)).toBe(check);
  expect(check).toEqual({ definition: first.definition.workflows.check });
  expect(entryCheck(second)).not.toBe(check);
  expect(validationCalls()).toEqual({ frame: 0, workflows: 1, authored: 2 });
});

it('keeps schema and workflow diagnostics on one document when a pending load is invalidated', async () => {
  const path = '@frames/check.workflows.json';
  const templatePath = '@frames/actions.templates.json';
  const authored = {
    title: 'Check',
    enabled: true,
    schedule: false,
    use: './actions.templates.json#check',
  };
  const files = await createFrameFixture({
    [path]: JSON.stringify({ unexpected: true, workflows: { check: authored } }),
    [templatePath]: {
      templates: {
        workflows: { check: { reference: { execute: { steps: [{ '@expr/literal': 1 }] } } } },
      },
    },
  });
  const blocked = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const readEach = files.directory.contents.readEach.bind(files.directory.contents);
  const read = vi
    .spyOn(files.directory.contents, 'readEach')
    .mockImplementation(async (entries, signal) => {
      if (entries.some((entry) => entry.path === templatePath)) {
        blocked.resolve();
        await release.promise;
      }
      return readEach(entries, signal);
    });
  const store = files.store();
  const loading = store.listWorkflows();
  await blocked.promise;
  const validating = store.validateWorkflowFile(path);
  // Let validation join the pending workflow load before the edit invalidates it.
  await new Promise<void>((resolve) => setImmediate(resolve));
  try {
    await files.write(
      path,
      JSON.stringify({
        workflows: { check: { ...authored, schedule: { every: '7m' } } },
      }),
    );
  } finally {
    release.resolve();
  }

  const [listing, errors] = await Promise.all([loading, validating]);
  read.mockRestore();
  expect(listing.entries[0]?.resolved.definition.schedule).toBe(false);
  expect(issues(errors)).toEqual([
    { kind: 'workflow_schedule', pointer: '/workflows/check/schedule/every' },
  ]);
  expect(validationCalls()).toEqual({ frame: 0, workflows: 1, authored: 1 });
});

it('checks invalid-root entries once and retains valid siblings for semantic diagnostics', async () => {
  const path = '@frames/check.workflows.json';
  const files = await createFrameFixture({
    [path]: JSON.stringify({
      workflows: {
        good: { ...workflow(), schedule: { every: '7m' } },
        bad: { ...workflow(), execute: { steps: [42] } },
      },
    }),
  });
  const store = files.store();
  const first = issues(await store.validateWorkflowFile(path));

  expect(first).toContainEqual({ kind: 'schema', pointer: '/workflows/bad/execute/steps/0' });
  expect(first).toContainEqual({
    kind: 'workflow_schedule',
    pointer: '/workflows/good/schedule/every',
  });
  expect(issues(await store.validateWorkflowFile(path))).toEqual(first);
  const listing = await store.listWorkflows();
  expect({
    names: listing.entries.map(({ name }) => name),
    errors: [...listing.errors.keys()],
  }).toEqual({
    names: ['good'],
    errors: [path],
  });
  expect(validationCalls()).toEqual({ frame: 0, workflows: 1, authored: 2 });
});

it('uses complete JSONC values for schema and schedule checks without proving partial values', async () => {
  const path = '@frames/check.workflows.json';
  const text = JSON.stringify({
    workflows: { check: { ...workflow(), schedule: { every: '7m' } } },
  });
  const files = await createFrameFixture({ [path]: `${text.slice(0, -1)},}` });
  const store = files.store();

  expect(issues(await store.validateWorkflowFile(path))).toEqual([
    { kind: 'json_syntax', pointer: '' },
    { kind: 'workflow_schedule', pointer: '/workflows/check/schedule/every' },
  ]);
  const completeCalls = validationCalls();
  expect(completeCalls).toEqual({ frame: 0, workflows: 1, authored: 0 });

  await files.write(path, `${text.slice(0, -1)},`);
  expect(issues(await store.validateWorkflowFile(path))).toEqual([
    { kind: 'json_syntax', pointer: '' },
  ]);
  expect((await store.listWorkflows()).entries).toEqual([]);
  expect(validationCalls()).toEqual(completeCalls);
});

it.each(['full', 'targeted'] as const)(
  'reuses structural checks after template and secret failures and edits from %s loading',
  async (mode) => {
    const path = '@frames/check.workflows.json';
    const templatePath = '@frames/actions.templates.json';
    const secretPath = '@frames/token.secret.json';
    const files = await createFrameFixture({
      [path]: {
        workflows: {
          check: {
            title: 'Check',
            enabled: true,
            schedule: { every: '7m' },
            use: './actions.templates.json#check',
          },
        },
      },
    });
    const store = files.store();
    if (mode === 'targeted') {
      expect([...(await store.listWorkflows()).errors.keys()]).toEqual([path]);
      expect(validationCalls()).toEqual({ frame: 0, workflows: 0, authored: 1 });
    }
    expect(issues(await store.validateWorkflowFile(path))).toEqual([
      { kind: 'missing_ref_target', pointer: '' },
      { kind: 'workflow_template', pointer: '/workflows/check/use' },
      { kind: 'workflow_schedule', pointer: '/workflows/check/schedule/every' },
    ]);

    await files.write(templatePath, {
      templates: {
        workflows: {
          check: { reference: { execute: { steps: [{ '@expr/secret': './token.secret.json' }] } } },
        },
      },
    });
    expect([...(await store.listWorkflows()).errors.keys()]).toEqual([path]);
    await files.write(secretPath, { source: { env: { name: 'NOEMATA_SECRET_FIRST_TOKEN' } } });
    const first = (await store.listWorkflows()).entries[0];
    expect(first?.resolved.definition.secret_sources).toEqual({
      [secretPath]: { source: { env: { name: 'NOEMATA_SECRET_FIRST_TOKEN' } } },
    });
    await files.write(secretPath, { source: { env: { name: 'NOEMATA_SECRET_SECOND_TOKEN' } } });
    expect((await store.listWorkflows()).entries[0]?.resolved.definition.secret_sources).toEqual({
      [secretPath]: { source: { env: { name: 'NOEMATA_SECRET_SECOND_TOKEN' } } },
    });
    expect(first?.resolved.definition.secret_sources).toEqual({
      [secretPath]: { source: { env: { name: 'NOEMATA_SECRET_FIRST_TOKEN' } } },
    });
    await files.write(templatePath, {
      templates: {
        workflows: { check: { reference: { execute: { steps: [{ '@expr/literal': 2 }] } } } },
      },
    });
    expect((await store.listWorkflows()).entries[0]?.resolved.definition.execute).toEqual({
      steps: [{ '@expr/literal': 2 }],
    });
    expect(issues(await store.validateWorkflowFile(path))).toEqual([
      { kind: 'workflow_schedule', pointer: '/workflows/check/schedule/every' },
    ]);
    expect(validationCalls()).toEqual({
      frame: 0,
      workflows: 1,
      authored: mode === 'targeted' ? 1 : 0,
    });
  },
);

it('does not turn schema-disabled loading into structural validation success', async () => {
  const path = '@frames/check.workflows.json';
  const files = await createFrameFixture({
    [path]: JSON.stringify({ workflows: { check: { ...workflow(), unknown_option: true } } }),
  });
  const store = files.store({ schemaValidation: false });

  expect((await store.listWorkflows()).entries).toHaveLength(1);
  expect(validationCalls()).toEqual({ frame: 0, workflows: 0, authored: 0 });
  expect(issues(await store.validateWorkflowFile(path))).toContainEqual({
    kind: 'schema',
    pointer: '/workflows/check',
  });
  expect(validationCalls()).toEqual({ frame: 0, workflows: 1, authored: 1 });
});

it('replaces checked documents after source and overlay edits', async () => {
  const path = '@frames/check.workflows.json';
  const files = await createFrameFixture({ [path]: { workflows: { check: workflow('First') } } });
  const store = files.store();
  const state = async () => ({
    issues: issues(await store.validateWorkflowFile(path)),
    titles: (await store.listWorkflows()).entries.map(({ resolved }) => resolved.definition.title),
    calls: validationCalls(),
  });

  expect(await state()).toEqual({
    issues: [],
    titles: ['First'],
    calls: { frame: 0, workflows: 1, authored: 0 },
  });
  await files.write(path, { workflows: { check: workflow('Second') } });
  expect(await state()).toEqual({
    issues: [],
    titles: ['Second'],
    calls: { frame: 0, workflows: 2, authored: 0 },
  });
  await files.write('@frames/check.workflows.overrides.json', {
    workflows: { check: { title: 'Overlay' } },
  });
  expect(await state()).toEqual({
    issues: [],
    titles: ['Overlay'],
    calls: { frame: 0, workflows: 3, authored: 0 },
  });
  await files.write(
    path,
    JSON.stringify({ workflows: { check: { ...workflow(), execute: { steps: [42] } } } }),
  );
  expect((await state()).issues).toContainEqual({
    kind: 'schema',
    pointer: '/workflows/check/execute/steps/0',
  });
  expect(validationCalls()).toEqual({ frame: 0, workflows: 4, authored: 1 });
});
