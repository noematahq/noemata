# Connectors and credentials implementation plan

Status: reviewed against `main` after PR #1971. The initial file-based flow is
implemented: effect templates, local/shared managed credentials, environment
credentials, HTTP execution, workflow `then`, credential commands, Slack/GitHub
templates, connector tests, and online credential availability checks.
Provider authentication, row-oriented HTTP queries, and the follow-ups below
remain unimplemented.

User-facing instructions:
[manage credentials](../packages/docs/content/docs/workflows/manage-credentials.md),
[test connectors](../packages/docs/content/docs/workflows/test-connectors.md),
and [workflow branches](../packages/docs/content/docs/workflows/authoring.md#follow-up-branches).

## Product decisions

- A connector is a named entry of a `*.connectors.json` file: `enabled` plus an
  inline definition (`execute`, optional `input` schema and `description`) or a
  `use` of a connector template under `templates.connectors`. Templates define
  provider operations with configuration `parameters`; workflow calls supply the
  invocation `input`, including payload and destination. See
  [connectors-formalization.md](connectors-formalization.md) for the file kind.
- Multiple connectors can use the same operation template with separate credentials
  or share a credential. Template parameters are not a permission boundary.
- Expression templates and secret declarations are ordinary authored files.
  Credential values are encrypted operational records outside publication and
  ordinary workspace contents. Their public identities are normalized file paths.
- V1 trusts every holder of a deployment's credential key to decrypt shared
  credentials whose ciphertext they can obtain. Local instances may execute
  connectors directly. No instance-to-instance service is required.
- File visibility and credential availability are separate. Publishing a
  connector never implicitly shares personal credentials. Shared resolution
  never falls back to a personal value with the same name.
- Users reference existing secrets in files or import credentials with `secret set`.
  Provider authentication flows that obtain credentials are later work.
- HTTP makes one attempt per admitted invocation. Automatic request retries are
  not implemented. Any later retry policy must be bounded within the run and
  account for mutating requests. There is no durable outbox or exactly-once guarantee.

## Authored model

Secret declarations require an external source variant:

```json
{ "description": "Slack notifications", "source": { "managed": { "revision": "r2" } } }
```

`managed` selects Noemata's encrypted credential store. A credential identity is
`(deployment, local/shared scope, normalized secret path, revision)`. Revisions are
immutable credential values. Use 1–128 letters, digits, periods, underscores, or
hyphens, beginning with a letter or digit. Future source variants can specify an
external store and its version semantics. Declarations contain no credential values.

Use `templates.connectors` for provider operations. A `partial` declares
configuration `parameters` and a template body `{ description?, input?, execute }`;
`input` is the JSON Schema of what each call supplies. A connectors file binds
configuration in `use.params`; a workflow supplies input in its `then` call or
an `@expr/connect` step. The store pins the resolved connectors on the workflow
definition as `connector_sources`.

[providers.templates.json](../packages/integrations/noemata/frames/providers.templates.json)
contains Slack post-message and GitHub create-issue templates. GitHub binds
`owner` and `repo` as configuration and takes an `issue` body as input;
`@expr/handlebars` constructs the API URL from the repository parameters. A
configured connector uses an existing secret expression:

```json
{
  "connectors": {
    "ops": {
      "enabled": true,
      "use": {
        "ref": "@frames/@noemata/providers.templates.json#slack_post_message",
        "params": {
          "credential": {
            "@expr/secret": "./slack.secret.json"
          }
        }
      }
    }
  }
}
```

Callers supply a `message` input with `channel` and `text`. The connector does
not infer the message from the preceding pipeline table.

Secret expressions keep their authoring-document origin, including in template
parameters and bodies. Do not interpret ordinary string parameters as paths.
Use explicit `.local` directories for local templates and declarations, normal
publication for shared definitions, and `@frames/` for absolute workspace paths.
Credential values remain encrypted operational records outside authored files.

## Effects and templates

HTTP, assert, log, and emit share standalone effect and operator unions. Pure
expression and operator schemas reject all four. Template bodies and workflow pipelines use an
effect-capable schema. Standalone
effects require explicit `from`; operators inherit input or provide their own source.
Standalone effects also accept `[from, props]`. Log, emit, and successful assertions
preserve their input; HTTP returns a response table. Keep ordinary context-entry
validation as `oneOf`; do not admit effects there by relaxing it to `anyOf`.

Pipeline template calls use `@expr/use` with `templates.expressions`. The preceding
value is the operator source; no implicit `input` binding is added. Supplied
parameter expressions evaluate in the caller scope before defaults and validation.
Their values remain reactive and preserve opaque handles. A reference template inherits
the caller context; partial templates add their declared parameter bindings.
Reusing a template never grants network or secret access. HTTP and assertion
compilers register only in trigger hosts. HTTP requires a host-owned `http`
service. CLI execution and scheduling use the deployment transport when
`workflows.http` is configured; an absent grant denies HTTP. Preview hosts inject
a service that records redacted request metadata and throws `PreviewStop`.
The production transport enforces destination and address policy at connection
time, refuses redirects, omits ambient credentials, and honors cancellation. Bearer/basic authentication resolves opaque handles against declarations pinned
with workflow definitions. It requires the host secret grant. No global fetch fallback is permitted.

HTTP sends one request per invocation after resolving its input table and props.
The compiler retains the request promise across resubscriptions, including failures.
The default timeout is 30 seconds; request bytes, response body, and response headers
are each bounded to 1 MiB. The host transport can return raw repeated headers;
Fetch responses retain Fetch's header coalescing. A crash between provider
acceptance and checkpointing can duplicate requests. Assertion SQL reads the resolved input table without rerunning its source.

### HTTP response and SQL assertions

HTTP declares `from`, `url`, optional `method`, `headers`, `authentication`, `body`,
and `timeout_ms`. Pipeline operators may omit `from`. Body variants are `json`, `text`,
and `form`. Reject credential/header collisions, invalid headers, GET/HEAD bodies,
redirects, unapproved destinations, and literal bearer/Basic secrets in the
`authentication` field. That field requires opaque handles; loopback HTTP is an
explicit transport exception to HTTPS.

Return one Arrow row per response, with `status`, `headers`, and `body`. Keep an
array response inside the body. Use stable UTF-8 JSON storage with JSON codec
metadata for JSON bodies and headers, and nullable UTF-8 storage for text/empty
bodies. Header names are lowercase and their repeated values are retained. SQL
extracts JSON fields from the stored text. Do not infer a new nested Arrow schema
from each provider response. HTTP Content-Type selects JSON validation for
`application/json` and `+json` media types, case-insensitively and ignoring
parameters. Malformed declared JSON fails; missing/non-JSON media types remain
text. Enforce byte limits while reading. Non-2xx responses fail by default.

`@expr/assert` accepts `{ from, error: QueryValueExpressionText }` standalone and
`{ error: QueryValueExpressionText }` or SQL text as an operator. Evaluate the SQL
per row: NULL and empty strings pass; non-empty strings fail with those messages;
non-string results are invalid. Empty tables pass. Success returns the original
table. Bound error counts and message sizes. The Slack template checks that the
JSON `ok` field is exactly true, including rejecting missing, null, false, numeric,
and string values. Use a static error message to avoid echoing response data.

Run effects once per admitted invocation. Do not replay network requests through
reactive re-subscription. Tie cancellation and timeouts to the invocation. Do not
retry mutating requests by default. Resume uses existing step checkpoints; effects
accepted before a checkpoint may execute again.
Credential handles cannot be serialized or checkpointed. HTTP response tables can
contain provider data and are eligible for ordinary step-output checkpointing;
branch results are discarded. Configurable response projection, redaction, and
retention remain follow-ups. Noemata cannot prevent a provider from echoing
sensitive request data into a response.

### Agent sessions

`@expr/agent_session` requires a host-provided `agentSessions` service. The API
provides the service after startup and keeps it available while the scheduler
drains runs during shutdown. During shutdown, new prompts are queued for the
next server start. `close` leaves unclaimed prompts queued and waits for any
claimed turn to start or record a launch error. A scheduler without the API
server and `connector test` deny sessions. `noemata test` reports session
counts and prompt sizes without queueing prompts.

The compiler rejects input tables without columns or with a `session_id`
column. It evaluates `prompt` and `title` against the resolved table and
validates every row before calling the service. The service resolves after
writing each queue file and starts turns in the background. It derives version
5 UUIDs from the idempotency key, driver, model, effort, row position, title,
and prompt. A `then` branch adds its name to the key. Replaying a step with
unchanged inputs before checkpointing does not queue another prompt. Driver
settings belong in the driver's body. Permission mode, sandbox, and
`max_concurrent_turns` come from the `agents` config.

## Attach actions to managed workflows

Workflows and detectors accept one connection or a named map in `then`. A connection
is a reference (a string or `{ ref, params }`) or a direct expression/operator.
Use `@expr/pipeline` for sequential steps. Map names exclude `ref` and `@expr/…`.
Reference shorthand lowers during document materialization, before reference
analysis: a reference into a connectors file lowers to `@expr/connect`, any other
reference to `@expr/use`. Workflow-owned structural rules select declarations and
workflow-template detector bodies within the existing materialization pass.
`SourceDocument` has no workflow path-pattern rules. A workflows file with an overlay is a
`MergedDocument`, which retains authored fragment identities and source locations.
See [document analysis](document-analysis.md) for traversal and merge contracts.
Detector and checkpoint compilers share branch execution; no
`then` or `tee` expression is added. See
`packages/docs/content/docs/workflows/authoring.md#follow-up-branches` for
syntax and override rules.

- Branches receive public result tables without implicit alert-transition filtering.
  Put shared selection in `@expr/query`; only effects with existing query
  properties can own that selection today. HTTP pre-query support remains pending.
- Branches run concurrently alongside emit preparation. Emit delivery is non-blocking;
  branches remain awaited before checkpointing and discard their return values.
- Failures are isolated per branch, reported without provider response data, and
  allow detector state to advance. Cancellation propagates to the run.
- Preview services capture effects. HTTP records redacted request metadata and stops
  its dependent branch without reading credentials or sending traffic. Independent
  branches continue. Preview does not fabricate responses.
- Merge maps by name, replacing same-name connections. A single connection replaces
  the previous `then` value. A `then`-only override
  cannot create or enable a workflow. Branch changes preserve detector state.
- Ordinary expression traversal resolves template and secret references, including
  references inside overridden branches. Publication does not share credentials.

## CLI and lifecycle

Files remain the primary configuration interface. A file editor suffices to add,
update, or delete a connector. A generator wizard is optional follow-up work.

| Operation                     | Implemented experience                                         | Effect                                                                                                                                 |
| ----------------------------- | -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Configure an action           | Edit a connectors file and workflow `then`                     | Defines credentials, payload, and per-workflow destinations                                                                            |
| Import or rotate a credential | `noemata secret set <path>`                                    | Creates the declaration's selected revision if it is absent; otherwise creates a new revision and updates the checkout declaration     |
| Inspect credentials           | `noemata secret status <path>` / `list`                        | Reports checkout declarations and availability without values; does not inventory orphaned revisions                                   |
| Test an action                | `noemata connector test <ref> [--input file.json] [--dry-run]` | Invokes the checkout connector in isolated workflow context; real execution sends requests                                             |
| Validate                      | `noemata validate` / `noemata test`                            | `validate` checks declarations; `test` also checks referenced credential availability and previews workflows                           |
| Publish                       | `noemata publish`                                              | Publishes definitions and declarations; does not upload credential values or run the online workflow credential check                  |
| Delete an action              | Remove the connector entry or file, then publish               | Removes shared configuration; leaves reused credentials intact                                                                         |
| Delete a credential           | `noemata secret delete <path> [--revision <revision>]`         | Reports known checkout workflow references and conditionally tombstones the revision; leaves the declaration and provider token intact |

`connector test` reads the checkout and overrides, including unpublished changes.
It constructs an isolated workflow that calls the selected connector as a step;
it does not run an authored detector or its `then` attachments. Tests do not change
scheduler state or save response payloads. A dry run stops on a missing or
deleted credential as a real run does, then stops dependent steps at the first
HTTP request without reading credential values or testing DNS or destination
policy.

Offline validation checks referenced declaration existence, schema, and path
scope, including execution and `then` references. Online validation additionally
checks pinned managed revisions for stored/missing/deleted status, store access,
and environment capability plus permitted nonempty variable presence. It reuses
loaded workflow declarations, deduplicates references within the validation run,
and reports failures for each affected workflow. This applies to full and
`--files` validation, including disabled workflows. It does not decrypt managed
values, check provider acceptance, or guarantee another host's availability.
Connector preview remains independent of these availability checks.

`connector auth`, `connector list`, and `connector show` are proposals. A listing
command should share its mechanism with a workflow and resource listing; the frame
store's `listConnectors()` is the source. Provider identity verification and automatic
credential acquisition are not part of `secret set`.

Future authentication commands must require an explicit local/shared destination for new values.
A shared credential may be provisioned before publishing its declaration;
provisioning alone cannot activate a workflow. Verify the provider identity
without sending a message where supported. Test sends remain explicit.

Use a hidden prompt for interactive secret input and stdin or a protected file
for automation. Do not accept secret literals in command-line arguments. Output
only paths and sanitized status. Cancellation leaves no partial connector edit;
if credential storage succeeds but a file write fails, report the stored path
so the user can retry or remove it. Do not pretend these are one transaction.

Promotion from local to shared requires a publishable definition/declaration and
an explicit shared-credential choice. Explain that authorized key holders can
decrypt the shared value. Stage a new revision before updating the declaration, test the draft, then publish.
Publication selects the new revision for subsequent executions. Resolve declarations
from the execution snapshot and retain the selected revision for the run. Missing
revisions fail without falling back to a different scope or version. Rolling back a
declaration works only while its credential record exists and the provider accepts
that token. Publication does not revoke old tokens. Renaming a declaration requires
explicit credential rebinding or re-encryption under the new path.

## Provider onboarding

| Provider  | First authentication method                                           | Stored secret        | Non-sensitive configuration                                              |
| --------- | --------------------------------------------------------------------- | -------------------- | ------------------------------------------------------------------------ |
| Webhook   | Import a bearer token or Basic password; authentication may be absent | Opaque secret string | Non-secret endpoint, method, Basic username, permitted headers, defaults |
| Slack bot | Import a bot token from an installed Slack app                        | Bot token            | Workspace/bot identity, optional default channel                         |
| GitHub    | Import a fine-grained personal access token                           | Token                | Account identity, optional default repository                            |

Opaque secret handles are currently supported only for bearer tokens and Basic
passwords. Secret URL and custom secret-header resolution require an explicit
request-boundary API; placing those values in authored URL/header strings exposes
them as configuration. Slack incoming-webhook onboarding is not shipped; a future
mode must treat the whole URL as a credential and preserve its fixed destination. Slack bot actions use the Web API and validate its
application-level success response as well as HTTP status.

Use create-issue as the first GitHub operation when requesting
permissions. Issue creation, commenting, and workflow dispatch have different
requirements. Shared personal tokens act with their owner's authority; explain
that before sharing. A GitHub App service identity is later work.

Add GitHub device authorization after registering an app. It permits browser
approval on another machine and yields a user credential; it does not make
initial authorization unattended. See [GitHub device authorization](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app).

Slack bot OAuth needs a hosted callback and protected application credentials.
Slack's desktop PKCE redirects cannot request bot scopes. Do not embed an
application client secret in a distributed CLI. See
[Slack PKCE](https://docs.slack.dev/authentication/using-pkce/).
OAuth refresh coordination, installation ownership, and token expiry handling
must ship with browser authentication, not as unimplemented storage fields.

## Credential storage and encryption

The implementation reuses operational storage rather than transparent encryption
of ordinary workspace files:

| Responsibility                                                        | Implementation                                                          |
| --------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Immutable revision create/read and conditional tombstones             | `packages/secrets/src/server/atomic_credential_store.ts`                |
| Key-free record access and status reads (`CredentialRecords`)         | `packages/secrets/src/server/credential_records.ts`                     |
| Record selection for status reads (server, scheduler)                 | `packages/deployment/src/secrets/open_credential_records.ts`            |
| Status checks in the CLI                                              | `apps/noemata-cli/src/secret/read_credential_statuses.ts`               |
| AES-256-GCM envelope and purpose-separated key derivation             | `packages/secrets/src/server/credential_cipher.ts`                      |
| Store selection for `secret set` and `delete`                         | `apps/noemata-cli/src/secret/with_secret_store.ts`                      |
| Store selection for the server and scheduler                          | `packages/deployment/src/secrets/open_credential_stores.ts`             |
| Checks, sets, and deletes for both sources (`CredentialClient`)       | `packages/secrets/src/server/create_credential_client.ts`               |
| Declarations with status (`FrameStore.listSecrets`)                   | `packages/frames/src/shared/store/frame_store.ts`                       |
| Browser routes (`/internal/secrets/{status,capabilities,set,delete}`) | `packages/noemata-api/src/server/api/secrets/register_secret_routes.ts` |
| SQLite storage and local key provisioning                             | `packages/deployment/src/secrets/create_local_credential_stores.ts`     |
| Remote store using the `Coordinator` interface                        | `packages/deployment/src/secrets/create_shared_credential_store.ts`     |
| Execution-time secret capability                                      | `packages/deployment/src/secrets/create_secret_capability.ts`           |
| Online availability checks                                            | `apps/noemata-cli/src/test/credential_availability.ts`                  |

`CredentialClient` returns availability and access capabilities, but never
credential values. `capabilities` reports `write`, `status`, or `none` for each
managed scope and for environment credentials. `set` creates a managed revision
that has no record yet. `delete` tombstones the selected revision. Managed
writes open the scope's store only for the write. Under `fs.remote`, a host
without `NOEMATA_ENCRYPTION_CREDENTIAL_KEY` can check shared credentials but
reports shared access as `status`. Environment writes update the host's env
file through `SecretEnvironment.file`; writes fail when the process environment
sets the variable. `updateEnvFile` serializes writers on one host with
`.env.lock`, created exclusively, and replaces `.env` with a temporary file
written with mode `0600`. Each lock holds its owner's token and only the owner removes it. A lock older than 30 seconds is broken under `.env.lock.break`, so only one writer takes it over; a writer
that waits longer than 2 seconds reports a conflict.

`AtomicCredentialStore` encrypts before records enter its private atomic file
layer. Storage, hashing, coordination, and caching receive ciphertext envelopes.
The layer is not mounted in ordinary workspace browsing, fetch, publication,
history, exports, generic file APIs, or agent file tools. Its records are unindexed,
retained without age expiry, and bounded by the atomic area's 64 KiB limit.
Credential operations issue no DDL. Shared storage depends on the coordinator
interface; KeeperMap is the supported remote implementation.

The ordinary `FileEncryption` hook does not cover coordinator-backed atomic
areas. Transparent decryption on ordinary file reads would also expose values to
normal file consumers. A later file-encryption adapter can reuse the credential
codec primitive with a separate purpose and authenticated context.

| File-store mode                                                 | Local declaration           | Shared declaration               |
| --------------------------------------------------------------- | --------------------------- | -------------------------------- |
| `fs.local`                                                      | Project SQLite, local scope | Project SQLite, shared scope     |
| Personal `fs.remote`                                            | Project SQLite, local scope | Remote coordinator, shared scope |
| Shared `fs.remote` scheduler selecting only non-local workflows | No local store provisioned  | Remote coordinator, shared scope |

Local workflows may reference local or shared declarations. Shared workflows
cannot reference local declarations in either file-store mode. Resolution never
falls back between scopes. Under `fs.local`, both scopes use the same project key
but remain separate logical namespaces. Under `fs.remote`, shared credentials
require the deployment credential key and shared coordinator access. Reading a
credential's status needs only coordinator access, because a status comes from
the record's presence and tombstone, not its encrypted value.

Local records use SQLite under `.data/coordination/<deployment>`. Local key
provisioning uses atomic create-if-absent writes with mode 0600 at
`.data/credentials/<deployment>.key`. Existing records with a missing key fail
initialization; malformed keys are preserved and rejected. Back up the key and
database together. These boundaries prevent accidental exposure; trusted key
holders with ciphertext access can still decrypt records.

Environment declarations use `{ "source": { "env": { "name": "NOEMATA_SECRET_TOKEN" } } }`.
The host capability `secrets: { env: {} }` is disabled by default and intended for
personal instances. There is no separate personal/shared instance-mode check in
the resolver: enabling this capability grants environment resolution on that host.
Only permitted `NOEMATA_SECRET_*` names resolve, and values must be nonempty.
Environment credentials have no immutable revision and need no encryption key.
`openSecretEnvironment` (`packages/deployment/src/secrets/secret_environment.ts`)
merges the process's permitted variables over the project's `.env` and reads the
file again when its inode, size, or modification time changes. `loadProjectEnv`
does not copy `NOEMATA_SECRET_*` variables from `.env` into the CLI's process, so
the process values are the ones set outside the file. The server opens one secret
environment per process for the API and the scheduler; the CLI opens one per
command through `ProjectDB.secretEnvironment`.

### Key and envelope design

Use `NOEMATA_ENCRYPTION_SERVER_KEY` (`encryption.server_key`) for sessions and authentication. Use an
independent `NOEMATA_ENCRYPTION_CREDENTIAL_KEY` (`encryption.credential_key`) for shared managed credentials.
The credential key defaults to null and is explicitly provisioned.
This is one shared key per deployment for v1, retaining the agreed trust model
without granting session authority to every credential consumer. Provision it
through protected runtime configuration using the existing generation/redaction
conventions. Operators distribute the same key to authorized instances through
their existing secure channel. Never publish it or upload it alongside ciphertext.
Do not silently generate a replacement when shared records already exist.

Use an independent local key for personal records. Store keys outside served
workspace contents; an OS credential store is a later backend, not a prerequisite.
Protected `.env`/key files are feasible for v1 with restrictive permissions and
explicit backup guidance. Losing the key makes stored credentials unrecoverable.
An attacker controlling the executing OS account can obtain plaintext or keys.

The versioned codec uses Node's standard authenticated encryption
primitives: AES-256-GCM, fresh random nonces, and purpose-separated key derivation.
Authenticate the envelope version, key identifier, deployment identity, normalized
secret path, local/shared scope, and credential revision as additional data. Authenticate these values
against the expected lookup context; never trust a path supplied by the envelope.
Reject tampering, unknown formats, wrong keys, and truncated records without
returning partial plaintext. Bound the whole encoded envelope below the atomic
area limit. Use a fixed format rather than algorithm negotiation.

The codec supports an active write key and retained read keys. Production factories
currently configure one key; host keyring configuration and bulk re-encryption
are not implemented. Future key rotation must rewrite records with compare-and-swap
and retain both keys until every live record is verified. Account for retained
backups before retiring an old key. Never overwrite the only working key in place.

Store pre-encrypted envelopes in an unindexed, forever-retained atomic area. Use
`ifAbsent` to create immutable credential revisions. CAS operates on the ciphertext
envelope hash; use `ifMatch` for re-encryption and tombstones. The encryption key
identifier is independent of the credential revision. Concurrent changes report a
conflict. Deletion replaces the
current envelope with a tombstone containing no credential material. A deleted revision cannot be recreated; provision a new revision. Application deletion cannot promise
physical erasure from database logs, Keeper snapshots, backups, or copied values.
Revoke at the provider when invalidation is required. Encryption does not prevent
a DB writer from replaying an older valid record; rollback resistance is outside
v1's trusted-operator boundary.

Provider-token rotation and encryption-key rotation are separate operations.
OAuth refresh additionally needs exclusive refresh ownership across the provider
call and commit, plus recovery when a process dies after consuming a refresh
token. CAS on the final write alone does not solve that problem. Defer refresh
support until this lifecycle is implemented.

## Execution and security boundaries

- Resolve declarations and credentials under the authenticated execution's
  deployment, principal, and local/published scope. Reserve a path authorization
  check before lookup. RLS and selective grants are later work; do not claim
  that user-derived keys isolate users who possess the same master key.
- Local execution decrypts on the executing machine and calls the provider.
  Authentication consumes opaque handles only at the request boundary. Never
  intentionally copy credential values into model prompts, SQL, logs, or telemetry.
  Provider responses need separate treatment because providers can echo values.
- The production transport allows exact configured hostnames over public HTTPS
  on the default port, checks DNS answers used by the socket, verifies TLS, and
  rejects redirects. `allow_localhost` separately grants HTTP/HTTPS on loopback
  ports. Request/response size limits and invocation timeouts are implemented;
  per-row concurrency and retry policies remain follow-ups. Provider
  templates fix API origins where possible; runtime destination policy also applies
  to computed URLs and prevents credential exfiltration to unapproved origins.
- Tie reads, sends, and retry waits to the run/request lifecycle. Prepare bounded
  actions, await branch completion, and checkpoint successful detector state. Report delivery
  failure separately from evaluation success. A detector result must settle before
  its follow-ups start. A later pipeline failure cannot undo earlier HTTP effects.
- A restart can lose pending deliveries. A timeout can follow provider acceptance
  and another attempt can duplicate an action. Provider-specific idempotency keys
  are a follow-up; do not promise exactly-once delivery.
- HTTP preview captures rendered request metadata without reading credentials or
  sending requests. Online validation performs the separate availability checks
  described above. A resumed run can re-execute a request accepted before its
  output was checkpointed; invocation-local sharing does not prevent crash replay.
- Removing Noemata access does not revoke copied provider credentials. Connector
  defaults and local runtime checks cannot constrain a modified key-holding client.

## Shipped scope

The original implementation sequence is complete through manual provider onboarding:

- Effect schemas and HTTP/assert compilers, caller-scope reactive template
  parameters, unified expression/operator templates, and opaque secret handles.
- Environment, local managed, and shared managed credential resolution; separate
  server and credential keys; immutable revisions and conditional deletion.
- Injected effect services and preview stops, production HTTP destination policy,
  workflow/detector `then` branches, managed overrides, and independent failure reporting.
- Credential set/status/list/delete, checkout connector tests, Slack message and
  GitHub issue templates, runnable how-tos, declaration/reference validation, and
  online credential availability checks.

The manual flow needs no further storage or dispatch prerequisite. Remaining
work is grouped below; provider authentication is separate from manual import.

## Effect execution and failure policy

- `runEffect` awaits preparation and discards its result. Callers choose whether
  failures propagate or are reported while execution continues. Cancellation,
  expression suspension, and preview stops remain runtime control flow.
- Detector emission preparation reports failures independently and permits state
  advancement. Explicit authored effects retain their error behavior. Collector
  delivery remains detached and best-effort regardless of preparation policy.
- Preparation currently remains within the run lifetime. Nonblocking preparation
  requires independent ownership of expression context, cancellation, deadlines,
  and bounded admission. Address this with capacity planning for run initialization,
  database queries, HTTP requests, and delivery; do not retain unbounded engines
  after run completion. The same execution policies can later apply to connectors.

## Remaining implementation follow-ups

The remaining groups are proposals, not release prerequisites. Row-oriented HTTP
is deferred pending the in-memory JSON function design.

### 1. Row-oriented HTTP and in-memory SQL

- Add an HTTP pre-query with `select`, `where`, `limit`, `group_by`, and `order_by`,
  following other effects' query conventions. Evaluate request properties against
  each selected row and send one request per row; current HTTP sends once per
  invocation and does not implement these query fields.
- Support SQL in body construction and define the in-memory JSON function set.
  Common payload construction must not require `@expr/resolve`. Specify input/output
  row correlation, empty inputs, ordering, bounded concurrency, partial failures,
  preview reporting, and checkpoints before enabling fan-out.

### 2. Stream composition and effect lifetimes

- Implement `@expr/tee` to fork an input stream into multiple consumers, await
  their results, discard their output values, and pass the input downstream.
  Implement `@expr/tap` for fire-and-forget consumers. Define failure reporting,
  cancellation, bounded admission, and ownership after the parent run completes;
  align `tap` with the nonblocking-preparation and capacity-planning work above.
- Inventory workflow-engine code that inspects and rewrites `@expr/*` bodies
  instead of compiling them. Document each site, the transformation, and the
  reason it is needed. Treat expression rewriting by consumers as an anti-pattern;
  identify framework-level constructs that can replace it, including operator
  application, scope handling, pipeline folding, and branch composition.

### 3. Test fixtures and errors

- Consolidate repeated workflow test setup, including `occurrence` helpers, run
  contexts, and effect-service fixtures. Keep scenario-specific inputs explicit;
  shared builders must construct valid production states and preserve cancellation
  lifetimes. Avoid adding nullable production fields to simplify test setup.
- Put error messages at throw sites instead of passing message lookup keys. For
  repeated failures, define a dedicated Error class containing the shared message
  and a static `is` guard. Preserve structured fields that callers use for handling;
  keep credential values and provider response data out of messages and causes.
  Update HTTP, authentication, and secret errors and their tests together.

### 4. Credential operations and response data

- Expose retained read-key configuration and a resumable CAS re-encryption command.
  Verify migration and backups before retiring encryption keys. Keep this separate
  from provider-token rotation through immutable secret revisions.
- Define response projection/redaction and checkpoint retention for provider data.
  Test response echoing and ensure reports do not expose payloads or credentials.
- Decide whether publication should require the online credential check. Today the
  operator runs `validate` explicitly; availability is host-specific and
  does not establish decryptability or provider acceptance.
- Consider an inventory of stored revisions and orphan cleanup. `secret list`
  starts from checkout declarations, so it cannot enumerate every retained revision.
- Any automatic HTTP retries require an explicit policy for idempotency, provider
  rate limits, bounded backoff, cancellation, and total duration. Keep the agreed
  no-outbox boundary unless delivery requirements change.

### 5. Provider authentication and onboarding

- Add a CLI acquisition flow only when it can manage provider identity, grants,
  expiry, and refresh/revocation. Keep manual token import usable for headless runs.
- GitHub device authorization needs registered app configuration and browser
  approval; a GitHub App installation identity is a separate service-identity option.
- Slack bot OAuth needs an installation callback and protected app credentials.
  Define installation ownership and refresh coordination before shipping it.
- Add secret URL/header request-boundary support before offering incoming-webhook
  credential onboarding. Existing bearer/Basic authentication does not cover it.
- Optional template generation and inspection may reduce file editing, but must
  preserve ordinary expression templates and explicit credential scope.

## Later security and execution extensions

- OS credential-store and external secret-manager backends behind the same paths.
- Per-path RLS/constraints and selective recipient keys. Historical copies remain
  usable until provider revocation regardless of future read restrictions.
- A trusted execution or token service for credentials that must not reach local
  machines, including a Noemata-owned GitHub App private key. This changes the current
  key-holder trust boundary and needs a reachable service.
- Agent invocation and explicitly granted script execution with defined input/output,
  cancellation, sandboxing, and host-authority contracts. Current templates and HTTP
  effects provide composition but do not grant shell access.
- Workload identity and delegated OAuth where providers support them. MCP access
  authentication does not replace downstream provider credential management.
