#!/usr/bin/env node

import { ServerLoggerProvider } from '@noemata/telemetry/server';
import { ROOT_DIR } from '@noemata/workspace/constants.ts';
import { ProcessReloader } from '../process_reloader.ts';

// Usage:
//   watch <script> [...node-args-and-script-args]
//
// Spawns `node <script>` with an ESM loader hook injected and restarts it
// whenever a file in its require graph (under the workspace root) changes.
// This entry is intentionally thin: it resolves the watch root, builds a
// stdout logger, and wires process lifecycle around the orchestrator.
const logger = new ServerLoggerProvider().get();

const reloader = new ProcessReloader({
  args: process.argv.slice(2),
  root: ROOT_DIR,
  logger,
});

// The first signal stops the child and waits for it, however long its own
// shutdown takes; a second signal kills it.
let stopping = false;
const shutdown = (): void => {
  if (stopping) {
    reloader.kill();
    return;
  }
  stopping = true;
  void reloader.stop().finally(() => process.exit(0));
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

await reloader.start();
