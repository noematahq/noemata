import { describe, expect, it } from 'vitest';
import { isSharedPath } from '@noemata/cwd/file_store/shared_path';
import { WorkflowStatePathError } from './workflow_state_path_error.ts';
import { workflowStateDirectory } from './workflow_state_paths.ts';

describe('workflow state locations', () => {
  it('keeps definition filenames and workflow names distinct at the owner location', () => {
    const refs = [
      'checks.workflows.json#latency',
      '@frames/payments/checks.workflows.json#latency',
      '@frames/payments/checks.workflows.json#errors',
      '@frames/payments/other.workflows.json#latency',
      '@frames/services/{ServiceName}/index.workflows.json#errors',
    ];
    const paths = refs.map(workflowStateDirectory);
    expect(paths).toEqual([
      '.shared/workflows/checks.workflows.json/latency',
      '@frames/payments/.shared/workflows/checks.workflows.json/latency',
      '@frames/payments/.shared/workflows/checks.workflows.json/errors',
      '@frames/payments/.shared/workflows/other.workflows.json/latency',
      '@frames/services/{ServiceName}/.shared/workflows/index.workflows.json/errors',
    ]);
    expect(paths.every((path) => isSharedPath(`${path}/state.json`))).toBe(true);
  });

  it.each([
    'missing-name',
    '/absolute.workflows.json#detector',
    '../checks.workflows.json#detector',
    'a/../checks.workflows.json#detector',
    'a//checks.workflows.json#detector',
    'checks.workflows.json#../rule',
    'checks.workflows.json#',
    '*/checks.workflows.json#detector',
  ])('rejects ambiguous state reference %s', (ref) => {
    expect(() => workflowStateDirectory(ref)).toThrow(WorkflowStatePathError);
  });
});
