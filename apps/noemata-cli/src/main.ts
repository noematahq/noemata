// Importing `self_entry.ts` captures the CLI entrypoint (`process.argv[1]`)
// before the rewrite below removes it, so `__supervise` children can run this
// exact binary again.
import './self_entry.ts';
import { gracefulExit } from 'exit-hook';
import { unsupportedNodeWarning } from './node_version.ts';
import { getCliVersion } from './version.ts';

// Every command handler below is reached through `await import()`, so a run
// only evaluates the one command it dispatches to. Statically importing them
// made the whole surface — the `init` wizard, the integration install and frame packs,
// publish/fetch, `test`'s ClickHouse engine — eager on *every* invocation,
// including `--version`, which
// answers before the switch is even reached. That cost ~100 MB of memory
// footprint before the CLI did any work.

const COMMAND_DESCRIPTIONS: Record<string, string> = {
  init: 'Set up an instance and create or attach to a deployment.',
  compose: 'Start, stop, inspect, or clean up the supervised services.',
  server: 'Run the Noemata server in this process, attached, with no supervisor.',
  ls: 'List the Noemata projects registered in this tree.',
  config: 'Run the interactive setup wizard.',
  integration: 'Add, remove, or list the integrations a project has, including packages from npm.',
  upgrade: 'Upgrade workspace files and deployment state to this build.',
  status: 'List what a publication of the saved draft would change, and its conflicts.',
  publish: "Publish the working directory as the deployment's next revision.",
  fetch: "Write the deployment's latest revision to the files of the checkout.",
  resolve: "Keep the checkout's version of a conflicting path, or take the deployment's.",
  workflow: 'List, create, enable, and disable the workflows of the project.',
  connector: 'List connectors, or invoke one or preview its HTTP requests.',
  secret: 'Import, inspect, rotate, and delete managed credentials.',
  resource:
    'List, plan, reinstall, or prune the database resources the project declares, or show their ledger.',
  run: 'Render one frame against the live backend and report its errors and query performance.',
  screenshot: 'Render one frame in a real browser and write it to a PNG.',
  validate: 'Validate frames statically without connecting to the backend.',
  test: 'Check frames statically and test against the live backend.',
  rm: 'Unlink the project and optionally delete the files Noemata owns in it.',
  demo: 'Run the Noemata demo on a local Kubernetes cluster in Docker: start, stop, status, rm.',
  tray: 'Install or remove the macOS menu bar app for registered projects.',
};

// Node accounting starts before any command module builds a query node.
if (process.env.NOEMATA_NODE_ACCOUNTING) {
  (await import('./util/node_accounting_report.ts')).recordNodeAccounting(
    process.env.NOEMATA_NODE_ACCOUNTING,
  );
}

// Record this command for the agent panel when an agent session ID is set.
if (process.env.NOEMATA_AGENT_SESSION_ID !== undefined) {
  await (await import('./agent/record_agent_command.ts')).recordAgentCommand(process.argv.slice(2));
}

const first = process.argv[2];

if (first === '--help' || first === '-h' || first === 'help') {
  printGlobalHelp();
  process.exit(0);
}

if (first === '--version' || first === '-v') {
  process.stdout.write(`${getCliVersion()}\n`);
  process.exit(0);
}

// Internal commands such as `__supervise` run under a command that already warned.
const nodeWarning = first?.startsWith('__') ? null : unsupportedNodeWarning(process.versions.node);
if (nodeWarning !== null) {
  process.stderr.write(`${nodeWarning}\n`);
}

// Commands in the command registry run through `@noemata/command-line`. Other
// commands are dispatched by the `switch`.
const runRegistered = (await import('./commands/registered_commands.ts')).resolveRegisteredCommand(
  process.argv.slice(2),
  process.cwd(),
);

const command = first && !first.startsWith('-') ? first : 'compose';

// Commands that start a monitor or watcher (or, for `server`, a listening
// socket) and return. The process stays alive only because the event loop is
// not empty. These commands must not be force-exited on return, because they
// exit later through their own signal handlers or `gracefulExit`. The
// `gracefulExit(0)` below is for finite commands that have finished their work.
//
// A sweepable compose command also belongs in `SESSION_COMPOSE_SUBCOMMANDS`
// (`services/process/find_processes.ts`), or `noemata compose kill` cannot find it.
// The lists differ. `compose up` blocks and then returns normally, so it is sweepable
// without being keep-alive. `server` and the internal `__supervise` daemon are
// keep-alive without being sweepable.
const KEEP_ALIVE_COMMANDS = new Set(['server', '__supervise']);

