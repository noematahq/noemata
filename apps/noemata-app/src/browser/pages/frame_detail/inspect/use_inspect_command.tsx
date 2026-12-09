import { useEffect, useRef } from 'react';
import { LuSquareMousePointer } from 'react-icons/lu';
import { useCommandContext } from '../../../components/command/use_command_context.ts';

/**
 * Registers the ⌘I command that toggles inspect mode. Gated via `enabled` to
 * when the frame dashboard is shown (inspect mode only renders there); `toggle`
 * and `enabled` are read through refs so the command registers once rather than
 * re-registering on every render.
 */
export function useInspectCommand({
  toggle,
  enabled,
}: {
  toggle: () => void;
  enabled: boolean;
}): void {
  const { registerCommand } = useCommandContext();

  const toggleRef = useRef(toggle);
  const enabledRef = useRef(enabled);
  useEffect(() => {
    toggleRef.current = toggle;
    enabledRef.current = enabled;
  });

  useEffect(
    () =>
      registerCommand({
        id: 'inspect:toggle',
        label: 'Toggle inspect mode',
        icon: <LuSquareMousePointer />,
        shortcut: { key: 'i', meta: true },
        enabled: () => enabledRef.current,
        execute: () => toggleRef.current(),
      }),
    [registerCommand],
  );
}
