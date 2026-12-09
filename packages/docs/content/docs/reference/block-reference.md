---
title: 'Block reference'
description: 'Where to find every `@block/*` and its props.'
---

There's no generated per-prop reference yet. Until there is, three sources cover every block:

- The Blocks guides walk every family with examples — [layout & containers](../pages/blocks/layout-and-containers.md), [visualization](../pages/blocks/visualization.md), [inputs & controls](../pages/blocks/inputs-and-controls.md), [content & media](../pages/blocks/content-and-media.md), [composition & reuse](../pages/blocks/composition-and-reuse.md), and [control flow](../pages/blocks/control-flow.md).
- Your editor autocompletes and validates block props from the JSON Schema Noemata generates under `.data/schemas/`. `noemata compose up`, `init`, and `config` add `$schema` to frame and page files that lack one. Publishing adds it to changed frame and page files that lack it. The generated schemas list every block prop.
- The installed frame packs under `@frames/@opentelemetry/` are worked examples of every block in real use.
