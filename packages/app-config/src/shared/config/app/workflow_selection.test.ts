import { describe, expect, it } from 'vitest';
import { checkWorkflowSelectionAtStartup, resolveWorkflowSelection } from './workflow_selection.ts';
import { UnsupportedWorkflowSelectionError } from './workflow_selection_errors.ts';

describe('resolveWorkflowSelection', () => {
  it('defaults by where the draft and the deployment are stored', () => {
    expect({
      local: resolveWorkflowSelection({ fs: { local: {} }, workflows: {} }),
      remote: resolveWorkflowSelection({ fs: { remote: {} }, workflows: {} }),
      remoteDisk: resolveWorkflowSelection({ fs: { remote: { disk: true } }, workflows: {} }),
      chosen: resolveWorkflowSelection({
        fs: { local: {} },
        workflows: { selection: 'local' },
      }),
    }).toEqual({ local: 'all', remote: 'non_local', remoteDisk: 'local', chosen: 'local' });
  });

  it('accepts either single selection under fs.remote with a disk draft', () => {
    const fs = { remote: { disk: true } };
    expect({
      local: resolveWorkflowSelection({ fs, workflows: { selection: 'local' } }),
      nonLocal: resolveWorkflowSelection({ fs, workflows: { selection: 'non_local' } }),
    }).toEqual({ local: 'local', nonLocal: 'non_local' });
  });

  it.each([
    { selection: 'local', fs: { remote: {} } },
    { selection: 'all', fs: { remote: {} } },
    { selection: 'all', fs: { remote: { disk: true } } },
  ] as const)('refuses $selection under $fs', ({ selection, fs }) => {
    expect(() => resolveWorkflowSelection({ fs, workflows: { selection } })).toThrow(
      UnsupportedWorkflowSelectionError,
    );
  });
});

describe('checkWorkflowSelectionAtStartup', () => {
  it('refuses a local selection under fs.remote only when the instance schedules', () => {
    const remoteAll = { fs: { remote: {} }, workflows: { selection: 'all' } } as const;
    expect(() =>
      checkWorkflowSelectionAtStartup({
        ...remoteAll,
        workflows: { ...remoteAll.workflows, enabled: true },
      }),
    ).toThrow(UnsupportedWorkflowSelectionError);
    expect(() => checkWorkflowSelectionAtStartup(remoteAll)).not.toThrow();
  });
});
