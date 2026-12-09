# @noemata/docs

## 1.1.0-canary-1fb0d2e5f2e4f949bf78909eef1f0f23769830ad

### Minor Changes

- c927072: Ship dashboard-authoring guides with `noemata up`. `@noemata/docs` now carries a
  small, cross-linked set of authoring guides (index, concepts, views, blocks,
  cookbook), and the `noemata` integration installs them into the workspace at
  `@frames/@noemata/docs/` so any agent (or human) can read them in place.

  Documentation now rides in frame packs: the frame-pack installer copies `.md`
  files verbatim alongside `*.frame.json`, so an integration can document itself in
  its own pack. The `noemata` integration is a normal frame pack — its guides live
  under a `docs/` subdirectory like any other pack's subdirectories. The
  `noemata-workspace` skill points at `@frames/@noemata/docs/index.md`.
