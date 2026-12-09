import { defineIntegration } from '@noemata/integration-sdk';

/**
 * The manifest installs Noemata's skills, frame packs, and self-monitoring
 * dashboards. The CLI adds `@noemata/docs` to the pack. This entry point only
 * reports availability.
 */
export default defineIntegration({
  async probe() {
    return { available: true };
  },
});
