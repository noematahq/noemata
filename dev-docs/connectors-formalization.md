# Connectors as a file kind

Status: implemented. [connectors-and-secrets.md](connectors-and-secrets.md)
holds the credential model and the HTTP effect; this document records the file
kind and how it threads through the frame store, workflows, and the CLI.

## Goal

A connector is a named, configured action that workflows deliver to: a Slack
channel bot, a GitHub repository, a webhook. Connectors have their own file
kind, `*.connectors.json`, with the same structure as `*.resources.json` and
`*.workflows.json`:

- entries keyed by name, each `enabled`, either authored inline or a `use` of a
  template;
- templates of their own kind under `templates.connectors`, with the
  `reference` and `partial` forms every template kind has;
- an `.overrides` overlay and locality through `*.local/` directories;
- a listing in the frame store, pinning on the workflows that call them, and a
  CLI command.

Workflows call a connector by `<path>#<name>` in `then`, or from a step with
`@expr/connect`.

## Authored model

### Connectors file

`@frames/**/*.connectors.json`, validated by the `connectors.json` schema
document written to `.data/schemas/connectors.json` beside the others. The
suffix is the only accepted name; a bare `@frames/connectors.json` is not a
connectors file.

```json
{
  "$schema": "../.data/schemas/connectors.json",
  "connectors": {
    "ops_slack": {
      "enabled": true,
      "use": {
        "ref": "@frames/@noemata/providers.templates.json#slack_post_message",
        "params": {
          "credential": { "@expr/secret": "./slack.secret.json" }
        }
      }
    },
    "pager": {
      "enabled": true,
      "description": "Opens an incident in the on-call tool.",
      "input": {
        "type": "object",
        "properties": { "summary": { "type": "string" } },
        "required": ["summary"],
        "additionalProperties": false
      },
      "execute": {
        "@expr/http": {
          "from": { "@expr/from_rows": [{}] },
          "method": "POST",
          "url": "https://pager.example.com/incidents",
          "authentication": { "bearer": { "@expr/secret": "./pager.secret.json" } },
          "body": { "json": { "@expr/get": "summary" } }
        }
      }
    }
  },
  "templates": {
    "connectors": {}
  }
}
```

Types live in `packages/frames-schema/src/connectors/connectors_file_definition.ts`:

```ts
/** What a connector does when a workflow invokes it. */
interface ConnectorDefinition {
  description?: string;
  /** JSON Schema object for the values a call supplies through `params`. */
  input?: JSONSchemaObjectType;
  /** Effect-capable expression; configuration and input are bound in its context. */
  execute: TemplateExpression | InvocationStep;
}

type ConnectorUseInput = string | { ref: string; params?: Record<string, unknown> };

type ConnectorEntryDefinition = { enabled: boolean } & (
  ConnectorDefinition | { use: ConnectorUseInput }
);

interface ConnectorsFileDefinition {
  $schema?: string;
  connectors: Record<string, ConnectorEntryDefinition>;
  templates?: ConnectorTemplatesDefinition;
}
```

The override schema sets `enabled`, merges inline fields onto an inline entry,
or replaces the entry's definition with a `use`. A patch that only sets
`enabled` keeps the entry's definition. `templates` in an overlay merge by name
as they do for every other kind.

### Connector templates

`templates.connectors` is a template kind beside `blocks`, `expressions`,
`workflows`, and `resources`. A template is
`TemplateDefinition<ConnectorDefinition>`. A `partial` declares `parameters`
(configuration such as `credential`, `owner`, `repo`) and a `template` whose
`execute` reads them with `@expr/get`. The template's `input` schema describes
what each call supplies.

Declare private connector templates in `*.connectors.json` and shared ones in
`*.templates.json`. The `@noemata` pack ships its shared templates in
`@frames/@noemata/providers.templates.json`.

Refs normalize to `<path>#/connector/<name>`; `normalizeTemplateRef` has the
`connector` kind and `TEMPLATE_KIND_SEGMENTS` has `/connector/`. The shorthand
`<path>#<name>` is accepted wherever a connector template ref is expected.

### Two parameter spaces

A connector body reads two kinds of values: configuration parameters bound by
`use.params` in the connectors file, and invocation input bound by the workflow
call. Both are bound into the body's context as one `@expr/context` extension,
so the body reads both with `@expr/get`. The connectors file resolver rejects a
template whose parameter names collide with its `input` property names.

