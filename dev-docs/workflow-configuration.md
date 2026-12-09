# Workflow configuration

## Vocabulary and ownership

- A workflow template declares parameters and executable logic. It has no
  trigger, enabled state, run history, or carried state.
- A workflow defines its execution inline or references a workflow template.
  Its configuration owns its title, parameters, trigger, enabled state, state
  generation. Each configured workflow has its own
  scheduling cursor, carried state, and run history.
- A detection is an operation within a workflow. User-facing authoring and
  operations use workflow terminology; record conventions that accept external
  producers describe detection identity separately from execution identity.
- Configuration travels through the workspace's draft and publication
  lifecycle. Execution follows the deployment's published revision
  (`deployment-publication.md`).

## Templates and parameters

- Extend `templates.workflows` using the existing `partial` and `reference`
  variants. A partial declares a JSON Schema object for its parameters.
- A configured workflow has exactly one of `use` and `execute`. A template
  reference resolves against its authoring file, including relative references.
- Resolve defaults and validate supplied parameters before dispatch. Keep the resolved execution and inputs stable for the admitted occurrence.
  Subsequent occurrences resolve the live definition; crashed occurrences are not resumed.
- The template's source frame supplies its view. Calling it from a different
  directory does not change the meaning of its tables and scalars.
- Parameter values enter expression context and SQL value bindings. They do
  not interpolate SQL text or implicitly substitute column identifiers.
- Changing the monitored subject, grouping, or carried-state representation
  requires a new state generation. A threshold change may preserve state.