if (command === process.argv[2]) {
  process.argv = process.argv.slice(0, 1).concat(process.argv.slice(2));
}

if (runRegistered !== null) {
  await (
    await import('./run_cli_command.ts')
  ).runCLICommand(
    async ({ signal, logger }) => {
      process.exitCode = await runRegistered.run(
        { stdin: process.stdin, stdout: process.stdout, stderr: process.stderr },
        signal,
        logger,
      );
    },
    { args: runRegistered.logFlags },
  );
  gracefulExit(Number(process.exitCode ?? 0));
} else {
  switch (command) {
    case 'init':
      await (await import('./init/run_init.ts')).runInit();
      break;
    case 'compose':
      if (first === 'compose') {
        await (await import('./compose/command.ts')).runCompose();
      } else {
        await (await import('./up/command.ts')).runUp();
      }
      break;
    case 'demo':
      await (await import('./demo/command.ts')).runDemo();
      break;
    case 'tray':
      await (await import('./tray/command.ts')).runTray();
      break;
    case 'server':
      await (await import('./server/command.ts')).runServerCommand();
      break;
    case 'ls':
      await (await import('./ls/command.ts')).runLs();
      break;
    case 'config':
      await (await import('./init/run_init.ts')).runConfig();
      break;
    case 'integration':
      await (await import('./integrations/command/command.ts')).runIntegrationCommand();
      break;
    case 'run':
      // Must precede the command: `run`'s telemetry config (and so whether its
      // spans reach the collector) is resolved from the project before the
      // handler is invoked.
      await (
        await import('./run/ensure_run_project_dir.ts')
      ).ensureRunProjectDir(process.argv.slice(1));
      await (await import('./run/command.ts')).runRunCommand();
      break;
    case 'screenshot':
      await (await import('./screenshot/command.ts')).runScreenshotCommand();
      break;
    case 'upgrade':
      await (await import('./upgrade/command.ts')).runUpgrade();
      break;
    case 'publish':
      // Only `publish --restore-head` reaches the switch; the registry runs every other `publish`.
      await (await import('./publish/command.ts')).runRestoreHead();
      break;
    case 'fetch':
      await (await import('./fetch/command.ts')).runFetch();
      break;
    case 'resolve':
      await (await import('./resolve/command.ts')).runResolve();
      break;
    case 'connector':
      await (await import('./connector/command.ts')).runConnectorCommand();
      break;
    case 'secret':
      await (await import('./secret/command.ts')).runSecretCommand();
      break;
    case 'resource':
      await (await import('./resource/command.ts')).runResourceCommand();
      break;
    case 'validate':
      await (await import('./validate/command.ts')).runValidate();
      break;
    case 'test':
      await (await import('./test/command.ts')).runTest();
      break;
    case 'rm':
      await (await import('./rm/command.ts')).runRm();
      break;
    case '__supervise':
      await (await import('./services/process/run_supervise_command.ts')).runSuperviseCommand();
      break;
    default:
      process.stderr.write(`Unknown command: ${command}\n\n`);
      printGlobalHelp(process.stderr);
      process.exit(1);
  }

  // Exit via `gracefulExit` so `exit-hook`'s async shutdown tasks (e.g. the
  // telemetry flush registered in `run`) actually run. A natural process exit
  // fires exit-hook's *synchronous* `exit` path instead, which can't await those
  // tasks and prints a "SYNCHRONOUS TERMINATION NOTICE" warning. Only reached on
  // successful completion — error paths exit inside `run`/the command. Skipped
  // for the keep-alive daemons, which must keep running after their handler
  // returns.
  if (!KEEP_ALIVE_COMMANDS.has(command)) {
    gracefulExit(0);
  }
}

function printGlobalHelp(stream: NodeJS.WritableStream = process.stdout): void {
  const lines = ['Usage: noemata <command> [options]', '', 'Commands:'];
  const width = Math.max(...Object.keys(COMMAND_DESCRIPTIONS).map((c) => c.length));
  for (const [cmd, desc] of Object.entries(COMMAND_DESCRIPTIONS)) {
    lines.push(`  ${cmd.padEnd(width)}  ${desc}`);
  }
  lines.push('');
  lines.push('Run `noemata <command> --help` for command-specific options.');
  lines.push('Run `noemata --version` to print the installed version.');
  lines.push('');
  lines.push('Running `noemata` with no arguments is equivalent to `noemata compose up`.');
  stream.write(`${lines.join('\n')}\n`);
}
