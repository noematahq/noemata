import { expect, test } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { disableNodeAccounting, enableNodeAccounting } from '@noemata/sql/node_accounting.ts';
import { MergedDocument } from '../document/merged_document.ts';
import { applyOverlay, workflowsOverlay } from '../override/apply_overlay.ts';
import { checkAuthoredWorkflowDefinition } from '../store/validate_authored_workflow.ts';
import { validateWorkflowsFile } from '../store/validate_workflows_file.ts';
import { workflowDetectionNode } from '../testing/workflow_detection_node.ts';
import { workflowDetectionStep } from './workflow_detection_step.ts';
import { workflowsDocumentKind } from './workflows_document_kind.ts';

const PATH = '@frames/base/check.workflows.json';
const OVERRIDES = '@frames/base/check.workflows.overrides.json';

/** The document of the workflows file value `definition` at `path`. A document parses before validation. */
function workflowsDocument(definition: unknown, path = PATH) {
  return MergedDocument.fromText(workflowsDocumentKind, JSON.stringify(definition, null, 2), {
    path,
    cached: testInterning.cached,
  });
}

/** `base` with the overlay `override` at `path` applied. */
function overlaid(
  base: MergedDocument<'workflows_file_definition'>,
  override: unknown,
  path = OVERRIDES,
) {
  return applyOverlay(workflowsOverlay, base, JSON.stringify(override, null, 2), path);
}

/** A workflow entry with `program`, its `execute` or `use`. */
const entry = (program: object) => ({ title: 'Base', enabled: true, schedule: false, ...program });
const threshold = (value: string) => ({ execute: { threshold: { from: 'logs', value } } });

test("resolves relative paths in a workflow guide's cells against the workflows file", () => {
  const guide = [
    'How to read the restarts.',
    '```block',
    '{ "@block/md": { "file": "./guides/restarts.md" } }',
    '```',
    '```block',
    '{ "@block/use": "../shared.templates.json#/block/legend" }',
    '```',
  ].join('\n');
  const document = workflowsDocument(
    {
      workflows: {
        restarts: {
          title: 'Restarts',
          enabled: true,
          schedule: { every: '5m' },
          execute: { threshold: { from: 'logs', value: 'count()' } },
          guide,
        },
      },
    },
    '@frames/docker/detectors.workflows.json',
  );

  expect(String(document.definition.workflows.restarts!.guide).split('\n')).toEqual([
    'How to read the restarts.',
    '```block',
    '{',
    '  "@block/md": {',
    '    "file": "@frames/docker/guides/restarts.md"',
    '  }',
    '}',
    '```',
    '```block',
    '{',
    '  "@block/use": "@frames/shared.templates.json#/block/legend"',
    '}',
    '```',
  ]);
  expect([...document.refs.templateFiles]).toEqual(['@frames/shared.templates.json']);
});

test('qualifies the ref of a { use } guide and records its file as a lazy template file', () => {
  const document = workflowsDocument(
    {
      workflows: {
        restarts: {
          title: 'Restarts',
          enabled: true,
          schedule: { every: '5m' },
          execute: { threshold: { from: 'logs', value: 'count()' } },
          guide: { use: { ref: '../shared.templates.json#/block/legend', params: { unit: 's' } } },
        },
      },
    },
    '@frames/docker/detectors.workflows.json',
  );

  expect(document.definition.workflows.restarts!.guide).toEqual({
    use: { ref: '@frames/shared.templates.json#/block/legend', params: { unit: 's' } },
  });
  expect({
    templateFiles: [...document.refs.templateFiles],
    lazyTemplateFiles: [...document.refs.lazyTemplateFiles],
  }).toEqual({ templateFiles: [], lazyTemplateFiles: ['@frames/shared.templates.json'] });
});

test('records workflow names the source declares twice', () => {
  const entry = '{"title": "Check", "enabled": true, "schedule": false, "execute": {"steps": []}}';
  const text = `{"workflows": {"a": ${entry}, "b": ${entry}, "a": ${entry}}}`;
  expect([
    ...MergedDocument.fromText(workflowsDocumentKind, text, {
      path: '@frames/checks.workflows.json',
      cached: testInterning.cached,
    }).duplicateNames,
  ]).toEqual(['a']);
});