A parameter declared as `{ "type": "string", "format": "secret" }` holds a
credential. JSON Schema
treats an unknown format as an annotation, so editors and the runtime validator
accept the schema unchanged. `checkSecretParameterBindings` requires the
connectors file to bind the parameter to a literal `@expr/secret`
reference, `resolveTemplateParameters` requires a `SecretHandle` at invocation
and leaves the parameter out of the JSON Schema validation, and a connector's
`input` may not declare a secret. The shipped Slack and GitHub templates
declare `credential` this way.

Configuration parameter values are expressions authored in the connectors file.
`@expr/secret` paths in them resolve against that file at materialization,
so a shared connector in `@frames/team.connectors.json` reading
`./slack.secret.json` resolves `@frames/slack.secret.json`. The resolver checks
parameter names at load (unknown names, required names without a default) and
leaves values as authored; `@expr/connect` evaluates them in the calling
context and validates the values against `parameters` and `input` at run time,
as `@expr/use` validates template parameters. A connector without `input`
accepts no `params`.

## Workflow references

`then` keeps its shape, one connection or a named map. A reference whose file
part is a connectors file calls that connector; any other reference invokes an
expression template, so authored `then` references into templates files keep
working:

```json
{
  "then": {
    "notify_ops": {
      "ref": "@frames/team.connectors.json#ops_slack",
      "params": { "message": { "channel": "C0123456789", "text": "The workflow completed." } }
    }
  }
}
```

`lowerConnection` in `workflow_then.ts` picks `@expr/connect` or `@expr/use`
by `isConnectorRef`, and workflow materialization lowers `then` shorthand the
same way. Overlay merge rules for `then` are unchanged.

### `@expr/connect`

The connector call is an effect expression registered in trigger hosts only,
like `@expr/http`. Its input mirrors `@expr/use`: a ref string, `{ ref, params }`,
or either with an explicit source as `[from, call]` or `{ from, ref, params }`.
In a pipeline step the preceding value is the source. With a source the
connector's `execute` must be an operator and runs over it; without one it
runs as an expression. The compiler reads the pinned connector from the trigger
context, compiles configuration and input in the caller's context, validates
the values, binds them with `@expr/context`, and compiles the body.

### Pinning

The frame store resolves every connector a workflow calls while it loads the
workflow and pins the resolved definitions in
`WorkflowDefinition.connector_sources`, keyed by normalized ref, beside
`template_sources` and `secret_sources`. A pinned connector holds the
connectors file path, `enabled`, `description`, `input`, `execute`, the
template's `parameters` schema, and the authored `params`. A run reads the pin,
not the live file, so a published revision executes the connectors it was
published with.

Pinning walks in waves: the refs the execution reaches through its steps and
the helper templates they use, then the refs each pinned connector's body and
configuration reach, until none are new. A connector the execution reaches
must resolve and be enabled or the workflow fails to load, like a secret the
execution reads. A connector only a `then` branch reaches is reported as a
`WorkflowConnectorReferenceError` in validation; the workflow still loads and
the branch fails at dispatch, like a branch-only secret. The templates a
connector body uses are added to the workflow's template sources so the run's
registry holds them. `executionConnectors` repeats the execution-side walk over
the pinned set for the workflow hash and the execution-scope secret scan, and
`connectorTemplateDependencies` adds the helper templates those connectors
reach to the hash.

`workflowSecretPaths` traverses pinned connector bodies and configuration, so
the secrets a connector reads are pinned in `secret_sources` and checked by
validation. `computeWorkflowHash` includes the connectors the execution steps
call; branch connectors are excluded, as branches are, so changing a `then`
connector does not reset detector state.

### Disabled connectors

A disabled connector is validated and never invoked. The store rejects a call
to it while pinning, and the compiler rejects one at run time, both with
`DISABLED_CONNECTOR_REASON`, the one place to change if the rule changes.

## Locality and publication

A connectors file is local when a `*.local/` directory contains it. Locality
belongs to files, not to templates or connectors: a shared file may be used
from local and shared workflows alike, and a local file only from local ones.
One check, `localReferenceIssues`, reports a `local_dependency` issue for
every literal reference from a shared document to a local file, whatever
expression carries it: `@expr/secret`, `@expr/use` and `@block/use`,
`@expr/connect`, the table file expressions, the `file` of `@block/md`, and
embedded or linked routes.
It runs on every document kind, connectors files included, so:

- a shared workflow calling a local connector, and a shared connectors file or
  template reading a local secret, fail validation at the referencing file;
- a shared workflow still fails to load a local connector or secret, because
  the shared store holds no local files;
