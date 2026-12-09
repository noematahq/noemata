import { FileWorkflowStore } from '@noemata/workflows/server/store/file_workflow_store.ts';
import { defaultDatabaseOf } from '@noemata/client/default_database.ts';
import { resolveDraftPaths } from '@noemata/cwd/deployment/draft_update';
import { DeploymentNotInitializedError } from '@noemata/cwd/deployment/errors';
import { isWatchable, type FileLayer } from '@noemata/cwd/file_layer';
import {
  GetDeploymentHeadSpec,
  GetDraftStatusSpec,
  PostPreviewSpec,
  PostPublishSpec,
  PostResolveSpec,
  PostRevisionReadSpec,
  PostResourceLedgerSpec,
  PostValidationSpec,
  type PublishEventDTO,
  type ValidationEventDTO,
} from '@noemata/specs/api/deployment/deployment_specs.ts';
import type { ClickHouseResourceInstaller } from '@noemata/clickhouse/shared/db/resources/resource_installer.ts';
import type { ResourceInstallLock } from '@noemata/clickhouse/shared/db/resources/resource_install_lock.ts';
import type { ResourceChecks } from '@noemata/frames/shared/db/resources/check_resources.ts';
import { coordinatorOf } from '@noemata/deployment/storage/coordinator_of.ts';
import type { APIRequestFileLayerFactory } from '@noemata/deployment/storage/server_file_storage.ts';
import { encodeFileError } from '@noemata/cwd-api-client/file_error_dto.ts';
import { readDraftStatus } from '@noemata/deployment/publication/draft_status.ts';
import type { AuthenticatedAPI, AuthenticatedAPIContext } from '../auth/auth_context.ts';
import type { APIContext } from '../context/api_context.ts';
import { createJSONEventStream, failureEventOf } from '../json_event_stream.ts';
import { mapWorkingDirectoryError } from '../working_directory/map_working_directory_error.ts';
import { readResultToDTO, throwRefusal } from '../working_directory/file_layer_routes.ts';
import { apiRequestFileLayers } from '../working_directory/register_working_directory_routes.ts';
import type { WorkspaceAnnouncements } from '../working_directory/workspace_announcements.ts';
import { createServerCredentialClient } from '../server_credential_client.ts';
import { checkRequestDraft } from './check_request_draft.ts';
import { openUserEngine } from './open_user_engine.ts';
import { previewRequestDraft } from './preview_request_draft.ts';
import { publishRequestDraft } from './publish_request_draft.ts';
import { publishErrorOf } from './publish_error.ts';

