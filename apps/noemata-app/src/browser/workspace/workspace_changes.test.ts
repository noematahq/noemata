import { describe, expect, it, vi } from 'vitest';
import type { APIClient } from '@noemata/specs/api/api_client.ts';
import type { ChangeStreamEventDTO } from '@noemata/specs/api/working_directory/working_directory_specs.ts';
import { RevisionPin } from '@noemata/cwd-api-client/revision_pin.ts';
import { WorkspaceChanges } from './workspace_changes.ts';

/** A change stream whose notices the test sends. */
function fakeSource() {
  const listeners = new Set<(notice: ChangeStreamEventDTO) => void>();
  return {
    subscribe: (listener: (notice: ChangeStreamEventDTO) => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    send: (notice: ChangeStreamEventDTO) => listeners.forEach((listener) => listener(notice)),
    get subscribers() {
      return listeners.size;
    },
  };
}

function setup(options: { pinned: boolean; head: () => Promise<string> }) {
  const source = fakeSource();
  const pin = new RevisionPin(() => {});
  pin.adopt('r1');
  const get = vi.fn(async () => {
    const head = await options.head();
    return { data: { id: head, served: head } };
  });
  const onError = vi.fn();
  const changes = new WorkspaceChanges({
    source,
    client: { get } as unknown as APIClient,
    pin: options.pinned ? pin : null,
    onError,
    signal: new AbortController().signal,
  });
  // Each notification records the pin's selector at the time of the notification.
  const announced: unknown[] = [];
  const unsubscribe = changes.subscribe(() => announced.push(pin.selector()));
  return { source, pin, get, onError, announced, unsubscribe };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('WorkspaceChanges', () => {
  it('moves the pin to the head in a ready event, then notifies the subscribers once', async () => {
    const { source, get, announced } = setup({ pinned: true, head: async () => 'unused' });
    source.send({ ready: { head: 'r2' } });
    await settle();
    expect({ announced, reads: get.mock.calls.length }).toEqual({
      announced: [{ pinned: { id: 'r2' } }],
      reads: 0,
    });
  });

  it('reads the head from the server for a batch of changed paths before it notifies the subscribers', async () => {
    const { source, get, announced } = setup({ pinned: true, head: async () => 'r3' });
    source.send({ changed: { paths: ['@frames/a.frame.json'] } });
    await settle();
    expect({ announced, reads: get.mock.calls.length }).toEqual({
      announced: [{ pinned: { id: 'r3' } }],
      reads: 1,
    });
  });

  it('notifies the subscribers when there is no pin and when the head cannot be read', async () => {
    const unpinned = setup({ pinned: false, head: async () => 'r3' });
    unpinned.source.send({ changed: { paths: ['@frames/a.frame.json'] } });
    const failing = setup({
      pinned: true,
      head: async () => {
        throw new Error('offline');
      },
    });
    failing.source.send({ changed: { paths: ['@frames/a.frame.json'] } });
    await settle();
    expect({
      unpinned: { announced: unpinned.announced, reads: unpinned.get.mock.calls.length },
      failing: { announced: failing.announced, errors: failing.onError.mock.calls.length },
    }).toEqual({
      unpinned: { announced: [{ pinned: { id: 'r1' } }], reads: 0 },
      failing: { announced: [{ pinned: { id: 'r1' } }], errors: 1 },
    });
  });

  it('subscribes to the change stream only while it has subscribers', () => {
    const { source, unsubscribe } = setup({ pinned: true, head: async () => 'r2' });
    expect(source.subscribers).toBe(1);
    unsubscribe();
    expect(source.subscribers).toBe(0);
  });
});
