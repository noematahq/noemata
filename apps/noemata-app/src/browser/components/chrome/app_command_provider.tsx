import { useCallback } from 'react';
import { CommandProvider } from '../command/command_provider.tsx';
import type { Command } from '../command/command_types.ts';
import { useAmbientSearch, withAmbientSearch } from '../../pages/frame_detail/frame_url.ts';

/**
 * Adds the displayed timerange params to link commands marked
 * `carriesAmbientSearch`. Render inside the router and
 * `RouteTimerangeProvider`.
 */
export function AppCommandProvider({ children }: { children: React.ReactNode }) {
  const ambient = useAmbientSearch();
  const commandHref = useCallback(
    (command: Command) =>
      command.href !== undefined && command.carriesAmbientSearch === true
        ? withAmbientSearch(command.href, ambient)
        : command.href,
    [ambient],
  );
  return <CommandProvider commandHref={commandHref}>{children}</CommandProvider>;
}
