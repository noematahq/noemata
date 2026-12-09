---
title: 'Manage workflow credentials'
description: 'Import, rotate, inspect, and delete credentials without putting values in workspace files.'
---

Use `noemata secret` to store credential values separately from the declarations
that workflows reference. The CLI connects to storage directly; the Noemata
server does not need to be running. Start with an initialized project. If its
generated server configuration is missing or stale, run `noemata init`, which
keeps the project's settings and rewrites the generated configuration.

## Choose the scope

Use an explicit workspace path, relative to the project root:

- Personal: `@frames/.local/slack.secret.json`.
- Shared: `@frames/slack.secret.json`.

Local workflows can reference both scopes. Shared workflows cannot reference
local secret declarations, even under `fs.local`.

With `fs.local`, both scopes use local SQLite storage and one generated project
key. Back up `.data/credentials/<deployment>.key` together with
`.data/coordination/<deployment>`. The key is created with mode 0600 and is not
served or published.

With personal `fs.remote`, local paths use that same project-local store. Shared
paths require the remote deployment's initialized coordinator, database access,
and `NOEMATA_ENCRYPTION_CREDENTIAL_KEY`. Supply the same credential key used by
the executing hosts through protected runtime configuration. Holders of that key
and database access can decrypt shared values. Publishing a declaration does not
copy a local credential into remote storage.

## Import a credential

Use a masked prompt in a terminal:

```sh
noemata secret set @frames/.local/slack.secret.json
```

For automation, read a protected file or explicitly select stdin:

```sh
noemata secret set @frames/slack.secret.json --file /secure/slack-token --trim
cat /secure/slack-token | noemata secret set @frames/slack.secret.json --stdin --trim
```

Input is preserved exactly unless `--trim` is supplied. Use `--trim` for a token
file containing a trailing newline. Never pass credential values as command-line
arguments. The CLI bounds streamed input to 64 KiB; the encrypted envelope must
also fit the store's 64 KiB record limit.

`set` stores the encrypted value under an immutable revision and writes a
declaration containing its revision, not its value:

```json
{
  "source": { "managed": { "revision": "r-generated-identifier" } }
}
```

An existing declaration keeps its description and schema reference. `set` replaces
an environment source with a managed source. When the declaration selects a
revision that the store has no record of, such as in a new checkout of a published
declaration, `set` stores the value at that revision and leaves the declaration
unchanged. Otherwise it generates a new revision. Revisions cannot be chosen.

Reference the declaration in an HTTP action:

```json
{
  "@expr/http": {
    "from": { "@expr/from_rows": [{}] },
    "url": "https://api.example.com/notify",
    "authentication": {
      "bearer": { "@expr/secret": "@frames/slack.secret.json" }
    }
  }
}
```

Configure the executing host's HTTP destination grant separately. See
[HTTP actions](index.md). The `secret` commands do not send requests to providers
or validate provider tokens.

## Inspect and rotate

```sh
noemata secret list
noemata secret status @frames/slack.secret.json
noemata secret set @frames/slack.secret.json --file /secure/replacement-token --trim
noemata publish
```

`list` reads secret declarations in the current checkout and reports each
declaration's scope and selected credential status. Reading a status needs
database access but not `NOEMATA_ENCRYPTION_CREDENTIAL_KEY`. `status` reports
the status of one declaration. With `--revision <revision>`, it checks that
revision even when the declaration is missing or invalid.
Neither command prints or decrypts credential values. Environment-backed entries
are identified without checking whether the variable is set on the workflow host.

Rotation stages a new revision at the same path. Publication selects that revision
for subsequent shared executions. Local declarations are excluded from publication.
Old credential revisions remain available until explicitly deleted; workflows
already running retain their pinned revision. Provider token rotation or revocation
is a separate operation.

If storage succeeds but writing the declaration fails, the CLI prints the path and
stored revision. Set `source.managed.revision` to that revision manually, or delete
it with `noemata secret delete <path> --revision <revision>`.

## Delete a revision

Inspect the old revision before deleting it:

```sh
noemata secret status @frames/slack.secret.json --revision <revision>
noemata secret delete @frames/slack.secret.json --revision <revision>
```

Deletion asks for confirmation in a terminal. For automation, add `--yes`.
Without `--revision`, deletion targets the draft declaration's selected revision.
The command reports known workflow references from the checkout; published and
in-flight executions may differ.

Deletion immediately tombstones the stored revision, leaves the declaration
unchanged, and prevents subsequent resolution. It does not revoke the token at
the provider or cancel requests that already obtained it. A deleted revision
cannot be recreated. Deleting a connector file does not delete its credentials.

Use `--project /path/to/project` with every command to target another project.
Connector authentication wizards are a separate follow-up.
