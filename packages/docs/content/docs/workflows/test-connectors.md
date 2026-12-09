---
title: 'Set up and test connectors'
description: 'Declare Slack and GitHub connectors in a connectors file, test them, and call them from workflows.'
---

A **connector** is a named action that a workflow can call, such as posting to a
Slack channel or creating a GitHub issue. Declare connectors in `*.connectors.json`
files. Each entry is enabled and either defines an inline `execute` expression or
uses a connector template with configuration bound in `params`. The `@noemata`
integration provides Slack and GitHub templates in
`@frames/@noemata/providers.templates.json`.

Start with an initialized project, a reachable configured ClickHouse backend, and
the `noemata` integration installed. Run `noemata integration reinstall` to
install the templates. Connector tests use the backend for SQL assertions. The Noemata server
does not need to be running.

## Grant HTTP access

Merge this into the project's `noemata.json`:

```json
{
  "workflows": {
    "http": {
      "allowed_hosts": ["slack.com", "api.github.com"]
    }
  }
}
```

Run `noemata init`, which keeps the project's settings and rewrites the generated
host configuration. The CLI uses that configuration, including the HTTP
destination policy. Grant only the hosts the project needs.

## Configure Slack

Create and install a Slack app with the
[`chat:write` bot scope](https://docs.slack.dev/reference/scopes/chat.write/).
Invite the bot to the destination channel. Import its bot token with the masked
prompt:

```sh
noemata secret set @frames/.local/slack.secret.json
```

Create `@frames/.local/notifications.connectors.json`:

```json
{
  "connectors": {
    "slack": {
      "enabled": true,
      "use": {
        "ref": "@frames/@noemata/providers.templates.json#slack_post_message",
        "params": {
          "credential": { "@expr/secret": "./slack.secret.json" }
        }
      }
    }
  }
}
```

The template declares `credential` as configuration and `message` as invocation
input. Create `slack-test.json` in the project directory and replace the channel ID:

```json
{
  "message": {
    "channel": "C0123456789",
    "text": "Noemata connector test"
  }
}
```

Do a dry run, then send one real message:

```sh
noemata connector test '@frames/.local/notifications.connectors.json#slack' --input slack-test.json --dry-run
noemata connector test '@frames/.local/notifications.connectors.json#slack' --input slack-test.json
```

The template calls `chat.postMessage` and uses SQL to require `ok: true` in the
JSON response. Slack can return HTTP 200 when an operation fails, so the template
checks the response field. See
[Slack's method documentation](https://docs.slack.dev/reference/methods/chat.postmessage).

## Configure GitHub

Create a fine-grained personal access token for the target repository with
**Issues: write** permission, or supply an appropriately scoped GitHub App
installation token. Import the token:

```sh
noemata secret set @frames/.local/github.secret.json
```

Add a `github` entry beside `slack` in the same file:

```json
{
  "enabled": true,
  "use": {
    "ref": "@frames/@noemata/providers.templates.json#github_create_issue",
    "params": {
      "credential": { "@expr/secret": "./github.secret.json" },
      "owner": "YOUR_OWNER",
      "repo": "YOUR_REPOSITORY"
    }
  }
}
```

Create `github-test.json`:

```json
{
  "issue": {
    "title": "Noemata connector test",
    "body": "Created by an explicit connector test."
  }
}
```

```sh
noemata connector test '@frames/.local/notifications.connectors.json#github' --input github-test.json --dry-run
noemata connector test '@frames/.local/notifications.connectors.json#github' --input github-test.json
```

Each successful execution creates an issue. The template constructs the URL from
`owner` and `repo`, sends the `issue` object, and requires a direct HTTP 2xx
response. It supports `title`, `body`, and `labels`. See
[GitHub's issue API](https://docs.github.com/en/rest/issues/issues#create-an-issue)
for token permissions and repository restrictions. Token acquisition, expiry,
and provider revocation remain separate; the CLI does not refresh tokens.

## Call a connector from a workflow

Set workflow `then` to a connector call. `params` is the invocation input,
validated against the connector's `input` schema:

```json
{
  "then": {
    "ref": "@frames/.local/notifications.connectors.json#slack",
    "params": {
      "message": {
        "channel": "C0123456789",
        "text": "The workflow completed."
      }
    }
  }
}
```

Choose channels per call. Use a named map of calls to send to multiple
channels. Use `alert.then` for alert transitions, or workflow/detector `then` for
every result. A pipeline workflow can also call a connector as a step with
`{ "@expr/connect": { "ref": "…", "params": { … } } }`; the step's input is the
connector's source. Managed workflows accept these fields through their
corresponding `*.overrides.*` files; see
[follow-up branches](authoring.md#follow-up-branches).

The workflow pins its connectors when it loads. A published revision therefore
uses the connector definitions published with it. Local workflows can call local
and shared connectors. Shared workflows cannot call local connectors, and shared
connectors cannot read local secret declarations. For shared use, create the
connectors file and credential under `@frames/` outside `.local`, update
references, and run `noemata publish`. Publication transfers declarations and
connectors; the managed credential must already exist in the executing
deployment's store. See
[credential storage and rotation](manage-credentials.md).

## Write a connector inline

An entry without a template holds the action itself. `input` declares what a
call supplies; a connector without `input` accepts no `params`:

```json
{
  "connectors": {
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
  }
}
```

A connector template under `templates.connectors` has the same body. A connectors file’s templates are private to that file; put shared providers in `*.templates.json`. A
`partial` adds `parameters`, the configuration a connectors file binds in
`use.params`; a `reference` takes none. Parameter names and `input` property
names share one `@expr/get` namespace and must differ. A `*.connectors.overrides.json`
overlay can enable an entry, replace its `use`, or change inline fields.

Declare a credential parameter as `{ "type": "string", "format": "secret" }`,
as the shipped templates declare `credential`. A connectors file must bind such a parameter to
a literal `{ "@expr/secret": "<path>.secret.json" }`; a plain value or
another expression fails validation, so a token is never written into an
authored file. `input` may not declare a secret, because a call runs in the
workflow's scope. The body reads the parameter with `@expr/get` and receives an
opaque handle that only HTTP authentication can open.

## Interpret a test

`connector test` invokes one connector from the current checkout as the step of
an isolated workflow, with the connector pinned the way a scheduled run pins it.
It does not execute an authored workflow's detector or `then` attachments.

Workflow validation checks every connector a workflow reaches, through its
steps, its branches, the templates they use, and the bodies of the connectors
they call, and the secret declarations those connectors read. A missing,
invalid, or disabled connector reached only from a `then` branch is a validation
error; the workflow still loads and the branch fails at dispatch. A connector
reached from the steps must resolve and be enabled for the workflow to load.
Offline validation checks declarations and reports missing template files referenced
by connectors. `validate` also checks
managed revisions for stored/deleted/missing status and environment secrets for
host capability and a permitted, nonempty variable. These checks include disabled
workflows and `then` branches. They use the validating host and its local/shared
store selection; they do not decrypt managed values or contact providers. A pass
does not guarantee decryptability, provider acceptance, or availability on another
host. Use explicit execution to test provider acceptance.

- Tests read the **current checkout**, including overrides. They do not select the
  published revision, run detectors, update scheduler state, or deliver emit records.
- Before any request, the test prints the availability of every credential the
  connector reads: `available`, `missing`, `deleted`, or `unavailable` when this
  host has no store for the scope or does not allow environment secrets. The
  test stops when a credential is `missing` or `deleted`, with and without
  `--dry-run`. `unavailable` is a warning. A real request then reports whether
  the value can be read.
- A normal test sends real HTTP requests and awaits the result. The CLI does not
  retry or undo external effects. An interrupted or failed request may already
  have reached the provider; inspect the destination before repeating it.
- `--dry-run` reports method, origin, header names, body size, and secret
  reference after the credential check. It does not read credential values or
  check DNS, host policy, or provider acceptance. It stops at the first HTTP
  request, so later requests and assertions remain untested.
- A connector that starts agent sessions with `@expr/agent_session` fails the
  test, with and without `--dry-run`: the sessions belong to a running server,
  and the CLI starts none. Run the calling workflow on the local server, or use
  `noemata test`, which reports the sessions without queueing a prompt.
- The input file is a JSON object. Expressions in it run in the invocation's
  scope; use absolute `@frames/…` secret paths in CLI input files. Relative paths
  written inside a connectors file resolve against that file.
- Request/response values, expression logs, and arbitrary error messages are
  withheld. Test completion reports success or failure without printing tokens.
- Use separate entries for separate bots, repositories, or credentials. Updating
  a connector is a file edit; rotate credentials with `noemata secret set`.
  Delete a connector by removing its entry and its calls, then publish. Delete
  or revoke unused credential revisions separately.
