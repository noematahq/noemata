# Integration packages

The integrations Noemata ships are listed under `noemata.integrations` in the `@noemata/integrations` package manifest. The CLI imports each entry module statically through `apps/noemata-cli/src/integrations/vendored.ts`. The package is also published for projects that want to pin its version. `build_dist.ts` creates the published `dist/` directory with emitted modules, frame packs, schemas, docs merged into the `noemata` pack, and a generated `package.json`; `publishConfig.directory` publishes that directory. `apps/noemata-cli/src/integrations/published_bundle.test.ts` builds the package and loads it through the CLI.

`packages/integration-docker` is published separately as `@noemata/integration-docker`. Its manifest declares the id `docker`, so its pack installs at `@frames/docker/`. Development projects under `projects/` install it through the workspace. Users can install it with `noemata integration add @noemata/integration-docker`.

The integration packages have independent versions. `noemata`, `@noemata/integration-sdk`, and `@noemata/demo` share a version through the `fixed` group in `.changeset/config.json`. Each first-party integration declares `noemata.compatibility: "workspace:^"`. At pack time, `.pnpmfile.mjs` computes its published compatibility range and SDK peer range using `packages/dev-config/src/util/integration_ranges.ts`. The lower bound is the first release that serves the workspace's `schema_version`, or the workspace version when no release serves it. The upper bound is the next minor below `1.0.0` and the next major from `1.0.0`. For example, a workspace at `0.6.1` whose schema was first served by `0.4.2` publishes `>=0.4.2-0 <0.7.0-0`. `build_dist.ts` applies the same transformation to `@noemata/integrations`.

The SDK source peer range admits versions below its next major, such as `workspace:<1.0.0`. Changesets updates peer dependents when their peer range excludes a release, so SDK minor and patch releases do not release the integration packages. Below `1.0.0`, add a changeset for every integration package to each minor release of `noemata`; otherwise, no published version is declared compatible with that release. After `changeset version`, `pnpm version-packages` runs `sync-integration-sdk-peers` to restore the source range.

The CLI skips compatibility checks for linked packages with workspace protocol ranges. An integration that uses SDK APIs newer than its compatibility lower bound may fail to load on older Noemata versions. When `@noemata/integrations` is incompatible, the CLI skips it and uses its bundled copy. See `packages/docs/content/docs/integrations/build/` for the user-facing contract.

## Layout

```
package.json                 name, the noemata manifest with one entry per integration, dependencies
vitest.config.ts, tsconfig.json   one project for every integration
<id>/
  settings.schema.json       JSON Schema for the entry under integrations.installed (optional)
  src/index.ts               default-exports defineIntegration({ probe, contribute }) (optional)
  src/settings.ts            TypeScript types matching settings.schema.json (optional)
  src/<id>.test.ts           unit tests: probe and contribute
  src/<id>.integration.test.ts  E2E against the real software in Docker (optional)
  frames/                    the frame pack, installed at @frames/@<id>/
  frames/README.md           the data reference agents read
  skills/                    skill packs, one directory per skill (noemata only)
  README.md                  what the integration collects and how to enable it
  CONTRIBUTING.md            how to run this integration's tests
  DATA.md                    schema documentation sourced from samples and upstream docs
  docker-compose.yml, Dockerfile, otelcol.yaml   the E2E harness (optional)
```

The manifest entry for `<id>` names assets relative to the package root (`"frames": "./<id>/frames"`) and the entry module as an export subpath (`"entry": "./<id>"`, mapped in `exports` to `./<id>/src/index.ts`). The `name` appears beside the pack folder in the navigation sidebar, Files, and Publish pages. The optional `icon` accepts a Lucide icon name (e.g. `database`), an OpenTelemetry language name, `{ "file": "icon.svg" }` for an SVG file relative to the frame pack directory, or `{ "file": { "light": "icon-light.svg", "dark": "icon-dark.svg" } }` for one SVG file per color mode. An icon file requires a frame pack and is copied during installation. Draw an icon in a 24-unit box with a 2-unit margin, as Lucide does, so it matches the size of the Lucide icons beside it. A one-color icon uses `#52525b` in its light file and `#a1a1aa` in its dark file, the colors of muted text. Ship a third-party logo only under a license and brand terms that allow it, and record its source and terms in the frame pack's README. Set `required: true` for content every project receives; set `hidden: true` for an integration reached only through another integration's `requires`.

