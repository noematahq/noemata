# Filesystems and deployment revisions

## Configuration and ownership

Support `fs.local` and `fs.remote`. The CLI initializes a persistent human-readable
identifier in `.data/instance.json` and passes `instance_id` to the server. The
server rejects an absent or invalid identifier. Keep `.data/instance.json` outside
Git, publication, and cache cleanup.

| Concern                   | `fs.local`                                                      | `fs.remote`                                                        |
| ------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------ |
| Published configuration   | Revisions under `.shared/deployment/` on disk                   | Shared DB revisions                                                |
| Draft                     | Disk                                                            | Disk when `fs` has a disk path, otherwise the user's DB draft      |
| Local definitions         | Draft, effective immediately                                    | Draft, effective immediately                                       |
| Shared workflow execution | Definitions and dependencies of one published revision          | Definitions and dependencies of one published revision             |
| Local workflow execution  | Draft local definitions                                         | Draft local definitions of the scheduler's principal               |
| Shared workflow state     | Disk                                                            | Deployment DB, coordinated across replicas                         |
| Small atomic files        | SQLite under `.data/coordination`                               | ClickHouse Keeper for shared workflows; SQLite for local workflows |
| Local workflow state      | Disk, instance-scoped                                           | Disk, instance-scoped; requires a disk draft                       |
| Sessions                  | Instance database; hyphens in its identifier become underscores | File-store database, shared across replicas                        |
| Publication               | Head compare-and-swap in SQLite                                 | Head compare-and-swap in an atomic area                            |

Every instance has a revision from initialization onwards. `noemata init`
initializes the deployment with the current user's credentials: it applies the
store schema and publishes generation 0. The server applies no schema and
initializes nothing; it reports a deployment that lacks either with the
command to run. Upgrades are explicit for the same reason: a revision records
the deployment format it was written at, an instance serves only revisions of
its format, and a format change is a publication. Components, layers, and
revision storage are in [`deployment-publication.md`](./deployment-publication.md).

`deployment.name` selects the ClickHouse database for a remote deployment. The
database holds the file store, coordination table, sessions table, and rollup
objects. Remote instances require Keeper. Local processes on one machine share
an SQLite directory. They must use the same published revision storage,
coordination path, and deployment name. Draft edits are not transactional
across editors.

Remote replicas must share session encryption and signing keys and compatible
cookie configuration. Telemetry remains in the configured telemetry database.

## Local definitions and dependency resolution

A directory whose name matches `*.local` marks every file below it as local.
This includes `.local/ben/` and `ben.local/`. File names do not determine
locality:
`mine.local.frame.json` and `x.frame.local.json` are shared files. Local files
belong to one user and are excluded from publication. Each local file has its
own route. It does not merge into or replace a shared file. A local path is
written to its owner's draft, on disk or in the DB, and takes effect
immediately. Local paths never enter a revision and cannot declare DB objects.
A path that matches a declared file-store area is area state even when it also
matches the local convention.
A `.overrides` file is shared unless its path also matches the local convention.

`SourceDocument.local` is derived from the document's path. An `.overrides`
overlay has the same locality as its base. A composed document has one
locality. Retain source documents for diagnostics.

Resolve shared definitions against shared files and their overrides. Local
roots may use local and shared dependencies. Shared definitions cannot depend
on local files, including through templates and views. Validation rejects view
imports and `use` references to local files. It also rejects literal references
in table files (`@expr/from_csv`, `@expr/from_json`, `@expr/from_arrow`),
embedded frames (`@block/frame`, `@block/context`), and link targets.

Rendering rejects embedded local routes and local table files under a shared
root. This check also covers routes and file paths computed by expressions.
A store without local files rejects reads from local directories.

Validate the shared context when publishing. Never upload a local dependency to
repair a shared graph.

## Scheduler selection

```json
{
  "deployment": { "name": "noemata_team" },
  "fs": { "remote": { "disk": false } },
  "workflows": { "enabled": true, "selection": "non_local" }
}
```

`workflows.enabled` controls background execution. `workflows.selection` accepts:

- `local`: the definitions in files in local directories, read from the draft of
  the scheduler's principal.
