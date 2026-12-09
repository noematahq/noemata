# @block/checkbox

A checkbox or switch bound to a boolean value. The optional `change` triggerable runs when the user toggles the control.

## Block Input

```ts
type BlockCheckboxInput = {
  title: ExpressibleString;
  checked?: Expressible<boolean>;
  change?: Triggerable;
  display?: Expressible<'checkbox' | 'switch'>;
  variant?: Expressible<'primary' | 'secondary'>;
};
```

- **`title`** — label text. Accepts a string or expression.
- **`checked`** — a bindable boolean value (literal or expression). The control reads and writes it when it resolves to a writable `Subject`. When omitted, the control uses local in-memory state (`@expr/state`). To bind shared state declared in a `@block/context`, use `@expr/context_state`.
- **`change`** — runs when the user toggles the control, with the new value bound as `checked`. A `@block/drawer` opens with that value in context. An expression runs once, and the control is disabled until it settles. When `checked` is read-only, the control remains interactive so the expression can update the value. Writable `checked` bindings are also updated on toggle.
- **`display`** — `checkbox` (the default) shows a box with a check mark. `switch` shows a track with a sliding thumb for a two-state setting.
- **`variant`** — `secondary` (the default) or `primary`, matching `@block/button`'s emphasis. `primary` uses the brand color for the checked control.

## Element Output

```ts
type ElementCheckboxInput = {
  title?: string;
  checked: boolean;
  display: 'checkbox' | 'switch';
  variant: 'primary' | 'secondary';
  setChecked?: StateSetter<boolean>;
  busy: boolean;
  ariaHasPopup?: TriggerableAriaHasPopup;
  ariaExpanded: boolean;
  children: Node[];
};
```

`setChecked` is absent when `checked` is read-only and `change` is omitted, so the control is disabled. The control is also disabled while a `change` expression runs (`busy: true`). `children` contains the open drawer with `checked` bound in context, or the running action. The list is empty when no triggerable is active.

## Example

```json
{
  "@block/checkbox": {
    "title": "Enable notifications",
    "display": "switch",
    "checked": { "@expr/context_state": "notifications_enabled" }
  }
}
```

A switch that shows a catalog value and runs a command on toggle:

```json
{
  "@block/checkbox": {
    "title": "",
    "display": "switch",
    "checked": { "@expr/get": "Enabled" },
    "change": {
      "@expr/case": {
        "lookup": {
          "from": { "@expr/get": "checked" },
          "cases": {
            "true": { "@expr/command": { "workflow/enable": { "ref": { "@expr/get": "Ref" } } } },
            "false": { "@expr/command": { "workflow/disable": { "ref": { "@expr/get": "Ref" } } } }
          }
        }
      }
    }
  }
}
```