`packages/integration-testing` is `@noemata/integration-testing`: `readShippedIntegration()` for reading one manifest entry in tests, and the cross-pack tests (measures, detections, reports, workflow defaults, nested query composition) that read every frame pack here and in `packages/integration-docker`.

## Adding an integration

1. Create `<id>/` with the layout above, and add its entry under `noemata.integrations` in `package.json`: `name`, `description`, `category`, `signals`, `requires`, `required` or `hidden` when they apply, `entry`, and the `frames`, `skills`, and `settings` paths it ships. Add `icon` when the integration has one. Add the `./<id>` export (and `./<id>/settings.ts` when the CLI reads the settings types).
2. Dependencies the integration's code needs go in this package's `package.json`. A published package declares the SDK as a peer dependency and may depend on nothing else in the workspace.
3. Import the entry module in `apps/noemata-cli/src/integrations/vendored.ts` under its id.
4. Run `pnpm install`, then `pnpm all`.

## Rules

- Receiver, processor, and exporter keys are `<type>/<id>` and unique across integrations; the collector config writer throws on a clash.
- `pipelines` is authoritative. A receiver not listed under a signal pipeline is never wired in, and a log-only receiver under `metrics` makes the collector refuse to start.
- Take the OTLP endpoint from `ctx.otlp`; never hardcode a port.
- Always propose a file edit; idempotency comes from `compute()` returning `current`.
- Wrap YAML-ambiguous scalars (Go time layouts) with `quotedString()` from the SDK.
- Settings live in `settings.schema.json`; read them from `ctx.settings`, typed through `ContributeContext<TSettings>` on `contribute()`. Apply defaults in code.
- List in `revision_settings` the top-level settings keys that frames, views, or resources read. `publish` records configured values in `.settings.json` under `integrations.<id>`, where `@expr/from_settings` reads them. Exclude machine-specific settings, such as collector endpoints, because changes to recorded values create revisions.
- Declare every `revision_settings` key under `properties` in `settings.schema.json`. `noemata integration check` reports undeclared keys, and the CLI loader rejects the integration. Commands that write `.settings.json` and `noemata validate` validate the enabled integration's entire settings entry against its schema when `revision_settings` is non-empty.
- Frames reference other packs only when the manifest's `requires` lists them.
- Add a `guide` to every workflow, as Markdown or `{ use }`. Explain what it checks and how to investigate its results; `packages/integration-testing/src/pack_workflow_defaults.test.ts` requires a non-empty guide.

## Tests

Unit tests use `@noemata/integration-sdk/testing`: `makeTestContributeContext()` for contexts and `requireDefinition()` to call `probe()` and `contribute()` directly. Mock only the SDK's probe helpers (`which`, `probeHTTP`, `pathExists`, `getBinaryVersion`) through `vi.mock('@noemata/integration-sdk', …)`, never the integration's own output. Parameterize over `darwin`, `linux`, and `win32`, and assert that file edits are idempotent and preserve unrelated keys. Run one integration's tests with `pnpm test:run packages/integrations/<id>`.

E2E tests (`*.integration.test.ts`) run the real software in Docker from the integration's `docker-compose.yml`, bind-mount the collector's output from a directory under `/tmp`, poll the health extension instead of a Docker healthcheck, and skip cleanly when Docker or a credential is missing. They are excluded from the unit run and from the root integration run; run one by hand with `pnpm exec vitest run -c vitest.integration.config.ts <path>`.

`frames/samples/<id>.jsonl` is captured by the E2E test, trimmed to representative records, and never hand-edited. `DATA.md` cites the sample, the upstream receiver docs, or upstream source for every claim.

## PR checklist

- [ ] Manifest entry complete: name, description, category, signals, requires, entry, and asset paths; include `icon` when the integration has one.
- [ ] Component keys namespaced `<type>/<id>`; receivers listed under their pipelines.
- [ ] Settings schema and `src/settings.ts` agree; unit tests cover a rejected setting.
- [ ] Unit tests parameterized over the three platforms; file edits idempotent.
- [ ] `frames/README.md` is honest and complete for every stream, scalar, entity, and route.
- [ ] `pnpm all` and `pnpm test:run packages/integrations/<id>` pass.
