import * as clack from '@clack/prompts';
import { resolveRenderWindow } from '@noemata/frames/shared/runner/render_window.ts';
import { resolveRouteParams } from '@noemata/frames/shared/runner/resolve_route_params.ts';
import { runFrame } from '@noemata/frames/shared/runner/run_frame.ts';
import type { FrameWorkspace } from '@noemata/frames/shared/store/open_layered_frame_store.ts';
import { buildRenderState } from '@noemata/frames/shared/runner/build_render_state.ts';
import { checkViewTables } from '@noemata/frames/shared/runner/check_view_tables.ts';
import { GracefulExitError } from '@noemata/std/graceful_exit_error.ts';
import { withRunTelemetryContext } from '@noemata/telemetry';
import { parsePairs } from '@noemata/command-line/parse_pairs.ts';
import { parseWindow } from '@noemata/frames/shared/runner/parse_window.ts';
import { withMeasurementSettings } from '@noemata/frames/shared/db/measured_engine.ts';
import { runCLICommand } from '../run_cli_command.ts';
import { createProjectCredentialClient } from '../commands/project_credential_client.ts';
import { openProjectWorkspace } from '../commands/project_workspace.ts';
import { createCLICommandRunner, type CLICommandHost } from '../commands/registered_commands.ts';
import { withProjectDB } from '../project/db/project_db.ts';
import { projectSQLDriver } from '../project/db/project_resource_checks.ts';
import { ProjectDBUnavailableError } from '../project/db/project_db_errors.ts';
import { withProjectDBEngine } from '../project/db/with_project_db_engine.ts';
import { resolveProject } from '../project/resolve_project.ts';
import { parsePositive } from '../util/flag_parsers.ts';
import { OVERLAY_FLAG_OPTIONS } from '../util/overlay_options.ts';
import { ROUND_TIMERANGE_FLAG_OPTIONS } from '../util/round_timerange_option.ts';
import { withInterruptSignal } from '../util/with_interrupt_signal.ts';
import { formatDiagnosticsByFile } from '../validate/format_diagnostics.ts';
import { checkoutCatalogPlanner } from '../publish/checkout_catalog_planner.ts';
import { extractTablePreview } from './table_preview.ts';
import { reportRun } from './report.ts';
import { buildRunReport } from './run_report.ts';
import { resolveRenderTarget } from './render_target.ts';
import { writeRunReport } from './write_run_report.ts';