export function registerDeploymentRoutes(
  api: AuthenticatedAPI,
  deps: {
    fileLayers: APIRequestFileLayerFactory;
    announcements: WorkspaceAnnouncements;
    /** Aborts when the server stops. */
    lifetime: AbortSignal;
  },
) {
  const { fileLayers, announcements, lifetime } = deps;

  /**
   * What the publication handlers read and write as the requesting user.
   * Credentials are validated first because disk deployments do not use them
   * to write.
   */
  const draftContext = async (
    context: APIContext & AuthenticatedAPIContext,
    signal: AbortSignal,
  ) => {
    await context.validateCredentials();
    const username = context.user.username;
    const [layers, resourceChecks] = await Promise.all([
      apiRequestFileLayers(fileLayers, context, 'latest', signal),
      serverResourceChecks(context.config.deployment.name),
    ]);
    return {
      layers,
      resourceChecks,
      author: { name: username, username },
      noemataVersion: context.config.telemetry.service_version ?? null,
      credentials: createServerCredentialClient(context),
      workflowStore: new FileWorkflowStore({
        layers: layers.areaLayers,
        retention: context.config.workflows,
        signal,
      }),
      resources: () => userResourceInstallation(context, layers.areaLayers, signal),
    };
  };

  // The event stream ends when the client disconnects. A dry run is aborted
  // with the stream. A publication continues after disconnect so its published
  // revision and the draft's base stay consistent. Every change stream
  // receives the published paths.
  api.post('/internal/deployment/publish', { spec: PostPublishSpec }, async (request, response) => {
    const { context } = request;
    const { body } = request.params;
    const connection = AbortSignal.any([context.signal, lifetime]);
    const signal = body.dry_run === true ? connection : lifetime;
    try {
      const { resources, ...draft } = await draftContext(context, signal);
      const events = createJSONEventStream<PublishEventDTO>({
        signal: connection,
        run: async (write) => {
          const published = await publishRequestDraft({
            ...draft,
            body,
            resources: await resources(),
            logger: context.logger,
            signal,
          }).catch((error: unknown) => {
            // The abort of a dry run whose client disconnected is not a failure.
            if (!signal.aborted) {
              context.logger.error('Publication failed', { error });
            }
            throw error;
          });
          if (published.outcome === 'published') {
            announcements.announce(
              published.changes.map((change) => change.path),
              'everyone',
            );
          }
          write({ result: published });
        },
        failed: (error) => failureEventOf(publishErrorOf(error)),
      });
      return response.reply(200).eventStream(events);
    } catch (error) {
      throw publishErrorOf(error);
    }
  });

  // Compares the draft's objects with the served revision and validates the
  // draft without writing. The preview stops when the client disconnects.
  api.post('/internal/deployment/preview', { spec: PostPreviewSpec }, async (request, response) => {
    const { context } = request;
    const signal = AbortSignal.any([context.signal, lifetime]);
    try {
      const { resources, ...draft } = await draftContext(context, signal);
      const preview = await previewRequestDraft({
        ...draft,
        body: request.params.body,
        installer: (await resources())?.installer ?? null,
        signal,
      });
      return response.reply(200).json(preview);
    } catch (error) {
      throw publishErrorOf(error);
    }
  });

  // Validates the draft, and with `online` also renders each frame as the
  // requesting user. The validation stops when the client disconnects.
  const checkRoute = (
    path: '/internal/deployment/validate' | '/internal/deployment/test',
    online: boolean,
  ) =>
    api.post(path, { spec: PostValidationSpec }, async (request, response) => {
      const { context } = request;
      const signal = AbortSignal.any([context.signal, lifetime]);
      try {
        const { layers, resourceChecks, credentials } = await draftContext(context, signal);
        const events = createJSONEventStream<ValidationEventDTO>({
          signal,
          run: async (write) => {
            // The engines of the check end with it.
            using engines = new DisposableStack();
            const result = await checkRequestDraft({
              layers,
              openEngine: async () =>
                engines.use(await openUserEngine(context, layers.areaLayers, signal)),
              online,
              resourceChecks,
              credentials,
              onUpdate: write,
              signal,
            });
            write({ result });
          },
          failed: (error) => failureEventOf(publishErrorOf(error)),
        });
        return response.reply(200).eventStream(events);
      } catch (error) {
        throw publishErrorOf(error);
      }
    });
  checkRoute('/internal/deployment/validate', false);
  checkRoute('/internal/deployment/test', true);

  // Returns the resource ledgers of the requested physical tables, read in one batch.
  api.post(
    '/internal/deployment/resource_ledger',
    { spec: PostResourceLedgerSpec },
    async (request, response) => {
      const { signal } = request.context;
      try {
        const [{ fileResourceLedger }, { serializeTableLedger }] = await Promise.all([
          import('@noemata/clickhouse/shared/db/resources/resource_ledger_store.ts'),
          import('@noemata/clickhouse/shared/db/resources/resource_ledger.ts'),
        ]);
        const { areaLayers } = await apiRequestFileLayers(
          fileLayers,
          request.context,
          'latest',
          signal,
        );
        const ledgers = await fileResourceLedger({
          layers: areaLayers,
          database: defaultDatabaseOf(request.context.config.db),
          signal,
        }).read(request.params.body.tables, signal);
        return response.reply(200).json({ ledgers: ledgers.map(serializeTableLedger) });
      } catch (error) {
        throw mapWorkingDirectoryError(error);
      }
    },
  );

  // Returns the ID of the head and of the revision the instance serves. The
  // browser pins its reads to the served revision and compares its pin with
  // the head before a command that writes.
  api.get(
    '/internal/deployment/head',
    { spec: GetDeploymentHeadSpec },
    async (request, response) => {
      const { signal } = request.context;
      try {
        const layers = await apiRequestFileLayers(fileLayers, request.context, 'latest', signal);
        const [id, served] = await Promise.all([
          layers.history.headID(signal),
          layers.served(signal),
        ]);
        if (id === null || served === null) {
          throw new DeploymentNotInitializedError();
        }
        return response.reply(200).json({ id, served });
      } catch (error) {
        throw mapWorkingDirectoryError(error);
      }
    },
  );

  // Returns the draft's changes and conflicts against the latest revision,
  // plus any required Noemata version bump.
  api.get(
    '/internal/deployment/status',
    { spec: GetDraftStatusSpec },
    async (request, response) => {
      const { signal } = request.context;
      try {
        const { draft, history } = await apiRequestFileLayers(
          fileLayers,
          request.context,
          'latest',
          signal,
        );
        return response.reply(200).json(await readDraftStatus({ draft, history, signal }));
      } catch (error) {
        throw mapWorkingDirectoryError(error);
      }
    },
  );

  // Reads files from the latest revision for comparison with the draft. A disk
  // draft's layer does not expose published files to the browser.
  api.post(
    '/internal/deployment/read',
    { spec: PostRevisionReadSpec },
    async (request, response) => {
      const { signal } = request.context;
      try {
        const { history } = await apiRequestFileLayers(
          fileLayers,
          request.context,
          'latest',
          signal,
        );
        const results = await history.read(request.params.body.entries, signal);
        return response.reply(200).json({
          results: results.map(readResultToDTO),
        });
      } catch (error) {
        throw mapWorkingDirectoryError(error);
      }
    },
  );

  // Like a mutation, the resolution is aborted only when the server stops. A
  // batch runs to completion after the client disconnects.
  api.post('/internal/deployment/resolve', { spec: PostResolveSpec }, async (request, response) => {
    const { context } = request;
    try {
      const { draft, history } = await apiRequestFileLayers(
        fileLayers,
        context,
        'latest',
        lifetime,
      );
      const { resolutions } = request.params.body;
      const { results } = await resolveDraftPaths({
        draft,
        history,
        paths: resolutions,
        signal: lifetime,
      });
      throwRefusal(results);
      if (!isWatchable(draft)) {
        announcements.announce(
          resolutions.flatMap(({ path }, index) => ('success' in results[index]! ? [path] : [])),
          { user: context.user.username },
        );
      }
      return response.reply(200).json({
        results: results.map((result) =>
          'error' in result ? { error: encodeFileError(result.error) } : { success: {} },
        ),
      });
    } catch (error) {
      throw mapWorkingDirectoryError(error);
    }
  });
}