- `non_local`: shared originals with shared overrides.
- `all`: both shared and local workflows. Each shared workflow has one ref;
  local files do not create a second variant of a shared workflow.

The default is `all` for local mode, `local` for remote mode with a disk draft,
and `non_local` for other remote projects. Remote mode rejects `all` and
requires `disk: true` for `local`. Local workflows read draft files from the
project directory. Their state files stay there, and their claims and leases
use SQLite under `.data/coordination`. Setup asks local projects which workflow
types to run. For remote disk drafts, setup writes `local` unless the project
already selected `non_local`.
Restart after changing scheduler configuration. Individual workflow `enabled` and
`schedule` fields still apply.

Local workflow references include the persisted instance identifier under a
`.local` directory. Their state and execution leases cannot alias a shared workflow.
Shared remote references use deployment-scoped leases and state; eligible replicas
compete for occurrences. A scheduler executes an entire admitted occurrence on one
instance. There is no private workflow enrollment through publication.

A scheduler tick resolves workflow definitions, views, and templates from one
published revision snapshot. Every workflow started during that tick uses the
same revision.
Keep `workflow.version` as the
state-generation number, separate from the executable fingerprint.

## Authoring and publication

A working directory has one draft layer: the project directory for `fs.local`
and for `fs.remote` with `disk: true`, and the user's DB draft otherwise. The
disk draft is never copied into the DB draft. `.data/tracked.json` records the
base of each path the checkout fetched or published, and the deletions of
published files. `noemata fetch` writes revision files to disk on request. Reads combine the draft
with the published revision and require remote availability; production replicas
should omit local definitions. Publication and fetch exclude area state,
credentials, managed project configuration, and `.data`.

Preview renders use the draft. Shared scheduled workflows use the published
revision in both modes. Local scheduled workflows follow valid draft changes.

`noemata publish --dry-run` captures and statically validates a plan without writing.
Validate the proposed configuration snapshot, including shared and local dependency
contexts. Live query/render validation is opt-in with `--online` and checks the
current database. It cannot validate a projected database schema; frames requiring
future DDL need a separate rollout and validation step.
`noemata publish` activates the reviewed plan. Plans contain file changes and the
expected base revision. Reject stale plans. Publication acquires no workflow
execution lease; an admitted execution finishes on the revision it started on.
Workflow definitions are files of the revision, so publishing the deletion of a
definition file removes the workflow. The plan lists the workflows it removes.

Retain immutable revisions, their parent, UUID v7 identifier, and deployment-scoped
increasing generation. UUID v7 provides unique identifiers with an embedded creation
time; clock order does not establish publication order. Generation and parent
establish publication order through atomic activation. The activation record
identifies the currently serving revision. A browser pins a revision id and sends
it with every file request, so a request reads the head only when it asks for
`latest`.

`noemata fetch` rebases the draft and updates tracked disk configuration. Preserve
unrelated edits and machine-local paths. Overlapping edits require resolution.
Recheck disk preconditions and remote hashes before applying a materialization plan.
Background refresh follows the same rules, including on instances without disk
materialization.

Conflicts are resolved at file granularity. A future three-way text merge can use
the previous base, edited disk file, and incoming revision to preserve disjoint
edits. Git is optional; do not require it for fetching. Ambiguous merges still
require resolution, and merged configuration must pass validation before publication.

## Verification and review boundaries

Review each topic in its final state, with its tests and documentation. Fold fixes
into the PR that introduces the behavior. Exclude superseded migration code and
its later removal from the review stack.

Verify initialization and repeated initialization, Git branch switches, local
preview, remote publication, stale publishers, concurrent workers, local overlays,
remote operation with materialization disabled, and shared sessions across replicas.
Test shared-to-local rejection at direct and transitive edges and ensure both
scheduler variants retain distinct identities. Exercise conflict resolution with
and without Git.

DDL planning/execution, rollback commands, secret distribution, and compatibility
migrations remain out of scope. Revision ordering and immutable snapshots support
future rollback planning; reverting a revision will still need an explicit policy
for irreversible database changes such as TTL expiration.
