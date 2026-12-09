import type { InstalledPacks } from '../../workspace/use_installed_packs.ts';
import type { PackVersionChanges } from './use_pack_versions.ts';
import type {
  PublishChange,
  PublishConflict,
  PublishIssue,
  PublishObjects,
} from './publish_types.ts';

const POD =
  '@frames/@opentelemetry/k8s/{K8sClusterName}/namespaces/{K8sNamespaceName}/pods/{K8sPodName}';

/** The packs of the story workspace, keyed by directory. */
export const STORY_PACKS: InstalledPacks = new Map(
  [
    {
      dir: '@frames/@opentelemetry',
      integrationId: 'opentelemetry',
      version: '0.5.0',
      title: 'OpenTelemetry',
      icon: 'telescope',
      files: new Set(
        [
          'index.frame.json',
          'index.page.json',
          'README.md',
          'storage.templates.json',
          'detectors.workflows.json',
          'reports.workflows.json',
          'hosts/index.frame.json',
          'k8s/index.frame.json',
          'k8s/acceleration.resources.json',
          'k8s/detectors.workflows.json',
        ].map((file) => `@frames/@opentelemetry/${file}`),
      ),
    },
    {
      dir: '@frames/@clickhouse',
      integrationId: 'clickhouse',
      version: '0.5.0',
      title: 'ClickHouse',
      icon: 'database',
      files: new Set(['@frames/@clickhouse/README.md']),
    },
    {
      dir: '@frames/@noemata',
      integrationId: 'noemata',
      version: '0.5.0',
      title: 'Noemata',
      icon: {
        file: { light: '@frames/@noemata/icon-light.svg', dark: '@frames/@noemata/icon-dark.svg' },
      },
      files: new Set(['@frames/@noemata/docs/index.md']),
    },
    {
      dir: '@frames/@core',
      integrationId: 'core',
      version: '0.5.0',
      title: 'Noemata core',
      icon: 'layers',
      files: new Set(['@frames/@core/views/logs.views.json']),
    },
  ].map((pack) => [pack.dir, pack]),
);

/** The version changes of the story packs: an upgrade of OpenTelemetry and a rebuild of the Noemata pack. */
export const STORY_VERSIONS: PackVersionChanges = new Map(
  [
    { dir: '@frames/@opentelemetry', served: '0.4.1', draft: '0.5.0', dropped: ['old.page.json'] },
    { dir: '@frames/@noemata', served: '0.5.0', draft: '0.5.0', dropped: [] },
  ].map(({ dir, served, draft, dropped }) => {
    const pack = STORY_PACKS.get(dir)!;
    const files = new Set([...pack.files, ...dropped.map((file) => `${dir}/${file}`)]);
    return [dir, { served: { ...pack, version: served, files }, draft }];
  }),
);

/** A realistic draft with edits across the OpenTelemetry pack, two other packs, and files without a host frame. */
export const STORY_CHANGES: readonly PublishChange[] = [
  { path: '@frames/@opentelemetry/.pack.json', kind: 'modified' },
  { path: '@frames/@opentelemetry/index.page.json', kind: 'modified' },
  { path: '@frames/@opentelemetry/old.page.json', kind: 'deleted' },
  { path: '@frames/@opentelemetry/README.md', kind: 'modified' },
  { path: '@frames/@opentelemetry/storage.templates.json', kind: 'modified' },
  { path: '@frames/@opentelemetry/detectors.workflows.json', kind: 'added' },
  { path: '@frames/@opentelemetry/reports.workflows.json', kind: 'modified' },
  { path: '@frames/@opentelemetry/hosts/index.frame.json', kind: 'modified' },
  { path: '@frames/@opentelemetry/k8s/acceleration.resources.json', kind: 'modified' },
  { path: '@frames/@opentelemetry/k8s/detectors.workflows.json', kind: 'modified' },
  { path: `${POD}/index.frame.json`, kind: 'added' },
  { path: `${POD}/index.page.json`, kind: 'added' },
  { path: '@frames/@opentelemetry/hosts/index.page.overrides.json', kind: 'added' },
  { path: '@frames/@clickhouse/README.md', kind: 'modified' },
  { path: '@frames/@noemata/.pack.json', kind: 'modified' },
  { path: '@frames/@noemata/docs/index.md', kind: 'modified' },
  { path: '@frames/@core/views/logs.views.json', kind: 'modified' },
  { path: 'AGENTS.md', kind: 'modified' },
  { path: '@frames/otel-demo/legacy.page.json', kind: 'deleted' },
  { path: '@frames/team.connectors.json', kind: 'modified' },
  { path: '@frames/pagerduty.secret.json', kind: 'added' },
];

/** The draft's listing under `@frames/`: the frames of the story workspace and the files the draft keeps. */
export const STORY_DRAFT_PATHS: readonly string[] = [
  '@frames/@opentelemetry/index.frame.json',
  '@frames/@opentelemetry/hosts/index.frame.json',
  '@frames/@opentelemetry/hosts/acceleration.resources.json',
  '@frames/@opentelemetry/k8s/index.frame.json',
  '@frames/@opentelemetry/k8s/{K8sClusterName}/index.frame.json',
  '@frames/@opentelemetry/k8s/{K8sClusterName}/namespaces/{K8sNamespaceName}/index.frame.json',
  '@frames/@opentelemetry/reports.frame.json',
  '@frames/otel-demo/index.frame.json',
  ...STORY_CHANGES.filter(
    (change) => change.kind !== 'deleted' && change.path.startsWith('@frames/'),
  ).map((change) => change.path),
];

