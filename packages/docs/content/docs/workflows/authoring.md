---
title: 'Authoring workflows'
description: 'Reuse parameterized workflow templates, configure connectors and secrets, attach follow-up branches, and author HTTP and SQL assertion steps.'
---

A workflow in `*.workflows.json` declares either inline `execute` logic (a detection or step pipeline) or a `use` reference to a parameterized **workflow template**, and can trigger **connectors** and **follow-up branches** (`then`) authenticated with secret handles.

## Reuse a workflow template

Declare shared workflow templates in `*.templates.json`. A workflows file can declare private workflow, expression, and block templates under `templates`; only that file and its guides can reference them. Use `#name` or `#/workflow/name` for a private workflow template. Move helpers used by several files into a shared library.

Write workflow logic inline as `execute` unless a deployment supplies a value that the author cannot know, or multiple workflows need the same logic with different values. For example, deployments may supply a watched process name or monthly budget. Workflows may use different SLO objectives per service or an operator-tuned threshold.

In those cases, declare the logic under `templates.workflows` in a `*.templates.json` file and define its parameters. A workflow override replaces `execute` as a whole. A parameter lets an override change one value: `"use": { "ref": "…", "params": { "threshold": 5 } }`. Pack workflows use templates only when the templates take parameters.

A `partial` declares its parameter schema and an execution body; a `reference` contains a fixed execution body. This example uses an existing view's `traces` table and `EntryErrorRate` scalar:

```json
{
  "templates": {
    "workflows": {
      "service_errors": {
        "partial": {
          "parameters": {
            "type": "object",
            "properties": {
              "service_name": {
                "type": "string"
              },
              "threshold": {
                "type": "number",
                "minimum": 0,
                "maximum": 1,
                "default": 0.05
              }
            },
            "required": ["service_name"],
            "additionalProperties": false
          },
          "template": {
            "execute": {
              "threshold": {
                "from": "traces",
                "where": "ServiceName = {service_name:String}",
                "group_by": "ServiceName",
                "value": "EntryErrorRate",
                "alert": {
                  "levels": {
                    "warning": {
                      "above": {
                        "@expr/get_context": "threshold"
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  }
}
```

Save this as `workflows.templates.json` and create independent workflows with different arguments and schedules:

```json
{
  "workflows": {
    "checkout_errors": {
      "title": "Checkout errors",
      "enabled": true,
      "schedule": { "every": "1m", "window": "5m", "delay": "30s" },
      "use": {
        "ref": "./workflows.templates.json#/workflow/service_errors",
        "params": { "service_name": "checkout", "threshold": 0.05 }
      }
    },
    "staging_errors": {
      "title": "Staging errors",
      "enabled": true,
      "schedule": { "every": "15m" },
      "use": {
        "ref": "./workflows.templates.json#/workflow/service_errors",
        "params": { "service_name": "staging", "threshold": 0.2 }
      }
    }
  }
}
```

- Set exactly one of `execute` and `use`. Templates cannot own schedules, enablement, or run history.
- Parameter defaults come from direct `parameters.properties` entries. Supplied values override defaults; the resulting object must satisfy the parameter schema before scheduling.
- Detector runtime settings read parameters with `@expr/get_context`. Supported settings are evaluation and alert limits; threshold comparator operands; change interval, window, fill, kinds, magnitude, segment size, and seasonality; appearance and disappearance horizons; burn-rate objective and window; and alert persistence, no-data behavior, and ordering. For example, a burn-rate template can declare `"objective": { "@expr/get_context": "objective" }` and `"window": { "@expr/get_context": "slo_window" }`.
- SQL placeholders bind values inside query fragments without text interpolation. Query expressions and per-row emit values keep their existing evaluation stages; template parameters do not replace arbitrary authored syntax.
- The configured workflow's location supplies the frame view, as a rendering frame does for a block template, and its location and name supply its execution identity. A template's queries must therefore name tables and scalars the using frame's view defines. Calling the same template twice creates independent state and scheduling cursors.
- Inline execution and workflow-level `use` load referenced block/expression templates transitively before execution. Definitions and borrowed views are resolved for each new occurrence; failed or crashed occurrences are not resumed.
- A monitored-subject or grouping change requires a new workflow state `version`; threshold adjustments can preserve state.

## Connectors

A connector is a named action in a `*.connectors.json` file. Each enabled entry defines an inline `execute` expression or uses a template from `templates.connectors`, with configuration bound in `params`. Workflows call connectors by `<path>#<name>` in `then` or from a step with `@expr/connect`. Connectors support `*.connectors.overrides.json` overlays and `*.local/` directories. See [Set up and test connectors](test-connectors.md).

