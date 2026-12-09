import { expect, it } from 'vitest';
import type { DeploymentRevisionSelector } from '@noemata/cwd/deployment/revision';
import { createFrameFixture } from '@noemata/frames/shared/testing/frame_fixture.ts';
import { statusCredentialClient } from '@noemata/secrets/shared/testing/status_credential_client.ts';
import { browserCommandHost } from './use_browser_command_host.ts';

it('opens the workspace at the head and refuses a pin behind it', async () => {
  const fixture = await createFrameFixture({});
  const store = fixture.store();
  let pinned: DeploymentRevisionSelector = { pinned: { id: 'r1' } };
  let head = 'r1';
  let reads = 0;
  const host = browserCommandHost({
    frameStore: store,
    directory: fixture.directory,
    revision: () => pinned,
    credentials: statusCredentialClient(async () => []),
    head: async () => {
      reads += 1;
      return head;
    },
  });
  const { signal } = new AbortController();
  const atHead = await host.workspace(signal);
  head = 'r2';
  await expect(host.workspace(signal)).rejects.toMatchObject({
    name: 'CommandFailedError',
    statusCode: 409,
    message:
      'The workspace is at revision r1, the deployment is at r2. Refresh and run the command again.',
  });
  pinned = 'latest';
  const latest = await host.workspace(signal);
  expect({
    frameStore: host.frameStore === store,
    revision: host.revision(),
    atHead: atHead.store === store && atHead.directory === fixture.directory,
    latest: latest.store === store,
    reads,
  }).toEqual({ frameStore: true, revision: 'latest', atHead: true, latest: true, reads: 2 });
});
