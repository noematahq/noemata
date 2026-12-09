import { defineConfig } from 'eslint/config';
// eslint-disable-next-line @noemata/eslint-plugin/no-relative-cross-package-imports
import config from './packages/dev-config/eslint.config.mjs';

export default defineConfig([config]);
