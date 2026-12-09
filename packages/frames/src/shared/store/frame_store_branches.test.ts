import { describe, expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { normalizeThen } from '@noemata/frames-schema/workflows/workflow_then.ts';
import type { AuthoredWorkflowDefinition } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import { MergedDocument } from '../document/merged_document.ts';
import { templatesDocumentKind } from '../templates/templates_document_kind.ts';
import { createFrameFixture } from '../testing/frame_fixture.ts';
import { applyOverlay, workflowsOverlay } from '../override/apply_overlay.ts';
import { workflowsDocumentKind } from '../workflows/workflows_document_kind.ts';

const baseWorkflow: AuthoredWorkflowDefinition = {
  title: 'Managed detector',
  enabled: true,
  schedule: false,
  version: 3,
  execute: { steps: [{ '@expr/literal': 1 }] },
  then: {
    existing: {
      '@expr/pipeline': { steps: [{ '@expr/use': { ref: '../team.templates.json#ops' } }] },
    },
  },
};

const attachment = {
  workflows: {
    check: {
      then: {
        notify: {
          '@expr/pipeline': { steps: [{ '@expr/use': { ref: '../team.templates.json#audit' } }] },
        },
      },
    },
  },
};

describe('managed workflow branch overrides', () => {
  it('preserves an enabled schedule when adding only follow-up branches', async () => {
    const path = '@frames/pack/check.workflows.json';
    const files = await createFrameFixture({
      [path]: {
        workflows: { check: { ...baseWorkflow, schedule: { every: '1m', delay: '10s' } } },
      },
    });
    const store = files.store();
    const before = await store.listWorkflows();
    expect([...before.errors]).toEqual([]);
    await files.write('@frames/pack/check.workflows.overrides.json', attachment);
    const after = await store.listWorkflows();
    expect([...after.errors]).toEqual([]);
    expect(
      after.entries.map(({ ref, resolved }) => ({ ref, definition: resolved.definition })),
    ).toEqual(
      before.entries.map(({ ref, resolved }) => ({
        ref,
        definition: {
          ...resolved.definition,
          then: {
            ...normalizeThen(resolved.definition.then),
            notify: {
              '@expr/pipeline': {
                steps: [{ '@expr/use': { ref: '@frames/team.templates.json#audit' } }],
              },
            },
          },
        },
      })),
    );
  });

  it('keeps authoring origins and preserves actions through empty and unrelated patches', () => {
    const base = MergedDocument.fromText(
      workflowsDocumentKind,
      JSON.stringify({ workflows: { check: baseWorkflow } }),
      { path: '@frames/base/check.workflows.json', cached: testInterning.cached },
    );
    const first = applyOverlay(
      workflowsOverlay,
      base,
      JSON.stringify({
        workflows: {
          check: {
            then: {
              custom: {
                '@expr/pipeline': {
                  steps: [{ '@expr/use': { ref: './destinations.templates.json#ops' } }],
                },
              },
            },
          },
        },
      }),
      '@frames/custom/check.workflows.overrides.json',
    );
    const second = applyOverlay(
      workflowsOverlay,
      first,
      '{"workflows":{"check":{"then":{},"title":"Retitled"}}}',
      '@frames/last/check.workflows.overrides.json',
    );
    expect(second.definition.workflows.check).toEqual({
      ...baseWorkflow,
      title: 'Retitled',
      then: {
        existing: {
          '@expr/pipeline': {
            steps: [{ '@expr/use': { ref: '@frames/team.templates.json#ops' } }],
          },
        },
        custom: {
          '@expr/pipeline': {
            steps: [{ '@expr/use': { ref: '@frames/custom/destinations.templates.json#ops' } }],
          },
        },
      },
    });
  });

  it('attaches actions to workflow files and retains managed lifecycle fields', async () => {
    const path = '@frames/pack/check.workflows.json';
    const override = '@frames/pack/check.workflows.overrides.json';
    const file = { workflows: { check: baseWorkflow } };
    const files = await createFrameFixture({ [path]: file, [override]: attachment });
    const store = files.store();
    const list = async () => {
      const { entries, errors } = await store.listWorkflows();
      expect([...errors]).toEqual([]);
      return entries.map(({ ref, resolved }) => ({ ref, definition: resolved.definition }));
    };
    const expected = {
      ...baseWorkflow,
      then: {
        existing: {
          '@expr/pipeline': {
            steps: [{ '@expr/use': { ref: '@frames/team.templates.json#ops' } }],
          },
        },
        notify: {
          '@expr/pipeline': {
            steps: [{ '@expr/use': { ref: '@frames/team.templates.json#audit' } }],
          },
        },
      },
    };
    expect(await list()).toEqual([{ ref: `${path}#check`, definition: expected }]);
    await files.write(path, {
      ...file,
      workflows: { check: { ...baseWorkflow, title: 'Updated pack', enabled: false } },
    });
    expect(await list()).toEqual([
      {
        ref: `${path}#check`,
        definition: { ...expected, title: 'Updated pack', enabled: false },
      },
    ]);
    await files.remove(override);
    expect((await list())[0]?.definition.then).toEqual({
      existing: {
        '@expr/pipeline': {
          steps: [{ '@expr/use': { ref: '@frames/team.templates.json#ops' } }],
        },
      },
    });
  });

  it('preserves template execution and replaces same-name actions without stale fields', async () => {
    const files = await createFrameFixture({
      '@frames/library.templates.json': {
        templates: {
          workflows: { check: { reference: { execute: { steps: [{ '@expr/literal': 1 }] } } } },
        },
      },
      '@frames/pack/check.workflows.json': {
        workflows: {
          check: {
            title: 'Template workflow',
            enabled: true,
            schedule: false,
            version: 7,
            use: '../library.templates.json#check',
            then: {
              ops: {
                '@expr/pipeline': {
                  steps: [
                    {
                      '@expr/use': { ref: '../team.templates.json#ops', params: { channel: 'C1' } },
                    },
                  ],
                },
              },
            },
          },
        },
      },
      '@frames/pack/check.workflows.overrides.json': {
        workflows: {
          check: {
            then: {
              ops: {
                '@expr/pipeline': {
                  steps: [{ '@expr/use': { ref: '../team.templates.json#audit' } }],
                },
              },
            },
          },
        },
      },
    });
    const { entries, errors } = await files.store().listWorkflows();
    expect([...errors]).toEqual([]);
    expect(entries[0]?.resolved.definition).toMatchObject({
      title: 'Template workflow',
      enabled: true,
      schedule: false,
      version: 7,
      execute: { steps: [{ '@expr/literal': 1 }] },
      template: { ref: '@frames/library.templates.json#/workflow/check', params: {} },
      then: {
        ops: {
          '@expr/pipeline': {
            steps: [{ '@expr/use': { ref: '@frames/team.templates.json#audit' } }],
          },
        },
      },
    });
    expect(normalizeThen(entries[0]?.resolved.definition.then).ops).toEqual({
      '@expr/pipeline': { steps: [{ '@expr/use': { ref: '@frames/team.templates.json#audit' } }] },
    });
  });

  it('rejects a then-only override for an unknown workflow', async () => {
    const files = await createFrameFixture({
      '@frames/pack/check.workflows.json': { workflows: { original: baseWorkflow } },
      '@frames/pack/check.workflows.overrides.json': attachment,
    });
    expect((await files.store().validateAll()).ok).toBe(false);
  });
});

it('keeps detector attachment origins inside workflow templates', () => {
  const document = MergedDocument.fromText(
    templatesDocumentKind,
    JSON.stringify({
      templates: {
        workflows: {
          check: {
            reference: {
              execute: {
                threshold: {
                  from: 'logs',
                  value: 'count()',
                  then: {
                    notify: {
                      '@expr/pipeline': {
                        steps: [
                          {
                            '@expr/use': {
                              ref: './notifications.templates.json#send',
                              params: {
                                credential: { '@expr/secret': './token.secret.json' },
                              },
                            },
                          },
                        ],
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    }),
    { path: '@frames/pack/detectors.templates.json', cached: testInterning.cached },
  );
  expect(document.definition.templates.workflows?.check).toEqual({
    reference: {
      execute: {
        threshold: {
          from: 'logs',
          value: 'count()',
          then: {
            notify: {
              '@expr/pipeline': {
                steps: [
                  {
                    '@expr/use': {
                      ref: '@frames/pack/notifications.templates.json#send',
                      params: {
                        credential: { '@expr/secret': '@frames/pack/token.secret.json' },
                      },
                    },
                  },
                ],
              },
            },
          },
        },
      },
    },
  });
  expect([...document.refs.templateFiles]).toEqual(['@frames/pack/notifications.templates.json']);
});

it.each([
  './actions.templates.json#record',
  { ref: './actions.templates.json#record', params: { channel: 'ops' } },
])('normalizes single shorthand in an override and replaces the previous map: %j', (then) => {
  const base = MergedDocument.fromText(
    workflowsDocumentKind,
    JSON.stringify({ workflows: { check: baseWorkflow } }),
    { path: '@frames/pack/check.workflows.json', cached: testInterning.cached },
  );
  const merged = applyOverlay(
    workflowsOverlay,
    base,
    JSON.stringify({ workflows: { check: { then } } }),
    '@frames/team/check.workflows.overrides.json',
  );
  expect(merged.definition.workflows.check).toMatchObject({
    enabled: true,
    version: 3,
    then: {
      '@expr/use':
        typeof then === 'string'
          ? '@frames/team/actions.templates.json#record'
          : { ...then, ref: '@frames/team/actions.templates.json#record' },
    },
  });
  expect([...merged.refs.templateFiles]).toContain('@frames/team/actions.templates.json');
});

it('lowers detector shorthand in templates before indexing references and retains source locations', () => {
  const document = MergedDocument.fromText(
    templatesDocumentKind,
    JSON.stringify({
      templates: {
        workflows: {
          check: {
            reference: {
              execute: {
                threshold: {
                  from: 'logs',
                  value: 'count()',
                  alert: { levels: { warning: { above: 1 } } },
                  then: { notify: { ref: './destinations.templates.json#send' } },
                },
              },
            },
          },
        },
      },
    }),
    { path: '@frames/team/library.templates.json', cached: testInterning.cached },
  );
  const pointer = '/templates/workflows/check/reference/execute/threshold/then/notify';
  expect(document.getFragment(pointer)).toEqual({
    '@expr/use': { ref: '@frames/team/destinations.templates.json#send' },
  });
  expect([...document.refs.templateFiles]).toEqual(['@frames/team/destinations.templates.json']);
  expect(document.getPointer(document.getFragment(pointer)!)).toBe(pointer);
});