test('builds one definition node per entry when it parses', () => {
  const document = MergedDocument.fromText(
    workflowsDocumentKind,
    JSON.stringify({
      workflows: {
        errors: {
          title: 'Errors',
          enabled: true,
          schedule: { every: '5m' },
          execute: { threshold: { from: 'logs', value: 'count()', limit: 5 } },
        },
        steps: {
          title: 'Steps',
          enabled: true,
          schedule: false,
          execute: { steps: [{ '@expr/literal': 1 }] },
        },
        templated: {
          title: 'Templated',
          enabled: true,
          schedule: false,
          use: { ref: '../shared.templates.json#burn', params: { objective: 99.9 } },
        },
        shorthand: { title: 'Shorthand', enabled: true, schedule: false, use: '#local' },
        malformed: { title: 'Malformed', enabled: true, schedule: false },
      },
    }),
    { path: '@frames/svc/detectors.workflows.json', cached: testInterning.cached },
  );
  const { definitions } = document.definitionNode;
  const errors = definitions.get('errors')!;
  const detection = workflowDetectionStep(errors);
  expect({
    names: [...definitions.keys()],
    errors: {
      execute: Object.keys(errors.execute),
      detection: workflowDetectionNode(errors).body.kind,
      settings:
        detection !== null && !('error' in detection)
          ? Object.keys(detection.settings).sort()
          : null,
    },
    steps: workflowDetectionStep(definitions.get('steps')!),
    templated: definitions.get('templated')!.use,
    shorthand: definitions.get('shorthand')!.use,
    malformed: workflowDetectionStep(definitions.get('malformed')!),
  }).toEqual({
    names: ['errors', 'steps', 'templated', 'shorthand', 'malformed'],
    errors: { execute: ['detect'], detection: 'threshold', settings: ['parts', 'resolved'] },
    steps: null,
    templated: {
      ref: '@frames/shared.templates.json#/workflow/burn',
      fileId: '@frames/shared.templates.json',
      name: 'burn',
      params: { objective: 99.9 },
    },
    shorthand: {
      ref: '@frames/svc/detectors.workflows.json#/workflow/local',
      fileId: '@frames/svc/detectors.workflows.json',
      name: 'local',
      params: null,
    },
    malformed: null,
  });
});

test('preserves source identity and authored pointers through chained overlays', () => {
  const base = workflowsDocument({
    workflows: {
      test: {
        title: 'Base',
        enabled: true,
        schedule: false,
        execute: { steps: [{ '@expr/from_rows': [{}] }] },
        then: { keep: './keep.templates.json#action', replace: './old.templates.json#action' },
      },
    },
  });
  const first = overlaid(
    base,
    {
      workflows: {
        test: {
          then: {
            replace: {
              ref: './new.templates.json#action',
              params: { credential: { '@expr/secret': './token.secret.json' } },
            },
          },
        },
      },
    },
    '@frames/custom/check.workflows.overrides.json',
  );
  const merged = overlaid(
    first,
    { workflows: { test: { title: 'Last' } } },
    '@frames/last/check.workflows.overrides.json',
  );

  const pointer = '/workflows/test/then/replace/params/credential';
  const secret = first.getFragment(pointer);
  const source = merged
    .sourceDocuments()
    .find((document) => secret !== undefined && document.getPointer(secret) !== undefined);
  expect({
    keptIdentity:
      merged.getFragment('/workflows/test/then/keep') ===
      base.getFragment('/workflows/test/then/keep'),
    secretIdentity: merged.getFragment(pointer) === secret,
    pointer: secret && merged.getPointer(secret),
    secret,
    sourcePath: source?.path,
    sourceLocation: merged.getLocation(pointer),
    refs: [...merged.refs.templateFiles].sort(),
    sources: merged.sources.map((document) => document.path),
  }).toEqual({
    keptIdentity: true,
    secretIdentity: true,
    pointer,
    secret: { '@expr/secret': '@frames/custom/token.secret.json' },
    sourcePath: '@frames/custom/check.workflows.overrides.json',
    sourceLocation: source?.getLocation(pointer),
    refs: ['@frames/base/keep.templates.json', '@frames/custom/new.templates.json'],
    sources: [
      PATH,
      '@frames/custom/check.workflows.overrides.json',
      '@frames/last/check.workflows.overrides.json',
    ],
  });
  expect(merged.formatSnippet(pointer, 0)).toBe(source?.formatSnippet(pointer, 0));
});

