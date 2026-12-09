import { describe, expect, it } from 'vitest';
import { hookFiles } from './edit_hook.ts';

describe('hookFiles', () => {
  it('reads Claude file-tool paths', () => {
    expect(
      hookFiles({
        cwd: '/repo',
        tool_input: { file_path: 'one.json', file_paths: ['two.json', 3] },
      }),
    ).toEqual({ cwd: '/repo', files: ['one.json', 'two.json'] });
  });

  it('reads every source and destination path from a Codex patch', () => {
    const command = [
      '*** Begin Patch',
      '*** Update File: frames/one.json',
      '*** Move to: frames/two.json',
      '@@',
      '-old',
      '+new',
      '*** Add File: frames/three.json',
      '+{}',
      '*** Delete File: frames/four.json',
      '*** End Patch',
    ].join('\n');

    expect(hookFiles({ cwd: '/repo', tool_input: { command } })).toEqual({
      cwd: '/repo',
      files: ['frames/one.json', 'frames/three.json', 'frames/four.json', 'frames/two.json'],
    });
  });

  it('deduplicates paths reported in both payload forms', () => {
    expect(
      hookFiles({
        tool_input: {
          file_path: 'frame.json',
          command: '*** Begin Patch\n*** Update File: frame.json\n*** End Patch',
        },
      }).files,
    ).toEqual(['frame.json']);
  });
});
