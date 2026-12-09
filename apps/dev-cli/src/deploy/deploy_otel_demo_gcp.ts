import { fileURLToPath } from 'node:url';
import { execaCommand } from 'execa';
import { sleep } from '@noemata/std/abort.ts';
import { onShutdown } from '@noemata/telemetry/server';
import { run } from '@noemata/app-bootstrap/run.ts';
import { DEV_CLI_TELEMETRY } from '../dev_cli_telemetry.ts';
import { assertPortsAvailable } from './port_availability.ts';
import { INTERNAL_PORT_FORWARD_COMMAND, parsePortForwardCommand } from './port_forward_commands.ts';
import {
  PortForwardDaemonController,
  type PortForwardConfig,
  PortForwardReadiness,
} from './port_forward_daemon.ts';

// The demo runs across two namespaces on the same GKE cluster:
//   `otel-demo` holds ClickHouse, the noemata-owned central `collector`, and the
//   noemata-app pods that serve demo.noemata.sh (deployed from the `noemata-demo`
//   repo).
//   `otel-demo-v3` holds the upstream OpenTelemetry demo 3.0.0 chart (shop
//   services + `otel-collector` + `frontend-proxy`), installed by
//   `noemata-demo/deploy.sh otel-demo`.
// The `noemata-demo` repo declares and applies everything on the cluster
// (`k8s/` and `deploy.sh` there). This CLI's job is only to reach and inspect
// the running cluster from a developer laptop.
const CH_NAMESPACE = 'otel-demo';
const SHOP_NAMESPACE = 'otel-demo-v3';

const DEFAULTS = {
  clusterName: 'noemata-otel-demo',
  zone: 'europe-west4-a',
};

// We deliberately don't forward the in-cluster collector's :4318. Tunneling
// OTLP through `kubectl port-forward` (i.e. through the kube-apiserver SPDY
// stream) collapses under sustained load with "error creating error stream
// … broken pipe". Local apps should emit OTLP to a *local* otel-collector
// (managed by `noemata compose up`), which batches and writes to the port-forwarded
// ClickHouse below — that hop is low-volume and tolerates the tunnel fine.
const PORT_FORWARD_TARGETS: Record<
  string,
  {
    readonly namespace: string;
    readonly mappings: readonly { readonly localPort: number; readonly remotePort: number }[];
  }
> = {
  clickhouse: {
    namespace: CH_NAMESPACE,
    mappings: [
      { localPort: 8123, remotePort: 8123 },
      { localPort: 9000, remotePort: 9000 },
    ],
  },
  'frontend-proxy': {
    namespace: SHOP_NAMESPACE,
    mappings: [{ localPort: 8080, remotePort: 8080 }],
  },
};

async function sh(cmd: string, opts?: { cwd?: string }) {
  return execaCommand(cmd, { stdio: 'inherit', ...opts });
}

async function shCapture(cmd: string) {
  const { stdout } = await execaCommand(cmd);
  return stdout.trim();
}

