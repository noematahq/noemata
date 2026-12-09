import { expect, it } from 'vitest';
import { editModeEnv } from './edit_mode.ts';
import { EditModeRequiresRemoteError } from './edit_mode_errors.ts';

it('drafts on disk with scheduling off for an fs.remote project', () => {
  expect(editModeEnv({ fs: { remote: {} } })).toEqual({
    NOEMATA_FS_REMOTE_DISK: 'true',
    NOEMATA_WORKFLOWS_ENABLED: 'false',
  });
});

it.each([{}, { fs: { local: {} } }])(
  'refuses a project whose draft is already on disk: %j',
  (config) => {
    expect(() => editModeEnv(config)).toThrow(EditModeRequiresRemoteError);
  },
);
