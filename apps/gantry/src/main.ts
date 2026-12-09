import { gracefulExit } from 'exit-hook';
import { runUp, UP_DESCRIPTION } from './commands/up.ts';
import { runDown, DOWN_DESCRIPTION } from './commands/down.ts';
import { runStatus, STATUS_DESCRIPTION } from './commands/status.ts';
import { runBench, BENCH_DESCRIPTION } from './commands/bench.ts';

/** Sourced from each command so the two `--help` surfaces can't drift apart. */
const COMMAND_DESCRIPTIONS: Record<string, string> = {
  up: UP_DESCRIPTION,
  down: DOWN_DESCRIPTION,
  status: STATUS_DESCRIPTION,
  bench: BENCH_DESCRIPTION,
};

function printGlobalHelp(stream: NodeJS.WritableStream = process.stdout): void {
  const lines = ['Usage: gantry <command> [options]', '', 'Commands:'];
  const width = Math.max(...Object.keys(COMMAND_DESCRIPTIONS).map((c) => c.length));
  for (const [cmd, desc] of Object.entries(COMMAND_DESCRIPTIONS)) {
    lines.push(`  ${cmd.padEnd(width)}  ${desc}`);
  }
  lines.push('', 'Run `gantry <command> --help` for command-specific options.');
  stream.write(`${lines.join('\n')}\n`);
}

const first = process.argv[2];

if (first === undefined || first === '--help' || first === '-h' || first === 'help') {
  printGlobalHelp();
  process.exit(0);
}

const command = first.startsWith('-') ? 'help' : first;

// Drop the command token so the `run()` harness (which parses `argv.slice(2)`)
// sees only the command's own flags.
if (command === process.argv[2]) {
  process.argv = process.argv.slice(0, 1).concat(process.argv.slice(2));
}

switch (command) {
  case 'up':
    await runUp();
    break;
  case 'down':
    await runDown();
    break;
  case 'status':
    await runStatus();
    break;
  case 'bench':
    await runBench();
    break;
  default:
    process.stderr.write(`Unknown command: ${command}\n\n`);
    printGlobalHelp(process.stderr);
    process.exit(1);
}

// Exit via `gracefulExit` so exit-hook's async shutdown (telemetry flush
// registered by `run`) runs before the process terminates.
gracefulExit(0);
