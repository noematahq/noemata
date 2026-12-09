import { access } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { HOSTED_ONLY_FRAME_FILES } from './local_frames.ts';

it('names files that exist in the frames directory', async () => {
  await Promise.all(
    HOSTED_ONLY_FRAME_FILES.map((file) =>
      expect(access(new URL(`../frames/${file}`, import.meta.url))).resolves.toBeUndefined(),
    ),
  );
});
