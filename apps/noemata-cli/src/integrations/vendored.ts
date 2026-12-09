import { docsContentDir } from '@noemata/docs/node/docs_content_dir.ts';
import type { IntegrationDefinition } from '@noemata/integration-sdk';
import claudeCode from '@noemata/integrations/claude_code';
import clickhouse from '@noemata/integrations/clickhouse';
import codex from '@noemata/integrations/codex';
import hostmetrics from '@noemata/integrations/hostmetrics';
import noemata from '@noemata/integrations/noemata';
import opentelemetry from '@noemata/integrations/opentelemetry';
import otelCollector from '@noemata/integrations/otel_collector';
import vitest from '@noemata/integrations/vitest';

/**
 * The package that ships with the CLI. Its manifest lists the integrations
 * and their assets; the entry modules are imported statically below so the
 * bundle carries the code. A project that lists this package under
 * `integrations.packages` replaces the shipped copy with the installed one.
 */
export const VENDORED_PACKAGE = '@noemata/integrations';

/** Entry modules of the shipped package, by integration id. */
export const VENDORED_DEFINITIONS: Readonly<Record<string, IntegrationDefinition>> = {
  noemata,
  opentelemetry,
  otel_collector: otelCollector,
  claude_code: claudeCode,
  codex,
  clickhouse,
  hostmetrics,
  vitest,
};

/**
 * Directories unioned into a shipped integration's frame pack; see
 * `LoadedIntegration.frameOverlays`. The `@noemata/docs` content tree lands
 * under `docs/` in the `noemata` pack.
 */
export const VENDORED_FRAME_OVERLAYS: Readonly<Record<string, readonly string[]>> = {
  noemata: [docsContentDir],
};
