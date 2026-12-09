import { useMemo } from 'react';
import type { CommandRunner } from '@noemata/frames/shared/commands/command_runner.ts';
import { createRegistryCommandRunner } from '@noemata/frames/shared/commands/registry_command_runner.ts';
import { useBrowserCommandHost } from './use_browser_command_host.ts';
import { useBrowserCommandRegistry } from './use_browser_command_registry.ts';

/**
 * Returns the runner that `@expr/command` uses in a browser render: the
 * browser command registry over the workspace's host. The caller must render
 * inside `BrowserCommandRegistryProvider` and `WorkspaceProvider`.
 */
export function useFrameCommandRunner(): CommandRunner {
  const registry = useBrowserCommandRegistry();
  const host = useBrowserCommandHost();
  return useMemo(() => createRegistryCommandRunner(registry, () => host), [registry, host]);
}