SQL assertions execute in triggered workflows. HTTP execution requires an explicit host network grant through `workflows.http.allowed_hosts` on the executing server. Preview hosts capture request metadata without sending requests or reading credentials.

Configure a connector in `team.connectors.json`:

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

`@expr/secret` accepts a literal `*.secret.json` path. Paths resolve relative to the document where the expression is authored, including template parameters. In triggered runs it returns an unresolved handle containing that path. It does not read credentials or verify that a credential exists. Handles cannot be converted to text, JSON, or workflow checkpoints. Ordinary reactive expressions cannot execute `@expr/secret`. HTTP authentication requires explicit host network and secret grants. Use `@frames/` for absolute workspace paths. Secret declarations select `source.managed.revision` or `source.env.name` and accept optional `description` and `$schema` fields. Never put credential values in them. Each credential value is an opaque string stored separately; the consuming template determines how it is used. Revisions use 1–128 letters, digits, periods, underscores, or hyphens, starting with a letter or digit. A new credential value gets a new revision at the same path. Shared managed values are encrypted in the deployment coordinator. Use [`noemata secret`](manage-credentials.md) to import, rotate, inspect, and delete values.

```json
{
  "description": "Slack notifications for the operations team",
  "source": { "managed": { "revision": "r1" } }
}
```

### Managed shared secrets

With `fs.remote`, shared managed resolution requires an initialized `coordination.clickhouse_keeper` backend and `encryption.credential_key`, supplied through `NOEMATA_ENCRYPTION_CREDENTIAL_KEY`. Each executing host needs the same credential key and database access. The server encryption key is separate. With `fs.local`, both secret scopes use the generated project key and local SQLite storage; `encryption.credential_key` is unused.

The store identifies a value by deployment, shared scope, normalized declaration path, and revision. Values are encrypted before storage and excluded from ordinary file browsing, fetch, publication, and agent file tools. Holders of both the key and database access can decrypt shared credentials; there are no per-secret grants.

Provision a new immutable revision before publishing a declaration that selects it. Publication changes the selected revision without copying credential values. Running workflows retain their pinned declarations. Missing or deleted revisions fail without falling back to another revision or environment value. Deletion prevents subsequent resolution but does not cancel requests already authenticated or revoke a provider token. Revoke the token at the provider when necessary.

Credential values are managed with [`noemata secret`](manage-credentials.md). Encryption-key rotation tooling is not yet available. Keep the shared credential key backed up outside published files; replacing it makes existing records unreadable.

### Local managed secrets

Use the same `source.managed.revision` declaration in a `.local` directory, such as `@frames/.local/slack.secret.json`. Local workflow hosts resolve these paths through a project-local encrypted store. They require neither the shared credential key nor the environment-secret grant. A local connector can explicitly reference a shared secret path; resolution never falls back between stores.

With `fs.local`, or personal `fs.remote` when workflow selection includes local workflows, scheduler initialization creates a key at `.data/credentials/<deployment>.key` with mode 0600. Encrypted records use the SQLite coordinator under `.data/coordination/<deployment>`. Under `fs.local`, non-local secret paths also use this storage and key. Local workflows may access both scopes; non-local workflows may access only non-local secret declarations. Under personal `fs.remote`, non-local secret paths use the remote store and require its credential key. Path scope never falls back to another store.

Both locations are excluded from served workspace files and publication. Back up the key and database together. Initialization fails if records exist but the key is missing, or if the key is malformed. Restore the original key to recover access. Anyone controlling the executing OS account can read the key and decrypt local credentials.

### Environment-backed secrets on personal instances

Declare the environment source in a `*.secret.json` file:

```json
{
  "description": "Personal Slack bot token",
  "source": { "env": { "name": "NOEMATA_SECRET_SLACK_TOKEN" } }
}
```

Enable the host capability in `config/server/server.overrides.yml`:

```yaml
secrets:
  env: {}
```

Supply `NOEMATA_SECRET_SLACK_TOKEN` through the process environment or the project's protected `.env` file. Names must start with `NOEMATA_SECRET_` and contain only uppercase ASCII letters, digits, and underscores. The suffix must be non-empty. Publishing the declaration publishes only the variable name. Noemata does not encrypt environment values; `.env` holds plaintext. This source does not require the credential encryption key.

