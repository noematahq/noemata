---
title: 'Workspace'
description: 'How Noemata represents, versions, and stores project content as files, and how changes move between a checkout and the deployment.'
---

A **workspace** is a directory holding one or more Noemata **projects** — each with its own `noemata.json`, database connection, and set of integrations.

Noemata represents project content as files in a versioned, searchable **file store**:

- **Frames** — views and entity routing, stored in `*.frame.json` files
- **Pages and templates** — block trees and reusable components, stored in `*.page.json` and `*.templates.json` files
- **Workflows and connectors** — scheduled detections, pipelines, and actions, stored in `*.workflows.json`, `*.connectors.json`, and `*.secret.json` files
- **Database resources** — stored columns, projections, and rollups, stored in `*.resources.json` files
- **Notebooks and Markdown** — investigations, runbooks, post-mortems, and documentation, stored in `.md` files

Because everything is a file, you can edit content in the Noemata UI, in your editor, or with coding agents; review changes in Git; validate them with `noemata validate` and `noemata test`; and publish revisions to your deployment.

## Deployments and drafts

In `fs.remote`, ClickHouse stores the shared deployment so teams and servers read the same published revisions; drafts can live in the store per user or on disk (`disk: true`). In `fs.local`, the project directory holds both the deployment and the draft on disk.

`noemata publish` sends changes from a checkout on disk to the deployment (and installs any declared [database resources](../accelerators/database-resources.md)), and `noemata fetch` writes the deployment's changes back to the checkout. When a checkout and the deployment both change the same file, Noemata detects the conflict so you can resolve it deliberately.

## In this section

- **[Projects](projects.md)** — one project per directory, or several registered under one workspace in `noemata.projects.json`.
- **[Storage modes](storage-modes.md)** — `fs.local` and `fs.remote`: where the deployment and drafts are stored.
- **[Ownership, overlays & version control](ownership-and-git.md)** — what Git tracks, who owns installed pack files, customizing with `.overrides.json` overlays, and `.local/` files.
- **[Publishing & fetching](publishing-and-fetching.md)** — publishing revisions and fetching updates between disk and the deployment.
- **[Resolving conflicts](resolving-conflicts.md)** — the kinds of conflict between disk and the published revision, and how to settle each path.
- **[Upgrading workspaces](upgrading.md)** — upgrade recovery and migration-specific conversions.

## Browser file cache

The browser retains file contents in IndexedDB with a 64 MiB budget per origin. Entries larger than 4 MiB bypass retention. These budgets estimate content and key sizes; browser storage overhead is additional. Eviction removes the least recently accessed entries across all workspace scopes.

The authenticated startup response supplies a stable workspace scope. Frame reads use paths and hashes from the existing authorized listing to check `(scope, path, hash)` in IndexedDB. Misses fetch current contents through the existing HTTP API and store the returned revision. Reads without a known hash always fetch current contents. The cache adds no metadata map, refresh loop, or extra metadata requests. Server API requests and CLI commands do not use this browser cache.

Cached files are plaintext browser storage, scoped to the tenant, namespace, and backing store. Scope remains stable across users and ordinary restarts; it does not authorize access. Login and logout request deletion of persisted contents. Clear the site's browser storage to remove retained files manually. This cache does not provide an offline workspace or protect files from someone with access to the browser profile. If IndexedDB is unavailable, reads use HTTP.
