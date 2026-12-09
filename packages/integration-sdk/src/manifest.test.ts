import { describe, expect, it } from 'vitest';
import { parseIntegrationPackage, resolvePackageEntry } from './manifest.ts';
import { InvalidIntegrationManifestError } from './manifest_errors.ts';

const VALID = {
  name: '@acme/noemata-docker',
  version: '1.2.0',
  exports: './src/index.js',
  noemata: {
    id: 'docker',
    name: 'Docker',
    icon: 'container',
    description: 'Container metrics',
    category: 'containers',
    signals: ['metrics'],
    compatibility: '>=0.5.0 <0.7.0',
    requires: ['opentelemetry'],
    frames: './frames',
    settings: './settings.schema.json',
    revision_settings: ['version'],
  },
};

const BUNDLE = {
  name: '@acme/noemata-integrations',
  version: '2.0.0',
  exports: { './base': './base/index.js', './package.json': './package.json' },
  noemata: {
    compatibility: '>=0.5.0',
    integrations: {
      base: {
        name: 'Base',
        description: 'Shared views',
        category: 'opentelemetry',
        signals: ['traces'],
        required: true,
        entry: './base',
        frames: './base/frames',
      },
      agent: {
        name: 'Agent',
        description: 'Agent transcripts',
        category: 'coding',
        signals: ['logs'],
        requires: ['base'],
        hidden: true,
      },
    },
  },
};

describe('parseIntegrationPackage', () => {
  it('reads every manifest field and defaults the optional ones', () => {
    expect(parseIntegrationPackage(VALID)).toEqual({
      packageName: '@acme/noemata-docker',
      version: '1.2.0',
      compatibility: '>=0.5.0 <0.7.0',
      integrations: [
        {
          id: 'docker',
          entry: './src/index.js',
          manifest: {
            name: 'Docker',
            icon: 'container',
            description: 'Container metrics',
            category: 'containers',
            signals: ['metrics'],
            requires: ['opentelemetry'],
            frames: './frames',
            skills: null,
            settings: './settings.schema.json',
            revision_settings: ['version'],
            required: false,
            hidden: false,
          },
        },
      ],
    });
  });

  it('reads an icon file in the frame pack', () => {
    const [parsed] = parseIntegrationPackage({
      ...VALID,
      noemata: { ...VALID.noemata, icon: { file: 'brand/icon.svg' } },
    }).integrations;
    expect(parsed?.manifest.icon).toEqual({ file: 'brand/icon.svg' });
  });

  it('reads one icon file per color mode', () => {
    const icon = { file: { light: 'icon-light.svg', dark: 'icon-dark.svg' } };
    const [parsed] = parseIntegrationPackage({
      ...VALID,
      noemata: { ...VALID.noemata, icon },
    }).integrations;
    expect(parsed?.manifest.icon).toEqual(icon);
  });

  it('accepts a frames-only package without an entry module', () => {
    const { exports: _exports, ...withoutEntry } = VALID;
    const [parsed] = parseIntegrationPackage({
      ...withoutEntry,
      noemata: {
        ...VALID.noemata,
        requires: undefined,
        settings: undefined,
        revision_settings: undefined,
      },
    }).integrations;
    expect(parsed?.entry).toBeNull();
    expect(parsed?.manifest.requires).toEqual([]);
    expect(parsed?.manifest.settings).toBeNull();
  });

  it('reads a package with several integrations, each with its own entry export', () => {
    const parsed = parseIntegrationPackage(BUNDLE);
    expect(parsed.compatibility).toBe('>=0.5.0');
    expect(
      parsed.integrations.map(({ id, entry, manifest }) => ({
        id,
        entry,
        name: manifest.name,
        required: manifest.required,
        hidden: manifest.hidden,
        frames: manifest.frames,
      })),
    ).toEqual([
      {
        id: 'base',
        entry: './base/index.js',
        name: 'Base',
        required: true,
        hidden: false,
        frames: './base/frames',
      },
      { id: 'agent', entry: null, name: 'Agent', required: false, hidden: true, frames: null },
    ]);
  });

  it.each([
    ['a missing noemata field', { ...VALID, noemata: undefined }, '"noemata" field is missing'],
    [
      'an unknown category',
      { ...VALID, noemata: { ...VALID.noemata, category: 'cloud' } },
      '"category" must be one of',
    ],
    [
      'an unknown signal',
      { ...VALID, noemata: { ...VALID.noemata, signals: ['events'] } },
      '"signals" must be one of',
    ],
    [
      'an icon file outside the frame pack',
      { ...VALID, noemata: { ...VALID.noemata, icon: { file: '../icon.svg' } } },
      '"icon" must be an icon name or { "file": <SVG path in the frame pack, or { "light", "dark" } paths> }',
    ],
    [
      'an icon file that is not an SVG',
      { ...VALID, noemata: { ...VALID.noemata, icon: { file: 'icon.png' } } },
      '"icon" must be an icon name or { "file": <SVG path in the frame pack, or { "light", "dark" } paths> }',
    ],
    [
      'an icon file without a frame pack',
      { ...VALID, noemata: { ...VALID.noemata, frames: undefined, icon: { file: 'icon.svg' } } },
      '"icon" must be an icon name when the integration ships no frame pack',
    ],
    [
      'a missing compatibility range',
      { ...VALID, noemata: { ...VALID.noemata, compatibility: undefined } },
      '"compatibility" must be a non-empty string',
    ],
    [
      'a non-string requires entry',
      { ...VALID, noemata: { ...VALID.noemata, requires: [1] } },
      '"requires" must be a list of strings',
    ],
    [
      'a non-string revision_settings entry',
      { ...VALID, noemata: { ...VALID.noemata, revision_settings: [true] } },
      '"revision_settings" must be a list of strings',
    ],
    [
      'a non-boolean required flag',
      { ...VALID, noemata: { ...VALID.noemata, required: 'yes' } },
      '"required" must be a boolean',
    ],
    [
      'an empty integrations object',
      { ...BUNDLE, noemata: { ...BUNDLE.noemata, integrations: {} } },
      '"integrations" must be an object',
    ],
    [
      'an integration id that is not one lowercase path segment',
      {
        ...BUNDLE,
        noemata: {
          ...BUNDLE.noemata,
          integrations: { 'acme/metrics': BUNDLE.noemata.integrations.base },
        },
      },
      '"integrations" key "acme/metrics" is not an id',
    ],
    [
      'an integration entry that is not an object',
      { ...BUNDLE, noemata: { ...BUNDLE.noemata, integrations: { base: 'x' } } },
      '"integrations.base" must be an object',
    ],
    [
      'a package without an id',
      { ...VALID, noemata: { ...VALID.noemata, id: undefined } },
      '"id" must be a non-empty string',
    ],
    [
      'an id that is not one lowercase segment',
      { ...VALID, noemata: { ...VALID.noemata, id: '@acme/docker' } },
      '"id" "@acme/docker" is not an id',
    ],
    [
      'an integration missing its name',
      {
        ...BUNDLE,
        noemata: {
          ...BUNDLE.noemata,
          integrations: { base: { ...BUNDLE.noemata.integrations.base, name: undefined } },
        },
      },
      '"integrations.base.name" must be a non-empty string',
    ],
    [
      'an entry subpath the package does not export',
      {
        ...BUNDLE,
        noemata: {
          ...BUNDLE.noemata,
          integrations: { base: { ...BUNDLE.noemata.integrations.base, entry: './other' } },
        },
      },
      '"integrations.base.entry" names ./other, which "exports" does not provide',
    ],
  ])('rejects %s', (_label, packageJson, message) => {
    expect(() => parseIntegrationPackage(packageJson)).toThrow(InvalidIntegrationManifestError);
    expect(() => parseIntegrationPackage(packageJson)).toThrow(message);
  });
});

