import { expect, it } from 'vitest';
import { draftsOnDisk, type FSConfig } from './fs_config.ts';

it('stores drafts on disk for local and for remote with disk enabled', () => {
  const configs: Record<string, FSConfig> = {
    local: { local: {} },
    remote: { remote: {} },
    remoteOnDisk: { remote: { disk: true } },
    remoteInStore: { remote: { disk: false } },
  };
  expect(
    Object.fromEntries(Object.entries(configs).map(([name, fs]) => [name, draftsOnDisk(fs)])),
  ).toEqual({ local: true, remote: false, remoteOnDisk: true, remoteInStore: false });
});
