import { basename, resolve } from 'node:path';
import * as clack from '@clack/prompts';
import type { BasicAuth } from '@noemata/specs/model/auth/auth.ts';
import { SCREENSHOT_BANNER } from '@noemata/noemata-app/shared/render/screenshot_banner.ts';
import { GracefulExitError } from '@noemata/std/graceful_exit_error.ts';
import { ATTR_NOEMATA_RUN_ID } from '@noemata/telemetry/semconv';
import { parsePairs } from '@noemata/command-line/parse_pairs.ts';
import { parseWindow } from '@noemata/frames/shared/runner/parse_window.ts';
import { runCLICommand } from '../run_cli_command.ts';
import { recordAgentCommandImage } from '../agent/record_agent_command.ts';
import { resolveProject } from '../project/resolve_project.ts';
import { projectSQLDriver } from '../project/db/project_resource_checks.ts';
import { getProjectPaths } from '../project/project_paths.ts';
import { withProjectDB } from '../project/db/project_db.ts';
import { ProjectDBUnavailableError } from '../project/db/project_db_errors.ts';
import { FileStoreAuthError } from '../project/db/project_file_store_errors.ts';
import { isMissingEnvError } from '../services/service_start.ts';
import { loadProjectEnv } from '../services/project_env.ts';
import { resolveDevMode } from '../services/noemata/resolve_launch_mode.ts';
import { checkoutCatalogPlanner } from '../publish/checkout_catalog_planner.ts';
import { resolveRenderTarget } from '../run/render_target.ts';
import { parsePositive } from '../util/flag_parsers.ts';
import { withInterruptSignal } from '../util/with_interrupt_signal.ts';
import { createProjectCredentialClient } from '../commands/project_credential_client.ts';
import { formatDiagnosticsByFile } from '../validate/format_diagnostics.ts';
import { capturePage } from './capture_page.ts';
import { encodePageOverride } from './page_override_injection.ts';
import { buildRenderUrl } from './render_url.ts';
import { resolveChromePath } from './chrome_binary.ts';
import {
  findReusableBrowser,
  launchScreenshotBrowser,
  type ResolvedBrowser,
} from './resolve_browser.ts';
import { resolveServer } from './resolve_server.ts';
import { resolveBrowserAuthentication } from './browser_authentication.ts';
import { writeScreenshot } from './write_screenshot.ts';

/** Viewport the capture emulates unless the caller says otherwise. */
const DEFAULT_VIEWPORT = { width: 1600, height: 1000, scale: 2 } as const;

/** Wall-clock budget for the page to reach a final DOM. */
const DEFAULT_TIMEOUT_MS = 60_000;