describe('resolvePackageEntry', () => {
  it.each([
    ['a string exports', { exports: './dist/index.js' }, './dist/index.js'],
    ['a dot export', { exports: { '.': './dist/index.js' } }, './dist/index.js'],
    [
      'a dot export with conditions',
      { exports: { '.': { types: './dist/index.d.ts', default: './dist/index.js' } } },
      './dist/index.js',
    ],
    [
      'an import condition over default',
      { exports: { '.': { import: './dist/index.mjs', default: './dist/index.cjs' } } },
      './dist/index.mjs',
    ],
    ['top-level conditions', { exports: { default: './dist/index.js' } }, './dist/index.js'],
    [
      'nested conditions',
      { exports: { '.': { import: { types: './dist/index.d.ts', default: './dist/index.js' } } } },
      './dist/index.js',
    ],
    ['a node-only condition', { exports: { '.': { node: './dist/index.js' } } }, './dist/index.js'],
    [
      'a require-only condition',
      { exports: { '.': { require: './dist/index.cjs' } } },
      './dist/index.cjs',
    ],
    ['a types-only dot export', { exports: { '.': { types: './dist/index.d.ts' } } }, null],
    ['main', { main: './index.js' }, './index.js'],
    ['subpath-only exports', { exports: { './testing': './dist/testing.js' } }, null],
    ['nothing', {}, null],
  ])('resolves %s', (_label, packageJson, expected) => {
    expect(resolvePackageEntry(packageJson)).toBe(expected);
  });

  it.each([
    ['a subpath export', { exports: { './base': './base/index.js' } }, './base/index.js'],
    [
      'a subpath export with conditions',
      { exports: { './base': { types: './base/index.d.ts', default: './base/index.js' } } },
      './base/index.js',
    ],
    ['a string exports', { exports: './index.js' }, null],
    ['top-level conditions', { exports: { default: './index.js' } }, null],
    ['main', { main: './index.js' }, null],
  ])('resolves ./base against %s', (_label, packageJson, expected) => {
    expect(resolvePackageEntry(packageJson, './base')).toBe(expected);
  });
});
