import { expect, it } from 'vitest';
import { withHash, textContents } from '@noemata/cwd/file_system';
import { templatesDocument } from '@noemata/frames-schema/schema_documents.ts';
import { templatesFileDefinitionSchema } from '@noemata/frames-schema/templates/templates_file_definition.ts';
import { FILE_SCRIPTS, migrateFiles } from './migration_registry.ts';
import { upgradeProjectConfig } from './migrations/0001_project_config.ts';
import { assertUpgradeableLayouts } from './legacy_layouts.ts';

const file = (value: unknown, path = '@frames/a.page.json') =>
  withHash({ path, contents: { string: JSON.stringify(value) } });
/** Converts one file with the per-file scripts; a workspace script reads the whole workspace. */
const migrate = (value: unknown, path?: string, version = 5) =>
  JSON.parse(
    textContents(migrateFiles([file(value, path)], [], version, FILE_SCRIPTS)[0]!.contents),
  );

it('preserves implicit enabled state, explicit disabled state, overlays and templates', () => {
  const workflow = {
    title: 'Probe',
    schedule: false,
    execute: { steps: [{ '@expr/literal': 1 }] },
  };
  const resource = { column: { table: 'spans', expression: 'Value * 2' } };
  expect({
    workflows: migrate(
      { workflows: { probe: workflow, disabled: { ...workflow, enabled: false } } },
      '@frames/a.workflows.json',
    ),
    resources: migrate(
      {
        resources: { twice: resource, disabled: { ...resource, enabled: false } },
        templates: { twice: { reference: resource } },
      },
      '@frames/a.resources.json',
    ),
    overlay: migrate(
      { resources: { twice: { column: { expression: 'Value * 3' } } } },
      '@frames/a.resources.overrides.json',
    ),
  }).toEqual({
    workflows: {
      workflows: {
        probe: { ...workflow, enabled: true },
        disabled: { ...workflow, enabled: false },
      },
    },
    resources: {
      resources: {
        twice: { ...resource, enabled: true },
        disabled: { ...resource, enabled: false },
      },
      templates: { twice: { reference: resource } },
    },
    overlay: { resources: { twice: { column: { expression: 'Value * 3' } } } },
  });
});

it('migrates declarations named literal while preserving their literal payloads', () => {
  const workflow = {
    title: 'Literal',
    schedule: false,
    execute: { steps: [{ '@expr/literal': { '@expr/from_secret': 'opaque' } }] },
  };
  expect(migrate({ workflows: { literal: workflow } }, '@frames/a.workflows.json')).toEqual({
    workflows: { literal: { ...workflow, enabled: true } },
  });
});

it('moves only historical row interactions and preserves nested expressions and non-row clicks', () => {
  const click = { '@block/drawer': { '@block/text': { '@expr/from_secret': 'key' } } };
  const nextClick = { '@block/drawer': { '@block/text': { '@expr/secret': 'key' } } };
  const link = { frame: { id: 'details' } };
  const nextLink = { route: { route: 'details' } };
  expect(
    migrate({
      table: { '@block/table': { click } },
      workflows: { '@block/workflows': { link } },
      waffle: { '@block/waffle': { link } },
      timeline: { '@block/timeline': { rail: { click, labels: { link } } } },
      tall: { '@block/timeline': { tall: { link, overflow: { cap: { click } } } } },
      button: { '@block/button': { click } },
      data: { '@expr/literal': { '@block/table': { click } } },
    }),
  ).toEqual({
    table: { '@block/table': { row_trigger: { click: nextClick } } },
    workflows: { '@block/workflows': { row_trigger: { link: nextLink } } },
    waffle: { '@block/waffle': { cell_trigger: { link: nextLink } } },
    timeline: {
      '@block/timeline': {
        rail: { event_trigger: { click: nextClick }, labels: { trigger: { link: nextLink } } },
      },
    },
    tall: {
      '@block/timeline': {
        tall: { event_trigger: { link: nextLink }, overflow: { cap: { click: nextClick } } },
      },
    },
    button: { '@block/button': { click: nextClick } },
    data: { '@expr/literal': { '@block/table': { click } } },
  });
  const current = { '@block/table': { link, row_trigger: { click } } };
  expect(migrate(current, undefined, 13)).toEqual({
    '@block/table': { link: nextLink, row_trigger: { click: nextClick } },
  });
});

it('rejects conflicting legacy interaction arms without choosing one', () => {
  expect(() => migrate({ '@block/table': { click: {}, link: {} } })).toThrow(
    'conflicting interactions',
  );
  expect(() => migrate({ '@block/table': { click: {}, row_trigger: {} } })).toThrow(
    'conflicting interactions',
  );
});

