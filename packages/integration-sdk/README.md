# @noemata/integration-sdk

Types and helpers for writing Noemata integrations: npm packages that install frames, skills, collector configuration, and configuration edits for a data source.

```js
import { defineIntegration, which } from '@noemata/integration-sdk';

export default defineIntegration({
  async probe() {
    const binary = await which('docker');
    return binary ? { available: true, meta: { binary } } : { available: false };
  },
  contribute(probe, ctx) {
    return { collector: { receivers: { 'docker_stats/docker': {} } } };
  },
});
```

The `Contribution` type in `src/contribution.ts` documents every contribution `contribute()` can return, and `src/manifest.ts` documents the manifest fields.
