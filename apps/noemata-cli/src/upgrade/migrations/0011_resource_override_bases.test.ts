import { expect, it } from 'vitest';
import { textContents, withHash, type File } from '@noemata/cwd/file_system';
import { AuthoredFileError } from '../helpers/authored_file_error.ts';
import { upgradeResourceOverrideBases } from './0011_resource_override_bases.ts';

const file = (path: string, value: unknown) =>
  withHash({ path, contents: { string: `${JSON.stringify(value, null, 2)}\n` } });

const text = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

/** Path and text of every file, sorted by path. */
const serialize = (files: readonly File[]) =>
  Object.fromEntries(
    [...files]
      .sort((a, b) => a.path.localeCompare(b.path))
      .map((entry) => [entry.path, textContents(entry.contents)]),
  );

/** The message of the error upgrading `files` raises, or `accepted`. */
function refusal(files: readonly File[]): string {
  try {
    upgradeResourceOverrideBases(files, 15);
  } catch (error) {
    if (AuthoredFileError.is(error)) {
      return error.message;
    }
    throw error;
  }
  return 'accepted';
}

const ENTRY_REQUESTS_OVERRIDE = {
  enabled: true,
  rollup: { variants: { '1m': { grain: '1m', retention: '7d' } } },
};

const OTEL_TRACES = '@frames/@opentelemetry/views/traces/acceleration.resources.json';
const OTEL_LOGS = '@frames/@opentelemetry/views/logs/acceleration.resources.json';
const OTEL_SERVICES_OVERRIDE =
  '@frames/@opentelemetry/services/acceleration.resources.overrides.json';
const OTEL_TRACES_OVERRIDE =
  '@frames/@opentelemetry/views/traces/acceleration.resources.overrides.json';

const tracesBase = file(OTEL_TRACES, {
  resources: {
    db_calls: { enabled: false, rollup: { from: 'db_calls', dimensions: ['ServiceName'] } },
    entry_requests: {
      enabled: false,
      rollup: { from: 'entry_requests', dimensions: ['ServiceName'] },
    },
  },
});
const logsBase = file(OTEL_LOGS, {
  resources: { log_counts: { enabled: false, rollup: { from: 'logs', dimensions: [] } } },
});
/** Another pack declares the same key; the search stays inside the override's pack. */
const noemataSpans = file('@frames/@noemata/views/spans/acceleration.resources.json', {
  resources: { entry_requests: { enabled: false, rollup: { from: 'spans', dimensions: [] } } },
});
const orphan = file(OTEL_SERVICES_OVERRIDE, {
  $schema: '../../../.data/schemas/resources.overrides.json',
  resources: { entry_requests: ENTRY_REQUESTS_OVERRIDE },
});

it('moves the entry_requests override from services/ to views/traces/ and drops the old file', () => {
  const upgraded = upgradeResourceOverrideBases([tracesBase, logsBase, noemataSpans, orphan], 15);
  expect(serialize(upgraded)).toEqual({
    [OTEL_TRACES]: textContents(tracesBase.contents),
    [OTEL_LOGS]: textContents(logsBase.contents),
    [noemataSpans.path]: textContents(noemataSpans.contents),
    [OTEL_TRACES_OVERRIDE]: [
      '{',
      '  "$schema": "../../../../.data/schemas/resources.overrides.json",',
      '  "resources": {',
      '    "entry_requests": {',
      '      "enabled": true,',
      '      "rollup": {',
      '        "variants": {',
      '          "1m": {',
      '            "grain": "1m",',
      '            "retention": "7d"',
      '          }',
      '        }',
      '      }',
      '    }',
      '  }',
      '}',
      '',
    ].join('\n'),
  });
  expect(upgradeResourceOverrideBases(upgraded, 15)).toEqual(upgraded);
});

it('merges moved entries into an existing override and keeps its text', () => {
  const existing = withHash({
    path: OTEL_TRACES_OVERRIDE,
    contents: {
      string: [
        '{',
        '    "$schema": "../../../../.data/schemas/resources.overrides.json",',
        '    "resources": {',
        '        "db_calls": { "enabled": true }',
        '    }',
        '}',
        '',
      ].join('\n'),
    },
  });
  const upgraded = upgradeResourceOverrideBases([tracesBase, existing, orphan], 15);
  expect(serialize(upgraded)).toEqual({
    [OTEL_TRACES]: textContents(tracesBase.contents),
    [OTEL_TRACES_OVERRIDE]: [
      '{',
      '    "$schema": "../../../../.data/schemas/resources.overrides.json",',
      '    "resources": {',
      '        "db_calls": { "enabled": true },',
      '        "entry_requests": {',
      '            "enabled": true,',
      '            "rollup": {',
      '                "variants": {',
      '                    "1m": {',
      '                        "grain": "1m",',
      '                        "retention": "7d"',
      '                    }',
      '                }',
      '            }',
      '        }',
      '    }',
      '}',
      '',
    ].join('\n'),
  });
  expect(upgradeResourceOverrideBases(upgraded, 15)).toEqual(upgraded);
});

