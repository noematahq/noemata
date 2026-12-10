---
title: 'Templates & context'
description: 'Templates package reusable blocks, expressions, and workflow executions. Context blocks seed time windows, state bindings, and borrowed views.'
---

A **page** (`*.page.json`) is a tree of [blocks](blocks/index.md), fed by [expressions](expressions/index.md), rendered over a frame's [view](../frames/views.md). **Templates** package reusable blocks, expressions, and workflow executions. Instantiate visual content with `@block/use` or `@expr/use`; instantiate workflow logic with a configured workflow's `use` field.

## Pages

A page is a block tree rooted at `@block/page`. Layout blocks (`@block/stack`, `@block/grid`, `@block/box`, `@block/tabs`) arrange the visualization and input blocks inside them, and the whole tree is wrapped so page-wide behaviour — a shared time range, a synchronized crosshair, active filters — reaches every block without per-block wiring.

Because blocks query the frame's [view](../frames/views.md) by name, the page stays in step with its data model: change the view's scoping or add a metric, and the blocks that reference it follow. A single frame can also carry more than its main page — **standalone pages** present extra views over the same frame's data.

## Templates

When the same piece of a page shows up more than once — a status badge, a formatted label, a small chart — define it once as a **template** and instantiate it wherever you need it with `@block/use` (for blocks) or `@expr/use` (for expressions).

### Defining a template

