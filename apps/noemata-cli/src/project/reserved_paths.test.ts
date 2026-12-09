import { describe, expect, it } from 'vitest';
import { isReservedProjectPath } from './reserved_paths.ts';

describe('isReservedProjectPath', () => {
  it('reserves CLI-owned project config files', () => {
    for (const path of [
      'noemata.json',
      'noemata.local.json',
      'noemata.projects.json',
      'noemata.lock.json',
    ]) {
      expect(isReservedProjectPath(path)).toBe(true);
    }
  });

  it('reserves the managed config and state directories and their contents', () => {
    for (const path of [
      'config',
      'config/server/server.yml',
      'config/server/server.overrides.yml',
      'config/clickhouse/config.xml',
      '.data',
      '.data/tracked.json',
    ]) {
      expect(isReservedProjectPath(path)).toBe(true);
    }
  });

  it('does not reserve file-store content', () => {
    for (const path of [
      '@frames/hello-world/index.frame.json',
      'docs/readme.md',
      'queries/top.sql',
      'noemata.md',
    ]) {
      expect(isReservedProjectPath(path)).toBe(false);
    }
  });
});
