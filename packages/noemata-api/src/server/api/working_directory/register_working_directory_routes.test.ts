import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ClickHouseChannel } from '@noemata/clickhouse/client/channel.ts';
import { testAppSingleTenantConfig } from '@noemata/app-config/testing/test_app_config.ts';
import type { APIRequestFileLayerFactory } from '@noemata/deployment/storage/server_file_storage.ts';
import type { Coordinator } from '@noemata/std/coordination/coordinator.ts';
import { WatcherPool } from '@noemata/deployment/watchers/watcher_pool.ts';
import type { AuthenticatedAPI } from '../auth/auth_context.ts';
import { registerWorkingDirectoryRoutes } from './register_working_directory_routes.ts';
import { WorkspaceAnnouncements } from './workspace_announcements.ts';

/** Thrown by the fake `layersFor` once it has recorded its signal, so no route reads or writes a layer. */
class LayersRequested extends Error {}

type CapturedHandler = (request: unknown, response: unknown) => Promise<unknown>;

/**
 * Registers the routes against a fake API that records each handler by
 * `METHOD path`. The cast is confined here: `AuthenticatedAPI` is the full
 * Fastify surface, but the registrar calls only `.get` and `.post`.
 */
function captureHandlers(
  deps: Parameters<typeof registerWorkingDirectoryRoutes>[1],
): Map<string, CapturedHandler> {
  const handlers = new Map<string, CapturedHandler>();
  const api = {
    get(path: string, _opts: unknown, handler: CapturedHandler) {
      handlers.set(`GET ${path}`, handler);
    },
    post(path: string, _opts: unknown, handler: CapturedHandler) {
      handlers.set(`POST ${path}`, handler);
    },
  } as unknown as AuthenticatedAPI;
  registerWorkingDirectoryRoutes(api, deps);
  return handlers;
}

describe('registerWorkingDirectoryRoutes layer signals', () => {
  let coordination: string;

  beforeEach(async () => {
    coordination = await mkdtemp(join(tmpdir(), 'working-directory-routes-'));
  });

  afterEach(async () => {
    await rm(coordination, { recursive: true, force: true });
  });

  it('reads with the request signal and mutates with the server lifetime', async () => {
    /** The server's lifetime. The test never stops the server. */
    const lifetime = new AbortController().signal;
    /** Aborts when the server starts to close. The test never closes the server. */
    const closing = new AbortController().signal;
    const disconnect = new AbortController();
    const recorded: AbortSignal[] = [];
    const fileLayers: APIRequestFileLayerFactory = {
      layersFor: async (_fs, request) => {
        recorded.push(request.signal);
        throw new LayersRequested();
      },
      diskDraft: async () => {
        throw new Error('No route here reads the disk draft');
      },
    };
    const handlers = captureHandlers({
      watcherPool: new WatcherPool(),
      fileLayers,
      announcements: new WorkspaceAnnouncements(),
      diskUpdates: null,
      lifetime,
      closing,
    });
    const channel = new ClickHouseChannel({
      hosts: 'http://ch.test:8123',
      coordination: { local: { directory: coordination } },
    });
    const request = {
      context: {
        config: { ...testAppSingleTenantConfig, fs: { local: {} } },
        user: { username: 'default' },
        client: {
          asCurrentUser: channel.as({
            auth: { username: 'default', password: '' },
            database: 'default',
          }),
        },
        signal: disconnect.signal,
      },
      params: { body: { revision: 'latest' } },
    };

    /** A response factory that hands back the JSON body a handler sends. */
    const response = { reply: () => ({ json: (body: unknown) => body }) };

    /** The name of the signal that `route` opened its layers with. */
    const layerSignalOf = async (route: string): Promise<string> => {
      recorded.length = 0;
      await expect(handlers.get(`POST ${route}`)!(request, response)).rejects.toBeInstanceOf(
        LayersRequested,
      );
      const [signal] = recorded;
      return signal === disconnect.signal ? 'request' : signal === lifetime ? 'server' : 'other';
    };

    expect({
      list: await layerSignalOf('/internal/working_directory/layers/list'),
      read: await layerSignalOf('/internal/working_directory/layers/read'),
      mutate: await layerSignalOf('/internal/working_directory/mutate'),
    }).toEqual({ list: 'request', read: 'request', mutate: 'server' });
  });

  it('opens the layers with the coordinator of the request’s connection', async () => {
    const signal = new AbortController().signal;
    const recorded: Coordinator[] = [];
    const fileLayers: APIRequestFileLayerFactory = {
      layersFor: async (_fs, request) => {
        recorded.push(request.coordinator);
        throw new LayersRequested();
      },
      diskDraft: async () => {
        throw new Error('No route here reads the disk draft');
      },
    };
    const handlers = captureHandlers({
      watcherPool: new WatcherPool(),
      fileLayers,
      announcements: new WorkspaceAnnouncements(),
      diskUpdates: null,
      lifetime: signal,
      closing: signal,
    });
    const channel = new ClickHouseChannel({
      hosts: 'http://ch.test:8123',
      coordination: { clickhouse_keeper: { database: 'prod' } },
    });
    const [alice, instance] = ['alice', 'instance'].map((username) =>
      channel.as({ auth: { username, password: 'secret' }, database: 'default' }),
    );
    try {
      await expect(
        handlers.get('POST /internal/working_directory/layers/list')!(
          {
            context: {
              config: { ...testAppSingleTenantConfig, fs: { remote: {} } },
              user: { username: 'alice' },
              client: { asCurrentUser: alice },
              signal,
            },
            params: { body: { revision: 'latest' } },
          },
          { reply: () => ({ json: (body: unknown) => body }) },
        ),
      ).rejects.toBeInstanceOf(LayersRequested);

      expect(recorded.map((coordinator) => coordinator === alice!.coordination)).toEqual([true]);
      expect(alice!.coordination).not.toBe(instance!.coordination);
    } finally {
      await channel.close();
    }
  });
});
