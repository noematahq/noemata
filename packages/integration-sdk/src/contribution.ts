/** Component names to wire into one signal's pipeline. */
export interface PipelineFragment {
  receivers?: string[];
  processors?: string[];
  exporters?: string[];
}

export interface SignalPipelines {
  metrics?: PipelineFragment;
  logs?: PipelineFragment;
  traces?: PipelineFragment;
}

/**
 * Configuration merged into the project's OpenTelemetry collector. Component
 * keys must be namespaced as `<type>/<integration>`; two integrations defining
 * the same key is an error when the CLI writes the collector configuration.
 */
export interface CollectorContribution {
  receivers?: Record<string, unknown>;
  processors?: Record<string, unknown>;
  exporters?: Record<string, unknown>;
  /**
   * Components to wire into the integration's own `<signal>/<integration>`
   * pipelines. Those pipelines are only active while the probe finds the
   * observed software.
   */
  pipelines?: SignalPipelines;
  /**
   * Processor names to insert into the base pipelines fed by the shared OTLP
   * receiver, after the memory limiter and before resource detection. The
   * processors themselves are defined under {@link processors}.
   */
  basePipelineProcessors?: {
    metrics?: string[];
    logs?: string[];
    traces?: string[];
  };
}

/**
 * A proposed edit to a user-owned file. `compute(current)` receives the content
 * after earlier integration edits, or `null` if the file does not exist. Return
 * the desired content; return `null` or the current content to leave it alone.
 */
export interface FileEdit {
  path: string;
  /** One line naming what the edit does; shown when asking consent and when reporting the write. */
  description: string;
  compute(current: string | null): string | null | Promise<string | null>;
}

export type InstallMethodId =
  | 'brew'
  | 'npm'
  | 'pnpm'
  | 'yarn'
  | 'bun'
  | 'pipx'
  | 'uv'
  | 'pip'
  | 'docker'
  | 'tarball'
  | 'manual';

export interface InstallMethod {
  id: InstallMethodId;
  label: string;
  /** Shown for the user to run; never executed by Noemata. */
  command?: string;
  url?: string;
}

/** Something the user should install for the integration to collect data. */
export interface InstallSuggestion {
  subject: string;
  description: string;
  methods: InstallMethod[];
  /** True when nothing is collected without this subject. */
  required?: boolean;
}

/** Everything `contribute()` can return. Every field is optional. */
export interface Contribution {
  collector?: CollectorContribution;
  fileEdits?: FileEdit[];
  installSuggestions?: InstallSuggestion[];
  /** Lines printed after the integration install for things the user has to do by hand. */
  notes?: string[];
}