test('reads the template files of a merged file from the uses that the merged value holds', () => {
  const base = workflowsDocument({
    workflows: {
      replaced: entry({ use: './old.templates.json#workflow' }),
      kept: entry({ use: './kept.templates.json#workflow' }),
    },
  });
  const merged = overlaid(
    base,
    { workflows: { replaced: { use: './active.templates.json#workflow' } } },
    '@frames/custom/check.workflows.overrides.json',
  );

  expect({
    base: [...base.refs.templateFiles].sort(),
    merged: [...merged.refs.templateFiles].sort(),
  }).toEqual({
    base: ['@frames/base/kept.templates.json', '@frames/base/old.templates.json'],
    merged: ['@frames/base/kept.templates.json', '@frames/custom/active.templates.json'],
  });
});

test('records each use outside a fragment as a declaration use and keeps its file while the merged value holds it', () => {
  const cell = (ref: string) =>
    ['Text', '```block', JSON.stringify({ '@block/use_lazy': ref }), '```'].join('\n');
  const base = workflowsDocument({
    workflows: {
      used: {
        ...entry({ use: './detectors.templates.json#workflow' }),
        guide: { use: './guides.templates.json#/block/used' },
      },
      replaced: entry({ use: './old.templates.json#workflow' }),
      written: {
        ...entry(threshold('count()')),
        guide: cell('./cells.templates.json#/block/card'),
      },
    },
  });
  const merged = overlaid(
    base,
    {
      workflows: {
        // An overlay cannot state a guide, so the base's guide stays with the entry.
        used: { title: 'Renamed' },
        replaced: { use: './active.templates.json#workflow' },
        written: { enabled: false },
        added: entry({ use: './added.templates.json#workflow' }),
        // A stale entry is not merged, so it declares no use.
        absent: { enabled: false },
      },
    },
    '@frames/custom/check.workflows.overrides.json',
  );
  const refs = (document: MergedDocument<'workflows_file_definition'>) => ({
    declarationUses: document.refs.declarationUses.map(
      ({ kind, pointer, lazy }) => `${kind} ${pointer}${lazy ? ' (lazy)' : ''}`,
    ),
    templateFiles: [...document.refs.templateFiles].sort(),
    lazyTemplateFiles: [...document.refs.lazyTemplateFiles].sort(),
  });

  expect({
    base: refs(base),
    merged: refs(merged),
    stale: merged.staleOverrideEntries.length,
  }).toEqual({
    base: {
      declarationUses: [
        'block /workflows/used/guide/use (lazy)',
        'entry /workflows/used/use',
        'entry /workflows/replaced/use',
      ],
      templateFiles: ['@frames/base/detectors.templates.json', '@frames/base/old.templates.json'],
      lazyTemplateFiles: [
        '@frames/base/cells.templates.json',
        '@frames/base/guides.templates.json',
      ],
    },
    merged: {
      declarationUses: [
        'block /workflows/used/guide/use (lazy)',
        'entry /workflows/used/use',
        'entry /workflows/replaced/use',
        'entry /workflows/added/use',
      ],
      templateFiles: [
        '@frames/base/detectors.templates.json',
        '@frames/custom/active.templates.json',
        '@frames/custom/added.templates.json',
      ],
      lazyTemplateFiles: [
        '@frames/base/cells.templates.json',
        '@frames/base/guides.templates.json',
      ],
    },
    stale: 1,
  });
});

test('keeps the node of each workflow an overlay leaves unchanged, and the lowered detection of each unchanged execute', () => {
  const base = workflowsDocument({
    workflows: {
      untouched: entry(threshold('count()')),
      disabled: entry(threshold('count()')),
      replaced: entry(threshold('count()')),
      templated: entry({ use: { ref: './lib.templates.json#check', params: { limit: 1 } } }),
      retargeted: entry({ use: './lib.templates.json#check' }),
    },
  });
  const merged = overlaid(base, {
    workflows: {
      disabled: { enabled: false, title: 'Off' },
      replaced: threshold('countIf(1)'),
      templated: { enabled: false },
      retargeted: { use: './other.templates.json#check' },
      added: entry(threshold('count()')),
    },
  });
  const { definitions } = merged.definitionNode;

  expect(
    Object.fromEntries(
      [...definitions].map(([name, node]) => {
        const inherited = base.definitionNode.definitions.get(name);
        const step = workflowDetectionStep(node);
        return [
          name,
          {
            node: node === inherited,
            detection:
              step !== null && inherited !== undefined && step === workflowDetectionStep(inherited),
          },
        ];
      }),
    ),
  ).toEqual({
    untouched: { node: true, detection: true },
    disabled: { node: false, detection: true },
    replaced: { node: false, detection: false },
    templated: { node: false, detection: false },
    retargeted: { node: false, detection: false },
    added: { node: false, detection: false },
  });
  expect(definitions.get('disabled')!.definition).toMatchObject({ enabled: false, title: 'Off' });
  expect(definitions.get('retargeted')!.use?.fileId).toBe('@frames/base/other.templates.json');
});