export const STORY_CONFLICTS: readonly PublishConflict[] = [
  { path: '@frames/@opentelemetry/tabs/services.templates.json', kind: 'both-edited' },
  { path: '@frames/otel-demo/checkout.page.json', kind: 'deleted-locally-edited-remotely' },
];

export const STORY_LOCAL: readonly string[] = [
  '@frames/@opentelemetry/.local/scratch.page.json',
  '@frames/.local/notes.md',
];

export const STORY_WARNINGS: readonly PublishIssue[] = [
  {
    target: '@frames/@opentelemetry/index.page.json',
    path: '@frames/@opentelemetry/index.page.json',
    severity: 'warning',
    message: 'Column "ErrShare" has no format; values show as raw ratios',
    pointer: '/block/@block/table/columns/2',
    state: null,
  },
];

export const STORY_ERRORS: readonly PublishIssue[] = [
  {
    target: '@frames/@opentelemetry/k8s/pods.page.json',
    path: '@frames/@opentelemetry/k8s/pods.page.json',
    severity: 'error',
    message: 'Unknown template "tabs/overvew"',
    pointer: '/block/@block/use',
    state: null,
  },
  {
    target: '@frames/@opentelemetry/index.page.json',
    path: '@frames/@opentelemetry/index.page.json',
    severity: 'error',
    message: 'Query references unknown column "ServiceNam"',
    pointer: '/block/@block/column/items/1',
    state: 'default',
  },
  ...STORY_WARNINGS,
];

const STORY_OBJECT = { served_key: 'a1', proposed_key: 'b2', definitions: null };

/** The definitions of the story's modified weekly summary: the schedule and the query window changed. */
function weeklySummary(every: string, window: string) {
  return JSON.stringify(
    {
      definition: {
        execute: {
          query: {
            sql: `SELECT ServiceName, count() AS spans FROM traces WHERE Timestamp > now() - INTERVAL ${window} GROUP BY ServiceName`,
          },
        },
        schedule: { every },
      },
      view: {
        documents: [
          { id: '@opentelemetry', view: { tables: { traces: { from: 'otel_traces' } } } },
        ],
        frame: '@opentelemetry',
        scope: {},
      },
    },
    null,
    2,
  );
}

/** Changed definitions with the changed files that affect each one. */
export const STORY_OBJECTS: PublishObjects = {
  changes: {
    workflows: [
      {
        ...STORY_OBJECT,
        ref: '@frames/@opentelemetry/detectors.workflows.json#latency_regression',
        path: '@frames/@opentelemetry/detectors.workflows.json',
        name: 'latency_regression',
        kind: 'added',
        served_key: null,
        changed_by: ['@frames/@opentelemetry/detectors.workflows.json'],
      },
      {
        ...STORY_OBJECT,
        ref: '@frames/@opentelemetry/reports.workflows.json#weekly_summary',
        path: '@frames/@opentelemetry/reports.workflows.json',
        name: 'weekly_summary',
        kind: 'modified',
        definitions: {
          served: weeklySummary('1d', '1 DAY'),
          proposed: weeklySummary('7d', '7 DAY'),
        },
        changed_by: [
          '@frames/@opentelemetry/reports.workflows.json',
          '@frames/@opentelemetry/storage.templates.json',
        ],
      },
      {
        ...STORY_OBJECT,
        ref: '@frames/@opentelemetry/k8s/detectors.workflows.json#pod_restarts',
        path: '@frames/@opentelemetry/k8s/detectors.workflows.json',
        name: 'pod_restarts',
        kind: 'modified',
        changed_by: ['@frames/@opentelemetry/k8s/detectors.workflows.json'],
      },
    ],
    resources: [
      {
        ...STORY_OBJECT,
        ref: '@frames/@opentelemetry/hosts/acceleration.resources.json#by_host_name',
        path: '@frames/@opentelemetry/hosts/acceleration.resources.json',
        name: 'by_host_name',
        kind: 'modified',
        changed_by: ['@frames/@opentelemetry/hosts/index.frame.json'],
      },
      {
        ...STORY_OBJECT,
        ref: '@frames/@opentelemetry/k8s/acceleration.resources.json#by_namespace',
        path: '@frames/@opentelemetry/k8s/acceleration.resources.json',
        name: 'by_namespace',
        kind: 'modified',
        changed_by: ['@frames/@opentelemetry/k8s/acceleration.resources.json'],
      },
    ],
    connectors: [
      {
        ...STORY_OBJECT,
        ref: '@frames/team.connectors.json#page',
        path: '@frames/team.connectors.json',
        name: 'page',
        kind: 'deleted',
        proposed_key: null,
        changed_by: ['@frames/team.connectors.json'],
      },
    ],
    secrets: [
      {
        ...STORY_OBJECT,
        ref: '@frames/pagerduty.secret.json',
        path: '@frames/pagerduty.secret.json',
        name: 'pagerduty',
        kind: 'added',
        served_key: null,
        changed_by: ['@frames/pagerduty.secret.json'],
      },
    ],
  },
  unresolved: [],
};

export const STORY_NO_OBJECTS: PublishObjects = {
  changes: { workflows: [], resources: [], connectors: [], secrets: [] },
  unresolved: [],
};

export const STORY_OBJECTS_UNRESOLVED: PublishObjects = {
  ...STORY_OBJECTS,
  unresolved: [
    {
      revision: 'proposed',
      kind: 'resources',
      path: '@frames/@opentelemetry/k8s/acceleration.resources.json',
      message:
        'resources file "@frames/@opentelemetry/k8s/acceleration.resources.json": the table alias "spans" is not in the host view.',
    },
  ],
};
