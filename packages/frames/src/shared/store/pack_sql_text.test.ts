import { expect, it } from 'vitest';
import { createFrameFixture } from '../testing/frame_fixture.ts';
import { packFiles } from '../testing/pack_files.ts';

it('builds no query SQL text from values in a shipped pack', async () => {
  const fixture = await createFrameFixture(packFiles());
  const { diagnostics } = await fixture.store().validateAll();

  const interpolations = diagnostics.errors
    .filter(({ message }) => message.includes('inserts values into SQL text'))
    .map(({ path, pointer }) => `${path}${pointer}`);

  expect(interpolations).toEqual([]);
});
