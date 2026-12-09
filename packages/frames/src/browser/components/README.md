# Components

Type definitions and registry for the React rendering layer.

## Types

### `Component<TInput>`

A React function component typed against an element input. The `children` key is automatically mapped from block/element types to `React.ReactElement` via `MapToReactElement`.

```ts
type Component<TInput = Record<string, unknown>> = (
  props: ComponentProps<TInput>,
) => React.ReactElement | null;
```

### `ComponentElement<TElement>`

Extracts the component type from an element type:

```ts
// { '@element/text': ElementTextInput } → Component<ElementTextInput>
const TextComponent: ComponentElement<ElementText> = ({ text, size, color }) => { ... };
```

### `ComponentProps<TInput>` and `MapToReactElement<T>`

`MapToReactElement<T>` recursively replaces `AbstractNode` with `React.ReactElement`, preserving structure:

| Input                                  | Output                                                           |
| -------------------------------------- | ---------------------------------------------------------------- |
| `Block[]`                              | `React.ReactElement[]`                                           |
| `Record<string, Block>`                | `Record<string, React.ReactElement>`                             |
| `{ header: Block[], rows: Block[][] }` | `{ header: React.ReactElement[], rows: React.ReactElement[][] }` |
| `null`                                 | `null`                                                           |

`ComponentProps<TInput>` applies this to the `children` key of an element input.

## Registry

Uses `Registry<Component>` from `runtime/registry.ts`. Component loaders use the
`FactoryLoader<T>` pattern:

```ts
registry.register('@element/text', async () => {
  const { TextComponent } = await import('./text_component.tsx');
  return () => TextComponent;
});
```

The `createComponentRegistry()` factory in `@noemata/noemata-app` registers all loaders,
enforced by the `Element` union at compile time.
