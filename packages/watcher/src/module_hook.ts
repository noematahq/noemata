// Module resolution observer.
//
// Responsibilities:
// - observe module resolution
// - report resolved *file paths* back to the parent orchestrator via IPC
//
// We hook `resolve`, not `load`, deliberately: registering a synchronous
// `load` hook (via `Module.registerHooks`) is incompatible with
// `require-in-the-middle` (used by OpenTelemetry's instrumentations). With a
// `load` hook active, RITM's patched `require` sees an undefined `require.cache`
// and throws when a native addon is required (e.g. Vite/rolldown's
// `*.node` binding), crashing the child on boot. A `resolve` hook observes the
// same first-party graph without perturbing module loading.

import type Module from 'node:module';
import { fileURLToPath } from 'node:url';
import type { WatchAddMessage } from './constants.ts';
import { FILE_INCLUDE_EVENT } from './constants.ts';

const sent = new Set<string>();

function toFilePath(url: unknown): string | null {
  if (!url || typeof url !== 'string') return null;
  if (!url.startsWith('file://')) return null;
  if (url.includes('node_modules') || url.includes('node:')) {
    return null;
  }
  try {
    return fileURLToPath(url);
  } catch {
    return null;
  }
}

function reportFromUrl(url: unknown) {
  const file = toFilePath(url);
  if (!file) return;
  if (sent.has(file)) return;
  sent.add(file);
  if (typeof process.send === 'function') {
    const msg: WatchAddMessage = { type: FILE_INCLUDE_EVENT, file };
    process.send(msg);
  }
}

export function moduleHook(
  specifier: string,
  context: Module.ResolveHookContext,
  nextResolve: (
    specifier: string,
    context?: Partial<Module.ResolveHookContext>,
  ) => Module.ResolveFnOutput,
): Module.ResolveFnOutput {
  const result = nextResolve(specifier, context);
  reportFromUrl(result?.url);
  return result;
}
