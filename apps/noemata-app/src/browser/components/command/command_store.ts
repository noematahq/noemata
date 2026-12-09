import type { Command, CommandSearchProvider } from './command_types.ts';

/** Immutable snapshot returned by `getSnapshot()`. */
interface CommandStoreSnapshot {
  readonly commands: ReadonlyMap<string, Command>;
  readonly providers: ReadonlySet<CommandSearchProvider>;
}

/**
 * A subscribable store backing `CommandProvider`.
 *
 * Follows the same pub/sub pattern as `DepthStore` so subscribers can use
 * `useSyncExternalStore` for tear-free reads.
 */
export interface CommandStore {
  registerProvider(provider: CommandSearchProvider): () => void;
  registerCommand(command: Command): () => void;
  subscribe(cb: () => void): () => void;
  getSnapshot(): CommandStoreSnapshot;
}

/** Create a new, empty {@link CommandStore}. */
export function createCommandStore(): CommandStore {
  const commands = new Map<string, Command>();
  const providers = new Set<CommandSearchProvider>();
  const listeners = new Set<() => void>();

  let snapshot: CommandStoreSnapshot;

  function buildSnapshot() {
    snapshot = {
      commands: new Map(commands),
      providers: new Set(providers),
    };
  }

  function notify() {
    for (const cb of listeners) {
      cb();
    }
  }

  function rebuild() {
    buildSnapshot();
    notify();
  }

  buildSnapshot();

  return {
    registerCommand(command) {
      commands.set(command.id, command);
      rebuild();
      return () => {
        commands.delete(command.id);
        rebuild();
      };
    },

    registerProvider(provider) {
      providers.add(provider);
      rebuild();
      return () => {
        providers.delete(provider);
        rebuild();
      };
    },

    subscribe(cb) {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },

    getSnapshot() {
      return snapshot;
    },
  };
}
