# @noemata/project-config

`ProjectConfig` and `projectConfigSchema` define authored `noemata.json` settings. The CLI imports this model; browser and API hosts can use the same schema and validation without filesystem access.

- `validateProjectConfig(document)` accepts an unknown value and returns `{ config }` or `{ issues }`. Each issue includes a JSON Pointer and a message.
- `parseProjectConfig(content, source)` parses JSON and validates settings. Invalid input throws `InvalidProjectConfigError` with the source name; JSON syntax errors retain their cause.
- Empty and partial projects are valid. Validation rejects unknown top-level fields and strips the `$schema` editor annotation from the returned config. It leaves the input document unchanged and preserves omitted settings.
- Integration-specific settings remain open objects. The CLI validates them against the integration's schema when it loads the integrations.
- Validation does not perform project lookup, filesystem reads or writes, runtime resolution, or server config generation.

## Local settings

- `ProjectLocalConfig` and `projectLocalConfigSchema` define `noemata.local.json`, which stores settings for one machine. `agents` is its only field.
- `parseProjectLocalConfig(content, source)` parses and validates the document and strips `$schema`. Invalid input throws `InvalidProjectLocalConfigError` with the source name.
- `applyProjectLocalConfig(config, local, source)` returns the config a machine runs. A local `agents` object enables only the providers it lists; each listed provider's local settings override matching shared settings. Local `false` disables agents. If local `agents` is omitted, the function returns `config` itself. Combined settings that fail the agents schema throw `InvalidProjectLocalConfigError`.
- Pass the result to `resolveProjectConfig`. Don't write the result to `noemata.json`; it holds one machine's agents.

## Runtime resolution

- `resolveProjectConfig(config, context)` accepts validated settings and explicit host inputs. It requires `db`, `fs`, `collect`, and `app`; missing sections throw `RuntimeConfigError` directing the caller to `init`.
- Hosts supply a port offset, worktree name, server base port, path resolver, port-availability callback, and lifetime signal. The asynchronous resolver reads no environment variables, Git state, or files; only automatic ports invoke the callback.
- Unset and `default` local ports use the standard base. `worktree` adds the host offset. `auto` selects the first available port at or above the base, excluding fixed ports and earlier selections in the same resolution. Literal ports stay unchanged. Ports must be integers from 1 to 65535. Keeper ports are probed or reserved within the selection only when remote file storage requires Keeper. Ports are candidates, not reserved sockets; startup must still bind them.
- External endpoints must be single HTTP(S) URLs without embedded credentials or fragments. They receive no offset. An explicit external ClickHouse HTTP port must match its URL. Missing external endpoints fail rather than selecting a local instance.
- `deployment: { name }` selects a literal name. `deployment: { worktree: {} }` selects `noemata_wt_<sanitized worktree name>`, or `noemata` outside a linked worktree. Omitted deployment settings use `noemata`; project paths do not imply a naming policy. ClickHouse's default database is `default`. An omitted app TLS setting resolves to plain HTTP; `init local` explicitly writes self-signed HTTPS.
- Relative ClickHouse data paths and agent working directories resolve against the project directory. The default data path is `.data/clickhouse/data`. Remote file storage defaults `disk` to false. `collect: {}` leaves collection disabled and the collector endpoint null. An omitted `collect.schema` resolves to `{ noemata: {} }` (`resolveCollectSchema`).
- The result contains resolved `configuration`, service `endpoints`, and project/state `paths`. Authored input remains unchanged. Binary versions, query limits, integrations, telemetry, and other settings retain their authored values for their owning subsystems to resolve.
- Resolution does not install binaries, generate credentials or certificates, read service override files, generate server config, or start services.

## Application configuration

- `projectAppConfig(resolved, context)` maps resolved project settings into a typed API-server/scheduler configuration layer. It reads no files or process environment.
- Hosts supply the installation identity (null before preparation), service version, build ID, coordination directory, and selected TLS certificate paths. Local TLS apps require certificate/key paths; the mapper does not create or verify those files.
- Preserve `api.authentication` (default `none`) and partial `api.session`. Session defaults come from the shared application resolver. Explicit coordination replaces the derived backend. Stored credentials do not change authentication policy.
- Map database connection/query settings, deployment, file storage, agents, workers, workflows, resources, and telemetry. Service binary versions, native ports, installation settings, and integration definitions do not enter the application layer.
- Use embedded Keeper for a managed ClickHouse with remote file storage; use the supplied local coordination directory otherwise. Application data uses the resolved project state directory. External apps disable the local API listener.
- Preserve an authored telemetry collector endpoint; otherwise use the resolved collector endpoint when collection is configured. Stamp the host's service version and build ID.
- Pass the layer before host overrides to `resolveAppConfig` from `@noemata/app-config/load/resolve_app_config.ts`, or as an inline source to `loadConfig`. Supply credentials through later layers or explicit environment variables. Both paths share defaults and merge precedence.
- The resulting configuration still requires startup validation and service preparation. This step does not create credentials or identity, install binaries, start services, or expose application secrets to the browser.
