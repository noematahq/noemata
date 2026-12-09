import { describe, expect, test } from 'vitest';
import {
  isRelativeId,
  resolveAuthoredPath,
  resolveIdInDirectory,
  resolveWorkspacePath,
} from './resolve_workspace_path.ts';

describe('resolveWorkspacePath', () => {
  test('resolves relative and absolute workspace paths', () => {
    expect([
      resolveWorkspacePath('./data.csv', '@frames/services'),
      resolveWorkspacePath('../shared/data.arrow', '@frames/services'),
      resolveWorkspacePath('@frames/shared/data.csv', '@frames/services'),
    ]).toEqual([
      '@frames/services/data.csv',
      '@frames/shared/data.arrow',
      '@frames/shared/data.csv',
    ]);
  });

  test('rejects host paths and workspace escapes', () => {
    expect(() => resolveWorkspacePath('/tmp/data.csv', '@frames')).toThrow('must be relative');
    expect(() => resolveWorkspacePath('../data.csv', '@frames')).toThrow('escapes the workspace');
  });
});

describe('resolveAuthoredPath', () => {
  test('resolves against the authoring document directory unless the path starts with @', () => {
    const documentPath = '@frames/services/index.page.json';
    expect(
      [
        'data.csv',
        './data.csv',
        '../shared/data.arrow',
        '@frames/shared/data.csv',
        '@noemata/x',
      ].map((path) => resolveAuthoredPath(path, documentPath)),
    ).toEqual([
      '@frames/services/data.csv',
      '@frames/services/data.csv',
      '@frames/shared/data.arrow',
      '@frames/shared/data.csv',
      '@noemata/x',
    ]);
  });

  test('resolves a path in a root-level document against the frames root', () => {
    expect(resolveAuthoredPath('./data.csv', '@frames/index.page.json')).toBe('@frames/data.csv');
    expect(() => resolveAuthoredPath('../data.csv', '@frames/index.page.json')).toThrow(
      'escapes the workspace',
    );
  });
});

describe('resolveIdInDirectory', () => {
  test('resolves an id against the document directory and keeps placeholders', () => {
    const documentPath = '@frames/docker/containers/{ContainerName}/index.frame.json';
    expect(
      [
        './logs',
        '../../views/containers',
        '../{ContainerName}/logs',
        '../../../',
        '../../../../x',
      ].map((id) => resolveIdInDirectory(id, documentPath)),
    ).toEqual([
      'docker/containers/{ContainerName}/logs',
      'docker/views/containers',
      'docker/containers/{ContainerName}/logs',
      '',
      null,
    ]);
  });

  test('tells relative ids from workspace ids', () => {
    expect(
      ['./x', '../x', 'services/{ServiceName}', '@opentelemetry/views/logs', '.hidden'].map(
        isRelativeId,
      ),
    ).toEqual([true, true, false, false, false]);
  });
});
