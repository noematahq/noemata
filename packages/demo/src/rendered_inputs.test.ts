import { access, readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { DEMO_PROFILE_NAMES } from './profiles.ts';
import { digestRenderInputs, type RenderedInputs } from './rendered_inputs.ts';
import { RENDERED_INPUTS_FILE, renderedShopManifest } from './shop_files.ts';

it('has a rendered manifest for every profile', async () => {
  await Promise.all(DEMO_PROFILE_NAMES.map((profile) => access(renderedShopManifest(profile))));
});

it('rendered the shop from the current chart pin and values', async () => {
  // Run `pnpm --filter @noemata/demo render` after changing chart.json or a
  // values file.
  const recorded = JSON.parse(await readFile(RENDERED_INPUTS_FILE, 'utf8')) as RenderedInputs;
  expect(recorded).toEqual(await digestRenderInputs());
});