export async function runScreenshotCommand(): Promise<void> {
  await runCLICommand(
    async ({ args, logger, signal }) => {
      const target = args.positionals[0];
      if (target === undefined) {
        clack.log.error('Missing target: `noemata screenshot <route|frame-id|path>`.');
        throw new GracefulExitError(1);
      }

      const runId = crypto.randomUUID();
      const project = await resolveProject({
        cwd: process.cwd(),
        interactive: process.stdin.isTTY ?? false,
        projectDir: args.values.project,
      });
      const paths = getProjectPaths(project);
      const dev = resolveDevMode(args.values.dev === true, args.values.prod === true);
      // Load the project's `.env` before anything reads it: `--browser` falls
      // back to `NOEMATA_CHROME`, and a server this command starts inherits
      // this process's environment.
      await loadProjectEnv(paths);

      clack.intro(`Screenshot ${target}: ${project.name}`);

      // Closes the database connections that credential status checks open.
      await using resources = new AsyncDisposableStack();
      // Resolve the target and page override with the same code as `run`.
      // Apply the `.overrides` overlays, as the browser's frame store does.
      const {
        routeId,
        renderRouteId,
        params: routeParams,
        documentPath,
        store,
        carried,
        gatedPaths,
      } = await resolveRenderTarget({
        target,
        projectDir: project.dir,
        dialect: projectSQLDriver(project).viewDialect,
        cwd: process.cwd(),
        overrides: true,
        override: { page: args.values.page, sql: undefined, expr: undefined },
        credentials: createProjectCredentialClient(project, logger, resources),
        planner: checkoutCatalogPlanner(project, logger),
        signal,
      });

      // The same static gate `run` applies, and for the same reason: a frame
      // with schema errors still renders, as a page of downstream failures that
      // hide the cause — so a capture of it is a picture of noise. Free here:
      // it needs the store already in hand and no database connection.
      // Runtime errors are NOT gated; capturing those is often the point.
      const { diagnostics } = await store.validateAll({ only: new Set(gatedPaths) });
      if (diagnostics.errors.length > 0) {
        clack.log.error(
          `${carried === null ? documentPath : 'The page passed to --page'} has validation errors. The capture would show downstream errors instead of the frame.`,
        );
        for (const block of formatDiagnosticsByFile(diagnostics.errors, {
          projectDir: project.dir,
          cwd: process.cwd(),
        })) {
          clack.log.error(block);
        }
        throw new GracefulExitError(1);
      }

      // The server skips user checks with `api.authentication: none`. Check the
      // ClickHouse accounts here before asking the server to capture the page.
      let user: BasicAuth | null = null;
      if (project.config.db) {
        try {
          ({ user } = await withProjectDB({ project, logger }, (db) => db.access()));
        } catch (error) {
          if (
            FileStoreAuthError.is(error) ||
            ProjectDBUnavailableError.is(error) ||
            isMissingEnvError(error)
          ) {
            clack.log.error(error.message);
            throw new GracefulExitError(1);
          }
          throw error;
        }
      }

      const viewport = {
        width: parsePositive(args.values.width, '--width') ?? DEFAULT_VIEWPORT.width,
        height: parsePositive(args.values.height, '--height') ?? DEFAULT_VIEWPORT.height,
        deviceScaleFactor: parsePositive(args.values.scale, '--scale') ?? DEFAULT_VIEWPORT.scale,
      };
      const timeoutMs = parsePositive(args.values.timeout, '--timeout') ?? DEFAULT_TIMEOUT_MS;
      const keepBrowser = args.values['keep-browser'] === true;

      const reportedPath = await withInterruptSignal(async (signal) => {
        const reusableBrowser = await findReusableBrowser({ paths, signal });
        // Chrome is resolved before the server starts when a launch is needed:
        // it is the step that can stop to ask the user a question, and doing
        // that with a server already spawned would leave one behind a prompt.
        let browserPromise: Promise<ResolvedBrowser>;
        if (reusableBrowser === null) {
          const chromePath = await resolveChromePath({
            explicitPath: args.values.browser ?? process.env.NOEMATA_CHROME,
            interactive: process.stdin.isTTY ?? false,
            signal,
          });
          browserPromise = launchScreenshotBrowser({ paths, chromePath, signal });
        } else {
          browserPromise = Promise.resolve(reusableBrowser);
        }

        // Independent, and the server leg is the slow one when it has to start
        // one — so the browser's ~500ms launch happens inside that wait rather
        // than after it. `allSettled` because a plain `Promise.all` would drop
        // whichever side succeeded when the other rejected, leaking a live
        // browser or a server this process started.
        const [settledServer, settledChrome] = await Promise.allSettled([
          resolveServer({ project, paths, dev, logger, signal }),
          browserPromise,
        ]);
        if (settledServer.status === 'rejected') {
          if (settledChrome.status === 'fulfilled') {
            await settledChrome.value.kill();
          }
          throw settledServer.reason;
        }
        if (settledChrome.status === 'rejected') {
          await settledServer.value.stop();
          throw settledChrome.reason;
        }
        const server = settledServer.value;
        const chrome = settledChrome.value;
        let succeeded = false;
        try {
          const authentication = await resolveBrowserAuthentication({
            serverUrl: server.url,
            auth: user,
            signal,
          });

          const url = buildRenderUrl({
            serverUrl: server.url,
            routeId: renderRouteId,
            // The params a concrete target binds win over `--param`, as in `run`.
            params: { ...parsePairs(args.values.param ?? [], '--param'), ...routeParams },
            urlState: parsePairs(args.values.url ?? [], '--url'),
            window: parseWindow(args.values.window),
          });

          const spinner = clack.spinner();
          spinner.start(`Rendering ${routeId}…`);
          let image: Buffer;
          let reusedDocument = false;
          try {
            const capture = await capturePage({
              port: chrome.port,
              url,
              encodedPage: carried === null ? undefined : encodePageOverride(carried),
              captureContext: dev ? 'dev' : 'prod',
              runId,
              authentication,
              viewport,
              timeoutMs,
              signal,
            });
            image = capture.image;
            reusedDocument = capture.reusedDocument;
          } catch (error) {
            spinner.stop('Render failed.');
            throw error;
          }
          spinner.stop(
            reusedDocument
              ? `Rendered ${routeId} in the existing browser page.`
              : `Rendered ${routeId}.`,
          );

          const path = await writeScreenshot({
            image,
            routeId,
            projectDir: project.dir,
            cwd: process.cwd(),
            out: args.values.out,
            capturedAt: new Date(),
          });
          succeeded = true;
          return path;
        } finally {
          // The browser first: it is the process holding the page open against
          // the server, and stopping the server underneath it logs a wall of
          // connection errors on the way out.
          try {
            if (!keepBrowser || !succeeded) {
              await chrome.kill();
            } else {
              chrome.release();
              clack.log.info(
                `Browser kept open on debugging port ${chrome.port}; the next screenshot for this project can reuse it.`,
              );
            }
          } finally {
            await server.stop();
          }
        }
      });

      clack.log.info(
        `Run id ${runId}. The page's spans and logs carry it:\n` +
          `SELECT * FROM otel_traces WHERE SpanAttributes['${ATTR_NOEMATA_RUN_ID}'] = '${runId}'`,
      );
      await recordAgentCommandImage({
        name: basename(reportedPath),
        media_type: 'image/png',
        path: resolve(reportedPath),
      });
      clack.outro(`Screenshot written to ${reportedPath}`);
    },
    {
      allowPositionals: true,
      allowNegative: true,
      usage:
        'noemata screenshot <route|frame-id|path> [--page <json|file|->] [--param <k=v>]... [--url <k=v>]... [--window <duration>] [--width <px>] [--height <px>] [--scale <n>] [--timeout <ms>] [--out <path>] [--browser <path>] [--keep-browser] [--project <path>] [--dev | --prod]',
      description:
        'Render one frame in a real browser and write it to a PNG. Static validation gates the ' +
        'capture, as it does for `run` — a schema-invalid frame renders as downstream errors that ' +
        'hide the cause. Runtime errors are captured rather than gated. The target is a route ' +
        '(`services/checkout`) or a workspace path (`@frames/services/checkout.frame.json`) — the same ' +
        'spellings `noemata run` accepts. Reuses the project’s running server when there is one and ' +
        'starts a short-lived one otherwise, then drives a headless Chrome against the chrome-less ' +
        '`/render` route and captures once the frame has stopped re-rendering. The capture is ' +
        'viewport-sized, because a frame lays out against a viewport the way the app gives it one, ' +
        'with the Noemata banner as a strip below it.',
      options: {
        project: {
          type: 'string',
          short: 'p',
          description: 'Path to the project directory (defaults to the nearest ancestor).',
        },
        dev: {
          type: 'boolean',
          description:
            'Force development mode: render the UI from monorepo source with hot-reload and per-worktree port scoping. Monorepo-only. Mutually exclusive with --prod; auto-detected when neither is given.',
        },
        prod: {
          type: 'boolean',
          description:
            'Force production mode: render the prebuilt server bundle. Mutually exclusive with --dev; the default when no monorepo is detected.',
        },
        page: {
          type: 'string',
          description:
            'Render this page against the target’s view instead of the page it declares, as inline ' +
            'JSON, a file path, or `-` for stdin. Accepts the same values as `run --page`: a bare ' +
            '`@block/*` or a page definition (`{ page, templates, routes }`). The page uses the ' +
            "target's view, params, and timerange. The target may name a section declared only by " +
            '`--page`.',
        },
        param: {
          type: 'string',
          multiple: true,
          description:
            'Route param as `column=value`, e.g. `ServiceName=checkout`. Substituted into the route’s ' +
            'dynamic segments; anything left over becomes a query param. Repeatable. Every dynamic ' +
            'segment must be supplied: unlike `run`, this command does not sample a missing value from ' +
            'the database, so it refuses the route rather than capture a frame bound to an entity ' +
            'that does not exist.',
        },
        url: {
          type: 'string',
          multiple: true,
          description:
            'URL state as `key=value`, seeded before the render. Repeatable. Use it to pin state the ' +
            'page reads from the URL, e.g. `--url tab=latency`.',
        },
        window: {
          type: 'string',
          description:
            "Timerange to render at (e.g. `1h`, `15m`). Defaults to the route's own `settings.default_timerange`.",
        },
        width: {
          type: 'string',
          description: `Viewport width in CSS pixels. Defaults to ${DEFAULT_VIEWPORT.width}.`,
        },
        height: {
          type: 'string',
          description: `Height in CSS pixels the frame lays out against. The Noemata banner adds ${SCREENSHOT_BANNER.height}px below it. Defaults to ${DEFAULT_VIEWPORT.height}.`,
        },
        scale: {
          type: 'string',
          description: `Device pixel ratio, so the PNG is legible when zoomed. Defaults to ${DEFAULT_VIEWPORT.scale}.`,
        },
        timeout: {
          type: 'string',
          description: `Milliseconds allowed for navigation and settling together. Defaults to ${DEFAULT_TIMEOUT_MS}.`,
        },
        out: {
          type: 'string',
          description:
            'Where to write the PNG. Defaults to `<project>/.data/screenshots/<route>-<timestamp>.png`.',
        },
        browser: {
          type: 'string',
          description:
            'Path to the Chrome/Chromium executable to drive. Defaults to the first system install; ' +
            '`NOEMATA_CHROME` sets the same thing.',
        },
        'keep-browser': {
          type: 'boolean',
          description:
            'Leave the headless Chrome process open after a successful capture. Later screenshot ' +
            'commands for this project reuse it; when the render URL and launch mode match, a new ' +
            '`--page` block is rendered in the existing document without a refresh. Omit this flag ' +
            'on the last capture to close the reused browser.',
        },
      },
    },
  );
}