Keep the capability disabled on shared instances. Enabling it grants the execution host access to every exposed variable; the prefix does not grant per-workflow permissions. The server reads `.env` again after it changes, so a new value in `.env` applies without a restart. A variable set in the process environment takes precedence over `.env`; changing it requires a restart, and the server logs a warning at startup when both set different values. Missing and empty values fail; managed sources never fall back to environment variables. Dry-run hosts deny credential resolution.

Environment sources have no immutable revision. To stage a rotation, provision a new variable such as `NOEMATA_SECRET_SLACK_TOKEN_R2`, change the declaration, then publish it. Changing a variable's value does not require publication.

Workflow loading pins secret declarations referenced by execution, supplied template parameters, and reachable template bodies. Parameter schema defaults are literal values and do not introduce secret dependencies. Changes affect subsequent listings; an already loaded execution retains its declarations. `@expr/secret` returns an opaque path handle. With explicit host network and secret grants, HTTP resolves that handle for bearer or basic authentication:

```json schema=operator
{
  "@expr/http": {
    "method": "POST",
    "url": "https://slack.com/api/chat.postMessage",
    "authentication": { "bearer": { "@expr/secret": "./slack.secret.json" } },
    "body": { "json": { "channel": "C012345", "text": "Workflow notification" } }
  }
}
```

For basic authentication, use `authentication.basic.username` and `authentication.basic.password`; the password expression must produce a secret handle. Literal credential strings are rejected. Do not supply an `Authorization` header alongside `authentication`. Credential resolution shares the HTTP timeout and cancellation signal. Resuming a completed request does not resolve or send it again.

Production hosts deny HTTP by default. Configure `workflows.http.allowed_hosts` with exact DNS hostnames such as `["slack.com", "api.github.com"]` to enable requests. Public destinations require HTTPS on port 443 with public unicast DNS answers. Private, loopback, link-local, special-use, and IP-literal destinations are denied by default. Set `workflows.http.allow_localhost: true` to allow HTTP/HTTPS to `localhost`, `127.0.0.0/8`, and `::1` on any port of the executing server. Localhost DNS must resolve only to loopback; other private addresses remain blocked. Redirects are never followed; ambient proxies and cookies are not used. The transport requests uncompressed responses and rejects compressed content. Enabling the environment-secret capability alone does not enable requests. Preview hosts capture request metadata without sending HTTP traffic. Response bodies remain workflow data; only call destinations trusted not to return credentials in their responses.

### Follow-up branches

Workflow and detector definitions accept one connection or a named map in `then`. A connection is a reference string, `{ "ref": "…", "params": { … } }`, or a direct expression/operator. A reference into a `*.connectors.json` file calls that connector with `params` as its input; any other reference invokes an expression template with `params` as its parameters. `ref` is reserved as a map key; names cannot contain `@expr/`. Use `@expr/pipeline` for sequential steps. Operators inherit the result as input unless they set an explicit source; standalone expressions evaluate in the workflow context. No alert transition filter is implicit. Use a query or an effect's query properties to select rows.

Attach branches to a managed workflow through `*.workflows.overrides.json` or `*.frame.overrides.json`:

```json
{
  "workflows": {
    "high_errors": {
      "then": {
        "notify_ops": {
          "ref": "./team.connectors.json#ops",
          "params": { "message": { "channel": "C0123456789", "text": "High error rate." } }
        }
      }
    }
  }
}
```

- Branches run alongside detector emit operations. Emit delivery is non-blocking; the run waits for follow-up branches before checkpointing.
- Branch return values are discarded. The original result continues downstream.
- Named `then` maps merge by name in overrides: omitted names survive, new names add branches, and same-name entries replace the whole connection. A single connection replaces the previous `then` value. Empty maps preserve existing map entries.
- Overrides preserve managed schedules, enabled state, execution, and state versions. A `then`-only override cannot create an unknown workflow or enable a disabled one.
- Detector `then` follows the same merge rules over workflow `then`. Changes to branches preserve detector state. Detector branches receive the public detector output, including `detection_kind` and `severity`; pipeline workflows pass their final value. Branches also run for empty input tables. A single connection uses `default` as its name in execution reports.
- Normal reference and relative-path rules apply to `@expr/connect` and `@expr/use` steps. Publishing a reference does not share credential values.
- A workflow pins the connectors it calls and the secret declarations they read when it loads. Missing, invalid, or disabled branch-only connectors and secret declarations are validation errors that do not prevent detector loading. Resolution fails within the branch. Main execution steps require valid connectors and declarations.
- Branch failures are reported independently and allow detector state to advance. Reports include branch name, status, and input row count; provider messages and response bodies are omitted.
- Delivery has no automatic retries or durable outbox. Completed steps are skipped on resume. Interruption before checkpointing can leave an external action completed without a recorded completion and cause duplication on replay.

