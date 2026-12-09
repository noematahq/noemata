# Browser commands

The authenticated app's `BrowserCommandRegistryProvider` creates one registry per API client. `useBrowserCommandRegistry()` returns that registry. Each run requires caller-owned `CommandIO`, an `AbortSignal`, and the `host` from `useBrowserCommandHost()`. The host hook requires `WorkspaceProvider`. It returns the current frame store, pinned revision, its credential client, and a `workspace(signal)` method for commands that write files.

## Running commands on the server

`createServerCommand(client, spec)` runs a command on the API server at `POST /internal/commands/<words>`. It forwards intro, outro, note, log, and progress output to `io` and structured events to `emit`. For a spec with an Arrow result, the `arrow` function requests `result_format: 'arrow'` and decodes the table from the stream's outcome. A server failure or invalid response throws `CommandFailedError`.

## List commands

- `workflow list`, `resource list`, `connector list`, and `secret list` read the workspace's frame store, which layers the user's draft over the pinned revision.
- For `secret list`, the workspace's frame store checks declarations through `POST /internal/secrets/status`, in requests of at most 1,000 declarations. The returned statuses describe the server's credential records and environment.
- The browser reads credential capabilities through `/internal/secrets/capabilities` and sets or deletes credentials through `/internal/secrets/set` and `/internal/secrets/delete`. No route returns a credential value.
- A list command whose `revision` differs from the pinned revision runs on the server, using the user's draft over that revision.

## Enable and disable commands

- `workflow enable`, `workflow disable`, and the same commands for `resource` and `connector` take a `ref` (`<path>#<name>`) and set the entry's `enabled` field. They write to `.overrides.json` when an installed pack manages the file, the entry is defined by an override, or the base file lacks the entry. Other files are edited in place. Writes go through the draft layer and change stream.
- Before writing, `host.workspace` reads `GET /internal/deployment/head` when the workspace is pinned and fails with a `409` `CommandFailedError` when the pin is not the head.
- A command whose `revision` differs from the pinned revision runs on the server.
- The result contains the file path, the field's JSON pointer, whether the command wrote a file, and whether the change applies `now` or `on_publish`.

## Create commands

- `workflow create`, `resource create`, and `connector create` add a template-based entry to the file at `path`, creating the file when absent. Options include `name`, `template`, `params`, `enabled`, and `dry_run`; `workflow create` also accepts `title` and `schedule`. Browser commands cannot prompt. If a required value is missing, the command aborts with `CommandAbortedError` and names the option to supply.
- `secret create` writes a `*.secret.json` declaration at `path`. Set `env` to declare an environment credential. Otherwise, the command generates a revision for a managed credential. Use `secret set` to store its value. The command refuses an existing path.
- `secret set` stores `value` for the declaration at `path` through `/internal/secrets/set`. For a managed credential, it uses the selected revision when no record exists; otherwise, it creates a revision and updates the declaration. For an environment credential, it stores the value in the server's secret environment. Values can be up to 64 KiB and do not appear in the outcome or run events. The CLI command `noemata secret set` reads its value from a prompt, stdin, or a file.
- Create commands refuse pack-managed files, files of another kind, and duplicate names (`409`). Writes require the file hash recorded by the store. A stale hash produces `409`.
- Create commands use the pinned revision and do not accept `revision`.
- The result contains the file path, the entry's JSON pointer and value, whether the command created the file or wrote anything, and whether the entry applies `now` or `on_publish`.

## Resource analysis

- `resource analyze` runs on the server over the user's draft at its `revision`, or at the workspace's pinned revision without one. The server compiles each level with its ClickHouse SQL driver for the deployment.
- When the arguments include either `demands` or `executions`, the server runs no input query and uses empty values for any omitted input. When neither is supplied, it reads both over `window` (default `24h`) from `plan_demands` and `noemata_queries` as the signed-in user.
- Disabled entries and declarations in `resources` are analyzed through overrides that the server injects into a store for the run. Declarations whose resources file is absent from the draft are added to that store as files.
- The debug panel's query drawer runs `resource analyze` with the demand record of the selected query's plan and one execution row built from its span (`query_analyzer.ts`).

## Publication

- `publish` validates and publishes the authenticated user's saved draft. It accepts `message`, `dry_run`, and `bump_required_version`. A draft with an unresolved conflict is refused, in a dry run too, and the command outcome is unsuccessful for the outcomes `conflicted` and `invalid`.
- `publish/preview` compares the workflows, resources, connectors, and secrets of that draft with the served revision and validates the compared files, without publishing or installing resources. It accepts `changed`, `validate`, `kinds`, `paths`, `owner`, and `subtree`, and fails when the draft has a conflict.
- `publish` returns the complete `PublishResponse` as its JSON result, including revisions, changes, conflicts, excluded local files, validation issues, and the resource and workflow plans. `publish/preview` returns a `PreviewResponse`: the served revision, the changed objects by kind, the files whose objects could not be compared, and the validation findings.
- `status` returns the `DraftStatusResponse` from `GET /internal/deployment/status`, with the draft's file changes, conflicts, local files, and required version bump. Its outcome is unsuccessful when the draft has conflicts. `DraftStatusProvider` runs the command for workspace pages.
- `createPublicationAPI(client)` exposes `publish(options, signal)`, `preview(options, signal)`, `validate(signal, onUpdate)`, and `test(signal, onUpdate)` for callers that do not need the registry. `validate` calls `POST /internal/deployment/validate` and `test` calls `POST /internal/deployment/test`; set `onUpdate` to receive their `validated` and `progress` events. A streamed call resolves with the stream's `result` event and rejects with a `ResponseError` for a `failed` event or when the stream ends without a result. `preview` calls `POST /internal/deployment/preview` and resolves with its JSON response.
- In a `PublishResponse`, `result.resources` contains resource step descriptions, grants, execution phases, and retirement targets, or `null` if planning was not reached or no installer is configured. `result.workflows.changes` lists shared workflows whose resolved definitions changed, with their path, name, title, and scheduling change (`enabled`, `disabled`, or `null`). Workflow resolution issues leave `changes` empty; a publication refused for conflicts leaves the workflow plan `null`. The plans do not report scheduler configuration, running executions, or completion.
- Save editor buffers explicitly before invoking either operation when those edits should be included. Commands do not save buffers, prompt, or add palette actions.
- Preview does not reserve a snapshot. Publication plans and validates the current saved draft again; the server's head compare-and-swap detects concurrent publication.
- Requests disable retries and the ordinary HTTP timeout. Caller cancellation stops the browser request; an accepted server publication continues under the server lifetime. After a transport failure, inspect deployment status/head before deciding whether to retry.
- Existing workspace change notifications refresh published paths. A host may use the deployment status/head APIs to reconcile an uncertain result.

```ts
const registry = useBrowserCommandRegistry();
const host = useBrowserCommandHost();
const preview = await registry.run(
  'publish/preview',
  { changed: true },
  { io, signal, host, emit: () => {} },
);
// After the caller decides to publish:
const published = await registry.run(
  'publish',
  { message: 'Update frames' },
  { io, signal, host, emit: () => {} },
);
```

Publication command specs are in `@noemata/specs/commands/publication.ts`; list command specs are in `@noemata/frames/shared/commands/list_specs.ts`. `publish` calls `POST /internal/deployment/publish`, and `publish/preview` calls `POST /internal/deployment/preview`.