- a local workflow may call both scopes, and may use a shared connector or
  template;
- local files are excluded from publication and from Git.

## Frame store seam

| Piece                | Resources                                                              | Connectors                                                                                                                                                                                                                               |
| -------------------- | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Schema documents     | `resourcesDocument`, `resourcesOverridesDocument`, `SCHEMA_DOCUMENTS`  | `connectorsDocument`, `connectorsOverridesDocument`; two entries in `SCHEMA_DOCUMENTS`                                                                                                                                                   |
| File schema          | `db/resources/resources_file_definition.ts`                            | `connectors/connectors_file_definition.ts`, with the override schema                                                                                                                                                                     |
| Template kind        | `templates.resources`, `templateDefinitionResourceSchema`              | `templates.connectors`, `templateDefinitionConnectorSchema`, `ConnectorTemplatesDefinition`                                                                                                                                              |
| Document             | `resourcesDocumentKind`, read as a `MergedDocument`                    | `connectorsDocumentKind`, with duplicate-name tracking through `entriesKey`                                                                                                                                                              |
| Definition nodes     | `ResourceDefinitionNode`, `ParameterizedResourceDefinitionNode`        | `ConnectorDefinitionNode` per entry and per `reference` template, `ParameterizedConnectorDefinitionNode` per `partial` template, built when the declaring document parses                                                                |
| Overlay              | `resourcesOverlay`, `mergeResourcesFileDefinition`                     | `connectorsOverlay`, `mergeConnectorsFileDefinition`                                                                                                                                                                                     |
| Validation           | `validateResourcesFile`, `validateResourcesOverride`                   | `validateConnectorsFile`, `validateConnectorsOverride`                                                                                                                                                                                   |
| Paths                | `RESOURCES_FILE_PATTERNS`, `isResourcesFilePath`, `OVERLAY_BASES`      | `CONNECTORS_FILE_PATTERNS`, `isConnectorsFilePath`; `.connectors.json` in `OVERLAY_BASES`                                                                                                                                                |
| Store caches         | `resourcesDocuments`, `resourcesFiles`                                 | `connectorsDocuments`, `connectorsFiles`                                                                                                                                                                                                 |
| Loading              | `loadResourcesDocument`, `loadResourcesFile`, `resolveResourceEntries` | `loadConnectorsDocument`, `loadConnectorsFile`, `resolveConnectorEntries`                                                                                                                                                                |
| Template sources     | `loadTemplateSourceWithRefs` branch for `.resources.json`              | branch for `.connectors.json`                                                                                                                                                                                                            |
| Listing              | `listResources()`                                                      | `listConnectors()` and `resolveConnector(ref)`; `resolveWorkflow` calls the latter                                                                                                                                                       |
| Affected validation  | `isFrameDependencyFile`, resources template files                      | `getConnectorsTemplateFiles` (the transitive template closure) per connectors file; `getWorkflowConnectorFiles` from pins, authored refs, and the files a failed resolution reached, when a changed path is or reaches a connectors file |
| Publication          | `planStoredRevisionResources`                                          | none beyond the pinned workflow definitions; `planWorkflows` reports the changes                                                                                                                                                         |
| Scheduler and runner | —                                                                      | `runWorkflowPipeline` seeds the trigger context with `connector_sources`                                                                                                                                                                 |

Connectors files have no host frame requirement. They do not reference a view,
so a file anywhere under `@frames/` is valid, local directories included. The
editor's schema lookup and the pack installer's `$schema` stamping follow the
`FILE_KINDS` entry without connector-specific code.

## CLI

```sh
noemata connector test <@frames/path.connectors.json#name> [--input <file.json>] [--dry-run] [--project <path>]
```

`test` injects a workflow whose steps are an empty row and an `@expr/connect`
call of the named connector with the input file as `params`, so the connector
is pinned and validated the way a scheduled run pins it. The option is
`--input` because `params` now names configuration parameters. A templates-file
ref is rejected with a message pointing at connectors files. Connector and
parameter errors are reported by message; HTTP and assertion failures keep the
existing sanitized messages.

`connector list` is deferred until workflows and resources have a listing
command to share a mechanism with; `listConnectors()` is the source for it.
`noemata {workflow,resource,connector} create` wizards are a later addition.

## Schema version

The authored schemas changed (a file kind, a template kind, `@expr/connect`,
`connector_sources`). No release serves the current `schema_version`, so
`pnpm all` rewrote its snapshot. Workflows authored before this change keep
their meaning: a `then` reference into a templates file still invokes the
template.