### Agent sessions

`@expr/agent_session` starts coding agent sessions from workflow steps,
`then` branches, and connector `execute` expressions. Sessions appear in the
agent panel of the server running the workflow.

**The effect starts one session for each input row.** A table with two rows starts two sessions. A table with no rows starts none.

```json schema=operator
{
  "@expr/agent_session": {
    "claude_code": {
      "prompt": {
        "@expr/handlebars": "The error rate of {{service}} is {{error_rate}}. Find the cause in this repository and summarise it."
      },
      "title": { "@expr/handlebars": "{{service}}: error rate" },
      "effort": "low"
    }
  }
}
```

**Treat telemetry values in a prompt as untrusted input.** Whoever can send telemetry to your collector controls values such as service names, log bodies, and span attributes. A prompt that renders these values can carry instructions to the agent. The agent runs with the permissions configured under [`agents`](../reference/project-config.md#agents):

- Claude Code uses permission mode `auto` unless `permission_mode` sets another mode.
- Codex uses the `workspace-write` sandbox with network access and approval policy `never` unless the `agents.codex` settings change them.
- Pi's file and shell tools run with the permissions of the server process.

Present telemetry values in the prompt as quoted data, and start agent sessions from a workflow only when every source of the telemetry it reads is trusted.

- To start one session for a whole result, collapse the rows to one row in SQL before the step:

  ```json schema=operator
  {
    "@expr/query": {
      "select": [{ "as": { "services": "arrayStringConcat(groupArray(service), ', ')" } }]
    }
  }
  ```

- The input must have columns. `{ "@expr/from_rows": [{}] }` has no columns and fails the step; add a column, such as `{ "@expr/from_rows": [{ "n": 1 }] }`.
- The key under `@expr/agent_session` selects the agent: `claude_code`, `codex`, or `pi`. The agent's body holds every setting: `prompt` (required), `title`, `model`, and `effort`. Standalone, write `{ "from": …, "claude_code": { … } }` or `[from, { "claude_code": { … } }]`.
- `effort` accepts `low`, `medium`, `high`, `xhigh`, and `max` for `claude_code`; those and `none` and `minimal` for `pi`; and those seven and `ultra` for `codex`. Omitted `model` and `effort` use the agent's `default_model` and `default_effort`.
- Permission mode, sandbox, working directory, and executable come from [`agents`](../reference/project-config.md#agents) in `noemata.json` or [`noemata.local.json`](../reference/project-config.md#noematalocaljson). A step cannot set them.
- `max_concurrent_turns` under `agents` limits how many turns run at once. Prompts beyond the limit wait in the queue. The effect has no limit of its own on the number of sessions; limit the rows in SQL.
- `@expr/handlebars` in `prompt` or `title` renders the template once per row, with that row's columns as its variables. A string is reused for every row. An expression with its own `from` must return one value per input row.
- Every row needs a non-empty string prompt. A `title` that is empty or NULL leaves the title to the agent.
- The step completes when the first prompt of every session is queued. It does not wait for a turn to start or finish, and it does not read the agent's answer.
- The output is the input table with a `session_id` string column. The input must not already have a `session_id` column.
- A failure for any row fails the step or its `then` branch. Sessions queued before the failure stay queued.
- A completed step is skipped on resume. If a step runs again before its
  checkpoint, it derives the same session IDs and queues no second prompt. IDs
  derive from the run, step, `then` branch name, agent, `model`, `effort`, row
  position, title, and prompt. Expressions with the same values in one step or
  branch share sessions.
- Cancellation stops prompts that have not yet been queued. Prompts already queued still start.
- A step that runs while the server shuts down still queues its prompts. Their turns start when the server next starts. `noemata compose stop` clears queued prompts.
- Sessions start only on a server that runs the API and the scheduler in one process, serves an on-disk draft, listens on a loopback address, and has the agent configured under `agents`. On any other server, including a deployment server that runs a published workflow, the step fails.

### Commands

A workflow step can run a command with [`@expr/command`](../pages/expressions/queries.md#command-results). The step waits for the command to finish, then outputs its run-event table. When a command returns a result, the `outcome` row contains its JSON value. A command error fails the step.

```json schema=expression
{ "@expr/command": { "resource/prune": {} } }
```

- `resource/prune` runs [`noemata resource prune`](../accelerators/database-resources.md#commands) against the served head as the [instance identity](../connect-data/connect-a-database.md#who-the-server-connects-as). That identity needs the grants for each planned statement. `dry_run: true` plans and checks grants without changing resources.
- The command takes the deployment's installation lock. If a publication holds the lock, the step fails; a later run can retry the prune.
- Commands run only on the scheduler for the deployment's shared workflows. On a scheduler with `workflows.selection: local`, the step fails.
- A completed step is skipped on resume. A step that runs again before its checkpoint runs the command again.

### Effect previews

Online validation captures emit records without delivery. HTTP preview validates
request inputs and captures redacted request metadata without reading
credentials or sending traffic, then stops the dependent branch because it has
no response. Independent branches continue, and response-dependent assertions
remain unevaluated. Validation errors remain failures for main execution;
branch failures use the same isolated reporting as execution. Agent-session
preview reports the agent, session count, and total prompt size without
queueing prompts. It stops later steps after the agent-session step. Command
preview reports each command and its options without running it. Later steps
receive an outcome row without a result. Preview state is isolated from
persisted workflow state, and previews do not verify provider acceptance.

### HTTP and SQL assertion shapes

HTTP, assert, log, and emit share the same effect forms. [`@expr/agent_session`](#agent-sessions) uses the same forms around its agent key. Ordinary expression and operator schemas reject these effects; expression-template bodies and workflow steps accept them through effect-capable schemas. A template cannot grant itself execution or secret access. HTTP and assertion compilers are registered only in trigger hosts.

All four accept `{ from, ...props }` or `[from, props]` when standalone. Pipeline operators accept only their props and receive the preceding input. For example:

```json schema=expression
{ "@expr/log": { "from": { "@expr/from_rows": [{}] }, "message": "Completed" } }
```

```json schema=operator
{ "@expr/log": { "message": "Completed" } }
```

Log, emit, and successful assertions preserve their input; HTTP returns a response table. HTTP request fields are `url`, optional `method` (default `GET`), `headers`, `authentication`, `body`, and positive integer `timeout_ms`. Body variants are `json`, `text`, and `form`. Bearer/password expressions must evaluate to opaque credential handles at runtime.

The output is a one-row Arrow response table with `status`, `headers`, and `body`. Keep response arrays inside the body; expand them explicitly. JSON bodies use UTF-8 JSON storage with JSON codec metadata; SQL can read the stored JSON with extraction functions. Text bodies remain UTF-8 and empty bodies are null. Headers retain lowercase names and repeated values in JSON storage. `application/json` and `+json` Content-Type values select JSON validation, ignoring case and parameters. Malformed declared JSON, non-2xx status, cancellation, timeouts, and response-size limits fail. Redirects and automatic retries are disabled. Each HTTP invocation sends one request after resolving its input table; it does not send once per row. Request bytes and response bodies are limited to 1 MiB; response headers have a separate 1 MiB limit. The default timeout is 30 seconds and covers response-body reads. A completed workflow checkpoint skips the request on resume; a crash before checkpointing can still cause a duplicate request. HTTP response tables enter workflow checkpoints, so a host must account for their contents before granting network access. Native Fetch combines some repeated headers; a host can supply raw header pairs to preserve their separate values.

`@expr/assert` evaluates the SQL `error` expression per input row. NULL and empty strings pass; non-empty strings fail with those messages. Non-string values are errors. Success preserves the input table. Bound the number and length of reported messages, and avoid including credentials or response bodies in error messages.

Standalone:

```json schema=expression
{ "@expr/assert": { "from": "response", "error": "if(status = 200, NULL, 'Request failed')" } }
```

Pipeline operators:

```json schema=operator
{ "@expr/assert": { "error": "error_message" } }
```

```json schema=operator
{ "@expr/assert": "error_message" }
```

A Slack operation can declare this pipeline. The initial one-row table requests one operation; the template's parameters supply its message and credential:

```json schema=expression
{
  "@expr/pipeline": [
    {
      "@expr/from_rows": [{}]
    },
    {
      "@expr/http": {
        "method": "POST",
        "url": "https://slack.com/api/chat.postMessage",
        "authentication": {
          "bearer": {
            "@expr/get": "credential"
          }
        },
        "body": {
          "json": {
            "@expr/get": "message"
          }
        }
      }
    },
    {
      "@expr/assert": {
        "error": "if(JSONExtractRaw(body, 'ok') = 'true', NULL, 'Slack rejected the message.')"
      }
    }
  ]
}
```

Detector emission preparation failures are reported without preventing detector state from advancing. The run still waits for preparation to settle. Collector delivery runs separately and remains best-effort. Explicit `@expr/emit` steps propagate preparation errors to their workflow.
