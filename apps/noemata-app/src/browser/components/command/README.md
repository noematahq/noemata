# Command Modal

A ⌘K command palette for searching and executing commands, navigating to pages, and opening files.

## Concepts

### Commands

A `Command` is a named, executable action with an optional keyboard shortcut and group:

```ts
const toggleTheme: Command = {
  id: 'theme:toggle',
  label: 'Toggle Theme',
  group: 'Appearance',
  icon: <LuSun />,
  shortcut: { key: 't', meta: true, shift: true },
  execute: () => { /* toggle */ },
};
```

### Search Providers

A `CommandSearchProvider` maps the (debounced) query stream to a stream of `CommandSearchResult`s. Each provider is subscribed once while the palette is open and their results are merged; cancel stale work with `switchMap`, and emit again to live-update:

```ts
const fileSearch: CommandSearchProvider = (query$) =>
  query$.pipe(
    switchMap((query) => from(searchFiles(query))),
    map((results) => ({
      commands: results.map((file) => ({
        id: `file:${file.path}`,
        label: file.name,
        execute: () => openFile(file),
      })),
    })),
  );
```

A provider that resolves a query in stages (in-memory matches first, async lookups appended as they land) emits cumulatively with `pending: true` until the last stage settles — the palette keeps its searching indicator on until then.

### Groups

Commands sharing a `group` that sit adjacent in the result list render as one
block: no separator between them, collapsed to the first three rows plus an
expandable "N more…" row when longer (see `command_result_blocks.ts`). The frame
search uses this to group the expanded instances of one parameterized frame;
ungrouped commands are single-row blocks separated by hairlines.

### Shortcuts

Keyboard shortcuts use the `Shortcut` descriptor format:

```ts
{ key: 'k', meta: true }           // ⌘K
{ key: 'p', meta: true, shift: true } // ⌘⇧P
```

Global shortcuts are bound automatically when a command with a `shortcut` is registered. They are suppressed while the modal is open, and — unless the command sets `allowInEditable` — while an input, textarea, or contentEditable is focused. A command may also define `enabled()`: when it returns false the chord is left unhandled (no `preventDefault`), so an always-registered command can be active only in context without re-registering on every state change. `enabled()` gates only the shortcut, not running the command from the palette.

## Usage

### Registering commands

Use `useCommandContext()` inside a `CommandProvider` tree:

```tsx
function MyComponent() {
  const { registerCommand } = useCommandContext();

  useEffect(() => {
    return registerCommand({
      id: 'my:action',
      label: 'Do Something',
      execute: () => doSomething(),
    });
  }, [registerCommand]);
}
```

### Opening the modal

The modal opens on ⌘K globally, or programmatically:

```tsx
const { open } = useCommandContext();
open(); // empty search
open('settings'); // pre-filled query
```

### Registering search providers

```tsx
const { registerSearchProvider } = useCommandContext();

useEffect(() => {
  return registerSearchProvider((query$) =>
    query$.pipe(switchMap((query) => from(fetchResults(query)))),
  );
}, [registerSearchProvider]);
```

## File Structure

| File                       | Purpose                                                               |
| -------------------------- | --------------------------------------------------------------------- |
| `command_types.ts`         | `Command`, `Shortcut`, `CommandSearchProvider`, `CommandContextValue` |
| `command_store.ts`         | Subscribable store for commands and providers                         |
| `command_context.ts`       | React context definition                                              |
| `use_command_context.ts`   | Hook to access the context (auto-mocked in Storybook)                 |
| `command_provider.tsx`     | Provider: store, modal state, global key bindings                     |
| `command_modal.tsx`        | Dialog UI: search input + result list                                 |
| `command_search_input.tsx` | Auto-focused combobox search input (on the shared `TypeaheadInput`)   |
| `command_result_blocks.ts` | Row model: group commands into blocks, collapse long groups           |
| `command_result_list.tsx`  | Listbox of result blocks (rows are the shared `TypeaheadRow`)         |
| `command_more_row.tsx`     | "N more…" row expanding a collapsed group in place                    |
| `use_command_search.ts`    | Debounced search hook                                                 |
| `shortcut_utils.ts`        | `matchesShortcut`, `formatShortcut`                                   |
