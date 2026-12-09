const COMMAND_DESCRIPTIONS = {
  start: 'Create or resume the demo cluster, apply the shop, and run Noemata against it.',
  stop: 'Stop the demo project services and pause the cluster; its data stays.',
  status: 'Show the cluster state, pod counts, and demo project services.',
  rm: "Delete the cluster, its data, the demo's database on a remote ClickHouse, and the demo project.",
};

/**
 * Runs the selected demo command. Defaults to `start` when the arguments omit
 * a command, including when they contain only options.
 */
export async function runDemo(): Promise<void> {
  const first = process.argv[2];
  if (first === '--help' || first === '-h' || first === 'help') {
    printDemoHelp();
    return;
  }
  const command = first === undefined || first.startsWith('-') ? 'start' : first;
  const rest = command === first ? process.argv.slice(3) : process.argv.slice(2);
  if (!Object.hasOwn(COMMAND_DESCRIPTIONS, command)) {
    process.stderr.write(`Unknown demo command: ${command}\n\n`);
    printDemoHelp(process.stderr);
    process.exit(1);
  }
  process.argv = [process.argv[0], `demo ${command}`, ...rest];
  switch (command) {
    case 'start':
      await (await import('./start.ts')).runDemoStart();
      break;
    case 'stop':
      await (await import('./stop.ts')).runDemoStop();
      break;
    case 'status':
      await (await import('./status.ts')).runDemoStatus();
      break;
    case 'rm':
      await (await import('./rm.ts')).runDemoRm();
      break;
  }
}

function printDemoHelp(stream: NodeJS.WritableStream = process.stdout): void {
  const lines = [
    'Usage: noemata demo [<command>] [options]',
    '',
    'Runs the OpenTelemetry demo shop, ClickHouse and collectors in a local',
    'Kubernetes cluster in Docker Desktop, or writes to a remote ClickHouse',
    'with `start --clickhouse-url <url>`. Noemata runs on this machine.',
    'Without a command, runs `start`.',
    '',
    'Commands:',
  ];
  for (const [command, description] of Object.entries(COMMAND_DESCRIPTIONS)) {
    lines.push(`  ${command.padEnd(6)}  ${description}`);
  }
  lines.push('', 'Run `noemata demo <command> --help` for command-specific options.', '');
  stream.write(lines.join('\n'));
}
