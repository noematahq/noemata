import { defineIntegration } from '@noemata/integration-sdk';

/**
 * Provides the `@vitest` pages over runs exported by
 * `@noemata/vitest-instrumentation` through the shared OTLP receiver. Add the
 * reporter to each repository's Vitest config; the integration needs no
 * collector configuration.
 */
export default defineIntegration({
  async probe() {
    return { available: true, detail: 'reads spans and metrics with service.name vitest' };
  },

  contribute() {
    return {
      notes: [
        'Add the @noemata/vitest-instrumentation reporter to the Vitest config of each repository whose test runs you want to see. @frames/@noemata/docs/integrations/vitest.md describes the setup.',
      ],
    };
  },
});
