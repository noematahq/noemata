import { useEffect } from 'react';
import { LuClockArrowDown } from 'react-icons/lu';
import { useCommandContext } from '../components/command/use_command_context.ts';
import { useLocalStorage } from '../hooks/use_local_storage.ts';
import { TIMERANGE_ROUNDING_SETTING, writeCacheSetting } from './cache_settings.ts';

const GROUP = 'Caching';

/**
 * Registers the palette commands for the caching preferences. Each command's
 * label names the change it makes, so the command re-registers when its setting
 * flips.
 */
export function useCacheCommands(): void {
  const { registerCommand } = useCommandContext();
  const [rounding] = useLocalStorage(
    TIMERANGE_ROUNDING_SETTING.key,
    () => TIMERANGE_ROUNDING_SETTING.defaultValue,
  );

  useEffect(
    () =>
      registerCommand({
        id: 'cache:toggle-timerange-rounding',
        label: rounding ? 'Disable time range rounding' : 'Enable time range rounding',
        description: 'Rounded time ranges let repeated loads reuse cached results',
        group: GROUP,
        icon: <LuClockArrowDown />,
        execute: () => writeCacheSetting(TIMERANGE_ROUNDING_SETTING, !rounding),
      }),
    [registerCommand, rounding],
  );
}