export async function runRunCommand(): Promise<void> {
  await runCLICommand(
    async ({ args, logger, signal }) => {
      const target = args.positionals[0];
      if (target === undefined) {
        clack.log.error('Missing target: `noemata run <route|frame-id|path>`.');
        throw new GracefulExitError(1);
      }

      const json = args.values.json ?? false;
      const runId = crypto.randomUUID();
      const project = await resolveProject({
        cwd: process.cwd(),
        // A prompt would corrupt `--json`'s stdout, so never go interactive there.
        interactive: !json && (process.stdin.isTTY ?? false),
        projectDir: args.values.project,
      });

      if (!json) {
        clack.intro(`Run ${target}: ${project.name}`);
      }

      // Closes the database connections that credential status reads open.
      await using resources = new AsyncDisposableStack();
      const {
        routeId,
        renderRouteId,
        documentPath,
        params: routeParams,
        store,
        carried,
        gatedPaths,
      } = await resolveRenderTarget({
        target,
        projectDir: project.dir,
        dialect: projectSQLDriver(project).viewDialect,
        cwd: process.cwd(),
        overrides: args.values.overrides,
        override: { page: args.values.page, sql: args.values.sql, expr: args.values.expr },
        credentials: createProjectCredentialClient(project, logger, resources),
        planner: checkoutCatalogPlanner(project, logger),
        signal,
      });

      const { diagnostics } = await store.validateAll({ only: new Set(gatedPaths) });
      const paths = { projectDir: project.dir, cwd: process.cwd() };
      const warningLines = formatDiagnosticsByFile(diagnostics.warnings, paths);
      const errorLines = formatDiagnosticsByFile(diagnostics.errors, paths);
      if (errorLines.length > 0) {
        // Rendering a statically invalid frame yields downstream errors that
        // obscure the real cause, so this gates rather than warns.
        reportRun({
          json,
          report: null,
          staticErrors: errorLines,
          warnings: warningLines,
          overrideFlag: overrideFlagName(args.values),
        });
        throw new GracefulExitError(1);
      }

      const report = await withProjectDB({ project, logger }, (db) =>
        withProjectDBEngine({ db }, async (hostEngine) => {
          // Disable query caches so telemetry reports the render's scanned rows and bytes.
          const dbEngine = withMeasurementSettings(hostEngine);
          return withInterruptSignal(async (signal) => {
            const window = parseWindow(args.values.window);
            const url = parsePairs(args.values.url ?? [], '--url');

            const { settings } = await store.resolveRoutePlan(routeId);
            const params = await resolveRouteParams({
              frameStore: store,
              dbEngine,
              routeId,
              // The command validates one route and does not reuse host samples.
              hostSamples: null,
              // A concrete route (`services/checkout`) binds its own params,
              // and `resolveView` lets those win over anything supplied — so
              // they go in last here too, and are not sampled. A route
              // binds none, leaving `--param` and sampling in charge.
              supplied: { ...parsePairs(args.values.param ?? [], '--param'), ...routeParams },
              // The window this run renders at, so a sampled param is one the
              // render finds rows for.
              timerange: resolveRenderWindow({
                window,
                url,
                defaultTimerange: settings.default_timerange,
              }),
              signal,
            });
            if (params === null) {
              clack.log.error(
                `${routeId} declares a required param with no value in the window it renders at — supply one with --param, or widen with --window.`,
              );
              throw new GracefulExitError(1);
            }

            const stateEnvironment = buildRenderState({ window, url });

            // Up front, not left to the render: the same lookup runs during one
            // but never suspends a block, so a fast frame returns before its
            // failure is observed.
            const viewIssues = await checkViewTables({
              frameStore: store,
              dbEngine,
              routeId,
              params,
              signal,
            });

            // `@expr/command` lists from the rendered store, overrides
            // included, and writes through the project checkout.
            let workspace: Promise<FrameWorkspace> | null = null;
            const host: CLICommandHost = {
              location: { cwd: process.cwd(), projectDir: project.dir },
              resources,
              frameStore: async () => store,
              workspace: () =>
                (workspace ??= openProjectWorkspace(
                  { cwd: process.cwd(), projectDir: project.dir },
                  { logger, resources, signal },
                )),
              project: async () => project,
              logger,
            };

            const startedAt = Date.now();
            const result = await withRunTelemetryContext(runId, () =>
              runFrame({
                frameStore: store,
                dbEngine,
                routeId: renderRouteId,
                params,
                pageOverride: carried !== null,
                stateEnvironment,
                timeoutMs: parsePositive(args.values.timeout, '--timeout'),
                roundTimerange: args.values['round-timerange'],
                // `run` reports the page as loaded; opening its drawers would
                // add their queries to the report.
                triggers: false,
                commands: createCLICommandRunner(host),
              }),
            );

            return buildRunReport({
              runId,
              routeId,
              documentPath,
              params,
              requestedWindow: window,
              viewIssues,
              startedAt,
              durationMs: Date.now() - startedAt,
              result,
              preview: extractTablePreview(result.snapshot),
            });
          });
        }),
      ).catch((error: unknown) => {
        // Report connection and authentication errors without a stack trace.
        if (ProjectDBUnavailableError.is(error)) {
          clack.log.error(error.message);
          throw new GracefulExitError(1);
        }
        throw error;
      });

      const reportPath = await writeRunReport({
        report,
        projectDir: project.dir,
        cwd: process.cwd(),
        out: args.values.out,
      });
      reportRun({ json, report, reportPath, warnings: warningLines });
      if (!report.ok) {
        throw new GracefulExitError(1);
      }
    },
    {
      allowPositionals: true,
      allowNegative: true,
      usage:
        'noemata run <route|frame-id|path> [--sql <sql>|--expr <json>|--page <json|file|->] [--param <k=v>]... [--url <k=v>]... [--window <duration>] [--timeout <ms>] [--no-round-timerange] [--out <path>] [--json] [--no-overrides] [--project <path>]',
      description:
        'Render one frame or page against the live backend and report its runtime errors and query performance. The target is a route (`services/checkout`) or a workspace path (`@frames/services/checkout.frame.json`). Every run writes a JSON report and tags its telemetry with a run id so the run can be queried in the backend afterwards.',
      options: {
        project: {
          type: 'string',
          short: 'p',
          description: 'Path to the project directory (defaults to the nearest ancestor).',
        },
        ...OVERLAY_FLAG_OPTIONS,
        ...ROUND_TIMERANGE_FLAG_OPTIONS,
        page: {
          type: 'string',
          description:
            'Render this page against the target\'s view instead of the page it declares. A value starting with `{` or `[` is inline JSON, `-` reads stdin, anything else is a file path. Accepts a block (`{"@block/stat": …}`) or a page definition (`{page, templates}`).',
        },
        sql: {
          type: 'string',
          description:
            "Run this semantic SQL against the view — its tables and columns by name (`FROM traces`), compiled through the view as an authored query is. Renders the result as a table and previews it. `-` reads stdin. Query caches are disabled so the timing is the query's own.",
        },
        expr: {
          type: 'string',
          description:
            "Run this table-valued `@expr/*` against the view, as inline JSON (`-` reads stdin). Renders the result as a table and previews it. Query caches are disabled so the timing is the query's own.",
        },
        param: {
          type: 'string',
          multiple: true,
          description:
            'Route param as `column=value`, e.g. `ServiceName=checkout`. Unset required params are sampled from one row of live data that matches the params you set. Repeatable.',
        },
        url: {
          type: 'string',
          multiple: true,
          description:
            'URL state as `key=value`, seeded before the render. Repeatable. Use it to pin state the page reads from the URL.',
        },
        window: {
          type: 'string',
          description:
            "Timerange duration to render at (e.g. `1h`, `15m`). Defaults to the route's own `settings.default_timerange`.",
        },
        timeout: {
          type: 'string',
          description: 'Milliseconds to wait for the render to settle. Defaults to 30000.',
        },
        out: {
          type: 'string',
          description:
            'Where to write the JSON report. Defaults to `<project>/.data/runs/<route>-<timestamp>.json`.',
        },
        json: {
          type: 'boolean',
          description: 'Write the JSON report to stdout as well, and suppress all other output.',
        },
      },
    },
  );
}

/** Which flag supplied the page, for an error message that names it. */
function overrideFlagName(values: {
  page?: string;
  sql?: string;
  expr?: string;
}): string | undefined {
  return (['sql', 'expr', 'page'] as const)
    .filter((flag) => values[flag] !== undefined)
    .map((flag) => `--${flag}`)[0];
}
