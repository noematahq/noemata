/**
 * Pinned default otelcol-contrib version installed when
 * `noemata.json` does not set `collect.collector.binary.version`.
 * Centralized so a single bump here updates start-time install and
 * the wizard's confirm summary. Users override by editing
 * `noemata.json`.
 */
export const DEFAULT_COLLECTOR_VERSION = '0.158.0';
