import type { ProbeResult } from './integration.ts';

export type Platform = 'darwin' | 'linux' | 'win32';

/** Structured fields attached to a log line. */
export type LogFields = Record<string, string | number | boolean | null | undefined>;

/** A log call: a message, optionally preceded by a record of structured fields. */
export interface LogMethod {
  (message: string, ...args: unknown[]): void;
  (fields: LogFields, message: string, ...args: unknown[]): void;
}

/** The subset of a logger an integration may write to. The CLI does not print its output to the terminal. */
export interface Logger {
  debug: LogMethod;
  info: LogMethod;
  warn: LogMethod;
  error: LogMethod;
}

/**
 * The database the project is configured to use. An integration whose subject
 * is that database can treat its presence as availability.
 */
export type DatabaseSelection = {
  clickhouse: {
    hosts: string;
    /** Metrics endpoint owned by this project's managed database; absent for external databases. */
    prometheusEndpoint?: string;
  };
};

export interface IntegrationContext {
  platform: Platform;
  /** The host architecture, as Node reports it. */
  arch: string;
  /** The user's home directory. */
  home: string;
  /** The project directory, where `noemata.json` lives. */
  workspaceDir: string;
  /** The root of the repository containing the project. Absent outside a git tree. */
  gitRoot?: string;
  /** The integration package's root directory, for reading files shipped in the package. */
  packageDir: string;
  logger: Logger;
  /** Absent while the project has no database configured. */
  database?: DatabaseSelection;
}

export type OTLPProtocol = 'grpc' | 'http/protobuf' | 'http/json';

/** The collector endpoint the observed software should send OTLP to. */
export interface OTLPTarget {
  endpoint: string;
  protocol: OTLPProtocol;
}

/**
 * Reads a file as it will be once every earlier integration's edits are
 * applied. Returns `null` when the file does not exist.
 */
export interface ContributeStore {
  readFile(path: string): Promise<string | null>;
}

export interface InstalledIntegration {
  id: string;
  name: string;
  version: string;
  settings: unknown;
  /** Present for integrations that contributed before this one; `undefined` for the rest. */
  probe: ProbeResult | undefined;
}

/** The integrations installed in the project, in contribute order. */
export interface InstalledIntegrations {
  ids: string[];
  get(id: string): InstalledIntegration | undefined;
}

export interface ContributeContext<TSettings = unknown> extends IntegrationContext {
  /** The integration's entry under `integrations.installed`, validated against its schema. */
  settings: TSettings;
  otlp: OTLPTarget;
  store: ContributeStore;
  integrations: InstalledIntegrations;
}