it('removes retired config options and preserves service and authentication choices', () => {
  const before = JSON.stringify(
    {
      autostart: true,
      agents: { claude_code: { fast_model: 'sonnet', model: 'opus' } },
      api: { authentication: 'signin' },
      collect: {},
      db: { clickhouse: { binary: { version: '26.4' } } },
    },
    null,
    2,
  );
  const after = upgradeProjectConfig(before);
  expect(JSON.parse(after)).toEqual({
    agents: { claude_code: { model: 'opus' } },
    api: { authentication: 'signin' },
    collect: {},
    db: { clickhouse: { binary: { version: '26.4' } } },
  });
  expect(upgradeProjectConfig(after)).toBe(after);
});

it('refuses layouts that change workflow identities before staging or refreshing packs', () => {
  expect(() =>
    assertUpgradeableLayouts([file({ workflows: { probe: {} } }, '@frames/a.frame.json')]),
  ).toThrow('workflow-state migration');
  expect(() =>
    assertUpgradeableLayouts([file({}, '@frames/@noemata/integration-docker/index.frame.json')]),
  ).toThrow('changes workflow refs');
  expect(() =>
    assertUpgradeableLayouts([file({ workflows: {} }, '@frames/a.frame.json')]),
  ).not.toThrow();
});

it('migrates shorthand fragments through arrays and escaped keys without resolving relative refs', () => {
  const source = {
    '0': [
      {
        'a/b~c': {
          extend: { '@expr/from_secret': './credentials/token' },
          '@expr/workflows': { frame: './jobs', source: { '@expr/from_secret': '../shared/key' } },
        },
        block: { extend: {}, '@block/table': { link: { frame: { id: './details' } } } },
        use: { '@block/use': './cards.templates.json#/block/card' },
      },
    ],
  };
  const result = migrate(source);
  expect(result).toEqual({
    '0': [
      {
        'a/b~c': {
          extend: { '@expr/secret': './credentials/token' },
          '@expr/from_workflows': { frame: './jobs', source: { '@expr/secret': '../shared/key' } },
        },
        block: {
          extend: {},
          '@block/table': { row_trigger: { link: { route: { route: './details' } } } },
        },
        use: { '@block/use': './cards.templates.json#/block/card' },
      },
    ],
  });
  expect(migrate(result)).toEqual(result);
});

it('keeps child migrations when parent row interactions move', () => {
  const link = { frame: { id: './details' } };
  const before = {
    '@block/table': {
      click: { '@block/waffle': { click: { '@block/workflows': { link } } } },
    },
  };
  expect(migrate(before)).toEqual({
    '@block/table': {
      row_trigger: {
        click: {
          '@block/waffle': {
            cell_trigger: {
              click: {
                '@block/workflows': { row_trigger: { link: { route: { route: './details' } } } },
              },
            },
          },
        },
      },
    },
  });
});

it('migrates block and expression templates named literal in their declaration maps', () => {
  const from = { '@expr/from_rows': [] };
  const link = { to: 'https://example.com/details' };
  const source = {
    templates: {
      blocks: { literal: { reference: { '@block/table': { from, link } } } },
      expressions: {
        literal: { reference: { '@expr/from_secret': './token.secret.json' } },
      },
    },
  };
  const result = migrate(source, '@frames/a.templates.json');
  expect(result).toEqual({
    templates: {
      blocks: { literal: { reference: { '@block/table': { from, row_trigger: { link } } } } },
      expressions: { literal: { reference: { '@expr/secret': './token.secret.json' } } },
    },
  });
  expect(
    templatesDocument.toValidator({ root: templatesFileDefinitionSchema }).validate(result).valid,
  ).toBe(true);
});

it('preserves literal payloads inside a template named literal', () => {
  const source = {
    templates: {
      expressions: {
        literal: { reference: { '@expr/literal': { '@expr/from_secret': './token.secret.json' } } },
      },
    },
  };
  expect(migrate(source, '@frames/a.templates.json')).toEqual(source);
});

it('preserves unrelated source text when renaming an expression', () => {
  const before = '{\n  "keep": [ 1,  2 ],\n  "value": {"@expr/from_secret": "./token" }\n}';
  const source = withHash({ path: '@frames/a.page.json', contents: { string: before } });
  expect(textContents(migrateFiles([source], [], 5)[0]!.contents)).toBe(
    before.replace('@expr/from_secret', '@expr/secret'),
  );
});

it('refuses expression renames that would replace an existing property', () => {
  expect(() => migrate({ '@expr/from_secret': 'old', '@expr/secret': 'new' })).toThrow(
    'choose one before upgrading',
  );
});