await run(
  async ({ logger, args }) => {
    const command = parsePortForwardCommand(args.positionals);

    const daemon = new PortForwardDaemonController({ entrypoint: fileURLToPath(import.meta.url) });

    if (command === 'down') {
      const stopped = await daemon.stop();
      logger.info(
        stopped
          ? `Stopped port forwarding (PID ${stopped.pid}).`
          : 'Port forwarding is not running.',
      );
      return;
    }

    if (command === 'up') {
      const running = await daemon.status();
      if (running) {
        const ready = await daemon.waitUntilReady(running);
        logger.info(`Port forwarding is already running (PID ${ready.pid}).`);
        logger.info(`Logs: ${daemon.paths.logFile}`);
        return;
      }
    }

    const clusterName = (args.values.name as string) ?? DEFAULTS.clusterName;
    const zone = (args.values.zone as string) ?? DEFAULTS.zone;
    const project =
      (args.values.project as string) || (await shCapture('gcloud config get-value project'));

    if (!project) {
      throw new Error('No GCP project. Use --project or `gcloud config set project <id>`.');
    }

    const config: PortForwardConfig = {
      clusterName,
      project,
      skip: (args.values.skip as string | undefined) ?? '',
      zone,
    };

    if (command === 'up' || command === 'restart') {
      if (command === 'restart') {
        const stopped = await daemon.stop();
        if (stopped) {
          logger.info(`Stopped port forwarding (PID ${stopped.pid}).`);
        }
      }
      const { entries } = selectPortForwardTargets(config.skip);
      if (entries.length === 0) {
        logger.info('All services were skipped via --skip; nothing to forward.');
        return;
      }
      await assertPortsAvailable(
        entries.flatMap(([, target]) => target.mappings.map(({ localPort }) => localPort)),
      );
      const result = await daemon.start(config);
      if ('alreadyRunning' in result) {
        logger.info(`Port forwarding is already running (PID ${result.alreadyRunning.pid}).`);
      } else {
        logger.info(`Port forwarding started in the background (PID ${result.started.pid}).`);
      }
      logger.info(`Logs: ${daemon.paths.logFile}`);
      return;
    }

    // Cluster-facing commands fetch credentials once before using kubectl.
    await sh(
      `gcloud container clusters get-credentials ${clusterName} --zone=${zone} --project=${project}`,
    );

    switch (command) {
      case INTERNAL_PORT_FORWARD_COMMAND: {
        const daemonToken = args.values['daemon-token'] as string | undefined;
        if (!daemonToken) {
          throw new Error('The internal port-forward command requires --daemon-token.');
        }
        // `--skip=<svc1,svc2,...>` drops services from the forward set — e.g.
        // `--skip=frontend-proxy` avoids binding :8080 on the host when
        // something local already listens there (otherwise `kubectl
        // port-forward` spams "connection reset by peer" from the collision).
        const { entries, skip } = selectPortForwardTargets(config.skip);

        if (entries.length === 0) {
          logger.info('All services were skipped via --skip; nothing to forward.');
          return;
        }

        // Preflight: fail fast on drift (a renamed or namespace-moved Service)
        // rather than let `runWithRestart`'s backoff loop tunnel the error
        // through a log line and retry forever. `execaCommand` captures stderr
        // silently, so a hit stays quiet and a miss surfaces the kubectl error.
        await Promise.all(
          entries.map(async ([svc, target]) => {
            try {
              await execaCommand(`kubectl get svc -n ${target.namespace} ${svc}`);
            } catch (cause) {
              throw new Error(
                `Service "${svc}" not found in namespace "${target.namespace}". ` +
                  `PORT_FORWARD_TARGETS may be out of date with the cluster.`,
                { cause },
              );
            }
          }),
        );

        if (skip.size > 0) {
          logger.info(`Skipping services: ${[...skip].join(', ')}`);
        }
        logger.info('Starting port forwarding:');
        for (const [svc, target] of entries) {
          target.mappings.forEach(({ localPort, remotePort }) => {
            logger.info(
              `  ${svc} (ns ${target.namespace}): localhost:${localPort} -> ${remotePort}`,
            );
          });
        }

        // The parent `run` harness owns the SIGINT/SIGTERM pipeline via
        // `asyncExitHook`; add a shutdown step that aborts the local
        // controller so `runWithRestart`'s backoff sleeps and its loop
        // condition both settle at once.
        const stop = new AbortController();
        onShutdown(async () => {
          stop.abort();
          await daemon.removeState(daemonToken);
        });

        const readiness = new PortForwardReadiness(
          entries.flatMap(([service, target]) => {
            return target.mappings.map(({ localPort }) => `${service}:${localPort}`);
          }),
        );

        const runWithRestart = async (svc: string, mapping: string, cmd: string) => {
          let backoffMs = 1000;
          while (!stop.signal.aborted) {
            try {
              const child = execaCommand(cmd, {
                stdin: 'ignore',
                stdout: 'pipe',
                stderr: 'pipe',
                cancelSignal: stop.signal,
                gracefulCancel: true,
              });
              const observeOutput = (chunk: Buffer, destination: NodeJS.WriteStream) => {
                destination.write(chunk);
                readiness.observe(mapping, chunk.toString('utf8'));
              };
              child.stdout.on('data', (chunk: Buffer) => observeOutput(chunk, process.stdout));
              child.stderr.on('data', (chunk: Buffer) => observeOutput(chunk, process.stderr));
              await child;
              backoffMs = 1000;
            } catch (error: unknown) {
              if (!stop.signal.aborted) {
                logger.info(
                  `port-forward ${svc} exited (${errorMessage(error)}); restarting in ${backoffMs}ms`,
                );
              }
            }
            if (stop.signal.aborted) {
              return;
            }
            await sleep(backoffMs, stop.signal).catch(() => {});
            backoffMs = Math.min(backoffMs * 2, 15000);
          }
        };

        const forwards = Promise.all(
          entries.flatMap(([svc, target]) =>
            target.mappings.map(({ localPort, remotePort }) =>
              runWithRestart(
                svc,
                `${svc}:${localPort}`,
                `kubectl port-forward -n ${target.namespace} svc/${svc} ${localPort}:${remotePort}`,
              ),
            ),
          ),
        );
        await Promise.race([readiness.ready, forwards]);
        if (!stop.signal.aborted) {
          await daemon.markReady(daemonToken);
        }
        await forwards;
        break;
      }

      case 'status': {
        logger.info(`Cluster: ${clusterName} (${zone})`);
        // Namespaces used by port-forward targets, so `status` shows the same
        // surface `port-forward` binds against.
        const namespaces = [
          ...new Set(Object.values(PORT_FORWARD_TARGETS).map((t) => t.namespace)),
        ];
        for (const ns of namespaces) {
          logger.info('');
          logger.info(`— namespace ${ns} —`);
          await sh(`kubectl get pods,svc -n ${ns} -o wide`);
        }
        break;
      }
    }
  },
  {
    telemetry: DEV_CLI_TELEMETRY,
    allowPositionals: true,
    options: {
      name: { type: 'string', short: 'n' },
      project: { type: 'string', short: 'p' },
      zone: { type: 'string', short: 'z' },
      skip: { type: 'string' },
      'daemon-token': { type: 'string' },
    },
  },
);

function errorMessage(error: unknown): string {
  if (typeof error !== 'object' || error === null) {
    return String(error);
  }
  if ('shortMessage' in error && typeof error.shortMessage === 'string') {
    return error.shortMessage;
  }
  if ('message' in error && typeof error.message === 'string') {
    return error.message;
  }
  return 'unknown';
}

function selectPortForwardTargets(skipRaw: string) {
  const skip = new Set(
    skipRaw
      .split(',')
      .map((service) => service.trim())
      .filter(Boolean),
  );
  const unknown = [...skip].filter((service) => !(service in PORT_FORWARD_TARGETS));
  if (unknown.length > 0) {
    throw new Error(
      `Unknown service(s) in --skip: ${unknown.join(', ')}. Known: ${Object.keys(
        PORT_FORWARD_TARGETS,
      ).join(', ')}`,
    );
  }
  const entries = Object.entries(PORT_FORWARD_TARGETS).filter(([service]) => !skip.has(service));
  return { entries, skip };
}
