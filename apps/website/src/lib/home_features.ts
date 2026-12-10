import { Bot, Database, Layers, Package, Telescope, Workflow } from '@lucide/astro';
import type { AstroComponent } from '@lucide/astro';

/** A feature on the home page, shown as a card below the hero and as a section further down. */
export interface HomeFeature {
  /** The `id` of the feature's section, which the feature's card links to. */
  id: string;
  icon: AstroComponent;
  title: string;
  /** The card's text. */
  body: string;
}

/** The home page features, in the order of both the cards and the sections. */
export const HOME_FEATURES = [
  {
    id: 'agents',
    icon: Bot,
    title: 'Built for agents',
    body: 'Agents control Noemata simply by writing JSON and Markdown to disk, and every change is reviewable, versioned and statically validated.',
  },
  {
    id: 'opentelemetry',
    icon: Telescope,
    title: 'OpenTelemetry-native',
    body: 'First-class support for OpenTelemetry. Services, hosts and Kubernetes infrastructure immediately become visible.',
  },
  {
    id: 'integrations',
    icon: Package,
    title: 'Integrations',
    body: 'Install integrations for Claude Code, Codex, ClickHouse and more, with hundreds of built-in alerting and reporting workflows.',
  },
  {
    id: 'semantic-layer',
    icon: Layers,
    title: 'Semantic layer',
    body: 'Frames define what your data means, not how it is stored. Define entities, metrics, runbooks and more.',
  },
  {
    id: 'simple-stack',
    icon: Database,
    title: 'Simple stack',
    body: 'Noemata just needs ClickHouse, and Node.js. No Postgres, no MongoDB, no Redis, no worries.',
  },
  {
    id: 'workflows',
    icon: Workflow,
    title: 'Workflows & detections',
    body: 'Detect any change that is happening in your system with workflows. All alerts and changes end up as part of your Observability data.',
  },
] as const satisfies readonly HomeFeature[];

export type HomeFeatureId = (typeof HOME_FEATURES)[number]['id'];
