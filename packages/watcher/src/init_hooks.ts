import { Module } from 'node:module';

import { moduleHook } from './module_hook.ts';
import { INIT_HOOKS_INSTALLED } from './constants.ts';

function installEsmHook() {
  Module.registerHooks({
    resolve(specifier, context, next) {
      return moduleHook(specifier, context, next);
    },
  });
}

/**
 * The reloader starts this process as the leader of its own process group, so
 * a SIGKILL of the reloader's group does not reach it. The IPC channel closes
 * when the reloader exits; this process then kills its group, itself and its
 * subprocesses included. The channel stays unreferenced, so it does not keep a
 * finished script running.
 */
function exitWithReloader() {
  if (process.channel === undefined) {
    return;
  }
  process.on('disconnect', () => process.kill(-process.pid, 'SIGKILL'));
  process.channel.unref();
}

const g = globalThis as any;
if (!g[INIT_HOOKS_INSTALLED]) {
  g[INIT_HOOKS_INSTALLED] = true;
  installEsmHook();
  exitWithReloader();
}
