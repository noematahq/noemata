import { expect, it } from 'vitest';
import { isWorkspaceWritable } from './workspace_writable.ts';

const ALL = { patterns: ['**/*'], exclude: [] };

it('is writable when a layer of the working directory takes writes', () => {
  const deployment = { id: 'deployment', serves: ALL, writes: null, poll: true, revision: 'r1' };
  expect({
    draft: isWorkspaceWritable({
      file_layers: [
        { id: 'draft(~alice)', serves: ALL, writes: ALL, poll: true, revision: null },
        deployment,
      ],
    }),
    published: isWorkspaceWritable({ file_layers: [deployment] }),
  }).toEqual({ draft: true, published: false });
});