Templates live under `templates`, grouped by kind: `blocks`, `expressions`, `workflows`, `resources`, and `connectors`. Workflow templates contain an `execute` body; see [Authoring workflows](../workflows/authoring.md#reuse-a-workflow-template). Resource templates contain resources-file entries; see [Database resources](../accelerators/database-resources.md#templates). Use a workflow or resource template when a parameter supplies a deployment-specific value or lets several uses share logic with different values. Otherwise, write the workflow's `execute` or resource entry inline. Names must be unique within each kind. A block and an expression can share a name. Each template uses one of two forms:

- **Reference** — a plain alias to a fixed block or expression, instantiated as-is each time:

  ```json
  {
    "templates": {
      "blocks": {
        "ok_badge": { "reference": { "@block/badge": { "title": "OK" } } }
      }
    }
  }
  ```

- **Partial** — a parameterized template. It declares a JSON Schema for the parameters it accepts, and the template reads them from context:

  ```json
  {
    "templates": {
      "blocks": {
        "greeting": {
          "partial": {
            "parameters": {
              "type": "object",
              "properties": { "name": { "type": "string" } },
              "required": ["name"]
            },
            "template": { "@block/text": { "text": { "@expr/get_context": "name" } } }
          }
        }
      }
    }
  }
  ```

  A partial template can declare `configure` as a form or wizard to describe how a host collects its parameters. A form shows all fields together; a wizard groups fields into steps. If `configure` is omitted, `@expr/from_templates` derives fields for supported parameter properties. String enums become `select` fields; secret, date, date-time, and duration formats become their matching field kinds. Other strings become `text` and keep the property's `pattern`. Numbers become `number`, booleans become `confirm`, and string arrays with `items.enum` become `multiselect`. Derived fields use the key `params.<name>` and the parameter name as the title. They retain the property's description and supported default. Required parameters without defaults produce required fields. Number fields retain minimum and maximum bounds; `multipleOf: 1` sets `integer`. Properties with unsupported shapes have no derived field.

  ```json
  {
    "partial": {
      "parameters": {
        "type": "object",
        "properties": {
          "warning_hours": { "type": "number", "default": 24 },
          "critical_hours": { "type": "number", "default": 6 }
        }
      },
      "configure": {
        "form": {
          "fields": [
            {
              "key": "params.warning_hours",
              "title": "Warn below (hours)",
              "number": { "minimum": 0 }
            },
            {
              "key": "params.critical_hours",
              "title": "Critical below (hours)",
              "number": { "minimum": 0 }
            }
          ],
          "preview": {
            "@block/text": {
              "@expr/handlebars": "Warns {{params.warning_hours}} hours before the part limit."
            }
          }
        }
      },
      "template": { "execute": { "…": "…" } }
    }
  }
  ```

  Use `{ "form": { "fields", "preview" } }` for one form or `{ "wizard": { "steps", "preview" } }` for a wizard. Each step has `title`, `description`, `fields`, and `preview`. Every field has a `key` and exactly one kind: `text` (`placeholder`, `default`, `pattern`), `number` (`default`, `minimum`, `maximum`, `integer`), `date` (`default`), `duration` (`default`), `select` or `multiselect` (`options`, `default`), `confirm` (`default`), or `secret`. Fields can also set `title`, `description`, `required`, `group`, and `preview`. A `group` names a heading that shows above each run of consecutive fields with the same group. A template configured with `form` shows one step titled **Configure**, described as "Set the template's parameters." Options and defaults accept expressions. A `params.<name>` key fills the matching template parameter. Any other key names a form-local value, which the host does not pass to the template; expressions can use the value to control other fields' options or previews. A preview is a block displayed beside its form, step, or field by hosts that render blocks. In authored configuration, every `params.<name>` key must name a parameter, keys must be unique, and every required parameter without a default must have a field. `noemata validate` reports violations at the template's `configure`; `@expr/from_templates` returns them in the template's `Error` column.

### Using a template

Reference a template by name with `@block/use` (or `@expr/use`). A bare string is the shorthand for a no-parameter reference; the full form passes `params`:

```json
{ "@block/use": "#/block/ok_badge" }
```

```json
{ "@block/use": { "ref": "#/block/greeting", "params": { "name": "checkout" } } }
```

Parameter expressions evaluate in the caller's scope before their results enter the template context. Partials apply defaults for omitted properties and validate the resolved parameter values. Later emissions update the template reactively. Reference templates also bind supplied parameters.

Three rules govern template instances:

- **A shared template declares no [`id`](blocks/visualization.md#panels).** An `id` is view-unique, so a template carrying a literal one would declare the same name at every call site, and the duplicate is reported as a node error. Name the subtree at the instantiation site instead — `@block/use` takes its own `id`, which aliases the use site rather than anything inside the template:

  ```json
  {
    "@block/use": {
      "ref": "#/block/breakdown_chart",
      "params": { "measure": "MemUsedBytes" },
      "id": "memory_chart"
    }
  }
  ```

  `id` is only available on the object form. It names the use site rather than anything the template renders, so the instance's state and errors are reported against that name rather than an opaque positional path — the same alias a visualization's [`id`](blocks/visualization.md) registers.

- **Declare the resolved parameter type.** A string-producing expression satisfies a string parameter. Defaults are literal values. A resolved object resembling an expression remains data; use `@expr/resolve` explicitly to evaluate expressions nested inside a parameter object. Writable state bindings retain their connection to the caller.

- **`params` supply runtime context values.** `@expr/get_context` resolves a parameter before the consuming block interprets it, so a parameter cannot generate authored syntax such as a column identifier. For `@block/stat` with `from`, keep `value` as a literal column name in the template. To vary the reading, pass a resolved scalar and omit `from`, or normalize each source to the same fixed column name.

### Where templates live

The `ref` string says where to look:

- **Private helpers** — `#/block/name` resolves against the file containing the reference. Page files accept `templates.blocks` and `templates.expressions`. Workflows files accept `templates.blocks`, `templates.expressions`, and `templates.workflows`; their guides can use their private block and expression helpers. Resources files accept `templates.resources`, and connectors files accept `templates.connectors`. These templates cannot be referenced from another file, even with a fully qualified path. Frame files do not declare templates. Inspect copies inline private helpers and preserve shared library references. Check copy warnings for helpers that cannot be inlined.
- **Shared libraries** — only `*.templates.json` files export templates. Use `@frames/path/to/file.templates.json#/block/name` or a relative path such as `./cards.templates.json#/block/name`. A template body resolves its own helpers in its declaring file; parameter expressions resolve in the caller's file. `@expr/from_templates` lists only shared libraries.
- **Markdown** — cells in literal Markdown text use the containing file's private helpers. A separate Markdown file can reference shared libraries but cannot access the page's private helpers.
- **Loading** — a page loads the template files that its refs name before it renders. A ref inside dynamically generated data can name a file that the page did not load; reference it with `@block/use_lazy` or `@expr/use_lazy`, which load the file when the node renders. See [`@block/use_lazy`](blocks/composition-and-reuse.md#blockuse_lazy).
- **Packs** — integrations ship template bundles this way. The OpenTelemetry pack, for example, provides shared badge templates that any OTel page can drop into a table column:

  ```json
  { "@block/use": "@frames/@opentelemetry/badges.templates.json#/block/severity_badge" }
  ```

### Templates vs. embedding a frame

Templates and `@block/frame` both reuse authored content, but at different scales:

- Reach for a **template** (`@block/use` / `@expr/use`) to reuse a **UI component** — a badge, a label, a chart — without re-declaring it.
- Reach for **`@block/frame`** to borrow another **frame's** [view](../frames/views.md) and data model rather than just a snippet of page. Its child renders against that frame; supply it either as `block` or inline as a `@block/…` key.

### Seeding context: time ranges and borrowed views

`@block/context` creates a scope for everything beneath it. Besides the `extend` map (named bindings descendants read via `@expr/get_context`), it takes two shortcuts:

- **`timerange`** — seed the time window for the subtree, a `from` bound and an optional `to` (defaulting to `now`). Descendant queries pick it up automatically:

  ```json
  {
    "@block/context": {
      "timerange": { "from": "now-7d" },
      "block": { "@block/use": "#/block/error_chart" }
    }
  }
  ```

- **`frame`** — borrow another frame's [view](../frames/views.md) for the subtree (its view, params, and filter scope), the same binding `@block/frame` injects, without rendering anything of that frame's own route. A bare string is shorthand for `{ "route": … }`; use the object form to pass `params`, or `{ "frame_id": … }` for a frame id:

  ```json no-validate
  { "@block/context": { "frame": "services", "@block/table": { … } } }
  ```

  ```json no-validate
  { "@block/context": { "frame": { "route": "services/{ServiceName}", "params": { "ServiceName": "checkout" } }, "@block/table": { … } } }
  ```

A bound (`from` / `to`) is either a relative offset object (`{ "value": -15, "unit": "minutes" }`), **date math** (`now`, `now-2d`, `now-1d/d` — offsets plus an optional `/unit` rounding), or an ISO-8601 timestamp (`2026-05-30T00:00:00Z`). The same bound syntax applies wherever a time window is authored (e.g. a frame's `settings.default_timerange`).

## Next

- [Ownership, overlays & version control](../workspace/ownership-and-git.md#customizing-without-forking) — customizing installed frames, pages, and templates with `.overrides.json` and `.local/` files.
- [Blocks](blocks/index.md) and [expressions](expressions/index.md) — what a page is built from, and what templates wrap.
- [Views](../frames/views.md) — the data half of a frame.
- [Block reference](../reference/block-reference.md) — the `@block/use` / `@expr/use` schema.
