import { describe, expect, it } from 'vitest';
import {
  ALL_FILES,
  type WatchableFileLayer,
  type WritableFileLayer,
} from '@noemata/cwd/file_layer';
import { MemoryLayer } from '@noemata/cwd/file_layer/memory';
import { withHash } from '@noemata/cwd/file_system';
import { LayeredWorkingDirectory } from '@noemata/cwd/layered';
import type { FrameDefinition } from '@noemata/frames-schema/document/frame_definition.ts';
import type { AuthoredWorkflowDefinition } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import { serializeBoundScope } from '../testing/predicate_text.ts';
import { workflowDetectionStep } from '../workflows/workflow_detection_step.ts';
import type { ViewInstanceNode } from '../view/model/view_instance_node.ts';
import { createFrameFixture } from '../testing/frame_fixture.ts';
import { workflowDetectionNode } from '../testing/workflow_detection_node.ts';
import { ALL_CATALOG_FILES } from '../catalog/catalog_filter.ts';
import { diagnosticIds, serializeDiagnosticsById } from '../testing/serialize_diagnostics.ts';
import { TEST_VIEW_DIALECT } from '../testing/test_view_dialect.ts';
import { hostViewInstance } from '../testing/workflow_instance.ts';
import { WorkflowNode } from '../workflows/workflow_node.ts';
import { workflowViewText } from '../workflows/workflow_view_hash.ts';
import { TEST_NODE_HOST } from '../testing/test_node_host.ts';
import { FrameStore } from './frame_store.ts';
import {
  FrameValidationError,
  RouteLayoutError,
  WorkflowViewParameterizedError,
} from './frame_store_errors.ts';

/** The route scope of a workflow view snapshot with its route's values, with `where` as text. */
function snapshotScope(snapshot: ViewInstanceNode) {
  return serializeBoundScope({
    scope: snapshot.invocation.parameterized.scope,
    values: snapshot.invocation.values,
  });
}

/** Flush a fixed number of macrotasks — enough for a fire-and-forget invalidate. */
async function flush(times = 5): Promise<void> {
  for (let i = 0; i < times; i++) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
}

function workflow(title: string): AuthoredWorkflowDefinition {
  return {
    title,
    enabled: true,
    schedule: { every: '1m' },
    execute: { steps: [{ '@expr/literal': 1 }] },
  };
}

function workflowsFile(workflows: Record<string, AuthoredWorkflowDefinition>): string {
  return JSON.stringify({ workflows });
}

function frameFile(definition: Partial<FrameDefinition>): string {
  return JSON.stringify({ view: { tables: {} }, ...definition });
}

/** Maps workflow refs to titles for readable listing comparisons. */
async function serializeListing(store: FrameStore, files: 'all' | 'local' = 'all') {
  const { entries, errors } = await store.listWorkflows(ALL_CATALOG_FILES, files);
  return {
    entries: Object.fromEntries(
      entries.map((entry) => [entry.ref, entry.resolved.definition.title]),
    ),
    errors: [...errors.keys()].sort(),
  };
}

