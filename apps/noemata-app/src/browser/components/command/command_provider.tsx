import { useCallback, useEffect, useRef, useState } from 'react';
import { CommandContext } from './command_context.ts';
import { createCommandStore, type CommandStore } from './command_store.ts';
import type {
  Command,
  CommandContextValue,
  CommandOpenOptions,
  CommandSearchProvider,
} from './command_types.ts';
import { matchesShortcut } from './shortcut_utils.ts';
import { CommandModal } from './command_modal.tsx';
import { navigateViaAnchor } from './navigate_via_anchor.ts';
import { useMonacoCommandPassthrough } from './use_monaco_passthrough.ts';

const OPEN_SHORTCUT = { key: 'k', meta: true } as const;

/**
 * Provides the command context to the component tree.
 *
 * Responsibilities:
 * - Creates and owns the `CommandStore`
 * - Manages modal open/close state
 * - Binds the global ⌘K listener
 * - Binds global shortcuts for all registered commands
 * - Renders the `CommandModal` when open
 */
export function CommandProvider({
  commandHref,
  children,
}: {
  /**
   * Returns a link command's destination, or `undefined` for an action.
   */
  commandHref: (command: Command) => string | undefined;
  children: React.ReactNode;
}) {
  const [store] = useState<CommandStore>(createCommandStore);
  const [isOpen, setIsOpen] = useState(false);
  const [initialQuery, setInitialQuery] = useState('');
  const [openOptions, setOpenOptions] = useState<CommandOpenOptions>({});
  const storeRef = useRef(store);

  // Free reserved command shortcuts from Monaco so they fire while editing.
  useMonacoCommandPassthrough(store);

  const open = useCallback((query?: string, options?: CommandOpenOptions) => {
    setInitialQuery(query ?? '');
    setOpenOptions(options ?? {});
    setIsOpen(true);
  }, []);

  const close = useCallback(() => {
    setIsOpen(false);
    setInitialQuery('');
    setOpenOptions({});
  }, []);

  const execute = useCallback(
    (commandId: string, query?: string) => {
      const snapshot = storeRef.current.getSnapshot();
      const command = snapshot.commands.get(commandId);
      if (command) {
        const href = commandHref(command);
        if (href) {
          navigateViaAnchor(href);
        } else {
          command.execute?.(query ?? '');
        }
      }
    },
    [commandHref],
  );

  const handleExecute = useCallback(
    (command: Command, query: string) => {
      close();
      command.execute?.(query);
    },
    [close],
  );

  const registerCommand = useCallback(
    (command: Command) => store.registerCommand(command),
    [store],
  );

  const registerSearchProvider = useCallback(
    (provider: CommandSearchProvider) => store.registerProvider(provider),
    [store],
  );

  // Global keyboard listener for ⌘K and registered command shortcuts.
  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      // Skip if the user is typing in an input/textarea (but still allow ⌘K).
      const target = event.target as HTMLElement;
      const isEditable =
        target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable;

      // ⌘K always works, even in editable fields.
      if (matchesShortcut(event, OPEN_SHORTCUT)) {
        event.preventDefault();
        setIsOpen((prev) => {
          // Opening via ⌘K is always the unscoped palette; clear any scope a
          // prior programmatic `open(...)` left behind.
          if (!prev) {
            setInitialQuery('');
            setOpenOptions({});
          }
          return !prev;
        });
        return;
      }

      // Don't fire other shortcuts while the modal is open.
      if (isOpen) {
        return;
      }

      const snapshot = storeRef.current.getSnapshot();
      for (const command of snapshot.commands.values()) {
        // In an editable field, only commands that opt in (e.g. ⌘F) may fire,
        // so typing a plain command key never triggers it.
        if (isEditable && !command.allowInEditable) {
          continue;
        }
        if (command.shortcut && matchesShortcut(event, command.shortcut)) {
          // A disabled command leaves the chord unhandled, so it falls through
          // to the browser (or another command) rather than being swallowed.
          if (command.enabled && !command.enabled()) {
            continue;
          }
          event.preventDefault();
          const href = commandHref(command);
          if (href) {
            navigateViaAnchor(href);
          } else {
            command.execute?.('');
          }
          return;
        }
      }
    }

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, commandHref]);

  const contextValue: CommandContextValue = {
    registerCommand,
    registerSearchProvider,
    execute,
    open,
    close,
    isOpen,
  };

  return (
    <CommandContext.Provider value={contextValue}>
      {children}
      <CommandModal
        open={isOpen}
        onClose={close}
        onExecute={handleExecute}
        store={store}
        commandHref={commandHref}
        initialQuery={initialQuery}
        searchOptions={openOptions.filter ? { filter: openOptions.filter } : undefined}
        placeholder={openOptions.placeholder}
      />
    </CommandContext.Provider>
  );
}