it('keeps an identical entry the target already has and refuses a different one', () => {
  const same = file(OTEL_TRACES_OVERRIDE, {
    resources: { entry_requests: ENTRY_REQUESTS_OVERRIDE },
  });
  expect(serialize(upgradeResourceOverrideBases([tracesBase, same, orphan], 15))).toEqual({
    [OTEL_TRACES]: textContents(tracesBase.contents),
    [OTEL_TRACES_OVERRIDE]: textContents(same.contents),
  });
  const different = file(OTEL_TRACES_OVERRIDE, {
    resources: { entry_requests: { enabled: false } },
  });
  expect(refusal([tracesBase, different, orphan])).toBe(
    `${OTEL_SERVICES_OVERRIDE}:4:23: the base file "@frames/@opentelemetry/services/acceleration.resources.json" of this override is absent, and "${OTEL_TRACES_OVERRIDE}" sets "entry_requests" to other values; keep one of the two entries, then rerun the upgrade.`,
  );
});

it('splits the entries of one override across the files that declare them', () => {
  const split = file(OTEL_SERVICES_OVERRIDE, {
    resources: { log_counts: { enabled: true }, entry_requests: { enabled: true } },
  });
  expect(serialize(upgradeResourceOverrideBases([tracesBase, logsBase, split], 15))).toEqual({
    [OTEL_TRACES]: textContents(tracesBase.contents),
    [OTEL_LOGS]: textContents(logsBase.contents),
    [OTEL_TRACES_OVERRIDE]: text({
      $schema: '../../../../.data/schemas/resources.overrides.json',
      resources: { entry_requests: { enabled: true } },
    }),
    ['@frames/@opentelemetry/views/logs/acceleration.resources.overrides.json']: text({
      $schema: '../../../../.data/schemas/resources.overrides.json',
      resources: { log_counts: { enabled: true } },
    }),
  });
});

it('searches the whole @frames/ tree for an override outside a pack directory', () => {
  const custom = file('@frames/custom/acceleration.resources.json', {
    resources: { probe: { enabled: false, column: { table: 'logs', expression: '1' } } },
  });
  const outside = file('@frames/old/acceleration.resources.overrides.json', {
    resources: { probe: { enabled: true } },
  });
  expect(serialize(upgradeResourceOverrideBases([custom, outside], 15))).toEqual({
    [custom.path]: textContents(custom.contents),
    '@frames/custom/acceleration.resources.overrides.json': text({
      $schema: '../../.data/schemas/resources.overrides.json',
      resources: { probe: { enabled: true } },
    }),
  });
});

it('refuses a key that two files of the pack declare', () => {
  const duplicate = file(OTEL_LOGS, {
    resources: { entry_requests: { enabled: false, rollup: { from: 'logs', dimensions: [] } } },
  });
  expect(refusal([tracesBase, duplicate, orphan])).toBe(
    `${OTEL_SERVICES_OVERRIDE}:4:23: the base file "@frames/@opentelemetry/services/acceleration.resources.json" of this override is absent, and "entry_requests" is declared by "${OTEL_LOGS}", "${OTEL_TRACES}"; move the entry into the override of one of them, then rerun the upgrade.`,
  );
});

it('refuses a key that no file of the pack declares', () => {
  expect(refusal([logsBase, noemataSpans, orphan])).toBe(
    `${OTEL_SERVICES_OVERRIDE}:4:23: the base file "@frames/@opentelemetry/services/acceleration.resources.json" of this override is absent, and no \`*.resources.json\` file under "@frames/@opentelemetry/" declares "entry_requests"; move the entry into the override of the file that declares the resource, or remove it, then rerun the upgrade.`,
  );
});

it('refuses an override with a top-level key besides $schema and resources', () => {
  const extra = file(OTEL_SERVICES_OVERRIDE, {
    resources: { entry_requests: { enabled: true } },
    templates: {},
  });
  expect(refusal([tracesBase, extra])).toBe(
    `${OTEL_SERVICES_OVERRIDE}:7:16: the base file "@frames/@opentelemetry/services/acceleration.resources.json" of this override is absent, and the override has a top-level key "templates" besides \`$schema\` and \`resources\`; move each \`resources\` entry into the override of the file that declares it, then rerun the upgrade.`,
  );
});

it('leaves an override whose base exists, other kinds, and malformed files unchanged', () => {
  const servicesBase = file('@frames/@opentelemetry/services/acceleration.resources.json', {
    resources: { entry_requests: { enabled: false, rollup: { from: 'spans', dimensions: [] } } },
  });
  const frameOverride = file('@frames/@opentelemetry/services/index.frame.overrides.json', {
    view: {},
  });
  const malformed = withHash({
    path: '@frames/@opentelemetry/old/acceleration.resources.overrides.json',
    contents: { string: '{' },
  });
  const files = [tracesBase, servicesBase, orphan, frameOverride, malformed];
  expect(upgradeResourceOverrideBases(files, 15)).toEqual(files);
});
