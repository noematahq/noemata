import { noemataFrameUrl } from '../products/noemata/noemata_url.ts';
import type { Scenario } from './scenario.ts';

/** The `@opentelemetry` hub's landing tab — the heaviest page the pack ships. */
export const otelOverview: Scenario = {
  id: 'otel_overview',
  noemata: (context) => noemataFrameUrl('@opentelemetry', context),
};

/** The service listing — the pack's deep inventory, one row per service. */
export const otelServices: Scenario = {
  id: 'otel_services',
  noemata: (context) => noemataFrameUrl('@opentelemetry/services', context),
};
