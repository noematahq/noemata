import { globSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type { AffectedFileSelector } from '@noemata/changed-files/collect_affected_files';
import {
  affectedTestFileSelector,
  entryPointReaders,
  integrationSetupModules,
  parseChangedBase,
  snapshotTestFile,
} from './affected_test_files.mts';
import { rootDir } from './git_state.mts';

describe('snapshotTestFile', () => {
  it('names the test file of a Vitest snapshot', () => {
    expect({
      snapshot: snapshotTestFile('packages/alpha/src/__snapshots__/value.test.ts.snap'),
      source: snapshotTestFile('packages/alpha/src/value.ts'),
    }).toEqual({
      snapshot: 'packages/alpha/src/value.test.ts',
      source: undefined,
    });
  });
});

describe('parseChangedBase', () => {
  it('compares a ref from its merge base and a ref ending in `..` with its tree', () => {
    expect({
      ref: parseChangedBase('origin/main'),
      commit: parseChangedBase('0123abc..'),
    }).toEqual({
      ref: { mergeBaseWith: 'origin/main' },
      commit: { commit: '0123abc' },
    });
  });
});

describe('entryPointReaders', () => {
  it('names every test file of a project for its Vitest config', () => {
    expect({
      module: entryPointReaders('packages/alpha/src/reads_data.ts'),
      glob: entryPointReaders('packages/alpha/src/*.test.ts'),
      config: entryPointReaders('packages/alpha/vitest.config.ts'),
    }).toEqual({
      module: ['packages/alpha/src/reads_data.ts'],
      glob: ['packages/alpha/src/*.test.ts'],
      config: ['packages/alpha/**/*.test.{ts,tsx}'],
    });
  });
});

describe('affectedTestFileSelector', () => {
  const testFiles = globSync(['apps/**/*.test.{ts,tsx}', 'packages/**/*.test.{ts,tsx}'], {
    cwd: rootDir,
    exclude: (entry) => entry === 'node_modules',
  }).filter((file) => !file.includes('.integration.test.'));
  const selectAffected = affectedTestFileSelector(
    testFiles.map((file) => path.join(rootDir, file)),
  );

  /** The selection for one changed file, as repository-relative paths. */
  function select(changed: string): string[] {
    const affected = selectAffected([path.join(rootDir, changed)]);
    // An `all` result here names an import that the resolver cannot follow.
    expect(affected).toHaveProperty('files');
    const files = 'files' in affected ? affected.files : [];
    return files.map((file) => path.relative(rootDir, file));
  }

  it('limits a frame pack change to the tests that read packs', () => {
    const files = select('packages/integrations/codex/frames/index.frame.json');
    expect(files).toEqual(
      expect.arrayContaining([
        'apps/noemata-cli/src/init/apply_integrations.test.ts',
        'packages/clickhouse/src/shared/db/rollup/pack_rollups.test.ts',
        'packages/frames/src/shared/store/pack_resources.test.ts',
        'packages/integration-testing/src/pack_detections.test.ts',
        'packages/integrations/codex/src/codex_frames.test.ts',
      ]),
    );
    expect(files.length).toBeLessThan(testFiles.length / 4);
  });

  it('selects the CLI tests that read the published Docker package', () => {
    expect(select('packages/integration-docker/frames/views/containers.frame.json')).toEqual(
      expect.arrayContaining([
        'apps/noemata-cli/src/init/active_integration_frames.test.ts',
        'apps/noemata-cli/src/integrations/command/check.test.ts',
        'packages/integration-testing/src/pack_detections.test.ts',
      ]),
    );
  });
});

describe('integration test selection', () => {
  const relative = (files: readonly string[]) =>
    files.map((file) => path.relative(rootDir, file)).sort();
  const integrationTests = globSync('packages/clickhouse/src/**/*.integration.test.ts', {
    cwd: rootDir,
  }).map((file) => path.join(rootDir, file));
  let setup: string[];
  let selectWithSetup: AffectedFileSelector;
  beforeAll(async () => {
    setup = await integrationSetupModules(integrationTests);
    selectWithSetup = affectedTestFileSelector([...integrationTests, ...setup]);
  });
  const select = (changed: string) => {
    const affected = selectWithSetup([path.join(rootDir, changed)]);
    const files = 'files' in affected ? affected.files : [];
    return {
      tests: files.filter((file) => !setup.includes(file)).length,
      setup: relative(files.filter((file) => setup.includes(file))),
    };
  };

  it('finds the global setup and setup files of the integration projects', async () => {
    expect(relative(await integrationSetupModules(integrationTests))).toEqual([
      'packages/clickhouse/src/server/setup_ch.ts',
      'packages/clickhouse/src/server/workflows/planner_coverage_setup.ts',
    ]);
  });

  it('selects no integration test for a module that none of them imports', () => {
    expect(select('apps/noemata-app/src/browser/ui/tooltip.tsx')).toEqual({
      tests: 0,
      setup: [],
    });
  });

  it('reports a setup module that imports the changed file', () => {
    const affected = select('packages/clickhouse/src/server/workflows/planner_coverage.ts');
    expect(affected.setup).toEqual([
      'packages/clickhouse/src/server/workflows/planner_coverage_setup.ts',
    ]);
  });

  it('selects the integration tests that read a frame pack file', () => {
    const selectAffected = affectedTestFileSelector(integrationTests);
    const selected = (changed: string) => {
      const affected = selectAffected([path.join(rootDir, changed)]);
      return 'files' in affected ? relative(affected.files) : [];
    };
    const literalPath = selected(
      'packages/integrations/opentelemetry/frames/reports.workflows.json',
    );
    const templatePath = selected('packages/integrations/codex/frames/detectors.workflows.json');
    const computedDirectory = selected(
      'packages/integration-docker/frames/views/containers.frame.json',
    );

    expect(literalPath).toContain(
      'packages/clickhouse/src/shared/db/pack_reports.integration.test.ts',
    );
    expect(templatePath).toContain(
      'packages/clickhouse/src/server/workflows/pack_currency_grace.integration.test.ts',
    );
    expect(computedDirectory).toContain(
      'packages/clickhouse/src/shared/db/pack_docker_counters.integration.test.ts',
    );
    for (const files of [literalPath, templatePath, computedDirectory]) {
      expect(files.length).toBeLessThan(integrationTests.length / 4);
    }
  });

  it('selects the readers of the collector table declarations', () => {
    const affected = select(
      'packages/integrations/opentelemetry/frames/views/logs/tables.resources.json',
    );
    expect(affected.tests).toBeGreaterThan(0);
    expect(affected.tests).toBeLessThan(integrationTests.length / 2);
  });
});