/**
 * An installer that runs resource statements as the requesting user, over
 * the connection the request's credentials open, and the installation lock
 * of the deployment's coordinator; `null` when the backend is not ClickHouse.
 */
async function userResourceInstallation(
  context: APIContext & AuthenticatedAPIContext,
  areaLayers: readonly FileLayer[],
  signal: AbortSignal,
): Promise<{ installer: ClickHouseResourceInstaller; lock: ResourceInstallLock } | null> {
  const [
    { ClickHouseConnection },
    { ClickHouseResourceInstaller },
    { serverClock },
    { coordinatorInstallLock },
    { fileResourceLedger },
  ] = await Promise.all([
    import('@noemata/clickhouse/client/connection.ts'),
    import('@noemata/clickhouse/shared/db/resources/resource_installer.ts'),
    import('@noemata/clickhouse/shared/db/resources/run_resource_steps.ts'),
    import('@noemata/clickhouse/shared/db/resources/resource_install_lock.ts'),
    import('@noemata/clickhouse/shared/db/resources/resource_ledger_store.ts'),
  ]);
  const connection = context.client.asCurrentUser;
  if (!(connection instanceof ClickHouseConnection)) {
    return null;
  }
  const deployment = context.config.deployment.name;
  const database = defaultDatabaseOf(context.config.db);
  const installer = new ClickHouseResourceInstaller({
    sql: connection.resources,
    ledger: fileResourceLedger({ layers: areaLayers, database, signal }),
    deployment,
    database,
    logger: context.logger,
    clock: serverClock(connection.resources),
    onProgress: (progress) => {
      if ('step' in progress) {
        context.logger.info(`[resources] ${progress.step.table}: ${progress.step.description}`);
      }
    },
  });
  return {
    installer,
    lock: coordinatorInstallLock({
      coordinator: await coordinatorOf(connection),
      deployment,
      holder: `${context.user.username} on the server (${crypto.randomUUID()})`,
    }),
  };
}

/** The resource checks of the server's database driver for `deployment`; the server's database is ClickHouse. */
export async function serverResourceChecks(deployment: string): Promise<ResourceChecks> {
  const [{ clickhouseSQLDriver }, { resourceChecksOf }] = await Promise.all([
    import('@noemata/clickhouse/shared/db/clickhouse_sql_driver.ts'),
    import('@noemata/frames/shared/db/resources/check_resources.ts'),
  ]);
  return resourceChecksOf(clickhouseSQLDriver, deployment);
}
