import { describe, expect, it } from 'vitest';
import { withHash } from '@noemata/cwd/file_system';
import {
  FILE_SCRIPTS,
  migrateFiles,
  UPGRADE_SCRIPTS,
  WORKSPACE_SCRIPTS,
} from './migration_registry.ts';

const file = (text: string, path = '@frames/test.frame.json') =>
  withHash({ path, contents: { string: text } });

describe('upgrade scripts', () => {
  it('renames nested expressions, preserves literal data, and is idempotent', () => {
    const before = file(
      JSON.stringify({
        expr: { '@expr/workflows': { input: { '@expr/from_secret': 'key' } } },
        data: { literal: { '@expr/from_secret': 'data' } },
        literal: { '@expr/literal': { '@expr/from_secret': 'data' } },
        custom: { constructor: 'plain' },
      }),
    );
    const upgraded = migrateFiles([before], [], 5);
    expect(
      JSON.parse('string' in upgraded[0]!.contents ? upgraded[0]!.contents.string : ''),
    ).toEqual({
      expr: { '@expr/from_workflows': { input: { '@expr/secret': 'key' } } },
      data: { literal: { '@expr/from_secret': 'data' } },
      literal: { '@expr/literal': { '@expr/from_secret': 'data' } },
      custom: { constructor: 'plain' },
    });
    expect(migrateFiles(upgraded, [], 5)).toEqual(upgraded);
    expect(
      migrateFiles(
        [before],
        UPGRADE_SCRIPTS.map(({ id }) => id),
        13,
      ),
    ).toEqual([before]);
  });

  it('runs a workspace script over the whole list after the file scripts', () => {
    const base = file(
      JSON.stringify({ resources: { entry_requests: { enabled: false, rollup: {} } } }),
      '@frames/@otel/views/traces/acceleration.resources.json',
    );
    const orphan = file(
      JSON.stringify({ resources: { entry_requests: { enabled: true } } }),
      '@frames/@otel/services/acceleration.resources.overrides.json',
    );
    const upgraded = migrateFiles([base, orphan], [], 15);
    expect(upgraded.map(({ path }) => path)).toEqual([
      base.path,
      '@frames/@otel/views/traces/acceleration.resources.overrides.json',
    ]);
    expect(migrateFiles(upgraded, [], 15)).toEqual(upgraded);
    expect(migrateFiles([base, orphan], [], 15, FILE_SCRIPTS)).toEqual([base, orphan]);
    expect(migrateFiles([base, orphan], [], 15, WORKSPACE_SCRIPTS)).toEqual(upgraded);
    expect(
      migrateFiles(
        [base, orphan],
        UPGRADE_SCRIPTS.map(({ id }) => id),
        15,
      ),
    ).toEqual([base, orphan]);
  });

  it('locates a workspace script conflict in the input file', () => {
    const orphan = file(
      '{\n  "resources": {\n    "entry_requests": { "enabled": true }\n  }\n}\n',
      '@frames/@otel/services/acceleration.resources.overrides.json',
    );
    expect(() => migrateFiles([orphan], [], 15)).toThrow(
      '@frames/@otel/services/acceleration.resources.overrides.json:3:23: the base file',
    );
  });

  it('leaves arbitrary JSON and malformed authored files for validation', () => {
    const files = [file('{"@expr/workflows":{}}', 'data.json'), file('{')];
    expect(migrateFiles(files, [], 5)).toEqual(files);
    expect(() => migrateFiles([], ['future-script'], 13)).toThrow('Use a newer build');
  });
});