describe('FrameStore workflows', () => {
  it('validates the workflows files in local directories, and excludes them from the shared store', async () => {
    const workspace = await createFrameFixture({
      '@frames/.local/invalid.workflows.json': JSON.stringify({
        workflows: { check: { enabled: true } },
      }),
      '@frames/.local/valid.workflows.json': workflowsFile({ check: workflow('Local') }),
    });
    const store = workspace.store();
    expect(diagnosticIds((await store.validateAll()).diagnostics.errors)).toEqual([
      '@frames/.local/invalid.workflows.json',
    ]);
    expect(await serializeListing(store.shared)).toEqual({ entries: {}, errors: [] });
  });

  it('lists only the workflow files in local directories on request', async () => {
    const invalid = JSON.stringify({ workflows: { check: { enabled: true } } });
    const workspace = await createFrameFixture({
      '@frames/shared.workflows.json': workflowsFile({ check: workflow('Shared') }),
      '@frames/invalid.workflows.json': invalid,
      '@frames/.local/mine.workflows.json': workflowsFile({ check: workflow('Mine') }),
      '@frames/.local/invalid.workflows.json': invalid,
    });
    const store = workspace.store();
    expect(await serializeListing(store, 'local')).toEqual({
      entries: { '@frames/.local/mine.workflows.json#check': 'Mine' },
      errors: ['@frames/.local/invalid.workflows.json'],
    });
    expect(await serializeListing(store)).toEqual({
      entries: {
        '@frames/.local/mine.workflows.json#check': 'Mine',
        '@frames/shared.workflows.json#check': 'Shared',
      },
      errors: ['@frames/.local/invalid.workflows.json', '@frames/invalid.workflows.json'],
    });
  });

  it('resolves a workflow once per version of its file and of the templates it uses', async () => {
    const templates = (steps: number) =>
      JSON.stringify({
        templates: {
          workflows: {
            check: {
              partial: {
                parameters: { type: 'object', properties: {}, additionalProperties: false },
                template: { execute: { steps: [{ '@expr/literal': steps }] } },
              },
            },
          },
        },
      });
    const files = await createFrameFixture({
      '@frames/team.workflows.json': workflowsFile({ check: workflow('Before') }),
      '@frames/templated.workflows.json': workflowsFile({
        check: {
          enabled: true,
          title: 'Templated',
          schedule: false,
          use: { ref: './library.templates.json#check' },
        },
      }),
    });
    const store = files.store();
    /** The resolved definition of each ref, and each file whose workflows failed to load. */
    const definitions = async () => {
      const { entries, errors } = await store.listWorkflows();
      return {
        byRef: new Map(entries.map((entry) => [entry.ref, entry.resolved])),
        errors: [...errors.keys()],
      };
    };
    const team = '@frames/team.workflows.json#check';
    const templated = '@frames/templated.workflows.json#check';

    // The template file is missing, so the templated workflow fails.
    expect(await definitions()).toMatchObject({ errors: ['@frames/templated.workflows.json'] });

    // The template file appears, and the templated workflow resolves.
    await files.write('@frames/library.templates.json', templates(1));
    await flush();
    const resolved = (await definitions()).byRef.get(templated);
    expect(resolved?.definition.execute).toEqual({ steps: [{ '@expr/literal': 1 }] });

    // Expanding a template creates a new object, so the same object shows the cached definition.
    expect((await definitions()).byRef.get(templated)).toBe(resolved);
    await files.write('@frames/data.csv', 'a,b\n1,2\n');
    await flush();
    expect((await definitions()).byRef.get(templated)).toBe(resolved);

    // An edit to the template, or to the workflow file, resolves it again.
    await files.write('@frames/library.templates.json', templates(2));
    await files.write('@frames/team.workflows.json', workflowsFile({ check: workflow('After') }));
    await flush();
    const edited = await definitions();
    expect({
      title: edited.byRef.get(team)?.definition.title,
      steps: edited.byRef.get(templated)?.definition.execute,
    }).toEqual({ title: 'After', steps: { steps: [{ '@expr/literal': 2 }] } });
  });

  it('keeps a file with failed resolutions until a file they read appears', async () => {
    const path = '@frames/mixed.workflows.json';
    const files = await createFrameFixture({
      [path]: workflowsFile({
        plain: workflow('Plain'),
        templated: {
          enabled: true,
          title: 'Templated',
          schedule: false,
          use: { ref: './library.templates.json#check' },
        },
        connected: {
          ...workflow('Connected'),
          execute: { steps: [{ '@expr/connect': './team.connectors.json#log' }] },
        },
      }),
    });
    const store = files.store();
    const listing = async () => {
      const { entries, errors } = await store.listWorkflows();
      return {
        definitions: new Map(entries.map((entry) => [entry.name, entry.resolved])),
        failed: (errors.get(path) ?? []).length,
      };
    };

    const first = await listing();
    const again = await listing();
    expect({
      names: [...first.definitions.keys()],
      failed: first.failed,
      same: again.definitions.get('plain') === first.definitions.get('plain'),
    }).toEqual({ names: ['plain'], failed: 2, same: true });

    await files.write(
      '@frames/library.templates.json',
      JSON.stringify({
        templates: {
          workflows: {
            check: {
              partial: {
                parameters: { type: 'object', properties: {}, additionalProperties: false },
                template: { execute: { steps: [{ '@expr/literal': 1 }] } },
              },
            },
          },
        },
      }),
    );
    await flush();
    const templated = await listing();
    await files.write('@frames/team.connectors.json', {
      connectors: { log: { enabled: true, execute: { '@expr/log': { message: 'sent' } } } },
    });
    await flush();
    const connected = await listing();
    expect({
      templated: [[...templated.definitions.keys()].sort(), templated.failed],
      connected: [[...connected.definitions.keys()].sort(), connected.failed],
    }).toEqual({
      templated: [['plain', 'templated'], 1],
      connected: [['connected', 'plain', 'templated'], 0],
    });

    // The file resolved again, and the workflows document did not parse again:
    // the new resolved workflow holds the definition node of the document.
    const plain = connected.definitions.get('plain');
    expect({
      resolved: plain === first.definitions.get('plain'),
      node: plain?.source === first.definitions.get('plain')?.source,
    }).toEqual({ resolved: false, node: true });
  });

  it('resolves a file again after a read failed', async () => {
    const path = '@frames/templated.workflows.json';
    const library = '@frames/library.templates.json';
    const files = await createFrameFixture({
      [path]: workflowsFile({
        check: {
          enabled: true,
          title: 'Templated',
          schedule: false,
          use: { ref: './library.templates.json#check' },
        },
      }),
      [library]: JSON.stringify({
        templates: {
          workflows: {
            check: {
              partial: {
                parameters: { type: 'object', properties: {}, additionalProperties: false },
                template: { execute: { steps: [{ '@expr/literal': 1 }] } },
              },
            },
          },
        },
      }),
    });
    const store = files.store();
    const names = async () => (await store.listWorkflows()).entries.map((entry) => entry.name);
    files.failingReads.add(library);
    const failed = await names();
    files.failingReads.delete(library);
    expect({ failed, retried: await names() }).toEqual({ failed: [], retried: ['check'] });
  });

  it('validates the files the scheduler admits workflows from', async () => {
    const templates = JSON.stringify({
      templates: {
        workflows: {
          check: {
            partial: {
              parameters: { type: 'object', properties: {}, additionalProperties: false },
              template: { execute: { steps: [{ '@expr/literal': 1 }] } },
            },
          },
        },
      },
    });
    const files = await createFrameFixture({
      '@frames/valid.workflows.json': workflowsFile({ check: workflow('Valid') }),
      '@frames/invalid.workflows.json': JSON.stringify({ workflows: { check: 42 } }),
      '@frames/templated.workflows.json': workflowsFile({
        check: {
          enabled: true,
          title: 'Templated',
          schedule: false,
          use: { ref: './library.templates.json#check' },
        },
      }),
      '@frames/broken.workflows.json': JSON.stringify({
        workflows: { check: workflow('Broken') },
        extra: true,
      }),
    });
    const store = files.store();
    const errorsOf = async () =>
      Object.fromEntries(
        await Promise.all(
          [
            '@frames/valid.workflows.json',
            '@frames/invalid.workflows.json',
            '@frames/templated.workflows.json',
            '@frames/broken.workflows.json',
          ].map(async (path) => [
            path,
            (await store.validateWorkflowFile(path)).map((error) => error.name),
          ]),
        ),
      );

    expect(await errorsOf()).toEqual({
      '@frames/valid.workflows.json': [],
      '@frames/invalid.workflows.json': ['FrameValidationError'],
      // One error for the reference to the missing template file, and one for the workflow that uses it.
      '@frames/templated.workflows.json': ['FrameValidationError', 'FrameValidationError'],
      '@frames/broken.workflows.json': ['FrameValidationError'],
    });

    // After the template file is created, the workflow that uses it passes.
    await files.write('@frames/library.templates.json', templates);
    await flush();
    expect(await errorsOf()).toMatchObject({ '@frames/templated.workflows.json': [] });
  });

  it('revalidates workflow definitions after source and overlay edits', async () => {
    const path = '@frames/check.workflows.json';
    const overlayPath = '@frames/check.workflows.overrides.json';
    const files = await createFrameFixture({
      [path]: workflowsFile({ check: workflow('Before') }),
    });
    const store = files.store();
    const state = async () => ({
      listing: await serializeListing(store),
      errors: diagnosticIds((await store.validateAll()).diagnostics.errors),
    });
    const validState = (title: string) => ({
      listing: { entries: { [`${path}#check`]: title }, errors: [] },
      errors: [],
    });
    const invalidState = { listing: { entries: {}, errors: [path] }, errors: [path] };

    expect(await state()).toEqual(validState('Before'));
    await files.write(
      path,
      JSON.stringify({
        workflows: { check: { ...workflow('Invalid'), execute: { steps: [42] } } },
      }),
    );
    expect(await state()).toEqual(invalidState);
    await files.write(path, workflowsFile({ check: workflow('After') }));
    expect(await state()).toEqual(validState('After'));

    await files.write(overlayPath, JSON.stringify({ workflows: { check: { title: 42 } } }));
    expect(await state()).toEqual(invalidState);
    await files.write(overlayPath, { workflows: { check: { title: 'Overlaid' } } });
    expect(await state()).toEqual(validState('Overlaid'));
    await files.remove(overlayPath);
    expect(await state()).toEqual(validState('After'));
  });

  it('keeps old-revision workflow resolution independent of the current schema', async () => {
    const path = '@frames/old.workflows.json';
    const files = await createFrameFixture({
      [path]: JSON.stringify({
        workflows: {
          previous: { ...workflow('Previous'), previous_schema_field: true },
          malformed: null,
        },
      }),
    });
    const oldRevision = files.store({ schemaValidation: false });
    expect(await serializeListing(oldRevision)).toEqual({
      entries: { [`${path}#previous`]: 'Previous' },
      errors: [path],
    });
    expect(await serializeListing(files.store())).toEqual({ entries: {}, errors: [path] });
    expect(diagnosticIds((await oldRevision.validateAll()).diagnostics.errors)).toEqual([path]);
  });

  it('loads historical workflow overrides while rejecting them in the proposed workspace', async () => {
    const path = '@frames/old.workflows.json';
    const files = await createFrameFixture({
      [path]: workflowsFile({ previous: workflow('Previous') }),
      '@frames/old.workflows.overrides.json': JSON.stringify({
        workflows: {
          previous: {
            title: 'Historical override',
            execute: {
              changes: {
                from: 'samples',
                value: 'avg(Value)',
                window: '1d',
                source_retention: '7d',
                component_store: {},
              },
            },
          },
        },
      }),
    });
    expect(await serializeListing(files.store({ schemaValidation: false }))).toEqual({
      entries: { [`${path}#previous`]: 'Historical override' },
      errors: [],
    });
    expect(await serializeListing(files.store())).toEqual({ entries: {}, errors: [path] });
  });

  it('marks a workflow as local by the directory of its file', async () => {
    const shared = { kept: workflow('Shared'), patched: workflow('Shared too') };
    const workspace = await createFrameFixture({
      '@frames/team.workflows.json': workflowsFile(shared),
      '@frames/team.workflows.overrides.json': JSON.stringify({
        workflows: { patched: { title: 'Team' } },
      }),
      // A `.local` token in a file name names neither an overlay nor a local file.
      '@frames/team.workflows.local.json': JSON.stringify({
        workflows: { patched: { enabled: false }, introduced: workflow('Introduced') },
      }),
      '@frames/named.local.workflows.json': workflowsFile({ check: workflow('Named') }),
      '@frames/.local/ben/check.workflows.json': workflowsFile({ check: workflow('Ben') }),
      '@frames/ben.local/check.workflows.json': workflowsFile({ check: workflow('Ben too') }),
      '@frames/ben.local/check.workflows.overrides.json': JSON.stringify({
        workflows: { check: { title: 'Ben, overridden' } },
      }),
      '@frames/ben.localized/check.workflows.json': workflowsFile({ check: workflow('Shared') }),
    });
    const store = workspace.store({ instanceId: 'inst' });
    const { entries, errors } = await store.listWorkflows();
    expect([...errors]).toEqual([]);
    expect(
      Object.fromEntries(
        entries.map(({ ref, local, resolved }) => [
          ref,
          `${local ? 'local' : 'shared'}: ${resolved.definition.title}, enabled=${resolved.definition.enabled}`,
        ]),
      ),
    ).toEqual({
      '@frames/ben.localized/check.workflows.json#check': 'shared: Shared, enabled=true',
      '@frames/named.local.workflows.json#check': 'shared: Named, enabled=true',
      '@frames/team.workflows.json#kept': 'shared: Shared, enabled=true',
      '@frames/team.workflows.json#patched': 'shared: Team, enabled=true',
      '@frames/.local/inst/.local/ben/check.workflows.json#check': 'local: Ben, enabled=true',
      '@frames/.local/inst/ben.local/check.workflows.json#check':
        'local: Ben, overridden, enabled=true',
    });
  });

  it('lists standalone workflows and rejects workflows in frames and frame overlays', async () => {
    const workspace = await createFrameFixture({
      '@frames/checkout/checkout.workflows.json': workflowsFile({
        high_error_rate: workflow('High error rate'),
        slow_checkout: workflow('Slow checkout'),
      }),
      '@frames/services.frame.json': JSON.stringify({
        view: { tables: {} },
        workflows: { embedded_detector: workflow('Embedded detector') },
      }),
      '@frames/plain.frame.json': frameFile({}),
      '@frames/plain.frame.overrides.json': JSON.stringify({
        workflows: { embedded_detector: workflow('Embedded detector') },
      }),
    });
    const store = workspace.store();

    expect(await serializeListing(store)).toEqual({
      entries: {
        '@frames/checkout/checkout.workflows.json#high_error_rate': 'High error rate',
        '@frames/checkout/checkout.workflows.json#slow_checkout': 'Slow checkout',
      },
      errors: [],
    });
    expect(diagnosticIds((await store.validateAll()).diagnostics.errors)).toEqual([
      'plain',
      'services',
    ]);
  });

  it('skips a stale `enabled` override, keeps the other workflows, and warns about it', async () => {
    const workspace = await createFrameFixture({
      '@frames/team.workflows.json': workflowsFile({ kept: workflow('Kept') }),
      '@frames/team.workflows.overrides.json': JSON.stringify({
        workflows: { removed: { enabled: false }, kept: { enabled: false } },
      }),
      '@frames/services.workflows.json': workflowsFile({ check: workflow('Check') }),
      '@frames/services.workflows.overrides.json': JSON.stringify({
        workflows: { renamed: { enabled: false } },
      }),
    });
    const store = workspace.store();

    const { ok, diagnostics } = await store.validateAll();
    expect({
      ok,
      listing: await serializeListing(store),
      warnings: serializeDiagnosticsById(diagnostics.warnings),
    }).toEqual({
      ok: true,
      listing: {
        entries: {
          '@frames/team.workflows.json#kept': 'Kept',
          '@frames/services.workflows.json#check': 'Check',
        },
        errors: [],
      },
      warnings: {
        '@frames/team.workflows.json': [
          '/workflows/removed "@frames/team.workflows.overrides.json" sets `enabled` at /workflows/removed for an ' +
            'entry that "@frames/team.workflows.json" does not define. The entry has no effect; ' +
            'remove it from the overlay.',
        ],
        '@frames/services.workflows.json': [
          '/workflows/renamed "@frames/services.workflows.overrides.json" sets `enabled` at /workflows/renamed for an ' +
            'entry that "@frames/services.workflows.json" does not define. The entry has no effect; ' +
            'remove it from the overlay.',
        ],
      },
    });
  });

  it('resolves calendar schedule timezones to UTC by default and drops interval timezones', async () => {
    const workspace = await createFrameFixture({
      '@frames/library.templates.json': JSON.stringify({
        templates: {
          workflows: {
            check: { reference: { execute: { steps: [{ '@expr/literal': 1 }] } } },
          },
        },
      }),
      '@frames/detectors.workflows.json': workflowsFile({
        inline: { ...workflow('Inline'), schedule: { every: { day: { at: '07:00' } } } },
        amsterdam: {
          ...workflow('Amsterdam'),
          schedule: { every: { day: {} }, timezone: 'Europe/Amsterdam' },
        },
        interval: {
          ...workflow('Interval'),
          schedule: { every: '1m', timezone: 'Europe/Amsterdam' },
        },
        template: {
          enabled: true,
          title: 'Template',
          schedule: { every: { week: {} } },
          use: './library.templates.json#check',
        },
      }),
    });

    const { entries, errors } = await workspace.store().listWorkflows();
    expect([...errors]).toEqual([]);
    expect(
      Object.fromEntries(entries.map((entry) => [entry.name, entry.resolved.definition.schedule])),
    ).toEqual({
      inline: { every: { day: { at: '07:00' } }, timezone: 'UTC' },
      amsterdam: { every: { day: {} }, timezone: 'Europe/Amsterdam' },
      interval: { every: '1m' },
      template: { every: { week: {} }, timezone: 'UTC' },
    });
  });

  it('resolves workflow templates with defaults and pins their template closure', async () => {
    const workspace = await createFrameFixture({
      '@frames/library.templates.json': JSON.stringify({
        templates: {
          workflows: {
            check: {
              partial: {
                parameters: {
                  type: 'object',
                  properties: { threshold: { type: 'number', default: 5 } },
                  additionalProperties: false,
                },
                template: {
                  execute: {
                    steps: [{ '@expr/use': './values.templates.json#payload' }],
                  },
                },
              },
            },
          },
        },
      }),
      '@frames/values.templates.json': JSON.stringify({
        templates: {
          expressions: {
            payload: { reference: { '@expr/literal': { status: 'pinned' } } },
          },
        },
      }),
      '@frames/detectors.workflows.json': workflowsFile({
        check: {
          enabled: true,
          title: 'Check',
          schedule: false,
          use: { ref: './library.templates.json#check' },
        },
      }),
    });
    const store = workspace.store();

    const { entries, errors } = await store.listWorkflows();
    expect([...errors]).toEqual([]);
    expect(entries[0]?.resolved.definition).toEqual({
      title: 'Check',
      enabled: true,
      schedule: false,
      execute: {
        steps: [{ '@expr/use': '@frames/values.templates.json#payload' }],
      },
      template: {
        ref: '@frames/library.templates.json#/workflow/check',
        params: { threshold: 5 },
      },
      template_sources: [
        expect.objectContaining({ file_id: '@frames/library.templates.json' }),
        expect.objectContaining({ file_id: '@frames/values.templates.json' }),
      ],
    });
  });

  it('pins transitive template helpers used by an inline standalone workflow', async () => {
    const workspace = await createFrameFixture({
      '@frames/check.workflows.json': workflowsFile({
        check: {
          enabled: true,
          title: 'Check',
          schedule: false,
          execute: { steps: [{ '@expr/use': './library.templates.json#payload' }] },
        },
      }),
      '@frames/library.templates.json': {
        templates: {
          expressions: {
            payload: { reference: { '@expr/use': './values.templates.json#payload' } },
          },
          blocks: { explanation: { reference: { '@block/text': 'Included' } } },
        },
      },
      '@frames/values.templates.json': {
        templates: {
          expressions: { payload: { reference: { '@expr/literal': 'loaded' } } },
        },
      },
    });

    const listing = await workspace.store().listWorkflows();

    expect([...listing.errors]).toEqual([]);
    expect(listing.entries[0]?.resolved.definition.template).toBeUndefined();
    expect(listing.entries[0]?.resolved.definition.template_sources).toEqual([
      {
        file_id: '@frames/library.templates.json',
        templates: expect.objectContaining({
          expressions: expect.any(Object),
          blocks: expect.any(Object),
        }),
      },
      {
        file_id: '@frames/values.templates.json',
        templates: expect.objectContaining({ expressions: expect.any(Object) }),
      },
    ]);
  });

  it('pins helpers in a template library and their external dependencies', async () => {
    const workspace = await createFrameFixture({
      '@frames/service.templates.json': {
        templates: {
          expressions: {
            local: { reference: { '@expr/use': './shared.templates.json#value' } },
          },
        },
      },
      '@frames/service.workflows.json': workflowsFile({
        check: {
          enabled: true,
          title: 'Check',
          schedule: false,
          execute: { steps: [{ '@expr/use': './service.templates.json#local' }] },
        },
      }),
      '@frames/shared.templates.json': {
        templates: {
          expressions: { value: { reference: { '@expr/literal': 'external' } } },
        },
      },
    });

    const listing = await workspace.store().listWorkflows();

    expect([...listing.errors]).toEqual([]);
    expect(
      listing.entries[0]?.resolved.definition.template_sources?.map(({ file_id }) => file_id),
    ).toEqual(['@frames/service.templates.json', '@frames/shared.templates.json']);
  });

  it('preserves template parameter expressions for runtime context resolution', async () => {
    const workspace = await createFrameFixture({
      '@frames/library.templates.json': JSON.stringify({
        templates: {
          workflows: {
            check: {
              partial: {
                parameters: {
                  type: 'object',
                  properties: { threshold: { type: 'number', default: 0.05 } },
                  additionalProperties: false,
                },
                template: {
                  execute: {
                    threshold: {
                      emit: { log: {} },
                      from: 'traces',
                      value: 'ErrorRate',
                      alert: {
                        levels: {
                          warning: { above: { '@expr/get_context': 'threshold' } },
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
      '@frames/detectors.workflows.json': workflowsFile({
        check: {
          enabled: true,
          title: 'Check',
          schedule: false,
          use: { ref: './library.templates.json#check' },
        },
      }),
    });

    const listing = await workspace.store().listWorkflows();
    expect([...listing.errors]).toEqual([]);
    expect(listing.entries[0]?.resolved.definition).toMatchObject({
      execute: {
        threshold: {
          alert: {
            levels: { warning: { above: { '@expr/get_context': 'threshold' } } },
          },
        },
      },
      template: { params: { threshold: 0.05 } },
    });
  });

  it('builds one detection node for all uses of a workflow template', async () => {
    const template = {
      partial: {
        parameters: {
          type: 'object',
          properties: { threshold: { type: 'number', default: 0.05 } },
          additionalProperties: false,
        },
        template: {
          execute: {
            threshold: {
              emit: { log: {} },
              from: 'traces',
              value: 'ErrorRate',
              alert: {
                levels: { warning: { above: { '@expr/get_context': 'threshold' } } },
              },
            },
          },
        },
      },
    };
    const use = (title: string, ref: string, threshold: number) => ({
      enabled: true,
      title,
      schedule: false,
      use: { ref, params: { threshold } },
    });
    const workspace = await createFrameFixture({
      '@frames/library.templates.json': JSON.stringify({
        templates: { workflows: { check: template } },
      }),
      '@frames/detectors.workflows.json': JSON.stringify({
        templates: { workflows: { local: template } },
        workflows: {
          strict: use('strict', './library.templates.json#check', 0.01),
          lenient: use('lenient', './library.templates.json#check', 0.5),
          local_strict: use('local_strict', '#local', 0.01),
          local_lenient: use('local_lenient', '#local', 0.5),
        },
      }),
    });

    const { entries, errors } = await workspace.store().listWorkflows();
    expect([...errors]).toEqual([]);
    const nodes = Object.fromEntries(
      entries.map((entry) => [entry.resolved.definition.title, entry.resolved.source]),
    );
    const detection = (title: string) => workflowDetectionNode(nodes[title]!);
    expect({
      library: detection('strict') === detection('lenient'),
      local: detection('local_strict') === detection('local_lenient'),
      acrossTemplates: detection('strict') === detection('local_strict'),
      settings: workflowDetectionStep(nodes.strict!) === workflowDetectionStep(nodes.lenient!),
    }).toEqual({ library: true, local: true, acrossTemplates: false, settings: false });
  });

  it('does not list workflow templates that contain configured-workflow fields', async () => {
    const workspace = await createFrameFixture({
      '@frames/invalid.templates.json': JSON.stringify({
        templates: {
          workflows: {
            invalid: {
              reference: {
                enabled: false,
                schedule: false,
                execute: { steps: [{ '@expr/literal': 1 }] },
              },
            },
          },
        },
      }),
      '@frames/detectors.workflows.json': workflowsFile({
        invalid: {
          enabled: true,
          title: 'Invalid template',
          schedule: false,
          use: { ref: './invalid.templates.json#invalid' },
        },
      }),
    });
    const store = workspace.store();

    const listing = await store.listWorkflows();
    expect(listing.entries).toEqual([]);
    expect([...listing.errors.keys()]).toEqual(['@frames/detectors.workflows.json']);
    expect((await store.validateAll()).ok).toBe(false);
  });

  it('rejects reserved parameter declarations even when the use omits them', async () => {
    const workspace = await createFrameFixture({
      '@frames/invalid.templates.json': JSON.stringify({
        templates: {
          workflows: {
            invalid: {
              partial: {
                parameters: {
                  type: 'object',
                  properties: { _runtime: { type: 'string' } },
                  additionalProperties: false,
                },
                template: { execute: { steps: [{ '@expr/literal': 1 }] } },
              },
            },
          },
        },
      }),
      '@frames/detectors.workflows.json': workflowsFile({
        invalid: {
          enabled: true,
          title: 'Invalid parameter',
          schedule: false,
          use: { ref: './invalid.templates.json#invalid' },
        },
      }),
    });
    const listing = await workspace.store().listWorkflows();

    expect(listing.entries).toEqual([]);
    expect(listing.errors.get('@frames/detectors.workflows.json')?.[0]?.message).toContain(
      'Names beginning with "_" are reserved',
    );
  });

  it('skips an unparseable file and reports it, keeping the rest', async () => {
    const workspace = await createFrameFixture({
      '@frames/broken.workflows.json': '{ not json',
      '@frames/ok.workflows.json': workflowsFile({ detector: workflow('Detector') }),
    });
    const store = workspace.store();

    expect(await serializeListing(store)).toEqual({
      entries: { '@frames/ok.workflows.json#detector': 'Detector' },
      errors: ['@frames/broken.workflows.json'],
    });
  });

  it('validates workflows files in validateAll, including use-ref targets', async () => {
    const invalid = {
      workflows: { detector: { title: 'No steps', enabled: true, schedule: false } },
    };
    const workspace = await createFrameFixture({
      '@frames/invalid.workflows.json': JSON.stringify(invalid),
      '@frames/dangling.workflows.json': workflowsFile({
        detector: {
          enabled: true,
          title: 'Dangling ref',
          schedule: false,
          execute: { steps: [{ '@expr/use': './missing.templates.json#tpl' }] },
        },
      }),
      '@frames/valid.workflows.json': workflowsFile({ detector: workflow('Valid') }),
    });
    const store = workspace.store();

    const report = await store.validateAll();
    expect({
      ok: report.ok,
      matched: report.matched,
      errors: diagnosticIds(report.diagnostics.errors),
    }).toEqual({
      ok: false,
      matched: 3,
      errors: ['@frames/dangling.workflows.json', '@frames/invalid.workflows.json'],
    });
  });

  it('excludes malformed inline definitions from executable listings and preserves valid siblings', async () => {
    const workspace = await createFrameFixture({
      '@frames/monitoring.workflows.json': JSON.stringify({
        workflows: {
          invalid: { title: 'Missing execution', enabled: true, schedule: { every: '1m' } },
          valid: workflow('Valid'),
        },
      }),
    });
    const store = workspace.store();
    try {
      expect(await serializeListing(store)).toEqual({
        entries: { '@frames/monitoring.workflows.json#valid': 'Valid' },
        errors: ['@frames/monitoring.workflows.json'],
      });
    } finally {
      store.dispose();
    }
  });

  it('rejects duplicate workflow names under one owner', async () => {
    const workspace = await createFrameFixture({
      // A template use belongs to the host of its workflow file.
      '@frames/services.frame.json': frameFile({}),
      '@frames/services.workflows.json': workflowsFile({ errors: workflow('Services') }),
      '@frames/services/a.workflows.json': workflowsFile({ errors: workflow('A') }),
      '@frames/services/b.workflows.json': workflowsFile({ slow: workflow('B') }),
      '@frames/services/library.templates.json': JSON.stringify({
        templates: {
          workflows: { check: { reference: { execute: { steps: [{ '@expr/literal': 1 }] } } } },
        },
      }),
      '@frames/hosts.frame.json': frameFile({}),
      '@frames/hosts.workflows.json': workflowsFile({ slow: workflow('Hosts') }),
      '@frames/hosts/c.workflows.json': workflowsFile({
        errors: workflow('Other owner'),
        slow: {
          enabled: true,
          title: 'Template',
          schedule: { every: '1m' },
          use: '../services/library.templates.json#check',
        },
      }),
      // These workflow files have no frame in their route.
      '@frames/loose/one.workflows.json': workflowsFile({ errors: workflow('One') }),
      '@frames/loose/two.workflows.json': workflowsFile({ errors: workflow('Two') }),
    });
    const store = workspace.store();

    expect(serializeDiagnosticsById((await store.validateAll()).diagnostics.errors)).toEqual({
      '@frames/services.workflows.json': [
        '/workflows/errors Workflow "errors" conflicts with @frames/services/a.workflows.json#errors. Workflows owned by "services" must have unique names.',
      ],
      '@frames/services/a.workflows.json': [
        '/workflows/errors Workflow "errors" conflicts with @frames/services.workflows.json#errors. Workflows owned by "services" must have unique names.',
      ],
      '@frames/hosts.workflows.json': [
        '/workflows/slow Workflow "slow" conflicts with @frames/hosts/c.workflows.json#slow. Workflows owned by "hosts" must have unique names.',
      ],
      '@frames/hosts/c.workflows.json': [
        '/workflows/slow Workflow "slow" conflicts with @frames/hosts.workflows.json#slow. Workflows owned by "hosts" must have unique names.',
      ],
    });
    // Check the unselected files, but report only the selected file.
    const selected = await store.validateAll({
      only: new Set(['@frames/services/a.workflows.json']),
    });
    expect(diagnosticIds(selected.diagnostics.errors)).toEqual([
      '@frames/services/a.workflows.json',
    ]);
  });

  it('rejects duplicate workflow names across a + layer and the frame that owns it', async () => {
    const workspace = await createFrameFixture({
      '@frames/hosts.frame.json': frameFile({}),
      '@frames/hosts.workflows.json': workflowsFile({ errors: workflow('Hosts') }),
      '@frames/hosts/+/detections/index.frame.json': frameFile({}),
      '@frames/hosts/+/detections/layer.workflows.json': workflowsFile({
        errors: workflow('Layer'),
      }),
    });

    expect(
      serializeDiagnosticsById((await workspace.store().validateAll()).diagnostics.errors),
    ).toEqual({
      '@frames/hosts.workflows.json': [
        '/workflows/errors Workflow "errors" conflicts with @frames/hosts/+/detections/layer.workflows.json#errors. Workflows owned by "hosts" must have unique names.',
      ],
      '@frames/hosts/+/detections/layer.workflows.json': [
        '/workflows/errors Workflow "errors" conflicts with @frames/hosts.workflows.json#errors. Workflows owned by "hosts" must have unique names.',
      ],
    });
  });

  it('rejects workflows whose borrowed frame is parameterized, scheduled or not', async () => {
    const workspace = await createFrameFixture({
      // A workflow under a dynamic route segment cannot bind ServiceName.
      '@frames/services/{ServiceName}/index.frame.json': frameFile({
        scope: { params: ['ServiceName'] },
      }),
      '@frames/services/{ServiceName}/nested.workflows.json': workflowsFile({
        detector: workflow('Under a dynamic segment'),
        manual: { ...workflow('Manual'), schedule: false },
      }),
      // A plain frame is fine, and so is a workflow with no frame at all.
      '@frames/plain.frame.json': frameFile({}),
      '@frames/plain/ok.workflows.json': workflowsFile({ detector: workflow('Ok') }),
      '@frames/standalone.workflows.json': workflowsFile({ detector: workflow('Standalone') }),
    });
    const store = workspace.store();

    const placement =
      'Workflows cannot use a route with unbound params. Place the workflow in a value folder such as "services/redis/" for "services/{ServiceName}", or beside an unparameterized frame with `group_by` set to the entity column.';
    const report = await store.validateAll();
    expect(serializeDiagnosticsById(report.diagnostics.errors)).toEqual({
      '@frames/services/{ServiceName}/nested.workflows.json': [
        `/workflows/detector Workflow "@frames/services/{ServiceName}/nested.workflows.json#detector" uses frame "services/{ServiceName}", whose route requires values for ServiceName. ${placement}`,
        `/workflows/manual Workflow "@frames/services/{ServiceName}/nested.workflows.json#manual" uses frame "services/{ServiceName}", whose route requires values for ServiceName. ${placement}`,
      ],
    });

    // Per-file validation, which the scheduler runs, reports the same placement.
    expect(
      Object.fromEntries(
        await Promise.all(
          [
            '@frames/services/{ServiceName}/nested.workflows.json',
            '@frames/plain/ok.workflows.json',
          ].map(async (path) => [
            path,
            (await store.validateWorkflowFile(path, { purpose: 'execution' })).flatMap(
              issueSummaries,
            ),
          ]),
        ),
      ),
    ).toEqual({
      '@frames/services/{ServiceName}/nested.workflows.json': [
        'workflow_parameterized_view /workflows/detector',
        'workflow_parameterized_view /workflows/manual',
      ],
      '@frames/plain/ok.workflows.json': [],
    });

    // The dispatch path refuses the same views, so a run never evaluates unscoped.
    await expect(
      hostViewInstance(store, '@frames/services/{ServiceName}/nested.workflows.json'),
    ).rejects.toSatisfy(WorkflowViewParameterizedError.is);
    expect(
      (await hostViewInstance(store, '@frames/plain/ok.workflows.json')).route?.fileFrame
        .frameDocumentId,
    ).toBe('plain');
    expect((await hostViewInstance(store, '@frames/standalone.workflows.json')).route).toBeNull();
  });

  it('reports SQL text built from context values in validateAll and per-file validation', async () => {
    const interpolated = (title: string): AuthoredWorkflowDefinition => ({
      ...workflow(title),
      execute: {
        steps: [
          {
            '@expr/query': { from: 'spans', where: { '@expr/handlebars': "Route = '{{route}}'" } },
          },
        ],
      },
    });
    const workspace = await createFrameFixture({
      '@frames/plain.frame.json': frameFile({}),
      '@frames/plain.workflows.json': workflowsFile({ sibling: interpolated('Sibling') }),
      '@frames/plain/check.workflows.json': workflowsFile({ check: interpolated('Check') }),
    });
    const store = workspace.store();

    const paths = ['@frames/plain.workflows.json', '@frames/plain/check.workflows.json'];
    expect(
      Object.fromEntries(
        await Promise.all(
          paths.map(async (path) => [
            path,
            (await store.validateWorkflowFile(path, { purpose: 'execution' })).flatMap(
              issueSummaries,
            ),
          ]),
        ),
      ),
    ).toEqual({
      '@frames/plain.workflows.json': [
        'sql_text_interpolation /workflows/sibling/execute/steps/0/@expr~1query/where/@expr~1handlebars',
      ],
      '@frames/plain/check.workflows.json': [
        'sql_text_interpolation /workflows/check/execute/steps/0/@expr~1query/where/@expr~1handlebars',
      ],
    });
    expect(diagnosticIds((await store.validateAll()).diagnostics.errors)).toEqual([
      '@frames/plain.workflows.json',
      '@frames/plain/check.workflows.json',
    ]);
  });

  it('resolves one parameterized view per host route until its scope changes', async () => {
    const services = frameFile({ scope: { params: { ServiceName: 'service_name' } } });
    const workspace = await createFrameFixture({
      '@frames/services/{ServiceName}/index.frame.json': services,
      '@frames/services/redis/index.frame.json': frameFile({}),
      '@frames/services/redis/alert.workflows.json': workflowsFile({ detector: workflow('Redis') }),
      '@frames/plain.frame.json': frameFile({}),
      '@frames/plain.workflows.json': workflowsFile({ detector: workflow('Plain') }),
    });
    const store = workspace.store();
    const resolve = (path: string) => store.resolveHostRoute(path);
    const redis = '@frames/services/redis/alert.workflows.json';
    const first = await resolve(redis);
    const again = await resolve(redis);
    const plain = await resolve('@frames/plain.workflows.json');
    const redisAfterPlain = await resolve(redis);
    await workspace.write(
      '@frames/services/{ServiceName}/index.frame.json',
      frameFile({ scope: { params: { ServiceName: 'service_name' }, where: "Tier = 'backend'" } }),
    );
    await flush();
    const afterChain = await resolve(redis);
    expect({
      // The store keeps no instance and no invocation: each resolution binds
      // the parameterized view that the view node keeps for the route's scope.
      again: again.invocation.parameterized === first.invocation.parameterized,
      plain: plain.invocation.parameterized === first.invocation.parameterized,
      redisAfterPlain: redisAfterPlain.invocation.parameterized === first.invocation.parameterized,
      afterChain: afterChain.invocation.parameterized === first.invocation.parameterized,
      values: [first.invocation.values.params, plain.invocation.values.params],
    }).toEqual({
      again: true,
      plain: false,
      redisAfterPlain: true,
      afterChain: false,
      values: [{ ServiceName: 'redis' }, {}],
    });
  });

  it('drops a host route when a file its resolution depends on changes', async () => {
    const SVC = '@frames/svc/index.frame.json';
    const BASE = '@frames/base/index.frame.json';
    const PATH = '@frames/svc/detectors.workflows.json';
    const OTHER = '@frames/other/detectors.workflows.json';
    const base = (timestamp: string) =>
      frameFile({ view: { tables: { events: { table: { from: 'events', timestamp } } } } });
    const importer = (definition: Partial<FrameDefinition>) =>
      frameFile({ view: { imports: { base: { tables: ['events'] } }, tables: {} }, ...definition });
    const workspace = await createFrameFixture({
      [BASE]: base('Timestamp'),
      [SVC]: importer({}),
      [PATH]: workflowsFile({ detector: workflow('Detector') }),
      '@frames/other/index.frame.json': frameFile({}),
      [OTHER]: workflowsFile({ detector: workflow('Other') }),
    });
    const store = workspace.store();
    const frameId = store.workflowHostFrameId(PATH)!;
    /** Resolves the host route, applies `edit`, and returns whether the store dropped the route. */
    const changes = async (edit: () => Promise<void>) => {
      const before = await store.resolveHostRoute(PATH);
      const kept = store.holdsHostRoute(before) && (await store.resolveHostRoute(PATH)) === before;
      await edit();
      await flush();
      return kept && !store.holdsHostRoute(before);
    };
    expect({
      frameId,
      unhosted: store.workflowHostFrameId('@frames/loose.workflows.json'),
      otherWorkflowsFile: await changes(() =>
        workspace.write(OTHER, workflowsFile({ detector: workflow('Edited') })),
      ),
      ownWorkflowsFile: await changes(() =>
        workspace.write(PATH, workflowsFile({ detector: workflow('Edited') })),
      ),
      hostFrame: await changes(() =>
        workspace.write(SVC, importer({ settings: { default_timerange: { from: 'now-1d' } } })),
      ),
      importedFrame: await changes(() => workspace.write(BASE, base('TimeUnix'))),
      hostedResources: await changes(() =>
        workspace.write('@frames/svc/acceleration.resources.json', { resources: {} }),
      ),
      page: await changes(() =>
        workspace.write('@frames/svc/index.page.json', {
          title: 'Svc',
          page: { '@block/text': 'Svc' },
        }),
      ),
      frameCreated: await changes(() =>
        workspace.write(
          '@frames/svc/{Name}/index.frame.json',
          frameFile({ scope: { params: { Name: 'name' } } }),
        ),
      ),
      frameRemoved: await changes(() => workspace.remove('@frames/other/index.frame.json')),
    }).toEqual({
      frameId: 'svc',
      unhosted: null,
      otherWorkflowsFile: false,
      ownWorkflowsFile: false,
      hostFrame: true,
      importedFrame: true,
      hostedResources: true,
      page: true,
      frameCreated: true,
      frameRemoved: true,
    });
  });

  it('holds a resolved workflow until an update drops the entry of its file', async () => {
    const PATH = '@frames/plain.workflows.json';
    const workspace = await createFrameFixture({
      '@frames/plain.frame.json': frameFile({}),
      [PATH]: workflowsFile({ detector: workflow('Plain') }),
    });
    const store = workspace.store();
    const resolved = async () =>
      (await store.listWorkflows(ALL_CATALOG_FILES)).entries.find((entry) => entry.path === PATH)!
        .resolved;
    const first = await resolved();
    const built = WorkflowNode.of(
      first.definition,
      { ref: first.ref, contextDocuments: [] },
      TEST_NODE_HOST,
    );
    /** What the store answers to a lease request, with a granted lease released. */
    const leased = (workflow: WorkflowNode) => {
      const lease = store.leaseWorkflow(PATH, workflow);
      if (typeof lease === 'string') {
        return lease;
      }
      lease[Symbol.dispose]();
      return 'leased';
    };
    const held = { listed: leased(first), built: leased(built) };
    await workspace.write(PATH, workflowsFile({ detector: workflow('Edited') }));
    await flush();
    const dropped = leased(first);
    const second = await resolved();
    expect({
      held,
      dropped,
      replaced: second !== first,
      afterReload: { first: leased(first), second: leased(second) },
    }).toEqual({
      held: { listed: 'leased', built: 'unheld' },
      dropped: 'retired',
      replaced: true,
      afterReload: { first: 'retired', second: 'leased' },
    });
  });

  it('binds the scope a concrete override route fixes, like the page beside it', async () => {
    const workspace = await createFrameFixture({
      '@frames/services/{ServiceName}/index.frame.json': frameFile({
        scope: { params: { ServiceName: 'service_name' }, where: "Tier = 'backend'" },
      }),
      // The override declares no params; its route still binds ServiceName.
      '@frames/services/redis/index.frame.json': frameFile({}),
      '@frames/services/redis/alert.workflows.json': workflowsFile({ detector: workflow('Redis') }),
      '@frames/plain.frame.json': frameFile({}),
    });
    const store = workspace.store();

    const report = await store.validateAll();
    expect(report.diagnostics.errors).toEqual([]);
    const resolved = await hostViewInstance(store, '@frames/services/redis/alert.workflows.json');
    // The override reads the column and the filter from the parameterized
    // frame it shadows.
    const redisScope = {
      params: { ServiceName: { column: 'service_name', value: 'redis' } },
      bindings: {},
      where: ["Tier = 'backend'"],
      frameId: 'services/redis',
      hostFrameId: 'services/redis',
    };
    expect([
      resolved.route?.fileFrame.frameDocumentId,
      snapshotScope(resolved),
      resolved.route?.descendants,
    ]).toEqual(['services/redis', redisScope, []]);
    const plain = await hostViewInstance(store, '@frames/plain.workflows.json');
    expect(snapshotScope(plain)).toEqual({
      params: {},
      bindings: {},
      where: [],
      frameId: 'plain',
      hostFrameId: 'plain',
    });
  });

  it('reads the view of the frame that configures a template use, not of the template file', async () => {
    const workspace = await createFrameFixture({
      '@frames/library.frame.json': frameFile({}),
      '@frames/library.templates.json': JSON.stringify({
        templates: {
          workflows: {
            check: {
              reference: { execute: { steps: [{ '@expr/literal': 1 }] } },
            },
          },
        },
      }),
      '@frames/services/{ServiceName}/index.frame.json': frameFile({
        scope: { params: { ServiceName: 'service_name' } },
      }),
      '@frames/services/redis/index.frame.json': frameFile({}),
      '@frames/services/redis/alert.workflows.json': workflowsFile({
        check: {
          enabled: true,
          title: 'Redis check',
          schedule: { every: '1m' },
          use: '../../library.templates.json#check',
        },
      }),
    });
    const store = workspace.store();

    expect((await store.validateAll()).diagnostics.errors).toEqual([]);
    const resolved = await hostViewInstance(store, '@frames/services/redis/alert.workflows.json');
    expect([resolved.route?.fileFrame.frameDocumentId, snapshotScope(resolved).params]).toEqual([
      'services/redis',
      { ServiceName: { column: 'service_name', value: 'redis' } },
    ]);
  });

  it('lists descendant routes and their parameter columns', async () => {
    const workspace = await createFrameFixture({
      '@frames/services/index.frame.json': frameFile({}),
      '@frames/services/{ServiceName}/index.frame.json': frameFile({
        scope: { params: ['ServiceName'] },
      }),
      '@frames/services/{ServiceName}/operations/{Operation}/index.frame.json': frameFile({
        scope: { params: ['Operation'] },
      }),
      '@frames/services/index.workflows.json': workflowsFile({ detector: workflow('Errors') }),
    });
    const store = workspace.store();
    const resolved = await hostViewInstance(store, '@frames/services/index.workflows.json');
    expect([resolved.route?.fileFrame.frameDocumentId, resolved.route?.descendants]).toEqual([
      'services',
      [
        { id: 'services/{ServiceName}', params: ['ServiceName'] },
        {
          id: 'services/{ServiceName}/operations/{Operation}',
          params: ['ServiceName', 'Operation'],
        },
      ],
    ]);
  });

  it('uses the frame at a file ID, then the frame hosting its folder', async ({
    onTestFinished,
  }) => {
    const workspace = await createFrameFixture({
      '@frames/services/index.frame.json': frameFile({}),
      '@frames/services/foo.frame.json': frameFile({}),
    });
    const store = workspace.store();
    onTestFinished(() => store.dispose());
    const paths = [
      '@frames/services/foo.workflows.json',
      '@frames/services/index.workflows.json',
      '@frames/services/foo.frame.json',
      '@frames/services/other.workflows.json',
      '@frames/services/nested/other.workflows.json',
    ];
    const views = await Promise.all(paths.map((path) => hostViewInstance(store, path)));
    expect(
      Object.fromEntries(
        paths.map((path, i) => [path, views[i]!.route?.fileFrame.frameDocumentId]),
      ),
    ).toEqual({
      '@frames/services/foo.workflows.json': 'services/foo',
      '@frames/services/index.workflows.json': 'services',
      '@frames/services/foo.frame.json': 'services/foo',
      '@frames/services/other.workflows.json': 'services',
      '@frames/services/nested/other.workflows.json': 'services',
    });
  });

  it('uses the matching {Name} frame for a value folder', async () => {
    const workspace = await createFrameFixture({
      '@frames/services.frame.json': frameFile({}),
      '@frames/services/{ServiceName}/index.frame.json': frameFile({
        scope: { params: { ServiceName: 'service_name' } },
      }),
      '@frames/services/redis/a.workflows.json': workflowsFile({ check: workflow('Redis A') }),
      '@frames/services/redis/b.workflows.json': workflowsFile({ check: workflow('Redis B') }),
      '@frames/services/checkout/index.workflows.json': workflowsFile({
        check: workflow('Checkout'),
      }),
      // The file name does not bind `{ServiceName}`; `services` hosts the file.
      '@frames/services/alerts.workflows.json': workflowsFile({ check: workflow('Alerts') }),
    });
    const store = workspace.store();

    const { entries } = await store.listWorkflows();
    const service = (frameId: string) => ({
      frameDocumentId: 'services/{ServiceName}',
      routeId: 'services/{ServiceName}',
      matchedPath: 'services/{ServiceName}',
      frameId,
    });
    expect(Object.fromEntries(entries.map((entry) => [entry.ref, entry.fileFrame]))).toEqual({
      '@frames/services/alerts.workflows.json#check': {
        frameDocumentId: 'services',
        routeId: 'services',
        matchedPath: 'services',
        frameId: 'services',
      },
      '@frames/services/checkout/index.workflows.json#check': service('services/checkout'),
      '@frames/services/redis/a.workflows.json#check': service('services/redis'),
      '@frames/services/redis/b.workflows.json#check': service('services/redis'),
    });
    const redis = await hostViewInstance(store, '@frames/services/redis/a.workflows.json');
    expect(snapshotScope(redis)).toEqual({
      params: { ServiceName: { column: 'service_name', value: 'redis' } },
      bindings: {},
      where: [],
      frameId: 'services/redis',
      hostFrameId: 'services/redis',
    });
    // Only the two `services/redis` files share a workflow name.
    expect(diagnosticIds((await store.validateAll()).diagnostics.errors)).toEqual([
      '@frames/services/redis/a.workflows.json',
      '@frames/services/redis/b.workflows.json',
    ]);
  });

  it('rejects a flat file at a folder that fills a {Name} segment, or at a {Name} segment', async () => {
    const workspace = await createFrameFixture({
      '@frames/services/{ServiceName}/index.frame.json': frameFile({
        scope: { params: ['ServiceName'] },
      }),
      '@frames/services/redis/index.frame.json': frameFile({}),
      '@frames/services/redis.workflows.json': workflowsFile({ check: workflow('Flat') }),
      '@frames/services/{ServiceName}.workflows.json': workflowsFile({
        check: { ...workflow('Flat {Name}'), schedule: false },
      }),
    });
    const store = workspace.store();

    const report = await store.validateAll();
    expect(serializeDiagnosticsById(report.diagnostics.errors)).toEqual({
      '@frames/services/redis.workflows.json': [
        '/ "@frames/services/redis.workflows.json" conflicts with the {Name} folder for "services/redis". Move it to "@frames/services/redis/index.workflows.json".',
      ],
      '@frames/services/{ServiceName}.workflows.json': [
        '/ "@frames/services/{ServiceName}.workflows.json" uses a {Name} segment as a filename. Move it to "@frames/services/{ServiceName}/index.workflows.json".',
      ],
    });
    expect(
      (await store.validateWorkflowFile('@frames/services/redis.workflows.json')).flatMap(
        issueSummaries,
      ),
    ).toEqual(['route_flat_instance_file']);
    await expect(
      hostViewInstance(store, '@frames/services/redis.workflows.json'),
    ).rejects.toSatisfy(RouteLayoutError.is);
  });

  it('reports workflow names declared twice in workflows files and overlaid files', async () => {
    const entry = JSON.stringify(workflow('Check'));
    const twice = (name: string) =>
      `{"${name}": ${entry}, "${name}_other": ${entry}, "${name}": ${entry}}`;
    const workspace = await createFrameFixture({
      '@frames/file.workflows.json': `{"workflows": ${twice('file')}}`,
      '@frames/overlaid.workflows.json': `{"workflows": ${twice('overlaid')}}`,
      '@frames/overlaid.workflows.overrides.json': JSON.stringify({
        workflows: { overlaid_other: { title: 'Overridden' } },
      }),
      '@frames/once.workflows.json': workflowsFile({ once: workflow('Once') }),
    });

    const report = await workspace.store().validateAll();
    const duplicate =
      'the file declares this workflow more than once; validation uses the last declaration.';
    expect(serializeDiagnosticsById(report.diagnostics.errors)).toEqual({
      '@frames/file.workflows.json': [`/workflows/file ${duplicate}`],
      '@frames/overlaid.workflows.json': [`/workflows/overlaid ${duplicate}`],
    });
  });

  it('reports an every that does not divide a day evenly', async () => {
    const every = (value: string): AuthoredWorkflowDefinition => ({
      ...workflow(value),
      schedule: { every: value },
    });
    const workspace = await createFrameFixture({
      '@frames/cadence.workflows.json': workflowsFile({
        five_hours: every('5h'),
        six_hours: every('6h'),
        two_days: every('2d'),
        seven_minutes: every('7m'),
      }),
    });

    const report = await workspace.store().validateAll();
    const uneven =
      'does not divide a day evenly. Use an interval that divides 24 hours (such as "5m", "1h" or "6h") or a whole number of days (such as "2d").';
    expect(serializeDiagnosticsById(report.diagnostics.errors)).toEqual({
      '@frames/cadence.workflows.json': [
        `/workflows/five_hours/schedule/every every "5h" ${uneven}`,
        `/workflows/seven_minutes/schedule/every every "7m" ${uneven}`,
      ],
    });
  });

  it('preserves semantic diagnostics for complete JSONC workflow documents', async () => {
    const path = '@frames/cadence.workflows.json';
    const value = workflowsFile({
      check: { ...workflow('Check'), schedule: { every: '7m' } },
    });
    const workspace = await createFrameFixture({ [path]: value.replace(/}$/, ',}') });
    const store = workspace.store();
    expect((await store.validateWorkflowFile(path)).flatMap(issueSummaries)).toEqual([
      'json_syntax',
      'workflow_schedule /workflows/check/schedule/every',
    ]);
  });

  it('reports a malformed workflows file instead of throwing from validateAll', async () => {
    const workspace = await createFrameFixture({
      '@frames/empty.workflows.json': '{}',
      '@frames/null-map.workflows.json': '{"workflows": null}',
      '@frames/null-entry.workflows.json': '{"workflows": {"detector": null}}',
    });
    const store = workspace.store();

    const report = await store.validateAll();
    expect(diagnosticIds(report.diagnostics.errors)).toEqual([
      '@frames/empty.workflows.json',
      '@frames/null-entry.workflows.json',
      '@frames/null-map.workflows.json',
    ]);
  });

  it('grants no lease on the workflow nodes of a workflows file with a failed read, and disposes none', async () => {
    const path = '@frames/monitor.workflows.json';
    const secretPath = '@frames/token.secret.json';
    const files = await createFrameFixture({
      [path]: {
        workflows: {
          monitor: {
            title: 'Monitor',
            enabled: true,
            schedule: false,
            execute: {
              threshold: {
                from: 'readings',
                value: 'value',
                emit: false,
                alert: { levels: { warning: { above: 1 } }, emit: false },
                then: { notify: { ref: './actions.templates.json#send' } },
              },
            },
          },
        },
      },
      '@frames/actions.templates.json': {
        templates: {
          expressions: {
            send: {
              reference: {
                '@expr/http': {
                  url: 'https://example.com',
                  authentication: { bearer: { '@expr/secret': './token.secret.json' } },
                },
              },
            },
          },
        },
      },
      [secretPath]: { source: { env: { name: 'NOEMATA_SECRET_TOKEN' } } },
    });
    files.failingReads.add(secretPath);
    const store = files.store();
    const monitor = async () => (await store.listWorkflows()).entries[0]!.resolved;

    const first = await monitor();
    const second = await monitor();
    const unkept = {
      rebuilt: second !== first,
      leases: [store.leaseWorkflow(path, first), store.leaseWorkflow(path, second)],
    };
    files.failingReads.clear();
    const read = await monitor();
    const lease = store.leaseWorkflow(path, read);

    expect({
      unkept,
      afterRead: {
        first: { disposed: first.disposed, lease: store.leaseWorkflow(path, first) },
        kept: (await monitor()) === read,
        leased: typeof lease,
      },
    }).toEqual({
      unkept: { rebuilt: true, leases: ['unheld', 'unheld'] },
      afterRead: { first: { disposed: false, lease: 'unheld' }, kept: true, leased: 'object' },
    });
    store.dispose();
  });

  it('never repopulates a cache from a load that an update overtook', async () => {
    // A read issued before an edit must not land in the caches after the
    // update dropped them: the stale document would be pinned until the file
    // changed again.
    const path = '@frames/wf.workflows.json';
    const before = withHash({
      path,
      contents: { string: workflowsFile({ detector: workflow('Before') }) },
    });
    const after = withHash({
      path,
      contents: { string: workflowsFile({ detector: workflow('After') }) },
    });
    const gate = Promise.withResolvers<void>();
    const readStarted = Promise.withResolvers<void>();
    let gated = true;
    // A layer that serves both versions by hash, and holds its first read until the gate opens.
    const memory = new MemoryLayer({ id: 'memory', files: [before] });
    const layer: WritableFileLayer & WatchableFileLayer = {
      id: memory.id,
      serves: memory.serves,
      writes: memory.writes,
      list: (scope, known, signal) => memory.list(scope, known, signal),
      read: async (entries) => {
        readStarted.resolve();
        if (gated) {
          await gate.promise;
        }
        return entries.map((entry) => ({ file: entry.hash === before.hash ? before : after }));
      },
      apply: (mutations, signal) => memory.apply(mutations, signal),
      watch: (listener) => memory.watch(listener),
    };
    const { signal } = new AbortController();
    const directory = new LayeredWorkingDirectory({
      layers: [layer],
      scope: ALL_FILES,
      contents: null,
      onRefreshError: (error) => {
        throw error;
      },
      signal,
    });
    await directory.refresh(signal);
    const store = new FrameStore(directory.select(ALL_FILES), {
      dialect: TEST_VIEW_DIALECT,
      credentials: null,
      planner: null,
    });

    const stalled = store.listWorkflows();
    // The edit lands while the document read is in flight.
    await readStarted.promise;
    gated = false;
    await directory.mutate([{ write: { ...after, condition: { always: {} } } }], signal);
    gate.resolve();
    const overtaken = (await stalled).entries.map((entry) => entry.resolved);
    const current = (await store.listWorkflows()).entries.map((entry) => entry.resolved);
    expect({
      overtaken: overtaken.map((workflow) => workflow.definition.title),
      current: current.map((workflow) => workflow.definition.title),
      // The store grants no lease on the workflow node of the overtaken load.
      overtakenLease: store.leaseWorkflow(path, overtaken[0]!),
      currentLease: typeof store.leaseWorkflow(path, current[0]!),
    }).toEqual({
      overtaken: ['Before'],
      current: ['After'],
      overtakenLease: 'retired',
      currentLease: 'object',
    });
    store.dispose();
  });

  it('keeps no host route from a resolve that an update overtook', async () => {
    const path = '@frames/svc/wf.workflows.json';
    const framePath = '@frames/svc/index.frame.json';
    const frame = (timestamp: string) =>
      withHash({
        path: framePath,
        contents: {
          string: JSON.stringify({
            view: { tables: { logs: { table: { from: 'otel_logs', timestamp } } } },
          }),
        },
      });
    const before = frame('Timestamp');
    const after = frame('TimestampTime');
    const gate = Promise.withResolvers<void>();
    const readStarted = Promise.withResolvers<void>();
    let gated = true;
    // A layer that serves both frame versions by hash, and holds the frame reads until the gate opens.
    const memory = new MemoryLayer({
      id: 'memory',
      files: [
        before,
        withHash({ path, contents: { string: workflowsFile({ detector: workflow('Detector') }) } }),
      ],
    });
    const layer: WritableFileLayer & WatchableFileLayer = {
      id: memory.id,
      serves: memory.serves,
      writes: memory.writes,
      list: (scope, known, signal) => memory.list(scope, known, signal),
      read: async (entries, signal) => {
        if (!entries.some((entry) => entry.path === framePath)) {
          return memory.read(entries, signal);
        }
        readStarted.resolve();
        if (gated) {
          await gate.promise;
        }
        return entries.map((entry) => ({ file: entry.hash === before.hash ? before : after }));
      },
      apply: (mutations, signal) => memory.apply(mutations, signal),
      watch: (listener) => memory.watch(listener),
    };
    const { signal } = new AbortController();
    const directory = new LayeredWorkingDirectory({
      layers: [layer],
      scope: ALL_FILES,
      contents: null,
      onRefreshError: (error) => {
        throw error;
      },
      signal,
    });
    await directory.refresh(signal);
    const store = new FrameStore(directory.select(ALL_FILES), {
      dialect: TEST_VIEW_DIALECT,
      credentials: null,
      planner: null,
    });

    const stalled = store.resolveHostRoute(path);
    // The edit of the host frame lands while its read is in flight.
    await readStarted.promise;
    gated = false;
    await directory.mutate([{ write: { ...after, condition: { always: {} } } }], signal);
    gate.resolve();
    const overtaken = await stalled;
    const heldAfterResolve = store.holdsHostRoute(overtaken);
    const current = await store.resolveHostRoute(path);

    expect({
      overtaken: heldAfterResolve,
      resolvedAgain: current !== overtaken,
      current: store.holdsHostRoute(current),
      kept: (await store.resolveHostRoute(path)) === current,
      text: workflowViewText(current)?.includes('TimestampTime'),
    }).toEqual({ overtaken: false, resolvedAgain: true, current: true, kept: true, text: true });
    store.dispose();
  });

  it('picks up workflows file changes through workspace reactivity', async () => {
    const files = await createFrameFixture({
      '@frames/checkout.workflows.json': workflowsFile({ detector: workflow('Before') }),
    });
    const store = files.store();
    expect((await serializeListing(store)).entries).toEqual({
      '@frames/checkout.workflows.json#detector': 'Before',
    });

    await files.write(
      '@frames/checkout.workflows.json',
      workflowsFile({ detector: workflow('After'), added: workflow('Added') }),
    );
    await flush();

    expect((await serializeListing(store)).entries).toEqual({
      '@frames/checkout.workflows.json#added': 'Added',
      '@frames/checkout.workflows.json#detector': 'After',
    });
  });
});

/** Summarizes each validation issue by kind and pointer, or returns the error name. */
function issueSummaries(error: Error): string[] {
  return FrameValidationError.is(error)
    ? error.issues.map((issue) => `${issue.kind} ${issue.pointer}`.trimEnd())
    : [error.name];
}
