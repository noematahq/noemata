const COMMAND_DESCRIPTIONS = {
  up: 'Start the configured services (ClickHouse, OTel collector, Noemata UI).',
  stop: 'Stop running services for the project.',
  kill: 'Find and stop stray Noemata processes across all worktrees.',
  status: 'Show whether each service is running.',
};

/** Dispatches supervisor commands under `noemata compose`. */
export async function runCompose(): Promise<void> {
  const command = process.argv[2];
  if (command === undefined || command === '--help' || command === '-h' || command === 'help') {
    printComposeHelp();
    return;
  }
  if (!Object.hasOwn(COMMAND_DESCRIPTIONS, command)) {
    process.stderr.write(`Unknown compose command: ${command}\n\n`);
    printComposeHelp(process.stderr);
    process.exit(1);
  }
  process.argv = [process.argv[0], `compose ${command}`, ...process.argv.slice(3)];
  switch (command) {
    case 'up':
      await (await import('../up/command.ts')).runUp();
      break;
    case 'stop':
      await (await import('../down/command.ts')).runDown();
      break;
    case 'kill':
      await (await import('../kill/command.ts')).runKill();
      break;
    case 'status':
      await (await import('../status/command.ts')).runStatus();
      break;
  }
}

function printComposeHelp(stream: NodeJS.WritableStream = process.stdout): void {
  const lines = ['Usage: noemata compose <command> [options]', '', 'Commands:'];
  for (const [command, description] of Object.entries(COMMAND_DESCRIPTIONS)) {
    lines.push(`  ${command.padEnd(6)}  ${description}`);
  }
  lines.push('', 'Run `noemata compose <command> --help` for command-specific options.', '');
  stream.write(lines.join('\n'));
}
