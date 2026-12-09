---
title: 'Connect a database'
description: 'Point Noemata at a ClickHouse instance — a managed local binary, an external server, or ClickHouse Cloud.'
---

ClickHouse is where every table a frame reads lives — your telemetry and Noemata's own file store. It's the only supported database. You configure it under `db.clickhouse` in `noemata.json`, and the setup wizard writes that block for you the first time you run [`noemata config`](../reference/cli-commands.md#config) or [`noemata init`](../reference/cli-commands.md#init).

Noemata requires ClickHouse 26.6 or later. The managed default can be newer than this minimum.

Noemata connects to a single ClickHouse server. Clustered and replicated deployments are not supported: `hosts` takes one host, and Noemata creates its tables on that server with non-replicated engines and without `ON CLUSTER`.

There are two shapes, and you pick one: an external server (or ClickHouse Cloud) or a managed local binary.

## External server or ClickHouse Cloud

Point Noemata at a ClickHouse you already run — a server on your network or ClickHouse Cloud. `up` connects to it without starting a local database binary.

```json
{
  "db": {
    "clickhouse": {
      "external": { "hosts": "https://my-clickhouse.example.com:8443", "native_port": 9440 }
    }
  }
}
```

- `hosts` — the URL of the ClickHouse HTTP interface, including the scheme and port, such as `https://abc123.us-east-1.aws.clickhouse.cloud:8443`. Optional; when omitted, Noemata connects to `http://127.0.0.1` on `http_port`.
- `http_port` — the HTTP port to use when `hosts` is omitted. Defaults to `8123`. Noemata ignores it when `hosts` is set.
- `native_port` — the native-protocol port that a managed collector exports telemetry to, on the host from `hosts`. When `hosts` uses `https`, the collector connects over TLS and the port defaults to `9440`, as ClickHouse Cloud serves it. Otherwise it defaults to `9000`. The collector verifies the server certificate against the system's trusted CAs; for a private CA, set `SSL_CERT_FILE` in the environment that runs `noemata compose up`.

The project collector scrapes an external server's Prometheus metrics only when `integrations.installed.clickhouse.prometheus.endpoint` names the metrics URL. ClickHouse Cloud serves metrics through its API. Put a Cloud API key ID and secret in `CLICKHOUSE_PROMETHEUS_USERNAME` and `CLICKHOUSE_PROMETHEUS_PASSWORD` in `.env`, then configure the endpoint and basic authentication:

```json
{
  "integrations": {
    "installed": {
      "clickhouse": {
        "prometheus": {
          "endpoint": "https://api.clickhouse.cloud/v1/organizations/<org id>/services/<service id>/prometheus?filtered_metrics=true",
          "basic_auth": true
        }
      }
    }
  }
}
```

## Managed local binary

When no external server is configured, Noemata downloads a ClickHouse binary and supervises it for you. [`noemata compose up`](../reference/cli-commands.md#compose-up) starts it alongside the rest of the stack.

```json
{ "db": { "clickhouse": { "binary": {} } } }
```

Every field is optional:

- `version` — pin a ClickHouse release instead of the bundled default. Use version 26.6 or later.
- `prometheus_port` — metrics port for managed ClickHouse; defaults to `9363` plus the worktree offset. Its project collector scrapes `/metrics` every 30 seconds. External databases require an explicit `integrations.installed.clickhouse.prometheus.endpoint`; leave it unset when the deployment already has a scraper.
- `http_port` / `native_port` — a number, or `"auto"` (the default). `"auto"` binds `8123` / `9000` plus the worktree offset, so parallel worktrees don't collide.
- `max_memory_gb` — cap ClickHouse's memory.
- `data_dir` — where it stores data on disk.

## Shared settings

These apply to both shapes:

- `default_database` — the database the app reads telemetry from. Defaults to `"default"`. A managed collector exports into this database unless `collect.collector.binary.database` names another one.
- `request_timeout` — maximum dashboard query time in **seconds** (default `60`). The browser aborts the request at this limit. The server also sets ClickHouse's `max_execution_time` to the same value.
- `readonly` — the ClickHouse `readonly` level for page queries, workflow queries, `noemata test`, and `noemata run`. The default is `1`. Level `1` rejects writes, DDL, temporary tables, table functions such as `url()` and `remote()`, and `SET` or `SETTINGS` clauses in SQL. Level `2` allows temporary tables, table functions, and `SETTINGS` clauses; the database account's grants then determine whether a query can call `url()` or `remote()`. Level `2` requires `cluster: false`, because the `REMOTE` grant that `clusterAllReplicas()` needs lets a level `2` query call `remote()` against any address; the server and the CLI refuse the connection otherwise. Level `0` is invalid. If the account's settings profile sets `readonly = 1`, configure level `1` because ClickHouse rejects level `2` for that account.
- `cluster` — the ClickHouse cluster whose replicas `clusterAllReplicas(_cluster_name, …)` reads. Views use the cluster recorded in the `.settings.json` file for their revision. The default is `default`, the cluster name on ClickHouse Cloud and in a managed ClickHouse. Set `false` for a server without a cluster; a query that calls a cluster function with `_cluster_name` then fails with `CLUSTER_DOESNT_EXIST`. A cluster function requires the `REMOTE` privilege (see [The ClickHouse accounts](#the-clickhouse-accounts)). [`noemata publish`](../reference/cli-commands.md#publish) records the resolved value in the deployment's `.settings.json`. The server logs a warning at startup when its own value differs.
- `query_settings` — a map of ClickHouse settings sent with each dashboard query, such as `{ "max_threads": 2 }`. A `max_execution_time` value here overrides the server-side limit from `request_timeout`. The browser timeout remains unchanged. Noemata leaves other ClickHouse performance settings at their defaults. The map can't contain `readonly` or `enable_http_compression`; set `readonly` and `compression` instead.
- `compression` — whether ClickHouse gzip-compresses query results sent to Noemata: queries from the server, the CLI, and workflows, and queries the server relays for a browser. The default is `true`. Set `false` when ClickHouse runs on the same host or in the same cluster as Noemata. The server decompresses results it relays to a browser, then compresses them for the browser (`api.server.compression`). In this setup, compression on the ClickHouse hop adds CPU work on both sides without saving useful bandwidth. Keep `true` for a ClickHouse in another network or region, such as ClickHouse Cloud: uncompressed results are several times larger.

- `max_server_connections` — how many queries the server keeps in flight to ClickHouse at once, across every client it serves. **Unset by default, meaning no cap.**

  Set this limit when queries contend. In a busy development deployment, the same query took 4.9× longer at the median and 10× longer at p90 with 21 or more concurrent queries than with fewer than 6.

  The limit applies to queries across all clients using the same database address. It includes queries the server relays from browsers and statements the server runs for users. It excludes Noemata's file-store and session-table queries, autocomplete, and schema lookups. The total connection count can exceed this limit. Queries above the limit wait, and Noemata reports the wait as queue time.

- `max_client_connections` — how many queries **one client** keeps in flight at once: a browser tab, or a single `noemata run` / `noemata test`. **Unset by default, meaning no cap.**

  Use this with `max_server_connections` to limit one client's queries. A client is one browser tab or one `noemata run` / `noemata test` command. Browsers limit concurrent requests per origin over HTTP/1.1, but not HTTP/2. Autocomplete and schema lookups do not count toward this limit.

The config file contains no credentials. Configure TLS for the Noemata UI separately in the setup wizard.

## The ClickHouse accounts

A project reads two ClickHouse accounts from `.env`:

| Account           | Variables                                                                  | What it is                                                                                                                             |
| ----------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Current user      | `NOEMATA_USERNAME`, `NOEMATA_PASSWORD`                                     | The person or job that runs a CLI command. Revisions and drafts are recorded under this username.                                      |
| Instance identity | `NOEMATA_INSTANCE_IDENTITY_USERNAME`, `NOEMATA_INSTANCE_IDENTITY_PASSWORD` | The account used by the project server and collector exporter. A managed ClickHouse uses the password variable for its `default` user. |

A CLI command runs every statement as the current user, and checks that account against ClickHouse first. The instance identity is the account of the project's server and collector. `noemata compose up` passes it to them, and no other command uses it. `noemata screenshot` checks the current user before requesting a capture, because a server with `api.authentication: none` has no user to check.

- For external ClickHouse, the setup wizard asks for the current user and copies that account only when both instance-identity variables are absent. Existing instance-identity fields are preserved. Edit the instance identity variables in `.env` to run the server as another account.
- A managed ClickHouse has one user, `default`, and the wizard offers to set its password. It also defines the `default` cluster, with the server as its one replica. The user holds the `REMOTE` privilege, so queries can call `cluster()`, `clusterAllReplicas()`, `remote()`, and `remoteSecure()`. Queries cannot use the other table functions that read outside ClickHouse, such as `url()`, `file()` or `s3()`, because the user lacks the rest of the `SOURCES` privilege. To use those functions, define another user in an XML file under `config/clickhouse/users.d/`.
- For an external ClickHouse, the wizard offers the `default` user without a password or asks for a username and password, then checks those credentials. A project with `fs: remote` requires a username because the shared file store records drafts and publications under that name.
- On an external ClickHouse, both accounts need `SELECT ON system.*` and `REMOTE ON *.*` to read the `@clickhouse` views while `db.clickhouse.cluster` is set, which is the default. The history logs and per-host state tables read every replica through `clusterAllReplicas()`, which fails with `ACCESS_DENIED` without `REMOTE`. `REMOTE` works with `readonly=1`. Grant it with `GRANT REMOTE ON *.* TO <user>`, or set `db.clickhouse.cluster` to `false` to read only the connected server.
- When `.env` lacks an account, `noemata init` and `config` write the `default` user with an empty password as the current user, and copy the current user into a completely absent instance identity only when neither user field comes from the process environment. A partial instance identity is left unchanged; supply its missing fields explicitly. They write no current user for an external ClickHouse with `fs: remote`; run `noemata config` to set it.
- A password may be empty. Neither account adds a login to the Noemata UI (see [Who the server connects as](#who-the-server-connects-as)).

## Who the server connects as

Set authentication in `noemata.json` under `api.authentication`. When it is unset, the default depends on the address the server listens on:

- `"none"` on `localhost`, `127.0.0.1`, or `::1`, unless `api.server.tls` is `external`.
- `{ "sign_in": { "run_as": "instance" } }` on any other address, such as the `0.0.0.0` of the container image, and behind a TLS proxy (`api.server.tls: external`).

For example:

```json
{
  "api": {
    "authentication": [{ "sign_in": { "run_as": "user" } }, { "basic": { "run_as": "instance" } }]
  }
}
```

Server override files and environment variables can override this project setting.

**`db.clickhouse.instance_identity`** is the server's required ClickHouse account. Scheduled workflows, the server's reads of the deployment outside a request, and sessions stored in ClickHouse use it. So do requests without a login, and requests whose authentication method has `run_as: instance`. The server reads the account from `NOEMATA_INSTANCE_IDENTITY_USERNAME` and `NOEMATA_INSTANCE_IDENTITY_PASSWORD` (see [The ClickHouse accounts](#the-clickhouse-accounts)). These credentials are not written to `server.yml`.

**`api.authentication`** is how the server learns who a user is, and which account runs the user's statements:

- `none` — no login. Every request runs as the instance identity. On a listener other machines can reach, set `"none"` explicitly and put access control in front of the server or keep it on a trusted network. The server logs a warning at startup when it has no login and listens on an address other than loopback.
- `sign_in` — the sign-in page checks a ClickHouse username and password and starts a session. `api.session.lifetime` sets how long a session lasts after sign-in, as a duration such as `30m` or `7d` (default `24h`). Requests do not extend a session. Signing out ends it: a session in the database or in memory is removed, and a session in a cookie (`api.session.storage: client`, the default) is cleared in the browser. The server keeps no record of a cookie session, so a copy of that cookie is accepted until the lifetime ends.
- `basic` — each request sends a ClickHouse username and password in a Basic `Authorization` header, as a script or a proxy does. Without `basic`, the server ignores that header.
- A list enables both methods. A Basic header takes precedence over a session.
- With `sign_in` or `basic` over plain HTTP, passwords and session cookies cross the network unencrypted. The server logs a warning at startup when it has a login, listens on an address other than loopback, and `api.server.tls` is unset or `none`. Serve HTTPS with a certificate (`app.local.tls`), or set `api.server.tls: external` behind a proxy that terminates TLS.

`sign_in` and `basic` are objects, and each requires **`run_as`**, the account that runs a user's queries, file store statements, and coordination statements:

| `run_as`   | A user's statements run as | A user needs in ClickHouse                                                                                       |
| ---------- | -------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `instance` | the instance identity      | a login, and no grants                                                                                           |
| `user`     | the user                   | the grants that the frames, the file store, and the [coordination table](#grants-on-the-coordination-table) need |

- With `run_as: user`, ClickHouse checks credentials on every statement. Grants and row policies on telemetry and file-store tables apply per user. Row policies filter reads only.
- With `basic` authentication, the server checks the header against ClickHouse before each request. With `run_as: user`, the query proxy is exempt because ClickHouse checks the credentials of the forwarded statement. While ClickHouse is unreachable, a request with a Basic header gets `503`, including a request that reads only files on disk.
- Drafts and publications are recorded under the user's name with either value.

`sign_in` also takes **`verify`**, which sets when the server checks a session's credentials against ClickHouse:

- `every_request` (default) — before every request. Removing a user from ClickHouse blocks their next request. The session holds the user's password. A session in a cookie or in the database is encrypted with the server key.
- `sign_in` — at sign-in only. Later requests rely on the session, and a user removed from ClickHouse keeps access until the session ends. With `run_as: instance`, the session holds no password. Use `verify: sign_in` only where another authentication layer sits in front of the server and controls who reaches it, such as an identity-aware proxy.

### Grants on the coordination table

With `fs: remote`, the deployment head is stored in `<deployment name>.noemata_coordination`. Requests read and write this coordination table as the account used for their statements. With `run_as: user`, each user needs grants on the table:

| A user who                  | Needs on the coordination table                    |
| --------------------------- | -------------------------------------------------- |
| reads files or opens a page | `SELECT`                                           |
| publishes                   | `SELECT`, `INSERT`, `ALTER UPDATE`, `ALTER DELETE` |

- The server refuses a request with status `403` and the ClickHouse message that names the missing grant.
- The table also holds claims, leases, the workflow scheduler's records, and the encrypted shared credentials. A grant covers every row: `SELECT` reads all of them, and `INSERT`, `ALTER UPDATE` or `ALTER DELETE` can replace or remove any of them, including the head.
- With `run_as: instance` or `api.authentication: none`, users need no grants on the table.

#### Limit the rows a user reads

A ClickHouse [row policy](https://clickhouse.com/docs/sql-reference/statements/create/row-policy) filters rows returned by `SELECT`. Create a policy for each role that reads the coordination table. This example uses deployment `noemata` and the roles `noemata_reader`, `noemata_publisher` and `noemata_instance`:

```sql
CREATE ROW POLICY noemata_reader_rows ON noemata.noemata_coordination
  FOR SELECT USING key = 'r:.shared/deployment/head.json'
    OR startsWith(key, 'r:.shared/credentials/noemata/')
  TO noemata_reader;

CREATE ROW POLICY noemata_publisher_rows ON noemata.noemata_coordination
  FOR SELECT USING key = 'r:.shared/deployment/head.json'
    OR startsWith(key, 'r:.shared/credentials/noemata/')
    OR startsWith(key, 'c:') OR startsWith(key, 'l:')
  TO noemata_publisher;

CREATE ROW POLICY noemata_instance_rows ON noemata.noemata_coordination
  FOR SELECT USING 1
  TO noemata_instance;
```

- Reader requests read the head row, `r:.shared/deployment/head.json`.
- A page using `@expr/from_secrets` and `secret list` read shared credential status from rows under `r:.shared/credentials/<deployment name>/`, using the requesting user's account. The rows hold values encrypted with the deployment credential key. A credential row hidden by a policy is reported as `missing`.
- Publication reads the head, its claim rows (`c:`), and the resource installation lock (`l:`).
- The instance identity reads every row, including scheduler records, leases, and shared credentials. `noemata secret` also reads credential rows. Give the instance identity and the operator's account a policy with `USING 1`.
- An account without a policy reads every row when the ClickHouse server has `users_without_row_policies_can_read_rows` enabled. ClickHouse enables this setting in its shipped configuration.
- If a policy hides the head, requests that read it return `503` with `The deployment serves no revision`.
- Row policies filter `SELECT` results. They do not restrict `ALTER UPDATE` or `ALTER DELETE`; accounts with those grants can change or delete rows hidden by their policy.

## ClickHouse Cloud

Connect a Cloud service as an external server by setting `hosts` to its HTTPS endpoint on port `8443`. A managed collector exports to the native TLS port, `9440`. Cloud behavior differs in these ways:

- **Each query reaches one replica.** A Cloud service runs several replicas behind a load balancer. The `@clickhouse` views read every replica through `clusterAllReplicas` on the `default` cluster, which `db.clickhouse.cluster` selects by default, and rows from per-replica tables carry a `Host`. The `tables`, `columns`, `parts`, `mutations`, `server_settings`, and `merge_tree_settings` tables read the replica that serves the query. Replicas share table definitions, mutations, and the parts of tables outside the `system` database, so those rows cover the whole service. `server_settings` and the parts of the `system` log tables describe one replica and can differ between page loads. SQL you write against a `system` table reads one replica unless it calls `clusterAllReplicas(_cluster_name, …)`.
- **Server configuration can't be changed.** Cloud settings control log retention and `metric_log` cadence. Copying ClickHouse query spans from `system.opentelemetry_span_log` into `otel_traces` requires a server config overlay, so Cloud does not provide those internal query spans in `otel_traces`.
- **Idling is on by default.** A query resumes a paused service, and connections can time out during resume. Disable idling for a service that serves dashboards you open often.

## What ends up in the database

The collector writes telemetry to `otel_traces`, `otel_logs`, and the metrics
tables (see [Send telemetry](send-telemetry.md)). The database named by
[`deployment.name`](../reference/project-config.md#deployment) holds a
deployment's file store, sessions, coordination table, and rollup objects. The
default name is `noemata`. Deployments on one ClickHouse can use separate names
and share the telemetry tables. Frames query telemetry through semantic-layer
views installed by [integrations](../integrations/index.md). For example, a frame
can select `DurationP95` instead of a raw column.

The full `db` schema, including every field above, is in the [project config reference](../reference/project-config.md).

## ClickHouse runtime metrics

The installed `@clickhouse` view exposes per-query preparation timings from
`system.query_log`, server-wide deltas from `server_metrics`, and scraped
counters and gauges from `prometheus_counters` and `prometheus_gauges`.
For example, read `QueryPlanOptimizeP95` from `queries`,
`QueryPlanOptimizeSeconds` from `server_metrics`, or
`PrometheusQueryPlanOptimizeSecondsRate` from `prometheus_counters`.

The sources measure overlapping server work; do not add them together.
Preparation timers can include nested work, and thread CPU/wait totals can
exceed query wall time. `LoadedStatisticsMs` is already included in
preparation. Network ProfileEvents do not measure end-to-end client latency.
Statistics-cache measures require ClickHouse 26.10. Scraped rates need at
least two samples per series; use buckets of at least one minute with the
default 30-second scrape interval. These views use ordinary query logs and
metric collection; they do not enable `send_profile_events`.
