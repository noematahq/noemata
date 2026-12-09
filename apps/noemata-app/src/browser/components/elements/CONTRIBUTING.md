# Element Components — Contributing

## Storybook Stories

Every element component must have a `{component_name}.stories.tsx` file alongside it.
Stories use CSF4 via the shared `@noemata/stories` preview.

### Setup

```tsx
import { preview } from '@noemata/stories/.storybook/preview.ts';
import { ElementStory } from '../testing/element_story.tsx';

const meta = preview.meta({
  title: '@element/text',
  component: ElementStory,
  parameters: { layout: 'centered' },
});
```

The `title` follows the `@element/<type>` convention, matching the element type key.

### Rendering through the runtime

Always use `ElementStory` to render through the full pipeline (Engine → Snapshot →
RuntimeRenderer → Component). Pass block definitions, not component props:

```tsx
export const Default = meta.story({
  name: 'Default',
  render: () => <ElementStory block={{ '@block/text': 'Hello world' }} />,
});
```

`ElementStory` mounts a router at `/` when the story has none, so links and
navigating tabs render real anchors. Wrap `ElementStory` in `StoryRouter`
(`../testing/story_router.tsx`) when the story needs a specific URL, such as
`from` / `to` search params that links carry over.

Only render components directly when explicitly instructed, or when it's extremely
inconvenient to use the runtime (e.g. testing a component in isolation with mocked
children shapes that would require a custom reducer).

### Coverage requirements

| Category       | What to cover                                                 | When                                                   |
| -------------- | ------------------------------------------------------------- | ------------------------------------------------------ |
| **Default**    | Component with minimal required props                         | Always                                                 |
| **Matrix**     | Combined overview showing all token values in a single story  | When element accepts design tokens (size, color, etc.) |
| **Children**   | Realistic nesting / composition of multiple elements          | When element has children                              |
| **Edge cases** | Boundary conditions (empty text, overflow, missing optionals) | Always — at least one                                  |

Do **not** create individual stories for each token value. A single combined matrix story
per axis is sufficient.

### Matrix stories

Show all values of a design token in a single story:

```tsx
export const AllSizes = meta.story({
  name: 'All sizes',
  render: () => (
    <ElementStory
      block={{
        '@block/stack': {
          direction: 'column',
          children: (['xs', 'sm', 'md', 'lg', 'xl'] as const).map((size) => ({
            '@block/text': { text: `Size: ${size}`, size },
          })),
        },
      }}
    />
  ),
});
```

### Naming conventions

| Convention   | Example                                                                 |
| ------------ | ----------------------------------------------------------------------- |
| Story file   | `text_component.stories.tsx`                                            |
| Meta title   | `@element/text`                                                         |
| Story export | `PascalCase` — `Default`, `AllSizes`, `AllColors`, `Nested`             |
| Story name   | Human-readable — `'Default'`, `'All sizes'`, `'All colors'`, `'Nested'` |