test('keeps the materialization issue of a base workflow until an overlay replaces its execute', () => {
  const lazy = { execute: { steps: [{ '@expr/use_lazy': './lazy.templates.json#rows' }] } };
  const base = workflowsDocument({ workflows: { kept: entry(lazy), replaced: entry(lazy) } });
  const merged = overlaid(base, {
    workflows: { kept: { title: 'Renamed' }, replaced: threshold('count()') },
  });

  const issues = (document: MergedDocument) =>
    document.materializationIssues.map(({ kind, pointer }) => `${kind} ${pointer}`);
  expect({ base: issues(base), merged: issues(merged) }).toEqual({
    base: [
      'workflow_lazy_template /workflows/kept/execute/steps/0',
      'workflow_lazy_template /workflows/replaced/execute/steps/0',
    ],
    merged: ['workflow_lazy_template /workflows/kept/execute/steps/0'],
  });
});

test('keeps the schema check of an entry on its node, which a merge shares for an unchanged entry', () => {
  const calls: unknown[] = [];
  const check = (definition: unknown) => {
    calls.push(definition);
    return checkAuthoredWorkflowDefinition(definition);
  };
  const base = workflowsDocument({
    workflows: { kept: entry(threshold('count()')), changed: entry(threshold('count()')) },
  });
  const { definitionNode } = base;
  const kept = definitionNode.definitions.get('kept')!;
  const first = definitionNode.entryCheck(kept, check);

  // A check of the whole file does not replace the entry check made before it.
  validateWorkflowsFile(base, PATH);
  const merged = overlaid(base, { workflows: { changed: { title: 'Changed' } } });
  const changed = merged.definitionNode.definitions.get('changed')!;

  expect({
    kept: first,
    again: definitionNode.entryCheck(kept, check) === first,
    merged: merged.definitionNode.entryCheck(kept, check) === first,
    // The merged file has no recorded check, so its changed entry is checked.
    changed: merged.definitionNode.entryCheck(changed, check),
    // The base file passed its check, so its other entry is valid without one.
    valid: definitionNode.entryCheck(definitionNode.definitions.get('changed')!, check),
    calls,
  }).toEqual({
    kept: { definition: base.definition.workflows.kept },
    again: true,
    merged: true,
    changed: { definition: merged.definition.workflows.changed },
    valid: { definition: base.definition.workflows.changed },
    calls: [base.definition.workflows.kept, merged.definition.workflows.changed],
  });
});

test('builds nodes only for the workflows that an overlay changes', () => {
  const base = workflowsDocument({
    workflows: {
      errors: entry(threshold('count()')),
      latency: entry(threshold('avg(Duration)')),
      templated: entry({ use: '#burn' }),
    },
    templates: { workflows: { burn: { reference: threshold('count()') } } },
  });
  /** The query node constructions of the overlay's parse and merge, one line per node kind and path. */
  const constructions = (override: unknown) => {
    const accounting = enableNodeAccounting();
    try {
      overlaid(base, override);
      return accounting
        .report()
        .totals.map((row) => `${row.kind} ${row.path} ${row.constructions}`)
        .sort();
    } finally {
      disableNodeAccounting();
    }
  };

  expect({
    unchanged: constructions({}),
    oneEntry: constructions({ workflows: { latency: { title: 'Latency' } } }),
  }).toEqual({
    unchanged: ['document_definition uncached 1', 'workflows_file_definition uncached 1'],
    oneEntry: [
      'document_definition uncached 1',
      'workflow_definition uncached 1',
      'workflows_file_definition uncached 1',
    ],
  });
});
