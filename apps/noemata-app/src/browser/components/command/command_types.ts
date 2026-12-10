import type { Observable } from 'rxjs';

/** Keyboard shortcut descriptor displayed alongside a command. */
export interface Shortcut {
  /** The key to match, e.g. `"k"`, `"/"`, `"p"`. Case-insensitive. */
  key: string;
  meta?: boolean;
  shift?: boolean;
  alt?: boolean;
}

interface CommandBase {
  /** Stable identifier, e.g. `"navigate:home"` or `"theme:toggle"`. */
  id: string;
  /** Human-readable label shown in the result list. */
  label: string;
  /** Optional secondary line shown beneath the label (e.g. a frame id). */
  description?: string;
  /**
   * Commands sharing a `group` that sit adjacent in the result list render as
   * one block: no separator between them, collapsed to the first few rows with
   * a trailing "N more…" row when the block is long (see
   * `buildResultBlocks`). Used by the frame search to group the expanded
   * instances of one parameterized frame.
   */
  group?: string;
  /** Optional icon rendered before the label. */
  icon?: React.ReactNode;
  /** Optional keyboard shortcut bound globally when registered. */
  shortcut?: Shortcut;
  /**
   * Whether the shortcut also fires while an input/textarea/contentEditable is
   * focused. Off by default so typing a command key never triggers it; opt in
   * for chorded actions (e.g. ⌘⇧F) that should work even while editing.
   */
  allowInEditable?: boolean;
  /**
   * Optional guard for the keyboard shortcut: when it returns false the chord
   * is not handled (no `preventDefault`), so it falls through to the browser or
   * another command. Lets a command be always-registered yet only active in
   * context, without churning the store on every state change. Does not gate
   * running the command from the palette — that is always an explicit choice.
   */
  enabled?: () => boolean;
}

/** A command that navigates to a URL when selected. */
export interface CommandLink extends CommandBase {
  href: string;
  /**
   * Adds the current page's timerange params to `href` when the command is
   * followed. Set this on frame links that omit the params, such as frame
   * search results.
   */
  carriesAmbientSearch?: boolean;
  execute?: never;
}

/** A command that runs a callback when selected. */
export interface CommandAction extends CommandBase {
  href?: never;
  /** Called when the command is selected. Receives the current search query. */
  execute: (query: string) => void;
}

/** A registered command — either a link or an action. */
export type Command = CommandLink | CommandAction;

/** One emission from a {@link CommandSearchProvider}. */
export interface CommandSearchResult {
  /** The commands matching the current query, so far. */
  commands: Command[];
  /**
   * More results for the current query are still being resolved (e.g. DB
   * lookups outstanding) — the palette keeps its searching indicator on until
   * an emission settles this to false. Omitted means settled: a provider that
   * answers in one emission never sets it.
   */
  pending?: boolean;
}

/**
 * A reactive search provider: maps the (debounced) query stream to a stream of
 * {@link CommandSearchResult}s. A provider that resolves a query in stages
 * (e.g. in-memory matches first, DB expansions appended as they land) emits
 * cumulatively with `pending: true` until the last stage settles.
 *
 * Subscribed once when the command modal opens and unsubscribed when it closes,
 * so the subscription *is* the lifecycle — a provider holds any session-scoped
 * resources (a warm cache, a database runtime) for as long as its returned
 * stream is subscribed and releases them in that stream's teardown. Cancelling
 * stale work as the query changes is the provider's own concern, idiomatically
 * a `switchMap` over `query$`. Emitting again on an upstream change (e.g. a
 * reloaded frame tree) live-updates the open palette.
 */
export interface CommandSearchProvider {
  (query$: Observable<string>): Observable<CommandSearchResult>;
}

/** Options controlling how the command modal opens. */
export interface CommandOpenOptions {
  /** When provided, only commands matching the predicate are shown. */
  filter?: (command: Command) => boolean;
  /** Overrides the search input placeholder while scoped. */
  placeholder?: string;
}

/** Public API exposed by `useCommandContext()`. */
export interface CommandContextValue {
  /** Register a static command. Returns an unregister function. */
  registerCommand(command: Command): () => void;

  /** Register a search provider. Returns an unregister function. */
  registerSearchProvider(provider: CommandSearchProvider): () => void;

  /** Execute a command by ID. */
  execute(commandId: string, query?: string): void;

  /**
   * Open the command modal, optionally pre-filling the query and scoping
   * results (e.g. to frames only) via {@link CommandOpenOptions}.
   */
  open(query?: string, options?: CommandOpenOptions): void;

  /** Close the command modal. */
  close(): void;

  /** Whether the modal is currently open. */
  isOpen: boolean;
}
